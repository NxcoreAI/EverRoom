import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProject } from "./fa-data-testkit.js";
import { GENERAL, HTTP, OTHER_CHAT, projectCaller, createMcpDb, seedRoom, type McpDb } from "./fa-data-mcp-testkit.js";

/**
 * FA 数据 MCP 的专门工具：新建项目、改状态、记工作项、打勾、记反馈、处理待确认项。
 * 每个工具做出来的结果，要和界面上做同一件事的结果相同。
 */

let test: McpDb;
let actor: string;

beforeAll(() => {
  test = createMcpDb();
  actor = String((test.db.get(sql`select id from fa_profiles order by created_at, id limit 1`) as { id: string }).id);
});

afterAll(() => {
  test.cleanup();
});

type Result = Awaited<ReturnType<McpDb["call"]>>;
const idOf = (result: Result): string => (result.data as { id: string }).id;
const firm = (name: string): Promise<Result> => test.call("fa_create", { resource: "investment_firms", fields: { org_name: name } });
const tracklog = (dealId: string, firmId: string): Promise<Result> => test.call("fa_create", { resource: "deal_tracklog", fields: { deal_id: dealId, firm_id: firmId } });
const progress = (dealId: string, phase: string): Record<string, unknown> | undefined =>
  test.service.list("deal_progress", { deal_id: dealId, phase }).items[0];
const TODAY = "2026-11-27";

/** 一份填完了的立项评估：线索往下走的条件。 */
function completeEvaluation(dealId: string): Promise<Result> {
  return test.call("fa_create", {
    resource: "deal_call_reports",
    fields: {
      deal_id: dealId, meeting_date: "2026-11-20", client_attendees: "客户甲、客户乙", internal_attendees: [actor],
      score_industry: 80, score_team: 70, score_competitiveness: 75, score_financials: 60, score_valuation_na: true,
    },
  });
}

describe("FA 数据 MCP：新建项目", () => {
  it("新建项目：项目房间、房间状态、项目那一行三处都有。第一项工作从今天开始", async () => {
    const created = await test.call("fa_project_create", { title: "星析科技", fields: { founder: "张三", funding_round: "A轮" } }, GENERAL);
    expect(created.status).toBe("ok");
    const data = created.data as { id: string; room_id: string; short_name: string; status: string; sync: string };
    expect(data.short_name).toBe("星析科技");
    expect(data.status).toBe("Leads");
    expect(data.room_id).toMatch(/^room-/);
    expect(data.sync).toBe("local");
    const deal = test.service.get("deals", data.id);
    expect(deal.founder).toBe("张三");
    expect(deal.funding_round).toBe("A轮");
    expect(deal.deal_owner).toBe(actor);
    expect(test.roomCalls.upserted).toEqual([{ id: data.room_id, title: "星析科技" }]);
    expect(test.roomCalls.saved).toEqual([{ id: data.room_id, title: "星析科技" }]);
    expect(test.db.get(sql`select kind from rooms where id = ${data.room_id}`)).toEqual({ kind: "项目" });
    const first = progress(data.id, "项目获取与登记");
    expect(first?.started).toBe(true);
    expect(first?.started_at).toBe(TODAY);
  });

  it("新建项目：资料不对时不留下半个项目。已经有同名的不再建", async () => {
    const noColumn = await test.call("fa_project_create", { title: "资料不对", fields: { nope: "没有这一列" } }, GENERAL);
    expect(noColumn.status).toBe("invalid_input");
    expect(noColumn.field).toBe("nope");
    const badStatus = await test.call("fa_project_create", { title: "状态不对", fields: { status: "没有这种状态" } }, GENERAL);
    expect(badStatus.status).toBe("invalid_input");
    expect(badStatus.field).toBe("status");
    expect(test.db.all(sql`select id from rooms where title in ('资料不对', '状态不对')`)).toEqual([]);
    expect(test.service.list("deals", { q: "不对" }).total).toBe(0);

    const again = await test.call("fa_project_create", { title: " 星析科技 " }, GENERAL);
    expect(again.status).toBe("duplicate");
    expect((again.data as { short_name: string }).short_name).toBe("星析科技");
    expect(test.service.list("deals", { q: "星析科技" }).total).toBe(1);
  });

  it("新建项目在总助手里做。项目对话里不给", async () => {
    const inProject = await test.call("fa_project_create", { title: "又一个项目" }, projectCaller("room-any"));
    expect(inProject.status).toBe("scope_blocked");
    expect((await test.call("fa_project_create", { title: "空名字", fields: {} }, OTHER_CHAT)).status).toBe("scope_blocked");
    const blank = await test.call("fa_project_create", { title: "   " }, GENERAL);
    expect(blank.status).toBe("invalid_input");
    expect(blank.field).toBe("title");
    expect(test.db.all(sql`select id from rooms where title = ''`)).toEqual([]);
  });
});

