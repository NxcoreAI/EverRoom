/**
 * 从读出来的内容里找数据：每一个带说明的数字是一处出处。
 *
 * 正文逐段找，表格逐格找（格子里的数看格子里的字、行标签、列表头、表题）。认法写死在程序里：
 * 先找全数字（numbers.ts），再拿旁边的说明去对数据项目的叫法（catalog.ts）。对不上的保留成“没归类”，
 * 照样参与比对。模型只负责给没归类的说法补归类，见 label.ts。
 */
import type {
  CanonicalDocumentArtifact,
  CanonicalDocumentBlock,
  CanonicalDocumentTableCell,
  CanonicalDocumentTable,
} from "../document-understanding/types.js";
import {
  DATE_PATTERN,
  ROUND_PATTERN,
  TEXT_SHAPE,
  faDataItem,
  growthItemOf,
  isGrowthGap,
  kindCompatible,
  labelGroupKey,
  labelOf,
  matchItem,
  stripConnectors,
  type FaDataItem,
  type FaItemGroup,
  type ItemMatch,
} from "./catalog.js";
import {
  basisOf,
  caliberOf,
  findPeriods,
  nearestPeriod,
  scanChineseAmounts,
  scanNumbers,
  unitHintOf,
  type Basis,
  type NumberToken,
  type PeriodHint,
  type UnitHint,
} from "./numbers.js";

export type EvidenceKind = "money" | "percent" | "count" | "text" | "date";
export type EvidencePart = "text" | "table" | "image" | "chart";

export interface ExtractedEvidence {
  /** 数据项目的键；没归类的是“label:”加资料里的说法。 */
  itemKey: string;
  itemName: string;
  groupKey: FaItemGroup;
  kind: EvidenceKind;
  /** 换算到基础单位的数：金额是元，百分比是百分号前的数。 */
  value: number | null;
  unit: string | null;
  currency: string | null;
  /** 文本和日期类的值。 */
  text: string | null;
  period: string;
  periodRaw: string;
  basis: Basis | "unknown";
  caliber: string;
  approx: boolean;
  quote: string;
  labelRaw: string;
  part: EvidencePart;
  locator: string;
  place: string;
  confidence: number;
}

export interface Position {
  part: EvidencePart;
  locator: string;
  place: string;
}

/** 一个数字周围的说明。 */
interface Around {
  /** 从近到远：紧挨数字的前文、行标签、列表头、表题。 */
  labels: string[];
  after: string;
  /** 从这一句开头到这个数字为止的字（带前面紧挨着的标题、指标名）。认叫法用。 */
  before: string;
  /** 只算本句（不带标题之类）：实际、预测、目标从它里面认。 */
  sentence: string;
  /** before 里从哪里起是“上一个数以后”的分句。期间、口径从这里认。 */
  ownStart: number;
  /** 表头、表题给的单位。 */
  unit: UnitHint | null;
  /** 表头给的期间。 */
  period: PeriodHint | null;
  /** 期间已经定死了（一行的几个数按顺序对上了几个期间），不再去借这一句前面的。 */
  fixed: boolean;
  quote: string;
}

/** 前一个数。同一个分句里接着说的数按它算：同一项、同一种单位。 */
interface Previous {
  item: FaDataItem;
  kind: EvidenceKind;
  unit: string | null;
  currency: string | null;
  /** 值除以原文里的数字。“1.2 亿”的放大倍数是一亿。 */
  factor: number;
  /** 那个数的期间。接着说的百分数跟它同一期。 */
  period?: string;
  periodHint?: PeriodHint | null;
}

const SENTENCE_END = /[。；;！!？?\n]/gu;
const SUBCLAUSE_END = /[；;。\n]/gu;
const LOSS = /亏损|净亏/u;
const DECLINE = /下降|下滑|减少|跌幅|缩减/u;
const PAGE_NOISE = /^(?:第\s*\d+\s*页|\d+\s*\/\s*\d+|page\s*\d+|confidential|机密文件|仅供内部使用)[。.]?$/iu;
/** PDF 的一行文字，或者整页识别出来的一行。 */
const LINE_REF = /^pdf:page:\d+:(?:line|row):\d+$/u;
/** 一张图里识别出来的一行。 */
const FIGURE_ROW_REF = /^.*:image:\d+:row:\d+$/u;
const IMAGE_ROW_REF = /^image:row:\d+$/u;
/** 成立、融资、交割这类时间后面跟的期间是那件事的日期，不是旁边别的数的期间。 */
const DATE_OWNER = /(?:成立于|创立于|创办于|成立时间|注册时间|注册日期|成立日期|融资时间|融资日期|交割时间|交割日|签约时间|签约日|完成融资|融资完成)\s*[^，,。；;]{0,6}$/u;
/** 日期后面跟着这些字，那是这件事发生的时间（“成立于 2018 年，专注……”），不是旁边别的数的期间。 */
const AFTER_DATE_EVENT = /^\s*(?:，|,)?\s*(?:成立于|创立于|创办于|总部|位于|坐落|专注于|专注|以来|至今|完成融资|获得|收购|设立|注册成立|推出|发布|进入)/u;
/** 期间和这个数之间有这些词，说明后面的数不是这个期间的。 */
const PERIOD_BREAK = /轮|之后|以后|随后|次年|翌年|第二笔|再融资|至今|以来|日前/u;
/** 一行的说明拆成了好几块（指标名一块、数一块、年份一块）：最多往回接这么多块。 */
const LOOK_BACK = 4;
/** 正文里点着“见下表”“如下表”的：这一段是专门对着表说的。 */
const TABLE_REFERENCE = /见(?:下|上|附)表|如(?:下|上|附)表/u;

