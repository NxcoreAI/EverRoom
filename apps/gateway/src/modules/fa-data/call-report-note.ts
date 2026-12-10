/**
 * 立项评估判断卡：结论、三条主要理由、风险点、决定日期。
 *
 * 云端那张表（和线上系统同结构）没有这几列，而云端整表同步以云端为准，拉取时会把没有的列写成空。
 * 所以这几样存在同一张表本地就有的 other_notes 列里，以一段 JSON 记下：
 *   {"verdict":"invest","review_reasons":[...],"review_risks":"…","review_decided_at":"YYYY-MM-DD"}
 * other_notes 不同步（fa-sync 把它当本地独有列），判断卡就只留在这一台机器上。
 *
 * 接口上仍按普通字段给出这几样（derived 列），界面不碰 JSON；读的时候从备注里拆，写的时候并回备注。
 * 写的时候几个字段一起给的（结论、三条理由、风险、日期），先把它们从备注里拆掉，再落盘。
 */
import type { FaRow } from "./rows.js";

const REASONS_KEY = "review_reasons";
const RISKS_KEY = "review_risks";
const DECIDED_AT_KEY = "review_decided_at";
const ADDRESSED = new Set<string>(["verdict", REASONS_KEY, RISKS_KEY, DECIDED_AT_KEY]);
const VERDICTS = new Set(["invest", "watch", "pass"]);

interface CardFields {
  verdict?: string;
  review_reasons?: string[];
  review_risks?: string;
  review_decided_at?: string;
}

/** 这次要写的是不是判断卡的字段。 */
export function cardFieldsOf(values: FaRow): CardFields | null {
  const fields: CardFields = {};
  for (const key of ADDRESSED) {
    if (!Object.hasOwn(values, key)) continue;
    const value = values[key];
    if (key === "verdict") fields.verdict = typeof value === "string" && VERDICTS.has(value) ? value : "";
    else if (key === REASONS_KEY) fields.review_reasons = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 3) : [];
    else if (key === RISKS_KEY) fields.review_risks = typeof value === "string" ? value : "";
    else fields.review_decided_at = typeof value === "string" ? value : "";
  }
  return Object.keys(fields).length > 0 ? fields : null;
}

/** 从备注列里拆出判断卡。认不出的内容算普通备注，原样不动。 */
export function readCard(notes: unknown): { card: CardFields; rest: Record<string, unknown> } {
  const raw = typeof notes === "string" ? notes.trim() : "";
  if (!raw) return { card: {}, rest: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { card: {}, rest: {} };
    const record = { ...(parsed as Record<string, unknown>) };
    const card: CardFields = {};
    if (typeof record.verdict === "string") card.verdict = VERDICTS.has(record.verdict) ? record.verdict : "";
    const reasons = record[REASONS_KEY];
    if (Array.isArray(reasons)) card.review_reasons = reasons.filter((item): item is string => typeof item === "string").slice(0, 3);
    if (typeof record[RISKS_KEY] === "string") card.review_risks = record[RISKS_KEY];
    if (typeof record[DECIDED_AT_KEY] === "string") card.review_decided_at = record[DECIDED_AT_KEY];
    for (const key of ["verdict", REASONS_KEY, RISKS_KEY, DECIDED_AT_KEY]) delete record[key];
    return { card, rest: record };
  } catch {
    return { card: {}, rest: {} };
  }
}

/** 读接口上的行：拆出判断卡，并进这一行。 */
export function withCard(row: FaRow): FaRow {
  const { card } = readCard(row.other_notes);
  return {
    ...row,
    verdict: card.verdict ?? "",
    [REASONS_KEY]: card.review_reasons ?? [],
    [RISKS_KEY]: card.review_risks ?? "",
    [DECIDED_AT_KEY]: card.review_decided_at ?? "",
  };
}

/**
 * 写一行时的备注列：把这次给的判断卡字段并进原备注，其余备注内容照旧。
 * 调用方没给备注、也没给判断卡字段时返回 undefined（不动这一列）。
 */
export function mergeNotes(current: unknown, values: FaRow, creating: boolean): string | undefined {
  const fields = cardFieldsOf(values);
  // 调用方直接给了备注、又没给判断卡字段：原样收下，不拆不改。
  if (!fields) return values.other_notes === undefined ? undefined : String(values.other_notes ?? "");
  // 给了判断卡字段：并进备注。备注也一起给了就用给的，否则用库里那一行。
  const base = values.other_notes !== undefined ? values.other_notes : creating ? "" : current;
  const { card, rest } = readCard(base);
  const next: Record<string, unknown> = { ...rest, ...card, ...fields };
  // 没填的结论写成空串，读回来就是“还没定”。
  if (typeof next.verdict !== "string") next.verdict = "";
  const reasons = Array.isArray(next[REASONS_KEY]) ? next[REASONS_KEY].filter(Boolean) : [];
  next[REASONS_KEY] = reasons.slice(0, 3);
  const risks = typeof next[RISKS_KEY] === "string" ? next[RISKS_KEY].trim() : "";
  const decidedAt = typeof next[DECIDED_AT_KEY] === "string" ? next[DECIDED_AT_KEY].trim() : "";
  const verdict = typeof next.verdict === "string" ? next.verdict : "";
  const empty = rest && Object.keys(rest).length === 0 && !verdict && reasons.length === 0 && !risks && !decidedAt;
  return empty ? "" : JSON.stringify({ verdict, [REASONS_KEY]: reasons, [RISKS_KEY]: risks, [DECIDED_AT_KEY]: decidedAt, ...rest });
}