import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { sql } from "drizzle-orm";
import { extractTextItems } from "unpdf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { destroyPdfDocument, openPdfDocument } from "../src/modules/document-understanding/pdf.js";
import { findChineseFont, stampWatermark, WATERMARK_TEXT_MAX, watermarkPdf, watermarkTextOf } from "../src/modules/fa-data/watermark.js";
import { watermarkRoutes } from "../src/modules/fa-data/watermark-routes.js";
import { claimDataFor, setActiveAccount } from "../src/modules/fa-data/ownership.js";
import { codeOf, createFaDataDb, createProject, fieldOf, type FaDataDb } from "./fa-data-testkit.js";

/**
 * 给项目文件打水印。版式用 pdf-lib 自带的标准字体测，哪台机器都跑得动；
 * 中文水印要系统里有中文字体、网关里有解析字体的库，两样都有才跑。
 */

/** 一份几页的样张，每页一行正文，方便核对原件还在。 */
async function samplePdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n += 1) {
    doc.addPage([595, 842]).drawText(`Hello page ${String(n)}`, { x: 60, y: 780, size: 18, font });
  }
  return doc.save();
}

/** 每一页抽出来的文字。各段直接接起来，不加分隔。抽文字会把传进去的字节拿走，所以先拷一份。 */
async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdf = await openPdfDocument(new Uint8Array(bytes));
  try {
    return (await extractTextItems(pdf)).items.map((items) => items.map((item) => item.str).join(""));
  } finally {
    await destroyPdfDocument(pdf);
  }
}

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;

function attempt(step: () => unknown): unknown {
  try {
    return step();
  } catch (caught) {
    return caught;
  }
}

const helvetica = async (doc: PDFDocument) => doc.embedFont(StandardFonts.Helvetica);
const chineseReady = findChineseFont() !== null;

describe("FA 内容区：给 PDF 打水印", () => {
  it("版式：每一页都铺上一层转了 45 度的灰字，页数不变，原件的内容不动", async () => {
    const output = await stampWatermark(await samplePdf(2), "SAMPLE WATERMARK", helvetica);
    const texts = await pageTexts(output);

    expect(texts).toHaveLength(2);
    for (const [index, text] of texts.entries()) {
      expect(occurrences(text, "SAMPLE WATERMARK"), `第 ${String(index + 1)} 页`).toBeGreaterThanOrEqual(4);
      expect(text).toContain(`Hello page ${String(index + 1)}`);
    }
    // 字是半透明的灰字：每一页都挂了一份透明度状态。
    const doc = await PDFDocument.load(output);
    for (const page of doc.getPages()) {
      expect(page.node.normalizedEntries().ExtGState.keys()).not.toHaveLength(0);
    }
  });

  it("横着的页也铺满，按每一页自己的宽高算", async () => {
    const doc = await PDFDocument.load(await samplePdf(1));
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([842, 595]).drawText("Landscape", { x: 40, y: 300, size: 18, font });
    const output = await stampWatermark(await doc.save(), "SAMPLE WATERMARK", helvetica);

    const texts = await pageTexts(output);
    expect(texts).toHaveLength(2);
    for (const text of texts) expect(occurrences(text, "SAMPLE WATERMARK")).toBeGreaterThanOrEqual(4);
    expect(texts[1]).toContain("Landscape");
  });

  it("水印文字：不是文字、只有空白、太长都拦下；中间的空白并成一个空格", () => {
    expect(watermarkTextOf("  仅供\n\t参考  ")).toBe("仅供 参考");
    expect(watermarkTextOf("字".repeat(WATERMARK_TEXT_MAX))).toHaveLength(WATERMARK_TEXT_MAX);
    expect(fieldOf(attempt(() => watermarkTextOf("   ")))).toBe("watermark_text");
    expect(fieldOf(attempt(() => watermarkTextOf(42)))).toBe("watermark_text");
    expect(codeOf(attempt(() => watermarkTextOf("字".repeat(WATERMARK_TEXT_MAX + 1))))).toBe("invalid_value");
  });

  it("原件不是能打开的 PDF 时拦下", async () => {
    const error = await stampWatermark(new TextEncoder().encode("not a pdf"), "SAMPLE WATERMARK", helvetica).catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("invalid_value");
    expect(fieldOf(error)).toBe("document_id");
  });
});