/** 一张表里没归类的数最多记这么多。客户清单、流水账一类的表一格一个数，记多了没有用。 */
const MAX_UNLABELED_PER_TABLE = 30;
/** 一份文件最多记这么多处。 */
const MAX_EVIDENCES_PER_FILE = 4000;

function tokensOf(text: string): { tokens: NumberToken[]; periods: PeriodHint[] } {
  const periods = findPeriods(text);
  const ranges = periods.map((hint) => [hint.start, hint.end] as const);
  const tokens = [...scanNumbers(text, ranges), ...scanChineseAmounts(text, ranges)].sort((left, right) => left.start - right.start);
  return { tokens, periods };
}

function stripPeriods(text: string): string {
  let rest = text;
  for (const hint of findPeriods(rest).reverse()) rest = rest.slice(0, hint.start) + rest.slice(hint.end);
  return rest;
}

/** 去掉期间和括号里的单位，剩下的才是说法：“2023 年门店数（家）” → “门店数”。 */
function sayOf(text: string): string {
  return labelOf(stripPeriods(text).replace(/[（(][^）)]*[）)]/gu, " ").replace(/(?<![A-Za-z])[AEPF](?![A-Za-z])/gu, " "));
}

/** 说明里去掉期间、括号、标点和连接词以后剩下什么。什么都剩不下，说明两个数之间只有期间和标点。 */
function betweenText(text: string): string {
  return stripConnectors(
    stripPeriods(text).replace(/[（(][^）)]*[）)]/gu, "").replace(/[\s，,、；;：:｜|]/gu, "").replace(/(?<![A-Za-z])[AEPF](?![A-Za-z])/gu, ""),
  );
}

/** 这格能不能当说明：不长，里面没有要记的数（年份、日期算期间，不算）。 */
function labelLike(text: string): boolean {
  if (!text || [...text].length > 80) return false;
  // 纯数字的格子是数，不是表头。
  if (/^\s*[\d.,%\s]+$/u.test(text)) return false;
  return tokensOf(text).tokens.length === 0;
}

/** 位置写给人看：第 3 页、Sheet1!B2、第 5 页、第 12 行、第 2 页的图。 */
export function placeOf(locator: string, pageNo: number | null = null, sheetName: string | null = null): string {
  let found = /^pdf:page:(\d+)/u.exec(locator);
  if (found) {
    if (/:image:/u.test(locator)) return `第 ${found[1]} 页的图`;
    if (/:table:/.test(locator)) return `第 ${found[1]} 页的表`;
    return `第 ${found[1]} 页`;
  }
  found = /^xlsx:sheet:\d+(?::([A-Z]+\d+))?/u.exec(locator);
  if (found) return `${sheetName ?? "工作表"}${found[1] ? `!${found[1]}` : ""}`;
  found = /^pptx:slide:(\d+)/u.exec(locator);
  if (found) return `第 ${found[1]} 页`;
  if (/^(?:docx|html)/u.test(locator)) {
    if (/:image:/u.test(locator)) return "正文里的图";
    if (/:chart:/u.test(locator)) return "正文里的图表";
    if (/:table:/u.test(locator)) return pageNo ? `第 ${String(pageNo)} 页的表` : "正文里的表";
    if (/:comment:/u.test(locator)) return "批注";
    if (/:footnote:/u.test(locator)) return "脚注";
    if (/:header:/u.test(locator) || /:footer:/u.test(locator)) return "页眉页脚";
    return pageNo ? `第 ${String(pageNo)} 页` : "正文";
  }
  if (/^image:/u.test(locator)) return /:table:/.test(locator) ? "图里的表" : "图里";
  found = /^(?:eml|msg):([a-z-]+)/u.exec(locator);
  if (found) {
    if (found[1] === "header") return "邮件头";
    if (found[1] === "table") return "邮件里的表";
    if (found[1] === "attachment") return "附件清单";
    const line = /:(?:rtf-)?line:(\d+)$/u.exec(locator);
    return line ? `正文第 ${line[1]} 行` : "正文";
  }
  found = /^(?:text|md|markdown):line:(\d+)/u.exec(locator);
  if (found) return `第 ${found[1]} 行`;
  if (/^(?:md|markdown|csv):table:/u.test(locator)) return "正文里的表";
  found = /^json:([^:]+)/u.exec(locator);
  if (found) return found[1] === "root" ? "导出数据" : found[1]!;
  return pageNo ? `第 ${String(pageNo)} 页` : "正文";
}

function positionOf(block: CanonicalDocumentBlock): Position {
  const ref = block.source.nativeRef ?? "";
  const inFigure = block.source.method === "ocr" && /:image:/u.test(ref);
  return {
    part: block.type === "chart" ? "chart" : inFigure ? "image" : "text",
    locator: ref,
    place: placeOf(ref, block.pageNo),
  };
}

