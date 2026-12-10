/**
 * 给界面的几种视图：一条会议条目展开时看什么，一场会的记录长什么样，项目里有哪些会议相关的东西。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { FA_DISCLOSURE_ITEMS } from "../fa-data-mcp/dictionary.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectAllWhere, type FaRow } from "../fa-data/rows.js";
import { inboxItemViews, type FaInboxItemView } from "../fa-workbench/view-items.js";
import { dispositionLabel, sentTicksOf } from "./brief.js";
import { dispositionOf } from "./confirm.js";
import { meetingTitle, roomOfDeal, tracklogOf } from "./data.js";
import { FaMeetingError } from "./errors.js";
import { asList, asRecord, asText, columnTimeIso } from "./text.js";
import type { FaMeetingRecord } from "./store.js";
import type {
  FaMeetingCitedSegment, FaMeetingDraft, FaMeetingEntrySummary, FaMeetingInboxPayload, FaMeetingInboxView, FaMeetingProjectEntry,
  FaMeetingRecordView, FaMeetingSegment, FaMeetingSelection, FaMeetingState, FaMeetingTracklogChange, FaMeetingTracklogState,
} from "./types.js";

const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** 条目的专属内容。形状不对时报错，不猜。 */
export function payloadOf(payload: unknown): FaMeetingInboxPayload | null {
  const raw = asRecord(payload);
  const recordId = asText(raw?.recordId);
  if (!recordId) return null;
  if (raw?.kind === "link" || raw?.kind === "draft") return { kind: raw.kind, recordId };
  if (raw?.kind === "empty") return { kind: "empty", recordId, reason: asText(raw.reason) ?? "平台上没有可读的转写" };
  return null;
}

export function requirePayload(payload: unknown): FaMeetingInboxPayload {
  const parsed = payloadOf(payload);
  if (!parsed) throw new FaMeetingError("not_found", "这一条不是会议的条目");
  return parsed;
}

/** 会议记录里存的草稿。没有的时候是 null。 */
export function draftOf(record: FaMeetingRecord): FaMeetingDraft | null {
  return record.draft ? record.draft as unknown as FaMeetingDraft : null;
}

export function segmentsOf(record: FaMeetingRecord): FaMeetingSegment[] {
  return (record.transcript ?? []) as unknown as FaMeetingSegment[];
}

export function recordViewOf(db: GatewayDatabase, record: FaMeetingRecord, inboxStatus: FaMeetingRecordView["inboxStatus"] = statusOfState(record.state)): FaMeetingRecordView {
  return {
    id: record.id,
    provider: record.provider,
    title: record.title,
    startTime: iso(record.startTime),
    endTime: iso(record.endTime),
    participants: list(record.participants),
    remoteUrl: record.remoteUrl,
    dealId: record.dealId,
    dealRoomId: record.dealId ? roomOfDeal(db, record.dealId) : null,
    firmId: record.firmId,
    contactId: record.contactId,
    eventId: record.eventId,
    state: record.state,
    inboxItemId: record.inboxItemId,
    inboxStatus,
    documentId: record.documentId,
    error: record.error,
  };
}

/** 记录到了哪一步，对应它在“等你确认”里的那一条是什么状态。 */
export function statusOfState(state: FaMeetingRecord["state"]): FaMeetingRecordView["inboxStatus"] {
  switch (state) {
    case "unmatched":
    case "no_transcript":
    case "drafted":
      return "pending";
    case "confirmed":
      return "confirmed";
    case "rejected":
    case "ignored":
      return "rejected";
    default:
      return null;
  }
}

/** 一场会在自动化里到了哪一步。给“今天的会”用。 */
export function stateOfRecord(record: FaMeetingRecord, briefReady: boolean): FaMeetingState {
  return {
    recordId: record.id,
    provider: record.provider,
    state: record.state,
    inboxItemId: record.inboxItemId,
    inboxStatus: statusOfState(record.state),
    documentId: record.documentId,
    error: record.error,
    briefReady,
  };
}

function tracklogStateOf(row: FaRow | null): FaMeetingTracklogState {
  return {
    followStatus: text(row?.follow_status),
    disposition: row?.disposition ? dispositionLabel(row.disposition) : null,
    nextAction: text(row?.next_action),
    nextDueAt: row?.next_due_at ? String(row.next_due_at).slice(0, 10) : null,
    owed: text(row?.owed),
    ticks: row ? sentTicksOf(row) : [],
  };
}

const tickLabelOf = (item: string): string | null => FA_DISCLOSURE_ITEMS.find(([key]) => key === item)?.[2] ?? null;

/** 确认以后对接记录从什么样变成什么样。变的只是草稿里有的那几样。 */
export function tracklogChangeOf(db: GatewayDatabase, record: FaMeetingRecord, draft: FaMeetingDraft | null, selection: FaMeetingSelection | null): FaMeetingTracklogChange | null {
  if (!record.dealId || !record.firmId || !draft) return null;
  const row = tracklogOf(db, record.dealId, record.firmId);
  const before = tracklogStateOf(row);
  const after: FaMeetingTracklogState = { ...before, ticks: [...before.ticks] };
  const disposition = dispositionOf(draft, selection);
  if (disposition) after.disposition = dispositionLabel(disposition);
  const ours = draft.nextSteps.filter((step) => step.owner === "us");
  if (ours.length > 0) {
    after.nextAction = ours.map((step) => step.text).join("；");
    after.nextDueAt = ours.map((step) => step.due).filter((value): value is string => value !== null).sort()[0] ?? null;
  }
  const owed = draft.owed.filter((item) => item.owner === "us").map((item) => item.what);
  if (owed.length > 0) after.owed = owed.join("；");
  for (const tick of draft.tracklog?.ticks ?? []) {
    const label = tickLabelOf(tick.item);
    if (label && !after.ticks.some((item) => item.label === label)) after.ticks.push({ label, date: tick.date });
  }
  if (draft.tracklog?.followStatus && !selection?.skipFollowStatus) after.followStatus = draft.tracklog.followStatus;
  return { exists: row !== null, before, after };
}

