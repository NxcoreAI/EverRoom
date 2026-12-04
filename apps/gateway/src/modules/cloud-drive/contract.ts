/**
 * 云盘传输契约（网关 ↔ SaaS ↔ 坚果云 WebDAV）。这里是唯一真源；
 * everroom_fa_saas 的 fa-cloud-drive.service.ts 里有一份逐字副本，两边改动要同步，
 * 一致性检查在网关测试 cloud-drive-contract.test.ts。
 *
 * 约定：
 * 1. 路径一律是以 / 开头的绝对路径（相对 WebDAV 根），没有 . 和 .. 段。
 * 2. 工具层只接受「相对项目挂载目录」的文件路径；网关在交给 SaaS 前拼成绝对路径，
 *    并在拼接前核一遍路径存在。助手传全路径、裸文件名、少了一层目录，一律在网关侧纠正或报错，
 *    不再把错的路径送到 SaaS 由上游回 404 再包成 502。
 * 3. 错误码固定为下表几个，SaaS 保留上游 WebDAV 的状态分类，不一律包成 502。
 */

/** 云盘接口的错误码（SaaS 的 AppError.code 与网关的 fail 码共用一套）。 */
export const CLOUD_DRIVE_ERROR_CODES = {
  /** 没配坚果云账号。 */
  notConfigured: "CLOUD_DRIVE_NOT_CONFIGURED",
  /** 坚果云连不上、认证失败或 5xx：可以稍后重试。 */
  upstream: "CLOUD_DRIVE_UPSTREAM",
  /** 目录或文件不存在：重试不会变，网关卡在拼接前就报，不送上游。 */
  notFound: "CLOUD_DRIVE_NOT_FOUND",
  /** 路径不合法（相对路径、带 .. 段、空）。 */
  invalidPath: "CLOUD_DRIVE_INVALID_PATH",
  /** 上传内容超过上限。 */
  payloadTooLarge: "CLOUD_DRIVE_PAYLOAD_TOO_LARGE",
  /** 项目没有挂云盘目录。 */
  notMounted: "CLOUD_DRIVE_NOT_MOUNTED",
  /** 云端返回 429：请求太密，等一会儿再试；立刻重试只会拖长限流。 */
  rateLimited: "CLOUD_DRIVE_RATE_LIMITED",
} as const;

export type CloudDriveErrorCode = (typeof CLOUD_DRIVE_ERROR_CODES)[keyof typeof CLOUD_DRIVE_ERROR_CODES];

/** 单个上传文件的上限：网关与 SaaS 两边一致。 */
export const CLOUD_DRIVE_UPLOAD_MAX_BYTES = 512 * 1024 * 1024;

/** 一次读文件回给助手的正文上限：超出截断并注明总字数。 */
export const CLOUD_DRIVE_READ_TEXT_LIMIT = 60_000;

/** 「列图片」递归的下探层数：真实项目里产品图常在「4. 融资材料收集/八、…/产品图」第 4 层，再深是报告渲染产物。 */
export const CLOUD_DRIVE_IMAGE_SCAN_MAX_DEPTH = 5;

/** 「列图片」单次最多列出的目录数：一次扫过整个挂载目录会触发云端限流。 */
export const CLOUD_DRIVE_IMAGE_SCAN_MAX_DIRS = 48;

/** 云盘图片登记进资料库的单张上限：真实项目的高清产品原片常到 40 MB 上下，太小的上限会把它们挡在外。 */
export const CLOUD_DRIVE_MATERIAL_MAX_BYTES = 48 * 1024 * 1024;

/**
 * 工具层 fileName 的写法（写进工具描述和给模型的说明里，与网关的解析逻辑一致）：
 * 以项目挂载目录为根、用 / 分层的相对路径。
 */
export const CLOUD_DRIVE_FILE_NAME_FORMAT = "相对项目挂载目录的路径，用 / 分层，例如「4. 融资材料收集/六、财务数据/财务三表.xlsx」；不要以 / 开头，不要只写文件名";

/** 把上游错误归到契约里的几个错误码：404 归不存在，429 归限流，401/403 与 5xx 归上游。 */
export function classifyUpstreamStatus(status: number): CloudDriveErrorCode {
  if (status === 404) return CLOUD_DRIVE_ERROR_CODES.notFound;
  if (status === 429) return CLOUD_DRIVE_ERROR_CODES.rateLimited;
  return CLOUD_DRIVE_ERROR_CODES.upstream;
}

/** WebDAV 客户端抛出的错误里取 HTTP 状态码；取不到返回 null。 */
export function statusOfError(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as { status?: unknown; response?: { status?: unknown } };
  const candidates = [record.status, record.response?.status];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isInteger(value)) return value;
  }
  return null;
}