function tablePosition(table: CanonicalDocumentTable, cell: CanonicalDocumentTableCell): Position {
  const ref = cell.nativeRef ?? table.source.nativeRef ?? "";
  const inFigure = /:image:/u.test(table.source.nativeRef ?? "") || /:image:/u.test(ref);
  return { part: inFigure ? "image" : "table", locator: ref, place: placeOf(ref, table.pageNo, table.sheetName) };
}

/** PDF 表格占掉的行在块里还有一份（搜得到），找数时不重复找。 */
function inPdfTable(tables: CanonicalDocumentTable[], block: CanonicalDocumentBlock): boolean {
  const line = /^pdf:page:(\d+):line:(\d+)$/u.exec(block.source.nativeRef ?? "");
  if (!line) return false;
  return tables.some((table) => table.pageNo === Number(line[1]) && table.firstLine !== undefined
    && Number(line[2]) >= table.firstLine
    && Number(line[2]) < table.firstLine + table.cells.reduce((max, cell) => Math.max(max, cell.row + cell.rowSpan), 0));
}

/** 一块原来的位置。拼成段以后，出处按它落回到原来的那一行。 */
interface Segment {
  start: number;
  end: number;
  position: Position;
}

interface Paragraph {
  text: string;
  segments: Segment[];
  pageNo: number | null;
  /** 这一段由可以往上接的行拼成（PDF 的行、幻灯片上的字、图里的行）。 */
  lines: boolean;
  /** 图的编号。同一张图里的行接成一段。 */
  group: string | null;
  lastType: string;
  /** 这一段前面紧挨着的一两块短说明（标题、指标名）：这一段的句子带上它认叫法。 */
  cluster: string;
  /** 这一块自己就像个说明（指标名、表头），后面来的数可以往上接。 */
  label: boolean;
  /** 这一块只是日期、年份。 */
  dateOnly: boolean;
  /** 往回接了几个纯说明的块。 */
  lookBack: number;
}

const endsSentence = (text: string): boolean => /[。！？；：:」”’』】）)]\s*$/u.test(text) || /(?<=[A-Za-z）)”'])\.\s*$/u.test(text);
const startsItem = (text: string): boolean =>
  /^\s*(?:[（(]?[一二三四五六七八九十\d]{1,3}[）)、.．]|[-•·■◆▪▶►]|第[一二三四五六七八九十百\d]+[章节条款部分步])/u.test(text);

/**
 * 把块理成段。PDF 和整页识别的结果是一行一块，一句话常被拆在两行里（“净”和“利润 1,120 万元”）；
 * 幻灯片上指标名和数常在两个框里。这些按阅读顺序接起来，别的格式一块就是一段。
 */
function paragraphsOf(artifact: CanonicalDocumentArtifact): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let current: Paragraph | null = null;
  let broken = true;
  let lastPatch: boolean = false;
  for (const block of artifact.blocks) {
    if (block.type === "figure" || block.type === "table" || !block.content.trim()) continue;
    const text = block.content.replace(/\u00a0/gu, " ").trim();
    if (PAGE_NOISE.test(text)) continue;
    if (inPdfTable(artifact.tables, block)) {
      broken = true;
      continue;
    }
    const ref = block.source.nativeRef ?? "";
    const group = FIGURE_ROW_REF.test(ref) ? ref.replace(/:row:\d+$/u, "") : IMAGE_ROW_REF.test(ref) ? "image" : null;
    // 备注另起一段，不和幻灯片上的字接到一起。
    const lines = !/:notes$/u.test(ref) && (LINE_REF.test(ref) || group !== null
      || (artifact.document.format === "pptx" && (block.type === "paragraph" || block.type === "list-item")));
    const position = positionOf(block);
    const sameLine = current !== null && lines && current.lines
      && (group !== null ? group === current.group : current.group === null && block.pageNo === current.pageNo);
    // 接法一：句子里断了行，接上。
    // 这一块刚从“说明 + 数”接出来（竖排的指标名和数），下一块另起。
    // 只接长句子断开的行：短的指标名、标题后面直接跟的是另一个指标，不是一句话的后半截。
    const unfinished: boolean = current !== null && (current.text.length >= 24 || /[，,、：:（(]$/u.test(current.text));
    const sentenceJoin: boolean = sameLine && !broken && current!.lastType !== "heading" && block.type !== "heading" && unfinished
      && (group !== null || (!lastPatch && !startsItem(text) && !endsSentence(current!.text)));
    // 接法二：上一块只有说明的字（指标名、表头），这一块是数或日期——同一行的说明拆成了几块。
    const patchJoin: boolean = sameLine && current!.label && block.type !== "heading" && current!.lookBack < LOOK_BACK;
    const join: boolean = sentenceJoin || patchJoin;
    if (current && join) {
      const joiner = /[A-Za-z0-9%]$/u.test(current.text) && /^[A-Za-z0-9]/u.test(text) ? " " : "";
      const start = current.text.length + joiner.length;
      current.text = `${current.text}${joiner}${text}`;
      current.segments.push({ start, end: current.text.length, position });
      current.lastType = block.type;
      lastPatch = patchJoin && !sentenceJoin;
      current.lookBack = lastPatch ? current.lookBack + 1 : 0;
      const merged = describe(text);
      current.label = merged.label && (patchJoin ? current.label : merged.label);
      current.dateOnly = merged.dateOnly;
    } else {
      lastPatch = false;
      const shape = describe(text);
      // 段落的簇头：同一页上紧挨在前面的短说明块（标题、指标名）。
      let index = paragraphs.length - 1;
      const previousParagraphs: string[] = [];
      while (index >= 0 && previousParagraphs.length < 2) {
        const previous = paragraphs[index]!;
        if (previous.pageNo !== block.pageNo || previous.text.length > 24) break;
        previousParagraphs.unshift(previous.text);
        index -= 1;
      }
      current = {
        text, segments: [{ start: 0, end: text.length, position }], pageNo: block.pageNo, lines, group,
        lastType: block.type, cluster: withCluster(previousParagraphs), label: shape.label, dateOnly: shape.dateOnly, lookBack: 0,
      };
      paragraphs.push(current);
    }
    broken = false;
  }
  return paragraphs;
}

/** 这一块像不像说明（指标名、表头），或者只是个日期（除了期间什么都没有）。 */
function describe(text: string): { label: boolean; dateOnly: boolean } {
  if (/^\s*(?:[（(]?[一二三四五六七八九十\d]{1,3}[）)、.．]|[①-⑩]|第[一二三四五六七八九十百\d]+[章节条款部分步])/u.test(text)) return { label: false, dateOnly: false };
  if (/[。；;！!？?]/u.test(text)) return { label: false, dateOnly: false };
  const { tokens } = tokensOf(text);
  if (tokens.length > 0) return { label: false, dateOnly: false };
  const rest = stripPeriods(text).replace(/[\s（(][^）)]*[）)]/gu, "").replace(/[，,、：:·]/gu, "");
  if (findPeriods(text).length > 0 && [...rest].length <= 2) return { label: false, dateOnly: true };
  return { label: [...text].length <= 40, dateOnly: false };
}

