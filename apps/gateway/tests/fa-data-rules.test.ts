import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { actorOf } from "../src/modules/fa-data/actor.js";
import { codeOf, createFaDataDb, createProject, fieldOf, type FaDataDb } from "./fa-data-testkit.js";

let test: FaDataDb;
let actor: string;

const OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FIRM_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FIRM_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONTACT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NOW = "2026-11-27T03:00:00.000Z";

beforeAll(() => {
  test = createFaDataDb();
  actor = String((test.db.get(sql`select id from fa_profiles`) as { id: string }).id);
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

const tracklog = (dealId: string, firmId: string): FaRow | undefined =>
  test.service.list("deal_tracklog", { deal_id: dealId, firm_id: firmId }).items[0];
const changes = (resource: string, recordId: string): FaRow[] =>
  test.db.all(sql`select * from fa_ext_activity_log where resource = ${resource} and record_id = ${recordId} order by rowid`) as FaRow[];

/** 一份填完了的立项评估。 */
function completeEvaluation(dealId: string): FaRow {
  return {
    deal_id: dealId,
    client_attendees: "沈屹",
    internal_attendees: [actor],
    score_industry: 4,
    score_team: 4.5,
    score_competitiveness: 3.5,
    score_financials: 3,
    score_valuation: 4,
  };
}

const offset = (hours: number): string => new Date(new Date(NOW).getTime() + hours * 3_600_000).toISOString();

describe("FA 内容区规则：改项目状态", () => {
  it("不接不用选原因：直接改就成，状态变更里不记理由；一起给了原因才照记", () => {
    const deal = createProject(test, "proj-pass", "不接的项目");
    const id = String(deal.id);

    const saved = test.service.update("deals", id, { status: "Pass" });
    expect(saved.status).toBe("Pass");
    const stateChanges = test.service.list("deal_state_changes", { deal_id: id }).items;
    expect(stateChanges).toHaveLength(1);
    expect(stateChanges[0]).toMatchObject({ from_status: "Leads", to_status: "Pass", reason: "" });

    const withReason = createProject(test, "proj-pass-2", "写了原因的不接");
    const rid = String(withReason.id);
    expect(test.service.update("deals", rid, { status: "Pass", rejection_reason: "赛道不看" }).status).toBe("Pass");
    expect(test.service.list("deal_state_changes", { deal_id: rid }).items[0]).toMatchObject({ to_status: "Pass", reason: "赛道不看" });
  });

  it("线索往下走之前，立项评估要填完；差哪几样在报错里说清楚", () => {
    const deal = createProject(test, "proj-evaluation", "要评估的项目");
    const id = String(deal.id);

    const none = attempt(() => test.service.update("deals", id, { status: "Pitch" }));
    expect(codeOf(none)).toBe("rule_blocked");
    expect(fieldOf(none)).toBe("deal_call_reports");
    expect((none as Error).message).toContain("立项评估还没有填");

    test.service.create("deal_call_reports", { deal_id: id, internal_attendees: [actor], score_industry: 4, score_valuation_na: true });
    const partial = attempt(() => test.service.update("deals", id, { status: "Pitch" }));
    expect(codeOf(partial)).toBe("rule_blocked");
    expect((partial as Error).message).toContain("客户参会人");
    expect((partial as Error).message).toContain("评分 team");
    expect((partial as Error).message).not.toContain("valuation");
    expect(test.service.get("deals", id).status).toBe("Leads");

    // 预期融资、估值、纪要不在检查范围里。
    const reportId = String(test.service.list("deal_call_reports", { deal_id: id }).items[0]!.id);
    test.service.update("deal_call_reports", reportId, completeEvaluation(id));
    expect(test.service.update("deals", id, { status: "Pitch" }).status).toBe("Pitch");
  });

  it("标为丢失：线索不能标；不要求竞争 FA 和原因，直接改就成，不编理由", () => {
    const lead = createProject(test, "proj-lose-lead", "线索不能丢");
    const fromLead = attempt(() => test.service.update("deals", String(lead.id), { status: "Lose" }));
    expect(codeOf(fromLead)).toBe("rule_blocked");
    expect(fieldOf(fromLead)).toBe("status");

    // 没有立项评估、没有竞争 FA、没写原因：直接标为丢失，状态变更里不留理由
    const pitch = createProject(test, "proj-lose", "要丢的项目", { status: "Pitch" });
    const id = String(pitch.id);
    expect(test.service.update("deals", id, { status: "Lose" }).status).toBe("Lose");
    expect(test.service.list("deal_state_changes", { deal_id: id }).items[0]).toMatchObject({ from_status: "Pitch", to_status: "Lose", reason: "" });

    // 撤回：不指定退到哪，按改成 Lose 以前的状态回去（这个是从 Pitch 标的，就回 Pitch）
    expect(test.service.update("deals", id, { status: "执行中" }).status).toBe("Pitch");
    expect(test.service.list("deal_state_changes", { deal_id: id }).items.map((row) => [row.from_status, row.to_status])).toEqual([["Lose", "Pitch"], ["Pitch", "Lose"]]);

    // 原因和竞争 FA 一起给也照记
    const second = createProject(test, "proj-lose-2", "写了原因的项目", { status: "Pitch" });
    const sid = String(second.id);
    test.service.create("deal_call_reports", { deal_id: sid, competing_fa: "某某资本" });
    expect(test.service.update("deals", sid, { status: "Lose", lose_reason: "估值谈不拢" }).status).toBe("Lose");
    expect(test.service.list("deal_state_changes", { deal_id: sid }).items[0]).toMatchObject({ to_status: "Lose", reason: "估值谈不拢" });
  });

  it("改成同样的状态不算变更，不留状态变更；不在八种里的状态拦下", () => {
    const deal = createProject(test, "proj-same", "原样", { status: "Pitch" });
    const id = String(deal.id);
    test.service.update("deals", id, { status: "Pitch" });
    expect(test.service.list("deal_state_changes", { deal_id: id }).total).toBe(0);
    expect(fieldOf(attempt(() => test.service.update("deals", id, { status: "拟接触" })))).toBe("status");
  });
});

describe("FA 内容区规则：不是项目成员不能改这个项目", () => {
  it("既不在团队里、也不是创建人的人，改这个项目和它下面的记录，都报“权限不足”；项目不在才报“不存在”；读不受限", () => {
    const deal = createProject(test, "proj-private", "别人的项目");
    const id = String(deal.id);
    const item = test.service.create("deal_progress", { deal_id: id, phase: "管理层访谈" });
    // 把当前用户移出团队，创建人也换成别人。
    test.service.update("deals", id, { team_members: [OTHER] });
    test.db.run(sql`update fa_projects set deal_owner = ${OTHER}, created_by = ${OTHER}, updated_by = ${OTHER} where id = ${id}`);

    // 最后一项就是用户点状态圆点的那一下：改一条已经有了的工作项。
    const writes = [
      () => test.service.update("deals", id, { highlights: "改一下" }),
      () => test.service.create("deal_todos", { deal_id: id, title: "新待办", deadline: NOW }),
      () => test.service.create("deal_progress", { deal_id: id, phase: "正式启动" }),
      () => test.service.update("deal_progress", String(item.id), { started: true }),
      () => test.service.remove("deals", id),
    ];
    for (const write of writes) {
      const denied = attempt(write);
      expect(codeOf(denied), String(write)).toBe("forbidden");
      expect((denied as Error).message, String(write)).toBe("权限不足");
    }
    // 项目不在才报“不存在”。
    const noProject = attempt(() => test.service.create("deal_todos", { deal_id: "00000000-0000-4000-8000-000000000000", title: "新待办", deadline: NOW }));
    expect(codeOf(noProject)).toBe("record_not_found");
    // 读不受限。
    expect(test.service.list("deal_todos", { deal_id: id }).total).toBe(0);
    expect(test.service.get("deals", id).highlights).toBeNull();
    expect(test.service.get("deal_progress", String(item.id)).started).toBe(false);
    // 回到团队里就能改。
    test.db.run(sql`update fa_projects set team_members = ${JSON.stringify([actor, OTHER])} where id = ${id}`);
    expect(test.service.update("deal_progress", String(item.id), { started: true }).started).toBe(true);
  });

  it("负责人即使不在团队里，仍然能改这个项目和它下面的记录（线上版负责人是一等身份，导入的数据里负责人不一定写在团队里）", () => {
    const deal = createProject(test, "proj-owner", "我负责");
    const id = String(deal.id);
    const me = String(actorOf(test.db as never).personId);
    test.service.update("deals", id, { team_members: [OTHER] });
    test.db.run(sql`update fa_projects set deal_owner = ${me}, created_by = ${OTHER}, updated_by = ${OTHER} where id = ${id}`);
    expect(test.service.update("deal_progress", String(test.service.create("deal_progress", { deal_id: id, phase: "管理层访谈" }).id), { started: true }).started).toBe(true);
    expect(test.service.update("deals", id, { highlights: "负责人改的" }).highlights).toBe("负责人改的");
  });

  it("创建人即使被移出团队，仍然能改这个项目。项目成员、负责人或者创建人，算一个", () => {
    const deal = createProject(test, "proj-creator", "我建的");
    const id = String(deal.id);
    test.service.update("deals", id, { team_members: [OTHER] });
    expect(test.service.update("deals", id, { highlights: "创建人改的" }).highlights).toBe("创建人改的");
    expect(test.service.create("deal_todos", { deal_id: id, title: "新待办", deadline: NOW }).deal_id).toBe(id);
  });

  it("分发记录不记项目编号：按文件找到项目再查成员。文件所在的项目改不了，分发记录就记不了", () => {
    const deal = createProject(test, "proj-private-doc", "别人的文件");
    const id = String(deal.id);
    const document = test.service.create("deal_documents", { deal_id: id, doc_type: "teaser", file_name: "t.pdf", file_url: "fa-file://t" });
    test.service.update("deals", id, { team_members: [OTHER] });
    test.db.run(sql`update fa_projects set deal_owner = ${OTHER}, created_by = ${OTHER}, updated_by = ${OTHER} where id = ${id}`);

    const denied = attempt(() => test.service.create("watermark_logs", { document_id: String(document.id), watermark_text: "x", recipient_type: "firm", firm_id: FIRM_A }));
    expect(codeOf(denied)).toBe("forbidden");
    expect(test.service.list("deal_tracklog", { deal_id: id }).total).toBe(0);
  });
});

describe("FA 内容区规则：新建待办自动建日程", () => {
  it("新建时建一条日程：名称是 DDL-项目简称-待办简称，截止前一小时到截止，地点线上", () => {
    const deal = createProject(test, "proj-todo", "星析科技");
    const id = String(deal.id);
    const todo = test.service.create("deal_todos", { deal_id: id, title: "催续约合同", deadline: offset(48), assignees: [OTHER] });
    expect(todo.calendar_event_id).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/u));
    expect(todo.completed).toBe(false);
    expect(todo.completed_at).toBeNull();

    const event = test.service.get("calendar_events", String(todo.calendar_event_id));
    expect(event).toMatchObject({
      deal_id: id,
      meeting_type: "内部会议",
      meeting_name: "DDL-星析科技-催续约合同",
      custom_meeting_name: "DDL-星析科技-催续约合同",
      start_time: offset(47),
      end_time: offset(48),
      location_type: "线上",
      attendees: [OTHER, actor],
      created_by: actor,
    });
    const log = changes("calendar_events", String(todo.calendar_event_id));
    expect(log.map((row) => [row.source, row.action])).toEqual([["rule", "create"]]);
    expect(log[0]!.evidence).toBeNull();
  });

  it("待办的简称、截止时间、负责人改了，日程跟着改；调用方自己给了日程编号就不自动建", () => {
    const deal = createProject(test, "proj-todo-update", "改待办");
    const id = String(deal.id);
    const todo = test.service.create("deal_todos", { deal_id: id, title: "补材料", deadline: offset(24) });
    const eventId = String(todo.calendar_event_id);

    test.service.update("deal_todos", String(todo.id), { title: "补数据包", deadline: offset(72), assignees: [OTHER] });
    expect(test.service.get("calendar_events", eventId)).toMatchObject({
      meeting_name: "DDL-改待办-补数据包", start_time: offset(71), end_time: offset(72), attendees: [OTHER, actor],
    });

    // 改别的字段不动日程。
    test.service.update("deal_todos", String(todo.id), { description: "只改说明" });
    expect(changes("calendar_events", eventId)).toHaveLength(2);

    const own = test.service.create("calendar_events", {
      deal_id: id, meeting_type: "其他", meeting_name: "自己的日程", start_time: NOW, end_time: offset(1),
    });
    const linked = test.service.create("deal_todos", { deal_id: id, title: "自带日程", deadline: NOW, calendar_event_id: String(own.id) });
    expect(linked.calendar_event_id).toBe(String(own.id));
    expect(test.service.list("calendar_events", { deal_id: id }).total).toBe(2);
  });

  it("勾完成记下完成的时间，取消就清空；删待办先删它自动建的那条日程", () => {
    const deal = createProject(test, "proj-todo-done", "完成");
    const id = String(deal.id);
    const todo = test.service.create("deal_todos", { deal_id: id, title: "收合同", deadline: offset(24) });
    const eventId = String(todo.calendar_event_id);

    expect(test.service.update("deal_todos", String(todo.id), { completed: true }).completed_at).toBe(NOW);
    expect(test.service.update("deal_todos", String(todo.id), { completed: false }).completed_at).toBeNull();

    test.service.remove("deal_todos", String(todo.id));
    expect(test.service.list("calendar_events", { deal_id: id }).total).toBe(0);
    expect(changes("calendar_events", eventId).map((row) => [row.source, row.action])).toEqual([["rule", "create"], ["rule", "delete"]]);
  });
});

