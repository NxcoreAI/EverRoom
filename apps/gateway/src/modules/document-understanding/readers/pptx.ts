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
  relationshipsPathOf,
  resolvePartPath,
  zipEntryBytes,
  zipText,
} from "./ooxml.js";

const EMU_PER_PIXEL = 9525;
const MIN_IMAGE_PIXELS = 32;
const TEXT_TAG = /<(?:[\w.-]*:)?(t|br)\b([^<>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]*:)?\1>)/g;

interface Shape {
  kind: "text" | "picture" | "frame";
  inner: string;
  x: number;
  y: number;
}

/**
 * PPT（pptx）：按放映顺序一页一页读。每页的文字、表格、图、备注都读，位置记到第几页。
 * 页码等于幻灯片的序号。图表直接读数据，图片等着识别。
 */
export async function readPptx(buffer: Buffer, builder: ReaderBuilder): Promise<void> {
  const zip = await loadZip(buffer);
  const slides = await slidePaths(zip);
  if (slides.length === 0) throw new Error("pptx_without_slides");
  let tableCount = 0;
  let imageCount = 0;
  let chartCount = 0;

  for (const [index, path] of slides.entries()) {
    const pageNo = index + 1;
    const xml = await zipText(zip, path);
    if (xml === null) continue;
    const relations = await readRelationships(zip, relationshipsPathOf(path));
    const tree = childElements(childElements(xml, "cSld")[0]?.inner ?? xml, "spTree")[0]?.inner ?? xml;
    const shapes = shapesOf(tree);
    let textCount = 0;
    let hasContent = false;
    let title: string | null = null;

    for (const shape of shapes) {
      if (shape.kind === "text") {
        const placeholder = childElements(childElements(childElements(shape.inner, "nvSpPr")[0]?.inner ?? "", "nvPr")[0]?.inner ?? "", "ph")[0];
        const isTitle = /^(title|ctrTitle)$/.test(attribute(placeholder?.attributes ?? "", "type") ?? "");
        for (const paragraph of childElements(childElements(shape.inner, "txBody")[0]?.inner ?? "", "p")) {
          const text = textOf(paragraph.inner);
          if (!text) continue;
          textCount += 1;
          if (isTitle && title === null) title = text.split("\n")[0]!;
          builder.block(isTitle ? "heading" : "paragraph", text, { pageNo, nativeRef: `pptx:slide:${String(pageNo)}:text:${String(textCount)}` });
          hasContent = true;
        }
        continue;
      }
      if (shape.kind === "picture") {
        const blip = childElements(childElements(shape.inner, "blipFill")[0]?.inner ?? "", "blip")[0];
        const relation = relations.get(attribute(blip?.attributes ?? "", "embed") ?? "");
        if (!relation?.type.endsWith("/image")) continue;
        const [width, height] = sizeOf(shape.inner);
        // 小于 32 像素的是图标，不识别。
        if (width > 0 && height > 0 && (width < MIN_IMAGE_PIXELS || height < MIN_IMAGE_PIXELS)) continue;
        const data = await zipEntryBytes(zip, resolvePartPath(path, relation.target));
        if (!data) continue;
        imageCount += 1;
        const properties = childElements(childElements(shape.inner, "nvPicPr")[0]?.inner ?? "", "cNvPr")[0]?.attributes;
        builder.figure({
          key: `pptx:slide:${String(pageNo)}:image:${String(imageCount)}`,
          pageNo,
          buffer: data,
          mime: mimeOfPath(relation.target),
          width: width || null,
          height: height || null,
          caption: properties ? attribute(properties, "descr") ?? attribute(properties, "name") ?? null : null,
        });
        hasContent = true;
        continue;
      }
      const table = childElements(shape.inner, "tbl")[0];
      if (table) {
        tableCount += 1;
        const cells: Array<CanonicalDocumentTableCell | null> = [];
        const prefix = `pptx:slide:${String(pageNo)}:table:${String(tableCount)}`;
        childElements(table.inner, "tr").forEach((row, rowIndex) => {
          let column = 0;
          for (const cell of childElements(row.inner, "tc")) {
            const columnSpan = Number(attribute(cell.attributes, "gridSpan") ?? 1) || 1;
            const rowSpan = Number(attribute(cell.attributes, "rowSpan") ?? 1) || 1;
            // hMerge、vMerge 等于 1 的格是被合并掉的那一半，不单独出。
            const covered = attribute(cell.attributes, "hMerge") === "1" || attribute(cell.attributes, "vMerge") === "1";
            const body = childElements(cell.inner, "txBody")[0]?.inner ?? "";
            const content = childElements(body, "p").map((paragraph) => textOf(paragraph.inner)).filter(Boolean).join("\n");
            cells.push(content && !covered
              ? { row: rowIndex, column, rowSpan, columnSpan, content, nativeRef: `${prefix}:r${String(rowIndex + 1)}c${String(column + 1)}` }
              : null);
            column += columnSpan;
          }
        });
        builder.table({ pageNo, nativeRef: prefix, cells });
        hasContent = true;
        continue;
      }
      const chart = childElements(childElements(childElements(shape.inner, "graphic")[0]?.inner ?? "", "graphicData")[0]?.inner ?? "", "chart")[0];
      const relation = relations.get(attribute(chart?.attributes ?? "", "id") ?? "");
      const chartXml = relation?.type.endsWith("/chart") ? await zipText(zip, resolvePartPath(path, relation.target)) : null;
      const sentence = chartXml ? chartSentences(parseChartXml(chartXml)) : "";
      if (sentence) {
        chartCount += 1;
        builder.block("chart", sentence, { pageNo, nativeRef: `pptx:slide:${String(pageNo)}:chart:${String(chartCount)}` });
        hasContent = true;
      }
    }

    builder.page(pageNo, {
      textLayerStatus: hasContent ? "present" : "absent",
      ocrStatus: hasContent ? "not-needed" : "not-run",
    });
    builder.pageMark(pageNo, title);

    for (const relation of relations.values()) {
      if (!relation.type.endsWith("/notesSlide")) continue;
      const notes = notesText(await zipText(zip, resolvePartPath(path, relation.target)) ?? "");
      if (notes) builder.block("paragraph", notes, { pageNo, nativeRef: `pptx:slide:${String(pageNo)}:notes` });
    }
  }
}

