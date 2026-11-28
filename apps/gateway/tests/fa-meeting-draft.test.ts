import { describe, expect, it } from "vitest";
import { modelTime, parseDraft, type FaDraftParseInput } from "../src/modules/fa-meeting/draft.js";
import { FA_FOLLOW_FORWARD, MAX_TRANSCRIPT_CHARS, fitSegments } from "../src/modules/fa-meeting/prompt.js";
import { parseJsonObject, quoteInSegment, secondsOfClock, clockOf } from "../src/modules/fa-meeting/text.js";
import { DRAFT_ANSWER, MEETING_NOW, SEGMENTS, TZ } from "./fa-meeting-testkit.js";

const source = (i: number, quote: string) => ({ i, quote });
const base = (overrides: Partial<FaDraftParseInput["context"]> = {}): FaDraftParseInput => ({
  segments: SEGMENTS,
  now: MEETING_NOW,
  truncated: false,
  // 会后第三天 18 点。
  defaultDeadline: "2026-11-30T10:00:00.000Z",
  context: {
    projectTitle: "星析科技", firmTitle: "澜峰资本", contactName: "李岸", contactTitle: "董事总经理",
    meetingType: "投资人约见公司", meetingStart: "2026-11-27T01:30:00.000Z", today: "2026-11-27", timezone: TZ,
    colleagueNames: ["沈禾"], followStatus: "已路演", sentTicks: [{ label: "BP", date: "2026-11-20" }],
    latestFeedback: null, nextAction: null, owed: null, meetingTypes: ["本机构约见公司", "投资人约见公司", "本机构约见投资人", "管理层访谈", "其他"],
    ...overrides,
  },
});

const draftOf = (answer: unknown, input = base()) => parseDraft(typeof answer === "string" ? answer : JSON.stringify(answer), input);
const item = (overrides: Record<string, unknown> = {}) => ({ text: "一条", sources: [source(2, "一直有兴趣")], ...overrides });

