import type { FaDataOwnership } from '../../shared/sources'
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
  /** 旧头像下载程序的地址和口令；由主进程补上。 */
  logoBaseUrl?: string
  logoToken?: string
}

/** 补旧系统头像的结果：本地项目总数、本来就能显示的、要补的、补好的、桶里没有的、出错的。 */
export interface FaLogoImportSummaryView {
  total: number
  ready: number
  wanted: number
  imported: number
  missing: number
  failed: number
  items: Array<{ roomId: string; dealId: string; source: string | null; done: 'skipped' | 'imported' | 'missing' | 'failed'; message: string | null }>
}

/** FA 云端同步：状态、立即同步、把登录态交给网关。 */
export class FaSyncGatewayBridge {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  status(): Promise<FaSyncStatusView> {
    return this.request<FaSyncStatusView>('/v1/fa-sync/status')
  }

  async run(): Promise<{ pushed: number; failed: number; pulled: number }> {
    return this.request<{ pushed: number; failed: number; pulled: number }>('/v1/fa-sync/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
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
    return this.request<{ fileId: string; cached: boolean }>(
      `/v1/fa-sync/documents/${encodeURIComponent(documentId)}/materialize`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(roomId ? { roomId } : {}) },
    )
  }

  /** 旧系统的项目头像补到本地：线上存的项目 logo 下进本地文件库，项目表的 logo_url 改成本地条目。 */
  async importLogos(): Promise<FaLogoImportSummaryView> {
    return this.request<FaLogoImportSummaryView>('/v1/fa-sync/import-logos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  }

  /** 按云端对象路径取一份文件（头像等），网关把它缓存到本地文件库。 */
  async materializeLogo(objectKey: string): Promise<{ fileId: string; cached: boolean } | null> {
    const result = await this.request<{ fileId: string; cached: boolean } | null>(
      `/v1/fa-sync/objects/materialize`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ objectKey }) },
    )
    return result ?? null
  }

  /** 换项目头像：本地选好的图片推到云端。 */
  async replaceDealLogo(dealId: string, localFileId: string): Promise<{ objectKey: string }> {
    return this.request<{ objectKey: string }>(
      `/v1/fa-sync/deals/${encodeURIComponent(dealId)}/logo`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ localFileId }) },
    )
  }

  /** 本机 FA 数据的归属：哪个账号、现在能不能用。 */
  async ownership(): Promise<FaDataOwnership> {
    return this.request<FaDataOwnership>('/v1/fa/account/ownership')
  }

  /** 把当前登录账号交给网关（null 是登出）。返回交完以后归属的样子。 */
  async setAccount(userId: string | null): Promise<FaDataOwnership> {
    return this.request<FaDataOwnership>('/v1/fa/account', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    })
  }

  /** 显式认领没记归属的本机数据：网关按账号和同事档案核对，对不上就拒绝。 */
  async claimOwnership(userId: string): Promise<FaDataOwnership> {
    return this.request<FaDataOwnership>('/v1/fa/account/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    })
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