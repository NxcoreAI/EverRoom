import type { FaColumnKind } from "./resources.js";

/**
 * 金额的单位口径。只有一个术语：
 * - 接口上的数（界面、助手、同步、导入都看到这一层）；
 * - 存着的数（本地库里的列，照搬旧线上库的记法）。
 * 两者在网关的读写出入口换算一次，别处一律按接口上的数处理。
 */
export type FaStoredUnit = "yuan" | "wan";

export interface FaMoneyField {
  readonly resource: string;
  readonly column: string;
  readonly unit: FaStoredUnit;
  readonly kind: FaColumnKind;
  readonly nullable: boolean;
}

/**
 * 金额字段的单位登记。旧线上库（hkcap）里不同表单的单位不一样，逐个字段照它的填写框或标签定：
 * - 项目档案的预计融资：填写框写“金额(万)”，按万元记；
 * - 立项评估的预期融资、预期估值：标签写“（元）”，按元记；
 * - 交割明细的投资额、可收费投资额：标签写“（元）”，按元记。
 * 投资事件的金额是自由文字（“550万人民币”），不是数，不在这里。
 * 数值本身可疑的（例如某项目超出现实量级的融资额）不在这里改，那是录入的问题，留给用户自己改。
 */
export const FA_MONEY_FIELDS: readonly FaMoneyField[] = [
  { resource: "deals", column: "estimated_funding_min", unit: "wan", kind: "integer", nullable: true },
  { resource: "deals", column: "estimated_funding_max", unit: "wan", kind: "integer", nullable: true },
  { resource: "deal_call_reports", column: "expected_funding_amount", unit: "yuan", kind: "number", nullable: true },
  { resource: "deal_call_reports", column: "expected_valuation_amount", unit: "yuan", kind: "number", nullable: true },
  { resource: "deal_closings", column: "investment_amount", unit: "yuan", kind: "integer", nullable: false },
  { resource: "deal_closings", column: "chargeable_amount", unit: "yuan", kind: "integer", nullable: false },
];

const BY_RESOURCE: ReadonlyMap<string, ReadonlyMap<string, FaMoneyField>> = (() => {
  const out = new Map<string, Map<string, FaMoneyField>>();
  for (const field of FA_MONEY_FIELDS) {
    const columns = out.get(field.resource) ?? new Map<string, FaMoneyField>();
    columns.set(field.column, field);
    out.set(field.resource, columns);
  }
  return out;
})();

export function moneyFieldOf(resource: string, column: string): FaMoneyField | undefined {
  return BY_RESOURCE.get(resource)?.get(column);
}

/** 万 → 元。 */
export function wanToYuan(value: number): number {
  return value * 10_000;
}

/** 元 → 万。 */
export function yuanToWan(value: number): number {
  return value / 10_000;
}

/** 按登记表把存着的数换成接口上的数；非数一律不动。 */
export function storedInYuan(resource: string, column: string, value: number | null | undefined): number | null | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  const field = moneyFieldOf(resource, column);
  return field?.unit === "wan" ? wanToYuan(value) : value;
}

/**
 * 接口上的数换成存着的数：万元列除以一万，其余原样。只收登记过的列和真正的数，
 * 文本、空值、没登记的列原样返回。所有写库的路径都从 `dbValuesOf` 经过这里（新增、修改、云同步推送、导入）。
 */
export function yuanInStorage(resource: string, column: string, value: unknown): unknown {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  const field = moneyFieldOf(resource, column);
  return field?.unit === "wan" ? yuanToWan(value) : value;
}

/**
 * 金额列写入时的检查，返回错误说明；没有问题返回 null。对象是接口上的数。
 * 只拦三种明显的错误：负数、万元列不是一万的整数倍、非数。
 * 数值大不大、合不合理不在这里判断——那是录入的事，程序不猜。
 */
export function validateMoneyValue(resource: string, column: string, value: unknown): string | null {
  const field = moneyFieldOf(resource, column);
  if (!field) return null;
  if (value === null || value === undefined) return field.nullable ? null : "金额不能为空";
  if (typeof value !== "number" || !Number.isFinite(value)) return "金额要是数字";
  if (value < 0) return "金额不能是负数";
  if (field.unit === "wan" && !Number.isInteger(value / 10_000)) return "这一列按万元记，只能填整万元（例如 500 万、1200 万）";
  return null;
}