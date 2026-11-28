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
      const table = buildTable(lines, index, end);
      if (table) tables.push(table);
    }
    index = end + 1;
  }
  return tables;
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
  members.forEach((line, rowIndex) => {
    for (const cell of line.cells) {
      // 落在格子里面的边界有几条，这个格就横跨几列。格的中心在哪几条边界的右边，就在第几列。
      const center = (cell.x0 + cell.x1) / 2;
      const inside = boundaries.filter(([a, b]) => a > cell.x0 + 1 && b < cell.x1 - 1).length;
      const column = boundaries.filter(([a, b]) => (a + b) / 2 < center).length;
      const columnSpan = inside + 1;
      cells.push({ row: rowIndex, column, rowSpan: 1, columnSpan, content: cell.text, bbox: [cell.x0, cell.y0, cell.x1, cell.y1] });
      for (let span = 0; span < columnSpan; span += 1) {
        filled.set(`${String(rowIndex)}:${String(column + span)}`, 1);
      }
      left = Math.min(left, cell.x0);
      top = Math.min(top, cell.y0);
      right = Math.max(right, cell.x1);
      bottom = Math.max(bottom, cell.y1);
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
