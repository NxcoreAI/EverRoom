import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProject, FA_DATA_NOW } from "./fa-data-testkit.js";
import { createMcpDb, GENERAL, HTTP, OTHER_CHAT, projectCaller, type McpDb } from "./fa-data-mcp-testkit.js";

/**
 * FA 数据 MCP 的写工具：新增、修改、删除、批量。
 * 这里守的是界面上没有的三样：范围、并发、删除确认。规则本身在 fa-data-rules 里测。
 */

const DAY = 86_400_000;
let clock = FA_DATA_NOW;
let test: McpDb;

beforeAll(() => {
  // 时钟能拨：要看“读过以后被别人改过”。
  test = createMcpDb({ now: () => clock });
});

afterAll(() => {
  test.cleanup();
});

type Result = Awaited<ReturnType<McpDb["call"]>>;
const idOf = (result: Result): string => (result.data as { id: string }).id;
const firm = (name: string, caller = HTTP): Promise<Result> => test.call("fa_create", { resource: "investment_firms", fields: { org_name: name } }, caller);
const todo = (dealId: string, title: string): Promise<Result> => test.call("fa_create", {
  resource: "deal_todos", fields: { deal_id: dealId, title, deadline: "2026-11-28T06:00:00Z" },
}, HTTP);
const later = (days: number): void => {
  clock = new Date(FA_DATA_NOW.getTime() + days * DAY);
};

