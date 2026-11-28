import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createDatabase, type DatabaseClient } from "../src/infrastructure/database/client.js";
import { LocalOcr } from "../src/infrastructure/local-ocr.js";
import { FilesService } from "../src/modules/files/service.js";
import { IMAGE_DESCRIPTION_PENDING, type ImageDescribeOutcome, type ImageDescriber } from "../src/modules/files/image-describe.js";
import { withLocalOcrDescriber } from "../src/modules/files/image-ocr-describer.js";
import { FILE_FORMAT_CAPABILITIES } from "../src/modules/files/format-registry.js";
import { DocumentUnderstandingService } from "../src/modules/document-understanding/service.js";
import { readAttachments, readDocument, type DocumentReading } from "../src/modules/document-understanding/readers/index.js";
import { decodeText } from "../src/modules/document-understanding/readers/html.js";
import { kindOf, supportedExtension } from "../src/modules/document-understanding/readers/kinds.js";
import {
  joinTextRuns,
  mergeCloseCells,
  reconstructTables,
  type PositionedLine,
} from "../src/modules/document-understanding/readers/tabular.js";

/**
 * 按结构读文件：Word、Excel、PPT、PDF、网页、邮件、纯文本、图片。
 * 样例都在测试里现做（JSZip、ExcelJS、pdf-lib），内容全是编的。
 * 文字识别用一个假的识别工具，不依赖 macOS，也不联网。
 */

const databases: DatabaseClient[] = [];
const directories: string[] = [];

afterEach(async () => {
  databases.splice(0).forEach((database) => database.sqlite.close());
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "nxcore-readers-"));
  directories.push(directory);
  return directory;
}

/** 假的本机识别工具：不管给它什么图，都返回给定的几行字和位置（原点在左下角）。 */
async function fakeOcr(lines: Array<[text: string, x: number, y: number, width: number, height: number, confidence?: number]>, width = 600, height = 300): Promise<LocalOcr> {
  const directory = await tempDir();
  const file = join(directory, "fake-ocr");
  const output = lines.map(([text, x, y, w, h, confidence = 1]) => ({ text, confidence, box: [x, y, w, h] }));
  await writeFile(file, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({ ok: true, result: { width: ${String(width)}, height: ${String(height)}, elapsedMs: 1, lines: ${JSON.stringify(output)} } }));\n`);
  await chmod(file, 0o755);
  return new LocalOcr(file);
}

function read(filename: string, buffer: Buffer, ocr: LocalOcr | null = null): Promise<DocumentReading> {
  return readDocument({ filename, buffer, dataDir: null, ocr });
}

function texts(reading: DocumentReading): Array<[string, string]> {
  return reading.blocks.filter((block) => block.type !== "figure").map((block) => [block.type, block.content]);
}

const cell = (reading: DocumentReading, nativeRef: string) =>
  reading.tables.flatMap((table) => table.cells).find((item) => item.nativeRef === nativeRef);

/* ───────────────────── 样例的做法 ───────────────────── */

const WORD_NAMESPACES = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cellXml = (text: string, properties = "") => `<w:tc>${properties ? `<w:tcPr>${properties}</w:tcPr>` : ""}<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:tc>`;

async function docx(body: string, extra: Record<string, string | Buffer> = {}, relationships = ""): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document ${WORD_NAMESPACES}><w:body>${body}<w:sectPr/></w:body></w:document>`);
  if (relationships) {
    zip.file("word/_rels/document.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`);
  }
  for (const [name, content] of Object.entries(extra)) zip.file(name, content);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

async function pptx(parts: Record<string, string | Buffer>): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>');
  for (const [name, content] of Object.entries(parts)) zip.file(name, content);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

const slideShell = (shapes: string) => `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
const textBox = (lines: string[], y: number, x = 0, placeholder = ""): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="1" name=""/><p:cNvSpPr/><p:nvPr>${placeholder ? `<p:ph type="${placeholder}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${String(x)}" y="${String(y)}"/><a:ext cx="3000000" cy="500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${lines.map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("")}</p:txBody></p:sp>`;

/** 每一页上摆在指定位置的几段字。坐标是 PDF 的（原点在左下）。 */
async function pdf(pages: Array<Array<[text: string, x: number, y: number, size?: number]>>): Promise<Buffer> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const items of pages) {
    const page = document.addPage([600, 400]);
    for (const [text, x, y, size = 12] of items) page.drawText(text, { x, y, size, font });
  }
  return Buffer.from(await document.save());
}

const line = (top: number, cells: Array<[text: string, x0: number, x1: number]>, height = 12): PositionedLine => ({
  y0: top,
  y1: top + height,
  cells: cells.map(([text, x0, x1]) => ({ text, x0, x1, y0: top, y1: top + height })),
});

/* ───────────────────────── Word ───────────────────────── */

