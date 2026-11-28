/**
 * 会议模块要读的新表数据：我参与的项目、日历里的会、对接记录、机构、联系人。
 * 行一律是接口上的形式（FaRow），和内容区、助手读到的一样。
 */
import { sql, type SQL } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { actorOf, localActorRowOf, type FaActor } from "../fa-data/actor.js";
import { FA_TODO_EVENT_TYPE } from "../fa-data/options.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectAllWhere, selectWhere, type FaDb, type FaRow } from "../fa-data/rows.js";
import { listRoomsByKind } from "../fa-workbench/shared.js";
import { roomDocumentsOf } from "../fa-workbench/queries.js";
import type { FaMeetingEventInfo } from "./match.js";

export interface FaMeetingMe extends FaActor {
  /** 本地当前用户的两个编号：同事表那一行的编号，和登录账号的编号。各张表里记的不一定是同一个。 */
  readonly ids: readonly string[];
}

/** 已放弃、已丢失的项目不再有会和待办。 */
const CLOSED_DEALS = new Set(["Lose", "Pass"]);

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const in_ = (ids: readonly string[]): SQL => sql`in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`;
/** 拼查询条件的三小块。列名只来自代码，不来自请求。 */
const whereIs = (column: string, value: string): SQL => sql`${sql.identifier(column)} = ${value}`;
const whereBetween = (column: string, from: number, to: number): SQL => sql`${sql.identifier(column)} >= ${from} and ${sql.identifier(column)} < ${to}`;
const whereIn = (column: string, values: readonly string[]): SQL => sql`${sql.identifier(column)} in (${sql.join(values.map((value) => sql`${value}`), sql`, `)})`;
export const columnIs = whereIs;
export const columnRange = whereBetween;
export const columnIn = whereIn;
const names = (row: FaRow | null, ...keys: string[]): string[] => (row ? keys.map((key) => String(row[key] ?? "")).filter(Boolean) : []);

/** 本地当前用户，和他的两个编号。 */
export function meOf(db: FaDb): FaMeetingMe {
  const actor = actorOf(db);
  const row = db.get(sql`select user_id from fa_profiles where id = ${actor.id}`) as { user_id: string | null } | undefined;
  return { ...actor, ids: [actor.id, row?.user_id ?? ""].filter(Boolean) };
}

/** 本地当前用户记在各张表里的编号：登录账号的编号，没有就用同事表那一行的编号。和界面上选人的写法一样。 */
export function myKeyOf(db: FaDb): string {
  const id = localActorRowOf(db)?.id;
  if (!id) return "";
  const row = db.get(sql`select user_id from fa_profiles where id = ${id}`) as { user_id: string | null } | undefined;
  return row?.user_id || id;
}

/** 这个项目是不是我参与的：在团队里、是负责人、是创建人。导过备份的本地当前用户是超级管理员，全都算。 */
export function isMyDeal(deal: FaRow, me: FaMeetingMe): boolean {
  if (me.superAdmin) return true;
  const ids = new Set(me.ids);
  return list(deal.team_members).some((id) => ids.has(id)) || ids.has(String(deal.deal_owner ?? "")) || ids.has(String(deal.created_by ?? ""));
}

/** 我参与的项目，按名字排。 */
export function myDeals(db: FaDb, me: FaMeetingMe = meOf(db)): FaRow[] {
  return selectAllWhere(db, resourceOf("deals"), sql`1 = 1`)
    .filter((deal) => isMyDeal(deal, me))
    .sort((a, b) => String(a.short_name).localeCompare(String(b.short_name), "zh"));
}

/** 我参与的项目里、还没结束的。 */
export function openMyDeals(db: FaDb, me: FaMeetingMe = meOf(db)): FaRow[] {
  return myDeals(db, me).filter((deal) => !CLOSED_DEALS.has(String(deal.status)));
}

/**
 * 日历里我看得到的会：挂在还没结束的项目上的，不要待办自动占的那一小时。
 * 不挂项目的日程不在这里：没有项目就没有简报，也没有对接记录可写。
 */
export function myMeetings(db: FaDb, where: SQL, me: FaMeetingMe = meOf(db)): FaRow[] {
  const dealIds = new Set(openMyDeals(db, me).map((deal) => String(deal.id)));
  return selectAllWhere(db, resourceOf("calendar_events"), where)
    .filter((event) => typeof event.deal_id === "string" && dealIds.has(event.deal_id) && event.meeting_type !== FA_TODO_EVENT_TYPE)
    .sort((a, b) => new Date(String(a.start_time)).getTime() - new Date(String(b.start_time)).getTime());
}

/** 一段时间里开始的会（我参与的项目上的）。 */
export function eventsBetween(db: FaDb, from: Date, to: Date): FaRow[] {
  return myMeetings(db, whereBetween("start_time", from.getTime(), to.getTime()));
}

/** 会议的名字：自定义的用自定义名，否则用会议名。 */
export function meetingTitle(event: FaRow): string {
  const custom = event.is_custom === true ? String(event.custom_meeting_name ?? "").trim() : "";
  return custom || String(event.meeting_name ?? "").trim();
}

