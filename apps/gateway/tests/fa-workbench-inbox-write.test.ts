import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dateInTimezone } from "../src/modules/diary/utils.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import type { FaInboxRow } from "../src/modules/fa-workbench/inbox-types.js";
import { faWorkbenchRoutes } from "../src/modules/fa-workbench/routes.js";
import {
  FA_TEST_ENV,
  FA_TEST_NOW,
  createFaWorkbenchDb,
  seedRoom,
  type FaTestDb,
} from "./fa-workbench-testkit.js";

const PROJECT = "proj-xingxi";
const INSTITUTION = "inst-lanfeng";
const PERSON = "person-wang";
/** 这三个房间在建库以后才建，抄数据时还没有它们。 */
const LATE_PROJECT = "proj-yaotu";
const LATE_INSTITUTION = "inst-qingkui";
const LATE_PERSON = "person-gu";
const OWNER = "李展萍";
const LAST_CONTACT = new Date("2026-11-24T07:00:00Z");

type DraftInput = Parameters<FaInboxService["createFromFeedbackDraft"]>[0];
interface ConfirmWrites {
  feedbackId: string;
  engagementId: string | null;
  taskId: string | null;
  tracklogId: string | null;
  todoId: string | null;
  skipped: Array<{ table: string; reason: string }>;
}

let testDb: FaTestDb;
let inbox: FaInboxService;
let faData: FaDataService;
let actorId: string;
let dealId: string;
let firmId: string;
let contactId: string;

const due = () => new Date(FA_TEST_NOW.getTime() + 86_400_000);
const all = (query: SQL): Array<Record<string, unknown>> => testDb.db.all(query) as Array<Record<string, unknown>>;
const one = (query: SQL): Record<string, unknown> | null => all(query)[0] ?? null;
const count = (table: string, where?: SQL): number => Number(one(
  where ? sql`select count(*) as n from ${sql.raw(table)} where ${where}` : sql`select count(*) as n from ${sql.raw(table)}`,
)!.n);
const tracklogOf = (id: string) => one(sql`select * from fa_deal_tracklog where id = ${id}`);
const extOf = (id: string) => one(sql`select * from fa_ext_deal_tracklog where record_id = ${id}`);
const writesOf = (item: FaInboxRow): ConfirmWrites => inbox.get(item.id)!.writes as unknown as ConfirmWrites;
const businessCounts = () => ({
  engagements: count("fa_engagements"),
  tracklog: count("fa_deal_tracklog"),
  tracklogExt: count("fa_ext_deal_tracklog"),
  todos: count("fa_deal_todos"),
  events: count("fa_calendar_events"),
  activity: count("fa_ext_activity_log"),
  tasks: count("room_local_actions"),
  facts: count("room_entity_facts"),
});

function draftItem(overrides: Partial<DraftInput> = {}): FaInboxRow {
  return inbox.createFromFeedbackDraft({
    roomId: PROJECT, institutionRoomId: INSTITUTION, personRoomId: PERSON, meetingAt: "2026-11-24 15:00",
    disposition: "interest", projectUpdates: "对方本周内要数据室清单", tier: "batch",
    lead: "澜峰资本二次会议的反馈整理好了，等你确认。",
    engagement: {
      step: "二次会议", nextAction: "发数据室清单", nextDueAt: due(), owed: "数据室清单", note: "对方联系人王珉", lastContactAt: LAST_CONTACT,
    },
    task: { title: "发数据室清单给王珉", assignee: OWNER, dueAt: due() },
    ...overrides,
  });
}

beforeAll(() => {
  testDb = createFaWorkbenchDb();
  seedRoom(testDb.db, PROJECT, "星析科技", "项目");
  seedRoom(testDb.db, INSTITUTION, "澜峰资本", "机构");
  seedRoom(testDb.db, PERSON, "王珉", "人物");
  ensureFaLocalData(testDb.db, FA_TEST_NOW);
  faData = new FaDataService(testDb.db, () => FA_TEST_NOW);
  inbox = new FaInboxService(testDb.db, FA_TEST_ENV, faData);
  actorId = String(faData.list("profiles", {}).items[0]!.id);
  dealId = String(faData.list("deals", { room_id: PROJECT }).items[0]!.id);
  // 抄旧数据只为有任职或有接触记录的机构建行；这里直接建机构和投资人。
  firmId = String(faData.create("investment_firms", { room_id: INSTITUTION, org_name: "澜峰资本" }).id);
  contactId = String(faData.create("investor_contacts", { room_id: PERSON, firm_id: firmId, name: "王珉", title: "董事总经理" }).id);
});