describe("Word（docx）", () => {
  it("标题、段落、表格：表格记到第几行第几列，合并的格子按跨的行列算", async () => {
    const buffer = await docx([
      paragraph("商业计划书"),
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、核心指标</w:t></w:r></w:p>`,
      paragraph("2025 年营业收入 12,345.6 万元。"),
      `<w:tbl>
        <w:tr><w:trPr><w:tblHeader/></w:trPr>${cellXml("2025 年", '<w:gridSpan w:val="2"/>')}${cellXml("备注")}</w:tr>
        <w:tr>${cellXml("收入", '<w:vMerge w:val="restart"/>')}${cellXml("12,345.6")}${cellXml("实际")}</w:tr>
        <w:tr>${cellXml("", "<w:vMerge/>")}${cellXml("1,120")}${cellXml("预测")}</w:tr>
      </w:tbl>`,
      paragraph("尾注一句。"),
    ].join(""), {
      "word/styles.xml": '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>',
    });
    const reading = await read("bp.docx", buffer);
    expect(reading.format).toBe("docx");
    expect(texts(reading)).toEqual([
      ["paragraph", "商业计划书"],
      ["heading", "一、核心指标"],
      ["paragraph", "2025 年营业收入 12,345.6 万元。"],
      ["paragraph", "尾注一句。"],
    ]);
    expect(reading.blocks[1]?.source.nativeRef).toBe("docx:para:2");
    expect(reading.tables).toHaveLength(1);
    expect(reading.tables[0]?.headerRow).toBe(0);
    expect(cell(reading, "docx:table:1:r1c1")).toMatchObject({ row: 0, column: 0, columnSpan: 2, content: "2025 年" });
    expect(cell(reading, "docx:table:1:r1c3")).toMatchObject({ row: 0, column: 2, content: "备注" });
    expect(cell(reading, "docx:table:1:r2c1")).toMatchObject({ row: 1, column: 0, rowSpan: 2, content: "收入" });
    expect(cell(reading, "docx:table:1:r3c1")).toBeUndefined();
    expect(cell(reading, "docx:table:1:r3c2")).toMatchObject({ row: 2, column: 1, content: "1,120" });
    expect(reading.markdown).toContain("| 2025 年 |  | 备注 |");
    expect(reading.markdown).toContain("| --- | --- | --- |");
    expect(reading.markdown).toContain("# 一、核心指标");
  });

  it("批注带它针对的那段原文；脚注、页眉、页脚也读", async () => {
    const buffer = await docx([
      `<w:p><w:commentRangeStart w:id="7"/><w:r><w:t>付费客户 87 家</w:t></w:r><w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r></w:p>`,
      `<w:p><w:r><w:t>经审计</w:t></w:r><w:r><w:footnoteReference w:id="3"/></w:r></w:p>`,
    ].join(""), {
      "word/comments.xml": '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="7" w:author="复核人"><w:p><w:r><w:t>这个数要再核一遍</w:t></w:r></w:p></w:comment></w:comments>',
      "word/footnotes.xml": '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="-1"><w:p/></w:footnote><w:footnote w:id="0"><w:p/></w:footnote><w:footnote w:id="3"><w:p><w:r><w:t>数据来自审计报告</w:t></w:r></w:p></w:footnote></w:footnotes>',
      "word/header1.xml": '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>商业计划书</w:t></w:r></w:p></w:hdr>',
      "word/footer2.xml": '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>内部资料</w:t></w:r></w:p></w:ftr>',
    });
    const reading = await read("notes.docx", buffer);
    expect(reading.blocks[0]?.content).toBe("付费客户 87 家");
    expect(reading.blocks[1]?.content).toBe("经审计[脚注3]");
    const byRef = new Map(reading.blocks.map((block) => [block.source.nativeRef, block]));
    expect(byRef.get("docx:footnote:3")?.content).toBe("数据来自审计报告");
    expect(byRef.get("docx:header:1")).toMatchObject({ type: "header", content: "商业计划书" });
    expect(byRef.get("docx:footer:2")).toMatchObject({ type: "footer", content: "内部资料" });
    expect(byRef.get("docx:comment:7")?.content).toBe("批注（针对“付费客户 87 家”）：这个数要再核一遍");
  });

  it("修订里删掉的文字不读；页码按文件里存的分页痕迹估，没存就不知道页码", async () => {
    const withBreaks = await read("pages.docx", await docx([
      paragraph("第一页"),
      `<w:p><w:r><w:lastRenderedPageBreak/><w:t>第二页</w:t></w:r></w:p>`,
      `<w:p><w:r><w:t>还是第二页</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>`,
      paragraph("第三页"),
    ].join("")));
    expect(withBreaks.blocks.map((block) => [block.content, block.pageNo])).toEqual([
      ["第一页", 1], ["第二页", 2], ["还是第二页", 2], ["第三页", 3],
    ]);
    const tracked = await read("tracked.docx", await docx(
      `<w:p><w:r><w:t>保留这句</w:t></w:r><w:del><w:r><w:delText>删掉这句</w:delText></w:r></w:del><w:ins><w:r><w:t>新加的</w:t></w:r></w:ins></w:p>`,
    ));
    expect(tracked.blocks[0]?.content).toBe("保留这句新加的");
    expect(tracked.blocks[0]?.pageNo).toBeNull();
  });

  it("图表直接读缓存的数据；图片等着识别，没有识别工具时如实记下", async () => {
    const chart = '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>营业收入</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>2023</c:v></c:pt><c:pt idx="1"><c:v>2024</c:v></c:pt><c:pt idx="2"><c:v>2025</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="3"/><c:pt idx="2"><c:v>12345.6</c:v></c:pt><c:pt idx="0"><c:v>6210</c:v></c:pt><c:pt idx="1"><c:v>9870</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';
    const drawing = (reference: string, name: string) => `<w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/><wp:docPr descr="${name}"/><a:graphic><a:graphicData>${reference}</a:graphicData></a:graphic></wp:inline></w:drawing>`;
    const buffer = await docx([
      paragraph("客户结构见下图。"),
      `<w:p><w:r>${drawing('<a:blip r:embed="rId5"/>', "客户结构")}</w:r></w:p>`,
      `<w:p><w:r>${drawing('<c:chart r:id="rId6"/>', "")}</w:r></w:p>`,
      `<w:p><w:r>${drawing('<a:blip r:embed="rId7"/>', "")}</w:r></w:p>`,
    ].join(""), {
      "word/media/image1.png": Buffer.from("fake-png"),
      "word/charts/chart1.xml": chart,
      "word/media/image1.emf": Buffer.from("fake-emf"),
    }, [
      '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>',
      '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/>',
      '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.emf"/>',
    ].join(""));
    const withoutOcr = await read("figures.docx", buffer);
    expect(withoutOcr.blocks.map((block) => [block.type, block.content, block.source.nativeRef])).toEqual([
      ["paragraph", "客户结构见下图。", "docx:para:1"],
      ["figure", "客户结构", "docx:image:1"],
      ["chart", "图表 “营业收入”：2023=6210；2024=9870；2025=12345.6", "docx:chart:1"],
      ["figure", "", "docx:image:2"],
    ]);
    expect(withoutOcr.warnings).toEqual(["local-ocr-unavailable:docx:image:1", "vector-image-not-read:docx:image:2"]);

    const ocr = await fakeOcr([["付费客户数", 0.05, 0.6, 0.2, 0.08], ["87", 0.6, 0.6, 0.08, 0.08]]);
    const withOcr = await read("figures.docx", buffer, ocr);
    expect(withOcr.blocks.map((block) => [block.type, block.content])).toEqual([
      ["paragraph", "客户结构见下图。"],
      ["figure", "客户结构"],
      ["paragraph", "付费客户数 87"],
      ["chart", "图表 “营业收入”：2023=6210；2024=9870；2025=12345.6"],
      ["figure", ""],
    ]);
    const row = withOcr.blocks[2]!;
    expect(row.source.method).toBe("ocr");
    expect(row.source.nativeRef).toBe("docx:image:1:row:1");
    expect(row.source.imageBox?.[0]).toBeCloseTo(0.05);
    expect(row.bbox).toBeNull();
    expect(withOcr.warnings).toEqual(["vector-image-not-read:docx:image:2"]);
  });
});

/* ───────────────────────── Excel ───────────────────────── */

describe("Excel（xlsx）", () => {
  it("每个工作表一张表：按显示的格式取数，记到单元格，公式没存结果的记成没算出", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("汇总");
    sheet.addRow(["指标", "2024 年", "2025 年"]);
    sheet.getCell("A2").value = "毛利率";
    sheet.getCell("B2").value = 0.55;
    sheet.getCell("B2").numFmt = "0.0%";
    sheet.getCell("C2").value = 0.583;
    sheet.getCell("C2").numFmt = "0.0%";
    sheet.getCell("A3").value = "收入";
    sheet.getCell("B3").value = 12345.6;
    sheet.getCell("C3").value = { formula: "B3*1.1" };
    sheet.getCell("A5").value = "说明：未经审计";
    sheet.mergeCells("A5:C5");
    const hidden = workbook.addWorksheet("草稿", { state: "hidden" });
    hidden.addRow(["a", 1]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer() as ArrayBuffer);

    const reading = await read("model.xlsx", buffer);
    expect(reading.format).toBe("xlsx");
    expect(reading.pages).toEqual([]);
    expect(reading.tables.map((table) => [table.sheetName, table.hidden, table.headerRow])).toEqual([["汇总", undefined, undefined], ["草稿", true, undefined]]);
    expect(cell(reading, "xlsx:sheet:1:B2")?.content).toBe("55.0%");
    expect(cell(reading, "xlsx:sheet:1:C2")?.content).toBe("58.3%");
    expect(cell(reading, "xlsx:sheet:1:B3")?.content).toBe("12345.6");
    expect(cell(reading, "xlsx:sheet:1:C3")).toBeUndefined();
    expect(cell(reading, "xlsx:sheet:1:A5")).toMatchObject({ row: 4, column: 0, content: "说明：未经审计" });
    expect(cell(reading, "xlsx:sheet:1:B5")).toBeUndefined();
    expect(reading.warnings).toEqual(["formula-without-result:1"]);
    expect(reading.markdown).toContain("| 指标 | 2024 年 | 2025 年 |");
    expect(reading.markdown).toContain("| 毛利率 | 55.0% | 58.3% |");
  });
});

/* ───────────────────────── PPT ───────────────────────── */

describe("PPT（pptx）", () => {
  it("按放映顺序一页一页读：文字、表格、备注、图，位置记到第几页", async () => {
    const picture = `<p:pic><p:nvPicPr><p:cNvPr id="4" name="" descr="客户结构"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId5"/></p:blipFill><p:spPr><a:xfrm><a:off x="300000" y="2000000"/><a:ext cx="2743200" cy="1500000"/></a:xfrm></p:spPr></p:pic>`;
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name=""/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="300000" y="800000"/><a:ext cx="6000000" cy="800000"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tr h="200000"><a:tc><a:txBody><a:p><a:r><a:t>指标</a:t></a:r></a:p></a:txBody></a:tc><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>2025 年</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr h="200000"><a:tc><a:txBody><a:p><a:r><a:t>付费客户</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"><a:txBody/></a:tc><a:tc><a:txBody><a:p><a:r><a:t>87</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const buffer = await pptx({
      "ppt/presentation.xml": '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
      "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
      // 第二页在文件名上排在前面：放映顺序以 presentation.xml 为准。
      "ppt/slides/slide1.xml": slideShell(`${textBox(["第二页的一句话"], 3000000)}${textBox(["排在下面的"], 4000000)}`),
      "ppt/slides/slide2.xml": slideShell(`${textBox(["客户结构"], 4800000)}${textBox(["核心数据"], 0, 0, "title")}${picture}${table}`),
      "ppt/slides/_rels/slide2.xml.rels": '<Relationships><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/></Relationships>',
      "ppt/media/image1.png": Buffer.from("fake-png"),
      "ppt/notesSlides/notesSlide2.xml": '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name=""/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>2</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name=""/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>对外不要说客户超百家</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
    });
    const ocr = await fakeOcr([["付费客户数", 0.05, 0.6, 0.2, 0.08], ["87", 0.6, 0.6, 0.08, 0.08]]);
    const reading = await read("deck.pptx", buffer, ocr);

    expect(reading.format).toBe("pptx");
    expect(reading.pages.map((page) => page.pageNo)).toEqual([1, 2]);
    expect(reading.blocks.map((block) => [block.pageNo, block.type, block.content, block.source.nativeRef])).toEqual([
      // 阅读顺序是从上到下：标题在最上面，图在中间，另一段文字在下面。识别出的行紧跟在图后面。
      [1, "heading", "核心数据", "pptx:slide:1:text:1"],
      [1, "figure", "客户结构", "pptx:slide:1:image:1"],
      [1, "paragraph", "付费客户数 87", "pptx:slide:1:image:1:row:1"],
      [1, "paragraph", "客户结构", "pptx:slide:1:text:2"],
      [1, "paragraph", "对外不要说客户超百家", "pptx:slide:1:notes"],
      [2, "paragraph", "第二页的一句话", "pptx:slide:2:text:1"],
      [2, "paragraph", "排在下面的", "pptx:slide:2:text:2"],
    ]);
    expect(cell(reading, "pptx:slide:1:table:1:r1c2")?.columnSpan).toBe(2);
    expect(cell(reading, "pptx:slide:1:table:1:r2c1")?.content).toBe("付费客户");
    expect(cell(reading, "pptx:slide:1:table:1:r2c3")?.content).toBe("87");
    expect(cell(reading, "pptx:slide:1:table:1:r2c2")).toBeUndefined();
    expect(reading.markdown).toContain("## 第 1 页：核心数据");
    expect(reading.markdown).toContain("| 指标 | 2025 年 |  |");
    expect(reading.markdown).toContain("对外不要说客户超百家");
  });
});

