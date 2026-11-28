/**
 * RTF → 纯文字。只取正文里的字、段落和表格的格，跳过字体表、颜色表这些不显示的部分。
 *
 * 用在 Outlook 邮件文件里只有富文本的正文上。本机的 LibreOffice 读不了 Outlook 存的那种
 * 带网页标记的 RTF（\fromhtml1），转出来是空的，所以自己读。
 * 按 RTF 规范处理：组、控制词、控制符号、十六进制转义、Unicode 转义和回落字符、代码页。
 */

/** 组一开头是这些控制词的，整组不显示。 */
const HIDDEN_GROUPS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "listtable", "listoverridetable", "generator", "pict", "object",
  "objdata", "header", "footer", "headerl", "headerr", "footerl", "footerr", "headerf", "footerf", "ftnsep",
  "ftnsepc", "aftnsep", "aftnsepc", "panose", "latentstyles", "datastore", "rsidtbl", "themedata",
  "colorschememapping", "listpicture", "mmath", "shppict", "fldinst", "nesttableprops", "nestrow", "keywords",
  "author", "title", "subject", "comment", "doccomm", "company", "manager", "category", "bkmkstart", "bkmkend",
  "listtext", "xmlnstbl", "xmlnssa",
]);

/** 显示成换行的控制词。表格的一行（\row）到头也换行。 */
const LINE_BREAKS = new Set(["par", "line", "sect", "page", "row"]);

/** 控制符号显示成的字。 */
const SYMBOLS: Record<string, string> = {
  emdash: "—", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”",
  emspace: "\u00a0", enspace: "\u00a0", qmspace: "\u00a0", "_": "-", "~": "\u00a0",
};

/** 字体的字符集（\fcharsetN）→ 代码页。没列的按文档的代码页。 */
const CHARSET_CODEPAGES: Record<number, number> = {
  128: 932, 134: 936, 129: 949, 136: 950, 161: 874, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257,
  204: 1251, 238: 1250,
};

const MAX_CONTROL_WORD_LENGTH = 32;

/** RTF 的代码页 → 国际通用的编码名。认不出的回落到 latin1。 */
export function decoderLabelForCodepage(codepage: number): string {
  if (codepage === 65001) return "utf-8";
  if (codepage === 932) return "shift_jis";
  if (codepage === 936) return "gbk";
  if (codepage === 949) return "euc-kr";
  if (codepage === 950) return "big5";
  if (codepage === 874) return "windows-874";
  if (codepage >= 1250 && codepage <= 1258) return `windows-${String(codepage)}`;
  if (codepage === 10000) return "macintosh";
  if (codepage === 437) return "ibm437";
  if (codepage === 850) return "ibm850";
  return "latin1";
}

/** \uN 的数字是带符号的 16 位：超过 32767 的写成负数。 */
function unicodeUnit(parameter: number): string {
  const unit = parameter < 0 ? parameter + 65_536 : parameter;
  if (!Number.isInteger(unit) || unit < 0 || unit > 0x10FFFF) return "";
  return String.fromCodePoint(unit);
}

function decodeBytes(bytes: number[], codepage: number): string {
  try {
    return new TextDecoder(decoderLabelForCodepage(codepage)).decode(Uint8Array.from(bytes));
  } catch {
    return Buffer.from(bytes).toString("latin1");
  }
}

/**
 * RTF → 纯文字。段落之间换行，制表符和表格的格与格之间留一个制表符。
 * 连续的空行只留一个。
 *
 * Unicode 的写法（\uN）后面跟着给旧程序看的回落字符，个数由最近的 \ucN 定，跳过去不显示。
 * 按规范：回落里一个字、一个十六进制字节、一个控制词或控制符号都算一个；遇到括号就停。
 */
