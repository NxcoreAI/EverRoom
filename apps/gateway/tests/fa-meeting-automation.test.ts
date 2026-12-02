import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildToday } from "../src/modules/fa-workbench/view-today.js";
import { FaMeetingProviderError } from "../src/modules/fa-meeting/errors.js";
import { briefHashOf, briefLinesOf } from "../src/modules/fa-meeting/brief.js";
import { faMeetingRoutes } from "../src/modules/fa-meeting/routes.js";
import { FaMeetingService, type FaMeetingServiceDeps } from "../src/modules/fa-meeting/service.js";
import { FA_MEETING_BRIEF_LATE_MS, FA_MEETING_RETRY_DELAYS_MS, nextMonthStart } from "../src/modules/fa-meeting/timing.js";
import type { FaMeetingRemote } from "../src/modules/fa-meeting/types.js";
import { createProject } from "./fa-data-testkit.js";
import {
  DRAFT_ANSWER, MEETING_END, MEETING_NOW, MEETING_START, TZ, addEvent, createMeetingDb, meetingContent, meetingInbox,
  meetingService, pointsAnswer, rowsOf, seedMeeting, shanghai, tencentRemote,
  type FaMeetingTestDb, type SeededMeeting,
} from "./fa-meeting-testkit.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ME = "u-me";
/** 测试里的模型平时怎么答。 */
const defaultAnswer = (prompt: string): string => (prompt.includes("## 这场会前的资料") ? pointsAnswer(prompt) : DRAFT_ANSWER);

let test: FaMeetingTestDb;

beforeEach(() => {
  test = createMeetingDb();
});
afterEach(() => {
  test.cleanup();
});

const advance = (ms: number): void => { test.clock = new Date(test.clock.getTime() + ms); };
const json = (value: unknown): unknown => JSON.parse(String(value));
const pendingItems = () => rowsOf(test, "fa_inbox_items").filter((row) => row.kind === "minutes" && row.status === "pending" && row.deleted_at === null);
const recordOf = (remoteId: string) => rowsOf(test, "fa_meeting_records").find((row) => row.remote_id === remoteId);
const tracklogRow = () => rowsOf(test, "fa_deal_tracklog")[0]!;
const briefRow = (eventId: string) => rowsOf(test, "fa_meeting_briefs").find((row) => row.event_id === eventId);
const pointPrompts = () => test.prompts.filter((prompt) => prompt.includes("## 这场会前的资料")).length;
/** 参会简报那一类提示（标题是“## 参会简报”）。 */
const reportPrompts = () => test.prompts.filter((prompt) => prompt.includes("## 参会简报")).length;
const draftPrompts = () => test.prompts.filter((prompt) => !prompt.includes("## 这场会前的资料") && !prompt.includes("## 参会简报"));

describe("会议模块：没有转写的录制", () => {
  it("平台上读不到转写：先自己再读两次，还没有才告诉人；后来有了就整理，说过的话收走", async () => {
    seedMeeting(test);
    const empty = { segments: [], platformMinutes: null, platformTodos: [], participants: ["李岸"], url: null };
    test.tencent.contents.set("rec-1", empty);
    const service = meetingService(test);
    const record = await service.ingest(tencentRemote());
    expect(record).toMatchObject({ state: "no_transcript", attempts: 1 });
    expect(pendingItems()).toEqual([]);
    expect(record.documentId).toBeNull();

    advance(31 * MINUTE);
    await service.tick();
    expect(recordOf("rec-1")).toMatchObject({ state: "no_transcript", attempts: 2 });
    expect(test.tencent.readCalls).toEqual(["rec-1", "rec-1"]);
    expect(pendingItems()).toEqual([]);

    advance(31 * MINUTE);
    await service.tick();
    expect(recordOf("rec-1")?.state).toBe("no_transcript");
    expect(pendingItems()[0]).toMatchObject({ title: "录制没有转写 · 澜峰资本 · 二次会议", meta: null, payload: JSON.stringify({ kind: "empty", recordId: record.id, reason: "平台上读不到这场录制的转写" }) });
    expect(service.inboxView(String(pendingItems()[0]!.id))).toMatchObject({ kind: "empty", reason: "平台上读不到这场录制的转写", draft: null, cited: [], tracklog: null });

    // 平台把转写生成出来了。
    test.tencent.contents.set("rec-1", meetingContent());
    advance(31 * MINUTE);
    await service.tick();
    expect(recordOf("rec-1")?.state).toBe("drafted");
    expect(pendingItems()).toHaveLength(1);
    expect(json(pendingItems()[0]!.payload)).toEqual({ kind: "draft", recordId: record.id });
    // 说过“没有转写”的那一条收走了，不留第二条。
    expect(rowsOf(test, "fa_inbox_items").filter((row) => row.deleted_at !== null)).toHaveLength(1);
  });

  it("一直读不到：读过八次就不再读，那一条留给人处理", async () => {
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-2", { segments: [], platformMinutes: null, platformTodos: [], participants: [], url: null });
    const service = meetingService(test);
    // 从项目的“资料”里贴进来的，所以直接归到项目（日历里这个时间没有会）。
    await service.ingest(tencentRemote({ remoteId: "rec-2", startTime: shanghai("2026-11-27", "21:00"), endTime: shanghai("2026-11-27", "21:30"), participants: [] }), seeded.dealId);
    for (let round = 0; round < 12; round += 1) {
      advance(31 * MINUTE);
      await service.tick();
    }
    expect(recordOf("rec-2")).toMatchObject({ state: "no_transcript", attempts: 8 });
    expect(test.tencent.readCalls.filter((id) => id === "rec-2")).toHaveLength(8);
    expect(pendingItems()).toHaveLength(1);
    // 人说不要了：记成忽略。
    expect(meetingInbox(test, service).reject(String(pendingItems()[0]!.id), ME).status).toBe("rejected");
    expect(recordOf("rec-2")?.state).toBe("ignored");
  });
});