describe("FA 内容区规则：会议带动对接记录自动往前走", () => {
  it("未来的路演记待路演，已经开始的路演记已路演；新建的那一行优先级是高，日程上的联系人带进去", () => {
    const deal = createProject(test, "proj-roadshow", "路演");
    const id = String(deal.id);
    test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_A, contact_id: CONTACT, meeting_type: "投资人约见公司", meeting_name: "星析科技 · 澜峰资本路演",
      start_time: offset(24), end_time: offset(25),
    });
    test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_B, meeting_type: "投资人约见公司", meeting_name: "已经开完的路演",
      start_time: offset(-25), end_time: offset(-24),
    });
    expect(tracklog(id, FIRM_A)).toMatchObject({ follow_status: "待路演", priority: "高", contact_id: CONTACT, contact_ids: [CONTACT], created_by: actor });
    expect(tracklog(id, FIRM_B)).toMatchObject({ follow_status: "已路演", contact_ids: [] });
    expect(changes("deal_tracklog", String(tracklog(id, FIRM_A)!.id)).map((row) => row.source)).toEqual(["rule"]);
  });

  it("改路演的时间，状态只从待推荐、已推荐、待路演往前走；别的状态不动", () => {
    const deal = createProject(test, "proj-roadshow-move", "改时间");
    const id = String(deal.id);
    const event = test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_A, meeting_type: "投资人约见公司", meeting_name: "路演", start_time: offset(-25), end_time: offset(-24),
    });
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("已路演");

    // 已经是已路演的，改时间也不动：触发器只从待推荐、已推荐、待路演这三个状态往前走。
    test.service.update("calendar_events", String(event.id), { start_time: offset(24), end_time: offset(25) });
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("已路演");
    // 排在将来的路演挪到过去，才从待路演变成已路演。
    test.service.update("deal_tracklog", String(tracklog(id, FIRM_A)!.id), { follow_status: "待路演" });
    test.service.update("calendar_events", String(event.id), { start_time: offset(-24), end_time: offset(-23) });
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("已路演");

    // 人工改成三方尽调中以后，再改日程不动它。
    test.service.update("deal_tracklog", String(tracklog(id, FIRM_A)!.id), { follow_status: "三方尽调中" });
    test.service.update("calendar_events", String(event.id), { start_time: offset(-24), end_time: offset(-23) });
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("三方尽调中");
  });

  it("管理层访谈记持续跟进中，本机构会议记待推荐；再改时不改状态，只把新的联系人补进去，不重复", () => {
    const deal = createProject(test, "proj-visit", "管访");
    const id = String(deal.id);
    const visit = test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_A, meeting_type: "管理层访谈", meeting_name: "管理层访谈", start_time: offset(24), end_time: offset(25),
    });
    const internal = test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_B, contact_id: CONTACT, meeting_type: "本机构约见投资人", meeting_name: "内部会", start_time: offset(24), end_time: offset(25),
    });
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("持续跟进中");
    expect(tracklog(id, FIRM_B)!.follow_status).toBe("待推荐");

    test.service.update("calendar_events", String(internal.id), { contact_id: OTHER });
    expect(tracklog(id, FIRM_B)).toMatchObject({ follow_status: "待推荐", contact_ids: [CONTACT, OTHER] });
    test.service.update("calendar_events", String(internal.id), { meeting_name: "内部会改名" });
    expect(tracklog(id, FIRM_B)!.contact_ids).toEqual([CONTACT, OTHER]);

    // 人工改过的状态，管理层访谈和本机构会议不会把它改回去。
    test.service.update("deal_tracklog", String(tracklog(id, FIRM_A)!.id), { follow_status: "Hold" });
    test.service.update("calendar_events", String(visit.id), { start_time: offset(-25), end_time: offset(-24) });
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("Hold");
  });

  it("不算的日程不动对接记录：没关联项目或机构、不是这三种会议、不带机构的会", () => {
    const deal = createProject(test, "proj-skip", "不算的");
    const id = String(deal.id);
    const base = { start_time: NOW, end_time: offset(1) };
    for (const event of [
      { ...base, deal_id: id, firm_id: FIRM_B, meeting_type: "其他", meeting_name: "别的会" },
      { ...base, deal_id: id, firm_id: null, meeting_type: "投资人约见公司", meeting_name: "没有机构的路演" },
      { ...base, deal_id: null, firm_id: FIRM_B, meeting_type: "管理层访谈", meeting_name: "没有项目的管访" },
    ]) {
      test.service.create("calendar_events", event);
    }
    expect(test.service.list("deal_tracklog", { deal_id: id }).total).toBe(0);
  });

  it("删日程不触发：对接记录不退回去", () => {
    const deal = createProject(test, "proj-event-delete", "删日程");
    const id = String(deal.id);
    const event = test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_A, meeting_type: "投资人约见公司", meeting_name: "路演", start_time: offset(-25), end_time: offset(-24),
    });
    test.service.remove("calendar_events", String(event.id));
    expect(tracklog(id, FIRM_A)!.follow_status).toBe("已路演");
  });

  it("会议的结束时间必须晚于开始时间，新增和修改都查", () => {
    const deal = createProject(test, "proj-event-time", "时间");
    const id = String(deal.id);
    const bad = { deal_id: id, meeting_type: "其他", meeting_name: "时间不对", start_time: offset(2), end_time: offset(2) };
    expect(fieldOf(attempt(() => test.service.create("calendar_events", bad)))).toBe("end_time");
    const event = test.service.create("calendar_events", { ...bad, end_time: offset(3) });
    expect(fieldOf(attempt(() => test.service.update("calendar_events", String(event.id), { end_time: offset(1) })))).toBe("end_time");
  });
});

