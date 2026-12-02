/**
 * 今日页：待确认、今天的会、今天到期、已自动入库、已处理。
 *
 * “今天的会”读新表的会议（我参与的、还没结束的项目上的），“今天到期”读新表的待办。
 * 导入的会议和待办都在新表里；旧模型的任务表里现在没有东西。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectAllWhere } from "../fa-data/rows.js";
import { eventInfos, meetingTitle, myMeetings, openMyDeals, personNames } from "../fa-meeting/data.js";
import type { FaInboxKind, FaInboxStatus, FaInboxTier } from "./inbox-types.js";
import { FaInboxService } from "./inbox.js";
import type { FaOpenTask } from "./queries.js";
import { dayNumber, dayRange, type FaWorkbenchEnv } from "./shared.js";
import { inboxItemViews, type FaInboxItemView } from "./view-items.js";

/** 一场会在会议自动化里到了哪一步。形状见 fa-meeting 的 FaMeetingState。 */
export interface FaMeetingStateOf {
  /** 没有会议记录、只出过简报的会，是空的。 */
  recordId: string | null;
  state: string;
  inboxItemId: string | null;
  documentId: string | null;
  error: string | null;
  briefReady: boolean;
}

/** 这几场会各自的会议记录到了哪一步。由会议模块提供；没有挂那个模块时都是空。 */
export type FaMeetingStatesOf = (eventIds: readonly string[]) => Map<string, FaMeetingStateOf>;

export interface FaTodayMeeting {
  id: string;
  /** 新表里项目的编号。 */
  dealId: string;
  projectRoomId: string;
  projectTitle: string;
  title: string;
  notes: string | null;
  location: string | null;
  startedAt: string;
  endAt: string | null;
  meetingType: string;
  /** 机构的房间。新表的机构多数没有房间，所以常常是空的。 */
  institutionRoomId: string | null;
  /** 新表里机构的编号和名字。 */
  firmId: string | null;
  institutionTitle: string | null;
  contactId: string | null;
  contactTitle: string | null;
  /** 我方参会人的名字。 */
  attendeeNames: string[];
  state: "ended" | "ongoing" | "upcoming";
  /** 这场会在“等你确认”里的那一条（会后整理）。 */
  feedbackItemId: string | null;
  feedbackStatus: FaInboxStatus | null;
  /** 会议自动化里这场会的记录到了哪一步；没有记录是 null。 */
  record: null | { id: string; state: string; documentId: string | null; error: string | null };
  /** 会前简报的要点写出来了。 */
  briefReady: boolean;
}

export interface FaTodayTask extends FaOpenTask {
  projectTitle: string;
  state: "overdue" | "today";
  overdueDays: number;
}

export interface FaHandledItem {
  id: string;
  kind: FaInboxKind;
  tier: FaInboxTier;
  status: FaInboxStatus;
  title: string;
  meta: string | null;
  projectRoomId: string;
  projectTitle: string;
  institutionRoomId: string | null;
  institutionTitle: string | null;
  resolvedAt: string;
  writes: Record<string, unknown> | null;
}

