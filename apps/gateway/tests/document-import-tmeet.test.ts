import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { createDatabase, type GatewayDatabase } from '../src/infrastructure/database/client.js'
import { DocumentEventBroker } from '../src/modules/documents/event-broker.js'
import { DocumentService } from '../src/modules/documents/service.js'
import { DocumentImportService, ImportServiceError } from '../src/modules/documents/import/service.js'
import { DeltaUnsupportedError } from '../src/modules/documents/import/providers.js'
import { ImportConnectorError } from '../src/modules/documents/import/oo-runner.js'
import { createTencentMeetingImportAdapter } from '../src/modules/documents/import/tmeet-provider.js'
import { tmeetErrorToImportConnectorError } from '../src/modules/documents/import/tmeet-provider.js'
import { TmeetCliError, tmeetErrorFromText } from '../src/modules/documents/agent-export/tmeet-cli.js'
import type { OpenConnectorCliConfig } from '../src/config.js'

/**
 * 腾讯会议（tmeet）导入链路单测。假 CLI 是 bash 脚本，按子命令出 JSON
 * （形状对齐 tmeet v1.1.0 实测：成功 stdout 裸 JSON、失败 stderr 纯文本 exit 1；
 * **auth status 不论 --format 都输出纯文本**，已登录为 `Logged in + UserName:`）。
 * 每次调用把子命令追加到 calls.log。
 */

/** 真实 auth status 纯文本样本（与 desktop tmeet-auth-controller.test.ts 同源）。 */
export const REAL_LOGGED_IN_STATUS = 'Logged in\n  OpenId:  cli_81ac8985694605fe46a00b4b5cef\n  UserName:  卡夫卡.\n  AccessToken:  valid (expires at 2026-11-24 22:54:40, remaining 5h 50m)\n  RefreshToken: valid (expires at 2026-12-24 16:54:40, remaining 29d 23h 50m)'
export const REAL_NOT_LOGGED_IN_STATUS = "Not logged in. Please use 'tmeet auth login' to authenticate."

const connectorConfig: OpenConnectorCliConfig = {
  executable: 'oo',
  baseUrl: 'http://127.0.0.1:3999',
  runtimeToken: 'test-token',
  configDirectory: '/tmp/nxcore-tmeet-test/oo-config',
  dataDirectory: '/tmp/nxcore-tmeet-test/oo-data',
}

async function writeFakeTmeetCli(options: { authOk?: boolean; emptyRecord?: boolean } = {}): Promise<{
  config: { executable: string; configDirectory: string | null }
  setAuthOk: (ok: boolean) => Promise<void>
  callLog: () => Promise<string[]>
  cleanup: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'nxcore-tmeet-'))
  const path = join(dir, 'tmeet')
  const authFile = join(dir, 'auth.json')
  const callsFile = join(dir, 'calls.log')
  const writeAuth = async (ok: boolean) => writeFile(authFile, ok ? 'yes' : 'no', 'utf8')
  await writeAuth(options.authOk !== false)
  const emptyRecord = options.emptyRecord === true
  const script = `#!/bin/bash
echo "$*" >> "${callsFile}"
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  # 真实 CLI：--format json 对 auth status 无效，永远纯文本
  if [ "$(cat "${authFile}")" = "yes" ]; then
    cat <<'EOF_STATUS'
${REAL_LOGGED_IN_STATUS}
EOF_STATUS
  else
    echo "${REAL_NOT_LOGGED_IN_STATUS}"
  fi
  exit 0
fi
if [ "$1" = "record" ] && [ "$2" = "search" ]; then
  if [[ " $* " == *" --page-token pg2 "* ]]; then
    echo '{"record_files":[{"record_file_id":"rec2","subject":"第二场","meeting_id":"m2","meeting_code":"222333444","create_time":1760000000,"creator":{"user_name":"李四"}}],"has_more":false,"page_token":null}'
  else
    echo '{"record_files":[{"record_file_id":"rec1","subject":"产品周会","meeting_id":"m1","meeting_code":"123456789","create_time":1759000000,"creator":{"user_name":"张三"}},{"record_file_id":"rec-empty","subject":"空录制","meeting_id":"m3","create_time":1759000500}],"has_more":true,"page_token":"pg2"}'
  fi
  exit 0
fi
if [ "$1" = "record" ] && [ "$2" = "content" ]; then
  RID=""
  ACT=""
  prev=""
  for a in "$@"; do
    if [ "$prev" = "--record-file-id" ]; then RID="$a"; fi
    if [ "$prev" = "--action" ]; then ACT="$a"; fi
    prev="$a"
  done
  if [ "$RID" = "rec-empty" ]; then
    echo "Error: record file not found or not enabled" >&2
    exit 1
  fi
  case "$ACT" in
    minutes)
      echo '{"title":"产品周会","summary":"## 会议结论\\n\\n- 本周完成需求评审\\n\\n## 关键决策\\n\\n- 下周发版"}'
      ;;
    todos)
      echo '{"todos":[{"content":"补充埋点方案","assignee":"张三","due_time":1760500000},{"content":"同步设计稿","assignee_name":"李四"}]}'
      ;;
    paragraphs)
      echo '{"paragraphs":[{"speaker":"张三","start_time":0,"content":"我们先过一下上周的进度。"},{"speaker":"李四","start_time":65,"content":"设计稿我已经更新了。"},{"speaker":"张三","start_time":130,"content":"好的，那埋点方案今天补上。"}]}'
      ;;
    transcript)
      echo '{"paragraphs":[{"speaker":"张三","start_time":0,"content":"我们先过一下上周的进度。"},{"speaker":"李四","start_time":65,"content":"设计稿我已经更新了。"},{"speaker":"张三","start_time":130,"content":"好的，那埋点方案今天补上。"}]}'
      ;;
    *)
      echo "Error: unsupported action" >&2
      exit 1
      ;;
  esac
  exit 0
fi
if [ "$1" = "auth" ]; then
  echo "Error: user config is empty, please use 'tmeet auth login'" >&2
  exit 1
fi
echo "Error: user config is empty, please use 'tmeet auth login'" >&2
exit 1
`
  await writeFile(path, script, 'utf8')
  await chmod(path, 0o755)
  void emptyRecord
  return {
    config: { executable: path, configDirectory: join(dir, 'cfg') },
    setAuthOk: writeAuth,
    callLog: async () => {
      try {
        return (await readFile(callsFile, 'utf8')).split('\n').filter(Boolean)
      } catch {
        return []
      }
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  }
}

