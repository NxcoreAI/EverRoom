/**
 * 把一处一处的出处按“数据项、期间、实际还是预测”归到一起，同一个数在几份文件里出现时合成一组。
 * 冲突按组看。
 */
import { faGroupName, type FaItemGroup } from "./catalog.js";
import type { EvidenceKind, ExtractedEvidence } from "./extract.js";

export interface PlacedEvidence extends ExtractedEvidence {
  /** 出处表里的编号。 */
  evidenceId: string;
  fileEntryId: string;
  fileVersionId: string;
  /** 文件名，显示用。 */
  fileName: string;
  /** 文件内容的指纹。同一份文件传了两遍时指纹相同。 */
  fileHash: string;
}

export interface ValueVariant {
  /** 比较用的值和文字。数值是换算后的；文本是原文。 */
  key: string;
  /** 这一处是实际、预测还是目标。 */
  basis: string;
  value: number | null;
  text: string | null;
  unit: string | null;
  currency: string | null;
  approx: boolean;
  evidences: PlacedEvidence[];
}

export interface ValueGroup {
  itemKey: string;
  itemName: string;
  groupKey: FaItemGroup;
  groupName: string;
  kind: EvidenceKind;
  period: string;
  basis: string;
  /** 不同值的几处。同一个值在几份文件里出现算一处。 */
  variants: ValueVariant[];
  evidences: PlacedEvidence[];
}

/** 数值按有效的位数比：金额到元，百分比到 0.1，数量到个。 */
export function valueKeyOf(kind: EvidenceKind, value: number | null, _unit: string | null): string {
  if (value === null) return "";
  if (kind === "percent") return value.toFixed(3);
  if (kind === "money") return String(Math.round(value));
  if (kind === "count") return String(Math.round(value * 1000) / 1000);
  return String(value);
}

function textKeyOf(text: string): string {
  return text.replace(/[（(][^）)]*[）)]/gu, "").replace(/[\s·、，,；;：:]/gu, "").toLowerCase();
}

/** 期间归到月：“2024-12-31”“2024-12”都算 2024-12 的时点；别的照原样。 */
export function periodKeyOf(period: string, kind?: EvidenceKind): string {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(period)) return period.slice(0, 7);
  // 资产负债表类的数写“年初到某月”是月度报表的口径，和“某月末”是一回事（收入、利润不这样算）。
  if (kind === "money" && /^\d{4}-01~(\d{2})$/u.test(period)) return `${period.slice(0, 4)}-${period.slice(8, 10)}`;
  return period;
}

/** 讲公司本身、不按期间算的数（员工、注册资本、成立时间、专利、地址这类）。 */
export const INSTANT_ITEMS = new Set([
  "company.employees", "company.registered_capital", "company.legal_rep", "company.patents", "company.founded",
  "company.stores", "team.founders", "team.equity", "financing.round", "financing.investors", "financing.date",
]);

/** 比对的“期间键”。讲公司本身的数（员工、注册资本等）不分期间，一律是空串。 */
export function groupingKey(itemKey: string, period: string, kind?: EvidenceKind): string {
  return INSTANT_ITEMS.has(itemKey) ? "" : periodKeyOf(period, kind) || "?";
}

export function groupEvidences(evidences: PlacedEvidence[]): ValueGroup[] {
  const groups = new Map<string, ValueGroup>();
  for (const evidence of evidences) {
    const periodKey = groupingKey(evidence.itemKey, evidence.period, evidence.kind);
    // 口径期间（实际、预测、目标）不单独分组：同一项同一期，一处写实际一处没写，还是要比。
    const groupKey = `${evidence.itemKey}\u0001${periodKey}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        itemKey: evidence.itemKey,
        itemName: evidence.itemName,
        groupKey: evidence.groupKey,
        groupName: faGroupName(evidence.groupKey),
        kind: evidence.kind,
        period: periodKey,
        basis: evidence.basis,
        variants: [],
        evidences: [],
      };
      groups.set(groupKey, group);
    }
    group.evidences.push(evidence);
    const variantKey = evidence.text !== null ? `t:${textKeyOf(evidence.text)}` : `n:${valueKeyOf(evidence.kind, evidence.value, evidence.unit)}`;
    let variant = group.variants.find((item) => item.key === variantKey);
    if (!variant) {
      variant = {
        key: variantKey, basis: evidence.basis, value: evidence.value, text: evidence.text, unit: evidence.unit,
        currency: evidence.currency, approx: evidence.approx, evidences: [],
      };
      group.variants.push(variant);
    }
    // 同一个值，一处是精确数一处是约数：按精确数算。
    variant.approx = variant.approx && evidence.approx;
    variant.evidences.push(evidence);
  }
  return [...groups.values()];
}