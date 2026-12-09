/**
 * 接触记录的读：对接记录落在新表 fa_deal_tracklog，扩展字段在 fa_ext_deal_tracklog。
 * 项目页、机构页、名单、待确认条目都从这里取同一份视图。
 *
 * fa_deal_tracklog 的 deal_id 连着项目表（fa_projects）的编号，不是房间编号；
 * firm_id、contact_id 同理连着机构和投资人的行。视图里换回房间编号。
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faDealTracklog,
  faExtDealTracklog,
  faInvestmentFirms,
  faInvestorContacts,
  faProjects,
  rooms,
} from "../../infrastructure/database/schema.js";
import { faPairKey } from "./queries.js";
import { iso } from "./shared.js";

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
  status: "active" | "out";
}

/** 可写字段。项目、机构和联系人在确认时按房间编号定，不在这里改。 */
export interface FaEngagementFields {
  personRoomId?: string | null;
  step?: string | null;
  disposition?: FaEngagementDisposition;
  reasons?: string[] | null;
  lastContactAt?: Date | null;
  nextAction?: string | null;
  nextDueAt?: Date | null;
  owed?: string | null;
  reopenCondition?: string | null;
  note?: string | null;
  status?: "active" | "out";
}

type TracklogRow = typeof faDealTracklog.$inferSelect;
type ExtTracklogRow = typeof faExtDealTracklog.$inferSelect;
type FirmRow = typeof faInvestmentFirms.$inferSelect;
type ContactRow = typeof faInvestorContacts.$inferSelect;
type ProjectRow = typeof faProjects.$inferSelect;

const DISPOSITIONS = ["strong_interest", "interest", "watch", "pass", "pending", "unknown", "none"] as const;
export type FaEngagementDisposition = (typeof DISPOSITIONS)[number];

/** 扩展表里的态度是线上版导进来的文字，认不出来就当没有。 */
export function faDispositionOf(value: unknown): FaEngagementDisposition {
  return DISPOSITIONS.find((one) => one === value) ?? "none";
}

/** 跟进状态是 Pass 按出局处理；其余按进行中。 */
export function isOutTracklog(row: TracklogRow): boolean {
  return row.followStatus === "Pass";
}

/** 项目新表的对接记录视图，按项目房间编号分组。有一批项目时一次取完。 */
export function tracklogViewsByProject(
  db: GatewayDatabase,
  projectRoomIds: readonly string[],
  pendingPairs: Set<string>,
): Map<string, FaEngagementView[]> {
  const grouped = new Map<string, FaEngagementView[]>();
  const ids = [...new Set(projectRoomIds)].filter(Boolean);
  if (ids.length === 0) return grouped;
  const dealIds = db.select({ id: faProjects.id }).from(faProjects)
    .where(inArray(faProjects.roomId, ids)).all().map((row) => row.id);
  if (dealIds.length === 0) return grouped;
  const rows = db.select().from(faDealTracklog).where(inArray(faDealTracklog.dealId, dealIds)).all();
  if (rows.length === 0) return grouped;
  const ext = extrasOf(db, rows.map((row) => row.id));
  const rooms = relateOf(db, rows);
  for (const row of rows) {
    const view = tracklogViewOf(row, ext.get(row.id), rooms, pendingPairs);
    const list = grouped.get(view.projectRoomId);
    if (list) list.push(view);
    else grouped.set(view.projectRoomId, [view]);
  }
  for (const list of grouped.values()) list.sort(byLastContactDesc);
  return grouped;
}

/** 某家机构在全部项目里的对接记录，连同项目名称。进行中的排在出局的前面。 */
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
  const rooms = relateOf(db, rows);
  const activeFirst = [...rows.filter((row) => !isOutTracklog(row)), ...rows.filter(isOutTracklog)];
  return activeFirst.map((row) => ({
    engagement: tracklogViewOf(row, ext.get(row.id), rooms, pendingPairs),
    projectTitle: rooms.projects.get(row.dealId)?.shortName ?? row.dealId,
  }));
}

/** 一批项目里还欠着对方的机构数，按项目房间编号。出局的不算。 */
export function owedCountsByProject(db: GatewayDatabase, projectRoomIds: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const list of tracklogViewsByProject(db, projectRoomIds, new Set()).values()) {
    for (const view of list) {
      if (view.status === "active" && view.owed?.trim()) {
        counts.set(view.projectRoomId, (counts.get(view.projectRoomId) ?? 0) + 1);
      }
    }
  }
  return counts;
}

