import type {
  FaMeetingBrief,
  FaMeetingBriefExports,
  FaMeetingBriefReport,
  FaMeetingInboxView,
  FaMeetingProjectEntry,
  FaMeetingRecordView,
  FaMeetingStatus,
} from '../../shared/fa-meeting'
import { isRecoverableConnectionError } from './gateway-connection-error'
import type { GatewayConnection, GatewaySupervisor } from './gateway-supervisor'

/** 网关的会议接口没办成这件事：代码说明是哪一类，message 是给人看的一句。 */
export class FaMeetingRequestError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid_input' | 'not_connected' | 'provider_failed' | 'quota_exceeded' | 'confirm_blocked' | 'not_ready' | 'request_failed',
    message: string,
  ) {
    super(message)
  }
}

const ID = /^[A-Za-z0-9-]{1,64}$/u
const IMPORT_TEXT_MAX = 2_000
const OFFLINE_MESSAGE = '没有连上本地网关，稍后再试'

type FaMeetingCode = FaMeetingRequestError['code']
const CODES: ReadonlySet<string> = new Set<FaMeetingCode>([
  'not_found', 'invalid_input', 'not_connected', 'provider_failed', 'quota_exceeded', 'confirm_blocked', 'not_ready', 'request_failed',
])

/** 会议、条目、项目的编号。 */
export function isFaMeetingId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value)
}

/** 贴来的链接或会议号：一段不太长的文字。 */
export function isFaMeetingImportText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= IMPORT_TEXT_MAX
}

/** 一组要留的序号，或者“不要”的序号。 */
function indexesOf(value: unknown): number[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'number' && Number.isInteger(item) && item >= 0)) {
    throw new FaMeetingRequestError('invalid_input', '序号要是不小于 0 的整数')
  }
  return value
}

/** 渲染层送来的取舍，形状不对就在这里拦下，不送去网关。 */
export function meetingConfirmBodyOf(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new FaMeetingRequestError('invalid_input', '确认的内容要是一个对象')
  const { selection, link } = value as { selection?: unknown; link?: unknown }
  const body: Record<string, unknown> = {}
  if (selection !== undefined && selection !== null) {
    if (typeof selection !== 'object' || Array.isArray(selection)) throw new FaMeetingRequestError('invalid_input', '取舍要是一个对象')
    const picked = selection as Record<string, unknown>
    const skipTodos = indexesOf(picked.skipTodos)
    const disposition = picked.disposition
    if (disposition !== undefined && typeof disposition !== 'string') throw new FaMeetingRequestError('invalid_input', '态度要是一段文字')
    // 空的序号、空的态度、没勾的开关不带：带了也是“没改”。一样都没改就不带取舍。
    const choice = {
      ...(skipTodos !== undefined && skipTodos.length > 0 ? { skipTodos } : {}),
      ...(picked.skipSchedule === true ? { skipSchedule: true } : {}),
      ...(picked.skipFollowStatus === true ? { skipFollowStatus: true } : {}),
      ...(typeof disposition === 'string' && disposition ? { disposition } : {}),
    }
    if (Object.keys(choice).length > 0) body.selection = choice
  }
  if (link !== undefined && link !== null) {
    if (typeof link !== 'object' || Array.isArray(link)) throw new FaMeetingRequestError('invalid_input', '选的项目要是一个对象')
    const picked = link as Record<string, unknown>
    if (!isFaMeetingId(picked.dealId)) throw new FaMeetingRequestError('invalid_input', '要先选一个项目')
    body.link = {
      dealId: picked.dealId,
      ...(isFaMeetingId(picked.firmId) ? { firmId: picked.firmId } : {}),
      ...(isFaMeetingId(picked.contactId) ? { contactId: picked.contactId } : {}),
      ...(isFaMeetingId(picked.eventId) ? { eventId: picked.eventId } : {}),
    }
  }
  return body
}

interface Attempt<T> {
  offline?: boolean
  error?: FaMeetingRequestError
  data?: T
}

/** FA 会议的通道：会前简报、会议条目、按链接导入、项目里的会议。规则在网关里，这里只负责送达和带回结果。 */
export class FaMeetingGatewayBridge {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  brief(eventId: string): Promise<FaMeetingBrief> {
    return this.request<FaMeetingBrief>(`/v1/fa-meeting/brief?eventId=${encodeURIComponent(eventId)}`)
  }

