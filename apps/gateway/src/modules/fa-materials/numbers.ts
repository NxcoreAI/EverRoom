/**
 * 从文字里找数字：换算、单位、币种、约数；期间、口径、实际还是预测。
 *
 * 认法写死在程序里，不走模型。写法以中文资料为主，兼顾英文缩写（1.2 亿、5,000 万元、$12M、58.3%、87 家）。
 */

export type TokenKind = "money" | "percent" | "count" | "ratio" | "bare";

export interface NumberToken {
  /** 在传入的文字里从哪里开始、到哪里结束（连同单位）。 */
  start: number;
  end: number;
  /** 原文写法，例如“1.2亿”“87 家”。 */
  raw: string;
  /** 按写法换算后的数：1.2 亿是 120000000。 */
  value: number;
  /** money 写明了是钱；percent 带百分号；count 带量词；bare 是没写单位的数（英文的 K、M、B 算在里面）。 */
  kind: TokenKind;
  /** 元、%、家、倍。没写是 null。 */
  unit: string | null;
  currency: string | null;
  /** 约数：约、超、近、区间。 */
  approx: boolean;
  /** 不带单位换算的数：1.2 亿的 literal 是 1.2。 */
  literal: number;
  /** 原文自己带了“万、亿、K、M、B”：表头再写单位也不重复放大。 */
  scaled?: boolean;
}

export type Basis = "actual" | "forecast" | "target";

export interface PeriodHint {
  /** 归一后的期间：2024、2024H1、2024Q3、2024-01~2024-09、2024-06-30、FY2024、TTM。 */
  period: string;
  raw: string;
  /** 期间后面带着的 A、E、P、F：实际、预测、计划。 */
  basis: Basis | null;
  start: number;
  end: number;
}

const CURRENCY_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/美元|美金|USD|US\$|AUD|\$/iu, "USD"],
  [/港元|港币|HKD|HK\$/iu, "HKD"],
  [/欧元|EUR|€/iu, "EUR"],
  [/日元|日圆|JPY/iu, "JPY"],
  [/英镑|GBP|£/iu, "GBP"],
  [/人民币|RMB|CNY|¥|￥|元/iu, "CNY"],
];

const SCALES: Readonly<Record<string, number>> = {
  万亿: 1e12, 亿: 1e8, 万: 1e4, 千万: 1e7, 百万: 1e6, 十万: 1e5, 千: 1e3, 百: 1e2,
};
const ENGLISH_SCALES: Readonly<Record<string, number>> = { mn: 1e6, bn: 1e9, mm: 1e6, k: 1e3, m: 1e6, b: 1e9 };

const MEASURE_WORDS = "家|个|人|位|名|户|次|单|条|台|套|座|项|种|只|辆|间|所|处|场|端|店|张|份|篇|批|公里|千米|米|吨|公斤|km|kg";
const MONEY_TAIL = new RegExp(
  `^\\s*(万亿|亿|万|千万|百万|十万|千|百)?\\s*(美元|美金|港元|港币|人民币|欧元|日元|英镑|瑞士法郎|澳元|新加坡元|加元|元|RMB|CNY|USD|HKD|EUR|JPY)(?![A-Za-z])`,
  "iu",
);
const COUNT_TAIL = new RegExp(`^\\s*(万|亿)?\\s*(${MEASURE_WORDS})(?![A-Za-z])`, "iu");
const BARE_SCALE_TAIL = /^\s*(万亿|亿|万)(?![A-Za-z一二三四五六七八九十百千万亿])/u;
const ENGLISH_SCALE_TAIL = /^\s*(mn|bn|MM|[KMB])(?![A-Za-z])/u;
const APPROX_BEFORE = /(?:大约|约|超过|超|逾|近|接近|至少|不低于|以上|不到|不足|低于|以下|roughly|about|~)\s*$/iu;
const APPROX_AFTER = /^\s*(?:以上|左右|余|多|上下|不等)/u;
const RANGE_AFTER = /^\s*[-~–—至到]\s*(?:\d|[一二两三四五六七八九]十?[几]?)/u;
const CURRENCY_PREFIX = /(?:US\$|HK\$|[$¥￥€£]|RMB|CNY|USD|HKD|EUR|JPY|人民币|美元|港元|港币|欧元|日元|美金)\s*$/iu;

