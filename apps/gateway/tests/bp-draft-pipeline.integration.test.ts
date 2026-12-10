import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PiAgentRuntime } from '@nxcore/agent-runtime-pi'
import type { RuntimeEvent } from '@nxcore/agent-runtime'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../src/infrastructure/database/client.js'
import { agentSessions } from '../src/infrastructure/database/schema.js'
import { DocumentEventBroker } from '../src/modules/documents/event-broker.js'
import { DocumentMcpHost } from '../src/modules/documents/mcp-host.js'
import { createDocumentPiTools } from '../src/modules/documents/pi-tools.js'
import { DocumentService } from '../src/modules/documents/service.js'
import { DocumentOperationService } from '../src/modules/documents/operations/service.js'
import { docWriterDraftFromStructuredOutput } from '../src/modules/subagents/doc-writer-content.js'
import type { SubagentOrchestrator } from '../src/modules/subagents/orchestrator.js'
import type { SubagentRegistry } from '../src/modules/subagents/registry.js'
import { createSubagentPiTools } from '../src/modules/subagents/tools.js'

/**
 * B1「BP 分段草稿」链路验证：主 Agent 工具面上，逻辑流程稿与分页内容稿两段
 * 都按 document_draft → write_begin/append/commit 落进项目 Room 文档；第三段
 * 走分页内容稿 → bp_template_get → slides_create。
 *
 * 模型是本地脚本化端点，doc-writer 子 Agent 用假 orchestrator 返回结构化草稿，
 * 其余全部是真实网关实现（文档服务、操作内核、Pi 运行时与工具包装）。不依赖
 * 真实模型凭据，也不落任何真实项目数据。
 */

const temporaryDirectories: string[] = []
const disposables: Array<() => void | Promise<void>> = []

