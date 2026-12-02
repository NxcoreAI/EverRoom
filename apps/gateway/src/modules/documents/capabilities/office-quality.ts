/**
 * Office 产物发出前确定性自检（office_create 的 html 输入侧）。
 *
 * 来源：fa-ts-eval（scripts/fa-ts-eval）对首份 FA-TS 产物的评估——55 条发现里
 * 最重要的几条（持股比例算术错误、已过期的估值节点/交割日、内部批注进对外正文、
 * 创始人身份证号明文、空占位符）全部是**不需要模型判断、正则/算术就能判**的。
 * 与其在产物发出后靠人工或 LLM 评审发现，不如在 office_create 入口就把它们算出来，
 * 随工具结果回给 Agent，由 Agent 按 SYSTEM.md「对外文件发出前自检」在回复里列明。
 *
 * 设计取舍：
 * - **只检查、不拦截**。检查器有假阳性（"说明："段在内部版是合法的；已过去的日期在
 *   历史归档文件里是正常的），硬拦会让 Agent 卡在重试循环里。硬约束落在回复结构
 *   （SYSTEM.md 要求"未核实"区必须列 fail 项），不在生成。
 * - **全部在 html 上做**，不解析 docx、不起子进程——packaged 环境零外部依赖。
 * - 严重度 1-5 与 fa-ts-eval rubric 对齐（1 可交付 / 3 需复核 / 4 不可发出 / 5 致命）。
 *   只回报 ≥3 的项，pass 不占 Agent 上下文。
 * - 不做"源材料忠实度"（需要 Room 材料，属 LLM judge 层）；只做文档内部可判定的事。
 */

export interface OfficeQualityFinding {
  /** 检查 id，与 fa-ts-eval checks/deterministic.py 对齐（DET-xx）或新增（OQ-xx）。 */
  checkId: string;
  severity: 1 | 2 | 3 | 4 | 5;
  message: string;
  /** 命中原文片段（≤120 字，敏感信息已脱敏），便于 Agent 直接定位修改。 */
  evidence: string[];
  remediation: string;
}

export interface OfficeQualityOptions {
  /** 时效检查基准日；默认今天。测试注入。 */
  today?: Date;
}

const SEVERITY_LABEL: Record<OfficeQualityFinding["severity"], string> = {
  1: "可交付", 2: "轻微", 3: "需复核", 4: "不可发出", 5: "致命",
};

const ID_NUMBER_RE = /\b(\d{6})(\d{8})(\d{3}[\dXx])\b/g;
const PLACEHOLDER_RE = /【[^】]*】/g;
const ANNOTATION_RE = /^(说明|注|备注|编者按)\s*[:：]/;
const STRATEGY_RE = /以规避|以避免|避免[^。；]{0,12}(否决|过度)|不作为第一回购责任人|对债权人(?:的)?影响|谈判(?:底牌|筹码)/;