const CHINESE_DIGITS: Readonly<Record<string, number>> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CHINESE_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };
const CHINESE_BIG: Readonly<Record<string, number>> = { 万: 1e4, 亿: 1e8 };

/** 中文数字换成阿拉伯数字：十五、两千、三万五千、一百二十。认不出返回 null。 */
export function chineseNumber(text: string): number | null {
  if (!text || [...text].length > 12) return null;
  let total = 0;
  let section = 0;
  let current = 0;
  for (const char of text) {
    if (char in CHINESE_DIGITS) {
      if (current !== 0) return null;
      current = CHINESE_DIGITS[char]!;
    } else if (char in CHINESE_UNITS) {
      section += (current || 1) * CHINESE_UNITS[char]!;
      current = 0;
    } else if (char in CHINESE_BIG) {
      total += (section + current) * CHINESE_BIG[char]!;
      section = 0;
      current = 0;
    } else {
      return null;
    }
  }
  return total + section + current;
}

function currencyOf(text: string): string | null {
  for (const [pattern, currency] of CURRENCY_WORDS) if (pattern.test(text)) return currency;
  return null;
}

interface Tail {
  kind: TokenKind;
  unit: string | null;
  currency: string | null;
  scale: number;
  /** 单位占了几个字。 */
  length: number;
}

/** 数字后面跟着的单位。before 是数字前面的几个字（看币种记在前面没有）。 */
function tailOf(after: string, before: string): Tail {
  const bare: Tail = { kind: "bare", unit: null, currency: currencyOf(before.slice(-8)), scale: 1, length: 0 };
  if (!after) return bare;
  const lead = after.length - after.trimStart().length;
  const body = after.slice(lead);
  const done = (length: number, tail: Omit<Tail, "length">): Tail => ({ ...tail, length: lead + length });
  if (body[0] === "%" || body[0] === "％") return done(1, { kind: "percent", unit: "%", currency: null, scale: 1 });
  if (body[0] === "‰") return done(1, { kind: "percent", unit: "%", currency: null, scale: 0.001 });
  let found = /^\s*个百分点/u.exec(body);
  if (found) return done(found[0].length, { kind: "percent", unit: "%", currency: null, scale: 1 });
  found = /^\s*倍/u.exec(body);
  if (found) return done(found[0].length, { kind: "ratio", unit: "倍", currency: null, scale: 1 });

  // 数量先于金额里的“万”：5 万人是数量，5 万元才是金额。
  found = COUNT_TAIL.exec(body);
  if (found) {
    const scale = found[1] ? SCALES[found[1]]! : 1;
    return done(found[0].length, { kind: "count", unit: found[2]!.toLowerCase(), currency: null, scale });
  }
  found = MONEY_TAIL.exec(body);
  if (found) {
    const scale = found[1] ? SCALES[found[1]]! : 1;
    return done(found[0].length, { kind: "money", unit: "元", currency: currencyOf(found[0]) ?? bare.currency ?? "CNY", scale });
  }
  found = ENGLISH_SCALE_TAIL.exec(body);
  if (found) {
    const rest = body.slice(found[0].length);
    const word = /^\s*(美元|港元|人民币|欧元|日元|USD|HKD|RMB|CNY|EUR|JPY|dollars?|yuan|Renminbi)(?![A-Za-z])/iu.exec(rest);
    if (word) return done(found[0].length + word[0].length, { kind: "money", unit: "元", currency: currencyOf(word[0]) ?? "USD", scale: ENGLISH_SCALES[found[1]!.toLowerCase()]! });
    return done(found[0].length, { ...bare, scale: ENGLISH_SCALES[found[1]!.toLowerCase()]! });
  }
  found = BARE_SCALE_TAIL.exec(body);
  if (found) return done(found[0].length, { ...bare, scale: SCALES[found[1]!]! });
  return bare;
}

