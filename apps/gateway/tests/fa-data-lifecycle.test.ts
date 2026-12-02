import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { codeOf, createFaDataDb, createProject, fieldOf, type FaDataDb } from "./fa-data-testkit.js";

/**
 * 项目的八种状态之间怎么转，转过去时工作项跟着怎么变；工作项自己的几条规则。
 * 状态块上的按钮以原型 demo 为准。
 */

let test: FaDataDb;

beforeAll(() => {
  test = createFaDataDb();
});

afterAll(() => {
  test.cleanup();
});

function attempt(step: () => unknown): unknown {
  try {
    step();
    return undefined;
  } catch (caught) {
    return caught;
  }
}

// 接口上的形式：真假是 true 和 false，日期是 YYYY-MM-DD。
const progress = (dealId: string, phase: string): FaRow | null => test.service.list("deal_progress", { deal_id: dealId, phase }).items[0] ?? null;
const states = (dealId: string): string =>
  (test.db.all(sql`select phase, started, ended, not_applicable from fa_deal_progress where deal_id = ${dealId} order by rowid`) as Array<FaRow>)
    .map((row) => `${String(row.phase)}:${row.started ? "s" : ""}${row.ended ? "e" : ""}${row.not_applicable ? "n" : ""}`).join(" ");
const lastChange = (dealId: string): FaRow | null => test.service.list("deal_state_changes", { deal_id: dealId }).items[0] ?? null;

/** 走到争取中：立项评估填完，线索转争取中。 */
function toPitch(roomId: string, title: string): FaRow {
  const deal = createProject(test, roomId, title);
  const id = String(deal.id);
  test.service.create("deal_call_reports", { deal_id: id, client_attendees: "沈屹", internal_attendees: ["我"], score_industry: 4, score_team: 4, score_competitiveness: 3, score_financials: 3, score_valuation: 4 });
  test.service.update("deals", id, { status: "Pitch" });
  return test.service.get("deals", id);
}

/** 在争取中的项目上立项通过。 */
function approve(id: string): void {
  const row = progress(id, "评估与内部立项");
  const values = { deal_id: id, phase: "评估与内部立项", ended: true, ended_at: "2026-11-27" };
  if (row) test.service.update("deal_progress", String(row.id), values);
  else test.service.create("deal_progress", values);
}

