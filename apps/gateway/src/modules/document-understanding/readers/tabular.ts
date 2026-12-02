import type { CanonicalDocumentTableCell } from "../types.js";

export interface PositionedCell {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
}

export interface PositionedLine {
  cells: PositionedCell[];
  y0: number;
  y1: number;
}

export interface ReconstructedTable {
  /** 占用的行在传入数组里的序号。 */
  lines: number[];
  cells: CanonicalDocumentTableCell[];
  columnCount: number;
  bbox: [number, number, number, number];
}

/** 两块文字之间的空当不到字高的这个倍数，算同一格里的词距。再宽就是两格。 */
const MERGE_GAP_EM = 0.3;
/** 空当不到字高的这个倍数，两块直接相连；到了就补一个空格。 */
const SPACE_GAP_EM = 0.22;
/** 这些符号前面不补空格。 */
const NO_SPACE_BEFORE = /^[，。；：、）】》」』”’！？％%·…—,.;:!?)\]}>]/;
/** 这些符号后面不补空格。 */
const NO_SPACE_AFTER = /[（【《「『“‘({[<+…]$/;

const MIN_TABLE_LINES = 3;
const MAX_CELL_TEXT = 30;
/** 表格里的格大多很短。平均字数超过它的，是正文。 */
const MAX_AVERAGE_CELL_TEXT = 8;

/** 两块文字拼起来中间要不要空格。gapEm 是它们之间空当相当于字高的倍数。 */
export function joinTextRuns(left: string, right: string, gapEm = 1): string {
  const head = left.replace(/\s+$/, "");
  const tail = right.replace(/^\s+/, "");
  if (!head || !tail) return head + tail;
  if (NO_SPACE_BEFORE.test(tail) || NO_SPACE_AFTER.test(head)) return head + tail;
  return gapEm >= SPACE_GAP_EM ? `${head} ${tail}` : head + tail;
}

/**
 * 把同一行里挨得近的碎块拼成一格。PDF 的文字常按字或按词切开。
 * 两块之间的空当不到字高的 0.3 倍算同一格（词距），更宽的算两格（表格的列间空当）。
 */
export function mergeCloseCells(cells: PositionedCell[]): PositionedCell[] {
  const sorted = [...cells].sort((left, right) => left.x0 - right.x0);
  const merged: PositionedCell[] = [];
  for (const cell of sorted) {
    const last = merged.at(-1);
    if (last) {
      const height = Math.max(last.y1 - last.y0, cell.y1 - cell.y0, 1);
      const overlap = Math.min(last.y1, cell.y1) - Math.max(last.y0, cell.y0);
      const gap = cell.x0 - last.x1;
      if (gap < MERGE_GAP_EM * height && overlap > 0.3 * height) {
        merged[merged.length - 1] = {
          x0: last.x0, y0: Math.min(last.y0, cell.y0), x1: Math.max(last.x1, cell.x1), y1: Math.max(last.y1, cell.y1),
          text: joinTextRuns(last.text, cell.text, gap / height),
        };
        continue;
      }
    }
    merged.push({ ...cell });
  }
  return merged.map((cell) => ({ ...cell, text: cell.text.replace(/\s+/g, " ").trim() })).filter((cell) => cell.text);
}

/**
 * 从排好位置的碎块里认出表格。
 *
 * 办法：表格的列和列之间有空当，这个空当在大多数行上都存在。把每一行里格与格之间的空当叠起来，
 * 被足够多的行同时盖住的那一段就是列边界。左右对齐都适用，不靠格线。
 * 正文不成表：格都短、至少三行、至少两列在一半以上的行里有内容，三条都满足才算。
 *
 * 适合 PDF 的文字层和图片识别出的行。
 */
export function reconstructTables(lines: PositionedLine[]): ReconstructedTable[] {
  const tables: ReconstructedTable[] = [];
  let index = 0;
  while (index < lines.length) {
    if (!isCandidate(lines[index]!)) {
      index += 1;
      continue;
    }
    let end = index;
    while (end + 1 < lines.length && isCandidate(lines[end + 1]!)) end += 1;
    if (end - index + 1 >= MIN_TABLE_LINES) {
      let table = buildTable(lines, index, end);
      // 上下紧挨着的行要是被识别连成了一块（整行一块，或者几格连成一块），也并进表里，再认一次列。
      for (;;) {
        const before = table && index > 0 && jammedInto(lines[index - 1]!, table) ? index - 1 : -1;
        const after = table && end + 1 < lines.length && jammedInto(lines[end + 1]!, table) ? end + 1 : -1;
        if (before < 0 && after < 0) break;
        const wider = buildTable(lines, before >= 0 ? before : index, after >= 0 ? after : end);
        if (!wider) break;
        table = wider;
        if (before >= 0) index = before;
        if (after >= 0) end = after;
      }
      if (table) tables.push(table);
    }
    index = end + 1;
  }
  return tables;
}

/** 这一行是不是表里的一行被识别连成了一块：横向和表重合，紧挨着表，格数比列少，拆得开。 */
function jammedInto(line: PositionedLine, table: ReconstructedTable): boolean {
  const [left, top, right, bottom] = table.bbox;
  const lineLeft = Math.min(...line.cells.map((cell) => cell.x0));
  const lineRight = Math.max(...line.cells.map((cell) => cell.x1));
  const overlap = Math.min(right, lineRight) - Math.max(left, lineLeft);
  if (overlap < 0.5 * (right - left)) return false;
  const height = Math.max(line.y1 - line.y0, 1);
  const gap = line.y0 > bottom ? line.y0 - bottom : top - line.y1;
  if (gap > 1.8 * height) return false;
  return line.cells.length < table.columnCount && line.cells.every((cell) => cell.text.length <= MAX_JAMMED_CELL_TEXT)
    && line.cells.some((cell) => (splitCellText(cell.text)?.length ?? 0) >= 2 || cell.text.length <= 12);
}

/** 连成一块的格里最多几个字。再长的是正文，不是表。 */
const MAX_JAMMED_CELL_TEXT = 60;

const NUMBER_RUN = /(?<![A-Za-z0-9.,%])\d[\d,]*(?:\.\d+)?\s*(?:年\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?|年|月|日|%|％|万亿元?|万元?|亿元?|家|个|人|倍|次|单|项|Q[1-4])?/gu;
const UNIT_TAIL = /^(?:万美元|亿美元|万港元|万元人民币|万元?|亿元?|人民币|美元|港元|家|个|人|倍)$/u;
const isNumberPart = (part: string): boolean => /^\d/u.test(part);

/**
 * 一格里挤了几格的内容时，按内容拆开。识别常把挨着的几格连成一块：
 * “营业收入（万元）6,210.0 9,870.0 12,345.6”“2023年2024年2025年”“毛利率 58.3%”。
 * 带句读的是正文，不拆。拆不出数字的也不拆。
 */
export function splitCellText(text: string): string[] | null {
  if (/[，。；：！？]/u.test(text)) return null;
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(NUMBER_RUN)) {
    const start = match.index!;
    const label = text.slice(last, start).replace(/^\s+|\s+$/gu, "");
    if (label) {
      // 紧跟在数字后面的短词是它的单位（“5 万 美元”），并到数字里。
      if (parts.length > 0 && UNIT_TAIL.test(label) && isNumberPart(parts.at(-1)!)) parts[parts.length - 1] = `${parts.at(-1)!}${label}`;
      else parts.push(label);
    }
    parts.push(match[0].replace(/\s+/gu, " ").trim());
    last = start + match[0].length;
  }
  const tail = text.slice(last).trim();
  if (tail) {
    if (parts.length > 0 && UNIT_TAIL.test(tail) && isNumberPart(parts.at(-1)!)) parts[parts.length - 1] = `${parts.at(-1)!}${tail}`;
    else parts.push(tail);
  }
  return parts.length >= 2 && parts.some(isNumberPart) ? parts : null;
}

/** 字的宽度估个比例：汉字一格，字母数字半格多一点。拆开的几格按它分原来的位置。 */
function textWeight(text: string): number {
  let weight = 0;
  for (const char of text) weight += /[\u2e80-\uffff]/u.test(char) ? 1 : char === " " ? 0.3 : 0.56;
  return Math.max(weight, 0.5);
}

function isCandidate(line: PositionedLine): boolean {
  if (line.cells.length < 2) return false;
  const lengths = line.cells.map((cell) => cell.text.length);
  return lengths.every((length) => length <= MAX_CELL_TEXT)
    && lengths.reduce((total, length) => total + length, 0) / lengths.length <= MAX_AVERAGE_CELL_TEXT;
}

function buildTable(lines: PositionedLine[], start: number, end: number): ReconstructedTable | null {
  const members = lines.slice(start, end + 1);
  const need = Math.max(2, Math.ceil(members.length * 0.6));
  const events: Array<[number, number]> = [];
  for (const line of members) {
    for (let cell = 0; cell + 1 < line.cells.length; cell += 1) {
      events.push([line.cells[cell]!.x1, 1], [line.cells[cell + 1]!.x0, -1]);
    }
  }
  const boundaries = coveredIntervals(events, need);
  if (boundaries.length === 0) return null;
  const columnCount = boundaries.length + 1;

  const cells: CanonicalDocumentTableCell[] = [];
  const filled = new Map<string, number>();
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  const columnAt = (x: number): number => boundaries.filter(([a, b]) => (a + b) / 2 < x).length;
  members.forEach((line, rowIndex) => {
    for (const cell of line.cells) {
      // 左边和右边各落在第几列，这个格就横跨这几列。
      const column = columnAt(cell.x0);
      const columnSpan = columnAt(cell.x1) - column + 1;
      left = Math.min(left, cell.x0);
      top = Math.min(top, cell.y0);
      right = Math.max(right, cell.x1);
      bottom = Math.max(bottom, cell.y1);
      // 横跨几列、里面挤了几格的内容：拆开，各归各列。拆出来的比列少时，说明放左边，数字靠右。
      const parts = columnSpan > 1 ? splitCellText(cell.text) : null;
      if (parts && parts.length <= columnSpan) {
        const placement: Array<{ part: string; column: number }> = [];
        const labels = parts.filter((part) => !isNumberPart(part));
        const numbers = parts.filter(isNumberPart);
        labels.forEach((part, offset) => placement.push({ part, column: column + offset }));
        numbers.forEach((part, offset) => placement.push({ part, column: column + columnSpan - numbers.length + offset }));
        const total = parts.reduce((sum, part) => sum + textWeight(part), 0);
        let cursor = cell.x0;
        const ordered = [...placement].sort((a, b) => a.column - b.column);
        ordered.forEach((entry) => {
          const end = cursor + ((cell.x1 - cell.x0) * textWeight(entry.part)) / total;
          cells.push({ row: rowIndex, column: entry.column, rowSpan: 1, columnSpan: 1, content: entry.part, bbox: [cursor, cell.y0, end, cell.y1] });
          filled.set(`${String(rowIndex)}:${String(entry.column)}`, 1);
          cursor = end;
        });
        continue;
      }
      cells.push({ row: rowIndex, column, rowSpan: 1, columnSpan, content: cell.text, bbox: [cell.x0, cell.y0, cell.x1, cell.y1] });
      for (let span = 0; span < columnSpan; span += 1) {
        filled.set(`${String(rowIndex)}:${String(column + span)}`, 1);
      }
    }
  });
  // 至少两列在一半以上的行里有内容。不然只是几段文字碰巧排在了一起。
  const solid = Array.from({ length: columnCount }, (_, column) => column).filter((column) => {
    let rows = 0;
    for (let row = 0; row < members.length; row += 1) {
      if (filled.has(`${String(row)}:${String(column)}`)) rows += 1;
    }
    return rows >= Math.max(2, members.length * 0.5);
  });
  if (solid.length < 2) return null;
  return { lines: members.map((_line, offset) => start + offset), cells, columnCount, bbox: [left, top, right, bottom] };
}

/** 被至少 need 段区间同时盖住的那些区间。 */
function coveredIntervals(events: Array<[number, number]>, need: number): Array<[number, number]> {
  events.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const covered: Array<[number, number]> = [];
  let coverage = 0;
  let start: number | null = null;
  let index = 0;
  while (index < events.length) {
    const x = events[index]![0];
    while (index < events.length && events[index]![0] === x) coverage += events[index++]![1];
    if (coverage >= need) {
      if (start === null) start = x;
    } else if (start !== null) {
      if (x > start + 0.5) covered.push([start, x]);
      start = null;
    }
  }
  return covered;
}