/** 最后一个落在 from 到 to 之间的标点在哪；没有返回 -1。 */
/** 口径的分桶：“累计”“新增”是一组时间范围；“付费”“免费”是一组范围；
 *  归母、扣非、调整后、同店各算一类；同一桶里的几个说法在比口径时算一样。 */
const CALIBER_BUCKETS: ReadonlyArray<[string, string[]]> = [
  ["范围", ["付费", "免费", "试用", "含试用"]],
  ["时间范围", ["累计", "新增", "存量", "首年", "续期"]],
  ["合并方式", ["归母", "合并", "合并报表", "母公司"]],
  ["税务", ["含税", "不含税", "税前", "税后"]],
  ["调整", ["扣非", "调整后", "非经常性", "股权激励", "一次性", "经常性"]],
  ["审计", ["经审计", "未经审计", "审计报告"]],
  ["地域", ["海外", "境外", "国内", "境内", "内生"]],
  ["渠道", ["线上", "线下", "直销", "渠道"]],
  ["客户", ["新客", "老客", "头部", "中小"]],
  ["周期", ["年化", "年平均", "月均", "日均", "单季"]],
  ["口径", ["现金", "净额", "全额", "摊薄", "期末", "人均", "同店"]],
];

function caliberBucketOf(caliber: string): string {
  if (!caliber) return "";
  const buckets = new Set<string>();
  for (const word of caliber.split(" · ")) {
    const bucket = CALIBER_BUCKETS.find(([, members]) => members.includes(word));
    buckets.add(bucket ? bucket[0] : word);
  }
  return [...buckets].sort().join(" · ");
}

function lastIndexBefore(text: string, from: number, to: number, pattern: RegExp): number {
  let last = -1;
  for (const match of text.slice(from, to).matchAll(pattern)) last = from + match.index!;
  return last;
}

/**
 * 一个数字是一处什么数据。返回 null 是这个数不该记：旁边什么说明都没有。
 */