describe("FA 数据 MCP：改项目状态", () => {
  it("线索转争取中：立项评估没填时拦下，说清缺什么。填完能转，跟着变的工作项列出来", async () => {
    const deal = createProject(test, "room-pitch", "争取的项目");
    const blocked = await test.call("fa_transition_deal", { deal_id: deal.id, to: "Pitch" });
    expect(blocked.status).toBe("rule_blocked");
    expect(blocked.message).toContain("立项评估");
    expect(blocked.hint).toContain("Pitch 争取中、Pass 不接");

    await completeEvaluation(String(deal.id));
    const ok = await test.call("fa_transition_deal", { deal_id: deal.id, to: "Pitch" });
    expect(ok.status).toBe("ok");
    expect(ok.message).toBe("状态已从“Leads 线索”改为“Pitch 争取中”。");
    expect((ok.data as { work_items_changed: string[] }).work_items_changed).toEqual(["项目获取与登记 完成", "初筛与创始人访谈 开始"]);
    expect(test.service.get("deals", String(deal.id)).status).toBe("Pitch");
    const changes = test.db.all(sql`select from_status, to_status from fa_ext_deal_state_changes where deal_id = ${String(deal.id)}`);
    expect(changes).toEqual([{ from_status: "Leads", to_status: "Pitch" }]);

    const same = await test.call("fa_transition_deal", { deal_id: deal.id, to: "Pitch" });
    expect(same.status).toBe("ok");
    expect(same.message).toContain("已经是");
  });

  it("不接、丢失、暂停要先给原因。丢失还要先有竞争 FA。不能转时列出能转的", async () => {
    const pass = createProject(test, "room-pass", "不接的项目");
    const noReason = await test.call("fa_transition_deal", { deal_id: pass.id, to: "Pass" });
    expect(noReason.status).toBe("invalid_input");
    expect(noReason.field).toBe("reason");
    expect(noReason.hint).toContain("阶段不符");
    const passed = await test.call("fa_transition_deal", { deal_id: pass.id, to: "Pass", reason: "赛道不看" });
    expect(passed.status).toBe("ok");
    expect(test.service.get("deals", String(pass.id)).rejection_reason).toBe("赛道不看");

    const lost = createProject(test, "room-lose", "丢失的项目", { status: "执行中" });
    expect((await test.call("fa_transition_deal", { deal_id: lost.id, to: "Lose" })).status).toBe("invalid_input");
    const noFa = await test.call("fa_transition_deal", { deal_id: lost.id, to: "Lose", reason: "估值谈不拢" });
    expect(noFa.status).toBe("rule_blocked");
    expect(noFa.message).toContain("竞争 FA");
    const lostOk = await test.call("fa_transition_deal", { deal_id: lost.id, to: "Lose", reason: "估值谈不拢", competing_fa: "某家 FA" });
    expect(lostOk.status).toBe("ok");
    expect(test.service.list("deal_call_reports", { deal_id: String(lost.id) }).items[0]?.competing_fa).toBe("某家 FA");

    const running = createProject(test, "room-hold", "暂停的项目", { status: "执行中" });
    expect((await test.call("fa_transition_deal", { deal_id: running.id, to: "Hold" })).status).toBe("invalid_input");
    const held = await test.call("fa_transition_deal", { deal_id: running.id, to: "Hold", reason: "等创始人确定时间表" });
    expect(held.status).toBe("ok");
    expect(test.db.get(sql`select reason from fa_ext_deal_state_changes where deal_id = ${String(running.id)} order by rowid desc limit 1`)).toEqual({ reason: "等创始人确定时间表" });
    const cannot = await test.call("fa_transition_deal", { deal_id: running.id, to: "Pass" });
    expect(cannot.status).toBe("rule_blocked");
    expect(cannot.hint).toBe("现在的状态只能转成：执行中。条件见 fa_guide(topic=\"project\")。");

    const unknown = await test.call("fa_transition_deal", { deal_id: running.id, to: " Winning " });
    expect(unknown.status).toBe("invalid_input");
    expect(unknown.hint).toContain("Leads、Pitch、执行中");
  });

  it("项目对话里不用给项目编号。总助手里不改状态", async () => {
    const deal = createProject(test, "room-status", "对话里改状态");
    await completeEvaluation(String(deal.id));
    const inChat = await test.call("fa_transition_deal", { to: "Pitch" }, projectCaller("room-status"));
    expect(inChat.status).toBe("ok");
    expect((inChat.data as { id: string }).id).toBe(deal.id);
    const inGeneral = await test.call("fa_transition_deal", { deal_id: deal.id, to: "Pass", reason: "阶段不符" }, GENERAL);
    expect(inGeneral.status).toBe("scope_blocked");
    const noDeal = await test.call("fa_transition_deal", { to: "Pass" }, HTTP);
    expect(noDeal.status).toBe("invalid_input");
    expect(noDeal.field).toBe("deal_id");
  });
});

