/**
 * 会议模块两张表的读写，外加待确认条目的写入。只管存取，不做判断。
 */
import { and, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faInboxItems, faMeetingBriefs, faMeetingRecords, gatewayMetadata } from "../../infrastructure/database/schema.js";
import type { FaInboxRow } from "../fa-workbench/inbox-types.js";
import { asRecord } from "./text.js";

export type FaMeetingRecord = typeof faMeetingRecords.$inferSelect;
export type FaMeetingBriefRow = typeof faMeetingBriefs.$inferSelect;

/** 待确认条目的来源记成这样，一场会只有一个编号，所以同一场会不会有第二条。 */
export const inboxSourceOf = (recordId: string): string => `fa-meeting:${recordId}`;

/** 会议记录文档的编号。一场会的文档编号不变，确认以后还是这一篇。 */
export const documentIdOf = (recordId: string): string => `imp-meeting-${recordId}`;

export const recordById = (db: GatewayDatabase, id: string): FaMeetingRecord | null =>
  db.select().from(faMeetingRecords).where(eq(faMeetingRecords.id, id)).get() ?? null;

export const recordByRemote = (db: GatewayDatabase, provider: string, remoteId: string): FaMeetingRecord | null =>
  db.select().from(faMeetingRecords).where(and(eq(faMeetingRecords.provider, provider as FaMeetingRecord["provider"]), eq(faMeetingRecords.remoteId, remoteId))).get() ?? null;

export const recordsByDeal = (db: GatewayDatabase, dealId: string): FaMeetingRecord[] =>
  db.select().from(faMeetingRecords).where(eq(faMeetingRecords.dealId, dealId)).orderBy(faMeetingRecords.startTime).all();

export const recordsByEvents = (db: GatewayDatabase, eventIds: readonly string[]): FaMeetingRecord[] =>
  eventIds.length === 0 ? [] : db.select().from(faMeetingRecords).where(inArray(faMeetingRecords.eventId, [...eventIds])).all();

/** 到了该处理的时候的记录。还在等下一次重试的不算到点。 */
export const dueRecords = (db: GatewayDatabase, now: Date): FaMeetingRecord[] =>
  db.select().from(faMeetingRecords).where(and(
    eq(faMeetingRecords.state, "ready"),
    or(isNull(faMeetingRecords.nextAttemptAt), lte(faMeetingRecords.nextAttemptAt, now)),
  )).orderBy(faMeetingRecords.updatedAt).all();

/** 草稿写好了、“等你确认”里的条目却没建出来的记录：应用正好停在这两步中间。 */
export const draftedWithoutItem = (db: GatewayDatabase): FaMeetingRecord[] =>
  db.select().from(faMeetingRecords).where(and(eq(faMeetingRecords.state, "drafted"), isNull(faMeetingRecords.inboxItemId))).all();

/** 应用在上次整理的中途关过：这些记录停在“正在整理”，要回到“等整理”重来。 */
export const staleDrafting = (db: GatewayDatabase, before: Date): FaMeetingRecord[] =>
  db.select().from(faMeetingRecords).where(and(eq(faMeetingRecords.state, "drafting"), lt(faMeetingRecords.updatedAt, before))).all();

/** 建一行、改一行。时间都由调用方给（它用的是巡检的时钟，不是系统时钟）。 */
export function insertRecord(db: GatewayDatabase, values: typeof faMeetingRecords.$inferInsert, now: Date): FaMeetingRecord {
  db.insert(faMeetingRecords).values({ ...values, createdAt: now, updatedAt: now }).run();
  return recordById(db, values.id!)!;
}

export function updateRecord(db: GatewayDatabase, id: string, patch: Partial<typeof faMeetingRecords.$inferInsert>, now: Date): FaMeetingRecord | null {
  db.update(faMeetingRecords).set({ ...patch, updatedAt: now }).where(eq(faMeetingRecords.id, id)).run();
  return recordById(db, id);
}

export const briefByEvent = (db: GatewayDatabase, eventId: string): FaMeetingBriefRow | null =>
  db.select().from(faMeetingBriefs).where(eq(faMeetingBriefs.eventId, eventId)).get() ?? null;

/** 这段时间里该出要点的简报：还没出的，和出了但数据变了的。 */
export const briefsOfEvents = (db: GatewayDatabase, eventIds: readonly string[]): FaMeetingBriefRow[] =>
  eventIds.length === 0 ? [] : db.select().from(faMeetingBriefs).where(inArray(faMeetingBriefs.eventId, [...eventIds])).all();

