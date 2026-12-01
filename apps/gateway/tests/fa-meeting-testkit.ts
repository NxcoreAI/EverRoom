import { sql } from "drizzle-orm";
import { zonedTimeToUtc } from "../src/modules/diary/utils.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { FaMeetingService, type FaMeetingLogger, type FaMeetingServiceDeps } from "../src/modules/fa-meeting/service.js";
import type { FaMeetingSourceProvider } from "../src/modules/fa-meeting/providers/provider.js";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";
import type { FaMeetingContent, FaMeetingProvider, FaMeetingRemote, FaMeetingSegment } from "../src/modules/fa-meeting/types.js";

/**
 * 会议模块测试的公共准备：临时数据库、两个假的平台、假的模型、记录写了什么文档。
 * 人名、机构名、项目名都是编的。不是测试文件：文件名不以 .test 结尾。
 */

/** 2026-11-27 11:00，Asia/Shanghai（星期五）。和 fa-data-testkit 是同一个时钟。 */
export const MEETING_NOW = new Date("2026-11-27T03:00:00Z");
export const TZ = "Asia/Shanghai";
export const shanghai = (date: string, time: string): Date => zonedTimeToUtc(date, time, TZ);

/** 编的一场会：路演，今天上午 9:30 到 10:30，已经开完半小时。 */
export const MEETING_START = shanghai("2026-11-27", "09:30");
export const MEETING_END = shanghai("2026-11-27", "10:30");

export const SEGMENTS: FaMeetingSegment[] = [
  { i: 1, at: 0, speaker: "王珉", text: "先谢谢两位，今天想重点看一下续约的数据。" },
  { i: 2, at: 65, speaker: "李岸", text: "我们对企业服务这个方向一直有兴趣，星析的续约率在同类里是靠前的。" },
  { i: 3, at: 130, speaker: "李岸", text: "不过去年毛利率口径前后不一致，这块需要你们再说明一下。" },
  { i: 4, at: 200, speaker: "王珉", text: "数据包这周内发我们一份，我们内部先过一遍。" },
  { i: 5, at: 260, speaker: "李岸", text: "下周三下午三点我们再约一次，带上你们的财务负责人。" },
  { i: 6, at: 300, speaker: "王珉", text: "BP 我们已经收到了，就不用再发了。" },
];

/** 模型交回来的草稿。原话都逐字出自上面六段。 */
export const DRAFT_ANSWER = JSON.stringify({
  minutes: [
    { text: "对方对企业服务方向有兴趣，认可续约率", sources: [{ i: 2, quote: "我们对企业服务这个方向一直有兴趣" }] },
    { text: "对方要求说明去年毛利率口径", sources: [{ i: 3, quote: "毛利率口径前后不一致" }] },
  ],
  attitude: { disposition: "interest", reason: "方向匹配、续约率靠前，但对毛利率口径有疑问", sources: [{ i: 2, quote: "一直有兴趣" }, { i: 3, quote: "毛利率口径" }] },
  nextSteps: [{ text: "我方发送数据包", due: "2026-12-04", owner: "us", sources: [{ i: 4, quote: "数据包这周内发我们一份" }] }],
  owed: [{ what: "数据包", owner: "us", sources: [{ i: 4, quote: "数据包" }] }],
  todos: [
    { title: "发数据包给澜峰资本", description: "把续约数据和毛利率口径说明一起放进数据包", deadline: "2026-11-30 18:00", sources: [{ i: 4, quote: "数据包这周内" }] },
    { title: "补一份毛利率口径说明", description: "财务出一页说明", sources: [{ i: 3, quote: "毛利率口径" }] },
  ],
  schedule: {
    title: "星析科技·澜峰资本 三次会议", start: "2026-12-02 15:00", end: "2026-12-02 16:00",
    meeting_type: "投资人约见公司", location_type: "线上", location_address: "", sources: [{ i: 5, quote: "下周三下午三点我们再约一次" }],
  },
  tracklog: { follow_status: "持续跟进中", pass_reason: null, ticks: [] },
  uncertain: [],
});

/** 模型给会前简报写的要点：引提示里出现过的第一个编号。 */
export function pointsAnswer(prompt: string): string {
  const basis = /^- \[([^\]]+)\]/mu.exec(prompt)?.[1];
  return JSON.stringify({ points: [{ text: "对方关注续约数据和毛利率的口径。", basis: basis ? [basis, "tracklog:not-exist"] : [] }] });
}

/** 假的模型从提示里拿几个真编号当依据：第一个、最后一个、倒数第二个。外面套一层来源卡查名称。 */
export function basisOf(prompt: string): { firm: string; first: string; second: string } {
  const ids = [...prompt.matchAll(/^- \[([^\]]+)\]/gmu)].map((match) => match[1]!);
  return { firm: ids[0] ?? "", first: ids[0] ?? "", second: ids.at(-1) ?? "" };
}

