import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LarkCliError } from "../src/modules/documents/agent-export/lark-cli.js";
import { TmeetCliError } from "../src/modules/documents/agent-export/tmeet-cli.js";
import { FaMeetingProviderError } from "../src/modules/fa-meeting/errors.js";
import { createFeishuMeetingProvider, larkFailure, zonedIso, type FaLarkRun } from "../src/modules/fa-meeting/providers/feishu.js";
import { namesOf, parseTranscriptText, timeOf } from "../src/modules/fa-meeting/providers/provider.js";
import { createTencentMeetingProvider, remoteOf, tmeetFailure, type FaTmeetRun } from "../src/modules/fa-meeting/providers/tencent.js";
import { MEETING_END, MEETING_START, TZ } from "./fa-meeting-testkit.js";

const START_S = Math.floor(MEETING_START.getTime() / 1000);

/** 假的命令行：按命令的前几个词分派。没准备的命令记下来，最后断言没有。 */
function fakeRun(handlers: Record<string, (args: string[]) => unknown>): { run: FaTmeetRun & FaLarkRun; calls: string[][]; unmatched: string[][] } {
  const calls: string[][] = [];
  const unmatched: string[][] = [];
  return {
    calls,
    unmatched,
    run: async (args: string[]) => {
      calls.push(args);
      const key = args.slice(0, 3).join(" ");
      const handler = handlers[key] ?? handlers[args.slice(0, 2).join(" ")];
      if (!handler) {
        unmatched.push(args);
        throw new Error(`没有准备的命令：${args.join(" ")}`);
      }
      return handler(args);
    },
  };
}

