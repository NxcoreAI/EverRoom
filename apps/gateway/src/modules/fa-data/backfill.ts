/**
 * 把网关里原有的数据抄到新表，并建好本地当前用户和选项表的预置。启动时和新建项目时跑；
 * 每一步都先看有没有，重复执行不会有变化。旧表一列不动，旧界面照常能读。
 * 旧编号到新编号的对照记在 fa_ext_id_map：旧的待确认项确认以后，写回要按它找新的对接记录。
 *
 * 抄的规则（方案第 6 节，对照表由架构会话起草）：
 * - 项目：每个项目的房间一行。状态和工作项按旧模型的当前环节换算，见 work-items.ts。
 * - 对接记录：旧的接触记录一行对一行。标了出局的跟进状态记 Pass，其余记“待推荐”；态度、原因、下一步进扩展表。
 *   导入备份时照着对接记录在旧模型里建的接触记录，新表里已经有了同编号的那一行：不再抄，只把对照记上。
 * - 界面上的房间：项目在界面的房间表里也有一行。备份导进来的项目只在知识库登记了房间，缺的这里补上。
 * - 机构：每个机构的房间一行。投资人：每个人物房间一行，职级和所属机构取第一条任职。
 * 这张对照表只用于本机的旧数据。线上版的旧数据自带三个勾和日期，同步过来时照抄，不用推。
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faDeals, faEngagements, faPositions, rooms } from "../../infrastructure/database/schema.js";
import { ensureLocalActor } from "./actor.js";
import { ensureFaPresets } from "./options.js";
import { emptyProjectRoom } from "./project-room.js";
import { resourceOf } from "./resources.js";
import { insertRow, type FaDb } from "./rows.js";
import { progressOfStep, statusOfStep } from "./work-items.js";

/** 这次新建了多少行。重复执行时都是 0。 */
export interface FaBackfillSummary {
  projects: number;
  progress: number;
  firms: number;
  contacts: number;
  tracklog: number;
  rooms: number;
}

