import { parseAgentDocumentIntentResult } from '@/fa-workbench/agent/agentDocumentIntent'
import { parseAgentRoomSelectionResult } from '@/fa-workbench/agent/agentRoomSelection'
import type { DisplayAgentToolCall } from '@/fa-workbench/agent/agentRunActivity'

export interface FaChatProject {
  id: string
  title: string
}

/** 助手在等用户说清楚“哪个项目”。用户点了以后，原话就交给那个项目的对话。 */
export interface FaProjectRequest {
  toolId: string
  /** 用户当初说的那句话。 */
  prompt: string
  /** 助手理解出来的主题。它问“要不要写一篇关于某主题的文档”时有；它问“哪个项目”时没有。 */
  topic: string | null
  /** 可以交给的项目。 */
  projects: FaChatProject[]
}

type ToolLike = Pick<DisplayAgentToolCall, 'id' | 'runId' | 'name' | 'status' | 'result' | 'startedAt' | 'completedAt'>
type MessageLike = { runId: string; role: string; content: string; createdAt: string }

interface ParsedRequest {
  prompt: string
  topic: string | null
  /** 只能交给这些项目；null 表示都行。 */
  allowed: string[] | null
}

const REQUEST_TOOLS = new Set(['context_room_list', 'context_room_document_intent'])

/** 用户点过、取消过的“请选择”，按工具调用的编号记着。首页转交过去要离开对话区，回来时问过的那一句不该再问一遍。 */
const dismissedToolIds = new Set<string>()

export function dismissedRequests(): ReadonlySet<string> {
  return new Set(dismissedToolIds)
}

export function rememberDismissal(toolId: string): ReadonlySet<string> {
  dismissedToolIds.add(toolId)
  return dismissedRequests()
}

/** 清空记着的“请选择”。测试之间用。 */
export function resetDismissedRequests(): void {
  dismissedToolIds.clear()
}

// 每次渲染都会重扫工具结果，结果可能是很大的 JSON 文本；按工具对象缓存，工具进了终态就不再变。
const cache = new WeakMap<object, ParsedRequest | null>()

function parseRequest(tool: ToolLike): ParsedRequest | null {
  if (cache.has(tool)) return cache.get(tool)!
  let parsed: ParsedRequest | null = null
  if (tool.status === 'completed') {
    if (tool.name === 'context_room_list') {
      const result = parseAgentRoomSelectionResult(tool.result)
      if (result) {
        const allowed = result.pendingIntent?.allowedRoomIds.length
          ? result.pendingIntent.allowedRoomIds
          : result.rooms.length ? result.rooms.map((room) => room.id) : null
        parsed = { prompt: result.pendingIntent?.originalPrompt ?? '', topic: null, allowed }
      }
    } else if (tool.name === 'context_room_document_intent') {
      const result = parseAgentDocumentIntentResult(tool.result)
      if (result) {
        parsed = {
          prompt: result.originalPrompt,
          topic: result.topic,
          allowed: result.pendingIntent?.allowedRoomIds.length ? result.pendingIntent.allowedRoomIds : null,
        }
      }
    }
  }
  cache.set(tool, parsed)
  return parsed
}

function timestamp(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

/** 最新的一次“等用户说清楚哪个项目”。用户后来又说了别的，或者已经点过、取消过，就不算了。 */
export function findPendingProjectRequest(
  tools: ToolLike[],
  messages: MessageLike[],
  dismissedToolIds: ReadonlySet<string>,
  projects: FaChatProject[],
): FaProjectRequest | null {
  const latest = tools
    .filter((tool) => REQUEST_TOOLS.has(tool.name) && tool.status === 'completed')
    .sort((left, right) => timestamp(right.completedAt ?? right.startedAt) - timestamp(left.completedAt ?? left.startedAt))[0]
  if (!latest || dismissedToolIds.has(latest.id)) return null
  const parsed = parseRequest(latest)
  if (!parsed) return null
  const completedAt = timestamp(latest.completedAt ?? latest.startedAt)
  if (messages.some((message) => message.role === 'user' && timestamp(message.createdAt) > completedAt)) return null
  // 转过去的是用户看得见的那句话：工具结果里的原话可能还带着界面附加的背景数据。
  const shown = [...messages].reverse().find((message) => message.role === 'user' && message.runId === latest.runId)?.content.trim()
  const prompt = shown || parsed.prompt
  if (!prompt) return null
  // 助手点的候选里没有工作台的项目时（比如点的都是投资人），还是把项目都列出来让用户选。
  const allowed = parsed.allowed ? projects.filter((project) => parsed.allowed!.includes(project.id)) : projects
  return {
    toolId: latest.id,
    prompt,
    topic: parsed.topic,
    projects: allowed.length ? allowed : projects,
  }
}

/**
 * 这句话是不是只跟一个项目有关：提到了项目名单里的名字，而且只提到一个。
 * 一个都没提到，或者提到了两个以上（要跨项目比较），都返回 null，由首页自己回答。
 * 一个项目的名字套着另一个项目的名字时（“星析”和“星析科技”）算一个：提到长的那个，短的也跟着命中了。
 */
export function onlyProjectMentioned(prompt: string, projects: FaChatProject[]): FaChatProject | null {
  const mentioned = projects
    .filter((project) => project.title.trim().length >= 2 && prompt.includes(project.title.trim()))
    .map((project) => ({ ...project, title: project.title.trim() }))
  const distinct = mentioned.filter((project) => !mentioned.some((other) => other.title.length > project.title.length && other.title.includes(project.title)))
  return distinct.length === 1 ? distinct[0]! : null
}
