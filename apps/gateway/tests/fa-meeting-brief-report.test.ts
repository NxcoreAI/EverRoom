import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OfficeBridgeClient } from "../src/modules/documents/capabilities/office-bridge-client.js";
import { briefHtml, briefFileName } from "../src/modules/fa-meeting/brief-export.js";
import {
  MEETING_NOW, createMeetingDb, meetingService, pointsAnswer, reportAnswer, rowsOf, seedMeeting,
  type FaMeetingTestDb,
} from "./fa-meeting-testkit.js";

let test: FaMeetingTestDb;

beforeEach(() => {
  test = createMeetingDb();
});
afterEach(() => {
  test.cleanup();
});

const briefRow = (eventId: string) => rowsOf(test, "fa_meeting_briefs").find((row) => row.event_id === eventId);
const tracklogRow = () => rowsOf(test, "fa_deal_tracklog")[0]!;

/** 假的 Word 引擎：生成一次、转 PDF 一次，都把调用参数记下来。 */
function fakeOffice() {
  const calls = { generate: [] as Array<Record<string, unknown>>, exportPdf: [] as Array<Record<string, unknown>> };
  const bridge = {
    generate: async (input: Record<string, unknown>) => {
      calls.generate.push(input);
      return {
        fileEntryId: "file-docx-1", fileVersionId: "v1", jobId: "job-1", contentHash: "hash", blobDeduped: false,
        versionDeduped: false, roomRequested: false, originalName: String(input.fileName ?? "brief.docx"),
      };
    },
    exportPdf: async (input: Record<string, unknown>) => {
      calls.exportPdf.push(input);
      return { ok: true, fileId: "file-pdf-1", originalName: "brief.pdf" };
    },
  } as unknown as OfficeBridgeClient;
  return { bridge, calls };
}

