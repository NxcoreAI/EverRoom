import type {
  AgentEvent,
  AgentPermissionMode,
  AgentPermissionModeState,
  PendingAgentIntent,
  AgentRun,
  AgentStatusSnapshot,
  AgentSession,
  AgentSessionLink,
  AgentSessionSnapshot,
  AgentUsageRange,
  AgentUsageSnapshot,
  AgentSocketFrame,
  CreateAgentSessionInput,
  CreateAgentSessionLinkInput,
  StartAgentRunInput,
  SubmitPendingAgentIntentInput,
  UpdateAgentSessionInput,
} from '@nxcore/agent-contract'
import { isAgentSocketFrame } from '@nxcore/agent-contract'
import type { AxiosRequestConfig } from 'axios'
import { isAxiosError } from 'axios'
import type { WebContents } from 'electron'
import WebSocket from 'ws'
import type { LocalAgentDispatchDetail } from '../../shared/local-agents'
import type { AgentApprovalDecision } from '../../shared/sources'
import { desktopText } from '../desktop-locale'
import { createLoggedHttpClient } from '../network/http-client'
import type { GatewaySupervisor } from './gateway-supervisor'
import type { AgentActiveFileContext, AgentOpenFileContext } from '@nxcore/agent-contract'
import { WebContentsLifecycle } from './web-contents-lifecycle'

const AGENT_EVENT_CHANNEL = 'agent:event'
const http = createLoggedHttpClient('gateway-agent')
// 长转写分块总结 = 最多几十次串行 LLM 调用，10 分钟必超时；默认放宽到 45 分钟，
// 可用 NXCORE_TRANSCRIPT_SUMMARY_TIMEOUT_MS 按模型速度调。
const TRANSCRIPT_SUMMARY_TIMEOUT_MS = Number(process.env.NXCORE_TRANSCRIPT_SUMMARY_TIMEOUT_MS)
  || 45 * 60_000
const RECOVERABLE_CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ERR_SOCKET_CLOSED',
])

function isRecoverableConnectionError(error: unknown): boolean {
  if (!isAxiosError(error)) return false
  if (error.code && RECOVERABLE_CONNECTION_ERROR_CODES.has(error.code)) return true
  return typeof error.message === 'string' && /socket hang up/i.test(error.message)
}

interface Subscription {
  contents: WebContents
  sessionId: string
  socket: WebSocket | null
  closed: boolean
  reconnectTimer: NodeJS.Timeout | null
  /**
   * 订这个会话的对话区个数。渲染层切页时新旧两层的对话区会并存一会儿，
   * 旧层的退订不能拆掉新层还在用的推流，退到零才真断开。
   */
  refs: number
}

interface RunWatch {
  sessionId: string
  socket: WebSocket | null
  reconnectTimer: NodeJS.Timeout | null
  closed: boolean
}

/** openFiles 的条目带 active 标记；activeFile 的 schema 不允许这个字段。 */
function stripOpenFileFlag(file: AgentOpenFileContext): AgentActiveFileContext {
  const { active: _active, ...rest } = file
  return rest
}

export class AgentGatewayBridge {
  private readonly subscriptions = new Map<number, Subscription>()
  private readonly contentsLifecycle = new WebContentsLifecycle()
  private readonly runWatches = new Map<string, RunWatch>()
  private eventObserver: ((event: AgentEvent) => void) | null = null

  constructor(
    private readonly supervisor: GatewaySupervisor,
    private readonly activity?: {
      trackRun(run: AgentRun): void
      trackEvent(event: AgentEvent): void
    },
    options: {
      eventChannel?: string
      /** 当前浏览的 Office 文件页签（焦点）：注入 run 的 context.activeFile。 */
      activeFile?: () => AgentActiveFileContext | null
      /** 打开中的全部 Office 页签（含 active 标记）：注入 context.openFiles。 */
      openFiles?: () => readonly AgentOpenFileContext[]
    } = {},
  ) {
    // 默认 'agent:event' 是主 Agent UI 的通道；补全等旁路桥必须传独立
    // channel，否则两个桥的 websocket 帧会在同一渲染进程通道里串台。
    this.eventChannel = options.eventChannel ?? AGENT_EVENT_CHANNEL
    this.activeFile = options.activeFile ?? null
    this.openFiles = options.openFiles ?? null
  }