/** 草稿里引到的转写段落，去重，按段号排。 */
export function citedSegmentsOf(record: FaMeetingRecord, draft: FaMeetingDraft): FaMeetingCitedSegment[] {
  const cited = new Set<number>();
  const collect = (sources: unknown): void => {
    for (const source of asList(sources)) {
      const index = asRecord(source)?.i;
      if (typeof index === "number") cited.add(index);
    }
  };
  for (const point of draft.minutes) collect(point.sources);
  collect(draft.attitude?.sources);
  for (const step of draft.nextSteps) collect(step.sources);
  for (const item of draft.owed) collect(item.sources);
  for (const todo of draft.todos) collect(todo.sources);
  collect(draft.schedule?.sources);
  for (const tick of draft.tracklog?.ticks ?? []) collect(tick.sources);
  return segmentsOf(record).filter((segment) => cited.has(segment.i));
}

/** 一条会议条目展开时看的全部内容。 */
export function inboxViewOf(db: GatewayDatabase, item: FaInboxItemView, record: FaMeetingRecord, payload: FaMeetingInboxPayload): FaMeetingInboxView {
  const match = asRecord(record.match);
  const candidates = asList(match?.candidates).flatMap((entry) => {
    const row = asRecord(entry);
    return typeof row?.eventId === "string" && typeof row.score === "number" ? [{ eventId: row.eventId, score: row.score }] : [];
  });
  const draft = payload.kind === "draft" ? draftOf(record) : null;
  return {
    kind: payload.kind,
    record: recordViewOf(db, record, item.status === "pending" || item.status === "confirmed" || item.status === "rejected" ? item.status : null),
    candidates,
    evidence: list(match?.evidence),
    reason: payload.kind === "empty" ? payload.reason : null,
    draft,
    cited: draft ? citedSegmentsOf(record, draft) : [],
    tracklog: tracklogChangeOf(db, record, draft, null),
  };
}

export { inboxItemViews };

/** 项目里和会议有关的东西：导入的会议记录，和出过要点的简报。新的在前。 */
export function projectEntriesOf(
  db: GatewayDatabase,
  records: readonly FaMeetingRecord[],
  briefs: ReadonlyArray<{ eventId: string; state: string }>,
): FaMeetingProjectEntry[] {
  const events = briefs.length === 0
    ? []
    : selectAllWhere(db, resourceOf("calendar_events"), sql`id in (${sql.join(briefs.map((brief) => sql`${brief.eventId}`), sql`, `)})`);
  const entries: FaMeetingProjectEntry[] = records
    .filter((record) => record.state !== "unmatched" && record.state !== "ignored")
    .map((record) => {
      const result = asRecord(record.result);
      const todoIds = existingTodoIdsOf(db, list(result?.todoIds));
      return {
        kind: "record" as const,
        id: record.id,
        title: record.title,
        at: iso(record.startTime),
        provider: record.provider,
        state: record.state,
        documentId: record.documentId,
        eventId: record.eventId,
        inboxItemId: record.inboxItemId,
        inboxStatus: statusOfState(record.state),
        error: record.error,
        minutes: list(result?.minutes),
        participants: meetingParticipantsOf(db, record),
        todoCount: todoIds.length,
        todoIds,
        summary: summaryOf(result),
      };
    });
  // 简报只列出过要点的那些：还没到点、还在写的不算这个项目的一件事。
  for (const event of events) {
    const brief = briefs.find((row) => row.eventId === String(event.id));
    if (!brief || brief.state !== "ready") continue;
    entries.push({
      kind: "brief", id: String(event.id), title: meetingTitle(event), at: columnTimeIso(event.start_time), provider: null,
      state: brief.state, documentId: null, eventId: String(event.id), inboxItemId: null, inboxStatus: null, error: null, minutes: null,
      participants: [], todoCount: 0, todoIds: [], summary: null,
    });
  }
  return entries.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
}

/** 这场会的参会人：转写的演讲者，和平台上给的参会人，去重后按出现的顺序。 */
function meetingParticipantsOf(db: GatewayDatabase, record: FaMeetingRecord): string[] {
  const speakers = segmentsOf(record).map((segment) => segment.speaker).filter(Boolean);
  return [...new Set([...list(record.participants), ...speakers])];
}

/** 确认时建成的待办里还在的那些。待办已经删掉的不再算。 */
function existingTodoIdsOf(db: GatewayDatabase, ids: string[]): string[] {
  if (ids.length === 0) return [];
  const live = new Set(selectAllWhere(db, resourceOf("deal_todos"), sql`id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`).map((row) => String(row.id)));
  return ids.filter((id) => live.has(id));
}

/** 确认时写进对接记录的那几段。确认以前是 null。 */
function summaryOf(result: FaRow | null): FaMeetingEntrySummary | null {
  if (!result || !list(result.minutes).length) return null;
  return {
    minutes: list(result.minutes),
    nextSteps: list(result.nextSteps),
    owed: list(result.owed),
    disposition: text(result.disposition),
    reason: text(result.reason),
  };
}
