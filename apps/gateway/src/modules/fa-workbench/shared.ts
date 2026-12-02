/**
 * FA 工作台的公共部分：领域错误、时钟与时区、日历日计算、档案读取。
 *
 * 工作台的各个页面统一用项目编号作键：一个项目同时只有一笔进行中的交易，
 * 交易信息可以缺省（现有项目 Room 打开就出现在名单里，读接口不产生写入）。
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { rooms } from "../../infrastructure/database/schema.js";
import { dateInTimezone, zonedTimeToUtc } from "../diary/utils.js";

export class FaWorkbenchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FaWorkbenchError";
  }
}

/** 注入时钟：读接口按"今天"切片，测试需要固定时间。 */
export interface FaWorkbenchEnv {
  now: () => Date;
  /** IANA 时区，例如 Asia/Shanghai。 */
  timezone: string;
}

export type FaRoomKind = "项目" | "机构" | "人物";

export interface FaRoomRef {
  id: string;
  title: string;
  summary: string | null;
  createdAt: Date;
}

export interface FaDayRange {
  /** 当天日期，YYYY-MM-DD。 */
  date: string;
  /** 当天零点（含）。 */
  start: Date;
  /** 次日零点（不含）。 */
  end: Date;
  /** 当天的日历日序号，两个日期相减得到相差天数。 */
  dayNumber: number;
}

const DAY_MS = 86_400_000;

export function systemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** 请求带的时区无效时回落到系统时区。 */
export function resolveTimezone(requested?: string | null): string {
  if (!requested) return systemTimezone();
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: requested }).format(new Date());
    return requested;
  } catch {
    return systemTimezone();
  }
}

function dayNumberOfDate(date: string): number {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

/** 某个时刻所在日历日的序号（按给定时区）。 */
export function dayNumber(date: Date, timezone: string): number {
  return dayNumberOfDate(dateInTimezone(date, timezone));
}

export function dayRange(now: Date, timezone: string): FaDayRange {
  const date = dateInTimezone(now, timezone);
  const start = zonedTimeToUtc(date, "00:00", timezone);
  const nextDate = dateInTimezone(new Date(start.getTime() + 36 * 3_600_000), timezone);
  const end = zonedTimeToUtc(nextDate, "00:00", timezone);
  return { date, start, end, dayNumber: dayNumberOfDate(date) };
}

export function iso(date: Date | null | undefined): string | null {
  return date ? date.toISOString() : null;
}

/** 存活且 active 的 Room 档案（知识库 rooms 表；与界面 context_rooms 同编号）。 */
export function listRoomsByKind(db: GatewayDatabase, kind: FaRoomKind): FaRoomRef[] {
  return db
    .select({ id: rooms.id, title: rooms.title, summary: rooms.summary, createdAt: rooms.createdAt })
    .from(rooms)
    .where(and(eq(rooms.kind, kind), isNull(rooms.deletedAt), eq(rooms.lifecycle, "active")))
    .orderBy(rooms.title)
    .all();
}

export function roomRefsById(db: GatewayDatabase, ids: readonly string[]): Map<string, FaRoomRef> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = db
    .select({ id: rooms.id, title: rooms.title, summary: rooms.summary, createdAt: rooms.createdAt })
    .from(rooms)
    .where(and(inArray(rooms.id, unique), isNull(rooms.deletedAt)))
    .all();
  return new Map(rows.map((row) => [row.id, row]));
}

const ROOM_KIND_CODE: Record<FaRoomKind, string> = { 项目: "project", 机构: "institution", 人物: "person" };

/** 校验 Room 存在、未删除且类型相符。 */
export function requireRoomOfKind(db: GatewayDatabase, roomId: string, kind: FaRoomKind): FaRoomRef {
  const row = db
    .select({ id: rooms.id, title: rooms.title, summary: rooms.summary, createdAt: rooms.createdAt, kind: rooms.kind })
    .from(rooms)
    .where(and(eq(rooms.id, roomId), isNull(rooms.deletedAt)))
    .get();
  if (!row) throw new FaWorkbenchError(`${ROOM_KIND_CODE[kind]}_room_not_found:${roomId}`);
  if (row.kind !== kind) throw new FaWorkbenchError(`room_kind_mismatch:${roomId}:${row.kind}!=${kind}`);
  return { id: row.id, title: row.title, summary: row.summary, createdAt: row.createdAt };
}

export function clip(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}