export function insertBrief(db: GatewayDatabase, values: typeof faMeetingBriefs.$inferInsert, now: Date): FaMeetingBriefRow {
  db.insert(faMeetingBriefs).values({ ...values, createdAt: now, updatedAt: now }).run();
  return briefByEvent(db, values.eventId)!;
}

export function updateBrief(db: GatewayDatabase, id: string, patch: Partial<typeof faMeetingBriefs.$inferInsert>, now: Date): void {
  db.update(faMeetingBriefs).set({ ...patch, updatedAt: now }).where(eq(faMeetingBriefs.id, id)).run();
}

/** 上次失败的，这一轮再给一次机会：应用启动时调。 */
export function retryFailed(db: GatewayDatabase, now: Date): { records: number; briefs: number } {
  const records = db.update(faMeetingRecords).set({ state: "ready", attempts: 0, nextAttemptAt: null, error: null, updatedAt: now })
    .where(eq(faMeetingRecords.state, "failed")).run().changes;
  const briefs = db.update(faMeetingBriefs).set({ state: "pending", attempts: 0, nextAttemptAt: null, error: null, updatedAt: now })
    .where(eq(faMeetingBriefs.state, "failed")).run().changes;
  return { records, briefs };
}

/** 平台上暂时读不到转写的录制：过一会儿再读一次。读过太多次就不再读。 */
export function retryNoTranscript(db: GatewayDatabase, before: Date, maxReads: number, now: Date): void {
  db.update(faMeetingRecords).set({ state: "ready", updatedAt: now })
    .where(and(eq(faMeetingRecords.state, "no_transcript"), lt(faMeetingRecords.attempts, maxReads), lt(faMeetingRecords.updatedAt, before))).run();
}

/** 这一场会在待确认里的条目，新的在前。 */
export const inboxItemsOf = (db: GatewayDatabase, recordId: string): FaInboxRow[] =>
  db.select().from(faInboxItems).where(and(eq(faInboxItems.kind, "minutes"), eq(faInboxItems.sourceRef, inboxSourceOf(recordId)), isNull(faInboxItems.deletedAt)))
    .orderBy(faInboxItems.createdAt).all().reverse();

/** 这一场会的某一种条目用不上了（比如说过“没有转写”，后来转写有了）：把还在等的收走。人没处理过，所以不留痕。 */
export function supersedeInbox(db: GatewayDatabase, recordId: string, kind: string, at: Date): void {
  for (const item of inboxItemsOf(db, recordId)) {
    if (item.status === "pending" && asRecord(item.payload)?.kind === kind) {
      db.update(faInboxItems).set({ deletedAt: at, updatedAt: at }).where(eq(faInboxItems.id, item.id)).run();
    }
  }
}


export interface FaMeetingInboxInsert {
  title: string;
  meta: string | null;
  occurredAt: Date;
  /** 对不上项目的录制还没有项目，这一栏写一个固定的记号。 */
  projectRoomId: string;
  payload: Record<string, unknown>;
}

/** 建一条待确认条目。字段和 FaInboxService 的建法一样；它要求项目房间存在，对不上项目的录制没有，所以这里自己写。 */
export function insertInboxItem(db: GatewayDatabase, recordId: string, input: FaMeetingInboxInsert, at: Date): FaInboxRow {
  const id = `inbox-${crypto.randomUUID()}`;
  const title = input.title.trim().slice(0, 200);
  db.insert(faInboxItems).values({
    id,
    kind: "minutes",
    tier: "single",
    status: "pending",
    title,
    meta: input.meta?.trim().slice(0, 500) || null,
    occurredAt: input.occurredAt,
    projectRoomId: input.projectRoomId,
    institutionRoomId: null,
    personRoomId: null,
    sourceRef: inboxSourceOf(recordId),
    payload: input.payload,
    writes: null,
    createdAt: at,
    updatedAt: at,
  }).run();
  return db.select().from(faInboxItems).where(eq(faInboxItems.id, id)).get()!;
}

/** 模块自己的少量状态记在元数据表里：各平台上次同步的时间、自动搜索停到什么时候。 */
export function metaOf(db: GatewayDatabase, key: string): string | null {
  const row = db.select({ value: gatewayMetadata.value }).from(gatewayMetadata).where(eq(gatewayMetadata.key, key)).get();
  return row?.value ?? null;
}

export function setMeta(db: GatewayDatabase, key: string, value: string | null): void {
  if (value === null) {
    db.delete(gatewayMetadata).where(eq(gatewayMetadata.key, key)).run();
    return;
  }
  db.insert(gatewayMetadata).values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: gatewayMetadata.key, set: { value, updatedAt: new Date() } }).run();
}
