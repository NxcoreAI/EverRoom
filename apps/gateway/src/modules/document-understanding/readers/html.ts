import { Window } from "happy-dom";
import type { ReaderBuilder } from "./builder.js";
import type { CanonicalDocumentTableCell } from "../types.js";

const SKIP = new Set(["script", "style", "noscript", "template", "iframe", "svg", "head", "meta", "link", "base"]);
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "dd", "details", "dialog", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main",
  "nav", "ol", "p", "pre", "section", "table", "ul",
]);

interface SimpleNode {
  nodeName: string;
  nodeType: number;
  textContent: string | null;
  childNodes: SimpleNode[];
  attributes: Array<{ name: string; value: string }>;
}

/** happy-dom 的节点列表不是数组。走以前先整理成普通对象。 */
function simplify(node: { nodeName: string; nodeType: number; textContent: string | null; childNodes: ArrayLike<unknown>; attributes?: ArrayLike<{ name: string; value: string }> }): SimpleNode {
  return {
    nodeName: node.nodeName,
    nodeType: node.nodeType,
    textContent: node.textContent,
    childNodes: Array.from(node.childNodes, (child) => simplify(child as SimpleNode)),
    attributes: node.attributes ? Array.from(node.attributes, (attribute) => ({ name: attribute.name, value: attribute.value })) : [],
  };
}

/**
 * 字节转文字。顺序：文件头的编码标记，声明的编码，UTF-8（严格），最后按国标码（GBK 的超集）。
 * Windows 上导出的中文 CSV 和文本多半是 GBK。
 */
export function decodeText(buffer: Buffer, declared: string | null = null): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return swapBytes(buffer.subarray(2)).toString("utf16le");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    // 走下面的别的编码。
  }
  const candidates = [declared, "gb18030"].filter((label): label is string => Boolean(label));
  for (const label of candidates) {
    try {
      const decoded = new TextDecoder(label.toLowerCase()).decode(buffer);
      if (!decoded.includes("�")) return decoded;
    } catch {
      // 这个编码名不认识，试下一个。
    }
  }
  return buffer.toString("utf8");
}

function swapBytes(bytes: Buffer): Buffer {
  const swapped = Buffer.from(bytes);
  for (let index = 0; index + 1 < swapped.length; index += 2) {
    [swapped[index], swapped[index + 1]] = [swapped[index + 1]!, swapped[index]!];
  }
  return swapped;
}

/** 声明的编码：网页头部的 charset，或邮件头里的 charset。 */
export function declaredCharset(head: string): string | null {
  return /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? null;
}

/**
 * 网页（HTML）：标题、段落、列表、表格（记到第几行第几列）。样式表、脚本、页眉里的东西不进正文。
 * 邮件的 HTML 部分也走这里。
 */
export function readHtml(
  html: string,
  builder: ReaderBuilder,
  prefix: string,
  options: HtmlOptions = {},
): void {
  const window = new Window();
  try {
    window.document.write(html);
    walk(simplify(window.document.body as unknown as SimpleNode), builder, prefix, options, { block: 0, table: 0, image: 0 });
  } finally {
    void window.happyDOM?.close().catch(() => undefined);
  }
}

interface HtmlOptions {
  pageNo?: number | null;
  /** 只要表格和图，不要段落。邮件的正文从纯文本部分读，HTML 部分只补表格。 */
  tablesOnly?: boolean;
}

interface Counters { block: number; table: number; image: number }