function textOf(paragraph: string): string {
  const parts: string[] = [];
  for (const match of paragraph.matchAll(TEXT_TAG)) {
    parts.push(match[1] === "br" ? "\n" : decodeXmlEntities(match[3] ?? ""));
  }
  return parts.join("").trim();
}

/** 备注页里有正文、页码和幻灯片缩略图。只取正文那一块。 */
function notesText(xml: string): string | null {
  const tree = childElements(childElements(xml, "cSld")[0]?.inner ?? xml, "spTree")[0]?.inner ?? xml;
  for (const shape of childElements(tree, "sp")) {
    const placeholder = childElements(childElements(childElements(shape.inner, "nvSpPr")[0]?.inner ?? "", "nvPr")[0]?.inner ?? "", "ph")[0];
    if ((attribute(placeholder?.attributes ?? "", "type") ?? "") !== "body") continue;
    const lines = childElements(childElements(shape.inner, "txBody")[0]?.inner ?? "", "p").map((paragraph) => textOf(paragraph.inner)).filter(Boolean);
    return lines.length > 0 ? lines.join("\n") : null;
  }
  return null;
}

/** 一页上的形状，阅读顺序是从上到下、同一行从左到右。组合形状拆开算。 */
function shapesOf(tree: string): Shape[] {
  const shapes: Shape[] = [];
  const visit = (inner: string): void => {
    for (const name of ["sp", "pic", "graphicFrame"] as const) {
      for (const element of childElements(inner, name)) {
        const offset = childElements(childElements(element.inner, "spPr")[0]?.inner ?? "", "xfrm")[0];
        const origin = childElements(offset?.inner ?? "", "off")[0]?.attributes ?? "";
        shapes.push({
          kind: name === "sp" ? "text" : name === "pic" ? "picture" : "frame",
          inner: element.inner,
          x: Number(attribute(origin, "x") ?? 0) / EMU_PER_PIXEL,
          y: Number(attribute(origin, "y") ?? 0) / EMU_PER_PIXEL,
        });
      }
    }
    for (const group of childElements(inner, "grpSp")) visit(group.inner);
  };
  visit(tree);
  // 上下差不到半厘米的算同一行。
  return shapes.sort((left, right) => Math.abs(left.y - right.y) < 18 ? left.x - right.x : left.y - right.y);
}

function sizeOf(inner: string): [number, number] {
  const extent = childElements(childElements(childElements(inner, "spPr")[0]?.inner ?? "", "xfrm")[0]?.inner ?? "", "ext")[0]?.attributes ?? "";
  return [
    Math.round(Number(attribute(extent, "cx") ?? 0) / EMU_PER_PIXEL),
    Math.round(Number(attribute(extent, "cy") ?? 0) / EMU_PER_PIXEL),
  ];
}

/** 幻灯片的顺序以 presentation.xml 为准，文件名里的编号不一定按顺序。 */
async function slidePaths(zip: JSZip): Promise<string[]> {
  const presentation = await zipText(zip, "ppt/presentation.xml");
  const relations = await readRelationships(zip, "ppt/_rels/presentation.xml.rels");
  const paths: string[] = [];
  for (const slideId of childElements(presentation ?? "", "sldId")) {
    const relation = relations.get(attribute(slideId.attributes, "r:id") ?? "");
    if (relation?.type.endsWith("/slide")) paths.push(resolvePartPath("ppt/presentation.xml", relation.target));
  }
  if (paths.length > 0) return paths;
  return Object.keys(zip.files)
    .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
    .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]));
}