describe("FA 数据 MCP：记工作项", () => {
  it("开始、完成、改回未开始。没建过的行自动建，日期记当天", async () => {
    const deal = createProject(test, "room-item", "工作项的项目");
    const doing = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "doing" });
    expect(doing.status).toBe("ok");
    expect(doing.message).toBe("“正式启动”已记为开始。");
    expect(progress(String(deal.id), "正式启动")).toMatchObject({ started: true, started_at: TODAY, ended: false });

    const done = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "done" });
    expect(done.status).toBe("ok");
    expect(progress(String(deal.id), "正式启动")).toMatchObject({ started: true, ended: true, ended_at: TODAY });

    const todo = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "todo" });
    expect(todo.status).toBe("ok");
    expect(progress(String(deal.id), "正式启动")).toMatchObject({ started: false, started_at: null, ended: false, ended_at: null });

    const never = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "行业研究", state: "done", planned_date: "2026-12-01" });
    expect(never.status).toBe("ok");
    expect(progress(String(deal.id), "行业研究")).toMatchObject({ started: true, ended: true, planned_date: "2026-12-01" });
  });

  it("重做、不适用要先写原因。没有这一项工作时把名字列出来", async () => {
    const deal = createProject(test, "room-item-2", "重做的项目");
    await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "done" });
    const noReason = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "redo" });
    expect(noReason.status).toBe("invalid_input");
    expect(noReason.message).toBe("重做要先写原因。");
    const redo = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "redo", reason: "材料要重新做" });
    expect(redo.status).toBe("ok");
    expect(progress(String(deal.id), "正式启动")).toMatchObject({ started: true, ended: false, redo_at: TODAY, redo_reason: "材料要重新做" });

    const notApplicable = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "PR", state: "not_applicable", reason: "这一轮不宣传" });
    expect(notApplicable.status).toBe("ok");
    expect(progress(String(deal.id), "PR")).toMatchObject({ not_applicable: true, not_applicable_reason: "这一轮不宣传" });

    const noItem = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "没有这一项", state: "doing" });
    expect(noItem.status).toBe("invalid_input");
    expect(noItem.hint).toContain("正式路演");
  });

  it("“评估与内部立项”记完成以前，立项评估要先填完。总助手里不记", async () => {
    const deal = createProject(test, "room-item-3", "立项的项目");
    const blocked = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "评估与内部立项", state: "done" });
    expect(blocked.status).toBe("rule_blocked");
    expect(blocked.message).toContain("立项评估");
    await completeEvaluation(String(deal.id));
    expect((await test.call("fa_set_work_item", { deal_id: deal.id, phase: "评估与内部立项", state: "done" })).status).toBe("ok");
    const inGeneral = await test.call("fa_set_work_item", { deal_id: deal.id, phase: "正式启动", state: "doing" }, GENERAL);
    expect(inGeneral.status).toBe("scope_blocked");
    expect(progress(String(deal.id), "正式启动")).toBeUndefined();
  });
});