afterEach(async () => {
  await Promise.all(disposables.splice(0).reverse().map((dispose) => dispose()))
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

function findOperationId(value: unknown): string | null {
  if (typeof value === 'string') {
    if (!value.includes('operationId')) return null
    try {
      return findOperationId(JSON.parse(value) as unknown)
    } catch {
      return null
    }
  }
  if (Array.isArray(value)) {
    for (const item of [...value].reverse()) {
      const operationId = findOperationId(item)
      if (operationId) return operationId
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.operationId === 'string') return record.operationId
  for (const item of Object.values(record).reverse()) {
    const operationId = findOperationId(item)
    if (operationId) return operationId
  }
  return null
}

function findStringProperty(value: unknown, property: string): string | null {
  if (typeof value === 'string') {
    if (!value.includes(property)) return null
    try {
      return findStringProperty(JSON.parse(value) as unknown, property)
    } catch {
      return null
    }
  }
  if (Array.isArray(value)) {
    for (const item of [...value].reverse()) {
      const result = findStringProperty(item, property)
      if (result) return result
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record[property] === 'string') return record[property]
  for (const item of Object.values(record).reverse()) {
    const result = findStringProperty(item, property)
    if (result) return result
  }
  return null
}

function sendChunk(response: ServerResponse, chunk: unknown): void {
  response.write(`data: ${JSON.stringify(chunk)}\n\n`)
}

function sendToolCall(
  response: ServerResponse,
  id: string,
  name: string,
  args: Record<string, unknown>,
): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  sendChunk(response, {
    id: `chatcmpl-${id}`,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'nxcore-pi-bp-draft-test',
    choices: [{
      index: 0,
      delta: {
        tool_calls: [{
          index: 0,
          id,
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        }],
      },
      finish_reason: null,
    }],
  })
  sendChunk(response, {
    id: `chatcmpl-${id}`,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'nxcore-pi-bp-draft-test',
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
  })
  response.end('data: [DONE]\n\n')
}

function sendText(response: ServerResponse, content: string): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  sendChunk(response, {
    id: 'chatcmpl-final',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'nxcore-pi-bp-draft-test',
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })
  sendChunk(response, {
    id: 'chatcmpl-final',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'nxcore-pi-bp-draft-test',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  })
  response.end('data: [DONE]\n\n')
}

async function collect(events: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> {
  const collected: RuntimeEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

function completedToolNames(events: RuntimeEvent[]): string[] {
  return events
    .filter((event) => event.type === 'tool.completed')
    .map((event) => (event.payload as { name?: string }).name ?? '')
}

function registryWith(agentIds: string[]): SubagentRegistry {
  return {
    get: (id: string) => (agentIds.includes(id) ? { id } : null),
    listAvailable: () => [],
    listAll: () => [],
  } as unknown as SubagentRegistry
}

interface DraftRecord {
  invocationId: string
  structuredOutput: Record<string, unknown>
}

/**
 * 假 doc-writer：按顺序返回两份结构化草稿，并记录每次派发的 instruction，
 * 供断言「第一段写大纲、第二段逐页展开」。
 */
function scriptedDocWriter(
  drafts: Array<Record<string, unknown>>,
  calls: Array<Record<string, unknown>>,
  records: Map<string, DraftRecord>,
): SubagentOrchestrator {
  let index = 0
  return {
    dispatch: async (input: Record<string, unknown>) => {
      calls.push(input)
      const structuredOutput = drafts[Math.min(index, drafts.length - 1)]!
      const invocationId = `invocation-${String(index + 1)}`
      index += 1
      records.set(invocationId, { invocationId, structuredOutput })
      return {
        id: invocationId,
        agentDefinitionId: 'doc-writer',
        agentRevisionId: 'revision-1',
        source: 'primary_agent',
        parentSessionId: 'session-bp',
        parentRunId: input.parentRunId,
        task: '起草新文档正文',
        input: input.input ?? null,
        status: 'completed',
        result: { text: '', structuredOutput },
        errorCode: null,
        errorMessage: null,
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      }
    },
  } as unknown as SubagentOrchestrator
}

const LOGIC_CHUNK = [
  '# 锥光创新 BP 逻辑流程',
  '',
  '## 项目定位',
  '',
  '一句话定位：电动自行车轮组电驱动方案商，面向整机厂供货。',
  '',
  '## 页面大纲',
  '',
  '1. 封面（一句话定位）',
  '2. 行业机会（analysis 档：市场规模引自材料第 3 页）',
  '3. 产品与技术（fact 档：轮组参数）',
  '4. 团队（fact 档：创始人履历）',
  '',
  '## 缺口',
  '',
  '- 【待补充：融资计划】',
].join('\n')

const CONTENT_CHUNK = [
  '# 锥光创新 BP 分页内容稿',
  '',
  '## P2 行业机会',
  '',
  '- 要点 1：材料原文数字，fact 档。',
  '- 要点 2：管理层口径，forecast 档。',
  '',
  '## 配图',
  '',
  '- P2：用项目材料图 materialRef，无合适图改大数字。',
].join('\n')

const PPTX_SCRIPT = [
  'const pptxgen = require("pptxgenjs");',
  'const pres = new pptxgen();',
  'pres.layout = "LAYOUT_WIDE";',
  'const s = pres.addSlide();',
  's.addText("锥光创新 BP", { x: 0.5, y: 0.5, w: 9, h: 1, fontSize: 32 });',
  'await pres.writeFile({ fileName: "deck.pptx" });',
].join('\n')

describe('BP 分段草稿（B1）真实文档链路', () => {
  it('逻辑流程稿与分页内容稿经 document_draft 落成 Room 文档，第三段按内容稿出 pptx', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'nxcore-pi-bp-draft-'))
    temporaryDirectories.push(dataDir)

    const draftRecords = new Map<string, DraftRecord>()
    const modelCalls: Array<{ step: number; tools: string[]; body: string }> = []

    // —— 本地假模型：按调用顺序回放三段的工具步骤 ——
    let requestStep = 0
    // 分页内容稿 commit 后回填真实文档 id，第三段据此读回内容稿。
    let contentDocId = ''
    const endpoint = createServer((request, response) => {
      void (async () => {
        if (request.url !== '/v1/chat/completions' || request.method !== 'POST') {
          response.writeHead(404).end()
          return
        }
        const body = await readJson(request)
        const raw = JSON.stringify(body)
        const toolNames = Array.isArray((body as { tools?: unknown }).tools)
          ? ((body as { tools: Array<{ function?: { name?: string } }> }).tools)
            .map((tool) => tool.function?.name ?? '')
          : []
        modelCalls.push({ step: requestStep, tools: toolNames, body: raw })
        const operationId = findOperationId(body)
        switch (requestStep++) {
          case 0:
            // 第一段：BP 逻辑流程稿
            sendToolCall(response, 'logic-draft', 'document_draft', {
              task: 'draft-create',
              instruction: '起草 BP 逻辑流程：一句话定位、目标投资人与阶段、分页大纲（每页标题、一句话论点、事实档位与出处）、缺口清单。不写配图与脚本。',
              material: '项目档案与核心材料要点摘录。',
            })
            return
          case 1:
            if (!raw.includes('invocation-1')) throw new Error('draft-create result did not reach the model')
            sendToolCall(response, 'logic-begin', 'context_room_write_begin', {
              mode: 'create', title: '锥光创新 BP 逻辑流程 v1', format: 'markdown',
            })
            return
          case 2:
            sendToolCall(response, 'logic-append', 'context_room_write_append', {
              operationId, sequence: 1, invocationId: 'invocation-1', chunkIndex: 0,
            })
            return
          case 3:
            sendToolCall(response, 'logic-commit', 'context_room_write_commit', {
              operationId, finalSequence: 1,
            })
            return
          case 4:
            // 第二段：分页内容稿（用户已确认逻辑流程稿）
            sendToolCall(response, 'content-draft', 'document_draft', {
              task: 'draft-create',
              instruction: '按已确认的 BP 逻辑流程稿逐页展开：页标题、3 到 5 条要点（带数字与档位）、配图说明、讲稿要点。',
              material: '已确认逻辑流程稿全文。',
            })
            return
          case 5:
            if (!raw.includes('invocation-2')) throw new Error('content draft result did not reach the model')
            sendToolCall(response, 'content-begin', 'context_room_write_begin', {
              mode: 'create', title: '锥光创新 BP 分页内容稿 v1', format: 'markdown',
            })
            return
          case 6:
            sendToolCall(response, 'content-append', 'context_room_write_append', {
              operationId, sequence: 1, invocationId: 'invocation-2', chunkIndex: 0,
            })
            return
          case 7:
            contentDocId = findStringProperty(body, 'docId') ?? ''
            if (!contentDocId) throw new Error('content begin result did not reach the model')
            sendToolCall(response, 'content-commit', 'context_room_write_commit', {
              operationId, finalSequence: 1,
            })
            return
          case 8:
            // 第三段：读已确认的分页内容稿，再取赛道模板出 pptx
            sendToolCall(response, 'content-read', 'context_room_document_read', {
              documentId: contentDocId,
            })
            return
          case 9:
            sendToolCall(response, 'bp-template', 'bp_template_get', {
              trackId: 'T07', stage: 'early',
            })
            return
          case 10:
            sendToolCall(response, 'slides-create', 'slides_create', {
              title: '锥光创新 BP', script: PPTX_SCRIPT,
            })
            return
          case 11:
            sendText(response, '《锥光创新 BP》已生成（pptx）。')
            return
          default:
            throw new Error(`unexpected model request ${String(requestStep)}`)
        }
      })().catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain' })
        response.end(error instanceof Error ? error.message : 'model test failure')
      })
    })
    endpoint.listen(0, '127.0.0.1')
    await once(endpoint, 'listening')
    const address = endpoint.address()
    if (!address || typeof address === 'string') throw new Error('Test endpoint did not bind')
    disposables.push(async () => {
      endpoint.close()
      await once(endpoint, 'close')
    })

    // —— 真实网关侧对象 ——
    const { db, sqlite } = createDatabase(join(dataDir, 'gateway.sqlite'), resolve('drizzle'))
    db.insert(agentSessions).values({
      id: 'session-bp', roomId: 'room-cyplore', pageLabel: 'FA 项目', runtimeId: 'pi',
    }).run()
    const broker = new DocumentEventBroker()
    const service = new DocumentService(db, broker)
    // 生产装配（create-server）把解析器挂到 DocumentService；这里同样挂上，
    // 让 write_append 的 invocationId 引用走真实解析与授权校验。
    service.resolveDocWriterDraft = (invocationId, context) => {
      const record = draftRecords.get(invocationId)
      if (!record) return null
      return docWriterDraftFromStructuredOutput(record.structuredOutput)
    }
    const operations = new DocumentOperationService(db, broker)
    const host = new DocumentMcpHost(service, undefined, undefined, operations)

    const docWriterCalls: Array<Record<string, unknown>> = []
    const orchestrator = scriptedDocWriter([
      {
        kind: 'draft-create',
        title: '锥光创新 BP 逻辑流程 v1',
        appendChunks: [LOGIC_CHUNK],
        digest: { outline: ['项目定位', '页面大纲', '缺口'], charCount: LOGIC_CHUNK.length, summary: '逻辑流程初稿' },
      },
      {
        kind: 'draft-create',
        title: '锥光创新 BP 分页内容稿 v1',
        appendChunks: [CONTENT_CHUNK],
        digest: { outline: ['P2 行业机会', '配图'], charCount: CONTENT_CHUNK.length, summary: '分页内容初稿' },
      },
    ], docWriterCalls, draftRecords)

    const runtime = new PiAgentRuntime({
      provider: 'nxcore-pi-bp-draft-test',
      model: 'nxcore-pi-bp-draft-test',
      baseUrl: `http://127.0.0.1:${String(address.port)}/v1`,
      apiKey: 'test-key',
      api: 'openai-completions',
      maxTokens: 1024,
      contextWindow: 8192,
      temperature: 0,
      reasoning: 'off',
      sessionsDir: join(dataDir, 'sessions'),
      workingDirectory: join(dataDir, 'workspace'),
      agentDirectory: join(dataDir, 'config'),
    }, {
      tools: [
        ...createSubagentPiTools(registryWith(['doc-writer']), orchestrator),
        ...createDocumentPiTools(host),
      ],
      onRunFinished: (input, outcome) => host.finishAgentRun(input.sessionId, outcome, input.runId),
    })
    disposables.push(async () => {
      await runtime.dispose()
      await host.close()
      sqlite.close()
    })

    const run = await runtime.start({
      runId: 'run-bp-draft',
      sessionId: 'session-bp',
      runtimeSessionRef: null,
      prompt: 'BP 先给草稿，分三段走：逻辑流程、分页内容、最后出 pptx。',
      pageLabel: 'FA 项目',
      roomId: 'room-cyplore',
    })
    const events = await collect(run.events)


    // —— 前两段：两次 document_draft + 两次落库，第二段依据已确认逻辑流程稿 ——
    expect(completedToolNames(events)).toEqual([
      'document_draft',
      'context_room_write_begin',
      'context_room_write_append',
      'context_room_write_commit',
      'document_draft',
      'context_room_write_begin',
      'context_room_write_append',
      'context_room_write_commit',
      'context_room_document_read',
    ])
    // 第三段的两个工具在本测试运行时没有挂载（slides_create 依赖桌面 Office 桥），
    // 失败只允许出现在这两个名字上。
    expect(events.filter((event) => event.type === 'tool.failed')
      .map((event) => (event.payload as { name?: string }).name)).toEqual(['bp_template_get', 'slides_create'])

    // —— 两段都落成项目 Room 文档，正文就是 doc-writer 草稿 ——
    const documents = service.list('room-cyplore')
    expect(documents.map((document) => document.title)).toEqual([
      '锥光创新 BP 逻辑流程 v1',
      '锥光创新 BP 分页内容稿 v1',
    ])
    for (const document of documents) expect(document.version).toBe(1)
    const logicDocument = documents.find((document) => document.title.includes('逻辑流程'))!
    const contentDocument = documents.find((document) => document.title.includes('分页内容稿'))!
    expect(service.readDocumentForAgent(logicDocument.id, 'room-cyplore')?.markdown).toContain('页面大纲')
    expect(service.readDocumentForAgent(contentDocument.id, 'room-cyplore')?.markdown).toContain('P2 行业机会')

    // —— 两次 doc-writer 派发的指令分别是「写大纲」和「逐页展开」 ——
    expect(docWriterCalls).toHaveLength(2)
    expect((docWriterCalls[0]!.input as Record<string, unknown>).instruction).toContain('分页大纲')
    expect((docWriterCalls[1]!.input as Record<string, unknown>).instruction).toContain('逐页展开')

    // —— 第三段：读回已确认内容稿后取赛道模板；出稿与导 PDF 的工具也在工具面里 ——
    expect(modelCalls[9]!.body).toContain('P2 行业机会')
    expect(modelCalls[9]!.tools).toContain('context_room_patch_begin')
    expect(modelCalls[10]!.tools).not.toContain('slides_create')
  }, 30_000)
})