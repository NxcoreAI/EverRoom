import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeOf, createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";
import type { FaWriteEvent } from "../src/modules/fa-data/service.js";

/**
 * 留给云端同步的两处接缝，都在 FaDataService 里：
 * 1. 写入观察点：每次人工或助手的写入，在事务提交前发出一次。
 * 2. 列表按范围筛：以后拉云端变更、查逾期这类事都要按时间取一段。
 */

let test: FaDataDb;

beforeAll(() => {
  test = createFaDataDb();
});

afterAll(() => {
  test.cleanup();
});

describe("FA 内容区：写入观察点", () => {
  it("新增、修改、删除各发一次，带着改前改后、来源和依据", () => {
    const events: FaWriteEvent[] = [];
    test.service.observeWrites((event) => { events.push(event); });
    const deal = createProject(test, "room-seen", "被看着的项目", {}, { source: "human" });
    const created = test.service.create("deal_todos", { deal_id: deal.id, title: "第一版", deadline: "2026-11-28T06:00:00Z" }, { source: "agent", evidence: { kind: "agent_run", prompt: "建一条待办" } });
    const updated = test.service.update("deal_todos", String(created.id), { title: "第二版" }, { source: "agent", evidence: { kind: "agent_run" } });
    test.service.remove("deal_todos", String(created.id));

    expect(events.map((event) => [event.action, event.resource])).toEqual([
      ["create", "deals"], ["create", "deal_todos"], ["update", "deal_todos"], ["delete", "deal_todos"],
    ]);
    const [project, todo, edit, removal] = events as [FaWriteEvent, FaWriteEvent, FaWriteEvent, FaWriteEvent];
    expect(project).toMatchObject({ source: "human", evidence: null, before: null, dealId: String(deal.id), at: "2026-11-27T03:00:00.000Z" });
    expect(todo).toMatchObject({ source: "agent", evidence: { kind: "agent_run", prompt: "建一条待办" }, before: null, dealId: String(deal.id) });
    expect((todo.after as { title: string }).title).toBe("第一版");
    expect(todo.changes.map((change) => change.field)).toContain("title");
    expect(edit).toMatchObject({ before: { title: "第一版" }, after: { title: "第二版" } });
    // changes 里只有调用方能填的列；由服务填的列不在里面。
    expect(edit.changes).toEqual([{ field: "title", before: "第一版", after: "第二版" }]);
    expect(removal).toMatchObject({ before: { title: "第二版" }, after: null, changes: [] });
  });

  it("规则带来的写入不发：新建待办会自动建一条日程，只发待办那一次", () => {
    const events: FaWriteEvent[] = [];
    test.service.observeWrites((event) => { events.push(event); });
    const deal = createProject(test, "room-seen-rules", "规则的项目");
    events.length = 0;
    const todo = test.service.create("deal_todos", { deal_id: deal.id, title: "带日程的待办", deadline: "2026-11-28T06:00:00Z" });
    expect(test.service.list("calendar_events", { deal_id: String(deal.id) }).total).toBe(1);
    expect(events.map((event) => [event.action, event.resource, event.recordId])).toEqual([["create", "deal_todos", todo.id]]);
  });

  it("观察点抛错时，这次写入跟着撤回", () => {
    const deal = createProject(test, "room-seen-fail", "观察点出错的项目");
    test.service.observeWrites(() => { throw new Error("outbox is full"); });
    const attempt = (() => {
      try {
        test.service.create("deal_todos", { deal_id: deal.id, title: "不该留下", deadline: "2026-11-28T06:00:00Z" });
        return undefined;
      } catch (caught) {
        return caught;
      }
    })();
    expect(attempt).toBeInstanceOf(Error);
    expect((attempt as Error).message).toBe("outbox is full");
    expect(test.service.list("deal_todos", { deal_id: String(deal.id) }).total).toBe(0);
    test.service.observeWrites(() => undefined);
  });

  it("不登记观察点时照常读写", () => {
    const deal = createProject(test, "room-seen-plain", "不登记的项目");
    expect(test.service.create("deal_todos", { deal_id: deal.id, title: "照常", deadline: "2026-11-28T06:00:00Z" }).title).toBe("照常");
    expect(codeOf(undefined)).toBeUndefined();
  });
});

describe("FA 内容区：列表按范围筛", () => {
  it("时间列和日期列可以加 _gte（不早于）、_lte（不晚于）", () => {
    const deal = createProject(test, "room-range", "范围的项目");
    const at = (day: string) => `2026-11-${day}T06:00:00Z`;
    test.service.create("deal_todos", { deal_id: deal.id, title: "20 号到期", deadline: at("20") });
    test.service.create("deal_todos", { deal_id: deal.id, title: "25 号到期", deadline: at("25") });
    test.service.create("deal_todos", { deal_id: deal.id, title: "28 号到期", deadline: at("28") });
    const titles = (query: Record<string, unknown>) => test.service.list("deal_todos", { deal_id: String(deal.id), ...query }).items.map((row) => row.title);

    expect(titles({ deadline_gte: "2026-11-21T00:00:00Z" })).toEqual(["25 号到期", "28 号到期"]);
    expect(titles({ deadline_lte: "2026-11-25T06:00:00Z" })).toEqual(["20 号到期", "25 号到期"]);
    expect(titles({ deadline_gte: "2026-11-21T00:00:00Z", deadline_lte: "2026-11-27T00:00:00Z" })).toEqual(["25 号到期"]);
    expect(titles({ deadline_gte: "2026-11-29T00:00:00Z" })).toEqual([]);

    test.service.create("deal_roadshow_summaries", { deal_id: deal.id, week_start: "2026-11-02", summary: "第一周" });
    test.service.create("deal_roadshow_summaries", { deal_id: deal.id, week_start: "2026-11-16", summary: "第三周" });
    expect(test.service.list("deal_roadshow_summaries", { deal_id: String(deal.id), week_start_gte: "2026-11-09" }).items.map((row) => row.summary)).toEqual(["第三周"]);
  });

  it("取相等的值时还是只能用登记过的筛选列。不是时间列的不能按范围筛。格式不对就说哪一列", () => {
    const attempt = (step: () => unknown) => { try { step(); return undefined; } catch (caught) { return caught; } };
    expect(codeOf(attempt(() => test.service.list("deal_todos", { deadline: "2026-11-20T06:00:00Z" })))).toBe("invalid_query");
    expect(codeOf(attempt(() => test.service.list("deal_todos", { title_gte: "a" })))).toBe("invalid_query");
    expect(codeOf(attempt(() => test.service.list("deal_todos", { assignees_gte: "a" })))).toBe("invalid_query");
    expect(codeOf(attempt(() => test.service.list("deal_todos", { deadline_lte: "昨天" })))).toBe("invalid_query");
    // 界面原来的筛法不受影响。
    expect(test.service.list("deal_todos", { completed: "false", pageSize: 2000 }).total).toBeGreaterThan(0);
  });
});