describe("会议模块：参会简报和导出", () => {
  it("打开简报：五段交给界面，每段标题原样；给创始人的对外版不再写", async () => {
    const seeded = seedMeeting(test);
    const service = meetingService(test);
    const brief = await service.brief(seeded.eventId);
    expect(brief.report.state).toBe("ready");
    expect(brief.report.report?.opening).toContain("澜峰");
    expect(brief.report.report?.blocks.map((block) => [block.kind, block.title])).toEqual([
      ["paragraph", "背景"], ["list", "上次说到哪"], ["list", "今天的议题"], ["qa", "要问的问题"], ["paragraph", "分寸"],
    ]);
    const qa = brief.report.report?.blocks.find((block) => block.kind === "qa");
    expect(qa?.questions?.[0]).toBe("续约的口径上还有哪些疑问？");
    expect(qa?.claims[0]?.text).toContain("口径不一致");
    // 每句都带依据；引错的编号去掉，一条都不剩的留空数组。
    // qa 的第一条依据是提示里最后一个编号（分寸那条待办），引错的那个去掉。
    expect(qa?.claims[0]?.sources).toHaveLength(1);
    expect(qa?.claims[0]?.sources[0]).not.toBe("tracklog:not-exist");
    expect(brief.report.report?.openingSources).toEqual([`firm:${seeded.firmId}`]);
    const issues = brief.report.report?.blocks.find((block) => block.title === "今天的议题");
    expect(issues?.claims.map((claim) => claim.sources.length)).toEqual([1, 1, 0]);
    expect(brief.report.shareable).toBeNull();
    expect(brief.exports).toEqual({ docx: null, pdf: null });
    // 写成了的项目概览上留一条成果：一场会一条，点开能回到这份简报。
    const insights = rowsOf(test, "fa_ext_deal_insights");
    expect(insights).toHaveLength(1);
    expect(insights[0]).toMatchObject({
      deal_id: seeded.dealId,
      kind: "meeting",
      session_id: `fa-meeting-brief:${seeded.eventId}`,
    });
    expect(String(insights[0]!.title)).toContain("会前简报");
    expect(String(insights[0]!.body)).toContain("澜峰");
    // 点开这一条：界面上按这个编号找会议（renderer 的 InsightsBlock 认这段前缀）。
    expect(String(insights[0]!.session_id)).toBe(`fa-meeting-brief:${seeded.eventId}`);
    // 重写一次：还是这一条，不叠。
    await service.refreshBriefReport(seeded.eventId);
    expect(rowsOf(test, "fa_ext_deal_insights")).toHaveLength(1);
  });

  it("导出：Word 生成一次，PDF 转一次；再导不再生成，记回简报行", async () => {
    const seeded = seedMeeting(test);
    const office = fakeOffice();
    const service = meetingService(test, { officeBridge: office.bridge });

    const first = await service.exportBrief(seeded.eventId, { pdf: true });
    expect(first.docx?.fileId).toBe("file-docx-1");
    expect(first.pdf?.fileId).toBe("file-pdf-1");
    expect(office.calls.generate).toHaveLength(1);
    expect(office.calls.exportPdf).toHaveLength(1);
    const generated = office.calls.generate[0]!;
    // 标题、正文、文件名、幂等键。
    expect(generated.title).toBe("星析科技 · 会前简报");
    expect(generated.fileName).toBe("星析科技 · 会前简报 · 2026-11-27.docx");
    expect(generated.idempotencyKey).toBe(`fa-brief:${seeded.eventId}`);
    const html = String(generated.html);
    expect(html).toContain("<h1>星析科技</h1>");
    expect(html).toContain("<h2>要问的问题</h2>");
    expect(html).toContain("<h3>续约的口径上还有哪些疑问？</h3>");
    expect(html).toContain("澜峰对企业服务有兴趣");
    // 导出记录落在简报行上。
    expect(JSON.parse(String(briefRow(seeded.eventId)!.exports))).toMatchObject({
      docx: { fileId: "file-docx-1" }, pdf: { fileId: "file-pdf-1" },
    });
    // 再导：已有的不再生成。
    const again = await service.exportBrief(seeded.eventId, { pdf: true });
    expect(again.docx?.fileId).toBe("file-docx-1");
    expect(office.calls.generate).toHaveLength(1);
    expect(office.calls.exportPdf).toHaveLength(1);
  });

  it("没有 Word 引擎、或者还没写出正文时，导出如实报原因", async () => {
    const seeded = seedMeeting(test);
    const bare = meetingService(test);
    await expect(bare.exportBrief(seeded.eventId, { pdf: false })).rejects.toMatchObject({ code: "not_ready" });
  });

  it("HTML 转义：正文里的尖括号和引号不破坏结构", () => {
    const html = briefHtml({
      projectTitle: '星析 <科技> "A"',
      firmTitle: "",
      meetingTitle: "会",
      meetingType: "投资人约见公司",
      whenLabel: "11 月 27 日 09:30",
      attendees: ["王珉 & 李岸"],
      opening: "开场",
      blocks: [{ kind: "list", title: "今天的议题", claims: [{ text: "<续约> 口径", sources: [] }] }],
    });
    expect(html).toContain("星析 &lt;科技&gt; &quot;A&quot;");
    expect(html).toContain("王珉 &amp; 李岸");
    expect(html).toContain("<li>&lt;续约&gt; 口径</li>");
    expect(briefFileName('星析/科技', "会", "2026-11-27")).toBe("星析_科技 · 会前简报 · 2026-11-27.docx");
  });

  it("模型写不出可以用的内容：报告记下原因、退回去重试，简报其余照常", async () => {
    const seeded = seedMeeting(test);
    test.answer = (prompt) => (prompt.includes("## 参会简报") ? pointsAnswer(prompt) : reportAnswer());
    const service = meetingService(test);
    const brief = await service.brief(seeded.eventId);
    expect(brief.report.state).toBe("pending");
    expect(brief.report.report).toBeNull();
    expect(brief.sections).toHaveLength(5);
    expect(briefRow(seeded.eventId)).toMatchObject({ report_state: "pending", report_attempts: 1, error: "模型没有写出可以用的内容" });
  });

  it("报告和要点分开记次数：报告失败了不影响要点照常写", async () => {
    const seeded = seedMeeting(test);
    test.answer = (prompt) => {
      if (prompt.includes("## 参会简报")) throw new Error("报告写不出来");
      return pointsAnswer(prompt);
    };
    const service = meetingService(test);
    const brief = await service.brief(seeded.eventId);
    expect(brief.points.state).toBe("ready");
    expect(brief.points.items).toHaveLength(1);
    expect(brief.report.state).toBe("pending");
    expect(briefRow(seeded.eventId)).toMatchObject({ report_state: "pending", report_attempts: 1, state: "ready" });
  });

  it("已经写好的简报漏记了成果（升级以前写的）：下次巡检补一条，不必等重写", async () => {
    const seeded = seedMeeting(test);
    const service = meetingService(test);
    await service.brief(seeded.eventId);
    expect(rowsOf(test, "fa_ext_deal_insights")).toHaveLength(1);
    // 模拟升级以前写好的那份：报告还在，概览上还没有这一条。
    test.db.run(sql`delete from fa_ext_deal_insights`);
    expect(rowsOf(test, "fa_ext_deal_insights")).toHaveLength(0);
    // 简报刚写好不到一小时：巡检不会重写，只补这一条。
    await service.tick();
    const insights = rowsOf(test, "fa_ext_deal_insights");
    expect(insights).toHaveLength(1);
    expect(String(insights[0]!.session_id)).toBe(`fa-meeting-brief:${seeded.eventId}`);
    // 再巡检一次：还是这一条，不叠。
    await service.tick();
    expect(rowsOf(test, "fa_ext_deal_insights")).toHaveLength(1);
  });
});