describe("会议模块：核对模型交回来的草稿", () => {
  it("原话逐字出自那一段的才收；大小写、标点、空白不计", () => {
    expect(quoteInSegment("毛利率口径前后不一致", SEGMENTS[2]!.text)).toBe(true);
    expect(quoteInSegment("一直有兴趣", SEGMENTS[1]!.text)).toBe(true);
    expect(quoteInSegment("对方想再看看续约率", SEGMENTS[1]!.text)).toBe(false);
    // 三个字的词也是原话；一个字的不算。
    expect(quoteInSegment("数据包", SEGMENTS[3]!.text)).toBe(true);
    expect(quoteInSegment("率", SEGMENTS[1]!.text)).toBe(false);
  });

  it("一份合格的草稿原样收下", () => {
    const draft = draftOf(DRAFT_ANSWER);
    expect(draft.minutes.map((point) => point.text)).toEqual(["对方对企业服务方向有兴趣，认可续约率", "对方要求说明去年毛利率口径"]);
    expect(draft.attitude).toMatchObject({ disposition: "interest", reason: "方向匹配、续约率靠前，但对毛利率口径有疑问" });
    expect(draft.attitude?.sources).toEqual([source(2, "一直有兴趣"), source(3, "毛利率口径")]);
    expect(draft.nextSteps).toEqual([{ text: "我方发送数据包", due: "2026-12-04", owner: "us", sources: [source(4, "数据包这周内发我们一份")] }]);
    expect(draft.owed).toEqual([{ what: "数据包", owner: "us", sources: [source(4, "数据包")] }]);
    expect(draft.todos).toHaveLength(2);
    expect(draft.todos[0]).toMatchObject({ title: "发数据包给澜峰资本", deadline: "2026-11-30T10:00:00.000Z", deadlineDefault: false });
    expect(draft.schedule).toMatchObject({
      title: "星析科技·澜峰资本 三次会议", startTime: "2026-12-02T07:00:00.000Z", endTime: "2026-12-02T08:00:00.000Z", meetingType: "投资人约见公司", locationType: "线上",
    });
    expect(draft.tracklog).toEqual({ followStatus: "持续跟进中", passReason: null, ticks: [] });
    expect(draft.uncertain).toEqual([]);
    expect(draft.truncated).toBe(false);
  });

  it("来源对不上的那一条不进草稿，进“拿不准的”并写明原因", () => {
    const draft = draftOf({
      minutes: [
        item({ text: "编出来的一条", sources: [source(2, "对方表示下周签 TS")] }),
        item({ text: "引错了段", sources: [source(5, "一直有兴趣")] }),
        item({ text: "没有来源的一条", sources: [] }),
        item({ text: "来源的段号不存在", sources: [source(99, "一直有兴趣")] }),
      ],
    });
    expect(draft.minutes).toEqual([]);
    expect(draft.uncertain.map((entry) => [entry.text, entry.reason])).toEqual([
      ["编出来的一条", "来源对不上那一段转写"],
      ["引错了段", "来源对不上那一段转写"],
      ["没有来源的一条", "没有来源"],
      ["来源的段号不存在", "来源对不上那一段转写"],
    ]);
  });

  it("一条里有对的来源也有错的来源：留对的", () => {
    const draft = draftOf({ minutes: [item({ sources: [source(2, "对方表示下周签 TS"), source(3, "毛利率口径")] })] });
    expect(draft.minutes[0]?.sources).toEqual([source(3, "毛利率口径")]);
  });

  it("态度只能取给定的几种；写成 unknown 或别的词等于没说", () => {
    expect(draftOf({ attitude: { disposition: "watch", reason: "再看数据", sources: [source(3, "毛利率口径")] } }).attitude)
      .toMatchObject({ disposition: "watch", reason: "再看数据" });
    expect(draftOf({ attitude: { disposition: "unknown", reason: "看不出", sources: [source(3, "毛利率口径")] } }).attitude).toBeNull();
    expect(draftOf({ attitude: { disposition: "very_hot", reason: "x", sources: [source(3, "毛利率口径")] } }).attitude).toBeNull();
    // 态度自己也要有来源。
    expect(draftOf({ attitude: { disposition: "interest", reason: "x", sources: [] } }).attitude).toBeNull();
  });

  it("待办给不出截止时间，或者时间写坏了：用默认值并注明", () => {
    const draft = draftOf({ todos: [
      item({ title: "没有时间", deadline: null }),
      item({ title: "时间写坏了", deadline: "下周吧" }),
      item({ title: "只给了日期", deadline: "2026-11-29 18:00" }),
    ] });
    expect(draft.todos.map((todo) => [todo.title, todo.deadline, todo.deadlineDefault])).toEqual([
      ["没有时间", "2026-11-30T10:00:00.000Z", true],
      ["时间写坏了", "2026-11-30T10:00:00.000Z", true],
      ["只给了日期", "2026-11-29T10:00:00.000Z", false],
    ]);
  });

  it("新日程的时间不对、或者已经过去了：不进草稿", () => {
    const schedule = (start: string, end: string) => ({ title: "三次会议", start, end, meeting_type: "投资人约见公司", location_type: "线上", location_address: "", sources: [source(5, "下周三下午三点我们再约一次")] });
    expect(draftOf({ schedule: schedule("2026-12-02 16:00", "2026-12-02 15:00") }).schedule).toBeNull();
    expect(draftOf({ schedule: schedule("2026-11-01 15:00", "2026-11-01 16:00") }).schedule).toBeNull();
    // 会议类型不在可选的几种里，记成“其他”。
    expect(draftOf({ schedule: schedule("2026-12-02 15:00", "2026-12-02 16:00") }).schedule).toMatchObject({ meetingType: "投资人约见公司" });
    const other = draftOf({ schedule: { ...schedule("2026-12-02 15:00", "2026-12-02 16:00"), meeting_type: "不知道的会" } });
    expect(other.schedule?.meetingType).toBe("其他");
  });

  it("跟进状态只能往前走：往回退的提议丢掉，写进“拿不准的”", () => {
    expect(FA_FOLLOW_FORWARD).toEqual(["待推荐", "已推荐", "待路演", "已路演", "持续跟进中", "三方尽调中", "已交割"]);
    const forward = draftOf({ tracklog: { follow_status: "三方尽调中", pass_reason: null, ticks: [] } }, base({ followStatus: "已路演" }));
    expect(forward.tracklog?.followStatus).toBe("三方尽调中");
    const backward = draftOf({ tracklog: { follow_status: "待路演", pass_reason: null, ticks: [] } }, base({ followStatus: "持续跟进中" }));
    expect(backward.tracklog).toBeNull();
    expect(backward.uncertain[0]).toMatchObject({ text: "跟进状态改成 待路演", reason: "跟进状态只能往前走，或者缺原因" });
    // 没记过跟进状态的，往前走哪一步都行。
    expect(draftOf({ tracklog: { follow_status: "持续跟进中", pass_reason: null, ticks: [] } }, base({ followStatus: null })).tracklog?.followStatus).toBe("持续跟进中");
  });

  it("改成拒绝要带原因；已经交割的对接记录不再改状态", () => {
    const pass = (pass_reason: string | null) => draftOf({ tracklog: { follow_status: "Pass", pass_reason, ticks: [] } });
    expect(pass("组合里已有同类项目").tracklog).toEqual({ followStatus: "Pass", passReason: "组合里已有同类项目", ticks: [] });
    expect(pass(null).tracklog).toBeNull();
    const closed = draftOf({ tracklog: { follow_status: "Pass", pass_reason: "不投了", ticks: [] } }, base({ followStatus: "已交割" }));
    expect(closed.tracklog).toBeNull();
    // 从暂停恢复推进也可以。
    expect(draftOf({ tracklog: { follow_status: "持续跟进中", pass_reason: null, ticks: [] } }, base({ followStatus: "Hold" })).tracklog?.followStatus).toBe("持续跟进中");
  });

  it("勾只认给定的十一个；已经打过的不重复打；勾也要有来源", () => {
    const draft = draftOf({ tracklog: { follow_status: null, pass_reason: null, ticks: [
      { item: "bp", date: "2026-11-26", sources: [source(4, "数据包")] },
      { item: "dp", date: "2026-11-27", sources: [source(4, "数据包这周内")] },
      { item: "wrong", date: "2026-11-27", sources: [source(4, "数据包")] },
      { item: "fm", date: "不是日期", sources: [source(4, "数据包")] },
      { item: "nda", date: "2026-11-27", sources: [] },
    ] } });
    expect(draft.tracklog?.ticks).toEqual([{ item: "dp", date: "2026-11-27", sources: [source(4, "数据包这周内")] }]);
  });

  it("模型在 JSON 前后加了说明、套了代码块，照样取得出来；没有 JSON 就报错", () => {
    expect(parseJsonObject("好的，结果如下：\n```json\n{\"a\":1,\"b\":{\"c\":\"}\"}}\n```\n以上。")).toEqual({ a: 1, b: { c: "}" } });
    expect(() => parseJsonObject("这次没有整理出来。")).toThrowError("输出里没有 JSON 对象");
    expect(() => parseJsonObject("[1,2]")).toThrowError("输出里没有 JSON 对象");
    expect(() => draftOf("不是 JSON")).toThrowError();
  });

  it("条数有上限，文字太长会截短", () => {
    const many = Array.from({ length: 40 }, () => item({ text: "一条".repeat(300) }));
    const draft = draftOf({ minutes: many, todos: many });
    expect(draft.minutes).toHaveLength(12);
    expect(draft.todos).toHaveLength(10);
    expect(draft.minutes[0]!.text.length).toBeLessThanOrEqual(300);
  });

  it("模型写的时间按会议所在的时区算", () => {
    expect(modelTime("2026-12-02 15:00", TZ)).toBe("2026-12-02T07:00:00.000Z");
    expect(modelTime("2026-12-02T15:00", TZ)).toBe("2026-12-02T07:00:00.000Z");
    expect(modelTime("2026-12-02T15:00:00+09:00", TZ)).toBe("2026-12-02T06:00:00.000Z");
    // 只给日期：当作那天 18 点。
    expect(modelTime("2026-12-02", TZ)).toBe("2026-12-02T10:00:00.000Z");
    expect(modelTime("2026-13-02", TZ)).toBeNull();
    expect(modelTime("下周五", TZ)).toBeNull();
  });
});

