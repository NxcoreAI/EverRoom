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

export interface FaSyncApi {
  status(): Promise<FaSyncStatus>
  /** 立即同步一轮：先推后拉。 */
  run(): Promise<{ pushed: number; failed: number; pulled: number }>
  /** 项目文件的原件从云端取回本地：存进本地文件库，记录的文件地址改成本地编号。 */
  materializeDocument(documentId: string, roomId?: string): Promise<{ fileId: string; cached: boolean }>
}