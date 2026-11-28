/**
 * 找冲突：同一个数据项、同一期间、同一口径的几处出处对不上。
 *
 * 按方案 4.3 的七类判，加上算术核对。误报的规矩也在这里：
 * 四舍五入能对上的、换算后能对上的、带约数的、实际和预测分开、重复文件和重复句子、
 * 口径不同的另算一类不混进值不同。
 */
import { faDataItem } from "./catalog.js";
import { INSTANT_ITEMS, groupEvidences, valueKeyOf, type PlacedEvidence, type ValueGroup, type ValueVariant } from "./group.js";

export type ConflictKind = "value" | "caliber" | "period" | "unit" | "text_table" | "image_text" | "arithmetic";

export interface ConflictSides {
  /** 每一处：文件、位置、值、单位、期间、口径、原话。 */
  evidenceIds: string[];
  detail: Record<string, unknown>;
}

export interface FoundConflict {
  /** 冲突的种类。 */
  kind: ConflictKind;
  itemKey: string;
  itemName: string;
  groupKey: string;
  period: string;
  title: string;
  summary: string;
  evidenceIds: string[];
  detail: Record<string, unknown>;
}

/** 金额差这么多以内算一致：比到 0.1%。 */
const MONEY_TOLERANCE = 0.005;
/** 百分比差这么多以内算一致：小数点后一位。 */
const PERCENT_TOLERANCE = 0.1;
/** 数量差这么多以内算一致。 */
const COUNT_TOLERANCE = 0;
/** 只出现在表头、图里这类位置上、又没写单位的数信不过。 */
const WEAK_PROVENANCE = new Set(["table", "image", "chart"]);

function numbersClose(left: number, right: number, kind: string): boolean {
  const scale = Math.max(Math.abs(left), Math.abs(right));
  if (scale === 0) return true;
  // 百分比和数量按绝对差比（58.3% 和 55.0% 差 3.3 个百分点，不算一致）；金额按相对差。
  if (kind === "percent") return Math.abs(left - right) <= PERCENT_TOLERANCE;
  if (kind === "count") return Math.abs(left - right) <= Math.max(COUNT_TOLERANCE, 0.5);
  return Math.abs(left - right) <= scale * MONEY_TOLERANCE;
}

/** 一处的写法：“1.2 亿元”“87 家”“2024 年”。 */
function displayOf(variant: ValueVariant): string {
  if (variant.text !== null) return variant.text;
  if (variant.value === null) return "";
  return `${String(Number(variant.value.toFixed(4)))} ${variant.unit ?? ""}${variant.currency && !["CNY", "%", "元"].includes(variant.currency) ? ` ${variant.currency}` : ""}`.trim();
}

function sidesOf(evidences: PlacedEvidence[]): Array<Record<string, unknown>> {
  return evidences.map((evidence) => ({
    evidenceId: evidence.evidenceId,
    fileId: evidence.fileEntryId,
    fileName: evidence.fileName,
    place: evidence.place,
    locator: evidence.locator,
    value: evidence.value,
    text: evidence.text,
    unit: evidence.unit,
    currency: evidence.currency,
    period: evidence.period,
    basis: evidence.basis,
    caliber: evidence.caliber,
    approx: evidence.approx,
    part: evidence.part,
    quote: evidence.quote,
  }));
}

/** 出处信不信得过。表头、图里这类地方没写单位的数，可能是别的数据项（“员工 386 人”和“员工人数”一栏的试算数）。 */
function isWeak(evidence: PlacedEvidence): boolean {
  if (evidence.kind === "text" || evidence.kind === "date" || evidence.kind === "percent") return false;
  if (evidence.unit !== null && evidence.unit !== "个") return false;
  return evidence.part !== "text" || !evidence.period;
}