function textOf(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|table|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function paragraphsOf(html: string): string[] {
  return textOf(html).split("\n").map((line) => line.trim()).filter(Boolean);
}

function maskIdNumbers(text: string): string {
  return text.replace(ID_NUMBER_RE, (_m, head: string, _mid: string, tail: string) => `${head}********${tail}`);
}

function clip(text: string, max = 120): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function toDate(y: string, m: string, d: string): Date | null {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmtDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- 各检查

/** DET-01：空占位符【 】既没填又无"待确认"清单兜底。 */
function checkEmptyPlaceholders(paragraphs: string[]): OfficeQualityFinding[] {
  const empties: string[] = [];
  for (const p of paragraphs) {
    for (const m of p.matchAll(PLACEHOLDER_RE)) {
      if (m[0].replace(/[【】\s]/g, "") === "") empties.push(p);
    }
  }
  if (empties.length === 0) return [];
  const hasChecklist = paragraphs.some((p) => /待确认|待核实|待补充|待填/.test(p));
  const critical = empties.filter((p) => /投资总额|估值|补偿|回购|持股|金额/.test(p)).length;
  const severity: OfficeQualityFinding["severity"] = hasChecklist ? 3 : critical > 0 ? 4 : 3;
  return [{
    checkId: "DET-01",
    severity,
    message: `${empties.length} 处空占位符【 】未填写${critical > 0 ? `（${critical} 处在投资额/估值/补偿等关键数字位置）` : ""}${hasChecklist ? "" : "，且全文无「待确认」清单兜底"}`,
    evidence: [...new Set(empties)].map((p) => clip(maskIdNumbers(p))),
    remediation: "填入数值；或改为明确的【待定】并保证该项出现在文末待确认清单中",
  }];
}

/** DET-03：持股比例 = 投资额 ÷ 投后估值；投前 = 投后 − 投资额。 */
function checkArithmetic(text: string): OfficeQualityFinding[] {
  const findings: OfficeQualityFinding[] = [];
  const wan = (s: string | undefined) => s ? Number(s.replace(/[,，]/g, "")) : NaN;
  const inv = text.match(/投资总额为?人民币\s*【?([\d,，]+(?:\.\d+)?)】?\s*万/);
  const post = text.match(/投后估值为?人民币\s*【?([\d,，]+(?:\.\d+)?)】?\s*万/);
  const pct = text.match(/持股比例约为?\s*【?([\d.]+)%】?/);
  const pre = text.match(/投前估值约?\s*【?([\d,，]+(?:\.\d+)?)】?\s*万/);
  if (inv && post && pct) {
    const i = wan(inv[1]); const po = wan(post[1]); const pc = Number(pct[1]);
    const calc = (i / po) * 100;
    if (Math.abs(calc - pc) > 0.05) {
      findings.push({
        checkId: "DET-03",
        severity: 4,
        message: `持股比例算术错误：${i}÷${po}=${calc.toFixed(2)}%，文档写 ${pc}%`,
        evidence: [clip(text.slice(Math.max(0, text.indexOf(pct[0]) - 40), text.indexOf(pct[0]) + pct[0].length + 10))],
        remediation: `改为约 ${calc.toFixed(2)}%（或按最终估值口径重算），并同步修正依赖该比例的补偿上限等数字`,
      });
    }
    if (pre) {
      const pr = wan(pre[1]);
      if (Math.abs(po - i - pr) > 1) {
        findings.push({
          checkId: "DET-03",
          severity: 4,
          message: `投前估值错误：投后 ${po} − 投资 ${i} = ${po - i}，文档写 ${pr}`,
          evidence: [clip(pre[0])],
          remediation: `投前估值改为 ${po - i}`,
        });
      }
    }
  }
  return findings;
}

/** DET-04：以今天为基准，已过去的截止日 / 估值调整节点仍作活条款。 */
function checkTemporal(paragraphs: string[], today: Date): OfficeQualityFinding[] {
  const findings: OfficeQualityFinding[] = [];
  const staleConditions: string[] = [];
  const pastDeadlines: string[] = [];
  for (const p of paragraphs) {
    for (const m of p.matchAll(/若[^。；]*?(?:晚于|之后|前)[^。；]*?(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) {
      const d = toDate(m[1] ?? "", m[2] ?? "", m[3] ?? "");
      if (d && d < today) staleConditions.push(clip(p));
    }
    for (const m of p.matchAll(/于\s*【?(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日】?[^。；]{0,8}前/g)) {
      const d = toDate(m[1] ?? "", m[2] ?? "", m[3] ?? "");
      if (d && d < today) pastDeadlines.push(clip(p));
    }
  }
  if (staleConditions.length) {
    findings.push({
      checkId: "DET-04",
      severity: 4,
      message: `${staleConditions.length} 处「若…<日期>」条件句的日期节点已早于今天（${fmtDate(today)}），条件已恒定，却仍写成活条款`,
      evidence: staleConditions,
      remediation: "按当前时间表重设节点，或删除该条件机制；若为历史归档请在回复中说明",
    });
  }
  if (pastDeadlines.length) {
    findings.push({
      checkId: "DET-04",
      severity: 4,
      message: `${pastDeadlines.length} 处截止日已早于今天（${fmtDate(today)}）`,
      evidence: pastDeadlines,
      remediation: "改为晚于今天的具体日期，或改为相对期限（「签署后 N 日内」）",
    });
  }
  return findings;
}

/** DET-05：解释修改理由的"说明"段 + 身份证号明文。 */
function checkAnnotationAndSensitive(paragraphs: string[]): OfficeQualityFinding[] {
  const findings: OfficeQualityFinding[] = [];
  const annotated = paragraphs.filter((p) => ANNOTATION_RE.test(p));
  const strategic = annotated.filter((p) => STRATEGY_RE.test(p));
  if (strategic.length) {
    findings.push({
      checkId: "DET-05",
      severity: 4,
      message: `${strategic.length} 处「说明」段解释了我方修改理由/谈判策略，若文件对外发出会暴露底牌`,
      evidence: strategic.map((p) => clip(p)),
      remediation: "对外版删除说明段（移到回复或内部备忘录）；若本文件是内部版请在回复中说明",
    });
  } else if (annotated.length) {
    findings.push({
      checkId: "DET-05",
      severity: 3,
      message: `${annotated.length} 处解释性「说明」段`,
      evidence: annotated.map((p) => clip(p)),
      remediation: "确认文件定位：对外版删除，内部版保留",
    });
  }
  const sensitive = paragraphs.filter((p) => ID_NUMBER_RE.test(p));
  ID_NUMBER_RE.lastIndex = 0;
  if (sensitive.length) {
    findings.push({
      checkId: "DET-05",
      severity: 4,
      message: `${sensitive.length} 处含 18 位身份证号明文`,
      evidence: sensitive.map((p) => clip(maskIdNumbers(p))),
      remediation: "对外版脱敏（前 6 后 4）或删除；TS/BP 阶段通常非必需",
    });
  }
  return findings;
}

/** DET-06：表格每行列数一致、无全空行。 */
function checkTables(html: string): OfficeQualityFinding[] {
  const out: OfficeQualityFinding[] = [];
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  const bad: string[] = [];
  const emptyRows: string[] = [];
  tables.forEach((table, ti) => {
    const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    const counts = rows.map((r) => (r.match(/<t[dh]\b/gi) ?? []).length);
    if (new Set(counts).size > 1) bad.push(`表${ti + 1} 各行列数 ${counts.join("/")}`);
    rows.forEach((r, ri) => {
      if (textOf(r).trim() === "") emptyRows.push(`表${ti + 1} 第${ri + 1}行`);
    });
  });
  if (bad.length) {
    out.push({ checkId: "DET-06", severity: 4, message: `${bad.length} 张表格列数不一致`, evidence: bad, remediation: "补齐缺的单元格或删除多余单元格" });
  }
  if (emptyRows.length) {
    out.push({ checkId: "DET-06", severity: 3, message: "表格含全空行", evidence: emptyRows, remediation: "删除空行" });
  }
  return out;
}

/** DET-07：正文只允许一个 h1（文档标题由 title 字段提供），不跳级。 */
function checkHeadings(html: string): OfficeQualityFinding[] {
  const levels = [...html.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
  const out: OfficeQualityFinding[] = [];
  const h1 = levels.filter((l) => l === 1).length;
  if (h1 > 1) {
    out.push({ checkId: "DET-07", severity: 3, message: `正文出现 ${h1} 个 h1（title 字段已是文档标题，正文主章节应从 h2 开始）`, evidence: [], remediation: "把正文的 h1 降为 h2，层级依次下移" });
  }
  let prev = 0;
  const skips: string[] = [];
  for (const l of levels) {
    if (prev && l > prev + 1) skips.push(`h${prev}→h${l}`);
    prev = l;
  }
  if (skips.length) {
    out.push({ checkId: "DET-07", severity: 3, message: `标题跳级：${[...new Set(skips)].join("、")}`, evidence: [], remediation: "补齐中间层级或下移标题" });
  }
  return out;
}

/** DET-09：投资方/目标公司称谓统一；被引用的概念（视同清算事件）是否有定义。 */
function checkTerminology(text: string): OfficeQualityFinding[] {
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  const investorVariants = [["投资方", /投资方/g], ["投资人", /投资人/g]].filter(([, re]) => count(re as RegExp) > 0);
  const out: OfficeQualityFinding[] = [];
  if (investorVariants.length > 1) {
    out.push({
      checkId: "DET-09",
      severity: 2,
      message: `投资方称谓混用：${investorVariants.map(([k, re]) => `${k}×${count(re as RegExp)}`).join("，")}`,
      evidence: [],
      remediation: "统一为一个称谓",
    });
  }
  if (/视同清算/.test(text) && !/视同清算[^。]{0,20}(?:是指|指|定义|包括)/.test(text)) {
    out.push({
      checkId: "DET-09",
      severity: 3,
      message: "「视同清算事件」被引用但全文未定义，该部分优先清算权不可执行",
      evidence: [],
      remediation: "在优先清算权中定义（并购/控制权变更/主要资产出售/合并等），或删去该表述",
    });
  }
  return out;
}

// ---------------------------------------------------------------- 入口

/** 对 office_create 的 html 做发出前自检；只返回 severity ≥ 3 的项（pass 不占上下文）。 */
export function inspectOfficeHtml(html: string, options: OfficeQualityOptions = {}): OfficeQualityFinding[] {
  const today = options.today ?? new Date();
  today.setUTCHours(0, 0, 0, 0);
  const text = textOf(html);
  const paragraphs = paragraphsOf(html);
  const all = [
    ...checkEmptyPlaceholders(paragraphs),
    ...checkArithmetic(text),
    ...checkTemporal(paragraphs, today),
    ...checkAnnotationAndSensitive(paragraphs),
    ...checkTables(html),
    ...checkHeadings(html),
    ...checkTerminology(text),
  ];
  return all.filter((f) => f.severity >= 3).sort((a, b) => b.severity - a.severity);
}

/** 给 Agent 看的一句话摘要（放进 success().hint）。 */
export function summarizeFindings(findings: OfficeQualityFinding[]): string {
  const worst = findings[0]?.severity;
  if (worst === undefined) return "";
  const head = worst >= 4 ? "发出前必须处理" : "建议复核";
  return `${head}（${SEVERITY_LABEL[worst]}）：` + findings.map((f) => `[${f.checkId}] ${f.message}`).join("；");
}
