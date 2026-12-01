import type { GatewayConnection, GatewaySupervisor } from './gateway-supervisor'

export interface FaSyncStatusView {
  connected: boolean
  pending: number
  failed: number
  lastFullSyncAt: string | null
  resources: Array<{ resource: string; lastFullSyncAt: string | null; error: string | null }>
}

export interface FaCloudSessionView {
  baseUrl: string
  accessToken: string
  userId: string
}

/** FA 云端同步：状态、立即同步、把登录态交给网关。 */
export class FaSyncGatewayBridge {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  status(): Promise<FaSyncStatusView> {
    return this.request<FaSyncStatusView>('/v1/fa-sync/status')
  }

  async run(): Promise<{ pushed: number; failed: number; pulled: number }> {
    const response = await this.request<{ data: { pushed: number; failed: number; pulled: number } }>('/v1/fa-sync/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return response.data
  }

  async setSession(session: FaCloudSessionView): Promise<void> {
    await this.request('/v1/fa-sync/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(session),
    })
  }

  async clearSession(): Promise<void> {
    await this.request('/v1/fa-sync/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clear: true }),
    })
  }

  /** 项目文件的原件从云端取回本地（网关注册进本地文件库）。 */
  async materializeDocument(documentId: string, roomId?: string): Promise<{ fileId: string; cached: boolean }> {
    const response = await this.request<{ data: { fileId: string; cached: boolean } }>(
      `/v1/fa-sync/documents/${encodeURIComponent(documentId)}/materialize`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(roomId ? { roomId } : {}) },
    )
    return response.data
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const connection = await this.ensureConnection()
    const response = await fetch(`${connection.baseUrl}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${connection.token}` },
    })
    const payload = await response.json().catch(() => null) as { data?: T; error?: unknown; message?: unknown } | null
    if (!response.ok) {
      throw new Error(typeof payload?.message === 'string' ? payload.message
        : typeof payload?.error === 'string' ? payload.error : `FA 同步请求失败（${String(response.status)}）`)
    }
    return (payload?.data ?? payload) as T
  }

  private async ensureConnection(): Promise<GatewayConnection> {
    return this.supervisor.ensureConnection()
  }
}