/* ───────────────── 网页、邮件、纯文本、数据 ───────────────── */

describe("网页（html）", () => {
  it("样式表、脚本、页签不进正文；表格保留行列，合并的格子铺开", async () => {
    const html = [
      "<html><head><title>页签</title><style>body{color:red}</style><script>var a=1;</script></head><body>",
      "<h1>示例公司</h1><p>付费客户 <b>87</b> 家。</p><div>甲公司</div><div>乙公司</div>",
      "<table><tr><th>年度</th><th>收入</th></tr><tr><td rowspan=\"2\">2024</td><td>9,870</td></tr><tr><td>760</td></tr></table>",
      "</body></html>",
    ].join("");
    const reading = await read("site.html", Buffer.from(html, "utf8"));
    expect(reading.format).toBe("html");
    expect(texts(reading)).toEqual([
      ["heading", "示例公司"],
      ["paragraph", "付费客户 87 家。"],
      ["paragraph", "甲公司"],
      ["paragraph", "乙公司"],
    ]);
    expect(cell(reading, "html:table:1:r2c1")).toMatchObject({ rowSpan: 2, content: "2024" });
    expect(cell(reading, "html:table:1:r3c2")?.content).toBe("760");
    expect(reading.markdown).not.toContain("color:red");
    expect(reading.markdown).not.toContain("var a=1");
    expect(reading.markdown).not.toContain("页签");
  });

  it("GBK 编码的网页按声明的编码读，不读成乱码", () => {
    // “付费客户”的 GBK 字节。
    const gbk = Buffer.concat([
      Buffer.from('<html><head><meta charset="gbk"></head><body><p>', "latin1"),
      Buffer.from("b8b6b7d1bfcdbba7", "hex"),
      Buffer.from(" 87 </p></body></html>", "latin1"),
    ]);
    expect(decodeText(gbk, "gbk")).toContain("付费客户 87");
  });
});

