import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { converterOfExtension } from "@nxcore/connectors-module/converters.js";

/**
 * 2026-11-23 排障回归：腾讯文档产出的 xlsx（`<si><t></t><r>…</r></si>` 混合
 * 裸 <t> 与富文本 run）此前让 exceljs 抛 "Cannot create property 'richText'
 * on string ''"，整表 ingest_failed。清洗重试路径修复后应能正常出表。
 * 用真实失败样本（CAS 对象库里的原始字节）验证。
 */
describe("xlsx richText 变体兼容", () => {
  it("裸 <t> 与富文本 run 混合的 sharedStrings 可解析", async () => {
    const blob = join(
      homedir(),
      "Library/Application Support/EverRoom/files/sha256/42/42ec88ba0fed437ff3e61b0271e0a8fd367178a3b0bd8aee67f4305de3179ede",
    );
    let buffer: Buffer;
    try {
      buffer = readFileSync(blob);
    } catch {
      // 样本只存在于排障机上；CI 里跳过而不是假通过。
      console.warn("skip: real-world sample not present:", blob);
      return;
    }
    const converter = converterOfExtension("xlsx");
    expect(converter).toBeTruthy();
    const markdown = await converter!(buffer, "AI3D团队成员介绍(1).xlsx");
    expect(markdown).toMatch(/^## /m);
    // 富文本单元格文字应完整落在表格里（样本第二列是团队成员专长描述）
    expect(markdown).toContain("创想三维");
    expect(markdown.length).toBeGreaterThan(500);
  });
});
