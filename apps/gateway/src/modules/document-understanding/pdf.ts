import {
  extractImages,
  extractTextItems,
  getDocumentProxy,
  getResolvedPDFJS,
  renderPageAsImage,
  type StructuredTextItem,
} from "unpdf";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { storeDocumentAsset } from "./assets.js";
import { markdownTable } from "./readers/builder.js";
import { mergeCloseCells, reconstructTables, type PositionedLine } from "./readers/tabular.js";
import type {
  CanonicalDocumentAsset,
  CanonicalDocumentBlock,
  CanonicalDocumentPage,
  CanonicalDocumentTable,
} from "./types.js";

// unpdf 默认把 cMapUrl 解析成 file:// URL，但它在 Node 里两条路径都走不通：
// 内置 serverless 构建用 fetch（不支持 file://），官方 Node 构建又把 file://
// 字符串直接交给 fs.readFile（只认 URL 对象）——结果是 CJK 非嵌入字体解析
// 报 “Ensure that the cMapUrl API parameter is provided” 且文本抽取为空。
// 这里指向本地 pdfjs-dist 静态目录的普通磁盘路径（fs 直读），解析/抽取/渲染共用。
const requirePdfjs = createRequire(import.meta.url);
const pdfjsRoot = dirname(requirePdfjs.resolve("pdfjs-dist/package.json"));
export const PDFJS_STATIC_FILES = {
  cMapUrl: `${join(pdfjsRoot, "cmaps")}/`,
  cMapPacked: true,
  standardFontDataUrl: `${join(pdfjsRoot, "standard_fonts")}/`,
} as const;

export type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;

/** 打开文档并挂上 CJK 字体静态资源；调用方负责 destroy。 */
export async function openPdfDocument(bytes: Uint8Array): Promise<PdfDocument> {
  return getDocumentProxy(bytes, PDFJS_STATIC_FILES);
}

export async function destroyPdfDocument(pdf: PdfDocument): Promise<void> {
  const destroy = (pdf as unknown as { destroy?: () => Promise<void> }).destroy;
  if (destroy) await destroy.call(pdf);
}

interface PositionedTextItem extends StructuredTextItem {
  bbox: [number, number, number, number];
}

export interface NativePdfResult {
  pages: CanonicalDocumentPage[];
  blocks: CanonicalDocumentBlock[];
  /** 文字层里对齐成行列的表格。按位置认出来的，不带格线信息。 */
  tables: CanonicalDocumentTable[];
  markdown: string;
  /** 每一页各自的整份文字，带页码行。下标是页码减一。 */
  pageMarkdown: string[];
}

/** PDF 里的一张图：在页上的位置。 */
export interface PdfImagePlacement {
  pageNo: number;
  /** 页面上的位置，点坐标，原点左上。 */
  bbox: [number, number, number, number];
  width: number;
  height: number;
  objectId: string;
}

/** 要拿去识别的一张图。 */
export interface PdfFigure extends PdfImagePlacement {
  key: string;
  png: Buffer;
}

const MAX_ASSETS_PER_DOCUMENT = 200;
const MAX_IMAGE_PIXELS = 40_000_000;
/** 把一页的文字碎块按行归拢，一行里挨得近的碎块拼成格。 */
function positionedLines(items: StructuredTextItem[], pageHeight: number): Array<PositionedLine & { fontSize: number }> {
  const positioned: PositionedTextItem[] = items
    .filter((item) => item.str.trim().length > 0)
    .map((item) => {
      const top = pageHeight - item.y - item.height;
      const bbox: [number, number, number, number] = [item.x, top, item.x + item.width, top + item.height];
      return { ...item, bbox };
    })
    .sort((left, right) => left.bbox[1] - right.bbox[1] || left.bbox[0] - right.bbox[0]);
  const rows: PositionedTextItem[][] = [];
  for (const item of positioned) {
    const row = rows.at(-1);
    const anchor = row?.[0];
    const tolerance = Math.max(2, Math.min(item.height, anchor?.height ?? item.height) * 0.5);
    if (!row || !anchor || Math.abs(item.bbox[1] - anchor.bbox[1]) > tolerance) rows.push([item]);
    else row.push(item);
  }
  return rows.map((row) => ({
    cells: mergeCloseCells(row.map((item) => ({
      x0: item.bbox[0], y0: item.bbox[1], x1: item.bbox[2], y1: item.bbox[3], text: item.str.trim(),
    }))),
    y0: Math.min(...row.map((item) => item.bbox[1]!)),
    y1: Math.max(...row.map((item) => item.bbox[3]!)),
    fontSize: Math.max(...row.map((item) => item.fontSize ?? 0)),
  }));
}