/** 邮件头里中文的写法：UTF-8 的 base64。 */
const encoded = (text: string): string => Buffer.from(text, "utf8").toString("base64");

describe("邮件（eml）", () => {
  it("主题、发件人、收件人、时间、正文逐行，HTML 里的表格，附件交回去", async () => {
    const body = Buffer.from("李总：\n\n2025 年营业收入 12,345.6 万元，付费客户 87 家。\n", "utf8").toString("base64");
    const html = Buffer.from("<html><body><table><tr><th>年度</th><th>收入</th></tr><tr><td>2025</td><td>12,345.6</td></tr></table></body></html>", "utf8").toString("base64");
    const attachment = Buffer.from("客户,金额\n甲公司,120\n", "utf8");
    const eml = [
      `From: =?UTF-8?B?${encoded("张经理")}?= <zhang@example.invalid>`,
      `To: =?UTF-8?B?${encoded("李总")}?= <li@example.invalid>`,
      `Subject: =?UTF-8?B?${encoded("数据核对")}?=`,
      "Date: Mon, 5 Jan 2026 10:30:00 +0800",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      body,
      "--inner",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      html,
      "--inner--",
      "--outer",
      // 附件名里的中文，有的客户端写成编码词（=?UTF-8?B?…?=）。
      "Content-Type: text/csv; name=\"customers.csv\"",
      `Content-Disposition: attachment; filename="=?UTF-8?B?${encoded("清单")}?="`,
      "Content-Transfer-Encoding: base64",
      "",
      attachment.toString("base64"),
      "--outer--",
      "",
    ].join("\r\n");
    const buffer = Buffer.from(eml, "utf8");
    const reading = await read("mail.eml", buffer);
    expect(reading.format).toBe("eml");
    const byRef = new Map(reading.blocks.map((block) => [block.source.nativeRef, block]));
    expect(byRef.get("eml:header:subject")?.content).toBe("主题：数据核对");
    expect(byRef.get("eml:header:from")?.content).toContain("zhang@example.invalid");
    expect(byRef.get("eml:line:3")?.content).toBe("2025 年营业收入 12,345.6 万元，付费客户 87 家。");
    // 正文从纯文本部分读，HTML 部分只补表格，所以 HTML 里的字不重复出现。
    expect(reading.blocks.filter((block) => block.content.includes("12,345.6"))).toHaveLength(1);
    expect(cell(reading, "eml:table:1:r2c2")?.content).toBe("12,345.6");
    expect(byRef.get("eml:attachment:1")?.content).toBe("附件：清单（1 KB）");
    expect((await readAttachments("mail.eml", buffer)).map((item) => [item.filename, item.buffer.toString("utf8")]))
      .toEqual([["清单", "客户,金额\n甲公司,120\n"]]);
  });
});

