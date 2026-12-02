import { describe, expect, it } from "vitest";
import { stripInlineImagesForMemory, truncateUtf8 } from "../src/modules/ingest/normalizers.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createRequire } from "node:module";

/**
 * 2026-11-23 排障回归：Plaud 录音纪要 docx 内嵌 ~2MB 波形 PNG，mammoth
 * 直译成 data:image base64 内联图，记忆导入载荷逼近 MEMORY_MAX_BYTES，
 * MemoryCore 处理时崩溃断连（4 个 *-Summary.docx ingest.memory.failed，
 * 同批 *-transcript.docx 纯文本全部成功）。剥离后文字零损失、体积骤降。
 */
describe("记忆链路载荷瘦身 stripInlineImagesForMemory", () => {
  const MARKER = "<!-- 截断：原文超 2MB 消费端上限，全文见文件中心 -->";
  const LIMIT = 2 * 1024 * 1024;

  it("无内联图时原样返回", () => {
    const md = "# 标题\n\n纯文本段落，没有图片。";
    expect(stripInlineImagesForMemory(md)).toBe(md);
  });

  it("带 alt 的内联图被替换为字节量占位，正文文字保留", () => {
    const base64 = "A".repeat(100);
    const md = `# 纪要\n\n![plaud_normal](data:image/png;base64,${base64})\n\n## 总结\n\n这里是正文。`;
    const out = stripInlineImagesForMemory(md);
    expect(out).not.toContain("data:image");
    expect(out).toContain("![plaud_normal][内联图已省略：100 字符 base64]");
    expect(out).toContain("## 总结");
    expect(out).toContain("这里是正文。");
  });

  it("裸引用形态（无 alt 前缀）同样剥离", () => {
    const base64 = "B".repeat(50);
    const md = `段落一\n\n(data:image/jpeg;base64,${base64})\n\n段落二`;
    const out = stripInlineImagesForMemory(md);
    expect(out).not.toContain("data:image");
    expect(out).toContain("段落一");
    expect(out).toContain("段落二");
  });

  it("2MB 内联图经剥离+截断后落在上限内且文字完整", () => {
    // 模拟真实 Summary 纪要：~2.6M base64 字符（约 1.9MB 二进制）
    const huge = "Q".repeat(2_600_000);
    const md = `# 高能数造 董事长-Summary\n\n![plaud_normal](data:image/png;base64,${huge})\n\n## 正文\n\n${"会议内容段落。".repeat(200)}`;
    const out = truncateUtf8(stripInlineImagesForMemory(md), LIMIT, MARKER);
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(LIMIT);
    expect(out).not.toContain("data:image/png;base64,QQQQ");
    expect(out).toContain("会议内容段落。");
    expect(out).toContain("高能数造");
  });

  it("真实失败样本：剥离后记忆载荷从 ~2MB 降到 KB 级", () => {
    // 真实 Summary 纪要的 parsed_contents（排障机 CAS 里的原始 docx 已由
    // 归一化产物复现）。此处直接从 gateway.sqlite 读 parsed_contents.markdown。
    const dbPath = join(homedir(), "Library/Application Support/EverRoom/database/gateway.sqlite");
    let markdown: string | null = null;
    try {
      const require = createRequire(import.meta.url);
      const Database = require("node:sqlite").DatabaseSync;
      const db = new Database(dbPath, { readOnly: true });
      const row = db.prepare(
        "SELECT pc.markdown AS md FROM parsed_contents pc JOIN file_versions fv ON fv.parsed_id = pc.id WHERE fv.file_entry_id = ?",
      ).get("file-f2eb511c-600f-45e8-bceb-53eb46ae3f91") as { md: string } | undefined;
      db.close();
      markdown = row?.md ?? null;
    } catch {
      // 排障机外（CI）跳过真实样本
    }
    if (!markdown) return;
    const before = Buffer.byteLength(markdown, "utf8");
    const stripped = stripInlineImagesForMemory(markdown);
    const after = Buffer.byteLength(stripped, "utf8");
    expect(before).toBeGreaterThan(1_500_000); // 真实样本 ~2MB
    expect(after).toBeLessThan(before / 10); // 剥离后 KB 级
    expect(stripped).toContain("高能数造"); // 文字内容仍在
    expect(stripped).toContain("内联图已省略"); // 占位可见
  });
});
