/** FA 云端同步：设置页看状态、立即同步。云端是 everroom_fa_saas 的 /api/v1/fa。 */
export interface FaSyncStatus {
  /** 登录了云端账号、网关拿到了登录态。 */
  connected: boolean
  /** 待推送的条数。 */
  pending: number
  /** 推失败、还在重试的条数。 */
  failed: number
  /** 最近一次整表拉取的时间；从没同步过是 null。 */
  lastFullSyncAt: string | null
  resources: Array<{ resource: string; lastFullSyncAt: string | null; error: string | null }>
}

/** 补旧系统头像的结果：本地项目总数、本来就能显示的、要补的、补好的、桶里没有的、出错的。 */
export interface FaLogoImportSummary {
  total: number
  ready: number
  wanted: number
  imported: number
  missing: number
  failed: number
  items: Array<{ roomId: string; dealId: string; source: string | null; done: 'skipped' | 'imported' | 'missing' | 'failed'; message: string | null }>
}

export interface FaSyncApi {
  status(): Promise<FaSyncStatus>
  /** 立即同步一轮：先推后拉。 */
  run(): Promise<{ pushed: number; failed: number; pulled: number }>
  /** 项目文件的原件从云端取回本地：存进本地文件库，记录的文件地址改成本地编号。 */
  materializeDocument(documentId: string, roomId?: string): Promise<{ fileId: string; cached: boolean }>
  /** 按云端对象路径取一份文件（项目头像等）：进本地文件库缓存，返回本地编号。 */
  materializeLogo(objectKey: string): Promise<{ fileId: string; cached: boolean } | null>
  /** 换项目头像：本地选好的图片推到云端，项目的头像路径改成云端对象路径。 */
  replaceDealLogo(dealId: string, localFileId: string): Promise<{ objectKey: string }>
  /** 旧系统的项目头像补到本地：线上存的项目 logo 下进本地文件库，项目表的 logo_url 改成本地条目。 */
  importLogos(): Promise<FaLogoImportSummary>
}