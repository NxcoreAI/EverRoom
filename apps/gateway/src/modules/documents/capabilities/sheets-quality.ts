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
    .map((err) => {
      const sheet = evaluated.sheets[err.sheetIndex];
      const rowLabel = typeof sheet?.cells[err.row]?.[0]?.value === "string"
        ? `「${sheet.cells[err.row]![0]!.value as string}」`
        : "";
      const selfRefHint = err.code === "#CYCLE!" && err.formula.toUpperCase().includes(err.address.toUpperCase())
        ? `（公式直接包含了自身单元格 ${err.address}，请缩小区域或改引上一行！）`
        : "";
      return `${err.sheetName}!${err.address}${rowLabel} (${err.formula}) → ${err.code}：${err.message}${selfRefHint}`;
    });
  return [{
    checkId: "SQ-01",
    severity: 5,
    message: `共 ${evaluated.errors.length} 个单元格公式求值报错（${uniqueCodes.join(" / ")}）`,
    evidence,
    remediation: "对照下方精确行号映射修正报错单元格（若是 SUM 包含自身行如 B10 写了 SUM(B4:B10)，立刻改为 SUM(B3:B9)；若是跨表引用漏写表名如 '06-资产负债表预测'!，补全表名前缀），仅重传出错的同名工作表即可",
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

/** 为校验公式中的单元格引用附加对应 A 列行名，让错行（如 C23 实为所有者权益合计而非总计）一目了然。 */
function annotateFormulaWithRowLabels(
  formula: string,
  defaultSheetName: string,
  evaluated: WorkbookEvaluationResult,
): string {
  const sheetByName = new Map(evaluated.sheets.map((s) => [s.name, s]));
  return formula.replace(
    /(?:'([^']+)'!|([A-Za-z0-9_\u4e00-\u9fff-]+)!)?(\$?[A-Z]{1,3})(\$?\d+)(?!\s*\()/g,
    (match, quotedSheet: string | undefined, bareSheet: string | undefined, _col: string, rowStr: string) => {
      const targetName = quotedSheet || bareSheet || defaultSheetName;
      const targetSheet = sheetByName.get(targetName);
      const rowIdx = Number.parseInt(rowStr.replace("$", ""), 10) - 1;
      if (!targetSheet || !Number.isFinite(rowIdx) || rowIdx < 0 || rowIdx >= targetSheet.cells.length) {
        return match;
      }
      const rawLabel = targetSheet.cells[rowIdx]?.[0]?.value;
      const label = typeof rawLabel === "string" ? rawLabel.trim().slice(0, 14) : "";
      return label ? `${match}[${label}]` : match;
    },
  );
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
          const annotated = annotateFormulaWithRowLabels(cell.formula ?? "", sheet.name, evaluated);
          violations.push(
            `${sheet.name}!${colLetters(c)}${r + 1}「${label.slice(0, 24)}」(${annotated}) = ${cell.value.toFixed(2)} ≠ 0`,
          );
        }
      }
    }
  }
  if (violations.length === 0) return [];
  return [{
    checkId: "SQ-02",
    severity: 3,
    message: `工作表内显式声明的校验行存在 ${violations.length} 处非零偏差（未配平）`,
    evidence: violations.slice(0, 12),
    remediation: "请直接用 sheets_edit（set_cells）按精确单元格地址修正出错公式（严禁重调 sheets_create 重建！）：先看方括号 [行名] 是否指错行；再查 ①2026E(C列)未分配利润/固定资产/借款只能加减 Q4 列流量；②基期异常科目预测期需保持原值(=上期)；③05 表全年期末现金(D列)直接等于 C 列期末现金、营运资金范围不含现金/固定资产/借款",
  }];
}

/**
 * 通用空分节标题行误引用检测（纳入 SQ-01）：
 * 若某行仅 A 列有分节标题文本（如「【二、成本与毛利】」）、B 列起全为空，
 * 但有公式直接引用了该行数据列（如 E3*E11），几乎必然是插入分节行导致的错行 -1 bug。
 */
function checkSectionHeaderRefs(evaluated: WorkbookEvaluationResult): OfficeQualityFinding[] {
  const sheetByName = new Map(evaluated.sheets.map((s) => [s.name, s]));
  const isEmptySectionRow = (sheetName: string, rowIdx: number): string | null => {
    const sheet = sheetByName.get(sheetName);
    if (!sheet || rowIdx < 1 || rowIdx >= sheet.cells.length) return null;
    const row = sheet.cells[rowIdx] ?? [];
    const label = typeof row[0]?.value === "string" ? row[0].value.trim() : "";
    if (!label || !/^【.+】$/.test(label)) return null;
    for (let c = 1; c < row.length; c += 1) {
      const v = row[c]?.value;
      if (v !== null && v !== undefined && v !== "") return null;
    }
    return label;
  };

  const hits: string[] = [];
  const refRe = /(?:'([^']+)'!|([A-Za-z0-9_\u4e00-\u9fff-]+)!)?\$?([A-Z]{1,3})\$?(\d+)(?!\s*\()/g;
  for (const sheet of evaluated.sheets) {
    for (let r = 1; r < sheet.cells.length; r += 1) {
      const row = sheet.cells[r] ?? [];
      const rowLabel = typeof row[0]?.value === "string" ? row[0].value.trim() : "";
      for (let c = 1; c < row.length; c += 1) {
        const cell = row[c];
        if (!cell || !cell.isFormula || cell.error || !cell.formula) continue;
        // 跳过 SUM/MIN/MAX 区域端点，仅抓直接单格运算引用
        const withoutRanges = cell.formula.replace(/\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+/g, "");
        refRe.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = refRe.exec(withoutRanges)) !== null) {
          const targetSheet = m[1] || m[2] || sheet.name;
          const targetRow = Number.parseInt(m[4]!, 10) - 1;
          const headerLabel = isEmptySectionRow(targetSheet, targetRow);
          if (headerLabel) {
            hits.push(
              `${sheet.name}!${colLetters(c)}${r + 1}${rowLabel ? `「${rowLabel.slice(0, 18)}」` : ""} (${cell.raw}) 错误引用了空分节标题行 ${targetSheet}!${m[3]}${m[4]}「${headerLabel}」（行号错位 -1！）`,
            );
            break;
          }
        }
      }
    }
  }
  if (hits.length === 0) return [];
  return [{
    checkId: "SQ-01",
    severity: 5,
    message: `共 ${hits.length} 个公式错误引用了空分节标题行（行号错位）`,
    evidence: hits.slice(0, 12),
    remediation: "这些公式引用了【...】空分节标题行导致结果变 0 或错乱！请对照下方精确 1 基行号映射将行号顺移修正（或直接删除空分节标题行），仅重传出错的同名工作表即可",
  }];
}

