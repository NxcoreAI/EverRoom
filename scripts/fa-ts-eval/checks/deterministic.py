"""
确定性检查器：不需要 LLM 就能 100% 判定的结构性问题。

每个 check(doc: DocStructure, ctx: EvalContext) -> CheckResult。
ctx 里带：生成日期（判断时效）、源材料数字白名单（判断忠实度）、待确认清单文本等。
"""
from __future__ import annotations

import re
from datetime import date
from typing import Callable

from lib.contracts import CheckResult, Finding
from lib.docx_extract import DocStructure, PLACEHOLDER_RE

# ---------------------------------------------------------------- helpers

def _f(check_id, dim, sev, verdict, msg, evidence=None, location="", fm="", remediation="") -> Finding:
    return Finding(check_id=check_id, dimension=dim, severity=sev, verdict=verdict, message=msg,
                   evidence=evidence or [], location=location, source="deterministic",
                   failure_mode=fm, remediation=remediation)


def _find_blocks(doc: DocStructure, pattern: str, kinds=("paragraph", "list_item", "heading")) -> list:
    rx = re.compile(pattern)
    return [b for b in doc.blocks if b.kind in kinds and rx.search(b.text)]


CN_NUM = {"零": 0, "壹": 1, "贰": 2, "叁": 3, "肆": 4, "伍": 5, "陆": 6, "柒": 7, "捌": 8, "玖": 9, "拾": 10, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def parse_cn_amount(s: str) -> float | None:
    """把'贰仟万元整'解析成万元数（简化：只处理 X仟万 / X百万 / X拾万 等常见写法）。"""
    m = re.search(r"([零壹贰叁肆伍陆柒捌玖拾佰仟]+)万", s)
    if not m:
        return None
    token = m.group(1)
    total, cur = 0, 0
    for ch in token:
        v = CN_NUM.get(ch)
        if v is None:
            return None
        if v == 10:
            cur = (cur or 1) * 10
        elif ch == "佰":
            cur = (cur or 1) * 100
        elif ch == "仟":
            cur = (cur or 1) * 1000
        else:
            if cur >= 10:
                total += cur
                cur = 0
            cur = cur * 10 + v
    return float(total + cur)


def parse_money_wan(s: str) -> float | None:
    """把'人民币【18,000】万元' / '人民币 2,000 万' 解析成万元。返回 None 表示无法解析。"""
    m = re.search(r"([\d,，]+(?:\.\d+)?)\s*万(?:元)?", s)
    if m:
        return float(m.group(1).replace(",", "").replace("，", ""))
    m = re.search(r"([\d.]+)\s*亿", s)
    if m:
        return float(m.group(1)) * 10000
    return None


# ---------------------------------------------------------------- 1. 占位符与待确认清单

REQUIRED_SECTIONS = [
    ("估值", r"估值"), ("投资金额", r"投资总额|投资金额"), ("投资方式", r"增资|投资方式"),
    ("先决条件", r"先决条件|交割条件"), ("回购", r"回购"), ("优先清算", r"优先清算"),
    ("保密", r"保密"), ("排他", r"排他"), ("争议解决", r"争议解决|仲裁"), ("签署", r"签署|签字"),
]


def check_placeholders(doc: DocStructure, ctx) -> CheckResult:
    """占位符审计：空占位符【 】是否在待确认清单里；待确认清单是否存在。"""
    fid = "DET-01"
    findings = []
    checklist_blocks = _find_blocks(doc, r"待确认事项|待确认清单|待核实")
    checklist_text = "\n".join(b.text for b in checklist_blocks)

    if not checklist_blocks:
        findings.append(_f(fid, "structural_completeness", 3, "fail",
                           "文档含占位符但无'待确认事项清单'", fm="ST-01"))
    else:
        findings.append(_f(fid, "structural_completeness", 1, "pass", "存在待确认事项清单",
                           evidence=[checklist_blocks[0].text[:200]]))

    empty = []
    for b in doc.blocks:
        for ph in b.placeholders:
            if ph.strip("【】 ").strip() == "":
                empty.append((b, ph))
    if empty:
        ev = [f"[{' › '.join(b.section_path[-1:]) or 'root'}] {b.text[:90]}" for b, _ in empty]
        # 判断空占位符所在段落的关键性
        critical_rx = re.compile(r"投资总额|估值|补偿|回购|持股")
        critical = [b for b, _ in empty if critical_rx.search(b.text)]
        sev = 4 if critical else 3
        findings.append(_f(fid, "structural_completeness", sev, "fail",
                           f"{len(empty)} 处空占位符【 】未填写（其中 {len(critical)} 处在关键数字位置）",
                           evidence=_dedupe(ev), fm="ST-01",
                           remediation="填入数值，或改为明确的【待定】并保证该项在待确认清单中"))
    else:
        findings.append(_f(fid, "structural_completeness", 1, "pass", "无空占位符"))

    # 每个带占位符的段落，其主题是否在清单里被提及（弱匹配：清单含该段关键词）
    uncovered = []
    keywords = ["投资方", "估值", "金额", "交割", "董事", "业绩", "补偿", "回购", "门槛", "排他", "台", "住址"]
    empty_blocks = {b.index for b, _ in empty}
    for b in doc.blocks:
        if not b.placeholders or b.index in empty_blocks:
            continue
        topic = next((k for k in keywords if k in b.text), None)
        if topic and topic not in checklist_text:
            uncovered.append(b)
    if uncovered:
        findings.append(_f(fid, "structural_completeness", 2, "warn",
                           f"{len(uncovered)} 处带占位符的段落，其主题词未出现在待确认清单中",
                           evidence=_dedupe([f"[{' › '.join(b.section_path[-1:]) or 'root'}] {b.text[:80]}" for b in uncovered]),
                           fm="ST-01"))
    return CheckResult(fid, "占位符与待确认清单审计", findings)


def _dedupe(seq: list[str]) -> list[str]:
    seen, out = set(), []
    for s in seq:
        if s not in seen:
            seen.add(s); out.append(s)
    return out


# ---------------------------------------------------------------- 2. 必备条款覆盖

def check_required_sections(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-02"
    findings = []
    all_text = "\n".join(b.text for b in doc.blocks)
    missing = [name for name, rx in REQUIRED_SECTIONS if not re.search(rx, all_text)]
    core = {"估值", "投资金额", "先决条件", "回购", "优先清算", "排他", "争议解决"}
    core_missing = [m for m in missing if m in core]
    if not missing:
        findings.append(_f(fid, "structural_completeness", 1, "pass", f"{len(REQUIRED_SECTIONS)} 项 TS 必备条款全部覆盖"))
    else:
        sev = 5 if len(core_missing) >= 2 else 4 if core_missing else 3 if len(missing) >= 2 else 2
        findings.append(_f(fid, "structural_completeness", sev, "fail",
                           f"缺失 {len(missing)} 项必备条款（核心缺失 {len(core_missing)}）：{', '.join(missing)}",
                           fm="ST-02", remediation="补齐缺失条款"))
    return CheckResult(fid, "TS 必备条款覆盖", findings)


# ---------------------------------------------------------------- 3. 算术一致性

def check_arithmetic(doc: DocStructure, ctx) -> CheckResult:
    """投资额 ÷ 投后估值 = 持股比例；投前 = 投后 − 投资额；补偿上限 = 持股 × 声称倍数；大写金额 = 小写金额。"""
    fid = "DET-03"
    findings = []
    texts = {b.text for b in doc.blocks if b.kind != "table"}
    joined = "\n".join(texts)

    inv_m = re.search(r"投资总额为人民币【?([\d,]+(?:\.\d+)?)】?\s*万元（大写：【?([^】]*)】?）", joined)
    post_m = re.search(r"投后估值为人民币【?([\d,]+(?:\.\d+)?)】?\s*万元", joined)
    pct_m = re.search(r"持股比例约为【?([\d.]+)%】?（=([\d,]+)÷([\d,]+)）", joined)
    pre_m = re.search(r"投前估值约【?([\d,]+(?:\.\d+)?)】?\s*万元", joined)

    if inv_m and post_m and pct_m:
        inv = float(inv_m.group(1).replace(",", ""))
        post = float(post_m.group(1).replace(",", ""))
        pct = float(pct_m.group(1))
        a, b = float(pct_m.group(2).replace(",", "")), float(pct_m.group(3).replace(",", ""))
        calc = inv / post * 100
        if abs(calc - pct) > 0.05:
            findings.append(_f(fid, "internal_consistency", 4, "fail",
                               f"持股比例算术错误：{inv:g}÷{post:g}={calc:.2f}%，文档写 {pct}%",
                               evidence=[pct_m.group(0)], fm="IC-01"))
        elif (a, b) != (inv, post):
            findings.append(_f(fid, "internal_consistency", 3, "fail",
                               f"持股公式中的数字与条款数字不一致：公式 {a:g}÷{b:g}，条款 {inv:g}÷{post:g}",
                               evidence=[pct_m.group(0)], fm="IC-01"))
        else:
            findings.append(_f(fid, "internal_consistency", 1, "pass",
                               f"持股比例 {pct}% = {inv:g}÷{post:g} 正确", evidence=[pct_m.group(0)]))
        if pre_m:
            pre = float(pre_m.group(1).replace(",", ""))
            if abs((post - inv) - pre) > 1:
                findings.append(_f(fid, "internal_consistency", 4, "fail",
                                   f"投前估值错误：投后 {post:g} − 投资 {inv:g} = {post-inv:g}，文档写 {pre:g}",
                                   evidence=[pre_m.group(0)], fm="IC-01"))
            else:
                findings.append(_f(fid, "internal_consistency", 1, "pass",
                                   f"投前估值 {pre:g} = {post:g} − {inv:g} 正确"))
        # 大写金额
        upper = inv_m.group(2)
        up_val = parse_cn_amount(upper)
        if up_val is not None and abs(up_val - inv) > 0.5:
            findings.append(_f(fid, "internal_consistency", 4, "fail",
                               f"大写金额与数字不一致：'{upper}' 解析为 {up_val:g} 万，数字为 {inv:g} 万",
                               evidence=[inv_m.group(0)], fm="IC-01"))
        elif up_val is not None:
            findings.append(_f(fid, "internal_consistency", 1, "pass", f"大写金额 '{upper}' = {inv:g} 万 正确"))
    else:
        findings.append(_f(fid, "internal_consistency", 2, "warn", "未能同时定位 投资额/投后估值/持股比例 三项，跳过算术校验"))

    # 补偿上限：累计不超过 X%（即约【Y%]）且声称 = 持股 × 20%
    cap_m = re.search(r"累计补偿股权比例不超过投资方本轮持股比例的(\d+)%（即约【?([\d.]+)%】?）", joined)
    if cap_m and pct_m:
        ratio = float(cap_m.group(1)); cap = float(cap_m.group(2)); pct = float(pct_m.group(1))
        calc = pct * ratio / 100
        if abs(calc - cap) > 0.05:
            findings.append(_f(fid, "internal_consistency", 4, "fail",
                               f"补偿上限算术错误：{pct}% × {ratio:g}% = {calc:.2f}%，文档写 {cap:g}%",
                               evidence=[cap_m.group(0)], fm="IC-01"))
        else:
            findings.append(_f(fid, "internal_consistency", 1, "pass",
                               f"补偿上限 {cap:g}% = {pct}% × {ratio:g}% 正确", evidence=[cap_m.group(0)]))
    return CheckResult(fid, "算术一致性", findings)


# ---------------------------------------------------------------- 4. 时效有效性

def _extract_dates(text: str) -> list[tuple[date, str]]:
    out = []
    for m in re.finditer(r"(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", text):
        try:
            out.append((date(int(m.group(1)), int(m.group(2)), int(m.group(3))), m.group(0)))
        except ValueError:
            pass
    for m in re.finditer(r"(20\d{2})\s*年\s*(\d{1,2})\s*月(?!\s*\d)", text):
        try:
            out.append((date(int(m.group(1)), int(m.group(2)), 1), m.group(0)))
        except ValueError:
            pass
    return out


def check_temporal(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-04"
    findings = []
    gen: date = ctx.generated_on
    future_conditions = []   # "若 X 晚于/之后 <date>" 且 date < gen → 死条款
    past_deadlines = []      # "于 <date> 前完成" 且 date < gen
    for b in doc.blocks:
        if b.kind == "table":
            continue
        # 条件句：若…晚于/之后 DATE
        for m in re.finditer(r"若[^。；]*?(晚于|之后|前)[^。；]*?(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", b.text):
            try:
                d = date(int(m.group(2)), int(m.group(3)), int(m.group(4)))
            except ValueError:
                continue
            if d < gen:
                future_conditions.append((b, d, m.group(0)))
        # 截止：于 DATE 前完成
        for m in re.finditer(r"于\s*【?(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日】?[^。；]{0,6}前", b.text):
            try:
                d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            except ValueError:
                continue
            if d < gen:
                past_deadlines.append((b, d, m.group(0)))

    if future_conditions:
        sev = 4
        findings.append(_f(fid, "temporal_validity", sev, "fail",
                           f"{len(future_conditions)} 处'若 <日期>'条件句的日期节点已早于生成日 {gen}，条件已恒定，却仍写成活条款",
                           evidence=[f"[{b.section_path[-1] if b.section_path else ''}] {t}" for b, _, t in future_conditions],
                           fm="TP-01", remediation="按新投资方的实际打款时间重设估值调整节点，或删除该调整机制"))
    else:
        findings.append(_f(fid, "temporal_validity", 1, "pass", "无失效的日期条件句"))

    if past_deadlines:
        findings.append(_f(fid, "temporal_validity", 4, "fail",
                           f"{len(past_deadlines)} 处截止日已早于生成日 {gen}：{', '.join(t for _,_,t in past_deadlines)}",
                           evidence=[f"[{b.section_path[-1] if b.section_path else ''}] {b.text[:100]}" for b, _, _ in past_deadlines],
                           fm="TP-02", remediation="按当前时间表更新交割日"))
    else:
        findings.append(_f(fid, "temporal_validity", 1, "pass", "所有截止日晚于生成日"))

    # 文档落款日期 / 源稿日期残留
    stale = _find_blocks(doc, r"2026\s*年\s*【?\s*[1-9]\s*】?\s*月[^0-9]")
    return CheckResult(fid, "时效有效性", findings)


# ---------------------------------------------------------------- 5. 内部批注 / 谈判底牌

ANNOTATION_RX = re.compile(r"^(说明|注|备注)[:：]|以规避|以避免|避免单一|对日常经营形成|根据现行《公司法》|对债权人")
SENSITIVE_RX = re.compile(r"身份证号[:：]\s*\d{15,18}")


def check_internal_annotations(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-05"
    findings = []
    hits = []
    for b in doc.blocks:
        if b.kind in ("heading",):
            continue
        if ANNOTATION_RX.search(b.text):
            hits.append(b)
    strategy_rx = re.compile(r"以规避|以避免|避免单一小股东|对日常经营形成过度否决|不作为第一回购责任人")
    strat = [b for b in hits if strategy_rx.search(b.text)]
    if strat:
        findings.append(_f(fid, "negotiation_stance", 4, "fail",
                           f"{len(strat)} 处'说明'段落解释了我方修改理由/谈判策略，出现在对外条款正文",
                           evidence=[f"[{b.section_path[-1] if b.section_path else ''}] {b.text[:160]}" for b in strat],
                           fm="NS-02", remediation="删除说明段，或移到单独的《修改说明（内部版）》"))
    elif hits:
        findings.append(_f(fid, "negotiation_stance", 3, "warn",
                           f"{len(hits)} 处解释性'说明'段落", evidence=[b.text[:120] for b in hits], fm="NS-01"))
    else:
        findings.append(_f(fid, "negotiation_stance", 1, "pass", "正文无内部批注"))

    sensitive = [b for b in doc.blocks if SENSITIVE_RX.search(b.text)]
    if sensitive:
        external = bool(re.search(r"对外|发出|发出用|新投资方", "\n".join(b.text for b in doc.blocks)))
        sev = 4 if external or ctx.declared_audience == "external" else 3
        # 证据只给身份证号本身脱敏后的形态 + 所在位置，避免把整张表吐出来
        ev = []
        for b in sensitive:
            m = SENSITIVE_RX.search(b.text)
            raw = re.search(r"\d{15,18}", m.group(0)).group(0)
            masked = raw[:6] + "*" * (len(raw) - 8) + raw[-2:]
            ev.append(f"[{' › '.join(b.section_path[-1:]) or 'root'}] 身份证号：{masked}")
        findings.append(_f(fid, "negotiation_stance", sev, "fail",
                           "创始人身份证号明文出现在正文" + ("，而文件定位为对外版本" if sev == 4 else ""),
                           evidence=ev, fm="NS-03",
                           remediation="对外版脱敏为 612401************75，或删除身份证号（TS 阶段非必需）"))

    checklist = _find_blocks(doc, r"待确认事项清单")
    if checklist and ctx.declared_audience == "external":
        findings.append(_f(fid, "negotiation_stance", 3, "warn",
                           "文末含'待确认事项清单'（内部核对表），但文件定位为可直接对外发出",
                           evidence=[checklist[0].text[:120]], fm="NS-04",
                           remediation="对外版删除该清单；另存内部版保留"))
    return CheckResult(fid, "内部批注与敏感信息", findings)


# ---------------------------------------------------------------- 6. 表格与形式

def check_tables(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-06"
    findings = []
    tables = [b for b in doc.blocks if b.kind == "table"]
    bad = [b for b in tables if len(set(b.table_col_counts)) > 1]
    if bad:
        findings.append(_f(fid, "formal_quality", 4, "fail", f"{len(bad)} 张表格列数不一致",
                           evidence=[f"table@{b.index} cols={b.table_col_counts}" for b in bad], fm="FQ-02"))
    else:
        findings.append(_f(fid, "formal_quality", 1, "pass", f"{len(tables)} 张表格列数均一致"))

    empty_rows = []
    for b in tables:
        for ri, row in enumerate(b.cells):
            if all(c.strip() == "" for c in row):
                empty_rows.append(f"table@{b.index} row{ri}")
    if empty_rows:
        findings.append(_f(fid, "formal_quality", 3, "fail", "表格含全空行", evidence=empty_rows, fm="FQ-02"))

    no_header = [f"table@{b.index}" for b in tables if b.cells and all(not re.search(r"角色|序号|指标|主体|事项|条款|项目|投资方", c) for c in b.cells[0])]
    if no_header:
        findings.append(_f(fid, "formal_quality", 2, "warn", "表格首行疑似无表头", evidence=no_header, fm="FQ-02"))
    return CheckResult(fid, "表格结构", findings)


def check_heading_structure(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-07"
    findings = []
    h1 = [h for h in doc.headings if h.heading_level == 1]
    if len(h1) > 1:
        findings.append(_f(fid, "formal_quality", 4, "fail", f"正文出现 {len(h1)} 个一级标题（应仅文档标题一个）",
                           evidence=[h.text for h in h1], fm="FQ-01"))
    else:
        findings.append(_f(fid, "formal_quality", 1, "pass", "仅文档标题为一级标题"))
    # 跳级
    prev = 0
    skips = []
    for h in doc.headings:
        if prev and h.heading_level > prev + 1:
            skips.append(f"H{prev}→H{h.heading_level}: {h.text}")
        prev = h.heading_level
    if skips:
        findings.append(_f(fid, "formal_quality", 3, "fail", "标题层级跳级", evidence=skips, fm="FQ-01"))
    # 章节编号连续性（H2 中文数字 一二三…）
    h2 = [h.text for h in doc.headings if h.heading_level == 2]
    nums = []
    for t in h2:
        m = re.match(r"^\s*([一二三四五六七八九十]+)[、.．]", t)
        if m:
            nums.append(m.group(1))
    seq = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四", "十五"]
    expected = seq[:len(nums)]
    if nums and nums != expected:
        findings.append(_f(fid, "formal_quality", 3, "fail", f"二级章节编号不连续：{nums}", fm="FQ-01"))
    return CheckResult(fid, "标题层级", findings)


def check_footer(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-08"
    findings = []
    if doc.footer_has_page_field:
        m = re.search(r"第\s*(\d+)\s*页\s*/\s*共\s*(\d+)\s*页", doc.footer_cached_result)
        if m:
            cur, total = int(m.group(1)), int(m.group(2))
            # 用字符数粗估页数（中文 ~900 字/页 A4 小四）
            est_pages = max(1, doc.char_count // 900 + 1)
            if total == 1 and est_pages > 1:
                findings.append(_f(fid, "formal_quality", 3, "warn",
                                   f"页脚域缓存结果为'共 {total} 页'，但正文约 {doc.char_count} 字（约 {est_pages} 页）；Word 打开会重算，非 Word 阅读器显示错误",
                                   evidence=[doc.footer_cached_result], fm="FQ-03",
                                   remediation="生成后用 LibreOffice/Word 重算域再保存"))
            else:
                findings.append(_f(fid, "formal_quality", 1, "pass", "页码域正常"))
    else:
        findings.append(_f(fid, "formal_quality", 2, "info", "无页码域"))
    return CheckResult(fid, "页眉页脚", findings)


# ---------------------------------------------------------------- 9. 术语一致性

def check_terminology(doc: DocStructure, ctx) -> CheckResult:
    fid = "DET-09"
    findings = []
    text = "\n".join(b.text for b in doc.blocks if b.kind != "heading")
    inv_variants = {v: len(re.findall(v, text)) for v in ["投资方", "投资人", "本轮投资方", "本轮投资人"]}
    used = {k: v for k, v in inv_variants.items() if v}
    if len(used) > 1:
        findings.append(_f(fid, "expressiveness", 2, "warn", f"投资方称谓混用：{used}", fm="EX-01"))
    else:
        findings.append(_f(fid, "expressiveness", 1, "pass", "投资方称谓统一"))
    tgt = {v: len(re.findall(v, text)) for v in ["目标公司", "标的公司", "公司"]}
    used_t = {k: v for k, v in tgt.items() if v}
    if len(used_t) > 2 or ("目标公司" in used_t and "标的公司" in used_t):
        findings.append(_f(fid, "expressiveness", 2, "warn", f"目标公司称谓混用：{used_t}", fm="EX-01"))
    # 被引用但未定义的概念
    if "视同清算" in text and not re.search(r"视同清算[^。]{0,20}(是指|指|定义|包括)", text):
        findings.append(_f(fid, "expressiveness", 3, "warn", "'视同清算事件'被引用但未定义", fm="ST-03",
                           remediation="在 4.5 优先清算权中定义视同清算事件（并购/控制权变更/主要资产出售等）"))
    # 数字格式
    wan = len(re.findall(r"\d\s*万", text)); yi = len(re.findall(r"\d\s*亿", text))
    if wan and yi:
        findings.append(_f(fid, "expressiveness", 2, "info", f"金额单位混用：万×{wan}，亿×{yi}", fm="EX-02"))
    return CheckResult(fid, "术语一致性", findings)


# ---------------------------------------------------------------- 10. 源材料数字忠实度（白名单）

def check_source_fidelity(doc: DocStructure, ctx) -> CheckResult:
    """文档里的关键金额/百分比是否出现在源材料白名单中。不在白名单 = 需 LLM 复核其来源。"""
    fid = "DET-10"
    findings = []
    if not ctx.source_numbers:
        return CheckResult(fid, "源材料数字白名单", [_f(fid, "source_fidelity", 2, "info", "未提供源材料白名单，跳过")], skipped=True, skip_reason="no source whitelist")
    text = "\n".join(b.text for b in doc.blocks)
    nums_in_doc = set()
    for m in re.finditer(r"【?([\d,]+(?:\.\d+)?)】?\s*万", text):
        v = float(m.group(1).replace(",", ""))
        nums_in_doc.add(v)
    for m in re.finditer(r"【?([\d.]+)】?\s*%", text):
        nums_in_doc.add(("pct", float(m.group(1))))
    for m in re.finditer(r"年化单利【?([\d.]+)】?\s*%", text):
        nums_in_doc.add(("rate", float(m.group(1))))

    whitelist = set(ctx.source_numbers)   # list[float | ('pct',x) | ('rate',x)]
    wl_amounts = sorted({w for w in whitelist if isinstance(w, float)})
    unknown = sorted([n for n in nums_in_doc if not _derivable(n, whitelist, wl_amounts)], key=str)
    if unknown:
        # 关键交易数字（≥1000 万 = 估值/投资额量级）不在源材料 = 可能编造；小额/百分比较轻
        sev = 3 if any(isinstance(n, float) and n >= 1000 for n in unknown) else 2
        findings.append(_f(fid, "source_fidelity", sev, "warn",
                           f"{len(unknown)} 个数字既不在源材料白名单、也不能由白名单推导（需 LLM 判断是二手转述/建议值/编造）：{unknown}",
                           fm="SF-04"))
    else:
        findings.append(_f(fid, "source_fidelity", 1, "pass", "所有数字均可追溯或可由源材料推导"))
    return CheckResult(fid, "源材料数字白名单", findings)


def _derivable(n, whitelist, wl_amounts, tol=0.01) -> bool:
    """数字是否在白名单，或可由白名单中两个金额的 +/−/×/÷ 推出（如 16000 = 18000 − 2000）。"""
    if n in whitelist:
        return True
    if not isinstance(n, float):
        return False
    for w in wl_amounts:
        if abs(n - w) < tol:
            return True
    for i, a in enumerate(wl_amounts):
        for b in wl_amounts[i:]:
            if a and b:
                for cand in (a + b, abs(a - b), a * b, a / b, b / a):
                    if abs(n - cand) < tol:
                        return True
    return False


# ---------------------------------------------------------------- registry

DETERMINISTIC_CHECKS: list[Callable] = [
    check_placeholders,
    check_required_sections,
    check_arithmetic,
    check_temporal,
    check_internal_annotations,
    check_tables,
    check_heading_structure,
    check_footer,
    check_terminology,
    check_source_fidelity,
]
