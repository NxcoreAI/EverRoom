/**
 * 侧栏名单：项目按在场状态和环节排序，投资人按名称。
 */
import { and, eq, isNull, isNotNull, ne } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faEngagements,
  faInvestments,
  faPositions,
  type faFunds,
} from "../../infrastructure/database/schema.js";
import { FaDealService, type FaDealType } from "./deals.js";
import { faPresence, type FaPresence } from "./presence.js";
import {
  fundsByInstitution,
  institutionStatus,
  openTasksByRoom,
  pendingInboxCounts,
  type FaInstitutionStatus,
} from "./queries.js";
import { FA_STEPS, faStepView, type FaStep, type FaStepView } from "./steps.js";
import { dayRange, listRoomsByKind, type FaWorkbenchEnv } from "./shared.js";

export interface FaSidebarProject {
  projectRoomId: string;
  title: string;
  summary: string | null;
  dealId: string | null;
  dealType: FaDealType | null;
  round: string | null;
  askAmount: number | null;
  askCurrency: string | null;
  step: FaStepView;
  presence: FaPresence;
}

export interface FaSidebarInstitution {
  roomId: string;
  title: string;
  status: FaInstitutionStatus;
  periodEnd: number | null;
  /** 基金、投资、任职三张表里还没确认的行数。 */
  unconfirmed: number;
  pendingInbox: number;
}

export interface FaSidebarView {
  pendingCount: number;
  /** 十五个环节，名称与关口以产品说明书为准；渲染层不另存一份。 */
  steps: readonly FaStep[];
  projects: FaSidebarProject[];
  institutions: FaSidebarInstitution[];
}

const DAY_MS = 86_400_000;

function owedCountsByProject(db: GatewayDatabase): Map<string, number> {
  const rows = db.select({ projectRoomId: faEngagements.projectRoomId }).from(faEngagements).where(and(
    isNull(faEngagements.deletedAt),
    eq(faEngagements.status, "active"),
    isNotNull(faEngagements.owed),
    ne(faEngagements.owed, ""),
  )).all();
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.projectRoomId, (counts.get(row.projectRoomId) ?? 0) + 1);
  return counts;
}

function unconfirmedCounts(db: GatewayDatabase): Map<string, number> {
  const unconfirmed = (rows: Array<{ institutionRoomId: string; confirmedAt: Date | null }>) =>
    rows.filter((row) => row.confirmedAt === null);
  const rows: Array<{ institutionRoomId: string; confirmedAt: Date | null }> = [
    ...unconfirmed(db.select({ institutionRoomId: faInvestments.institutionRoomId, confirmedAt: faInvestments.confirmedAt })
      .from(faInvestments).where(isNull(faInvestments.deletedAt)).all()),
    ...unconfirmed(db.select({ institutionRoomId: faPositions.institutionRoomId, confirmedAt: faPositions.confirmedAt })
      .from(faPositions).where(isNull(faPositions.deletedAt)).all()),
  ];
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.institutionRoomId, (counts.get(row.institutionRoomId) ?? 0) + 1);
  return counts;
}

export function buildSidebar(db: GatewayDatabase, env: FaWorkbenchEnv): FaSidebarView {
  const today = dayRange(env.now(), env.timezone);
  const soonUntil = today.start.getTime() + 3 * DAY_MS;
  const year = Number(today.date.slice(0, 4));

  const projects = listRoomsByKind(db, "项目");
  const deals = new FaDealService(db, env.now).activeByProject();
  const tasks = openTasksByRoom(db, projects.map((project) => project.id));
  const pending = pendingInboxCounts(db);
  const owed = owedCountsByProject(db);

  const projectViews = projects.map((project): FaSidebarProject => {
    const deal = deals.get(project.id) ?? null;
    const open = tasks.get(project.id) ?? [];
    return {
      projectRoomId: project.id,
      title: project.title,
      summary: project.summary,
      dealId: deal?.id ?? null,
      dealType: deal?.dealType ?? null,
      round: deal?.round ?? null,
      askAmount: deal?.askAmount ?? null,
      askCurrency: deal?.askCurrency ?? null,
      step: faStepView(deal, project.createdAt, today, env.timezone),
      presence: faPresence({
        pendingInbox: pending.byProject.get(project.id) ?? 0,
        overdueTasks: open.filter((task) => task.dueAt !== null && task.dueAt.getTime() < today.start.getTime()).length,
        owed: owed.get(project.id) ?? 0,
        soonTasks: open.filter((task) =>
          task.dueAt !== null && task.dueAt.getTime() >= today.start.getTime() && task.dueAt.getTime() < soonUntil
        ).length,
      }),
    };
  });
  projectViews.sort((a, b) =>
    a.presence.rank - b.presence.rank || b.step.n - a.step.n || a.title.localeCompare(b.title));

  const funds = fundsByInstitution(db);
  const unconfirmed = unconfirmedCounts(db);
  const institutions: FaSidebarInstitution[] = listRoomsByKind(db, "机构").map((institution) => {
    const institutionFunds: Array<typeof faFunds.$inferSelect> = funds.get(institution.id) ?? [];
    const status = institutionStatus(institutionFunds, year);
    const fundsUnconfirmed = institutionFunds.filter((fund) => fund.confirmedAt === null).length;
    return {
      roomId: institution.id,
      title: institution.title,
      status: status.status,
      periodEnd: status.periodEnd,
      unconfirmed: fundsUnconfirmed + (unconfirmed.get(institution.id) ?? 0),
      pendingInbox: pending.byInstitution.get(institution.id) ?? 0,
    };
  });

  return { pendingCount: pending.total, steps: FA_STEPS, projects: projectViews, institutions };
}
