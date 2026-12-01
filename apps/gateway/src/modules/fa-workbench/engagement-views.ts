/**
 * 接触记录的读：把新表 fa_deal_tracklog 和它的扩展表拼成项目页、机构页用的接触视图。
 *
 * 对接记录落在新表，投资人页也读新表；旧表 fa_engagements 只有旧链路会写一两行，
 * 按旧表数会让进展卡说"还没有开始接触投资人"，所以这里和新表合起来去重。
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faDealTracklog,
  faEngagements,
  faExtDealTracklog,
  faInvestmentFirms,
  faInvestorContacts,
  faProjects,
} from "../../infrastructure/database/schema.js";
import type { FaEngagementDisposition, FaEngagementRow } from "./engagements.js";
import { faPairKey } from "./queries.js";
import { iso, roomRefsById } from "./shared.js";

/** 新表的对接记录按接触记录的形状给出去：编号仍是新表的行编号。 */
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

type TracklogRow = typeof faDealTracklog.$inferSelect;
type ExtTracklogRow = typeof faExtDealTracklog.$inferSelect;
type FirmRow = typeof faInvestmentFirms.$inferSelect;
type ContactRow = typeof faInvestorContacts.$inferSelect;
type ProjectRow = typeof faProjects.$inferSelect;

const DISPOSITIONS: readonly FaEngagementDisposition[] = [
  "strong_interest", "interest", "watch", "pass", "pending", "unknown", "none",
];

/** 扩展表里的态度是线上版导进来的文字，认不出来就当没有。 */
export function faDispositionOf(value: unknown): FaEngagementDisposition {
  return DISPOSITIONS.find((one) => one === value) ?? "none";
}

/** 跟进状态是 Pass 按出局处理；其余按进行中。 */
export function isOutTracklog(row: TracklogRow): boolean {
  return row.followStatus === "Pass";
}

/** 项目新表的对接记录视图。projectRoomId 有一批时一次取完。 */
export function tracklogViewsByProject(
  db: GatewayDatabase,
  projectRoomIds: readonly string[],
  pendingPairs: Set<string>,
): Map<string, FaEngagementView[]> {
  const grouped = new Map<string, FaEngagementView[]>();
  const ids = [...new Set(projectRoomIds)].filter(Boolean);
  if (ids.length === 0) return grouped;
  // 新表的对接记录连着项目表的编号，不是房间编号。
  const dealIds = db.select({ id: faProjects.id }).from(faProjects)
    .where(inArray(faProjects.roomId, ids)).all().map((row) => row.id);
  if (dealIds.length === 0) return grouped;
  const rows = db.select().from(faDealTracklog).where(inArray(faDealTracklog.dealId, dealIds)).all();
  if (rows.length === 0) return grouped;
  const ext = extrasOf(db, rows.map((row) => row.id));
  const rooms = roomsOfTracklog(db, rows);
  const views = rows.map((row) => tracklogViewOf(row, ext.get(row.id), rooms, pendingPairs));
  for (const view of views) {
    const list = grouped.get(view.projectRoomId);
    if (list) list.push(view);
    else grouped.set(view.projectRoomId, [view]);
  }
  for (const list of grouped.values()) list.sort(byLastContactDesc);
  return grouped;
}

/** 某家机构在新表里的全部对接记录，连同项目名称。进行中的排在出局的前面。 */
export function tracklogViewsByInstitution(
  db: GatewayDatabase,
  institutionRoomId: string,
  pendingPairs: Set<string>,
): Array<{ engagement: FaEngagementView; projectTitle: string }> {
  const firm = db.select({ id: faInvestmentFirms.id }).from(faInvestmentFirms)
    .where(eq(faInvestmentFirms.roomId, institutionRoomId)).get();
  if (!firm) return [];
  const rows = db.select().from(faDealTracklog).where(eq(faDealTracklog.firmId, firm.id)).all();
  if (rows.length === 0) return [];
  const ext = extrasOf(db, rows.map((row) => row.id));
  const rooms = roomsOfTracklog(db, rows);
  const activeFirst = [...rows.filter((row) => !isOutTracklog(row)), ...rows.filter(isOutTracklog)];
  return activeFirst.map((row) => ({
    engagement: tracklogViewOf(row, ext.get(row.id), rooms, pendingPairs),
    projectTitle: rooms.projects.get(row.dealId)?.shortName ?? row.dealId,
  }));
}

/** 某家机构的全部对接记录，连同项目名称。进行中的排在出局的前面。旧表里余下的行也并进来。 */
export function engagementViewsByInstitution(
  db: GatewayDatabase,
  institutionRoomId: string,
  pendingPairs: Set<string>,
): Array<{ engagement: FaEngagementView; projectTitle: string }> {
  const current = tracklogViewsByInstitution(db, institutionRoomId, pendingPairs);
  const legacyRows = db.select().from(faEngagements).where(and(
    eq(faEngagements.institutionRoomId, institutionRoomId),
    isNull(faEngagements.deletedAt),
  )).all();
  const legacy = legacyEngagementViews(db, legacyRows, current.map((item) => item.engagement), pendingPairs);
  const rooms = roomRefsById(db, legacy.map((view) => view.projectRoomId));
  return [
    ...current,
    ...legacy.map((engagement) => ({
      engagement,
      projectTitle: rooms.get(engagement.projectRoomId)?.title ?? engagement.projectRoomId,
    })),
  ];
}