describe("纯文本、Markdown、CSV、JSON、XML", () => {
  it("纯文本一行一块，行号是文件里的行号；GBK 的中文也读得出", async () => {
    const reading = await read("chat.txt", Buffer.concat([
      Buffer.from("2026-01-05 10:12 first line\n\n", "utf8"),
      Buffer.from("bfcdbba72c", "hex"),
      Buffer.from("87\n", "utf8"),
    ]));
    expect(reading.format).toBe("text");
    expect(reading.blocks.map((block) => [block.content, block.source.nativeRef])).toEqual([
      ["2026-01-05 10:12 first line", "text:line:1"],
      ["客户,87", "text:line:3"],
    ]);
  });

  it("Markdown：标题、列表项、表格，位置记到行号", async () => {
    const markdown = [
      "# 会议纪要", "", "## 要点", "", "- 付费客户 87 家", "- 融资 1.5 亿元", "",
      "| 指标 | 2025 |", "| --- | --- |", "| 收入 | 12,345.6 |", "| 净利润 | 1,120 |", "",
      "最后一段第一行", "第二行", "",
    ].join("\n");
    const reading = await read("minutes.md", Buffer.from(markdown, "utf8"));
    expect(texts(reading)).toEqual([
      ["heading", "会议纪要"], ["heading", "要点"], ["list-item", "付费客户 87 家"], ["list-item", "融资 1.5 亿元"],
      ["paragraph", "最后一段第一行\n第二行"],
    ]);
    expect(reading.blocks[2]?.source.nativeRef).toBe("md:line:5");
    // 分隔线不算行：表头是第 1 行，收入第 2 行，净利润第 3 行。
    expect(cell(reading, "md:table:1:r3c2")?.content).toBe("1,120");
    expect(reading.blocks.at(-1)?.source.nativeRef).toBe("md:line:13");
    expect(reading.markdown).toContain("| 净利润 | 1,120 |");
  });

  it("CSV：整份是一张表，制表符和分号也认", async () => {
    const tabs = await read("customers.tsv", Buffer.from("客户\t金额\n甲公司\t120\n", "utf8"));
    expect(tabs.format).toBe("csv");
    expect(cell(tabs, "csv:table:1:r2c2")?.content).toBe("120");
    const semicolons = await read("customers.csv", Buffer.from("a;b\n1;2\n", "utf8"));
    expect(cell(semicolons, "csv:table:1:r2c1")?.content).toBe("1");
  });

  it("JSON：对象的数组读成表，字段按“字段名：值”读，一行一个对象的也认", async () => {
    const reading = await read("export.json", Buffer.from(JSON.stringify({
      company: "示例公司",
      metrics: [{ name: "营业收入", period: "2025", value: 12345.6 }, { name: "净利润", period: "2025", value: 1120 }],
    }), "utf8"));
    expect(reading.format).toBe("json");
    expect(texts(reading)).toEqual([["paragraph", "company：示例公司"]]);
    expect(cell(reading, 'json:metrics[0].value')?.content).toBe("12345.6");
    expect(cell(reading, 'json:metrics[1].name')?.content).toBe("净利润");
    const lines = await read("events.jsonl", Buffer.from('{"a":1}\n{"a":2}\n', "utf8"));
    expect(lines.tables[0]?.cells.map((item) => item.content)).toEqual(["#", "a", "1", "1", "2", "2"]);
    await expect(read("broken.json", Buffer.from("{not json", "utf8"))).rejects.toThrow("json_invalid");
  });

  it("XML：带文字的元素按“元素名：文字”读，位置记到路径", async () => {
    const xml = '<?xml version="1.0" encoding="UTF-8"?><export><company>示例公司</company><metric name="收入" period="2025"><![CDATA[12,345.6 万元]]></metric><metric>1,120</metric></export>';
    const reading = await read("export.xml", Buffer.from(xml, "utf8"));
    expect(reading.blocks.map((block) => [block.content, block.source.nativeRef])).toEqual([
      ["company：示例公司", "xml:export/company"],
      ["metric：12,345.6 万元", "xml:export/metric"],
      ["metric：1,120", "xml:export/metric[2]"],
    ]);
  });
});

/* ───────────────────────── PDF ───────────────────────── */

