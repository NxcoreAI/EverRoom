import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { actorOf } from "../src/modules/fa-data/actor.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { faDataRoutes } from "../src/modules/fa-data/routes.js";
import { createFaWorkbenchDb, seedRoom } from "./fa-workbench-testkit.js";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";

let test: FaDataDb;
const build = () => Fastify().withTypeProvider<TypeBoxTypeProvider>();
let app: ReturnType<typeof build>;

beforeAll(async () => {
  test = createFaDataDb();
  app = build();
  await app.register(faDataRoutes(test.db, { now: () => new Date("2026-11-27T03:00:00Z") }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  test.cleanup();
});

const body = (response: { json: () => unknown }): Record<string, unknown> => response.json() as Record<string, unknown>;
const data = (response: { json: () => unknown }): Record<string, unknown> => body(response).data as Record<string, unknown>;

describe("FA 内容区接口：/v1/fa/<资源名>", () => {
  it("新增、取一条、列表、修改、删除：外面包一层 data，和 SaaS 的通用接口同形", async () => {
    seedRoom(test.db, "proj-http", "星析科技", "项目");
    const created = await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "proj-http", short_name: "星析科技", highlights: "一句话简介" } });
    expect(created.statusCode).toBe(201);
    expect(data(created)).toMatchObject({ short_name: "星析科技", highlights: "一句话简介", status: "Leads" });
    const id = String(data(created).id);

    const one = await app.inject({ method: "GET", url: `/v1/fa/deals/${id}` });
    expect(one.statusCode).toBe(200);
    expect(data(one)).toMatchObject({ id, short_name: "星析科技" });

    const list = await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=proj-http&q=星析&page=1&pageSize=50" });
    expect(list.statusCode).toBe(200);
    expect(body(list).data).toMatchObject({ total: 1, page: 1, pageSize: 50 });
    expect((body(list).data as { items: unknown[] }).items).toHaveLength(1);

    const patched = await app.inject({ method: "PATCH", url: `/v1/fa/deals/${id}`, payload: { founder: "沈屹" } });
    expect(patched.statusCode).toBe(200);
    expect(data(patched)).toMatchObject({ founder: "沈屹", highlights: "一句话简介" });

    const removed = await app.inject({ method: "DELETE", url: `/v1/fa/deals/${id}` });
    expect(removed.statusCode).toBe(200);
    expect(body(removed)).toEqual({ data: { id } });
    expect((await app.inject({ method: "GET", url: `/v1/fa/deals/${id}` })).statusCode).toBe(404);
  });

  it("错误带着代码、说明和出错的列：没有的资源 404，找不到的记录 404，不是成员的 403，只读的 405，重复的 409，值不对的和查询不对的 422", async () => {
    const missingResource = await app.inject({ method: "GET", url: "/v1/fa/no_such_table" });
    expect(missingResource.statusCode).toBe(404);
    expect(body(missingResource)).toEqual({ error: "resource_not_found", message: expect.any(String), field: null });

    const missingRecord = await app.inject({ method: "GET", url: "/v1/fa/deals/00000000-0000-4000-8000-000000000000" });
    expect(missingRecord.statusCode).toBe(404);
    expect(body(missingRecord)).toMatchObject({ error: "record_not_found" });

    // 不是这个项目的成员：项目明明在名单里，要照实说“权限不足”，不能报“不存在”。
    const foreign = createProject(test, "proj-http-private", "别人的项目");
    const privateId = String(foreign.id);
    test.db.run(sql`update fa_projects set team_members = ${JSON.stringify(["11111111-1111-4111-8111-111111111111"])}, deal_owner = ${"11111111-1111-4111-8111-111111111111"}, created_by = ${"11111111-1111-4111-8111-111111111111"} where id = ${privateId}`);
    const denied = await app.inject({ method: "PATCH", url: `/v1/fa/deals/${privateId}`, payload: { highlights: "改一下" } });
    expect(denied.statusCode).toBe(403);
    expect(body(denied)).toEqual({ error: "forbidden", message: "权限不足", field: null });
    expect(data(await app.inject({ method: "GET", url: `/v1/fa/deals/${privateId}` })).highlights).not.toBe("改一下");

    const readOnly = await app.inject({ method: "POST", url: "/v1/fa/custom_options", payload: { category: "x", label: "y" } });
    expect(readOnly.statusCode).toBe(405);
    expect(body(readOnly)).toMatchObject({ error: "read_only" });

    const deal = createProject(test, "proj-http-dup", "重复");
    const duplicate = await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "proj-http-dup", short_name: "再来一个" } });
    expect(duplicate.statusCode).toBe(409);
    expect(body(duplicate)).toEqual({ error: "duplicate", message: expect.any(String), field: "room_id" });

    const invalid = await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "proj-http-3", short_name: null } });
    expect(invalid.statusCode).toBe(422);
    expect(body(invalid)).toEqual({ error: "invalid_value", message: "不能为空", field: "short_name" });

    // 不接不再要求先选原因：换成一条仍然会被拦下的转换（线索不能直接改成执行中）
    const blocked = await app.inject({ method: "PATCH", url: `/v1/fa/deals/${String(deal.id)}`, payload: { status: "执行中" } });
    expect(blocked.statusCode).toBe(422);
    expect(body(blocked)).toMatchObject({ error: "rule_blocked", field: "status" });

    const badQuery = await app.inject({ method: "GET", url: "/v1/fa/deals?sort=highlights" });
    expect(badQuery.statusCode).toBe(422);
    expect(body(badQuery)).toMatchObject({ error: "invalid_query", field: "sort" });
  });

  it("请求头说明是助手写的、依据是哪一段：活动记录里来源是 agent、依据有内容；依据不是 JSON 就拦下", async () => {
    const evidence = JSON.stringify({ kind: "recording", id: "rec-1", quote: "对方要看数据室" });
    seedRoom(test.db, "proj-http-agent", "助手建的", "项目");
    seedRoom(test.db, "proj-http-bad", "依据不对", "项目");
    const created = await app.inject({
      method: "POST", url: "/v1/fa/deals", headers: { "x-nxcore-fa-source": "agent", "x-nxcore-fa-evidence": evidence },
      payload: { room_id: "proj-http-agent", short_name: "助手建的" },
    });
    expect(created.statusCode).toBe(201);
    const id = String(data(created).id);
    const log = test.db.get(sql`select source, evidence from fa_ext_activity_log where resource = 'deals' and record_id = ${id}`) as { source: string; evidence: string };
    expect(log).toEqual({ source: "agent", evidence });

    const bad = await app.inject({
      method: "POST", url: "/v1/fa/deals", headers: { "x-nxcore-fa-evidence": "不是 JSON" }, payload: { room_id: "proj-http-bad", short_name: "依据不对" },
    });
    expect(bad.statusCode).toBe(422);
    expect(body(bad)).toMatchObject({ error: "invalid_value", field: "evidence" });
  });

  it("依据做了 URL 编码也认：请求头的值放不下中文，桌面端先编码再放进来", async () => {
    const evidence = { kind: "recording", quote: "对方要看数据室" };
    seedRoom(test.db, "proj-http-encoded", "编码的依据", "项目");
    const created = await app.inject({
      method: "POST", url: "/v1/fa/deals",
      headers: { "x-nxcore-fa-evidence": encodeURIComponent(JSON.stringify(evidence)) },
      payload: { room_id: "proj-http-encoded", short_name: "编码的依据" },
    });
    expect(created.statusCode).toBe(201);
    const log = test.db.get(sql`select evidence from fa_ext_activity_log where resource = 'deals' and record_id = ${String(data(created).id)}`) as { evidence: string };
    expect(JSON.parse(log.evidence)).toEqual(evidence);
  });

  it("走真实的网络连接也一样：编码过的依据送得到；请求头里直接放中文，发不出去", async () => {
    seedRoom(test.db, "proj-http-real", "真实连接", "项目");
    await app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
    const headers = { "content-type": "application/json", "x-nxcore-fa-evidence": "" };
    const payload = JSON.stringify({ room_id: "proj-http-real", short_name: "真实连接" });

    await expect(fetch(`${base}/v1/fa/deals`, { method: "POST", headers: { ...headers, "x-nxcore-fa-evidence": JSON.stringify({ quote: "对方要看数据室" }) }, body: payload })).rejects.toThrow();

    const evidence = { quote: "对方要看数据室" };
    const sent = await fetch(`${base}/v1/fa/deals`, { method: "POST", headers: { ...headers, "x-nxcore-fa-evidence": encodeURIComponent(JSON.stringify(evidence)) }, body: payload });
    expect(sent.status).toBe(201);
    const id = ((await sent.json()) as { data: { id: string } }).data.id;
    const log = test.db.get(sql`select evidence from fa_ext_activity_log where resource = 'deals' and record_id = ${id}`) as { evidence: string };
    expect(JSON.parse(log.evidence)).toEqual(evidence);
  });

  it("列表的参数照 SaaS：默认每页 200 条，最多 2000 条，搜索词最多 120 个字符；返回里带总数和页码", async () => {
    for (let index = 0; index < 3; index += 1) createProject(test, `proj-page-${String(index)}`, `分页 ${String(index)}`);
    const first = (await app.inject({ method: "GET", url: "/v1/fa/deals?pageSize=2&page=1" })).json().data as { items: unknown[]; total: number; pageSize: number };
    expect(first.items).toHaveLength(2);
    expect(first.pageSize).toBe(2);
    expect(first.total).toBeGreaterThanOrEqual(3);
    expect((await app.inject({ method: "GET", url: "/v1/fa/deals?pageSize=2001" })).statusCode).toBe(422);
    expect((await app.inject({ method: "GET", url: `/v1/fa/deals?q=${"x".repeat(121)}` })).statusCode).toBe(422);
  });

  it("扩展列和计算列也走接口：工作项的计划完成日读得到、改得了；交割带着算出来的顾问费", async () => {
    const deal = createProject(test, "proj-http-ext", "扩展");
    const progress = await app.inject({
      method: "POST", url: "/v1/fa/deal_progress", payload: { deal_id: String(deal.id), phase: "正式启动", started: true, planned_date: "2026-12-10" },
    });
    expect(data(progress)).toMatchObject({ phase: "正式启动", planned_date: "2026-12-10" });
    const closing = await app.inject({
      method: "POST", url: "/v1/fa/deal_closings", payload: { deal_id: String(deal.id), firm_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", investment_amount: 20_000_000, fee_rate: 3 },
    });
    expect(data(closing)).toMatchObject({ investment_amount: 20_000_000, fee_rate: 3, fa_fee: 600_000 });
  });
});

