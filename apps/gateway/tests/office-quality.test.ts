/**
 * office_create 发出前确定性自检（office-quality.ts）。
 *
 * 用例来自 fa-ts-eval 对首份 FA-TS 产物的评估：那份 html 上的 6 个 L3/L4 发现
 * 必须全部被 TS 版检查器抓到（与 Python 版 checks/deterministic.py 对齐）；
 * 同时断言合理写法不触发假阳性。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectOfficeHtml, summarizeFindings } from "../src/modules/documents/capabilities/office-quality.js";

const REAL_TS_HTML = readFileSync(resolve(__dirname, "../../../scripts/fa-ts-eval/fixtures/gaoneng-TS-v1-office_create.html"), "utf8");
const TODAY = new Date("2026-11-23");

const ids = (html: string, today = TODAY) => inspectOfficeHtml(html, { today }).map((f) => f.checkId);

describe("真实 TS 产物 html：抓到评估报告里的全部确定性发现", () => {
  const findings = inspectOfficeHtml(REAL_TS_HTML, { today: TODAY });

  it("持股比例算术错误（DET-03 L4）", () => {
    const f = findings.find((x) => x.checkId === "DET-03");
    expect(f?.severity).toBe(4);
    expect(f?.message).toContain("11.11%");
    expect(f?.message).toContain("10%");
  });

  it("已过期的估值节点与交割日（DET-04 ×2 L4）", () => {
    const f = findings.filter((x) => x.checkId === "DET-04");
    expect(f).toHaveLength(2);
    expect(f.every((x) => x.severity === 4)).toBe(true);
    expect(f.some((x) => x.message.includes("条件句"))).toBe(true);
    expect(f.some((x) => x.message.includes("截止日"))).toBe(true);
  });

  it("说明段暴露谈判策略 + 身份证号明文（DET-05 ×2 L4），且证据里身份证已脱敏", () => {
    const f = findings.filter((x) => x.checkId === "DET-05");
    expect(f).toHaveLength(2);
    expect(f.every((x) => x.severity === 4)).toBe(true);
    const sensitive = f.find((x) => x.message.includes("身份证"));
    expect(sensitive?.evidence.join()).not.toContain("612401199010112175");
    expect(sensitive?.evidence.join()).toContain("612401********");
  });

  it("空占位符（DET-01 L3）", () => {
    const f = findings.find((x) => x.checkId === "DET-01");
    expect(f?.severity).toBe(3);
    expect(f?.message).toContain("5 处");
  });

  it("视同清算事件被引用但未定义（DET-09 L3）", () => {
    const f = findings.find((x) => x.checkId === "DET-09");
    expect(f?.severity).toBe(3);
    expect(f?.message).toContain("视同清算");
  });

  it("与 fa-ts-eval 确定性层对同一 html 的发现数一致（7 条）", () => {
    expect(findings).toHaveLength(7);
  });

  it("只返回 severity ≥ 3 的项，按严重度降序", () => {
    expect(findings.every((f) => f.severity >= 3)).toBe(true);
    for (let i = 1; i < findings.length; i += 1) expect(findings[i - 1]?.severity).toBeGreaterThanOrEqual(findings[i]?.severity ?? 0);
  });

  it("summarizeFindings 给出发出前必须处理的摘要", () => {
    const s = summarizeFindings(findings);
    expect(s.startsWith("发出前必须处理（不可发出）：")).toBe(true);
    expect(s).toContain("[DET-03]");
  });
});

describe("假阳性不触发", () => {
  it("干净的 html → 零发现、摘要为空串", () => {
    const html = "<h2>一、投资方案</h2><p>投资方以增资扩股方式向目标公司投资，投资总额为人民币【2,000】万元，投后估值【20,000】万元，持股比例约为【10.00%】。</p>";
    expect(inspectOfficeHtml(html, { today: TODAY })).toEqual([]);
    expect(summarizeFindings([])).toBe("");
  });

  it("未来的日期不触发时效", () => {
    const html = "<p>各方应于【2027年3月31日】前完成交割。若投资款到账日晚于2027年6月30日，估值调整。</p>";
    expect(ids(html)).not.toContain("DET-04");
  });

  it("历史归档场景由调用方用 today 控制：以 2026-05 为基准时 6/30 节点不触发", () => {
    expect(ids(REAL_TS_HTML, new Date("2026-05-26"))).not.toContain("DET-04");
  });

  it("带内容的占位符不触发空占位符", () => {
    expect(ids("<p>投资总额【2,000】万元。</p>")).not.toContain("DET-01");
  });

  it("中性说明段（无策略词）→ L3 提示而非 L4", () => {
    const f = inspectOfficeHtml("<p>说明：本条款按 2024 年修订《公司法》口径拟定。</p>", { today: TODAY });
    expect(f).toHaveLength(1);
    expect(f[0]?.severity).toBe(3);
  });

  it("表格列数一致、无空行 → 不触发", () => {
    const html = "<table><tr><th>角色</th><th>主体</th></tr><tr><td>甲方</td><td>某公司</td></tr></table>";
    expect(ids(html)).not.toContain("DET-06");
  });

  it("单个 h2 起头、层级连续 → 不触发标题检查", () => {
    expect(ids("<h2>一、总则</h2><p>x</p><h3>1.1 定义</h3><p>y</p>")).not.toContain("DET-07");
  });
});

describe("各检查项的边界", () => {
  it("DET-03 投前估值错误", () => {
    const html = "<p>投资总额为人民币【2,000】万元，投后估值为人民币【18,000】万元，持股比例约为【11.11%】，对应投前估值约【15,000】万元。</p>";
    const f = inspectOfficeHtml(html, { today: TODAY }).find((x) => x.checkId === "DET-03");
    expect(f?.message).toContain("投前估值错误");
    expect(f?.message).toContain("16000");
  });

  it("DET-06 表格列数不一致 L4、全空行 L3", () => {
    const html = "<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td><td>3</td></tr></table><table><tr><th>x</th></tr><tr><td></td></tr></table>";
    const f = inspectOfficeHtml(html, { today: TODAY }).filter((x) => x.checkId === "DET-06");
    expect(f.map((x) => x.severity).sort()).toEqual([3, 4]);
  });

  it("DET-07 多个 h1 L3、跳级 L3", () => {
    const f = inspectOfficeHtml("<h1>A</h1><p>x</p><h1>B</h1><h4>deep</h4>", { today: TODAY }).filter((x) => x.checkId === "DET-07");
    expect(f).toHaveLength(2);
    expect(f[0]?.message).toContain("2 个 h1");
    expect(f[1]?.message).toContain("h1→h4");
  });

  it("DET-09 投资方/投资人混用是 L2，不进返回（只回 ≥3）", () => {
    expect(ids("<p>投资方与投资人应签署。</p>")).not.toContain("DET-09");
  });
});