/** 对会要用的名字：项目的、机构的、投资人的、这家机构全部联系人的。 */
export function eventInfos(db: GatewayDatabase, events: readonly FaRow[]): FaMeetingEventInfo[] {
  const dealIds = [...new Set(events.map((event) => event.deal_id).filter((id): id is string => typeof id === "string"))];
  const firmIds = [...new Set(events.map((event) => event.firm_id).filter((id): id is string => typeof id === "string"))];
  const contactIds = [...new Set(events.map((event) => event.contact_id).filter((id): id is string => typeof id === "string"))];
  const deals = dealIds.length === 0 ? [] : selectAllWhere(db, resourceOf("deals"), sql`id ${in_(dealIds)}`);
  const dealById = new Map(deals.map((deal) => [String(deal.id), deal]));
  const firms = firmIds.length === 0 ? [] : selectAllWhere(db, resourceOf("investment_firms"), sql`id ${in_(firmIds)}`);
  const firmById = new Map(firms.map((firm) => [String(firm.id), firm]));
  // 一场会可以既不带机构也不带投资人。空的清单拼不进 in，所以哪一份不是空的才查哪一份。
  const contactWhere = firmIds.length > 0 && contactIds.length > 0
    ? sql`firm_id ${in_(firmIds)} or id ${in_(contactIds)}`
    : firmIds.length > 0 ? sql`firm_id ${in_(firmIds)}` : contactIds.length > 0 ? sql`id ${in_(contactIds)}` : null;
  const contacts = contactWhere ? selectAllWhere(db, resourceOf("investor_contacts"), contactWhere) : [];
  const contactsByFirm = new Map<string, FaRow[]>();
  const contactById = new Map<string, FaRow>();
  for (const contact of contacts) {
    contactById.set(String(contact.id), contact);
    const key = String(contact.firm_id ?? "");
    const group = contactsByFirm.get(key);
    if (group) group.push(contact);
    else contactsByFirm.set(key, [contact]);
  }
  return events.map((event) => {
    const deal = typeof event.deal_id === "string" ? dealById.get(event.deal_id) ?? null : null;
    const firm = typeof event.firm_id === "string" ? firmById.get(event.firm_id) ?? null : null;
    const contact = typeof event.contact_id === "string" ? contactById.get(event.contact_id) ?? null : null;
    return {
      eventId: String(event.id),
      dealId: String(event.deal_id),
      dealRoomId: String(deal?.room_id ?? ""),
      dealTitle: String(deal?.short_name ?? ""),
      dealNames: names(deal, "short_name", "company_full_name"),
      firmId: firm ? String(firm.id) : null,
      firmNames: names(firm, "org_name", "org_english_name"),
      contactId: contact ? String(contact.id) : null,
      contactNames: names(contact, "name", "english_name"),
      firmContactNames: (contactsByFirm.get(String(event.firm_id ?? "")) ?? []).flatMap((row) => names(row, "name", "english_name")),
      title: meetingTitle(event),
      startTime: new Date(String(event.start_time)),
      endTime: new Date(String(event.end_time)),
    };
  });
}

/** 我方同事的名字。 */
export function colleagueNames(db: FaDb): string[] {
  const profiles = selectAllWhere(db, resourceOf("profiles"), sql`1 = 1`);
  return [...new Set(profiles.flatMap((profile) => [String(profile.chinese_name ?? ""), String(profile.english_name ?? "")]).filter(Boolean))];
}

/** 一个项目乘一家机构的对接记录。 */
export function tracklogOf(db: FaDb, dealId: unknown, firmId: unknown): FaRow | null {
  if (typeof dealId !== "string" || typeof firmId !== "string") return null;
  return selectWhere(db, resourceOf("deal_tracklog"), sql`deal_id = ${dealId} and firm_id = ${firmId}`);
}

/** 这家机构在全部项目里的对接记录。 */
export function tracklogsOfFirm(db: FaDb, firmId: string): FaRow[] {
  return selectAllWhere(db, resourceOf("deal_tracklog"), sql`firm_id = ${firmId}`);
}

export function profilesOf(db: FaDb): FaRow[] {
  return selectAllWhere(db, resourceOf("profiles"), sql`1 = 1`);
}

/** 项目的房间编号。新表里还没有这一行时返回 null。 */
export function roomOfDeal(db: FaDb, dealId: string): string | null {
  const row = db.get(sql`select room_id from fa_projects where id = ${dealId}`) as { room_id: string | null } | undefined;
  return row?.room_id ?? null;
}

/** 项目的房间还在不在：房间在、没删、是项目的房间。 */
export function dealRoomExists(db: GatewayDatabase, roomId: string): boolean {
  return listRoomsByKind(db, "项目").some((room) => room.id === roomId);
}

/** 项目名下的文档，新的在前。 */
export function dealDocuments(db: GatewayDatabase, roomId: string, limit = 10): Array<{ id: string; title: string; origin: string | null }> {
  return roomDocumentsOf(db, roomId).slice(0, limit).map((doc) => ({ id: doc.documentId, title: doc.title, origin: doc.origin }));
}

/** 人的名字，按同事的编号找。本地当前用户没有名字时写“我”；对不上的编号照原样写。 */
export function personNames(db: GatewayDatabase, ids: readonly unknown[]): string {
  const wanted = ids.filter((id): id is string => typeof id === "string" && id !== "N" && id !== "");
  if (wanted.length === 0) return "";
  const profiles = profilesOf(db);
  const me = localActorRowOf(db)?.id;
  return wanted.map((id) => {
    const profile = profiles.find((row) => row.id === id || row.user_id === id);
    if (!profile) return id;
    return String(profile.chinese_name || profile.english_name || (profile.id === me ? "我" : profile.title ?? "") || "我");
  }).join("、");
}
