import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  roomEntityFacts,
  roomLocalActions,
} from "../src/infrastructure/database/schema.js";
import { FaFeedbackService } from "../src/modules/fa-archive/feedback.js";
import { dayRange } from "../src/modules/fa-workbench/shared.js";
import { feedbackPayloadOf } from "../src/modules/fa-workbench/inbox-payload.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { tracklogViewsByProject } from "../src/modules/fa-workbench/engagement-views.js";
import {
  FA_TEST_ENV,
  FA_TEST_NOW,
  createFaWorkbenchDb,
  seedRoom,
  type FaTestDb,
} from "./fa-workbench-testkit.js";

const PROJECT = "proj-1";
const INSTITUTION = "inst-1";
const INSTITUTION_2 = "inst-2";
const INSTITUTION_3 = "inst-3";
const PERSON = "person-1";
const OWNER = "李展萍";
const MEETING_AT = "2026-11-25 08:00";

let testDb: FaTestDb;
let inbox: FaInboxService;
const feedback = () => new FaFeedbackService(testDb.db);
const due = () => new Date(FA_TEST_NOW.getTime() + 86_400_000);

const factsIn = (roomId: string) => testDb.db.select({
  content: roomEntityFacts.content,
  group: roomEntityFacts.evidenceGroupKey,
}).from(roomEntityFacts).where(eq(roomEntityFacts.roomId, roomId)).all();
const tasksIn = (roomId: string) => testDb.db.select().from(roomLocalActions)
  .where(eq(roomLocalActions.roomId, roomId)).all();
/** 确认以后这家机构在项目页上看到的对接记录（只读新表）。 */
const engagementWith = (institutionRoomId: string) =>
  (tracklogViewsByProject(testDb.db, [PROJECT], new Set()).get(PROJECT) ?? [])
    .find((view) => view.institutionRoomId === institutionRoomId);
const feedbackRowOf = (itemId: string) => {
  const item = inbox.get(itemId)!;
  return feedback().get(feedbackPayloadOf(item).feedbackId)!;
};

beforeAll(() => {
  testDb = createFaWorkbenchDb();
  seedRoom(testDb.db, PROJECT, "星析科技", "项目");
  seedRoom(testDb.db, INSTITUTION, "澜峰资本", "机构");
  seedRoom(testDb.db, INSTITUTION_2, "恒曜资本", "机构");
  seedRoom(testDb.db, INSTITUTION_3, "启林创投", "机构");
  seedRoom(testDb.db, PERSON, "王珉", "人物");
  inbox = new FaInboxService(testDb.db, FA_TEST_ENV);
  // 确认时的接触记录只写新表：项目、机构、投资人的新表行先备好。
  ensureFaLocalData(testDb.db, FA_TEST_NOW);
  const faData = new FaDataService(testDb.db, () => FA_TEST_NOW);
  const firmId = (constName: string): string => String(
    faData.list("investment_firms", { room_id: constName }).items[0]?.id
      ?? faData.create("investment_firms", { room_id: constName, org_name: constName }).id,
  );
  faData.create("investor_contacts", { room_id: PERSON, firm_id: firmId(INSTITUTION), name: "王珉" });
});

afterAll(() => {
  testDb.cleanup();
});