function evidenceOf(token: NumberToken, around: Around, position: Position, previous: Previous | null): ExtractedEvidence | null {
  const labels = around.labels.map((label) => label.trim());
  let item: FaDataItem | null = null;
  let matched: ItemMatch | null = null;
  let matchedDepth = -1;
  for (const [depth, label] of labels.entries()) {
    // 数字后面紧跟的叫法只在数字带量词时才算：“87 家付费客户”“320 名员工”。
    const found = matchItem(label, depth === 0 && token.kind === "count" ? around.after : "");
    if (!found) continue;
    item = found.item;
    matched = found;
    matchedDepth = depth;
    break;
  }
  // 叫法和这个数之间隔着什么。别的说明也算：“营业收入”那一行、“同比增长率”那一列。
  const rest = labels.map((label, index) => {
    if (index !== matchedDepth || !matched) return label;
    // 叫法在数字前面时，叫法后面到数字为止的字是关键（“同比下降”），放在最后。
    return matched.side === "before"
      ? `${label.slice(0, matched.index)}${label.slice(matched.index + matched.text.length)}`
      : label.slice(0, matched.index);
  }).join("");
  const gap = betweenText(rest);
  // “营业收入 2023 年 1.2 亿、2024 年 1.5 亿”：两个数之间只有期间和标点，说的是同一项。
  let inherited = false;
  if (!item && previous && (gap === "" || (token.kind === "percent" && isGrowthGap(gap)))) {
    item = previous.item;
    inherited = gap === "";
  }
  // “营业收入 1.2 亿，同比增长 23.5%”：百分数说的是它的增长率。
  const grows = item && token.kind === "percent" && isGrowthGap(gap) && !/_growth$|^market\.growth$/u.test(item.key);
  const growth = item && grows ? growthItemOf(item) : null;

  let itemKey: string;
  let itemName: string;
  let groupKey: FaItemGroup;
  let confidence = inherited ? 0.85 : 1;
  let matchedKind: FaDataItem["kind"] | null = null;
  if (growth) {
    itemKey = growth.key;
    itemName = growth.name;
    groupKey = faDataItem(growth.key)?.group ?? "other";
    matchedKind = "percent";
    confidence = 0.9;
  } else if (item && kindCompatible(item, token.kind) && !isUseOfProceeds(rest)
    && !(item.kind === "money" && (item.key === "finance.revenue" || item.key === "finance.cost") && isSplitItem(rest.slice(0, matched?.index ?? 0)))) {
    itemKey = item.key;
    itemName = item.name;
    groupKey = item.group;
    matchedKind = item.kind;
  } else {
    // 没归到目录里，或者种类对不上（金额项旁边是个百分数）：按资料里的说法归类。
    let named = "";
    for (const label of labels) {
      named = sayOf(label);
      if (named) break;
    }
    // 正文里没单位、旁边也没写单位的数多半是编号、排名，不记。表格里没单位的数照记，单位可能写在表头。
    if (!named) return null;
    if (token.kind === "bare" && matchedDepth > 0 && !around.unit) return null;
    if (token.kind === "bare" && !token.scaled && !around.unit && position.part !== "table") return null;
    itemKey = labelGroupKey(named) || `label:${named}`;
    itemName = named;
    groupKey = "other";
    confidence = 0.6;
  }

  const hint = around.unit;
  let kind: EvidenceKind;
  let unit = token.unit;
  let currency = token.currency;
  let value = token.value;
  if (token.kind === "bare" && inherited && previous) {
    // 接着前一个数说的：单位、放大倍数都照它。
    value = token.literal * previous.factor;
    kind = previous.kind;
    unit = previous.unit;
    currency = previous.currency;
  } else if (token.kind === "bare") {
    value = token.value * (token.scaled ? 1 : hint?.scale ?? 1);
    if (matchedKind === "money" || (matchedKind === null && hint?.kind === "money")) {
      kind = "money";
      unit = "元";
      currency = hint?.currency ?? token.currency ?? "CNY";
    } else if (matchedKind === "percent" || (matchedKind === null && hint?.kind === "percent")) {
      kind = "percent";
      unit = "%";
    } else {
      kind = "count";
      unit = item?.defaultUnit ?? hint?.unit ?? null;
    }
  } else {
    kind = token.kind === "ratio" ? "count" : token.kind;
    if (token.kind === "ratio") unit = "倍";
    if (token.kind === "count" && item?.defaultUnit && (unit === "个" || unit === null)) unit = item.defaultUnit;
  }
  if (LOSS.test(rest) && kind === "money") value = -Math.abs(value);
  // “同比下降 5%”：增长率是负的。
  if (kind === "percent" && DECLINE.test(rest) && value !== null && (growth || /_growth$/u.test(itemKey))) value = -Math.abs(value);

  // 期间：先看分句里有没有，再看表头给的；增长率、接着前一个数说的百分数跟前一个数同一期。
  const before = around.before;
  const ownPeriod = nearestPeriod(findPeriods(before).filter((hintPeriod) => hintPeriod.start >= around.ownStart), before.length, 80);
  const ownRaw = ownPeriod?.period ?? null;
  let period = ownPeriod ?? around.period ?? null;
  // “增长 58.9%”不借前面别的数（“比 2023 年度的 6,210 万元”）的期间，跟前一个数同期。
  // 同一句里接着说的百分数（续费率、流失率、留存率）跟前一个数同一期。
  const inheritsPercent = token.kind === "percent" && previous !== null && (growth !== null || item !== null);
  if (inheritsPercent && previous?.period) period = previous.periodHint ?? evidenceOfPeriod(previous.period) ?? period;
  void ownRaw;
  if (!period && !around.fixed) {
    const sentencePeriods = findPeriods(before);
    const earlier = sentencePeriods[sentencePeriods.length - 1] ?? null;
    if (earlier
      && !DATE_OWNER.test(before.slice(Math.max(0, earlier.start - 16), earlier.start))
      && !(/(?:19|20)\d{2}\s*年(?:\s*\d{1,2}\s*月)?/u.test(earlier.raw) && AFTER_DATE_EVENT.test(before.slice(earlier.end, earlier.end + 12)))
      && !PERIOD_BREAK.test(before.slice(earlier.end, around.ownStart))) period = earlier;
  }

  const quote = around.quote || [labels.filter(Boolean).join("｜"), token.raw, around.after.trim()].join(" ").trim();
  return {
    itemKey, itemName, groupKey, kind, value, unit, currency,
    text: null,
    period: period?.period ?? "",
    periodRaw: period?.raw ?? "",
    basis: basisOf(around.sentence) ?? period?.basis ?? "unknown",
    caliber: caliberBucketOf(caliberOf(labels.slice(1).join(" "))),
    approx: token.approx,
    quote: quote.slice(0, 400),
    labelRaw: labels.filter(Boolean).join("｜").slice(-120),
    part: position.part,
    locator: position.locator,
    place: position.place,
    confidence: token.kind === "bare" && matchedKind === null && !inherited ? Math.min(confidence, 0.6) : confidence,
  };
}

