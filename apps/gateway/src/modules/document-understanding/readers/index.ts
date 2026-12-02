import { simpleParser } from "mailparser";
import type {
  CanonicalDocumentAsset,
  CanonicalDocumentBlock,
  CanonicalDocumentFormat,
  CanonicalDocumentPage,
  CanonicalDocumentTable,
} from "../types.js";
import type { LocalOcr } from "../../../infrastructure/local-ocr.js";
import { convertLegacyOffice } from "@nxcore/connectors-module/converters.js";
import { storeDocumentAsset } from "../assets.js";
import {
  destroyPdfDocument,
  extractPdfFigures,
  openPdfDocument,
  parsePdfNative,
  renderPdfPage,
  type PdfFigure,
} from "../pdf.js";
import { ReaderBuilder, type ReaderFigure } from "./builder.js";
import { readDocx } from "./docx.js";
import { readXlsx } from "./xlsx.js";
import { readPptx } from "./pptx.js";
import { readHtml, readHtmlBytes } from "./html.js";
import { readEml } from "./eml.js";
import { readMsg } from "./msg.js";
import { readTextBytes } from "./text.js";
import { recognizeFigure } from "./image.js";
import { extensionOfMime, isOcrableImage } from "./ooxml.js";
import { readArchive } from "./archive.js";
import { extensionOf, kindOf } from "./kinds.js";

export interface ReadInput {
  filename: string;
  buffer: Buffer;
  /** 资产库的目录。没有就不存图。 */
  dataDir: string | null;
  /** 本机文字识别。没有就不识别图和扫描页。 */
  ocr: LocalOcr | null;
}

export interface ReadAttachment {
  filename: string;
  buffer: Buffer;
}

export interface DocumentReading {
  format: CanonicalDocumentFormat;
  pages: CanonicalDocumentPage[];
  blocks: CanonicalDocumentBlock[];
  tables: CanonicalDocumentTable[];
  assets: CanonicalDocumentAsset[];
  markdown: string;
  /** 代码加说明，例如 ocr-failed:pptx:slide:3:image:1。 */
  warnings: string[];
  /** 邮件的附件、压缩包里的文件。由调用方逐个入库。 */
  attachments: ReadAttachment[];
}

const MAX_FIGURES_PER_DOCUMENT = 60;
const MAX_PAGE_RENDER_WIDTH = 1_800;

/**
 * 把一份文件读成带位置的内容：页、块、表、图、整份文字。
 * 每种格式一个读取器，图和扫描页交给本机文字识别。
 */
export async function readDocument(input: ReadInput): Promise<DocumentReading> {
  const spec = kindOf(input.filename);
  if (!spec) throw new Error("document_format_not_supported");
  const builder = new ReaderBuilder();
  const assets: CanonicalDocumentAsset[] = [];
  const attachments: ReadAttachment[] = [];
  const budget = { figures: 0 };
  switch (spec.kind) {
    case "pdf":
      await readPdf(input, builder, assets, budget);
      break;
    case "docx":
      await readDocx(input.buffer, builder);
      break;
    case "xlsx":
      await readXlsx(input.buffer, builder);
      break;
    case "pptx":
      await readPptx(input.buffer, builder);
      break;
    case "legacy-word":
      await readDocx(await convertLegacyOffice(input.buffer, input.filename, "docx"), builder);
      break;
    case "legacy-sheet":
      await readXlsx(await convertLegacyOffice(input.buffer, input.filename, "xlsx"), builder);
      break;
    case "legacy-slides":
      await readPptx(await convertLegacyOffice(input.buffer, input.filename, "pptx"), builder);
      break;
    case "html":
      readHtmlBytes(input.buffer, builder, "html");
      break;
    case "web-archive": {
      // 单文件的网页（mht）其实是一封 MIME 邮件，正文是 HTML。
      const mail = await simpleParser(input.buffer);
      const html = typeof mail.html === "string" ? mail.html : mail.html ? Buffer.from(mail.html).toString("utf8") : "";
      if (html) readHtml(html, builder, "html");
      break;
    }
    case "eml":
      attachments.push(...(await readEml(input.buffer, builder)).attachments);
      break;
    case "msg": {
      const mail = await readMsg(input.buffer, builder);
      attachments.push(...mail.attachments);
      for (const [index, content] of mail.rtfLines.entries()) {
        builder.block("paragraph", content, { nativeRef: `msg:rtf-line:${String(index + 1)}` });
      }
      break;
    }
    case "text":
    case "markdown":
    case "csv":
    case "json":
    case "xml":
      readTextBytes(input.buffer, spec.kind, builder);
      break;
    case "image":
      await readImage(input, builder, assets);
      break;
    case "archive":
      attachments.push(...(await readArchive(input.filename, input.buffer, builder)).attachments);
      break;
  }
  if (spec.kind !== "pdf" && spec.kind !== "image") {
    for (const figure of builder.figures) {
      if (budget.figures >= MAX_FIGURES_PER_DOCUMENT) {
        builder.warn("figures-skipped", figure.key);
        continue;
      }
      budget.figures += 1;
      await recognizeInto(input, builder, assets, figure, builder.positionOf(figure.key));
    }
  }
  const final = builder.finalize();
  return {
    format: spec.format,
    pages: builder.pages,
    blocks: final.blocks,
    tables: final.tables,
    assets,
    markdown: final.markdown,
    warnings: builder.warnings.map((warning) => (warning.detail ? `${warning.code}:${warning.detail}` : warning.code)),
    attachments,
  };
}

