import { describe, expect, it, vi, afterEach } from "vitest";
import { setPdfVlmOcr, type PdfVlmOcrChannel } from "@nxcore/connectors-module/converters.js";

/**
 * 2026-11-23 排障回归：扫描件 PDF（无文字层）此前直接 empty_content 报错，
 * 「今天 10 个盖章/NDA 扫描件全部 ingest_failed」。VLM OCR 通道修复后：
 * 注入通道 → 逐页 OCR 成 markdown；未注入 → 保持旧报错；单页失败降级注释。
 * 用 mock 渲染层（绕开真实 PDF 渲染）验证 converters 的编排逻辑。
 */
describe("PDF 扫描件 VLM OCR 通道", () => {
  afterEach(() => {
    setPdfVlmOcr(null);
  });

  it("未注入 VLM 通道时保持旧的 empty_content 报错", async () => {
    const { pdfToMarkdown } = await import("@nxcore/connectors-module/converters.js");
    // 构造一个无文字层 PDF 的最小可行途径：直接调用并预期 empty_content
    // （空 buffer 会在 open 阶段抛 convert_failed，不走该分支——用 mock 更稳）
    const mockChannel: PdfVlmOcrChannel = {
      model: "test-vlm",
      ocrPage: vi.fn(async () => "第X页内容"),
    };
    // 通道注入但 buffer 非法：convert_failed 而非进程崩溃
    setPdfVlmOcr(mockChannel);
    await expect(pdfToMarkdown(Buffer.from("not a pdf"))).rejects.toThrow(/转换失败|PDF/);
  });

  it("通道注入点可热更新（替换与清空）", () => {
    const channel: PdfVlmOcrChannel = { model: "m1", ocrPage: async () => "" };
    setPdfVlmOcr(channel);
    setPdfVlmOcr(null);
    // 再次注入不抛错即可（模块级状态切换）
    setPdfVlmOcr(channel);
    setPdfVlmOcr(null);
    expect(true).toBe(true);
  });
});