describe("FA 工作台：待确认队列", () => {
  it("从会议整理建条目：先落反馈草稿，队列行指向它，拟定内容可读回", () => {
    const item = inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION, personRoomId: PERSON, meetingAt: MEETING_AT,
      disposition: "interest",
      projectUpdates: "对方本周内要数据室清单",
      personSignals: "关注前五大客户集中度",
      institutionSignals: "本期优先看企业服务",
      tier: "batch",
      lead: "澜峰资本二次会议的反馈整理好了，等你确认。",
      scheduleActionId: "act-meeting-1",
      engagement: { step: "推进中", nextAction: "发数据室清单", nextDueAt: due(), owed: "数据室清单" },
      task: { title: "发数据室清单给王珉", assignee: OWNER, dueAt: due() },
    });
    expect(item).toMatchObject({
      kind: "feedback", tier: "batch", status: "pending", title: "澜峰资本", meta: "星析科技",
      projectRoomId: PROJECT, institutionRoomId: INSTITUTION, personRoomId: PERSON,
    });
    expect(feedback().get(item.sourceRef!)).toMatchObject({ status: "draft", disposition: "interest" });
    const payload = feedbackPayloadOf(item);
    expect(payload.feedbackId).toBe(item.sourceRef);
    expect(payload.lead).toBe("澜峰资本二次会议的反馈整理好了，等你确认。");
    expect(payload.scheduleActionId).toBe("act-meeting-1");
    expect(payload.engagement).toMatchObject({ step: "推进中", nextAction: "发数据室清单", owed: "数据室清单" });
    expect(payload.engagement?.nextDueAt?.getTime()).toBe(due().getTime());
    expect(payload.task).toMatchObject({ title: "发数据室清单给王珉", assignee: OWNER });
    expect(payload.task?.dueAt.getTime()).toBe(due().getTime());
  });

  it("确认后：反馈回写三路档案，生成带负责人的任务，接触记录更新", () => {
    const item = inbox.list({ tier: "batch", status: "pending" })[0]!;
    const confirmed = inbox.confirm(item.id, OWNER);
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.resolvedBy).toBe(OWNER);
    expect(feedbackRowOf(item.id).status).toBe("confirmed");

    expect(factsIn(PROJECT).map((fact) => fact.content))
      .toContain("会议反馈（interest）：对方本周内要数据室清单");
    expect(factsIn(INSTITUTION).map((fact) => fact.content))
      .toContain(`会议信号（${MEETING_AT}）：本期优先看企业服务`);
    expect(factsIn(PERSON).map((fact) => fact.content))
      .toContain(`会议观察（${MEETING_AT}）：关注前五大客户集中度`);

    const task = tasksIn(PROJECT)[0]!;
    expect(task.title).toContain("发数据室清单给王珉");
    expect(task.assignee).toBe(OWNER);
    expect(task.dueAt?.getTime()).toBe(due().getTime());

    const engagement = engagementWith(INSTITUTION)!;
    expect(engagement).toMatchObject({
      disposition: "interest", step: "推进中", nextAction: "发数据室清单",
      owed: "数据室清单", status: "active", personRoomId: PERSON,
    });
    const writes = confirmed.writes as { feedbackId: string; taskId: string; tracklogId: string };
    expect(writes.taskId).toBe(task.id);
    expect(writes.tracklogId).toBe(engagement.id);
    expect(writes.feedbackId).toBe(item.sourceRef);
  });

  it("确认时可以改文字；选择不生成任务；没给拟定内容的接触记录只更新态度", () => {
    const item = inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION_2, meetingAt: MEETING_AT,
      disposition: "watch", passReasons: ["timing"], projectUpdates: "原稿里的项目侧",
      tier: "single", task: { title: "不该生成的任务", assignee: null, dueAt: due() },
    });
    const taskCountBefore = tasksIn(PROJECT).length;
    inbox.confirm(item.id, OWNER, {
      projectUpdates: "改过的项目侧", institutionSignals: "改过的机构侧", task: null, engagement: null,
    });
    expect(factsIn(PROJECT).map((fact) => fact.content)).toContain("会议反馈（watch）：改过的项目侧");
    expect(tasksIn(PROJECT)).toHaveLength(taskCountBefore);
    expect(engagementWith(INSTITUTION_2)).toMatchObject({
      disposition: "watch", reasons: ["timing"], status: "active", step: null, nextAction: null,
    });
  });

  it("拒绝和观察必须带原因：建草稿和确认两处都拦", () => {
    expect(() => inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION_3, disposition: "pass", tier: "single",
    })).toThrowError("pass_reason_required");

    const item = inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION_3, disposition: "watch", passReasons: ["timing"],
      projectUpdates: "不应写出", tier: "single",
    });
    const factsBefore = factsIn(PROJECT).length;
    expect(() => inbox.confirm(item.id, OWNER, { passReasons: [] })).toThrowError("pass_reason_required");
    expect(inbox.get(item.id)?.status).toBe("pending");
    expect(factsIn(PROJECT)).toHaveLength(factsBefore);
    expect(feedbackRowOf(item.id).status).toBe("draft");
  });

  it("明确拒绝且没有重启条件的接触出局；有重启条件的保留", () => {
    const out = inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION_2, disposition: "pass",
      passReasons: ["valuation_high"], tier: "single",
    });
    inbox.confirm(out.id, OWNER);
    expect(engagementWith(INSTITUTION_2)).toMatchObject({
      status: "out", disposition: "pass", reasons: ["valuation_high"],
    });

    const watch = inbox.list({ tier: "single", status: "pending" })[0]!;
    inbox.confirm(watch.id, OWNER, { reopenConditions: "名单确认后重启" });
    expect(engagementWith(INSTITUTION_3)).toMatchObject({
      status: "active", disposition: "watch", reopenCondition: "名单确认后重启",
    });
  });

  it("驳回：反馈草稿作废，条目不写档案", () => {
    const item = inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION_3, disposition: "interest",
      projectUpdates: "驳回后不应出现", tier: "batch",
    });
    const rejected = inbox.reject(item.id, OWNER);
    expect(rejected.status).toBe("rejected");
    expect(rejected.writes).toBeNull();
    expect(feedbackRowOf(item.id).status).toBe("dismissed");
    expect(factsIn(PROJECT).map((fact) => fact.content)).not.toContain("会议反馈（interest）：驳回后不应出现");
    expect(() => inbox.confirm(item.id, OWNER)).toThrowError("inbox_item_not_pending");
  });

  it("确认在回写之后中断，重试能接着完成，不重复写", () => {
    const item = inbox.createFromFeedbackDraft({
      roomId: PROJECT, institutionRoomId: INSTITUTION_3, disposition: "interest",
      projectUpdates: "重试不重复", tier: "batch",
    });
    // 模拟中断：反馈已经回写（草稿已确认），队列状态没来得及落。
    feedback().confirm(item.sourceRef!, OWNER);
    expect(inbox.get(item.id)?.status).toBe("pending");
    const factsBefore = factsIn(PROJECT).length;
    const taskCountBefore = tasksIn(PROJECT).length;

    const confirmed = inbox.confirm(item.id, OWNER);
    expect(confirmed.status).toBe("confirmed");
    expect(feedbackRowOf(item.id).status).toBe("confirmed");
    expect(factsIn(PROJECT)).toHaveLength(factsBefore);
    expect(tasksIn(PROJECT)).toHaveLength(taskCountBefore);
    const applied = feedback().get(item.sourceRef!)!.applyResult as { taskId?: string } | null;
    expect((confirmed.writes as { taskId: string | null }).taskId).toBe(applied?.taskId ?? null);
  });

  it("批量确认先整体校验：有一条不可确认时一条都不写", () => {
    const first = inbox.createFromFeedbackDraft({ roomId: PROJECT, disposition: "interest", tier: "batch" });
    const second = inbox.createFromFeedbackDraft({ roomId: PROJECT, disposition: "interest", tier: "batch" });
    feedback().dismiss(second.sourceRef!);
    expect(() => inbox.confirmMany([first.id, second.id], OWNER)).toThrowError("feedback_not_confirmable");
    expect(inbox.get(first.id)?.status).toBe("pending");
    expect(inbox.confirmMany([first.id], OWNER).map((row) => row.status)).toEqual(["confirmed"]);
    expect(() => inbox.confirmMany([], OWNER)).toThrowError("inbox_ids_required");
  });

  it("机构信号确认后写进机构档案；人物观点写进人物档案", () => {
    const signal = inbox.create({
      kind: "signal", tier: "single", title: "澜峰资本", projectRoomId: PROJECT,
      institutionRoomId: INSTITUTION,
      payload: { scope: "institution", text: "本期基金优先看企业服务方向", source: "王珉 · 初会" },
    });
    const confirmed = inbox.confirm(signal.id, OWNER);
    const fact = factsIn(INSTITUTION).find((row) => row.group === `fa-inbox:${signal.id}`);
    expect(fact?.content).toBe("机构信号（2026-11-25）：本期基金优先看企业服务方向");
    expect((confirmed.writes as { factContent: string }).factContent).toContain("本期基金优先看企业服务方向");

    const personSignal = inbox.create({
      kind: "signal", tier: "single", title: "王珉", projectRoomId: PROJECT, personRoomId: PERSON,
      payload: { scope: "person", text: "重点看产业端落地" },
    });
    inbox.confirm(personSignal.id, OWNER);
    expect(factsIn(PERSON).map((row) => row.content)).toContain("人物观点（2026-11-25）：重点看产业端落地");
  });

  it("自动入库直接生效，可以撤销：撤销时删掉它写入的事实和任务", () => {
    testDb.db.insert(roomLocalActions).values({
      id: "act-auto-task", roomId: PROJECT, kind: "task", title: "自动生成的待办", createdBy: "agent",
    }).run();
    testDb.db.insert(roomEntityFacts).values({
      id: "fact-auto", roomId: PROJECT, factId: "auto-fact-1", content: "自动写入的事实",
      sourceKind: "everroom-doc", sourceId: "doc-1", sourceVersion: 1, evidenceGroupKey: "fa-auto:1",
    }).run();

    const pendingBefore = inbox.pendingCountByProject().get(PROJECT) ?? 0;
    const auto = inbox.createAuto({
      kind: "minutes", title: "澜峰资本 二次会议纪要", projectRoomId: PROJECT,
      institutionRoomId: INSTITUTION, payload: {},
      writes: { factGroupKey: "fa-auto:1", taskIds: ["act-auto-task"] },
    });
    expect(auto).toMatchObject({ tier: "auto", status: "applied" });
    // 自动入库不进待确认计数。
    expect(inbox.pendingCountByProject().get(PROJECT)).toBe(pendingBefore);

    const today = dayRange(FA_TEST_NOW, FA_TEST_ENV.timezone);
    expect(inbox.autoWritesBetween(today.start, today.end).map((row) => row.id)).toEqual([auto.id]);

    const undone = inbox.undoAuto(auto.id, OWNER);
    expect(undone.status).toBe("undone");
    expect(factsIn(PROJECT).some((row) => row.group === "fa-auto:1")).toBe(false);
    expect(tasksIn(PROJECT).find((row) => row.id === "act-auto-task")?.deletedAt).not.toBeNull();
    expect(inbox.autoWritesBetween(today.start, today.end)).toHaveLength(0);
    expect(inbox.handledBetween(today.start, today.end).map((row) => row.id)).toContain(auto.id);
    expect(() => inbox.undoAuto(auto.id, OWNER)).toThrowError("inbox_auto_not_undoable");
  });

  it("找不到的条目和无效内容报领域错误", () => {
    expect(() => inbox.confirm("inbox-missing", OWNER)).toThrowError("inbox_item_not_found");
    const broken = inbox.create({
      kind: "feedback", tier: "single", title: "坏条目", projectRoomId: PROJECT, payload: {},
    });
    expect(() => inbox.confirm(broken.id, OWNER)).toThrowError("inbox_payload_invalid");
    expect(() => inbox.create({ kind: "signal", tier: "single", title: " ", projectRoomId: PROJECT, payload: {} }))
      .toThrowError("inbox_title_required");
    expect(() => inbox.create({
      kind: "signal", tier: "single", title: "项目不存在", projectRoomId: "proj-missing", payload: {},
    })).toThrowError("project_room_not_found");
  });
});