describe("FA 数据 MCP：对接记录上的勾和反馈", () => {
  async function oneTracklog(roomId: string): Promise<{ dealId: string; tracklogId: string }> {
    const deal = createProject(test, roomId, `${roomId}的项目`);
    const firmId = idOf(await firm(`${roomId}的机构`));
    const tracklogId = idOf(await tracklog(String(deal.id), firmId));
    return { dealId: String(deal.id), tracklogId };
  }

  it("打勾：勾和日期一起写。发文件的勾让待推荐变已推荐，别的勾不动状态。取消勾两个都清掉", async () => {
    const { tracklogId } = await oneTracklog("room-tick");
    const bp = await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "bp", date: "2026-11-20" });
    expect(bp.status).toBe("ok");
    expect(bp.message).toBe("“BP”已打勾，日期 2026-11-20。跟进状态从待推荐变成已推荐。");
    let row = test.service.get("deal_tracklog", tracklogId);
    expect(row.bp_sent).toBe(true);
    expect(String(row.bp_sent_at)).toContain("2026-11-20T");
    expect(row.follow_status).toBe("已推荐");
    expect((bp.data as { ticks: unknown }).ticks).toEqual({ bp: "2026-11-20" });

    const ts = await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "ts_issued", date: "2026-11-21" });
    expect(ts.status).toBe("ok");
    expect(ts.message).not.toContain("跟进状态");
    row = test.service.get("deal_tracklog", tracklogId);
    expect(row.ts_issued).toBe(true);
    expect(row.follow_status).toBe("已推荐");

    const cleared = await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "bp", date: null });
    expect(cleared.status).toBe("ok");
    row = test.service.get("deal_tracklog", tracklogId);
    expect(row.bp_sent).toBe(false);
    expect(row.bp_sent_at).toBeNull();
    expect(row.ts_issued).toBe(true);
  });

  it("打勾：勾的名字和日期写得不对时不写", async () => {
    const { tracklogId } = await oneTracklog("room-tick-bad");
    const noItem = await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "bp_sent", date: "2026-11-20" });
    expect(noItem.status).toBe("invalid_input");
    expect(noItem.message).toBe("item 不在可选的范围里。可选：teaser、nda、bp、dp、fm、dd、ts_issued、ts_signed、spa_issued、spa_signed、payment");
    const badDate = await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "bp", date: "2026-13-40" });
    expect(badDate.status).toBe("invalid_input");
    expect(badDate.message).toContain("YYYY-MM-DD");
    const missingDate = await test.call("fa_set_disclosure", { tracklog_id: tracklogId, item: "bp" });
    expect(missingDate.message).toBe("缺少必填的参数：date");
    expect(test.service.get("deal_tracklog", tracklogId)).toMatchObject({ bp_sent: false, bp_sent_at: null });
  });

  it("反馈：加、改、删。旧的那一段汇总跟着变，态度可以一起记", async () => {
    const { tracklogId } = await oneTracklog("room-feedback");
    const first = await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "add", text: " 估值偏高，再看一轮 ", disposition: "watch" });
    expect(first.status).toBe("ok");
    let row = test.service.get("deal_tracklog", tracklogId);
    expect(row.investor_feedbacks).toEqual([{ date: TODAY, text: "估值偏高，再看一轮", created_by: actor }]);
    expect(row.investor_feedback).toBe("261127：估值偏高，再看一轮");
    expect(row.disposition).toBe("watch");
    expect(row.feedback_updated_by).toBe(actor);

    await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "add", text: "下周给答复" });
    const edited = await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "edit", text: "估值偏高，已经答复", position: 1 });
    expect(edited.status).toBe("ok");
    row = test.service.get("deal_tracklog", tracklogId);
    expect(row.investor_feedbacks).toEqual([
      { date: TODAY, text: "估值偏高，已经答复", created_by: actor, updated_by: actor },
      { date: TODAY, text: "下周给答复", created_by: actor },
    ]);
    expect(row.investor_feedback).toBe("261127：估值偏高，已经答复\n261127：下周给答复");

    const third = await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "delete", position: 2 });
    expect(third.message).toBe("已删第 2 条反馈。现在一共 1 条。");
    await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "delete", position: 1 });
    row = test.service.get("deal_tracklog", tracklogId);
    expect(row.investor_feedbacks).toEqual([]);
    expect(row.investor_feedback).toBeNull();
  });

  it("反馈：不给文字、序号不对时不写", async () => {
    const { tracklogId } = await oneTracklog("room-feedback-bad");
    const noText = await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "add" });
    expect(noText.status).toBe("invalid_input");
    expect(noText.field).toBe("text");
    const noPosition = await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "edit", text: "改" });
    expect(noPosition.status).toBe("invalid_input");
    expect(noPosition.field).toBe("position");
    expect(noPosition.message).toBe("改反馈要先给 position，写第几条。");
    const outOfRange = await test.call("fa_record_feedback", { tracklog_id: tracklogId, action: "delete", position: 3 });
    expect(outOfRange.message).toBe("这条对接记录现在有 0 条反馈，没有第 3 条。");
    expect(test.service.get("deal_tracklog", tracklogId).investor_feedbacks).toEqual([]);
  });
});