const DIGITS = /\d[\d,]*(?:\.\d+)?/gu;
/** 千分位写法：1,200、12,345.6。逗号不在千分位上的（编号）不算数。 */
const BAD_COMMAS = /,/u;
const THOUSANDS = /^\d{1,3}(,\d{3})+(\.\d+)?$/u;
/** 手机号、证件号、统一社会信用代码：一长串没有单位的数字。 */
const LONG_BARE_ID = /\d{7,}/u;
/** 开头的条目编号：“1.”“1.2 ”“（3）”“①”“二、”。后面紧跟数字的不是（1.5 亿）。 */
const LEADING_NUMBERING = /^\s*(?:(?:\d{1,3}(?:\.\d{1,3})*)(?:[、．)）]|\.(?!\d))|[(（]\d{1,3}[)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[一二三四五六七八九十]+、)\s*/u;

/**
 * 找一段文字里的阿拉伯数字。skipRanges 里的范围不找（期间、日期已经另算）。
 * 年份、电话、编号、型号、版本号这些不算数。
 */
export function scanNumbers(text: string, skipRanges: ReadonlyArray<readonly [number, number]> = []): NumberToken[] {
  const numbering = LEADING_NUMBERING.exec(text)?.[0].length ?? 0;
  const tokens: NumberToken[] = [];
  for (const match of text.matchAll(DIGITS)) {
    const start = match.index!;
    const digitsEnd = start + match[0].length;
    if (start < numbering) continue;
    if (skipRanges.some(([from, to]) => start < to && digitsEnd > from)) continue;
    if (BAD_COMMAS.test(match[0]) && !THOUSANDS.test(match[0])) continue;
    const before = text.slice(Math.max(0, start - 12), start);
    // 紧挨着字母、数字、点、斜杠的是编号或型号；小数点后面还有数字的是版本号。
    if (before && /[A-Za-z0-9_./]/u.test(before[before.length - 1]!)) continue;
    if (text[digitsEnd] === "." && /\d/u.test(text[digitsEnd + 1] ?? "")) continue;
    const tail = tailOf(text.slice(digitsEnd, digitsEnd + 24), before);
    if (tail.kind === "bare" && tail.scale === 1 && /[A-Za-z]/u.test(text[digitsEnd] ?? "")) continue;
    if (tail.kind === "bare" && tail.scale === 1 && (LONG_BARE_ID.test(match[0]) || /^1[3-9]\d{9}$/u.test(match[0]))) continue;
    const end = digitsEnd + tail.length;
    const literal = Number(match[0].replace(/,/gu, ""));
    const value = literal * tail.scale;
    if (!Number.isFinite(value)) continue;
    const negative = /[-−–]\s*$/u.test(before) && !/\d\s*[-−–]\s*$/u.test(before);
    tokens.push({
      start,
      end,
      raw: text.slice(start, end).trim(),
      value: negative ? -value : value,
      kind: tail.kind,
      unit: tail.unit,
      currency: tail.currency,
      literal,
      approx: APPROX_BEFORE.test(before) || APPROX_AFTER.test(text.slice(end, end + 4)) || RANGE_AFTER.test(text.slice(end, end + 12)),
      ...(tail.scale !== 1 && tail.kind === "bare" ? { scaled: true } : {}),
    });
  }
  // 区间（1.2–1.5 亿）算一个约数：取下限，单位看上限那一头。
  const merged: NumberToken[] = [];
  for (const token of tokens) {
    const previous = merged[merged.length - 1];
    if (previous && token.start - previous.end <= 3 && RANGE_ONLY.test(text.slice(previous.end, token.start))) {
      previous.approx = true;
      if (previous.kind === "bare" && !previous.scaled && token.kind !== "bare" && token.literal !== 0) {
        previous.kind = token.kind;
        previous.unit = token.unit;
        previous.currency = token.currency;
        previous.value = Math.sign(previous.value) * Math.abs(previous.literal) * Math.abs(token.value / token.literal);
        previous.raw = text.slice(previous.start, token.end).trim();
      }
      continue;
    }
    merged.push(token);
  }
  return merged;
}
const RANGE_ONLY = /^\s*[-~–—至到]\s*$/u;