export function rtfToText(rtf: Buffer | string): string {
  const source = typeof rtf === "string" ? rtf : rtf.toString("latin1");
  const out: string[] = [];
  // 每个 { 记一项：从这一组起是不是不显示。外面还有不显示的组时，里面的组关掉也还是不显示。
  const groups: boolean[] = [];
  let hiddenCount = 0;
  /** 每个组开头时的回落字符个数。\ucN 只管本组，组结束就恢复。 */
  const fallbackLengths: number[] = [];
  /** 这个组开头的控制词还没有读：组开头的控制词决定这一组显不显示。 */
  let atGroupStart = false;
  let afterStar = false;
  let documentCodepage = 1252;
  /** 字体编号 → 字符集。读字体表的时候顺手记下来：十六进制转义按字体的字符集解码。 */
  const fontCharsets = new Map<number, number>();
  let currentFont = 0;
  /** 连着的十六进制转义先攒成字节，遇到别的再解码（一个汉字占两个字节）。 */
  let pending: number[] = [];
  let pendingCodepage = 1252;
  /** \ucN 定的：\uN 后面跟着几个回落字符，读的时候跳过去。 */
  let fallbackLength = 1;
  let fallbackToSkip = 0;
  /** 修订时删掉的字（\deleted）：现在读到的正文里不该有。同别的字属性一样只管到本组结束。 */
  let deleted = false;
  const deletedByGroup: boolean[] = [];
  /** 哪些组是脚注。脚注是正文的一部分，前后各起一行，别和别的字粘在一起。 */
  const footnoteGroups: boolean[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    if (hiddenCount === 0) out.push(decodeBytes(pending, pendingCodepage));
    pending = [];
  };
  const emit = (text: string) => {
    flush();
    if (hiddenCount === 0 && !deleted) out.push(text);
  };

  let index = 0;
  while (index < source.length) {
    const char = source[index]!;

    if (char === "{") {
      flush();
      groups.push(false);
      fallbackLengths.push(fallbackLength);
      deletedByGroup.push(deleted);
      footnoteGroups.push(false);
      fallbackToSkip = 0;
      atGroupStart = true;
      afterStar = false;
      index += 1;
      continue;
    }
    if (char === "}") {
      flush();
      if (groups.pop()) hiddenCount -= 1;
      fallbackLength = fallbackLengths.pop() ?? 1;
      deleted = deletedByGroup.pop() ?? false;
      if (footnoteGroups.pop()) emit("\n");
      fallbackToSkip = 0;
      atGroupStart = false;
      afterStar = false;
      index += 1;
      continue;
    }
    if (char === "\\") {
      const next = source[index + 1] ?? "";

      // 十六进制转义：\'hh。一个字节，攒着，按当前字体的字符集解码。
      if (next === "'") {
        const hex = source.slice(index + 2, index + 4);
        index += hex.length < 2 ? source.length : 4;
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) continue;
        if (fallbackToSkip > 0) {
          fallbackToSkip -= 1;
          continue;
        }
        if (hiddenCount === 0) {
          if (pending.length === 0) {
            pendingCodepage = CHARSET_CODEPAGES[fontCharsets.get(currentFont) ?? -1] ?? documentCodepage;
          }
          pending.push(Number.parseInt(hex, 16));
        }
        atGroupStart = false;
        continue;
      }

      // 控制符号：反斜杠后面跟一个不是字母的字符。
      if (!/[a-zA-Z]/.test(next)) {
        flush();
        index += 2;
        // \* 开头的组（\*\htmltag84 这种）里是给别的程序看的，不显示。它后面还跟着一个控制词，交给那一支判断。
        if (next === "*") {
          atGroupStart = true;
          afterStar = true;
          continue;
        }
        atGroupStart = false;
        // 回落的字符也可以是一个控制符号，算一个。
        if (fallbackToSkip > 0) {
          fallbackToSkip -= 1;
          continue;
        }
        if (hiddenCount === 0) {
          if (next === "{" || next === "}" || next === "\\") emit(next);
          // 反斜杠后面直接换行，等于一个段落结束。
          else if (next === "\r" || next === "\n") {
            const other = next === "\r" ? "\n" : "\r";
            if (source[index] === other) index += 1;
            emit("\n");
          }
          // \-（软连字符）和 \| 不显示。别的符号（\" 这种）规范里没有定义，照原样当文字。
          else if (!["-", "|", " "].includes(next)) emit(SYMBOLS[next] ?? next);
        }
        continue;
      }

      // 控制词：字母，后面可以跟一个数字，再跟一个空格当分隔符。
      let cursor = index + 1;
      while (cursor < source.length && /[a-zA-Z]/.test(source[cursor]!) && cursor - index <= MAX_CONTROL_WORD_LENGTH) cursor += 1;
      const word = source.slice(index + 1, cursor);
      let parameter: number | null = null;
      const negative = source[cursor] === "-";
      let digits = negative ? cursor + 1 : cursor;
      const digitStart = digits;
      while (digits < source.length && /[0-9]/.test(source[digits]!)) digits += 1;
      if (digits > digitStart) parameter = Number(source.slice(digitStart, digits)) * (negative ? -1 : 1);
      if (source[digits] === " ") digits += 1;
      index = digits;

      if (atGroupStart) {
        atGroupStart = false;
        if (afterStar || HIDDEN_GROUPS.has(word)) {
          afterStar = false;
          groups[groups.length - 1] = true;
          hiddenCount += 1;
          continue;
        }
        if (word === "footnote" || word === "ftnalt") {
          footnoteGroups[footnoteGroups.length - 1] = true;
          if (out.length === 0 || !out[out.length - 1]!.endsWith("\n")) emit("\n");
        }
      }
      afterStar = false;

      // 字体和字符集在字体表里也要读：解码十六进制转义要用。
      if (word === "f" && parameter !== null) {
        flush();
        currentFont = parameter;
        continue;
      }
      if (word === "fcharset" && parameter !== null) {
        fontCharsets.set(currentFont, parameter);
        continue;
      }
      if (hiddenCount > 0) continue;
      // \bin 后面跟着的二进制数据（图片之类）原样跳过，连同控制词算一个回落字符。
      if (word === "bin" && parameter !== null && parameter >= 0) {
        flush();
        if (source[index] === " ") index += 1;
        index += parameter;
        if (fallbackToSkip > 0) fallbackToSkip -= 1;
        continue;
      }
      // 回落的字符也可以是一个控制词（\'hh 已经在上面算过），整个算一个。
      if (fallbackToSkip > 0) {
        fallbackToSkip -= 1;
        continue;
      }
      if (LINE_BREAKS.has(word)) emit("\n");
      else if (word === "cell" || word === "nestcell" || word === "tab") emit("\t");
      else if (word in SYMBOLS) emit(SYMBOLS[word]!);
      else if (word === "uc") fallbackLength = parameter ?? 1;
      else if (word === "deleted") deleted = parameter === null || parameter !== 0;
      else if (word === "ansicpg") {
        flush();
        documentCodepage = parameter ?? 1252;
      } else if (word === "plain") currentFont = 0;
      else if (word === "u" && parameter !== null) {
        emit(unicodeUnit(parameter));
        fallbackToSkip = fallbackLength;
      }
      continue;
    }

    // 普通文字。读到下一个特殊字符为止。文件里的回车换行不算字。
    if (/[{}\\\r\n]/.test(char)) {
      index += 1;
      atGroupStart = false;
      continue;
    }
    let cursor = index;
    while (cursor < source.length && !/[{}\\\r\n]/.test(source[cursor]!)) cursor += 1;
    let run = source.slice(index, cursor);
    index = cursor;
    atGroupStart = false;
    if (fallbackToSkip > 0) {
      // 回落字符是普通字的时候，一个字算一个。
      const skipped = run.slice(0, fallbackToSkip);
      run = run.slice(skipped.length);
      fallbackToSkip -= skipped.length;
    }
    if (run) emit(run);
  }
  flush();

  return out.join("")
    // 不换行的空格换成普通空格：找字、比字的时候两种空格不该算成不同的字。
    .replaceAll("\u00a0", " ")
    .split("\n")
    // 行尾的空白没有意义。
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    // 解不出来的字节（半个汉字之类）和落单的代理字符不留。
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu, "")
    .replaceAll("\uFFFD", "")
    .replaceAll("\u0000", "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