describe("FA 内容区接口：项目登记以后同步新表", () => {
  const sync = (payload: unknown) => app.inject({ method: "POST", url: "/v1/fa/rooms/sync", payload: payload as never });

  it("房间登记好以后：补上新表那一行；再改名字时简称跟着改，不重复建行", async () => {
    seedRoom(test.db, "proj-sync", "第一个名字", "项目");
    const first = await sync({ id: "proj-sync", title: "第一个名字" });
    expect(first.statusCode).toBe(201);
    expect(data(first)).toEqual({ id: "proj-sync", title: "第一个名字", created: 1 });
    const listed = await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=proj-sync" });
    expect((body(listed).data as { total: number }).total).toBe(1);

    seedRoom(test.db, "proj-sync-other", "别的项目", "项目");
    const renamed = await sync({ id: "proj-sync", title: "第二个名字" });
    expect(data(renamed)).toEqual({ id: "proj-sync", title: "第二个名字", created: 0 });
    const deals = (body(await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=proj-sync" })).data as { items: Array<{ short_name: string }> }).items;
    expect(deals.map((deal) => deal.short_name)).toEqual(["第二个名字"]);
    // 只同步指定的那一个房间：别的项目这时还没有行。
    expect((body(await app.inject({ method: "GET", url: "/v1/fa/deals?room_id=proj-sync-other" })).data as { total: number }).total).toBe(0);
  });

  it("房间还没登记、或者名字是空的：拦下", async () => {
    const missing = await sync({ id: "proj-not-registered", title: "x" });
    expect(missing.statusCode).toBe(404);
    expect(body(missing)).toMatchObject({ error: "record_not_found", field: "id" });
    expect((await sync({ id: "proj-sync", title: "" })).statusCode).toBe(400);
  });
});

describe("FA 内容区接口：本地当前用户（/v1/fa/actor）", () => {
  const actor = () => app.inject({ method: "GET", url: "/v1/fa/actor" });

  it("列出来只有本地当前用户一行，带着他的角色：导过备份才是超级管理员", async () => {
    const me = actorOf(test.db as unknown as FaDb).id;
    expect(body(await actor()).data).toEqual({ items: [{ id: me, name: "", super_admin: false, role: "user", can_delete: false }], total: 1, page: 1, pageSize: 1 });

    test.db.run(sql`insert into fa_source_imports (id, file_name, file_size, tables, result, created_at) values ('import-http', 'backup.sql', 1, '["deals"]', '{}', 1)`);
    expect(body(await actor()).data).toMatchObject({ items: [{ id: me, super_admin: true, role: "super_admin", can_delete: true }], total: 1 });
    test.db.run(sql`delete from fa_source_imports`);
    expect(body(await actor()).data).toMatchObject({ items: [{ id: me, super_admin: false }] });
  });

  it("角色不靠同事表的排序：同事表里最早的是线上账号，读出来的还是本地当前用户", async () => {
    const me = actorOf(test.db as unknown as FaDb).id;
    test.db.run(sql`insert into fa_profiles (id, user_id, chinese_name, english_name, title, created_at, updated_at)
      values ('profile-online-http', 'user-online-http', '线上同事', '', '合伙人', ${new Date("2026-01-01T00:00:00Z").getTime()}, 1)`);
    // 界面照旧拿默认顺序的第一行当“我”。
    expect((body(await app.inject({ method: "GET", url: "/v1/fa/profiles" })).data as { items: Array<{ id: string }> }).items[0]!.id).toBe(me);
    expect((body(await app.inject({ method: "GET", url: "/v1/fa/profiles?sort=created_at" })).data as { items: Array<{ id: string }> }).items.at(-1)!.id).toBe(me);
    expect((body(await actor()).data as { items: Array<{ id: string }> }).items[0]!.id).toBe(me);
  });

  it("本地当前用户还没建好：一行都没有，不报错；建好就有了", async () => {
    const fresh = createFaWorkbenchDb();
    const bare = build();
    try {
      await bare.register(faDataRoutes(fresh.db));
      await bare.ready();
      expect(body(await bare.inject({ method: "GET", url: "/v1/fa/actor" })).data).toEqual({ items: [], total: 0, page: 1, pageSize: 1 });
      ensureFaLocalData(fresh.db, new Date("2026-11-27T03:00:00Z"));
      expect((body(await bare.inject({ method: "GET", url: "/v1/fa/actor" })).data as { items: unknown[] }).items).toHaveLength(1);
    } finally {
      await bare.close();
      fresh.cleanup();
    }
  });

  it("只能读：往它上面写，照“没有这个资源”拦下；带查询参数也能读", async () => {
    expect((body(await actor()).data as { items: unknown[] }).items).toHaveLength(1);
    expect(body(await app.inject({ method: "GET", url: "/v1/fa/actor?pageSize=2000" })).data).toMatchObject({ total: 1 });
    const written = await app.inject({ method: "POST", url: "/v1/fa/actor", payload: { super_admin: true } });
    expect(written.statusCode).toBe(404);
    expect(body(written)).toMatchObject({ error: "resource_not_found" });
  });
});

describe("FA 账号数据导出", () => {
  it("导出本机业务行：带格式标记和每张表的行数", async () => {
    seedRoom(test.db, "proj-export", "导出测试", "项目");
    await app.inject({ method: "POST", url: "/v1/fa/deals", payload: { room_id: "proj-export", short_name: "导出测试" } });
    const response = await app.inject({ method: "GET", url: "/v1/fa/account-export" });
    expect(response.statusCode).toBe(200);
    const exported = data(response) as { format: string; counts: Record<string, number>; tables: Record<string, unknown[]> };
    expect(exported.format).toBe("perago-account-data");
    expect(exported.counts.projects).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(exported.tables.projects)).toBe(true);
  });
});
