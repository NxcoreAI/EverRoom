/**
 * 重复调用守卫与只读去重：
 * 1. 连续相同调用守卫（trackRepeatedCall）：同一工具连续用完全相同的参数调 N 次，判定为原地打转。
 * 2. 同轮只读去重缓存（ReadCallMemoState）：同一 run 内无写入介入时，用完全相同参数再次调用
 *    纯只读工具，直接短路返回提示，避免反复拉取同一份材料或重复盘点。
 * 3. 同类检索刷屏守卫（SearchThrashState）：同一检索工具换词连刷或累计过多（排除合法分页），
 *    单次纠偏引导模型停止盲搜并基于已有资料推进生成。
 */
export interface RepeatedCallState {
  /** 上一次调用的签名（工具名 + 参数）。 */
  signature: string | null;
  /** 连续相同签名的次数。 */
  count: number;
}

/** 连续多少次完全相同的调用判定为打转。 */
export const DEFAULT_MAX_REPEATED_CALLS = 5;

export function createRepeatedCallState(): RepeatedCallState {
  return { signature: null, count: 0 };
}

/** 参数规范化：递归按 key 排序序列化，避免对象字面量顺序导致的假不同。 */
export function canonicalArgs(args: unknown): string {
  if (args === null || typeof args !== "object") return JSON.stringify(args) ?? "";
  if (Array.isArray(args)) return `[${args.map((item) => canonicalArgs(item)).join(",")}]`;
  const record = args as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalArgs(record[key])}`)
    .join(",")}}`;
}

export function toolCallSignature(name: unknown, args: unknown): string {
  return `${typeof name === "string" ? name : "tool"}\u0000${canonicalArgs(args)}`;
}

/**
 * 记录一次调用，返回是否已经连续重复到上限。
 * 任何一次不同的调用都会把计数清零——只抓「紧邻的连续重复」。
 */
export function trackRepeatedCall(
  state: RepeatedCallState,
  name: unknown,
  args: unknown,
  limit: number = DEFAULT_MAX_REPEATED_CALLS,
): boolean {
  const signature = toolCallSignature(name, args);
  if (state.signature === signature) {
    state.count += 1;
  } else {
    state.signature = signature;
    state.count = 1;
  }
  return limit > 0 && state.count >= limit;
}

/**
 * 命中打转/空转时的处置：先纠偏一次，再犯才中止。
 *
 * 直接杀掉会浪费「其实会干、只是起手用错工具」的情况（实测模型先连刷 8 个 echo，
 * 给它一句"别用 bash 打点"就能拐回来）。所以第一次只注入纠偏提示并清零计数，
 * 第二次命中才真正中止。
 */
export type StallAction = "none" | "steer" | "abort";

export function resolveStallAction(hit: boolean, alreadySteered: boolean): StallAction {
  if (!hit) return "none";
  return alreadySteered ? "abort" : "steer";
}

/** 纯只读、同一 run 内无写入介入时可安全去重复用的工具集合。 */
export const READ_MEMO_TOOLS: ReadonlySet<string> = new Set([
  "project_dossier",
  "fa_guide",
  "fa_schema",
  "fa_list",
  "fa_get",
  "fa_inbox_list",
  "fa_investor_match",
  "fa_meeting_brief",
  "bp_template_get",
  "file_search",
  "file_read",
  "context_room_document_list",
  "context_room_document_read",
  "context_room_context_get",
  "cloud_drive_status",
  "cloud_drive_mount_info",
  "cloud_drive_list",
  "cloud_drive_images",
  "cloud_drive_read",
  "wiki_search",
  "wiki_read",
  "memory_search",
  "conversation_search",
]);

export function isReadOnlyMemoTool(name: unknown): boolean {
  return typeof name === "string" && READ_MEMO_TOOLS.has(name);
}

export interface ReadCallMemoEntry {
  ordinal: number;
  name: string;
  chars: number;
  preview: string;
}

export interface ReadCallMemoState {
  entries: Map<string, ReadCallMemoEntry>;
  ordinal: number;
}

export function createReadCallMemoState(): ReadCallMemoState {
  return { entries: new Map(), ordinal: 0 };
}

const SHORT_MEMO_PREVIEW_CHARS = 600;