afterAll(() => {
  testDb.cleanup();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FA 工作台：确认会后反馈时写新表", () => {
  it("新表多一行对接记录、一条待办；活动记录来源是人工，依据带这条待确认项的编号；旧表照旧写了", () => {
    const item = draftItem();
    const confirmed = inbox.confirm(item.id, OWNER);
    const writes = writesOf(confirmed);

    const tracklog = tracklogOf(String(writes.tracklogId));
    expect(tracklog).toMatchObject({ deal_id: dealId, firm_id: firmId, contact_id: contactId, follow_status: "待推荐" });
    expect(extOf(String(writes.tracklogId))).toMatchObject({
      disposition: "interest", reasons: "[]", reopen_condition: null, step: "二次会议", next_action: "发数据室清单",
      next_due_at: due().getTime(), owed: "数据室清单", note: "对方联系人王珉", last_contact_at: "2026-11-24",
    });

    const todos = all(sql`select * from fa_deal_todos where id = ${String(writes.todoId)}`);
    const oldTask = one(sql`select title, notes, due_at from room_local_actions where id = ${String(writes.taskId)}`);
    expect(todos).toHaveLength(1);
    expect(todos[0]).toMatchObject({
      deal_id: dealId, title: oldTask!.title, deadline: due().getTime(), completed: 0, description: oldTask!.notes,
    });
    expect(JSON.parse(String(todos[0]!.assignees))).toEqual([actorId]);
    expect(todos[0]!.calendar_event_id).toEqual(expect.any(String));

    const activities = all(sql`select resource, source, evidence from fa_ext_activity_log
      where deal_id = ${dealId} and resource in ('deal_tracklog', 'deal_todos') order by rowid`);
    expect(activities.map((row) => [row.resource, row.source])).toEqual([["deal_tracklog", "human"], ["deal_todos", "human"]]);
    for (const activity of activities) {
      expect(JSON.parse(String(activity.evidence))).toEqual({ kind: "feedback", itemId: item.id, draftId: writes.feedbackId });
    }
    expect(writes).toMatchObject({ tracklogId: tracklog!.id, todoId: todos[0]!.id, skipped: [] });

    // 旧表照旧：接触记录、反馈、事实、跟进任务都写了。
    expect(one(sql`select disposition, next_action, status, step from fa_engagements where id = ${String(writes.engagementId)}`))
      .toMatchObject({ disposition: "interest", next_action: "发数据室清单", step: "二次会议", status: "active" });
    expect(oldTask!.title).toContain("发数据室清单给王珉");
    expect(one(sql`select status from fa_meeting_feedbacks where id = ${writes.feedbackId}`)!.status).toBe("confirmed");
    expect(count("room_entity_facts", sql`room_id = ${PROJECT}`)).toBeGreaterThan(0);
  });

  it("明确拒绝且没有重启条件：对接记录的跟进状态记 Pass，原因照抄；同一家的下一条反馈改的是这一行", () => {
    // 旧的反馈权稿只收它那份原因代码，原因原样抄到新表。
    const pass = draftItem({ disposition: "pass", passReasons: ["sector_no_thesis"], task: null });
    const passed = writesOf(inbox.confirm(pass.id, OWNER));
    expect(tracklogOf(String(passed.tracklogId))!.follow_status).toBe("Pass");
    expect(extOf(String(passed.tracklogId))).toMatchObject({ disposition: "pass", reasons: '["sector_no_thesis"]', step: "二次会议" });

    const again = draftItem({ disposition: "interest", task: null, engagement: { step: "初会" } });
    const second = writesOf(inbox.confirm(again.id, OWNER));
    expect(second.tracklogId).toBe(passed.tracklogId);
    expect(count("fa_deal_tracklog", sql`deal_id = ${dealId} and firm_id = ${firmId}`)).toBe(1);
    // 没给的列保持原值：上一次写的下一步还在；跟进状态不退回。
    expect(tracklogOf(String(second.tracklogId))!.follow_status).toBe("Pass");
    expect(extOf(String(second.tracklogId))).toMatchObject({ disposition: "interest", step: "初会", next_action: "发数据室清单" });
  });

  it("应用里新建、还没抄进新表的项目和机构：确认时先抄一遍再写；人物在新表里没有行时不带联系人，原因记在 writes 里", () => {
    seedRoom(testDb.db, LATE_PROJECT, "曜途科技", "项目");
    seedRoom(testDb.db, LATE_INSTITUTION, "青楝资本", "机构");
    seedRoom(testDb.db, LATE_PERSON, "顾言", "人物");
    expect(count("fa_projects", sql`room_id = ${LATE_PROJECT}`)).toBe(0);

    const item = draftItem({
      roomId: LATE_PROJECT, institutionRoomId: LATE_INSTITUTION, personRoomId: LATE_PERSON, tier: "single", task: null,
      engagement: { step: "电话初筛" },
    });
    const writes = writesOf(inbox.confirm(item.id, OWNER));
    const lateDeal = one(sql`select id from fa_projects where room_id = ${LATE_PROJECT}`)!;
    const lateFirm = one(sql`select id from fa_investment_firms where room_id = ${LATE_INSTITUTION}`)!;
    const tracklog = tracklogOf(String(writes.tracklogId));
    expect(tracklog).toMatchObject({ deal_id: lateDeal.id, firm_id: lateFirm.id, contact_id: null });
    // 没给最近接触日，用这场会的时间。
    expect(extOf(String(writes.tracklogId))!.last_contact_at).toBe(dateInTimezone(item.occurredAt, FA_TEST_ENV.timezone));
    expect(writes).toMatchObject({
      todoId: null, skipped: [{ table: "investor_contacts", reason: expect.stringContaining(LATE_PERSON) }],
    });
  });

  it("新表里对不上项目：不写新表，确认照样成功，原因记在 writes 里", () => {
    const blind = new FaDataService(testDb.db, () => FA_TEST_NOW);
    const real = blind.list.bind(blind);
    vi.spyOn(blind, "list").mockImplementation((name, query) => (
      name === "deals" ? { items: [], total: 0, page: 1, pageSize: 200 } : real(name, query)
    ));
    const local = new FaInboxService(testDb.db, FA_TEST_ENV, blind);
    const before = { tracklog: count("fa_deal_tracklog"), todos: count("fa_deal_todos") };

    const item = draftItem();
    const confirmed = local.confirm(item.id, OWNER);
    expect(confirmed.status).toBe("confirmed");
    expect(writesOf(confirmed)).toMatchObject({ tracklogId: null, todoId: null });
    expect(writesOf(confirmed).skipped.map((entry) => entry.table)).toEqual(["fa_projects", "deal_tracklog", "deal_todos"]);
    expect({ tracklog: count("fa_deal_tracklog"), todos: count("fa_deal_todos") }).toEqual(before);
    // 旧表不受影响。
    expect(one(sql`select id from fa_engagements where id = ${String(writesOf(confirmed).engagementId)}`)).not.toBeNull();
  });

  it("抄过旧数据以后不会为同一条接触记录再建一行：旧编号对照表里有它的记录", () => {
    const item = draftItem();
    const writes = writesOf(inbox.confirm(item.id, OWNER));
    const map = one(sql`select new_id from fa_ext_id_map where kind = 'engagement' and old_id = ${String(writes.engagementId)}`);
    expect(map?.new_id).toBe(writes.tracklogId);
    const copied = ensureFaLocalData(testDb.db, FA_TEST_NOW);
    expect(copied).toMatchObject({ projects: 0, firms: 0, contacts: 0, tracklog: 0 });
  });
});

