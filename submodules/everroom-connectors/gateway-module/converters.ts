import mammoth from "mammoth";
import TurndownService from "turndown";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { simpleParser } from "mailparser";
import { destroyPdfDocument, openPdfDocument, parsePdfNative } from "../../../apps/gateway/src/modules/document-understanding/pdf.js";
import { ReaderBuilder } from "../../../apps/gateway/src/modules/document-understanding/readers/builder.js";
import { decodeText } from "../../../apps/gateway/src/modules/document-understanding/readers/html.js";
import { readArchive } from "../../../apps/gateway/src/modules/document-understanding/readers/archive.js";
import { readMsg } from "../../../apps/gateway/src/modules/document-understanding/readers/msg.js";
import { detectDelimiter, parseDelimited } from "../../../apps/gateway/src/modules/document-understanding/readers/text.js";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { convertRawEmailToMarkdown } from "./email-content.js";
import { IngestError } from "../../../apps/gateway/src/modules/ingest/types.js";

/**
 * U2 格式扩展（unified-ingest-plan §5.3）：office/html/csv/eml -> markdown，
 * 全确定性零 LLM。约定：标题取文件名（文档内标题保留为正文首行），
 * 结构信息尽量保留（表格/分级标题/列表），转换失败 convert_failed。
 */

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});
// 样式表、脚本、页眉里的东西不是正文。不摘掉的话，里面的文字会被当成正文输出。
turndown.remove(["script", "style", "head", "noscript", "template", "title"]);
turndown.keep(["sub", "sup"]);
// turndown 默认不认表格，会把每个格子拆成一行。这里拼成 GFM 的表，行列都留着。
turndown.addRule("gfmTable", {
  filter: ["table"],
  replacement: (_content: string, node: TurndownService.Node) => `\n\n${htmlTableToMarkdown(node as unknown as HtmlTableLike)}\n\n`,
});

const execFileAsync = promisify(execFile);

interface HtmlCellLike {
  rowSpan: number;
  colSpan: number;
  textContent: string | null;
}

interface HtmlTableLike {
  rows: ArrayLike<{ cells: ArrayLike<HtmlCellLike> }>;
}

/** HTML 的表格 → GFM 的表。合并的格子按跨的行列铺开。 */
function htmlTableToMarkdown(table: HtmlTableLike): string {
  const grid: string[][] = [];
  const occupied = new Set<string>();
  Array.from(table.rows ?? []).forEach((row, rowIndex) => {
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      while (occupied.has(`${String(rowIndex)}:${String(column)}`)) column += 1;
      const rowSpan = cell.rowSpan || 1;
      const columnSpan = cell.colSpan || 1;
      const text = (cell.textContent ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
      for (let r = 0; r < rowSpan; r += 1) {
        for (let c = 0; c < columnSpan; c += 1) {
          occupied.add(`${String(rowIndex + r)}:${String(column + c)}`);
          const line = (grid[rowIndex + r] ??= []);
          if (line[column + c] === undefined) line[column + c] = "";
        }
      }
      (grid[rowIndex] ??= [])[column] = text;
      column += columnSpan;
    }
  });
  const rows = grid.map((cells) => cells.map((cell) => cell ?? ""));
  const width = Math.max(0, ...rows.map((cells) => cells.length));
  if (rows.length === 0 || width === 0) return "";
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [
    line(rows[0]!),
    `|${" --- |".repeat(width)}`,
    ...rows.slice(1).map((cells) => line(cells)),
  ].join("\n");
}

/**
 * LibreOffice is only used for formats whose payload is not OOXML (or whose
 * workbook/presentation container is not supported by the in-process parser).
 * Keeping this as a subprocess preserves the gateway's deterministic parser
 * contract while avoiding a native OLE dependency in the Node bundle.
 */