function localDay(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function mappedId(db: FaDb, kind: string, oldId: string): string | null {
  const row = db.get(sql`select new_id from fa_ext_id_map where kind = ${kind} and old_id = ${oldId}`) as { new_id: string } | undefined;
  return row?.new_id ?? null;
}

function mapId(db: FaDb, kind: string, oldId: string, newId: string): void {
  db.run(sql`insert into fa_ext_id_map (id, kind, old_id, new_id) values (${crypto.randomUUID()}, ${kind}, ${oldId}, ${newId})`);
}

export function ensureFaLocalData(db: GatewayDatabase, now: Date = new Date(), roomsToSync: readonly string[] = []): FaBackfillSummary {
  return db.transaction((tx): FaBackfillSummary => {
    const runner = tx as unknown as FaDb;
    const actorId = ensureLocalActor(runner, now);
    ensureFaPresets(runner, now);
    const at = now.toISOString();
    const stamps = { created_by: actorId, updated_by: actorId, created_at: at, updated_at: at };
    const summary: FaBackfillSummary = { projects: 0, progress: 0, firms: 0, contacts: 0, tracklog: 0, rooms: 0 };

    const projectOfRoom = (roomId: string): string | null => (runner.get(sql`select id from fa_projects where room_id = ${roomId}`) as { id: string } | undefined)?.id ?? null;
    const firmOfRoom = (roomId: string): string | null => {
      const existing = runner.get(sql`select id from fa_investment_firms where room_id = ${roomId}`) as { id: string } | undefined;
      if (existing) return existing.id;
      const room = runner.get(sql`select title from rooms where id = ${roomId} and deleted_at is null`) as { title: string } | undefined;
      if (!room) return null;
      const id = crypto.randomUUID();
      insertRow(runner, resourceOf("investment_firms"), { id, room_id: roomId, org_name: room.title, ...stamps });
      summary.firms += 1;
      return id;
    };

    // 项目和工作项。平时抄库里的全部项目；新建项目时只抄刚登记的那几个房间（同名的是原地改名，不新建）。
    const projectRooms = tx
      .select({ id: rooms.id, title: rooms.title, summary: rooms.summary, createdAt: rooms.createdAt })
      .from(rooms)
      .where(roomsToSync.length
        ? and(eq(rooms.kind, "项目"), isNull(rooms.deletedAt), inArray(rooms.id, [...roomsToSync]))
        : and(eq(rooms.kind, "项目"), isNull(rooms.deletedAt)))
      .all();
    for (const room of projectRooms) {
      if (projectOfRoom(room.id)) continue;
      const old = tx.select().from(faDeals).where(and(eq(faDeals.projectRoomId, room.id), eq(faDeals.status, "active"))).get();
      const step = old?.currentStep ?? 1;
      const id = crypto.randomUUID();
      insertRow(runner, resourceOf("deals"), {
        id,
        room_id: room.id,
        short_name: room.title,
        highlights: room.summary,
        status: statusOfStep(step),
        funding_round: old?.round ?? null,
        created_by: actorId,
        updated_by: actorId,
        deal_owner: actorId,
        team_members: [actorId],
        created_at: room.createdAt.toISOString(),
        updated_at: at,
      });
      if (old) mapId(runner, "deal", old.id, id);
      const entered = old?.stepHistory.find((entry) => entry.step === step)?.enteredAt ?? old?.stepEnteredAt.getTime();
      const startedAt = localDay(entered ? new Date(entered) : now);
      for (const item of progressOfStep(step)) {
        insertRow(runner, resourceOf("deal_progress"), {
          id: crypto.randomUUID(),
          deal_id: id,
          phase: item.phase,
          started: item.state === "in_progress",
          started_at: item.state === "in_progress" ? startedAt : null,
          ended: item.state === "done",
          created_by: actorId,
          updated_by: actorId,
          created_at: at,
          updated_at: at,
        });
        summary.progress += 1;
      }
      summary.projects += 1;
    }

    // 机构（上面按需建过）和投资人
    const personNames = new Map(
      tx.select({ id: rooms.id, title: rooms.title }).from(rooms).where(and(eq(rooms.kind, "人物"), isNull(rooms.deletedAt))).all().map((row) => [row.id, row.title]),
    );
    for (const position of tx.select().from(faPositions).all()) {
      const name = personNames.get(position.personRoomId);
      if (!name || runner.get(sql`select 1 from fa_investor_contacts where room_id = ${position.personRoomId}`)) continue;
      insertRow(runner, resourceOf("investor_contacts"), {
        id: crypto.randomUUID(),
        room_id: position.personRoomId,
        firm_id: firmOfRoom(position.institutionRoomId),
        name,
        title: position.title ?? "",
        ...stamps,
      });
      summary.contacts += 1;
    }

    // 对接记录
    for (const engagement of tx.select().from(faEngagements).all()) {
      if (mappedId(runner, "engagement", engagement.id)) continue;
      const dealId = projectOfRoom(engagement.projectRoomId);
      const firmId = firmOfRoom(engagement.institutionRoomId);
      if (!dealId || !firmId) continue;
      // 新表里已经有这个项目、这家机构的对接记录（导入进来的，旧模型那一行多半和它同编号）：一个项目一家机构只有一行，不再抄，只把对照记上。
      const existing = runner.get(
        sql`select id from fa_deal_tracklog where id = ${engagement.id} or (deal_id = ${dealId} and firm_id = ${firmId})`,
      ) as { id: string } | undefined;
      if (existing) {
        mapId(runner, "engagement", engagement.id, existing.id);
        continue;
      }
      const id = crypto.randomUUID();
      insertRow(runner, resourceOf("deal_tracklog"), {
        id,
        deal_id: dealId,
        firm_id: firmId,
        priority: "中",
        follow_status: engagement.status === "out" ? "Pass" : "待推荐",
        created_by: actorId,
        updated_by: actorId,
        created_at: engagement.createdAt.toISOString(),
        updated_at: at,
        disposition: engagement.disposition === "none" ? null : engagement.disposition,
        reasons: engagement.reasons ?? [],
        step: engagement.step,
        next_action: engagement.nextAction,
        next_due_at: engagement.nextDueAt?.toISOString() ?? null,
        owed: engagement.owed,
        reopen_condition: engagement.reopenCondition,
        note: engagement.note,
        last_contact_at: engagement.lastContactAt ? localDay(engagement.lastContactAt) : null,
      });
      mapId(runner, "engagement", engagement.id, id);
      summary.tracklog += 1;
    }

    // 界面上的房间。对话和助手写文档认的是界面房间表里的那一行，缺着的时候在项目里发一句话会被拒。
    // 界面上删过的项目（那一行还在、只是标了删除）不在这里复活。
    const only = roomsToSync.length
      ? sql` and r.id in (${sql.join(roomsToSync.map((id) => sql`${id}`), sql`, `)})`
      : sql``;
    const withoutUiRoom = runner.all(sql`
      select r.id, r.title from fa_projects p join rooms r on r.id = p.room_id
      where r.deleted_at is null and not exists (select 1 from context_rooms c where c.id = r.id)${only}
      order by r.created_at, r.id`) as Array<{ id: string; title: string }>;
    if (withoutUiRoom.length > 0) {
      const top = (runner.get(sql`select max(position) as top from context_rooms`) as { top: number | null }).top;
      withoutUiRoom.forEach((room, index) => {
        const data = JSON.stringify(emptyProjectRoom(room.id, room.title, now).data);
        runner.run(sql`insert into context_rooms (id, title, kind, data, created_at, updated_at, position)
          values (${room.id}, ${room.title}, ${"项目"}, ${data}, ${now.getTime()}, ${now.getTime()}, ${(top ?? -1) + 1 + index})`);
      });
    }
    summary.rooms = withoutUiRoom.length;
    return summary;
  });
}