describe("FA 工作台：驳回、批量确认、撤销", () => {
  it("驳回不写业务表，只改队列行", () => {
    const item = draftItem();
    const before = businessCounts();
    const drafts = count("fa_meeting_feedbacks", sql`status = 'draft'`);
    const rejected = inbox.reject(item.id, OWNER);
    expect(rejected).toMatchObject({ status: "rejected", writes: null, resolvedBy: OWNER });
    expect(businessCounts()).toEqual(before);
    expect(count("fa_meeting_feedbacks", sql`status = 'draft'`)).toBe(drafts - 1);
  });

  it("批量确认：能确认的逐条确认，新表也写；有一条不能确认就一条都不写", () => {
    const feedbackItem = draftItem();
    const signal = inbox.create({
      kind: "signal", tier: "single", title: "澜峰资本 · 机构信号", projectRoomId: PROJECT, institutionRoomId: INSTITUTION,
      payload: { scope: "institution", text: "本期优先看企业服务" },
    });
    const done = inbox.confirmMany([feedbackItem.id, signal.id], OWNER);
    expect(done.map((row) => [row.kind, row.status])).toEqual([["feedback", "confirmed"], ["signal", "confirmed"]]);
    expect(writesOf(done[0]!).todoId).toEqual(expect.any(String));
    expect(writesOf(done[1]!)).toMatchObject({ factGroupKey: `fa-inbox:${signal.id}` });

    const minutes = inbox.create({ kind: "minutes", tier: "single", title: "二次会议纪要", projectRoomId: PROJECT, payload: {} });
    const other = draftItem();
    const before = businessCounts();
    expect(() => inbox.confirmMany([other.id, minutes.id], OWNER)).toThrowError("inbox_kind_unconfirmable:minutes");
    expect(businessCounts()).toEqual(before);
    expect(inbox.get(other.id)!.status).toBe("pending");
  });

  it("撤销自动入库：把它建的那条新表待办，连同自动建的日程，一起删掉", () => {
    const todo = faData.create("deal_todos", { deal_id: dealId, title: "自动整理出的待办", deadline: due().toISOString() });
    const auto = inbox.createAuto({
      kind: "minutes", title: "纪要里的待办", projectRoomId: PROJECT, payload: {},
      writes: { factGroupKey: null, taskIds: [], todoIds: [String(todo.id)] },
    });
    expect(auto.writes).toMatchObject({ todoIds: [todo.id] });

    expect(inbox.undoAuto(auto.id, OWNER).status).toBe("undone");
    expect(one(sql`select id from fa_deal_todos where id = ${String(todo.id)}`)).toBeNull();
    expect(one(sql`select id from fa_calendar_events where id = ${String(todo.calendar_event_id)}`)).toBeNull();
  });
});

