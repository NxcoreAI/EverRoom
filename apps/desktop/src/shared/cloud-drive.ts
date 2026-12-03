/** 云盘（AList/坚果云）的共享契约：渲染层 preload 类型与主进程桥共用。 */

export interface CloudDriveEntryDto {
  name: string
  isDir: boolean
  size: number
  modified: string | null
}

export interface CloudDriveStatusDto {
  configured: boolean
  baseUrl: string | null
  reachable: boolean
  username: string | null
  error: string | null
}

export interface CloudDriveMountDto {
  dealId: string
  drivePath: string
  mountedAt: string
}

export interface CloudDriveSuggestionDto {
  drivePath: string
  dirName: string
  matchedOn: string
}

export interface CloudDriveUploadResultDto {
  /** 本地文件的文件名（basename）。 */
  name: string
  /** 上传成功后云盘上的完整路径；失败为 null。 */
  path: string | null
  /** 失败原因；成功为 null。 */
  error: string | null
}

export interface CloudDriveApi {
  status(): Promise<CloudDriveStatusDto>
  saveConfig(input: { baseUrl: string; token: string }): Promise<CloudDriveStatusDto>
  list(path?: string): Promise<{ path: string; entries: CloudDriveEntryDto[] }>
  suggest(dealId: string): Promise<{ suggestions: CloudDriveSuggestionDto[] }>
  getMount(dealId: string): Promise<CloudDriveMountDto | null>
  setMount(dealId: string, drivePath: string): Promise<CloudDriveMountDto>
  removeMount(dealId: string): Promise<void>
  /** 把本地文件上传到挂载目录（一次一个请求，逐个返回结果）。 */
  upload(dealId: string, localPaths: string[], subPath?: string): Promise<CloudDriveUploadResultDto[]>
}
