import type { ReaderBuilder } from "./builder.js";
import type { CanonicalDocumentTableCell } from "../types.js";
import { decodeText } from "./html.js";

const MAX_BLOCKS = 40_000;

/** 纯文本：一行一块，行号就是文件里的行号。微信聊天记录导出、手机短信导出都是这种。 */
export function readPlainText(text: string, builder: ReaderBuilder, prefix: string): void {
  const lines = text.split(/\r?\n/);
  let blocks = 0;
  lines.forEach((line, index) => {
    const content = line.trim();
    if (!content) return;
    if (blocks >= MAX_BLOCKS) return;
    blocks += 1;
    builder.block("paragraph", content, { nativeRef: `${prefix}:line:${String(index + 1)}` });
  });
  if (blocks === 0) throw new Error("text_without_content");
}

/**
 * Markdown：标题、列表项、表格都认，位置记到行号。
 * 表格的每一格记到第几行第几列。
 */
export function readMarkdown(text: string, builder: ReaderBuilder, prefix: string): void {
  const lines = text.split(/\r?\n/);
  let paragraph: { start: number; lines: string[] } | null = null;
  let tableCount = 0;
  const flushParagraph = () => {
    if (paragraph && paragraph.lines.join("\n").trim()) {
      builder.block("paragraph", paragraph.lines.join("\n").trim(), {
        nativeRef: `${prefix}:line:${String(paragraph.start)}`,
      });
    }
    paragraph = null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      builder.block("heading", heading[2]!.trim(), { nativeRef: `${prefix}:line:${String(index + 1)}` });
      continue;
    }
    if (trimmed.startsWith("|")) {
      const end = closingLine(lines, index);
      if (end > index) {
        flushParagraph();
        tableCount += 1;
        builder.table({ nativeRef: `${prefix}:table:${String(tableCount)}`, cells: markdownTableCells(lines, index, end, `${prefix}:table:${String(tableCount)}`) });
        index = end;
        continue;
      }
    }
    if (/^[-*+]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed)) {
      flushParagraph();
      builder.block("list-item", trimmed.replace(/^[-*+]\s+/, ""), { nativeRef: `${prefix}:line:${String(index + 1)}` });
      continue;
    }
    if (!paragraph) paragraph = { start: index + 1, lines: [] };
    paragraph.lines.push(line);
  }
  flushParagraph();
  if (tableCount === 0 && !lines.some((line) => line.trim())) throw new Error("markdown_without_content");
}

/** 从第一行竖线开始，到表头下面那条分隔线为止的两行，加上后面连续的竖线行。 */
function closingLine(lines: string[], start: number): number {
  const next = lines[start + 1]?.trim() ?? "";
  if (!/^\|(?:\s*:?-+:?\s*\|)+$/.test(next)) return -1;
  let end = start + 1;
  while (end + 1 < lines.length && lines[end + 1]!.trim().startsWith("|")) end += 1;
  return end;
}

function markdownTableCells(lines: string[], start: number, end: number, tableRef: string): Array<CanonicalDocumentTableCell | null> {
  const cells: Array<CanonicalDocumentTableCell | null> = [];
  for (let index = start; index <= end; index += 1) {
    if (index === start + 1) continue;
    // 分隔线不占行：表头是第 1 行，它后面第几行就是第几行。
    splitRow(lines[index]!.trim()).forEach((content, column) => {
      const rowNumber = index <= start + 1 ? index - start + 1 : index - start;
      cells.push(content
        ? { row: rowNumber - 1, column, rowSpan: 1, columnSpan: 1, content, nativeRef: `${tableRef}:r${String(rowNumber)}c${String(column + 1)}` }
        : null);
    });
  }
  return cells;
}

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let value = "";
  for (let index = 1; index < line.length - 1; index += 1) {
    const char = line[index]!;
    if (char === "\\" && line[index + 1] === "|") {
      value += "|";
      index += 1;
    } else if (char === "|") {
      cells.push(value.trim());
      value = "";
    } else {
      value += char;
    }
  }
  cells.push(value.trim());
  return cells;
}

/**
 * CSV：整份文件是一张表。自动判断分隔符（逗号、制表符、分号）。行号就是文件里的行号。
 */
export function readCsv(text: string, builder: ReaderBuilder): void {
  const delimiter = detectDelimiter(text);
  const rows = parseDelimited(text, delimiter);
  const cells: Array<CanonicalDocumentTableCell | null> = [];
  rows.forEach((row, rowIndex) => {
    row.forEach((content, column) => {
      cells.push(content
        ? { row: rowIndex, column, rowSpan: 1, columnSpan: 1, content, nativeRef: `csv:table:1:r${String(rowIndex + 1)}c${String(column + 1)}` }
        : null);
    });
  });
  if (cells.every((cell) => cell === null)) throw new Error("csv_without_content");
  builder.table({ nativeRef: "csv:table:1", headerRow: 0, cells });
}

export function detectDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 8);
  const count = (delimiter: string) => sample.reduce((total, line) => total + (line.split(delimiter).length - 1), 0);
  const candidates = [["\t", count("\t")], [";", count(";")], [",", count(",")]] as const;
  const best = candidates.reduce((left, right) => (right[1] > left[1] ? right : left));
  return best[1] > 0 ? best[0] : ",";
}