let dataDirectory = ''
let db: GatewayDatabase
let closeDatabase: (() => void) | null = null
const cleanups: Array<() => Promise<void>> = []
afterAll(async () => {
  for (const cleanup of cleanups) await cleanup()
})
afterEach(() => {
  closeDatabase?.()
  closeDatabase = null
})

async function createHarness(tmeetCli: { executable: string; configDirectory: string | null } | null) {
  dataDirectory = await mkdtemp(join(tmpdir(), 'nxcore-tmeet-import-'))
  const created = createDatabase(join(dataDirectory, 'gateway.sqlite'), resolve('drizzle'))
  db = created.db
  closeDatabase = () => created.sqlite.close()
  const documents = new DocumentService(db, new DocumentEventBroker())
  const imports = new DocumentImportService(db, documents, connectorConfig, dataDirectory, {
    larkCli: null,
    tmeetCli,
  })
  return { documents, imports }
}

// ── 执行器错误分类 ───────────────────────────────────────────────────────────

describe('tmeet-cli 错误分类', () => {
  it.each([
    ['Error: user config is empty, please use \'tmeet auth login\'', 'auth_required'],
    ['Error: Not logged in', 'auth_required'],
    ['Error: permission denied for record', 'permission_missing'],
    ['Error: request timed out', 'timeout'],
    ['Error: something else', 'cli'],
  ])('%s → %s', (text, kind) => {
    expect(tmeetErrorFromText(text, 1).kind).toBe(kind)
  })

  it('ImportConnectorError 映射：auth→authentication_required、environment→connector_unavailable', () => {
    expect(tmeetErrorToImportConnectorError(new TmeetCliError('auth_required', 'x')).code).toBe('authentication_required')
    expect(tmeetErrorToImportConnectorError(new TmeetCliError('environment', 'x')).code).toBe('connector_unavailable')
    expect(tmeetErrorToImportConnectorError(new TmeetCliError('timeout', 'x')).code).toBe('timeout')
    expect(tmeetErrorToImportConnectorError(new TmeetCliError('permission_missing', 'x')).code).toBe('connector_error')
    expect(tmeetErrorToImportConnectorError(new TmeetCliError('cli', 'x')).code).toBe('connector_error')
  })
})

// ── 适配器（纯函数层）────────────────────────────────────────────────────────

