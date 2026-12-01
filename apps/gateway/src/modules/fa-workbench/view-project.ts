/**
 * 项目页：工作台详情（进展、接触记录、待办）与时间线（右侧栏"动态"）。
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faEngagements, faMeetingFeedbacks, roomLocalActions } from "../../infrastructure/database/schema.js";
import { FaDealService, type FaDealType } from "./deals.js";
import { asString } from "./inbox-payload.js";
import type { FaInboxKind, FaInboxStatus } from "./inbox-types.js";
import { FaInboxService } from "./inbox.js";
import { faPresence, type FaPresence } from "./presence.js";
import { openTasksByRoom, pendingInboxCounts, roomDocumentsOf, type FaOpenTask } from "./queries.js";
import { faStepOf, faStepView, type FaStepView } from "./steps.js";
import {
  dayNumber,
  dayRange,
  requireRoomOfKind,
  type FaWorkbenchEnv,
} from "./shared.js";
import {
  byLastContactDesc,
  legacyEngagementViews,
  owedCountsByProject,
  tracklogViewsByProject,
  type FaEngagementView,
} from "./engagement-views.js";

export interface FaProjectDeal {
  id: string;
  dealType: FaDealType;
  round: string | null;
  askAmount: number | null;
  askCurrency: string | null;
  valuation: number | null;
  valuationCurrency: string | null;
  targetCloseAt: string | null;
  plan: string | null;
  createdAt: string;
}

export interface FaProjectWorkbenchView {
  project: { roomId: string; title: string; summary: string | null };
  deal: FaProjectDeal | null;
  step: FaStepView;
  presence: FaPresence;
  counts: {
    engagements: number;
    pendingFeedback: number;
    pendingInbox: number;
    openTasks: number;
    overdueTasks: number;
    owed: number;
  };
  /** 含出局的接触记录。 */
  engagements: FaEngagementView[];
  tasks: Array<FaOpenTask & { overdueDays: number | null }>;
}

const DAY_MS = 86_400_000;
const SOON_DAYS = 3;

export function buildProjectWorkbench(
  db: GatewayDatabase,
  projectRoomId: string,
  env: FaWorkbenchEnv,
): FaProjectWorkbenchView {
  const project = requireRoomOfKind(db, projectRoomId, "项目");
  const today = dayRange(env.now(), env.timezone);
  const soonUntil = today.start.getTime() + SOON_DAYS * DAY_MS;

  const deal = new FaDealService(db, env.now).activeForProject(projectRoomId);
  const pending = pendingInboxCounts(db);
  const legacyRows = db.select().from(faEngagements)
    .where(and(eq(faEngagements.projectRoomId, projectRoomId), isNull(faEngagements.deletedAt)))
    .orderBy(desc(faEngagements.lastContactAt)).all();
  // 对接记录落在新表；旧表里有余下的行也并进来。新表已经有同一对的，以新表为准。
  const current = tracklogViewsByProject(db, [projectRoomId], pending.feedbackPairs).get(projectRoomId) ?? [];
  const engagements = [
    ...current,
    ...legacyEngagementViews(db, legacyRows, current, pending.feedbackPairs),
  ].sort(byLastContactDesc);
  const tasks = (openTasksByRoom(db, [projectRoomId]).get(projectRoomId) ?? []).map((task) => ({
    ...task,
    overdueDays: task.dueAt !== null && task.dueAt.getTime() < today.start.getTime()
      ? today.dayNumber - dayNumber(task.dueAt, env.timezone)
      : null,
  }));

  const overdueTasks = tasks.filter((task) => task.overdueDays !== null).length;
  // 还欠对方：只数机构在界面里有房间的行，和名单同一口径。
  const owed = owedCountsByProject(db, [projectRoomId]).get(projectRoomId) ?? 0;
  const pendingInbox = pending.byProject.get(projectRoomId) ?? 0;
  const presence = faPresence({
    pendingInbox,
    overdueTasks,
    owed,
    soonTasks: tasks.filter((task) =>
      task.dueAt !== null && task.dueAt.getTime() >= today.start.getTime() && task.dueAt.getTime() < soonUntil
    ).length,
  });

  return {
    project: { roomId: project.id, title: project.title, summary: project.summary },
    deal: deal ? {
      id: deal.id,
      dealType: deal.dealType,
      round: deal.round,
      askAmount: deal.askAmount,
      askCurrency: deal.askCurrency,
      valuation: deal.valuation,
      valuationCurrency: deal.valuationCurrency,
      targetCloseAt: deal.targetCloseAt?.toISOString() ?? null,
      plan: deal.plan,
      createdAt: deal.createdAt.toISOString(),
    } : null,
    step: faStepView(deal, project.createdAt, today, env.timezone),
    presence,
    counts: {
      engagements: engagements.filter((view) => view.status === "active").length,
      pendingFeedback: [...pending.feedbackPairs].filter((pair) => pair.startsWith(`${projectRoomId}\u0000`)).length,
      pendingInbox,
      openTasks: tasks.length,
      overdueTasks,
      owed,
    },
    engagements,
    tasks,
  };
}

