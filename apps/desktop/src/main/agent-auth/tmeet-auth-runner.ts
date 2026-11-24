import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'

/**
 * 主进程 tmeet（腾讯会议 CLI）授权运行器。只负责授权相关命令（--version /
 * auth status / auth login --no-browser / auth logout），会议数据读取由网关侧执行。
 *
 * 契约（tmeet v1.1.0 实测）：
 * - `auth login` 没有两步设备码模式，CLI 自己阻塞轮询（约 5 分钟）；URL 以
 *   纯文本 `authorize url: https://…` 打到输出，授权完成进程 exit 0。
 *   **已登录时再调 auth login 会报错**（`user has been login`），调用方须先查
 *   auth status 短路。
 * - `auth status` 不论 --format 都输出纯文本（见 parseTmeetAuthStatus）。
 * - 配置目录由 TMEET_CLI_CONFIG_DIR 指定（EverRoom 数据目录），token 以
 *   AES-256-GCM 加密落盘，不经过 IPC。
 */

const PROBE_TIMEOUT_MS = 10_000
const AUTH_STATUS_TIMEOUT_MS = 20_000
const AUTH_LOGIN_TIMEOUT_MS = 6 * 60_000
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024

export interface TmeetRunOutcome {
  code: number | null
  stdout: string
  stderr: string
}

export interface TmeetAuthStatusPayload {
  userAuthorized: boolean
  userName: string | null
  raw: Record<string, unknown>
}

interface RunOptions {
  timeoutMs: number
  onOutput?: (chunk: string) => void
}

export class TmeetAuthRunner {
  private readonly active = new Map<string, ChildProcess>()

  constructor(
    private readonly executable: string,
    private readonly configDirectory: string,
    private readonly environment: NodeJS.ProcessEnv = process.env,
  ) {}

  gatewayEnvironment(): Record<string, string> {
    return {
      NXCORE_TMEET_CLI_PATH: this.executable,
      ...(this.configDirectory ? { TMEET_CLI_CONFIG_DIR: this.configDirectory } : {}),
    }
  }

  cancel(requestId: string): boolean {
    const child = this.active.get(requestId)
    if (!child) return false
    child.kill('SIGTERM')
    return true
  }

  shutdown(): void {
    for (const child of this.active.values()) child.kill('SIGTERM')
    this.active.clear()
  }

  /** 探测可执行文件是否可用；返回 null 表示不可用。 */
  version(): Promise<string | null> {
    return new Promise((resolve) => {
      const child = this.spawn(['--version'], 'ignore')
      let stdout = ''
      const timeout = setTimeout(() => child.kill('SIGTERM'), PROBE_TIMEOUT_MS)
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => { stdout += chunk })
      child.once('error', () => {
        clearTimeout(timeout)
        resolve(null)
      })
      child.once('close', (code) => {
        clearTimeout(timeout)
        resolve(code === 0 ? stdout.trim() || 'ok' : null)
      })
    })
  }

  async authStatus(): Promise<TmeetAuthStatusPayload> {
    const outcome = await this.run(['auth', 'status', '--format', 'json'], { timeoutMs: AUTH_STATUS_TIMEOUT_MS })
    return parseTmeetAuthStatus(outcome)
  }

  /**
   * `tmeet auth login --no-browser`：阻塞直到用户在浏览器完成扫码授权。
   * 输出中的授权 URL 实时回调（授权卡展示链接/二维码，主进程自动拉起浏览器）。
   */
  authLogin(
    requestId: string,
    onOutput: (chunk: string) => void,
  ): Promise<TmeetRunOutcome> {
    return this.run(['auth', 'login', '--no-browser', '--format', 'json'], {
      timeoutMs: AUTH_LOGIN_TIMEOUT_MS,
      onOutput,
    }, requestId)
  }

  /** `tmeet auth logout`：清除本机凭据（断开连接）。 */
  authLogout(): Promise<TmeetRunOutcome> {
    return this.run(['auth', 'logout', '--format', 'json'], { timeoutMs: AUTH_STATUS_TIMEOUT_MS })
  }

  newRequestId(prefix: string): string {
    return `${prefix}-${randomUUID()}`
  }

  private spawn(arguments_: string[], stderrMode: 'pipe' | 'ignore'): ChildProcess {
    return spawn(this.executable, arguments_, {
      env: { ...this.environment, NO_COLOR: '1', ...this.gatewayEnvironment() },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', stderrMode],
    })
  }

  private run(
    arguments_: string[],
    options: RunOptions,
    requestId = `tmeet-${randomUUID()}`,
  ): Promise<TmeetRunOutcome> {
    return new Promise((resolve, reject) => {
      const child = this.spawn(arguments_, 'pipe')
      this.active.set(requestId, child)
      let stdout = ''
      let stderr = ''
      let bytes = 0
      let settled = false
      const finish = (error?: Error, outcome?: TmeetRunOutcome): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        this.active.delete(requestId)
        if (error) reject(error)
        else resolve(outcome!)
      }
      const timeout = setTimeout(() => {
        child.kill('SIGTERM')
        finish(new Error('tmeet 命令超时'))
      }, options.timeoutMs)
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_OUTPUT_BYTES) {
          child.kill('SIGTERM')
          finish(new Error('tmeet 输出超过上限'))
          return
        }
        stdout += chunk
        options.onOutput?.(chunk)
      })
      child.stderr?.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_OUTPUT_BYTES) {
          child.kill('SIGTERM')
          finish(new Error('tmeet 输出超过上限'))
          return
        }
        stderr += chunk
        options.onOutput?.(chunk)
      })
      child.once('error', (error) => finish(error))
      child.once('close', (code) => finish(undefined, { code, stdout, stderr }))
    })
  }
}

