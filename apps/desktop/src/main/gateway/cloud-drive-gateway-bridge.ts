import { basename } from 'node:path'
import { readFile } from 'node:fs/promises'
import type {
  CloudDriveApi,
  CloudDriveEntryDto,
  CloudDriveMountDto,
  CloudDriveStatusDto,
  CloudDriveSuggestionDto,
  CloudDriveUploadResultDto,
} from '../../shared/cloud-drive'
import type { GatewaySupervisor } from './gateway-supervisor'

/**
 * 渲染器 → gateway cloud-drive 模块的 IPC 桥。
 * 与 KnowledgeGatewayBridge 同构（Bearer token 只在主进程，渲染器零感知）。
 * getMount 的 404（还没挂载）在桥里转成 null，渲染层不把「没挂」当错误。
 */
export class CloudDriveGatewayBridge implements CloudDriveApi {
  constructor(private readonly supervisor: GatewaySupervisor) {}

  status(): Promise<CloudDriveStatusDto> {
    return this.request('/v1/cloud-drive/status')
  }

  saveConfig(input: { baseUrl: string; token: string }): Promise<CloudDriveStatusDto> {
    return this.request('/v1/cloud-drive/config', { method: 'PUT', body: JSON.stringify(input) })
  }

  list(path?: string): Promise<{ path: string; entries: CloudDriveEntryDto[] }> {
    const query = path ? `?${new URLSearchParams({ path })}` : ''
    return this.request(`/v1/cloud-drive/list${query}`)
  }

  suggest(dealId: string): Promise<{ suggestions: CloudDriveSuggestionDto[] }> {
    return this.request(`/v1/cloud-drive/projects/${encodeURIComponent(dealId)}/suggest`)
  }

  async getMount(dealId: string): Promise<CloudDriveMountDto | null> {
    try {
      return await this.request(`/v1/cloud-drive/projects/${encodeURIComponent(dealId)}/mount`)
    } catch (error) {
      if (error instanceof CloudDriveNotFound) return null
      throw error
    }
  }

  setMount(dealId: string, drivePath: string): Promise<CloudDriveMountDto> {
    return this.request(`/v1/cloud-drive/projects/${encodeURIComponent(dealId)}/mount`, {
      method: 'PUT',
      body: JSON.stringify({ drivePath }),
    })
  }

  async removeMount(dealId: string): Promise<void> {
    try {
      await this.request(`/v1/cloud-drive/projects/${encodeURIComponent(dealId)}/mount`, { method: 'DELETE' })
    } catch (error) {
      if (error instanceof CloudDriveNotFound) return
      throw error
    }
  }

  /** 逐个文件上传到挂载目录（可选子目录）；一个失败不影响其余，结果逐个带回。 */
  async upload(dealId: string, localPaths: string[], subPath?: string): Promise<CloudDriveUploadResultDto[]> {
    const results: CloudDriveUploadResultDto[] = []
    for (const localPath of localPaths) {
      const name = basename(localPath)
      try {
        const bytes = await readFile(localPath)
        const form = new FormData()
        if (subPath && subPath.trim()) form.append('path', subPath.trim())
        form.append('file', new Blob([new Uint8Array(bytes)]), name)
        const saved = await this.postForm(`/v1/cloud-drive/projects/${encodeURIComponent(dealId)}/files`, form)
        results.push({ name, path: (saved as { path: string }).path, error: null })
      } catch (error) {
        results.push({ name, path: null, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  }

  /** multipart 表单请求：Content-Type 由 fetch 按 FormData 边界生成，不能手动指定。 */
  private async postForm(path: string, form: FormData): Promise<unknown> {
    const connection = this.supervisor.getConnection()
    const response = await fetch(`${connection.baseUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${connection.token}` },
      body: form,
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: unknown; error?: unknown } | null
      const message = typeof body?.message === 'string' && body.message
        ? body.message
        : typeof body?.error === 'string' ? body.error : `云盘上传失败（${response.status}）`
      throw new Error(message)
    }
    return response.json()
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const connection = this.supervisor.getConnection()
    const response = await fetch(`${connection.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    })
    if (!response.ok) {
      if (response.status === 404) throw new CloudDriveNotFound(path)
      const body = await response.json().catch(() => null) as { message?: unknown; error?: unknown } | null
      const message = typeof body?.message === 'string' && body.message
        ? body.message
        : typeof body?.error === 'string' ? body.error : `云盘服务请求失败（${response.status}）`
      throw new Error(message)
    }
    if (response.status === 204) return undefined as T
    return response.json() as Promise<T>
  }
}

class CloudDriveNotFound extends Error {
  constructor(path: string) {
    super(`云盘资源不存在：${path}`)
  }
}
