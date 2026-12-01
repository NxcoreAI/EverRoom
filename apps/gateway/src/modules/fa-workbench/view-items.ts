/**
 * 待确认条目的视图：日期转 ISO，补机构与人物名称。
 * 接触记录的视图在 engagement-views.ts。
 */
import { and, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faEngagements, faMeetingFeedbacks } from "../../infrastructure/database/schema.js";
import { legacyEngagementViews, tracklogViewsByProject, type FaEngagementView } from "./engagement-views.js";
import { asRecord, asString, engagementFieldsOf, feedbackPayloadOf, signalPayloadOf, taskOf, type FaInboxTask } from "./inbox-payload.js";
import { FA_MEETING_UNASSIGNED } from "../fa-meeting/types.js";
import type { FaInboxKind, FaInboxRow, FaInboxStatus, FaInboxTier } from "./inbox-types.js";
import { faPairKey } from "./queries.js";
import { iso, roomRefsById, type FaRoomRef } from "./shared.js";

type RoomLookup = Map<string, FaRoomRef>;
type FeedbackRow = typeof faMeetingFeedbacks.$inferSelect;

export type { FaEngagementView } from "./engagement-views.js";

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
  // 待确认条目要的是"这个项目对这家机构现在记着什么"：新表的对接记录为主；
// 详情里写了联系人的，带上联系人。
  const currentByPair = new Map([...tracklogViewsByProject(db, projectIds, pendingPairs).values()].flat()
    .map((view) => [faPairKey(view.projectRoomId, view.institutionRoomId), view]));
  const legacyByPair = new Map(legacyEngagementViews(db, engagementRows, [...currentByPair.values()], pendingPairs)
    .map((view) => [faPairKey(view.projectRoomId, view.institutionRoomId), view]));
  const engagementOf = (item: FaInboxRow): FaEngagementView | null => {
    if (!item.institutionRoomId) return null;
    const key = faPairKey(item.projectRoomId, item.institutionRoomId);
    const view = currentByPair.get(key) ?? legacyByPair.get(key) ?? null;
    if (view && item.personRoomId && view.personRoomId !== item.personRoomId) {
      return { ...view, personRoomId: item.personRoomId, personName: titleOf(rooms, item.personRoomId) };
    }
    return view;
  };

  return items.map((item): FaInboxItemView => {
    const engagement = engagementOf(item);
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