function walk(node: SimpleNode, builder: ReaderBuilder, prefix: string, options: HtmlOptions, counters: Counters): void {
  let inline = "";
  const flush = () => {
    const text = inline.replace(/\s+/g, " ").trim();
    inline = "";
    if (!text || options.tablesOnly) return;
    counters.block += 1;
    builder.block("paragraph", text, { pageNo: options.pageNo ?? null, nativeRef: `${prefix}:block:${String(counters.block)}` });
  };
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      inline += child.textContent ?? "";
      continue;
    }
    if (child.nodeType !== 1) continue;
    const tag = child.nodeName.toLowerCase();
    if (SKIP.has(tag)) continue;
    if (/^h[1-6]$/.test(tag)) {
      flush();
      const text = (child.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text || options.tablesOnly) continue;
      counters.block += 1;
      builder.block("heading", text, { pageNo: options.pageNo ?? null, nativeRef: `${prefix}:block:${String(counters.block)}` });
      continue;
    }
    if (tag === "table") {
      flush();
      readTable(child, builder, prefix, options, counters);
      continue;
    }
    if (tag === "img") {
      const source = child.attributes.find((attribute) => attribute.name === "src")?.value ?? "";
      const embedded = /^data:(image\/[\w.+-]+);base64,(.+)$/i.exec(source);
      const alt = child.attributes.find((attribute) => attribute.name === "alt")?.value ?? null;
      if (embedded) {
        flush();
        counters.image += 1;
        builder.figure({
          key: `${prefix}:image:${String(counters.image)}`,
          pageNo: options.pageNo ?? null,
          buffer: Buffer.from(embedded[2]!, "base64"),
          mime: embedded[1]!.toLowerCase(),
          width: null,
          height: null,
          caption: alt,
        });
      } else {
        builder.warn("remote-image-not-fetched", alt ?? undefined);
      }
      continue;
    }
    if (!BLOCK.has(tag)) {
      inline += child.textContent ?? "";
      continue;
    }
    if (hasBlockDescendant(child)) {
      flush();
      walk(child, builder, prefix, options, counters);
      continue;
    }
    // 自己里面没有别的块级元素的，整块算一段。
    inline += `${(child.textContent ?? "").replace(/\s+/g, " ").trim()}\n`;
    flush();
  }
  flush();
}

function hasBlockDescendant(node: SimpleNode): boolean {
  return node.childNodes.some((child) => child.nodeType === 1 && (BLOCK.has(child.nodeName.toLowerCase()) || hasBlockDescendant(child)));
}

function readTable(node: SimpleNode, builder: ReaderBuilder, prefix: string, options: HtmlOptions, counters: Counters): void {
  counters.table += 1;
  const tableRef = `${prefix}:table:${String(counters.table)}`;
  const cells: Array<CanonicalDocumentTableCell | null> = [];
  const rows = descendants(node, "tr");
  const occupied = new Set<string>();
  rows.forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of row.childNodes.filter((child) => child.nodeType === 1 && /^(td|th)$/.test(child.nodeName.toLowerCase()))) {
      while (occupied.has(`${String(rowIndex)}:${String(column)}`)) column += 1;
      const columnSpan = Math.max(1, Number(numberAttribute(cell, "colspan")) || 1);
      const rowSpan = Math.max(1, Number(numberAttribute(cell, "rowspan")) || 1);
      for (let r = 0; r < rowSpan; r += 1) {
        for (let c = 0; c < columnSpan; c += 1) occupied.add(`${String(rowIndex + r)}:${String(column + c)}`);
      }
      const content = (cell.textContent ?? "").replace(/\s+/g, " ").trim();
      cells.push(content
        ? { row: rowIndex, column, rowSpan, columnSpan, content, nativeRef: `${tableRef}:r${String(rowIndex + 1)}c${String(column + 1)}` }
        : null);
      column += columnSpan;
    }
  });
  builder.table({ pageNo: options.pageNo ?? null, nativeRef: tableRef, cells });
}

function numberAttribute(node: SimpleNode, name: string): number | null {
  const value = node.attributes.find((attribute) => attribute.name === name)?.value;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function descendants(node: SimpleNode, tag: string): SimpleNode[] {
  const found: SimpleNode[] = [];
  for (const child of node.childNodes) {
    if (child.nodeType !== 1) continue;
    if (child.nodeName.toLowerCase() === tag) found.push(child);
    else found.push(...descendants(child, tag));
  }
  return found;
}

/** HTML 文件字节：先认编码，再读。 */
export function readHtmlBytes(buffer: Buffer, builder: ReaderBuilder, prefix: string): void {
  const head = buffer.subarray(0, 4096).toString("latin1");
  readHtml(decodeText(buffer, declaredCharset(head)), builder, prefix);
}
