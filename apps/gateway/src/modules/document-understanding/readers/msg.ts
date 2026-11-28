import * as msgreader from "@kenjiuno/msgreader";
import { decompressRTF } from "@kenjiuno/decompressrtf";
import type { ReaderBuilder } from "./builder.js";
import { decodeText, declaredCharset, readHtml } from "./html.js";
import { decoderLabelForCodepage, rtfToText } from "./rtf.js";
import type { ReadAttachment } from "./index.js";

// 这个库是 CommonJS 的，类型文件却按 ES 模块写。只用到两个方法，这里照着声明一份。
// 按 ES 模块引入时它的默认导出外面还包着一层，所以两种形状都认。
interface MsgReaderInstance {
  /** 读文件以前可以设：按哪种编码解单字节存的字。 */
  parserConfig?: { ansiEncoding?: string };
  getFileData(): unknown;
  getAttachment(attachment: unknown): { fileName?: string; content: Uint8Array };
}
type MsgReaderConstructor = new (data: DataView) => MsgReaderInstance;
const imported = (msgreader as unknown as { default?: unknown }).default;
const MsgReader = (typeof imported === "function" ? imported : (imported as { default?: unknown } | undefined)?.default) as MsgReaderConstructor;

/** 库读出来的一封邮件里我们用得到的字段（它的类型很宽，这里只列用到的）。 */
interface MsgMail {
  /** Outlook 条目的类别：IPM.Note 是邮件，IPM.Appointment 是会议邀请，IPM.Contact 是联系人。 */
  messageClass?: string;
  subject?: string;
  senderName?: string;
  senderEmail?: string;
  body?: string;
  bodyHtml?: string;
  html?: Uint8Array;
  /** 只有富文本格式的邮件，正文只存在这里（压缩的 RTF）。 */
  compressedRtf?: Uint8Array;
  clientSubmitTime?: string;
  messageDeliveryTime?: string;
  recipients?: MsgRecipient[];
  attachments?: MsgAttachment[];
  /** 邮件里单字节存的字（正文、主题、收件人）用的 Windows 代码页。新一点的 Outlook 才记。 */
  messageCodepage?: number;
  /** 写这封邮件的 Outlook 的语言区域设置。 */
  messageLocaleId?: number;
  /** 发到网上时用的字符集编号：20127 是 ASCII，65001 是 UTF-8，50220 是日文的 ISO 编码。 */
  internetCodepage?: number;
}

interface MsgRecipient {
  name?: string;
  email?: string;
  smtpAddress?: string;
  recipType?: string;
}

interface MsgAttachment {
  fileName?: string;
  fileNameShort?: string;
}

/** 语言区域设置里的语言编号（低 10 位）→ 这种语言在 Windows 上的代码页。没列的西欧语言都是 1252。 */
const LANGUAGE_CODEPAGES: Record<number, number> = {
  0x01: 1256, 0x02: 1251, 0x05: 1250, 0x08: 1253, 0x0d: 1255, 0x0e: 1250, 0x11: 932, 0x12: 949, 0x15: 1250, 0x18: 1250,
  0x19: 1251, 0x1a: 1250, 0x1b: 1250, 0x1c: 1250, 0x1e: 874, 0x1f: 1254, 0x22: 1251, 0x23: 1251, 0x24: 1250, 0x25: 1257,
  0x26: 1257, 0x27: 1257, 0x2a: 1258,
};

/** 中文：台湾、香港、澳门是繁体（950），其余按简体（936）。 */
const TRADITIONAL_CHINESE_REGIONS = new Set([1, 3, 5]);

function localeCodepage(localeId: number | undefined): number | null {
  if (typeof localeId !== "number") return null;
  const language = localeId & 0x3ff;
  if (language === 0x04) return TRADITIONAL_CHINESE_REGIONS.has((localeId >> 10) & 0x3f) ? 950 : 936;
  return LANGUAGE_CODEPAGES[language] ?? 1252;
}

/** 富文本开头记着写它的那台机器的代码页（\\ansicpg936 这种）。 */
function codepageOfRtf(rtf: Buffer): number | null {
  const match = /\\ansicpg(\d+)/.exec(rtf.subarray(0, 512).toString("latin1"));
  return match ? Number(match[1]) : null;
}

/**
 * 库用的编码名（iconv-lite 的叫法）。认识的代码页才有，ASCII 和各种传输用的字符集没有。
 */
function encodingName(codepage: number | null | undefined): string | null {
  if (codepage === 65001) return "utf8";
  if (codepage === 874) return "windows-874";
  if (codepage !== null && codepage !== undefined) {
    if ([932, 936, 949, 950].includes(codepage)) return `cp${String(codepage)}`;
    if (codepage >= 1250 && codepage <= 1258) return `windows-${String(codepage)}`;
  }
  return null;
}