/**
 * 这份文件里带着的别的文件：邮件的附件、压缩包里的文件。别的格式没有。
 * 读文件本身不负责把它们入库，调用方拿到以后逐个入库。
 */
export async function readAttachments(filename: string, buffer: Buffer): Promise<ReadAttachment[]> {
  const kind = kindOf(filename)?.kind;
  if (kind === "eml") return (await readEml(buffer, new ReaderBuilder())).attachments;
  if (kind === "msg") return (await readMsg(buffer, new ReaderBuilder())).attachments;
  if (kind === "archive") return (await readArchive(filename, buffer, new ReaderBuilder())).attachments;
  return [];
}

function tableRows(table: CanonicalDocumentTable): number {
  return table.cells.reduce((max, cell) => Math.max(max, cell.row + cell.rowSpan), 0);
}

function area(box: [number, number, number, number] | null): number {
  return box ? Math.abs(box[2] - box[0]) * Math.abs(box[3] - box[1]) : 0;
}

function wholePage(key: string): boolean {
  return key === "image" || key.startsWith("pdf:page:");
}

/** PDF：文字层按页按行读成块，排成行列的认成表，页上的图和没字的页做识别。 */
async function readPdf(input: ReadInput, builder: ReaderBuilder, assets: CanonicalDocumentAsset[], budget: { figures: number }): Promise<void> {
  const native = await parsePdfNative(input.buffer);
  const figures = new Map<number, PdfFigure[]>();
  if (input.ocr) {
    const pdf = await openPdfDocument(new Uint8Array(input.buffer));
    try {
      for (const page of native.pages) {
        if (budget.figures >= MAX_FIGURES_PER_DOCUMENT) break;
        const found = await extractPdfFigures(pdf, page.pageNo);
        budget.figures += found.length;
        figures.set(page.pageNo, found);
      }
    } finally {
      await destroyPdfDocument(pdf);
    }
  }
  for (const page of native.pages) {
    builder.page(page.pageNo, page);
    builder.pageMark(page.pageNo);
    const tables = native.tables.filter((table) => table.pageNo === page.pageNo);
    for (const block of native.blocks.filter((item) => item.pageNo === page.pageNo)) {
      const line = Number(/:line:(\d+)$/.exec(block.source.nativeRef ?? "")?.[1] ?? 0);
      for (const table of tables.filter((item) => item.firstLine === line)) {
        builder.table({
          pageNo: page.pageNo, nativeRef: table.source.nativeRef ?? "", bbox: table.bbox,
          ...(table.headerRow !== undefined ? { headerRow: table.headerRow } : {}),
          ...(table.firstLine !== undefined ? { firstLine: table.firstLine } : {}),
          cells: table.cells.map((cell) => ({ ...cell, bbox: cell.bbox ?? null })),
        });
      }
      // 表格占掉的那几行留在块里（搜得到），但不重复写进整份文字。
      const inTable = tables.some((table) => line >= (table.firstLine ?? 0) && line < (table.firstLine ?? 0) + tableRows(table));
      builder.block(block.type, block.content, {
        pageNo: page.pageNo, nativeRef: block.source.nativeRef ?? "", method: "text-layer", bbox: block.bbox, silent: inTable,
      });
    }
    const pageFigures = figures.get(page.pageNo) ?? [];
    for (const figure of pageFigures) {
      const item: ReaderFigure = {
        key: figure.key, pageNo: page.pageNo, buffer: figure.png, mime: "image/png",
        bbox: figure.bbox, width: figure.width, height: figure.height, caption: null,
      };
      builder.figure(item);
      await recognizeInto(input, builder, assets, item, builder.size - 1);
    }
    // 这一页没有文字层，页上的图又不够大：把整页渲染出来识别。
    if (page.textLayerStatus === "present") continue;
    const covered = pageFigures.some((figure) => area(figure.bbox) >= 0.3 * area([0, 0, page.width ?? 0, page.height ?? 0]));
    if (covered) continue;
    if (!input.ocr) {
      builder.warn("local-ocr-unavailable", `page:${String(page.pageNo)}`);
      continue;
    }
    try {
      const png = await renderPdfPage(input.buffer, page.pageNo, MAX_PAGE_RENDER_WIDTH);
      const item: ReaderFigure = {
        key: `pdf:page:${String(page.pageNo)}`, pageNo: page.pageNo, buffer: png, mime: "image/png",
        // 整页的图：页上的坐标就是渲染图的坐标按比例换算。
        bbox: [0, 0, page.width ?? 0, page.height ?? 0], width: null, height: null, caption: null,
      };
      // 整页的识别结果排在页尾。
      await recognizeInto(input, builder, assets, item, builder.size - 1);
    } catch {
      builder.warn("page-render-failed", String(page.pageNo));
    }
  }
}