describe("FA 工作台：待确认项的写接口", () => {
  const build = () => Fastify().withTypeProvider<TypeBoxTypeProvider>();
  let app: ReturnType<typeof build>;
  const post = async (url: string, payload?: object | string) => {
    const response = await app.inject(payload === undefined ? { method: "POST", url } : { method: "POST", url, payload });
    return { status: response.statusCode, body: response.json() as Record<string, unknown> };
  };

  beforeAll(async () => {
    app = build();
    await app.register(faWorkbenchRoutes(testDb.db));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("确认、驳回、批量确认都返回更新后的条目，外面包一层 data；确认人记本地当前用户的编号", async () => {
    const first = draftItem({ task: null });
    const second = draftItem({ task: null });
    const third = draftItem({ task: null });

    const confirmed = await post(`/v1/fa-workbench/inbox/${first.id}/confirm`);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toMatchObject({ id: first.id, kind: "feedback", status: "confirmed" });
    expect(inbox.get(first.id)!.resolvedBy).toBe(actorId);

    const rejected = await post(`/v1/fa-workbench/inbox/${second.id}/reject`);
    expect(rejected.status).toBe(200);
    expect(rejected.body.data).toMatchObject({ id: second.id, status: "rejected", writes: null });

    const many = await post("/v1/fa-workbench/inbox/confirm-many", [third.id]);
    expect(many.status).toBe(200);
    expect(many.body.data).toEqual([expect.objectContaining({ id: third.id, status: "confirmed" })]);
  });

  it("确认时可以修订：不要任务就不建待办；修订的内容不对报 422，条目不动", async () => {
    const item = draftItem();
    const todos = count("fa_deal_todos");
    const confirmed = await post(`/v1/fa-workbench/inbox/${item.id}/confirm`, { edits: { task: null, reopenConditions: "下一期基金落地后再聊" } });
    expect(confirmed.status).toBe(200);
    expect(count("fa_deal_todos")).toBe(todos);
    expect((confirmed.body.data as { writes: ConfirmWrites }).writes).toMatchObject({ taskId: null, todoId: null, tracklogId: expect.any(String) });
    expect(extOf(String((confirmed.body.data as { writes: ConfirmWrites }).writes.tracklogId))!.reopen_condition).toBe("下一期基金落地后再聊");

    const untouched = draftItem();
    for (const body of [{ edits: { passReasons: "赛道不看" } }, { edits: "x" }, { edits: { task: { title: "补材料", dueAt: "不是一个时间" } } }, { edits: null }, []]) {
      const bad = await post(`/v1/fa-workbench/inbox/${untouched.id}/confirm`, body);
      expect(bad.status).toBe(422);
      expect(bad.body).toEqual({ error: "inbox_body_invalid" });
    }
    expect(inbox.get(untouched.id)!.status).toBe("pending");
  });

  it("找不到的条目 404；处理过的和不能确认的 422；请求体不是编号数组 422", async () => {
    expect(await post("/v1/fa-workbench/inbox/nope/confirm")).toMatchObject({ status: 404, body: { error: "inbox_item_not_found:nope" } });

    const done = draftItem({ task: null });
    expect((await post(`/v1/fa-workbench/inbox/${done.id}/confirm`)).status).toBe(200);
    expect(await post(`/v1/fa-workbench/inbox/${done.id}/confirm`))
      .toMatchObject({ status: 422, body: { error: `inbox_item_not_pending:${done.id}:confirmed` } });
    expect(await post(`/v1/fa-workbench/inbox/${done.id}/reject`)).toMatchObject({ status: 422 });

    const minutes = inbox.create({ kind: "minutes", tier: "single", title: "纪要", projectRoomId: PROJECT, payload: {} });
    expect(await post(`/v1/fa-workbench/inbox/${minutes.id}/confirm`))
      .toMatchObject({ status: 422, body: { error: "inbox_kind_unconfirmable:minutes" } });

    for (const body of [{ ids: [minutes.id] }, [1], { ids: "nope" }]) {
      expect(await post("/v1/fa-workbench/inbox/confirm-many", body)).toMatchObject({ status: 422, body: { error: "inbox_body_invalid" } });
    }
    expect(await post("/v1/fa-workbench/inbox/confirm-many", [])).toMatchObject({ status: 422, body: { error: "inbox_ids_required" } });
  });
});
