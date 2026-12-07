import JSZip from 'jszip'
import {
  evaluateWorkbook,
  formatCellAddress,
  sanitizeWorkbookSheetNames,
  type EvaluatedSheetCell,
  type EvaluatedWorksheet,
} from '@nxcore/document-model'

/**
 * Agent 生成 Excel：网关 LLM 输出 sheets→rows 的 JSON（支持 `=SUM(...)` 等标准 Excel 公式），
 * 主进程用确定性公式引擎预求值后，由 jszip 拼出标准 OOXML .xlsx（`<f>` 公式与 `<v>` 缓存值双写，
 * 文本采用 inline string）。GenOffice sheets 预览经 calamine 直读 `<v>` 缓存值，Excel /
 * LibreOffice / WPS 打开可动态重算公式并呈现千分位/百分比数字格式。
 */

const MAX_SHEETS = 20
const MAX_ROWS = 5000
const MAX_COLS = 50
const MAX_CELL_TEXT = 3000
/** Excel 列宽以「默认字号字符数」计；CJK 全角按 2 计。 */
const MAX_COL_WIDTH = 60
const MIN_COL_WIDTH = 8

export type AgentSheetCell = string | number | boolean | null

export interface AgentSheetInput {
  name: string | null
  rows: AgentSheetCell[][]
}

const PERCENT_LABEL_RE = /(?:毛利率|净利率|利润率|费用率|费率|税率|增长率|增速|占比|份额|渗透率|转化率|留存率|良率|折现率|回报率|IRR|比例)(?:$|[\s（(])/i
const CURRENCY_LABEL_RE = /(?:[（(](?:人民币)?(?:万?元|USD|美元)[)）]|营业收入|营业成本|毛利(?!率)|费用(?!率)|利润(?!率)|税金|现金|货币资金|融资|开支|折旧|摊销|资产|负债|权益|实收资本|资本公积|未分配利润|账款|薪酬|借款|投资|缺口|流出|流入|净变动|营运资金|金额)/
const TOTAL_ROW_LABEL_RE = /(?:合计|总计|小计|^毛利[（(]?|^营业利润[（(]?|^利润总额[（(]?|^净利润[（(]?|^经营活动现金流净额|^现金净变动|^期末现金)/
const SECTION_BANNER_RE = /^【[^】]+】$/

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    // XML 1.0 非法控制字符直接丢弃（LLM 偶发输出）。
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1F]/g, (c) => (c === '\t' || c === '\n' || c === '\r' ? c : ''))
}

function textDisplayWidth(text: string): number {
  let width = 0
  for (const ch of text) width += ch.charCodeAt(0) > 0x2e7f ? 2 : 1
  return width
}

function evaluatedDisplayWidth(cell: EvaluatedSheetCell | undefined, styleIndex: number): number {
  if (!cell) return 0
  const val = cell.value
  if (val == null || val === '') return 0
  if (typeof val === 'number') {
    if (styleIndex === 4) return `${(val * 100).toFixed(2)}%`.length
    if (styleIndex === 2 || styleIndex === 6) return Math.round(val).toLocaleString('en-US').length + 2
    if (styleIndex === 3 || styleIndex === 7) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).length + 2
    return String(val).length
  }
  if (typeof val === 'boolean') return val ? 4 : 5
  return textDisplayWidth(val)
}

function inferCellStyle(
  worksheet: EvaluatedWorksheet,
  rowIndex: number,
  colIndex: number,
  cell: EvaluatedSheetCell,
): number {
  if (rowIndex === 0) return 1
  const rowCells = worksheet.cells[rowIndex] ?? []
  const firstText = typeof rowCells[0]?.value === 'string' ? rowCells[0].value.trim() : ''
  const colHeader = typeof worksheet.cells[0]?.[colIndex]?.value === 'string'
    ? String(worksheet.cells[0][colIndex]!.value).trim()
    : ''

  // 分组横幅行（如 ["【收入侧】", null, ...]）
  if (
    SECTION_BANNER_RE.test(firstText)
    && rowCells.slice(1).every((item) => !item.isFormula && (item.value === null || item.value === ''))
  ) {
    return 5
  }

  const isTotalRow = TOTAL_ROW_LABEL_RE.test(firstText)
  if (colIndex === 0 && isTotalRow && typeof cell.value === 'string') {
    return 8
  }

  if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
    const labelTarget = `${firstText} ${colHeader}`
    if (PERCENT_LABEL_RE.test(labelTarget) && Math.abs(cell.value) <= 25) {
      return 4
    }
    if (CURRENCY_LABEL_RE.test(firstText) || /^(?:金额[（(]?元[)）]?|数值[（(]?元[)）]?)$/.test(colHeader)) {
      const isInt = Number.isInteger(cell.value)
      if (isTotalRow) return isInt ? 6 : 7
      return isInt ? 2 : 3
    }
  }
  return 0
}