export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  const pushCell = () => {
    row.push(cell.trim());
    cell = "";
  };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell === "") {
      quoted = true;
      continue;
    }
    if (char === delimiter) {
      pushCell();
      continue;
    }
    if (char === "\n") {
      pushCell();
      rows.push(row);
      row = [];
      continue;
    }
    if (char === "\r") continue;
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    pushCell();
    rows.push(row);
  }
  return rows.filter((line) => line.some((value) => value.length > 0));
}

/** 导出的 JSON：对象里的字段按“字段名、值”读，对象的数组读成一张表。位置记到字段的路径。 */
export function readJson(text: string, builder: ReaderBuilder): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 一行一个对象的导出文件（jsonl）。
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const items = lines.map((line) => { try { return JSON.parse(line) as unknown; } catch { return Symbol("invalid"); } });
    if (items.length === 0 || items.some((item) => typeof item === "symbol")) throw new Error("json_invalid");
    parsed = items;
  }
  let tableCount = 0;
  const walk = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      if (value.every((item) => item === null || typeof item !== "object")) {
        builder.block("paragraph", value.map((item) => scalarText(item)).join("、"), { nativeRef: `json:${path}` });
        return;
      }
      const rows = value.map((item) => (item && typeof item === "object" ? item as Record<string, unknown> : {}));
      const columns = ["#", ...[...new Set(rows.flatMap((row) => Object.keys(row)))]];
      tableCount += 1;
      const tableRef = `json:${path || "$"}:table:${String(tableCount)}`;
      const cells: Array<CanonicalDocumentTableCell | null> = columns.map((column, index) => ({
        row: 0, column: index, rowSpan: 1, columnSpan: 1, content: column, nativeRef: `${tableRef}:r1c${String(index + 1)}`,
      }));
      rows.forEach((row, rowIndex) => {
        columns.forEach((column, index) => {
          const content = column === "#" ? String(rowIndex + 1) : scalarText(row[column]);
          if (content) {
            cells.push({
              row: rowIndex + 1, column: index, rowSpan: 1, columnSpan: 1, content,
              nativeRef: `json:${path}[${String(rowIndex)}].${column}`,
            });
          }
        });
      });
      builder.table({ nativeRef: tableRef, headerRow: 0, cells });
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        const childPath = path ? `${path}.${key}` : key;
        if (child !== null && typeof child === "object") walk(child, childPath);
        else {
          const content = scalarText(child);
          if (content) builder.block("paragraph", `${key}：${content}`, { nativeRef: `json:${childPath}` });
        }
      }
      return;
    }
    const content = scalarText(value);
    if (content) builder.block("paragraph", content, { nativeRef: "json:$" });
  };
  walk(parsed, "");
  if (builder.size === 0) throw new Error("json_without_content");
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const MAX_XML_LEAVES = 30_000;
const XML_TOKEN = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([\w.:-]+)\s*>|<([\w.:-]+)([^<>]*?)(\/?)>|([^<]+)/g;

/** 导出的 XML：带文字的元素按“元素名：值”读。位置记到路径，同名元素带序号。 */
export function readXml(text: string, builder: ReaderBuilder): void {
  const stack: string[] = [];
  const seen = new Map<string, number>();
  let leaves = 0;
  const currentPath = (name?: string, index?: number) => [
    ...stack,
    ...(name ? [`${name}${index && index > 1 ? `[${String(index)}]` : ""}`] : []),
  ].join("/");
  for (const match of text.matchAll(XML_TOKEN)) {
    if (leaves >= MAX_XML_LEAVES) break;
    if (match[1] !== undefined) {
      pushLeaf(match[1] ?? "");
      continue;
    }
    if (match[2]) {
      stack.pop();
      continue;
    }
    if (match[3]) {
      const name = match[3].split(":").pop()!;
      const index = (seen.get(currentPath(name)) ?? 0) + 1;
      seen.set(currentPath(name), index);
      if (match[5] !== "/") stack.push(`${name}${index > 1 ? `[${String(index)}]` : ""}`);
      continue;
    }
    if (match[6]) pushLeaf(match[6]);
  }
  if (leaves === 0) throw new Error("xml_without_text");

  function pushLeaf(raw: string): void {
    const content = decodeEntities(raw).replace(/\s+/g, " ").trim();
    const path = stack.at(-1);
    if (!content || !path) return;
    leaves += 1;
    builder.block("paragraph", `${path.split("[")[0]}：${content}`, { nativeRef: `xml:${currentPath()}` });
  }
}

export function readTextBytes(buffer: Buffer, kind: "text" | "markdown" | "csv" | "json" | "xml", builder: ReaderBuilder): void {
  const text = decodeText(buffer);
  if (kind === "text") readPlainText(text, builder, "text");
  else if (kind === "markdown") readMarkdown(text, builder, "md");
  else if (kind === "csv") readCsv(text, builder);
  else if (kind === "json") readJson(text, builder);
  else readXml(text, builder);
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, entity: string) => {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (entity in named) return named[entity]!;
    const code = entity.startsWith("#x") ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    try {
      return String.fromCodePoint(code);
    } catch {
      return whole;
    }
  });
}
