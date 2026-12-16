import type {
  AgentContextUsage,
  AgentEvent,
  AgentActiveDocumentContext,
  AgentFileAttachment,
  AgentMessage,
  AgentModelPreference,
  AgentPermissionMode,
  AgentPermissionModeState,
  AgentRoomReference,
  AgentSession,
  AgentSessionLink,
  AgentSessionSnapshot,
  CreateAgentSessionLinkInput,
} from '@nxcore/agent-contract'
import { createVersionedLocalStorageStore } from '@nxcore/migration-kit/local'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { AgentApprovalDecision } from '../../../../shared/sources'

import {
  createAgentRunActivityAccumulator,
  foldAgentRunActivityEvent,
  foldAgentRunActivityEvents,
  mergeAgentToolEvent,
  reduceAgentContextState,
  reduceAgentRunEvents,
  snapshotAgentRunActivity,
  type AgentRunActivity,
  type AgentRunActivityAccumulator,
  type DisplayAgentToolCall,
  type DisplayAgentToolStatus,
  type ReducedAgentRunEvents,
} from './agentRunActivity'
import { buildAgentRunContext } from './agentRunContext'
import {
  isUserSession,
  sessionStorageKeyBase,
  sessionCreateTarget,
  sessionListQuery,
  sessionScopeKey,
  type AgentSessionScope,
} from './agentSessionScope'
import type { MentionedAgent, MentionedItem } from './agentMentions'
import { plainTextFromMarkdown } from './agentTextUtils'
import {
  applyShellApprovalEvent,
  isStaleApprovalError,
  reducePendingShellApprovals,
  type PendingShellApproval,
} from './agentShellApprovals'

export { mergeAgentToolEvent, reduceAgentRunEvents } from './agentRunActivity'
export type {
  AgentRunActivity,
  DisplayAgentToolCall,
  DisplayAgentToolStatus,
  ReducedAgentRunEvents,
} from './agentRunActivity'

export interface DisplayAgentMessage extends AgentMessage {
  streaming?: boolean
  /** 展示用：发送时 @ 点名的本机 Agent 名字，不落库，重载后消失。 */
  referencedAgentNames?: string[]
  /** 展示用：发送时 @ 的全部条目（含 Room/文件/对话记录），供消息区点击跳转；不落库。 */
  mentions?: MentionedItem[]
}

export function mergePendingAgentMessages(
  messages: DisplayAgentMessage[],
  pendingMessages: DisplayAgentMessage[],
): DisplayAgentMessage[] {
  if (pendingMessages.length === 0) return messages
  return [...messages, ...pendingMessages.filter((message) => !messages.some((existing) => (
    existing.id === message.id
    || (existing.runId === message.runId && existing.role === message.role && existing.content === message.content)
  )))]
}

export function removeAgentRunMessages(
  messages: DisplayAgentMessage[],
  runId: string,
): DisplayAgentMessage[] {
  return messages.filter((message) => message.runId !== runId)
}

/** run 进行中提交的消息：冻结发送参数排队，run 终态后由 flush effect 逐条发出。 */
export interface QueuedAgentSubmission {
  id: string
  prompt: string
  /** 排队时所属会话：允许运行中切会话后，不能把 A 的排队消息发进 B。 */
  sessionId?: string | null
  /** 用户可见文案（技术指令排队时保留人话气泡）。 */
  displayPrompt?: string
  selectedText?: string
  selectedRoomId?: string
  activeDocument?: AgentActiveDocumentContext | null
  attachments?: AgentFileAttachment[]
  referencedConversationId?: string
  mentionedAgents?: MentionedAgent[]
  mentions?: MentionedItem[]
  noteCards?: Array<{ excerpt: string; note: string; title?: string }>
  displayContent?: string
}

const SESSION_KEY_VERSION = 2
/** 流式事件合并节拍：10fps 足够顺滑，同时把长对话的渲染负载压下来。 */
const AGENT_EVENT_FLUSH_MS = 100
const MODEL_PREFERENCE_STORAGE_KEY = 'nxcore-ce:agent-model-preference:v1'

function readStoredModelPreference(): AgentModelPreference {
  try {
    const raw = localStorage.getItem(MODEL_PREFERENCE_STORAGE_KEY)
    return raw === 'primary' || raw === 'lite' ? raw : 'smart'
  } catch {
    return 'smart'
  }
}

function persistModelPreference(tier: AgentModelPreference): void {
  try {
    localStorage.setItem(MODEL_PREFERENCE_STORAGE_KEY, tier)
  } catch {
    // localStorage 不可用时仅本次会话生效。
  }
}

const CHANNEL_PREFERENCE_STORAGE_KEY = 'nxcore-ce:agent-channel-preference:v1'

function readStoredChannelAgentId(): string | null {
  try {
    return localStorage.getItem(CHANNEL_PREFERENCE_STORAGE_KEY) || null
  } catch {
    return null
  }
}

function persistChannelAgentId(agentId: string | null): void {
  try {
    if (agentId) localStorage.setItem(CHANNEL_PREFERENCE_STORAGE_KEY, agentId)
    else localStorage.removeItem(CHANNEL_PREFERENCE_STORAGE_KEY)
  } catch {
    // localStorage 不可用时仅本次会话生效。
  }
}
// pre-v2 世代用复数 key 存 per-page map（keyBase 不同，框架走不到），
// 认领时框架外兜底一次：取任一会话 id 作为当前选择。
const LEGACY_SESSION_STORAGE_KEY = 'nxcore-ce:agent-sessions:v1'

function createSessionStore(scope?: AgentSessionScope | null) {
  return createVersionedLocalStorageStore<string>({
    keyBase: sessionStorageKeyBase(scope),
    version: SESSION_KEY_VERSION,
    adoptBaseline: () => '',
    fallback: '',
    migrations: [],
  })
}

function readLegacySession(): string | null {
  try {
    const legacy = localStorage.getItem(LEGACY_SESSION_STORAGE_KEY)
    if (!legacy) return null
    const value: unknown = JSON.parse(legacy)
    if (!value || typeof value !== 'object') return null
    const record = value as Record<string, unknown>
    if (typeof record.global === 'string') return record.global
    return Object.values(record).find((sessionId): sessionId is string => typeof sessionId === 'string') ?? null
  } catch {
    return null
  }
}

function readStoredSession(scope?: AgentSessionScope | null): string | null {
  try {
    const stored = createSessionStore(scope).get()
    // 只认全局那份的老键；项目作用域是新的，没有老数据可认。
    return stored || (scope ? null : readLegacySession())
  } catch {
    return null
  }
}

function storeSession(scope: AgentSessionScope | null | undefined, sessionId: string | null): void {
  try {
    const store = createSessionStore(scope)
    if (sessionId) store.set(sessionId)
    else store.clear()
  } catch {
    // Session persistence is optional when browser storage is unavailable.
  }
}

function requestErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

/** 网关兜底标题 = run.accepted prompt 截 48 字（与网关 service 同源）；仅当权威标题仍等于兜底值才允许 AI 替换。 */
export function isAutoFallbackTitle(serverTitle: string | null | undefined, acceptedPrompt: string): boolean {
  return serverTitle?.trim() === acceptedPrompt.slice(0, 48).trim()
}

/**
 * scope 缺省是全局那一份对话。按项目分开的对话传 scope：会话编号按作用域分开存，
 * 只列出并新建这个作用域自己的会话。pageLabel 和 roomId 仍用于运行上下文。
 */
