import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProject, FA_DATA_NOW } from "./fa-data-testkit.js";
import { createMcpDb, GENERAL, HTTP, projectCaller, type McpDb } from "./fa-data-mcp-testkit.js";

/**
 * FA 数据 MCP 的读工具：操作指南、字段说明、列出、取一条。
 * 分级加载的头三层都在这里：常驻的工具说明、按主题的指南、按记录类型的字段说明。
 */

let test: McpDb;

beforeAll(() => {
  test = createMcpDb();
});

afterAll(() => {
  test.cleanup();
});

const todo = (dealId: string, title: string, deadline: string, caller = HTTP) => test.call("fa_create", {
  resource: "deal_todos",
  fields: { deal_id: dealId, title, deadline },
}, caller);
const idOf = (result: Awaited<ReturnType<typeof test.call>>): string => (result.data as { id: string }).id;

describe("FA 数据 MCP：读", () => {
  it("不带主题读指南，返回目录。目录里的每一篇都读得到，名字写错时把目录给回去", async () => {
    const catalog = await test.call("fa_guide", {});
    expect(catalog.status).toBe("ok");
    for (const topic of ["start", "project", "work_items", "tracklog", "todos", "meetings", "documents", "investors", "match", "writing", "sync"]) {
      const guide = await test.call("fa_guide", { topic });
      expect(guide.status, topic).toBe("ok");
      expect(guide.text, topic).toContain("【");
    }
    const missing = await test.call("fa_guide", { topic: "nope" });
    expect(missing.status).toBe("invalid_input");
    expect(missing.hint).toContain("start：");
  });

  it("指南里的规则跟着代码走：状态怎么转、工作项有哪些、跟进状态什么先后", async () => {
    const project = (await test.call("fa_guide", { topic: "project" })).text ?? "";
    expect(project).toContain("- Leads 线索 → Pitch 争取中、Pass 不接");
    expect(project).toContain("执行中 → Hold 暂停、Follow 等进展、已交割、Lose 丢失");
    expect(project).toContain("已交割、Lose 丢失、Pass 不接 是终点");
    const items = (await test.call("fa_guide", { topic: "work_items" })).text ?? "";
    expect(items).toContain("项目获取与登记、初筛与创始人访谈、评估与内部立项、正式启动");
    expect(items).toContain("交割收款");
    const tracklog = (await test.call("fa_guide", { topic: "tracklog" })).text ?? "";
    expect(tracklog).toContain("匿名概要、保密协议、BP、数据包、财务模型、尽调资料、机构发出 TS、TS 完成签署、机构发出 SPA/SHA、SPA/SHA 完成签署、打款");
  });

  it("字段说明：每一列都在，含义在；可选的值从选项表里读；同事的编号也给了", async () => {
    const result = await test.call("fa_schema", { resource: "deal_todos" });
    expect(result.status).toBe("ok");
    const text = result.text ?? "";
    expect(text).toContain("待办（deal_todos）");
    for (const needle of ["- deal_id 文字 必填", "- title 文字 必填", "- deadline 时间 必填 截止时间", "- assignees", "- completed 真假", "由服务填，不用给", "能筛选的列", "同事"]) {
      expect(text, needle).toContain(needle);
    }
    const actorId = String((test.db.get(sql`select id from fa_profiles order by created_at, id limit 1`) as { id: string }).id);
    expect(text).toContain(actorId);

    const deals = (await test.call("fa_schema", { resource: "deals" })).text ?? "";
    expect(deals).toContain("- status：Leads、Pitch、执行中、Follow、Hold、已交割、Lose、Pass");
    expect(deals).toContain("预计融资（最低）。按元记，例如 10000000 表示 1000 万元");

    const unknown = await test.call("fa_schema", { resource: "nope" });
    expect(unknown.status).toBe("invalid_input");
    expect(unknown.hint).toContain("fa_guide");
  });

  it("列出的每行只带常用字段，长文字截断。全部字段用 fa_get，也可以自己挑列", async () => {
    const deal = createProject(test, "room-read", "甲项目");
    const long = "很长的待办标题".repeat(20);
    const created = await todo(String(deal.id), long, "2026-11-28T06:00:00Z");
    const listed = await test.call("fa_list", { resource: "deal_todos", filters: { deal_id: deal.id } });
    expect(listed.status).toBe("ok");
    const row = (listed.data as { items: Array<Record<string, unknown>> }).items[0]!;
    expect(Object.keys(row).sort()).toEqual(["assignees", "completed", "completed_at", "deadline", "deal_id", "id", "title", "updated_at"]);
    expect(row.title).toBe(`${long.slice(0, 120)}…`);

    const got = await test.call("fa_get", { resource: "deal_todos", id: idOf(created) });
    expect((got.data as { title: string }).title).toBe(long);
    expect(got.data).toHaveProperty("description");

    const picked = await test.call("fa_list", { resource: "deal_todos", filters: { deal_id: deal.id }, fields: ["title", "completed"] });
    expect(Object.keys((picked.data as { items: Array<Record<string, unknown>> }).items[0]!).sort()).toEqual(["completed", "id", "title", "updated_at"]);
  });

  it("对接记录的行里带一份打着的勾：键是勾，值是日期", async () => {
    const deal = createProject(test, "room-ticks", "勾的项目");
    const firm = idOf(await test.call("fa_create", { resource: "investment_firms", fields: { org_name: "勾的机构" } }));
    const tracklogId = idOf(await test.call("fa_create", { resource: "deal_tracklog", fields: { deal_id: deal.id, firm_id: firm } }));
    await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "bp", date: "2026-11-20" });
    const listed = await test.call("fa_list", { resource: "deal_tracklog", filters: { deal_id: deal.id } });
    expect((listed.data as { items: Array<{ ticks: unknown }> }).items[0]!.ticks).toEqual({ bp: "2026-11-20" });
  });

  it("按范围筛：逾期的待办、某一天的会。不是时间列的不能按范围筛", async () => {
    const deal = createProject(test, "room-range", "范围的项目");
    await todo(String(deal.id), "已经过期", "2026-11-20T06:00:00Z");
    await todo(String(deal.id), "还没到期", "2026-12-20T06:00:00Z");
    const overdue = await test.call("fa_list", {
      resource: "deal_todos",
      filters: { deal_id: deal.id, completed: false, deadline_lte: FA_DATA_NOW.toISOString() },
    });
    expect((overdue.data as { items: Array<{ title: string }> }).items.map((row) => row.title)).toEqual(["已经过期"]);

    await test.call("fa_create", {
      resource: "calendar_events",
      fields: { deal_id: deal.id, meeting_type: "其他", meeting_name: "上午的会", start_time: "2026-11-27T02:00:00Z", end_time: "2026-11-27T03:00:00Z" },
    }, HTTP);
    await test.call("fa_create", {
      resource: "calendar_events",
      fields: { deal_id: deal.id, meeting_type: "其他", meeting_name: "明天的会", start_time: "2026-11-28T02:00:00Z", end_time: "2026-11-28T03:00:00Z" },
    }, HTTP);
    const today = await test.call("fa_list", {
      resource: "calendar_events",
      filters: { deal_id: deal.id, start_time_gte: "2026-11-26T16:00:00Z", start_time_lte: "2026-11-27T15:59:59Z" },
    });
    expect((today.data as { items: Array<{ meeting_name: string }> }).items.map((row) => row.meeting_name)).toEqual(["上午的会"]);

    const wrong = await test.call("fa_list", { resource: "deal_todos", filters: { title_gte: "a" } });
    expect(wrong.status).toBe("invalid_input");
    expect(wrong.field).toBe("title");
  });

  it("按名称搜得到编号。查不到时说没有。一页放不下时提示还有几条", async () => {
    const firm = await test.call("fa_create", { resource: "investment_firms", fields: { org_name: "搜得到的机构" } });
    const found = await test.call("fa_list", { resource: "investment_firms", search: "搜得到" });
    expect((found.data as { items: Array<{ id: string }> }).items.map((row) => row.id)).toEqual([idOf(firm)]);

    const empty = await test.call("fa_list", { resource: "deal_todos", filters: { deal_id: randomUUID() } });
    expect(empty.status).toBe("empty");
    expect(empty.message).toBe("没有查到记录。");

    const paged = await test.call("fa_list", { resource: "investment_firms", page_size: 1 });
    expect(paged.hint).toContain("还有");
    const page = paged.data as { page_size: number; items: unknown[] };
    expect(page.page_size).toBe(1);
    expect(page.items).toHaveLength(1);
  });

  it("项目对话里只看得到当前项目，不用给项目编号。首页看得到全部", async () => {
    const first = createProject(test, "room-scope-a", "甲项目");
    const second = createProject(test, "room-scope-b", "乙项目");
    const mine = await todo(String(first.id), "甲的待办", "2026-11-28T06:00:00Z", projectCaller("room-scope-a"));
    const theirs = await todo(String(second.id), "乙的待办", "2026-11-28T06:00:00Z", HTTP);

    const inProject = await test.call("fa_list", { resource: "deal_todos" }, projectCaller("room-scope-a"));
    const page = inProject.data as { project: string; items: Array<{ deal_id: string; id: string }> };
    expect(page.project).toBe("甲项目");
    expect(page.items.map((row) => row.deal_id)).toEqual([first.id]);
    expect(idOf(mine)).toBe(page.items[0]!.id);

    const cross = await test.call("fa_list", { resource: "deal_todos", filters: { deal_id: second.id } }, projectCaller("room-scope-a"));
    expect(cross.status).toBe("scope_blocked");
    const crossGet = await test.call("fa_get", { resource: "deal_todos", id: idOf(theirs) }, projectCaller("room-scope-a"));
    expect(crossGet.status).toBe("scope_blocked");
    const deals = await test.call("fa_list", { resource: "deals" }, projectCaller("room-scope-a"));
    expect((deals.data as { items: Array<{ id: string }> }).items.map((row) => row.id)).toEqual([first.id]);

    const all = await test.call("fa_list", { resource: "deal_todos", page_size: 100 }, GENERAL);
    const listedEverywhere = (all.data as { items: Array<{ id: string }> }).items.map((row) => row.id);
    expect(listedEverywhere).toEqual(expect.arrayContaining([idOf(mine), idOf(theirs)]));
  });

  it("项目对话里，动态、状态变更和分发记录也只看当前项目的", async () => {
    const mine = createProject(test, "room-archive", "档案的项目");
    const theirs = createProject(test, "room-archive-2", "另一个档案项目");
    await todo(String(mine.id), "我的待办", "2026-11-28T06:00:00Z", projectCaller("room-archive"));
    await todo(String(theirs.id), "别人的待办", "2026-11-28T06:00:00Z");
    const inChat = projectCaller("room-archive");

    const log = await test.call("fa_list", { resource: "activity_log" }, inChat);
    expect((log.data as { items: Array<{ deal_id: string }> }).items.every((row) => row.deal_id === mine.id)).toBe(true);
    expect((log.data as { total: number }).total).toBeGreaterThan(0);
    expect((await test.call("fa_list", { resource: "activity_log", filters: { deal_id: theirs.id } }, inChat)).status).toBe("scope_blocked");
    const changes = await test.call("fa_list", { resource: "deal_state_changes" }, inChat);
    expect((changes.data as { items: unknown[] }).items.every((row) => (row as { deal_id: string }).deal_id === mine.id)).toBe(true);
    // 库里的记录不限定：投资事件是公共的库。
    expect((await test.call("fa_list", { resource: "investment_firms" }, inChat)).status).toBe("ok");

    const myDoc = await test.call("fa_create", { resource: "deal_documents", fields: { deal_id: mine.id, doc_type: "teaser", file_name: "我的 Teaser.pdf", file_url: "file-a" } });
    const theirDoc = await test.call("fa_create", { resource: "deal_documents", fields: { deal_id: theirs.id, doc_type: "teaser", file_name: "别人的 Teaser.pdf", file_url: "file-b" } });
    await test.call("fa_create", { resource: "watermark_logs", fields: { document_id: idOf(myDoc), watermark_text: "仅供甲参考", recipient_type: "firm" } });
    await test.call("fa_create", { resource: "watermark_logs", fields: { document_id: idOf(theirDoc), watermark_text: "仅供乙参考", recipient_type: "firm" } });

    const logs = await test.call("fa_list", { resource: "watermark_logs" }, inChat);
    expect((logs.data as { total: number; items: Array<{ watermark_text: string }> }).items.map((row) => row.watermark_text)).toEqual(["仅供甲参考"]);
    const cross = await test.call("fa_list", { resource: "watermark_logs", filters: { document_id: idOf(theirDoc) } }, inChat);
    expect(cross.status).toBe("scope_blocked");
    const all = await test.call("fa_list", { resource: "watermark_logs" }, HTTP);
    expect((all.data as { items: unknown[] }).items).toHaveLength(2);
  });

  it("读只读的记录照常。待确认项没有时说没有", async () => {
    const options = await test.call("fa_list", { resource: "custom_options", filters: { category: "deal_status" } });
    expect((options.data as { items: Array<{ label: string }> }).items.map((row) => row.label)).toContain("Leads");
    const inbox = await test.call("fa_inbox_list", {}, GENERAL);
    expect(inbox.status).toBe("empty");
  });
});