/** 从 from 起，到下一个句号为止；句号后面接的是下一年的数，就停在这里（“预计 2026 年 1.8 亿，2027 年达到 2.6 亿”各算各的）。 */
function sentenceTo(text: string, from: number, end: number): number {
  let to = Math.min(text.length, end + 160);
  for (const match of text.slice(end).matchAll(FALSE_END)) {
    to = end + match.index! + match[0].length;
    break;
  }
  return to;
}
const FALSE_END = /[。；;！!？?\n]|(?<=[，,])\s*(?=(?:19|20)\d{2}\s*年?)/gu;

/** 一句头上面紧挨着的簇头（标题、指标名一两块短话）：整句带上，认叫法、认文本项更稳。 */
function withCluster(parts: string[]): string {
  let from = 0;
  for (let index = 0; index < Math.min(2, from + 2); index += 1) {
    const previous = parts[index];
    if (previous === undefined) break;
    const text = previous.trim();
    if (!text || [...text].length > 24 || /[。；;！!？?：:,，]$/u.test(text.replace(/[（(][^）)]*[）)]/gu, ""))) break;
    from = index + 1;
  }
  return from === 0 ? "" : `${parts.slice(0, from).join("")}`;
}

/** 把归一后的期间写回 PeriodHint 的样子（只需要 period 和 raw）。 */
function evidenceOfPeriod(period: string): PeriodHint | null {
  return period ? { period, raw: period, basis: null, start: 0, end: 0 } : null;
}

function sentenceAround(text: string, start: number, end: number): string {
  const from = Math.max(lastIndexBefore(text, 0, start, SENTENCE_END) + 1, start - 160);
  let to = Math.min(text.length, end + 120);
  for (const match of text.slice(end).matchAll(SENTENCE_END)) {
    to = end + match.index! + 1;
    break;
  }
  return text.slice(from, to).trim();
}

function positionAt(paragraph: Paragraph, at: number): Position {
  return (paragraph.segments.find((segment) => at >= segment.start && at < segment.end)
    ?? paragraph.segments[paragraph.segments.length - 1]!).position;
}

function fromParagraph(paragraph: Paragraph): ExtractedEvidence[] {
  const text = paragraph.text;
  const prelude = paragraph.cluster;
  const { tokens, periods } = tokensOf(text);
  if (tokens.length === 0) return textEvidences(paragraph);
  // 一行里几个数，前面正好几个期间，中间只隔一个说法（表头被识别成了两行）：按先后顺序对上。
  const rowPeriods = tokens.length >= 2 && periods.length === tokens.length
    && periods.every((hint) => hint.end <= tokens[0]!.start)
    && betweenText(text.slice(periods.at(-1)!.end, tokens[0]!.start)).length <= 30
    ? new Map(tokens.map((token, index) => [token.start, periods[index]!] as const))
    : null;
  const out: ExtractedEvidence[] = [];
  let previous: Previous | null = null;
  let clauseStart = 0;
  let sentenceFrom = lastIndexBefore(text, 0, tokens[0]!.start, SENTENCE_END) + 1;
  for (const token of tokens) {
    // 上一句到这里才真正结束（不是每过一年就断）。
    sentenceFrom = Math.max(sentenceFrom, 0);
    // 分句：这一句里、上一个数以后、最近一个分号以后。
    const ownStart = Math.max(
      sentenceFrom, clauseStart, lastIndexBefore(text, sentenceFrom, token.start, SUBCLAUSE_END) + 1,
      rowPeriods ? periods.at(-1)!.end : 0,
    );
    // “其中”之类说的是这一句里前一个数的下一层，单独看。
    if (/^(?:其中|另外|此外|与此同时|同期|当年)/u.test(text.slice(ownStart, token.start).replace(/^[\s，,。；;：:（(]/u, ""))) clauseStart = ownStart;
    const evidence = evidenceOf(
      token,
      {
        labels: [text.slice(ownStart, token.start)],
        after: text.slice(token.end, token.end + 24),
        before: `${prelude}${text.slice(sentenceFrom, token.start)}`,
        sentence: text.slice(sentenceFrom, token.start),
        ownStart: prelude.length + ownStart - sentenceFrom,
        unit: unitHintOf(text.slice(ownStart, token.start)),
        period: rowPeriods?.get(token.start) ?? null,
        fixed: rowPeriods !== null,
        quote: sentenceAround(text, token.start, token.end),
      },
      positionAt(paragraph, token.start),
      previous,
    );
    if (evidence) {
      // 这一段里点了“见下表”的：出处上记一笔，找冲突时拿它和表里的数对。
      if (TABLE_REFERENCE.test(text)) evidence.quote = `${evidence.quote}（见下表）`.slice(0, 400);
      out.push(evidence);
      const known = faDataItem(evidence.itemKey);
      previous = known && evidence.value !== null && token.literal
        ? {
            item: known, kind: evidence.kind, unit: evidence.unit, currency: evidence.currency,
            factor: Math.abs(evidence.value / token.literal),
            ...(evidence.period ? { period: evidence.period, periodHint: evidenceOfPeriod(evidence.period) } : {}),
          }
        : null;
    }
    clauseStart = token.end;
    sentenceFrom = lastIndexBefore(text, 0, token.end, FALSE_END) >= 0 ? lastIndexBefore(text, 0, token.end, FALSE_END) : sentenceFrom;
  }
  return [...out, ...(paragraph.dateOnly ? [] : textEvidences(paragraph))];
}

/** 分项的修饰词：“产品销售收入”“服务收入”“其他收入”是收入的几个分项，不归到“营业收入”整项。 */
const SPLIT_WORDS = /(?:产品|服务|其他|其它|主营|兼营|订阅|许可|硬件|软件|租赁|分项)\s*$/u;

function isSplitItem(rest: string): boolean {
  return SPLIT_WORDS.test(rest.replace(/[（(][^）)]*[）)]/gu, ""));
}

