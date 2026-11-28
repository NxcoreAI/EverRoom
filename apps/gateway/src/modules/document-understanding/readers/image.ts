import type { ReaderBuilder } from "./builder.js";
import type { CanonicalDocumentBlock, CanonicalDocumentTableCell } from "../types.js";
import type { LocalOcr, LocalOcrLine, LocalOcrResult } from "../../../infrastructure/local-ocr.js";
import { joinTextRuns, reconstructTables, type PositionedLine } from "./tabular.js";

/** 两行字的竖向中心差超过行高的这个倍数，算两行。 */
const ROW_GAP_RATIO = 0.7;

type OcrCell = LocalOcrLine & { x0: number; y0: number; x1: number; y1: number };

export interface OcrReading {
  rows: number;
  tables: number;
  /** 认出了多少字。进了表的也算。 */
  characters: number;
  /** 图的像素尺寸。 */
  width: number;
  height: number;
}

export interface OcrTarget {
  /** 定位前缀，例如 pptx:slide:3:image:1。 */
  key: string;
  pageNo: number | null;
  /**
   * 这张图所在的“页”的范围：图在页上的位置（点坐标），整页识别时是整页，图片文件就是图自己。
   * 给了，识别出的位置就换算成页上的坐标；没给（Word、PPT 里的图没有页坐标），只记图内的比例位置。
   */
  pageBox: [number, number, number, number] | "image" | null;
  caption: string | null;
}

/**
 * 对一张图做文字识别，结果补进阅读顺序里 after 那一项的后面。
 *
 * 识别出来的是一行一行的字。先按视觉上的行归拢（同一行里的几块从左到右拼成一行），
 * 再从行里认表格。每一行、每一格都能回到图上的位置。
 */
export async function recognizeFigure(
  ocr: LocalOcr,
  image: Buffer,
  extension: string,
  target: OcrTarget,
  builder: ReaderBuilder,
  after: number,
): Promise<OcrReading> {
  let result: LocalOcrResult;
  try {
    result = await ocr.recognizeBuffer(image, extension);
  } catch {
    builder.warn("ocr-failed", target.key);
    return { rows: 0, tables: 0, characters: 0, width: 0, height: 0 };
  }
  const lines: OcrCell[] = result.lines
    .map((line) => ({
      ...line,
      x0: line.box.x * result.width,
      y0: line.box.y * result.height,
      x1: (line.box.x + line.box.width) * result.width,
      y1: (line.box.y + line.box.height) * result.height,
    }))
    .filter((line) => line.text && line.x1 > line.x0)
    .sort((left, right) => left.y0 - right.y0 || left.x0 - right.x0);
  const rows: Array<{ cells: OcrCell[]; y0: number; y1: number }> = [];
  for (const line of lines) {
    const row = rows.at(-1);
    const height = Math.max(line.y1 - line.y0, 1);
    const last = row?.cells.at(-1);
    const sameRow = row && last && Math.abs((line.y0 + line.y1) / 2 - (row.y0 + row.y1) / 2) < ROW_GAP_RATIO * Math.max(height, row.y1 - row.y0);
    if (sameRow && last) {
      // 同一行里从左到右排好。
      if (line.x0 >= last.x0) row.cells.push(line);
      else row.cells.splice(row.cells.findIndex((cell) => cell.x0 > line.x0), 0, line);
      row.y0 = Math.min(row.y0, line.y0);
      row.y1 = Math.max(row.y1, line.y1);
    } else {
      rows.push({ cells: [line], y0: line.y0, y1: line.y1 });
    }
  }
  const placed: PositionedLine[] = rows.map((row) => ({
    y0: row.y0,
    y1: row.y1,
    cells: row.cells.map((cell) => ({ x0: cell.x0, y0: cell.y0, x1: cell.x1, y1: cell.y1, text: cell.text })),
  }));
  const tables = reconstructTables(placed);
  const inTables = new Set(tables.flatMap((table) => table.lines));
  // 认出多少字：进了表的也算，不然一张全是表的图会被当成什么都没认出来。
  const characters = rows.reduce((total, row) => total + row.cells.reduce((sum, cell) => sum + cell.text.length, 0), 0);
  const toBox = (box: [number, number, number, number]): CanonicalDocumentBlock["bbox"] => {
    const pageBox: [number, number, number, number] | null = target.pageBox === "image"
      ? [0, 0, result.width, result.height]
      : target.pageBox;
    if (!pageBox) return null;
    const width = Math.max(result.width, 1);
    const height = Math.max(result.height, 1);
    return [
      pageBox[0] + (box[0] / width) * (pageBox[2] - pageBox[0]),
      pageBox[1] + (box[1] / height) * (pageBox[3] - pageBox[1]),
      pageBox[0] + (box[2] / width) * (pageBox[2] - pageBox[0]),
      pageBox[1] + (box[3] / height) * (pageBox[3] - pageBox[1]),
    ];
  };
  rows.forEach((row, rowIndex) => {
    if (inTables.has(rowIndex)) return;
    const text = row.cells.map((cell) => cell.text).reduce((left, right) => joinTextRuns(left, right));
    if (!text) return;
    const imageBox = boxOf(row.cells);
    builder.appendAfter(after, {
      type: "paragraph",
      pageNo: target.pageNo,
      bbox: toBox(imageBox),
      content: text,
      confidence: Math.min(1, row.cells.reduce((total, cell) => total + cell.confidence, 0) / row.cells.length),
      source: { method: "ocr", nativeRef: `${target.key}:row:${String(rowIndex + 1)}`, imageBox: normalize(imageBox, result) },
    });
  });
  tables.forEach((table, tableIndex) => {
    const prefix = `${target.key}:table:${String(tableIndex + 1)}`;
    const cells: CanonicalDocumentTableCell[] = table.cells.flatMap((cell) => (cell.bbox
      ? [{ ...cell, nativeRef: `${prefix}:r${String(cell.row + 1)}c${String(cell.column + 1)}`, bbox: toBox(cell.bbox) }]
      : []));
    builder.appendTableAfter(after, {
      pageNo: target.pageNo,
      bbox: null,
      cells,
      confidence: 0.7,
      source: { method: "ocr", nativeRef: prefix },
      headerRow: 0,
    });
  });
  return { rows: rows.length, tables: tables.length, characters, width: result.width, height: result.height };
}

function boxOf(cells: OcrCell[]): [number, number, number, number] {
  return [
    Math.min(...cells.map((cell) => cell.x0)),
    Math.min(...cells.map((cell) => cell.y0)),
    Math.max(...cells.map((cell) => cell.x1)),
    Math.max(...cells.map((cell) => cell.y1)),
  ];
}

/** 图内的位置，比例，0 到 1，原点在左上角。 */
function normalize(box: [number, number, number, number], result: LocalOcrResult): [number, number, number, number] {
  return [
    box[0] / Math.max(result.width, 1), box[1] / Math.max(result.height, 1),
    box[2] / Math.max(result.width, 1), box[3] / Math.max(result.height, 1),
  ];
}
