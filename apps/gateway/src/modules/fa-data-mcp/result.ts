/**
 * FA 数据 MCP 工具统一的返回形状。
 * 应用里的助手和 MCP 客户端拿到的是同一份：给模型看的文字，加给程序用的结构。
 */

export type FaMcpStatus =
  /** 做成了。 */
  | "ok"
  /** 没有查到匹配的记录。 */
  | "empty"
  /** 新增时已经有了同一条记录。data 里是已有的那条。 */
  | "duplicate"
  /** 批量写入做了一部分，停在第一条失败的上面。 */
  | "partial"
  /** 参数或字段不对。 */
  | "invalid_input"
  /** 没有这类记录，或没有这一条。 */
  | "not_found"
  /** 被规则拦下。message 是规则的话。 */
  | "rule_blocked"
  /** 不在这次调用的范围里。 */
  | "scope_blocked"
  /** 记录在读到以后被别人改过。 */
  | "conflict"
  /** 删除要先确认。 */
  | "needs_confirm"
  /** 导入以前要先预览。 */
  | "preview_required"
  /** 出错了。 */
  | "failed";

export interface FaMcpResult {
  readonly status: FaMcpStatus;
  /** 一句话：做成了什么，或者为什么没做成。 */
  readonly message?: string;
  /** 下一步怎么做。 */
  readonly hint?: string;
  /** 出问题的参数或字段。 */
  readonly field?: string;
  readonly data?: unknown;
  /** 文字类结果（指南、字段说明）的正文。 */
  readonly text?: string;
}

const SUCCEEDED: ReadonlySet<FaMcpStatus> = new Set(["ok", "empty", "duplicate", "partial"]);

/** 没做成的结果按工具错误上报（isError）。partial 算调用成功，要模型接着处理。 */
export function isErrorResult(result: FaMcpResult): boolean {
  return !SUCCEEDED.has(result.status);
}

/** 没做成时的固定一句话开头，加上原因和下一步。 */
export function failure(
  status: Exclude<FaMcpStatus, "ok" | "empty" | "duplicate" | "partial">,
  message: string,
  extra: { hint?: string | undefined; field?: string | undefined; data?: unknown } = {},
): FaMcpResult {
  return {
    status,
    message,
    ...(extra.hint ? { hint: extra.hint } : {}),
    ...(extra.field ? { field: extra.field } : {}),
    ...(extra.data !== undefined ? { data: extra.data } : {}),
  };
}

/** 给模型看的文字。文字类结果直接给正文；其余给一句话，再给数据。 */
export function textOf(result: FaMcpResult): string {
  if (result.text) return result.text;
  const lines: string[] = [];
  if (isErrorResult(result)) {
    lines.push(`没有做成：${result.message ?? ""}`);
    if (result.hint) lines.push(`下一步：${result.hint}`);
  } else if (result.message) {
    lines.push(result.message);
  }
  if (result.data !== undefined) lines.push(JSON.stringify(result.data));
  return lines.join("\n");
}