  private readonly eventChannel: string
  private readonly activeFile: (() => AgentActiveFileContext | null) | null
  private readonly openFiles: (() => readonly AgentOpenFileContext[]) | null

  setEventObserver(observer: ((event: AgentEvent) => void) | null): void {
    this.eventObserver = observer
  }

  startRemoteRun(input: { commandId: string; idempotencyKey: string; prompt: string; title?: string; sessionId?: string }): Promise<AgentRun> {
    if (input.sessionId) {
      return this.startRun(input.sessionId, {
        prompt: input.prompt,
        idempotencyKey: input.idempotencyKey,
        captureMemory: false,
        recallMemory: false,
        toolsEnabled: false,
      })
    }
    return this.request<AgentRun>('/v1/agent/remote/commands', { method: 'POST', data: input })
      .then((run) => { this.activity?.trackRun(run); this.watchRun(run); return run })
  }

  cancelRemoteRun(commandId: string, runId?: string, sessionId?: string): Promise<AgentRun> {
    return this.request<AgentRun>(`/v1/agent/remote/commands/${encodeURIComponent(commandId)}/cancel`, {
      method: 'POST',
      data: { ...(runId ? { runId } : {}), ...(sessionId ? { sessionId } : {}) },
    })
  }

  getStatus(): Promise<AgentStatusSnapshot> {
    return this.request('/v1/agent/status')
  }

  createSession(input: CreateAgentSessionInput): Promise<AgentSession> {
    return this.request('/v1/agent/sessions', { method: 'POST', data: input })
  }

  createSessionLink(input: CreateAgentSessionLinkInput): Promise<AgentSessionLink> {
    return this.request('/v1/agent/session-links', { method: 'POST', data: input })
  }