export function useAgentSession(
  pageLabel: string,
  roomId: string | null,
  rooms: AgentRoomReference[],
  scope?: AgentSessionScope | null,
) {
  const { locale, t } = useLocale()
  // 桌面端给的通道对象在应用运行期间不会换，只在挂载时取一次。
  // 逐次渲染重取的话，遇到每次取都返回新对象的通道（验证页的 mock 就是这样），
  // 以它为依赖的挂载副作用会每次渲染都重跑，界面陷入无限刷新。
  const [api] = useState(() => window.nxcore?.agent)
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [sessions, setSessions] = useState<AgentSession[]>([])
  const [currentSession, setCurrentSession] = useState<AgentSession | null>(null)
  const [sessionLinks, setSessionLinks] = useState<AgentSessionLink[]>([])
  const [messages, setMessages] = useState<DisplayAgentMessage[]>([])
  const [toolCallsByRun, setToolCallsByRun] = useState<Record<string, DisplayAgentToolCall[]>>({})
  const [activityByRun, setActivityByRun] = useState<Record<string, AgentRunActivity>>({})
  const [runStartedAtByRun, setRunStartedAtByRun] = useState<Record<string, string>>({})
  const [runCompletedAtByRun, setRunCompletedAtByRun] = useState<Record<string, string>>({})
  const [reasoningByRun, setReasoningByRun] = useState<Record<string, string>>({})
  const [agentIdByRun, setAgentIdByRun] = useState<Record<string, string>>({})
  const [activeRunId, setActiveRunId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [scopeReady, setScopeReady] = useState(false)
  const [displayTitle, setDisplayTitle] = useState('')
  const [sending, setSending] = useState(false)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 用户主动停止的 run：卡片据此显示真实终态，不再永远「生成中…」。 */
  const [cancelledRunIds, setCancelledRunIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  /** 网关重启/异常中断的 run（有 run.interrupted、无 run.completed）：同上。 */
  const [interruptedRunIds, setInterruptedRunIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  /** 失败那一轮的原因，按 runId 记：失败的说明挂在那一轮末尾，重开对话还在。 */
  const [failedRunErrors, setFailedRunErrors] = useState<ReadonlyMap<string, string>>(() => new Map<string, string>())
  /** 停止后的中性回执（不伪装成错误），由 AgentPanel 以 info toast 展示。 */
  const [runNotice, setRunNotice] = useState<{ id: string; message: string } | null>(null)
  const [pendingApprovals, setPendingApprovals] = useState<PendingShellApproval[]>([])
  /** 已经作废的审批（网关认不出编号或会话已清空）：同一条记录重放也不再把卡片画回来。 */
  const [retiredApprovalIds, setRetiredApprovalIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [resolvingApprovalIds, setResolvingApprovalIds] = useState<Set<string>>(() => new Set())
  /** 实时上下文用量 + 压缩中标记（context.usage / context.compaction 事件折叠）。 */
  const [contextUsage, setContextUsage] = useState<AgentContextUsage | null>(null)
  const [contextCompacting, setContextCompacting] = useState(false)
  /** 会话权限模式（GET 初始化 + PUT 响应 + 适配器 current_mode_update 事件三来源折叠）。 */
  const [permissionModeState, setPermissionModeState] = useState<AgentPermissionModeState | null>(null)
  /** 待发队列：run 进行中提交的消息先排队，run 终态后自动逐条发出。 */
  const [queuedSubmissions, setQueuedSubmissions] = useState<QueuedAgentSubmission[]>([])
  /** 手动重试载体：失败后重拉会话清单/快照（变更即重跑引导 effect）。 */
  const [reloadNonce, setReloadNonce] = useState(0)
  const reload = useCallback(() => setReloadNonce((nonce) => nonce + 1), [])
  const sequenceByRun = useRef(new Map<string, number>())
  /** 每个 run 的活动折叠器：实时事件按 seq 增量折叠，不再全量重放历史事件。 */
  const activityAccByRun = useRef(new Map<string, AgentRunActivityAccumulator>())
  /**
   * 流式事件按 AGENT_EVENT_FLUSH_MS 节拍批量入 state：每个 delta 一次 IPC + 一次
   * React 渲染，工具多、对话长时事件风暴会把主线程打满（表现为对话区卡死、
   * 滚动冻结在半途）。合并后渲染频率上限 = 10 次/秒。
   */
  const pendingEventsRef = useRef<AgentEvent[]>([])
  const agentEventFlushRef = useRef<number | null>(null)
  const terminalRunIdsRef = useRef(new Set<string>())
  const retiredApprovalIdsRef = useRef(new Set<string>())
  /** 待审批卡片的影子副本：事件回调里要按轮次找审批编号，state 闭包拿不到最新值。 */
  const pendingApprovalsRef = useRef<PendingShellApproval[]>([])
  /** 记一条审批作废：ref 供同一拍内的判断用，state 驱动界面重画。 */
  const retireApprovals = useCallback((ids: readonly string[]): void => {
    let added = false
    for (const id of ids) {
      if (!retiredApprovalIdsRef.current.has(id)) {
        retiredApprovalIdsRef.current.add(id)
        added = true
      }
    }
    if (!added) return
    setRetiredApprovalIds(new Set(retiredApprovalIdsRef.current))
    setPendingApprovals((current) => {
      const next = current.filter((approval) => !retiredApprovalIdsRef.current.has(approval.approvalId))
      return next.length === current.length ? current : next
    })
  }, [])
  const messageStartedRunIdsRef = useRef(new Set<string>())
  const sessionIdRef = useRef<string | null>(null)
  /** 这个对话区还挂着。卸载后的异步回调不能再替它订阅，否则推流成了没人认领的。 */
  const mountedRef = useRef(true)
  /** 这个对话区当前订着的会话：卸载时只退这一份，别把新页刚订上的推流拆掉。 */
  const subscribedSessionRef = useRef<string | null>(null)
  /** 水合期间暂存实时事件，避免 await getEvents 期间到达的增量被旧快照覆盖丢弃。 */
  const hydratingCountRef = useRef(0)
  const hydrateVersionRef = useRef(0)
  const hydrateBufferRef = useRef<AgentEvent[]>([])
  /** 最近一次收到实时流事件的时间戳，供活跃运行期增量补齐心跳使用。 */
  const lastLiveEventAtRef = useRef(0)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const activeScopeRef = useRef(sessionScopeKey(scope))
  /** AI 标题生成素材：runId → 网关脱敏后的用户 prompt（与兜底标题同源）。 */
  const userPromptByRun = useRef(new Map<string, string>())
  const assistantContentByRun = useRef(new Map<string, string>())
  /** 当前会话见过的全部 runId，用于判定「首个 run」才自动起标题。 */
  const sessionRunIds = useRef(new Set<string>())
  /** sessionId → 标题任务状态，防 socket 重放/断线恢复重复触发。 */
  const titleJobs = useRef(new Map<string, 'inflight' | 'done'>())
  const generateTitleRef = useRef<((sessionId: string, runId: string) => void) | null>(null)
  /** flush effect 互斥：防 StrictMode 双跑/依赖重触发时重复出队同一条。 */
  const queueFlushInFlightRef = useRef(false)
  const localeRef = useRef(locale)
  localeRef.current = locale
  /** applyEvent 是非 memo 事件处理器；t 走 ref，避免把 t 塞进依赖导致重订阅。 */
  const translateRef = useRef(t)
  translateRef.current = t

  const updateToolCall = useCallback((event: AgentEvent) => {
    setToolCallsByRun((current) => {
      const tools = current[event.runId] ?? []
      const next = mergeAgentToolEvent(tools, event)
      return next === tools ? current : { ...current, [event.runId]: next }
    })
  }, [])

  // 聊天入口导出：document_export 返回 awaiting_auth 时自动拉起本地授权流程，
  // 与"···"菜单导出面板的行为一致（方案 §6.4 两入口同一链路）。
  const autoStartExportAuth = useCallback((event: AgentEvent) => {
    const payload = event.payload as { name?: unknown; result?: unknown }
    if (payload.name !== 'document_export') return
    let summary: unknown = payload.result
    if (typeof summary === 'string') {
      try {
        summary = JSON.parse(summary)
      } catch {
        return
      }
    }
    if (!summary || typeof summary !== 'object') return
    const view = summary as {
      status?: unknown
      runId?: unknown
      documentId?: unknown
      roomId?: unknown
      provider?: unknown
      mode?: unknown
      challenge?: { provider?: unknown; phase?: unknown }
    }
    // 参数缺失：弹出对应文档的导出面板让用户补齐（方案 §6.4）。
    if (view.status === 'needs_input' && typeof view.documentId === 'string') {
      window.dispatchEvent(new CustomEvent('everroom:open-export-panel', {
        detail: { documentId: view.documentId, provider: view.provider },
      }))
      return
    }
    if (view.status !== 'awaiting_auth' || !view.challenge) return
    const provider = view.challenge.provider === 'notion' ? 'notion' : 'feishu'
    const phase = view.challenge.phase === 'app_setup' ? 'app_setup' : 'user_auth'
    const exportRunId = typeof view.runId === 'string' ? view.runId : undefined
    void window.nxcore?.agentAuth.start({ provider, phase, exportRunId }).catch(() => undefined)
  }, [])

  const applyEvent = useCallback((event: AgentEvent) => {
    const lastSequence = sequenceByRun.current.get(event.runId) ?? 0
    if (event.seq <= lastSequence) return
    sequenceByRun.current.set(event.runId, event.seq)
    let acc = activityAccByRun.current.get(event.runId)
    if (!acc) {
      acc = createAgentRunActivityAccumulator()
      activityAccByRun.current.set(event.runId, acc)
    }
    if (foldAgentRunActivityEvent(acc, event)) {
      const snapshot = snapshotAgentRunActivity(acc)
      setActivityByRun((current) => current[event.runId] === snapshot
        ? current
        : { ...current, [event.runId]: snapshot })
    }

    if (event.type === 'approval.requested' || event.type === 'approval.resolved') {
      setPendingApprovals((current) => {
        const next = applyShellApprovalEvent(current, event)
        pendingApprovalsRef.current = next
        return next
      })
      return
    }

    // 适配器侧模式变更（CLI /permission-mode 等）：并入当前状态；PUT 切换不走事件（直接用响应）。
    if (event.type === 'session.permission_mode.updated') {
      const mode = (event.payload as { permissionMode?: unknown }).permissionMode
      if (typeof mode === 'string') {
        setPermissionModeState((current) => current && current.mode !== mode
          ? { ...current, mode: mode as AgentPermissionMode }
          : current)
      }
      return
    }

    if (event.type === 'context.usage' || event.type === 'context.compaction') {
      const next = reduceAgentContextState([event])
      if (event.type === 'context.usage') setContextUsage(next.usage)
      else setContextCompacting(next.compacting)
      return
    }

    if (event.type === 'run.accepted' || event.type === 'run.started') {
      if (event.type === 'run.accepted') {
        sessionRunIds.current.add(event.runId)
        const prompt = (event.payload as { prompt?: unknown }).prompt
        if (typeof prompt === 'string' && prompt.trim()) {
          // 技术指令入口（卡片/AI 修改）的事件 prompt 是内部指令，展示素材由 sendPrompt 写入
          // （displayMessage），这里只在没有更优值时兜底，避免把机器语言写进标题素材。
          if (!userPromptByRun.current.has(event.runId)) userPromptByRun.current.set(event.runId, prompt)
          setMessages((current) => {
            const existing = current.find((message) =>
              message.role === 'user'
              && (
                message.runId === event.runId
                || (message.runId === 'pending' && message.content === prompt)
              )
            )
              // displayPrompt 场景：乐观消息 content 是人话，与事件 prompt 不同；
              // 认领在途的 pending 气泡，绝不再把内部指令渲染成第二个用户气泡。
              ?? current.find((message) => message.role === 'user' && message.runId === 'pending')

            if (existing) {
              return current
                .filter((message) => message.id === existing.id || !(
                  message.id !== existing.id
                  && message.role === 'user'
                  && (message.content === prompt || message.content === existing.content)
                  && (message.runId === 'pending' || message.runId === event.runId)
                ))
                .map((message) => message.id === existing.id
                  ? { ...message, sessionId: event.sessionId, runId: event.runId }
                  : message
                )
            }

            return [...current, {
              id: `user-${event.runId}`,
              sessionId: event.sessionId,
              runId: event.runId,
              role: 'user',
              authorAgentId: null,
              content: prompt,
              createdAt: event.occurredAt,
            }]
          })
        }
      }
      setError(null)
      setActiveRunId(event.runId)
      setRunStartedAtByRun((current) => current[event.runId]
        ? current
        : { ...current, [event.runId]: event.occurredAt })
      setSessions((current) => current.map((session) => session.id === event.sessionId
        ? { ...session, status: 'running' }
        : session))
      setCurrentSession((current) => current?.id === event.sessionId
        ? { ...current, status: 'running' }
        : current)
      return
    }
    if (
      event.type === 'tool.requested' ||
      event.type === 'tool.started' ||
      event.type === 'tool.updated' ||
      event.type === 'tool.completed' ||
      event.type === 'tool.failed'
    ) {
      updateToolCall(event)
      if (event.type === 'tool.completed') autoStartExportAuth(event)
      return
    }
    if (event.type === 'reasoning.delta') {
      const delta = (event.payload as { delta?: unknown }).delta
      if (typeof delta === 'string') setReasoningByRun((current) => ({
        ...current,
        [event.runId]: (current[event.runId] ?? '') + delta,
      }))
      return
    }
    if (event.type === 'message.started') {
      // 正文首现时创建流式消息；run 中途再次出现则说明运行时丢弃了上一波
      // 半截输出、从头重新生成（pi 自动重试，#199）——清空累计防止重复拼接。
      // 首个 message.started 不清 reasoning：a2a/cli 的思考可能先于它到达。
      const restarted = messageStartedRunIdsRef.current.has(event.runId)
      messageStartedRunIdsRef.current.add(event.runId)
      if (restarted) {
        setReasoningByRun((current) => {
          if (!(event.runId in current)) return current
          const { [event.runId]: _discarded, ...rest } = current
          return rest
        })
      }
      setMessages((current) => current.some((message) => message.id === `stream-${event.runId}`)
        ? current.map((message) => message.id === `stream-${event.runId}`
          ? { ...message, content: '', streaming: true }
          : message)
        : [...current, {
          id: `stream-${event.runId}`,
          sessionId: event.sessionId,
          runId: event.runId,
          role: 'assistant',
          content: '',
          createdAt: event.occurredAt,
          streaming: true,
        }])
      return
    }
    if (event.type === 'message.delta') {
      const delta = (event.payload as { delta?: unknown }).delta
      if (typeof delta !== 'string') return
      setMessages((current) => {
        const id = `stream-${event.runId}`
        const existing = current.find((message) => message.id === id)
        if (!existing) {
          return [...current, {
            id,
            sessionId: event.sessionId,
            runId: event.runId,
            role: 'assistant',
            content: delta,
            createdAt: event.occurredAt,
            streaming: true,
          }]
        }
        return current.map((message) => message.id === id
          ? { ...message, content: message.content + delta }
          : message)
      })
      return
    }
    if (event.type === 'message.completed') {
      const content = (event.payload as { content?: unknown }).content
      if (typeof content === 'string') assistantContentByRun.current.set(event.runId, content)
      setMessages((current) => {
        const streamId = `stream-${event.runId}`
        const existing = current.find((message) => message.id === streamId)
        if (!existing && typeof content === 'string') {
          return [...current, {
            id: streamId,
            sessionId: event.sessionId,
            runId: event.runId,
            role: 'assistant',
            content,
            createdAt: event.occurredAt,
            streaming: false,
          }]
        }
        return current.map((message) => message.id === streamId
          ? { ...message, content: typeof content === 'string' ? content : message.content, streaming: false }
          : message)
      })
      return
    }
    if (
      event.type === 'run.completed' ||
      event.type === 'run.cancelled' ||
      event.type === 'run.failed' ||
      event.type === 'run.interrupted'
    ) {
      terminalRunIdsRef.current.add(event.runId)
      // 停止/中断是终态但曾长期只清 activeRun：卡片会永远停在「生成中…」。
      // 记下 runId 供卡片显示「已停止/已中断」，并给一句中性回执。
      if (event.type === 'run.cancelled') {
        setCancelledRunIds((current) => current.has(event.runId) ? current : new Set(current).add(event.runId))
        setRunNotice({
          id: event.runId,
          message: translateRef.current('surface:agentChat.slidesStoppedNotice'),
        })
      } else if (event.type === 'run.interrupted') {
        setInterruptedRunIds((current) => current.has(event.runId) ? current : new Set(current).add(event.runId))
      }
      setActiveRunId((current) => current === event.runId ? null : current)
      // 这一轮已经结束，它挂着的审批不会再有结果，顺手把卡片收起。
      retireApprovals(pendingApprovalsRef.current
        .filter((approval) => approval.runId === event.runId)
        .map((approval) => approval.approvalId))
      setMessages((current) => current.map((message) => message.runId === event.runId && message.streaming
        ? { ...message, streaming: false }
        : message))
      setRunCompletedAtByRun((current) => ({ ...current, [event.runId]: event.occurredAt }))
      setToolCallsByRun((current) => {
        const tools = current[event.runId]
        if (!tools || event.type === 'run.completed') return current
        const status: DisplayAgentToolStatus = event.type === 'run.failed' ? 'error' : 'stopped'
        return {
          ...current,
          [event.runId]: tools.map((tool) => tool.status === 'pending' || tool.status === 'running'
            ? { ...tool, status, completedAt: event.occurredAt }
            : tool),
        }
      })
      const status = event.type === 'run.interrupted' ? 'interrupted' : 'idle'
      setContextCompacting(false)
      setSessions((current) => current.map((session) => session.id === event.sessionId
        ? { ...session, status, updatedAt: event.occurredAt }
        : session))
      setCurrentSession((current) => current?.id === event.sessionId
        ? { ...current, status, updatedAt: event.occurredAt }
        : current)
      if (event.type === 'run.completed' && event.sessionId === sessionIdRef.current) {
        generateTitleRef.current?.(event.sessionId, event.runId)
      }
      if (event.type === 'run.failed') {
        const message = (event.payload as { message?: unknown }).message
        const text = typeof message === 'string' && message.trim()
          ? message
          : t('surface:useAgentSession.runFailed')
        setFailedRunErrors((current) => new Map(current).set(event.runId, text))
        setError(text)
      } else if (event.type === 'run.interrupted') {
        const message = (event.payload as { message?: unknown }).message
        setError(typeof message === 'string' ? message : t('surface:useAgentSession.runInterrupted'))
      } else {
        setError(null)
      }
    }
  }, [retireApprovals, updateToolCall])

  /**
   * 把队列里积压的事件一次性应用掉；流式 delta 每 100ms 合并成一拍——
   * 文本流 10fps 足够顺滑，工具状态变化最多延迟一拍，渲染负载降一个量级。
   */
  const flushQueuedAgentEvents = useCallback(() => {
    agentEventFlushRef.current = null
    const queued = pendingEventsRef.current
    if (!queued.length) return
    pendingEventsRef.current = []
    const currentSessionId = sessionIdRef.current
    if (hydratingCountRef.current > 0) {
      for (const event of queued) {
        if (event.sessionId === currentSessionId) hydrateBufferRef.current.push(event)
      }
      return
    }
    for (const event of queued) {
      if (event.sessionId !== currentSessionId) continue
      lastLiveEventAtRef.current = Date.now()
      applyEvent(event)
    }
  }, [applyEvent])

  const scheduleAgentEventFlush = useCallback(() => {
    if (agentEventFlushRef.current !== null) return
    agentEventFlushRef.current = window.setTimeout(flushQueuedAgentEvents, AGENT_EVENT_FLUSH_MS)
  }, [flushQueuedAgentEvents])

  const hydrateSnapshot = useCallback(async (
    snapshot: AgentSessionSnapshot,
    pendingMessages: DisplayAgentMessage[] = [],
    expectedScope = activeScopeRef.current,
  ) => {
    if (expectedScope !== activeScopeRef.current || snapshot.session.id !== sessionIdRef.current) return false
    const version = ++hydrateVersionRef.current
    hydratingCountRef.current += 1
    try {
      const runIds = [...new Set([
        ...snapshot.messages.map((message) => message.runId),
        ...(snapshot.activeRun ? [snapshot.activeRun.id] : []),
      ].filter((runId) => runId && runId !== 'pending'))]
      const eventGroups = api
        ? await Promise.all(runIds.map(async (runId) => ({
          runId,
          events: await api.getEvents(snapshot.session.id, runId, 0),
        })))
        : []
      const nextSessionLinks = api ? await api.listSessionLinks(snapshot.session.id) : []
      const nextPermissionMode = api
        ? await api.getPermissionMode(snapshot.session.id).catch(() => null)
        : null

      // 若 await 期间有更新一次水合、或已切换会话/作用域，直接放弃过期快照。
      if (
        version !== hydrateVersionRef.current
        || expectedScope !== activeScopeRef.current
        || snapshot.session.id !== sessionIdRef.current
      ) {
        return false
      }

      sequenceByRun.current.clear()
      activityAccByRun.current.clear()
      terminalRunIdsRef.current.clear()
      retiredApprovalIdsRef.current.clear()
      userPromptByRun.current.clear()
      assistantContentByRun.current.clear()
      sessionRunIds.current.clear()
      for (const runId of runIds) {
        sessionRunIds.current.add(runId)
        if (runId !== snapshot.activeRun?.id) terminalRunIdsRef.current.add(runId)
      }
    const nextTools: Record<string, DisplayAgentToolCall[]> = {}
    const nextActivity: Record<string, AgentRunActivity> = {}
    const nextReasoning: Record<string, string> = {}
    const nextStartedAt: Record<string, string> = {}
    const nextCompletedAt: Record<string, string> = {}
    const nextAgentIdByRun: Record<string, string> = {}
    const nextApprovals: PendingShellApproval[] = []
    const nextCancelledRunIds = new Set<string>()
    const nextInterruptedRunIds = new Set<string>()
    const nextFailedRunErrors = new Map<string, string>()
    const reducedByRun = new Map<string, ReducedAgentRunEvents>()
    for (const group of eventGroups) {
      const reduced = reduceAgentRunEvents(group.events)
      const savedAnswer = snapshot.messages.find((message) => (
        message.runId === group.runId && message.role === 'assistant'
      ))?.content ?? ''
      // 重放历史事件：有终态中断/停止且没有完成，就恢复卡片真实终态（live 之外的第二来源）。
      const hasCompleted = group.events.some((event) => event.type === 'run.completed')
      if (!hasCompleted && group.events.some((event) => event.type === 'run.cancelled')) {
        nextCancelledRunIds.add(group.runId)
      }
      if (!hasCompleted && group.events.some((event) => event.type === 'run.interrupted')) {
        nextInterruptedRunIds.add(group.runId)
      }
      // 失败的那一轮重开以后也要说明原因；底部错误行只反映“最新一轮”的失败，避免旧失败盖在新一轮上面。
      if (!hasCompleted) {
        const failed = group.events.find((event) => event.type === 'run.failed')
        const failedMessage = (failed?.payload as { message?: unknown } | undefined)?.message
        if (failed) {
          const text = typeof failedMessage === 'string' && failedMessage.trim()
            ? failedMessage
            : t('surface:useAgentSession.runFailed')
          nextFailedRunErrors.set(group.runId, text)
        }
      }
      reducedByRun.set(group.runId, reduced)
      sequenceByRun.current.set(group.runId, reduced.lastSequence)
      const acc = createAgentRunActivityAccumulator(savedAnswer)
      foldAgentRunActivityEvents(acc, group.events)
      activityAccByRun.current.set(group.runId, acc)
      nextActivity[group.runId] = snapshotAgentRunActivity(acc)
      if (reduced.tools.length) nextTools[group.runId] = reduced.tools
      if (reduced.reasoning) nextReasoning[group.runId] = reduced.reasoning
      if (reduced.startedAt) nextStartedAt[group.runId] = reduced.startedAt
      if (reduced.completedAt) nextCompletedAt[group.runId] = reduced.completedAt
      // 已结束的轮次不可能再有活的审批：网关重启后内存登记已丢，留着卡片只会点了失败。
      const approvals = reducePendingShellApprovals(group.events)
      if (terminalRunIdsRef.current.has(group.runId)) {
        // 本轮未结的审批视作作废，记下来防止重放时又画回来。
        retireApprovals(approvals.map((approval) => approval.approvalId))
      } else {
        nextApprovals.push(...approvals.filter((approval) => !retiredApprovalIdsRef.current.has(approval.approvalId)))
      }
    }
    // 会话级上下文状态跨 run 折叠（occurredAt 排序见 reducer）。
    const contextState = reduceAgentContextState(eventGroups.flatMap((group) => group.events))
    for (const message of snapshot.messages) {
      if (message.authorAgentId) nextAgentIdByRun[message.runId] = message.authorAgentId
    }
    if (snapshot.activeRun?.agentId) nextAgentIdByRun[snapshot.activeRun.id] = snapshot.activeRun.agentId
    if (snapshot.activeRun?.startedAt) nextStartedAt[snapshot.activeRun.id] = snapshot.activeRun.startedAt

    if (expectedScope !== activeScopeRef.current || snapshot.session.id !== sessionIdRef.current) return false

    const nextMessages = mergePendingAgentMessages(snapshot.messages, pendingMessages)
    if (snapshot.activeRun) {
      const reduced = reducedByRun.get(snapshot.activeRun.id)
      const hasAssistant = nextMessages.some((message) => (
        message.runId === snapshot.activeRun?.id && message.role === 'assistant'
      ))
      if (!hasAssistant && reduced && (reduced.messageStarted || reduced.streamingContent)) {
        nextMessages.push({
          id: `stream-${snapshot.activeRun.id}`,
          sessionId: snapshot.session.id,
          runId: snapshot.activeRun.id,
          role: 'assistant',
          content: reduced.streamingContent,
          createdAt: reduced.startedAt ?? snapshot.activeRun.createdAt,
          streaming: !reduced.messageCompleted,
        })
      }
    }

    setMessages(nextMessages)
    setSessionLinks(nextSessionLinks)
    setToolCallsByRun(nextTools)
    setActivityByRun(nextActivity)
    setReasoningByRun(nextReasoning)
    setAgentIdByRun(nextAgentIdByRun)
    setRunStartedAtByRun(nextStartedAt)
    setRunCompletedAtByRun(nextCompletedAt)
    pendingApprovalsRef.current = nextApprovals
    setPendingApprovals(nextApprovals)
    setResolvingApprovalIds(new Set())
    setCancelledRunIds(nextCancelledRunIds)
    setInterruptedRunIds(nextInterruptedRunIds)
    const latestRunId = runIds[runIds.length - 1]
    const nextError = snapshot.activeRun
      ? null
      : (latestRunId ? (nextFailedRunErrors.get(latestRunId) ?? null) : null)
    setFailedRunErrors(nextFailedRunErrors)
    setError(nextError)
    setRunNotice(null)
    setContextUsage(contextState.usage)
    setContextCompacting(contextState.compacting)
    setPermissionModeState(nextPermissionMode)
    setActiveRunId(snapshot.activeRun?.id ?? null)
    setSessionId(snapshot.session.id)
    setCurrentSession(snapshot.session)
    const title = snapshot.session.title?.trim() || t('surface:useAgentSession.newConversation')
    setDisplayTitle(title)
    setScopeReady(true)
    setSessions((current) => current.some((session) => session.id === snapshot.session.id)
      ? current.map((session) => session.id === snapshot.session.id ? snapshot.session : session)
      : [snapshot.session, ...current])
    sessionIdRef.current = snapshot.session.id
    channelAgentRef.current = snapshot.session.channelAgentId ?? null
    storeSession(scopeRef.current, snapshot.session.id)
    // 重放水合 await 期间暂存的实时事件（按 seq 自然去重），防止工具调用/思考/正文丢帧。
    const buffered = hydrateBufferRef.current
    if (buffered.length > 0) {
      hydrateBufferRef.current = []
      for (const event of buffered) {
        if (event.sessionId !== snapshot.session.id) continue
        lastLiveEventAtRef.current = Date.now()
        applyEvent(event)
      }
    }
    return true
    } finally {
      hydratingCountRef.current = Math.max(0, hydratingCountRef.current - 1)
      if (hydratingCountRef.current === 0 && pendingEventsRef.current.length > 0) {
        scheduleAgentEventFlush()
      }
    }
  }, [api, applyEvent, retireApprovals, scheduleAgentEventFlush])

  const selectSession = useCallback(async (
    session: AgentSession,
    pendingMessages: DisplayAgentMessage[] = [],
  ): Promise<void> => {
    if (!api) return
    const expectedScope = sessionScopeKey(scopeRef.current)
    setLoading(true)
    setScopeReady(false)
    setError(null)
    setSessionId(session.id)
    setCurrentSession(session)
    setDisplayTitle(session.title?.trim() || t('surface:useAgentSession.newConversation'))
    sessionIdRef.current = session.id
    channelAgentRef.current = session.channelAgentId ?? null
    try {
      // 已有对话区可能还占着（切页交界时新旧两层并存）：主进程按会话记引用，
      // 同会话只是加一份，另一个对话区退订也不会拆掉这里的推流。
      if (!mountedRef.current) return
      subscribedSessionRef.current = session.id
      await api.subscribe(session.id)
      const snapshot = await api.getSession(session.id)
      const hydrated = await hydrateSnapshot(snapshot, pendingMessages, expectedScope)
      if (!hydrated || expectedScope !== activeScopeRef.current) return
      storeSession(scopeRef.current, session.id)
    } catch (requestError) {
      if (expectedScope === activeScopeRef.current && session.id === sessionIdRef.current) {
        setConnected(false)
        setScopeReady(true)
        setError(requestErrorMessage(requestError, t('surface:useAgentSession.switchFailed')))
      }
    } finally {
      if (expectedScope === activeScopeRef.current && session.id === sessionIdRef.current) setLoading(false)
    }
  }, [api, hydrateSnapshot])

  useLayoutEffect(() => {
    let alive = true
    mountedRef.current = true
    activeScopeRef.current = sessionScopeKey(scopeRef.current)
    setScopeReady(false)
    setMessages([])
    setToolCallsByRun({})
    setActivityByRun({})
    setRunStartedAtByRun({})
    setRunCompletedAtByRun({})
    setReasoningByRun({})
    setAgentIdByRun({})
    pendingApprovalsRef.current = []
    retiredApprovalIdsRef.current.clear()
    setPendingApprovals([])
    setResolvingApprovalIds(new Set())
    setContextUsage(null)
    setContextCompacting(false)
    setPermissionModeState(null)
    setQueuedSubmissions([])
    setActiveRunId(null)
    setSessionId(null)
    setSessions([])
    setSessionLinks([])
    sessionIdRef.current = null
    channelAgentRef.current = null
    sequenceByRun.current.clear()
    activityAccByRun.current.clear()
    userPromptByRun.current.clear()
    assistantContentByRun.current.clear()
    sessionRunIds.current.clear()
    setError(null)
    setCancelledRunIds(new Set())
    setInterruptedRunIds(new Set())
    setFailedRunErrors(new Map())
    setRunNotice(null)

    if (api) {
      setLoading(true)
      const [listPageLabel, listRoomId] = sessionListQuery(scopeRef.current)
      void api.listSessions(listPageLabel, listRoomId)
        .then(async (listedSessions) => {
          if (!alive) return
          const userSessions = listedSessions.filter((item) => isUserSession(item, scopeRef.current))
          setSessions(userSessions)
          const storedSessionId = readStoredSession(scopeRef.current)
          const selected = userSessions.find((session) => session.id === storedSessionId)
            ?? userSessions[0]
          if (selected) await selectSession(selected)
          else if (alive) {
            // 无历史会话：停在草稿态（不建会话），首条消息发出时才创建——
            // 避免空会话把档位/渠道在用户尚未选择时就锁死。
            setDisplayTitle(t('surface:useAgentSession.newConversation'))
            setScopeReady(true)
          }
        })
        .catch((requestError) => {
          if (alive) {
            setConnected(false)
            setScopeReady(true)
          }
          if (alive) setError(requestError instanceof Error ? requestError.message : t('surface:useAgentSession.loadFailed'))
        })
        .finally(() => {
          if (alive) setLoading(false)
        })
    } else {
      setScopeReady(true)
    }

    const removeListener = api?.onEvent((frame) => {
      const frameSessionId = frame.type === 'ready' ? frame.sessionId : frame.event.sessionId
      if (!alive || frameSessionId !== sessionIdRef.current) return
      if (frame.type === 'ready') {
        setConnected(true)
        if (frame.lastEventSeq > 0) {
          void api.getSession(frame.sessionId).then(hydrateSnapshot).catch((requestError) => {
            setError(requestError instanceof Error ? requestError.message : t('surface:useAgentSession.restoreFailed'))
          })
        }
      } else {
        pendingEventsRef.current.push(frame.event)
        scheduleAgentEventFlush()
      }
    })

    return () => {
      alive = false
      mountedRef.current = false
      removeListener?.()
      if (agentEventFlushRef.current !== null) {
        window.clearTimeout(agentEventFlushRef.current)
      }
      agentEventFlushRef.current = null
      pendingEventsRef.current = []
      hydrateBufferRef.current = []
      // 仅退订本实例实际订阅过的会话；绝不传 undefined 误杀新切入项目的推流。
      const subscribed = subscribedSessionRef.current
      subscribedSessionRef.current = null
      if (subscribed) {
        void api?.unsubscribe(subscribed)
      }
    }
  }, [api, applyEvent, hydrateSnapshot, reloadNonce, selectSession, scheduleAgentEventFlush])

  // 活跃运行期增量补齐兜底：若 WebSocket 偶发抖动/重连丢帧导致超过 3 秒无实时事件，
  // 按 afterSeq 轻量补拉新事件喂给 applyEvent，确保工具调用/思考/正文不会卡死到切页才刷。
  useEffect(() => {
    if (!api || !activeRunId || !sessionId) return
    let stopped = false
    let polling = false
    const timer = globalThis.setInterval(() => {
      if (stopped || polling || hydratingCountRef.current > 0) return
      if (Date.now() - lastLiveEventAtRef.current < 3_000) return
      if (sessionIdRef.current !== sessionId) return
      polling = true
      const afterSeq = sequenceByRun.current.get(activeRunId) ?? 0
      void api.getEvents(sessionId, activeRunId, afterSeq)
        .then((events) => {
          if (stopped || sessionIdRef.current !== sessionId) return
          for (const event of events) {
            if (event.sessionId !== sessionId) continue
            lastLiveEventAtRef.current = Date.now()
            applyEvent(event)
          }
        })
        .catch(() => undefined)
        .finally(() => { polling = false })
    }, 3_000)
    return () => {
      stopped = true
      globalThis.clearInterval(timer)
    }
  }, [api, activeRunId, sessionId, applyEvent])

  // 全局默认档位：新会话创建时锁定到 session.activeAgentId（后端权威）。
  // 切换只影响下一个新会话，进行中的会话档位以 currentSession.modelPreference 为准。
  const [modelPreferenceDefault, setModelPreferenceDefaultState] = useState<AgentModelPreference>(readStoredModelPreference)
  const modelPreferenceRef = useRef(modelPreferenceDefault)
  const setModelPreferenceDefault = useCallback((tier: AgentModelPreference) => {
    modelPreferenceRef.current = tier
    setModelPreferenceDefaultState(tier)
    persistModelPreference(tier)
  }, [])

  // 全局默认渠道：新会话整体锁定到某个本机 CLI Agent（ACP 持久会话连续对话）。
  const [channelAgentIdDefault, setChannelAgentIdDefaultState] = useState<string | null>(readStoredChannelAgentId)
  const channelAgentDefaultRef = useRef(channelAgentIdDefault)
  const setChannelAgentIdDefault = useCallback((agentId: string | null) => {
    channelAgentDefaultRef.current = agentId
    setChannelAgentIdDefaultState(agentId)
    persistChannelAgentId(agentId)
  }, [])
  // 当前会话锁定的渠道（selectSession/hydrate 时镜像）；渠道会话每轮
  // startRun 都要显式带 targetAgentId，桌面端 main 才会重建 localAgent。
  const channelAgentRef = useRef<string | null>(null)

  const createSession = async (
    pendingMessages: DisplayAgentMessage[] = [],
  ): Promise<AgentSession> => {
    if (!api) throw new Error(t('surface:useAgentSession.desktopOnly'))
    if (activeRunId) throw new Error(t('surface:useAgentSession.stopBeforeCreating'))
    try {
      const session = await api.createSession({
        ...sessionCreateTarget(scopeRef.current),
        // 渠道优先：锁定后整个会话由该 CLI Agent 连续执行，档位被忽略。
        ...(channelAgentDefaultRef.current
          ? { channelAgentId: channelAgentDefaultRef.current }
          : { modelPreference: modelPreferenceRef.current }),
      })
      setSessions((current) => [session, ...current])
      await selectSession(session, pendingMessages)
      return session
    } catch (createError) {
      setError(requestErrorMessage(createError, t('surface:useAgentSession.createFailed')))
      throw createError
    }
  }

  /** 新建对话＝回到草稿态：不建会话，首条消息发出时（ensureSession）才用当前档位/渠道默认创建。 */
  const startNewConversation = useCallback(async (): Promise<void> => {
    if (activeRunId) throw new Error(t('surface:useAgentSession.stopBeforeCreating'))
    const prevSubscribed = subscribedSessionRef.current
    subscribedSessionRef.current = null
    if (prevSubscribed) await api?.unsubscribe(prevSubscribed)
    setSessionId(null)
    sessionIdRef.current = null
    storeSession(scopeRef.current, null)
    setCurrentSession(null)
    setSessionLinks([])
    channelAgentRef.current = null
    setMessages([])
    setToolCallsByRun({})
    setActivityByRun({})
    setRunStartedAtByRun({})
    setRunCompletedAtByRun({})
    setReasoningByRun({})
    setAgentIdByRun({})
    pendingApprovalsRef.current = []
    retiredApprovalIdsRef.current.clear()
    setPendingApprovals([])
    setResolvingApprovalIds(new Set())
    setContextUsage(null)
    setContextCompacting(false)
    setPermissionModeState(null)
    setQueuedSubmissions([])
    setActiveRunId(null)
    setDisplayTitle(t('surface:useAgentSession.newConversation'))
    sequenceByRun.current.clear()
    userPromptByRun.current.clear()
    assistantContentByRun.current.clear()
    sessionRunIds.current.clear()
    setError(null)
    setCancelledRunIds(new Set())
    setInterruptedRunIds(new Set())
    setFailedRunErrors(new Map())
    setRunNotice(null)
  }, [activeRunId, api, t])

  const ensureSession = async (pendingMessages: DisplayAgentMessage[]): Promise<string> => {
    if (sessionIdRef.current) return sessionIdRef.current
    return (await createSession(pendingMessages)).id
  }

  const renameSession = async (
    sessionIdToRename: string,
    title: string,
    options?: { silent?: boolean },
  ): Promise<void> => {
    if (!api || !title.trim()) return
    try {
      const updated = await api.updateSession(sessionIdToRename, { title: title.trim() })
      setSessions((current) => current.map((session) => session.id === updated.id ? updated : session))
      setCurrentSession((current) => current?.id === updated.id ? updated : current)
      if (updated.id === sessionIdRef.current) {
        setDisplayTitle(updated.title?.trim() ?? '')
      }
    } catch (requestError) {
      if (options?.silent) return
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.renameFailed')))
      throw requestError
    }
  }

  // 会话首轮完成后自动起标题：网关兜底标题 = run.accepted 的 prompt 截 48 字
  // （与网关 service 同源），只有权威标题仍等于该兜底值（用户未改名）才替换。
  const maybeGenerateSessionTitle = (targetSessionId: string, runId: string): void => {
    if (!api) return
    if (titleJobs.current.has(targetSessionId)) return
    if (sessionRunIds.current.size !== 1 || !sessionRunIds.current.has(runId)) return
    const acceptedPrompt = userPromptByRun.current.get(runId)
    if (!acceptedPrompt?.trim()) return
    const assistantText = plainTextFromMarkdown(assistantContentByRun.current.get(runId) ?? '')
    if (!assistantText) return
    titleJobs.current.set(targetSessionId, 'inflight')
    void (async () => {
      try {
        const snapshot = await api.getSession(targetSessionId)
        if (!isAutoFallbackTitle(snapshot.session.title, acceptedPrompt)) return
        const { title } = await api.generateSessionTitle({
          sessionId: targetSessionId,
          userText: acceptedPrompt,
          assistantText,
          language: localeRef.current,
        })
        const clean = title?.trim().slice(0, 48).trim()
        if (!clean) return
        await renameSession(targetSessionId, clean, { silent: true })
      } catch {
        // 标题生成是锦上添花：任何失败都静默保留截断兜底标题。
      } finally {
        titleJobs.current.set(targetSessionId, 'done')
      }
    })()
  }
  generateTitleRef.current = maybeGenerateSessionTitle

  const deleteSession = async (session: AgentSession): Promise<void> => {
    if (!api || session.status === 'running' || (session.id === sessionId && activeRunId)) return
    try {
      await api.deleteSession(session.id)
      const remaining = sessions.filter((item) => item.id !== session.id)
      setSessions(remaining)
      if (session.id === sessionIdRef.current) {
        const prevSubscribed = subscribedSessionRef.current
        subscribedSessionRef.current = null
        if (prevSubscribed) await api.unsubscribe(prevSubscribed)
        const next = remaining[0]
        if (next) await selectSession(next)
        else {
          sessionIdRef.current = null
          channelAgentRef.current = null
          setSessionId(null)
          setCurrentSession(null)
          setDisplayTitle(t('surface:useAgentSession.newConversation'))
          setScopeReady(false)
          setSessionLinks([])
          setMessages([])
          setToolCallsByRun({})
          setActivityByRun({})
          setReasoningByRun({})
          pendingApprovalsRef.current = []
          retiredApprovalIdsRef.current.clear()
          setPendingApprovals([])
          setResolvingApprovalIds(new Set())
          setCancelledRunIds(new Set())
          setInterruptedRunIds(new Set())
          setRunNotice(null)
          setRunStartedAtByRun({})
          setRunCompletedAtByRun({})
          activityAccByRun.current.clear()
          setQueuedSubmissions([])
          sequenceByRun.current.clear()
          setConnected(false)
          storeSession(scopeRef.current, null)
          try {
            await createSession()
          } catch {
            setScopeReady(true)
          }
        }
      }
    } catch (requestError) {
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.deleteFailed')))
      throw requestError
    }
  }

  const selectSessionById = async (sessionIdToSelect: string): Promise<void> => {
    if (!api || sessionIdToSelect === sessionIdRef.current) return
    const listed = sessions.find((session) => session.id === sessionIdToSelect)
    if (listed) {
      await selectSession(listed)
      return
    }
    const snapshot = await api.getSession(sessionIdToSelect)
    await selectSession(snapshot.session)
  }

  const createSessionLink = async (input: CreateAgentSessionLinkInput): Promise<AgentSessionLink> => {
    if (!api) throw new Error(t('surface:useAgentSession.desktopOnly'))
    try {
      const link = await api.createSessionLink(input)
      if (link.sourceSessionId === sessionIdRef.current || link.targetSessionId === sessionIdRef.current) {
        setSessionLinks((current) => current.some((item) => item.id === link.id) ? current : [...current, link])
      }
      return link
    } catch (requestError) {
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.createReferenceFailed')))
      throw requestError
    }
  }

  const markSessionLinkReturned = async (linkId: string): Promise<AgentSessionLink> => {
    if (!api) throw new Error(t('surface:useAgentSession.desktopOnly'))
    try {
      const link = await api.markSessionLinkReturned(linkId)
      setSessionLinks((current) => current.map((item) => item.id === link.id ? link : item))
      return link
    } catch (requestError) {
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.returnFailed')))
      throw requestError
    }
  }

  const sendPrompt = async (
    prompt: string,
    selectedText?: string,
    selectedRoomId?: string,
    activeDocument?: AgentActiveDocumentContext | null,
    replaceRunId?: string,
    attachments?: AgentFileAttachment[],
    targetAgentId?: string,
    referencedConversationId?: string,
    mentionedAgents?: MentionedAgent[],
    mentions?: MentionedItem[],
    /** 用户可见文案：卡片按钮等入口的 prompt 是技术指令，气泡/会话标题用它。 */
    displayPrompt?: string,
    /** 文档批注卡片（结构化展示）：存在时落库消息带卡片，气泡按卡片渲染。 */
    noteCards?: Array<{ excerpt: string; note: string; title?: string }>,
    /** 气泡正文（只影响展示）：批注场景气泡只显示输入框正文，空串＝无气泡。 */
    displayContent?: string,
  ): Promise<string | null> => {
    const message = prompt.trim()
    const displayPromptValue = displayPrompt?.trim() || undefined
    // 技术指令只进运行时；落库/气泡/标题一律用 displayPrompt（缺省＝用户原话）。
    const displayMessage = displayPromptValue ?? message
    if ((!message && !attachments?.length) || loading || sending) return null
    if (activeRunId) {
      // 重试（replaceRunId）不排队：replace 只对已终态 run 有意义，排队会丢失其语义。
      if (replaceRunId) return null
      setQueuedSubmissions((current) => [...current, {
        id: crypto.randomUUID(),
        sessionId: sessionIdRef.current,
        prompt: message,
        ...(displayPromptValue ? { displayPrompt: displayPromptValue } : {}),
        ...(noteCards?.length ? { noteCards } : {}),
        ...(noteCards?.length && displayContent !== undefined ? { displayContent } : {}),
        selectedText,
        selectedRoomId,
        activeDocument,
        attachments,
        referencedConversationId,
        mentionedAgents,
        mentions,
      }])
      return null
    }
    if (replaceRunId) {
      setMessages((current) => removeAgentRunMessages(current, replaceRunId))
      setToolCallsByRun((current) => {
        if (!(replaceRunId in current)) return current
        const next = { ...current }
        delete next[replaceRunId]
        return next
      })
      setActivityByRun((current) => {
        if (!(replaceRunId in current)) return current
        const next = { ...current }
        delete next[replaceRunId]
        return next
      })
      setRunStartedAtByRun((current) => {
        if (!(replaceRunId in current)) return current
        const next = { ...current }
        delete next[replaceRunId]
        return next
      })
      setRunCompletedAtByRun((current) => {
        if (!(replaceRunId in current)) return current
        const next = { ...current }
        delete next[replaceRunId]
        return next
      })
      setReasoningByRun((current) => {
        if (!(replaceRunId in current)) return current
        const next = { ...current }
        delete next[replaceRunId]
        return next
      })
      setAgentIdByRun((current) => {
        if (!(replaceRunId in current)) return current
        const next = { ...current }
        delete next[replaceRunId]
        return next
      })
      activityAccByRun.current.delete(replaceRunId)
      sequenceByRun.current.delete(replaceRunId)
      terminalRunIdsRef.current.delete(replaceRunId)
    }
    const optimisticId = `user-${crypto.randomUUID()}`
    const optimisticMessage: DisplayAgentMessage = {
      id: optimisticId,
      sessionId: sessionIdRef.current ?? 'pending',
      runId: 'pending',
      role: 'user',
      authorAgentId: null,
      content: displayMessage,
      createdAt: new Date().toISOString(),
      ...(mentionedAgents?.length && !channelAgentRef.current
        ? { referencedAgentNames: mentionedAgents.map((agent) => agent.displayName) }
        : {}),
      ...(mentions?.length ? { mentions } : {}),
      ...(noteCards?.length ? { noteCards } : {}),
      ...(noteCards?.length && displayContent !== undefined ? { displayContent } : {}),
    }

    setMessages((current) => mergePendingAgentMessages(current, [optimisticMessage]))
    setSending(true)
    setError(null)
    try {
      const currentSessionId = await ensureSession([optimisticMessage])
      // 兜底确保当前会话已订阅推流，防止任何切换竞态导致漏收实时事件。
      if (subscribedSessionRef.current !== currentSessionId) {
        subscribedSessionRef.current = currentSessionId
        await api!.subscribe(currentSessionId)
      }
      // 渠道会话整段锁定在本机 CLI Agent：每轮显式带 targetAgentId，
      // 桌面端 main 才会走 localAgent 重建（沙箱与工作区授权链路）。
      const channelLocked = Boolean(channelAgentRef.current)
      const selectedAgentId = targetAgentId ?? channelAgentRef.current ?? 'main'
      setMessages((current) => current.map((item) => item.id === optimisticId
        ? { ...item, sessionId: currentSessionId }
        : item))
      const run = await api!.startRun(currentSessionId, {
        prompt: message,
        idempotencyKey: crypto.randomUUID(),
        // 技术指令照旧进运行时；displayPrompt 仅供落库/展示（网关不把它给 runtime）。
        ...(displayPromptValue ? { displayPrompt: displayPromptValue } : {}),
        ...(noteCards?.length ? { noteCards } : {}),
        ...(noteCards?.length && displayContent !== undefined ? { displayContent } : {}),
        // 'main' 时省略 targetAgentId：档位锁定在会话上，由网关按 session.activeAgentId 选运行时。
        ...(selectedAgentId !== 'main' ? { targetAgentId: selectedAgentId } : {}),
        invocationMode: 'explicit_switch',
        ...(replaceRunId ? { replaceRunId } : {}),
        ...(scopeRef.current?.captureMemory === false ? { captureMemory: false } : {}),
        responseLanguage: locale,
        // 渠道会话下 @ 其他 Agent / 引用对话是主代理专属能力，网关会拒
        // （referenced_*_requires_main_agent）；UI 已隐藏入口，这里兜底剥离，
        // 覆盖重试、外部注入等绕过输入框的路径。
        context: buildAgentRunContext(
          rooms,
          selectedText,
          selectedRoomId,
          activeDocument,
          pageLabel,
          attachments,
          channelLocked ? undefined : referencedConversationId,
          channelLocked ? undefined : mentionedAgents?.map((agent) => agent.id),
        ),
      })
      const runAgentId = run.agentId ?? selectedAgentId
      // AI 起标题素材用展示文案（网关兜底标题同源），避免 technical prompt 泄进标题。
      userPromptByRun.current.set(run.id, displayMessage)
      setAgentIdByRun((current) => current[run.id] === runAgentId
        ? current
        : { ...current, [run.id]: runAgentId })
      const updatedAt = new Date().toISOString()
      const runCompleted = terminalRunIdsRef.current.has(run.id)
      setSessions((current) => current.map((session) => session.id === currentSessionId
        ? {
            ...session,
            title: session.title ?? displayMessage.slice(0, 48),
            ...(!runCompleted ? { status: 'running' as const } : {}),
            updatedAt,
          }
        : session))
      setCurrentSession((current) => current?.id === currentSessionId
        ? {
            ...current,
            activeAgentId: runAgentId,
            title: current.title ?? displayMessage.slice(0, 48),
            ...(!runCompleted ? { status: 'running' as const } : {}),
            updatedAt,
          }
        : current)
      const nextTitle = currentSession?.id === currentSessionId && currentSession.title?.trim()
        ? currentSession.title.trim()
        : displayMessage.slice(0, 48)
      setDisplayTitle(nextTitle)
      if (!runCompleted) {
        setActiveRunId(run.id)
        setReasoningByRun((current) => current[run.id] !== undefined ? current : { ...current, [run.id]: '' })
      }
      setMessages((current) => current.map((item) => item.id === optimisticId
        ? { ...item, runId: run.id }
        : item))
      return run.id
    } catch (requestError) {
      if (optimisticId) {
        setMessages((current) => current.filter((message) => message.id !== optimisticId))
      }
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.sendFailed')))
      throw requestError
    } finally {
      setSending(false)
    }
  }

  const sendPromptRef = useRef(sendPrompt)
  sendPromptRef.current = sendPrompt

  /**
   * 确定性入口（进度卡按钮、AI 修改、产物库建文件）：hiddenPrompt 只交给运行时，
   * displayText 存进会话并渲染成用户气泡。排队/重试语义与 sendPrompt 完全一致。
   */
  const sendAgentAction = async (hiddenPrompt: string, displayText: string): Promise<string | null> => (
    sendPrompt(
      hiddenPrompt,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      displayText,
    )
  )

  // 队列排空：run 终态（activeRunId 清空）且无进行中发送时出队一条发出；
  // 新 run 启动会再次置 activeRunId，天然串行——网关 startRun 对 running
  // 会话直接抛 agent_session_busy，绝不并发。
  useEffect(() => {
    if (queuedSubmissions.length === 0 || activeRunId || loading || sending) return
    if (queueFlushInFlightRef.current) return
    // 允许运行中切会话后，队列必须认会：A 会话的排队消息不能在 B 会话里发出。
    if (queuedSubmissions[0]?.sessionId && queuedSubmissions[0].sessionId !== sessionIdRef.current) return
    const [next, ...rest] = queuedSubmissions
    setQueuedSubmissions(rest)
    queueFlushInFlightRef.current = true
    void (async () => {
      try {
        await sendPromptRef.current(
          next.prompt,
          next.selectedText,
          next.selectedRoomId,
          next.activeDocument,
          undefined,
          next.attachments,
          undefined,
          next.referencedConversationId,
          next.mentionedAgents,
          next.mentions,
          next.displayPrompt,
          next.noteCards,
          next.displayContent,
        )
      } catch {
        // 失败已在 sendPrompt 内 setError；丢弃该条继续排后面的，避免卡队列。
      } finally {
        queueFlushInFlightRef.current = false
      }
    })()
  }, [queuedSubmissions, activeRunId, loading, sending, sessionId])

  const submitPendingIntent = async (
    intentId: string,
    selectedRoomId: string,
    documentId?: string,
  ): Promise<string | null> => {
    if (!api || loading || sending) return null
    // 决策卡的「等待输入」态：run 还挂着，但用户必须能作答。
    // 这里不再静默 return null（审查指出的「看起来能点、点了没反应」），
    // 而是把「仍在处理中」显性告诉用户——真的提交不了时至少知道原因。
    if (activeRunId) {
      setError(t('surface:useAgentSession.agentBusy'))
      return null
    }
    setSending(true)
    setError(null)
    try {
      const { run } = await api.submitPendingIntent(intentId, {
        roomId: selectedRoomId,
        ...(documentId ? { documentId } : {}),
        idempotencyKey: crypto.randomUUID(),
        responseLanguage: locale,
      })
      const runCompleted = terminalRunIdsRef.current.has(run.id)
      const updatedAt = new Date().toISOString()
      setSessions((current) => current.map((session) => session.id === run.sessionId
        ? { ...session, ...(!runCompleted ? { status: 'running' as const } : {}), updatedAt }
        : session))
      setCurrentSession((current) => current?.id === run.sessionId
        ? { ...current, ...(!runCompleted ? { status: 'running' as const } : {}), updatedAt }
        : current)
      if (!runCompleted) {
        setActiveRunId(run.id)
        setReasoningByRun((current) => current[run.id] !== undefined ? current : { ...current, [run.id]: '' })
      }
      return run.id
    } catch (requestError) {
      const message = requestErrorMessage(requestError, t('surface:useAgentSession.continueFailed'))
      setError(/no longer available/i.test(message)
        ? t('surface:useAgentSession.selectionExpired')
        : /not allowed/i.test(message)
          ? t('surface:useAgentSession.roomUnavailable')
          : /active run/i.test(message) ? t('surface:useAgentSession.agentBusy') : message)
      throw requestError
    } finally {
      setSending(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (!api || !activeRunId) return
    try {
      await api.cancelRun(activeRunId)
    } catch (requestError) {
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.stopFailed')))
    }
  }

  /**
   * 回填一次命令审批。网关认不出这条审批（重启后内存登记已丢、超时清掉）时
   * 卡片直接作废并提示已失效，不留在界面上反复点；返回 false 表示这次审批没被执行。
   */
  const resolveApproval = async (
    approvalId: string,
    decision: AgentApprovalDecision,
    feedback?: string,
  ): Promise<boolean> => {
    if (!api || resolvingApprovalIds.has(approvalId)) return false
    const runId = pendingApprovalsRef.current.find((approval) => approval.approvalId === approvalId)?.runId
    // 点之前先核实：这一轮已经结束，审批注定没有结果，不必再问网关。
    if (runId && terminalRunIdsRef.current.has(runId)) {
      retireApprovals([approvalId])
      setError(t('surface:useAgentSession.approvalExpired'))
      return false
    }
    setResolvingApprovalIds((current) => new Set(current).add(approvalId))
    setError(null)
    try {
      await api.resolveApproval(approvalId, decision, feedback)
      return true
    } catch (requestError) {
      if (isStaleApprovalError(requestError)) {
        // 轮次还没结束却认不出这条审批：网关的登记已丢，这一轮仍在等命令，界面先放下卡片。
        if (runId && !terminalRunIdsRef.current.has(runId)) retireApprovals([approvalId])
        setError(t('surface:useAgentSession.approvalExpired'))
        return false
      }
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.approvalFailed')))
      throw requestError
    } finally {
      setResolvingApprovalIds((current) => {
        const next = new Set(current)
        next.delete(approvalId)
        return next
      })
    }
  }

  /** 切换会话权限模式：PUT 后以 GET 回读为权威值（applied=false 表示 run 间隙仅落库）。 */
  const setSessionPermissionMode = useCallback(async (mode: AgentPermissionMode): Promise<boolean> => {
    const targetSessionId = sessionIdRef.current
    if (!api || !targetSessionId) return false
    setError(null)
    try {
      await api.setPermissionMode(targetSessionId, mode)
    } catch (requestError) {
      setError(requestErrorMessage(requestError, t('surface:useAgentSession.permissionModeUpdateFailed')))
      return false
    }
    const next = await api.getPermissionMode(targetSessionId).catch(() => null)
    if (next) setPermissionModeState(next)
    else setPermissionModeState((current) => current && current.mode !== mode ? { ...current, mode } : current)
    return true
  }, [api, t])

  const removeQueuedSubmission = useCallback((id: string): void => {
    setQueuedSubmissions((current) => current.filter((item) => item.id !== id))
  }, [])

  return {
    activeRunId,
    agentIdByRun,
    activityByRun,
    connected,
    contextUsage,
    contextCompacting,
    createSession,
    createSessionLink,
    currentSession,
    deleteSession,
    displayTitle,
    error,
    loading: loading || sending,
    messages,
    modelPreferenceDefault,
    setModelPreferenceDefault,
    channelAgentIdDefault,
    setChannelAgentIdDefault,
    pendingApprovals,
    permissionMode: permissionModeState?.mode ?? null,
    permissionModeAvailable: permissionModeState?.available ?? [],
    setSessionPermissionMode,
    queuedSubmissions,
    removeQueuedSubmission,
    reload,
    reasoningByRun,
    runCompletedAtByRun,
    runStartedAtByRun,
    scopeReady,
    renameSession,
    startNewConversation,
    resolveApproval,
    resolvingApprovalIds,
    cancelledRunIds,
    interruptedRunIds,
    failedRunErrors,
    runNotice,
    markSessionLinkReturned,
    selectSession,
    selectSessionById,
    sendAgentAction,
    sendPrompt,
    sessionId,
    sessionLinks,
    sessions,
    stop,
    submitPendingIntent,
    toolCallsByRun,
  }
}
