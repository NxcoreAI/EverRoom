import { mkdtemp, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentAuthController } from '../src/main/agent-auth/controller'
import { LarkAuthRunner } from '../src/main/agent-auth/lark-auth-runner'
import { TmeetAuthRunner, parseTmeetAuthStatus } from '../src/main/agent-auth/tmeet-auth-runner'

/**
 * 假 tmeet：复现 v1.1.0 实测契约——
 * - `auth status` 未登录输出纯文本 "Not logged in…" 且 exit 0；已登录输出 JSON。
 * - `auth login --no-browser` 以纯文本流式打出 "authorize url: https://…"，
 *   等待状态文件出现后 exit 0（模拟 CLI 阻塞轮询扫码结果）。
 * - `auth logout` 清状态。
 */
async function writeFakeTmeetCli(): Promise<{ path: string; stateFile: string; configDir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'nxcore-tmeet-auth-'))
  const path = join(dir, 'tmeet')
  const stateFile = join(dir, 'state')
  const configDir = join(dir, 'cfg')
  const script = `#!/bin/bash
STATE_FILE="${stateFile}"
if [ "$1" = "--version" ]; then echo "tmeet version v1.1.0-test"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ -f "$STATE_FILE" ] && [ "$(cat "$STATE_FILE")" = "logged-in" ]; then
    echo '{"authorized":true,"userName":"腾讯会议测试用户"}'
  else
    echo "Not logged in. Please use 'tmeet auth login' to authenticate."
  fi
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "login" ]; then
  if [[ " $* " != *" --no-browser "* ]]; then echo "Error: --no-browser required in fake" >&2; exit 2; fi
  echo ""
  echo "Please open the following URL in your browser to authorize"
  echo ""
  echo "authorize url: https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=FAKE123"
  echo ""
  echo "waiting for authorization..."
  # 阻塞直到测试写入状态文件（模拟用户扫码完成），最多 5s
  for i in $(seq 1 50); do
    [ -f "$STATE_FILE" ] && break
    sleep 0.1
  done
  if [ -f "$STATE_FILE" ]; then echo "Login success"; exit 0; fi
  echo "Error: authorization timeout" >&2
  exit 1
fi
if [ "$1" = "auth" ] && [ "$2" = "logout" ]; then
  rm -f "$STATE_FILE"
  echo '{"loggedOut":true}'
  exit 0
fi
echo "Error: user config is empty, please use 'tmeet auth login'" >&2
exit 1
`
  await writeFile(path, script, 'utf8')
  await chmod(path, 0o755)
  return { path, stateFile, configDir }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('tmeet auth controller', () => {
  const controllers: AgentAuthController[] = []

  afterEach(() => {
    for (const controller of controllers) controller.shutdown()
    controllers.length = 0
  })

  function createController(larkPath: string, tmeet: TmeetAuthRunner | null): AgentAuthController {
    const controller = new AgentAuthController(new LarkAuthRunner(larkPath), {}, null, tmeet)
    controllers.push(controller)
    return controller
  }

  it('reports tencent-meeting environment missing when runner absent', async () => {
    const controller = createController('/nonexistent/lark-cli-xyz', null)
    const status = await controller.status()
    expect(status.tencentMeeting.cliState).toBe('missing')
    expect(status.tencentMeeting.message).toContain('tmeet')
    expect(status.activeChallenge).toBeNull()
  })

  it('reports ready + unauthorized when cli works and not logged in', async () => {
    const fake = await writeFakeTmeetCli()
    const controller = createController('/nonexistent/lark-cli-xyz', new TmeetAuthRunner(fake.path, fake.configDir))
    const status = await controller.status()
    expect(status.tencentMeeting.cliState).toBe('ready')
    expect(status.tencentMeeting.appConfigured).toBe(true)
    expect(status.tencentMeeting.userAuthorized).toBe(false)
    expect(status.tencentMeeting.userName).toBeNull()
  })

  it('start(tencent-meeting) streams the authorize url into the challenge and completes after login', async () => {
    const fake = await writeFakeTmeetCli()
    const urls: string[] = []
    const controller = new AgentAuthController(
      new LarkAuthRunner('/nonexistent/lark-cli-xyz'),
      { onVerificationUrl: (url) => urls.push(url) },
      null,
      new TmeetAuthRunner(fake.path, fake.configDir),
    )
    controllers.push(controller)

    const challenge = await controller.start({ provider: 'tencent-meeting' })
    expect(challenge.provider).toBe('tencent-meeting')
    expect(challenge.phase).toBe('user_auth')
    expect(challenge.status).toBe('pending')
    expect(challenge.verificationUrl).toBeNull()

    // URL 由 CLI 流式输出提取，稍后到达
    for (let i = 0; i < 30 && urls.length === 0; i += 1) await delay(50)
    expect(urls).toEqual(['https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=FAKE123'])
    const pending = await controller.status()
    expect(pending.activeChallenge?.verificationUrl).toContain('code=FAKE123')
    expect(pending.activeChallenge?.steps.find((step) => step.id === 'open-browser')?.completed).toBe(true)

    // 用户扫码完成 → CLI 退出 0 → challenge 置为 authorized，环境态 userAuthorized=true
    await writeFile(fake.stateFile, 'logged-in', 'utf8')
    for (let i = 0; i < 40; i += 1) {
      const current = await controller.status()
      if (current.activeChallenge?.status === 'authorized') break
      await delay(50)
    }
    const done = await controller.status()
    expect(done.activeChallenge?.status).toBe('authorized')
    expect(done.tencentMeeting.userAuthorized).toBe(true)
    expect(done.tencentMeeting.userName).toBe('腾讯会议测试用户')
  })

  it('start(tencent-meeting) fails when cli cannot start', async () => {
    const controller = createController('/nonexistent/lark-cli-xyz', new TmeetAuthRunner('/nonexistent/tmeet-xyz', '/tmp'))
    await expect(controller.start({ provider: 'tencent-meeting' })).rejects.toThrow('tmeet 不可用')
  })

  it('start rejects a second flow while one is pending', async () => {
    const fake = await writeFakeTmeetCli()
    const controller = createController('/nonexistent/lark-cli-xyz', new TmeetAuthRunner(fake.path, fake.configDir))
    await controller.start({ provider: 'tencent-meeting' })
    await expect(controller.start({ provider: 'tencent-meeting' })).rejects.toThrow('已有进行中的授权流程')
    controller.cancel()
  })

  it('disconnect(tencent-meeting) clears credentials and returns environment', async () => {
    const fake = await writeFakeTmeetCli()
    await writeFile(fake.stateFile, 'logged-in', 'utf8')
    const controller = createController('/nonexistent/lark-cli-xyz', new TmeetAuthRunner(fake.path, fake.configDir))
    expect((await controller.status()).tencentMeeting.userAuthorized).toBe(true)
    const status = await controller.disconnect('tencent-meeting')
    expect(status.tencentMeeting.userAuthorized).toBe(false)
    expect(status.activeChallenge).toBeNull()
  })

  it('gatewayEnvironment exposes cli path and config dir for the gateway executor', () => {
    const runner = new TmeetAuthRunner('/opt/tmeet', '/data/tmeet')
    expect(runner.gatewayEnvironment()).toEqual({
      NXCORE_TMEET_CLI_PATH: '/opt/tmeet',
      TMEET_CLI_CONFIG_DIR: '/data/tmeet',
    })
  })

  it('parseTmeetAuthStatus handles plain-text not-logged-in, JSON authorized, and non-zero exit', () => {
    expect(parseTmeetAuthStatus({ code: 0, stdout: 'Not logged in. Please use \'tmeet auth login\' to authenticate.', stderr: '' }))
      .toEqual({ userAuthorized: false, userName: null, raw: {} })
    expect(parseTmeetAuthStatus({ code: 1, stdout: '', stderr: 'Error: user config is empty, please use \'tmeet auth login\'' }))
      .toMatchObject({ userAuthorized: false })
    const parsed = parseTmeetAuthStatus({ code: 0, stdout: '{"authorized":true,"data":{"userName":"张三"}}', stderr: '' })
    expect(parsed.userAuthorized).toBe(true)
    expect(parsed.userName).toBe('张三')
    // 无显式 authorized 标记但有用户名 → 视为已登录
    expect(parseTmeetAuthStatus({ code: 0, stdout: '{"userName":"李四"}', stderr: '' }).userAuthorized).toBe(true)
    // 显式 authorized=false 优先于用户名
    expect(parseTmeetAuthStatus({ code: 0, stdout: '{"authorized":false,"userName":"王五"}', stderr: '' }).userAuthorized).toBe(false)
  })
})
