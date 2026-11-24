import mammoth from "mammoth";
import TurndownService from "turndown";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { extractText } from "unpdf";
import { destroyPdfDocument, openPdfDocument } from "../../../apps/gateway/src/modules/document-understanding/pdf.js";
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
// 表格降级保底：GFM 表由 mammoth 输出 <table>，turndown 需显式开启规则
turndown.keep(["sub", "sup"]);

const execFileAsync = promisify(execFile);

/**
 * LibreOffice is only used for formats whose payload is not OOXML (or whose
 * workbook/presentation container is not supported by the in-process parser).
 * Keeping this as a subprocess preserves the gateway's deterministic parser
 * contract while avoiding a native OLE dependency in the Node bundle.
 */
async function convertWithSoffice(
  buffer: Buffer,
  filename: string,
  targetExtension: "html" | "xlsx" | "pptx",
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

/** docx → md：mammoth 半结构化 HTML → turndown。 */
export async function docxToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const { value: html } = await mammoth.convertToHtml({ buffer });
    const markdown = turndown.turndown(html ?? "");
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
    const markdown = turndown.turndown(buffer.toString("utf8"));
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

/** 单元格 → GFM 安全文本（竖线/换行转义，空值占位）。 */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return " ";
  let text: string;
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      text = value.richText.map((part) => part.text).join("");
    } else if ("text" in value && value.text !== null && value.text !== undefined) text = String(value.text);
    else if ("result" in value && value.result !== null && value.result !== undefined) text = String(value.result);
    else if (value instanceof Date) text = value.toISOString();
    else text = " ";
  } else {
    text = String(value);
  }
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
          cellText(row.getCell(index + 1).value));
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
  const text = buffer.toString("utf8");
  const rows = parseCsv(text);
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

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^﻿/, ""); // BOM
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1; }
        else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === ",") { row.push(cell); cell = ""; continue; }
    if (char === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; continue; }
    if (char === "\r") continue;
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((line) => line.some((value) => value.trim().length > 0));
}

/**
 * pptx → md：jszip 解 slideN.xml，`<a:t>` 文本聚合为页级列表。
 * 首段文本当页标题（PPT 结构事实：占位符文本顺序即阅读顺序）。
 */
export async function pptxToMarkdown(buffer: Buffer): Promise<string> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const slideNames = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((a, b) => slideNumberOf(a) - slideNumberOf(b));
    if (slideNames.length === 0) throw new IngestError("pptx 无幻灯片", "empty_content");
    const parts: string[] = [];
    for (const name of slideNames) {
      const xml = await zip.files[name]!.async("string");
      const texts = [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
        .map((match) => decodeXmlEntities(match[1] ?? "").trim())
        .filter((value) => value.length > 0);
      if (texts.length === 0) continue;
      const [heading, ...bullets] = texts;
      parts.push([
        `## 第 ${slideNumberOf(name)} 页：${heading}`,
        ...(bullets.length > 0 ? ["", ...bullets.map((bullet) => `- ${bullet}`)] : []),
      ].join("\n"));
    }
    if (parts.length === 0) throw new IngestError("pptx 无可提取文本", "empty_content");
    return parts.join("\n\n");
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`pptx 转换失败：${(error as Error).message}`, "convert_failed");
  }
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
 * 扫描件 PDF 的 VLM OCR 通道（2026-11-23 排障引入）：文字层为空时逐页
 * 渲染成图交给视觉模型（SaaS 下发的 vlm 槽位，如 qwen3-vl-flash）。
 * 模块级注入点——create-server 装配时 setPdfVlmOcr(client)，
 * null/未注入时保持旧行为（empty_content 报错）。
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

/** PDF -> md: retain page boundaries so citations can refer back to the source. */
export async function pdfToMarkdown(buffer: Buffer): Promise<string> {
  // extractText 不透传文档参数，先带 CJK 静态资源开文档再传 proxy，
  // 否则 CJK 非嵌入字体的文本抽取为空。
  const pdf = await openPdfDocument(new Uint8Array(buffer));
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [text];
    const textPages = pages.map((page, index) => ({ page: index + 1, text: page.trim() }));
    const markdown = textPages
      .filter((page) => page.text.length > 0)
      .map((page) => `## 第 ${page.page} 页\n\n${page.text}`)
      .join("\n\n");
    if (markdown.trim()) return markdown;

    // 文字层为空 → 扫描件：VLM 通道可用时逐页 OCR，否则保持旧报错。
    if (!pdfVlmOcr) {
      throw new IngestError("PDF 无可提取文本，扫描件请先执行 OCR", "empty_content");
    }
    const total = Math.min(pages.length, PDF_VLM_MAX_PAGES);
    if (total === 0) throw new IngestError("PDF 无页面", "empty_content");
    const ocrParts: string[] = [];
    let ocrFailures = 0;
    for (let pageNo = 1; pageNo <= total; pageNo += 1) {
      try {
        const pageText = await pdfVlmOcr.ocrPage(buffer, pageNo, total);
        ocrParts.push(`## 第 ${pageNo} 页${pageText.trim() ? `\n\n${pageText.trim()}` : ""}`);
      } catch {
        ocrFailures += 1;
        ocrParts.push(`## 第 ${pageNo} 页\n\n<!-- VLM OCR 失败，本页内容缺失 -->`);
      }
    }
    const recovered = ocrParts.join("\n\n");
    if (ocrFailures === total) {
      throw new IngestError(`PDF 无可提取文本，且 VLM OCR 全部失败（${pdfVlmOcr.model}）`, "empty_content");
    }
    if (pages.length > PDF_VLM_MAX_PAGES) {
      return `${recovered}\n\n<!-- 超过 ${PDF_VLM_MAX_PAGES} 页，后续 ${pages.length - PDF_VLM_MAX_PAGES} 页未 OCR -->`;
    }
    return recovered;
  } catch (error) {
    if (error instanceof IngestError) throw error;
    throw new IngestError(`PDF 转换失败：${(error as Error).message}`, "convert_failed");
  } finally {
    await destroyPdfDocument(pdf);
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
    .replace(/&amp;/g, "&");
}

/** 扩展名 -> 转换器（U2 注册点：加一行 case 即新格式）。 */
export function converterOfExtension(
  extension: string,
): ((buffer: Buffer, filename?: string) => string | Promise<string>) | null {
  switch (extension.trim().toLowerCase()) {
    case "docx":
    case "docm":
    case "dotx":
    case "dotm": return docxToMarkdown;
    case "doc":
    case "dot":
    case "rtf": return (buffer, filename = `input.${extension.trim().toLowerCase()}`) => legacyWordToMarkdown(buffer, filename);
    case "xlsx":
    case "xlsm":
    case "xltx":
    case "xltm":
    case "xlam": return xlsxToMarkdown;
    case "xls":
    case "xlsb":
    case "xlt":
    case "xla":
    case "ods": return (buffer, filename = `input.${extension.trim().toLowerCase()}`) => legacySpreadsheetToMarkdown(buffer, filename);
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
    case "odp": return (buffer, filename = `input.${extension.trim().toLowerCase()}`) => legacySlidesToMarkdown(buffer, filename);
    case "pdf": return pdfToMarkdown;
    case "csv": return csvToMarkdown;
    case "eml": return emlToMarkdown;
    case "html":
    case "htm": return htmlToMarkdown;
    default: return null;
  }
}
