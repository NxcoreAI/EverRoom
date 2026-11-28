import ExcelJS from "exceljs";
import type JSZip from "jszip";
import type { ReaderBuilder } from "./builder.js";
import {
  chartSentences,
  isOcrableImage,
  loadZip,
  mimeOfPath,
  parseChartXml,
  readRelationships,
  resolvePartPath,
  zipEntryBytes,
  zipText,
} from "./ooxml.js";

const MAX_CELLS_PER_SHEET = 60_000;

/**
 * Excel：每个工作表一张表。按单元格地址定位，按显示的格式取数（58.3% 不读成 0.583），
 * 公式没有存结果的格子记成“没算出”。工作表里的图和图表也读。
 */
export async function readXlsx(buffer: Buffer, builder: ReaderBuilder): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const load = workbook.xlsx.load.bind(workbook.xlsx) as unknown as (data: Uint8Array) => Promise<ExcelJS.Workbook>;
  await load(buffer);
  const zip = await loadZip(buffer);
  const sheetParts = await sheetPartPaths(zip);
  const uncomputedFormula = { count: 0 };

  let sheetIndex = 0;
  workbook.eachSheet((sheet) => {
    sheetIndex += 1;
    const firstRow = firstRowNumberOf(sheet);
    const firstColumn = firstColumnNumberOf(sheet);
    const prefix = `xlsx:sheet:${String(sheetIndex)}`;
    const cells: Parameters<ReaderBuilder["table"]>[0]["cells"] = [];
    let count = 0;
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber < firstRow) return;
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (count >= MAX_CELLS_PER_SHEET || cell.isMerged && cell.master.address !== cell.address) return;
        const content = cellContent(cell, uncomputedFormula);
        if (content === "") return;
        count += 1;
        cells.push({
          row: rowNumber - firstRow,
          column: colNumber - firstColumn,
          content,
          nativeRef: `${prefix}:${cell.address}`,
        });
      });
    });
    if (cells.length > 0) {
      builder.table({ sheetName: sheet.name, hidden: sheet.state !== "visible", nativeRef: prefix, cells });
    } else {
      builder.warn("sheet-empty", sheet.name);
    }
  });
  if (uncomputedFormula.count > 0) builder.warn("formula-without-result", String(uncomputedFormula.count));

  // 工作表里的图和图表：经绘图部件找到它们属于哪张表。
  const sheetNames = workbook.worksheets.map((sheet) => sheet.name);
  for (const [index, part] of sheetParts.entries()) {
    const sheetName = sheetNames[index];
    if (!sheetName) continue;
    const sheetRelations = await readRelationships(zip, `${part}.rels`);
    for (const relation of sheetRelations.values()) {
      if (!relation.type.endsWith("/drawing")) continue;
      const drawingPath = resolvePartPath(part, relation.target);
      const drawingRelations = await readRelationships(zip, `xl/drawings/_rels/${drawingPath.split("/").pop()!}.rels`);
      let imageCount = 0;
      let chartCount = 0;
      for (const drawingRelation of drawingRelations.values()) {
        const targetPath = resolvePartPath(drawingPath, drawingRelation.target);
        if (drawingRelation.type.endsWith("/image")) {
          const data = await zipEntryBytes(zip, targetPath);
          if (!data) continue;
          imageCount += 1;
          const mime = mimeOfPath(targetPath);
          builder.figure({
            key: `xlsx:sheet:${String(index + 1)}:image:${String(imageCount)}`,
            buffer: data,
            mime,
            caption: `工作表“${sheetName}”里的图`,
          });
          if (!isOcrableImage(mime)) builder.warn("vector-image-not-read", targetPath);
        } else if (drawingRelation.type.endsWith("/chart")) {
          chartCount += 1;
          const xml = await zipText(zip, targetPath);
          const sentences = xml ? chartSentences(parseChartXml(xml)) : "";
          if (sentences) {
            builder.block("chart", sentences, { nativeRef: `xlsx:sheet:${String(index + 1)}:chart:${String(chartCount)}` });
          }
        }
      }
    }
  }
}

/** workbook.xml 里每张表的部件路径，按表的工作簿顺序。 */
async function sheetPartPaths(zip: JSZip): Promise<string[]> {
  const workbook = await zipText(zip, "xl/workbook.xml");
  const relations = await readRelationships(zip, "xl/_rels/workbook.xml.rels");
  if (!workbook) return [];
  const paths: string[] = [];
  for (const match of workbook.matchAll(/<(?:[\w.-]*:)?sheet\b[\s\S]*?>/g)) {
    const id = /(?:[\w.-]*:)?id\s*=\s*["']([^"']+)["']/.exec(match[0])?.[1];
    const target = id ? relations.get(id)?.target : undefined;
    if (target) paths.push(resolvePartPath("xl/workbook.xml", target));
  }
  return paths;
}

function firstRowNumberOf(sheet: ExcelJS.Worksheet): number {
  let first = 0;
  sheet.eachRow({ includeEmpty: false }, (_row, rowNumber) => {
    if (first === 0) first = rowNumber;
  });
  return first;
}

function firstColumnNumberOf(sheet: ExcelJS.Worksheet): number {
  let first = Number.MAX_SAFE_INTEGER;
  sheet.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (_cell, colNumber) => {
      if (colNumber < first) first = colNumber;
    });
  });
  return first === Number.MAX_SAFE_INTEGER ? 1 : first;
}

function cellContent(cell: ExcelJS.Cell, uncomputed: { count: number }): string {
  const value = cell.value;
  if (value === null || value === undefined) return "";
  const percentFormat = /^([^%]*%)$/.exec(cell.numFmt ?? "")?.[1];
  if (cell.type === ExcelJS.ValueType.Formula) {
    // 公式没有存结果：Excel 和 WPS 存盘时会存，程序生成的文件不一定有。记成没算出，不当成空白。
    const result = cell.result;
    if (result === undefined || result === null || result === "") {
      uncomputed.count += 1;
      return "";
    }
    if (result instanceof Date) return formatDate(result);
    if (typeof result === "number") return percentFormat ? formatPercent(result, percentFormat) : String(result);
    if (typeof result === "string") return result.trim();
    const error = (result as { error?: unknown } | null | undefined)?.error;
    return error === undefined || error === null ? "" : String(error);
  }
  if (typeof value === "number") return percentFormat ? formatPercent(value, percentFormat) : String(value);
  if (typeof value === "string") return value.trim();
  if (value instanceof Date) return formatDate(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if ("richText" in value) return value.richText.map((part) => part.text).join("").trim();
  if ("hyperlink" in value) return String(value.text ?? "").trim();
  if ("error" in value) return String(value.error ?? "");
  return "";
}

function formatPercent(value: number, format: string): string {
  const decimals = (format.split(".")[1]?.match(/0+/)?.[0] ?? "").length;
  return `${(value * 100).toFixed(decimals)}%`;
}

function formatDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return date.getUTCHours() + date.getUTCMinutes() + date.getUTCSeconds() === 0
    ? day
    : `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}