describe("PDF", () => {
  it("文字层按页按行读，排成行列的认成表，每一格带页码和位置", async () => {
    const buffer = await pdf([[
      ["Quarterly report body", 72, 350],
      ["Metric", 72, 300], ["2024", 200, 300], ["2025", 300, 300],
      ["Revenue", 72, 280], ["9870", 205, 280], ["12345", 295, 280],
      ["Profit", 72, 260], ["760", 215, 260], ["1120", 300, 260],
    ]]);
    const reading = await read("report.pdf", buffer);
    expect(reading.format).toBe("pdf");
    expect(reading.pages[0]).toMatchObject({ pageNo: 1, textLayerStatus: "present", ocrStatus: "not-needed" });
    expect(reading.tables).toHaveLength(1);
    const table = reading.tables[0]!;
    expect(table.source.nativeRef).toBe("pdf:page:1:table:1");
    expect(table.firstLine).toBe(2);
    expect(cell(reading, "pdf:page:1:table:1:r1c2")?.content).toBe("2024");
    expect(cell(reading, "pdf:page:1:table:1:r2c3")?.content).toBe("12345");
    expect(cell(reading, "pdf:page:1:table:1:r2c3")?.bbox?.[1]).toBeGreaterThan(90);
    expect(reading.blocks[0]).toMatchObject({ pageNo: 1, content: "Quarterly report body", source: { method: "text-layer" } });
    // 表格占掉的那几行留在块里，但整份文字里只写表，不重复写行。
    expect(reading.markdown).toContain("| Metric | 2024 | 2025 |");
    expect(reading.markdown).not.toContain("Revenue 9870 12345");
    expect(reading.warnings).toEqual([]);
  });

  it("没有文字层的页：没有识别工具时记下来，有就把整页识别出来", async () => {
    const buffer = await pdf([[["Quarterly report cover page", 72, 350]], []]);
    const withoutOcr = await read("mixed.pdf", buffer);
    expect(withoutOcr.pages[1]).toMatchObject({ pageNo: 2, textLayerStatus: "absent", ocrStatus: "not-run" });
    expect(withoutOcr.warnings).toEqual(["local-ocr-unavailable:page:2"]);

    const ocr = await fakeOcr([["Scanned invoice", 0.1, 0.8, 0.5, 0.06], ["42", 0.1, 0.6, 0.05, 0.06]], 1800, 1200);
    const withOcr = await read("mixed.pdf", buffer, ocr);
    expect(withOcr.blocks.map((block) => [block.pageNo, block.content, block.source.method])).toEqual([
      [1, "Quarterly report cover page", "text-layer"],
      [2, "", "ocr"],
      [2, "Scanned invoice", "ocr"],
      [2, "42", "ocr"],
    ]);
    // PDF 的页保持它自己的尺寸（点），不换成渲染图的像素。
    expect(withOcr.pages[1]).toMatchObject({ ocrStatus: "completed", renderStatus: "not-run", width: 600, height: 400 });
    expect(withOcr.warnings).toEqual([]);
  });
});

/* ───────────────────────── 图片 ───────────────────────── */

describe("图片", () => {
  it("识别出的行归成行，从左到右排；排成行列的认成表，每一格带图上的位置", async () => {
    // 识别工具给出的顺序不一定按行：这里故意打乱。位置的原点在左下角。
    const ocr = await fakeOcr([
      ["101", 0.7, 0.5, 0.05, 0.08],
      ["2025年", 0.66, 0.7, 0.1, 0.08],
      ["付费客户数", 0.05, 0.5, 0.2, 0.08],
      ["累计客户数", 0.05, 0.3, 0.2, 0.08],
      ["87", 0.53, 0.5, 0.05, 0.08],
      ["项目", 0.15, 0.7, 0.1, 0.08],
      ["132", 0.53, 0.3, 0.05, 0.08],
      ["2024年", 0.48, 0.7, 0.1, 0.08],
      ["150", 0.7, 0.3, 0.05, 0.08],
    ]);
    const reading = await read("table.png", Buffer.from("fake-png"), ocr);
    expect(reading.format).toBe("image");
    expect(reading.pages[0]).toMatchObject({ pageNo: 1, textLayerStatus: "absent", ocrStatus: "completed", width: 600, height: 300 });
    expect(reading.blocks.map((block) => [block.type, block.content])).toEqual([["figure", ""]]);
    expect(reading.tables).toHaveLength(1);
    expect(reading.tables[0]?.cells.map((item) => [item.row, item.column, item.content])).toEqual([
      [0, 0, "项目"], [0, 1, "2024年"], [0, 2, "2025年"],
      [1, 0, "付费客户数"], [1, 1, "87"], [1, 2, "101"],
      [2, 0, "累计客户数"], [2, 1, "132"], [2, 2, "150"],
    ]);
    const first = reading.tables[0]?.cells[0];
    expect(first?.nativeRef).toBe("image:table:1:r1c1");
    expect(first?.bbox?.map(Math.round)).toEqual([90, 66, 150, 90]);
    expect(reading.markdown).toContain("| 付费客户数 | 87 | 101 |");
  });

  it("图里的字排不成表时，一行一块，位置记图内的比例", async () => {
    const ocr = await fakeOcr([["示例智造科技有限公司", 0.05, 0.85, 0.6, 0.05], ["客户结构", 0.05, 0.75, 0.2, 0.05]]);
    const reading = await read("photo.jpg", Buffer.from("fake-jpg"), ocr);
    expect(reading.blocks.map((block) => [block.type, block.content])).toEqual([
      ["figure", ""], ["paragraph", "示例智造科技有限公司"], ["paragraph", "客户结构"],
    ]);
    const row = reading.blocks[1]!;
    expect(row.bbox?.map(Math.round)).toEqual([30, 30, 390, 45]);
    expect(row.source.imageBox?.map((value) => Math.round(value * 1000) / 1000)).toEqual([0.05, 0.1, 0.65, 0.15]);
  });

  it("没有识别工具时如实记下，识别不出来也记下", async () => {
    const withoutOcr = await read("photo.jpg", Buffer.from("fake-jpg"));
    expect(withoutOcr.blocks).toEqual([]);
    expect(withoutOcr.warnings).toEqual(["local-ocr-unavailable"]);
    const empty = await read("photo.jpg", Buffer.from("fake-jpg"), await fakeOcr([]));
    expect(empty.warnings).toEqual(["ocr-empty:image"]);
    expect(empty.pages[0]?.ocrStatus).toBe("failed");
  });
});

