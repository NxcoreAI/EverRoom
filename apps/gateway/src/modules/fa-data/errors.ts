/**
 * FA 内容区接口的领域错误。接口层按 code 映射成 4xx；其他错误交给全局错误处理。
 * 不是项目的成员用 forbidden，报“权限不足”：项目在名单里本来就看得见，再报“不存在”只会让人以为点了没反应。
 * 找不到记录、找不到资源才用 record_not_found。
 */
export type FaDataErrorCode =
  | "resource_not_found"
  | "record_not_found"
  | "forbidden"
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
    case "forbidden":
      return 403;
    case "read_only":
      return 405;
    case "duplicate":
    case "not_ready":
      return 409;
    default:
      return 422;
  }
}