const CHINESE_AMOUNT = /(超过|超|逾|过|近|约|数|上|十几|数十)?([零一二两三四五六七八九十百千万亿]+)(多|余)?(家|个|人|位|名|户|元|倍|次|单|项|条)/gu;
const CHINESE_PERCENT = /百分之([零一二两三四五六七八九十点]+|\d+(?:\.\d+)?)/gu;

/** 中文写的数：客户超百家、近千家、十余项、融资数亿元、百分之十二。只认带量词或“元”的。 */
export function scanChineseAmounts(text: string, skipRanges: ReadonlyArray<readonly [number, number]> = []): NumberToken[] {
  const tokens: NumberToken[] = [];
  for (const match of text.matchAll(CHINESE_AMOUNT)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (skipRanges.some(([from, to]) => start < to && end > from)) continue;
    // “（千元）”“万元”是单位，不是一千个；“亿元”里的“亿”是放大词。
    if (/[（(]\s*$/u.test(text.slice(Math.max(0, start - 1), start))) continue;
    if (/^[十百千万亿]$/u.test(match[2]!) && /^元/u.test(match[4]!)) continue;
    const value = chineseNumber(match[2]!);
    if (value === null || value <= 0) continue;
    const unit = match[4]!;
    tokens.push({
      start, end, raw: match[0], value, literal: value,
      kind: unit === "元" ? "money" : unit === "倍" ? "ratio" : "count",
      unit: unit === "元" ? "元" : unit,
      currency: unit === "元" ? "CNY" : null,
      approx: Boolean(match[1] || match[3]),
    });
  }
  for (const match of text.matchAll(CHINESE_PERCENT)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (skipRanges.some(([from, to]) => start < to && end > from)) continue;
    const value = /\d/u.test(match[1]!) ? Number(match[1]) : chineseNumber(match[1]!.replace("点", "")) ?? null;
    if (value === null || value <= 0) continue;
    tokens.push({ start, end, raw: match[0], value, literal: value, kind: "percent", unit: "%", currency: null, approx: false });
  }
  return tokens.sort((left, right) => left.start - right.start);
}

interface PeriodRule {
  pattern: RegExp;
  to: (match: RegExpExecArray) => { period: string; basis: Basis | null };
}

const year = "(?:19|20)\\d{2}";
const QUARTERS: Readonly<Record<string, string>> = { 一: "1", 二: "2", 三: "3", 四: "4", 1: "1", 2: "2", 3: "3", 4: "4" };
const pad = (value: number | string) => String(value).padStart(2, "0");

const PERIOD_RULES: readonly PeriodRule[] = [
  { pattern: new RegExp(`${year}\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日?`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}-${pad(m[1]!)}-${pad(m[2]!)}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*[./\\-]\\s*(\\d{1,2})\\s*[./\\-]\\s*(\\d{1,2})`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}-${pad(m[1]!)}-${pad(m[2]!)}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*年\\s*(\\d{1,2})\\s*[-~–—至到]\\s*(\\d{1,2})\\s*月`, "u"), to: (m) => ({ period: monthRange(m[0].slice(0, 4), Number(m[1]), Number(m[2])), basis: null }) },
  { pattern: new RegExp(`${year}\\s*年\\s*(\\d{1,2})\\s*月(?:\\s*(?:末|底|初))?`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}-${pad(m[1]!)}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*[./\\-]\\s*(\\d{1,2})(?!\\s*[./\\-]\\s*\\d)`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}-${pad(m[1]!)}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*[QＱ]\\s*([1-4一二三四])`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}Q${QUARTERS[m[1]!]}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*年?\\s*第?([一二三四1-4])季度`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}Q${QUARTERS[m[1]!]}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*[HＨ]\\s*([12一二])`, "u"), to: (m) => ({ period: `${m[0].slice(0, 4)}H${m[1] === "二" ? "2" : m[1]}`, basis: null }) },
  {
    pattern: new RegExp(`${year}\\s*年?\\s*(上半年|下半年|前三季度|前三季|前三个季度|全年|年末|年底|年初|年中|前9个月|前九个月)`, "u"),
    to: (m) => ({ period: yearWord(m[0].slice(0, 4), m[1]!), basis: null }),
  },
  { pattern: new RegExp(`FY\\s?(\\d{2}|${year})(?:\\s*(?:财年|年度))?`, "iu"), to: (m) => ({ period: `FY${m[1]!.length === 2 ? `20${m[1]}` : m[1]}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*财年`, "u"), to: (m) => ({ period: `FY${m[0].slice(0, 4)}`, basis: null }) },
  { pattern: new RegExp(`${year}\\s*([AEPF])(?![A-Za-z])`, "u"), to: (m) => ({ period: m[0].slice(0, 4), basis: m[1] === "A" ? "actual" : m[1] === "P" ? "target" : "forecast" }) },
  { pattern: new RegExp(`${year}\\s*年(?:度)?`, "u"), to: (m) => ({ period: m[0].slice(0, 4), basis: null }) },
  { pattern: new RegExp(`${year}(?![\\d.,]\\d)`, "u"), to: (m) => ({ period: m[0], basis: null }) },
  { pattern: /TTM|LTM|最近\s*十二\s*个月|最近\s*12\s*个月|近十二个月|近\s*12\s*个月|滚动十二个月|滚动\s*12\s*个月/iu, to: () => ({ period: "TTM", basis: null }) },
];