export type FaTimelineEntry =
  | { kind: "step"; at: string; step: number; stepName: string }
  | {
    kind: "inbox";
    at: string;
    itemId: string;
    itemKind: FaInboxKind;
    status: FaInboxStatus;
    title: string;
    institutionRoomId: string | null;
    disposition: string | null;
  }
  | { kind: "meeting"; at: string; actionId: string; title: string; endAt: string | null }
  | { kind: "task"; at: string; actionId: string; title: string; taskStatus: "open" | "completed" }
  | { kind: "document"; at: string; documentId: string; title: string; origin: string | null };

/** 项目时间线：环节变化、待确认与已处理的条目、会议、任务、文档，按时间倒序。 */
export function buildProjectTimeline(
  db: GatewayDatabase,
  projectRoomId: string,
  env: FaWorkbenchEnv,
  limit = 200,
): FaTimelineEntry[] {
  const project = requireRoomOfKind(db, projectRoomId, "项目");
  const entries: FaTimelineEntry[] = [];

  const deal = new FaDealService(db, env.now).activeForProject(projectRoomId);
  for (const entry of deal?.stepHistory ?? [{ step: 1, enteredAt: project.createdAt.getTime() }]) {
    entries.push({
      kind: "step",
      at: new Date(entry.enteredAt).toISOString(),
      step: entry.step,
      stepName: faStepOf(entry.step).name,
    });
  }

  const items = new FaInboxService(db, env).list({ projectRoomId, limit });
  const feedbackIds = items
    .flatMap((item) => (item.kind === "feedback" ? [asString(item.payload?.feedbackId)] : []))
    .filter((id): id is string => id !== null);
  const feedbackRows = feedbackIds.length === 0
    ? []
    : db.select({ id: faMeetingFeedbacks.id, disposition: faMeetingFeedbacks.disposition })
      .from(faMeetingFeedbacks).where(inArray(faMeetingFeedbacks.id, feedbackIds)).all();
  const dispositionById = new Map(feedbackRows.map((row) => [row.id, row.disposition]));
  for (const item of items) {
    const feedbackId = asString(item.payload?.feedbackId);
    entries.push({
      kind: "inbox",
      at: (item.status === "pending" ? item.occurredAt : item.resolvedAt ?? item.occurredAt).toISOString(),
      itemId: item.id,
      itemKind: item.kind,
      status: item.status,
      title: item.title,
      institutionRoomId: item.institutionRoomId,
      disposition: feedbackId ? dispositionById.get(feedbackId) ?? null : null,
    });
  }

  const actions = db.select({
    id: roomLocalActions.id,
    kind: roomLocalActions.kind,
    title: roomLocalActions.title,
    dueAt: roomLocalActions.dueAt,
    startedAt: roomLocalActions.startedAt,
    endAt: roomLocalActions.endAt,
    completedAt: roomLocalActions.completedAt,
  }).from(roomLocalActions)
    .where(and(eq(roomLocalActions.roomId, projectRoomId), isNull(roomLocalActions.deletedAt))).all();
  for (const action of actions) {
    if (action.kind === "schedule" && action.startedAt) {
      entries.push({
        kind: "meeting",
        at: action.startedAt.toISOString(),
        actionId: action.id,
        title: action.title,
        endAt: action.endAt?.toISOString() ?? null,
      });
    } else if (action.kind === "task" && action.completedAt) {
      entries.push({
        kind: "task", at: action.completedAt.toISOString(), actionId: action.id, title: action.title, taskStatus: "completed",
      });
    } else if (action.kind === "task" && action.dueAt) {
      entries.push({
        kind: "task", at: action.dueAt.toISOString(), actionId: action.id, title: action.title, taskStatus: "open",
      });
    }
  }

  for (const doc of roomDocumentsOf(db, projectRoomId)) {
    entries.push({
      kind: "document",
      at: doc.createdAt.toISOString(),
      documentId: doc.documentId,
      title: doc.title,
      origin: doc.origin,
    });
  }

  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
