/**
 * 今日页：待确认、今天的会、今天到期、已自动入库、已处理。
 */
import { and, eq, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faEngagements, rooms } from "../../infrastructure/database/schema.js";
import type { FaInboxKind, FaInboxStatus, FaInboxTier } from "./inbox-types.js";
import { FaInboxService } from "./inbox.js";
import { openTasksByRoom, schedulesBetween, type FaOpenTask } from "./queries.js";
import { dayNumber, dayRange, listRoomsByKind, type FaWorkbenchEnv } from "./shared.js";
import { inboxItemViews, type FaInboxItemView } from "./view-items.js";

export interface FaTodayMeeting {
  id: string;
  projectRoomId: string;
  projectTitle: string;
  title: string;
  notes: string | null;
  location: string | null;
  startedAt: string;
  endAt: string | null;
  allDay: boolean | null;
  institutionRoomId: string | null;
  institutionTitle: string | null;
  state: "ended" | "ongoing" | "upcoming";
  /** 与这场会关联的会后反馈条目。 */
  feedbackItemId: string | null;
  feedbackStatus: FaInboxStatus | null;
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
  autoWrites: FaInboxItemView[];
  handled: FaHandledItem[];
}

/** 会议开始前后三小时内整理出的反馈，视为这场会的反馈。 */
const FEEDBACK_WINDOW_MS = 3 * 3_600_000;
/** 没有结束时间的会，按两小时计。 */
const DEFAULT_MEETING_MS = 2 * 3_600_000;

function parseFeedbackTime(text: string | null): number | null {
  if (!text) return null;
  const time = new Date(text.replace(" ", "T")).getTime();
  return Number.isNaN(time) ? null : time;
}

export function buildToday(db: GatewayDatabase, env: FaWorkbenchEnv): FaTodayView {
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

  const projects = listRoomsByKind(db, "项目");
  const projectIds = projects.map((project) => project.id);
  const projectTitle = new Map(projects.map((project) => [project.id, project.title]));

  // 认会议对应的机构：先在这个项目接触过的机构里按名称找，找不到再在全部机构里找——
  // 初次见面的机构还没有接触记录。
  const ANY_PROJECT = "*";
  const institutionCandidates = new Map<string, Array<{ institutionRoomId: string; title: string }>>();
  const addCandidate = (projectRoomId: string | null, institution: { institutionRoomId: string; title: string }) => {
    const key = projectRoomId ?? ANY_PROJECT;
    const list = institutionCandidates.get(key);
    if (list) list.push(institution);
    else institutionCandidates.set(key, [institution]);
  };
  const engagementRows = db.select({
    projectRoomId: faEngagements.projectRoomId,
    institutionRoomId: faEngagements.institutionRoomId,
    title: rooms.title,
  }).from(faEngagements).innerJoin(rooms, eq(rooms.id, faEngagements.institutionRoomId))
    .where(and(isNull(faEngagements.deletedAt), isNull(rooms.deletedAt))).all();
  for (const { projectRoomId, ...institution } of engagementRows) addCandidate(projectRoomId, institution);
  for (const institution of listRoomsByKind(db, "机构")) {
    addCandidate(null, { institutionRoomId: institution.id, title: institution.title });
  }

  // 会议与反馈的关联：优先按条目记的日程行；没有记录时按会后三小时的时间窗。
  const feedbackItems = [...single, ...batch].filter((view) => view.kind === "feedback");
  const meetings = schedulesBetween(db, projectIds, today.start, today.end).map((schedule): FaTodayMeeting => {
    const start = schedule.startedAt.getTime();
    const end = schedule.endAt?.getTime() ?? start + DEFAULT_MEETING_MS;
    const linked = feedbackItems.find((view) =>
      view.projectRoomId === schedule.roomId && view.proposal.scheduleActionId === schedule.id)
      ?? feedbackItems.find((view) => {
        if (view.projectRoomId !== schedule.roomId) return false;
        const time = parseFeedbackTime(view.feedback?.meetingAt ?? null);
        return time !== null && time >= start - FEEDBACK_WINDOW_MS && time <= end + FEEDBACK_WINDOW_MS;
      });
    const matched = linked ? null : [
      ...(institutionCandidates.get(schedule.roomId) ?? []),
      ...(institutionCandidates.get(ANY_PROJECT) ?? []),
    ].find((institution) => schedule.title.includes(institution.title)) ?? null;
    return {
      id: schedule.id,
      projectRoomId: schedule.roomId,
      projectTitle: projectTitle.get(schedule.roomId) ?? schedule.roomId,
      title: schedule.title,
      notes: schedule.notes,
      location: schedule.location,
      startedAt: schedule.startedAt.toISOString(),
      endAt: schedule.endAt?.toISOString() ?? null,
      allDay: schedule.allDay,
      institutionRoomId: linked?.institutionRoomId ?? matched?.institutionRoomId ?? null,
      institutionTitle: linked?.institutionTitle ?? matched?.title ?? null,
      state: end <= now.getTime() ? "ended" : start <= now.getTime() ? "ongoing" : "upcoming",
      feedbackItemId: linked?.id ?? null,
      feedbackStatus: linked?.status ?? null,
    };
  });

  // 今天到期：截止时间在今天结束之前的未完成任务。
  const dueTasks: FaTodayTask[] = [];
  for (const [roomId, list] of openTasksByRoom(db, projectIds)) {
    for (const task of list) {
      if (task.dueAt === null || task.dueAt.getTime() >= today.end.getTime()) continue;
      const overdueDays = today.dayNumber - dayNumber(task.dueAt, env.timezone);
      dueTasks.push({
        ...task,
        projectTitle: projectTitle.get(roomId) ?? roomId,
        state: overdueDays > 0 ? "overdue" : "today",
        overdueDays,
      });
    }
  }
  dueTasks.sort((a, b) =>
    (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0) || a.title.localeCompare(b.title));

  return { date: today.date, timezone: env.timezone, single, batch, meetings, dueTasks, autoWrites, handled };
}