describe("会议模块：腾讯会议的来源", () => {
  const record = {
    record_file_id: "rec-1",
    subject: "澜峰资本 · 二次会议",
    start_time: String(MEETING_START.getTime()),
    end_time: String(MEETING_END.getTime()),
    meeting_id: "tm-1",
    url: "https://meeting.tencent.com/rec-1",
    creator: { user_name: "沈禾" },
  };

  it("列出一段时间里的录制，认各家的时间写法", async () => {
    const cli = fakeRun({ "record search": () => ({ record_files: [record, { record_file_id: "rec-2", meeting_info: { subject: "会议信息里的名字", start_time: START_S } }] }) });
    const provider = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: cli.run });
    const { items } = await provider.list({ from: MEETING_START, to: MEETING_END });
    expect(items.map((item) => [item.remoteId, item.title, item.startTime?.toISOString(), item.participants])).toEqual([
      ["rec-1", "澜峰资本 · 二次会议", MEETING_START.toISOString(), ["沈禾"]],
      ["rec-2", "会议信息里的名字", MEETING_START.toISOString(), []],
    ]);
    expect(cli.calls[0]).toEqual(["record", "search", "--page-size", "30", "--start", MEETING_START.toISOString(), "--end", MEETING_END.toISOString()]);
    expect(timeOf(START_S * 1000)?.toISOString()).toBe(MEETING_START.toISOString());
    expect(timeOf(START_S)?.toISOString()).toBe(MEETING_START.toISOString());
    expect(timeOf(MEETING_START.toISOString())?.toISOString()).toBe(MEETING_START.toISOString());
    expect(timeOf("下周五")).toBeNull();
    expect(timeOf(undefined)).toBeNull();
  });

  it("翻页：有下一页就接着取，取完为止", async () => {
    const cli = fakeRun({ "record search": (args) => (args.includes("--page-token")
      ? { record_files: [{ record_file_id: "rec-9", subject: "第二页" }] }
      : { record_files: [record], has_more: true, page_token: "p2" }) });
    const provider = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: cli.run });
    const { items } = await provider.list({ from: MEETING_START, to: MEETING_END });
    expect(items.map((item) => item.remoteId)).toEqual(["rec-1", "rec-9"]);
    expect(cli.calls[1]?.at(-1)).toBe("p2");
  });

  it("取内容：分段发言按段号和秒数排，发言人进参会人，平台自带的纪要和待办一起带回来", async () => {
    const cli = fakeRun({
      "record content": (args) => {
        const action = args[args.indexOf("--action") + 1];
        if (action === "paragraphs") return { paragraphs: [
          { speaker: "李岸", start_time: 65, content: "我们对企业服务这个方向一直有兴趣。" },
          { speaker: "王珉", start_time: 200, content: "数据包这周内发我们一份。" },
        ] };
        if (action === "minutes") return { minutes: { markdown: "## 一、对方关注点\n续约数据。" } };
        if (action === "todos") return { todos: [{ content: "发送数据包", assignee: "沈禾" }] };
        return { transcript: "全文，用不上。" };
      },
    });
    const provider = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: cli.run });
    const content = await provider.read({
      provider: "tencent-meeting", remoteId: "rec-1", remoteUrl: null, title: "澜峰资本 · 二次会议", startTime: MEETING_START, endTime: MEETING_END,
      participants: ["沈禾"], meetingId: null, minuteToken: null, noteId: null,
    });
    expect(content.segments).toEqual([
      { i: 1, at: 65, speaker: "李岸", text: "我们对企业服务这个方向一直有兴趣。" },
      { i: 2, at: 200, speaker: "王珉", text: "数据包这周内发我们一份。" },
    ]);
    expect(content.participants).toEqual(["沈禾", "李岸", "王珉"]);
    expect(content.platformMinutes).toBe("## 一、对方关注点\n续约数据。");
    expect(content.platformTodos).toEqual(["发送数据包"]);
    // 四样各取一次。
    expect(cli.calls.map((call) => call[call.indexOf("--action") + 1]).sort()).toEqual(["minutes", "paragraphs", "todos", "transcript"]);
  });

  it("智能纪要没开、只有全文：全文按行切段", async () => {
    const cli = fakeRun({ "record content": (args) => {
      const action = args[args.indexOf("--action") + 1];
      if (action === "transcript") return { transcript: "[00:01:05] 李岸：我们对企业服务一直有兴趣。\n[00:03:20] 王珉：数据包这周内发我们一份。" };
      throw new TmeetCliError("cli", "not enabled");
    } });
    const provider = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: cli.run });
    const content = await provider.read({ provider: "tencent-meeting", remoteId: "rec-1", remoteUrl: null, title: "", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: null, noteId: null });
    expect(content.segments.map((segment) => [segment.i, segment.at, segment.speaker, segment.text])).toEqual([
      [1, 65, "李岸", "我们对企业服务一直有兴趣。"],
      [2, 200, "王珉", "数据包这周内发我们一份。"],
    ]);
    expect(content.platformMinutes).toBeNull();
  });

  it("四样都取不到：按命令行的原因报错。平台上一片空白：切段是空的，不算错", async () => {
    const denied = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: fakeRun({ "record content": () => { throw new TmeetCliError("auth_required", "not logged in"); } }).run });
    await expect(denied.read({ provider: "tencent-meeting", remoteId: "rec-1", remoteUrl: null, title: "", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: null, noteId: null }))
      .rejects.toMatchObject({ code: "auth_required" });
    const blank = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: fakeRun({ "record content": () => ({}) }).run });
    const content = await blank.read({ provider: "tencent-meeting", remoteId: "rec-1", remoteUrl: null, title: "", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: null, noteId: null });
    expect(content).toEqual({ segments: [], platformMinutes: null, platformTodos: [], participants: [], url: null });
  });

  it("按会议号找录制；不是会议号的文字不认", async () => {
    const cli = fakeRun({ "record search": () => ({ record_files: [record] }) });
    const provider = createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true, run: cli.run });
    expect(await provider.resolve("https://meeting.tencent.com/x")).toEqual([]);
    const found = await provider.resolve("123456789012");
    expect(found.map((item) => item.remoteId)).toEqual(["rec-1"]);
    expect(cli.calls[0]).toEqual(expect.arrayContaining(["--meeting-code", "123456789012"]));
  });

  it("状态：没配命令行、没登录、登录了", async () => {
    expect(await createTencentMeetingProvider(null, { authorized: async () => true }).status()).toEqual({ ok: false, reason: "腾讯会议的命令行没有配置" });
    expect(await createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => false }).status()).toEqual({ ok: false, reason: "腾讯会议账号没有登录" });
    expect(await createTencentMeetingProvider({ executable: "tmeet" }, { authorized: async () => true }).status()).toEqual({ ok: true });
    expect(tmeetFailure(new TmeetCliError("auth_required", "x"))).toMatchObject({ code: "auth_required" });
    expect(tmeetFailure(new Error("boom"))).toMatchObject({ code: "cli", message: "boom" });
    // 腾讯会议云接口按使用次数计费：用完 500246 要算额度错误，停下自动搜索（此前误判成 cli，每分钟重试）。
    expect(tmeetFailure(new TmeetCliError(
      "cli",
      "request failed, http status:400, business err: {\"error_info\":{\"error_code\":500246,\"message\":\"当前 MCP/CLI 使用次数已达上限，购买后可获得更多使用次数\"}}",
    ))).toMatchObject({ code: "quota" });
    expect(tmeetFailure(new Error("当前 MCP/CLI 使用次数已达上限"))).toMatchObject({ code: "quota" });
  });

  it("record search 的真实字段：record_start_time 进开始时间，meeting_code 进会议号", () => {
    const remote = remoteOf({
      creator_name: "卡夫卡.", duration_seconds: 36, file_name: "卡夫卡.的快速会议", file_type: "transcript",
      meeting_code: "950243423", meeting_id: "11071919409954064484", meeting_start_time: "2026-12-01T11:18:55+08:00",
      record_end_time: "2026-12-01T11:19:41+08:00", record_file_id: "2127603366906654721", record_start_time: "2026-12-01T11:19:05+08:00",
      subject: "卡夫卡.的快速会议",
    });
    // 此前只读 start_time，这个字段真实返回里没有，所以开始时间永远是空、会全被判成“对不上项目”。
    expect(remote?.startTime?.toISOString()).toBe("2026-12-01T03:19:05.000Z");
    expect(remote?.endTime?.toISOString()).toBe("2026-12-01T03:19:41.000Z");
    expect(remote?.meetingId).toBe("11071919409954064484");
  });
});