function decodeWith(bytes: Buffer, codepage: number): string | null {
  try {
    return new TextDecoder(decoderLabelForCodepage(codepage), { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** 用拉丁字母拼写的代码页。这种文字里高出 ASCII 的字是少数。 */
const LATIN_CODEPAGES = new Set([1250, 1252, 1254, 1257, 1258]);

/** 解出来的字对不对：错的代码页会解出看不见的控制字，或者半个汉字变成的替代符。 */
function looksRight(text: string, codepage: number): boolean {
  let high = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code === 0xfffd || (code >= 0x80 && code < 0xa0)) return false;
    if (code >= 0x80) high += 1;
  }
  // 拉丁字母的文字大半成了高位字：这是没解对的双字节的字（中文、日文按西文的代码页解了）。
  return !LATIN_CODEPAGES.has(codepage) || high <= Math.max(4, text.length * 0.4);
}

/**
 * 这封邮件里按代码页存的字该用哪个代码页解。
 *
 * 正文、主题、收件人凡是能用本机的代码页写出来的，Outlook 就只按代码页存，不存 Unicode 的一份
 * （中文 Outlook 写的中文邮件都是这样）。库默认一个字节一个字节地解，中文和日文就成了乱码。
 * 代码页按可信程度依次找：邮件记的、语言区域设置对应的、富文本里记的、上网用的。
 * 找到的先拿正文试解一次，解出来不对就换下一个。
 */
function legacyCodepage(mail: MsgMail, rtf: Buffer | null): number | null {
  const candidates = [mail.messageCodepage, localeCodepage(mail.messageLocaleId), rtf ? codepageOfRtf(rtf) : null, mail.internetCodepage]
    .filter((codepage): codepage is number => encodingName(codepage) !== null);
  const body = mail.body ?? "";
  // 全是 ASCII 就没有解错的可能。
  if ([...body].every((char) => char.charCodeAt(0) < 0x80)) return candidates[0] ?? null;
  const bytes = Buffer.from(body, "latin1");
  return candidates.find((codepage) => {
    const decoded = decodeWith(bytes, codepage);
    return decoded !== null && looksRight(decoded, codepage);
  }) ?? null;
}

/** 名字外面的引号去掉（Exchange 爱把地址当名字再用引号包起来）。名字就是地址的，只算地址。 */
function displayName(raw: string | undefined, email: string): string {
  const name = (raw ?? "").replace(/^["'](.*)["']$/s, "$1").trim();
  return name === email ? "" : name;
}

/** 一组收件人写成一行：“名字<邮箱>；名字<邮箱>”。 */
function addressList(recipients: MsgRecipient[], type: string): string {
  return recipients
    .filter((item) => (item.recipType ?? "to") === type)
    .flatMap((item) => {
      const email = item.smtpAddress || item.email || "";
      const name = displayName(item.name, email);
      const shown = name ? (email ? `${name}<${email}>` : name) : email;
      return shown ? [shown] : [];
    })
    .join("；");
}

export interface MsgReading {
  attachments: ReadAttachment[];
  /**
   * 正文只以富文本（RTF）形式存在时，从里面取出来的字，一行一项。
   * 有纯文本或网页正文的邮件这里是空的。
   */
  rtfLines: string[];
}

interface OpenedMsg {
  reader: MsgReaderInstance;
  mail: MsgMail;
  /** 解压后的富文本。解不开是 null。 */
  rtf: Buffer | null;
  rtfFailed: boolean;
}

function readMail(reader: MsgReaderInstance): MsgMail {
  const mail = reader.getFileData() as (MsgMail & { error?: unknown }) | null;
  // 不是 msg 的文件，库不报错，只回一个带 error 的空壳。真文件都有类别（IPM.Note、IPM.Appointment 这些）。
  if (!mail || mail.error !== undefined || typeof mail.messageClass !== "string" || !mail.messageClass) throw new Error("not a msg file");
  return mail;
}

function decompress(mail: MsgMail): { rtf: Buffer | null; rtfFailed: boolean } {
  if (!mail.compressedRtf?.length) return { rtf: null, rtfFailed: false };
  try {
    return { rtf: Buffer.from(decompressRTF([...mail.compressedRtf])), rtfFailed: false };
  } catch {
    return { rtf: null, rtfFailed: true };
  }
}

/**
 * 打开一个 msg 文件。不是 msg 的、打不开的、里面什么都没有的，都报 msg_invalid。
 * 读两遍：第一遍拿到代码页，第二遍按它解单字节存的字。
 */
function openMsg(buffer: Buffer): OpenedMsg {
  try {
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const first = new MsgReader(view);
    const mail = readMail(first);
    const rich = decompress(mail);
    const codepage = legacyCodepage(mail, rich.rtf);
    if (codepage === null) return { reader: first, mail, ...rich };
    try {
      const second = new MsgReader(view);
      second.parserConfig = { ansiEncoding: encodingName(codepage)! };
      return { reader: second, mail: readMail(second), ...rich };
    } catch {
      // 这个代码页库不认识：用第一遍的结果。
      return { reader: first, mail, ...rich };
    }
  } catch {
    throw new Error("msg_invalid");
  }
}

/**
 * Outlook 的邮件文件（msg）：主题、发件人、收件人、抄送、时间、正文逐行，HTML 里的表格，附件清单。
 * 读法同 eml。附件原样交回去，由调用方逐个入库。位置记到正文的第几行。
 */
export async function readMsg(buffer: Buffer, builder: ReaderBuilder): Promise<MsgReading> {
  const { reader, mail, rtf, rtfFailed } = openMsg(buffer);
  const recipients = mail.recipients ?? [];
  const to = addressList(recipients, "to");
  const cc = addressList(recipients, "cc");
  const name = displayName(mail.senderName, mail.senderEmail ?? "");
  const sender = mail.senderEmail || name ? `发件人：${name ? `${name}<${mail.senderEmail ?? ""}>` : mail.senderEmail}` : null;
  const sentAt = mail.clientSubmitTime ?? mail.messageDeliveryTime ?? "";
  const sent = sentAt ? new Date(sentAt) : null;
  const headers: Array<[field: string, value: string | null]> = [
    ["subject", mail.subject ? `主题：${mail.subject}` : null],
    ["from", sender],
    ["to", to ? `收件人：${to}` : null],
    ["cc", cc ? `抄送：${cc}` : null],
    ["date", sent && !Number.isNaN(sent.getTime()) ? `时间：${sent.toISOString()}` : sentAt ? `时间：${sentAt}` : null],
  ];
  for (const [field, value] of headers) {
    if (value) builder.block("header", value, { nativeRef: `msg:header:${field}` });
  }

  let lineCount = 0;
  (mail.body ?? "").split(/\r?\n/).forEach((line, index) => {
    const content = line.trim();
    if (!content) return;
    lineCount += 1;
    builder.block("paragraph", content, { nativeRef: `msg:line:${String(index + 1)}` });
  });
  // 有纯文本正文时，HTML 部分只补表格，字不重复出现；只有 HTML 时整份读。
  const html = mail.bodyHtml ?? (mail.html ? decodeHtml(mail.html, mail.internetCodepage) : "");
  if (html) readHtml(html, builder, "msg", lineCount === 0 ? {} : { tablesOnly: true });
  // 正文只以富文本存的邮件：直接从富文本里取字，一行一项，同纯文本正文。
  const rtfLines = lineCount === 0 && !html && rtf ? rtfToText(rtf).split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
  if (rtfFailed) builder.warn("rtf-body-unread");
  if (lineCount === 0 && !html && rtfLines.length === 0) builder.warn("email-without-body");

  const attachments: ReadAttachment[] = [];
  (mail.attachments ?? []).forEach((attachment, index) => {
    try {
      const file = reader.getAttachment(attachment as never);
      const content = Buffer.from(file.content);
      if (content.length === 0) return;
      // 附件名去掉路径，只要文件名本身。
      const filename = (file.fileName || attachment.fileNameShort || `attachment-${String(index + 1)}`).replace(/\\/g, "/").split("/").pop()!;
      attachments.push({ filename, buffer: content });
      builder.block("paragraph", `附件：${filename}（${String(Math.max(1, Math.round(content.length / 1024)))} KB）`, {
        nativeRef: `msg:attachment:${String(index + 1)}`,
      });
    } catch {
      builder.warn("attachment-unread", `msg:attachment:${String(index + 1)}`);
    }
  });
  return { attachments, rtfLines };
}

/** 按字节存的网页正文。编码先看网页头部的声明，没有声明按邮件记的代码页。 */
function decodeHtml(bytes: Uint8Array, internetCodepage: number | undefined): string {
  const buffer = Buffer.from(bytes);
  const declared =
    declaredCharset(buffer.subarray(0, 4096).toString("latin1"))
    ?? (typeof internetCodepage === "number" && Boolean(encodingName(internetCodepage)) && internetCodepage !== 65001
      ? decoderLabelForCodepage(internetCodepage)
      : null);
  return decodeText(buffer, declared);
}
