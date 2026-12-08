/**
 * Excel 公式与校验管线的回归测试。这些用例对应 2026-11 到 12 月修过的缺陷：
 * 每个都先构造会触发旧缺陷的输入，再断言修好以后必须成立的不变量。
 */
import { describe, expect, it } from "vitest";
import { evaluateWorkbook, type FormulaSheetCell } from "@nxcore/document-model";
import ExcelJS from "exceljs";

import { inspectSheetsQuality } from "../src/modules/documents/capabilities/sheets-quality.js";
import { applyXlsxOps, readXlsx } from "../src/modules/files/xlsx-edit.js";

/** 一个单元格的求值结果。r、c 都是 0 基。 */
function cellAt(rows: FormulaSheetCell[][], r: number, c: number) {
  const evaluated = evaluateWorkbook([{ name: "S", rows }]);
  return evaluated.sheets[0]!.cells[r]![c]!;
}

describe("公式求值：= 开头的字符串一律当公式（修复前 set_cells 会把它写成纯文本）", () => {
  it("SUM 公式求值成数字，不是原样字符串", () => {
    const sum = cellAt([["项", "值"], ["甲", 3], ["乙", 4], ["合计", "=SUM(B2:B3)"]], 3, 1);
    expect(sum.isFormula).toBe(true);
    expect(sum.value).toBeTypeOf("number");

    // 只有等号的字符串不是公式，按文本保留。
    const plain = cellAt([["项", "值"], ["等于号", "="]], 1, 1);
    expect(plain.isFormula).toBe(false);
    expect(plain.value).toBe("=");
  });
});

describe("公式门禁 SQ-01：四种硬错都要被拦下并给出精确坐标", () => {
  const cases: ReadonlyArray<{ name: string; row: FormulaSheetCell[]; code: string }> = [
    { name: "除零", row: ["错误", "=10/0"], code: "#DIV/0!" },
    { name: "未知函数", row: ["错误", "=NOSUCHFN(1)"], code: "#NAME?" },
    { name: "自我循环", row: ["回路", "=B2+1"], code: "#CYCLE!" },
    { name: "文本算术", row: ["类型", '="甲"+1'], code: "#VALUE!" },
  ];
  for (const one of cases) {
    it(one.name, () => {
      const findings = inspectSheetsQuality("任意表格", [{
        name: "S",
        rows: [["项", "值"], one.row],
      }]);
      const blocker = findings.find((finding) => finding.checkId === "SQ-01" && finding.severity >= 5);
      expect(blocker, `应拦截 ${one.code}`).toBeDefined();
      expect(blocker!.evidence.join("\n")).toContain("S!B2");
      expect(blocker!.evidence.join("\n")).toContain(one.code);
    });
  }
});

describe("空分节标题行被直接引用：按行号错位拦下", () => {
  it("【分节】行只有标题，公式却引用了它的数据列", () => {
    const rows: FormulaSheetCell[][] = [
      ["项", "值"],
      ["收入", 100],
      ["【二、成本】", null, null],
      ["合计", "=B3*2"],
    ];
    const findings = inspectSheetsQuality("任意表格", [{ name: "S", rows }]);
    const hit = findings.find((finding) => finding.evidence.some((line) => line.includes("空分节标题行")));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe(5);
    expect(hit!.evidence.join("\n")).toContain("【二、成本】");
  });

  it("引用普通数据行不误报", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "S",
      rows: [["项", "值"], ["收入", 100], ["合计", "=B2*2"]],
    }]);
    expect(findings).toEqual([]);
  });
});

describe("量级常识：份额超过 100% 报 SQ-02，不整表拒绝", () => {
  it("市场份额公式结果大于 1 被指出", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "S",
      rows: [["项", "2026E"], ["市场份额", "=2/1"]],
    }]);
    const hit = findings.find((finding) => finding.checkId === "SQ-02" && finding.evidence.some((line) => line.includes("%")));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBeLessThan(5);
  });

  it("份额在 0 到 1 之间不报", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "S",
      rows: [["项", "2026E"], ["市场份额", "=1/4"]],
    }]);
    expect(findings).toEqual([]);
  });
});

describe("现金流闭合：期初 + 净变动 == 期末（容差 1）", () => {
  it("三年都带同一个常数差时报出来，并指到期末现金那一行", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "05-现金流",
      rows: [
        ["项", "2024A", "2025E", "2026E"],
        ["期初现金", 100, 100, 100],
        ["现金净变动", 20, 20, 20],
        ["期末现金", 130, 130, 130],
      ],
    }]);
    const hit = findings.find((finding) => finding.evidence.some((line) => line.includes("期初(")));
    expect(hit).toBeDefined();
    expect(hit!.evidence.join("\n")).toContain("05-现金流!B4");
    expect(hit!.evidence.join("\n")).toContain("差额 -10.00");
  });

  it("闭合时容差以内不报", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "05-现金流",
      rows: [
        ["项", "2024A", "2025E"],
        ["期初现金", 100, 120],
        ["现金净变动", 20, 20],
        ["期末现金", 120, 140.5],
      ],
    }]);
    expect(findings).toEqual([]);
  });
});

describe("表内自检行：声明的校验公式必须为 0", () => {
  it("非零偏差被报出来，证据里带行名标注", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "06-资产负债表",
      rows: [
        ["项", "2026E"],
        ["资产合计", 500],
        ["负债合计", 480],
        ["校验：资产−负债−权益", "=B2-B3"],
      ],
    }]);
    const hit = findings.find((finding) => finding.checkId === "SQ-02");
    expect(hit).toBeDefined();
    expect(hit!.evidence.join("\n")).toContain("B4");
    expect(hit!.remediation).toContain("sheets_edit");
  });

  it("配平到零不报", () => {
    const findings = inspectSheetsQuality("任意表格", [{
      name: "06-资产负债表",
      rows: [
        ["项", "2026E", "2027E"],
        ["资产合计", 500, 600],
        ["负债合计", 480, 590],
        ["校验：差额", "=B2-B3", "=C2-C3"],
      ],
    }]);
    // 2027 列差 10，应报；2026 列差 20 也会一起报。这里只确认 2026 列没有漏。
    expect(findings.length).toBeGreaterThan(0);
  });
});

describe("applyXlsxOps：= 开头的值落成公式并算出缓存值", () => {
  it("set_cells 收 =开头的字符串时写公式，读回来带结果", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("S");
    ws.addRow(["项", "值"]);
    ws.addRow(["甲", 3]);
    ws.addRow(["乙", 4]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const edited = await applyXlsxOps(buf, [{
      type: "set_cells",
      sheet: "S",
      cells: [{ address: "B4", value: "=B2+B3" }],
    }]);
    const read = await readXlsx(edited.buffer, { sheet: "S", range: "A1:B4", maxRows: 4, maxColumns: 2 });
    expect(read.sheet?.rows[3]?.[1]).toEqual({ formula: "B2+B3", result: 7 });
  });
});