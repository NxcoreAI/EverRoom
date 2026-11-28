/**
 * 工作台的条目视图：接触记录与待确认条目的对外形状（日期转 ISO，补机构与人物名称）。
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faEngagements, faMeetingFeedbacks } from "../../infrastructure/database/schema.js";
import type { FaEngagementDisposition, FaEngagementRow } from "./engagements.js";
import {
  asRecord,
  asString,
  engagementFieldsOf,
  feedbackPayloadOf,
  signalPayloadOf,
  taskOf,
  type FaInboxTask,
} from "./inbox-payload.js";
import { FA_MEETING_UNASSIGNED } from "../fa-meeting/types.js";
import type { FaInboxKind, FaInboxRow, FaInboxStatus, FaInboxTier } from "./inbox-types.js";
import { faPairKey } from "./queries.js";
import { iso, roomRefsById, type FaRoomRef } from "./shared.js";

type RoomLookup = Map<string, FaRoomRef>;
type FeedbackRow = typeof faMeetingFeedbacks.$inferSelect;

export interface FaEngagementView {
  id: string;
  projectRoomId: string;
  institutionRoomId: string;
  institutionTitle: string;
  personRoomId: string | null;
  personName: string | null;
  step: string | null;
  disposition: FaEngagementDisposition;
  /** 这个项目对这家机构还有待确认的会后反馈时显示 pending。 */
  displayDisposition: FaEngagementDisposition | "pending";
  reasons: string[] | null;
  lastContactAt: string | null;
  nextAction: string | null;
  nextDueAt: string | null;
  owed: string | null;
  reopenCondition: string | null;
  note: string | null;
  status: FaEngagementRow["status"];
}

export interface FaInboxProposal {
  lead: string | null;
  scheduleActionId: string | null;
  engagement: Record<string, unknown> | null;
  task: { title: string; assignee: string | null; dueAt: string } | null;
}

export interface FaInboxItemView {
  id: string;
  kind: FaInboxKind;
  tier: FaInboxTier;
  status: FaInboxStatus;
  title: string;
  meta: string | null;
  occurredAt: string;
  resolvedAt: string | null;
  projectRoomId: string;
  projectTitle: string;
  institutionRoomId: string | null;
  institutionTitle: string | null;
  personRoomId: string | null;
  personName: string | null;
  feedback: null | {
    id: string;
    meetingAt: string | null;
    disposition: string;
    passReasons: string[];
    reopenConditions: string | null;
    projectUpdates: string | null;
    personSignals: string | null;
    institutionSignals: string | null;
  };
  signal: null | { scope: "institution" | "person"; text: string; source: string | null };
  /** 起草方拟定的写入内容，确认时可以改。 */
  proposal: FaInboxProposal;
  /** 这个项目对这家机构的接触记录当前状态。 */
  engagement: FaEngagementView | null;
  writes: Record<string, unknown> | null;
  /** 别的模块登记的条目种类：专属内容原样给界面，形状由那个模块定。原来就有的两种是 null。 */
  detail: Record<string, unknown> | null;
}

const NO_PROPOSAL: FaInboxProposal = { lead: null, scheduleActionId: null, engagement: null, task: null };

const titleOf = (rooms: RoomLookup, roomId: string | null): string | null =>
  roomId ? rooms.get(roomId)?.title ?? roomId : null;

function engagementViewOf(row: FaEngagementRow, rooms: RoomLookup, pendingPairs: Set<string>): FaEngagementView {
  return {
    id: row.id,
    projectRoomId: row.projectRoomId,
    institutionRoomId: row.institutionRoomId,
    institutionTitle: titleOf(rooms, row.institutionRoomId) ?? row.institutionRoomId,
    personRoomId: row.personRoomId,
    personName: titleOf(rooms, row.personRoomId),
    step: row.step,
    disposition: row.disposition,
    displayDisposition: pendingPairs.has(faPairKey(row.projectRoomId, row.institutionRoomId))
      ? "pending"
      : row.disposition,
    reasons: row.reasons,
    lastContactAt: iso(row.lastContactAt),
    nextAction: row.nextAction,
    nextDueAt: iso(row.nextDueAt),
    owed: row.owed,
    reopenCondition: row.reopenCondition,
    note: row.note,
    status: row.status,
  };
}

const roomsForEngagements = (db: GatewayDatabase, rows: FaEngagementRow[]): RoomLookup => roomRefsById(db, [
  ...rows.map((row) => row.projectRoomId),
  ...rows.map((row) => row.institutionRoomId),
  ...rows.flatMap((row) => (row.personRoomId ? [row.personRoomId] : [])),
]);

export function engagementViews(
  db: GatewayDatabase,
  rows: FaEngagementRow[],
  pendingPairs: Set<string>,
): FaEngagementView[] {
  const rooms = roomsForEngagements(db, rows);
  return rows.map((row) => engagementViewOf(row, rooms, pendingPairs));
}

