import type {
  CanonicalDocumentBlock as Block,
  CanonicalDocumentPage,
  CanonicalDocumentTable,
  CanonicalDocumentTableCell,
} from "../types.js";

/** 读出来、等着做文字识别的一张图。 */
export interface ReaderFigure {
  /** 定位用的前缀，例如 pptx:slide:3:image:1。识别出的每一行后面接 :line:n。 */
  key: string;
  pageNo: number | null;
  buffer: Buffer;
  mime: string;
  /** 图在页上的位置（PDF 点坐标，原点左上）。别的格式没有。 */
  bbox: [number, number, number, number] | null;
  /** 图自己的宽高（像素）。没有页内位置时，识别结果按它换成比例。 */
  width: number | null;
  height: number | null;
  /** 图题，或者图前面最近的一句话。给识别结果当上下文。 */
  caption: string | null;
}

export interface ReaderWarning {
  code: string;
  detail?: string;
}

export interface TableCellInput {
  row: number;
  column: number;
  content: string;
  rowSpan?: number;
  columnSpan?: number;
  /** 这格在原文件里的位置，例如 xlsx:汇总!C2。 */
  nativeRef?: string;
  bbox?: [number, number, number, number] | null;
}

export interface TableInput {
  pageNo?: number | null;
  sheetName?: string | null;
  hidden?: boolean;
  /** 表在原文件里的位置，例如 docx:table:2。 */
  nativeRef?: string | null;
  /** 表头是第几行（从 0 数）。 */
  headerRow?: number;
  /** PDF：这张表从这一页的第几行开始（从 1 数）。 */
  firstLine?: number;
  bbox?: [number, number, number, number] | null;
  cells: Array<TableCellInput | null>;
}

export interface FigureInput {
  key: string;
  pageNo?: number | null;
  buffer: Buffer;
  mime: string;
  bbox?: [number, number, number, number] | null;
  width?: number | null;
  height?: number | null;
  caption?: string | null;
}

type Item =
  | { kind: "block"; block: Block; silent?: boolean }
  | { kind: "table"; table: CanonicalDocumentTable }
  | { kind: "figure"; figure: ReaderFigure }
  | { kind: "page"; pageNo: number; title: string | null }
  | { kind: "text"; text: string };

/**
 * 各种格式的读取器共用的攒结果的地方：块、表、图按阅读顺序排成一条，
 * 定稿时一次生成块编号和整份文字（Markdown）。
 */
export class ReaderBuilder {
  readonly pages: CanonicalDocumentPage[] = [];
  readonly warnings: ReaderWarning[] = [];
  private readonly items: Item[] = [];
  private readonly trailing: Array<{ item: Item; after: number }> = [];
  private tableCount = 0;
  private figureCount = 0;

  page(pageNo: number, input: Partial<CanonicalDocumentPage> = {}): void {
    if (this.pages.some((page) => page.pageNo === pageNo)) return;
    this.pages.push({
      pageNo,
      width: null,
      height: null,
      imageAssetId: null,
      renderStatus: "not-run",
      textLayerStatus: "present",
      ocrStatus: "not-needed",
      ...input,
    });
  }

  /** 整份文字里的一页分隔，PDF 和幻灯片用。 */
  pageMark(pageNo: number, title: string | null = null): void {
    this.items.push({ kind: "page", pageNo, title });
  }

  /** 返回这块在阅读顺序里的序号，后面补的内容可以指定排在它后面。 */
  block(
    type: Block["type"],
    content: string,
    input: {
      pageNo?: number | null; nativeRef: string; method?: Block["source"]["method"];
      bbox?: Block["bbox"]; assetId?: string; silent?: boolean;
    },
  ): number {
    this.items.push({
      kind: "block",
      ...(input.silent ? { silent: true } : {}),
      block: {
        id: "",
        type,
        pageNo: input.pageNo ?? null,
        bbox: input.bbox ?? null,
        readingOrder: 0,
        content,
        confidence: 1,
        source: { method: input.method ?? "native", nativeRef: input.nativeRef, ...(input.assetId ? { assetId: input.assetId } : {}) },
      },
    });
    return this.items.length - 1;
  }

  table(input: TableInput): CanonicalDocumentTable {
    this.tableCount += 1;
    const nativeRef = input.nativeRef ?? `table:${String(this.tableCount)}`;
    const cells: CanonicalDocumentTableCell[] = input.cells.flatMap((cell) => {
      if (!cell || cell.content === "") return [];
      const merged: CanonicalDocumentTableCell = {
        row: cell.row,
        column: cell.column,
        rowSpan: cell.rowSpan ?? 1,
        columnSpan: cell.columnSpan ?? 1,
        content: cell.content,
        nativeRef: cell.nativeRef ?? `${nativeRef}:r${String(cell.row + 1)}c${String(cell.column + 1)}`,
        ...(cell.bbox ? { bbox: cell.bbox } : {}),
      };
      return [merged];
    });
    const table: CanonicalDocumentTable = {
      id: `table-${String(this.tableCount)}`,
      pageNo: input.pageNo ?? null,
      ...(input.sheetName ? { sheetName: input.sheetName } : {}),
      bbox: input.bbox ?? null,
      cells,
      confidence: 1,
      source: { method: "native", nativeRef },
      // 没说表头是第几行时留空：写整份文字时按“第一行填了不止一格”找，合并成一行的标题不算表头。
      ...(input.headerRow !== undefined ? { headerRow: input.headerRow } : {}),
      ...(input.firstLine !== undefined ? { firstLine: input.firstLine } : {}),
      ...(input.hidden ? { hidden: true } : {}),
    };
    this.items.push({ kind: "table", table });
    return table;
  }

