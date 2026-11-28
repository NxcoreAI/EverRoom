import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { contextRooms, faExtIdMap, faPositions, faProjects, rooms } from "../src/infrastructure/database/schema.js";
import { ContextRoomService } from "../src/modules/context-rooms/service.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { FaDealService } from "../src/modules/fa-workbench/deals.js";
import { FaEngagementService } from "../src/modules/fa-workbench/engagements.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { FA_PRESETS } from "../src/modules/fa-data/options.js";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

/** 2026-11-27 11:00，Asia/Shanghai。 */
const NOW = new Date("2026-11-27T03:00:00Z");
const DAY = 86_400_000;

const localDay = (date: Date): string => {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

function setup(): FaTestDb {
  const test = createFaWorkbenchDb();
  seedRoom(test.db, "proj-old", "星析科技", "项目", { daysAgo: 40 });
  seedRoom(test.db, "proj-new", "新项目", "项目");
  seedRoom(test.db, "inst-lanfeng", "澜峰资本", "机构");
  seedRoom(test.db, "inst-yifeng", "屹峰投资", "机构");
  seedRoom(test.db, "person-wang", "王珉", "人物");
  // 旧模型：一个走到环节十一的项目，两条接触记录，一条任职。
  const deals = new FaDealService(test.db, () => NOW);
  deals.moveToStep(deals.ensureForProject("proj-old").id, 11, new Date(NOW.getTime() - 38 * DAY));
  new FaEngagementService(test.db).upsert({
    projectRoomId: "proj-old", institutionRoomId: "inst-lanfeng", personRoomId: "person-wang",
    step: "二次会议", disposition: "interest", nextAction: "发数据室清单", owed: "数据室清单",
  });
  new FaEngagementService(test.db).upsert({
    projectRoomId: "proj-old", institutionRoomId: "inst-yifeng", disposition: "pass", reasons: ["valuation_high"], status: "out",
  });
  test.db.insert(faPositions).values({ id: "pos-1", personRoomId: "person-wang", institutionRoomId: "inst-lanfeng", title: "合伙人" }).run();
  return test;
}

const count = (test: FaTestDb, table: string): number =>
  (test.db.get(sql`select count(*) as n from ${sql.raw(table)}`) as { n: number }).n;

describe("FA 内容区：把旧模型的数据抄到新表", () => {
  let test: FaTestDb;
  let service: FaDataService;

  beforeAll(() => {
    test = setup();
    service = new FaDataService(test.db, () => NOW);
  });

  afterAll(() => {
    test.cleanup();
  });

  it("第一次抄过去：项目、工作项、机构、投资人、对接记录各建了多少行", () => {
    expect(ensureFaLocalData(test.db, NOW)).toEqual({ projects: 2, progress: 14, firms: 2, contacts: 1, tracklog: 2, rooms: 0 });
  });

  it("项目：一个项目的房间一行；状态和工作项按旧模型的当前环节换算；没有旧交易的新项目停在线索", () => {
    const actor = String((test.db.get(sql`select id from fa_profiles`) as { id: string }).id);
    const old = service.list("deals", { room_id: "proj-old" }).items[0]!;
    expect(old).toMatchObject({ short_name: "星析科技", status: "执行中", team_members: [actor], deal_owner: actor, created_by: actor });

    const fresh = service.list("deals", { room_id: "proj-new" }).items[0]!;
    expect(fresh).toMatchObject({ short_name: "新项目", status: "Leads" });
    // 没有旧交易的项目按环节一算：第一项工作在进行中。
    expect(service.list("deal_progress", { deal_id: String(fresh.id) }).items).toMatchObject([{ phase: "项目获取与登记", started: true }]);
  });

  it("工作项：环节十一。签约前三项和它前面的十二项记已完成，正式路演记进行中并带进入环节的日期，后面的不建行", () => {
    const dealId = String(service.list("deals", { room_id: "proj-old" }).items[0]!.id);
    const rows = service.list("deal_progress", { deal_id: dealId, pageSize: 2000 }).items;
    const byPhase = new Map(rows.map((row) => [String(row.phase), row]));

    expect(rows).toHaveLength(13);
    expect(byPhase.get("正式路演")).toMatchObject({ started: true, started_at: localDay(new Date(NOW.getTime() - 38 * DAY)), ended: false, ended_at: null });
    for (const phase of ["项目获取与登记", "正式启动", "管理层访谈", "财务模型", "投资人预沟通"]) {
      expect(byPhase.get(phase), phase).toMatchObject({ ended: true, started: false });
    }
    // 没建的行：TS、三方尽调、SPA/SHA、投资人打款、PR、交割收款。
    for (const phase of ["TS", "三方尽调", "SPA/SHA", "投资人打款", "PR", "交割收款"]) expect(byPhase.has(phase), phase).toBe(false);
  });

  it("对接记录：旧的接触记录一行对一行。出局的记 Pass，其余记待推荐；态度、原因、下一步、欠对方进扩展表", () => {
    const dealId = String(service.list("deals", { room_id: "proj-old" }).items[0]!.id);
    const rows = service.list("deal_tracklog", { deal_id: dealId }).items;
    expect(rows).toHaveLength(2);

    const active = rows.find((row) => row.next_action === "发数据室清单")!;
    expect(active).toMatchObject({
      follow_status: "待推荐", priority: "中", disposition: "interest", owed: "数据室清单", step: "二次会议", teaser_sent: false,
    });
    const gone = rows.find((row) => row.follow_status === "Pass")!;
    expect(gone).toMatchObject({ disposition: "pass", reasons: ["valuation_high"], next_action: null });
  });

  it("机构跟着机构的房间建，名字取房间的名字；投资人跟着人物房间建，职级和机构取第一条任职", () => {
    const firms = service.list("investment_firms", {}).items;
    expect(firms.map((row) => [row.room_id, row.org_name]).sort()).toEqual([["inst-lanfeng", "澜峰资本"], ["inst-yifeng", "屹峰投资"]]);
    const contact = service.list("investor_contacts", {}).items[0]!;
    expect(contact).toMatchObject({ room_id: "person-wang", name: "王珉", title: "合伙人" });
    expect(contact.firm_id).toBe(firms.find((row) => row.room_id === "inst-lanfeng")!.id);
  });

  it("旧编号到新编号的对照记下来：旧的交易和旧的接触记录各一条", () => {
    const maps = test.db.select().from(faExtIdMap).all() as FaRow[];
    expect(maps.map((row) => row.kind).sort()).toEqual(["deal", "engagement", "engagement"]);
    for (const row of maps) {
      const table = row.kind === "deal" ? "fa_projects" : "fa_deal_tracklog";
      expect(test.db.get(sql`select 1 from ${sql.raw(table)} where id = ${String(row.newId)}`)).toBeDefined();
    }
  });

  it("再抄一遍什么都不变：不重复建行，旧表一列没动", () => {
    const tables = ["fa_profiles", "fa_custom_options", "fa_projects", "fa_deal_progress", "fa_deal_tracklog", "fa_investment_firms", "fa_investor_contacts", "fa_ext_id_map", "fa_deals", "fa_engagements", "fa_positions"];
    const before = Object.fromEntries(tables.map((table) => [table, count(test, table)]));
    expect(ensureFaLocalData(test.db, new Date(NOW.getTime() + 60_000))).toEqual({ projects: 0, progress: 0, firms: 0, contacts: 0, tracklog: 0, rooms: 0 });
    for (const table of tables) expect(count(test, table), table).toBe(before[table]);
  });

  it("新表里已经有同一个项目、同一家机构的对接记录（导入进来的，编号不一样）：不再抄，只把对照记上；补数据不报错", () => {
    const imported = createFaWorkbenchDb();
    try {
      ensureFaLocalData(imported.db, NOW);
      seedRoom(imported.db, "proj-imported", "导进来的项目", "项目", { daysAgo: 40 });
      seedRoom(imported.db, "inst-lanfeng", "澜峰资本", "机构");
      seedRoom(imported.db, "inst-yifeng", "屹峰投资", "机构");
      // 导入留下的：新表里已经有了项目、机构和一条对接记录，编号是线上库的。
      const service = new FaDataService(imported.db, () => NOW);
      const deal = service.create("deals", { id: "11111111-1111-4111-8111-111111111111", room_id: "proj-imported", short_name: "导进来的项目" });
      const lanfeng = service.create("investment_firms", { id: "22222222-2222-4222-8222-222222222222", room_id: "inst-lanfeng", org_name: "澜峰资本" });
      service.create("deal_tracklog", { id: "33333333-3333-4333-8333-333333333333", deal_id: String(deal.id), firm_id: String(lanfeng.id), follow_status: "已推荐" });
      // 导入以后，旧模型里又有了这两家的接触记录。
      const engagements = new FaEngagementService(imported.db);
      engagements.upsert({ projectRoomId: "proj-imported", institutionRoomId: "inst-lanfeng", step: "二次会议", disposition: "interest", nextAction: "发数据室清单" });
      engagements.upsert({ projectRoomId: "proj-imported", institutionRoomId: "inst-yifeng", disposition: "interest" });
      const lanfengEngagement = String((imported.db.get(sql`select id from fa_engagements where institution_room_id = 'inst-lanfeng'`) as { id: string }).id);

      // 一个项目一家机构只有一行：再往新表里抄就撞约束，整笔补数据都会撤回。
      expect(ensureFaLocalData(imported.db, NOW)).toEqual({ projects: 0, progress: 0, firms: 1, contacts: 0, tracklog: 1, rooms: 0 });
      const rows = service.list("deal_tracklog", { deal_id: String(deal.id) }).items;
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.firm_id === lanfeng.id)).toMatchObject({ id: "33333333-3333-4333-8333-333333333333", follow_status: "已推荐", next_action: null });
      const mapped = imported.db.all(sql`select old_id, new_id from fa_ext_id_map where kind = 'engagement' and old_id = ${lanfengEngagement}`) as Array<{ old_id: string; new_id: string }>;
      expect(mapped).toEqual([{ old_id: lanfengEngagement, new_id: "33333333-3333-4333-8333-333333333333" }]);
    } finally {
      imported.cleanup();
    }
  });

  it("空库只建本地当前用户和选项表的预置", () => {
    const empty = createFaWorkbenchDb();
    try {
      expect(ensureFaLocalData(empty.db, NOW)).toEqual({ projects: 0, progress: 0, firms: 0, contacts: 0, tracklog: 0, rooms: 0 });
      expect(count(empty, "fa_profiles")).toBe(1);
      expect(count(empty, "fa_custom_options")).toBe(FA_PRESETS.reduce((sum, [, labels]) => sum + labels.length, 0));
    } finally {
      empty.cleanup();
    }
  });
});