/** 通用量级常识检测：市占率/市场份额公式结果若 > 1（即 >100%），必然是「万/亿」单位换算少乘或多除 10,000。 */
function checkUnitScaleSanity(evaluated: WorkbookEvaluationResult): OfficeQualityFinding[] {
  const hits: string[] = [];
  for (const sheet of evaluated.sheets) {
    for (let r = 1; r < sheet.cells.length; r += 1) {
      const row = sheet.cells[r] ?? [];
      const label = typeof row[0]?.value === "string" ? row[0].value.trim() : "";
      if (!label || !/市场份额|市占率/i.test(label)) continue;
      for (let c = 1; c < row.length; c += 1) {
        const cell = row[c];
        if (!cell || !cell.isFormula || cell.error) continue;
        if (typeof cell.value === "number" && Number.isFinite(cell.value) && cell.value > 1) {
          hits.push(
            `${sheet.name}!${colLetters(c)}${r + 1}「${label.slice(0, 20)}」(${cell.raw}) = ${(cell.value * 100).toFixed(2)}% > 100%（单位换算错误，如万台×元应除以 10000 得亿元而非 100000000！）`,
          );
        }
      }
    }
  }
  if (hits.length === 0) return [];
  return [{
    checkId: "SQ-02",
    severity: 3,
    message: `存在 ${hits.length} 处明显量级/单位换算错误（份额 > 100%）`,
    evidence: hits,
    remediation: "请直接用 sheets_edit（set_cells）修正上级市场规模公式的「万/亿」换算系数（万台 × 元 / 10000 = 亿元，严禁重调 sheets_create 重建）",
  }];
}

/** 通用现金流期初期末闭合检测：任意表若同时含「期初现金」「现金净变动」「期末现金」三行，则每列必须满足 期初 + 净变动 == 期末。 */
function checkCashFlowIdentity(evaluated: WorkbookEvaluationResult): OfficeQualityFinding[] {
  const hits: string[] = [];
  for (const sheet of evaluated.sheets) {
    let openRow = -1;
    let chgRow = -1;
    let endRow = -1;
    for (let r = 1; r < sheet.cells.length; r += 1) {
      const label = typeof sheet.cells[r]?.[0]?.value === "string" ? String(sheet.cells[r]![0]!.value).trim() : "";
      if (!label) continue;
      if (openRow < 0 && /^期初现金/.test(label)) openRow = r;
      else if (chgRow < 0 && /^现金净变动/.test(label)) chgRow = r;
      else if (endRow < 0 && /^期末现金/.test(label)) endRow = r;
    }
    if (openRow < 0 || chgRow < 0 || endRow < 0) continue;
    const maxCols = Math.max(
      sheet.cells[openRow]?.length ?? 0,
      sheet.cells[chgRow]?.length ?? 0,
      sheet.cells[endRow]?.length ?? 0,
    );
    for (let c = 1; c < maxCols; c += 1) {
      const vOpen = sheet.cells[openRow]?.[c]?.value;
      const vChg = sheet.cells[chgRow]?.[c]?.value;
      const vEnd = sheet.cells[endRow]?.[c]?.value;
      if (typeof vOpen !== "number" || typeof vChg !== "number" || typeof vEnd !== "number") continue;
      const diff = (vOpen + vChg) - vEnd;
      if (Math.abs(diff) > 1) {
        hits.push(
          `${sheet.name}!${colLetters(c)}${endRow + 1}：期初(${vOpen.toFixed(2)}) + 净变动(${vChg.toFixed(2)}) = ${(vOpen + vChg).toFixed(2)} ≠ 期末(${vEnd.toFixed(2)})，差额 ${diff.toFixed(2)}`,
        );
      }
    }
  }
  if (hits.length === 0) return [];
  return [{
    checkId: "SQ-02",
    severity: 3,
    message: `现金流表存在 ${hits.length} 列「期初现金 + 现金净变动 ≠ 期末现金」断裂`,
    evidence: hits.slice(0, 8),
    remediation: "请直接用 sheets_edit 补齐该列遗漏的流量行（如全年列所有流量行均应写 =B+C），使 期初 + 净变动 == 期末",
  }];
}

export function inspectSheetsQuality(
  _title: string,
  sheets: readonly FormulaSheetInput[],
  evaluated: WorkbookEvaluationResult = evaluateWorkbook(sheets),
): OfficeQualityFinding[] {
  return [
    ...checkFormulaErrors(evaluated),
    ...checkSectionHeaderRefs(evaluated),
    ...checkUnitScaleSanity(evaluated),
    ...checkCashFlowIdentity(evaluated),
    ...checkExplicitCheckRows(evaluated),
  ];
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
