/**
 * 工作台各视图共用的一次性查询：开放任务、日程、待确认计数、机构基金状态。
 * 只读，不产生写入。
 */
import { and, desc, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  documents,
  faFunds,
  faInboxItems,
  roomDocumentLinks,
  roomLocalActions,
} from "../../infrastructure/database/schema.js";

export interface FaOpenTask {
  id: string;
  roomId: string;
  title: string;
  notes: string | null;
  priority: string | null;
  dueAt: Date | null;
  assignee: string | null;
  createdAt: Date;
}

export interface FaSchedule {
  id: string;
  roomId: string;
  title: string;
  notes: string | null;
  location: string | null;
  startedAt: Date;
  endAt: Date | null;
  allDay: boolean | null;
}

export interface FaPendingCounts {
  byProject: Map<string, number>;
  byInstitution: Map<string, number>;
  total: number;
  /** 有待确认会后反馈的「项目 × 机构」对，键见 faPairKey。 */
  feedbackPairs: Set<string>;
}

export function faPairKey(projectRoomId: string, institutionRoomId: string): string {
  return `${projectRoomId}\u0000${institutionRoomId}`;
}

/** 一批项目里未完成的任务，按项目分组，截止时间在前的排前面。 */
export function openTasksByRoom(db: GatewayDatabase, roomIds: readonly string[]): Map<string, FaOpenTask[]> {
  const grouped = new Map<string, FaOpenTask[]>();
  if (roomIds.length === 0) return grouped;
  const rows = db.select({
    id: roomLocalActions.id,
    roomId: roomLocalActions.roomId,
    title: roomLocalActions.title,
    notes: roomLocalActions.notes,
    priority: roomLocalActions.priority,
    dueAt: roomLocalActions.dueAt,
    assignee: roomLocalActions.assignee,
    createdAt: roomLocalActions.createdAt,
  }).from(roomLocalActions).where(and(
    inArray(roomLocalActions.roomId, [...new Set(roomIds)]),
    eq(roomLocalActions.kind, "task"),
    isNull(roomLocalActions.deletedAt),
    isNull(roomLocalActions.completedAt),
  )).all();
  for (const row of rows) {
    const list = grouped.get(row.roomId);
    if (list) list.push(row);
    else grouped.set(row.roomId, [row]);
  }
  const noDue = Number.MAX_SAFE_INTEGER;
  for (const list of grouped.values()) {
    list.sort((a, b) => (a.dueAt?.getTime() ?? noDue) - (b.dueAt?.getTime() ?? noDue));
  }
  return grouped;
}

/** 与 [from, to) 有交集的日程：在这段时间内开始的，或开始得更早但还没结束的。 */
export function schedulesBetween(
  db: GatewayDatabase,
  roomIds: readonly string[],
  from: Date,
  to: Date,
): FaSchedule[] {
  if (roomIds.length === 0) return [];
  return db.select({
    id: roomLocalActions.id,
    roomId: roomLocalActions.roomId,
    title: roomLocalActions.title,
    notes: roomLocalActions.notes,
    location: roomLocalActions.location,
    startedAt: roomLocalActions.startedAt,
    endAt: roomLocalActions.endAt,
    allDay: roomLocalActions.allDay,
  }).from(roomLocalActions).where(and(
    inArray(roomLocalActions.roomId, [...new Set(roomIds)]),
    eq(roomLocalActions.kind, "schedule"),
    isNull(roomLocalActions.deletedAt),
    lt(roomLocalActions.startedAt, to),
    or(gte(roomLocalActions.startedAt, from), gte(roomLocalActions.endAt, from)),
  )).orderBy(roomLocalActions.startedAt).all().map((row) => ({ ...row, startedAt: row.startedAt ?? from }));
}

/** 待确认条目的计数。条目数量小，一次取全后在内存里分。 */
export function pendingInboxCounts(db: GatewayDatabase): FaPendingCounts {
  const rows = db.select({
    projectRoomId: faInboxItems.projectRoomId,
    institutionRoomId: faInboxItems.institutionRoomId,
    kind: faInboxItems.kind,
  }).from(faInboxItems)
    .where(and(isNull(faInboxItems.deletedAt), eq(faInboxItems.status, "pending")))
    .all();
  const counts: FaPendingCounts = {
    byProject: new Map(), byInstitution: new Map(), total: rows.length, feedbackPairs: new Set(),
  };
  for (const row of rows) {
    counts.byProject.set(row.projectRoomId, (counts.byProject.get(row.projectRoomId) ?? 0) + 1);
    if (row.institutionRoomId) {
      counts.byInstitution.set(row.institutionRoomId, (counts.byInstitution.get(row.institutionRoomId) ?? 0) + 1);
      if (row.kind === "feedback") counts.feedbackPairs.add(faPairKey(row.projectRoomId, row.institutionRoomId));
    }
  }
  return counts;
}

export interface FaRoomDocument {
  documentId: string;
  title: string;
  origin: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 挂在项目名下的文档（没进回收站的），更新时间新的在前。 */
export function roomDocumentsOf(db: GatewayDatabase, roomId: string): FaRoomDocument[] {
  return db.select({
    documentId: documents.id,
    title: documents.title,
    origin: documents.origin,
    createdAt: documents.createdAt,
    updatedAt: documents.updatedAt,
  }).from(roomDocumentLinks).innerJoin(documents, eq(documents.id, roomDocumentLinks.documentId))
    .where(and(eq(roomDocumentLinks.roomId, roomId), isNull(documents.deletedAt)))
    .orderBy(desc(documents.updatedAt)).all();
}

export type FaInstitutionStatus = "active" | "inactive" | "unknown";

/** 由基金档案推出机构状态与投资期：有在投基金 = active；有基金但都不在投 = inactive；没有基金档案 = unknown。 */
export function institutionStatus(
  funds: Array<{ status: string; investmentPeriodEnd: number | null }>,
  currentYear: number,
): { status: FaInstitutionStatus; periodEnd: number | null } {
  if (funds.length === 0) return { status: "unknown", periodEnd: null };
  const active = funds.filter((fund) =>
    fund.status === "active" && (fund.investmentPeriodEnd === null || fund.investmentPeriodEnd >= currentYear));
  const periodEnds = active
    .map((fund) => fund.investmentPeriodEnd)
    .filter((value): value is number => value !== null);
  return {
    status: active.length > 0 ? "active" : "inactive",
    periodEnd: periodEnds.length > 0 ? Math.max(...periodEnds) : null,
  };
}

/** 全部机构（未软删）的基金，按机构编号分组。 */
export function fundsByInstitution(db: GatewayDatabase): Map<string, Array<typeof faFunds.$inferSelect>> {
  const rows = db.select().from(faFunds).where(isNull(faFunds.deletedAt)).all();
  const grouped = new Map<string, Array<typeof faFunds.$inferSelect>>();
  for (const row of rows) {
    const list = grouped.get(row.institutionRoomId);
    if (list) list.push(row);
    else grouped.set(row.institutionRoomId, [row]);
  }
  return grouped;
}
