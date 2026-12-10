import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zonedTimeToUtc } from "../src/modules/diary/utils.js";
import { faInboxItems } from "../src/infrastructure/database/schema.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { inboxItemViews } from "../src/modules/fa-workbench/view-items.js";
import { FaMeetingService } from "../src/modules/fa-meeting/service.js";
import {
  TZ, countsOf, createMeetingDb, meetingContent, meetingInbox, meetingService, rowsOf, seedMeeting, shanghai, tencentRemote,
  type FaMeetingTestDb, type SeededMeeting,
} from "./fa-meeting-testkit.js";

const MINUTE = 60_000;
const ME = "u-me";

let test: FaMeetingTestDb;

beforeEach(() => {
  test = createMeetingDb();
});
afterEach(() => {
  test.cleanup();
});

const advance = (ms: number): void => { test.clock = new Date(test.clock.getTime() + ms); };
const execute = (statement: ReturnType<typeof sql>): void => { test.db.run(statement); };
const pendingItems = () => rowsOf(test, "fa_inbox_items").filter((row) => row.kind === "minutes" && row.status === "pending" && row.deleted_at === null);
const recordOf = (remoteId: string) => rowsOf(test, "fa_meeting_records").find((row) => row.remote_id === remoteId);
const tracklogRow = () => rowsOf(test, "fa_deal_tracklog")[0]!;
const tracklogExt = () => rowsOf(test, "fa_ext_deal_tracklog")[0]!;
/** 直接读表时，存 JSON 的列是文字。 */
const json = (value: unknown): unknown => JSON.parse(String(value));
/** 模型收到的提示里，属于会后整理的那一些（重启时巡检还会给会前简报写要点）。 */
const draftPrompts = () => test.prompts.filter((prompt) => !prompt.includes("## 这场会前的资料") && !prompt.includes("## 参会简报"));

/** 一场对上了、草稿已经进了“等你确认”的会。 */
async function drafted(): Promise<{ service: FaMeetingService; inbox: FaInboxService; seeded: SeededMeeting; itemId: string; recordId: string }> {
  const seeded = seedMeeting(test);
  test.tencent.contents.set("rec-1", meetingContent());
  const service = meetingService(test);
  const record = await service.ingest(tencentRemote());
  const item = pendingItems()[0]!;
  return { service, inbox: meetingInbox(test, service), seeded, itemId: String(item.id), recordId: record.id };
}