  figure(input: FigureInput): ReaderFigure {
    this.figureCount += 1;
    const figure: ReaderFigure = {
      key: input.key || `image:${String(this.figureCount)}`,
      pageNo: input.pageNo ?? null,
      buffer: input.buffer,
      mime: input.mime,
      bbox: input.bbox ?? null,
      width: input.width ?? null,
      height: input.height ?? null,
      caption: input.caption ?? null,
    };
    this.items.push({ kind: "figure", figure });
    return figure;
  }

  /** 只进整份文字的一段话，例如图表里读出的数据。 */
  text(text: string): void {
    this.items.push({ kind: "text", text });
  }

  /** 到目前为止排进去的图。 */
  get figures(): ReaderFigure[] {
    return this.items.flatMap((item) => (item.kind === "figure" ? [item.figure] : []));
  }

  /** 已经排进阅读顺序的条目数。 */
  get size(): number {
    return this.items.length;
  }

  warn(code: string, detail?: string): void {
    this.warnings.push(detail ? { code, detail } : { code });
  }

  /** 读完图以后补一块，排在阅读顺序里第 after 项的后面。after 是 block() 返回的序号或图所在的位置。 */
  appendAfter(after: number, block: Omit<Block, "id" | "readingOrder">): void {
    this.trailing.push({ item: { kind: "block", block: { ...block, id: "", readingOrder: 0 } }, after });
  }

  /** 图里认出的表格，同样排在第 after 项的后面。 */
  appendTableAfter(after: number, table: Omit<CanonicalDocumentTable, "id">): void {
    this.tableCount += 1;
    this.trailing.push({
      item: { kind: "table", table: { ...table, id: `table-${String(this.tableCount)}` } },
      after,
    });
  }

  /** 图在阅读顺序里的位置，给 appendAfter 用。 */
  positionOf(key: string): number {
    return this.items.findIndex((item) => item.kind === "figure" && item.figure.key === key);
  }

  finalize(): { blocks: Block[]; tables: CanonicalDocumentTable[]; figures: ReaderFigure[]; markdown: string } {
    const ordered: Item[] = [];
    this.items.forEach((item, index) => {
      ordered.push(item);
      for (const entry of this.trailing) {
        if (entry.after === index) ordered.push(entry.item);
      }
    });
    // 不知道该排在哪的，排在最后。
    for (const entry of this.trailing) {
      if (entry.after < 0 || entry.after >= this.items.length) ordered.push(entry.item);
    }
    const blocks = ordered.flatMap((item) => (item.kind === "block" ? [item.block] : []));
    let seen = 0;
    for (const item of ordered) {
      if (item.kind === "block") {
        seen += 1;
        item.block.readingOrder = seen;
        item.block.id = `block-${String(seen)}`;
      } else if (item.kind === "table") {
        item.table.precedesBlock = seen + 1;
      }
    }
    const lines: string[] = [];
    for (const item of ordered) {
      if (item.kind === "block" && item.silent) continue;
      lines.push(...render(item));
    }
    return {
      blocks,
      tables: ordered.flatMap((item) => (item.kind === "table" ? [item.table] : [])),
      figures: ordered.flatMap((item) => (item.kind === "figure" ? [item.figure] : [])),
      markdown: lines.join("\n").trim(),
    };
  }
}

function render(item: Item): string[] {
  if (item.kind === "page") return [`## 第 ${String(item.pageNo)} 页${item.title ? `：${item.title}` : ""}`, ""];
  if (item.kind === "block") return [item.block.type === "heading" ? `# ${item.block.content}` : item.block.content, ""];
  if (item.kind === "figure") return [`![图](${item.figure.key})${item.figure.caption ? ` ${item.figure.caption}` : ""}`, ""];
  if (item.kind === "text") return [item.text, ""];
  return [...markdownTable(item.table), ""];
}

export function markdownTable(table: CanonicalDocumentTable): string[] {
  const grid = tableGrid(table);
  if (!grid) return [];
  // 表头：说好了是第几行就是第几行。没说就是第一行填了不止一格的（合并的标题行不算表头）。
  const firstFilled = grid.findIndex((cells) => cells.filter(Boolean).length >= 2);
  const headerRow = table.headerRow ?? (firstFilled >= 0 ? firstFilled : 0);
  const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const width = grid[0]!.length;
  return [
    ...(table.sheetName && table.pageNo === null ? [`### ${table.sheetName}`, ""] : []),
    // 表头上面如果有别的内容（比如合并成一行的标题），当普通文字写。
    ...grid.slice(0, headerRow).flatMap((cells) => {
      const text = cells.filter(Boolean).join(" ");
      return text ? [text, ""] : [];
    }),
    row(grid[headerRow] ?? []),
    `|${Array.from({ length: width }, () => " --- |").join("")}`,
    ...grid.slice(headerRow + 1).filter((cells) => cells.some(Boolean)).map((cells) => row(cells)),
  ];
}

/** 表铺成每行每列都有位置的格子。空行不要。 */
function tableGrid(table: CanonicalDocumentTable): string[][] | null {
  const rowCount = table.cells.reduce((max, cell) => Math.max(max, cell.row + cell.rowSpan), 0);
  const columnCount = table.cells.reduce((max, cell) => Math.max(max, cell.column + cell.columnSpan), 0);
  if (rowCount === 0 || columnCount === 0 || columnCount > 200) return null;
  const grid = Array.from({ length: rowCount }, () => Array<string>(columnCount).fill(""));
  for (const cell of table.cells) {
    grid[cell.row]![cell.column] = cell.content.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  }
  return grid.filter((cells) => cells.some(Boolean));
}
