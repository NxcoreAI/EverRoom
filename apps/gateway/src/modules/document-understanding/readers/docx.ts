import type JSZip from "jszip";
import type { ReaderBuilder } from "./builder.js";
import type { CanonicalDocumentTableCell } from "../types.js";
import {
  attribute,
  chartSentences,
  childElements,
  decodeXmlEntities,
  loadZip,
  mimeOfPath,
  parseChartXml,
  readRelationships,
  resolvePartPath,
  zipEntryBytes,
  zipText,
} from "./ooxml.js";

const EMU_PER_PIXEL = 9525;
const MIN_IMAGE_PIXELS = 32;
const PAGE_BREAK = /<(?:[\w.-]*:)?lastRenderedPageBreak\b|<(?:[\w.-]*:)?br\b[^<>]*type="page"/g;
const RUN_TAG = /<(?:[\w.-]*:)?(t|tab|br|cr|footnoteReference|endnoteReference|drawing|pict)\b([^<>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]*:)?\1>)/g;

interface Context {
  relations: Map<string, { target: string; type: string }>;
  media: Map<string, Buffer>;
  charts: Map<string, string>;
  headingStyles: Map<string, number>;
  /** 文件里存没存分页的痕迹。没存就不知道每段在第几页。 */
  pagination: boolean;
  breaksSoFar: number;
  tableCount: number;
  imageCount: number;
  chartCount: number;
  paragraphCount: number;
  comments: Map<string, { author: string | null; text: string; anchor: string | null }>;
  commentOrder: string[];
}

/**
 * Word（docx）：正文按顺序读成段落和表格，表格记到第几行第几列。批注、脚注、页眉页脚也读。
 * 图抽出来等着识别，图表直接读数据。页码按文件里存的分页痕迹估。
 */
