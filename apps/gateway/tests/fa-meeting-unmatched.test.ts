import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { faInboxItems } from "../src/infrastructure/database/schema.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { inboxItemViews } from "../src/modules/fa-workbench/view-items.js";
import { FaMeetingProviderError } from "../src/modules/fa-meeting/errors.js";
import { FA_MEETING_UNASSIGNED } from "../src/modules/fa-meeting/types.js";
import type { FaMeetingRemote } from "../src/modules/fa-meeting/types.js";
import {
  countsOf, createMeetingDb, meetingContent, meetingInbox, meetingService, rowsOf, seedMeeting, shanghai, tencentRemote,
  type FaMeetingTestDb,
} from "./fa-meeting-testkit.js";

const ME = "u-me";
/** 今天下午四点，日历里没有会的时间。 */
const OFF_MEETING_START = shanghai("2026-11-27", "16:00");
const OFF_MEETING_END = shanghai("2026-11-27", "16:30");

let test: FaMeetingTestDb;

beforeEach(() => {
  test = createMeetingDb();
});
afterEach(() => {
  test.cleanup();
});

const pendingItems = () => rowsOf(test, "fa_inbox_items").filter((row) => row.kind === "minutes" && row.status === "pending" && row.deleted_at === null);
const recordOf = (remoteId: string) => rowsOf(test, "fa_meeting_records").find((row) => row.remote_id === remoteId);
const eventOf = (id: unknown) => rowsOf(test, "fa_calendar_events").find((event) => event.id === id);
/** 确认时带的东西：队列的类型只写了旧那两种条目的，会议条目的由处理器自己认。 */
const edits = (value: Record<string, unknown>) => value as never;

/** 日历里没有的一场会的录制。 */
const offMeetingRemote = (overrides: Partial<FaMeetingRemote> = {}): FaMeetingRemote => tencentRemote({
  remoteId: "rec-lost", title: "沈禾的快速会议", startTime: OFF_MEETING_START, endTime: OFF_MEETING_END, ...overrides,
});