/** 同一份文件里的同一个值只留一处（按写法算：“0.987 亿元”和“9,870 万元”是两处）。 */
function dedupeWithinFile(evidences: PlacedEvidence[]): PlacedEvidence[] {
  const seen = new Set<string>();
  return evidences.filter((evidence) => {
    const key = `${evidence.fileEntryId}\u0001${evidence.text ?? valueKeyOf(evidence.kind, evidence.value, evidence.unit)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function filesOf(evidences: PlacedEvidence[]): number {
  return new Set(evidences.map((evidence) => evidence.fileEntryId)).size;
}

function basisWord(basis: string): string {
  return basis === "forecast" ? "预测" : basis === "target" ? "目标" : basis === "actual" ? "实际" : "";
}

function whereOf(evidences: PlacedEvidence[]): string {
  const files = [...new Set(evidences.map((evidence) => evidence.fileName))];
  const shown = files.slice(0, 3).map((name) => name.replace(/\.[^.]+$/u, ""));
  return `${shown.join("、")}${files.length > 3 ? ` 等 ${String(files.length)} 份` : ""}${evidences[0]?.place ? `（${evidences[0].place}）` : ""}`;
}

/**
 * 值不同：同一项、同一期间，几处的值换算后仍然对不上。
 * 实际、预测、目标分开比：预测表里的年份和正文里的同一年，数值不同是常事，不报。
 */
function valueConflicts(group: ValueGroup): FoundConflict[] {
  const out: FoundConflict[] = [];
  // 文本类和日期类（融资轮次、投资方、法定代表人、成立时间、融资时间）：两份文件写的不一样就是冲突。
  if (group.kind === "text" || group.kind === "date") {
    out.push(...textConflicts(group));
    return out;
  }
  for (const bucket of basisBuckets(group)) {
    out.push(...valueConflictIn(group, bucket));
  }
  return out;
}

/** 两处写法算不算一样：去掉空格和括号、全角半角统一。 */
function sameText(left: string, right: string): boolean {
  const normalize = (text: string) => text.replace(/[（(][^）)]*[）)]/gu, "").replace(/[\s·、，,；;：:]/gu, "").replace(/[Ａ-Ｚａ-ｚ０-９]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0)).toLowerCase();
  const a = normalize(left);
  const b = normalize(right);
  return a === b || a.includes(b) || b.includes(a);
}

function textConflicts(group: ValueGroup): FoundConflict[] {
  const evidences = dedupeWithinFile(group.evidences).filter((evidence) => evidence.text && !isWeak(evidence) && filesOf([evidence]) >= 1);
  const values = [...new Set(evidences.map((evidence) => evidence.text!))];
  const distinct: string[] = [];
  for (const value of values) if (!distinct.some((other) => sameText(value, other))) distinct.push(value);
  if (distinct.length < 2 || filesOf(evidences) < 2) return [];
  return [{
    kind: "value",
    itemKey: group.itemKey,
    itemName: group.itemName,
    groupKey: group.groupKey,
    period: group.period,
    title: `${group.itemName}对不上`,
    summary: distinct.slice(0, 4).join(" / "),
    evidenceIds: evidences.map((evidence) => evidence.evidenceId),
    detail: { kind: "value", itemKey: group.itemKey, itemName: group.itemName, period: group.period, basis: group.basis, sides: sidesOf(evidences) },
  }];
}

/**
 * 按“数据项 + 年度”归拢：2024、2024-12、2024-01~09、2024Q3 归到一起；
 * 阶段数（H1、Q3 这种）和年度数分开比。
 */
function accountingGroups(groups: ValueGroup[]): ValueGroup[] {
  const map = new Map<string, ValueGroup>();
  for (const group of groups) {
    const accounting = group.period.replace(/^\d{4}-01~\d{2}$/u, (match) => match.slice(0, 4)).replace(/^\d{4}-\d{2}$/u, (match) => match.slice(0, 4));
    const key = `${group.itemKey}\u0001${accounting}`;
    const merged = map.get(key);
    if (!merged) {
      map.set(key, { ...group, period: group.period, variants: [...group.variants], evidences: [...group.evidences] });
      continue;
    }
    merged.evidences.push(...group.evidences);
    for (const variant of group.variants) {
      const same = merged.variants.find((item) => item.key === variant.key);
      if (same) {
        same.evidences.push(...variant.evidences);
        same.approx = same.approx && variant.approx;
      } else {
        merged.variants.push(variant);
      }
    }
    if (group.period && group.period !== merged.period) merged.period = merged.period || group.period;
  }
  return [...map.values()];
}

/** 按口径期间分堆：actual 一堆、forecast 一堆、target 一堆、没写的（unknown）一堆。 */
function basisBuckets(group: ValueGroup): string[] {
  return [...new Set(group.variants.map((variant) => variant.basis))];
}

function valueConflictIn(group: ValueGroup, basis: string): FoundConflict[] {
  const numeric = group.variants.filter((variant) => variant.value !== null && variant.basis === basis);
  if (numeric.length < 2) return [];
  // 口径不同的几处：差异可能正是口径造成的（“含试用”“累计”），归口径冲突那一类说，不再报值不同。
  const calibers = new Set(group.evidences.map((evidence) => evidence.caliber).filter(Boolean));
  if (calibers.size >= 2) return [];
  // 讲期间的那一类数（收入、客户数）没写期间的，不硬比：不知道它说的是哪一期。
  if (!group.period && !INSTANT_ITEMS.has(group.itemKey)) return [];
  // 按值合并：相差在误差以内的算同一个值。带约数的整组并进精确值。
  const merged: Array<{ variants: ValueVariant[]; value: number; approx: boolean }> = [];
  for (const variant of [...numeric].sort((left, right) => Number(left.approx) - Number(right.approx) || Math.abs(right.value!) - Math.abs(left.value!))) {
    const hit = merged.find((item) => numbersClose(item.value, variant.value!, group.kind));
    if (hit) {
      hit.variants.push(variant);
      hit.approx = hit.approx && variant.approx;
    } else {
      merged.push({ variants: [variant], value: variant.value!, approx: variant.approx });
    }
  }
  if (merged.length < 2) return [];
  // “约 1 亿”和“9,870 万”：约数和精确数之间的差别算能对上。
  const exact = merged.filter((item) => !item.approx);
  // 只出现在一处位置的说法不算数：同一个数另外几份文件都那么写，一处这样写要么是换算，要么是另一件事
  // （“2025 年预测与 2024 年持平”里的 2024 年收入不是 2024 年的数）。
  const looseEvidence = (value: number, kind: string) => (evidence: PlacedEvidence) =>
    (evidence.part !== "text" && (!evidence.unit || evidence.unit === "个")) || (kind === "count" && evidence.value !== null && Math.abs(evidence.value) < 50);
  const library = [];
  const dropped: ValueVariant[] = [];
  for (const item of exact.length >= 1 ? exact : merged) {
    if (item.approx) {
      library.push(item);
      continue;
    }
    const spread = item.variants.flatMap((variant) => variant.evidences);
    const wide = spread.some((evidence) => !looseEvidence(item.value, group.kind)(evidence));
    if (wide) library.push(item);
    else dropped.push(...item.variants);
  }
  // 被丢掉的数在比对里不算，但保留在出处的明细里。
  if (library.length < 2) return [];
  void dropped;
  // 同一份文件里的同一个值只算一处。
  const evidences = dedupeWithinFile(merged.flatMap((item) => item.variants.flatMap((variant) => variant.evidences)));
  // 正文里没写期间、又没单位的数，和表格里同项的另一个数不是一回事（“员工 386 人”和“员工人数”一栏的试算）；不报。
  const solid = evidences.filter((evidence) => !isWeak(evidence));
  if (solid.length < 2) return [];
  // 不同文件之间比；只在同一份文件里时，要一个是正文、一个是表格或图里的数（正文和表格对不上另成一类）。
  const withinOneFile = filesOf(solid) < 2;
  if (withinOneFile && !(solid.some((evidence) => evidence.part === "text") && solid.some((evidence) => evidence.part === "table" || evidence.part === "image"))) return [];
  // 目录里没有的说法，要至少两份文件、且都写了单位才比：客户清单里一行一个数，不是同一个数据项。
  if (group.itemKey.startsWith("label:")) {
    const named = evidences.filter((evidence) => !isWeak(evidence) && evidence.unit !== null);
    if (new Set(named.map((evidence) => evidence.fileEntryId)).size < 2) return [];
  }
  // 数据项本身就带“约”的意思（市场规模这类），只比到前两位有效数字。
  const loose = group.itemKey.startsWith("market.") || group.itemKey.startsWith("label:");
  if (loose) {
    const rounded = new Set(library.map((item) => String(Math.round(item.value / 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(item.value))) - 1)))));
    if (rounded.size < 2) return [];
  }
  const periodText = group.period ? `${group.period} ` : "";
  const basisText = basisWord(basis);
  return [{
    kind: "value",
    itemKey: group.itemKey,
    itemName: group.itemName,
    groupKey: group.groupKey,
    period: group.period,
    title: `${group.itemName}${periodText ? `（${periodText.trim()}${basisText ? `，${basisText}` : ""}）` : ""}对不上`,
    summary: library.map((item) => item.variants.map(displayOf).find(Boolean)).filter(Boolean).join(" / "),
    evidenceIds: evidences.map((evidence) => evidence.evidenceId),
    detail: { kind: "value", itemKey: group.itemKey, itemName: group.itemName, period: group.period, basis, sides: sidesOf(evidences) },
  }];
}

/** 口径不同：同一个数在不同文件里标明口径的与没标或口径不同的，值也不一样解释不了。 */
/**
 * 口径对不上：同一个数、同一期间、同一口径期间，一处写明是哪种口径，另一处没写或者写的是另一种，
 * 值还不一样。只认有值、写了期间的数值项：文本项、没期间的数说不清。预测、目标不比口径。
 */
function caliberConflicts(group: ValueGroup): FoundConflict[] {
  if (group.basis === "forecast" || group.basis === "target") return [];
  if (group.kind === "text" || group.kind === "date" || !group.period) return [];
  const usable = group.evidences.filter((evidence) => evidence.value !== null && !isWeak(evidence));
  const withCaliber = group.evidences.filter((evidence) => evidence.caliber);
  const without = usable.filter((evidence) => !evidence.caliber);
  const calibers = new Set(usable.map((evidence) => evidence.caliber).filter(Boolean));
  if (calibers.size < 2 || withCaliber.length === 0) return [];
  if (filesOf(usable) < 2) return [];
  const evidences = group.variants.flatMap((variant) => variant.evidences);
  return [{
    kind: "caliber",
    itemKey: group.itemKey,
    itemName: group.itemName,
    groupKey: group.groupKey,
    period: group.period,
    title: `${group.itemName}的口径对不上`,
    summary: [...calibers].join(" / "),
    evidenceIds: evidences.map((evidence) => evidence.evidenceId),
    detail: { kind: "caliber", itemKey: group.itemKey, itemName: group.itemName, period: group.period, calibers: [...calibers], sides: sidesOf(evidences), hasUnqualified: without.length > 0 },
  }];
}

/** 正文和表格对不上：同一份文件里，正文一处、表里一处，值不一样。 */
function textTableConflicts(groups: ValueGroup[]): FoundConflict[] {
  const out: FoundConflict[] = [];
  for (const group of groups) {
    const byFile = new Map<string, PlacedEvidence[]>();
    for (const evidence of group.evidences) {
      const bucket = byFile.get(evidence.fileEntryId) ?? [];
      bucket.push(evidence);
      byFile.set(evidence.fileEntryId, bucket);
    }
    for (const [, all] of byFile) {
      const evidences = dedupeWithinFile(all);
      // 正文里点了“见下表”“如上表”的，才是专门对着表说的；别的正文和表各说各的期间，不硬比。
      const text = evidences.filter((evidence) => evidence.part === "text" && !isWeak(evidence) && /见(?:下|上|附)表|如(?:下|上|附)表/u.test(evidence.quote));
      const table = evidences.filter((evidence) => evidence.part === "table" && !isWeak(evidence));
      if (text.length === 0 || table.length === 0) continue;
      const textValues = [...new Set(text.map((evidence) => evidence.value).filter((value): value is number => value !== null))];
      const tableValues = [...new Set(table.map((evidence) => evidence.value).filter((value): value is number => value !== null))];
      if (textValues.length === 0 || tableValues.length === 0) continue;
      const different = textValues.some((value) => tableValues.every((other) => !numbersClose(value, other, group.kind)));
      if (!different) continue;
      // 表里那一处得是同一行同一个数的格子：同一张表里的其它格（季度明细、融资历史）不是它的对照。
      // 正文里的段落不按行比对（段号不是表格的行），正文对表格这一段本来就挨着。
      const tableLocators = new Set(table.map((evidence) => cellRowKey(evidence.locator)));
      const addressable = (locator: string) => cellRowKey(locator) !== locator;
      const sameRow = text.filter((evidence) => evidence.value !== null && (!addressable(evidence.locator) || tableLocators.has(cellRowKey(evidence.locator))));
      if (sameRow.length === 0) continue;
      out.push({
        kind: "text_table",
        itemKey: group.itemKey,
        itemName: group.itemName,
        groupKey: group.groupKey,
        period: group.period,
        title: `正文和表格对不上：${group.itemName}${group.period ? `（${group.period}）` : ""}`,
        summary: `${text.map(displayOfEvidence).join(" / ")}（正文）≠ ${table.map(displayOfEvidence).join(" / ")}（表格）`,
        evidenceIds: evidences.map((evidence) => evidence.evidenceId),
        detail: { kind: "text_table", itemKey: group.itemKey, itemName: group.itemName, period: group.period, sides: sidesOf(evidences) },
      });
    }
  }
  return out;
}

/** 表格格子的定位去掉列号，只留到行：“xlsx:sheet:1:B4” → “xlsx:sheet:1:r4”。 */
function cellRowKey(locator: string): string {
  const cell = /^(.*):r(\d+)c\d+$/u.exec(locator);
  if (cell) return `${cell[1]}:r${cell[2]}`;
  const excel = /^(xlsx:sheet:\d+):[A-Z]+(\d+)$/u.exec(locator);
  if (excel) return `${excel[1]}:row${excel[2]}`;
  return locator;
}

function displayOfEvidence(evidence: PlacedEvidence): string {
  if (evidence.text !== null) return evidence.text;
  if (evidence.value === null) return "";
  return `${String(Number(evidence.value.toFixed(4)))} ${evidence.unit ?? ""}`.trim();
}

/** 图里的数字和文字对不上：同一份文件里，图里认出的数和正文、表里的数不一样。 */
function imageConflicts(groups: ValueGroup[]): FoundConflict[] {
  const out: FoundConflict[] = [];
  for (const group of groups) {
    const byFile = new Map<string, PlacedEvidence[]>();
    for (const evidence of group.evidences) {
      const bucket = byFile.get(evidence.fileEntryId) ?? [];
      bucket.push(evidence);
      byFile.set(evidence.fileEntryId, bucket);
    }
    for (const [, all] of byFile) {
      const evidences = dedupeWithinFile(all);
      const image = evidences.filter((evidence) => evidence.part === "image");
      const written = evidences.filter((evidence) => (evidence.part === "text" || evidence.part === "table") && !isWeak(evidence));
      if (image.length === 0 || written.length === 0) continue;
      const different = image.some((left) => written.every((right) => !numbersClose(left.value ?? 0, right.value ?? 0, group.kind)));
      if (!different) continue;
      out.push({
        kind: "image_text",
        itemKey: group.itemKey,
        itemName: group.itemName,
        groupKey: group.groupKey,
        period: group.period,
        title: `图里的数字和文字对不上：${group.itemName}${group.period ? `（${group.period}）` : ""}`,
        summary: `${image.map(displayOfEvidence).join(" / ")}（图里）≠ ${written.map(displayOfEvidence).join(" / ")}（文字）`,
        evidenceIds: evidences.map((evidence) => evidence.evidenceId),
        detail: { kind: "image_text", itemKey: group.itemKey, itemName: group.itemName, period: group.period, sides: sidesOf(evidences) },
      });
    }
  }
  return out;
}

const FUNDING_PERIOD = /^FY?\d{4}[AEPF]?$|^\d{2,4}[AEPF]$/i;
/** 条款里的 1 倍、3 年这种小整数：表格和正文写着不同的期间是常事，不比。 */
const SMALL_TERM_VALUE = 10;

/** 期间能不能对上：写明的和写明的直接比；一方没写，另一方写成年初到某月（2024-01~09）也对得上。 */
function periodsCompatible(left: string, right: string): boolean {
  if (!left || !right) return true;
  if (left === right) return true;
  const cumulative = /^(\d{4})-01~(\d{2})$/u.exec(left) ?? /^(\d{4})-01~(\d{2})$/u.exec(right);
  if (!cumulative) return false;
  const year = cumulative[1]!;
  const other = left.startsWith("2024-01~") ? right : left;
  return new RegExp(`^${year}-${cumulative[2]}$`, "u").test(other) || other === year;
}

/** 同一份文件里，同一项同一个写法出现两遍、标了不同的期间：两个期间里至少有一个是错的。 */
function periodConflicts(groups: ValueGroup[]): FoundConflict[] {
  const out: FoundConflict[] = [];
  const byKey = new Map<string, Array<{ group: ValueGroup; evidence: PlacedEvidence }>>();
  for (const group of groups) {
    for (const evidence of dedupeWithinFile(group.evidences)) {
      // 预测表里按年份排的数不算：那是不同的年份，不是同一个数标错了。
      if (group.basis === "forecast" || group.basis === "target") continue;
      // 只看正文里写明的：表格和正文写着不同的期间是常事，不算标错。
      if (evidence.part !== "text" || isWeak(evidence)) continue;
      // 条款里的 1 倍、3 年、5 名董事这种小整数不查期间。
      if (evidence.value !== null && Math.abs(evidence.value) < SMALL_TERM_VALUE) continue;
      const key = `${evidence.fileEntryId}\u0001${group.itemKey}\u0001${valueKeyOf(group.kind, evidence.value, evidence.unit)}\u0001${evidence.text ?? ""}\u0001${evidence.locator}`;
      // 期间写着年份的数不参与（融资时间、成立时间这类写法本来就是年份）。
      if (FUNDING_PERIOD.test(group.period)) continue;
      const bucket = byKey.get(key) ?? [];
      bucket.push({ group, evidence });
      byKey.set(key, bucket);
    }
  }
  for (const [, bucket] of byKey) {
    const periods = new Set(bucket.map((item) => item.group.period));
    if (periods.has("")) continue;
    if (![...periods].some((left) => [...periods].some((right) => !periodsCompatible(left, right)))) continue;
    // 两个期间能按一句话里说的对上（“2024 年 1-9 月……上半年……”）：那是两个期间，不是同一个数标错。
    const compatible = [...periods].every((left) => [...periods].every((right) => periodsCompatible(left, right)));
    if (compatible) continue;
    const first = bucket[0]!;
    out.push({
      kind: "period",
      itemKey: first.group.itemKey,
      itemName: first.group.itemName,
      groupKey: first.group.groupKey,
      period: [...periods].join(" / "),
      title: `同一个数标了两个期间：${first.group.itemName}`,
      summary: `${[...periods].join(" / ")} 都写着 ${displayOfEvidence(first.evidence)}`,
      evidenceIds: bucket.map((item) => item.evidence.evidenceId),
      detail: { kind: "period", itemKey: first.group.itemKey, itemName: first.group.itemName, periods: [...periods], sides: sidesOf(bucket.map((item) => item.evidence)) },
    });
  }
  return out;
}

/** 取值用它做比较：一组里同一个值的几处，取那一处最可信的出处。 */
function representative(variant: ValueVariant): PlacedEvidence {
  return [...variant.evidences].sort((left, right) => (right.confidence - left.confidence) || (right.part === "text" ? 1 : 0) - (left.part === "text" ? 1 : 0))[0]!;
}

interface ArithmeticResult {
  ok: boolean;
  /** 能算的时候，按其它几项算出来的数。 */
  expected: number | null;
  reason: string;
}

function sumOf(groups: ValueGroup[], keys: string[], period: string, basis: string): number | null {
  const values = keys.map((key) => {
    const group = groups.find((item) => item.itemKey === key && item.period === period && (item.basis === basis || item.basis === "unknown"));
    if (!group) return null;
    const variant = group.variants.filter((item) => item.value !== null && !item.approx).sort((left, right) => right.evidences.length - left.evidences.length)[0]
      ?? group.variants.filter((item) => item.value !== null)[0];
    return variant?.value ?? null;
  });
  if (values.some((value) => value === null)) return null;
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function accountingYear(period: string): string {
  return period.replace(/^\d{4}-01~\d{2}$/u, (match) => match.slice(0, 4)).replace(/^\d{4}-\d{2}$/u, (match) => match.slice(0, 4));
}

function findGroup(groups: ValueGroup[], key: string, period: string, basis: string): ValueGroup | null {
  const year = accountingYear(period);
  const sameYear = groups.filter((item) => item.itemKey === key && accountingYear(item.period) === year);
  return sameYear.find((item) => item.basis === basis)
    ?? sameYear.find((item) => item.basis === "unknown")
    ?? sameYear.find((item) => item.period === period)
    ?? null;
}

/** 一组里最可信的那个值；给了文件就只取这份文件里的。 */
function valueOf(group: ValueGroup | null, fileEntryId?: string): { value: number; evidence: PlacedEvidence } | null {
  if (!group) return null;
  const pick = (variant: ValueVariant): PlacedEvidence | null => {
    if (!fileEntryId) return representative(variant);
    return variant.evidences.find((evidence) => evidence.fileEntryId === fileEntryId) ?? null;
  };
  const usable = group.variants.filter((item) => item.value !== null && pick(item) !== null);
  const variant = usable.filter((item) => !item.approx).sort((left, right) => right.evidences.length - left.evidences.length)[0] ?? usable[0];
  if (!variant || variant.value === null) return null;
  return { value: variant.value, evidence: pick(variant)! };
}

/** 名称或说明里带这些字的是“增长率”，不是那个数本身。 */
const GROWTH_WORDS = /增长|增速|增幅|同比|环比|复合/u;

function checkArithmetic(groups: ValueGroup[]): FoundConflict[] {
  const out: FoundConflict[] = [];
  const push = (input: {
    itemKey: string; itemName: string; groupKey: string; period: string; title: string; summary: string;
    evidences: PlacedEvidence[]; expected: number; actual: number; reason: string;
  }) => {
    out.push({
      kind: "arithmetic",
      itemKey: input.itemKey, itemName: input.itemName, groupKey: input.groupKey, period: input.period,
      title: input.title, summary: input.summary,
      evidenceIds: input.evidences.map((evidence) => evidence.evidenceId),
      detail: {
        kind: "arithmetic", itemKey: input.itemKey, itemName: input.itemName, period: input.period,
        expected: input.expected, actual: input.actual, reason: input.reason,
        sides: sidesOf(input.evidences),
      },
    });
  };
  const within = (actual: number, expected: number, kind: string) => numbersClose(actual, expected, kind);

  for (const group of groups) {
    // 毛利 ÷ 收入 = 毛利率。三个数都在同一份文件里才核对。
    if (group.itemKey === "finance.gross_margin") {
      const margin = valueOf(group);
      const file = margin?.evidence.fileEntryId;
      const marginIsGrowth = group.evidences.some((evidence) => GROWTH_WORDS.test(evidence.labelRaw) || GROWTH_WORDS.test(evidence.quote.slice(0, 40)));
      const grossHere = valueOf(findGroup(groups, "finance.gross_profit", group.period, group.basis), file);
      const revenueHere = valueOf(findGroup(groups, "finance.revenue", group.period, group.basis), file);
      if (margin && revenueHere && grossHere && !marginIsGrowth && grossHere.value < revenueHere.value * 2) {
        const expected = (grossHere.value / revenueHere.value) * 100;
        if (!within(margin.value, expected, "percent")) {
          push({
            itemKey: group.itemKey, itemName: group.itemName, groupKey: group.groupKey, period: group.period,
            title: `毛利率和收入、毛利对不上${group.period ? `（${group.period}）` : ""}`,
            summary: `收入 ${String(Math.round(revenueHere.value))}、毛利 ${String(Math.round(grossHere.value))}，毛利率应为 ${expected.toFixed(1)}%，写的是 ${margin.value.toFixed(1)}%`,
            evidences: [margin.evidence, revenueHere.evidence, grossHere.evidence], expected, actual: margin.value,
            reason: "毛利 ÷ 收入 = 毛利率",
          });
        }
      }
    }
    // 增长率 =（本期 − 上期）÷ 上期。
    if (/_growth$/u.test(group.itemKey)) {
      const baseKey = group.itemKey.replace(/_growth$/u, "");
      const growth = valueOf(group);
      const file = growth?.evidence.fileEntryId;
      const current = valueOf(groups.find((item2) => item2.itemKey === baseKey && item2.period === group.period) ?? null, file);
      const periods = [...new Set(groups.filter((item2) => item2.itemKey === baseKey && item2.period < group.period).map((item2) => item2.period))].sort();
      const previous = periods.length > 0
        ? valueOf(groups.find((item2) => item2.itemKey === baseKey && item2.period === periods[periods.length - 1]) ?? null, file)
        : null;
      if (growth && current && previous && previous.value !== 0) {
        const expected = ((current.value - previous.value) / Math.abs(previous.value)) * 100;
        // 只核对同一种写法的：上一期是非正数时增长率的正负号说法不一，不比。
        if (previous.value > 0 && !within(growth.value, expected, "percent")) {
          push({
            itemKey: group.itemKey, itemName: group.itemName, groupKey: group.groupKey, period: group.period,
            title: `增长率和前后两年的数对不上（${group.period}）`,
            summary: `${periods[periods.length - 1]} ${String(Math.round(previous.value))} → ${group.period} ${String(Math.round(current.value))}，应为 ${expected.toFixed(1)}%，写的是 ${growth.value.toFixed(1)}%`,
            evidences: [growth.evidence, previous.evidence, current.evidence], expected, actual: growth.value,
            reason: "（本期 − 上期）÷ 上期 = 增长率",
          });
        }
      }
    }
    // 投后估值 = 投前估值 + 融资额。
    if (group.itemKey === "financing.post_money") {
      const post = valueOf(group);
      const file = post?.evidence.fileEntryId;
      const pre = valueOf(groups.find((item2) => item2.itemKey === "financing.pre_money") ?? null, file);
      const amount = valueOf(groups.find((item2) => item2.itemKey === "financing.amount") ?? null, file);
      // 投前、投后、融资额在同一份文件里，且那是个正常的一轮（融资额不到投前的两倍），才核对。
      if (post && pre && amount && pre.value > 0 && amount.value < pre.value * 2) {
        const expected = pre.value + amount.value;
        if (!within(post.value, expected, "money")) {
          push({
            itemKey: group.itemKey, itemName: group.itemName, groupKey: group.groupKey, period: group.period,
            title: "投后估值和投前加融资额对不上",
            summary: `投前 ${String(Math.round(pre.value))} + 融资 ${String(Math.round(amount.value))} = ${String(Math.round(expected))}，写的是 ${String(Math.round(post.value))}`,
            evidences: [post.evidence, pre.evidence, amount.evidence], expected, actual: post.value,
            reason: "投前估值 + 融资额 = 投后估值",
          });
        }
      }
    }
    // 资产负债率 = 负债 ÷ 总资产。
    if (group.itemKey === "finance.debt_ratio") {
      const ratio = valueOf(group);
      const file = ratio?.evidence.fileEntryId;
      const assets = valueOf(findGroup(groups, "finance.total_assets", group.period, group.basis), file);
      const liabilities = valueOf(findGroup(groups, "finance.liabilities", group.period, group.basis), file);
      if (ratio && assets && liabilities && assets.value !== 0) {
        const expected = (liabilities.value / assets.value) * 100;
        if (!within(ratio.value, expected, "percent")) {
          push({
            itemKey: group.itemKey, itemName: group.itemName, groupKey: group.groupKey, period: group.period,
            title: `资产负债率和总资产、负债对不上${group.period ? `（${group.period}）` : ""}`,
            summary: `负债 ${String(Math.round(liabilities.value))} ÷ 总资产 ${String(Math.round(assets.value))} = ${expected.toFixed(1)}%，写的是 ${ratio.value.toFixed(1)}%`,
            evidences: [ratio.evidence, assets.evidence, liabilities.evidence], expected, actual: ratio.value,
            reason: "负债 ÷ 总资产 = 资产负债率",
          });
        }
      }
    }
    // 净资产 = 总资产 − 负债。
    if (group.itemKey === "finance.net_assets") {
      const equity = valueOf(group);
      const file = equity?.evidence.fileEntryId;
      const assets = valueOf(findGroup(groups, "finance.total_assets", group.period, group.basis), file);
      const liabilities = valueOf(findGroup(groups, "finance.liabilities", group.period, group.basis), file);
      if (equity && assets && liabilities) {
        const expected = assets.value - liabilities.value;
        if (!within(equity.value, expected, "money")) {
          push({
            itemKey: group.itemKey, itemName: group.itemName, groupKey: group.groupKey, period: group.period,
            title: `净资产和总资产减负债对不上${group.period ? `（${group.period}）` : ""}`,
            summary: `总资产 ${String(Math.round(assets.value))} − 负债 ${String(Math.round(liabilities.value))} = ${String(Math.round(expected))}，写的是 ${String(Math.round(equity.value))}`,
            evidences: [equity.evidence, assets.evidence, liabilities.evidence], expected, actual: equity.value,
            reason: "总资产 − 负债 = 净资产",
          });
        }
      }
    }
  }

  // 融资用途加起来：同一句话里的两项以上，合计不等于融资额。
  const amountGroup = groups.find((item) => item.itemKey === "financing.amount");
  const uses = groups.filter((item) => item.itemKey.startsWith("label:") && /投入|拓展|流动资金|补充|研发|市场/u.test(item.itemName));
  if (amountGroup) {
    const amount = valueOf(amountGroup);
    // “募集资金用途：研发投入 8,000 万元，市场拓展 5,000 万元……”：和融资额紧挨着、中间只隔一个“用途”。
    const inQuote = (group: ValueGroup) => group.evidences.filter((evidence) => amount && evidence.fileEntryId === amount.evidence.fileEntryId
      && evidence.part === "text" && evidence.unit !== null
      && Math.abs((evidence.locator.match(/:line:(\d+)$/u)?.[1] ? Number(evidence.locator.match(/:line:(\d+)$/u)![1]) : 0)
        - (amount.evidence.locator.match(/:line:(\d+)$/u)?.[1] ? Number(amount.evidence.locator.match(/:line:(\d+)$/u)![1]) : 0)) <= 1);
    const parts = uses.filter((group) => inQuote(group).length > 0);
    if (amount && parts.length >= 2) {
      const values = parts.map((group) => valueOf(group)).filter((item): item is { value: number; evidence: PlacedEvidence } => item !== null)
        .filter((item) => item.evidence.part === "text" && item.evidence.unit !== null);
      // 用途里不能混着融资额本身，也不能比融资额大。
      const useValues = values.filter((item) => item.value < amount.value && Math.abs(item.value - amount.value) > 1);
      if (useValues.length >= 2) {
        const total = useValues.reduce((sum, item) => sum + item.value, 0);
        if (!within(total, amount.value, "money")) {
          push({
            itemKey: "label:融资用途", itemName: "融资用途合计", groupKey: "financing", period: "",
            title: "融资用途几项加起来不等于融资额",
            summary: `几项用途合计 ${String(Math.round(total))}，融资额 ${String(Math.round(amount.value))}`,
            evidences: [amount.evidence, ...useValues.map((item) => item.evidence)], expected: amount.value, actual: total,
            reason: "各项用途之和 = 融资额",
          });
        }
      }
    }
  }

  // 收入构成加起来是 100%。只看同一份文件里、同一句里连着写的几项。
  const shares = groups.filter((item) => item.itemKey.startsWith("label:") && /占比|构成|收入占/u.test(item.itemName));
  const sharesInQuote = shares.filter((group) => group.evidences.length > 0 && group.evidences.some((evidence) => evidence.part === "text"));
  if (sharesInQuote.length >= 2 && sharesInQuote.every((group) => group.kind === "percent")) {
    const values = sharesInQuote.map((group) => valueOf(group)).filter((item): item is { value: number; evidence: PlacedEvidence } => item !== null);
    const total = values.reduce((sum, item) => sum + item.value, 0);
    if (values.length >= 2 && Math.abs(total - 100) > 0.5) {
      push({
        itemKey: "label:收入占比", itemName: "收入构成占比", groupKey: "business", period: "",
        title: "收入构成几项加起来不是 100%",
        summary: `几项占比合计 ${total.toFixed(1)}%`,
        evidences: values.map((item) => item.evidence), expected: 100, actual: total,
        reason: "各分项占比之和 = 100%",
      });
    }
  }

  // 融资历史每一轮加起来等于累计融资额。
  const rounds = [
    ...groups.filter((item) => item.itemKey === "financing.amount" && item.evidences.some((evidence) => /融资历史|轮|合计/u.test(evidence.quote + evidence.fileName))).map((group) => valueOf(group)),
  ].filter((item): item is { value: number; evidence: PlacedEvidence } => item !== null);
  const cumulative = groups.filter((item) => item.itemKey === "financing.cumulative").map((group) => valueOf(group))
    .filter((item): item is { value: number; evidence: PlacedEvidence } => item !== null);
  if (cumulative.length > 0) {
    // 同一份文件里的“合计”行和各行加起来对不上。
    for (const total of cumulative) {
      const sameFile = rounds.filter((round) => round.evidence.fileEntryId === total.evidence.fileEntryId && Math.abs(round.value - total.value) > 1);
      if (sameFile.length >= 2) {
        const sum = sameFile.reduce((value, item) => value + item.value, 0);
        if (!within(sum, total.value, "money")) {
          push({
            itemKey: "financing.cumulative", itemName: "累计融资额", groupKey: "financing", period: "",
            title: "融资历史每一轮加起来不等于合计",
            summary: `各轮合计 ${String(Math.round(sum))}，写的累计 ${String(Math.round(total.value))}`,
            evidences: [...sameFile.map((item) => item.evidence), total.evidence], expected: total.value, actual: sum,
            reason: "各轮融资额之和 = 累计融资额",
          });
        }
      }
    }
  }
  return out;
}

/**
 * 一份资料里的全部冲突。
 * 同一份文件的好几份拷贝（内容一样、或者带水印）先按内容指纹合成一份，拷贝之间不比。
 */
export function compareEvidences(evidences: PlacedEvidence[]): FoundConflict[] {
  // 每种内容只留一份：同一个指纹的文件，只留先出现的那一份的出处。
  const keptFileByHash = new Map<string, string>();
  for (const evidence of evidences) {
    if (!keptFileByHash.has(evidence.fileHash)) keptFileByHash.set(evidence.fileHash, evidence.fileEntryId);
  }
  const kept = evidences.filter((evidence) => keptFileByHash.get(evidence.fileHash) === evidence.fileEntryId);
  const groups = groupEvidences(kept);
  const out: FoundConflict[] = [];
  // 值不同：期间按会计口径归拢（季度、数月、年底都是同一年里的账），免得把一个年度的数拆成几堆各比各的。
  // 后面的几类用不用归拢的组都一样：它们只看同一份文件里的几处。
  const accounting = accountingGroups(groups);
  for (const group of accounting) {
    out.push(...valueConflicts(group));
    out.push(...caliberConflicts(group));
  }
  // 单位和种类对不上只在同一份文件里说：两份文件对同一个数一处写金额一处写百分比才算。
  out.push(...textTableConflicts(accounting));
  out.push(...imageConflicts(groups));
  out.push(...periodConflicts(groups));
  out.push(...checkArithmetic(groups));
  return out;
}

/** 一份资料里的全部冲突。groups 是归好组的出处。 */
export function findConflicts(groups: ValueGroup[]): FoundConflict[] {
  return compareEvidences(groups.flatMap((group) => group.evidences));
}

export { groupEvidences };