export const byLastContactDesc = (a: FaEngagementView, b: FaEngagementView): number =>
  (b.lastContactAt ?? "").localeCompare(a.lastContactAt ?? "");

/**
 * 机构的新表行按房间编号找，没有就按知识库里的房间名补一行。
 * 应用里直接建的机构（没有任职、没导过）新表里还没有行，不补的话写进去的对接记录挂在一个查不到的行上。
 * 房间不存在返回 null。
 */
export function ensureFirmRowOfRoom(db: GatewayDatabase, institutionRoomId: string): string | null {
  const existing = db.select({ id: faInvestmentFirms.id }).from(faInvestmentFirms)
    .where(eq(faInvestmentFirms.roomId, institutionRoomId)).get();
  if (existing) return existing.id;
  const room = db.select({ title: rooms.title }).from(rooms)
    .where(and(eq(rooms.id, institutionRoomId), isNull(rooms.deletedAt))).get();
  if (!room) return null;
  const id = randomUUID();
  try {
    db.insert(faInvestmentFirms).values({ id, roomId: institutionRoomId, orgName: room.title }).run();
  } catch {
    // 并发建过或撞上别的约束：再查一次，查得到就用。
    return db.select({ id: faInvestmentFirms.id }).from(faInvestmentFirms)
      .where(eq(faInvestmentFirms.roomId, institutionRoomId)).get()?.id ?? null;
  }
  return id;
}

function extrasOf(db: GatewayDatabase, ids: readonly string[]): Map<string, ExtTracklogRow> {
  if (ids.length === 0) return new Map();
  // 一次查询带上的编号不能超过 SQLite 的绑定参数上限；真实库里对方回话会持续累积，没有上限的 in 迟早会撞上。
  const out = new Map<string, ExtTracklogRow>();
  for (let at = 0; at < ids.length; at += SQL_IN_CHUNK) {
    const rows = db.select().from(faExtDealTracklog)
      .where(inArray(faExtDealTracklog.recordId, ids.slice(at, at + SQL_IN_CHUNK))).all();
    for (const row of rows) out.set(row.recordId, row);
  }
  return out;
}

/** 一条查询里最多带多少个编号。SQLite 老版本的上限是 999，留一点余量。 */
const SQL_IN_CHUNK = 500;

/** 按块查：编号多到超过一条查询的上限时，分成几条查再拼起来。 */
function inChunks<T>(ids: readonly string[], run: (ids: string[]) => T[]): T[] {
  const out: T[] = [];
  for (let at = 0; at < ids.length; at += SQL_IN_CHUNK) out.push(...run(ids.slice(at, at + SQL_IN_CHUNK)));
  return out;
}

interface TracklogRelatives {
  projects: Map<string, ProjectRow>;
  firms: Map<string, FirmRow>;
  contacts: Map<string, ContactRow>;
}

function relateOf(db: GatewayDatabase, rows: readonly TracklogRow[]): TracklogRelatives {
  const dealIds = [...new Set(rows.map((row) => row.dealId))];
  const firmIds = [...new Set(rows.map((row) => row.firmId))];
  const contactIds = [...new Set(rows.flatMap((row) => row.contactId ? [row.contactId] : []))];
  const projectRows = inChunks(dealIds, (ids) => db.select().from(faProjects).where(inArray(faProjects.id, ids)).all());
  const firmRows = inChunks(firmIds, (ids) => db.select().from(faInvestmentFirms).where(inArray(faInvestmentFirms.id, ids)).all());
  const contactRows = inChunks(contactIds, (ids) => db.select().from(faInvestorContacts).where(inArray(faInvestorContacts.id, ids)).all());
  return {
    projects: new Map(projectRows.map((row) => [row.id, row])),
    firms: new Map(firmRows.map((row) => [row.id, row])),
    contacts: new Map(contactRows.map((row) => [row.id, row])),
  };
}

function tracklogViewOf(
  row: TracklogRow,
  ext: ExtTracklogRow | undefined,
  relatives: TracklogRelatives,
  pendingPairs: Set<string>,
): FaEngagementView {
  const project = relatives.projects.get(row.dealId);
  const projectRoomId = project?.roomId ?? row.dealId;
  const firm = relatives.firms.get(row.firmId);
  const institutionRoomId = firm?.roomId ?? row.firmId;
  const contact = row.contactId ? relatives.contacts.get(row.contactId) : undefined;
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