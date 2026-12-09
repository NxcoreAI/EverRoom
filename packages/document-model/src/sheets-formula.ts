/**
 * 零外部依赖的确定性 Excel 公式解析与全簿求值引擎。
 *
 * 设计目的：
 * 1. 让 Agent 在 `sheets_create` 中直接写标准 Excel 公式（如 `=SUM(B2:B6)`、`='01-核心假设'!B3*B4`），
 *    不再靠大模型心算跨表加减乘除；
 * 2. 落盘 `.xlsx` 时同时写入 `<f>` 公式与 `<v>` 预求值缓存，兼顾 `calamine` 极速原位预览与 Excel 打开后的动态联动；
 * 3. 输出精确的公式报错坐标（`#REF!` / `#DIV/0!` / `#NAME?` / `#VALUE!` / `#CYCLE!` / `#SYNTAX!`）与被引用单元格集合，
 *    供网关侧 `sheets-quality.ts` 执行确定性财务勾稽与悬空假设检查。
 */

export type FormulaSheetCell = string | number | boolean | null;

export interface FormulaSheetInput {
  name: string | null;
  rows: FormulaSheetCell[][];
}

export type FormulaErrorCode =
  | "#REF!"
  | "#NAME?"
  | "#DIV/0!"
  | "#VALUE!"
  | "#CYCLE!"
  | "#SYNTAX!";

export interface SheetFormulaError {
  sheetIndex: number;
  sheetName: string;
  address: string;
  row: number;
  col: number;
  formula: string;
  code: FormulaErrorCode;
  message: string;
}

export interface EvaluatedSheetCell {
  raw: FormulaSheetCell;
  isFormula: boolean;
  /** 写入 OOXML `<f>` 的规范化公式文本（不含前导 `=`，跨表引用自动补齐单引号）。 */
  formula: string | null;
  /** 求值后的标量结果；若求值报错则为错误码字符串。 */
  value: FormulaSheetCell;
  error: SheetFormulaError | null;
}

export interface EvaluatedWorksheet {
  name: string;
  rawName: string | null;
  cells: EvaluatedSheetCell[][];
}

export interface WorkbookEvaluationResult {
  sheetNames: string[];
  sheets: EvaluatedWorksheet[];
  errors: SheetFormulaError[];
  /** 全工作簿公式实际引用的单元格集合，键格式为 `${sheetIndex}:${row}:${col}`（0 基）。 */
  referencedCells: Set<string>;
}

class EvalRuntimeError extends Error {
  constructor(
    readonly code: FormulaErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EvalRuntimeError";
  }
}

interface CellCoords {
  sheetIndex: number;
  row: number;
  col: number;
}

type ScalarValue = number | string | boolean | null;

type EvalValue =
  | { kind: "scalar"; value: ScalarValue; isBlank?: boolean; sourceLabel?: string }
  | { kind: "range"; sheetIndex: number; startRow: number; startCol: number; endRow: number; endCol: number };

const NOTES_HEADER_RE = /^(?:计算口径|口径|口径说明|计算说明|说明|依据(?:\s*[\/、与]\s*说明)?|说明(?:\s*[\/、与]\s*依据)?|备注|注释|来源|数据来源|公式说明|公式\s*\/\s*口径|勾稽规则|计算方式)$/;
const SIMPLE_SHEET_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;

export function colIndexToLetters(index: number): string {
  let name = "";
  let n = index;
  while (n >= 0) {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
}

export function lettersToColIndex(letters: string): number {
  let col = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    col = col * 26 + (upper.charCodeAt(i) - 64);
  }
  return col - 1;
}

export function formatCellAddress(row: number, col: number): string {
  return `${colIndexToLetters(col)}${row + 1}`;
}

export function cellKey(sheetIndex: number, row: number, col: number): string {
  return `${sheetIndex}:${row}:${col}`;
}

/** 合法化 sheet 名（Excel 禁止 `[]:*?/\` 且 ≤31 字符），保证非空且互不重名。 */
export function sanitizeWorkbookSheetNames(sheets: readonly { name: string | null }[]): string[] {
  const used = new Set<string>();
  return sheets.map((sheet, index) => {
    let name = (sheet.name ?? "").replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31);
    if (!name) name = `Sheet${index + 1}`;
    let unique = name;
    for (let suffix = 2; used.has(unique); suffix += 1) {
      unique = `${name.slice(0, 28)}-${suffix}`;
    }
    used.add(unique);
    return unique;
  });
}

function formatOoxmlSheetPrefix(sheetName: string): string {
  if (SIMPLE_SHEET_IDENT_RE.test(sheetName) && !/^[A-Za-z]{1,3}\d+$/.test(sheetName)) {
    return `${sheetName}!`;
  }
  return `'${sheetName.replaceAll("'", "''")}'!`;
}

function isDocumentationColumn(rows: FormulaSheetCell[][], uptoRow: number, col: number): boolean {
  for (let r = uptoRow - 1; r >= 0; r -= 1) {
    const candidate = rows[r]?.[col];
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (NOTES_HEADER_RE.test(trimmed)) return true;
      if (r === 0) break;
    }
  }
  return false;
}

// ------------------------------ Tokenizer & AST ------------------------------

