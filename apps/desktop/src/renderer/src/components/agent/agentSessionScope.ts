import type { AgentSession } from '@nxcore/agent-contract'

/** 工作台自己管的对话（项目对话、总助手对话）在网关里用的页面名都从这个前缀开始。 */
export const SCOPED_CONVERSATION_PAGE_LABEL_PREFIX = 'FA '

export const AGENT_SESSION_KEY_BASE = 'nxcore-ce:agent-session'

/**
 * 会话作用域。缺省是全局那一份对话；工作台自己的对话传 session，会话就归到这个页面名下面。
 * 按项目分开的对话（FA 工作台的项目对话区）再带上项目编号；不归属任何一个项目的对话（总助手）给 null。
 */
export interface AgentSessionScope {
  /** 存会话编号用的键。作用域不同的对话互不串。 */
  key: string
  /** 这个作用域里的会话都归在哪个页面名下面；roomId 是它们归属的 Room，不归属任何一个的给 null。 */
  session: { pageLabel: string; roomId: string | null }
  /** 给 false 时这段对话的运行不写记忆。每一轮都带着会过期的数据（当天的工作台数据）时不该记下来。 */
  captureMemory?: boolean
}

export function sessionScopeKey(scope?: AgentSessionScope | null): string {
  return scope?.key ?? 'global'
}

/** 存会话编号的键前缀。全局沿用原来的键，老数据照常认得出。 */
export function sessionStorageKeyBase(scope?: AgentSessionScope | null): string {
  return scope ? `${AGENT_SESSION_KEY_BASE}:${scope.key}` : AGENT_SESSION_KEY_BASE
}

/** 列会话时的参数。全局列全部；别的作用域只列这个页面名、这个 Room 的。 */
export function sessionListQuery(
  scope?: AgentSessionScope | null,
): [string | undefined, string | null | undefined] {
  return scope ? [scope.session.pageLabel, scope.session.roomId] : [undefined, undefined]
}

/** 建会话时写的页面名和 Room。全局不带 Room；别的作用域带上自己的。 */
export function sessionCreateTarget(scope?: AgentSessionScope | null): { pageLabel: string; roomId: string | null } {
  return scope
    ? { pageLabel: scope.session.pageLabel, roomId: scope.session.roomId }
    : { pageLabel: 'Agent', roomId: null }
}

/**
 * 哪些会话算这个作用域里用户的对话。远程命令和 AI 后台任务不算。
 * 全局作用域不列工作台自己管的对话：归在某个 Room 下的（项目对话），和页面名带着工作台前缀的（总助手对话），
 * 它们只在工作台里显示。
 */
export function isUserSession(
  session: Pick<AgentSession, 'pageLabel' | 'roomId'>,
  scope?: AgentSessionScope | null,
): boolean {
  if (session.pageLabel === 'Remote Agent' || session.pageLabel.startsWith('AI ')) return false
  if (scope) return session.roomId === scope.session.roomId && session.pageLabel === scope.session.pageLabel
  return !session.roomId && !session.pageLabel.startsWith(SCOPED_CONVERSATION_PAGE_LABEL_PREFIX)
}