describe("会议模块：整理失败和重试", () => {
  it("模型没答：五分钟、半小时后各重试一次，还不行就停下；重启时再给一轮", async () => {
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-1", meetingContent());
    test.answer = () => { throw new Error("模型没有答"); };
    const service = meetingService(test);

    const record = await service.ingest(tencentRemote());
    expect(record).toMatchObject({ state: "ready", attempts: 1, error: "模型没有答" });
    expect(record.nextAttemptAt?.toISOString()).toBe(new Date(test.clock.getTime() + FA_MEETING_RETRY_DELAYS_MS[0]!).toISOString());
    // 转写已经存下来了，重试不用再取。
    expect(record.segmentCount).toBe(6);
    expect(pendingItems()).toEqual([]);

    await service.tick();
    expect(recordOf("rec-1")?.attempts).toBe(1);
    advance(FA_MEETING_RETRY_DELAYS_MS[0]!);
    await service.tick();
    expect(recordOf("rec-1")).toMatchObject({ state: "ready", attempts: 2 });
    expect(recordOf("rec-1")?.next_attempt_at).toBe(test.clock.getTime() + FA_MEETING_RETRY_DELAYS_MS[1]!);
    advance(FA_MEETING_RETRY_DELAYS_MS[1]!);
    await service.tick();
    expect(recordOf("rec-1")).toMatchObject({ state: "failed", attempts: 3, error: "模型没有答" });
    expect(test.tencent.readCalls).toEqual(["rec-1"]);
    expect(draftPrompts()).toHaveLength(3);

    advance(DAY);
    await service.tick();
    expect(draftPrompts()).toHaveLength(3);
    expect(service.statesOf([seeded.eventId]).get(seeded.eventId)).toMatchObject({ state: "failed", error: "模型没有答", inboxStatus: null });

    test.answer = defaultAnswer;
    const restarted = meetingService(test);
    restarted.initialize();
    await restarted.tick();
    await restarted.dispose();
    expect(recordOf("rec-1")).toMatchObject({ state: "drafted", attempts: 0, error: null });
    expect(pendingItems()).toHaveLength(1);
  });

  it("模型交回来的东西核对不过：一条都不剩时不进“等你确认”，按失败重试", async () => {
    seedMeeting(test);
    test.tencent.contents.set("rec-1", meetingContent());
    test.answer = () => JSON.stringify({ minutes: [{ text: "编的", sources: [{ i: 2, quote: "对方说下周就签" }] }], attitude: null, nextSteps: [], owed: [], todos: [], schedule: null, tracklog: null });
    const service = meetingService(test);
    const record = await service.ingest(tencentRemote());
    expect(record).toMatchObject({ state: "ready", attempts: 1, error: "整理出来的内容都对不上转写，一条都没留下" });
    expect(pendingItems()).toEqual([]);
  });

  it("没有配置模型：转写照样存进项目，整理标成失败并写明原因，不去重试", async () => {
    seedMeeting(test);
    test.tencent.contents.set("rec-1", meetingContent());
    const service = meetingService(test, { generate: null } as Partial<FaMeetingServiceDeps>);
    const record = await service.ingest(tencentRemote());
    expect(record).toMatchObject({ state: "failed", error: "没有配置模型" });
    expect(record.documentId).toBe(`imp-meeting-${record.id}`);
    expect(test.documents.get(record.documentId!)?.markdown).toContain("## 全文转写");
    expect(test.prompts).toEqual([]);
    advance(DAY);
    await service.tick();
    expect(recordOf("rec-1")?.state).toBe("failed");
  });
});