describe('tencent-meeting 适配器', () => {
  it('listModifiedSince 抛 DeltaUnsupportedError（record search 无增量语义）', async () => {
    const adapter = createTencentMeetingImportAdapter(async () => ({}), async () => ({}))
    await expect(adapter.listModifiedSince('2026-01-01T00:00:00Z')).rejects.toBeInstanceOf(DeltaUnsupportedError)
  })

  it('readComments：会议无评论概念，返回 complete 空', async () => {
    const adapter = createTencentMeetingImportAdapter(async () => ({}), async () => ({}))
    expect(await adapter.readComments('rec1')).toEqual({ comments: [], status: 'complete', warnings: [] })
  })

  it('readDocument：纪要标题降级 + 待办 + 参会人（按发言数排序）+ 带时间戳转写', async () => {
    const adapter = createTencentMeetingImportAdapter(
      async (action) => {
        if (action === 'minutes') return { title: '产品周会', summary: '# 会议结论\n\n- 完成评审' }
        if (action === 'todos') return { todos: [{ content: '补充埋点', assignee: '张三', due_time: 1760500000 }] }
        if (action === 'paragraphs') return { paragraphs: [{ speaker: '李四', start_time: 65, content: 'B' }, { speaker: '张三', start_time: 0, content: 'A' }, { speaker: '张三', start_time: 130, content: 'C' }] }
        return {}
      },
      async () => ({}),
    )
    const read = await adapter.readDocument('rec1')
    expect(read.title).toBe('产品周会')
    expect(read.bodyMarkdown).toContain('## 智能纪要')
    expect(read.bodyMarkdown).toContain('## 会议结论') // 原文 # 降级为 ##
    expect(read.bodyMarkdown).not.toContain('# 产品周会') // 标题行不重复进正文
    expect(read.bodyMarkdown).toContain('## 待办事项')
    expect(read.bodyMarkdown).toContain('- [ ] 补充埋点（@张三 · 截止 2025-10-15）')
    expect(read.bodyMarkdown).toContain('## 参会人')
    const participants = read.bodyMarkdown.split('## 参会人')[1]!.split('## 全文转写')[0]!
    expect(participants.indexOf('张三')).toBeLessThan(participants.indexOf('李四')) // 2 段 > 1 段
    expect(read.bodyMarkdown).toContain('[01:05] **李四**：B')
    expect(read.bodyMarkdown).toContain('[00:00] **张三**：A')
    expect(read.bodyMarkdown).toContain('[02:10] **张三**：C')
    expect(read.warnings).toEqual([])
  })

  it('readDocument：某一路失败落 warning 不阻断；全部为空 → content_empty', async () => {
    const partial = createTencentMeetingImportAdapter(
      async (action) => {
        if (action === 'minutes') throw new ImportConnectorError('connector_error', 'minutes: not enabled')
        if (action === 'paragraphs') return { paragraphs: [{ speaker: '张三', content: '只有转写' }] }
        return {}
      },
      async () => ({}),
    )
    const read = await partial.readDocument('rec1')
    expect(read.bodyMarkdown).toContain('只有转写')
    // "not enabled" 属于数据形态（未开智能纪要），不进告警；待办为空也不告警
    expect(read.warnings.some((warning) => warning.code === 'minutes_read_failed')).toBe(false)
    expect(read.title).toBe('腾讯会议录制 rec1') // 无纪要标题 → 回退

    const allEmpty = createTencentMeetingImportAdapter(
      async () => { throw new ImportConnectorError('connector_error', 'not found') },
      async () => ({}),
    )
    await expect(allEmpty.readDocument('rec1')).rejects.toMatchObject({ code: 'content_empty' })
  })

  it('readDocument：真正的读取失败进 warning（不是 not enabled 类）', async () => {
    const adapter = createTencentMeetingImportAdapter(
      async (action) => {
        if (action === 'minutes') throw new ImportConnectorError('connector_error', 'http 500')
        if (action === 'paragraphs') return { paragraphs: [{ speaker: '张三', content: '正文' }] }
        return {}
      },
      async () => ({}),
    )
    const read = await adapter.readDocument('rec1')
    expect(read.warnings.some((warning) => warning.code === 'minutes_read_failed' && warning.message.includes('http 500'))).toBe(true)
  })

  it('searchDocuments：录制条目映射（会议号进副标题位、创建者进 ownerName、秒级时间戳转 ISO）', async () => {
    const adapter = createTencentMeetingImportAdapter(
      async () => ({}),
      async () => ({ record_files: [{ record_file_id: 'rec1', subject: '产品周会', meeting_code: '123456789', create_time: 1759000000, creator: { user_name: '张三' } }] }),
    )
    const { items } = await adapter.searchDocuments('周会')
    expect(items).toEqual([{
      provider: 'tencent-meeting',
      remoteDocumentId: 'rec1',
      title: '产品周会',
      sourceUrl: null,
      updatedAt: new Date(1759000000 * 1000).toISOString(),
      ownerName: '张三',
    }])
  })
})

// ── service 集成（真实 DocumentImportService → 适配器 → 假 CLI）────────────

