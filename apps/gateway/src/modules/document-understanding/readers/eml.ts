import type { ParsedMail } from "mailparser";
import { simpleParser } from "mailparser";
import type { ReaderBuilder } from "./builder.js";
import { readHtml } from "./html.js";

export interface EmailAttachment {
  filename: string;
  contentType: string;
  buffer: Buffer;
}

export interface EmailReading {
  attachments: EmailAttachment[];
}

/**
 * 邮件（eml）：主题、发件人、收件人、时间、正文逐行，HTML 里的表格，附件清单。
 * 附件原样交回去，由调用方逐个入库。位置记到正文的第几行。
 */
export async function readEml(buffer: Buffer, builder: ReaderBuilder): Promise<EmailReading> {
  const mail: ParsedMail = await simpleParser(buffer);
  const header = (field: string, value: string | null | undefined) => {
    if (value) builder.block("header", value, { nativeRef: `eml:header:${field}` });
  };
  header("subject", mail.subject ? `主题：${mail.subject}` : null);
  header("from", nameList(mail.from) ? `发件人：${nameList(mail.from)}` : null);
  header("to", nameList(mail.to) ? `收件人：${nameList(mail.to)}` : null);
  header("cc", nameList(mail.cc) ? `抄送：${nameList(mail.cc)}` : null);
  header("date", mail.date && !Number.isNaN(mail.date.getTime()) ? `时间：${mail.date.toISOString()}` : null);

  const text = mail.text ?? "";
  let lineCount = 0;
  text.split(/\r?\n/).forEach((line, index) => {
    const content = line.trim();
    if (!content) return;
    lineCount += 1;
    builder.block("paragraph", content, { nativeRef: `eml:line:${String(index + 1)}` });
  });
  const html = typeof mail.html === "string" ? mail.html : Buffer.isBuffer(mail.html) ? mail.html.toString("utf8") : "";
  // 有纯文本正文时，HTML 部分只补表格，字不重复出现；只有 HTML 时整份读。
  if (html) readHtml(html, builder, "eml", lineCount === 0 ? {} : { tablesOnly: true });
  if (lineCount === 0 && !html) builder.warn("email-without-body");

  const attachments: EmailAttachment[] = [];
  mail.attachments.forEach((attachment, index) => {
    // 有的邮件客户端把附件名里的中文写成编码词（=?UTF-8?B?…?=），mailparser 不解开它。
    const filename = decodeFilename(attachment.filename) || `attachment-${String(index + 1)}`;
    const content = Buffer.isBuffer(attachment.content) ? attachment.content : Buffer.from(attachment.content as Uint8Array);
    if (content.length === 0) return;
    attachments.push({ filename, contentType: attachment.contentType || "application/octet-stream", buffer: content });
    builder.block("paragraph", `附件：${filename}（${String(Math.max(1, Math.round(content.length / 1024)))} KB）`, {
      nativeRef: `eml:attachment:${String(index + 1)}`,
    });
  });
  return { attachments };
}

/** 附件名：解开编码词，去掉路径（只要文件名本身）。 */
function decodeFilename(raw: string | false | undefined): string {
  if (!raw) return "";
  const decoded = raw.replace(/^=\?UTF-8\?([BQ])\?([^?]+)\?=$/i, (whole, encoding: string, body: string) => {
    try {
      if (encoding.toUpperCase() === "B") return Buffer.from(body, "base64").toString("utf8");
      return Buffer.from(body.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))), "binary").toString("latin1");
    } catch {
      return whole;
    }
  });
  return basename(decoded.replace(/\\/g, "/"));
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).trim();
}

function nameList(field: ParsedMail["from"] | ParsedMail["cc"]): string {
  const objects = field ? (Array.isArray(field) ? field : [field]) : [];
  return objects
    .flatMap((item) => item.value.map((address) => (address.name ? `${address.name}<${address.address}>` : address.address)))
    .join("；");
}
