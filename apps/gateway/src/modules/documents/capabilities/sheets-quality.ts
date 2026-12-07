import {
  evaluateWorkbook,
  type FormulaSheetInput,
  type WorkbookEvaluationResult,
} from "@nxcore/document-model";

import type { OfficeQualityFinding } from "./office-quality.js";

/**
 * Excel 表格生成前通用公式求值门禁：
 *
 * 仅拦截与具体业务领域无关的确定性公式硬错（`SQ-01`：`#REF!` / `#NAME?` / `#DIV/0!` / `#VALUE!` / `#CYCLE!` / `#SYNTAX!`）；
 * 财务建模方法论、三表配平与口径纪律由 `agents/main/skills/financial-modeling/SKILL.md` 提示词驱动。
 */
function checkFormulaErrors(evaluated: WorkbookEvaluationResult): OfficeQualityFinding[] {
  if (evaluated.errors.length === 0) return [];
  const uniqueCodes = [...new Set(evaluated.errors.map((e) => e.code))];
  const evidence = evaluated.errors
    .slice(0, 12)
    .map((err) => `${err.sheetName}!${err.address} (${err.formula}) → ${err.code}：${err.message}`);
  return [{
    checkId: "SQ-01",
    severity: 5,
    message: `共 ${evaluated.errors.length} 个单元格公式求值报错（${uniqueCodes.join(" / ")}）`,
    evidence,
    remediation: "核对公式中的工作表名、单元格行列坐标、括号配对、文本与数值列混淆及除零保护（IF(分母=0,0,分子/分母)），消除循环引用后重调 sheets_create",
  }];
}

export function inspectSheetsQuality(
  _title: string,
  sheets: readonly FormulaSheetInput[],
  evaluated: WorkbookEvaluationResult = evaluateWorkbook(sheets),
): OfficeQualityFinding[] {
  return checkFormulaErrors(evaluated);
}

export function formatSheetsQualityBlockers(findings: readonly OfficeQualityFinding[]): string {
  return findings
    .filter((f) => f.severity >= 5)
    .map((f) => {
      const detail = f.evidence.length > 0 ? `\n  - ${f.evidence.join("\n  - ")}` : "";
      return `[${f.checkId}] ${f.message}${detail}\n  修复建议：${f.remediation}`;
    })
    .join("\n");
}
