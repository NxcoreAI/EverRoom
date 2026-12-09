import type { Translate } from '@/i18n/LocaleContext'
import type { DisplayAgentToolCall } from '@/fa-workbench/agent/agentRunActivity'
import { faMd } from '../brief'

export type FaChatOutputKind = 'document' | 'file'

/** 助手在这一轮里生成的东西：一篇云文档，或一个文件（Word、Excel、PPT、PDF）。 */
export interface FaChatOutput {
  key: string
  kind: FaChatOutputKind
  id: string
  title: string
  /** 云文档所在的项目。工具结果里带了才有；项目对话里缺省就是本项目。 */
  roomId?: string | null
}

type ToolLike = Pick<DisplayAgentToolCall, 'id' | 'runId' | 'name' | 'status' | 'result'>

const FILE_TOOLS = new Set([
  'context_room_office_create',
  'context_room_sheets_create',
  'context_room_slides_create',
  'office_create',
  'sheets_create',
  'word_export_pdf',
])
const DOCUMENT_TOOL = 'context_room_write_commit'
const OUTPUT_PREFIX = 'fa://'

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return record(JSON.parse(value))
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** 工具结果里带结构化内容的那一层：details、structuredContent、根对象，或第一段文本。 */
function payloadOf(result: unknown): Record<string, unknown> | null {
  const root = record(result)
  if (!root) return null
  const firstText = Array.isArray(root.content)
    ? root.content.map((item) => record(item)).find((item) => typeof item?.text === 'string')?.text
    : undefined
  for (const value of [root.details, root.structuredContent, root, firstText]) {
    const candidate = record(value)
    if (!candidate) continue
    if (
      candidate.fileEntryId !== undefined || candidate.fileId !== undefined || candidate.docId !== undefined
      || candidate.documentId !== undefined
    ) return candidate
  }
  return null
}

function outputOfTool(tool: ToolLike): FaChatOutput | null {
  if (tool.status !== 'completed') return null
  const payload = payloadOf(tool.result)
  if (!payload) return null
  const fileId = text(payload.fileEntryId) ?? text(payload.fileId)
  if (FILE_TOOLS.has(tool.name) && fileId) {
    return { key: `file:${tool.id}`, kind: 'file', id: fileId, title: text(payload.originalName) ?? fileId }
  }
  const navigation = record(payload.navigation)
  const documentId = text(payload.docId) ?? text(navigation?.objectId)
  if (tool.name === DOCUMENT_TOOL && documentId) {
    const roomId = text(payload.roomId)
    return {
      key: `doc:${tool.id}`,
      kind: 'document',
      id: documentId,
      title: text(navigation?.title) ?? documentId,
      ...(roomId ? { roomId } : {}),
    }
  }
  return null
}

/** 每一轮对话里助手生成的东西，按工具完成的先后排；同一个东西只算一次。 */
export function outputsOfTools(tools: ToolLike[]): Map<string, FaChatOutput[]> {
  const byRun = new Map<string, FaChatOutput[]>()
  for (const tool of tools) {
    const output = outputOfTool(tool)
    if (!output) continue
    const list = byRun.get(tool.runId) ?? []
    if (!list.some((item) => item.kind === output.kind && item.id === output.id)) list.push(output)
    byRun.set(tool.runId, list)
  }
  return byRun
}

/** 合并两份产物清单（工具结果认出来的、主进程通知的），同一个东西只留一条，先出现的在前。 */
export function mergeOutputs(...lists: FaChatOutput[][]): FaChatOutput[] {
  const merged: FaChatOutput[] = []
  for (const list of lists) {
    for (const output of list) {
      if (!merged.some((item) => item.kind === output.kind && item.id === output.id)) merged.push(output)
    }
  }
  return merged
}

/**
 * 站内链接：fa://document/[<项目编号>/]<文档编号>、fa://file/<文件编号>/<文件名>。
 * 文档链接带上项目编号时，首页的对话也能打开别的项目里的文档。
 */
export function outputHref(output: FaChatOutput): string {
  if (output.kind === 'document') {
    const room = output.roomId ? `${encodeURIComponent(output.roomId)}/` : ''
    return `${OUTPUT_PREFIX}document/${room}${encodeURIComponent(output.id)}`
  }
  return `${OUTPUT_PREFIX}file/${encodeURIComponent(output.id)}/${encodeURIComponent(output.title)}`
}

export function parseOutputHref(href: string): FaChatOutput | null {
  const match = href.startsWith(OUTPUT_PREFIX) ? /^fa:\/\/(document|file)\/(.+)$/u.exec(href) : null
  if (!match) return null
  const decode = (value: string): string | null => {
    try {
      return decodeURIComponent(value)
    } catch {
      return null
    }
  }
  const kind = match[1] as FaChatOutputKind
  // 斜杠两边各解码一次：文件链接的后一段是文件名；文档链接的后一段是文档编号，前一段是项目编号。
  const slash = match[2]!.indexOf('/')
  const first = decode(slash < 0 ? match[2]! : match[2]!.slice(0, slash))
  const rest = slash < 0 ? null : decode(match[2]!.slice(slash + 1))
  if (kind === 'file') {
    return first && rest ? { key: `link:file:${first}`, kind, id: first, title: rest } : null
  }
  // 文档链接只有一段时只有文档编号，项目由这段对话自己决定。
  if (slash < 0) return first ? { key: `link:document:${first}`, kind, id: first, title: first } : null
  return first && rest ? { key: `link:document:${rest}`, kind, id: rest, title: rest, roomId: first } : null
}

/** 对话里列出这一轮生成的东西，写成一串链接。 */
export function outputsMarkdown(outputs: FaChatOutput[], t: Translate): string {
  if (!outputs.length) return ''
  return `${t('faWorkbench:chat.outputs')}${outputs
    .map((output) => `[${faMd(output.title)}](<${outputHref(output)}>)`)
    .join('、')}`
}