describe("会议模块：会前简报", () => {
  it("简报的六段都从新表来，每一行带着出自哪一条记录", async () => {
    const seeded = seedMeeting(test);
    // 再添几样要进简报的数据：一条反馈、一份材料、一条没做完的待办、同一家机构在别的项目里的往来。
    test.service.update("deal_tracklog", String(tracklogRow().id), {
      investor_feedbacks: [{ date: "2026-11-20", text: "想再看一下续约合同的期限分布。", created_by: ME }],
      next_action: "补一页续约口径说明", owed: "续约口径说明",
    });
    test.service.create("deal_documents", { deal_id: seeded.dealId, doc_type: "bp", file_name: "星析科技 BP v3.pdf", file_url: "file-bp" });
    test.service.create("deal_todos", { deal_id: seeded.dealId, title: "补一页续约口径说明", deadline: new Date(test.clock.getTime() + 2 * DAY).toISOString() });
    const otherDeal = createProject(test, "proj-yaotu", "曜途科技");
    test.service.create("deal_tracklog", {
      deal_id: String(otherDeal.id), firm_id: seeded.firmId,
      investor_feedbacks: [{ date: "2026-11-18", text: "那边先看路演材料。", created_by: ME }],
    });

    const service = meetingService(test);
    const brief = await service.brief(seeded.eventId);
    // 给界面的时间是带时区的 ISO 字符串，不是日程表里存的毫秒数。
    expect(brief.meeting).toMatchObject({
      title: "澜峰资本 · 二次会议", meetingType: "投资人约见公司", place: "线上 · https://meeting.example/x",
      startTime: MEETING_START.toISOString(), endTime: MEETING_END.toISOString(),
    });
    expect(brief.project).toMatchObject({ dealId: seeded.dealId, roomId: "proj-xingxi", title: "星析科技" });
    expect(brief.firm).toMatchObject({ firmId: seeded.firmId, title: "澜峰资本" });
    expect(brief.contact).toMatchObject({ contactId: seeded.contactId, name: "李岸", title: "董事总经理" });
    const lines = (key: string): string[] => brief.sections.find((section) => section.key === key)!.lines.map((line) => line.text);
    expect(lines("firm")).toEqual(["澜峰资本", "投资人：李岸，董事总经理"]);
    expect(lines("history")).toEqual(["跟进状态：已路演", "11 月 20 日 反馈：想再看一下续约合同的期限分布。", "上次记的下一步：补一页续约口径说明"]);
    expect(lines("others")).toEqual(["别的项目里的往来：曜途科技 · 待推荐", "11 月 18 日 那边的反馈：那边先看路演材料。"]);
    expect(lines("project")).toEqual(["星析科技 · Leads", "负责人：我；团队：我", "项目文件：星析科技 BP v3.pdf（bp）"]);
    expect(lines("owed")).toEqual(["待交付事项：续约口径说明", "答应过的下一步：补一页续约口径说明", "还没做完的待办：补一页续约口径说明（11 月 29 日 11:00，没有指定人）"]);
    // 每一行带着它出自哪一条记录：反馈的编号是“对接记录编号:第几条”。
    const history = brief.sections[1]!.lines;
    expect(history[0]?.source).toBe(`tracklog:${tracklogRow().id}`);
    expect(history[1]).toMatchObject({ source: `feedback:${tracklogRow().id}:1`, at: "2026-11-20" });
    expect(brief.sections.flatMap((section) => section.lines).every((line) => typeof line.source === "string")).toBe(true);
    // 这场会一个半小时以前开的，还在“会前 48 小时到会后 2 小时”的窗口里：打开时报告和要点都补写了一次。
    expect(brief.points).toEqual({ state: "ready", items: [{ text: "对方关注续约数据和毛利率的口径。", sources: [`firm:${seeded.firmId}`] }] });
    expect(pointPrompts()).toBe(1);
    expect(reportPrompts()).toBe(1);
    expect(brief.report.state).toBe("ready");
    expect(brief.report.report?.blocks.map((block) => block.title)).toEqual(["背景", "上次说到哪", "今天的议题", "要问的问题", "分寸"]);
  });

  it("一场会什么记录都没有：三段各留一句话，不报错", async () => {
    const other = createProject(test, "proj-yaotu", "曜途科技");
    const eventId = String(test.service.create("calendar_events", {
      deal_id: String(other.id), is_custom: true, custom_meeting_name: "没有机构的会", meeting_type: "其他", meeting_name: "曜途科技·其他",
      start_time: new Date(MEETING_NOW.getTime() + 2 * HOUR).toISOString(), end_time: new Date(MEETING_NOW.getTime() + 3 * HOUR).toISOString(),
      location_type: "线下", location_address: "", attendees: [], notes: "",
    }).id);
    const service = meetingService(test);
    const brief = await service.brief(eventId);
    expect(brief.firm).toBeNull();
    expect(brief.contact).toBeNull();
    expect(brief.sections.map((section) => section.lines.map((line) => line.text))).toEqual([
      ["这场会没有记对方机构。"],
      ["这个项目对这家机构还没有对接记录。"],
      ["这家机构在别的项目里还没有往来。"],
      ["曜途科技 · Leads", "负责人：我；团队：我"],
      ["没有记下已承诺事项和待交付事项。"],
    ]);
    // 只有项目那两行带编号：要点引的就是它们。
    await service.tick();
    expect(briefRow(eventId)).toMatchObject({ state: "ready", attempts: 0 });
    expect(json(briefRow(eventId)!.points)).toEqual([{ text: "对方关注续约数据和毛利率的口径。", sources: [`deal:${other.id}`] }]);
  });

  it("会前 24 小时内出要点；不到点不出；会开完两个小时以后不补", async () => {
    const seeded = seedMeeting(test);
    const tomorrow = addEvent(test, seeded, { start: new Date(MEETING_NOW.getTime() + 22 * HOUR), end: new Date(MEETING_NOW.getTime() + 23 * HOUR), name: "明天的会" });
    const far = addEvent(test, seeded, { start: new Date(MEETING_NOW.getTime() + 3 * DAY), end: new Date(MEETING_NOW.getTime() + 3 * DAY + HOUR), name: "三天后的会" });
    const longOver = addEvent(test, seeded, {
      start: new Date(MEETING_NOW.getTime() - FA_MEETING_BRIEF_LATE_MS - MINUTE), end: new Date(MEETING_NOW.getTime() - FA_MEETING_BRIEF_LATE_MS), name: "早就开完的会",
    });
    const service = meetingService(test);

    await service.tick();
    // 今天上午那场刚开始完不久，补上；明天那场在 24 小时以内。另两场不出。
    expect(pointPrompts()).toBe(2);
    expect(test.prompts[0]).toContain("## 这场会前的资料");
    expect(test.prompts[0]).toContain("- 项目：星析科技；对方机构：澜峰资本；会议类型：投资人约见公司");
    const brief = await service.brief(tomorrow);
    // 引错的编号去掉了，引对的那一个留着。
    const expectedSource = `firm:${seeded.firmId}`;
    expect(brief.points).toEqual({ state: "ready", items: [{ text: "对方关注续约数据和毛利率的口径。", sources: [expectedSource] }] });
    expect((await service.brief(far)).points.state).toBe("none");
    expect((await service.brief(longOver)).points.state).toBe("none");
    expect(pointPrompts()).toBe(2);
    // 不到点就打开，不建行：三天后的会既没有要点，也没有报告。
    expect((await service.brief(far)).report.state).toBe("none");
    expect(briefRow(far)).toBeUndefined();
    // “今天的会”靠这个知道哪场会的简报有了：出了要点的两场是，另两场不在里面。
    // 报告在会前 48 小时起写：今天那场和明天那场都写了，三天后和早开完的没写。
    expect(reportPrompts()).toBe(2);
    expect(Object.fromEntries([...service.statesOf([seeded.eventId, tomorrow, far, longOver])].map(([id, state]) => [id, [state.briefReady, state.recordId]]))).toEqual({
      [seeded.eventId]: [true, null], [tomorrow]: [true, null],
    });
  });

  it("数据变了：一小时内不重写，过了一小时重写；人要重写就当场重写", async () => {
    // 昨天的会不在出要点的时限里，这场只有下面新加的那一场。
    const seeded = seedMeeting(test, { start: shanghai("2026-11-26", "10:00"), end: shanghai("2026-11-26", "11:00") });
    const soon = addEvent(test, seeded, { start: new Date(MEETING_NOW.getTime() + 2 * HOUR), end: new Date(MEETING_NOW.getTime() + 3 * HOUR), name: "下午的会" });
    const service = meetingService(test);
    await service.tick();
    expect((await service.brief(soon)).points.items).toHaveLength(1);

    test.service.update("deal_tracklog", String(tracklogRow().id), { next_action: "补一页续约口径说明" });
    await service.tick();
    expect(pointPrompts()).toBe(1);
    advance(61 * MINUTE);
    await service.tick();
    expect(pointPrompts()).toBe(2);
    // 记下的指纹就是现在这份数据的。
    expect(briefRow(soon)?.input_hash).toBe(briefHashOf(await service.brief(soon)));
    // 刚重写过：数据没再变，不重写。
    await service.tick();
    expect(pointPrompts()).toBe(2);

    test.service.update("deal_tracklog", String(tracklogRow().id), { owed: "续约口径说明" });
    const refreshed = await service.refreshBrief(soon);
    expect(pointPrompts()).toBe(3);
    expect(refreshed.sections.find((section) => section.key === "owed")?.lines[0]?.text).toBe("待交付事项：续约口径说明");
    const sourced = new Set(briefLinesOf(refreshed).map((line) => line.source));
    expect(refreshed.points.items[0]?.sources.length).toBeGreaterThan(0);
    expect(refreshed.points.items[0]?.sources.every((source) => sourced.has(source))).toBe(true);
  });

  it("要点写不出来：记下原因，按间隔重试两次后停下；打开简报不会重复叫模型；没有模型时当场停下", async () => {
    const seeded = seedMeeting(test, { start: shanghai("2026-11-26", "10:00"), end: shanghai("2026-11-26", "11:00") });
    const soon = addEvent(test, seeded, { start: new Date(MEETING_NOW.getTime() + 2 * HOUR), end: new Date(MEETING_NOW.getTime() + 3 * HOUR), name: "下午的会" });
    test.answer = () => { throw new Error("写不出来"); };
    const service = meetingService(test);
    await service.tick();
    expect((await service.brief(soon)).points).toEqual({ state: "pending", items: [] });
    expect(briefRow(soon)).toMatchObject({ state: "pending", attempts: 1, error: "写不出来" });
    // 打开简报不会再叫一次模型：失败的按间隔重试。
    await service.brief(soon);
    expect(pointPrompts()).toBe(1);
    advance(FA_MEETING_RETRY_DELAYS_MS[0]! + MINUTE);
    await service.tick();
    expect(briefRow(soon)).toMatchObject({ state: "pending", attempts: 2 });
    advance(FA_MEETING_RETRY_DELAYS_MS[1]! + MINUTE);
    await service.tick();
    expect(briefRow(soon)).toMatchObject({ state: "failed", attempts: 3, error: "写不出来" });
    expect((await service.brief(soon)).points.state).toBe("failed");

    const later = addEvent(test, seeded, { start: new Date(MEETING_NOW.getTime() + 20 * HOUR), end: new Date(MEETING_NOW.getTime() + 21 * HOUR), name: "晚上的会" });
    const bare = meetingService(test, { generate: null } as Partial<FaMeetingServiceDeps>);
    await bare.tick();
    expect(briefRow(later)).toMatchObject({ state: "failed", error: "没有配置模型" });
    await bare.dispose();
  });

  it("不在我日历里的会看不到简报", async () => {
    seedMeeting(test);
    const service = meetingService(test);
    await expect(service.brief("event-nope")).rejects.toMatchObject({ code: "not_found" });
    await expect(service.refreshBrief("event-nope")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("会议模块：自动搜索", () => {
  it("腾讯会议按一天切段来搜：同一段不重复搜，跨段才再搜", async () => {
    seedMeeting(test);
    test.feishu.status = async () => ({ ok: false, reason: "飞书账号没有登录" });
    const service = meetingService(test);
    await service.tick();
    expect(test.tencent.listCalls).toBe(1);
    expect(test.feishu.listCalls).toBe(0);
    await service.tick();
    expect(test.tencent.listCalls).toBe(1);
    // 一天切 12 段，每段 2 小时，段从本地零点对齐：11:00 搜过，11:59 还在同一段，12:01 进下一段才再搜。
    advance(59 * MINUTE);
    await service.tick();
    expect(test.tencent.listCalls).toBe(1);
    advance(2 * MINUTE);
    await service.tick();
    expect(test.tencent.listCalls).toBe(2);
    test.feishu.status = async () => ({ ok: true });
    await service.syncNow("feishu");
    await service.syncNow("tencent-meeting");
    expect((await service.status()).providers).toEqual([
      { provider: "tencent-meeting", connected: true, reason: null, lastSyncAt: test.clock.toISOString(), pausedUntil: null },
      { provider: "feishu", connected: true, reason: null, lastSyncAt: test.clock.toISOString(), pausedUntil: null },
    ]);
  });

  it("腾讯会议一天最多主动搜 5 次（个人版 10 次里一半留给读内容和手动操作）", async () => {
    seedMeeting(test);
    test.feishu.status = async () => ({ ok: false, reason: "飞书账号没有登录" });
    // 从本地零点开始：一天 12 段都在同一天里，自动搜索只花 5 次。
    test.clock = new Date("2026-11-27T16:00:00Z");
    const service = meetingService(test);
    for (let slice = 0; slice < 12; slice += 1) {
      await service.tick();
      advance(2 * HOUR);
    }
    expect(test.tencent.listCalls).toBe(5);
  });

  it("搜失败了十分钟后再试，不是每分钟都去撞", async () => {
    seedMeeting(test);
    test.tencent.listError = new Error("命令行超时");
    const service = meetingService(test);
    await service.tick();
    expect(test.tencent.listCalls).toBe(1);
    // 失败也一样：这一段里不再撞，等下一段（2 小时后）。
    advance(5 * MINUTE);
    await service.tick();
    expect(test.tencent.listCalls).toBe(1);
    advance(2 * HOUR);
    await service.tick();
    expect(test.tencent.listCalls).toBe(2);
    expect(test.logs.some((line) => line.includes("fa meeting sync failed"))).toBe(true);
  });

  it("飞书报额度用完：自动搜索停到下月 1 号，到点自己恢复", async () => {
    seedMeeting(test);
    test.feishu.listError = new FaMeetingProviderError("quota", "飞书接口的本月调用额度已用完");
    const service = meetingService(test);
    await service.tick();
    expect(test.feishu.listCalls).toBe(1);
    const paused = (await service.status()).providers.find((entry) => entry.provider === "feishu")!;
    expect(paused).toMatchObject({ connected: true, pausedUntil: "2026-11-30T16:10:00.000Z" });
    advance(3 * DAY);
    await service.tick();
    expect(test.feishu.listCalls).toBe(1);
    test.feishu.listError = null;
    test.clock = new Date("2026-11-30T16:10:30.000Z");
    await service.tick();
    expect(test.feishu.listCalls).toBe(2);
    expect((await service.status()).providers.find((entry) => entry.provider === "feishu")?.pausedUntil).toBeNull();
    expect(test.logs.some((line) => line.includes("quota exceeded"))).toBe(true);
  });

  it("搜到了就收进来：同一场会在两个平台各有一份录制时只整理一份；“今天的会”带上会议记录到了哪一步", async () => {
    const seeded = seedMeeting(test);
    test.tencent.remotes = [tencentRemote()];
    test.tencent.contents.set("rec-1", meetingContent());
    const feishuRemote: FaMeetingRemote = {
      provider: "feishu", remoteId: "obc1", remoteUrl: "https://vyi.feishu.cn/minutes/obc1", title: "澜峰资本 · 二次会议",
      startTime: MEETING_START, endTime: MEETING_END, participants: ["李岸"], meetingId: "m1", minuteToken: "obc1", noteId: null,
    };
    test.feishu.remotes = [feishuRemote];
    test.feishu.contents.set("obc1", meetingContent());
    const service = meetingService(test);
    await service.tick();
    // 两份录制都对上了这场会。第一份整理成草稿；第二份是同一场会的重复录制，不再出第二条草稿。
    const byProvider = Object.fromEntries(rowsOf(test, "fa_meeting_records").map((row) => [String(row.provider), row]));
    expect(Object.keys(byProvider).sort()).toEqual(["feishu", "tencent-meeting"]);
    expect(Object.values(byProvider).every((row) => row.event_id === seeded.eventId)).toBe(true);
    const drafted = Object.values(byProvider).find((row) => row.state === "drafted")!;
    const duplicate = Object.values(byProvider).find((row) => row.state === "ignored")!;
    expect(JSON.parse(String(duplicate.match))).toMatchObject({ method: "auto", duplicateOf: drafted.id });
    expect(pendingItems()).toHaveLength(1);
    expect(pointPrompts()).toBe(1);
    const state = service.statesOf([seeded.eventId]).get(seeded.eventId);
    expect(state).toMatchObject({ recordId: drafted.id, provider: drafted.provider, state: "drafted", inboxStatus: "pending", briefReady: true });
    const today = buildToday(test.db, { now: () => test.clock, timezone: TZ }, { meetingStates: service.statesOf });
    expect(today.meetings).toHaveLength(1);
    expect(today.meetings[0]).toMatchObject({ id: seeded.eventId, feedbackItemId: state?.inboxItemId, feedbackStatus: "pending", record: { id: state?.recordId, state: "drafted" } });
    // 重复的那一份不列在项目的会议里。
    expect(service.projectEntries(seeded.dealId).map((entry) => [entry.kind, entry.provider, entry.state])).toEqual([["record", drafted.provider, "drafted"], ["brief", null, "ready"]]);
  });

  it("下个月 1 号是哪一天", () => {
    // 下个月 1 号零点过十分，按会议所在的时区算。
    expect(nextMonthStart(new Date("2026-11-28T07:00:00Z"), TZ)).toBe("2026-11-30T16:10:00.000Z");
    expect(nextMonthStart(new Date("2026-12-15T07:00:00Z"), TZ)).toBe("2026-12-31T16:10:00.000Z");
    // 本地已经是 12 月 1 日零点过一分：算下个月，不算这个月。
    expect(nextMonthStart(new Date("2026-11-30T16:01:00Z"), TZ)).toBe("2026-12-31T16:10:00.000Z");
    expect(nextMonthStart(new Date("2026-11-30T15:59:00Z"), TZ)).toBe("2026-11-30T16:10:00.000Z");
    expect(nextMonthStart(new Date("2026-11-28T07:00:00Z"), "America/New_York")).toBe("2026-12-01T05:10:00.000Z");
  });
});

describe("会议模块：接口", () => {
  /** 挂好接口的一个网关，里面已经有一场整理好的会。 */
  async function mount(): Promise<{ server: ReturnType<typeof createApp>; service: FaMeetingService; seeded: SeededMeeting; itemId: string }> {
    const createApp = () => Fastify().withTypeProvider<TypeBoxTypeProvider>();
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-1", meetingContent());
    const service = meetingService(test);
    const server = createApp();
    await server.register(faMeetingRoutes({ db: test.db, service, inbox: meetingInbox(test, service) }));
    const record = await service.ingest(tencentRemote());
    return { server, service, seeded, itemId: String(record.inboxItemId) };
  }

  it("展开一条、确认（带取舍）、看简报、看项目里的会议、手动同步、看状态", async () => {
    const { server, seeded, itemId } = await mount();
    const view = await server.inject({ method: "GET", url: `/v1/fa-meeting/inbox/${itemId}` });
    expect(view.statusCode).toBe(200);
    expect(view.json().data).toMatchObject({ kind: "draft", record: { provider: "tencent-meeting" }, tracklog: { exists: true } });

    const confirmed = await server.inject({ method: "POST", url: `/v1/fa-meeting/inbox/${itemId}/confirm`, payload: { selection: { skipTodos: [1], skipSchedule: true } } });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().data).toMatchObject({ id: itemId, status: "confirmed" });
    expect(rowsOf(test, "fa_deal_todos")).toHaveLength(1);
    expect(rowsOf(test, "fa_calendar_events").some((event) => String(event.meeting_name).includes("三次会议"))).toBe(false);
    expect((await server.inject({ method: "POST", url: `/v1/fa-meeting/inbox/${itemId}/confirm` })).statusCode).toBe(422);

    const brief = await server.inject({ method: "GET", url: `/v1/fa-meeting/brief?eventId=${seeded.eventId}` });
    expect(brief.statusCode).toBe(200);
    expect(brief.json().data.sections.map((section: { key: string }) => section.key)).toEqual(["firm", "history", "others", "project", "owed"]);

    const entries = await server.inject({ method: "GET", url: `/v1/fa-meeting/projects/${seeded.dealId}/meetings` });
    expect(entries.statusCode).toBe(200);
    expect(entries.json().data.items).toMatchObject([
      { kind: "record", state: "confirmed", minutes: ["对方对企业服务方向有兴趣，认可续约率", "对方要求说明去年毛利率口径"] },
      { kind: "brief", eventId: seeded.eventId, state: "ready", title: "澜峰资本 · 二次会议", at: MEETING_START.toISOString() },
    ]);

    const synced = await server.inject({ method: "POST", url: "/v1/fa-meeting/sync", payload: { provider: "feishu" } });
    expect(synced.statusCode).toBe(200);
    expect(synced.json().data).toEqual({ synced: ["feishu"], seen: 0 });
    const status = await server.inject({ method: "GET", url: "/v1/fa-meeting/status" });
    expect(status.statusCode).toBe(200);
    expect(status.json().data.providers.map((provider: { provider: string; connected: boolean }) => [provider.provider, provider.connected])).toEqual([["tencent-meeting", true], ["feishu", true]]);
    await server.close();
  });

  it("驳回走接口；不存在的、不是会议的条目报 404", async () => {
    const { server, itemId } = await mount();
    const rejected = await server.inject({ method: "POST", url: `/v1/fa-meeting/inbox/${itemId}/reject` });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().data).toMatchObject({ id: itemId, status: "rejected" });
    expect((await server.inject({ method: "GET", url: "/v1/fa-meeting/inbox/inbox-nope" })).statusCode).toBe(404);
    expect((await server.inject({ method: "GET", url: "/v1/fa-meeting/brief?eventId=event-nope" })).statusCode).toBe(404);
    await server.close();
  });

  it("贴链接导入：说收到了哪一场；认不出报 404；没给内容报 400；额度用完报 429", async () => {
    const { server } = await mount();
    const remote: FaMeetingRemote = {
      provider: "feishu", remoteId: "obc1local", remoteUrl: "https://vyi.feishu.cn/minutes/obc1local", title: "和客户吃饭时录的",
      startTime: shanghai("2026-11-26", "19:00"), endTime: shanghai("2026-11-26", "19:40"), participants: [], meetingId: null, minuteToken: "obc1local", noteId: null,
    };
    test.feishu.remotes = [remote];
    const imported = await server.inject({ method: "POST", url: "/v1/fa-meeting/import", payload: { text: "https://vyi.feishu.cn/minutes/obc1local" } });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data).toMatchObject({ records: [{ provider: "feishu", title: "和客户吃饭时录的", state: "unmatched", dealId: null }], reasons: [] });
    expect((await server.inject({ method: "POST", url: "/v1/fa-meeting/import", payload: { text: "随便一句话" } })).statusCode).toBe(404);
    expect((await server.inject({ method: "POST", url: "/v1/fa-meeting/import", payload: { text: "  " } })).statusCode).toBe(400);
    test.feishu.resolve = async () => { throw new FaMeetingProviderError("quota", "额度用完"); };
    expect((await server.inject({ method: "POST", url: "/v1/fa-meeting/import", payload: { text: "https://vyi.feishu.cn/minutes/obcanother" } })).statusCode).toBe(429);
    await server.close();
  });

  it("从项目的“资料”里贴链接：不等模型就回话，整理在后台做完，只出一条", async () => {
    const { server, service, seeded } = await mount();
    const remote: FaMeetingRemote = {
      provider: "feishu", remoteId: "obc1local", remoteUrl: "https://vyi.feishu.cn/minutes/obc1local", title: "和客户吃饭时录的",
      startTime: shanghai("2026-11-26", "19:00"), endTime: shanghai("2026-11-26", "19:40"), participants: [], meetingId: null, minuteToken: "obc1local", noteId: null,
    };
    test.feishu.remotes = [remote];
    test.feishu.contents.set("obc1local", meetingContent());
    const imported = await server.inject({ method: "POST", url: "/v1/fa-meeting/import", payload: { text: "https://vyi.feishu.cn/minutes/obc1local", dealId: seeded.dealId } });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data.records).toMatchObject([{ provider: "feishu", dealId: seeded.dealId, state: "ready" }]);
    // 回话不等模型。巡检等后台的整理做完：这场会只有一条草稿，模型只叫过一次。
    await service.tick();
    const record = rowsOf(test, "fa_meeting_records").find((row) => row.remote_id === "obc1local");
    expect(record).toMatchObject({ state: "drafted", deal_id: seeded.dealId });
    const items = rowsOf(test, "fa_inbox_items").filter((row) => row.kind === "minutes" && row.status === "pending");
    expect(items).toHaveLength(2);
    expect(items.filter((row) => row.source_ref === `fa-meeting:${record!.id}`)).toHaveLength(1);
    // 这次巡检新叫了三回：导入那场会的整理；日历里今天上午那场在 48 小时窗口内，
    // 参会简报补写一次（上午 09:30 开、10:30 结束，11:00 巡检没到“会后 2 小时”），要点也补一次。
    expect(reportPrompts()).toBe(1);
    expect(pointPrompts()).toBe(1);
    expect(draftPrompts()).toHaveLength(2);
    // 再贴一次不重复。
    const again = await server.inject({ method: "POST", url: "/v1/fa-meeting/import", payload: { text: "https://vyi.feishu.cn/minutes/obc1local", dealId: seeded.dealId } });
    expect(again.json().data.records[0]).toMatchObject({ id: record!.id, state: "drafted" });
    expect(rowsOf(test, "fa_meeting_records")).toHaveLength(2);
    await server.close();
  });
});