describe("会议模块：飞书会议的来源", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  const workDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "fa-meeting-feishu-"));
    dirs.push(dir);
    return dir;
  };
  const meetingRun = (extra: Record<string, (args: string[]) => unknown> = {}) => fakeRun({
    "vc +search": () => ({ items: [{ id: "m1", topic: "澜峰资本 · 二次会议" }, { id: "m2", topic: "没有产物的会" }] }),
    "vc +detail": (args) => {
      const id = args[args.indexOf("--meeting-ids") + 1];
      if (id === "m1") return { meetings: [{ meeting_id: "m1", topic: "澜峰资本 · 二次会议", start_time: START_S, end_time: Math.floor(MEETING_END.getTime() / 1000), note_id: null, minute_token: "obc1" }] };
      return { meetings: [{ meeting_id: "m2", topic: "没有产物的会", start_time: START_S, end_time: START_S + 3600, note_id: null, minute_token: null }] };
    },
    "minutes +search": (args) => (args.includes("--owner-ids")
      ? { items: [{ token: "obc2", title: "和客户吃饭时录的", start_time: START_S, duration: 5400_000 }] }
      : { items: [{ minute_token: "obc1", title: "澜峰资本 · 二次会议" }] }),
    "minutes +detail": (args) => ({ minutes: [{ minute_token: args[args.indexOf("--minute-tokens") + 1], title: "和客户吃饭时录的", note_id: null }] }),
    ...extra,
  });
  const provider = (cli: ReturnType<typeof fakeRun>, dir = workDir()) => createFeishuMeetingProvider({ executable: "lark-cli" }, { authorized: async () => true, run: cli.run, outputDir: join(dir, "out"), timezone: TZ });

  it("本地时间写成带时区的 ISO", () => {
    expect(zonedIso(MEETING_START, TZ)).toBe("2026-11-27T09:30:00+08:00");
    expect(zonedIso(MEETING_START, "America/New_York")).toBe("2026-11-26T20:30:00-05:00");
    expect(zonedIso(MEETING_START, "UTC")).toBe("2026-11-27T01:30:00+00:00");
  });

  it("命令行的错误翻成来源的错误；额度用完单独一类", () => {
    expect(larkFailure(new LarkCliError("cli", "This month's API call quota has been exceeded"))).toMatchObject({ code: "quota" });
    expect(larkFailure(new LarkCliError("cli", "x 99991403 y"))).toMatchObject({ code: "quota" });
    expect(larkFailure(new LarkCliError("auth_required", "login"))).toMatchObject({ code: "auth_required" });
    expect(larkFailure(new LarkCliError("cli", "boom"))).toMatchObject({ code: "cli" });
    expect(larkFailure(new FaMeetingProviderError("quota", "已经是来源的错误"))).toMatchObject({ code: "quota" });
  });

  it("列会议和妙记：一场会带妙记的收一条，没有妙记也没有纪要的会不收；本机录音生成的妙记也收", async () => {
    const cli = meetingRun();
    const { items, warnings } = await provider(cli).list({ from: MEETING_START, to: MEETING_END });
    expect(items.map((item) => [item.remoteId, item.title, item.meetingId, item.minuteToken, item.startTime?.toISOString()])).toEqual([
      ["obc1", "澜峰资本 · 二次会议", "m1", "obc1", MEETING_START.toISOString()],
      ["obc2", "和客户吃饭时录的", null, "obc2", MEETING_START.toISOString()],
    ]);
    expect(items[1]?.endTime?.toISOString()).toBe(new Date(MEETING_START.getTime() + 5400_000).toISOString());
    expect(warnings).toEqual([]);
    // 每一步都是用户本人的身份。
    expect(cli.calls.every((args) => args.includes("--as") && args[args.indexOf("--as") + 1] === "user")).toBe(true);
    expect(cli.calls[0]).toEqual(["vc", "+search", "--start", "2026-11-27T09:30:00+08:00", "--end", "2026-11-27T10:30:00+08:00", "--page-size", "30", "--as", "user"]);
    expect(cli.unmatched).toEqual([]);
  });

  it("三个搜索都报额度用完才停下；只有一个报了，别处照常、记一句", async () => {
    const quota = new LarkCliError("cli", "This month's API call quota has been exceeded");
    const all = provider(meetingRun({
      "vc +search": () => { throw quota; },
      "minutes +search": () => { throw quota; },
    }));
    await expect(all.list({ from: MEETING_START, to: MEETING_END })).rejects.toMatchObject({ code: "quota" });
    const partly = provider(meetingRun({ "vc +search": () => { throw quota; } }));
    const outcome = await partly.list({ from: MEETING_START, to: MEETING_END });
    expect(outcome.items.map((item) => item.remoteId)).toEqual(["obc1", "obc2"]);
    expect(outcome.warnings).toEqual(["搜会议的搜索额度已用完"]);
  });

  it("取妙记的文字记录：读文件切段，平台自带的总结和待办一起带回来，参会人从会议详情取", async () => {
    const dir = workDir();
    const file = join(dir, "obc1-transcript.md");
    writeFileSync(file, "[00:01:05] 李岸：我们对企业服务这个方向一直有兴趣。\n[00:03:20] 王珉：数据包这周内发我们一份。\n");
    const cli = meetingRun({
      "minutes +detail": (args) => (args.includes("--transcript")
        ? { minutes: [{ minute_token: "obc1", title: "澜峰资本 · 二次会议", note_id: null, artifacts: { summary: "双方聊了续约。", todos: [{ content: "发送数据包" }, "再看一遍 BP"], transcript_file: file } }] }
        : { minutes: [{ minute_token: "obc1", title: "澜峰资本 · 二次会议" }] }),
      "vc meeting get": () => ({ participants: [{ name: "沈禾" }, { user_name: "周舟" }] }),
    });
    const content = await provider(cli, dir).read({
      provider: "feishu", remoteId: "obc1", remoteUrl: null, title: "澜峰资本 · 二次会议", startTime: MEETING_START, endTime: MEETING_END,
      participants: [], meetingId: "m1", minuteToken: "obc1", noteId: null,
    });
    expect(content.segments.map((segment) => [segment.i, segment.at, segment.speaker])).toEqual([[1, 65, "李岸"], [2, 200, "王珉"]]);
    expect(content.platformMinutes).toBe("双方聊了续约。");
    expect(content.platformTodos).toEqual(["发送数据包", "再看一遍 BP"]);
    expect(content.participants).toEqual(["李岸", "王珉", "沈禾", "周舟"]);
    expect(cli.calls.find((call) => call[1] === "+detail")?.slice(-2)).toEqual(["--as", "user"]);
  });

  it("接口没给文件路径时，在输出目录里找文字记录", async () => {
    const dir = workDir();
    mkdirSync(join(dir, "out", "obc2"), { recursive: true });
    writeFileSync(join(dir, "out", "obc2", "transcript.txt"), "李岸（00:00:30）：这是一个测试。\n");
    const cli = meetingRun({ "minutes +detail": () => ({ minutes: [{ minute_token: "obc2", title: "本机录音", artifacts: { summary: null, todos: [], transcript_file: null } }] }) });
    const content = await provider(cli, dir).read({ provider: "feishu", remoteId: "obc2", remoteUrl: null, title: "本机录音", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: "obc2", noteId: null });
    expect(content.segments).toEqual([{ i: 1, at: 30, speaker: "李岸", text: "这是一个测试。" }]);
    expect(content.platformMinutes).toBeNull();
  });

  it("只有智能纪要的会：合并版读逐字稿文件，普通版读逐字稿文档", async () => {
    const dir = workDir();
    const written: string[] = [];
    const unified = meetingRun({
      "note +detail": () => ({ note_id: "n1", note_display_type: "unified", note_doc_token: "d1", verbatim_doc_token: null }),
      "note +transcript": (args) => { writeFileSync(args[args.indexOf("--output") + 1]!, "00:10 王珉 合并版的逐字稿。\n"); written.push("unified"); return {}; },
    });
    const fromUnified = await provider(unified, dir).read({ provider: "feishu", remoteId: "note:n1", remoteUrl: null, title: "智能纪要", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: null, noteId: "n1" });
    expect(fromUnified.segments.map((segment) => segment.text)).toEqual(["王珉 合并版的逐字稿。"]);
    expect(written).toEqual(["unified"]);

    const normal = meetingRun({
      "note +detail": () => ({ note_id: "n2", note_display_type: "normal", note_doc_token: "d2", verbatim_doc_token: "d2-verbatim" }),
      "docs +fetch": (args) => ({ document: { content: "<title>逐字稿</title>\n[00:05] 李岸：普通版的逐字稿。", document_id: args[args.indexOf("--doc") + 1] } }),
    });
    const fromDoc = await provider(normal, dir).read({ provider: "feishu", remoteId: "note:n2", remoteUrl: null, title: "智能纪要", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: null, noteId: "n2" });
    // 文档的标题标签不是发言。
    expect(fromDoc.segments).toEqual([{ i: 1, at: 5, speaker: "李岸", text: "普通版的逐字稿。" }]);

    const nothing = provider(meetingRun({ "note +detail": () => ({ note_id: "n3", note_display_type: "unknown", verbatim_doc_token: null }) }), dir);
    await expect(nothing.read({ provider: "feishu", remoteId: "note:n3", remoteUrl: null, title: "", startTime: null, endTime: null, participants: [], meetingId: null, minuteToken: null, noteId: "n3" }))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("人贴的三种东西：妙记的链接、9 位会议号、智能纪要的文档链接", async () => {
    const cli = meetingRun({
      "minutes minutes get": () => ({ title: "和客户吃饭时录的", start_time: START_S, duration: 1800_000 }),
      "docs +fetch": (args) => ({ document: { content: args[args.indexOf("--doc") + 1] === "doc-with-minutes"
        ? "纪要正文 https://vyi.feishu.cn/minutes/obc9abcdef 更多"
        : "<title>澜峰资本会议纪要</title>\n<vc-transcribe-tab vc-node-id=\"note-abc\"></vc-transcribe-tab>" } }),
    });
    const feishu = provider(cli);
    const byLink = await feishu.resolve("https://vyi.feishu.cn/minutes/obcAbC123?from=meet");
    expect(byLink).toMatchObject([{ remoteId: "obcAbC123", minuteToken: "obcAbC123", title: "和客户吃饭时录的", meetingId: null }]);
    expect(byLink[0]?.endTime?.toISOString()).toBe(new Date(MEETING_START.getTime() + 1800_000).toISOString());
    const byNumber = await feishu.resolve("123456789");
    expect(byNumber.map((item) => [item.remoteId, item.meetingId])).toEqual([["obc1", "m1"]]);
    const byDoc = await feishu.resolve("https://vyi.feishu.cn/docx/doc-with-minutes");
    expect(byDoc).toMatchObject([{ remoteId: "obc9abcdef", minuteToken: "obc9abcdef" }]);
    const byNoteDoc = await feishu.resolve("https://vyi.feishu.cn/wiki/doc-notes-only");
    expect(byNoteDoc).toMatchObject([{ remoteId: "note:note-abc", noteId: "note-abc", title: "澜峰资本会议纪要", minuteToken: null }]);
    expect(await feishu.resolve("随便一句话")).toEqual([]);
    expect(await feishu.resolve("12345678")).toEqual([]);
  });

  it("状态：没配命令行、没登录、登录了", async () => {
    expect(await createFeishuMeetingProvider(null, { authorized: async () => true, outputDir: "/tmp", timezone: TZ }).status()).toEqual({ ok: false, reason: "飞书的命令行没有配置" });
    expect(await createFeishuMeetingProvider({ executable: "lark-cli" }, { authorized: async () => false, outputDir: "/tmp", timezone: TZ }).status()).toEqual({ ok: false, reason: "飞书账号没有登录" });
    expect(await createFeishuMeetingProvider({ executable: "lark-cli" }, { authorized: async () => true, outputDir: "/tmp", timezone: TZ }).status()).toEqual({ ok: true });
  });
});