describe('tencent-meeting 经 DocumentImportService', () => {
  it('未配置 tmeet → 422 IMPORT_CONNECTION_REQUIRED', async () => {
    const { imports } = await createHarness(null)
    await expect(imports.listAllDocuments('tencent-meeting')).rejects.toMatchObject({
      code: 'IMPORT_CONNECTION_REQUIRED',
      statusCode: 422,
    })
  })

  it('未登录 → 422 IMPORT_CONNECTION_REQUIRED，提示去数据源页连接腾讯会议', async () => {
    const cli = await writeFakeTmeetCli({ authOk: false })
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    const error = await imports.listAllDocuments('tencent-meeting').catch((e: unknown) => e) as ImportServiceError
    expect(error).toBeInstanceOf(ImportServiceError)
    expect(error.code).toBe('IMPORT_CONNECTION_REQUIRED')
    expect(error.message).toContain('腾讯会议')
    expect(error.message).toContain('数据源页')
  })

  it('真实纯文本已登录态（Logged in + UserName）通过授权门禁——回归：此前被判未授权导致导入 422', async () => {
    const cli = await writeFakeTmeetCli({ authOk: true })
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    // 不抛 422 即通过门禁（列表内容另测）
    const listed = await imports.listAllDocuments('tencent-meeting')
    expect(listed.items.length).toBeGreaterThan(0)
  })

  it('列举：分页拉全、缓存回显、imported 标记在 commit 后翻为 true', async () => {
    const cli = await writeFakeTmeetCli()
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    const listed = await imports.listAllDocuments('tencent-meeting')
    expect(listed.items.map((item) => item.remoteDocumentId)).toEqual(['rec1', 'rec-empty', 'rec2'])
    expect(listed.items[0]).toMatchObject({
      provider: 'tencent-meeting',
      origin: 'record',
      title: '产品周会',
      ownerName: '张三',
      wikiSpaceName: null,
      imported: false,
    })
    // 翻页参数透传到 CLI
    const calls = await cli.callLog()
    expect(calls.some((line) => line.includes('record search') && line.includes('--page-token pg2'))).toBe(true)
    expect(calls.some((line) => line.includes('--page-size 30'))).toBe(true)

    // 缓存回显（cachedOnly 不再打 CLI）
    const before = (await cli.callLog()).length
    const cached = imports.getCachedList('tencent-meeting')
    expect(cached?.items).toHaveLength(3)
    expect((await cli.callLog()).length).toBe(before)
  })

  it('列举只查最近 30 天（传了时间范围，不吃 CLI 的默认值）', async () => {
    const cli = await writeFakeTmeetCli()
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    await imports.listAllDocuments('tencent-meeting')
    const calls = await cli.callLog()
    const search = calls.find((line) => line.includes('record search')) ?? ''
    expect(search).toContain('--start')
    expect(search).toContain('--end')
  })

  it('往前翻历史：窗口合并进缓存，整段没有录制就标 exhausted', async () => {
    const cli = await writeFakeTmeetCli()
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    await imports.listAllDocuments('tencent-meeting')
    const older = await imports.listOlderDocuments('tencent-meeting', undefined, '2025-09-01T00:00:00.000Z')
    // 假 CLI 不看时间范围，两次翻页都返回；合并后按编号去重，不会变多。
    expect(older.items.map((item) => item.remoteDocumentId)).toEqual(['rec1', 'rec-empty', 'rec2'])
    expect(older.added).toBe(0)
    const calls = await cli.callLog()
    expect(calls.some((line) => line.includes('record search') && line.includes('--end 2025-09-01'))).toBe(true)
  })

  it('preview + commit：纪要/待办/参会人/转写落成一篇 Room 文档', async () => {
    const cli = await writeFakeTmeetCli()
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    const roomId = `room-${Math.random().toString(36).slice(2, 10)}`
    const preview = await imports.preview('tencent-meeting', 'rec1')
    expect(preview.title).toBe('产品周会')
    expect(preview.bodyExcerpt).toBeTruthy()
    const runId = preview.runId
    const result = await imports.commitToRoom({ runId, roomId })
    expect(result.documentId).toBeTruthy()
    const after = await imports.listAllDocuments('tencent-meeting', undefined, 'delta')
    // delta 不可用回退全量；rec1 已导入标记为 true
    expect(after.items.find((item) => item.remoteDocumentId === 'rec1')?.imported).toBe(true)
    expect(after.items.find((item) => item.remoteDocumentId === 'rec2')?.imported).toBe(false)
  })

  it('空录制（内容全空）导入 → IMPORT_CONTENT_EMPTY（批量按跳过处理）', async () => {
    const cli = await writeFakeTmeetCli()
    cleanups.push(cli.cleanup)
    const { imports } = await createHarness(cli.config)
    await expect(imports.preview('tencent-meeting', 'rec-empty')).rejects.toMatchObject({
      code: 'IMPORT_CONTENT_EMPTY',
      statusCode: 422,
    })
  })
})