function lineBlocks(
  lines: Array<PositionedLine & { fontSize: number }>,
  pageNo: number,
  readingOrderStart: number,
  medianFontSize: number,
): CanonicalDocumentBlock[] {
  return lines.map((line, index) => {
    const readingOrder = readingOrderStart + index + 1;
    return {
      id: `block-${readingOrder}`,
      // 同一页里字号比中位数大 35% 以上的算标题。
      type: medianFontSize > 0 && line.fontSize >= medianFontSize * 1.35 ? "heading" : "paragraph",
      pageNo,
      bbox: [Math.min(...line.cells.map((cell) => cell.x0)), line.y0, Math.max(...line.cells.map((cell) => cell.x1)), line.y1] as [number, number, number, number],
      readingOrder,
      content: line.cells.map((cell) => cell.text).join(" "),
      confidence: 1,
      source: { method: "text-layer", nativeRef: `pdf:page:${pageNo}:line:${index + 1}` },
    };
  });
}

/** PDF 的文字层：每行一块，带页码和位置。同一页上排成行列的文字认成表格。 */
export async function parsePdfNative(buffer: Buffer): Promise<NativePdfResult> {
  const pdf = await openPdfDocument(new Uint8Array(buffer));
  try {
    const extracted = await extractTextItems(pdf);
    const pages: CanonicalDocumentPage[] = [];
    const blocks: CanonicalDocumentBlock[] = [];
    const tables: CanonicalDocumentTable[] = [];
    const markdownPages: string[] = [];
    for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex += 1) {
      const pageNo = pageIndex + 1;
      const page = await pdf.getPage(pageNo);
      const viewport = page.getViewport({ scale: 1 });
      const lines = positionedLines(extracted.items[pageIndex] ?? [], viewport.height);
      const fontSizes = lines.map((line) => line.fontSize).filter((size) => size > 0).sort((left, right) => left - right);
      const pageBlocks = lineBlocks(lines, pageNo, blocks.length, fontSizes[Math.floor(fontSizes.length / 2)] ?? 0);
      blocks.push(...pageBlocks);
      const characterCount = pageBlocks.reduce((total, block) => total + block.content.replace(/\s/g, "").length, 0);
      const found = reconstructTables(lines);
      const startingAt = new Map<number, CanonicalDocumentTable>();
      for (const foundTable of found) {
        const number = tables.length + 1;
        const nativeRef = `pdf:page:${pageNo}:table:${String(number)}`;
        const table: CanonicalDocumentTable = {
          id: `table-${String(number)}`,
          pageNo,
          bbox: foundTable.bbox,
          cells: foundTable.cells.flatMap((cell) => (cell ? [{
            ...cell,
            nativeRef: `${nativeRef}:r${String(cell.row + 1)}c${String(cell.column + 1)}`,
          }] : [])),
          confidence: 0.8,
          source: { method: "text-layer", nativeRef },
          headerRow: 0,
          firstLine: foundTable.lines[0]! + 1,
        };
        tables.push(table);
        startingAt.set(foundTable.lines[0]!, table);
      }
      pages.push({
        pageNo,
        width: viewport.width,
        height: viewport.height,
        imageAssetId: null,
        renderStatus: "not-run",
        textLayerStatus: pageBlocks.length === 0 ? "absent" : characterCount < 16 ? "low-confidence" : "present",
        ocrStatus: pageBlocks.length > 0 && characterCount >= 16 ? "not-needed" : "not-run",
      });
      // 整份文字里，表格所在的那几行换成一张表，不再逐行写。
      const inTables = new Set(found.flatMap((item) => item.lines));
      const parts: string[] = [];
      pageBlocks.forEach((block, index) => {
        const table = startingAt.get(index);
        if (table) parts.push(markdownTable(table).join("\n"));
        else if (!inTables.has(index)) parts.push(block.content);
      });
      markdownPages.push(`## 第 ${pageNo} 页${parts.length > 0 ? `\n\n${parts.join("\n\n")}` : ""}`);
    }
    return { pages, blocks, tables, markdown: markdownPages.join("\n\n"), pageMarkdown: markdownPages };
  } finally {
    await destroyPdfDocument(pdf);
  }
}

