/**
 * 谁在调用 FA 数据工具，以及这次调用能碰哪些数据。
 *
 * 三种调用方：
 * - 应用里“FA 项目”对话的一次运行：读和写都限定在对话绑定的那个项目。
 * - 应用里“FA 总助手”的一次运行：能读全部；只能改不属于项目的记录，能新建项目。
 * - 本机的 MCP 客户端：带着网关令牌，读和写都不限，和界面一样。
 */
import { failure, type FaMcpResult } from "./result.js";

export interface FaMcpCaller {
  /** run 是应用里助手的一次运行；http 是本机的 MCP 客户端。 */
  readonly kind: "run" | "http";
  /** run 是对话的编号；http 是 MCP 会话的编号。 */
  readonly sessionId: string;
  readonly runId?: string;
  readonly roomId?: string | null;
  readonly pageLabel?: string;
  readonly prompt?: string;
}

/** 界面上 FA 两种对话的页面标签都以它开头（渲染层 agentSessionScope.ts 定的）。 */
export const FA_PAGE_LABEL_PREFIX = "FA ";

export type FaMcpScope =
  | { readonly mode: "unrestricted" }
  | { readonly mode: "general" }
  | { readonly mode: "project"; readonly roomId: string };

/** 这次运行是不是 FA 工作台里的对话。工具只在这种运行里出现。 */
export function isFaRun(input: { pageLabel?: string }): boolean {
  return (input.pageLabel ?? "").trim().startsWith(FA_PAGE_LABEL_PREFIX);
}

export function scopeOf(caller: FaMcpCaller): FaMcpScope {
  if (caller.kind === "http") return { mode: "unrestricted" };
  if (caller.roomId) return { mode: "project", roomId: caller.roomId };
  return { mode: "general" };
}

/** 写入的来源一律是助手。依据记这次运行是哪一次、用户说了什么。 */
export function evidenceOf(caller: FaMcpCaller): unknown {
  if (caller.kind === "run") {
    return {
      kind: "agent_run",
      session_id: caller.sessionId,
      ...(caller.runId ? { run_id: caller.runId } : {}),
      ...(caller.prompt ? { prompt: caller.prompt.trim().slice(0, 300) } : {}),
    };
  }
  return { kind: "mcp_client" };
}

/** 运行不是 FA 对话时工具不该被调到。调到了就不做，说明原因。 */
export function rejectNonFaRun(caller: FaMcpCaller): FaMcpResult | null {
  if (caller.kind === "http" || isFaRun(caller)) return null;
  return failure("scope_blocked", "FA 数据工具只在 FA 工作台的对话里可用。");
}

/** 总助手里才给用的工具（新建项目、备份导入、待确认项）。项目对话里工具不出现；被直接调到时也不做。 */
export function rejectGeneralOnly(caller: FaMcpCaller): FaMcpResult | null {
  if (caller.kind === "http" || !caller.roomId) return null;
  return failure("scope_blocked", "这项操作在总助手的对话里做，项目对话里不能用。", { hint: "请用户到总助手里说。" });
}
