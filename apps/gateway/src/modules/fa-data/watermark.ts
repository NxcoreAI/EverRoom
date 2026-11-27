/**
 * 给 PDF 打水印：每一页斜着铺一层浅灰小字。原件的内容不动，也不存文件、不写记录。
 * 放在本地网关做（方案 5.4），照线上版云函数的意思做。分发记录由界面走写入接口另记。
 *
 * 水印是中文，要往 PDF 里嵌一套中文字体。仓库里没有能用的字体文件，用这台电脑系统自带的。
 * 嵌的时候只嵌水印用到的字，多大的字库嵌进去都只多几十 KB。解析字体文件靠 pdf-lib 配套的 fontkit。
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import {
  beginText,
  endText,
  PDFDocument,
  type PDFFont,
  popGraphicsState,
  pushGraphicsState,
  setFillingGrayscaleColor,
  setFontAndSize,
  setGraphicsState,
  setTextMatrix,
  showText,
} from "pdf-lib";
import { FaDataError } from "./errors.js";

export interface WatermarkFont {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** 字号和行距：十六磅的浅灰字，行距是字号的四倍，隔着看得出是一层字，又不压住正文。 */
const FONT_SIZE = 16;
const LINE_GAP = 4;
/** 同一行里相邻两段之间的空白，是字号的几倍。 */
const WORD_GAP = 5;
/** 字有多灰、多透明。两样合起来，落在白纸上大约是一成灰。 */
const GRAY = 0.4;
const OPACITY = 0.2;
/** 水印文字最长多少个字。 */
export const WATERMARK_TEXT_MAX = 100;

const NO_FONT_MESSAGE = "这台电脑上没有找到能用的中文字体，暂时打不了水印";

/**
 * 各平台系统自带的、一个文件就是一套字体的中文字库，按先后试。
 * TTC 是一个文件装好几套，pdf-lib 认不了，所以不列。
 */
const FONT_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  darwin: [
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
    join(homedir(), "Library", "Fonts", "Arial Unicode.ttf"),
  ],
  win32: [join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "simhei.ttf"), join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "Deng.ttf"), join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "simkai.ttf"), join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "simfang.ttf")],
  linux: [
    "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
    "/usr/share/fonts/truetype/droid/DroidSansFallback.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/truetype/arphic/ukai.ttf",
  ],
};

let cached: WatermarkFont | null = null;

function fontAt(path: string): WatermarkFont | null {
  try {
    return existsSync(path) ? { name: path, bytes: new Uint8Array(readFileSync(path)) } : null;
  } catch {
    return null;
  }
}

/** 候选里这台电脑上真有的那几份，用过的那份排在最前。 */
function candidates(): string[] {
  const existing = (FONT_CANDIDATES[process.platform] ?? []).filter((path) => existsSync(path));
  return cached ? [cached.name, ...existing.filter((path) => path !== cached?.name)] : existing;
}

/** 这台电脑上能嵌进 PDF 的中文字体，name 是它的文件路径。按平台找系统自带的单文件 TTF 或 OTF，找到一份就缓存。找不到返回 null。 */
export function findChineseFont(): WatermarkFont | null {
  if (cached) return cached;
  for (const path of candidates()) {
    const found = fontAt(path);
    if (found) {
      cached = found;
      return found;
    }
  }
  return null;
}

/** 把中文字体嵌进文档。有一份 pdf-lib 解析不了，就忘掉它、换下一位候选。 */
async function embedChineseFont(doc: PDFDocument): Promise<PDFFont> {
  for (const path of candidates()) {
    const typeface = path === cached?.name ? cached : fontAt(path);
    if (!typeface) continue;
    try {
      const font = await doc.embedFont(typeface.bytes, { subset: true });
      cached = typeface;
      return font;
    } catch {
      cached = null;
    }
  }
  throw new FaDataError("not_ready", NO_FONT_MESSAGE);
}

/** 水印文字：不是文字、只有空白、太长都拦下。控制字符和多余的空白并成一个空格。 */
export function watermarkTextOf(value: unknown): string {
  if (typeof value !== "string") throw new FaDataError("invalid_value", "水印文字要是文字", "watermark_text");
  const chars = [...value].map((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 32 || code === 127 ? " " : char;
  });
  const text = chars.join("").replace(/\s+/gu, " ").trim();
  if (!text) throw new FaDataError("invalid_value", "水印文字不能为空", "watermark_text");
  if ([...text].length > WATERMARK_TEXT_MAX) throw new FaDataError("invalid_value", `水印文字不能超过 ${String(WATERMARK_TEXT_MAX)} 个字`, "watermark_text");
  return text;
}

