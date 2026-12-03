import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  documents,
  faDealTracklog,
  faInvestmentFirms,
  faInvestorContacts,
  faExtDealTracklog,
  faProjects,
  fileEntries,
  roomDocumentLinks,
  roomEntityFacts,
  roomLocalActions,
  rooms,
} from "../src/infrastructure/database/schema.js";
import { zonedTimeToUtc } from "../src/modules/diary/utils.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { resourceOf } from "../src/modules/fa-data/resources.js";
import { insertRow } from "../src/modules/fa-data/rows.js";
import { FaArchiveService } from "../src/modules/fa-archive/service.js";
import { FaDealService } from "../src/modules/fa-workbench/deals.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { faWorkbenchRoutes } from "../src/modules/fa-workbench/routes.js";
import { FaWorkbenchError } from "../src/modules/fa-workbench/shared.js";
import { buildInstitutionProfile } from "../src/modules/fa-workbench/view-institution.js";
import { buildProjectTimeline, buildProjectWorkbench } from "../src/modules/fa-workbench/view-project.js";
import { buildSidebar } from "../src/modules/fa-workbench/view-sidebar.js";
import { buildProjectMaterials, type FaRoomFileLister } from "../src/modules/fa-workbench/view-materials.js";
import { buildToday, type FaMeetingStatesOf } from "../src/modules/fa-workbench/view-today.js";
import { FA_TEST_ENV, FA_TEST_NOW, createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

const P1 = "proj-xingxi";
const P2 = "proj-yaotu";
const P3 = "proj-merged";
const I1 = "inst-lanfeng";
const I2 = "inst-hengyao";
const I3 = "inst-qilin";
const PERSON = "person-wang";
const TZ = FA_TEST_ENV.timezone;
const shanghai = (date: string, time: string) => zonedTimeToUtc(date, time, TZ);
/** 推进到环节十一的时刻：固定时钟的一分钟之后。天数按建档时间算，与它无关。 */
const STEP_ENTERED_AT = new Date(FA_TEST_NOW.getTime() + 60_000);
const DAY = 86_400_000;

let testDb: FaTestDb;
let feedbackItemId: string;
let autoItemId: string;
let overdueTaskId: string;
let signalItemId: string;

const addTask = (roomId: string, id: string, title: string, dueAt: Date | null, completed = false) =>
  testDb.db.insert(roomLocalActions).values({
    id, roomId, kind: "task", title, dueAt,
    status: completed ? "completed" : "needsAction",
    completedAt: completed ? FA_TEST_NOW : null,
    createdBy: "user", createdAt: FA_TEST_NOW, updatedAt: FA_TEST_NOW,
  }).run();
const addMeeting = (roomId: string, id: string, title: string, startedAt: Date, endAt: Date | null = null) =>
  testDb.db.insert(roomLocalActions).values({
    id, roomId, kind: "schedule", title, startedAt, endAt,
    createdBy: "user", createdAt: FA_TEST_NOW, updatedAt: FA_TEST_NOW,
  }).run();
const addFact = (id: string, roomId: string, content: string,
  extra: Partial<typeof roomEntityFacts.$inferInsert> = {}) =>
  testDb.db.insert(roomEntityFacts).values({
    id, roomId, factId: id, content,
    sourceKind: "everroom-doc", sourceId: "doc-1", sourceVersion: 1, grade: "fact", ...extra,
  }).run();

beforeAll(() => {
  testDb = createFaWorkbenchDb();
  const { db } = testDb;
  seedRoom(db, P1, "星析科技", "项目");
  seedRoom(db, P2, "曜途科技", "项目");
  seedRoom(db, P3, "已合并的项目", "项目");
  seedRoom(db, I1, "澜峰资本", "机构");
  seedRoom(db, I2, "恒曜资本", "机构");
  seedRoom(db, I3, "启林创投", "机构");
  seedRoom(db, PERSON, "王珉", "人物");
  db.update(rooms).set({ lifecycle: "merged" }).where(eq(rooms.id, P3)).run();

  const deals = new FaDealService(db, () => FA_TEST_NOW);
  deals.moveToStep(deals.ensureForProject(P1).id, 11, STEP_ENTERED_AT);

  const archive = new FaArchiveService(db);
  archive.upsertFund({ institutionRoomId: I1, name: "澜峰创投二期", status: "active", investmentPeriodEnd: 2027 });
  archive.upsertFund({ institutionRoomId: I3, name: "启林一期", status: "inactive", investmentPeriodEnd: 2024 });
  archive.upsertPosition({ personRoomId: PERSON, institutionRoomId: I1, title: "合伙人", icMember: true });
  // 接触记录只认新表，在 seedNewTables 里造。

  overdueTaskId = "task-overdue";
  addTask(P1, overdueTaskId, "发前五大客户续约补充材料", new Date(FA_TEST_NOW.getTime() - DAY));
  addTask(P1, "task-today", "催星析 COO 交续约合同", shanghai("2026-11-25", "18:00"));
  addTask(P1, "task-soon", "收青楝资本跟投意向函", new Date(FA_TEST_NOW.getTime() + 2 * DAY));
  addTask(P1, "task-nodue", "没有截止时间的任务", null);
  addTask(P1, "task-done", "已完成的任务", new Date(FA_TEST_NOW.getTime() - DAY), true);
  addTask(P2, "task-overdue-2", "收客户结构补充材料", new Date(FA_TEST_NOW.getTime() - 3 * DAY));

  addMeeting(P1, "meeting-1", "澜峰资本 · 二次会议", shanghai("2026-11-25", "10:00"), shanghai("2026-11-25", "10:45"));
  addMeeting(P1, "meeting-2", "恒曜资本 · 初会", shanghai("2026-11-25", "14:00"));
  addMeeting(P1, "meeting-3", "明天的会", shanghai("2026-11-26", "10:00"));
  addMeeting(P2, "meeting-4", "曜途科技 · 周会", shanghai("2026-11-25", "11:00"), shanghai("2026-11-25", "11:40"));

  const inbox = new FaInboxService(db, FA_TEST_ENV);
  feedbackItemId = inbox.createFromFeedbackDraft({
    roomId: P1, institutionRoomId: I1, personRoomId: PERSON, meetingAt: "2026-11-25 10:00",
    disposition: "strong_interest", projectUpdates: "对方本周内要数据室清单",
    tier: "batch", scheduleActionId: "meeting-1",
    task: { title: "发数据室清单给王珉", assignee: null, dueAt: FA_TEST_NOW },
  }).id;
  signalItemId = inbox.create({
    kind: "signal", tier: "single", title: "青楝资本", projectRoomId: P1,
    payload: { scope: "institution", text: "老股东跟投意愿明确" },
  }).id;
  autoItemId = inbox.createAuto({
    kind: "minutes", title: "启林创投 电话纪要", projectRoomId: P1, payload: {},
    writes: { factGroupKey: null, taskIds: [] },
  }).id;
  const handled = inbox.createFromFeedbackDraft({
    roomId: P2, disposition: "interest", projectUpdates: "拟跟投", tier: "batch",
  });
  inbox.confirm(handled.id, "李展萍");

  db.insert(documents).values({ id: "doc-1", title: "BP v3.2", contentJson: {}, origin: "import" }).run();
  db.insert(roomDocumentLinks).values({ roomId: P1, documentId: "doc-1" }).run();

  addFact("fact-signal", I1, "会议信号（2026-11-20）：本期优先看企业服务");
  addFact("fact-artifact", I1, "来自生成产物的数字", { sourceKind: "file", sourceId: "file-artifact" });
  addFact("fact-opinion", I1, "只是观点，不算信号", { grade: "opinion" });
  db.insert(fileEntries).values({
    id: "file-artifact", sourceKind: "agent-generated", sourceKey: "test:file-artifact",
    originalName: "产物.docx", extension: ".docx", currentVersionId: "fver-1", state: "ready",
  }).run();

  seedNewTables(db);
});

/**
 * 新表里的会议和待办。“今天的会”“今天到期”读的是它们（照线上库导入进来的样子）。
 * 直接写表，不带出排会、建待办时接口里的规则。
 */
function seedNewTables(db: FaTestDb["db"]): void {
  ensureFaLocalData(db, FA_TEST_NOW);
  const dealOf = (roomId: string): string => String(db.select({ id: faProjects.id }).from(faProjects).where(eq(faProjects.roomId, roomId)).get()!.id);
  const at = FA_TEST_NOW.toISOString();
  const stamps = { created_at: at, updated_at: at };
  // 抄数据时已经给有任职的机构建了行；没有的补一行。
  const firmOf = (roomId: string, name: string): string => {
    const existing = db.select({ id: faInvestmentFirms.id }).from(faInvestmentFirms).where(eq(faInvestmentFirms.roomId, roomId)).get();
    if (existing) return String(existing.id);
    const id = `firm-${roomId}`;
    insertRow(db, resourceOf("investment_firms"), { id, room_id: roomId, org_name: name, ...stamps });
    return id;
  };
  const lanfeng = firmOf(I1, "澜峰资本");
  const hengyao = firmOf(I2, "恒曜资本");
  // 澜峰这条接触记录：旧表里有一行，新表里也有一行（线上库导入后的样子）。读的时候以新表为准，不重复。
  const wang = db.select({ id: faInvestorContacts.id }).from(faInvestorContacts).where(eq(faInvestorContacts.roomId, PERSON)).get();
  const lanfengTracklog = db.select({ id: faDealTracklog.id }).from(faDealTracklog)
    .where(and(eq(faDealTracklog.dealId, dealOf(P1)), eq(faDealTracklog.firmId, lanfeng))).get();
  const lanfengValues = {
    follow_status: "持续跟进中",
    disposition: "interest", reasons: [], step: "推进中", next_action: "发数据室清单",
    owed: "数据室清单", last_contact_at: "2026-11-24",
    ...(wang?.id ? { contact_id: wang.id } : {}),
  };
  if (lanfengTracklog) {
    db.update(faDealTracklog).set({
      followStatus: "持续跟进中",
      contactId: wang?.id ?? null,
      updatedAt: FA_TEST_NOW,
    }).where(eq(faDealTracklog.id, lanfengTracklog.id)).run();
    db.update(faExtDealTracklog).set({
      disposition: "interest", reasons: [], step: "推进中", nextAction: "发数据室清单",
      owed: "数据室清单", lastContactAt: "2026-11-24",
    }).where(eq(faExtDealTracklog.recordId, lanfengTracklog.id)).run();
  } else {
    insertRow(db, resourceOf("deal_tracklog"), {
      id: "tl-lanfeng", deal_id: dealOf(P1), firm_id: lanfeng, investor_feedbacks: [], contact_ids: [], ...stamps, ...lanfengValues,
    });
  }
  const event = (id: string, roomId: string, values: Record<string, unknown>) => insertRow(db, resourceOf("calendar_events"), {
    id, deal_id: dealOf(roomId), is_custom: false, custom_meeting_name: "", location_type: "线下", location_address: "",
    attendees: [], notes: "", ...stamps, ...values,
  });
  event("event-1", P1, { firm_id: lanfeng, contact_id: null, meeting_type: "投资人约见公司", meeting_name: "星析科技·投资人约见公司",
    custom_meeting_name: "澜峰资本 · 二次会议", is_custom: true, start_time: shanghai("2026-11-25", "10:00").toISOString(), end_time: shanghai("2026-11-25", "10:45").toISOString() });
  event("event-2", P1, { firm_id: hengyao, contact_id: null, meeting_type: "投资人约见公司", meeting_name: "星析科技·投资人约见公司",
    custom_meeting_name: "恒曜资本 · 初会", is_custom: true, start_time: shanghai("2026-11-25", "14:00").toISOString(), end_time: shanghai("2026-11-25", "15:00").toISOString() });
  event("event-3", P1, { firm_id: null, contact_id: null, meeting_type: "其他", meeting_name: "明天的会", is_custom: true,
    start_time: shanghai("2026-11-26", "10:00").toISOString(), end_time: shanghai("2026-11-26", "11:00").toISOString() });
  event("event-4", P2, { firm_id: null, contact_id: null, meeting_type: "其他", meeting_name: "曜途科技 · 周会", is_custom: true,
    start_time: shanghai("2026-11-25", "11:00").toISOString(), end_time: shanghai("2026-11-25", "11:40").toISOString() });
  // 待办自动占的那一小时：不算会。
  event("event-todo-slot", P1, { firm_id: null, contact_id: null, meeting_type: "内部会议", meeting_name: "DDL-星析科技-收跟投意向函",
    start_time: shanghai("2026-11-27", "17:00").toISOString(), end_time: shanghai("2026-11-27", "18:00").toISOString() });

  const todo = (id: string, roomId: string, title: string, deadline: Date, completed = false) => insertRow(db, resourceOf("deal_todos"), {
    id, deal_id: dealOf(roomId), title, description: "", deadline: deadline.toISOString(), assignees: [], completed, ...stamps,
  });
  todo("todo-overdue", P1, "发前五大客户续约补充材料", new Date(FA_TEST_NOW.getTime() - DAY));
  todo("todo-today", P1, "催星析 COO 交续约合同", shanghai("2026-11-25", "18:00"));
  todo("todo-soon", P1, "收青楝资本跟投意向函", new Date(FA_TEST_NOW.getTime() + 2 * DAY));
  todo("todo-done", P1, "已完成的待办", new Date(FA_TEST_NOW.getTime() - DAY), true);
  todo("todo-overdue-2", P2, "收客户结构补充材料", new Date(FA_TEST_NOW.getTime() - 3 * DAY));
  // 已丢失的项目不再有会，它的待办也不列。
  todo("todo-lost", P3, "丢失项目里的待办", new Date(FA_TEST_NOW.getTime() - DAY));
  db.run(sql`update fa_projects set status = 'Lose' where room_id = ${P3}`);
  // 名单名称下面显示的是项目档案里的融资轮次：星析填了，曜途没填。
  db.run(sql`update fa_projects set funding_round = 'B轮' where room_id = ${P1}`);
}

afterAll(() => {
  testDb.cleanup();
});

describe("FA 工作台：名单", () => {
  it("项目按状态和环节排序，已合并的项目不出现；没有交易的项目按环节一显示", () => {
    const sidebar = buildSidebar(testDb.db, FA_TEST_ENV);
    expect(sidebar.pendingCount).toBe(2);
    expect(sidebar.projects.map((project) => project.projectRoomId)).toEqual([P1, P2]);

    const [xingxi, yaotu] = sidebar.projects;
    expect(xingxi?.presence).toMatchObject({ mood: "need", rank: 0, pendingInbox: 2, overdueTasks: 1, owed: 1 });
    expect(xingxi?.step).toMatchObject({
      n: 11, name: "会后反馈与跟进", gate: "会后回写", days: 11, enteredAt: STEP_ENTERED_AT.toISOString(),
    });
    expect(xingxi?.dealId).not.toBeNull();
    expect(xingxi?.fundingRound).toBe("B轮");
    expect(yaotu?.fundingRound).toBeNull();
    expect(yaotu?.presence).toMatchObject({ mood: "alert", rank: 1, pendingInbox: 0, overdueTasks: 1 });
    expect(yaotu?.step).toMatchObject({ n: 1, name: "项目获取与登记", gate: null, days: 11 });
    expect(yaotu?.dealId).toBeNull();
  });

  it("机构状态由基金档案推出；未确认的行数被统计", () => {
    const institutions = buildSidebar(testDb.db, FA_TEST_ENV).institutions;
    const byId = new Map(institutions.map((institution) => [institution.roomId, institution]));
    expect(byId.get(I1)).toMatchObject({ title: "澜峰资本", status: "active", periodEnd: 2027, unconfirmed: 2 });
    expect(byId.get(I2)).toMatchObject({ status: "unknown", periodEnd: null, unconfirmed: 0 });
    expect(byId.get(I3)).toMatchObject({ status: "inactive", periodEnd: null, unconfirmed: 1 });
  });

  it("名单带十五个环节的名称和关口", () => {
    const { steps } = buildSidebar(testDb.db, FA_TEST_ENV);
    expect(steps).toHaveLength(15);
    expect(steps[2]).toEqual({ n: 3, name: "评估与内部立项", gate: "立项" });
    expect(steps[0]).toMatchObject({ n: 1, name: "项目获取与登记", gate: null });
  });
});

describe("FA 工作台：资料", () => {
  const listFiles: FaRoomFileLister = () => [
    { id: "file-bp", originalName: "BP v3.pptx", sourceKind: "manual-upload", uploadedAt: FA_TEST_NOW, updatedAt: new Date(FA_TEST_NOW.getTime() - DAY) },
    { id: "file-web", originalName: "澜峰资本官网", sourceKind: "web-clipper", uploadedAt: FA_TEST_NOW, updatedAt: new Date(FA_TEST_NOW.getTime() - 2 * DAY) },
    { id: "file-md", originalName: "BP v3.2.md", sourceKind: "manual-upload", uploadedAt: FA_TEST_NOW, updatedAt: FA_TEST_NOW },
  ];

  it("文档和文件合成一张清单，按更新时间倒序；已转成文档的 md 原件不重复列", () => {
    testDb.db.insert(fileEntries).values({
      id: "file-bp", sourceKind: "manual-upload", sourceKey: "test:file-bp",
      originalName: "BP v3.pptx", extension: ".pptx", state: "ready",
    }).run();

    const { items } = buildProjectMaterials(testDb.db, P1, listFiles);

    expect(items.map((item) => [item.kind, item.id, item.title, item.detail])).toEqual([
      ["doc", "doc-1", "BP v3.2", "import"],
      ["file", "file-bp", "BP v3.pptx", "PPTX"],
      ["web", "file-web", "澜峰资本官网", null],
    ]);
    expect(items.map((item) => item.at)).toEqual([...items.map((item) => item.at)].sort((a, b) => b.localeCompare(a)));
  });

  it("文件清单按项目编号取；不提供文件清单时只有文档", () => {
    const asked: string[] = [];
    const { items } = buildProjectMaterials(testDb.db, P2, (roomId) => { asked.push(roomId); return []; });

    expect(asked).toEqual([P2]);
    expect(items).toEqual([]);
    expect(buildProjectMaterials(testDb.db, P1).items.map((item) => item.id)).toEqual(["doc-1"]);
  });

  it("不是项目编号时报领域错误", () => {
    expect(() => buildProjectMaterials(testDb.db, I1, listFiles)).toThrowError("room_kind_mismatch");
  });
});

describe("FA 工作台：今日", () => {
  const today = () => buildToday(testDb.db, FA_TEST_ENV);

  it("待确认按档位分成两组", () => {
    const view = today();
    expect(view.date).toBe("2026-11-25");
    expect(view.single.map((item) => item.projectRoomId)).toEqual([P1]);
    expect(view.single[0]?.signal).toMatchObject({ scope: "institution", text: "老股东跟投意愿明确" });
    expect(view.batch.map((item) => item.id)).toEqual([feedbackItemId]);
    expect(view.batch[0]?.feedback?.disposition).toBe("strong_interest");
    expect(view.batch[0]?.engagement?.displayDisposition).toBe("pending");
    expect(view.batch[0]?.proposal.scheduleActionId).toBe("meeting-1");
  });

  const states: FaMeetingStatesOf = () => new Map([
    ["event-1", { recordId: "rec-1", state: "drafted", inboxItemId: feedbackItemId, documentId: "doc-meeting-1", error: null, briefReady: true }],
  ]);

  it("今天的会：读新表的会议，按开始时间排，状态按时间判断，带上会议记录到了哪一步", () => {
    const meetings = buildToday(testDb.db, FA_TEST_ENV, { meetingStates: states }).meetings;
    expect(meetings.map((meeting) => meeting.id)).toEqual(["event-1", "event-4", "event-2"]);
    expect(meetings[0]).toMatchObject({
      dealId: expect.any(String), projectTitle: "星析科技", title: "澜峰资本 · 二次会议", meetingType: "投资人约见公司",
      state: "ended", institutionTitle: "澜峰资本", contactTitle: null,
      feedbackItemId, feedbackStatus: "pending", briefReady: true,
      record: { id: "rec-1", state: "drafted", documentId: "doc-meeting-1", error: null },
    });
    expect(meetings[1]).toMatchObject({ projectTitle: "曜途科技", title: "曜途科技 · 周会", state: "ongoing", feedbackItemId: null, record: null });
    expect(meetings[2]).toMatchObject({ state: "upcoming", institutionTitle: "恒曜资本", feedbackItemId: null });
    // 不挂会议模块时照常能读，只是没有记录和简报的状态。
    expect(buildToday(testDb.db, FA_TEST_ENV).meetings[0]).toMatchObject({ id: "event-1", feedbackItemId: null, record: null, briefReady: false });
  });

  it("今天到期：读新表的待办，只列截止时间在今天结束之前、没做完的；超期天数按日历日算", () => {
    const tasks = today().dueTasks;
    expect(tasks.map((task) => task.id)).toEqual(["todo-overdue-2", "todo-overdue", "todo-today"]);
    expect(tasks.map((task) => task.state)).toEqual(["overdue", "overdue", "today"]);
    expect(tasks.map((task) => task.overdueDays)).toEqual([3, 1, 0]);
    expect(tasks[0]?.projectTitle).toBe("曜途科技");
    expect(tasks[2]?.title).toBe("催星析 COO 交续约合同");
    // 首页的状态和这条清单同一个口径：到期没做完的总数、其中超期的条数。
    expect(today()).toMatchObject({ dueCount: 3, overdueCount: 2 });
  });

  it("自动入库和已处理各列出今天的条目", () => {
    const view = today();
    expect(view.autoWrites.map((item) => item.id)).toEqual([autoItemId]);
    expect(view.handled.map((item) => item.status)).toEqual(["confirmed"]);
    expect(view.handled[0]?.resolvedAt).toBe(FA_TEST_NOW.toISOString());
    expect(view.handled[0]?.writes).toMatchObject({ feedbackId: expect.any(String) });
  });
});

describe("FA 工作台：项目页", () => {
  it("进展卡的数据：环节、计数、接触记录和待办", () => {
    const view = buildProjectWorkbench(testDb.db, P1, FA_TEST_ENV);
    expect(view.project).toMatchObject({ roomId: P1, title: "星析科技" });
    expect(view.step).toMatchObject({ n: 11, days: 11 });
    expect(view.presence.mood).toBe("need");
    expect(view.counts).toEqual({
      engagements: 1, pendingFeedback: 1, pendingInbox: 2, openTasks: 4, overdueTasks: 1, owed: 1,
    });
    expect(view.engagements[0]).toMatchObject({
      institutionTitle: "澜峰资本", personName: "王珉", displayDisposition: "pending", owed: "数据室清单",
    });
    expect(view.tasks.find((task) => task.id === overdueTaskId)?.overdueDays).toBe(1);
    expect(view.tasks.find((task) => task.id === "task-soon")?.overdueDays).toBeNull();
  });

  it("没有交易的项目：交易为空，环节按建档时间算", () => {
    const view = buildProjectWorkbench(testDb.db, P2, FA_TEST_ENV);
    expect(view.deal).toBeNull();
    expect(view.step).toMatchObject({ n: 1, days: 11 });
    expect(view.presence.mood).toBe("alert");
  });

  it("时间线按时间倒序，覆盖环节、条目、会议、任务、文档", () => {
    const entries = buildProjectTimeline(testDb.db, P1, FA_TEST_ENV);
    const kinds = entries.map((entry) => entry.kind);
    for (const kind of ["step", "inbox", "meeting", "task", "document"]) expect(kinds).toContain(kind);
    const times = entries.map((entry) => entry.at);
    expect(times).toEqual([...times].sort((a, b) => b.localeCompare(a)));
    expect(entries.filter((entry) => entry.kind === "step").map((entry) => entry.step)).toEqual([11, 1]);
    expect(entries.filter((entry) => entry.kind === "inbox").map((entry) => entry.itemId).sort())
      .toEqual([autoItemId, feedbackItemId, signalItemId].sort());
    expect(entries.find((entry) => entry.kind === "document")).toMatchObject({ documentId: "doc-1", title: "BP v3.2" });
    expect(entries.filter((entry) => entry.kind === "task" && entry.taskStatus === "completed")).toHaveLength(1);
  });

  it("项目不存在或类型不符时报领域错误", () => {
    expect(() => buildProjectWorkbench(testDb.db, "proj-missing", FA_TEST_ENV)).toThrowError("project_room_not_found");
    expect(() => buildProjectTimeline(testDb.db, I1, FA_TEST_ENV)).toThrowError("room_kind_mismatch");
  });
});

describe("FA 工作台：机构页", () => {
  it("档案、在谈项目、反馈历史齐全；信号只收确认过且不是产物的来源", () => {
    const profile = buildInstitutionProfile(testDb.db, I1, FA_TEST_ENV);
    expect(profile.room).toMatchObject({ roomId: I1, title: "澜峰资本" });
    expect(profile.status).toBe("active");
    expect(profile.counts).toEqual({ unconfirmed: 2, pendingInbox: 1 });
    expect(profile.funds[0]).toMatchObject({ name: "澜峰创投二期", confirmed: false });
    expect(profile.positions[0]).toMatchObject({ personName: "王珉", confirmed: false });
    expect(profile.inPlay[0]).toMatchObject({
      projectTitle: "星析科技", engagement: { displayDisposition: "pending" },
    });
    expect(profile.feedbacks[0]).toMatchObject({ projectTitle: "星析科技", status: "draft", disposition: "strong_interest" });
    expect(profile.signals.map((signal) => signal.content)).toEqual(["会议信号（2026-11-20）：本期优先看企业服务"]);
  });

  it("没有档案的机构报领域错误", () => {
    expect(() => buildInstitutionProfile(testDb.db, "inst-missing", FA_TEST_ENV)).toThrowError(FaWorkbenchError);
  });
});

describe("FA 工作台：只读接口", () => {
  it("五个接口返回 200，错误映射为 404 和 422，无效时区回落", async () => {
    const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
    await app.register(faWorkbenchRoutes(testDb.db));
    await app.ready();
    const get = async (url: string) => {
      const response = await app.inject({ method: "GET", url });
      return { status: response.statusCode, body: response.json() };
    };

    expect(await get("/v1/fa-workbench/sidebar?timezone=Asia/Shanghai"))
      .toMatchObject({ status: 200, body: { pendingCount: 2 } });
    expect((await get("/v1/fa-workbench/today?timezone=Asia/Shanghai")).status).toBe(200);
    expect((await get(`/v1/fa-workbench/projects/${P1}?timezone=Asia/Shanghai`)).status).toBe(200);
    expect((await get(`/v1/fa-workbench/projects/${P1}/timeline?timezone=Asia/Shanghai`)).body.items.length)
      .toBeGreaterThan(5);
    expect((await get(`/v1/fa-workbench/projects/${P1}/materials`)).body.items.map((item: { id: string }) => item.id))
      .toEqual(["doc-1"]);
    expect((await get(`/v1/fa-workbench/institutions/${I1}?timezone=Asia/Shanghai`)).status).toBe(200);

    expect(await get("/v1/fa-workbench/projects/nope")).toEqual({ status: 404, body: { error: "project_room_not_found:nope" } });
    expect(await get(`/v1/fa-workbench/institutions/${P1}`)).toMatchObject({ status: 422 });
    expect((await get("/v1/fa-workbench/today?timezone=Not/AZone")).body.timezone)
      .toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    await app.close();
  });
});