  refreshBrief(eventId: string): Promise<FaMeetingBrief> {
    return this.request<FaMeetingBrief>(`/v1/fa-meeting/brief/${encodeURIComponent(eventId)}/refresh`, { method: 'POST' }, false)
  }

  refreshBriefReport(eventId: string): Promise<FaMeetingBriefReport> {
    return this.request<FaMeetingBriefReport>(`/v1/fa-meeting/brief/${encodeURIComponent(eventId)}/report/refresh`, { method: 'POST' }, false)
  }

  exportBrief(eventId: string, options: { pdf: boolean }): Promise<FaMeetingBriefExports> {
    return this.request<FaMeetingBriefExports>(`/v1/fa-meeting/brief/${encodeURIComponent(eventId)}/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pdf: options.pdf }),
    }, false)
  }

  inboxItem(itemId: string): Promise<FaMeetingInboxView> {
    return this.request<FaMeetingInboxView>(`/v1/fa-meeting/inbox/${encodeURIComponent(itemId)}`)
  }

  confirmInbox(itemId: string, body?: Record<string, unknown>): Promise<{ id: string; status: string }> {
    return this.request<{ id: string; status: string }>(`/v1/fa-meeting/inbox/${encodeURIComponent(itemId)}/confirm`, {
      method: 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    }, false)
  }

  rejectInbox(itemId: string): Promise<{ id: string; status: string }> {
    return this.request<{ id: string; status: string }>(`/v1/fa-meeting/inbox/${encodeURIComponent(itemId)}/reject`, { method: 'POST' }, false)
  }

  importMeeting(input: { text: string; dealId?: string | null }): Promise<{ records: FaMeetingRecordView[]; reasons: string[] }> {
    return this.request<{ records: FaMeetingRecordView[]; reasons: string[] }>('/v1/fa-meeting/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: input.text, ...(input.dealId ? { dealId: input.dealId } : {}) }),
    }, false)
  }

  projectMeetings(dealId: string): Promise<{ items: FaMeetingProjectEntry[] }> {
    return this.request<{ items: FaMeetingProjectEntry[] }>(`/v1/fa-meeting/projects/${encodeURIComponent(dealId)}/meetings`)
  }

  status(): Promise<FaMeetingStatus> {
    return this.request<FaMeetingStatus>('/v1/fa-meeting/status')
  }

  /** 读在连接断了以后换个连接再试一次。确认、驳回、导入是写，不自动重试：分不清网关办没办成，重试可能做两遍。 */
  private async request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
    const connection = await this.supervisor.ensureConnection()
    let outcome = await this.attempt<T>(connection, path, init)
    if (outcome.offline && retry) outcome = await this.attempt<T>(await this.supervisor.recoverConnection(connection), path, init)
    if (outcome.offline) throw new FaMeetingRequestError('request_failed', OFFLINE_MESSAGE)
    if (outcome.error) throw outcome.error
    return outcome.data as T
  }

  /** 发一次请求。连不上和没办成都不抛，交回调用方决定要不要换个连接再试。 */
  private async attempt<T>(connection: GatewayConnection, path: string, init: RequestInit): Promise<Attempt<T>> {
    try {
      const response = await fetch(`${connection.baseUrl}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${connection.token}` },
      })
      const payload = await response.json().catch(() => null) as { data?: T; error?: unknown; message?: unknown } | null
      if (!response.ok) return { error: requestErrorOf(response.status, payload) }
      return { data: payload?.data as T }
    } catch (error) {
      return isRecoverableConnectionError(error)
        ? { offline: true }
        : { error: new FaMeetingRequestError('request_failed', error instanceof Error ? error.message : String(error)) }
    }
  }
}

function requestErrorOf(status: number, payload: { error?: unknown; message?: unknown } | null): FaMeetingRequestError {
  if (typeof payload?.error === 'string' && CODES.has(payload.error)) {
    return new FaMeetingRequestError(payload.error as FaMeetingCode, typeof payload.message === 'string' ? payload.message : payload.error)
  }
  return new FaMeetingRequestError('request_failed', typeof payload?.message === 'string' ? payload.message : `FA 会议请求失败（${String(status)}）`)
}
