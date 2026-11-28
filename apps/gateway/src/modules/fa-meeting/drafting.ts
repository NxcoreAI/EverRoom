/**
 * 整理一场会要用到的几样：把记录还原成平台上的那一场会、默认的截止时间、给模型的背景、会议记录文档。
 * 都是拿参数算的函数。什么时候算、算完存哪，在 service.ts。
 */
import { dateInTimezone, zonedTimeToUtc } from "../diary/utils.js";
import { optionLabels } from "../fa-data/options.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectWhere, type FaDb } from "../fa-data/rows.js";
import { feedbackEntriesOf, sentTicksOf } from "./brief.js";
import { colleagueNames, columnIs, dealRoomExists, roomOfDeal, tracklogOf } from "./data.js";
import { meetingDocumentTitle, meetingMarkdown } from "./document.js";
import type { FaMeetingContext } from "./prompt.js";
import { documentIdOf, type FaMeetingRecord } from "./store.js";
import { asRecord, asText, strings } from "./text.js";
import type { FaMeetingRemote } from "./types.js";
import { segmentsOf } from "./views.js";
import type { FaMeetingLogger, FaMeetingServiceDeps } from "./service.js";

const DAY_MS = 86_400_000;

const clockIn = (date: Date, timezone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);

/** 记录还原成平台上的那一场会：平台上的关联编号在对会时顺手记在了 match 里。 */
export function remoteOf(record: FaMeetingRecord): FaMeetingRemote {
  const match = asRecord(record.match);
  const isNote = record.remoteId.startsWith("note:");
  return {
    provider: record.provider,
    remoteId: record.remoteId,
    remoteUrl: record.remoteUrl,
    title: record.title,
    startTime: record.startTime,
    endTime: record.endTime,
    participants: strings(record.participants),
    meetingId: asText(match?.meetingId),
    minuteToken: asText(match?.minuteToken) ?? (record.provider === "feishu" && !isNote ? record.remoteId : null),
    noteId: asText(match?.noteId) ?? (isNote ? record.remoteId.slice(5) : null),
  };
}

/** 助手给不出截止时间时用：会后第 3 天 18 点；已经过去了就从今天算。 */
export function defaultDeadline(record: FaMeetingRecord, now: Date, timezone: string): string {
  const base = record.startTime && record.startTime.getTime() + 3 * DAY_MS > now.getTime() ? record.startTime : now;
  return zonedTimeToUtc(dateInTimezone(new Date(base.getTime() + 3 * DAY_MS), timezone), "18:00", timezone).toISOString();
}

/** 给模型的背景：这场会是谁和谁、对接记录现在的样子、可选的值。 */
export function draftContextOf(db: FaDb, record: FaMeetingRecord, now: Date, timezone: string): FaMeetingContext {
  const dealId = record.dealId!;
  const event = record.eventId ? selectWhere(db, resourceOf("calendar_events"), columnIs("id", record.eventId)) : null;
  const deal = selectWhere(db, resourceOf("deals"), columnIs("id", dealId));
  const firm = record.firmId ? selectWhere(db, resourceOf("investment_firms"), columnIs("id", record.firmId)) : null;
  const contact = record.contactId ? selectWhere(db, resourceOf("investor_contacts"), columnIs("id", record.contactId)) : null;
  const tracklog = tracklogOf(db, dealId, record.firmId);
  return {
    projectTitle: String(deal?.short_name ?? ""),
    firmTitle: asText(firm?.org_name),
    contactName: asText(contact?.name),
    contactTitle: asText(contact?.title),
    meetingType: asText(event?.meeting_type) ?? "",
    meetingStart: (record.startTime ?? now).toISOString(),
    today: dateInTimezone(now, timezone),
    timezone,
    colleagueNames: colleagueNames(db),
    followStatus: asText(tracklog?.follow_status),
    sentTicks: tracklog ? sentTicksOf(tracklog) : [],
    latestFeedback: tracklog ? feedbackEntriesOf(tracklog).at(-1)?.text ?? null : null,
    nextAction: asText(tracklog?.next_action),
    owed: asText(tracklog?.owed),
    meetingTypes: optionLabels(db, "meeting_type"),
  };
}

/**
 * 会议记录文档：转写全文和平台自带的纪要。确认以后再写一遍，前面多一节确认的纪要。
 * 项目的房间不在了就不写，返回 null。
 */
export async function writeMeetingDocument(
  deps: FaMeetingServiceDeps,
  record: FaMeetingRecord,
  minutes: string[] | null,
  now: Date,
  logger: FaMeetingLogger,
): Promise<string | null> {
  const { db, timezone } = deps;
  if (!record.dealId) return null;
  const roomId = roomOfDeal(db, record.dealId);
  if (!roomId || !dealRoomExists(db, roomId)) {
    logger.warn({ recordId: record.id }, "fa meeting document skipped: project room missing");
    return null;
  }
  const deal = selectWhere(db, resourceOf("deals"), columnIs("id", record.dealId));
  const firm = record.firmId ? selectWhere(db, resourceOf("investment_firms"), columnIs("id", record.firmId)) : null;
  const contact = record.contactId ? selectWhere(db, resourceOf("investor_contacts"), columnIs("id", record.contactId)) : null;
  const start = record.startTime ? new Date(record.startTime) : null;
  const end = record.endTime ? new Date(record.endTime) : null;
  const day = start ? dateInTimezone(start, timezone) : null;
  await deps.documents.syncExternalMarkdown({
    documentId: documentIdOf(record.id),
    roomId,
    title: meetingDocumentTitle({ title: record.title, day }),
    markdown: meetingMarkdown({
      title: record.title,
      provider: record.provider,
      day,
      timeRange: start ? `${clockIn(start, timezone)}${end ? `–${clockIn(end, timezone)}` : ""}` : null,
      project: asText(deal?.short_name),
      firm: asText(firm?.org_name),
      contact: asText(contact?.name),
      participants: strings(record.participants),
      segments: segmentsOf(record),
      platformMinutes: record.platformMinutes,
      platformTodos: strings(record.platformTodos),
      truncated: Boolean(asRecord(record.draft)?.truncated),
      ...(minutes ? { minutes, confirmedAt: asText(asRecord(record.result)?.at) } : {}),
    }),
    origin: "import",
  });
  return documentIdOf(record.id);
}