describe("FA 内容区规则：分发文件带动对接记录打勾", () => {
  function projectWithDocuments(roomId: string): { id: string; teaser: FaRow; bp: FaRow; other: FaRow } {
    const deal = createProject(test, roomId, "分发");
    const id = String(deal.id);
    const document = (doc_type: string) => test.service.create("deal_documents", { deal_id: id, doc_type, file_name: `${doc_type}.pdf`, file_url: `fa-file://${doc_type}` });
    return { id, teaser: document("teaser"), bp: document("bp"), other: document("other") };
  }

  it("把 Teaser 发给一家机构：没有对接记录就建一行，记已推荐，Teaser 打勾并记日期", () => {
    const { id, teaser } = projectWithDocuments("proj-wm-new");
    test.service.create("watermark_logs", { document_id: String(teaser.id), watermark_text: "仅供澜峰资本参考", recipient_type: "firm", firm_id: FIRM_A, contact_id: CONTACT });
    expect(tracklog(id, FIRM_A)).toMatchObject({
      follow_status: "已推荐", priority: "高", teaser_sent: true, teaser_sent_at: NOW, bp_sent: false, bp_sent_at: null, contact_ids: [CONTACT],
    });
    expect(changes("deal_tracklog", String(tracklog(id, FIRM_A)!.id))[0]).toMatchObject({ source: "rule", action: "create" });
  });

  it("已经有记录时：勾上，日期原来有就保留；跟进状态只把待推荐改成已推荐；联系人补进去不重复", () => {
    const { id, teaser, bp, other } = projectWithDocuments("proj-wm-existing");
    test.service.create("deal_tracklog", { deal_id: id, firm_id: FIRM_A, teaser_sent: true, teaser_sent_at: "2026-11-20T08:00:00.000Z", follow_status: "已路演" });
    test.service.create("watermark_logs", { document_id: String(teaser.id), watermark_text: "x", recipient_type: "firm", firm_id: FIRM_A, contact_id: CONTACT });
    expect(tracklog(id, FIRM_A)).toMatchObject({ teaser_sent: true, teaser_sent_at: "2026-11-20T08:00:00.000Z", follow_status: "已路演", bp_sent: false, contact_ids: [CONTACT] });

    const waiting = test.service.create("deal_tracklog", { deal_id: id, firm_id: FIRM_B });
    test.service.create("watermark_logs", { document_id: String(bp.id), watermark_text: "x", recipient_type: "firm", firm_id: FIRM_B, contact_id: CONTACT });
    test.service.create("watermark_logs", { document_id: String(bp.id), watermark_text: "x", recipient_type: "firm", firm_id: FIRM_B, contact_id: CONTACT });
    expect(tracklog(id, FIRM_B)).toMatchObject({ bp_sent: true, bp_sent_at: NOW, follow_status: "已推荐", teaser_sent: false, contact_ids: [CONTACT] });
    expect(String(waiting.id)).toBe(String(tracklog(id, FIRM_B)!.id));

    // 别的类型的文件发给已有记录的机构：什么都不改，也不多记。这条记录一共两条活动：人工建的那条，规则打勾的那条。
    test.service.create("watermark_logs", { document_id: String(other.id), watermark_text: "x", recipient_type: "firm", firm_id: FIRM_B });
    expect(tracklog(id, FIRM_B)).toMatchObject({ bp_sent: true, teaser_sent: false, follow_status: "已推荐" });
    expect(changes("deal_tracklog", String(waiting.id)).map((row) => [row.source, row.action])).toEqual([["human", "create"], ["rule", "update"]]);
  });

  it("分发给公司、其他，不动对接记录；文件不在的分发记录不收", () => {
    const { id, teaser } = projectWithDocuments("proj-wm-skip");
    const log = test.service.create("watermark_logs", { document_id: String(teaser.id), watermark_text: "x", recipient_type: "company" });
    test.service.create("watermark_logs", { document_id: String(teaser.id), watermark_text: "x", recipient_type: "other" });
    const missing = attempt(() => test.service.create("watermark_logs", { document_id: "00000000-0000-4000-8000-000000000000", watermark_text: "x", recipient_type: "firm", firm_id: FIRM_A }));
    expect(codeOf(missing)).toBe("record_not_found");
    expect(fieldOf(missing)).toBe("document_id");
    // 把已有的分发记录改指向一个不存在的文件，也不收。
    expect(codeOf(attempt(() => test.service.update("watermark_logs", String(log.id), { document_id: "00000000-0000-4000-8000-000000000000" })))).toBe("record_not_found");
    expect(test.service.list("deal_tracklog", { deal_id: id }).total).toBe(0);
  });
});