/**
 * 水印里的字，字体都要有。pdf-lib 遇到字体没有的字会悄悄换成空格子，所以写以前先查一遍。
 * 标准字体没有这张表，写不出的字在编码那一步会自己报错。
 */
function assertCovered(font: PDFFont, text: string): void {
  let supported: number[];
  try {
    supported = font.getCharacterSet();
  } catch {
    return;
  }
  const known = new Set(supported);
  const missing = [...new Set([...text])].filter((char) => !known.has(char.codePointAt(0) ?? 0));
  if (missing.length > 0) throw new FaDataError("invalid_value", `水印里有这份字体没有的字：${missing.join("、")}`, "watermark_text");
}

/**
 * 版式的实现，字体由调用方嵌好交进来：平时是系统中文字体，测试和样张用标准字体。
 * 每页一层：字转 45 度，按行和列平铺；相邻两行错开半个格子，免得字缝对着字缝、看着像一条条空带。
 */
export async function stampWatermark(input: Uint8Array, text: string, embed: (doc: PDFDocument) => Promise<PDFFont>): Promise<Uint8Array> {
  const line = watermarkTextOf(text);
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(input, { updateMetadata: false });
  } catch {
    throw new FaDataError("invalid_value", "这份文件不是能打开的 PDF，打不了水印", "document_id");
  }
  // fontkit 是一份文档登记一次，标准字体不用登记。
  doc.registerFontkit(fontkit);
  const font = await embed(doc);
  assertCovered(font, line);
  let encoded;
  try {
    encoded = font.encodeText(line);
  } catch {
    throw new FaDataError("invalid_value", "水印里有这份字体写不了的字", "watermark_text");
  }
  const state = doc.context.obj({ Type: "ExtGState", ca: OPACITY, CA: OPACITY });
  const textWidth = font.widthOfTextAtSize(line, FONT_SIZE);
  const stepX = textWidth + FONT_SIZE * WORD_GAP;
  const stepY = FONT_SIZE * LINE_GAP;
  const cos = Math.SQRT1_2;
  const sin = Math.SQRT1_2;

  for (const page of doc.getPages()) {
    const box = page.getCropBox();
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    // 页面转了 45 度以后，四个角落都落在外接圆上。要盖满这一页，格子得铺到圆的半径那么远。
    const reach = (box.width + box.height) / (2 * Math.SQRT2);
    const columns = Math.ceil(reach / stepX) + 1;
    const rows = Math.ceil(reach / stepY) + 1;
    const fontKey = page.node.newFontDictionary("FaFwm", font.ref);
    const stateKey = page.node.newExtGState("FaGSwm", state);
    // 一页只开一次文字块：每段字只占一条定位和一条显示，文件大不了多少。
    const operators = [
      pushGraphicsState(), setGraphicsState(stateKey), setFillingGrayscaleColor(GRAY),
      beginText(), setFontAndSize(fontKey, FONT_SIZE),
    ];
    for (let row = -rows; row <= rows; row += 1) {
      const shift = Math.abs(row) % 2 === 1 ? stepX / 2 : 0;
      for (let column = -columns; column <= columns; column += 1) {
        operators.push(
          setTextMatrix(cos, sin, -sin, cos, centerX + column * stepX + shift - textWidth / 2, centerY + row * stepY),
          showText(encoded),
        );
      }
    }
    operators.push(endText(), popGraphicsState());
    page.pushOperators(...operators);
  }
  return doc.save();
}

/** 在每一页斜着铺一层浅灰小字，返回新的 PDF。原件的内容不动。没给字体就用这台电脑系统自带的中文字体。 */
export async function watermarkPdf(input: Uint8Array, text: string, font?: WatermarkFont): Promise<Uint8Array> {
  // 先查文字，再看字体：文字不对时，报的是文字，不是字体。
  watermarkTextOf(text);
  return stampWatermark(input, text, async (doc) => {
    if (!font) return embedChineseFont(doc);
    try {
      return await doc.embedFont(font.bytes, { subset: true });
    } catch {
      throw new FaDataError("not_ready", `这份字体用不了：${font.name}`);
    }
  });
}
