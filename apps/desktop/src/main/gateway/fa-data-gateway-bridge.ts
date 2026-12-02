import {
  isFaDataErrorCode,
  type FaBoardMove,
  type FaDataErrorCode,
  type FaFields,
  type FaListQuery,
  type FaPage,
  type FaResourceName,
  type FaRow,
} from '../../shared/fa-data'
import { isRecoverableConnectionError } from './gateway-connection-error'
import type { GatewayConnection, GatewaySupervisor } from './gateway-supervisor'

/** 网关拦下了一次读写：代码说明是哪一类，field 是出错的列。 */
export class FaDataRequestError extends Error {
  constructor(readonly code: FaDataErrorCode, message: string, readonly field: string | null = null) {
    super(message)
  }
}

const RESOURCE_NAME = /^[a-z][a-z0-9_]{0,63}$/u
const RECORD_ID = /^[A-Za-z0-9-]{1,64}$/u
const QUERY_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u
/** 请求头放不下太长的内容。 */
const EVIDENCE_MAX_LENGTH = 8_000
const OFFLINE_MESSAGE = '没有连上本地网关，稍后再试'

export function isFaDataResource(value: unknown): value is FaResourceName {
  return typeof value === 'string' && RESOURCE_NAME.test(value)
}

export function isFaDataRecordId(value: unknown): value is string {
  return typeof value === 'string' && RECORD_ID.test(value)
}