describe("FA 内容区规则：活动记录和删项目", () => {
  it("人工改的记一条来源是人工的记录；规则带来的写入单独记，来源是规则", () => {
    const deal = createProject(test, "proj-log", "记录");
    const id = String(deal.id);
    test.service.create("calendar_events", {
      deal_id: id, firm_id: FIRM_A, meeting_type: "管理层访谈", meeting_name: "访谈", start_time: NOW, end_time: offset(1),
    });
    expect(changes("calendar_events", String(test.service.list("calendar_events", { deal_id: id }).items[0]!.id)).map((row) => row.source)).toEqual(["human"]);
    const tracklogId = String(tracklog(id, FIRM_A)!.id);
    const log = changes("deal_tracklog", tracklogId)[0]!;
    expect(log).toMatchObject({ source: "rule", action: "create", deal_id: id, actor_id: actor });
    expect(JSON.parse(String(log.changes))).toEqual([{ field: "follow_status", before: null, after: "持续跟进中" }]);
  });

  it("按项目取活动记录：这个项目的记录都在，按时间倒序；别的项目的不混进来", () => {
    const a = createProject(test, "proj-log-a", "甲");
    const b = createProject(test, "proj-log-b", "乙");
    test.service.update("deals", String(a.id), { highlights: "改甲" });
    test.service.update("deals", String(a.id), { highlights: "再改甲" });
    test.service.update("deals", String(b.id), { highlights: "改乙" });
    const page = test.service.list("activity_log", { deal_id: String(a.id) });
    // 新建项目时规则自动开了第一项工作，所以多一条来源是规则的记录，它比项目自己那条早一步写下。
    expect(page.total).toBe(4);
    expect(page.items.map((row) => [row.resource, row.action, row.source])).toEqual([
      ["deals", "update", "human"], ["deals", "update", "human"], ["deals", "create", "human"], ["deal_progress", "create", "rule"],
    ]);
  });

  it("删项目：它下面的各张表一起删，扩展表的行也清；别的项目不受影响，活动记录留着", () => {
    const deal = createProject(test, "proj-cascade", "要删的项目", { status: "Pass", rejection_reason: "阶段不符" });
    const keep = createProject(test, "proj-keep", "留下的项目");
    const id = String(deal.id);
    const progress = test.service.create("deal_progress", { deal_id: id, phase: "正式启动", planned_date: "2026-12-01" });
    const progressId = String(progress.id);
    const tracked = test.service.create("deal_tracklog", { deal_id: id, firm_id: FIRM_A, next_action: "发数据室清单" });
    const tracklogId = String(tracked.id);
    test.service.create("deal_call_reports", { deal_id: id });
    test.service.create("deal_closings", { deal_id: id, firm_id: FIRM_A });
    const document = test.service.create("deal_documents", { deal_id: id, doc_type: "teaser", file_name: "t.pdf", file_url: "fa-file://t" });
    test.service.create("watermark_logs", { document_id: String(document.id), watermark_text: "x", recipient_type: "firm", firm_id: FIRM_A });
    test.service.create("deal_roadshow_summaries", { deal_id: id, week_start: "2026-11-23" });
    test.service.create("deal_todos", { deal_id: id, title: "待办", deadline: offset(24) });
    const kept = test.service.create("deal_progress", { deal_id: String(keep.id), phase: "正式启动", planned_date: "2026-12-05" });

    test.service.remove("deals", id);
    for (const table of ["fa_deal_progress", "fa_deal_tracklog", "fa_deal_call_reports", "fa_deal_closings", "fa_calendar_events", "fa_deal_documents", "fa_deal_roadshow_summaries", "fa_deal_todos", "fa_ext_deal_state_changes"]) {
      expect((test.db.get(sql`select count(*) as n from ${sql.raw(table)} where deal_id = ${id}`) as { n: number }).n, table).toBe(0);
    }
    // 分发记录没有项目编号这一列，跟着它指向的文件走。
    expect((test.db.get(sql`select count(*) as n from fa_watermark_logs where document_id = ${String(document.id)}`) as { n: number }).n).toBe(0);
    // 扩展表的行跟着基础表走：要删的项目一行扩展行都不剩，留下的那个项目的还在。
    expect(test.db.get(sql`select 1 from fa_ext_deal_progress where record_id = ${progressId}`)).toBeUndefined();
    expect(test.db.get(sql`select 1 from fa_ext_deal_tracklog where record_id = ${tracklogId}`)).toBeUndefined();
    expect(test.db.get(sql`select planned_date from fa_ext_deal_progress where record_id = ${String(kept.id)}`)).toEqual({ planned_date: "2026-12-05" });
    expect(test.service.get("deal_progress", String(kept.id)).phase).toBe("正式启动");
    expect(test.service.list("activity_log", { deal_id: id }).items[0]).toMatchObject({ resource: "deals", action: "delete", source: "human" });
    expect(codeOf(attempt(() => test.service.get("deals", id)))).toBe("record_not_found");
  });

  it("待办标记完成后删除占用的日程，改回未完成时补建回来", () => {
    const deal = createProject(test, "proj-todo-complete-cal", "待办完成项目");
    const dealId = String(deal.id);
    const created = test.service.create("deal_todos", { deal_id: dealId, title: "发送数据室链接", deadline: offset(24) });
    const eventId = String(created.calendar_event_id);
    expect(eventId).toBeTruthy();
    expect(test.service.get("calendar_events", eventId)).toBeTruthy();

    test.service.update("deal_todos", String(created.id), { completed: true });
    expect(test.service.get("deal_todos", String(created.id)).calendar_event_id).toBeNull();
    expect(codeOf(attempt(() => test.service.get("calendar_events", eventId)))).toBe("record_not_found");

    test.service.update("deal_todos", String(created.id), { completed: false });
    const reopened = test.service.get("deal_todos", String(created.id));
    expect(typeof reopened.calendar_event_id).toBe("string");
    expect(test.service.get("calendar_events", String(reopened.calendar_event_id))).toBeTruthy();
  });
});
