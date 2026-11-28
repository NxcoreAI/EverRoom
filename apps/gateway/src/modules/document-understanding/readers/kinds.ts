import type { CanonicalDocumentFormat } from "../types.js";

export type ReaderKind =
  | "pdf" | "docx" | "xlsx" | "pptx" | "legacy-word" | "legacy-sheet" | "legacy-slides"
  | "html" | "web-archive" | "eml" | "msg" | "text" | "markdown" | "csv" | "json" | "xml" | "image" | "archive";

/** 扩展名 → 读法和产物的格式名。同一行里的扩展名走同一个读取器。 */
const KINDS: Array<[format: CanonicalDocumentFormat, kind: ReaderKind, extensions: string[]]> = [
  ["pdf", "pdf", ["pdf"]],
  ["docx", "docx", ["docx", "docm", "dotx", "dotm"]],
  ["docx", "legacy-word", ["doc", "dot", "rtf", "odt"]],
  ["xlsx", "xlsx", ["xlsx", "xlsm", "xltx", "xltm", "xlam"]],
  ["xlsx", "legacy-sheet", ["xls", "xlsb", "xlt", "xla", "ods"]],
  ["pptx", "pptx", ["pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "sldx", "sldm"]],
  ["pptx", "legacy-slides", ["ppt", "pot", "pps", "odp"]],
  ["html", "html", ["html", "htm"]],
  ["html", "web-archive", ["mht", "mhtml"]],
  ["eml", "eml", ["eml"]],
  ["eml", "msg", ["msg"]],
  ["text", "text", ["txt", "text", "log"]],
  ["text", "markdown", ["md", "markdown", "mdx"]],
  ["csv", "csv", ["csv", "tsv"]],
  ["json", "json", ["json", "jsonl"]],
  ["json", "xml", ["xml"]],
  ["image", "image", ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic"]],
  ["text", "archive", ["zip", "rar", "7z"]],
];

const KIND_BY_EXTENSION = new Map(KINDS.flatMap(([format, kind, extensions]) =>
  extensions.map((extension) => [extension, { format, kind }] as const)));

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(dot + 1).trim().toLowerCase() : "";
}

export function supportedExtension(extension: string): boolean {
  return KIND_BY_EXTENSION.has(extension.toLowerCase());
}

/** 这种扩展名怎么读、算哪种格式。不认识的返回 undefined。 */
export function kindOf(filename: string): { format: CanonicalDocumentFormat; kind: ReaderKind } | undefined {
  return KIND_BY_EXTENSION.get(extensionOf(filename));
}