function sheetXml(worksheet: EvaluatedWorksheet): string {
  const rows = worksheet.cells
  const colCount = rows.reduce((max, row) => Math.max(max, row?.length ?? 0), 0)
  const styleMatrix: number[][] = rows.map((row, rIdx) =>
    row.map((cell, cIdx) => inferCellStyle(worksheet, rIdx, cIdx, cell)),
  )

  const widths: number[] = []
  for (let col = 0; col < colCount; col += 1) {
    let widest = 0
    for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
      widest = Math.max(widest, evaluatedDisplayWidth(rows[rIdx]?.[col], styleMatrix[rIdx]?.[col] ?? 0))
    }
    widths.push(Math.min(Math.max(widest + 2, MIN_COL_WIDTH), MAX_COL_WIDTH))
  }

  const parts: string[] = []
  parts.push(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
  )
  parts.push(
    '<sheetViews><sheetView workbookViewId="0"'
    + (rows.length > 1 ? '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView>' : '/>'),
    '</sheetViews>',
  )
  if (widths.length > 0) {
    parts.push(
      '<cols>'
      + widths.map((width, col) => `<col min="${col + 1}" max="${col + 1}" width="${width.toFixed(2)}" customWidth="1"/>`).join('')
      + '</cols>',
    )
  }
  parts.push('<sheetData>')
  rows.forEach((row, rowIndex) => {
    const cells: string[] = []
    ;(row ?? []).forEach((cell, colIndex) => {
      if (!cell.isFormula && (cell.value == null || cell.value === '')) return
      const ref = formatCellAddress(rowIndex, colIndex)
      const styleIdx = styleMatrix[rowIndex]?.[colIndex] ?? 0
      const styleAttr = styleIdx > 0 ? ` s="${styleIdx}"` : ''

      if (cell.isFormula && cell.formula !== null) {
        const fXml = `<f>${escapeXml(cell.formula)}</f>`
        if (cell.error !== null) {
          cells.push(`<c r="${ref}" t="e"${styleAttr}>${fXml}<v>${escapeXml(cell.error.code)}</v></c>`)
        } else if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
          cells.push(`<c r="${ref}"${styleAttr}>${fXml}<v>${cell.value}</v></c>`)
        } else if (typeof cell.value === 'boolean') {
          cells.push(`<c r="${ref}" t="b"${styleAttr}>${fXml}<v>${cell.value ? 1 : 0}</v></c>`)
        } else {
          cells.push(`<c r="${ref}" t="str"${styleAttr}>${fXml}<v>${escapeXml(String(cell.value ?? ''))}</v></c>`)
        }
        return
      }

      if (typeof cell.value === 'number') {
        if (!Number.isFinite(cell.value)) return
        cells.push(`<c r="${ref}"${styleAttr}><v>${cell.value}</v></c>`)
      } else if (typeof cell.value === 'boolean') {
        cells.push(`<c r="${ref}" t="b"${styleAttr}><v>${cell.value ? 1 : 0}</v></c>`)
      } else if (typeof cell.value === 'string') {
        cells.push(`<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`)
      }
    })
    parts.push(`<row r="${rowIndex + 1}">${cells.join('')}</row>`)
  })
  parts.push('</sheetData></worksheet>')
  return parts.join('')
}