describe("FA 内容区：项目在界面上的房间", () => {
  type Db = FaTestDb["db"];
  /** 照备份导入留下的样子：知识库登记了房间、新表有项目，界面的房间表里没有这一行。 */
  const seedImported = (db: Db, id: string, title: string): void => {
    db.insert(rooms).values({ id, title, kind: "项目", origin: "user", createdAt: NOW, updatedAt: NOW }).run();
    db.insert(faProjects).values({ id: `deal-${id}`, roomId: id, shortName: title }).run();
  };
  /** 界面上新建的项目：两张房间表都有，新表也有项目。 */
  const seedCreated = (db: Db, id: string, title: string): void => {
    seedRoom(db, id, title, "项目");
    db.insert(faProjects).values({ id: `deal-${id}`, roomId: id, shortName: title }).run();
  };
  const uiRoom = (db: Db, id: string) => db.select().from(contextRooms).where(eq(contextRooms.id, id)).get() as Record<string, unknown> | undefined;
  const nothing = { projects: 0, progress: 0, firms: 0, contacts: 0, tracklog: 0 };

  it("只在知识库登记了房间的项目，界面的房间表里补一行；名字跟知识库，类别是项目，是可用状态", () => {
    const test = createFaWorkbenchDb();
    try {
      seedCreated(test.db, "proj-kept", "界面上建的");
      seedImported(test.db, "proj-a", "导进来的甲");
      seedImported(test.db, "proj-b", "导进来的乙");
      expect(ensureFaLocalData(test.db, NOW)).toEqual({ ...nothing, rooms: 2 });
      const expected: Array<[string, string]> = [["proj-a", "导进来的甲"], ["proj-b", "导进来的乙"]];
      for (const [id, title] of expected) {
        expect(uiRoom(test.db, id)).toMatchObject({ title, kind: "项目", lifecycle: "active", deletedAt: null });
        expect(uiRoom(test.db, id)!.data).toMatchObject({ id, title, kind: "项目" });
      }
      // 对话认的是界面这一行：补上以后解析得到，列房间时也在里面。
      const service = new ContextRoomService(test.db);
      expect(service.resolveRoomId("proj-a")).toBe("proj-a");
      expect(service.listReferences().map((room) => room.id)).toEqual(expect.arrayContaining(["proj-kept", "proj-a", "proj-b"]));
    } finally {
      test.cleanup();
    }
  });

  it("再补一遍不变：已有的那一行原样不动，位置接在原来最后一条的后面", () => {
    const test = createFaWorkbenchDb();
    try {
      seedCreated(test.db, "proj-kept", "界面上建的");
      const kept = uiRoom(test.db, "proj-kept");
      seedImported(test.db, "proj-a", "导进来的甲");
      ensureFaLocalData(test.db, NOW);
      const first = uiRoom(test.db, "proj-a");
      expect(first!.position).toBe((kept!.position as number) + 1);
      expect(ensureFaLocalData(test.db, new Date(NOW.getTime() + 60_000))).toEqual({ ...nothing, rooms: 0 });
      expect(count(test, "context_rooms")).toBe(2);
      expect(uiRoom(test.db, "proj-a")).toEqual(first);
      expect(uiRoom(test.db, "proj-kept")).toEqual(kept);
    } finally {
      test.cleanup();
    }
  });

  it("界面上删过的项目不复活；知识库里房间已经没了的项目也不补", () => {
    const test = createFaWorkbenchDb();
    try {
      seedImported(test.db, "proj-a", "导进来的甲");
      seedImported(test.db, "proj-b", "导进来的乙");
      // 甲在界面上删过：那一行还在，只是标了删除。
      test.db.insert(contextRooms).values({
        id: "proj-a", title: "导进来的甲", kind: "项目", data: {}, lifecycle: "active", deletedAt: NOW, createdAt: NOW, updatedAt: NOW,
      }).run();
      // 乙的知识库房间没了。
      test.db.update(rooms).set({ deletedAt: NOW }).where(eq(rooms.id, "proj-b")).run();
      expect(ensureFaLocalData(test.db, NOW)).toEqual({ ...nothing, rooms: 0 });
      expect(uiRoom(test.db, "proj-a")).toMatchObject({ deletedAt: NOW });
      expect(uiRoom(test.db, "proj-b")).toBeUndefined();
    } finally {
      test.cleanup();
    }
  });

  it("界面上新建项目以后的那一次同步只看刚登记的那个房间；下次启动再把别的补上", () => {
    const test = createFaWorkbenchDb();
    try {
      seedImported(test.db, "proj-a", "还没补的旧项目");
      seedRoom(test.db, "proj-new", "刚新建的", "项目");
      expect(ensureFaLocalData(test.db, NOW, ["proj-new"])).toEqual({ projects: 1, progress: 1, firms: 0, contacts: 0, tracklog: 0, rooms: 0 });
      expect(uiRoom(test.db, "proj-a")).toBeUndefined();
      expect(ensureFaLocalData(test.db, NOW)).toEqual({ ...nothing, rooms: 1 });
      expect(uiRoom(test.db, "proj-a")).toMatchObject({ title: "还没补的旧项目", kind: "项目" });
    } finally {
      test.cleanup();
    }
  });
});