describe("会议模块：转写文本切段", () => {
  it("几种常见的写法都认：带方括号的时间、一开头的时间、名字后面带时间的", () => {
    const { segments } = parseTranscriptText(
      "[00:01:05] 李岸：我们对企业服务这个方向一直有兴趣。\n" +
      "00:03:20 王珉: 数据包这周内发我们一份。\n" +
      "李岸（00:05:00）：下周三下午三点我们再约一次。\n" +
      "（00:06:00）这一行没有发言人。\n" +
      "【00:07:00】【王珉】带上你们的财务负责人。\n" +
      "\n" +
      "周舟：没有时间的一行，好的。\n",
    );
    expect(segments).toEqual([
      { i: 1, at: 65, speaker: "李岸", text: "我们对企业服务这个方向一直有兴趣。" },
      { i: 2, at: 200, speaker: "王珉", text: "数据包这周内发我们一份。" },
      { i: 3, at: 300, speaker: "李岸", text: "下周三下午三点我们再约一次。" },
      { i: 4, at: 360, speaker: "", text: "这一行没有发言人。" },
      { i: 5, at: 420, speaker: "王珉", text: "带上你们的财务负责人。" },
      { i: 6, at: 420, speaker: "周舟", text: "没有时间的一行，好的。" },
    ]);
    expect(parseTranscriptText("").segments).toEqual([]);
    expect(parseTranscriptText("只有一段。", 7).segments[0]?.i).toBe(7);
    // 坏掉的时间戳不当时间用，那一行照旧留作正文。
    expect(parseTranscriptText("99:99 李岸：内容").segments[0]).toMatchObject({ at: 0, text: expect.stringContaining("内容") });
    // 后面几行没写时间，就沿用上一行的时间。
    expect(parseTranscriptText("[00:00:10] 甲：第一句。\n第二句没有时间。").segments[1]).toMatchObject({ at: 10, text: "第二句没有时间。" });
  });

  it("一列名字只留是文字的", () => {
    expect(namesOf([{ user_name: "沈禾" }, { name: "李岸" }, "周舟", { display_name: "陆一" }, 42, null, { username: "沈禾" }])).toEqual(["沈禾", "李岸", "周舟", "陆一"]);
    expect(namesOf(undefined)).toEqual([]);
  });
});