/** 一张图片文件：整张图就是第 1 页，识别出的行和表带图上的位置。 */
async function readImage(input: ReadInput, builder: ReaderBuilder, assets: CanonicalDocumentAsset[]): Promise<void> {
  const extension = extensionOf(input.filename);
  const mime = `image/${extension === "jpg" ? "jpeg" : extension === "tif" ? "tiff" : extension}`;
  builder.page(1, { textLayerStatus: "absent", ocrStatus: "not-run" });
  if (!input.ocr) {
    builder.warn("local-ocr-unavailable");
    return;
  }
  const item: ReaderFigure = { key: "image", pageNo: 1, buffer: input.buffer, mime, bbox: null, width: null, height: null, caption: null };
  await recognizeInto(input, builder, assets, item, -1);
}

/**
 * 一张图：先记一个“图”块（带资产编号，界面上点得回原图），再识别，识别出的行和表跟在它后面。
 * position 是这张图在阅读顺序里的位置。
 */
async function recognizeInto(
  input: ReadInput,
  builder: ReaderBuilder,
  assets: CanonicalDocumentAsset[],
  figure: ReaderFigure,
  position: number,
): Promise<void> {
  let asset: CanonicalDocumentAsset | null = null;
  if (input.dataDir && figure.buffer.length > 0) {
    asset = await storeDocumentAsset(input.dataDir, figure.buffer, {
      kind: wholePage(figure.key) ? "page-image" : "embedded-image",
      pageNo: figure.pageNo,
      mime: figure.mime,
      sourceRef: figure.key,
    }).catch(() => null);
    if (asset) {
      asset = { ...asset, id: `${asset.id}-${figure.key.replace(/[^a-z0-9]+/gi, "-").slice(-48)}` };
      assets.push(asset);
    }
  }
  if (!isOcrableImage(figure.mime)) builder.warn("vector-image-not-read", figure.key);
  builder.appendAfter(position, {
    type: "figure",
    pageNo: figure.pageNo,
    bbox: figure.bbox,
    content: figure.caption ?? "",
    confidence: 1,
    source: { method: isOcrableImage(figure.mime) ? "ocr" : "native", nativeRef: figure.key, ...(asset ? { assetId: asset.id } : {}) },
  });
  const page = wholePage(figure.key) ? builder.pages.find((item) => item.pageNo === figure.pageNo) : undefined;
  if (page) {
    page.imageAssetId = asset?.id ?? null;
    page.renderStatus = asset ? "completed" : "not-run";
  }
  if (!isOcrableImage(figure.mime)) return;
  if (!input.ocr) {
    builder.warn("local-ocr-unavailable", figure.key);
    return;
  }
  const reading = await recognizeFigure(input.ocr, figure.buffer, extensionOfMime(figure.mime), {
    key: figure.key,
    pageNo: figure.pageNo,
    // 图片文件的“页”就是图自己，尺寸识别完才知道。
    pageBox: figure.bbox ?? (figure.key === "image" ? "image" : null),
    caption: figure.caption,
  }, builder, position);
  if (reading.characters === 0) builder.warn("ocr-empty", figure.key);
  if (page) {
    // PDF 的页保持它自己的尺寸（点）。图片文件的页就是图，尺寸是像素。
    if (figure.key === "image") {
      page.width = reading.width;
      page.height = reading.height;
    }
    page.ocrStatus = reading.characters > 0 ? "completed" : "failed";
  }
}