/**
 * `auth status` 防御性解析。实测（tmeet v1.1.0）`--format json` 对 auth status
 * 无效，**永远输出纯文本**：
 *   未登录：`Not logged in. Please use 'tmeet auth login' to authenticate.` exit 0
 *   已登录：`Logged in\n  OpenId:  cli_x\n  UserName:  张三\n  AccessToken:  valid (...)`
 * 未来版本若改为 JSON 也能兼容：可解析为对象时按常见字段取。
 * 判定顺序：显式 Logged in 标记 > JSON 对象 > "not logged in" 文案 > 其余按未授权。
 */
export function parseTmeetAuthStatus(outcome: TmeetRunOutcome): TmeetAuthStatusPayload {
  const text = `${outcome.stdout}\n${outcome.stderr}`.trim()
  if (outcome.code !== 0 || !text) {
    return { userAuthorized: false, userName: null, raw: {} }
  }
  const parsed = parseJsonObject(outcome.stdout) ?? parseJsonObject(outcome.stderr)
  if (parsed) {
    const data = parsed.data && typeof parsed.data === 'object'
      ? parsed.data as Record<string, unknown>
      : parsed
    const authorized = pickBoolean(data, ['authorized', 'loggedIn', 'logged_in', 'isLogin', 'is_login', 'login'])
    const userName = pickString(data, ['userName', 'user_name', 'username', 'nickname', 'name', 'displayName', 'display_name'])
    // 显式布尔标记优先；无标记时：能解析出用户名即视为已登录。
    return {
      userAuthorized: authorized ?? (userName !== null),
      userName,
      raw: parsed,
    }
  }
  if (/^logged in\b/im.test(text)) {
    return { userAuthorized: true, userName: pickPlainTextUserNames(outcome.stdout) ?? pickPlainTextUserNames(outcome.stderr), raw: {} }
  }
  if (/not logged in|please use 'tmeet auth login'/i.test(text)) {
    return { userAuthorized: false, userName: null, raw: {} }
  }
  return { userAuthorized: false, userName: null, raw: {} }
}

/** 纯文本已登录态的 `UserName:  张三` 行取值（兼容多空格 / 全角冒号）。 */
function pickPlainTextUserNames(value: string): string | null {
  const match = /^\s*UserName\s*[:：]\s*(.+?)\s*$/im.exec(value)
  return match?.[1]?.trim() || null
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  const normalized = value.trim()
  if (!normalized || !/^[[{]/.test(normalized)) return null
  try {
    const parsed = JSON.parse(normalized) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function pickBoolean(record: Record<string, unknown>, keys: string[]): boolean | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'boolean') return value
  }
  return null
}