export async function renderPdfPage(buffer: Buffer, pageNo: number, width = 1_800): Promise<Buffer> {
  // 先用静态资源参数开文档再传 proxy，绕开 renderPageAsImage(bytes) 内部
  // 走 unpdf 默认（坏掉的 file:// cMapUrl）的问题。
  const pdf = await openPdfDocument(new Uint8Array(buffer));
  try {
    const rendered = await renderPageAsImage(pdf, pageNo, {
      width,
      canvasImport: () => import("@napi-rs/canvas"),
    });
    return Buffer.from(rendered);
  } finally {
    await destroyPdfDocument(pdf);
  }
}

export async function storePageAsset(
  dataDir: string,
  buffer: Buffer,
  pageNo: number,
): Promise<CanonicalDocumentAsset> {
  const asset = await storeDocumentAsset(dataDir, buffer, {
    kind: "page-image",
    pageNo,
    mime: "image/png",
    sourceRef: `pdf-page-${pageNo}.png`,
  });
  return { ...asset, id: `asset-page-${pageNo}-${asset.contentHash!.slice(0, 12)}` };
}

function rgbaOf(data: Uint8ClampedArray, channels: 1 | 3 | 4): Uint8ClampedArray {
  if (channels === 4) return data;
  const rgba = new Uint8ClampedArray((data.length / channels) * 4);
  for (let source = 0, target = 0; source < data.length; source += channels, target += 4) {
    const first = data[source] ?? 0;
    rgba[target] = first;
    rgba[target + 1] = channels === 1 ? first : data[source + 1] ?? 0;
    rgba[target + 2] = channels === 1 ? first : data[source + 2] ?? 0;
    rgba[target + 3] = 255;
  }
  return rgba;
}

export async function extractPdfAssets(buffer: Buffer, dataDir: string): Promise<CanonicalDocumentAsset[]> {
  const pdf = await openPdfDocument(new Uint8Array(buffer));
  const assets: CanonicalDocumentAsset[] = [];
  try {
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
      const images = await extractImages(pdf, pageNo);
      for (const [index, image] of images.entries()) {
        if (assets.length >= MAX_ASSETS_PER_DOCUMENT) return assets;
        if (image.width * image.height > MAX_IMAGE_PIXELS) continue;
        const canvas = createCanvas(image.width, image.height);
        canvas.getContext("2d").putImageData(
          new ImageData(rgbaOf(image.data, image.channels), image.width, image.height),
          0,
          0,
        );
        const png = await canvas.encode("png");
        const asset = await storeDocumentAsset(dataDir, png, {
          kind: "embedded-image",
          pageNo,
          mime: "image/png",
          sourceRef: `pdf:page:${pageNo}:image:${image.key || index + 1}.png`,
        });
        assets.push({ ...asset, id: `${asset.id}-page-${pageNo}-${index + 1}` });
      }
    }
    return assets;
  } finally {
    await destroyPdfDocument(pdf);
  }
}

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** 两个仿射矩阵相乘，写法同 PDF 的 cm。 */
function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/**
 * 每一页上画了哪些图、画在哪里。
 * 顺着页面的绘图指令走一遍，记下画图那一刻的变换矩阵。PDF 的图总是画在单位正方形上，
 * 矩阵把这个正方形变成页面上的位置。
 */