describe("会议模块：一场会从头到尾", () => {
  it("对上的录制取转写、存成项目文档、助手整理成草稿，进“等你确认”一条", async () => {
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-1", meetingContent());
    const service = meetingService(test);

    const record = await service.ingest(tencentRemote());

    expect(record).toMatchObject({ state: "drafted", dealId: seeded.dealId, firmId: seeded.firmId, contactId: seeded.contactId, eventId: seeded.eventId });
    expect(record.match).toMatchObject({ method: "auto", meetingId: "tm-1" });
    expect(record.segmentCount).toBe(6);
    expect(record.attempts).toBe(0);

    const items = pendingItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "minutes", tier: "single", title: "会后整理 · 澜峰资本 · 二次会议", meta: "星析科技", project_room_id: "proj-xingxi",
      source_ref: `fa-meeting:${record.id}`,
    });
    expect(json(items[0]!.payload)).toEqual({ kind: "draft", recordId: record.id });

    // 转写全文和平台自带的纪要留在项目的文档里。
    expect(record.documentId).toBe(`imp-meeting-${record.id}`);
    const document = test.documents.get(record.documentId!)!;
    expect(document).toMatchObject({ roomId: "proj-xingxi", title: "会议记录 · 澜峰资本 · 二次会议 · 2026-11-27", origin: "import" });
    expect(document.markdown).toContain("- 项目：星析科技");
    expect(document.markdown).toContain("## 全文转写");
    expect(document.markdown).toContain("**[01:05] 李岸**：我们对企业服务这个方向一直有兴趣，星析的续约率在同类里是靠前的。");
    // 块和块之间只空一行，没有多余的空行。
    expect(document.markdown).not.toMatch(/\n\n\n/u);
    expect(document.markdown.startsWith("- 时间：09:30–10:30\n- 来源：腾讯会议\n- 项目：星析科技\n- 机构：澜峰资本\n- 投资人：李岸\n\n## 平台生成的纪要")).toBe(true);
    expect(document.markdown).toContain("## 平台生成的纪要");
    expect(document.markdown).not.toContain("确认的纪要");

    // 给模型的提示里有这场会、对接记录现在的样子、全部转写。
    expect(test.prompts).toHaveLength(1);
    expect(test.prompts[0]).toContain("- 项目：星析科技");
    expect(test.prompts[0]).toContain("- 对方机构：澜峰资本");
    expect(test.prompts[0]).toContain("- 跟进状态：已路演");
    expect(test.prompts[0]).toContain('"speaker":"王珉","text":"数据包这周内发我们一份，我们内部先过一遍。"');
    expect(test.prompts[0]).toContain("平台自己写的纪要");
  });

  it("同一场会不会整理两次：重复同步、重复导入都只有一条，模型只叫一次", async () => {
    const { service, recordId } = await drafted();
    await service.ingest(tencentRemote());
    await service.ingest(tencentRemote({ remoteUrl: "https://meeting.tencent.com/changed" }));
    await service.syncNow("tencent-meeting");
    expect(rowsOf(test, "fa_meeting_records")).toHaveLength(1);
    expect(recordOf("rec-1")?.id).toBe(recordId);
    expect(pendingItems()).toHaveLength(1);
    expect(test.prompts).toHaveLength(1);
    // 转写只取过一次。
    expect(test.tencent.readCalls).toEqual(["rec-1"]);
  });

  it("应用在取转写和写草稿之间关了：重启后从那一步接着做，不重取转写，只有一条", async () => {
    const { recordId } = await drafted();
    // 回到“正在整理”，时间拨到十分钟以前，条目还没建。
    execute(sql`update fa_meeting_records set state = 'drafting', updated_at = ${test.clock.getTime() - 11 * MINUTE} where id = ${recordId}`);
    execute(sql`delete from fa_inbox_items`);
    advance(MINUTE);
    const restarted = meetingService(test);
    restarted.initialize();
    await restarted.tick();
    await restarted.dispose();
    expect(recordOf("rec-1")).toMatchObject({ state: "drafted", attempts: 0 });
    expect(pendingItems()).toHaveLength(1);
    expect(test.tencent.readCalls).toEqual(["rec-1"]);
    expect(draftPrompts()).toHaveLength(2);
  });

  it("草稿写好了、条目还没建出来应用就关了：重启后补上那一条", async () => {
    const { recordId, itemId } = await drafted();
    execute(sql`update fa_meeting_records set inbox_item_id = null where id = ${recordId}`);
    execute(sql`delete from fa_inbox_items where id = ${itemId}`);
    const restarted = meetingService(test);
    restarted.initialize();
    await restarted.tick();
    await restarted.dispose();
    expect(pendingItems()).toHaveLength(1);
    expect(recordOf("rec-1")?.inbox_item_id).toBe(pendingItems()[0]!.id);
    expect(draftPrompts()).toHaveLength(1);
  });

  it("展开一条：看得到草稿、引到的原话、对接记录改以前和改以后", async () => {
    const { service, itemId } = await drafted();
    const view = service.inboxView(itemId);
    expect(view.kind).toBe("draft");
    expect(view.record).toMatchObject({ provider: "tencent-meeting", state: "drafted", dealRoomId: "proj-xingxi", inboxStatus: "pending" });
    expect(view.draft?.minutes.map((point) => point.text)).toEqual(["对方对企业服务方向有兴趣，认可续约率", "对方要求说明去年毛利率口径"]);
    expect(view.draft?.todos.map((todo) => todo.title)).toEqual(["发数据包给澜峰资本", "补一份毛利率口径说明"]);
    // 引到的段落带着几点、谁说的、原话，界面上“看原文”用。
    expect(view.cited.map((segment) => [segment.i, segment.at, segment.speaker])).toEqual([[2, 65, "李岸"], [3, 130, "李岸"], [4, 200, "王珉"], [5, 260, "李岸"]]);
    expect(view.tracklog).toMatchObject({
      exists: true,
      before: { followStatus: "已路演", disposition: null, nextAction: null, owed: null, ticks: [] },
      after: { followStatus: "持续跟进中", disposition: "有兴趣", nextAction: "我方发送数据包", nextDueAt: "2026-12-04", owed: "数据包", ticks: [] },
    });
    expect(() => service.inboxView("inbox-nope")).toThrowError("没有这一条");
  });

  it("确认一次：写进对接记录、待办、新日程，来源记“助手”；旧模型的表一行不多", async () => {
    const { service, inbox, seeded, itemId } = await drafted();
    const before = countsOf(test);

    const item = inbox.confirm(itemId, ME);

    expect(item.status).toBe("confirmed");
    expect(item.writes).toMatchObject({ kind: "meeting", tracklogId: expect.any(String), todoIds: expect.any(Array), eventId: expect.any(String), minutes: 2 });
    // 待办两条；日程三条：两条是待办自带的那一小时，一条是会上说定的下一场会。
    expect(countsOf(test)).toEqual({ ...before, todos: before.todos + 2, events: before.events + 3, activity: expect.any(Number) });

    // 对接记录：一条反馈、态度、下一步、还欠对方、跟进状态、最近接触日。
    const row = tracklogRow();
    expect(row.deal_id).toBe(seeded.dealId);
    expect(row.firm_id).toBe(seeded.firmId);
    expect(json(row.investor_feedbacks)).toEqual([
      { date: "2026-11-27", text: "有兴趣：方向匹配、续约率靠前，但对毛利率口径有疑问。下一步：我方发送数据包（2026-12-04 前）", created_by: expect.any(String) },
    ]);
    expect(String(row.investor_feedback)).toContain("261127：有兴趣：方向匹配");
    expect(row.follow_status).toBe("持续跟进中");
    expect(json(row.contact_ids)).toEqual([seeded.contactId]);
    expect(tracklogExt()).toMatchObject({ disposition: "interest", next_action: "我方发送数据包", owed: "数据包", last_contact_at: "2026-11-27" });
    expect(tracklogExt().next_due_at).toBe(zonedTimeToUtc("2026-12-04", "18:00", TZ).getTime());

    // 待办两条，各带一条日程；新日程一条，是会上说定的下一场会。
    const todos = rowsOf(test, "fa_deal_todos").sort((a, b) => String(a.title).localeCompare(String(b.title), "zh"));
    expect(todos.map((todo) => todo.title)).toEqual(["补一份毛利率口径说明", "发数据包给澜峰资本"]);
    expect(todos.every((todo) => typeof todo.calendar_event_id === "string")).toBe(true);
    const schedule = rowsOf(test, "fa_calendar_events").find((event) => String(event.meeting_name).includes("三次会议"));
    expect(schedule).toMatchObject({ deal_id: seeded.dealId, firm_id: seeded.firmId, contact_id: seeded.contactId, meeting_type: "投资人约见公司", location_type: "线上" });
    expect(schedule?.start_time).toBe(shanghai("2026-12-02", "15:00").getTime());

    // 活动记录：四条来自助手（对接记录、日程、两条待办），依据都是这场会。
    const agentRows = rowsOf(test, "fa_ext_activity_log").filter((entry) => entry.source === "agent");
    expect(agentRows.map((entry) => entry.resource).sort()).toEqual(["calendar_events", "deal_todos", "deal_todos", "deal_tracklog"]);
    expect(agentRows.every((entry) => (json(entry.evidence) as { kind: string }).kind === "meeting")).toBe(true);

    // 文档里多了确认的纪要；记录和“今天的会”都说是已确认。
    const document = test.documents.get(`imp-meeting-${recordOf("rec-1")!.id}`)!;
    expect(document.markdown).toContain("## 确认的纪要");
    expect(document.markdown).toContain("- 对方要求说明去年毛利率口径");
    expect(recordOf("rec-1")?.state).toBe("confirmed");
    expect(json(recordOf("rec-1")!.result)).toMatchObject({ minutes: ["对方对企业服务方向有兴趣，认可续约率", "对方要求说明去年毛利率口径"], by: ME, todoIds: expect.any(Array) });
    expect(service.statesOf([seeded.eventId]).get(seeded.eventId)).toMatchObject({ state: "confirmed", inboxStatus: "confirmed", briefReady: false });

    // 项目的会议条目给会议卡用：参会人、产生的待办数和编号、摘要里那几段。
    const entry = service.projectEntries(seeded.dealId).find((item) => item.kind === "record")!;
    expect(entry.participants).toEqual(["李岸", "王珉"]);
    expect(entry.todoCount).toBe(2);
    expect(entry.todoIds.sort()).toEqual(todos.map((todo) => todo.id).sort());
    expect(entry.summary).toMatchObject({
      disposition: "interest",
      reason: "方向匹配、续约率靠前，但对毛利率口径有疑问",
      nextSteps: ["我方发送数据包（2026-12-04 前）"],
      owed: ["数据包"],
      minutes: ["对方对企业服务方向有兴趣，认可续约率", "对方要求说明去年毛利率口径"],
    });
  });

  it("待办删掉一条以后，会议卡上的待办数跟着少", async () => {
    const { service, inbox, seeded, itemId } = await drafted();
    inbox.confirm(itemId, ME);
    const before = service.projectEntries(seeded.dealId).find((item) => item.kind === "record")!;
    expect(before.todoCount).toBe(2);
    execute(sql`delete from fa_deal_todos where id = ${before.todoIds[0]!}`);
    const after = service.projectEntries(seeded.dealId).find((item) => item.kind === "record")!;
    expect(after.todoCount).toBe(1);
    expect(after.todoIds).toEqual([before.todoIds[1]]);
  });

  it("确认时去掉一条待办、不要新日程、改态度：只写留下的", async () => {
    const { inbox, itemId } = await drafted();
    const before = countsOf(test);
    const selection: Record<string, unknown> = { skipTodos: [0], skipSchedule: true, disposition: "watch" };
    inbox.confirm(itemId, ME, selection);
    expect(countsOf(test)).toMatchObject({ todos: before.todos + 1, events: before.events + 1 });
    expect(rowsOf(test, "fa_deal_todos").map((todo) => todo.title)).toEqual(["补一份毛利率口径说明"]);
    expect(rowsOf(test, "fa_calendar_events").some((event) => String(event.meeting_name).includes("三次会议"))).toBe(false);
    expect(tracklogExt().disposition).toBe("watch");
    expect((json(tracklogRow().investor_feedbacks) as Array<{ text: string }>)[0]!.text).toContain("观察：");
  });

  it("驳回：什么都不写，只留下原文", async () => {
    const { service, inbox, seeded, itemId } = await drafted();
    const before = countsOf(test);
    expect(inbox.reject(itemId, ME)).toMatchObject({ status: "rejected", writes: null });
    expect(countsOf(test)).toEqual(before);
    expect(tracklogRow().investor_feedbacks).toBe("[]");
    expect(recordOf("rec-1")).toMatchObject({ state: "rejected" });
    expect(service.statesOf([seeded.eventId]).get(seeded.eventId)).toMatchObject({ state: "rejected", inboxStatus: "rejected" });
    // 驳回以后再同步，这场会不会又冒出来。
    await service.ingest(tencentRemote());
    expect(pendingItems()).toEqual([]);
  });

  it("确认只算一次：再点一次报错；写到一半应用关了，人再点一次也不重复写", async () => {
    const { inbox, itemId } = await drafted();
    inbox.confirm(itemId, ME);
    const once = countsOf(test);
    expect(() => inbox.confirm(itemId, ME)).toThrowError("inbox_item_not_pending");
    expect(() => inbox.reject(itemId, ME)).toThrowError("inbox_item_not_pending");
    // 新表已经写了、队列的状态还没改应用就关了。
    execute(sql`update fa_inbox_items set status = 'pending' where id = ${itemId}`);
    expect(inbox.confirm(itemId, ME).status).toBe("confirmed");
    expect(countsOf(test)).toEqual(once);
    expect(json(tracklogRow().investor_feedbacks)).toHaveLength(1);
  });

  it("不是这个项目的成员时写不进去：条目留着待确认，什么都不写", async () => {
    const { inbox, itemId } = await drafted();
    const before = countsOf(test);
    // 没导过备份的库照成员的判法走：把本地当前用户的超级管理员身份拿掉，再把他移出项目。
    execute(sql`delete from fa_source_imports`);
    execute(sql`update fa_projects set team_members = '[]', deal_owner = null, created_by = 'someone-else'`);
    expect(() => inbox.confirm(itemId, ME)).toThrowError("权限不足");
    expect(countsOf(test)).toEqual(before);
    expect(pendingItems()).toHaveLength(1);
  });

  it("没有挂会议模块的队列：能读会议条目，不能替它确认", async () => {
    const { itemId } = await drafted();
    const plain = new FaInboxService(test.db);
    expect(() => plain.confirm(itemId, ME)).toThrowError("inbox_kind_unconfirmable:minutes");
    expect(() => plain.reject(itemId, ME)).toThrowError("inbox_kind_unconfirmable:minutes");
    const row = test.db.select().from(faInboxItems).where(sql`${faInboxItems.id} = ${itemId}`).get()!;
    expect(inboxItemViews(test.db, [row])[0]).toMatchObject({ kind: "minutes", projectTitle: "星析科技", detail: { kind: "draft", recordId: recordOf("rec-1")!.id } });
  });
});