export async function readDocx(buffer: Buffer, builder: ReaderBuilder): Promise<void> {
  const zip = await loadZip(buffer);
  const document = await zipText(zip, "word/document.xml");
  if (!document) throw new Error("docx_without_document");
  const context: Context = {
    relations: await readRelationships(zip, "word/_rels/document.xml.rels"),
    media: await partsOf(zip, /^word\/media\//),
    charts: await textsOf(zip, /^word\/charts\/chart\d+\.xml$/),
    headingStyles: await headingStyleLevels(zip),
    pagination: PAGE_BREAK.test(document),
    breaksSoFar: 0,
    tableCount: 0,
    imageCount: 0,
    chartCount: 0,
    paragraphCount: 0,
    comments: await readComments(zip),
    commentOrder: [],
  };
  const body = childElements(document, "body")[0]?.inner ?? document;
  for (const match of body.matchAll(/<(?:[\w.-]*:)?commentReference\b[^<>]*?>/g)) {
    const id = attribute(match[0], "id");
    if (id && !context.commentOrder.includes(id)) context.commentOrder.push(id);
  }
  readCommentAnchors(body, context);

  walkContainer(body, context, builder);

  const notes = await zipText(zip, "word/footnotes.xml");
  for (const footnote of childElements(notes ?? "", "footnote")) {
    const id = attribute(footnote.attributes, "id");
    if (!id || id === "-1" || id === "0") continue;
    const text = plainText(footnote.inner);
    if (text) builder.block("paragraph", text, { nativeRef: `docx:footnote:${id}` });
  }
  for (const [kind, pattern] of [["header", /^word\/header\d+\.xml$/], ["footer", /^word\/footer\d+\.xml$/]] as const) {
    for (const path of Object.keys(zip.files).filter((name) => pattern.test(name)).sort()) {
      const text = paragraphTexts(await zipText(zip, path) ?? "").filter(Boolean).join("\n");
      if (text) builder.block(kind, text, { nativeRef: `docx:${kind}:${path.match(/\d+/)?.[0] ?? "1"}` });
    }
  }
  for (const id of context.commentOrder) {
    const comment = context.comments.get(id);
    if (!comment?.text) continue;
    const lead = comment.anchor ? `批注（针对“${comment.anchor.slice(0, 60)}”）：` : "批注：";
    builder.block("paragraph", `${lead}${comment.text}`, { nativeRef: `docx:comment:${id}` });
  }
}

/** 装着段落和表格的地方（正文、单元格、内容控件），按出现顺序读。 */
function walkContainer(inner: string, context: Context, builder: ReaderBuilder): void {
  const tables = childElements(inner, "tbl");
  const controls = childElements(inner, "sdt");
  const inside = (element: { start: number; end: number }, ranges: typeof tables) =>
    ranges.some((range) => element.start > range.start && element.end < range.end);
  const paragraphs = childElements(inner, "p").filter((paragraph) => !inside(paragraph, tables) && !inside(paragraph, controls));
  const items = [...tables, ...paragraphs, ...controls].sort((left, right) => left.start - right.start);
  items.forEach((item, index) => {
    if (tables.includes(item)) {
      readTable(item.inner, context, builder);
    } else if (controls.includes(item)) {
      walkContainer(childElements(item.inner, "sdtContent")[0]?.inner ?? item.inner, context, builder);
    } else {
      const next = items[index + 1];
      readParagraph(item.inner, context, builder, next && paragraphs.includes(next) ? captionOf(paragraph(next.inner).text) : null);
    }
  });
}

function readParagraph(inner: string, context: Context, builder: ReaderBuilder, caption: string | null): void {
  context.paragraphCount += 1;
  const pageNo = pageOf(context, inner);
  const extracted = paragraph(inner);
  const properties = childElements(inner, "pPr")[0];
  const level = properties ? headingLevel(properties.inner, context) : 0;
  const text = extracted.text.trim();
  if (text) builder.block(level > 0 ? "heading" : "paragraph", text, { pageNo, nativeRef: `docx:para:${String(context.paragraphCount)}` });
  extracted.boxes.forEach((box, index) => {
    builder.block("paragraph", box, { pageNo, nativeRef: `docx:para:${String(context.paragraphCount)}:box:${String(index + 1)}` });
  });
  for (const image of extracted.images) {
    const relation = context.relations.get(image.relation);
    const data = relation?.type.endsWith("/image") ? context.media.get(resolvePartPath("word/document.xml", relation.target)) : undefined;
    if (!data) continue;
    // 小于 32 像素的是图标和项目符号，不识别。尺寸未知的（旧式图片）照读。
    if (image.width > 0 && image.height > 0 && (image.width < MIN_IMAGE_PIXELS || image.height < MIN_IMAGE_PIXELS)) continue;
    context.imageCount += 1;
    builder.figure({
      key: `docx:image:${String(context.imageCount)}`,
      pageNo,
      buffer: data,
      mime: mimeOfPath(resolvePartPath("word/document.xml", relation!.target)),
      width: image.width || null,
      height: image.height || null,
      caption: image.description ?? caption,
    });
  }
  for (const relationId of extracted.charts) {
    const relation = context.relations.get(relationId);
    const xml = relation?.type.endsWith("/chart") ? context.charts.get(resolvePartPath("word/document.xml", relation.target)) : undefined;
    if (!xml) continue;
    const sentence = chartSentences(parseChartXml(xml));
    if (!sentence) continue;
    context.chartCount += 1;
    builder.block("chart", sentence, { pageNo, nativeRef: `docx:chart:${String(context.chartCount)}` });
  }
}

function paragraph(inner: string): ParagraphContent {
  const kept = removeDeleted(inner);
  const text: string[] = [];
  const boxes: string[] = [];
  const images: ParagraphContent["images"] = [];
  const charts: string[] = [];
  for (const match of kept.matchAll(RUN_TAG)) {
    const [, name, attributes = "", body = ""] = match;
    if (name === "t") text.push(decodeXmlEntities(body));
    else if (name === "tab") text.push("\t");
    else if (name === "br") { if (!/type="page"/.test(attributes)) text.push("\n"); }
    else if (name === "cr") text.push("\n");
    else if (name === "footnoteReference") text.push(`[脚注${attribute(attributes, "id") ?? ""}]`);
    else if (name === "drawing") {
      const extent = childElements(body, "extent")[0]?.attributes ?? "";
      const blip = childElements(body, "blip")[0];
      const relation = blip ? attribute(blip.attributes, "embed") ?? attribute(blip.attributes, "link") : undefined;
      const properties = childElements(body, "docPr")[0]?.attributes;
      if (relation) {
        images.push({
          relation,
          width: Math.round(Number(attribute(extent, "cx") ?? 0) / EMU_PER_PIXEL),
          height: Math.round(Number(attribute(extent, "cy") ?? 0) / EMU_PER_PIXEL),
          description: properties ? attribute(properties, "descr") ?? attribute(properties, "name") ?? null : null,
        });
      }
      const chart = childElements(body, "chart")[0];
      const chartRelation = chart ? attribute(chart.attributes, "r:id") : undefined;
      if (chartRelation) charts.push(chartRelation);
      for (const box of childElements(body, "txbxContent")) {
        const boxText = paragraphTexts(box.inner).filter(Boolean).join("\n");
        if (boxText) boxes.push(boxText);
      }
    } else if (name === "pict") {
      const imageData = childElements(body, "imagedata")[0];
      const relation = imageData ? attribute(imageData.attributes, "id") : undefined;
      if (relation) images.push({ relation, width: 0, height: 0, description: null });
    }
  }
  return { text: text.join(""), boxes, images, charts };
}

interface ParagraphContent {
  text: string;
  /** 文本框里的段落。 */
  boxes: string[];
  images: Array<{ relation: string; width: number; height: number; description: string | null }>;
  /** 图表的关系编号。 */
  charts: string[];
}

/** 修订里删掉的文字、域代码、段落属性都不是正文。 */
function removeDeleted(inner: string): string {
  let kept = inner;
  for (const deleted of [...childElements(inner, "del")].reverse()) kept = kept.slice(0, deleted.start) + kept.slice(deleted.end);
  return kept.replace(/<(?:[\w.-]*:)?(?:delText|instrText|pPr)\b[^<>]*>([\s\S]*?)<\/(?:[\w.-]*:)?(?:delText|instrText|pPr)>/g, "");
}

function paragraphTexts(inner: string): string[] {
  return childElements(inner, "p").map((item) => plainText(item.inner));
}

function plainText(inner: string): string {
  return [...removeDeleted(inner).matchAll(/<(?:[\w.-]*:)?t(?:\s[^<>]*?)?>([\s\S]*?)<\/(?:[\w.-]*:)?t>/g)]
    .map((match) => decodeXmlEntities(match[1] ?? ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function readTable(inner: string, context: Context, builder: ReaderBuilder): void {
  context.tableCount += 1;
  const number = context.tableCount;
  const pageNo = pageOf(context, inner);
  const cells: Array<CanonicalDocumentTableCell | null> = [];
  const openMerges = new Map<number, CanonicalDocumentTableCell>();
  const rows = childElements(inner, "tr");
  rows.forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of childElements(row.inner, "tc")) {
      const span = Number(attribute(childElements(cell.inner, "gridSpan")[0]?.attributes ?? "", "val") ?? 1) || 1;
      const merge = childElements(cell.inner, "vMerge")[0];
      const mergeKind = merge ? attribute(merge.attributes, "val") ?? "continue" : null;
      const text = cellText(cell.inner);
      if (mergeKind === "restart" || (mergeKind === null && text)) {
        const entry: CanonicalDocumentTableCell = {
          row: rowIndex, column, rowSpan: 1, columnSpan: span, content: text,
          nativeRef: `docx:table:${String(number)}:r${String(rowIndex + 1)}c${String(column + 1)}`,
        };
        cells.push(entry);
        if (mergeKind === "restart") openMerges.set(column, entry);
      } else {
        if (mergeKind === "continue") {
          const origin = openMerges.get(column);
          if (origin) origin.rowSpan += 1;
        }
        cells.push(null);
      }
      column += span;
    }
  });
  const header = childElements(childElements(rows[0]?.inner ?? "", "trPr")[0]?.inner ?? "", "tblHeader").length > 0;
  builder.table({ pageNo, nativeRef: `docx:table:${String(number)}`, ...(header ? { headerRow: 0 } : {}), cells });
}

function cellText(inner: string): string {
  const nested = childElements(inner, "tbl");
  const lines = childElements(inner, "p")
    .filter((item) => !nested.some((table) => item.start > table.start && item.end < table.end))
    .map((item) => paragraph(item.inner).text.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  for (const table of nested) {
    for (const row of childElements(table.inner, "tr")) {
      const rowText = childElements(row.inner, "tc").map((cell) => cellText(cell.inner)).join(" / ");
      if (rowText) lines.push(rowText);
    }
  }
  return lines.join("\n");
}

function headingLevel(properties: string, context: Context): number {
  const outline = Number(attribute(childElements(properties, "outlineLvl")[0]?.attributes ?? "", "val") ?? -1);
  if (outline >= 0 && outline <= 8) return outline + 1;
  const style = attribute(childElements(properties, "pStyle")[0]?.attributes ?? "", "val");
  return style ? context.headingStyles.get(style) ?? 0 : 0;
}

/** 这一块在第几页。分页的痕迹出现在这一块的头几个字前面时，这一块算下一页的。 */
function pageOf(context: Context, inner: string): number | null {
  const breaks = (inner.match(PAGE_BREAK) ?? []).length;
  if (!context.pagination) {
    context.breaksSoFar += breaks;
    return null;
  }
  const firstText = inner.search(/<(?:[\w.-]*:)?t(?:\s[^<>]*?)?>/);
  const leading = firstText >= 0 ? (inner.slice(0, firstText).match(PAGE_BREAK) ?? []).length : 0;
  context.breaksSoFar += breaks;
  return 1 + context.breaksSoFar - breaks + leading;
}

function captionOf(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 60) return null;
  return /^(图|表|Chart|Figure|Fig\.?)/i.test(trimmed) ? trimmed : null;
}

async function headingStyleLevels(zip: JSZip): Promise<Map<string, number>> {
  const levels = new Map<string, number>();
  for (const style of childElements(await zipText(zip, "word/styles.xml") ?? "", "style")) {
    const id = attribute(style.attributes, "styleId");
    const name = attribute(childElements(style.inner, "name")[0]?.attributes ?? "", "val") ?? "";
    const match = /^(?:heading|标题)\s*(\d)$/i.exec(name);
    if (id && match) levels.set(id, Number(match[1]));
  }
  return levels;
}

async function readComments(zip: JSZip): Promise<Context["comments"]> {
  const comments: Context["comments"] = new Map();
  for (const comment of childElements(await zipText(zip, "word/comments.xml") ?? "", "comment")) {
    const id = attribute(comment.attributes, "id");
    if (id) {
      comments.set(id, {
        author: attribute(comment.attributes, "author") ?? null,
        text: paragraphTexts(comment.inner).filter(Boolean).join(" "),
        anchor: null,
      });
    }
  }
  return comments;
}

/** 批注挂在哪段原文上：从批注范围的起点到终点之间的文字。 */
function readCommentAnchors(body: string, context: Context): void {
  for (const start of body.matchAll(/<(?:[\w.-]*:)?commentRangeStart\b[^<>]*?>/g)) {
    const id = attribute(start[0], "id");
    const comment = id ? context.comments.get(id) : undefined;
    if (!id || !comment) continue;
    const end = new RegExp(`<(?:[\\w.-]*:)?commentRangeEnd\\b[^<>]*?(?:"|')${id}(?:"|')[^<>]*?>`)
      .exec(body.slice(start.index! + start[0].length));
    if (end) comment.anchor = plainText(body.slice(start.index! + start[0].length, start.index! + start[0].length + end.index));
  }
}

async function partsOf(zip: JSZip, pattern: RegExp): Promise<Map<string, Buffer>> {
  const parts = new Map<string, Buffer>();
  for (const path of Object.keys(zip.files)) {
    if (!pattern.test(path) || zip.files[path]!.dir) continue;
    const data = await zipEntryBytes(zip, path);
    if (data) parts.set(path, data);
  }
  return parts;
}

async function textsOf(zip: JSZip, pattern: RegExp): Promise<Map<string, string>> {
  const parts = new Map<string, string>();
  for (const path of Object.keys(zip.files)) {
    if (!pattern.test(path) || zip.files[path]!.dir) continue;
    const text = await zipText(zip, path);
    if (text !== null) parts.set(path, text);
  }
  return parts;
}