describe("会议模块：对不上项目的录制", () => {
  it("对不上任何一场会：进“等你确认”让人选。选了项目就补一条日程，接着整理", async () => {
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-lost", meetingContent());
    const service = meetingService(test);
    const inbox = meetingInbox(test, service);

    const record = await service.ingest(offMeetingRemote());
    expect(record).toMatchObject({ state: "unmatched", dealId: null, firmId: null, eventId: null, inboxItemId: expect.any(String) });
    const item = pendingItems()[0]!;
    expect(item).toMatchObject({
      kind: "minutes", tier: "single", title: "对不上项目的录制 · 沈禾的快速会议", meta: "腾讯会议", project_room_id: FA_MEETING_UNASSIGNED,
      source_ref: `fa-meeting:${record.id}`,
    });
    expect(JSON.parse(String(item.payload))).toEqual({ kind: "link", recordId: record.id });
    expect(service.inboxView(String(item.id))).toMatchObject({ kind: "link", candidates: [], record: { inboxStatus: "pending" } });
    // 没挂会议模块的队列能读它：项目名是空的，专属内容原样给界面。
    const row = test.db.select().from(faInboxItems).where(sql`${faInboxItems.id} = ${item.id}`).get()!;
    expect(inboxItemViews(test.db, [row])[0]).toMatchObject({ projectTitle: "", detail: { kind: "link" } });
    // 通用的确认入口带不了“选了哪个项目”，所以不让确认。
    expect(() => inbox.confirmMany([String(item.id)], ME)).toThrowError("meeting_link_needs_project");
    // 还没取转写：对不上的录制只存标题和时间。
    expect(test.tencent.readCalls).toEqual([]);

    const eventsBefore = countsOf(test).events;
    const linked = inbox.confirm(String(item.id), ME, edits({ dealId: seeded.dealId }));
    expect(linked).toMatchObject({ status: "confirmed", writes: { kind: "meeting-link", dealId: seeded.dealId, eventId: expect.any(String) } });
    // 参会人认得出澜峰资本的联系人：机构顺带认上，所以补的是一场路演。时间取录制上的。
    const created = eventOf((linked.writes as { eventId: string }).eventId);
    expect(created).toMatchObject({ deal_id: seeded.dealId, firm_id: seeded.firmId, contact_id: seeded.contactId, meeting_type: "投资人约见公司", meeting_name: "星析科技·投资人约见公司", location_type: "线上" });
    expect(created?.start_time).toBe(OFF_MEETING_START.getTime());
    expect(countsOf(test).events).toBe(eventsBefore + 1);

    await service.tick();
    expect(recordOf("rec-lost")).toMatchObject({ state: "drafted", deal_id: seeded.dealId, firm_id: seeded.firmId, contact_id: seeded.contactId, event_id: created!.id });
    expect(test.tencent.readCalls).toEqual(["rec-lost"]);
    const next = pendingItems();
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ title: "会后整理 · 沈禾的快速会议", project_room_id: "proj-xingxi", payload: JSON.stringify({ kind: "draft", recordId: record.id }) });
  });

  it("人没选机构、参会人也认不出机构：补的日程不带机构，整理出的草稿不写对接记录", async () => {
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-lost", meetingContent());
    const service = meetingService(test);
    const inbox = meetingInbox(test, service);
    const record = await service.ingest(offMeetingRemote({ participants: [] }));
    const linked = inbox.confirm(String(record.inboxItemId), ME, edits({ dealId: seeded.dealId }));
    const created = eventOf((linked.writes as { eventId: string }).eventId);
    expect(created).toMatchObject({ firm_id: null, meeting_type: "其他", meeting_name: "星析科技·其他" });
    await service.tick();
    expect(recordOf("rec-lost")).toMatchObject({ state: "drafted", deal_id: seeded.dealId, firm_id: null });
    const before = countsOf(test);
    inbox.confirm(String(pendingItems()[0]!.id), ME);
    // 没有机构就没有对接记录可写：只多了待办和日程。
    expect(countsOf(test)).toMatchObject({ tracklog: before.tracklog, oldFeedbacks: before.oldFeedbacks, oldEngagements: before.oldEngagements });
    expect(countsOf(test).todos).toBe(before.todos + 2);
  });

  it("人挑了日历里已有的一场会：不补日程，机构和投资人跟那一场走", async () => {
    const seeded = seedMeeting(test);
    const service = meetingService(test);
    const inbox = meetingInbox(test, service);
    const record = await service.ingest(offMeetingRemote({ remoteId: "rec-pick" }));
    const eventsBefore = countsOf(test).events;
    inbox.confirm(String(record.inboxItemId), ME, edits({ dealId: seeded.dealId, eventId: seeded.eventId }));
    expect(recordOf("rec-pick")).toMatchObject({ deal_id: seeded.dealId, firm_id: seeded.firmId, contact_id: seeded.contactId, event_id: seeded.eventId, match: expect.stringContaining('"method":"manual"') });
    expect(countsOf(test).events).toBe(eventsBefore);
    // 挑的会不在选的项目里：报错，什么都不动。不选项目也报错。
    const other = await service.ingest(offMeetingRemote({ remoteId: "rec-x" }));
    expect(() => inbox.confirm(String(other.inboxItemId), ME, edits({ dealId: seeded.dealId, eventId: "event-not-in-deal" }))).toThrowError("选的那场会不在这个项目里");
    expect(() => inbox.confirm(String(other.inboxItemId), ME)).toThrowError("要先选一个项目");
    expect(() => inbox.confirm(String(other.inboxItemId), ME, edits({ dealId: "deal-nope" }))).toThrowError("项目不在了");
    expect(recordOf("rec-x")?.state).toBe("unmatched");
    expect(pendingItems()).toHaveLength(1);
    expect(countsOf(test).events).toBe(eventsBefore);
  });

  it("对得上的时间里有好几场会、分不出是哪一场：留给人选，把候选按分数列出来", async () => {
    // 日历里这个时间有两场会：澜峰资本一场，恒曜资本一场。
    const seeded = seedMeeting(test, { start: OFF_MEETING_START, end: OFF_MEETING_END });
    test.tencent.contents.set("rec-lost", meetingContent());
    // 同一个时间的另一场会：另一家机构。参会的两个人一边一个。
    const otherFirm = test.service.create("investment_firms", { org_name: "恒曜资本" });
    const otherContact = test.service.create("investor_contacts", { firm_id: String(otherFirm.id), name: "周舟", title: "副总裁" });
    test.service.create("calendar_events", {
      deal_id: seeded.dealId, firm_id: String(otherFirm.id), contact_id: String(otherContact.id), is_custom: true, custom_meeting_name: "恒曜资本 · 初会",
      meeting_type: "投资人约见公司", meeting_name: "星析科技·投资人约见公司", start_time: OFF_MEETING_START.toISOString(), end_time: OFF_MEETING_END.toISOString(),
      location_type: "线上", location_address: "", attendees: [], notes: "",
    });
    const service = meetingService(test);
    const record = await service.ingest(offMeetingRemote({ title: "沈禾的会议", participants: ["李岸", "周舟"] }));
    expect(record.state).toBe("unmatched");
    const view = service.inboxView(String(record.inboxItemId));
    expect(view.candidates).toHaveLength(2);
    expect(view.candidates.map((candidate) => candidate.score)).toEqual([2, 2]);
    expect(view.evidence).toContain("参会人对上会议的投资人：李岸");
    // 人选了其中一场：不补日程。
    const picked = view.candidates[1]!.eventId;
    const inbox = meetingInbox(test, service);
    inbox.confirm(String(record.inboxItemId), ME, edits({ dealId: seeded.dealId, eventId: picked }));
    expect(recordOf("rec-lost")?.event_id).toBe(picked);
    expect(countsOf(test).events).toBe(2);
    await service.tick();
    expect(recordOf("rec-lost")).toMatchObject({ state: "drafted", event_id: picked });
  });

  it("忽略对不上的录制：什么都不建，以后的同步也不把它翻出来", async () => {
    seedMeeting(test);
    test.tencent.remotes = [offMeetingRemote({ participants: [] })];
    const service = meetingService(test);
    const inbox = meetingInbox(test, service);
    const eventsBefore = countsOf(test).events;
    await service.ingest(offMeetingRemote({ participants: [] }));
    expect(inbox.reject(String(pendingItems()[0]!.id), ME)).toMatchObject({ status: "rejected", writes: null });
    expect(recordOf("rec-lost")?.state).toBe("ignored");
    await service.syncNow("tencent-meeting");
    expect(pendingItems()).toEqual([]);
    expect(countsOf(test).events).toBe(eventsBefore);
    expect(new FaInboxService(test.db).list({ projectRoomId: FA_MEETING_UNASSIGNED })).toHaveLength(1);
  });

  it("腾讯会议的录制列表里不带参会人：有时间对得上的会却没有证据时，读一次转写拿发言人再对", async () => {
    const seeded = seedMeeting(test);
    test.tencent.contents.set("rec-1", meetingContent());
    test.tencent.contents.set("rec-none", meetingContent());
    const service = meetingService(test);
    const record = await service.ingest(tencentRemote({ title: "沈禾的会议", participants: [] }));
    expect(record).toMatchObject({ state: "drafted", dealId: seeded.dealId, eventId: seeded.eventId, participants: ["李岸", "王珉"] });
    expect(record.match).toMatchObject({ method: "auto" });
    // 为对会读的那一次转写留给整理用，不读第二次。
    expect(test.tencent.readCalls).toEqual(["rec-1"]);
    expect(pendingItems()).toHaveLength(1);
    // 时间对不上任何一场会：不为对会去读转写，直接留给人选。
    await service.ingest(offMeetingRemote({ remoteId: "rec-none", title: "沈禾的会议", participants: [] }));
    expect(recordOf("rec-none")).toMatchObject({ state: "unmatched" });
    expect(test.tencent.readCalls).toEqual(["rec-1"]);
  });

  it("从项目的“资料”里贴链接：直接归到这个项目，机构认得出就顺带认上", async () => {
    const seeded = seedMeeting(test);
    const remote: FaMeetingRemote = {
      provider: "feishu", remoteId: "obc1local", remoteUrl: "https://vyi.feishu.cn/minutes/obc1local", title: "和客户吃饭时录的",
      startTime: shanghai("2026-11-26", "19:00"), endTime: shanghai("2026-11-26", "19:40"), participants: ["李岸"], meetingId: null, minuteToken: "obc1local", noteId: null,
    };
    test.feishu.remotes = [remote];
    test.feishu.contents.set("obc1local", meetingContent());
    const service = meetingService(test);
    const outcome = await service.importText("https://vyi.feishu.cn/minutes/obc1local", seeded.dealId);
    expect(outcome).toEqual({ records: [expect.objectContaining({ state: "drafted", dealId: seeded.dealId, firmId: seeded.firmId, contactId: seeded.contactId })], reasons: [] });
    expect(pendingItems()).toHaveLength(1);
    // 链接是飞书的，不去问腾讯会议。
    expect(test.feishu.resolveCalls).toEqual(["https://vyi.feishu.cn/minutes/obc1local"]);
    expect(test.tencent.resolveCalls).toEqual([]);
    expect(eventOf(outcome.records[0]!.eventId)).toMatchObject({ firm_id: seeded.firmId, contact_id: seeded.contactId, meeting_type: "投资人约见公司" });
    // 贴过一次了，再贴不重复。
    expect((await service.importText("https://vyi.feishu.cn/minutes/obc1local", seeded.dealId)).records[0]!.id).toBe(outcome.records[0]!.id);
    expect(pendingItems()).toHaveLength(1);
  });

  it("9 位会议号两个平台都可能：先问腾讯会议，没有再问飞书", async () => {
    seedMeeting(test);
    const byNumber = tencentRemote({ provider: "feishu", remoteId: "obc-number", title: "澜峰资本 · 二次会议" });
    test.feishu.resolve = async (text) => {
      test.feishu.resolveCalls.push(text);
      return text === "123456789" ? [byNumber] : [];
    };
    test.feishu.contents.set("obc-number", meetingContent());
    const service = meetingService(test);
    const outcome = await service.importText("123456789");
    expect(outcome.records[0]).toMatchObject({ state: "drafted", provider: "feishu" });
    expect(outcome.records.map((record) => [record.provider, record.remoteId])).toEqual([["feishu", "obc-number"]]);
    expect(test.tencent.resolveCalls).toEqual(["123456789"]);
    expect(test.feishu.resolveCalls).toEqual(["123456789"]);
  });

  it("贴的东西认不出、平台没连上、额度用完：各报各的，什么都不建", async () => {
    const seeded = seedMeeting(test);
    const service = meetingService(test);
    await expect(service.importText("   ")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(service.importText("随便一句话")).rejects.toMatchObject({ code: "not_found", message: "认不出这个链接或会议号" });
    test.feishu.resolve = async () => { throw new FaMeetingProviderError("quota", "额度用完"); };
    await expect(service.importText("https://vyi.feishu.cn/minutes/obcwhatever")).rejects.toMatchObject({ code: "quota_exceeded", message: "额度用完" });
    test.feishu.status = async () => ({ ok: false, reason: "飞书账号没有登录" });
    await expect(service.importText("https://vyi.feishu.cn/minutes/obcwhatever")).rejects.toMatchObject({ code: "not_found", message: "飞书账号没有登录" });
    await expect(service.importText("https://vyi.feishu.cn/minutes/obcwhatever", "deal-nope")).rejects.toMatchObject({ code: "not_found", message: "项目不在了" });
    expect(rowsOf(test, "fa_meeting_records")).toEqual([]);
    expect(seeded.dealId).toBeTruthy();
  });
});