async function convertWithSoffice(
  buffer: Buffer,
  filename: string,
  targetExtension: "html" | "xlsx" | "pptx" | "docx",
): Promise<Buffer> {
  const workDirectory = await mkdtemp(join(tmpdir(), "everroom-office-"));
  const inputPath = join(workDirectory, `input${extname(filename).toLowerCase() || ".bin"}`);
  const profilePath = join(workDirectory, "profile");
  await writeFile(inputPath, buffer);

  const candidates = [
    ...(process.env.EVERROOM_SOFFICE_PATH ? [process.env.EVERROOM_SOFFICE_PATH] : []),
    "soffice",
    "soffice.exe",
    "libreoffice",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    "/usr/bin/soffice",
    "/usr/bin/libreoffice",
    ...(process.env.PROGRAMFILES
      ? [join(process.env.PROGRAMFILES, "LibreOffice", "program", "soffice.exe")]
      : []),
    ...(process.env["PROGRAMFILES(X86)"]
      ? [join(process.env["PROGRAMFILES(X86)"], "LibreOffice", "program", "soffice.exe")]
      : []),
  ];
  const args = [
    "--headless",
    "--nologo",
    "--nodefault",
    "--norestore",
    "--nolockcheck",
    `-env:UserInstallation=${pathToFileURL(profilePath).href}`,
    "--convert-to", targetExtension,
    "--outdir", workDirectory,
    inputPath,
  ];

  try {
    let converted = false;
    for (const executable of [...new Set(candidates)]) {
      try {
        await execFileAsync(executable, args, { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });
        converted = true;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        const detail = error instanceof Error ? error.message : String(error);
        throw new IngestError(`${filename} 转换失败：${detail}`, "convert_failed");
      }
    }
    if (!converted) {
      throw new IngestError(
        `${filename} 需要 LibreOffice 才能解析旧版 Office 文件，请先安装 LibreOffice 或转存为新版格式`,
        "convert_failed",
      );
    }

    const outputName = `input.${targetExtension}`;
    const outputPath = join(workDirectory, outputName);
    try {
      return await readFile(outputPath);
    } catch {
      const generated = (await readdir(workDirectory)).find((name) => name.toLowerCase().endsWith(`.${targetExtension}`));
      if (!generated) throw new IngestError(`${filename} 转换后没有生成可读文件`, "convert_failed");
      return readFile(join(workDirectory, generated));
    }
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * 旧版 Office 和 ODF 文件转成新版格式（docx、xlsx、pptx），交给按结构读的读取器。
 * 靠本机装的 LibreOffice，应用不随包带。没装时报错，说明要装。
 */
export async function convertLegacyOffice(
  buffer: Buffer,
  filename: string,
  target: "docx" | "xlsx" | "pptx" | "html",
): Promise<Buffer> {
  return convertWithSoffice(buffer, filename, target);
}

/** docx → md：mammoth 半结构化 HTML → turndown。 */
export async function docxToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const { value: html } = await mammoth.convertToHtml({ buffer });
    // mammoth 默认把图片内嵌成一长串 base64，对读文字没有用，还会把正文挤没了。
    const markdown = turndown.turndown((html ?? "").replace(/<img\b[^>]*src="data:[^"]*"[^>]*>/g, ""));
    if (!markdown.trim()) throw new IngestError("docx 无可提取文本", "empty_content");
    return markdown;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`docx 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** Word/Writer documents that need the OLE/ODF compatibility path. */
export async function legacyWordToMarkdown(buffer: Buffer, filename: string): Promise<string> {
  try {
    const html = await convertWithSoffice(buffer, filename, "html");
    return htmlToMarkdown(html);
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`${filename} 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** html → md：同一条 turndown 管线。 */
export function htmlToMarkdown(buffer: Buffer): string {
  try {
    const markdown = turndown.turndown(decodeText(buffer, declaredCharset(buffer.subarray(0, 4096).toString("latin1"))));
    if (!markdown.trim()) throw new IngestError("html 无可提取文本", "empty_content");
    return markdown;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`html 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** RFC 822 / MIME email (.eml) -> cleaned canonical Markdown body. */
export async function emlToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const result = await convertRawEmailToMarkdown(buffer);
    if (!result.markdown.trim()) throw new IngestError("eml 无可提取正文", "empty_content");
    return result.markdown;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`eml 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** 网页头部声明的编码。 */
function declaredCharset(head: string): string | null {
  return /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? null;
}

/** 单元格 → GFM 安全文本（竖线/换行转义，空值占位）。按显示的格式取数：58.3% 不写成 0.583。 */
function cellText(cell: ExcelJS.Cell): string {
  const value: unknown = cell.value;
  if (value === null || value === undefined) return " ";
  const percentFormat = /^([^%]*%)$/.exec(cell.numFmt ?? "")?.[1];
  const number = (amount: number): string => percentFormat
    ? `${(amount * 100).toFixed((percentFormat.split(".")[1]?.match(/0+/)?.[0] ?? "").length)}%`
    : String(amount);
  const date = (day: Date): string => day.toISOString().replace(/\.\d+Z$/, "").replace(/T00:00:00$/, "");
  let text: string;
  if (typeof value === "number") text = number(value);
  else if (typeof value === "string") text = value;
  else if (value instanceof Date) text = date(value);
  else if (cell.type === ExcelJS.ValueType.Formula) {
    // 公式没有存结果的是空白（Excel 和 WPS 存盘时会存，程序生成的不一定有）。
    const result: unknown = cell.result;
    text = typeof result === "number" ? number(result)
      : result instanceof Date ? date(result)
        : typeof result === "string" ? result : "";
  } else if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (Array.isArray(object.richText)) text = object.richText.map((part) => String((part as { text?: unknown }).text ?? "")).join("");
    else if (typeof object.text === "string") text = object.text;
    else if (typeof object.error === "string") text = object.error;
    else if (typeof object.result === "number") text = number(object.result);
    else text = "";
  } else text = String(value);
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim() || " ";
}

/**
 * 清洗 exceljs 无法解析的 sharedStrings 变体（2026-11-23 排障：
 * 「AI3D团队成员介绍(1).xlsx」整表 ingest_failed，exceljs 4.4.0 的
 * SharedStringXform 对 `<si><t></t><r>…</r></si>`（裸 <t> 与富文本 run
 * 混合，腾讯文档/WPS 产出）在 parseClose 对字符串 model 设 richText
 * 属性，抛 "Cannot create property 'richText' on string ''"）。
 * 规则：si 内同时存在顶层 <t> 与 <r>/<rPh> 时删掉顶层 <t>（其内容
 * 与首个 run 重复或为空，信息无损）。仅文本骨架改写，不动转义实体。
 */
async function sanitizeXlsxSharedStrings(archive: JSZip, entryName: string): Promise<boolean> {
  const entry = archive.file(entryName);
  if (!entry) return false;
  const xml = await entry.async("string");
  if (!xml.includes("<r") || !xml.includes("<t")) return false;
  let changed = false;
  const cleaned = xml.replace(/<si\b[^>]*>([\s\S]*?)<\/si>/g, (whole, inner: string) => {
    if (!/<(?:r|rPh)\b/.test(inner)) return whole;
    // 按 run 边界切分：run 片段原样保留，run 之间的顶层 <t> 删除。
    const segments = inner.split(/(<(?:r|rPh)\b[\s\S]*?<\/(?:r|rPh)>)/g);
    const rebuilt = segments
      .map((segment, index) => (index % 2 === 1 ? segment : segment.replace(/<t(?:\s[^>]*)?>[\s\S]*?<\/t>/g, "")))
      .join("");
    if (rebuilt !== inner) changed = true;
    return `<si>${rebuilt}</si>`;
  });
  if (!changed) return false;
  archive.file(entryName, cleaned);
  return true;
}

/** xlsx → md：每个 sheet 一个二级标题 + GFM 表。 */
export async function xlsxToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const workbook = new ExcelJS.Workbook();
    // exceljs 的类型收窄到其自带 Buffer 声明（与 @types/node 泛型不兼容），
    // 运行时接受任意 Uint8Array——经函数签名断言桥接
    const load = workbook.xlsx.load.bind(workbook.xlsx) as unknown as
      (data: Uint8Array) => Promise<ExcelJS.Workbook>;
    try {
      await load(buffer);
    } catch (error) {
      // 已知 exceljs 解析 bug（见 sanitizeXlsxSharedStrings）：清洗 zip 内
      // sharedStrings 后重试一次，仍失败才落 convert_failed。
      if (!/richText|sharedStrings/i.test(error instanceof Error ? error.message : String(error))) throw error;
      const archive = await JSZip.loadAsync(buffer);
      await sanitizeXlsxSharedStrings(archive, "xl/sharedStrings.xml");
      const repaired = await archive.generateAsync({ type: "nodebuffer" });
      await load(repaired);
    }
    const parts: string[] = [];
    workbook.eachSheet((sheet) => {
      const rows: string[] = [];
      sheet.eachRow({ includeEmpty: false }, (row) => {
        const cells = Array.from({ length: Math.max(row.cellCount, 1) }, (_, index) =>
          cellText(row.getCell(index + 1)));
        rows.push(`| ${cells.join(" | ")} |`);
      });
      if (rows.length === 0) return;
      const width = rows[0]!.split("|").length - 2;
      parts.push(`## ${sheet.name}\n\n${rows[0]}\n|${" --- |".repeat(width)}\n${rows.slice(1).join("\n")}`);
    });
    if (parts.length === 0) throw new IngestError("xlsx 无非空工作表", "empty_content");
    return parts.join("\n\n");
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`xlsx 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** Excel workbooks outside the OOXML subset understood by ExcelJS. */
export async function legacySpreadsheetToMarkdown(buffer: Buffer, filename: string): Promise<string> {
  try {
    const xlsx = await convertWithSoffice(buffer, filename, "xlsx");
    return xlsxToMarkdown(xlsx);
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`${filename} 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** csv → md：首行当表头，RFC4180 引号规则解析。 */
export function csvToMarkdown(buffer: Buffer): string {
  // Windows 上导出的中文 CSV 多半是 GBK，分隔符也不一定是逗号。
  const text = decodeText(buffer);
  const rows = parseDelimited(text, detectDelimiter(text));
  if (rows.length === 0) throw new IngestError("csv 无数据行", "empty_content");
  const width = Math.max(...rows.map((row) => row.length));
  const padded = rows.map((row) => {
    const cells = [...row];
    while (cells.length < width) cells.push("");
    return cells.map((cell) => cell.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim() || " ");
  });
  const [header, ...body] = padded;
  return [
    `| ${header!.join(" | ")} |`,
    `|${" --- |".repeat(width)}`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

/**
 * pptx → md：jszip 解 slideN.xml，`<a:t>` 文本聚合为页级列表。
 * 首段文本当页标题（PPT 结构事实：占位符文本顺序即阅读顺序）。
 * 表格拼成 GFM 的表（表里的字不再当要点重复一遍），备注接在这一页的后面。
 */
export async function pptxToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const slideNames = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((left, right) => slideNumberOf(left) - slideNumberOf(right));
    if (slideNames.length === 0) throw new IngestError("pptx 无幻灯片", "empty_content");
    const parts: string[] = [];
    for (const name of slideNames) {
      const xml = await zip.files[name]!.async("string");
      const tables: string[] = [];
      const withoutTables = xml.replace(/<a:tbl\b[\s\S]*?<\/a:tbl>/g, (whole: string) => {
        const table = slideTableToMarkdown(whole);
        if (table) tables.push(table);
        return "";
      });
      const texts = [...withoutTables.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
        .map((match) => decodeXmlEntities(match[1] ?? "").trim())
        .filter((value) => value.length > 0);
      if (texts.length === 0 && tables.length === 0) continue;
      const [heading = "", ...bullets] = texts;
      const notes = await zip.file(`ppt/notesSlides/notesSlide${String(slideNumberOf(name))}.xml`)?.async("string");
      const notesText = notes
        ? [...notes.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
          .map((match) => decodeXmlEntities(match[1] ?? "").trim())
          .filter((value) => value.length > 0 && !/^\d+$/.test(value))
          .join("；")
        : "";
      parts.push([
        `## 第 ${slideNumberOf(name)} 页：${heading}`,
        ...(bullets.length > 0 ? ["", ...bullets.map((bullet) => `- ${bullet}`)] : []),
        ...tables.flatMap((table) => ["", table]),
        ...(notesText ? ["", `备注：${notesText}`] : []),
      ].join("\n"));
    }
    if (parts.length === 0) throw new IngestError("pptx 无可提取文本", "empty_content");
    return parts.join("\n\n");
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`pptx 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** 幻灯片里的一张表（a:tbl）→ GFM。 */
function slideTableToMarkdown(table: string): string {
  const rows = [...table.matchAll(/<a:tr\b[\s\S]*?<\/a:tr>/g)].map((row) =>
    [...row[0].matchAll(/<a:tc\b[\s\S]*?<\/a:tc>/g)].flatMap((cell) => {
      // 被合并掉的那一半（hMerge、vMerge）不单独出。
      if (/(?:hMerge|vMerge)="1"/.test(cell[0])) return [];
      const span = Number(/gridSpan="(\d+)"/.exec(cell[0])?.[1] ?? 1) || 1;
      const text = [...cell[0].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
        .map((match) => decodeXmlEntities(match[1] ?? ""))
        .join("")
        .replace(/\s+/g, " ")
        .replace(/\|/g, "\\|")
        .trim();
      return [text, ...Array.from({ length: span - 1 }, () => "")];
    }));
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((cells) => cells.length));
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map((cells) => line(cells))].join("\n");
}

/** PowerPoint files stored in the legacy binary or ODF container format. */
export async function legacySlidesToMarkdown(buffer: Buffer, filename: string): Promise<string> {
  try {
    const pptx = await convertWithSoffice(buffer, filename, "pptx");
    return pptxToMarkdown(pptx);
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`${filename} 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/**
 * 云端视觉模型的 OCR 通道（2026-11-23 排障引入）：PDF 的某一页没有文字层时，
 * 把这一页渲染成图交给视觉模型（SaaS 下发的 vlm 槽位，如 qwen3-vl-flash）。
 * 模块级注入点——create-server 装配时 setPdfVlmOcr(client)。
 */
export interface PdfVlmOcrChannel {
  readonly model: string;
  ocrPage(buffer: Buffer, pageNo: number, total: number): Promise<string>;
}

let pdfVlmOcr: PdfVlmOcrChannel | null = null;

export function setPdfVlmOcr(channel: PdfVlmOcrChannel | null): void {
  pdfVlmOcr = channel;
}

/** VLM OCR 页数上限：盖章合同/NDA 通常 ≤30 页，超出按混合文档截断保护预算。 */
const PDF_VLM_MAX_PAGES = 30;

/**
 * PDF → md：按页保留边界，引用能回到第几页。文字层里排成行列的文字拼成 GFM 的表。
 * 没有文字层的页（扫描页、贴进来的图）交给视觉模型；没有视觉模型时这些页只有页码。
 */
export async function pdfToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const native = await parsePdfNative(buffer);
    const parts = [...native.pageMarkdown];
    const missing = native.pages.filter((page) => page.textLayerStatus !== "present");
    const wholeDocumentScanned = missing.length > 0 && missing.length === native.pages.length;
    if (missing.length === 0) return parts.join("\n\n");
    if (!pdfVlmOcr) {
      if (wholeDocumentScanned) throw new IngestError("PDF 无可提取文本，扫描件请先执行 OCR", "empty_content");
      return parts.join("\n\n");
    }
    let recoveredPages = 0;
    for (const page of missing.slice(0, PDF_VLM_MAX_PAGES)) {
      try {
        const pageText = (await pdfVlmOcr.ocrPage(buffer, page.pageNo, missing.length)).trim();
        parts[page.pageNo - 1] = `## 第 ${page.pageNo} 页${pageText ? `\n\n${pageText}` : ""}`;
        recoveredPages += 1;
      } catch {
        // 这一页没读出来，保留页码。
      }
    }
    if (recoveredPages === 0 && wholeDocumentScanned) {
      throw new IngestError(`PDF 无可提取文本，且 VLM OCR 全部失败（${pdfVlmOcr.model}）`, "empty_content");
    }
    const recovered = parts.join("\n\n");
    if (missing.length > PDF_VLM_MAX_PAGES) {
      return `${recovered}\n\n<!-- 没有文字层的页超过 ${PDF_VLM_MAX_PAGES} 页，后面 ${missing.length - PDF_VLM_MAX_PAGES} 页没有做识别 -->`;
    }
    return recovered;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`PDF 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

function slideNumberOf(name: string): number {
  return Number(/slide(\d+)\.xml$/.exec(name)?.[1] ?? 0);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(x[0-9a-fA-F]+|\d+);/g, (whole, code: string) => {
      const point = Number.parseInt(code.startsWith("x") ? code.slice(1) : code, code.startsWith("x") ? 16 : 10);
      try {
        return String.fromCodePoint(point);
      } catch {
        return whole;
      }
    })
    .replace(/&amp;/g, "&");
}

/** XML 导出的数据 → md：带文字的元素一行一个，写成“元素名：文字”。 */
export function xmlToMarkdown(buffer: Buffer): string {
  const text = decodeText(buffer, /encoding=["']([\w-]+)["']/i.exec(buffer.subarray(0, 2048).toString("latin1"))?.[1] ?? null);
  const lines: string[] = [];
  const stack: string[] = [];
  const pushLeaf = (raw: string): void => {
    const content = raw.replace(/\s+/g, " ").trim();
    const name = stack.at(-1);
    if (content && name) lines.push(`${name}：${content}`);
  };
  for (const match of text.matchAll(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([\w.:-]+)\s*>|<([\w.:-]+)([^<>]*?)(\/?)>|([^<]+)/g)) {
    if (match[1] !== undefined) pushLeaf(decodeXmlEntities(match[1] ?? ""));
    else if (match[2]) stack.pop();
    else if (match[3]) {
      if (match[5] !== "/") stack.push(match[3].split(":").pop()!);
    } else if (match[6]) pushLeaf(decodeXmlEntities(match[6]));
  }
  if (lines.length === 0) throw new IngestError("xml 无可提取文字", "empty_content");
  return lines.join("\n\n");
}

/** 压缩包 → md：包里的文件清单。文件本身由按结构读的读取器交回，由调用方逐个入库。 */
export async function archiveToMarkdown(filename: string, buffer: Buffer): Promise<string> {
  try {
    const builder = new ReaderBuilder();
    await readArchive(filename, buffer, builder);
    const { markdown } = builder.finalize();
    if (!markdown.trim()) throw new IngestError("压缩包里没有文件", "empty_content");
    return markdown;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`${filename} 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** 单文件网页（mht、mhtml）其实是一封 MIME 邮件，正文是 HTML。 */
export async function webArchiveToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const mail = await simpleParser(buffer);
    const html = typeof mail.html === "string" ? mail.html : mail.html ? Buffer.from(mail.html).toString("utf8") : "";
    const markdown = html ? htmlToMarkdown(Buffer.from(html, "utf8")) : (mail.text ?? "");
    if (!markdown.trim()) throw new IngestError("mht 无可提取正文", "empty_content");
    return markdown;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`mht 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** Outlook 的邮件文件（msg）→ md。读法在按结构读的读取器里，这里取它的整份文字（不带附件清单）。 */
export async function msgToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const builder = new ReaderBuilder();
    await readMsg(buffer, builder);
    const { markdown } = builder.finalize();
    const withoutAttachments = markdown.split("\n\n").filter((part) => !part.startsWith("附件：")).join("\n\n");
    if (!withoutAttachments.trim()) throw new IngestError("msg 无可提取正文", "empty_content");
    return withoutAttachments;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`msg 转换失败：${(error as Error).message}`, "convert_failed");
  }
}

/** 扩展名 -> 转换器（U2 注册点：加一行 case 即新格式）。 */
export function converterOfExtension(
  extension: string,
): ((buffer: Buffer, filename?: string) => string | Promise<string>) | null {
  const name = extension.trim().toLowerCase();
  const withName = (convert: (buffer: Buffer, filename: string) => Promise<string>) =>
    (buffer: Buffer, filename = `input.${name}`) => convert(buffer, filename);
  switch (name) {
    case "docx":
    case "docm":
    case "dotx":
    case "dotm": return docxToMarkdown;
    case "doc":
    case "dot":
    case "rtf": return withName(legacyWordToMarkdown);
    case "odt": return async (buffer, filename = `input.${name}`) => docxToMarkdown(await convertWithSoffice(buffer, filename, "docx"));
    case "xlsx":
    case "xlsm":
    case "xltx":
    case "xltm":
    case "xlam": return xlsxToMarkdown;
    case "xls":
    case "xlsb":
    case "xlt":
    case "xla":
    case "ods": return withName(legacySpreadsheetToMarkdown);
    case "pptx":
    case "pptm":
    case "potx":
    case "potm":
    case "ppsx":
    case "ppsm":
    case "sldx":
    case "sldm": return pptxToMarkdown;
    case "ppt":
    case "pot":
    case "pps":
    case "odp": return withName(legacySlidesToMarkdown);
    case "pdf": return pdfToMarkdown;
    case "csv":
    case "tsv": return csvToMarkdown;
    case "eml": return emlToMarkdown;
    case "msg": return msgToMarkdown;
    case "html":
    case "htm": return htmlToMarkdown;
    case "mht":
    case "mhtml": return webArchiveToMarkdown;
    case "xml": return xmlToMarkdown;
    case "zip":
    case "rar":
    case "7z": return (buffer, filename = `input.${name}`) => archiveToMarkdown(filename, buffer);
    default: return null;
  }
}
