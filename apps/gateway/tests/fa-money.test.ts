import { describe, expect, it } from "vitest";
import { storedInYuan, validateMoneyValue, wanToYuan, yuanInStorage, yuanToWan } from "../src/modules/fa-data/money.js";

describe("FA 金额单位：旧库的记法和接口上的记法", () => {
  it("预计融资旧库按万元记：库里 1000 读出来是 1000 万元（1000 万个元），写回去还是 1000", () => {
    expect(storedInYuan("deals", "estimated_funding_min", 1000)).toBe(10_000_000);
    expect(yuanInStorage("deals", "estimated_funding_min", 10_000_000)).toBe(1000);
    expect(wanToYuan(500)).toBe(5_000_000);
    expect(yuanToWan(5_000_000)).toBe(500);
  });

  it("立项评估和交割旧库按元记：读出来原样，写回去原样", () => {
    expect(storedInYuan("deal_call_reports", "expected_funding_amount", 10_000_000)).toBe(10_000_000);
    expect(yuanInStorage("deal_call_reports", "expected_funding_amount", 10_000_000)).toBe(10_000_000);
    expect(storedInYuan("deal_closings", "investment_amount", 5_000_000)).toBe(5_000_000);
    expect(yuanInStorage("deal_closings", "investment_amount", 5_000_000)).toBe(5_000_000);
  });

  it("没登记的列、空值、文本都不动", () => {
    expect(storedInYuan("deals", "short_name", 1000)).toBe(1000);
    expect(storedInYuan("deals", "estimated_funding_min", null)).toBeNull();
    expect(yuanInStorage("deals", "estimated_funding_min", null)).toBeNull();
    expect(yuanInStorage("deals", "estimated_funding_min", "1000")).toBe("1000");
    // 自由文字的金额列（投资事件轮次）不在登记表里，原样传。
    expect(yuanInStorage("investment_event_rounds", "funding_amount", "550万人民币")).toBe("550万人民币");
  });

  it("写入只拦明显的错误：负数、不是数字、万元列填成元或更细的数；数值大不大不判断", () => {
    expect(validateMoneyValue("deal_closings", "investment_amount", -1)).toBe("金额不能是负数");
    expect(validateMoneyValue("deal_closings", "investment_amount", "abc")).toBe("金额要是数字");
    // 万元列收到 0.1 或 1 元：一定是把元当成了万元，或者按元填了
    expect(validateMoneyValue("deals", "estimated_funding_min", 0.1)).toBe("这一列按万元记，只能填整万元（例如 500 万、1200 万）");
    expect(validateMoneyValue("deals", "estimated_funding_min", 1)).toBe("这一列按万元记，只能填整万元（例如 500 万、1200 万）");
    // 按元填：500 万和 1.2 亿都过
    expect(validateMoneyValue("deals", "estimated_funding_min", 5_000_000)).toBeNull();
    expect(validateMoneyValue("deals", "estimated_funding_max", 120_000_000)).toBeNull();
    expect(validateMoneyValue("deal_call_reports", "expected_funding_amount", 1)).toBeNull();
    expect(validateMoneyValue("deals", "short_name", -1)).toBeNull();
  });

  it("交割的两列不许为空", () => {
    expect(validateMoneyValue("deal_closings", "investment_amount", null)).toBe("金额不能为空");
    expect(validateMoneyValue("deal_call_reports", "expected_funding_amount", null)).toBeNull();
  });
});