/**
 * 接口上的值和库里的值互相转换，以及校验。
 * 接口上：时间是带时区的 ISO 字符串，日期是 YYYY-MM-DD，真假是 true/false，数组和对象原样。
 * 库里：时间存毫秒，日期存文本，真假存 0 和 1，数组和对象存 JSON 文本。
 */
import type { FaColumnKind } from "./resources.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TEXT_MAX = 50_000;
const JSON_MAX = 500_000;

function isPlainDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

/** 校验接口上传来的一个值。返回错误说明；没有错误返回 null。null 只有可空列才收。 */
export function validateValue(kind: FaColumnKind, value: unknown, nullable: boolean): string | null {
  if (value === null) return nullable ? null : "不能为空";
  switch (kind) {
    case "text":
      if (typeof value !== "string") return "要是一段文字";
      return value.length > TEXT_MAX ? `不能超过 ${String(TEXT_MAX)} 个字符` : null;
    case "date":
      if (typeof value !== "string" || !DATE.test(value)) return "日期要写成 YYYY-MM-DD";
      return isPlainDate(value) ? null : "不是有效的日期";
    case "timestamp": {
      if (typeof value !== "string" || Number.isNaN(new Date(value).getTime())) return "要是带时区的时间";
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : "要是 true 或 false";
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value) ? null : "要是整数";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : "要是数字";
    case "strings":
      return Array.isArray(value) && value.every((item) => typeof item === "string") ? null : "要是字符串数组";
    case "json":
      return JSON.stringify(value)?.length > JSON_MAX ? "内容太长" : null;
  }
}

/** 已校验的接口值转成库里的值。 */
export function toDbValue(kind: FaColumnKind, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case "timestamp":
      return new Date(value as string).getTime();
    case "boolean":
      return value ? 1 : 0;
    case "strings":
    case "json":
      return JSON.stringify(value);
    default:
      return value;
  }
}

/** 库里的值转成接口上的值。 */
export function toApiValue(kind: FaColumnKind, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case "timestamp":
      return new Date(value as number).toISOString();
    case "boolean":
      return value === 1 || value === true;
    case "strings":
    case "json":
      if (typeof value !== "string") return value;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return value;
      }
    default:
      return value;
  }
}

/** 查询串里的筛选值：先按列的类型转一下再校验。真假列来自查询串，是 'true' 或 'false'。 */
export function parseFilterValue(kind: FaColumnKind, raw: string): { valid: true; value: unknown } | { valid: false; message: string } {
  let value: unknown = raw;
  if (kind === "boolean") {
    if (raw === "true") value = true;
    else if (raw === "false") value = false;
    else return { valid: false, message: "要写 true 或 false" };
  } else if (kind === "integer" || kind === "number") {
    value = Number(raw);
    if (raw.trim() === "" || typeof value !== "number") return { valid: false, message: "要写数字" };
  } else if (kind === "json" || kind === "strings") {
    return { valid: false, message: "这一列不能用来筛选" };
  }
  const error = validateValue(kind, value, false);
  return error ? { valid: false, message: error } : { valid: true, value };
}

/** like 的通配符在搜索词里按字面匹配。 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/gu, (char) => `\\${char}`);
}