/**
 * 样式索引约定：
 * - s=0：默认常规（省略 s 属性，保持纯数据表最小 XML 体积）
 * - s=1：表头加粗
 * - s=2：整数金额 `#,##0;(#,##0);"-"`
 * - s=3：两位小数金额 `#,##0.00;(#,##0.00);"-"`
 * - s=4：百分比 `0.00%`（内置 numFmtId=10）
 * - s=5：分组小节标题行（浅蓝灰底色 + 加粗）
 * - s=6：汇总行整数金额（加粗 + 千分位）
 * - s=7：汇总行小数金额（加粗 + 千分位两位小数）
 * - s=8：汇总行文本标签（加粗）
 */
const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
+ '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
+ '<numFmts count="2">'
+ '<numFmt numFmtId="164" formatCode="#,##0;(#,##0);&quot;-&quot;"/>'
+ '<numFmt numFmtId="165" formatCode="#,##0.00;(#,##0.00);&quot;-&quot;"/>'
+ '</numFmts>'
+ '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
+ '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
+ '<fills count="3"><fill><patternFill patternType="none"/></fill>'
+ '<fill><patternFill patternType="gray125"/></fill>'
+ '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F4F8"/><bgColor indexed="64"/></patternFill></fill></fills>'
+ '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
+ '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
+ '<cellXfs count="9">'
+ '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
+ '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
+ '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
+ '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
+ '<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
+ '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
+ '<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>'
+ '<xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>'
+ '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
+ '</cellXfs>'
+ '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
+ '</styleSheet>'

/** 校验并规整 LLM 输出的 sheets 结构；越限直接抛错（工具层已先做一层校验）。 */
export function normalizeAgentSheets(sheets: AgentSheetInput[]): AgentSheetInput[] {
  if (!Array.isArray(sheets) || sheets.length === 0) throw new Error('至少需要一个工作表')
  if (sheets.length > MAX_SHEETS) throw new Error(`工作表数量超过上限（${MAX_SHEETS}）`)
  return sheets.map((sheet) => {
    if (!sheet || typeof sheet !== 'object' || !Array.isArray(sheet.rows) || sheet.rows.length === 0) {
      throw new Error('每个工作表需要非空的 rows 二维数组')
    }
    if (sheet.rows.length > MAX_ROWS) throw new Error(`行数超过上限（${MAX_ROWS}）`)
    const rows = sheet.rows.map((row) => {
      if (!Array.isArray(row)) throw new Error('rows 的每一行必须是数组')
      if (row.length > MAX_COLS) throw new Error(`列数超过上限（${MAX_COLS}）`)
      return row.map((cell) => {
        if (cell == null) return null
        if (typeof cell === 'string') return cell.slice(0, MAX_CELL_TEXT)
        if (typeof cell === 'number' || typeof cell === 'boolean') return cell
        return String(cell).slice(0, MAX_CELL_TEXT)
      })
    })
    const name = typeof sheet.name === 'string' ? sheet.name : null
    return { name, rows }
  })
}

export async function buildAgentXlsxBytes(sheets: AgentSheetInput[]): Promise<Buffer> {
  const normalized = normalizeAgentSheets(sheets)
  const names = sanitizeWorkbookSheetNames(normalized)
  const evaluated = evaluateWorkbook(normalized)

  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + normalized.map((_, index) =>
      `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    ).join('')
    + '</Types>',
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + '</Relationships>',
  )
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets>${names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets>`
    + '<calcPr calcId="191029" fullCalcOnLoad="1"/>'
    + '</workbook>',
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + normalized.map((_, index) =>
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    ).join('')
    + `<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + '</Relationships>',
  )
  zip.file('xl/styles.xml', STYLES_XML)
  evaluated.sheets.forEach((worksheet, index) => {
    zip.file(`xl/worksheets/sheet${index + 1}.xml`, sheetXml(worksheet))
  })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
