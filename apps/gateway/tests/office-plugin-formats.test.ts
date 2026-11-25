import { describe, expect, it, vi } from "vitest";

import { OfficeBridgeClient } from "../src/modules/documents/capabilities/office-bridge-client.js";
import { officePlugin } from "../src/modules/documents/capabilities/office-plugin.js";
import { SlidesVisualReviewer } from "../src/modules/slides-visual-review/review.js";
import type { VlmPromptAnalyzer } from "../src/modules/perception/vlm-client.js";
import type { DocumentExecutionContext } from "../src/modules/documents/capabilities/types.js";

function createHarness(options?: { reviewer?: SlidesVisualReviewer | null }) {
  const bridge = new OfficeBridgeClient({ baseUrl: "http://127.0.0.1:9", token: "test-token" });
  const generate = vi.spyOn(bridge, "generate").mockResolvedValue({
    fileEntryId: "fe-1",
    fileVersionId: "fv-1",
    jobId: "job-1",
    contentHash: "hash-1",
    blobDeduped: false,
    versionDeduped: false,
    roomRequested: true,
    originalName: "out.pptx",
  });
  const readDeck = vi.spyOn(bridge, "readDeck").mockResolvedValue({
    outline: "Page 1\n  t1 | text | 季度回顾",
    opVocabulary: "setText: 修改文本…",
  });
  const editDeck = vi.spyOn(bridge, "editDeck").mockResolvedValue({
    ok: true,
    applied: true,
    records: [{ op: "setText", created: ["t1"] }],
    saved: true,
    outline: "Page 1\n  t1 | text | 年度回顾",
  });
  const fillPage = vi.spyOn(bridge, "fillPage").mockResolvedValue({
    ok: true,
    applied: true,
    records: [{ op: "insertSlidePptx", created: ["s-9"] }],
    saved: true,
    outline: "Page 1\n  (filled)",
  });
  const renderPage = vi.spyOn(bridge, "renderPage").mockResolvedValue(Buffer.from("fake-png").toString("base64"));
  const plugin = officePlugin(bridge, null, options?.reviewer);
  const tools = new Map(plugin.tools.map((tool) => [tool.name, tool]));
  return { generate, readDeck, editDeck, fillPage, renderPage, plugin, tools };
}

const context: DocumentExecutionContext = { agentSessionId: "session-1", runId: "run-1", roomId: "room-1" };

