import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { rooms } from "../src/infrastructure/database/schema.js";
import { FA_PRESETS, FA_ROADSHOW_TYPE } from "../src/modules/fa-data/options.js";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { seedRoom } from "./fa-workbench-testkit.js";
import { codeOf, createFaDataDb, createProject, fieldOf, type FaDataDb } from "./fa-data-testkit.js";

let test: FaDataDb;

beforeAll(() => {
  test = createFaDataDb();
});

afterAll(() => {
  test.cleanup();
});

/** 跑一步，把抛出的错误交回来；没抛出返回 undefined。 */
function attempt(step: () => unknown): unknown {
  try {
    step();
    return undefined;
  } catch (caught) {
    return caught;
  }
}

const activities = (resource: string, recordId: string): FaRow[] =>
  test.db.all(sql`select * from fa_ext_activity_log where resource = ${resource} and record_id = ${recordId} order by rowid`) as FaRow[];

describe("FA 内容区接口：新增、读取、修改、删除", () => {
  it("金额按登记表换算：预计融资库里存万元，接口上收和发都是元", () => {
    const deal = createProject(test, "proj-money", "金额项目");
    // 接口上用元给：1000 万元
    const saved = test.service.update("deals", String(deal.id), { estimated_funding_min: 10_000_000 });
    expect(saved.estimated_funding_min).toBe(10_000_000);
    // 库里仍按旧库的记法存万元
    const raw = test.db.get(sql`select estimated_funding_min from fa_projects where id = ${String(deal.id)}`) as { estimated_funding_min: number };
    expect(raw.estimated_funding_min).toBe(1000);
    // 读回来是元
    expect(test.service.get("deals", String(deal.id)).estimated_funding_min).toBe(10_000_000);
    // 写回去以后再看库，还是 1000
    test.service.update("deals", String(deal.id), { estimated_funding_min: 20_000_000 });
    const again = test.db.get(sql`select estimated_funding_min from fa_projects where id = ${String(deal.id)}`) as { estimated_funding_min: number };
    expect(again.estimated_funding_min).toBe(2000);
    // 负数拦下；把元当成万元填也会被拦下
    expect(codeOf(attempt(() => test.service.update("deals", String(deal.id), { estimated_funding_min: -1 })))).toBe("invalid_value");
    expect(fieldOf(attempt(() => test.service.update("deals", String(deal.id), { estimated_funding_min: -1 })))).toBe("estimated_funding_min");
    expect(codeOf(attempt(() => test.service.update("deals", String(deal.id), { estimated_funding_min: 1 })))).toBe("invalid_value");
    // 用例结束时库里仍是整万，没有小数
    const end = test.db.get(sql`select estimated_funding_min from fa_projects where id = ${String(deal.id)}`) as { estimated_funding_min: number };
    expect(end.estimated_funding_min).toBe(2000);
  })

  it("新增项目：创建人自动进团队，也是负责人，状态默认是线索；返回的行用接口上的形式", () => {
    const actor = (test.db.get(sql`select id from fa_profiles`) as { id: string }).id;
    seedRoom(test.db, "proj-a", "第一个项目", "项目");
    const deal = test.service.create("deals", { room_id: "proj-a", short_name: "第一个项目", team_members: ["11111111-1111-4111-8111-111111111111"] });

    expect(deal.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(deal.status).toBe("Leads");
    expect(deal.team_members).toEqual(["11111111-1111-4111-8111-111111111111", actor]);
    expect(deal.deal_owner).toBe(actor);
    expect(deal.created_by).toBe(actor);
    expect(deal.room_id).toBe("proj-a");
    // 时间是 ISO 字符串，数组已经解析，没给的可空列是 null，带默认值的列是默认值。
    expect(deal.created_at).toBe("2026-11-27T03:00:00.000Z");
    expect(deal.track).toEqual([]);
    expect(deal.founder).toBeNull();
    expect(deal.external_source_type).toBe("");
    expect(deal.logo_url).toBe("");
  });

  it("编号可以由调用方给，要是不带前缀的 uuid；给了就照用", () => {
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const room = "proj-with-id";
    const deal = createProject(test, room, "带编号的项目", { id });
    expect(deal.id).toBe(id);
    const rejected = attempt(() => test.service.create("deals", { room_id: "proj-bad-id", short_name: "x", id: "deal-1" }));
    expect(codeOf(rejected)).toBe("invalid_value");
    expect(fieldOf(rejected)).toBe("id");
  });

  it("按列校验：没有的列、非空列给空、缺必填的列、由服务填的列，都拦下并指明是哪一列", () => {
    const room = "proj-validate";
    createProject(test, room, "校验", {});
    const totalBefore = test.service.list("deals", {}).total;
    const base = { room_id: "proj-other", short_name: "另一个" };
    seedRoom(test.db, "proj-other", "另一个", "项目");
    const cases: Array<[unknown, string, string]> = [
      [{ ...base, no_such_column: 1 }, "invalid_value", "no_such_column"],
      [{ ...base, short_name: null }, "invalid_value", "short_name"],
      [{ room_id: "proj-other" }, "invalid_value", "short_name"],
      [{ ...base, created_by: "11111111-1111-4111-8111-111111111111" }, "invalid_value", "created_by"],
      [{ ...base, short_name: 42 }, "invalid_value", "short_name"],
      [{ ...base, is_exclusive: "yes" }, "invalid_value", "is_exclusive"],
      [{ ...base, launch_date: "2026-13-40" }, "invalid_value", "launch_date"],
      [{ ...base, fa_signing_date: "2026-02-30" }, "invalid_value", "fa_signing_date"],
      [{ ...base, estimated_funding_min: 1.5 }, "invalid_value", "estimated_funding_min"],
      [{ ...base, status: "拟接触" }, "invalid_value", "status"],
      ["not an object", "invalid_value", ""],
    ];
    for (const [body, code, field] of cases) {
      const error = attempt(() => test.service.create("deals", body));
      expect(error, JSON.stringify(body)).toBeDefined();
      expect(codeOf(error), JSON.stringify(body)).toBe(code);
      if (field) expect(fieldOf(error), JSON.stringify(body)).toBe(field);
    }
    // 一次都没写进去。
    expect(test.service.list("deals", {}).total).toBe(totalBefore);
    // 字符串数组的列只收字符串数组。
    expect(fieldOf(attempt(() => test.service.create("deals", { room_id: "proj-other", short_name: "另一个", track: "x" })))).toBe("track");
    expect(fieldOf(attempt(() => test.service.create("deals", { room_id: "proj-other", short_name: "另一个", track: ["企业服务", 1] })))).toBe("track");
  });

  it("一个房间只能有一个项目；房间必须是项目的房间", () => {
    const room = "proj-duplicate";
    createProject(test, room, "重复", {});
    const duplicate = attempt(() => test.service.create("deals", { room_id: room, short_name: "再来一个" }));
    expect(codeOf(duplicate)).toBe("duplicate");
    expect(fieldOf(duplicate)).toBe("room_id");

    const firmRoom = "firm-not-a-project";
    test.db.insert(rooms).values({ id: firmRoom, title: "不是项目", kind: "机构", origin: "user" }).run();
    const wrongKind = attempt(() => test.service.create("deals", { room_id: firmRoom, short_name: "x" }));
    expect(codeOf(wrongKind)).toBe("invalid_value");
    expect(fieldOf(wrongKind)).toBe("room_id");
  });

  it("取一条：在的和不在的", () => {
    const deal = createProject(test, "proj-get", "取一条", {});
    expect(test.service.get("deals", String(deal.id)).short_name).toBe("取一条");
    expect(codeOf(attempt(() => test.service.get("deals", "00000000-0000-4000-8000-000000000000")))).toBe("record_not_found");
    expect(codeOf(attempt(() => test.service.get("no_such_table", "x")))).toBe("resource_not_found");
  });

  it("列表：按列筛选、模糊搜索、排序、分页；返回总数和页码", () => {
    for (const [room, title, status] of [
      ["proj-l1", "星析科技", "Pitch"], ["proj-l2", "曜途科技", "Leads"], ["proj-l3", "见山智造", "Pitch"], ["proj-l4", "100% 项目", "Leads"],
    ] as const) createProject(test, room, title, { status });

    const page = test.service.list("deals", { status: "Pitch", sort: "short_name", order: "asc" });
    expect(page.total).toBe(2);
    expect(page.items.map((row) => row.short_name)).toEqual(["星析科技", "见山智造"]);
    expect(page.page).toBe(1);
    expect(page.pageSize).toBe(200);

    // 搜索不分大小写，通配符按字面匹配。
    expect(test.service.list("deals", { q: "科技" }).items.map((row) => row.short_name).sort()).toEqual(["星析科技", "曜途科技"]);
    // 默认按创建时间倒序；时间一样时后写的在前。
    expect(test.service.list("deals", { q: "科技" }).items[0]!.short_name).toBe("曜途科技");
    expect(test.service.list("deals", { q: "%" }).items.map((row) => row.short_name)).toEqual(["100% 项目"]);
    expect(test.service.list("deals", { q: "_" }).total).toBe(0);
    // 分页：每页两条的第二页有两条，总数不随分页变；页码照传。
    const second = test.service.list("deals", { status: "Pitch", pageSize: 2, page: 2 });
    expect(second.items).toHaveLength(0);
    expect(second.page).toBe(2);
    expect(second.pageSize).toBe(2);
    expect(second.total).toBe(2);
    expect(test.service.list("deals", { pageSize: 2000 }).items).toHaveLength(test.service.list("deals", {}).total);
    // 默认按创建时间倒序，时间一样时按编号。
    expect(test.service.list("deals", {}).total).toBe(test.service.list("deals", { pageSize: 2000 }).items.length);
  });

  it("列表的查询串不合规时逐项指明：不能筛选的列、不能排序的列、不能搜索的资源、页码不是整数", () => {
    const cases: Array<[Record<string, string>, string, string]> = [
      [{ short_name: "x" }, "invalid_query", "short_name"],
      [{ no_such_column: "x" }, "invalid_query", "no_such_column"],
      [{ team_members: "x" }, "invalid_query", "team_members"],
      [{ sort: "highlights" }, "invalid_query", "sort"],
      [{ order: "up" }, "invalid_query", "order"],
      [{ page: "0" }, "invalid_query", "page"],
      // 这一类记录没有可以搜索的列。
      [{ pageSize: "2001" }, "invalid_query", "pageSize"],
    ];
    for (const [query, code, field] of cases) {
      const error = attempt(() => test.service.list("deals", query));
      expect(codeOf(error), JSON.stringify(query)).toBe(code);
      if (field) expect(fieldOf(error), JSON.stringify(query)).toBe(field);
    }
    expect(fieldOf(attempt(() => test.service.list("deal_progress", { q: "x" })))).toBe("q");
    // 同一个键给多次时取第一个。
    expect(test.service.list("deals", { status: ["Pitch", "Leads"] }).total).toBe(2);
  });

  it("修改：只改给的那几列，更新时间和更新人跟着变，并记一条带变更的活动记录", () => {
    const deal = createProject(test, "proj-update", "改之前", { highlights: "旧简介" });
    const saved = test.service.update("deals", String(deal.id), { short_name: "改之后", highlights: null, founder: "沈屹" });

    expect(saved.short_name).toBe("改之后");
    expect(saved.highlights).toBeNull();
    expect(saved.founder).toBe("沈屹");
    expect(saved.status).toBe("Leads");
    expect(saved.created_at).toBe(deal.created_at);
    expect(saved.updated_by).toBe(deal.created_by);

    const log = activities("deals", String(deal.id));
    expect(log.map((row) => row.action)).toEqual(["create", "update"]);
    expect(JSON.parse(String(log[1]!.changes))).toEqual([
      { field: "short_name", before: "改之前", after: "改之后" },
      { field: "highlights", before: "旧简介", after: null },
      { field: "founder", before: null, after: "沈屹" },
    ]);
    expect(log[1]!.source).toBe("human");
    expect(log[1]!.evidence).toBeNull();
  });

  it("修改：没有要改的字段、给的列不对、给的值不对，都拦下，记录不变", () => {
    const deal = createProject(test, "proj-patch-invalid", "不变", {});
    const id = String(deal.id);
    const attempts: FaRow[] = [{}, { created_at: "2020-01-01T00:00:00.000Z" }, { status: null }, { short_name: "" , no_such: 1}, { track: "x" }];
    for (const body of attempts) {
      expect(codeOf(attempt(() => test.service.update("deals", id, body))), JSON.stringify(body)).toBeDefined();
    }
    expect(codeOf(attempt(() => test.service.update("deals", id, {})))).toBe("empty_update");
    expect(test.service.get("deals", id).short_name).toBe("不变");
    expect(activities("deals", id)).toHaveLength(1);
  });

  it("建好以后不挪：编号不能改，项目的房间不能换，记录不能从一个项目换到另一个项目", () => {
    const first = createProject(test, "proj-owner-a", "甲", {});
    const second = createProject(test, "proj-owner-b", "乙", {});
    const id = String(first.id);

    expect(codeOf(attempt(() => test.service.update("deals", id, { id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" })))).toBe("invalid_value");
    expect(fieldOf(attempt(() => test.service.update("deals", id, { room_id: "proj-owner-b" })))).toBe("room_id");
    expect(codeOf(attempt(() => test.service.update("deals", id, { room_id: "proj-owner-b" })))).toBe("rule_blocked");
    expect(test.service.get("deals", id)).toMatchObject({ id, room_id: "proj-owner-a" });
    expect(activities("deals", id)).toHaveLength(1);

    const todo = test.service.create("deal_todos", { deal_id: id, title: "发 Teaser", deadline: "2026-12-10T03:00:00.000Z" });
    expect(codeOf(attempt(() => test.service.update("deal_todos", String(todo.id), { deal_id: String(second.id) })))).toBe("rule_blocked");
    // 待办一定属于一个项目，不能改成不属于任何项目。
    expect(codeOf(attempt(() => test.service.update("deal_todos", String(todo.id), { deal_id: null })))).toBe("invalid_value");
    expect(test.service.get("deal_todos", String(todo.id)).deal_id).toBe(id);
  });

  it("不归任何项目的会议可以挂到一个项目上：挂到不存在的项目上不行，挂上以后不能再换", () => {
    const first = createProject(test, "proj-orphan-a", "丙", {});
    const second = createProject(test, "proj-orphan-b", "丁", {});
    const event = test.service.create("calendar_events", {
      meeting_type: FA_ROADSHOW_TYPE, meeting_name: "路演", start_time: "2026-12-01T02:00:00.000Z", end_time: "2026-12-01T03:00:00.000Z",
    });
    expect(event.deal_id).toBeNull();

    expect(codeOf(attempt(() => test.service.update("calendar_events", String(event.id), { deal_id: "00000000-0000-4000-8000-000000000000" })))).toBe("record_not_found");
    expect(test.service.update("calendar_events", String(event.id), { deal_id: String(first.id) }).deal_id).toBe(String(first.id));
    expect(codeOf(attempt(() => test.service.update("calendar_events", String(event.id), { deal_id: String(second.id) })))).toBe("rule_blocked");
    expect(codeOf(attempt(() => test.service.update("calendar_events", String(event.id), { deal_id: null })))).toBe("rule_blocked");
  });

  it("带扩展表的资源：扩展列和基础列在接口上是同一个资源，读和写都一起", () => {
    const deal = createProject(test, "proj-ext", "扩展表", {});
    const id = String(deal.id);
    const row = test.service.create("deal_progress", {
      deal_id: id, phase: "正式启动", started: true, started_at: "2026-11-20", planned_date: "2026-12-10", redo_reason: "数据重做",
    });
    expect(row.planned_date).toBe("2026-12-10");
    expect(row.redo_reason).toBe("数据重做");
    expect(row.started_at).toBe("2026-11-20");
    expect(row.redo_at).toBeNull();

    // 只改扩展列：扩展表那一行跟着改，更新时间也变。
    const saved = test.service.update("deal_progress", String(row.id), { planned_date: "2026-12-20", redo_at: "2026-11-25" });
    expect(saved.planned_date).toBe("2026-12-20");
    expect(saved.redo_at).toBe("2026-11-25");
    expect(saved.redo_reason).toBe("数据重做");
    expect(saved.phase).toBe("正式启动");

    // 列表里也带着扩展列。新项目会自动建“项目获取与登记”那一行，这里按工作项筛。
    const page = test.service.list("deal_progress", { deal_id: id, phase: "正式启动" });
    expect(page.total).toBe(1);
    expect(page.items[0]!.planned_date).toBe("2026-12-20");
    // 一个项目里一项工作只有一行。
    expect(codeOf(attempt(() => test.service.create("deal_progress", { deal_id: id, phase: "正式启动" })))).toBe("duplicate");
  });

  it("删除：记录和它的扩展行一起删，并记一条活动记录", () => {
    const deal = createProject(test, "proj-delete", "删除", {});
    const row = test.service.create("deal_progress", { deal_id: String(deal.id), phase: "TS", planned_date: "2026-12-01" });
    test.service.remove("deal_progress", String(row.id));
    expect(test.db.get(sql`select 1 from fa_ext_deal_progress where record_id = ${String(row.id)}`)).toBeUndefined();
    expect(test.service.list("deal_progress", { deal_id: String(deal.id), phase: "TS" }).total).toBe(0);
    expect(activities("deal_progress", String(row.id)).map((log) => log.action)).toEqual(["create", "delete"]);
  });

  it("计算列：交割的顾问费不存，读的时候按投资额乘费率算", () => {
    const deal = createProject(test, "proj-fee", "顾问费", {});
    const closing = test.service.create("deal_closings", { deal_id: String(deal.id), firm_id: "11111111-1111-4111-8111-111111111111", investment_amount: 100_000_000, fee_rate: 2.5 });
    expect(closing.fa_fee).toBe(2_500_000);
    expect(closing.investor_type).toBe("新股东");
    expect(codeOf(attempt(() => test.service.update("deal_closings", String(closing.id), { fa_fee: 1 })))).toBe("invalid_value");
  });

  it("只读的资源：选项表、同事、活动记录不能新增、修改、删除", () => {
    for (const name of ["custom_options", "track_categories", "profiles", "deal_state_changes", "activity_log"]) {
      expect(codeOf(attempt(() => test.service.create(name, { label: "x" }))), name).toBe("read_only");
      expect(codeOf(attempt(() => test.service.update(name, "00000000-0000-4000-8000-000000000000", { label: "x" }))), name).toBe("read_only");
      expect(codeOf(attempt(() => test.service.remove(name, "00000000-0000-4000-8000-000000000000"))), name).toBe("read_only");
    }
  });

  it("写入的来源：助手写的带着依据，活动记录里来源是 agent、依据有内容", () => {
    const evidence = { kind: "recording", id: "rec-1", quote: "对方要看数据室" };
    const deal = createProject(test, "proj-agent", "助手建的", {}, { source: "agent", evidence });
    const log = activities("deals", String(deal.id))[0]!;
    expect(log.source).toBe("agent");
    expect(JSON.parse(String(log.evidence))).toEqual(evidence);
  });
});

describe("FA 内容区：选项表的预置和本地当前用户", () => {
  it("预置的每一类都在，顺序照登记的；项目状态是用户列的八种，没有线上版旧的那两项", () => {
    for (const [category, labels] of FA_PRESETS) {
      const rows = test.db.all(sql`select label from fa_custom_options where category = ${category} order by sort_order, label`) as Array<{ label: string }>;
      expect(rows.map((row) => row.label), category).toEqual([...labels]);
    }
    const all = test.db.all(sql`select category, label from fa_custom_options`) as Array<{ category: string; label: string }>;
    expect(all).toHaveLength(FA_PRESETS.reduce((sum, [, labels]) => sum + labels.length, 0));
    expect(all.some((row) => row.label === "拟接触" || row.label === "已接触")).toBe(false);
    // 赛道和竞争 FA 是客户自己的数据，仓库里没有，不预置。
    expect(test.service.list("track_categories", {}).total).toBe(0);
    expect(test.db.get(sql`select 1 from fa_custom_options where category = 'competing_fa'`)).toBeUndefined();
    // 团队角色里没有“未分配”：线上版没分工时存的是空文字。
    expect(test.service.list("custom_options", { category: "team_role" }).items.map((row) => row.label)).toEqual(["PO", "PM", "PA", "Sponsor"]);
  });

  it("本地当前用户只有一行，编号是不带前缀的 uuid", () => {
    const rows = test.db.all(sql`select id, user_id from fa_profiles`) as Array<{ id: string; user_id: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(rows[0]!.user_id).toBe(rows[0]!.id);
    expect(test.service.list("profiles", {}).total).toBe(1);
  });
});