export async function pdfImagePlacements(pdf: PdfDocument, pageNo: number): Promise<PdfImagePlacement[]> {
  const page = await pdf.getPage(pageNo);
  const viewport = page.getViewport({ scale: 1 });
  const operators = await page.getOperatorList();
  const { OPS } = (await getResolvedPDFJS()) as unknown as { OPS: Record<string, number | undefined> };
  const names = ["save", "restore", "transform", "paintImageXObject", "paintInlineImageXObject", "paintImageMaskXObject", "paintFormXObjectBegin", "paintFormXObjectEnd"];
  if (names.some((name) => OPS[name] === undefined)) return [];
  const code = Object.fromEntries(names.map((name) => [OPS[name], name])) as Record<number, string>;
  const placements: PdfImagePlacement[] = [];
  const stack: Matrix[] = [];
  let current: Matrix = IDENTITY;
  operators.fnArray.forEach((fn, index) => {
    const args = operators.argsArray[index] ?? [];
    const name = code[fn as number];
    if (name === "save") stack.push(current);
    else if (name === "restore") current = stack.pop() ?? IDENTITY;
    else if (name === "transform" || name === "paintFormXObjectBegin") {
      if (name === "paintFormXObjectBegin") stack.push(current);
      const matrix = name === "transform" ? args : args[0];
      if (Array.isArray(matrix) && matrix.length === 6) current = multiply(current, matrix.map(Number) as Matrix);
    } else if (name === "paintFormXObjectEnd") current = stack.pop() ?? current;
    else if (name) {
      const xs = [current[4], current[4] + current[0], current[4] + current[0] + current[2], current[4] + current[2]];
      const ys = [current[5], current[5] + current[1], current[5] + current[1] + current[3], current[5] + current[3]];
      placements.push({
        pageNo,
        bbox: [Math.min(...xs), viewport.height - Math.max(...ys), Math.max(...xs), viewport.height - Math.min(...ys)],
        width: 0,
        height: 0,
        objectId: String(args[0] ?? `inline:${String(index)}`),
      });
    }
  });
  return placements;
}

/**
 * 页面上够大的图，取出像素转成 PNG，给文字识别用。
 * 面积不到页面 areaRatio 的不取（图标和点缀）。
 */
export async function extractPdfFigures(pdf: PdfDocument, pageNo: number, areaRatio = 0.02): Promise<PdfFigure[]> {
  const page = await pdf.getPage(pageNo);
  const viewport = page.getViewport({ scale: 1 });
  const figures: PdfFigure[] = [];
  const objectStore = page.objs as unknown as ObjectStore;
  const commonStore = page.commonObjs as unknown as ObjectStore;
  for (const placement of await pdfImagePlacements(pdf, pageNo)) {
    const [x0, y0, x1, y1] = placement.bbox;
    if (placement.objectId.startsWith("inline:") || Math.abs(x1 - x0) * Math.abs(y1 - y0) < areaRatio * viewport.width * viewport.height) continue;
    const object = objectStore.has(placement.objectId) ? objectStore.get(placement.objectId) : commonStore.has(placement.objectId) ? commonStore.get(placement.objectId) : null;
    const decoded = decodeImage(object);
    if (!decoded) continue;
    figures.push({
      ...placement,
      width: decoded.width,
      height: decoded.height,
      key: `pdf:page:${String(pageNo)}:image:${String(figures.length + 1)}`,
      png: decoded.png,
    });
  }
  return figures;
}

interface ObjectStore {
  has(id: string): boolean;
  get(id: string): unknown;
}

function decodeImage(object: unknown): { width: number; height: number; png: Buffer } | null {
  if (!object || typeof object !== "object") return null;
  const image = object as { width?: unknown; height?: unknown; data?: unknown; bitmap?: unknown };
  const width = Number(image.width ?? 0);
  const height = Number(image.height ?? 0);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > MAX_IMAGE_PIXELS) return null;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  try {
    const data = image.data;
    if (data && (data instanceof Uint8ClampedArray || data instanceof Uint8Array) && data.length >= width * height * 3) {
      context.putImageData(new ImageData(rgbaOf(data as Uint8ClampedArray, data.length >= width * height * 4 ? 4 : 3), width, height), 0, 0);
    } else if (image.bitmap && typeof image.bitmap === "object") {
      context.drawImage(image.bitmap as never, 0, 0, width, height);
    } else {
      return null;
    }
    return { width, height, png: Buffer.from(canvas.encodeSync("png")) };
  } catch {
    return null;
  }
}