/** 募集资金的用途：“募集资金用途：研发投入 8,000 万元”说的是钱怎么花，不是研发费用的数。 */ 
function isUseOfProceeds(before: string): boolean {
  return /(?:募集资金|募资|融资|资金)\s*(?:用途|投向|使用)|用于/u.test(before) && !/费用|支出|开支/u.test(before);
}

/** 文本类的数据项：轮次、投资方、成立时间、法定代表人、创始人。值是字，不是数。 */
function textEvidences(paragraph: Paragraph): ExtractedEvidence[] {
  const text = paragraph.text;
  const prelude = paragraph.cluster;
  const out: ExtractedEvidence[] = [];
  for (const [key, shape] of Object.entries(TEXT_SHAPE)) {
    const item = faDataItem(key);
    if (!item) continue;
    for (const alias of item.aliases) {
      let from = 0;
      for (;;) {
        const at = text.indexOf(alias, from);
        if (at < 0) break;
        from = at + alias.length;
        const windowText = `${prelude}${text}`.slice(at, at + 60);
        // “投资方为红杉资本”“法定代表人：张三”。后面不接这些词的不算（“法人治理结构”）。
        if (shape === "names" && !/^(?:的|为|是|：|:|包括|由|有|系|即|含)/u.test(windowText.slice(alias.length))) continue;
        let value: string | null = null;
        if (shape === "round") value = ROUND_PATTERN.exec(windowText)?.[0] ?? null;
        else if (shape === "date") {
          // “成立于 2019 年 3 月”“2019 年 3 月成立”两边的都认。
          value = DATE_PATTERN.exec(windowText)?.[0]
            ?? DATE_PATTERN.exec(text.slice(Math.max(0, at - 16), at + alias.length))?.[0] ?? null;
        } else {
          value = windowText.slice(alias.length)
            .replace(/^[的为是：:\s（(]+/u, "")
            .split(/[。；;！!？?\n]|[,，](?!\s*(?:以及|及|和|与))/u)[0]!
            .replace(/[）)]\s*$/u, "")
            .trim();
          if (value && !/[^\d\s.,%万亿元倍]/u.test(value)) value = null;
        }
        if (!value) continue;
        out.push({
          itemKey: key, itemName: item.name, groupKey: item.group, kind: item.kind, value: null, unit: null, currency: null,
          text: value.slice(0, 80),
          period: shape === "date" ? findPeriods(value)[0]?.period ?? "" : "",
          periodRaw: shape === "date" ? value : "",
          basis: "actual", caliber: caliberBucketOf(caliberOf(sentenceAround(text, at, at + alias.length))), approx: false,
          quote: sentenceAround(text, at, at + alias.length).slice(0, 400),
          labelRaw: alias, confidence: 0.85, ...positionAt(paragraph, at),
        });
        if (shape !== "names") break;
      }
    }
  }
  return out;
}

interface Grid {
  get(row: number, column: number): CanonicalDocumentTableCell | undefined;
}

function gridOf(table: CanonicalDocumentTable): Grid {
  const cells = new Map<string, CanonicalDocumentTableCell>();
  for (const cell of table.cells) cells.set(`${String(cell.row)}:${String(cell.column)}`, cell);
  return { get: (row, column) => cells.get(`${String(row)}:${String(column)}`) };
}

/** 从这一格往上找说明（列表头）。跳过空格和带数的格子（那是别的数，不是表头）。 */
function above(grid: Grid, row: number, column: number, headerRow: number | undefined, limit = 40): string[] {
  const found: string[] = [];
  const hasHeader = headerRow !== undefined && row > headerRow;
  if (hasHeader) {
    const header = grid.get(headerRow, column)?.content ?? "";
    if (labelLike(header)) found.push(header);
  }
  for (let index = (hasHeader ? headerRow! : row) - 1; index >= 0 && row - index <= limit; index -= 1) {
    const content = grid.get(index, column)?.content ?? "";
    if (!content.trim() || !labelLike(content) || found.includes(content)) continue;
    found.push(content);
    if (found.length >= 2) break;
  }
  return found.slice(0, 2);
}