describe("FA 数据 MCP：写", () => {
  it("新增：缺必填的字段、写了没有的列、改只读的记录，都被拦下，并说下一步去哪里看", async () => {
    const missing = await test.call("fa_create", { resource: "deal_todos", fields: { title: "只有标题" } });
    expect(missing.status).toBe("invalid_input");
    // 缺的必填列一次说全。
    expect(missing.message).toBe("新增时必须给：deal_id、deadline");
    expect(missing.field).toBe("deal_id");
    expect(missing.hint).toBe('可写的列、能筛选的列和可选的值见 fa_schema(resource="deal_todos")。');

    const deal = createProject(test, "room-write", "写的项目");
    const noColumn = await test.call("fa_create", { resource: "deal_todos", fields: { deal_id: deal.id, title: "t", deadline: "2026-11-28T06:00:00Z", note: "没有这一列" } });
    expect(noColumn.status).toBe("invalid_input");
    expect(noColumn.field).toBe("note");
    expect(noColumn.message).toContain("note");

    const badOption = await test.call("fa_create", { resource: "deal_documents", fields: { deal_id: deal.id, doc_type: "合同", file_name: "a.pdf", file_url: "file-x" } });
    expect(badOption.status).toBe("invalid_input");
    expect(badOption.field).toBe("doc_type");

    const readOnly = await test.call("fa_create", { resource: "custom_options", fields: { category: "x", label: "y" } });
    expect(readOnly.status).toBe("rule_blocked");
    expect(readOnly.message).toBe("选项只能看，不能新增。");
  });

  it("新增：带上自己生成的编号，重试不会多出一条", async () => {
    const id = randomUUID();
    const first = await test.call("fa_create", { resource: "investment_firms", fields: { org_name: "幂等的机构" }, id });
    const again = await test.call("fa_create", { resource: "investment_firms", fields: { org_name: "幂等的机构" }, id });
    expect(first.status).toBe("ok");
    expect(idOf(first)).toBe(id);
    expect(again.status).toBe("duplicate");
    expect(idOf(again)).toBe(id);
    expect(test.service.list("investment_firms", { id }).total).toBe(1);
  });

  it("新增：已经有同一条时返回已有的那条，不算出错。成功的结果里带着“只在本地”", async () => {
    const deal = createProject(test, "room-dup", "重复的项目");
    const firmId = idOf(await firm("已有的机构"));
    const one = await test.call("fa_create", { resource: "deal_tracklog", fields: { deal_id: deal.id, firm_id: firmId } });
    const two = await test.call("fa_create", { resource: "deal_tracklog", fields: { deal_id: deal.id, firm_id: firmId } });
    expect(one.status).toBe("ok");
    expect((one.data as { sync: string }).sync).toBe("local");
    expect(two.status).toBe("duplicate");
    expect(idOf(two)).toBe(idOf(one));
    expect(test.service.list("deal_tracklog", { deal_id: String(deal.id) }).total).toBe(1);
  });

  it("修改：只改给出的字段。记录在读过以后被别人改过，这次不写，把现在的值给回去", async () => {
    const deal = createProject(test, "room-conflict", "并发的项目");
    const created = await todo(String(deal.id), "原来的标题");
    const seen = (await test.call("fa_get", { resource: "deal_todos", id: idOf(created) })).data as { updated_at: string; description: string };

    later(1);
    await test.call("fa_update", { resource: "deal_todos", id: idOf(created), fields: { title: "别人改的" } }, HTTP);

    const staleWrite = await test.call("fa_update", {
      resource: "deal_todos", id: idOf(created), fields: { completed: true }, expected_updated_at: seen.updated_at,
    });
    expect(staleWrite.status).toBe("conflict");
    expect((staleWrite.data as { title: string }).title).toBe("别人改的");
    expect((test.service.get("deal_todos", idOf(created))).completed).toBe(false);

    const fresh = (await test.call("fa_get", { resource: "deal_todos", id: idOf(created) })).data as { updated_at: string };
    const ok = await test.call("fa_update", {
      resource: "deal_todos", id: idOf(created), fields: { completed: true }, expected_updated_at: fresh.updated_at,
    });
    expect(ok.status).toBe("ok");
    const saved = test.service.get("deal_todos", idOf(created));
    expect(saved.completed).toBe(true);
    expect(saved.title).toBe("别人改的");
    expect(saved.description).toBe(seen.description);
  });

  it("修改：编号不能改，空的修改和不存在的记录各有说法", async () => {
    const deal = createProject(test, "room-edit", "改的项目");
    const created = await todo(String(deal.id), "待办");
    const changeId = await test.call("fa_update", { resource: "deal_todos", id: idOf(created), fields: { id: randomUUID() } });
    expect(changeId.status).toBe("invalid_input");
    expect(changeId.field).toBe("id");
    const empty = await test.call("fa_update", { resource: "deal_todos", id: idOf(created), fields: {} });
    expect(empty.status).toBe("invalid_input");
    const gone = await test.call("fa_update", { resource: "deal_todos", id: randomUUID(), fields: { completed: true } });
    expect(gone.status).toBe("not_found");
    expect(gone.hint).toContain("fa_list");
  });

  it("删除项目、机构、投资人、投资事件要先确认。别的记录不用", async () => {
    const deal = createProject(test, "room-delete", "要删的项目");
    const firmId = idOf(await firm("要删的机构"));
    const todoId = idOf(await todo(String(deal.id), "要删的待办"));

    const projectFirst = await test.call("fa_delete", { resource: "deals", id: deal.id });
    expect(projectFirst.status).toBe("needs_confirm");
    expect(projectFirst.message).toContain("连带删除");
    expect(test.service.get("deals", String(deal.id))).toBeTruthy();
    const firmFirst = await test.call("fa_delete", { resource: "investment_firms", id: firmId });
    expect(firmFirst.status).toBe("needs_confirm");
    expect(firmFirst.message).toContain("对接记录和它的机构页会一起删掉");

    const todoGone = await test.call("fa_delete", { resource: "deal_todos", id: todoId });
    expect(todoGone.status).toBe("ok");
    expect((todoGone.data as { sync: string }).sync).toBe("local");

    const projectGone = await test.call("fa_delete", { resource: "deals", id: deal.id, confirm: true });
    expect(projectGone.status).toBe("ok");
    expect(() => test.service.get("deals", String(deal.id))).toThrow();
  });

  it("机构和投资人只有超级管理员能删：不是的话先确认，再听到“权限不足”，记录还在；是的话确认以后删掉", async () => {
    const firmId = idOf(await firm("不是超级管理员时删的机构"));
    const contactId = idOf(await test.call("fa_create", { resource: "investor_contacts", fields: { name: "赵五", firm_id: firmId } }));

    const denied = await test.call("fa_delete", { resource: "investment_firms", id: firmId, confirm: true });
    expect(denied.status).toBe("scope_blocked");
    expect(denied.message).toBe("只有超级管理员能删除投资机构和投资人。");
    // 这不是项目成员的事，下一步里不说“你不是这个项目的成员”。
    expect(denied.hint).not.toContain("成员");
    expect((await test.call("fa_delete", { resource: "investor_contacts", id: contactId, confirm: true })).status).toBe("scope_blocked");
    expect(test.service.get("investment_firms", firmId).org_name).toBe("不是超级管理员时删的机构");

    // 导过备份的库：本地当前用户是超级管理员。
    const admin = createMcpDb();
    try {
      admin.db.run(sql`insert into fa_source_imports (id, file_name, file_size, tables, result, created_at) values ('import-write', 'backup.sql', 1, '["deals"]', '{}', 1)`);
      const superFirm = randomUUID();
      admin.service.create("investment_firms", { id: superFirm, org_name: "超级管理员删的机构" });
      const superContact = randomUUID();
      admin.service.create("investor_contacts", { id: superContact, name: "赵五", firm_id: superFirm });
      expect((await admin.call("fa_delete", { resource: "investor_contacts", id: superContact })).status).toBe("needs_confirm");
      const removedFirm = await admin.call("fa_delete", { resource: "investment_firms", id: superFirm, confirm: true });
      expect(removedFirm.status).toBe("ok");
      expect(removedFirm.message).toBe("已删除机构。");
      expect(admin.service.get("investor_contacts", superContact).firm_id).toBeNull();
      expect(() => admin.service.get("investment_firms", superFirm)).toThrow();
    } finally {
      admin.cleanup();
    }
  });

  it("项目对话里：新增的记录自动归到当前项目。碰别的项目会被拦下", async () => {
    const mine = createProject(test, "room-mine", "我的项目");
    const theirs = createProject(test, "room-theirs", "别人的项目");
    const inChat = projectCaller("room-mine");

    const created = await test.call("fa_create", { resource: "deal_todos", fields: { title: "不用给项目", deadline: "2026-11-28T06:00:00Z" } }, inChat);
    expect(created.status).toBe("ok");
    expect((created.data as { deal_id: string }).deal_id).toBe(mine.id);

    const crossCreate = await test.call("fa_create", {
      resource: "deal_todos", fields: { title: "写到别的项目", deadline: "2026-11-28T06:00:00Z", deal_id: theirs.id },
    }, inChat);
    expect(crossCreate.status).toBe("scope_blocked");

    const theirsTodo = idOf(await todo(String(theirs.id), "别人的待办"));
    expect((await test.call("fa_update", { resource: "deal_todos", id: theirsTodo, fields: { completed: true } }, inChat)).status).toBe("scope_blocked");
    expect((await test.call("fa_delete", { resource: "deal_todos", id: theirsTodo }, inChat)).status).toBe("scope_blocked");
    expect((await test.call("fa_update", { resource: "deals", id: theirs.id, fields: { highlights: "改别人" } }, inChat)).status).toBe("scope_blocked");
    expect((await test.call("fa_create", { resource: "deals", fields: { room_id: "room-new", short_name: "再建一个" } }, inChat)).status).toBe("scope_blocked");
    // 不归任何项目的日程，在项目对话里建出来就归当前项目。
    const event = await test.call("fa_create", {
      resource: "calendar_events", fields: { meeting_type: "其他", meeting_name: "一次会", start_time: "2026-11-28T02:00:00Z", end_time: "2026-11-28T03:00:00Z" },
    }, inChat);
    expect((event.data as { deal_id: string }).deal_id).toBe(mine.id);
    expect(test.service.get("deal_todos", theirsTodo).completed).toBe(false);
  });

  it("总助手里：不改项目档案，能改机构库，能建不归项目的日程", async () => {
    const deal = createProject(test, "room-general", "总助手不能改的项目");
    const firmId = idOf(await firm("总助手建的机构", GENERAL));
    const edited = await test.call("fa_update", { resource: "investment_firms", id: firmId, fields: { org_description: "总助手改的" } }, GENERAL);
    expect(edited.status).toBe("ok");
    expect((await test.call("fa_create", { resource: "investor_contacts", fields: { name: "李四", firm_id: firmId } }, GENERAL)).status).toBe("ok");
    expect((await test.call("fa_create", {
      resource: "calendar_events", fields: { meeting_type: "其他", meeting_name: "不归项目的会", start_time: "2026-11-28T02:00:00Z", end_time: "2026-11-28T03:00:00Z" },
    }, GENERAL)).status).toBe("ok");

    const todoWrite = await test.call("fa_create", {
      resource: "deal_todos", fields: { deal_id: deal.id, title: "写到项目里", deadline: "2026-11-28T06:00:00Z" },
    }, GENERAL);
    expect(todoWrite.status).toBe("scope_blocked");
    expect(todoWrite.hint).toContain("那个项目的对话里做");
    const noDeal = await test.call("fa_create", { resource: "deal_todos", fields: { title: "没给项目", deadline: "2026-11-28T06:00:00Z" } }, GENERAL);
    expect(noDeal.status).toBe("scope_blocked");
    expect((await test.call("fa_update", { resource: "deals", id: deal.id, fields: { highlights: "改项目" } }, GENERAL)).status).toBe("scope_blocked");
    expect((await test.call("fa_create", { resource: "deals", fields: { room_id: "room-again", short_name: "总助手直接建" } }, GENERAL)).status).toBe("scope_blocked");
    expect((await test.call("fa_delete", { resource: "deals", id: deal.id, confirm: true }, GENERAL)).status).toBe("scope_blocked");
  });

  it("FA 工作台以外的对话里，工具被调到也不写", async () => {
    const result = await firm("别的对话想写", OTHER_CHAT);
    expect(result.status).toBe("scope_blocked");
    expect(result.message).toContain("FA 工作台");
    expect(test.service.list("investment_firms", { q: "别的对话想写" }).total).toBe(0);
  });

  it("批量：按顺序做，做到失败的那条停下。前面做完的不撤回，后面的不做", async () => {
    const batch = await test.call("fa_batch", { ops: [
      { op: "create", resource: "investment_firms", fields: { org_name: "批量甲" } },
      { op: "create", resource: "investment_firms", fields: { org_name: "批量乙" } },
      { op: "create", resource: "deal_todos", fields: { title: "没有截止时间" } },
      { op: "create", resource: "investment_firms", fields: { org_name: "批量丙" } },
    ] });
    expect(batch.status).toBe("partial");
    const data = batch.data as { done: number; results: Array<{ index: number; status: string }>; failed: { index: number; status: string } };
    expect(data.done).toBe(2);
    expect(data.results.map((row) => row.status)).toEqual(["ok", "ok", "invalid_input"]);
    expect(data.failed).toMatchObject({ index: 3, status: "invalid_input", field: "deal_id", message: "新增时必须给：deal_id、deadline" });
    expect(test.service.list("investment_firms", { q: "批量" }).total).toBe(2);

    const first = test.service.list("investment_firms", { q: "批量甲" }).items[0]!;
    const second = test.service.list("investment_firms", { q: "批量乙" }).items[0]!;
    const all = await test.call("fa_batch", { ops: [
      { op: "update", resource: "investment_firms", id: first.id, fields: { org_description: "改了甲" } },
      { op: "update", resource: "investment_firms", id: second.id, fields: { org_description: "改了乙" } },
    ] });
    expect(all.status).toBe("ok");
    expect(test.service.get("investment_firms", String(first.id)).org_description).toBe("改了甲");

    const noId = await test.call("fa_batch", { ops: [{ op: "update", resource: "investment_firms", fields: { org_description: "没有编号" } }] });
    expect(noId.status).toBe("partial");
    expect((noId.data as { failed: { field: string } }).failed.field).toBe("id");
  });

  it("一次最多 50 条。参数的格式不对时说清楚是哪一个", async () => {
    const ops = Array.from({ length: 51 }, () => ({ op: "create", resource: "investment_firms", fields: { org_name: "太多" } }));
    const tooMany = await test.call("fa_batch", { ops });
    expect(tooMany.status).toBe("invalid_input");
    expect(tooMany.message).toContain("ops");

    const badId = await test.call("fa_get", { resource: "deal_todos", id: "不是编号" });
    expect(badId.status).toBe("invalid_input");
    expect(badId.message).toContain("uuid");
    const extra = await test.call("fa_get", { resource: "deal_todos", id: randomUUID(), nope: 1 });
    expect(extra.message).toContain("nope");
    const missing = await test.call("fa_get", { resource: "deals" });
    expect(missing.message).toBe("缺少必填的参数：id");
    const unknownTool = await test.call("fa_nothing", {});
    expect(unknownTool.status).toBe("invalid_input");
  });

  it("每次写入在动态里记一条：来源是助手，带着依据", async () => {
    const deal = createProject(test, "room-log", "看动态的项目");
    await test.call("fa_create", {
      resource: "deal_todos", fields: { title: "带依据的待办", deadline: "2026-11-28T06:00:00Z" },
    }, projectCaller("room-log"));
    const log = test.db.get(sql`select source, resource, action, evidence from fa_ext_activity_log
      where resource = 'deal_todos' and deal_id = ${String(deal.id)} order by rowid desc limit 1`) as { source: string; evidence: string };
    expect(log.source).toBe("agent");
    expect(JSON.parse(log.evidence)).toMatchObject({ kind: "agent_run", session_id: "session-project", prompt: "把这个项目的待办标完成" });
  });

  it("改项目的简称时，项目房间和房间状态里的名字一起改。没改简称时不碰房间", async () => {
    const deal = createProject(test, "room-rename", "原来的名字");
    await test.call("fa_update", { resource: "deals", id: deal.id, fields: { highlights: "只改简介" } });
    expect(test.roomCalls.renamed).toEqual([]);
    await test.call("fa_update", { resource: "deals", id: deal.id, fields: { short_name: "新的名字" } });
    expect(test.service.get("deals", String(deal.id)).short_name).toBe("新的名字");
    expect(test.roomCalls.upserted.at(-1)).toEqual({ id: "room-rename", title: "新的名字" });
    expect(test.roomCalls.renamed).toEqual([{ roomId: "room-rename", title: "新的名字" }]);
  });
});
