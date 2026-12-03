import type {
  FaInstitutionProfileView,
  FaMaterialItem,
  FaProjectMatchView,
  FaProjectSummaryView,
  FaProjectWorkbenchView,
  FaSidebarView,
  FaTimelineEntry,
  FaTodayView,
} from '../../shared/fa-workbench'
import type { GatewayConnection, GatewaySupervisor } from './gateway-supervisor'
import { isRecoverableConnectionError } from './gateway-connection-error'

const TIMEZONE_MAX_LENGTH = 64
const ROOM_ID_MAX_LENGTH = 128

/** 时区是可空的查询参数：没传时由网关按系统时区划分"今天"。 */
function timezoneQuery(timezone: string | undefined): string {
  return timezone ? `?timezone=${encodeURIComponent(timezone.slice(0, TIMEZONE_MAX_LENGTH))}` : ''
}

export function isFaWorkbenchRoomId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= ROOM_ID_MAX_LENGTH
}

/** FA 工作台只读数据：名单、今日、项目详情与时间线、机构档案。 */
export class FaWorkbenchGatewayBridge {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  sidebar(timezone?: string): Promise<FaSidebarView> {
    return this.request(`/v1/fa-workbench/sidebar${timezoneQuery(timezone)}`)
  }

  today(timezone?: string): Promise<FaTodayView> {
    return this.request(`/v1/fa-workbench/today${timezoneQuery(timezone)}`)
  }

  project(roomId: string, timezone?: string): Promise<FaProjectWorkbenchView> {
    return this.request(`/v1/fa-workbench/projects/${encodeURIComponent(roomId)}${timezoneQuery(timezone)}`)
  }

  timeline(roomId: string, timezone?: string): Promise<{ items: FaTimelineEntry[] }> {
    return this.request(`/v1/fa-workbench/projects/${encodeURIComponent(roomId)}/timeline${timezoneQuery(timezone)}`)
  }

  materials(roomId: string): Promise<{ items: FaMaterialItem[] }> {
    return this.request(`/v1/fa-workbench/projects/${encodeURIComponent(roomId)}/materials`)
  }

  institution(roomId: string, timezone?: string): Promise<FaInstitutionProfileView> {
    return this.request(`/v1/fa-workbench/institutions/${encodeURIComponent(roomId)}${timezoneQuery(timezone)}`)
  }

  summary(roomId: string): Promise<{ summary: FaProjectSummaryView | null }> {
    return this.request(`/v1/fa-workbench/projects/${encodeURIComponent(roomId)}/summary`)
  }

  match(roomId: string, input: { round?: string; tracks?: string[] } = {}): Promise<{ match: FaProjectMatchView | null }> {
    const query = new URLSearchParams()
    if (input.round) query.set('round', input.round)
    if (input.tracks && input.tracks.length > 0) query.set('tracks', input.tracks.join('|'))
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return this.request(`/v1/fa-workbench/projects/${encodeURIComponent(roomId)}/match${suffix}`)
  }

  private async request<T>(path: string): Promise<T> {
    const connection = await this.supervisor.ensureConnection()
    try {
      return await this.requestWithConnection<T>(connection, path)
    } catch (error) {
      if (!isRecoverableConnectionError(error)) throw error
      const recoveredConnection = await this.supervisor.recoverConnection(connection)
      return this.requestWithConnection<T>(recoveredConnection, path)
    }
  }

  private async requestWithConnection<T>(connection: GatewayConnection, path: string): Promise<T> {
    const response = await fetch(`${connection.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${connection.token}` },
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: unknown; message?: unknown } | null
      throw new Error(typeof body?.message === 'string' ? body.message
        : typeof body?.error === 'string' ? body.error : `FA 工作台请求失败（${String(response.status)}）`)
    }
    return response.json() as Promise<T>
  }
}
