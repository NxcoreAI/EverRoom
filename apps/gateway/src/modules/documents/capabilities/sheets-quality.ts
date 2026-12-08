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

function colLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * 通用表内自检行校验（SQ-02）：
 * 若作者在工作表内显式声明了「校验 / Check」公式行，则其数值求值结果必须为 0（容差 ±1）。
 * 零业务硬编码：仅校验工作簿自身声明的校验公式。
 */
function checkExplicitCheckRows(evaluated: WorkbookEvaluationResult): OfficeQualityFinding[] {
  const violations: string[] = [];
  for (const sheet of evaluated.sheets) {
    for (let r = 1; r < sheet.cells.length; r += 1) {
      const row = sheet.cells[r] ?? [];
      const label = typeof row[0]?.value === "string" ? row[0].value.trim() : "";
      if (!label || !/校验|check/i.test(label)) continue;
      for (let c = 1; c < row.length; c += 1) {
        const cell = row[c];
        if (!cell || !cell.isFormula || cell.error) continue;
        if (typeof cell.value === "number" && Number.isFinite(cell.value) && Math.abs(cell.value) > 1) {
          violations.push(
            `${sheet.name}!${colLetters(c)}${r + 1}「${label.slice(0, 24)}」(${cell.formula}) = ${cell.value.toFixed(2)} ≠ 0`,
          );
        }
      }
    }
  }
  if (violations.length === 0) return [];
  return [{
    checkId: "SQ-02",
    severity: 5,
    message: `工作表内显式声明的校验行存在 ${violations.length} 处非零偏差（未配平）`,
    evidence: violations.slice(0, 12),
    remediation: "对照下方精确坐标映射排查：①若多期出现完全相同的常数偏差，检查 05 表全年期末现金(D列)是否直接等于 C 列期末现金、及基期异常科目在预测期是否保持原值；②检查营运资金变动范围是否误含现金/固定资产、及筹资还款是否重复扣息；仅重传出错的同名工作表修正至全部校验行为 0 即可一次性落盘",
  }];
}

export function inspectSheetsQuality(
  _title: string,
  sheets: readonly FormulaSheetInput[],
  evaluated: WorkbookEvaluationResult = evaluateWorkbook(sheets),
): OfficeQualityFinding[] {
  return [...checkFormulaErrors(evaluated), ...checkExplicitCheckRows(evaluated)];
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