type Token =
  | { type: "number"; value: number; raw: string }
  | { type: "string"; value: string }
  | { type: "boolean"; value: boolean }
  | { type: "cell"; sheet: string | null; colRef: string; rowRef: string; col: number; row: number }
  | { type: "ident"; name: string }
  | { type: "op"; op: "+" | "-" | "*" | "/" | "^" | "&" | "=" | "<>" | "<" | "<=" | ">" | ">=" | "%" | ":" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

const CELL_ADDR_HEAD_RE = /^(\$?[A-Za-z]{1,3})(\$?[1-9][0-9]{0,5})(?![A-Za-z0-9_])/;

function parseCellToken(sheet: string | null, match: RegExpExecArray): Token {
  const colRef = match[1]!;
  const rowRef = match[2]!;
  const col = lettersToColIndex(colRef.replace("$", ""));
  const row = Number(rowRef.replace("$", "")) - 1;
  return { type: "cell", sheet, colRef, rowRef, col, row };
}

function tokenizeFormula(formula: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = formula.length;

  while (i < len) {
    const ch = formula[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }

    // 单引号跨表前缀：'01-核心假设'!B3
    if (ch === "'") {
      let j = i + 1;
      let sheet = "";
      let closed = false;
      while (j < len) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") {
            sheet += "'";
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        sheet += formula[j]!;
        j += 1;
      }
      if (!closed || formula[j] !== "!") {
        throw new EvalRuntimeError("#SYNTAX!", `跨表引用单引号未闭合或缺少 !：${formula}`);
      }
      j += 1;
      const cellMatch = CELL_ADDR_HEAD_RE.exec(formula.slice(j));
      if (!cellMatch) {
        throw new EvalRuntimeError("#REF!", `跨表引用缺少有效单元格地址：${formula}`);
      }
      tokens.push(parseCellToken(sheet, cellMatch));
      i = j + cellMatch[0].length;
      continue;
    }

    // 双引号字符串字面量
    if (ch === '"') {
      let j = i + 1;
      let value = "";
      let closed = false;
      while (j < len) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        value += formula[j]!;
        j += 1;
      }
      if (!closed) {
        throw new EvalRuntimeError("#SYNTAX!", `字符串引号未闭合：${formula}`);
      }
      tokens.push({ type: "string", value });
      i = j;
      continue;
    }

    // 未加单引号的跨表前缀（如 01-核心假设!B3 或 Sheet1!A1）：仅在紧邻前一个 token 不是值/右括号时尝试匹配
    const prev = tokens[tokens.length - 1];
    const canStartSheetRef = !prev
      || prev.type === "op"
      || prev.type === "lparen"
      || prev.type === "comma";
    if (canStartSheetRef) {
      const unquotedSheetMatch = /^([^\s'"+*/^&=<>(),:!][^\s'"+*/^&=<>(),:!]*?)!(\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,5})(?![A-Za-z0-9_])/.exec(
        formula.slice(i),
      );
      if (unquotedSheetMatch) {
        const sheet = unquotedSheetMatch[1]!;
        const cellMatch = CELL_ADDR_HEAD_RE.exec(unquotedSheetMatch[2]!);
        if (cellMatch) {
          tokens.push(parseCellToken(sheet, cellMatch));
          i += unquotedSheetMatch[0].length;
          continue;
        }
      }
    }

    // 数字字面量
    const numMatch = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(formula.slice(i));
    if (numMatch) {
      const value = Number(numMatch[0]);
      if (!Number.isFinite(value)) {
        throw new EvalRuntimeError("#VALUE!", `数值越界：${numMatch[0]}`);
      }
      tokens.push({ type: "number", value, raw: numMatch[0] });
      i += numMatch[0].length;
      continue;
    }

    // 双字符比较符
    const two = formula.slice(i, i + 2);
    if (two === "<>" || two === "<=" || two === ">=") {
      tokens.push({ type: "op", op: two });
      i += 2;
      continue;
    }

    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^" || ch === "&" || ch === "=" || ch === "<" || ch === ">" || ch === "%" || ch === ":") {
      tokens.push({ type: "op", op: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i += 1;
      continue;
    }

    // 同表单元格地址（注意后面紧跟 `(` 时是函数名如 LOG10(...)，不是单元格！）
    const cellMatch = CELL_ADDR_HEAD_RE.exec(formula.slice(i));
    if (cellMatch) {
      const afterCell = formula.slice(i + cellMatch[0].length).trimStart();
      if (!afterCell.startsWith("(")) {
        tokens.push(parseCellToken(null, cellMatch));
        i += cellMatch[0].length;
        continue;
      }
    }

    // 标识符 / 函数名 / 布尔字面量
    const identMatch = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(formula.slice(i));
    if (identMatch) {
      const rawIdent = identMatch[0];
      const upper = rawIdent.toUpperCase();
      const afterIdent = formula.slice(i + rawIdent.length).trimStart();
      if ((upper === "TRUE" || upper === "FALSE") && !afterIdent.startsWith("(")) {
        tokens.push({ type: "boolean", value: upper === "TRUE" });
      } else {
        tokens.push({ type: "ident", name: upper });
      }
      i += rawIdent.length;
      continue;
    }

    // 捕获未识别符号（如写了不存在的错误字面量或中文标识符）
    if (formula.slice(i).startsWith("#")) {
      const errMatch = /^#[A-Z0-9/?!]+/i.exec(formula.slice(i));
      throw new EvalRuntimeError("#VALUE!", `公式直接包含错误值：${errMatch?.[0] ?? ch}`);
    }
    if (/[\u4e00-\u9fff]/.test(ch)) {
      throw new EvalRuntimeError("#NAME?", `公式含未识别的中文名称「${formula.slice(i, i + 8)}」，请改用标准单元格地址（如 B3、'01-核心假设'!B3）`);
    }
    throw new EvalRuntimeError("#SYNTAX!", `公式语法错误，无法解析字符「${ch}」：${formula}`);
  }

  return tokens;
}

type AstNode =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "cell"; sheet: string | null; colRef: string; rowRef: string; col: number; row: number }
  | {
      kind: "range";
      sheet: string | null;
      startColRef: string;
      startRowRef: string;
      startCol: number;
      startRow: number;
      endColRef: string;
      endRowRef: string;
      endCol: number;
      endRow: number;
    }
  | { kind: "unary"; op: "+" | "-"; operand: AstNode }
  | { kind: "percent"; operand: AstNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/" | "^" | "&" | "=" | "<>" | "<" | "<=" | ">" | ">="; left: AstNode; right: AstNode }
  | { kind: "call"; name: string; args: AstNode[] };

class FormulaParser {
  private pos = 0;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly rawFormula: string,
  ) {}

  parse(): AstNode {
    if (this.tokens.length === 0) {
      throw new EvalRuntimeError("#SYNTAX!", "空公式");
    }
    const expr = this.parseComparison();
    if (this.pos < this.tokens.length) {
      throw new EvalRuntimeError("#SYNTAX!", `公式尾部存在多余内容：${this.rawFormula}`);
    }
    return expr;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token {
    const tok = this.tokens[this.pos];
    if (!tok) throw new EvalRuntimeError("#SYNTAX!", `公式意外结束：${this.rawFormula}`);
    this.pos += 1;
    return tok;
  }

  private matchOp<T extends Extract<Token, { type: "op" }>["op"]>(...ops: readonly T[]): T | null {
    const tok = this.peek();
    if (tok?.type === "op" && (ops as readonly string[]).includes(tok.op)) {
      this.pos += 1;
      return tok.op as T;
    }
    return null;
  }

  private parseComparison(): AstNode {
    let left = this.parseConcat();
    while (true) {
      const op = this.matchOp("=", "<>", "<", "<=", ">", ">=");
      if (!op) break;
      const right = this.parseConcat();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseConcat(): AstNode {
    let left = this.parseAdditive();
    while (true) {
      const op = this.matchOp("&");
      if (!op) break;
      const right = this.parseAdditive();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    while (true) {
      const op = this.matchOp("+", "-");
      if (!op) break;
      const right = this.parseMultiplicative();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): AstNode {
    let left = this.parsePower();
    while (true) {
      const op = this.matchOp("*", "/");
      if (!op) break;
      const right = this.parsePower();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parsePower(): AstNode {
    let left = this.parseUnary();
    while (true) {
      const op = this.matchOp("^");
      if (!op) break;
      const right = this.parseUnary();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): AstNode {
    const op = this.matchOp("+", "-");
    if (op === "+" || op === "-") {
      return { kind: "unary", op, operand: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): AstNode {
    let node = this.parsePrimary();
    while (this.matchOp("%")) {
      node = { kind: "percent", operand: node };
    }
    return node;
  }

  private parsePrimary(): AstNode {
    const tok = this.peek();
    if (!tok) throw new EvalRuntimeError("#SYNTAX!", `公式缺少表达式：${this.rawFormula}`);

    if (tok.type === "number") {
      this.next();
      return { kind: "number", value: tok.value };
    }
    if (tok.type === "string") {
      this.next();
      return { kind: "string", value: tok.value };
    }
    if (tok.type === "boolean") {
      this.next();
      return { kind: "boolean", value: tok.value };
    }
    if (tok.type === "cell") {
      this.next();
      if (this.matchOp(":")) {
        const endTok = this.next();
        if (endTok.type !== "cell") {
          throw new EvalRuntimeError("#SYNTAX!", `区域引用冒号后必须是单元格地址：${this.rawFormula}`);
        }
        if (endTok.sheet !== null && tok.sheet !== null && endTok.sheet !== tok.sheet) {
          throw new EvalRuntimeError("#REF!", `暂不支持跨多张工作表的三维区域引用：${this.rawFormula}`);
        }
        return {
          kind: "range",
          sheet: tok.sheet ?? endTok.sheet,
          startColRef: tok.colRef,
          startRowRef: tok.rowRef,
          startCol: tok.col,
          startRow: tok.row,
          endColRef: endTok.colRef,
          endRowRef: endTok.rowRef,
          endCol: endTok.col,
          endRow: endTok.row,
        };
      }
      return {
        kind: "cell",
        sheet: tok.sheet,
        colRef: tok.colRef,
        rowRef: tok.rowRef,
        col: tok.col,
        row: tok.row,
      };
    }
    if (tok.type === "ident") {
      this.next();
      const open = this.peek();
      if (!open || open.type !== "lparen") {
        throw new EvalRuntimeError("#NAME?", `未识别的名称或缺少括号的函数「${tok.name}」`);
      }
      this.next();
      const args: AstNode[] = [];
      if (this.peek()?.type !== "rparen") {
        while (true) {
          // 兼容省略参数如 IF(A1>0, 1, ) → 视为空白 0
          if (this.peek()?.type === "comma" || this.peek()?.type === "rparen") {
            args.push({ kind: "number", value: 0 });
          } else {
            args.push(this.parseComparison());
          }
          if (this.peek()?.type === "comma") {
            this.next();
            continue;
          }
          break;
        }
      }
      if (this.peek()?.type !== "rparen") {
        throw new EvalRuntimeError("#SYNTAX!", `函数「${tok.name}」参数括号未闭合：${this.rawFormula}`);
      }
      this.next();
      return { kind: "call", name: tok.name, args };
    }
    if (tok.type === "lparen") {
      this.next();
      const inner = this.parseComparison();
      if (this.peek()?.type !== "rparen") {
        throw new EvalRuntimeError("#SYNTAX!", `括号未闭合：${this.rawFormula}`);
      }
      this.next();
      return inner;
    }

    throw new EvalRuntimeError("#SYNTAX!", `公式存在意外符号：${this.rawFormula}`);
  }
}

/** 将公式序列化为合法的 OOXML `<f>` 字符串（规范化跨表工作表名与单引号）。 */
function serializeOoxmlFormula(
  tokens: readonly Token[],
  resolveSheetCanonicalName: (rawSheet: string) => string | null,
): string {
  const parts: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    switch (tok.type) {
      case "number":
        parts.push(tok.raw);
        break;
      case "string":
        parts.push(`"${tok.value.replaceAll('"', '""')}"`);
        break;
      case "boolean":
        parts.push(tok.value ? "TRUE" : "FALSE");
        break;
      case "cell": {
        const nextIsRangeEnd = i >= 1 && tokens[i - 1]?.type === "op" && (tokens[i - 1] as { op: string }).op === ":";
        if (tok.sheet !== null && !nextIsRangeEnd) {
          const canonical = resolveSheetCanonicalName(tok.sheet) ?? tok.sheet;
          parts.push(`${formatOoxmlSheetPrefix(canonical)}${tok.colRef.toUpperCase()}${tok.rowRef}`);
        } else {
          parts.push(`${tok.colRef.toUpperCase()}${tok.rowRef}`);
        }
        break;
      }
      case "ident":
        parts.push(tok.name);
        break;
      case "op":
        parts.push(tok.op);
        break;
      case "lparen":
        parts.push("(");
        break;
      case "rparen":
        parts.push(")");
        break;
      case "comma":
        parts.push(",");
        break;
    }
  }
  return parts.join("");
}

// ------------------------------ Evaluator ------------------------------

function toScalar(val: EvalValue): { value: ScalarValue; isBlank: boolean; sourceLabel?: string } {
  if (val.kind === "range") {
    throw new EvalRuntimeError("#VALUE!", "此处需要单个值而非单元格区域");
  }
  return {
    value: val.value,
    isBlank: Boolean(val.isBlank),
    ...(val.sourceLabel !== undefined ? { sourceLabel: val.sourceLabel } : {}),
  };
}

function coerceNumber(val: EvalValue): number {
  const { value, isBlank, sourceLabel } = toScalar(val);
  if (isBlank || value === null || value === "") return 0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  const trimmed = value.replace(/,/g, "").trim();
  if (trimmed.endsWith("%")) {
    const pct = Number(trimmed.slice(0, -1));
    if (Number.isFinite(pct)) return pct / 100;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    const target = sourceLabel ? `引用单元格 ${sourceLabel} 的文本` : "文本";
    throw new EvalRuntimeError("#VALUE!", `无法将${target}「${value.slice(0, 24)}」转换为数值`);
  }
  return parsed;
}

function coerceBoolean(val: EvalValue): boolean {
  const { value, isBlank, sourceLabel } = toScalar(val);
  if (isBlank || value === null || value === "") return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const upper = value.trim().toUpperCase();
  if (upper === "TRUE") return true;
  if (upper === "FALSE") return false;
  const target = sourceLabel ? `引用单元格 ${sourceLabel} 的文本` : "文本";
  throw new EvalRuntimeError("#VALUE!", `无法将${target}「${value.slice(0, 24)}」作为布尔条件`);
}

function coerceString(val: EvalValue): string {
  const { value, isBlank } = toScalar(val);
  if (isBlank || value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

function compareScalars(left: EvalValue, right: EvalValue): number {
  const a = toScalar(left);
  const b = toScalar(right);
  const av: ScalarValue = a.isBlank || a.value === null ? null : a.value;
  const bv: ScalarValue = b.isBlank || b.value === null ? null : b.value;
  if (av === null && bv === null) return 0;
  if (av === null) {
    if (typeof bv === "number") return 0 - bv;
    if (typeof bv === "string") return "".localeCompare(bv.toLowerCase());
    if (typeof bv === "boolean") return bv ? -1 : 0;
  }
  if (bv === null) {
    if (typeof av === "number") return av - 0;
    if (typeof av === "string") return av.toLowerCase().localeCompare("");
    if (typeof av === "boolean") return av ? 1 : 0;
  }
  if (typeof av === "number" && typeof bv === "number") {
    return Math.abs(av - bv) < 1e-12 ? 0 : av < bv ? -1 : 1;
  }
  if (typeof av === "string" && typeof bv === "string") {
    const al = av.toLowerCase();
    const bl = bv.toLowerCase();
    return al === bl ? 0 : al < bl ? -1 : 1;
  }
  if (typeof av === "boolean" && typeof bv === "boolean") {
    return av === bv ? 0 : av ? 1 : -1;
  }
  // Excel 跨类型排序优先级：number < string < boolean
  const rank = (v: ScalarValue): number => (typeof v === "number" ? 1 : typeof v === "string" ? 2 : 3);
  return rank(av) - rank(bv);
}

function roundWithMode(value: number, digits: number, mode: "half-away" | "up" | "down"): number {
  const d = Math.trunc(digits);
  const factor = 10 ** Math.abs(d);
  if (!Number.isFinite(factor) || factor === 0) return value;
  const scaled = d >= 0 ? value * factor : value / factor;
  const sign = scaled < 0 ? -1 : 1;
  const abs = Math.abs(scaled);
  // 消除二进制浮点尾差（如 1.005 * 100 = 100.49999999999999）
  const nudged = Number(abs.toPrecision(15));
  let roundedAbs: number;
  if (mode === "half-away") {
    roundedAbs = Math.floor(nudged + 0.5);
  } else if (mode === "up") {
    roundedAbs = Math.ceil(nudged);
  } else {
    roundedAbs = Math.floor(nudged);
  }
  const res = sign * roundedAbs;
  return d >= 0 ? res / factor : res * factor;
}

function matchesCriteria(cellVal: ScalarValue, criteria: ScalarValue): boolean {
  if (typeof criteria === "number") {
    const num = cellVal === null ? 0 : typeof cellVal === "number" ? cellVal : Number(String(cellVal).trim());
    return Number.isFinite(num) && Math.abs(num - criteria) < 1e-9;
  }
  if (typeof criteria === "boolean") {
    return cellVal === criteria;
  }
  const text = String(criteria ?? "");
  const opMatch = /^(<>|<=|>=|=|<|>)(.*)$/.exec(text);
  if (opMatch) {
    const op = opMatch[1]!;
    const rhsRaw = opMatch[2]!.trim();
    const rhsNum = rhsRaw === "" ? NaN : Number(rhsRaw);
    const lhsVal: EvalValue = { kind: "scalar", value: cellVal, isBlank: cellVal === null };
    const rhsVal: EvalValue = Number.isFinite(rhsNum)
      ? { kind: "scalar", value: rhsNum }
      : { kind: "scalar", value: rhsRaw, isBlank: rhsRaw === "" };
    const cmp = compareScalars(lhsVal, rhsVal);
    if (op === "=") return cmp === 0;
    if (op === "<>") return cmp !== 0;
    if (op === "<") return cmp < 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    if (op === ">=") return cmp >= 0;
  }
  return compareScalars(
    { kind: "scalar", value: cellVal, isBlank: cellVal === null },
    { kind: "scalar", value: text, isBlank: text === "" },
  ) === 0;
}

function computeIrr(cashFlows: readonly number[], guess = 0.1): number {
  const hasPos = cashFlows.some((v) => v > 0);
  const hasNeg = cashFlows.some((v) => v < 0);
  if (!hasPos || !hasNeg) {
    throw new EvalRuntimeError("#VALUE!", "IRR 需要同时包含正负现金流");
  }
  const npvAt = (rate: number): number => {
    let sum = 0;
    for (let t = 0; t < cashFlows.length; t += 1) {
      sum += cashFlows[t]! / (1 + rate) ** t;
    }
    return sum;
  };
  const dNpvAt = (rate: number): number => {
    let sum = 0;
    for (let t = 1; t < cashFlows.length; t += 1) {
      sum -= (t * cashFlows[t]!) / (1 + rate) ** (t + 1);
    }
    return sum;
  };
  let rate = guess;
  for (let iter = 0; iter < 60; iter += 1) {
    if (rate <= -0.9999) rate = -0.9;
    const f = npvAt(rate);
    if (Math.abs(f) < 1e-8) return rate;
    const df = dNpvAt(rate);
    if (Math.abs(df) < 1e-12) break;
    const next = rate - f / df;
    if (Math.abs(next - rate) < 1e-9) return next;
    rate = next;
  }
  throw new EvalRuntimeError("#VALUE!", "IRR 未收敛");
}

export function evaluateWorkbook(sheets: readonly FormulaSheetInput[]): WorkbookEvaluationResult {
  const sheetNames = sanitizeWorkbookSheetNames(sheets);
  const sheetLookup = new Map<string, number>();
  sheets.forEach((sheet, idx) => {
    sheetLookup.set(sheetNames[idx]!.toLowerCase(), idx);
    if (sheet.name?.trim()) {
      sheetLookup.set(sheet.name.trim().toLowerCase(), idx);
    }
  });

  const resolveSheetIndex = (rawSheet: string | null, currentSheet: number): number => {
    if (rawSheet === null) return currentSheet;
    const hit = sheetLookup.get(rawSheet.trim().toLowerCase());
    if (hit !== undefined) return hit;
    const sanitized = rawSheet.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31).toLowerCase();
    const fallback = sheetLookup.get(sanitized);
    if (fallback !== undefined) return fallback;
    throw new EvalRuntimeError("#REF!", `引用的工作表「${rawSheet}」不存在（现有工作表：${sheetNames.join("、")}）`);
  };

  const resolveSheetCanonicalName = (rawSheet: string): string | null => {
    const hit = sheetLookup.get(rawSheet.trim().toLowerCase());
    if (hit !== undefined) return sheetNames[hit]!;
    const sanitized = rawSheet.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31).toLowerCase();
    const fallback = sheetLookup.get(sanitized);
    return fallback !== undefined ? sheetNames[fallback]! : null;
  };

  // 初始化结果矩阵与预解析 AST
  const parsedAsts = new Map<string, AstNode>();
  const errors: SheetFormulaError[] = [];
  const referencedCells = new Set<string>();

  const evaluatedSheets: EvaluatedWorksheet[] = sheets.map((sheet, sheetIndex) => {
    const name = sheetNames[sheetIndex]!;
    const cells: EvaluatedSheetCell[][] = sheet.rows.map((row, rowIndex) =>
      row.map((raw, colIndex) => {
        if (typeof raw === "string" && raw.startsWith("'=")) {
          return {
            raw,
            isFormula: false,
            formula: null,
            value: raw.slice(1),
            error: null,
          };
        }
        if (typeof raw === "string" && raw.startsWith("=") && raw.trim().length > 1) {
          const body = raw.slice(1).trim();
          const key = cellKey(sheetIndex, rowIndex, colIndex);
          try {
            const tokens = tokenizeFormula(body);
            const ast = new FormulaParser(tokens, raw).parse();
            const normalizedFormula = serializeOoxmlFormula(tokens, resolveSheetCanonicalName);
            parsedAsts.set(key, ast);
            return {
              raw,
              isFormula: true,
              formula: normalizedFormula,
              value: null,
              error: null,
            };
          } catch (err) {
            // 说明/计算口径列中的非合法公式叙述文本（如 `=销量×单价`、`=单价-单位 BOM`），
            // 或任意列中不含任何单元格坐标、纯中文语义叙述且无法解析的伪公式，剥离前导 `=` 按纯文本保留，
            // 防止在多区块堆叠表中因列头不在第 1 行而触发 `#NAME?`；合法 Excel 公式已在上一步正常解析保留。
            const looksLikeProseExplanation =
              /[\u4e00-\u9fff]/.test(body) && !/(?:^|[^A-Za-z0-9_])\$?[A-Z]{1,3}\$?\d+\b/.test(body);
            if (isDocumentationColumn(sheet.rows, rowIndex, colIndex) || looksLikeProseExplanation) {
              return {
                raw,
                isFormula: false,
                formula: null,
                value: body,
                error: null,
              };
            }
            const code: FormulaErrorCode = err instanceof EvalRuntimeError ? err.code : "#SYNTAX!";
            const message = err instanceof Error ? err.message : String(err);
            const formulaErr: SheetFormulaError = {
              sheetIndex,
              sheetName: name,
              address: formatCellAddress(rowIndex, colIndex),
              row: rowIndex,
              col: colIndex,
              formula: raw,
              code,
              message,
            };
            errors.push(formulaErr);
            return {
              raw,
              isFormula: true,
              formula: body,
              value: code,
              error: formulaErr,
            };
          }
        }
        return {
          raw,
          isFormula: false,
          formula: null,
          value: raw,
          error: null,
        };
      }),
    );
    return { name, rawName: sheet.name, cells };
  });

  const visiting = new Set<string>();
  const evaluated = new Set<string>();

  const evalCell = (coords: CellCoords): { value: ScalarValue; isBlank: boolean } => {
    const sheet = evaluatedSheets[coords.sheetIndex];
    if (!sheet || coords.row < 0 || coords.col < 0) {
      throw new EvalRuntimeError("#REF!", "单元格坐标越界");
    }
    const cell = sheet.cells[coords.row]?.[coords.col];
    if (!cell) {
      return { value: null, isBlank: true };
    }
    if (!cell.isFormula) {
      const isBlank = cell.value === null || cell.value === "";
      return { value: isBlank ? null : cell.value, isBlank };
    }
    if (cell.error) {
      throw new EvalRuntimeError(cell.error.code, cell.error.message);
    }
    const key = cellKey(coords.sheetIndex, coords.row, coords.col);
    if (evaluated.has(key)) {
      return { value: cell.value, isBlank: false };
    }
    if (visiting.has(key)) {
      throw new EvalRuntimeError(
        "#CYCLE!",
        `单元格 ${sheet.name}!${formatCellAddress(coords.row, coords.col)} 存在循环引用`,
      );
    }
    visiting.add(key);
    try {
      const ast = parsedAsts.get(key)!;
      const result = toScalar(evalNode(ast, coords.sheetIndex));
      const scalar = result.isBlank || result.value === null ? 0 : result.value;
      cell.value = typeof scalar === "number" ? cleanFloatNoise(scalar) : scalar;
      evaluated.add(key);
      return { value: cell.value, isBlank: false };
    } catch (err) {
      const code: FormulaErrorCode = err instanceof EvalRuntimeError ? err.code : "#VALUE!";
      const message = err instanceof Error ? err.message : String(err);
      const formulaErr: SheetFormulaError = {
        sheetIndex: coords.sheetIndex,
        sheetName: sheet.name,
        address: formatCellAddress(coords.row, coords.col),
        row: coords.row,
        col: coords.col,
        formula: String(cell.raw),
        code,
        message,
      };
      cell.value = code;
      cell.error = formulaErr;
      errors.push(formulaErr);
      evaluated.add(key);
      throw new EvalRuntimeError(code, message);
    } finally {
      visiting.delete(key);
    }
  };

  const iterateRange = (
    range: Extract<EvalValue, { kind: "range" }>,
    visitor: (val: ScalarValue, isBlank: boolean, row: number, col: number) => void,
  ): void => {
    const r0 = Math.min(range.startRow, range.endRow);
    const r1 = Math.max(range.startRow, range.endRow);
    const c0 = Math.min(range.startCol, range.endCol);
    const c1 = Math.max(range.startCol, range.endCol);
    // 安全护栏：防止 B1:B1000000 扫满内存，收敛到工作表实际数据边界 + 少量余量
    const targetSheet = evaluatedSheets[range.sheetIndex];
    const maxActualRow = Math.max((targetSheet?.cells.length ?? 1) - 1, 0);
    const clampedR1 = Math.min(r1, Math.max(maxActualRow, r0 + 500));
    const clampedC1 = Math.min(c1, 60);
    for (let r = r0; r <= clampedR1; r += 1) {
      for (let c = c0; c <= clampedC1; c += 1) {
        referencedCells.add(cellKey(range.sheetIndex, r, c));
        const res = evalCell({ sheetIndex: range.sheetIndex, row: r, col: c });
        visitor(res.value, res.isBlank, r, c);
      }
    }
  };

  const collectNumericArgs = (args: readonly AstNode[], currentSheet: number): number[] => {
    const nums: number[] = [];
    for (const arg of args) {
      const v = evalNode(arg, currentSheet);
      if (v.kind === "range") {
        iterateRange(v, (cellVal, isBlank) => {
          if (!isBlank && typeof cellVal === "number" && Number.isFinite(cellVal)) {
            nums.push(cellVal);
          }
        });
      } else {
        nums.push(coerceNumber(v));
      }
    }
    return nums;
  };

  const evalNode = (node: AstNode, currentSheet: number): EvalValue => {
    switch (node.kind) {
      case "number":
        return { kind: "scalar", value: node.value };
      case "string":
        return { kind: "scalar", value: node.value };
      case "boolean":
        return { kind: "scalar", value: node.value };
      case "cell": {
        const sheetIndex = resolveSheetIndex(node.sheet, currentSheet);
        referencedCells.add(cellKey(sheetIndex, node.row, node.col));
        const res = evalCell({ sheetIndex, row: node.row, col: node.col });
        const headerText = evaluatedSheets[sheetIndex]?.cells[0]?.[node.col]?.value;
        const baseRef = `'${sheetNames[sheetIndex]!}'!${formatCellAddress(node.row, node.col)}`;
        const sourceLabel = typeof headerText === "string" && headerText.trim()
          ? `${baseRef}（列头「${headerText.trim()}」）`
          : baseRef;
        return { kind: "scalar", value: res.value, isBlank: res.isBlank, sourceLabel };
      }
      case "range": {
        const sheetIndex = resolveSheetIndex(node.sheet, currentSheet);
        return {
          kind: "range",
          sheetIndex,
          startRow: node.startRow,
          startCol: node.startCol,
          endRow: node.endRow,
          endCol: node.endCol,
        };
      }
      case "unary": {
        const v = coerceNumber(evalNode(node.operand, currentSheet));
        return { kind: "scalar", value: node.op === "-" ? -v : v };
      }
      case "percent": {
        const v = coerceNumber(evalNode(node.operand, currentSheet));
        return { kind: "scalar", value: v / 100 };
      }
      case "binary": {
        const left = evalNode(node.left, currentSheet);
        const right = evalNode(node.right, currentSheet);
        switch (node.op) {
          case "+":
            return { kind: "scalar", value: coerceNumber(left) + coerceNumber(right) };
          case "-":
            return { kind: "scalar", value: coerceNumber(left) - coerceNumber(right) };
          case "*":
            return { kind: "scalar", value: coerceNumber(left) * coerceNumber(right) };
          case "/": {
            const denom = coerceNumber(right);
            if (Math.abs(denom) < 1e-15) {
              throw new EvalRuntimeError("#DIV/0!", "除数为 0");
            }
            return { kind: "scalar", value: coerceNumber(left) / denom };
          }
          case "^": {
            const res = coerceNumber(left) ** coerceNumber(right);
            if (!Number.isFinite(res)) {
              throw new EvalRuntimeError("#VALUE!", "幂运算结果无效");
            }
            return { kind: "scalar", value: res };
          }
          case "&":
            return { kind: "scalar", value: `${coerceString(left)}${coerceString(right)}` };
          case "=":
            return { kind: "scalar", value: compareScalars(left, right) === 0 };
          case "<>":
            return { kind: "scalar", value: compareScalars(left, right) !== 0 };
          case "<":
            return { kind: "scalar", value: compareScalars(left, right) < 0 };
          case "<=":
            return { kind: "scalar", value: compareScalars(left, right) <= 0 };
          case ">":
            return { kind: "scalar", value: compareScalars(left, right) > 0 };
          case ">=":
            return { kind: "scalar", value: compareScalars(left, right) >= 0 };
        }
        break;
      }
      case "call":
        return evalFunction(node.name, node.args, currentSheet);
    }
  };

  const evalFunction = (name: string, args: readonly AstNode[], currentSheet: number): EvalValue => {
    switch (name) {
      case "SUM": {
        const nums = collectNumericArgs(args, currentSheet);
        return { kind: "scalar", value: nums.reduce((acc, v) => acc + v, 0) };
      }
      case "AVERAGE":
      case "AVG": {
        const nums = collectNumericArgs(args, currentSheet);
        if (nums.length === 0) throw new EvalRuntimeError("#DIV/0!", "AVERAGE 参数区域内无数值");
        return { kind: "scalar", value: nums.reduce((acc, v) => acc + v, 0) / nums.length };
      }
      case "MIN": {
        const nums = collectNumericArgs(args, currentSheet);
        return { kind: "scalar", value: nums.length === 0 ? 0 : Math.min(...nums) };
      }
      case "MAX": {
        const nums = collectNumericArgs(args, currentSheet);
        return { kind: "scalar", value: nums.length === 0 ? 0 : Math.max(...nums) };
      }
      case "PRODUCT": {
        const nums = collectNumericArgs(args, currentSheet);
        return { kind: "scalar", value: nums.length === 0 ? 0 : nums.reduce((acc, v) => acc * v, 1) };
      }
      case "COUNT": {
        let count = 0;
        for (const arg of args) {
          const v = evalNode(arg, currentSheet);
          if (v.kind === "range") {
            iterateRange(v, (val, isBlank) => {
              if (!isBlank && typeof val === "number") count += 1;
            });
          } else if (!v.isBlank && typeof v.value === "number") {
            count += 1;
          }
        }
        return { kind: "scalar", value: count };
      }
      case "COUNTA": {
        let count = 0;
        for (const arg of args) {
          const v = evalNode(arg, currentSheet);
          if (v.kind === "range") {
            iterateRange(v, (val, isBlank) => {
              if (!isBlank && val !== null && val !== "") count += 1;
            });
          } else if (!v.isBlank && v.value !== null && v.value !== "") {
            count += 1;
          }
        }
        return { kind: "scalar", value: count };
      }
      case "SUMPRODUCT": {
        if (args.length === 0) throw new EvalRuntimeError("#VALUE!", "SUMPRODUCT 至少需要 1 个参数");
        const matrices: number[][] = args.map((arg) => {
          const v = evalNode(arg, currentSheet);
          if (v.kind !== "range") return [coerceNumber(v)];
          const arr: number[] = [];
          iterateRange(v, (cellVal, isBlank) => {
            arr.push(!isBlank && typeof cellVal === "number" ? cellVal : 0);
          });
          return arr;
        });
        const len = matrices[0]!.length;
        if (matrices.some((m) => m.length !== len)) {
          throw new EvalRuntimeError("#VALUE!", "SUMPRODUCT 各区域长度不一致");
        }
        let sum = 0;
        for (let idx = 0; idx < len; idx += 1) {
          let prod = 1;
          for (const m of matrices) prod *= m[idx]!;
          sum += prod;
        }
        return { kind: "scalar", value: sum };
      }
      case "ABS": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "ABS 需要 1 个参数");
        return { kind: "scalar", value: Math.abs(coerceNumber(evalNode(args[0]!, currentSheet))) };
      }
      case "SQRT": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "SQRT 需要 1 个参数");
        const v = coerceNumber(evalNode(args[0]!, currentSheet));
        if (v < 0) throw new EvalRuntimeError("#VALUE!", "SQRT 参数不能为负数");
        return { kind: "scalar", value: Math.sqrt(v) };
      }
      case "INT": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "INT 需要 1 个参数");
        return { kind: "scalar", value: Math.floor(coerceNumber(evalNode(args[0]!, currentSheet))) };
      }
      case "MOD": {
        if (args.length !== 2) throw new EvalRuntimeError("#SYNTAX!", "MOD 需要 2 个参数");
        const n = coerceNumber(evalNode(args[0]!, currentSheet));
        const d = coerceNumber(evalNode(args[1]!, currentSheet));
        if (Math.abs(d) < 1e-15) throw new EvalRuntimeError("#DIV/0!", "MOD 除数为 0");
        return { kind: "scalar", value: n - d * Math.floor(n / d) };
      }
      case "POWER": {
        if (args.length !== 2) throw new EvalRuntimeError("#SYNTAX!", "POWER 需要 2 个参数");
        const base = coerceNumber(evalNode(args[0]!, currentSheet));
        const exp = coerceNumber(evalNode(args[1]!, currentSheet));
        const res = base ** exp;
        if (!Number.isFinite(res)) throw new EvalRuntimeError("#VALUE!", "POWER 结果无效");
        return { kind: "scalar", value: res };
      }
      case "ROUND":
      case "ROUNDUP":
      case "ROUNDDOWN": {
        if (args.length < 1 || args.length > 2) throw new EvalRuntimeError("#SYNTAX!", `${name} 需要 1~2 个参数`);
        const val = coerceNumber(evalNode(args[0]!, currentSheet));
        const digits = args[1] ? coerceNumber(evalNode(args[1], currentSheet)) : 0;
        const mode = name === "ROUND" ? "half-away" : name === "ROUNDUP" ? "up" : "down";
        return { kind: "scalar", value: roundWithMode(val, digits, mode) };
      }
      case "IF": {
        if (args.length < 2 || args.length > 3) throw new EvalRuntimeError("#SYNTAX!", "IF 需要 2~3 个参数");
        const cond = coerceBoolean(evalNode(args[0]!, currentSheet));
        if (cond) return evalNode(args[1]!, currentSheet);
        return args[2] ? evalNode(args[2], currentSheet) : { kind: "scalar", value: false };
      }
      case "IFS": {
        if (args.length < 2 || args.length % 2 !== 0) {
          throw new EvalRuntimeError("#SYNTAX!", "IFS 参数必须成对出现");
        }
        for (let i = 0; i < args.length; i += 2) {
          if (coerceBoolean(evalNode(args[i]!, currentSheet))) {
            return evalNode(args[i + 1]!, currentSheet);
          }
        }
        throw new EvalRuntimeError("#VALUE!", "IFS 无匹配分支");
      }
      case "IFERROR": {
        if (args.length !== 2) throw new EvalRuntimeError("#SYNTAX!", "IFERROR 需要 2 个参数");
        try {
          return evalNode(args[0]!, currentSheet);
        } catch (err) {
          if (err instanceof EvalRuntimeError) {
            return evalNode(args[1]!, currentSheet);
          }
          throw err;
        }
      }
      case "AND": {
        if (args.length === 0) throw new EvalRuntimeError("#SYNTAX!", "AND 至少需要 1 个参数");
        let result = true;
        for (const arg of args) {
          const v = evalNode(arg, currentSheet);
          if (v.kind === "range") {
            iterateRange(v, (val, isBlank) => {
              if (!isBlank && val !== null && val !== "") {
                if (!coerceBoolean({ kind: "scalar", value: val })) result = false;
              }
            });
          } else if (!coerceBoolean(v)) {
            result = false;
          }
        }
        return { kind: "scalar", value: result };
      }
      case "OR": {
        if (args.length === 0) throw new EvalRuntimeError("#SYNTAX!", "OR 至少需要 1 个参数");
        let result = false;
        for (const arg of args) {
          const v = evalNode(arg, currentSheet);
          if (v.kind === "range") {
            iterateRange(v, (val, isBlank) => {
              if (!isBlank && val !== null && val !== "") {
                if (coerceBoolean({ kind: "scalar", value: val })) result = true;
              }
            });
          } else if (coerceBoolean(v)) {
            result = true;
          }
        }
        return { kind: "scalar", value: result };
      }
      case "NOT": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "NOT 需要 1 个参数");
        return { kind: "scalar", value: !coerceBoolean(evalNode(args[0]!, currentSheet)) };
      }
      case "ISBLANK": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "ISBLANK 需要 1 个参数");
        const v = toScalar(evalNode(args[0]!, currentSheet));
        return { kind: "scalar", value: v.isBlank || v.value === null };
      }
      case "ISNUMBER": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "ISNUMBER 需要 1 个参数");
        const v = toScalar(evalNode(args[0]!, currentSheet));
        return { kind: "scalar", value: !v.isBlank && typeof v.value === "number" };
      }
      case "ISERROR": {
        if (args.length !== 1) throw new EvalRuntimeError("#SYNTAX!", "ISERROR 需要 1 个参数");
        try {
          evalNode(args[0]!, currentSheet);
          return { kind: "scalar", value: false };
        } catch (err) {
          if (err instanceof EvalRuntimeError) return { kind: "scalar", value: true };
          throw err;
        }
      }
      case "COUNTIF": {
        if (args.length !== 2) throw new EvalRuntimeError("#SYNTAX!", "COUNTIF 需要 2 个参数");
        const range = evalNode(args[0]!, currentSheet);
        if (range.kind !== "range") throw new EvalRuntimeError("#VALUE!", "COUNTIF 第 1 个参数必须是单元格区域");
        const criteria = toScalar(evalNode(args[1]!, currentSheet)).value;
        let count = 0;
        iterateRange(range, (val) => {
          if (matchesCriteria(val, criteria)) count += 1;
        });
        return { kind: "scalar", value: count };
      }
      case "SUMIF": {
        if (args.length < 2 || args.length > 3) throw new EvalRuntimeError("#SYNTAX!", "SUMIF 需要 2~3 个参数");
        const condRange = evalNode(args[0]!, currentSheet);
        if (condRange.kind !== "range") throw new EvalRuntimeError("#VALUE!", "SUMIF 第 1 个参数必须是单元格区域");
        const criteria = toScalar(evalNode(args[1]!, currentSheet)).value;
        const sumRangeNode = args[2] ? evalNode(args[2], currentSheet) : condRange;
        if (sumRangeNode.kind !== "range") throw new EvalRuntimeError("#VALUE!", "SUMIF 第 3 个参数必须是单元格区域");
        const sumRowStart = Math.min(sumRangeNode.startRow, sumRangeNode.endRow);
        const sumColStart = Math.min(sumRangeNode.startCol, sumRangeNode.endCol);
        const condRowStart = Math.min(condRange.startRow, condRange.endRow);
        const condColStart = Math.min(condRange.startCol, condRange.endCol);
        let sum = 0;
        iterateRange(condRange, (val, _blank, r, c) => {
          if (matchesCriteria(val, criteria)) {
            const sr = sumRowStart + (r - condRowStart);
            const sc = sumColStart + (c - condColStart);
            referencedCells.add(cellKey(sumRangeNode.sheetIndex, sr, sc));
            const target = evalCell({ sheetIndex: sumRangeNode.sheetIndex, row: sr, col: sc });
            if (!target.isBlank && typeof target.value === "number") sum += target.value;
          }
        });
        return { kind: "scalar", value: sum };
      }
      case "NPV": {
        if (args.length < 2) throw new EvalRuntimeError("#SYNTAX!", "NPV 至少需要利率和 1 期现金流");
        const rate = coerceNumber(evalNode(args[0]!, currentSheet));
        const flows = collectNumericArgs(args.slice(1), currentSheet);
        let npv = 0;
        for (let t = 0; t < flows.length; t += 1) {
          npv += flows[t]! / (1 + rate) ** (t + 1);
        }
        return { kind: "scalar", value: npv };
      }
      case "IRR": {
        if (args.length < 1 || args.length > 2) throw new EvalRuntimeError("#SYNTAX!", "IRR 需要 1~2 个参数");
        const flows = collectNumericArgs([args[0]!], currentSheet);
        const guess = args[1] ? coerceNumber(evalNode(args[1], currentSheet)) : 0.1;
        return { kind: "scalar", value: computeIrr(flows, guess) };
      }
      default:
        throw new EvalRuntimeError("#NAME?", `不支持或拼写错误的函数「${name}」`);
    }
  };

  // 全量触发所有公式格求值（去重重复报错）
  evaluatedSheets.forEach((sheet, sheetIndex) => {
    sheet.cells.forEach((row, rowIndex) => {
      row.forEach((cell, colIndex) => {
        if (cell.isFormula && !cell.error) {
          try {
            evalCell({ sheetIndex, row: rowIndex, col: colIndex });
          } catch {
            // 错误已写入 cell.error 与 errors 数组
          }
        }
      });
    });
  });

  // 按 sheetIndex / row / col 去重错误（避免被多个下游引用的故障格重复入列）
  const seenErr = new Set<string>();
  const dedupedErrors = errors.filter((err) => {
    const key = cellKey(err.sheetIndex, err.row, err.col);
    if (seenErr.has(key)) return false;
    seenErr.add(key);
    return true;
  });

  return {
    sheetNames,
    sheets: evaluatedSheets,
    errors: dedupedErrors,
    referencedCells,
  };
}

/** 消除十进制常见二进制浮点尾差（如 `0.1 + 0.2 = 0.30000000000000004`）。 */
function cleanFloatNoise(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return n;
  return Number(n.toPrecision(12));
}