export interface FaTodayView {
  date: string;
  timezone: string;
  single: FaInboxItemView[];
  batch: FaInboxItemView[];
  meetings: FaTodayMeeting[];
  dueTasks: FaTodayTask[];
  /** 到期没做完的待办，超期的也在里面：dueTasks 缺这个数时按它算。 */
  dueCount: number;
  /** 已经超期的待办有几条：dueTasks 缺这个数时按它算。 */
  overdueCount: number;
  autoWrites: FaInboxItemView[];
  handled: FaHandledItem[];
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export function buildToday(db: GatewayDatabase, env: FaWorkbenchEnv, options: { meetingStates?: FaMeetingStatesOf } = {}): FaTodayView {
  const now = env.now();
  const today = dayRange(now, env.timezone);
  const inbox = new FaInboxService(db, env);

  const pending = inbox.list({ status: "pending" });
  const single = inboxItemViews(db, pending.filter((item) => item.tier === "single"));
  const batch = inboxItemViews(db, pending.filter((item) => item.tier === "batch"));
  const autoWrites = inboxItemViews(db, inbox.autoWritesBetween(today.start, today.end));
  const handled = inboxItemViews(db, inbox.handledBetween(today.start, today.end)).map((view): FaHandledItem => ({
    id: view.id,
    kind: view.kind,
    tier: view.tier,
    status: view.status,
    title: view.title,
    meta: view.meta,
    projectRoomId: view.projectRoomId,
    projectTitle: view.projectTitle,
    institutionRoomId: view.institutionRoomId,
    institutionTitle: view.institutionTitle,
    resolvedAt: view.resolvedAt ?? view.occurredAt,
    writes: view.writes,
  }));

  // 今天的会：和今天有交集的、挂在还没结束的项目上的会议，不要待办自动占的那一小时。
  const events = myMeetings(db, sql`start_time < ${today.end.getTime()} and end_time > ${today.start.getTime()}`);
  const infos = eventInfos(db, events);
  const states = options.meetingStates ? options.meetingStates(events.map((event) => String(event.id))) : new Map<string, FaMeetingStateOf>();
  const meetings: FaTodayMeeting[] = events.map((event, index) => {
    const info = infos[index]!;
    const start = new Date(String(event.start_time)).getTime();
    const end = new Date(String(event.end_time)).getTime();
    const state = states.get(String(event.id)) ?? null;
    const firm = typeof event.firm_id === "string" ? selectAllWhere(db, resourceOf("investment_firms"), sql`id = ${event.firm_id}`)[0] ?? null : null;
    const contact = typeof event.contact_id === "string" ? selectAllWhere(db, resourceOf("investor_contacts"), sql`id = ${event.contact_id}`)[0] ?? null : null;
    const attendeeNames = personNames(db, strings(event.attendees)).split("、").filter(Boolean);
    return {
      id: String(event.id),
      dealId: String(event.deal_id),
      projectRoomId: info.dealRoomId,
      projectTitle: info.dealTitle || info.dealRoomId,
      title: meetingTitle(event),
      notes: typeof event.notes === "string" && event.notes.trim() ? event.notes : null,
      location: [typeof event.location_type === "string" ? event.location_type.trim() : "", typeof event.location_address === "string" ? event.location_address.trim() : ""].filter(Boolean).join(" · ") || null,
      startedAt: new Date(start).toISOString(),
      endAt: Number.isNaN(end) ? null : new Date(end).toISOString(),
      meetingType: String(event.meeting_type ?? ""),
      institutionRoomId: typeof firm?.room_id === "string" ? firm.room_id : null,
      firmId: firm ? String(firm.id) : null,
      institutionTitle: firm ? String(firm.org_name ?? "") || null : null,
      contactId: contact ? String(contact.id) : null,
      contactTitle: contact ? [String(contact.name ?? ""), String(contact.title ?? "")].filter(Boolean).join("，") || null : null,
      attendeeNames,
      state: end <= now.getTime() ? "ended" : start <= now.getTime() ? "ongoing" : "upcoming",
      feedbackItemId: state?.inboxItemId ?? null,
      feedbackStatus: state?.inboxItemId ? "pending" : state && (state.state === "confirmed" || state.state === "rejected") ? state.state as FaInboxStatus : null,
      record: state?.recordId ? { id: state.recordId, state: state.state, documentId: state.documentId, error: state.error } : null,
      briefReady: state?.briefReady ?? false,
    };
  });

  // 今天到期：截止在今天结束以前、还没做完的待办，只看我参与的项目。
  const openDeals = new Map(openMyDeals(db).map((deal) => [String(deal.id), deal]));
  const dueTasks: FaTodayTask[] = [];
  for (const todo of selectAllWhere(db, resourceOf("deal_todos"), sql`completed = 0 and deadline < ${today.end.getTime()}`)) {
    const deal = typeof todo.deal_id === "string" ? openDeals.get(todo.deal_id) : undefined;
    if (!deal) continue;
    const dueAt = new Date(String(todo.deadline));
    if (Number.isNaN(dueAt.getTime())) continue;
    dueTasks.push({
      id: String(todo.id),
      roomId: String(deal.room_id ?? ""),
      title: String(todo.title ?? ""),
      notes: typeof todo.description === "string" && todo.description.trim() ? todo.description : null,
      priority: null,
      dueAt,
      assignee: personNames(db, strings(todo.assignees)) || null,
      createdAt: new Date(String(todo.created_at ?? "")),
      projectTitle: String(deal.short_name ?? ""),
      state: dueAt.getTime() < today.start.getTime() ? "overdue" : "today",
      overdueDays: dueAt.getTime() < today.start.getTime() ? today.dayNumber - dayNumber(dueAt, env.timezone) : 0,
    });
  }
  dueTasks.sort((a, b) => (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0) || a.title.localeCompare(b.title));

  return {
    date: today.date,
    timezone: env.timezone,
    single,
    batch,
    meetings,
    dueTasks,
    dueCount: dueTasks.length,
    overdueCount: dueTasks.filter((task) => task.state === "overdue").length,
    autoWrites,
    handled,
  };
}
