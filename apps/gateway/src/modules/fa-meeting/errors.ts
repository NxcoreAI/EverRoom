/** 会议模块的错误：带一个代码，接口层照代码定状态码。 */
export type FaMeetingErrorCode =
  | "not_found"
  | "invalid_input"
  | "not_connected"
  | "provider_failed"
  | "quota_exceeded"
  | "confirm_blocked"
  | "not_ready";

export class FaMeetingError extends Error {
  readonly code: FaMeetingErrorCode;

  constructor(code: FaMeetingErrorCode, message: string) {
    super(message);
    this.name = "FaMeetingError";
    this.code = code;
  }
}

export function faMeetingHttpStatus(code: FaMeetingErrorCode): number {
  switch (code) {
    case "not_found":
      return 404;
    case "not_connected":
    case "not_ready":
      return 409;
    case "quota_exceeded":
      return 429;
    case "confirm_blocked":
      return 422;
    default:
      return 400;
  }
}

/** 错误的文字：写进记录、打给模型看的那一句。 */
export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** 平台命令行的错误。quota 是额度用完（飞书按月、腾讯会议按购买的使用次数），调用方要停下自动搜索。 */
export class FaMeetingProviderError extends Error {
  readonly code: "not_configured" | "auth_required" | "quota" | "not_found" | "cli";

  constructor(code: FaMeetingProviderError["code"], message: string) {
    super(message);
    this.name = "FaMeetingProviderError";
    this.code = code;
  }
}
