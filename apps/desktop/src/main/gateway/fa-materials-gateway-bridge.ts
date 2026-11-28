import type {
  FaMaterialsEvidenceDetail,
  FaMaterialsSummary,
} from '../../shared/fa-materials'
import type { GatewayConnection, GatewaySupervisor } from './gateway-supervisor'
import { isRecoverableConnectionError } from './gateway-connection-error'

const ROOM_ID_MAX_LENGTH = 128
const ID_MAX_LENGTH = 200

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= ID_MAX_LENGTH
}

/** 资料整理：读结果、发起整理、读一处原文、标缺口、确认一条“等你确认”。 */
export class FaMaterialsGatewayBridge {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  summary(roomId: string): Promise<FaMaterialsSummary> {
    return this.request(`/v1/fa-materials/projects/${encodeURIComponent(roomId)}`)
  }

  run(roomId: string, trigger: 'manual' | 'agent'): Promise<{ runId: string }> {
    return this.request(`/v1/fa-materials/projects/${encodeURIComponent(roomId)}/run`, {
      method: 'POST',
      body: JSON.stringify({ trigger }),
    })
  }

  async evidence(roomId: string, evidenceId: string): Promise<FaMaterialsEvidenceDetail> {
    const response = await this.request<{ data: FaMaterialsEvidenceDetail }>(`/v1/fa-materials/projects/${encodeURIComponent(roomId)}/evidence/${encodeURIComponent(evidenceId)}`)
    return response.data
  }

  async markGap(roomId: string, key: string, note = ''): Promise<{ ok: true }> {
    return this.request(`/v1/fa-materials/projects/${encodeURIComponent(roomId)}/gaps/${encodeURIComponent(key)}/mark`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    })
  }

  /** 确认一条：edits 里带 evidenceId（选的那一处）或者 value / text（自己填的值）。 */
  async confirm(itemId: string, edits: Record<string, unknown>): Promise<{ id: string }> {
    const response = await this.request<{ data: { id: string } }>(`/v1/fa-workbench/inbox/${encodeURIComponent(itemId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ edits }),
    })
    return response.data ?? { id: itemId }
  }

  private async request<T>(path: string, init: { method?: string; body?: string } = {}): Promise<T> {
    const connection = await this.supervisor.ensureConnection()
    try {
      return await this.requestWithConnection<T>(connection, path, init)
    } catch (error) {
      if (!isRecoverableConnectionError(error)) throw error
      const recoveredConnection = await this.supervisor.recoverConnection(connection)
      return this.requestWithConnection<T>(recoveredConnection, path, init)
    }
  }

  private async requestWithConnection<T>(connection: GatewayConnection, path: string, init: { method?: string; body?: string }): Promise<T> {
    const response = await fetch(`${connection.baseUrl}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${connection.token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: unknown; message?: unknown } | null
      throw new Error(typeof body?.message === 'string' ? body.message
        : typeof body?.error === 'string' ? body.error : `资料整理请求失败（${String(response.status)}）`)
    }
    return response.json() as Promise<T>
  }
}

export function isFaMaterialsRoomId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= ROOM_ID_MAX_LENGTH
}

export { isId as isFaMaterialsId }