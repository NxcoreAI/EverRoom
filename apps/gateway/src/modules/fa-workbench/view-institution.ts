/**
 * 机构页：基金、投资、任职、在谈项目、反馈历史、信号。
 * 结构化字段直接读库；"待确认"以 confirmed_at 是否为空判断。
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faMeetingFeedbacks,
  fileEntries,
  roomEntityFacts,
  rooms,
} from "../../infrastructure/database/schema.js";
import { FaArchiveService } from "../fa-archive/service.js";
import { notFromArtifactFile } from "../files/file-kind.js";
import { institutionStatus, pendingInboxCounts, type FaInstitutionStatus } from "./queries.js";
import { dayRange, iso, requireRoomOfKind, roomRefsById, type FaWorkbenchEnv } from "./shared.js";
import { engagementViewsByInstitution, type FaEngagementView } from "./engagement-views.js";

type Confirmable = { confirmedAt: Date | null };
type WithConfirm<T extends Confirmable> = Omit<T, "confirmedAt"> & { confirmedAt: string | null; confirmed: boolean };
type FundRow = ReturnType<FaArchiveService["listFunds"]>[number];
type InvestmentRow = ReturnType<FaArchiveService["listInvestments"]>[number];
type PositionRow = ReturnType<FaArchiveService["listPositionsByInstitution"]>[number];

export interface FaPositionView extends WithConfirm<PositionRow> {
  personName: string | null;
}

export interface FaInstitutionProfileView {
  room: { roomId: string; title: string; summary: string | null; aliases: string[] };
  status: FaInstitutionStatus;
  periodEnd: number | null;
  counts: { unconfirmed: number; pendingInbox: number };
  funds: WithConfirm<FundRow>[];
  investments: WithConfirm<InvestmentRow>[];
  positions: FaPositionView[];
  inPlay: Array<{ projectTitle: string; engagement: FaEngagementView }>;
  feedbacks: Array<{
    id: string;
    meetingAt: string | null;
    projectRoomId: string;
    projectTitle: string;
    disposition: string;
    passReasons: string[];
    reopenConditions: string | null;
    status: string;
  }>;
  signals: Array<{
    id: string;
    scope: "institution" | "person";
    roomTitle: string;
    content: string;
    createdAt: string;
    sourceKind: string;
  }>;
}

function withConfirm<T extends Confirmable>(row: T): WithConfirm<T> {
  const { confirmedAt, ...rest } = row;
  return { ...rest, confirmedAt: iso(confirmedAt), confirmed: confirmedAt !== null };
}

/** Room 里经人确认的事实（grade=fact），剔除来源是生成产物的行。 */
function confirmedSignalsOf(
  db: GatewayDatabase,
  roomIds: string[],
): Array<{ id: string; roomId: string; content: string; createdAt: Date; sourceKind: string }> {
  if (roomIds.length === 0) return [];
  return db.select({
    id: roomEntityFacts.id,
    roomId: roomEntityFacts.roomId,
    content: roomEntityFacts.content,
    createdAt: roomEntityFacts.createdAt,
    sourceKind: roomEntityFacts.sourceKind,
  }).from(roomEntityFacts)
    .leftJoin(fileEntries, and(
      eq(fileEntries.id, roomEntityFacts.sourceId),
      eq(roomEntityFacts.sourceKind, "file"),
    ))
    .where(and(
      inArray(roomEntityFacts.roomId, roomIds),
      eq(roomEntityFacts.grade, "fact"),
      notFromArtifactFile(roomEntityFacts),
    ))
    .orderBy(desc(roomEntityFacts.createdAt)).limit(40).all();
}

export function buildInstitutionProfile(
  db: GatewayDatabase,
  institutionRoomId: string,
  env: FaWorkbenchEnv,
): FaInstitutionProfileView {
  const room = requireRoomOfKind(db, institutionRoomId, "机构");
  const aliases = db.select({ aliases: rooms.aliases }).from(rooms).where(eq(rooms.id, room.id)).get()?.aliases ?? [];
  const today = dayRange(env.now(), env.timezone);

  const archive = new FaArchiveService(db);
  const funds = archive.listFunds(institutionRoomId).map(withConfirm);
  const investments = archive.listInvestments(institutionRoomId).map(withConfirm);
  const rawPositions = archive.listPositionsByInstitution(institutionRoomId);
  const names = roomRefsById(db, [room.id, ...rawPositions.map((position) => position.personRoomId)]);
  const nameOf = (roomId: string): string => names.get(roomId)?.title ?? roomId;
  const positions: FaPositionView[] = rawPositions.map((position) => ({
    ...withConfirm(position),
    personName: nameOf(position.personRoomId),
  }));

  const pending = pendingInboxCounts(db);
  const status = institutionStatus(funds, Number(today.date.slice(0, 4)));
  const inPlay = engagementViewsByInstitution(db, institutionRoomId, pending.feedbackPairs);

  const feedbackRows = db.select({
    id: faMeetingFeedbacks.id,
    meetingAt: faMeetingFeedbacks.meetingAt,
    roomId: faMeetingFeedbacks.roomId,
    disposition: faMeetingFeedbacks.disposition,
    passReasons: faMeetingFeedbacks.passReasons,
    reopenConditions: faMeetingFeedbacks.reopenConditions,
    status: faMeetingFeedbacks.status,
  }).from(faMeetingFeedbacks)
    .where(and(eq(faMeetingFeedbacks.institutionRoomId, institutionRoomId), isNull(faMeetingFeedbacks.deletedAt)))
    .orderBy(desc(faMeetingFeedbacks.createdAt)).limit(50).all();
  const projectNames = roomRefsById(db, feedbackRows.map((row) => row.roomId));
  const feedbacks = feedbackRows.map((row) => ({
    id: row.id,
    meetingAt: row.meetingAt,
    projectRoomId: row.roomId,
    projectTitle: projectNames.get(row.roomId)?.title ?? row.roomId,
    disposition: row.disposition,
    passReasons: row.passReasons ?? [],
    reopenConditions: row.reopenConditions,
    status: row.status,
  }));

  // 信号：机构 Room 的确认事实，加各位联系人 Room 上的确认事实（人物观点）。
  const personIds = rawPositions.map((position) => position.personRoomId);
  const toSignal = (scope: "institution" | "person") =>
    (signal: { id: string; roomId: string; content: string; createdAt: Date; sourceKind: string }) => ({
      id: signal.id,
      scope,
      roomTitle: nameOf(signal.roomId),
      content: signal.content,
      createdAt: signal.createdAt.toISOString(),
      sourceKind: signal.sourceKind,
    });
  const signals = [
    ...confirmedSignalsOf(db, [room.id]).map(toSignal("institution")),
    ...confirmedSignalsOf(db, personIds).map(toSignal("person")),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return {
    room: { roomId: room.id, title: room.title, summary: room.summary, aliases },
    status: status.status,
    periodEnd: status.periodEnd,
    counts: {
      unconfirmed: [...funds, ...investments, ...positions].filter((row) => !row.confirmed).length,
      pendingInbox: pending.byInstitution.get(institutionRoomId) ?? 0,
    },
    funds,
    investments,
    positions,
    inPlay,
    feedbacks,
    signals,
  };
}
