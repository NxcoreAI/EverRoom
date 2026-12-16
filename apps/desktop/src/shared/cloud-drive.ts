/** 云盘（AList/坚果云）的共享契约：渲染层 preload 类型与主进程桥共用。 */

export interface CloudDriveEntryDto {
  name: string
  isDir: boolean
  size: number
  modified: string | null
}

export type CloudDriveMode = 'local_nutstore' | 'saas_webdav' | 'alist' | 'unconfigured'

export interface CloudDriveStatusDto {
  configured: boolean
  baseUrl: string | null
  reachable: boolean
  username: string | null
  error: string | null
  mode?: CloudDriveMode
  localRoot?: string | null
}

export interface LocalNutstoreDetectionDto {
  appInstalled: boolean
  appPath: string | null
  detectedSyncRoots: string[]
  recommendedRoot: string | null
}

export interface NutstoreInstallResultDto {
  ok: boolean
  method: 'installer_opened' | 'download_page_opened'
  installerPath: string | null
  message: string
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
  /** 在系统文件管理器（Finder/资源管理器）中打开项目在本机坚果云里的真实目录。 */
  openLocalMirror(dealId: string): Promise<{ opened: boolean; path: string | null; error?: string }>
  /** 探测本机坚果云客户端安装状态与常见同步根目录。 */
  detectLocalNutstore(): Promise<LocalNutstoreDetectionDto>
  /** 配置或清除本机坚果云同步根目录（传入 null 切回云端 WebDAV 模式）。 */
  setLocalNutstoreRoot(rootPath: string | null): Promise<CloudDriveStatusDto>
  /** 弹出系统目录选择器选择本地坚果云同步目录并自动生效。 */
  pickLocalNutstoreRoot(): Promise<{ selected: string | null; status: CloudDriveStatusDto | null }>
  /** 一键下载坚果云官方安装包并拉起安装器（失败时自动打开官网下载页）。 */
  installNutstore(): Promise<NutstoreInstallResultDto>
  /** 启动本机已安装的坚果云客户端。 */
  launchNutstore(): Promise<{ ok: boolean; error?: string }>
}
