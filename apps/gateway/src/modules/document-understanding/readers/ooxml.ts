/**
 * 读 OOXML（docx、xlsx、pptx 的容器）要用的几个小工具。只用正则和字符串，
 * 不引 XML 解析库：OOXML 的标签名带命名空间前缀，前缀各家写法不一，按“本地名”找最稳。
 */
import JSZip from "jszip";

export interface XmlElement {
  /** 开始标签里的属性串。 */
  attributes: string;
  /** 一对标签中间的内容。 */
  inner: string;
  /** 在父串里的起止位置。 */
  start: number;
  end: number;
}

/** 带命名空间前缀的标签名里，前缀这一段（含冒号）。整段可有可无。 */
const NAMESPACE_PREFIX = "(?:[\\w.-]*:)?";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 属性值。名字可以带前缀（r:id），带了就只认带这个前缀的。找不到返回 undefined。 */
export function attribute(attributes: string, name: string): string | undefined {
  const qualified = name.includes(":") ? escapeRegExp(name) : `${NAMESPACE_PREFIX}${escapeRegExp(name)}`;
  const match = new RegExp(`(?:^|\\s)${qualified}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attributes);
  if (!match) return undefined;
  return decodeXmlEntities(match[2] ?? match[3] ?? "");
}

/** 在一段 XML 里找出某个本地名的直接子元素，同名标签嵌套时只取最外层。 */
export function childElements(xml: string, localName: string): XmlElement[] {
  // 组 1 是开始标签的属性，组 2 标记自闭合。
  const pattern = new RegExp(
    `<${NAMESPACE_PREFIX}${escapeRegExp(localName)}\\b([\\s\\S]*?)(/?)>|<\\/${NAMESPACE_PREFIX}${escapeRegExp(localName)}\\s*>`,
    "g",
  );
  const elements: XmlElement[] = [];
  let depth = 0;
  let start = -1;
  let attributes = "";
  let innerStart = -1;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    if (match[0].startsWith("</")) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start >= 0) {
        elements.push({ attributes, inner: xml.slice(innerStart, match.index), start, end: pattern.lastIndex });
        start = -1;
      }
      continue;
    }
    if (match[2] === "/") {
      if (depth === 0) elements.push({ attributes: match[1] ?? "", inner: "", start: match.index, end: pattern.lastIndex });
      continue;
    }
    if (depth === 0) {
      start = match.index;
      attributes = match[1] ?? "";
      innerStart = pattern.lastIndex;
    }
    depth += 1;
  }
  if (depth > 0 && start >= 0) elements.push({ attributes, inner: xml.slice(innerStart), start, end: xml.length });
  return elements;
}

/** 某个本地名的全部直接子元素，只要内部内容。 */
export function allElements(xml: string, localName: string): string[] {
  return childElements(xml, localName).map((element) => element.inner);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x")) return safeCodePoint(Number.parseInt(entity.slice(2), 16), whole);
    if (entity.startsWith("#")) return safeCodePoint(Number.parseInt(entity.slice(1), 10), whole);
    return ENTITIES[entity] ?? whole;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/** 一段 XML 里某些文本标签的文字，按出现顺序。 */
export function textRuns(xml: string, localNames: string[]): string[] {
  // 组 1 是标签的本地名，组 2 是文字。
  const pattern = new RegExp(
    `<${NAMESPACE_PREFIX}(${localNames.map(escapeRegExp).join("|")})\\b(?:\\s[\\s\\S]*?)?(?:/>|>([\\s\\S]*?)<\\/${NAMESPACE_PREFIX}\\1\\s*>)`,
    "g",
  );
  const texts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml)) !== null) {
    const value = decodeXmlEntities(match[2] ?? "");
    if (value) texts.push(value);
  }
  return texts;
}

export async function loadZip(buffer: Buffer): Promise<JSZip> {
  return JSZip.loadAsync(buffer);
}

export async function zipText(zip: JSZip, path: string): Promise<string | null> {
  const entry = zip.file(path);
  if (!entry) return null;
  return entry.async("string");
}

export async function zipEntryBytes(zip: JSZip, path: string): Promise<Buffer | null> {
  const entry = zip.file(path);
  if (!entry) return null;
  return Buffer.from(await entry.async("uint8array"));
}

export async function zipEntries(zip: JSZip, pattern: RegExp): Promise<Array<{ path: string; data: Buffer }>> {
  const entries: Array<{ path: string; data: Buffer }> = [];
  for (const path of Object.keys(zip.files)) {
    if (!pattern.test(path) || zip.files[path]!.dir) continue;
    entries.push({ path, data: Buffer.from(await zip.files[path]!.async("uint8array")) });
  }
  return entries;
}

/** 一个部件的关系文件路径：ppt/slides/slide1.xml → ppt/slides/_rels/slide1.xml.rels。 */
export function relationshipsPathOf(partPath: string): string {
  const segments = partPath.split("/");
  const name = segments.pop()!;
  return [...segments, "_rels", `${name}.rels`].join("/");
}

/** 解析关系文件（*.rels）：编号到目标的映射。 */
export async function readRelationships(zip: JSZip, path: string): Promise<Map<string, { target: string; type: string }>> {
  const xml = await zipText(zip, path);
  const relations = new Map<string, { target: string; type: string }>();
  if (!xml) return relations;
  for (const element of childElements(xml, "Relationship")) {
    const id = attribute(element.attributes, "Id");
    const target = attribute(element.attributes, "Target");
    if (id && target) relations.set(id, { target, type: attribute(element.attributes, "Type") ?? "" });
  }
  return relations;
}

/** 把关系里的相对路径折成包内的完整路径。 */
export function resolvePartPath(sourcePath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const segments = sourcePath.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== "." && segment !== "") segments.push(segment);
  }
  return segments.join("/");
}

export interface ChartSeries {
  name: string | null;
  categories: string[];
  values: string[];
}

/** 图表的数据（c:chart）。Office 把每个数据点的值缓存在图表文件里，读它比看图准。 */
export function parseChartXml(xml: string): ChartSeries[] {
  const series: ChartSeries[] = [];
  for (const inner of allElements(xml, "ser")) {
    const nameBlock = childElements(inner, "tx")[0];
    const name = nameBlock ? textRuns(nameBlock.inner, ["v"])[0] ?? null : null;
    const categories = valuesOf(inner, "cat");
    const values = valuesOf(inner, "val");
    if (categories.length === 0 && values.length === 0) continue;
    series.push({ name, categories, values });
  }
  return series;
}

function valuesOf(series: string, block: string): string[] {
  const container = childElements(series, block)[0];
  if (!container) return [];
  const points = childElements(container.inner, "pt").map((point) => ({
    index: Number(attribute(point.attributes, "idx") ?? "0"),
    value: textRuns(point.inner, ["v"])[0] ?? "",
  }));
  if (points.length === 0) return textRuns(container.inner, ["v"]);
  points.sort((left, right) => left.index - right.index);
  return points.map((point) => point.value);
}

/** 图表数据写成一行一句话，每个系列一句。 */
export function chartSentences(series: ChartSeries[]): string {
  return series.map((item) => {
    const label = item.name ? `“${item.name}”` : "数据";
    if (item.categories.length > 0) {
      const pairs = item.values.map((value, index) => `${item.categories[index] ?? String(index + 1)}=${value}`);
      return `图表 ${label}：${pairs.join("；")}`;
    }
    return `图表 ${label}：${item.values.join("；")}`;
  }).join("\n");
}

export const MIME_BY_EXTENSION: Record<string, string> = {
  ".avif": "image/avif", ".bmp": "image/bmp", ".emf": "image/emf", ".gif": "image/gif", ".heic": "image/heic", ".heif": "image/heif",
  ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".tif": "image/tiff",
  ".tiff": "image/tiff", ".webp": "image/webp", ".wmf": "image/wmf",
};

export function mimeOfPath(path: string): string {
  const extension = `.${path.split(".").pop()!.toLowerCase()}`;
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

/** 这种图能不能做文字识别。矢量图（emf、wmf、svg）读不了。 */
export function isOcrableImage(mime: string): boolean {
  return /^image\/(png|jpe?g|gif|webp|bmp|tiff?|hei[cf]|avif)$/.test(mime);
}

/** 识别工具认的文件后缀。 */
export function extensionOfMime(mime: string): string {
  const kind = /^image\/[a-z]+?((?:jpe?g|png|gif|webp|bmp|tiff?|hei[cf]|avif)$)/.exec(mime)?.[1] ?? "png";
  return `.${kind === "jpeg" ? "jpg" : kind}`;
}