/** 从这一格往左找说明（行标签）。 */
function leftOf(grid: Grid, row: number, column: number): string[] {
  const found: string[] = [];
  for (let index = column - 1; index >= 0; index -= 1) {
    const content = grid.get(row, index)?.content ?? "";
    if (!content.trim() || !labelLike(content)) continue;
    found.push(content);
    if (found.length >= 2) break;
  }
  return found;
}

function fromTable(table: CanonicalDocumentTable, caption: string | null): ExtractedEvidence[] {
  const grid = gridOf(table);
  const out: ExtractedEvidence[] = [];
  const topic = [caption, table.sheetName].filter(Boolean).join("｜");
  const tableUnit = caption ? unitHintOf(caption) : null;
  const captionPeriod = caption ? findPeriods(caption)[0] ?? null : null;
  let unlabeled = 0;
  for (const cell of table.cells) {
    const text = cell.content.replace(/\u00a0/gu, " ");
    const { tokens } = tokensOf(text);
    const headers = above(grid, cell.row, cell.column, table.headerRow);
    const rowLabels = leftOf(grid, cell.row, cell.column);
    const position = tablePosition(table, cell);
    if (tokens.length === 0) {
      // 融资历史表里整格就是一个轮次。
      const round = caption && /融资/u.test(caption) ? ROUND_PATTERN.exec(text.trim())?.[0] : null;
      if (round && text.trim().length <= 12) {
        out.push({
          itemKey: "financing.round", itemName: "融资轮次", groupKey: "financing", kind: "text", value: null, unit: null, currency: null,
          text: round, period: findPeriods([...headers, ...rowLabels].join(" "))[0]?.period ?? "", periodRaw: "",
          basis: "actual", caliber: "", approx: false, quote: text.trim(), labelRaw: "融资", confidence: 0.7, ...position,
        });
      }
      continue;
    }
    const period = [...headers, ...rowLabels].flatMap((label) => findPeriods(label))[0] ?? captionPeriod;
    // 行标签先于列表头：“付费客户（家）”“毛利率”这类单位跟着这一行走。
    const unit = [...rowLabels, ...headers].map((label) => unitHintOf(label)).find(Boolean) ?? tableUnit;
    let clauseStart = 0;
    let previous: Previous | null = null;
    for (const token of tokens) {
      const ownStart = Math.max(clauseStart, lastIndexBefore(text, 0, token.start, SUBCLAUSE_END) + 1);
      const evidence = evidenceOf(
        token,
        {
          // 列表头在行标签前面：这一格是什么数看列头，是谁的数看行标签。
          labels: [text.slice(ownStart, token.start), ...headers, ...rowLabels, topic].filter((label, index) => index === 0 || label.trim()),
          after: text.slice(token.end, token.end + 24),
          before: text.slice(0, token.start),
          sentence: text.slice(0, token.start),
          ownStart,
          unit,
          period,
          fixed: false,
          quote: [rowLabels[0], headers[0], text.trim()].filter(Boolean).join("｜"),
        },
        position,
        previous,
      );
      if (evidence) {
        if (evidence.itemKey.startsWith("label:")) {
          unlabeled += 1;
          if (unlabeled > MAX_UNLABELED_PER_TABLE) continue;
        }
        out.push(evidence);
        const known = faDataItem(evidence.itemKey);
        previous = known && evidence.value !== null && token.literal
          ? { item: known, kind: evidence.kind, unit: evidence.unit, currency: evidence.currency, factor: Math.abs(evidence.value / token.literal) }
          : null;
      }
      clauseStart = token.end;
    }
  }
  return out;
}

/** 表题：表上面紧挨着的一句短话，或者是写了单位的说明（“单位：万元”）。 */
function captionOf(artifact: CanonicalDocumentArtifact, table: CanonicalDocumentTable): string | null {
  if (table.precedesBlock === undefined) return null;
  const block = artifact.blocks.find((item) => item.readingOrder === table.precedesBlock! - 1);
  if (!block || block.type === "figure" || block.type === "table") return null;
  const text = block.content.trim();
  if (!text || [...text].length > 80) return null;
  if (table.pageNo !== null && block.pageNo !== null && table.pageNo !== block.pageNo) return null;
  return labelLike(text) || unitHintOf(text) ? text : null;
}

function dedupeKey(evidence: ExtractedEvidence): string {
  return [evidence.itemKey, evidence.kind, String(evidence.value), evidence.unit ?? "", evidence.currency ?? "", evidence.text ?? "",
    evidence.period, evidence.basis, evidence.caliber, evidence.approx ? "约" : "", evidence.quote.replace(/\s+/gu, " ")].join("\u0001");
}

/** 一份文件里的全部出处。同一句话在一份资料里重复出现只算一处。 */
export function extractEvidences(artifact: CanonicalDocumentArtifact): ExtractedEvidence[] {
  const out: ExtractedEvidence[] = [];
  const seen = new Set<string>();
  const keep = (evidence: ExtractedEvidence): boolean => {
    const key = dedupeKey(evidence);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(evidence);
    }
    return out.length >= MAX_EVIDENCES_PER_FILE;
  };
  for (const paragraph of paragraphsOf(artifact)) {
    if (fromParagraph(paragraph).some(keep)) return out;
  }
  for (const table of artifact.tables) {
    if (fromTable(table, captionOf(artifact, table)).some(keep)) return out;
  }
  return out;
}
