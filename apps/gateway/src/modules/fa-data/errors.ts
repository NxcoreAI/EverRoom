/**
 * FA 内容区接口的领域错误。接口层按 code 映射成 4xx；其他错误交给全局错误处理。
 * 越权和不存在一律用 record_not_found，和 SaaS 的做法一致：不让人靠报错猜出哪一条记录存在。
 */
export type FaDataErrorCode =
  | "resource_not_found"
  | "record_not_found"
  | "invalid_value"
  | "empty_update"
  | "read_only"
  | "duplicate"
  | "invalid_query"
  | "rule_blocked"
  | "not_ready";

export class FaDataError extends Error {
  readonly code: FaDataErrorCode;
  readonly field: string | undefined;

  constructor(code: FaDataErrorCode, message: string, field?: string) {
    super(message);
    this.name = "FaDataError";
    this.code = code;
    this.field = field;
  }
}

export function faDataHttpStatus(code: FaDataErrorCode): number {
  switch (code) {
    case "resource_not_found":
    case "record_not_found":
      return 404;
    case "read_only":
      return 405;
    case "duplicate":
      return 409;
    default:
      return 422;
  }
}