describe("FA 内容区：八种状态之间怎么转", () => {
  it("每个项目从线索开始，第一项工作自动在进行中", () => {
    const deal = createProject(test, "life-new", "新项目");
    expect(deal.status).toBe("Leads");
    expect(states(String(deal.id))).toBe("项目获取与登记:s");
  });

  it("线索只能转争取中或不接；线索转争取中以前，立项评估要先填完", () => {
    const deal = createProject(test, "life-leads", "线索");
    const id = String(deal.id);
    for (const status of ["执行中", "Hold", "已交割"]) {
      expect(codeOf(attempt(() => test.service.update("deals", id, { status }))), status).toBe("rule_blocked");
    }
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Lose", lose_reason: "估值谈不拢" })))).toBe("rule_blocked");
    expect(fieldOf(attempt(() => test.service.update("deals", id, { status: "Pitch" })))).toBe("deal_call_reports");
    expect(test.service.get("deals", id).status).toBe("Leads");
  });

  it("线索转争取中：登记记完成，创始人访谈开始，记一条状态变更", () => {
    const deal = toPitch("life-pitch", "争取");
    const id = String(deal.id);
    expect(states(id)).toBe("项目获取与登记:se 初筛与创始人访谈:s");
    expect(lastChange(id)).toMatchObject({ from_status: "Leads", to_status: "Pitch", reason: "" });
    // 以后每一条活动里，规则动过的那一条来源是“规则”。
    const rule = test.db.get(sql`select source from fa_ext_activity_log where resource = 'deal_progress' and deal_id = ${id} order by rowid limit 1`) as { source: string };
    expect(rule.source).toBe("rule");
  });

  it("不接要先选原因，记下原因；不接是终点", () => {
    const deal = createProject(test, "life-pass", "不接");
    const id = String(deal.id);
    expect(fieldOf(attempt(() => test.service.update("deals", id, { status: "Pass" })))).toBe("rejection_reason");
    expect(test.service.update("deals", id, { status: "Pass", rejection_reason: "赛道不看" }).status).toBe("Pass");
    expect(lastChange(id)).toMatchObject({ to_status: "Pass", reason: "赛道不看" });
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Pitch" })))).toBe("rule_blocked");
  });

  it("争取中不能直接暂停；签约启动以前要先立项通过；立项通过就是“评估与内部立项”记了完成", () => {
    const deal = toPitch("life-sign", "签约");
    const id = String(deal.id);
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Hold", transition_note: "等一等" })))).toBe("rule_blocked");
    expect(fieldOf(attempt(() => test.service.update("deals", id, { status: "执行中" })))).toBe("deal_progress");

    // 立项评估没填完，不能立项通过。
    test.service.update("deal_call_reports", String((test.db.get(sql`select id from fa_deal_call_reports where deal_id = ${id}`) as { id: string }).id), { internal_attendees: [] });
    expect(fieldOf(attempt(() => approve(id)))).toBe("deal_call_reports");
    test.service.update("deal_call_reports", String((test.db.get(sql`select id from fa_deal_call_reports where deal_id = ${id}`) as { id: string }).id), { internal_attendees: ["我"] });
    approve(id);
    expect(progress(id, "评估与内部立项")).toMatchObject({ ended: true, ended_at: "2026-11-27" });

    // 原型里争取中没有“不接”这个按钮：转不接要拦下。
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Pass", rejection_reason: "阶段不符" })))).toBe("rule_blocked");

    // 立项通过、已签约：转执行中，正式启动开始，签约日和启动日记上。
    const running = test.service.update("deals", id, { status: "执行中" });
    expect(running.status).toBe("执行中");
    expect(running.fa_signing_date).toBe("2026-11-27");
    expect(running.launch_date).toBe("2026-11-27");
    expect(progress(id, "正式启动")).toMatchObject({ started: true, started_at: "2026-11-27", ended: false });
  });

  it("执行中可以暂停、转等进展、转已交割、标为丢失；暂停要先写原因，原因记在状态变更里", () => {
    const deal = createProject(test, "life-run", "执行", { status: "执行中" });
    const id = String(deal.id);
    expect(fieldOf(attempt(() => test.service.update("deals", id, { status: "Hold" })))).toBe("transition_note");
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Pass", rejection_reason: "阶段不符" })))).toBe("rule_blocked");
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Pitch" })))).toBe("rule_blocked");

    // 说明不是表里的列：存不进项目那一行，只记在状态变更里。
    const held = test.service.update("deals", id, { status: "Hold", transition_note: "创始人决定等 2027 Q1 再启动，预计 2027 Q1 恢复" });
    expect(held.status).toBe("Hold");
    expect(Object.hasOwn(held, "transition_note")).toBe(false);
    expect(lastChange(id)).toMatchObject({ from_status: "执行中", to_status: "Hold", reason: "创始人决定等 2027 Q1 再启动，预计 2027 Q1 恢复" });
    // 暂停以后只能恢复到执行中。
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Follow" })))).toBe("rule_blocked");
    expect(test.service.update("deals", id, { status: "执行中" }).status).toBe("执行中");

    expect(test.service.update("deals", id, { status: "Follow" }).status).toBe("Follow");
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "Hold", transition_note: "x" })))).toBe("rule_blocked");
    expect(test.service.update("deals", id, { status: "执行中" }).status).toBe("执行中");

    test.service.create("deal_call_reports", { deal_id: id, competing_fa: "某机构" });
    expect(test.service.update("deals", id, { status: "Lose", lose_reason: "估值谈不拢" }).status).toBe("Lose");
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "执行中" })))).toBe("rule_blocked");
  });

  it("转已交割：没做完的工作项都记完成，另起一行复盘在进行中；确认复盘就是把它记完成", () => {
    const deal = createProject(test, "life-won", "交割", { status: "执行中" });
    const id = String(deal.id);
    test.service.create("deal_progress", { deal_id: id, phase: "正式路演", started: true, started_at: "2026-11-10" });
    test.service.create("deal_progress", { deal_id: id, phase: "财务模型", not_applicable: true, not_applicable_reason: "客户不给" });

    expect(test.service.update("deals", id, { status: "已交割" }).status).toBe("已交割");
    expect(progress(id, "项目获取与登记")).toMatchObject({ started: true, ended: true, ended_at: "2026-11-27" });
    expect(progress(id, "正式路演")).toMatchObject({ started: true, started_at: "2026-11-10", ended: true, ended_at: "2026-11-27" });
    expect(progress(id, "财务模型")).toMatchObject({ not_applicable: true, ended: false });
    expect(progress(id, "复盘")).toMatchObject({ started: true, started_at: "2026-11-27", ended: false });

    const review = test.service.update("deal_progress", String(progress(id, "复盘")!.id), { ended: true });
    expect(review).toMatchObject({ phase: "复盘", ended: true, ended_at: "2026-11-27" });
    // 已交割是终点。
    expect(codeOf(attempt(() => test.service.update("deals", id, { status: "执行中" })))).toBe("rule_blocked");
  });
});

describe("FA 内容区：工作项的规则", () => {
  it("改成重做要先写原因；记完成时重做清掉", () => {
    const deal = createProject(test, "item-redo", "重做");
    const id = String(deal.id);
    const row = progress(id, "项目获取与登记")!;
    expect(fieldOf(attempt(() => test.service.update("deal_progress", String(row.id), { redo_at: "2026-11-27" })))).toBe("redo_reason");
    const redoing = test.service.update("deal_progress", String(row.id), { redo_at: "2026-11-27", redo_reason: "尽调指出口径不一致" });
    expect(redoing).toMatchObject({ redo_at: "2026-11-27", redo_reason: "尽调指出口径不一致" });
    expect(test.service.update("deal_progress", String(row.id), { ended: true, ended_at: "2026-11-28" })).toMatchObject({ ended: true, ended_at: "2026-11-28", redo_at: null, redo_reason: null });
  });

  it("已完成和不适用不能同时勾上，后勾的把先勾的去掉", () => {
    const deal = createProject(test, "item-na", "不适用");
    const id = String(deal.id);
    const row = progress(id, "项目获取与登记")!;
    expect(test.service.update("deal_progress", String(row.id), { not_applicable: true })).toMatchObject({ not_applicable: true, ended: false });
    expect(test.service.update("deal_progress", String(row.id), { ended: true })).toMatchObject({ not_applicable: false, ended: true });
    expect(test.service.update("deal_progress", String(row.id), { not_applicable: true })).toMatchObject({ not_applicable: true, ended: false, ended_at: null });
    expect(fieldOf(attempt(() => test.service.create("deal_progress", { deal_id: id, phase: "TS", redo_at: "2026-11-27" })))).toBe("redo_reason");
  });
});