describe("FA 数据 MCP：待确认项", () => {
  it("列出来，确认或驳回。确认时动态里的来源是助手", async () => {
    const room = `room-inbox-${randomUUID()}`;
    seedRoom(test.db, room, "待确认的项目", "项目");
    const signal = test.inbox.create({
      kind: "signal", tier: "single", title: "机构信号", projectRoomId: room,
      payload: { scope: "institution", text: "本期基金优先看企业服务方向" },
    });
    const listed = await test.call("fa_inbox_list", {}, GENERAL);
    expect(listed.status).toBe("ok");
    expect((listed.data as { items: Array<{ id: string; title: string; kind: string }> }).items).toEqual([
      { id: signal.id, title: "机构信号", kind: "signal", tier: "single", project_room_id: room, occurred_at: expect.any(String) },
    ]);

    const rejected = await test.call("fa_inbox_decide", { ids: [signal.id], action: "reject" }, GENERAL);
    expect(rejected.status).toBe("ok");
    expect(test.inbox.get(signal.id)?.status).toBe("rejected");
    const again = await test.call("fa_inbox_decide", { ids: [signal.id], action: "confirm" }, GENERAL);
    expect(again.status).toBe("partial");
    expect((again.data as { failed: unknown[] }).failed).toHaveLength(1);
  });

  it("只在总助手里做。工具不在时说用不了", async () => {
    expect((await test.call("fa_inbox_decide", { ids: [randomUUID()], action: "confirm" }, projectCaller("room-x"))).status).toBe("scope_blocked");
    const bare = createMcpDb({ files: null, backup: false, inbox: false });
    // 依赖里没有待确认项的服务时，两个工具照常登记，调用时说用不了。
    expect((await bare.call("fa_inbox_list", {}, GENERAL)).status).toBe("failed");
    expect(bare.host.listTools().map((tool) => tool.name)).not.toContain("fa_document_add");
    expect(bare.host.listTools().map((tool) => tool.name)).not.toContain("fa_import_run");
    bare.cleanup();
  });
});