/** 模型写的参会简报和对外版：五段齐全，问两句，对外版分三节。每句都带依据。 */
export function reportAnswer(basis: { firm: string; first: string; second: string } = { firm: "firm:x", first: "deal:x", second: "todo:x" }): string {
  return JSON.stringify({
    opening: "澜峰对企业服务有兴趣，这次要证明续约的质量。",
    opening_basis: [basis.firm],
    blocks: [
      { kind: "paragraph", title: "背景", text: "星析科技做连锁零售的 AI 视觉质检，已经跟澜峰见过两次，这次确认续约口径。", basis: [basis.first] },
      { kind: "list", title: "上次说到哪", items: [
        { text: "11 月 20 日对方认可续约率在同类靠前", basis: [basis.second] },
        { text: "11 月 20 日对方要求补毛利率口径说明", basis: [basis.second, "tracklog:not-exist"] },
      ] },
      { kind: "list", title: "今天的议题", items: [
        { text: "补上续约口径和毛利率说明", basis: [basis.first] },
        { text: "把数据包清单定下来", basis: [basis.second] },
        { text: "约下一次管理层访谈", basis: [] },
      ] },
      { kind: "qa", title: "要问的问题", items: [
        { q: "续约的口径上还有哪些疑问？", a: "对方上次明确提过口径不一致，答上来说明这关过了。", basis: [basis.second] },
        { q: "这轮希望什么样的领投？", a: "确认对方能不能自己领投。", basis: [basis.firm] },
      ] },
      { kind: "paragraph", title: "分寸", text: "续约率和毛利率口径还没有定论，今天不要许诺具体数字。", basis: [basis.first] },
    ],
    shareable: "## 这场会的背景\n\n星析科技做连锁零售的 AI 视觉质检。\n\n## 上次谈到的地方\n\n双方聊了续约数据和毛利率口径。\n\n## 今天的议题\n\n补上续约口径说明，确定数据包清单。",
  });
}

export interface FakePlatform {
  provider: FaMeetingProvider;
  /** list() 返回的东西。 */
  remotes: FaMeetingRemote[];
  /** read() 按平台编号返回的东西。 */
  contents: Map<string, FaMeetingContent>;
  listCalls: number;
  readCalls: string[];
  resolveCalls: string[];
  /** 设了以后 list() 抛它。 */
  listError: Error | null;
}

export type FakeSource = FakePlatform & FaMeetingSourceProvider;

export interface FaMeetingTestDb extends FaDataDb {
  tencent: FakeSource;
  feishu: FakeSource;
  /** 模型收到过的提示。 */
  prompts: string[];
  /** 模型怎么答。默认：整理的提示给 DRAFT_ANSWER，要点的提示给 pointsAnswer，报告的提示给 reportAnswer。 */
  answer: (prompt: string) => string | Promise<string>;
  /** 时钟。测试里往前拨。 */
  clock: Date;
  documents: Map<string, { documentId: string; roomId: string; title: string; markdown: string; origin: "native" | "import" | undefined }>;
  logs: string[];
  cleanup: () => void;
}

export function fakePlatform(provider: FaMeetingProvider): FakeSource {
  const state: FakePlatform = { provider, remotes: [], contents: new Map(), listCalls: 0, readCalls: [], resolveCalls: [], listError: null };
  return Object.assign(state, {
    status: async () => ({ ok: true }),
    list: async () => {
      state.listCalls += 1;
      if (state.listError) throw state.listError;
      return { items: state.remotes, warnings: [] };
    },
    read: async (remote: FaMeetingRemote) => {
      state.readCalls.push(remote.remoteId);
      const content = state.contents.get(remote.remoteId);
      if (!content) throw new Error(`没有准备这场会的内容：${remote.remoteId}`);
      return content;
    },
    resolve: async (text: string) => {
      state.resolveCalls.push(text);
      return state.remotes.filter((remote) => remote.remoteId === text || remote.remoteUrl?.includes(text));
    },
  });
}

const loggerOf = (test: FaMeetingTestDb): FaMeetingLogger => ({
  info: (obj, msg) => { test.logs.push(`info ${msg} ${JSON.stringify(obj)}`); },
  warn: (obj, msg) => { test.logs.push(`warn ${msg} ${JSON.stringify(obj)}`); },
  error: (obj, msg) => { test.logs.push(`error ${msg} ${JSON.stringify(obj)}`); },
});

export function createMeetingDb(): FaMeetingTestDb {
  const data = createFaDataDb();
  const test: FaMeetingTestDb = {
    ...data,
    tencent: fakePlatform("tencent-meeting"),
    feishu: fakePlatform("feishu"),
    prompts: [],
    answer: (prompt) => (prompt.includes('"shareable"') ? reportAnswer(basisOf(prompt)) : prompt.includes("## 这场会前的资料") ? pointsAnswer(prompt) : DRAFT_ANSWER),
    clock: new Date(MEETING_NOW.getTime()),
    documents: new Map(),
    logs: [],
    cleanup: () => data.cleanup(),
  };
  return test;
}

