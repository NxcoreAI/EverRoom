import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChineseFont } from "../src/modules/fa-data/watermark.js";
import { createProject } from "./fa-data-testkit.js";
import { createMcpDb, GENERAL, HTTP, projectCaller, type FakeFiles, type McpDb } from "./fa-data-mcp-testkit.js";

/**
 * FA 数据 MCP 的文件类工具：登记项目文件、分发、导出对接清单、看备份和导入备份。
 * 文件库用假的（只记下收到的请求）。打水印要系统里有中文字体，没有的那一项不跑。
 */

/** 一份只有一页的样张。 */
async function samplePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

const chineseReady = findChineseFont() !== null;

let test: McpDb;
let scratch: string;

beforeAll(async () => {
  const pdf = await samplePdf();
  const files: FakeFiles = {
    readFile: async () => pdf,
    importPdf: async (input) => {
      test.imported.push(input);
      return { fileId: `file-${String(test.imported.length)}` };
    },
  };
  test = createMcpDb({ files });
  scratch = mkdtempSync(join(tmpdir(), "fa-data-mcp-files-"));
});

afterAll(() => {
  test.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

type Result = Awaited<ReturnType<McpDb["call"]>>;
const idOf = (result: Result): string => (result.data as { id: string }).id;
const tracklogWith = async (dealId: string, name: string): Promise<string> => {
  const firmId = idOf(await test.call("fa_create", { resource: "investment_firms", fields: { org_name: name } }));
  return idOf(await test.call("fa_create", { resource: "deal_tracklog", fields: { deal_id: dealId, firm_id: firmId } }));
};

describe("FA 数据 MCP：登记项目文件", () => {
  it("给一份 PDF 的路径：存进文件库，登记成项目文件。种类按文件名认", async () => {
    const deal = createProject(test, "room-doc", "文件的项目");
    const path = join(scratch, "星析科技 BP.pdf");
    writeFileSync(path, "%PDF-1.4 样张");
    const added = await test.call("fa_document_add", { deal_id: deal.id, path }, projectCaller("room-doc"));
    expect(added.status).toBe("ok");
    const row = test.service.get("deal_documents", idOf(added));
    expect(row).toMatchObject({ deal_id: deal.id, doc_type: "bp", file_name: "星析科技 BP.pdf", file_url: "file-1" });
    expect(test.imported).toEqual([{ path, roomId: "room-doc" }]);

    const other = join(scratch, "会议纪要.pdf");
    writeFileSync(other, "%PDF-1.4 样张");
    const guessed = await test.call("fa_document_add", { deal_id: deal.id, path: other }, HTTP);
    expect((guessed.data as { doc_type: string }).doc_type).toBe("other");
  });

  it("不是 PDF、找不到的文件不登记。总助手里不登记项目文件", async () => {
    const deal = createProject(test, "room-doc-bad", "文件不对的项目");
    const word = join(scratch, "合同.docx");
    writeFileSync(word, "不是 PDF");
    const notPdf = await test.call("fa_document_add", { deal_id: deal.id, path: word });
    expect(notPdf.status).toBe("invalid_input");
    expect(notPdf.field).toBe("path");
    const missing = await test.call("fa_document_add", { deal_id: deal.id, path: join(scratch, "不存在.pdf") });
    expect(missing.status).toBe("invalid_input");
    expect(missing.message).toContain("找不到");
    const inGeneral = await test.call("fa_document_add", { deal_id: deal.id, path: word }, GENERAL);
    expect(inGeneral.status).toBe("scope_blocked");
    expect(test.service.list("deal_documents", { deal_id: String(deal.id) }).total).toBe(0);
    // 前一项登记过两份，这里没有再多。
    expect(test.imported).toHaveLength(2);
  });
});

describe("FA 数据 MCP：分发文件", () => {
  it.skipIf(!chineseReady)("给一份 BP 和几家机构：每家存一份带水印的文件，记分发记录，对接记录上打勾", async () => {
    const deal = createProject(test, "room-dist", "分发的项目");
    const doc = await test.call("fa_create", {
      resource: "deal_documents", fields: { deal_id: deal.id, doc_type: "bp", file_name: "星析科技 BP.pdf", file_url: "file-bp" },
    });
    const first = await tracklogWith(String(deal.id), "分发的机构甲");
    const second = await tracklogWith(String(deal.id), "分发的机构乙");

    const done = await test.call("fa_distribute", { document_id: idOf(doc), tracklog_ids: [first, second, first] });
    expect(done.status).toBe("ok");
    const data = done.data as { files: Array<{ firm: string; path: string }>; logged: number };
    expect(data.files.map((file) => file.firm)).toEqual(["分发的机构甲", "分发的机构乙"]);
    expect(data.logged).toBe(2);
    for (const file of data.files) expect(existsSync(file.path), file.path).toBe(true);
    expect(data.files[0]!.path).toContain("分发的项目");
    expect(data.files[0]!.path.endsWith("星析科技 BP-分发的机构甲.pdf")).toBe(true);

    expect(test.service.list("watermark_logs", { document_id: idOf(doc) }).items.map((row) => [row.recipient_type, row.firm_id, row.watermark_text]))
      .toHaveLength(2);
    const ticked = test.service.get("deal_tracklog", first);
    expect(ticked).toMatchObject({ bp_sent: true, follow_status: "已推荐" });

    // 同一份文件再发一次：文件名后面加序号，不覆盖前一份。
    const again = await test.call("fa_distribute", { document_id: idOf(doc), tracklog_ids: [first] });
    expect(again.status).toBe("ok");
    expect(((again.data as { files: Array<{ path: string }> }).files[0]!.path).endsWith("星析科技 BP-分发的机构甲 (2).pdf")).toBe(true);
  });

  it("只能分发 Teaser 或 BP。不能发给别的项目的机构。总助手里不分发", async () => {
    const deal = createProject(test, "room-dist-bad", "分发不对的项目");
    const other = createProject(test, "room-dist-other", "另一个项目");
    const deck = await test.call("fa_create", {
      resource: "deal_documents", fields: { deal_id: deal.id, doc_type: "pitch_deck", file_name: "路演材料.pdf", file_url: "file-deck" },
    });
    const own = await tracklogWith(String(deal.id), "自己的机构");
    const foreign = await tracklogWith(String(other.id), "别人的机构");
    const logsBefore = test.service.list("watermark_logs", { pageSize: 2000 }).total;

    const wrongKind = await test.call("fa_distribute", { document_id: idOf(deck), tracklog_ids: [own] });
    expect(wrongKind.status).toBe("invalid_input");
    expect(wrongKind.message).toContain("Teaser 或 BP");

    const bp = await test.call("fa_create", {
      resource: "deal_documents", fields: { deal_id: deal.id, doc_type: "bp", file_name: "BP.pdf", file_url: "file-bp-2" },
    });
    const cross = await test.call("fa_distribute", { document_id: idOf(bp), tracklog_ids: [foreign] });
    expect(cross.status).toBe("invalid_input");
    expect(cross.data).toEqual({ tracklog_id: foreign });
    const inGeneral = await test.call("fa_distribute", { document_id: idOf(bp), tracklog_ids: [own] }, GENERAL);
    expect(inGeneral.status).toBe("scope_blocked");
    expect(test.service.list("watermark_logs", { pageSize: 2000 }).total).toBe(logsBefore);
  });
});

describe("FA 数据 MCP：导出对接清单", () => {
  it("导成一份 Excel，放在应用数据目录下。可以只导一种跟进状态的", async () => {
    const deal = createProject(test, "room-export", "导出的项目");
    await tracklogWith(String(deal.id), "导出的机构甲");
    const second = await tracklogWith(String(deal.id), "导出的机构乙");
    await test.call("fa_update", { resource: "deal_tracklog", id: second, fields: { follow_status: "Pass" } });

    const exported = await test.call("fa_export_tracklog", {}, projectCaller("room-export"));
    expect(exported.status).toBe("ok");
    const data = exported.data as { path: string; rows: number };
    expect(data.rows).toBe(2);
    expect(existsSync(data.path)).toBe(true);
    expect(data.path).toContain(join("导出的项目", "对接清单-"));

    const only = await test.call("fa_export_tracklog", { deal_id: deal.id, follow_status: "Pass" });
    expect((only.data as { rows: number }).rows).toBe(1);
    expect((only.data as { path: string }).path).toContain("-Pass.xlsx");
  });

  it("没有对接记录时不导。项目对话里只导当前项目", async () => {
    const deal = createProject(test, "room-export-empty", "没有对接的项目");
    const empty = await test.call("fa_export_tracklog", { deal_id: deal.id });
    expect(empty.status).toBe("empty");
    const cross = await test.call("fa_export_tracklog", { deal_id: deal.id }, projectCaller("room-export"));
    expect(cross.status).toBe("scope_blocked");
  });
});

describe("FA 数据 MCP：备份导入", () => {
  const path = "/Users/someone/backup.sql";

  it("先看后导。没看过、看的是另一份、换了一个对话，都不能导", async () => {
    const notSeen = await test.call("fa_import_run", { path }, GENERAL);
    expect(notSeen.status).toBe("preview_required");
    expect(notSeen.hint).toContain("fa_import_preview");
    expect(test.backups.runs).toEqual([]);

    const preview = await test.call("fa_import_preview", { path }, GENERAL);
    expect(preview.status).toBe("ok");
    expect((preview.data as { tables: unknown[] }).tables).toHaveLength(1);

    const otherPath = await test.call("fa_import_run", { path: "/Users/someone/other.sql" }, GENERAL);
    expect(otherPath.status).toBe("preview_required");
    const otherChat = await test.call("fa_import_run", { path }, HTTP);
    expect(otherChat.status).toBe("preview_required");
    expect(test.backups.runs).toEqual([]);

    const run = await test.call("fa_import_run", { path }, GENERAL);
    expect(run.status).toBe("ok");
    expect(test.backups.runs).toEqual([path]);
    // 导过一次就算看过了的那份用掉了：再导要先再看。
    expect((await test.call("fa_import_run", { path }, GENERAL)).status).toBe("preview_required");
  });

  it("备份导入在总助手里做", async () => {
    expect((await test.call("fa_import_preview", { path }, projectCaller("room-x"))).status).toBe("scope_blocked");
  });
});