function monthRange(yearText: string, from: number, to: number): string {
  if (from === 1 && to === 6) return `${yearText}H1`;
  if (from === 7 && to === 12) return `${yearText}H2`;
  if (from === 1 && to === 9) return `${yearText}-01~09`;
  if (from === 1 && to === 12) return yearText;
  return `${yearText}-${pad(from)}~${pad(to)}`;
}

function yearWord(yearText: string, word: string): string {
  if (word === "上半年") return `${yearText}H1`;
  if (word === "下半年") return `${yearText}H2`;
  if (/^(前三季|前三个季度|前9个月|前九个月)/u.test(word)) return `${yearText}-01~09`;
  if (/^(年末|年底)/u.test(word)) return `${yearText}-12`;
  if (/^(年初|年中)/u.test(word)) return `${yearText}-06`;
  return yearText;
}

/** 找文字里的期间。同一段只算一次，长写法优先（“2024 年 3 月”不拆成“2024 年”）。 */
export function findPeriods(text: string): PeriodHint[] {
  const hints: PeriodHint[] = [];
  const taken: Array<[number, number]> = [];
  for (const rule of PERIOD_RULES) {
    for (const match of text.matchAll(new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`))) {
      const start = match.index!;
      const end = start + match[0].length;
      if (taken.some(([from, to]) => start < to && end > from)) continue;
      taken.push([start, end]);
      hints.push({ ...rule.to(match), raw: match[0], start, end });
    }
  }
  return hints.sort((left, right) => left.start - right.start);
}

const BASIS_WORDS: ReadonlyArray<[RegExp, Basis]> = [
  [/实际|实际完成|实际值|已实现|经审计|审计报告|审阅报告|实际数|Actual|Audited/iu, "actual"],
  [/预测|预计|预估|预期|估算|测算|估计|Forecast|Projected|pro forma|Estimated/iu, "forecast"],
  [/目标|计划|预算|指引|规划|承诺|Target|Budget|Guidance/iu, "target"],
];

/** 实际、预测还是目标：看文字里有没有这些词。几种都有时取离末尾最近的那一个。 */
export function basisOf(text: string): Basis | null {
  let best: { basis: Basis; at: number } | null = null;
  for (const [pattern, basis] of BASIS_WORDS) {
    for (const match of text.matchAll(new RegExp(pattern.source, "giu"))) {
      if (!best || match.index! >= best.at) best = { basis, at: match.index! };
    }
  }
  return best?.basis ?? null;
}

const CALIBERS = [
  "付费", "免费", "含税", "不含税", "扣非", "归母", "合并报表", "合并", "母公司", "经审计", "未经审计", "审计报告",
  "调整后", "年化", "累计", "新增", "单季", "内生", "海外", "境外", "国内", "境内", "线上", "线下", "直销", "渠道",
  "新客", "老客", "存量", "净额", "全额", "口径", "同店", "经常性", "一次性", "税前", "税后", "非经常性", "摊薄", "期末",
  "年平均", "月均", "日均", "人均", "头部", "中小", "续期", "首年", "现金", "股权激励",
] as const;

/** 口径：文字里出现的限定词，去重后按出现的顺序。 */
export function caliberOf(text: string): string {
  const found: string[] = [];
  for (const word of CALIBERS) {
    if (found.includes(word)) continue;
    if (text.includes(word)) {
      // “合并”已经包含在“合并报表”里，“经审计”和“未经审计”不并立。
      if (word === "合并" && found.includes("合并报表")) continue;
      if (word === "经审计" && /未经审计/u.test(text)) continue;
      found.push(word);
    }
  }
  return found.join(" · ");
}

/** 一段文字里离某个位置最近的期间。maxDistance 以外的不算。 */
export function nearestPeriod(hints: readonly PeriodHint[], position: number, maxDistance = 60): PeriodHint | null {
  let best: PeriodHint | null = null;
  for (const hint of hints) {
    const distance = hint.start >= position ? hint.start - position : position - hint.end;
    if (distance < 0 || distance > maxDistance) continue;
    if (!best || distance < Math.abs((best.start >= position ? best.start - position : position - best.end))) best = hint;
  }
  return best;
}

export interface UnitHint {
  kind: TokenKind;
  /** 表里的数要乘上它才是实际的数：写“千元”时是 1000。 */
  scale: number;
  currency: string | null;
  unit: string | null;
}

/**
 * 表头、表题、括号里写的单位：“（万元）”“单位：千元”“人民币亿元”“RMB'000”“亿美元”“（%）”“人数”。
 * 整格就是期间或叫法、没写单位的返回 null。
 */
export function unitHintOf(text: string): UnitHint | null {
  const compact = text.replace(/单位[:：]?|Unit:?/iu, "").replace(/\s+/gu, "");
  const thousands = /['’]\s*0{3}|0{3}\s*['’]|千元|^千$|千$|Inthousands/iu.test(compact) && !/万|亿/u.test(compact);
  if (thousands) return { kind: "money", scale: 1e3, currency: currencyOf(compact) ?? "CNY", unit: "元" };
  const scaleWord = /(万亿|亿|万)/u.exec(compact)?.[1];
  if (scaleWord && !/万\/|\/万/u.test(compact)) return { kind: "money", scale: SCALES[scaleWord]!, currency: currencyOf(compact) ?? "CNY", unit: "元" };
  if (/美元|美金|港元|港币|欧元|日元|英镑|人民币|元|USD|HKD|EUR|JPY|RMB|CNY|\$/iu.test(compact)) {
    return { kind: "money", scale: 1, currency: currencyOf(compact) ?? "CNY", unit: "元" };
  }
  if (/[%％]|百分比|百分/u.test(compact)) return { kind: "percent", scale: 1, currency: null, unit: "%" };
  if (compact.length <= 14 && /(?:占比|比例|比重|率|倍数|倍)$/u.test(compact)) {
    return { kind: /倍/u.test(compact) ? "ratio" : "percent", scale: 1, currency: null, unit: /倍/u.test(compact) ? "倍" : "%" };
  }
  if (/人数|人头|雇员数|员工数$/u.test(compact)) return { kind: "count", scale: 1, currency: null, unit: "人" };
  if (/(?:家数|客户数|门店数|企业数|机构数)$/u.test(compact)) return { kind: "count", scale: 1, currency: null, unit: "家" };
  return null;
}