/** 命中同轮只读缓存时返回短路提示文本；未命中返回 null。 */
export function lookupReadCallMemo(
  state: ReadCallMemoState,
  name: string,
  args: unknown,
): string | null {
  if (!READ_MEMO_TOOLS.has(name)) return null;
  const hit = state.entries.get(toolCallSignature(name, args));
  if (!hit) return null;
  const header = `[本轮已完成相同调用] ${name} 此前已用完全相同的参数执行过（第 ${hit.ordinal} 次只读调用，共 ${hit.chars} 字符），期间无数据写入变更。请直接复用本轮已有结果推进下一步，不要重复调用同一工具。`;
  return hit.chars <= SHORT_MEMO_PREVIEW_CHARS && hit.preview
    ? `${header}\n原结果：\n${hit.preview}`
    : header;
}

/** 记录一次成功的只读工具调用。 */
export function recordReadCallMemo(
  state: ReadCallMemoState,
  name: string,
  args: unknown,
  resultText: string,
): void {
  if (!READ_MEMO_TOOLS.has(name)) return;
  state.ordinal += 1;
  state.entries.set(toolCallSignature(name, args), {
    ordinal: state.ordinal,
    name,
    chars: resultText.length,
    preview: resultText.length <= SHORT_MEMO_PREVIEW_CHARS ? resultText : "",
  });
}

/** 发生写操作后清空只读缓存，确保写后复查能拿到最新数据。 */
export function invalidateReadCallMemoOnMutation(state: ReadCallMemoState): void {
  state.entries.clear();
}

/** 易发生“换词盲搜”的探测/检索工具。 */
export const SEARCH_THRASH_TOOLS: ReadonlySet<string> = new Set([
  "file_search",
  "wiki_search",
  "memory_search",
  "conversation_search",
  "web_search",
  "cloud_drive_status",
  "cloud_drive_mount_info",
]);

export const DEFAULT_CONSECUTIVE_SEARCH_LIMIT = 4;
export const DEFAULT_TOTAL_SEARCH_LIMIT = 6;

export interface SearchThrashState {
  counts: Map<string, number>;
  lastTool: string | null;
  consecutiveCount: number;
  lastOffset: number;
  lastPage: number;
}

export function createSearchThrashState(): SearchThrashState {
  return {
    counts: new Map(),
    lastTool: null,
    consecutiveCount: 0,
    lastOffset: 0,
    lastPage: 1,
  };
}

function numericField(args: unknown, key: string): number | null {
  if (!args || typeof args !== "object") return null;
  const raw = (args as Record<string, unknown>)[key];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

/**
 * 追踪同一检索/探测工具的刷屏（排除合法分页 offset/page 递增）。
 * 返回 true 表示达到换词盲搜阈值，应注入一次纠偏提示。
 */
export function trackSearchToolThrash(
  state: SearchThrashState,
  name: unknown,
  args: unknown,
  limits: { consecutive?: number; total?: number } = {},
): boolean {
  if (typeof name !== "string" || !SEARCH_THRASH_TOOLS.has(name)) {
    state.lastTool = null;
    state.consecutiveCount = 0;
    state.lastOffset = 0;
    state.lastPage = 1;
    return false;
  }
  const offset = numericField(args, "offset") ?? 0;
  const page = numericField(args, "page") ?? 1;
  const isPagination = state.lastTool === name
    && ((offset > 0 && offset > state.lastOffset) || (page > 1 && page > state.lastPage));
  if (isPagination) {
    state.lastOffset = offset;
    state.lastPage = page;
    return false;
  }
  const total = (state.counts.get(name) ?? 0) + 1;
  state.counts.set(name, total);
  if (state.lastTool === name) {
    state.consecutiveCount += 1;
  } else {
    state.lastTool = name;
    state.consecutiveCount = 1;
  }
  state.lastOffset = offset;
  state.lastPage = page;
  const maxConsecutive = limits.consecutive ?? DEFAULT_CONSECUTIVE_SEARCH_LIMIT;
  const maxTotal = limits.total ?? DEFAULT_TOTAL_SEARCH_LIMIT;
  return state.consecutiveCount >= maxConsecutive || total >= maxTotal;
}