/** 某家机构的接触，连同各项目名称。进行中的排在出局的前面。 */
export function engagementViewsByInstitution(
  db: GatewayDatabase,
  institutionRoomId: string,
  pendingPairs: Set<string>,
): Array<{ engagement: FaEngagementView; projectTitle: string }> {
  const rows = db.select().from(faEngagements).where(and(
    eq(faEngagements.institutionRoomId, institutionRoomId),
    isNull(faEngagements.deletedAt),
  )).orderBy(desc(faEngagements.lastContactAt)).all();
  const rooms = roomsForEngagements(db, rows);
  const activeFirst = [...rows.filter((row) => row.status === "active"), ...rows.filter((row) => row.status !== "active")];
  return activeFirst.map((row) => ({
    engagement: engagementViewOf(row, rooms, pendingPairs),
    projectTitle: titleOf(rooms, row.projectRoomId) ?? row.projectRoomId,
  }));
}

function feedbackViewOf(feedback: FeedbackRow): NonNullable<FaInboxItemView["feedback"]> {
  return {
    id: feedback.id,
    meetingAt: feedback.meetingAt,
    disposition: feedback.disposition,
    passReasons: feedback.passReasons ?? [],
    reopenConditions: feedback.reopenConditions,
    projectUpdates: feedback.projectUpdates,
    personSignals: feedback.personSignals,
    institutionSignals: feedback.institutionSignals,
  };
}

function proposalOf(item: FaInboxRow): FaInboxProposal {
  if (item.kind !== "feedback") return NO_PROPOSAL;
  const payload = feedbackPayloadOf(item);
  const fields = engagementFieldsOf(item.payload?.engagement);
  const task: FaInboxTask | null = taskOf(item.payload?.task);
  return {
    lead: payload.lead,
    scheduleActionId: payload.scheduleActionId,
    engagement: fields ? { ...fields } : null,
    task: task ? { title: task.title, assignee: task.assignee, dueAt: task.dueAt.toISOString() } : null,
  };
}

export function inboxItemViews(db: GatewayDatabase, items: FaInboxRow[]): FaInboxItemView[] {
  const feedbackIds = items
    .flatMap((item) => (item.kind === "feedback" ? [asString(item.payload?.feedbackId)] : []))
    .filter((id): id is string => id !== null);
  const feedbackRows = feedbackIds.length === 0
    ? []
    : db.select().from(faMeetingFeedbacks)
      .where(and(inArray(faMeetingFeedbacks.id, feedbackIds), isNull(faMeetingFeedbacks.deletedAt))).all();
  const feedbackById = new Map(feedbackRows.map((row) => [row.id, row]));

  const projectIds = [...new Set(items.map((item) => item.projectRoomId))];
  const engagementRows = projectIds.length === 0
    ? []
    : db.select().from(faEngagements)
      .where(and(inArray(faEngagements.projectRoomId, projectIds), isNull(faEngagements.deletedAt))).all();
  const rooms = roomRefsById(db, [
    ...projectIds,
    ...items.map((item) => item.institutionRoomId ?? ""),
    ...items.map((item) => item.personRoomId ?? ""),
    ...engagementRows.map((row) => row.institutionRoomId),
    ...engagementRows.flatMap((row) => (row.personRoomId ? [row.personRoomId] : [])),
  ]);
  // 待确认的会后反馈让对应接触记录显示"反馈待确认"。
  const pendingPairs = new Set(items
    .filter((item) => item.kind === "feedback" && item.status === "pending" && item.institutionRoomId)
    .map((item) => faPairKey(item.projectRoomId, item.institutionRoomId!)));
  const engagementByPair = new Map(engagementRows.map((row) => [
    faPairKey(row.projectRoomId, row.institutionRoomId),
    engagementViewOf(row, rooms, pendingPairs),
  ]));

  return items.map((item): FaInboxItemView => {
    const engagement = item.institutionRoomId
      ? engagementByPair.get(faPairKey(item.projectRoomId, item.institutionRoomId)) ?? null
      : null;
    const base = {
      id: item.id,
      kind: item.kind,
      tier: item.tier,
      status: item.status,
      title: item.title,
      meta: item.meta,
      occurredAt: item.occurredAt.toISOString(),
      resolvedAt: iso(item.resolvedAt),
      projectRoomId: item.projectRoomId,
      projectTitle: item.projectRoomId === FA_MEETING_UNASSIGNED ? "" : titleOf(rooms, item.projectRoomId) ?? item.projectRoomId,
      institutionRoomId: item.institutionRoomId,
      institutionTitle: titleOf(rooms, item.institutionRoomId),
      personRoomId: item.personRoomId,
      personName: titleOf(rooms, item.personRoomId),
      engagement,
      writes: item.writes,
      detail: item.kind === "feedback" || item.kind === "signal" ? null : asRecord(item.payload),
    };
    if (item.kind === "feedback") {
      const feedbackId = asString(item.payload?.feedbackId);
      const feedback = feedbackId ? feedbackById.get(feedbackId) : undefined;
      return { ...base, feedback: feedback ? feedbackViewOf(feedback) : null, signal: null, proposal: proposalOf(item) };
    }
    if (item.kind === "signal") {
      return { ...base, feedback: null, signal: signalPayloadOf(item), proposal: NO_PROPOSAL };
    }
    return { ...base, feedback: null, signal: null, proposal: NO_PROPOSAL };
  });
}