describe("office 工具：PPT / Excel 扩展", () => {
  it("插件暴露 Room 六件套 + EverOffice 直生/编辑工具面", () => {
    const { tools } = createHarness();
    const names = [...tools.keys()];
    // Room 两段式 4 件套照旧在场（slides-builder 子代理独占）。
    for (const name of [
      "context_room_office_create",
      "context_room_sheets_create",
      "context_room_slides_create",
      "context_room_slides_set_page",
      "context_room_slides_read",
      "context_room_slides_edit",
    ]) {
      expect(names).toContain(name);
    }
    // EverOffice 移植面：脚本直生 PPT + 主 Agent 读改工具 + 界面打开。
    for (const name of ["office_create", "slides_create", "slides_read", "slides_edit", "sheets_create", "file_open"]) {
      expect(names).toContain(name);
    }
  });

  it("slides_create 说明：配图来源指向 file_search 的 materialRef，不指向主 Agent 调不到的 workspace_files_*", () => {
    const { tools } = createHarness();
    const description = tools.get("slides_create")!.description;
    expect(description).toContain("file_search");
    expect(description).toContain("materialRef");
    expect(description).not.toMatch(/workspace_files_|workspace_images_/);
  });

  it("slides create：只落 1 页首页骨架（含演示标题与首页标题）、outline 原样回传作页序蓝图、format=pptx、幂等键前缀 agent-slides、nextAction=fill_pages", async () => {
    const { tools, generate } = createHarness();
    const result = await tools.get("context_room_slides_create")!.execute(
      { title: "季度汇报", outline: ["封面", "营收", "展望"] },
      context,
    );
    expect(generate).toHaveBeenCalledTimes(1);
    const input = generate.mock.calls[0]![0];
    expect(input.format).toBe("pptx");
    expect(input.pages).toHaveLength(1);
    expect(input.pages![0]).toContain("季度汇报");
    expect(input.pages![0]).toContain("封面");
    expect(input.pages![0]).toContain("第 1 / 3 页");
    input.pages!.forEach((page) => {
      const parsed = JSON.parse(page) as { elements: unknown[] };
      expect(parsed.elements.length).toBeGreaterThan(0);
    });
    expect(input.idempotencyKey!.startsWith("agent-slides:")).toBe(true);
    expect(result.structuredContent).toMatchObject({
      pages: 1,
      outline: ["封面", "营收", "展望"],
      nextAction: "fill_pages",
    });
    expect(result.structuredContent.hint).toContain("context_room_slides_set_page");
  });

  it("slides create：outline 非数组 / 空数组 / 非字符串项 → INVALID_REQUEST；fileName 扩展名校验", async () => {
    const { tools } = createHarness();
    const slides = tools.get("context_room_slides_create")!;
    await expect(slides.execute({ title: "t", outline: [] }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(slides.execute({ title: "t", outline: "nope" }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(slides.execute({ title: "t", outline: ["封面", 42] }, context)).rejects.toThrow("第 2 页");
    await expect(slides.execute({ title: "t", outline: ["封面"], fileName: "a.docx" }, context)).rejects.toThrow(".pptx 结尾");
  });

  it("slides set_page：spec 对象 stringify 下发、slideIndex 透传、成功 → nextAction=fill_next_page", async () => {
    const { tools, fillPage } = createHarness();
    const spec = { background: "#FFFFFF", elements: [{ type: "text", x: 80, y: 80, w: 400, h: 80, paragraphs: [{ runs: [{ text: "标题", sizePt: 44, bold: true }] }] }] };
    const result = await tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 2, spec },
      context,
    );
    expect(fillPage).toHaveBeenCalledWith({ fileId: "fe-1", slideIndex: 2, specJson: JSON.stringify(spec) });
    expect(result.structuredContent).toMatchObject({
      fileId: "fe-1",
      slideIndex: 2,
      applied: true,
      saved: true,
      records: [{ op: "insertSlidePptx", created: ["s-9"] }],
      nextAction: "fill_next_page",
    });
  });

  it("slides set_page：非法入参 → INVALID_REQUEST（slideIndex / spec）", async () => {
    const { tools, fillPage } = createHarness();
    const setPage = tools.get("context_room_slides_set_page")!;
    await expect(setPage.execute({ fileId: "fe-1", slideIndex: -1, spec: { elements: [] } }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(setPage.execute({ fileId: "fe-1", slideIndex: 1.5, spec: { elements: [] } }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(setPage.execute({ fileId: "fe-1", slideIndex: 0 }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(setPage.execute({ fileId: "fe-1", slideIndex: 0, spec: [{ elements: [] }] }, context)).rejects.toThrow("INVALID_REQUEST");
    expect(fillPage).not.toHaveBeenCalled();
  });

  it("slides set_page：未生效（applied:false）→ failures/warnings 透传 + fix_spec_and_retry；ok:false → OFFICE_EDIT_FAILED", async () => {
    const { tools, fillPage } = createHarness();
    fillPage.mockResolvedValueOnce({
      ok: true,
      applied: false,
      failures: [{ index: 0, error: "page 3: the elements array is missing or empty" }],
      saved: true,
    });
    const failed = await tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 2, spec: { elements: [] } },
      context,
    );
    expect(failed.structuredContent).toMatchObject({
      applied: false,
      failures: [{ index: 0, error: "page 3: the elements array is missing or empty" }],
      nextAction: "fix_spec_and_retry",
    });
    fillPage.mockResolvedValueOnce({ ok: true, applied: true, warnings: [{ page: 3, messages: ["图片 URL 拉取失败"] }] });
    const warned = await tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 2, spec: { elements: [{ type: "text", paragraphs: [{ runs: [{ text: "x" }] }] }] } },
      context,
    );
    expect(warned.structuredContent).toMatchObject({
      applied: true,
      warnings: [{ page: 3, messages: ["图片 URL 拉取失败"] }],
    });
    fillPage.mockResolvedValueOnce({ ok: false, error: "PPT 未在 Room 中打开" });
    await expect(
      tools.get("context_room_slides_set_page")!.execute(
        { fileId: "fe-1", slideIndex: 0, spec: { elements: [{ type: "text", paragraphs: [{ runs: [{ text: "x" }] }] }] } },
        context,
      ),
    ).rejects.toThrow("OFFICE_EDIT_FAILED: PPT 未在 Room 中打开");
  });

  it("sheets：rows 二维数组透传（数字/布尔保留）、format=xlsx、幂等键前缀 agent-sheets", async () => {
    const { tools, generate } = createHarness();
    await tools.get("context_room_sheets_create")!.execute(
      {
        title: "预算",
        sheets: [{ name: "Q3", rows: [["项目", "金额"], ["咖啡", 12.5], ["启用", true]] }],
      },
      context,
    );
    const input = generate.mock.calls[0]![0];
    expect(input.format).toBe("xlsx");
    expect(input.sheets).toEqual([{ name: "Q3", rows: [["项目", "金额"], ["咖啡", 12.5], ["启用", true]] }]);
    expect(input.idempotencyKey!.startsWith("agent-sheets:")).toBe(true);
  });

  it("sheets：缺 rows / 行非数组 / 空 rows → INVALID_REQUEST；fileName 扩展名校验", async () => {
    const { tools } = createHarness();
    const sheets = tools.get("context_room_sheets_create")!;
    await expect(sheets.execute({ title: "t", sheets: [] }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(sheets.execute({ title: "t", sheets: [{ name: "x" }] }, context)).rejects.toThrow("rows");
    await expect(sheets.execute({ title: "t", sheets: [{ rows: ["nope"] }] }, context)).rejects.toThrow("不是数组");
    await expect(sheets.execute({ title: "t", sheets: [{ rows: [["a"]] }], fileName: "a.docx" }, context)).rejects.toThrow(".xlsx 结尾");
  });

  it("word：原行为不变（缺省 docx + html 必填 + 幂等键前缀 agent-word）", async () => {
    const { tools, generate } = createHarness();
    await tools.get("context_room_office_create")!.execute({ title: "报告", html: "<p>正文</p>" }, context);
    const input = generate.mock.calls[0]![0];
    expect(input.format).toBeUndefined();
    expect(input.html).toBe("<p>正文</p>");
    expect(input.idempotencyKey!.startsWith("agent-word:")).toBe(true);
  });

  it("Room 六件套要求先选 Room；EverOffice 移植工具不要求", async () => {
    const { tools } = createHarness();
    const noRoom = { ...context, roomId: null };
    const args: Record<string, Record<string, unknown>> = {
      context_room_office_create: { title: "t", html: "<p>x</p>" },
      context_room_slides_create: { title: "t", outline: ["封面"] },
      context_room_slides_set_page: { fileId: "file-1", slideIndex: 0, spec: { elements: [] } },
      context_room_sheets_create: { title: "t", sheets: [{ rows: [["a"]] }] },
      context_room_slides_read: { fileId: "file-1" },
      context_room_slides_edit: { fileId: "file-1", ops: [{ op: "setNotes" }] },
    };
    for (const [name, input] of Object.entries(args)) {
      await expect(tools.get(name)!.execute(input, noRoom)).rejects.toThrow("ROOM_SELECTION_REQUIRED");
    }
  });
});

describe("office 工具：PPT 编辑（slides read / edit）", () => {
  it("slides_read：转发 fileId，返回 outline + opVocabulary + nextAction=edit", async () => {
    const { tools, readDeck } = createHarness();
    const result = await tools.get("context_room_slides_read")!.execute({ fileId: "file-9" }, context);
    expect(readDeck).toHaveBeenCalledWith("file-9");
    expect(result.structuredContent).toEqual({
      fileId: "file-9",
      outline: "Page 1\n  t1 | text | 季度回顾",
      opVocabulary: "setText: 修改文本…",
      nextAction: "edit",
    });
  });

  it("slides_read：省略 fileId → 'active'（当前打开的那个 PPT）", async () => {
    const { tools, readDeck } = createHarness();
    const result = await tools.get("context_room_slides_read")!.execute({}, context);
    expect(readDeck).toHaveBeenCalledWith("active");
    expect(result.structuredContent).toMatchObject({ fileId: "active", nextAction: "edit" });
  });

  it("slides_read：只读打开（editable:false）→ 透传标记 + nextAction=guide_reopen_editable", async () => {
    const { tools, readDeck } = createHarness();
    readDeck.mockResolvedValueOnce({ outline: "Page 1…", opVocabulary: "…", editable: false });
    const result = await tools.get("context_room_slides_read")!.execute({ fileId: "file-9" }, context);
    expect(result.structuredContent).toMatchObject({
      editable: false,
      nextAction: "guide_reopen_editable",
    });
  });

  it("slides_read：桌面端未返回大纲 → OFFICE_EDIT_FAILED", async () => {
    const { tools, readDeck } = createHarness();
    readDeck.mockResolvedValueOnce({ outline: "", opVocabulary: "" });
    await expect(
      tools.get("context_room_slides_read")!.execute({ fileId: "file-9" }, context),
    ).rejects.toThrow("OFFICE_EDIT_FAILED");
  });

  it("slides_edit：透传 ops/isolation/dryRun，返回事务结果与新 outline", async () => {
    const { tools, editDeck } = createHarness();
    const ops = [{ op: "setText", target: { id: "t1" }, text: "年度回顾" }];
    const result = await tools.get("context_room_slides_edit")!.execute(
      { fileId: "file-9", ops, isolation: "per_op", dryRun: false },
      context,
    );
    expect(editDeck).toHaveBeenCalledWith({ fileId: "file-9", ops, isolation: "per_op", dryRun: false });
    expect(result.structuredContent).toMatchObject({
      fileId: "file-9",
      applied: true,
      saved: true,
      records: [{ op: "setText", created: ["t1"] }],
      outline: "Page 1\n  t1 | text | 年度回顾",
      nextAction: "report_result",
    });
  });

  it("slides_edit：不带 isolation/dryRun 时不下发这两个字段", async () => {
    const { tools, editDeck } = createHarness();
    const ops = [{ op: "deleteSlide", target: { slide: 1 } }];
    await tools.get("context_room_slides_edit")!.execute({ fileId: "file-9", ops }, context);
    expect(editDeck).toHaveBeenCalledWith({ fileId: "file-9", ops });
  });

  it("slides_edit：未生效 → failures 透传 + nextAction=fix_ops_and_retry", async () => {
    const { tools, editDeck } = createHarness();
    editDeck.mockResolvedValueOnce({
      ok: true,
      applied: false,
      failures: [{ index: 0, error: "未知元素 id: tX（用法：…）" }],
      saved: true,
    });
    const result = await tools.get("context_room_slides_edit")!.execute(
      { fileId: "file-9", ops: [{ op: "setText" }] },
      context,
    );
    expect(result.structuredContent).toMatchObject({
      applied: false,
      failures: [{ index: 0, error: "未知元素 id: tX（用法：…）" }],
      nextAction: "fix_ops_and_retry",
    });
  });

  it("slides_edit：宿主级失败（ok:false）→ OFFICE_EDIT_FAILED", async () => {
    const { tools, editDeck } = createHarness();
    editDeck.mockResolvedValueOnce({ ok: false, error: "PPT 未在 Room 中打开" });
    await expect(
      tools.get("context_room_slides_edit")!.execute({ fileId: "file-9", ops: [{ op: "setNotes" }] }, context),
    ).rejects.toThrow("OFFICE_EDIT_FAILED: PPT 未在 Room 中打开");
  });

  it("slides_edit：ops 非数组 / 空数组 → INVALID_REQUEST", async () => {
    const { tools, editDeck } = createHarness();
    const edit = tools.get("context_room_slides_edit")!;
    await expect(edit.execute({ fileId: "file-9" }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(edit.execute({ fileId: "file-9", ops: [] }, context)).rejects.toThrow("INVALID_REQUEST");
    await expect(edit.execute({ fileId: "file-9", ops: "nope" }, context)).rejects.toThrow("INVALID_REQUEST");
    expect(editDeck).not.toHaveBeenCalled();
  });

  it("slides_edit：未识别的 isolation 不下发，atomic/per_op 原样透传", async () => {
    const { tools, editDeck } = createHarness();
    const ops = [{ op: "setNotes", target: { slide: 0 }, text: "x" }];
    await tools.get("context_room_slides_edit")!.execute(
      { fileId: "file-9", ops, isolation: "loose" },
      context,
    );
    expect(editDeck).toHaveBeenCalledWith({ fileId: "file-9", ops });
    await tools.get("context_room_slides_edit")!.execute(
      { fileId: "file-9", ops, isolation: "atomic" },
      context,
    );
    expect(editDeck).toHaveBeenLastCalledWith({ fileId: "file-9", ops, isolation: "atomic" });
  });
});

describe("office 工具：set_page 视觉复检接线", () => {
  const failVlm: VlmPromptAnalyzer = {
    model: "fake-vlm",
    async analyze() {
      return {
        pass: false,
        issues: [{ item: "text_overlap", where: "标题与第一张卡片之间", severity: "major" }],
      };
    },
  };
  const passVlm: VlmPromptAnalyzer = {
    model: "fake-vlm",
    async analyze() {
      return { pass: true };
    },
  };
  const spec = {
    background: "#FFFFFF",
    elements: [
      { type: "text", x: 80, y: 80, w: 400, h: 80, paragraphs: [{ runs: [{ text: "目录", sizePt: 44, bold: true }] }] },
      { type: "text", x: 80, y: 200, w: 400, h: 60, paragraphs: [{ runs: [{ text: "市场 · 产品 · 渠道 · 财务", sizePt: 18 }] }] },
    ],
  };

  it("复检通过：visualReview.status=pass、nextAction=fill_next_page、renderPage 被调用", async () => {
    const { tools, renderPage } = createHarness({ reviewer: new SlidesVisualReviewer({ vlm: passVlm }) });
    const result = await tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 0, spec },
      context,
    );
    expect(renderPage).toHaveBeenCalledWith({ fileId: "fe-1", slideIndex: 0 });
    expect(result.structuredContent).toMatchObject({
      visualReview: { status: "pass" },
      nextAction: "fill_next_page",
    });
  });

  it("复检不通过：issues 中文映射进返回、nextAction=revise_page_and_retry；同页第二次 → retriesExhausted → fill_next_page", async () => {
    const { tools } = createHarness({ reviewer: new SlidesVisualReviewer({ vlm: failVlm }) });
    const first = await tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 0, spec },
      context,
    );
    expect(first.structuredContent).toMatchObject({
      visualReview: {
        status: "fail",
        retriesExhausted: false,
        issues: [{ 问题: "文字互相重叠", 位置: "标题与第一张卡片之间" }],
      },
      nextAction: "revise_page_and_retry",
    });
    const second = await tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 0, spec },
      context,
    );
    expect(second.structuredContent).toMatchObject({
      visualReview: { status: "fail", retriesExhausted: true },
      nextAction: "fill_next_page",
    });
  });

  it("未注入 reviewer：无 visualReview 字段、renderPage 不被调用；注入 reviewer 时 spec 形态同样复检", async () => {
    const noReviewer = createHarness();
    const plain = await noReviewer.tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 0, spec },
      context,
    );
    expect(plain.structuredContent.visualReview).toBeUndefined();
    expect(noReviewer.renderPage).not.toHaveBeenCalled();

    const withReviewer = createHarness({ reviewer: new SlidesVisualReviewer({ vlm: passVlm }) });
    await withReviewer.tools.get("context_room_slides_set_page")!.execute(
      { fileId: "fe-1", slideIndex: 0, spec },
      context,
    );
    expect(withReviewer.renderPage).toHaveBeenCalledWith({ fileId: "fe-1", slideIndex: 0 });
  });
});