/* ───────────────────────── 压缩包 ───────────────────────── */

describe("压缩包", () => {
  it("包本身读成清单，里面的文件原样交回去，系统和隐藏文件不要", async () => {
    const zip = new JSZip();
    zip.file("数据包/BP.docx", Buffer.from("fake-docx"));
    zip.file("数据包/财务/模型.xlsx", Buffer.from("fake-xlsx"));
    zip.file("__MACOSX/数据包/._BP.docx", Buffer.from("junk"));
    zip.file("数据包/.DS_Store", Buffer.from("junk"));
    zip.file("数据包/setup.exe", Buffer.from("binary"));
    const buffer = Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
    const reading = await read("pack.zip", buffer);
    expect(reading.format).toBe("text");
    expect(reading.blocks.map((block) => [block.type, block.content])).toEqual([
      ["heading", "压缩包，共 3 个文件"],
      ["list-item", "数据包/BP.docx（0 KB）"],
      ["list-item", "数据包/setup.exe（0 KB）"],
      ["list-item", "数据包/财务/模型.xlsx（0 KB）"],
    ]);
    expect(reading.warnings).toEqual(["archive-member-unsupported:数据包/setup.exe"]);
    expect((await readAttachments("pack.zip", buffer)).map((item) => item.filename)).toEqual(["BP.docx", "模型.xlsx"]);
  });

  it("rar 和 7z 用系统的解压程序；解不了时如实报错", async () => {
    await expect(read("pack.rar", Buffer.from("not-a-real-archive"))).rejects.toThrow("archive_extract_failed");
  });
});

/* ───────────── 表格识别：从排好位置的碎块里认表 ───────────── */

describe("表格识别", () => {

  it("对齐成行列的行认成表；右对齐的数字列看格的中心", () => {
    const lines = [
      line(0, [["指标", 72, 100], ["2024", 200, 230], ["2025", 300, 330]]),
      line(20, [["收入", 72, 96], ["9870", 205, 235], ["12345.6", 290, 345]]),
      line(40, [["利润", 72, 96], ["760", 215, 240], ["1120", 315, 345]]),
    ];
    const [table] = reconstructTables(lines);
    expect(table?.lines).toEqual([0, 1, 2]);
    expect(table?.columnCount).toBe(3);
    expect(table?.cells.map((item) => [item.row, item.column, item.content])).toEqual([
      [0, 0, "指标"], [0, 1, "2024"], [0, 2, "2025"],
      [1, 0, "收入"], [1, 1, "9870"], [1, 2, "12345.6"],
      [2, 0, "利润"], [2, 1, "760"], [2, 2, "1120"],
    ]);
    expect(table?.bbox).toEqual([72, 0, 345, 52]);
  });

  it("正文不成表：格太长、不够三行、只有一列对得上的都不算", () => {
    const prose = [
      line(0, [["示例智造科技有限公司成立于", 72, 240], ["2019", 250, 280], ["年", 285, 295]]),
      line(20, [["总部在苏州现有员工", 72, 220], ["236", 230, 255], ["人公司做视觉质检设备", 260, 420]]),
      line(40, [["另一段正文的第一行内容比较长一些", 72, 400], ["12", 410, 430]]),
    ];
    expect(reconstructTables(prose)).toEqual([]);
    expect(reconstructTables([line(0, [["a", 0, 10], ["b", 50, 60]]), line(20, [["c", 0, 10], ["d", 50, 60]])])).toEqual([]);
    // 右边那一列只有第一行有：照样成表（另有两列行行都有），那一格留着。
    const ragged = [
      line(0, [["指标", 0, 24], ["2024", 100, 130], ["2025", 200, 230]]),
      line(20, [["收入", 0, 24], ["9870", 103, 133]]),
      line(40, [["利润", 0, 24], ["760", 108, 130]]),
    ];
    expect(reconstructTables(ragged).map((table) => table.cells.map((item) => item.content))).toEqual([
      ["指标", "2024", "2025", "收入", "9870", "利润", "760"],
    ]);
    // 第二列只在一行里有内容：够数的只有一列，不算表。
    const scattered = [
      line(0, [["指标", 0, 24], ["2024", 100, 130]]),
      line(20, [["收入", 0, 24]]),
      line(40, [["利润", 0, 24], ["760", 300, 322]]),
    ];
    expect(reconstructTables(scattered)).toEqual([]);
  });

  it("同一行里挨得近的碎块拼成一格：中文之间不加空格，空当够宽补一个，标点前不补", () => {
    const merged = mergeCloseCells([
      { text: "营业收入", x0: 0, x1: 48, y0: 0, y1: 12 },
      { text: "12,345.6", x0: 50, x1: 98, y0: 0, y1: 12 },
      { text: "万元", x0: 100, x1: 124, y0: 0, y1: 12 },
      { text: "；", x0: 125, x1: 137, y0: 0, y1: 12 },
      { text: "毛利率", x0: 150, x1: 186, y0: 0, y1: 12 },
    ]);
    expect(merged.map((item) => item.text)).toEqual(["营业收入12,345.6万元；", "毛利率"]);
    expect(joinTextRuns("增长", "25.1%", 0.5)).toBe("增长 25.1%");
    expect(joinTextRuns("58.3%", "，净利", 0.5)).toBe("58.3%，净利");
    expect(joinTextRuns("（", "备注", 0.5)).toBe("（备注");
    expect(joinTextRuns("客户", "87 家")).toBe("客户 87 家");
  });
});