/** 假的模型和假的文档写入。 */
export function meetingDeps(test: FaMeetingTestDb, overrides: Partial<FaMeetingServiceDeps> = {}): FaMeetingServiceDeps {
  return {
    db: test.db,
    faData: test.service,
    documents: {
      syncExternalMarkdown: async (input) => {
        test.documents.set(input.documentId, { ...input, origin: input.origin });
        return {};
      },
    },
    providers: { "tencent-meeting": test.tencent, feishu: test.feishu },
    generate: async (prompt) => {
      test.prompts.push(prompt);
      return test.answer(prompt);
    },
    timezone: TZ,
    now: () => new Date(test.clock.getTime()),
    logger: loggerOf(test),
    ...overrides,
  };
}

export function meetingService(test: FaMeetingTestDb, overrides: Partial<FaMeetingServiceDeps> = {}): FaMeetingService {
  return new FaMeetingService(meetingDeps(test, overrides));
}

/** 带会议处理器的队列服务。 */
export function meetingInbox(test: FaMeetingTestDb, service: FaMeetingService): FaInboxService {
  return new FaInboxService(test.db, { now: () => new Date(test.clock.getTime()), timezone: TZ }, test.service, [service.inboxHandler()]);
}

export interface SeededMeeting {
  dealId: string;
  dealRoomId: string;
  firmId: string;
  contactId: string;
  eventId: string;
}

/** 一个项目、一家机构、一位投资人、今天上午的一场路演。 */
export function seedMeeting(test: FaMeetingTestDb, options: { start?: Date; end?: Date; meetingName?: string } = {}): SeededMeeting {
  const deal = createProject(test, "proj-xingxi", "星析科技");
  const firm = test.service.create("investment_firms", { org_name: "澜峰资本" });
  const contact = test.service.create("investor_contacts", { firm_id: String(firm.id), name: "李岸", title: "董事总经理" });
  const event = test.service.create("calendar_events", {
    deal_id: String(deal.id), firm_id: String(firm.id), contact_id: String(contact.id),
    is_custom: true, custom_meeting_name: options.meetingName ?? "澜峰资本 · 二次会议", meeting_type: "投资人约见公司",
    meeting_name: "星析科技·投资人约见公司", start_time: (options.start ?? MEETING_START).toISOString(), end_time: (options.end ?? MEETING_END).toISOString(),
    location_type: "线上", location_address: "https://meeting.example/x", attendees: [], notes: "",
  });
  return { dealId: String(deal.id), dealRoomId: "proj-xingxi", firmId: String(firm.id), contactId: String(contact.id), eventId: String(event.id) };
}

/** 同一个项目、同一家机构的另一场会。 */
export function addEvent(test: FaMeetingTestDb, seeded: SeededMeeting, options: { start: Date; end: Date; name: string }): string {
  return String(test.service.create("calendar_events", {
    deal_id: seeded.dealId, firm_id: seeded.firmId, contact_id: seeded.contactId,
    is_custom: true, custom_meeting_name: options.name, meeting_type: "投资人约见公司",
    meeting_name: "星析科技·投资人约见公司", start_time: options.start.toISOString(), end_time: options.end.toISOString(),
    location_type: "线上", location_address: "", attendees: [], notes: "",
  }).id);
}

/** 今天上午那场会的录制，平台上的样子。 */
export function tencentRemote(overrides: Partial<FaMeetingRemote> = {}): FaMeetingRemote {
  return {
    provider: "tencent-meeting", remoteId: "rec-1", remoteUrl: "https://meeting.tencent.com/rec-1",
    title: "澜峰资本 · 二次会议", startTime: MEETING_START, endTime: MEETING_END, participants: ["李岸"],
    meetingId: "tm-1", minuteToken: null, noteId: null, ...overrides,
  };
}

export function meetingContent(segments: FaMeetingSegment[] = SEGMENTS): FaMeetingContent {
  return { segments, platformMinutes: "平台自己写的纪要：双方聊了续约和毛利。", platformTodos: ["发送数据包"], participants: ["李岸", "王珉"], url: null };
}

/** 新表里和会议有关的行数。确认前后对着比。 */
export interface MeetingCounts {
  tracklog: number;
  todos: number;
  events: number;
  activity: number;
  records: number;
  briefs: number;
  /** 旧模型的表：确认以后一行都不该多。 */
  oldFeedbacks: number;
  oldEngagements: number;
  oldTasks: number;
  facts: number;
}

export function countsOf(test: FaMeetingTestDb): MeetingCounts {
  const one = (table: string): number => (test.db.get(sql`select count(*) as n from ${sql.raw(table)}`) as { n: number }).n;
  return {
    tracklog: one("fa_deal_tracklog"),
    todos: one("fa_deal_todos"),
    events: one("fa_calendar_events"),
    activity: one("fa_ext_activity_log"),
    records: one("fa_meeting_records"),
    briefs: one("fa_meeting_briefs"),
    // 旧模型的表：确认以后一行都不该多。
    oldFeedbacks: one("fa_meeting_feedbacks"),
    oldEngagements: one("fa_engagements"),
    oldTasks: one("room_local_actions"),
    facts: one("room_entity_facts"),
  };
}

export const rowsOf = (test: FaMeetingTestDb, table: string): Array<Record<string, unknown>> =>
  test.db.all(sql`select * from ${sql.raw(table)}`) as Array<Record<string, unknown>>;