describe("会议模块：转写太长和时间的写法", () => {
  it("超过上限的转写只读前面一部分，并注明截断了", () => {
    const segments = Array.from({ length: 4_000 }, (_, index) => ({ i: index + 1, at: index * 10, speaker: "李岸", text: "这是第几段的内容，每段几十个字，用来把总字数撑过上限。" }));
    expect(segments.reduce((sum, segment) => sum + segment.text.length, 0)).toBeGreaterThan(MAX_TRANSCRIPT_CHARS);
    const fitted = fitSegments(segments);
    expect(fitted.truncated).toBe(true);
    expect(fitted.segments.length).toBeLessThan(segments.length);
    expect(fitted.segments.reduce((sum, segment) => sum + segment.text.length, 0)).toBeLessThanOrEqual(MAX_TRANSCRIPT_CHARS);
    // 段号不变，来源还是对得上原文。
    expect(fitted.segments.at(-1)?.i).toBe(fitted.segments.length);
    expect(fitSegments(SEGMENTS)).toEqual({ segments: SEGMENTS, truncated: false });
  });

  it("秒数和时间戳来回写", () => {
    expect(clockOf(65)).toBe("01:05");
    expect(clockOf(3723)).toBe("1:02:03");
    expect(secondsOfClock("01:05")).toBe(65);
    expect(secondsOfClock("1:02:03")).toBe(3723);
    expect(secondsOfClock("12:75")).toBeNull();
  });
});