  listSessionLinks(sessionId: string): Promise<AgentSessionLink[]> {
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/links`)
  }

  markSessionLinkReturned(linkId: string): Promise<AgentSessionLink> {
    return this.request(`/v1/agent/session-links/${encodeURIComponent(linkId)}/return`, { method: 'POST' })
  }

  listSessions(pageLabel?: string, roomId?: string | null): Promise<AgentSession[]> {
    const query = new URLSearchParams()
    if (pageLabel) query.set('pageLabel', pageLabel)
    if (roomId !== undefined) query.set('roomId', roomId ?? '')
    return this.request(`/v1/agent/sessions?${query}`)
  }

  listAllSessions(): Promise<AgentSession[]> {
    return this.listSessions()
  }

  async listAllSessionSnapshots(): Promise<AgentSessionSnapshot[]> {
    const sessions = await this.listSessions()
    const snapshots = await Promise.all(sessions.map(async (session) => {
      try {
        return await this.getSession(session.id)
      } catch {
        return null
      }
    }))
    return snapshots.filter((snapshot): snapshot is AgentSessionSnapshot => snapshot !== null)
  }

  updateSession(sessionId: string, input: UpdateAgentSessionInput): Promise<AgentSession> {
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      data: input,
    })
  }

  deleteSession(sessionId: string): Promise<void> {
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' })
  }

  getSession(sessionId: string): Promise<AgentSessionSnapshot> {
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}`)
  }

  getUsage(range: AgentUsageRange = '7d'): Promise<AgentUsageSnapshot> {
    return this.request(`/v1/agent/usage?range=${encodeURIComponent(range)}`)
  }

  getEvents(sessionId: string, runId: string, afterSeq: number): Promise<AgentEvent[]> {
    const query = new URLSearchParams({ runId, afterSeq: String(afterSeq) })
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/events?${query}`)
  }

  getLocalAgentDispatch(sessionId: string, taskId: string): Promise<LocalAgentDispatchDetail> {
    return this.request(
      `/v1/agent/sessions/${encodeURIComponent(sessionId)}/local-agent-dispatches/${encodeURIComponent(taskId)}`,
    )
  }

  resolveApproval(
    approvalId: string,
    decision: AgentApprovalDecision,
    feedback?: string,
  ): Promise<{ approvalId: string; decision: string }> {
    return this.request(`/v1/agent/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      method: 'POST',
      data: { decision, ...(feedback ? { feedback } : {}) },
    })
  }

  getPermissionMode(sessionId: string): Promise<AgentPermissionModeState> {
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/permission-mode`)
  }

  setPermissionMode(sessionId: string, mode: AgentPermissionMode): Promise<{ mode: AgentPermissionMode; applied: boolean }> {
    return this.request(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/permission-mode`, {
      method: 'PUT',
      data: { mode },
    })
  }

  async startRun(sessionId: string, input: StartAgentRunInput): Promise<AgentRun> {
    // 当前浏览的 Office 文件以 main 的焦点实例为准；openFiles 是同一份
    // 注册表的全量页签，activeFile 从清单里的 active 项推出。
    const openFiles = (this.openFiles?.() ?? []).slice(0, 20)
    const focused = openFiles.find((file) => file.active)
    const activeFile = this.activeFile?.()
      ?? (focused ? stripOpenFileFlag(focused) : null)
    const context = {
      ...input.context,
      ...(activeFile ? { activeFile } : {}),
      ...(openFiles.length ? { openFiles } : {}),
    }
    const data = Object.keys(context).length ? { ...input, context } : input
    const run = await this.request<AgentRun>(`/v1/agent/sessions/${encodeURIComponent(sessionId)}/runs`, {
      method: 'POST',
      data,
    })
    this.activity?.trackRun(run)
    this.watchRun(run)
    return run
  }

  async submitPendingIntent(
    intentId: string,
    input: SubmitPendingAgentIntentInput,
  ): Promise<{ intent: PendingAgentIntent; run: AgentRun }> {
    const result = await this.request<{ intent: PendingAgentIntent; run: AgentRun }>(`/v1/agent/pending-intents/${encodeURIComponent(intentId)}/submit`, {
      method: 'POST',
      data: input,
    })
    this.activity?.trackRun(result.run)
    this.watchRun(result.run)
    return result
  }

  async cancelRun(runId: string): Promise<AgentRun> {
    const run = await this.request<AgentRun>(`/v1/agent/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' })
    const cancelledEvent: AgentEvent = {
      id: `local-cancel-${run.id}`,
      sessionId: run.sessionId,
      runId: run.id,
      seq: run.lastEventSeq,
      type: 'run.cancelled',
      occurredAt: run.completedAt ?? new Date().toISOString(),
      payload: {},
    }
    this.activity?.trackEvent(cancelledEvent)
    this.eventObserver?.(cancelledEvent)
    this.stopRunWatch(run.id)
    return run
  }

  summarizeTranscription(input: {
    jobId: string
    sourceRecordId: string
    transcript: string
    language?: string
    repairHint?: string
  }): Promise<{ content: string }> {
    return this.request('/v1/processing/transcription-summary', {
      method: 'POST',
      data: input,
      timeout: TRANSCRIPT_SUMMARY_TIMEOUT_MS,
    })
  }

  generateSessionTitle(input: {
    sessionId: string
    userText: string
    assistantText: string
    language?: string
  }): Promise<{ title: string }> {
    return this.request('/v1/processing/session-title', {
      method: 'POST',
      data: input,
      timeout: 30_000,
    })
  }

  suggestConversationPrompt(input: {
    sessionId: string | null
    pageLabel?: string
    roomTitle: string | null
    messages: Array<{ role: 'user' | 'assistant'; text: string }>
    recentSessions?: Array<{ title: string | null; updatedAt: string }>
    language?: string
  }): Promise<{ suggestion: string }> {
    return this.request('/v1/processing/conversation-suggestion', {
      method: 'POST',
      data: input,
      timeout: 15_000,
    })
  }

  suggestStarterPrompts(input: {
    pageLabel?: string
    roomTitle: string | null
    recentSessions: Array<{ title: string | null; updatedAt: string }>
    language?: string
  }): Promise<{ prompts: string[] }> {
    return this.request('/v1/processing/starter-prompts', {
      method: 'POST',
      data: input,
      timeout: 20_000,
    })
  }

  /**
   * 渲染层的一个对话区开始看某个会话的推流。
   * 同一个会话可能被多个对话区同时订（切页交界时新旧两层并存、恢复时重复进入），
   * 共用一条推流；换会话时先关旧的再开新的。
   */
  subscribe(contents: WebContents, sessionId: string): void {
    const existing = this.subscriptions.get(contents.id)
    if (existing && existing.sessionId === sessionId && !existing.closed) {
      existing.refs += 1
      return
    }
    this.unsubscribe(contents.id)
    const subscription: Subscription = {
      contents,
      sessionId,
      socket: null,
      closed: false,
      reconnectTimer: null,
      refs: 1,
    }
    this.subscriptions.set(contents.id, subscription)
    this.contentsLifecycle.observe(contents, () => this.unsubscribe(contents.id))
    try {
      subscription.socket = this.openSocket(subscription)
    } catch {
      // 网关尚未就绪：保留订阅，驱动拉起，起来后由重连补上。
      void this.supervisor.ensureConnection().catch(() => undefined)
      this.scheduleSessionReconnect(subscription, 750)
    }
  }

  /**
   * 退订。带会话名时只退这个会话的那份引用；多个对话区共存时，
   * 离场那一层的退订不能拆掉新页还在用的推流，退到最后一个才真断开。
   * 不带会话名全部退掉（换会话、窗口销毁）。
   */
  unsubscribe(contentsId: number, sessionId?: string): void {
    const subscription = this.subscriptions.get(contentsId)
    if (!subscription) return
    if (sessionId && subscription.sessionId !== sessionId) return
    if (sessionId && subscription.refs > 1) {
      subscription.refs -= 1
      return
    }
    subscription.closed = true
    if (subscription.reconnectTimer) clearTimeout(subscription.reconnectTimer)
    subscription.socket?.close()
    this.subscriptions.delete(contentsId)
  }

  dispose(): void {
    for (const contentsId of [...this.subscriptions.keys()]) this.unsubscribe(contentsId)
    for (const runId of [...this.runWatches.keys()]) this.stopRunWatch(runId)
  }

  private watchRun(run: AgentRun): void {
    if (!this.activity || this.runWatches.has(run.id)) return
    const watch: RunWatch = {
      sessionId: run.sessionId,
      socket: null,
      reconnectTimer: null,
      closed: false,
    }
    this.runWatches.set(run.id, watch)
    watch.socket = this.openRunWatch(run.id, watch)
  }

  private openRunWatch(runId: string, watch: RunWatch): WebSocket {
    const connection = this.supervisor.getConnection()
    const url = new URL(connection.baseUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.pathname = `/v1/agent/sessions/${encodeURIComponent(watch.sessionId)}/stream`
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${connection.token}` } })
    socket.on('message', (data) => {
      try {
        const frame: unknown = JSON.parse(data.toString())
        if (!isAgentSocketFrame(frame) || frame.type !== 'event' || frame.event.runId !== runId) return
        this.activity?.trackEvent(frame.event)
        this.eventObserver?.(frame.event)
        if (['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted'].includes(frame.event.type)) {
          this.stopRunWatch(runId)
        }
      } catch {
        // Invalid frames are ignored; reconnect/replay keeps the status projection recoverable.
      }
    })
    socket.on('close', () => {
      this.scheduleRunWatchReconnect(runId, 750)
    })
    socket.on('error', () => undefined)
    return socket
  }

  private stopRunWatch(runId: string): void {
    const watch = this.runWatches.get(runId)
    if (!watch) return
    watch.closed = true
    if (watch.reconnectTimer) clearTimeout(watch.reconnectTimer)
    watch.socket?.close()
    this.runWatches.delete(runId)
  }

  /** 网关重启窗口内 getConnection 会抛“尚未就绪”；兜住并驱动 supervisor 拉起网关，watch 保留等下一轮。 */
  private scheduleRunWatchReconnect(runId: string, delayMs: number): void {
    const watch = this.runWatches.get(runId)
    if (!watch || watch.closed) return
    if (watch.reconnectTimer) clearTimeout(watch.reconnectTimer)
    watch.reconnectTimer = setTimeout(() => {
      const current = this.runWatches.get(runId)
      if (!current || current.closed) return
      try {
        current.socket = this.openRunWatch(runId, current)
        current.reconnectTimer = null
      } catch {
        void this.supervisor.ensureConnection().catch(() => undefined)
        this.scheduleRunWatchReconnect(runId, 750)
      }
    }, delayMs)
  }

  private openSocket(subscription: Subscription): WebSocket {
    const { contents, sessionId } = subscription
    const connection = this.supervisor.getConnection()
    const url = new URL(connection.baseUrl)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.pathname = `/v1/agent/sessions/${encodeURIComponent(sessionId)}/stream`
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${connection.token}` } })
    socket.on('message', (data) => {
      // 只管仍然活着的那份订阅：换会话、退订之后旧 socket 迟到的帧不能再推进渲染层。
      if (subscription.closed || contents.isDestroyed()) return
      try {
        const frame: unknown = JSON.parse(data.toString())
        if (!isAgentSocketFrame(frame)) return
        contents.send(this.eventChannel, frame)
        if (frame.type === 'event') {
          this.activity?.trackEvent(frame.event)
          this.eventObserver?.(frame.event)
        }
      } catch {
        // Invalid runtime frames are ignored and will be recovered from history.
      }
    })
    socket.on('close', () => {
      // 换会话时旧 socket 是被主动关掉的，它的 close 不能接手新会话的重连。
      if (subscription.closed) return
      this.scheduleSessionReconnect(subscription, 750)
    })
    socket.on('error', () => undefined)
    return socket
  }

  /** 网关重启窗口内 getConnection 会抛“尚未就绪”；兜住并驱动 supervisor 拉起网关，订阅保留等下一轮。 */
  private scheduleSessionReconnect(subscription: Subscription, delayMs: number): void {
    if (subscription.closed) return
    if (subscription.reconnectTimer) clearTimeout(subscription.reconnectTimer)
    subscription.reconnectTimer = setTimeout(() => {
      if (subscription.closed) return
      try {
        subscription.socket = this.openSocket(subscription)
        subscription.reconnectTimer = null
      } catch {
        void this.supervisor.ensureConnection().catch(() => undefined)
        this.scheduleSessionReconnect(subscription, 750)
      }
    }, delayMs)
  }

  private async request<T>(path: string, config: AxiosRequestConfig = {}): Promise<T> {
    const connection = await this.supervisor.ensureConnection()
    try {
      return await this.requestWithConnection<T>(connection, path, config)
    } catch (error) {
      if (!isRecoverableConnectionError(error)) throw error
      const recoveredConnection = await this.supervisor.recoverConnection(connection)
      return this.requestWithConnection<T>(recoveredConnection, path, config)
    }
  }

  private async requestWithConnection<T>(
    connection: ReturnType<GatewaySupervisor['getConnection']>,
    path: string,
    config: AxiosRequestConfig,
  ): Promise<T> {
    const hasBody = config.data !== undefined && config.data !== null
    const response = await http.request<T & { message?: unknown }>({
      url: `${connection.baseUrl}${path}`,
      ...config,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        'Content-Type': hasBody ? 'application/json' : false,
        ...config.headers,
      },
      validateStatus: () => true,
    })
    if (response.status >= 400) {
      const body = response.data as (T & { error?: unknown; message?: unknown }) | undefined
      // 网关对 AI 中转余额耗尽返回结构化 402：抛本地化文案，
      // 渲染层弹"AI 额度不足"而不是笼统的 "An internal gateway error occurred"。
      if (body?.error === 'ai_quota_exhausted') {
        throw new Error(desktopText('error.quota.message'))
      }
      throw new Error(
        typeof body?.message === 'string'
          ? body.message
          : `Agent 请求失败（${response.status}）`,
      )
    }
    if (response.status === 204) return undefined as T
    return response.data
  }
}
