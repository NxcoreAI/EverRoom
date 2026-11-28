/**
 * 会议模块用的小工具：名字怎么算对上、来源的原话怎么算在一段里、模型输出里的 JSON 怎么取。
 * 都是纯函数。
 */
import { createHash } from "node:crypto";
import type { FaMeetingSegment } from "./types.js";

const PUNCTUATION = /[\s·•.,，。、;；:：!！?？'"“”‘’`´()（）[\]【】<>《》\-_—~/\\|]+/gu;

/** 比较名字和原话以前去掉的东西：空白和中英文标点。 */
export function squash(value: string): string {
  return value.toLowerCase().replace(PUNCTUATION, "");
}

export function normalizeName(value: string): string {
  return squash(value);
}

const MIN_NAME_LENGTH = 2;

/** 两个名字是不是同一个人：去掉标点空白以后一样，或者短的完全落在长的里面。 */
export function namesMatch(left: string, right: string): boolean {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (a.length < MIN_NAME_LENGTH || b.length < MIN_NAME_LENGTH) return false;
  return a === b || a.includes(b) || b.includes(a);
}

/** 名单里有没有这个人。 */
export function anyNameMatch(name: string, names: readonly string[]): boolean {
  const cleaned = normalizeName(name);
  if (cleaned.length < MIN_NAME_LENGTH) return false;
  return names.some((candidate) => namesMatch(name, candidate));
}

/** 秒数写成 0:05:03 或 12:03。 */
export function clockOf(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (value: number): string => String(value).padStart(2, "0");
  return h > 0 ? `${String(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** "12:03" 或 "1:02:03" 写成秒数；认不出返回 null。 */
export function secondsOfClock(value: string): number | null {
  const match = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})\s*$/u.exec(value);
  if (!match) return null;
  const h = Number(match[1] ?? 0);
  const m = Number(match[2]);
  const s = Number(match[3]);
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}

export function contentHash(segments: readonly FaMeetingSegment[]): string {
  return createHash("sha256").update(JSON.stringify(segments)).digest("hex").slice(0, 32);
}

export function hashOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

const MIN_QUOTE_CHARS = 2;

/** 原话是不是出自这一段。原话至少两个字；标点和空白不计。原话很长时，前六成在就算。 */
export function quoteInSegment(quote: string, text: string): boolean {
  const q = squash(quote);
  const t = squash(text);
  if (q.length < MIN_QUOTE_CHARS || t.length === 0) return false;
  if (t.includes(q)) return true;
  const head = q.slice(0, Math.max(MIN_QUOTE_CHARS, Math.floor(q.length * 0.6)));
  return head.length >= MIN_QUOTE_CHARS && t.includes(head);
}

/** 从模型的输出里取第一个完整的 JSON 对象。前后带说明文字、带代码围栏都认。 */
export function parseJsonObject(text: string): Record<string, unknown> {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{") {
      depth += 1;
      if (start < 0) start = index;
    } else if (char === "}" && start >= 0) {
      depth -= 1;
      if (depth === 0) {
        const parsed = JSON.parse(text.slice(start, index + 1)) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) break;
        return parsed as Record<string, unknown>;
      }
    }
  }
  throw new Error("输出里没有 JSON 对象");
}

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

export const asText = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

export const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** 一列文字：只留是文字的。 */
export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** 带时区的时间字符串；无效返回 null。 */
export function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

/** 日程表里存的时间（毫秒数，或者带时区的字符串）写成带时区的 ISO 字符串。 */
export function columnTimeIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && /^\d+$/u.test(value)) return new Date(Number(value)).toISOString();
  return isoOrNull(value);
}

/** YYYY-MM-DD；不是这样的日期返回 null。 */
export function dayOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/u.exec(value.trim());
  if (!match) return null;
  const time = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (time.getUTCMonth() !== Number(match[2]) - 1 || time.getUTCDate() !== Number(match[3])) return null;
  return time.toISOString().slice(0, 10);
}

export function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}