/** 一批项目里还欠着对方的机构数，按项目房间编号。旧表里余下的行也算；同一对以新表为准。 */
export function owedCountsByProject(db: GatewayDatabase, projectRoomIds: readonly string[]): Map<string, number> {
  const ids = [...new Set(projectRoomIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const dealRows = db.select({ id: faProjects.id, roomId: faProjects.roomId }).from(faProjects)
    .where(inArray(faProjects.roomId, ids)).all();
  if (dealRows.length === 0) return new Map();

  const current = [...tracklogViewsByProject(db, ids, new Set()).values()].flat();
  const counts = new Map<string, number>();
  for (const view of current) {
    if (view.status === "active" && view.owed?.trim()) {
      counts.set(view.projectRoomId, (counts.get(view.projectRoomId) ?? 0) + 1);
    }
  }

  const legacyRows = db.select().from(faEngagements).where(and(
    inArray(faEngagements.projectRoomId, [...new Set(ids)]),
    eq(faEngagements.status, "active"),
    isNull(faEngagements.deletedAt),
  )).all();
  for (const view of legacyEngagementViews(db, legacyRows, current, new Set())) {
    if (view.owed?.trim()) counts.set(view.projectRoomId, (counts.get(view.projectRoomId) ?? 0) + 1);
  }
  return counts;
}

export const byLastContactDesc = (a: FaEngagementView, b: FaEngagementView): number =>
  (b.lastContactAt ?? "").localeCompare(a.lastContactAt ?? "");

/** 旧表里的行换成视图（旧路径还在写的时候用）。 */
export function legacyEngagementViews(
  db: GatewayDatabase,
  rows: FaEngagementRow[],
  current: readonly FaEngagementView[],
  pendingPairs: Set<string>,
): FaEngagementView[] {
  // 新表已经有这一对的，以新表为准。
  const known = new Set(current.map((view) => faPairKey(view.projectRoomId, view.institutionRoomId)));
  const rooms = roomRefsById(db, [
    ...rows.map((row) => row.projectRoomId),
    ...rows.map((row) => row.institutionRoomId),
    ...rows.flatMap((row) => (row.personRoomId ? [row.personRoomId] : [])),
  ]);
  const titleOf = (roomId: string | null): string | null => (roomId ? rooms.get(roomId)?.title ?? roomId : null);
  return rows
    .filter((row) => !known.has(faPairKey(row.projectRoomId, row.institutionRoomId)))
    .map((row): FaEngagementView => ({
      id: row.id,
      projectRoomId: row.projectRoomId,
      institutionRoomId: row.institutionRoomId,
      institutionTitle: titleOf(row.institutionRoomId) ?? row.institutionRoomId,
      personRoomId: row.personRoomId,
      personName: titleOf(row.personRoomId),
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
    }));
}

function extrasOf(db: GatewayDatabase, ids: readonly string[]): Map<string, ExtTracklogRow> {
  if (ids.length === 0) return new Map();
  const rows = db.select().from(faExtDealTracklog).where(inArray(faExtDealTracklog.recordId, [...ids])).all();
  return new Map(rows.map((row) => [row.recordId, row]));
}

interface TracklogRooms {
  projects: Map<string, ProjectRow>;
  firms: Map<string, FirmRow>;
  contacts: Map<string, ContactRow>;
}

function roomsOfTracklog(db: GatewayDatabase, rows: readonly TracklogRow[]): TracklogRooms {
  const dealIds = [...new Set(rows.map((row) => row.dealId))];
  const firmIds = [...new Set(rows.map((row) => row.firmId))];
  const contactIds = [...new Set(rows.flatMap((row) => row.contactId ? [row.contactId] : []))];
  const projectRows = dealIds.length
    ? db.select().from(faProjects).where(inArray(faProjects.id, dealIds)).all()
    : [];
  const firmRows = firmIds.length
    ? db.select().from(faInvestmentFirms).where(inArray(faInvestmentFirms.id, firmIds)).all()
    : [];
  const contactRows = contactIds.length
    ? db.select().from(faInvestorContacts).where(inArray(faInvestorContacts.id, contactIds)).all()
    : [];
  return {
    projects: new Map(projectRows.map((row) => [row.id, row])),
    firms: new Map(firmRows.map((row) => [row.id, row])),
    contacts: new Map(contactRows.map((row) => [row.id, row])),
  };
}

function tracklogViewOf(
  row: TracklogRow,
  ext: ExtTracklogRow | undefined,
  rooms: TracklogRooms,
  pendingPairs: Set<string>,
): FaEngagementView {
  const project = rooms.projects.get(row.dealId);
  const projectRoomId = project?.roomId ?? row.dealId;
  const firm = rooms.firms.get(row.firmId);
  const institutionRoomId = firm?.roomId ?? row.firmId;
  const contact = row.contactId ? rooms.contacts.get(row.contactId) : undefined;
  const disposition = faDispositionOf(ext?.disposition);
  return {
    id: row.id,
    projectRoomId,
    institutionRoomId,
    institutionTitle: firm?.orgName ?? institutionRoomId,
    personRoomId: contact?.roomId ?? null,
    personName: contact?.name ?? null,
    step: ext?.step ?? null,
    disposition,
    displayDisposition: pendingPairs.has(faPairKey(projectRoomId, institutionRoomId)) ? "pending" : disposition,
    reasons: ext?.reasons ?? null,
    lastContactAt: ext?.lastContactAt ?? null,
    nextAction: ext?.nextAction ?? null,
    nextDueAt: iso(ext?.nextDueAt),
    owed: ext?.owed ?? null,
    reopenCondition: ext?.reopenCondition ?? null,
    note: ext?.note ?? null,
    status: isOutTracklog(row) ? "out" : "active",
  };
}