describe.runIf(chineseReady)("这台电脑上有中文字体时", () => {
  it("中文水印：每个字都嵌进去了，抽得出原文；文件只大几十 KB", async () => {
    const input = await samplePdf(1);
    const text = "仅供某机构参考 2026";
    const output = await watermarkPdf(input, text);
    const [page] = await pageTexts(output);

    expect(occurrences(page!, "仅供某机构参考")).toBeGreaterThanOrEqual(4);
    for (const char of text) expect(page, char).toContain(char);
    expect(output.byteLength - input.byteLength).toBeLessThan(150_000);
  });

  it("字体没有的字明说，不悄悄换成空格子", async () => {
    // 这个码位没有分给任何字，哪一套字体都不会有。
    const error = await watermarkPdf(await samplePdf(1), "测试͸").catch((caught: unknown) => caught);
    expect(codeOf(error)).toBe("invalid_value");
    expect(fieldOf(error)).toBe("watermark_text");
    expect((error as Error).message).toContain("没有的字");
  });
});

describe("FA 内容区接口：给项目文件打水印", () => {
  let test: FaDataDb;
  const build = () => Fastify().withTypeProvider<TypeBoxTypeProvider>();
  let app: ReturnType<typeof build>;
  let documentId: string;
  const reads: string[] = [];
  let fileBroken = false;
  let fileIsPdf = true;

  beforeAll(async () => {
    test = createFaDataDb();
    // 本机数据归属：先登录再显式认领（有数据、没归属的库现在默认锁着）。
    setActiveAccount(test.db, "user-test");
    claimDataFor(test.db, "user-test");
    const deal = createProject(test, "proj-wm", "打水印");
    documentId = String(test.service.create("deal_documents", { deal_id: String(deal.id), doc_type: "teaser", file_name: "星析科技 Teaser.pdf", file_url: "file-1" }).id);
    const pdf = Buffer.from(await samplePdf(2));
    app = build();
    await app.register(watermarkRoutes(test.db, {
      readFile: async (fileId) => {
        reads.push(fileId);
        if (fileBroken) throw new Error("ENOENT");
        return fileIsPdf ? pdf : Buffer.from("not a pdf");
      },
    }));
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    test.cleanup();
  });

  /** 给一份文件打一次水印。 */
  const stamp = async (id: string, body: unknown) => {
    const response = await app.inject({ method: "POST", url: `/v1/fa/documents/${id}/watermark`, payload: body as object });
    return response;
  };

  it("文件不在 404", async () => {
    const response = await stamp("00000000-0000-4000-8000-000000000000", { watermark_text: "仅供参考" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "record_not_found" });
  });

  it("水印文字为空、没给、不是文字，都是 422，也不去读文件", async () => {
    for (const body of [{ watermark_text: "   " }, {}, { watermark_text: 42 }]) {
      const response = await stamp(documentId, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(422);
      expect(response.json(), JSON.stringify(body)).toMatchObject({ error: "invalid_value", field: "watermark_text" });
    }
    expect(reads).toHaveLength(0);
  });

  it("按文件库的条目编号读原文件，返回打好了水印的 PDF；没有中文字体的机器上如实回 422", async () => {
    const response = await stamp(documentId, { watermark_text: "  仅供 某机构参考  " });
    expect(reads).toEqual(["file-1"]);
    if (!chineseReady) {
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: "not_ready", field: null });
      return;
    }
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.headers["content-disposition"]).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("星析科技 Teaser-已打水印.pdf")}`);
    const texts = await pageTexts(new Uint8Array(response.rawPayload));
    expect(texts).toHaveLength(2);
    for (const text of texts) expect(occurrences(text, "仅供 某机构参考")).toBeGreaterThanOrEqual(4);
  });

  it("原文件读不出来时报“不存在”，不崩，下一次照常", async () => {
    fileBroken = true;
    const response = await stamp(documentId, { watermark_text: "仅供参考" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "record_not_found", field: "document_id" });

    fileBroken = false;
    const again = await stamp(documentId, { watermark_text: "仅供参考" });
    expect([200, 422]).toContain(again.statusCode);
  });

  it("原文件不是 PDF 时拦下", async () => {
    fileIsPdf = false;
    const response = await stamp(documentId, { watermark_text: "仅供参考" });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: "invalid_value", field: "document_id" });
    fileIsPdf = true;
  });

  it("文件所在的项目不是成员、也不是创建人，改不了", async () => {
    const deal = createProject(test, "proj-private-pdf", "别人的文件");
    const id = String(deal.id);
    const other = test.service.create("deal_documents", { deal_id: id, doc_type: "bp", file_name: "b.pdf", file_url: "file-2" });
    test.service.update("deals", id, { team_members: [] });
    test.db.run(sql`update fa_projects set deal_owner = '11111111-1111-4111-8111-111111111111', created_by = '11111111-1111-4111-8111-111111111111', updated_by = '11111111-1111-4111-8111-111111111111' where id = ${id}`);

    const response = await stamp(String(other.id), { watermark_text: "仅供参考" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "forbidden", message: "权限不足", field: null });
  });
});