/** 新增或修改时给的字段。列名和值由网关按表检查。 */
export function isFaDataFields(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 列表的查询：键是列名，值是文字、数字或真假。 */
export function isFaDataQuery(value: unknown): value is FaListQuery {
  if (value === undefined || value === null) return true
  if (!isFaDataFields(value)) return false
  return Object.entries(value).every(([key, item]) => QUERY_KEY.test(key)
    && (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' || item === undefined))
}

/** 依据做成 JSON 放进请求头。请求头的值放不下中文，先编码。 */
function evidenceHeader(evidence: unknown): string {
  const text = JSON.stringify(evidence)
  if (text === undefined) throw new FaDataRequestError('invalid_value', '依据要是能存成 JSON 的内容', 'evidence')
  const encoded = encodeURIComponent(text)
  if (encoded.length > EVIDENCE_MAX_LENGTH) throw new FaDataRequestError('invalid_value', '依据太长了', 'evidence')
  return encoded
}

function queryString(query: FaListQuery): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

interface Attempt<T> {
  offline?: boolean
  error?: FaDataRequestError
  data?: T
}

/** FA 内容区的读写通道：每张表一套列出、取一条、新增、修改、删除。规则在网关里，这里只负责送达和带回结果。 */
export class FaDataGatewayBridge {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  list<K extends FaResourceName>(resource: K, query: FaListQuery = {}): Promise<FaPage<FaRow<K>>> {
    return this.request<FaPage<FaRow<K>>>(`/v1/fa/${resource}${queryString(query)}`)
  }

  get<K extends FaResourceName>(resource: K, id: string): Promise<FaRow<K>> {
    return this.request<FaRow<K>>(`/v1/fa/${resource}/${encodeURIComponent(id)}`)
  }

  create<K extends FaResourceName>(resource: K, fields: FaFields<K>, evidence?: unknown): Promise<FaRow<K>> {
    return this.write<FaRow<K>>(resource, 'POST', undefined, fields, evidence)
  }

  update<K extends FaResourceName>(resource: K, id: string, fields: FaFields<K>, evidence?: unknown): Promise<FaRow<K>> {
    return this.write<FaRow<K>>(resource, 'PATCH', id, fields, evidence)
  }

  remove(resource: FaResourceName, id: string): Promise<{ id: string }> {
    return this.write<{ id: string }>(resource, 'DELETE', id)
  }

  /** 看板拖拽：网关一次写入状态和排位，规则照旧检查。重复执行结果不变，断了可以重试。 */
  async moveOnBoard(dealId: string, move: FaBoardMove): Promise<FaRow<'deals'>> {
    return this.request<FaRow<'deals'>>(`/v1/fa/board/deals/${encodeURIComponent(dealId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(move),
    })
  }

  /** 在界面上登记一条新线索：只登记房间和类别，新表那一行由网关补上。 */
  async registerRoom(input: { id: string; title: string }): Promise<{ id: string; title: string; created: number }> {
    const response = await this.request<{ data: { id: string; title: string; created: number } }>('/v1/fa/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    return response.data
  }

  /** 确认或驳回一条待确认项。网关负责写回，桌面端只把结果当成功或失败。 */
  async confirmInbox(itemId: string, reject = false): Promise<{ id: string }> {
    const response = await this.request<{ data: { id: string } }>(`/v1/fa-workbench/inbox/${encodeURIComponent(itemId)}/${reject ? 'reject' : 'confirm'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return response.data ?? { id: itemId }
  }

  /** 确认时带修订：资料整理选哪一处、自己填的值都走这里。 */
  async confirmWithEdits(itemId: string, edits: Record<string, unknown>): Promise<{ id: string }> {
    const response = await this.request<{ data: { id: string } }>(`/v1/fa-workbench/inbox/${encodeURIComponent(itemId)}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ edits }),
    })
    return response.data ?? { id: itemId }
  }

  /** 数据迁移：看一份备份里有什么。 */
  async importPreview(path: string): Promise<unknown> {
    const response = await this.request<{ data: unknown }>('/v1/fa/source-import/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path }),
    })
    return response.data
  }

  /** 数据迁移：导入。 */
  async importRun(path: string): Promise<unknown> {
    const response = await this.request<{ data: unknown }>('/v1/fa/source-import/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path }),
    })
    return response.data
  }

  /** 上一次导入。 */
  async importLast(): Promise<unknown> {
    // 没导过的时候网关回 data: null：当作“没有上一次”，不报错。
    const response = await this.request<{ data: unknown }>('/v1/fa/source-import/last')
    return response?.data ?? null
  }

  /** 取网关生成的一份文件：导出的表格、打了水印的 PDF。只认 FA 自己的接口，不做通用的取文件通道。 */
  async file(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<Uint8Array> {
    if (!path.startsWith('/v1/fa/')) throw new FaDataRequestError('invalid_value', '只能取 FA 接口的文件', 'path')
    const body = init.body === undefined ? undefined : JSON.stringify(init.body)
    return this.request<Uint8Array>(path, {
      method: init.method ?? (body === undefined ? 'GET' : 'POST'),
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body,
    }, true, true)
  }

  /** 本机 FA 的全部业务行，账号数据导出用。 */
  accountExport(): Promise<unknown> {
    return this.request<unknown>('/v1/fa/account-export')
  }

  /** 新增不做自动重试：连接断了时分不清网关写没写进去，重试可能多出一条。改和删重复执行结果不变，可以重试。 */
  private async write<T>(resource: FaResourceName, method: 'POST' | 'PATCH' | 'DELETE', id?: string, fields?: unknown, evidence?: unknown): Promise<T> {
    const path = `/v1/fa/${resource}${id ? `/${encodeURIComponent(id)}` : ''}`
    // 没有内容就不说内容是 JSON，网关见到这种自相矛盾的请求会拒收。
    const headers: Record<string, string> = fields === undefined ? {} : { 'content-type': 'application/json' }
    if (evidence !== undefined) headers['x-nxcore-fa-evidence'] = evidenceHeader(evidence)
    return this.request<T>(path, { method, headers, body: fields === undefined ? undefined : JSON.stringify(fields) }, method !== 'POST')
  }

  private async request<T>(path: string, init: RequestInit = {}, retry = true, binary = false): Promise<T> {
    const connection = await this.supervisor.ensureConnection()
    let outcome = await this.attempt<T>(connection, path, init, binary)
    if (outcome.offline && retry) outcome = await this.attempt<T>(await this.supervisor.recoverConnection(connection), path, init, binary)
    if (outcome.offline) throw new FaDataRequestError('request_failed', OFFLINE_MESSAGE)
    if (outcome.error) throw outcome.error
    return outcome.data as T
  }

  /** 发一次请求。连不上和被拦下都不抛，交回调用方决定要不要换个连接再试。要的是文件时不解析，原样带回字节。 */
  private async attempt<T>(connection: GatewayConnection, path: string, init: RequestInit, binary = false): Promise<Attempt<T>> {
    try {
      const response = await fetch(`${connection.baseUrl}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${connection.token}` },
      })
      if (binary && response.ok) return { data: new Uint8Array(await response.arrayBuffer()) as T }
      const payload = await response.json().catch(() => null) as { data?: T; error?: unknown; message?: unknown; field?: unknown } | null
      if (!response.ok) {
        return { error: requestErrorOf(response.status, payload) }
      }
      return { data: payload?.data as T }
    } catch (error) {
      return isRecoverableConnectionError(error)
        ? { offline: true }
        : { error: new FaDataRequestError('request_failed', error instanceof Error ? error.message : String(error)) }
    }
  }
}

function requestErrorOf(status: number, payload: { error?: unknown; message?: unknown; field?: unknown } | null): FaDataRequestError {
  if (isFaDataErrorCode(payload?.error) && typeof payload.message === 'string') {
    return new FaDataRequestError(payload.error, payload.message, typeof payload.field === 'string' ? payload.field : null)
  }
  return new FaDataRequestError('request_failed', typeof payload?.message === 'string' ? payload.message : `FA 数据请求失败（${String(status)}）`)
}