/* ───────────── 图片的正文（助手读文件、知识库抽取用的那份文字） ───────────── */

describe("图片的正文", () => {
  it("视觉模型没开时，正文是本机识别出来的字；模型给了描述的照旧用描述", async () => {
    const input = { buffer: Buffer.from("fake-png"), filename: "chart.png", capturedAt: new Date("2026-01-05T00:00:00Z") };
    const pending: ImageDescribeOutcome = { dataType: "image", title: "chart", markdown: `# chart.png\n\n${IMAGE_DESCRIPTION_PENDING}` };
    const described: ImageDescribeOutcome = { dataType: "image", title: "chart", markdown: "# chart\n\n一张柱状图。" };
    let modelDescribed = false;
    const inner: ImageDescriber = { describe: async () => (modelDescribed ? described : pending) };
    const ocr = await fakeOcr([["付费客户数", 0.05, 0.6, 0.2, 0.08], ["87", 0.6, 0.6, 0.08, 0.08]]);

    expect((await withLocalOcrDescriber(inner, null).describe(input)).markdown).toBe(pending.markdown);
    const outcome = await withLocalOcrDescriber(inner, ocr).describe(input);
    expect(outcome.markdown).toContain("# chart.png");
    expect(outcome.markdown).toContain("付费客户数 87");

    modelDescribed = true;
    expect((await withLocalOcrDescriber(inner, ocr).describe(input)).markdown).toBe(described.markdown);

    // 一个字都认不出的图保持原样。
    modelDescribed = false;
    expect((await withLocalOcrDescriber(inner, await fakeOcr([])).describe({ ...input, buffer: Buffer.from("blank") })).markdown).toBe(pending.markdown);
  });
});

/* ───────────── 文件库认的每一种格式都有读法；服务把它们接起来 ───────────── */

describe("和文件库、解析服务的衔接", () => {
  it("文件库白名单里的每种格式都有读法（Outlook 的 msg 除外，它还没登记）", () => {
    for (const capability of FILE_FORMAT_CAPABILITIES) {
      expect(supportedExtension(capability.extension.slice(1)), capability.extension).toBe(true);
    }
    expect(supportedExtension("msg")).toBe(false);
    expect(kindOf("A.XLSX")?.format).toBe("xlsx");
    expect(kindOf("archive.7z")?.kind).toBe("archive");
  });

  it("通过文件库导入以后，解析服务给出带位置的结果；压缩包和邮件带着的文件交回去", async () => {
    const dataDir = await tempDir();
    const database = createDatabase(join(dataDir, "gateway.sqlite"), resolve("drizzle"));
    databases.push(database);
    const files = new FilesService(database.db, dataDir);
    files.initializeCatalog();
    const service = new DocumentUnderstandingService(database.db, files, null, dataDir, await fakeOcr([["87 家", 0.1, 0.5, 0.2, 0.08]]));

    const importOne = async (originalName: string, buffer: Buffer, mime = "application/octet-stream") => {
      const imported = await files.importFile({ sourceKind: "manual-upload", sourceKey: `manual:${originalName}`, originalName, buffer, mime });
      const parsed = await service.parseVersion(imported.fileEntryId, imported.fileVersionId);
      return { imported, parsed };
    };

    const csv = await importOne("customers.csv", Buffer.from("客户,金额\n甲公司,120\n", "utf8"), "text/csv");
    expect(csv.parsed?.artifact.document.format).toBe("csv");
    expect(csv.parsed?.artifact.tables[0]?.cells.map((cell) => cell.content)).toEqual(["客户", "金额", "甲公司", "120"]);
    expect(service.markdownForFile(csv.imported.fileEntryId)).toContain("| 客户 | 金额 |");

    const zip = new JSZip();
    zip.file("pack/notes.txt", Buffer.from("第一行\n第二行\n", "utf8"));
    const archive = await importOne("pack.zip", Buffer.from(await zip.generateAsync({ type: "nodebuffer" })));
    expect(archive.parsed?.artifact.blocks.map((block) => block.content)).toEqual(["压缩包，共 1 个文件", "pack/notes.txt（0 KB）"]);
    expect(await readAttachments("pack.zip", await files.catalogContentOf(archive.imported.fileEntryId).then((content) => content?.buffer ?? Buffer.alloc(0)))).toMatchObject([{ filename: "notes.txt" }]);

    const picture = await importOne("chart.png", Buffer.from("fake-png"), "image/png");
    expect(picture.parsed?.artifact.blocks.map((block) => [block.type, block.content, block.source.method])).toEqual([
      ["figure", "", "ocr"], ["paragraph", "87 家", "ocr"],
    ]);
    expect(picture.parsed?.artifact.pages[0]).toMatchObject({ ocrStatus: "completed", width: 600 });
    // 资产库里有这张图，界面上点得回原图。
    expect(picture.parsed?.artifact.assets[0]?.storageRef).toMatch(/^document-artifacts\/sha256\//);

    const word = await importOne("paper.docx", await docx(paragraph("正文一句")));
    expect(word.parsed?.artifact.warnings).toContain("layout-coordinates-not-available");
    expect(word.parsed?.deduplicated).toBe(false);
    expect((await service.parseVersion(word.imported.fileEntryId, word.imported.fileVersionId))?.deduplicated).toBe(true);

    await expect(files.importFile({ sourceKind: "manual-upload", sourceKey: "manual:exe", originalName: "tool.exe", buffer: Buffer.from("x"), mime: "application/octet-stream" })).rejects.toThrow("不支持的文件格式");
    await files.dispose();
  });
});
