#!/usr/bin/env python3
"""
FA-TS 产物评估：入口。

用法：
  python run.py --context fixtures/context_xxx.json [--det-only] [--judge judge/llm_judge.py] [--out reports/]

流程：
  1. docx → 结构化块（lib/docx_extract）
  2. 确定性检查（checks/deterministic.py，10 项）
  3. [可选] LLM-as-judge（judge/ 子进程，读 rubric + 源材料 + 产物文本，输出 findings JSON）
  4. Max Severity 聚合（lib/aggregate.py）
  5. 输出 JSON + Markdown 报告
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from lib.context import load_context            # noqa: E402
from lib.docx_extract import extract            # noqa: E402
from lib.contracts import CheckResult, Finding  # noqa: E402
from lib.aggregate import aggregate             # noqa: E402
from checks.deterministic import DETERMINISTIC_CHECKS  # noqa: E402

# 输出脱敏：报告本身不能再泄露一次敏感信息（不管 finding 来自哪一层）
_ID_MASK_RE = re.compile(r"\b(\d{6})\d{8}(\d{3}[\dXx])\b")   # 18 位身份证


def mask_sensitive(s: str) -> str:
    if not isinstance(s, str):
        return s
    return _ID_MASK_RE.sub(lambda m: f"{m.group(1)}********{m.group(2)}", s)


def run_deterministic(doc, ctx) -> list[CheckResult]:
    out = []
    for fn in DETERMINISTIC_CHECKS:
        try:
            out.append(fn(doc, ctx))
        except Exception as e:  # 检查器自身崩溃不能拖垮整个评估
            out.append(CheckResult(fn.__name__, fn.__name__, [
                Finding(check_id=fn.__name__, dimension="formal_quality", severity=2, verdict="info",
                        message=f"检查器异常：{type(e).__name__}: {e}")
            ], skipped=True, skip_reason=str(e)))
    return out


def run_judge(doc, ctx, rubric, judge_script: str, tmp_dir: Path) -> list[CheckResult]:
    """把产物文本 + 源材料 + rubric 写成临时输入，调用 judge 脚本（独立进程，可替换为任何 LLM）。"""
    tmp_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "rubric_path": str(HERE / "rubric" / "fa_ts_rubric.json"),
        "artifact": {
            "path": ctx.artifact_path,
            "title": doc.title,
            "generated_on": str(ctx.generated_on),
            "declared_audience": ctx.declared_audience,
            "instruction": ctx.instruction,
            "generation_notes": ctx.generation_notes,
            "text": "\n".join(_render_block(b) for b in doc.blocks),
        },
        "sources": ctx.sources,
    }
    (tmp_dir / "judge_input.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    out_path = tmp_dir / "judge_output.json"
    # 防覆盖：若已有非空 judge 结果（外部 LLM 已产出），先备份
    if out_path.exists() and out_path.stat().st_size > 400:
        bak = out_path.with_name(f"judge_output.{int(out_path.stat().st_mtime)}.bak.json")
        bak.write_bytes(out_path.read_bytes())
        print(f"[judge] existing result backed up → {bak.name}", file=sys.stderr)
    cmd = [sys.executable, judge_script, "--input", str(tmp_dir / "judge_input.json"), "--out", str(out_path)]
    r = subprocess.run(cmd, capture_output=True, text=True, cwd=str(HERE))
    if r.returncode != 0:
        print("[judge] failed:", r.stderr[-2000:], file=sys.stderr)
        return [CheckResult("LLM-JUDGE", "LLM 评审", [], skipped=True, skip_reason=r.stderr[-500:])]
    raw = json.loads(out_path.read_text(encoding="utf-8"))
    results = []
    for item in raw.get("checks", []):
        results.append(CheckResult(
            check_id=item["check_id"], title=item.get("title", item["check_id"]),
            findings=[Finding(**{k: v for k, v in f.items() if k in Finding.__dataclass_fields__} | {"source": "llm_judge"}) for f in item.get("findings", [])],
        ))
    return results


def load_judge_result(path: Path) -> list[CheckResult]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    results = []
    for item in raw.get("checks", []):
        results.append(CheckResult(
            check_id=item["check_id"], title=item.get("title", item["check_id"]),
            findings=[Finding(**{k: v for k, v in f.items() if k in Finding.__dataclass_fields__} | {"source": "llm_judge"}) for f in item.get("findings", [])],
        ))
    return results


def _render_block(b) -> str:
    if b.kind == "heading":
        return f"{'#' * b.heading_level} {b.text}"
    if b.kind == "table":
        return "\n".join("| " + " | ".join(row) + " |" for row in b.cells)
    if b.kind == "list_item":
        return f"- {b.text}"
    return b.text


def render_markdown(report: dict, results: list[CheckResult], ctx, rubric) -> str:
    dims = report["dimensions"]
    lines = []
    lines.append(f"# FA-TS 产物评估报告：{Path(ctx.artifact_path).name}")
    lines.append("")
    lines.append(f"- 生成日期：{ctx.generated_on}　受众定位：{ctx.declared_audience}")
    lines.append(f"- 指令：{ctx.instruction}")
    lines.append(f"- 源材料：{', '.join(ctx.sources.keys())}")
    lines.append("")
    lines.append(f"## 最终风险等级：**Level {report['final_severity']} — {report['final_label']}**（Max Severity）")
    lines.append("")
    ab = report["ablation"]
    lines.append(f"> 若按平均分：{ab['avg_all_findings']}（全部发现）/ {ab['avg_fails_only']}（仅问题项）→ 会被判为 Level 2–3。"
                 f"Max Severity 取各维度最大值 = **{ab['max_severity']}**。这正是论文 §3.3 的论点：一个致命缺陷不能被平均分掩盖。")
    lines.append("")
    lines.append("## 维度矩阵")
    lines.append("")
    lines.append("| 维度 | 严重度 | 等级 | 问题/通过 | 确定性层最重 | LLM judge 最重 | 最严重发现 |")
    lines.append("|---|:-:|---|:-:|:-:|:-:|---|")
    for dim_id, d in dims.items():
        det = max((f.severity for r in results if not r.skipped for f in r.findings if f.dimension == dim_id and f.source == "deterministic"), default=None)
        llm = max((f.severity for r in results if not r.skipped for f in r.findings if f.dimension == dim_id and f.source == "llm_judge"), default=None)
        fmt = lambda x: f"L{x}" if x else "—"
        lines.append(f"| {d['name']} `{dim_id}` | **{d['severity']}** | {d['severity_label']} | {d['failed']}/{d['passed']} | {fmt(det)} | {fmt(llm)} | {d['summary'][:100]} |")
    lines.append("")
    # Judge 综合结论
    ov = report.get("overall")
    if ov:
        lines.append(f"## Judge 综合结论：Level {ov['severity']}")
        lines.append("")
        lines.append(mask_sensitive(ov["message"]))
        lines.append("")
        if ov.get("remediation"):
            lines.append("**发出前修改清单**（①–⑩ 必改；末尾为可带着发、在谈判桌上解释的项）：")
            lines.append("")
            lines.append("> " + mask_sensitive(ov["remediation"]).replace("；", "；\n> "))
            lines.append("")
    lines.append(f"## 发现汇总：{report['total_findings']} 项（pass {report['pass']} / warn {report['warn']} / fail {report['fail']}）")
    lines.append("")
    # 失败模式
    if report["failure_modes"]:
        fm_def = rubric.get("failure_modes", {})
        lines.append("### 失败模式分布（论文 §5.4 口径）")
        lines.append("")
        for fm, n in report["failure_modes"].items():
            name = fm_def.get(fm, {}).get("name", "") if isinstance(fm_def.get(fm), dict) else ""
            lines.append(f"- `{fm}` {name} ×{n}")
        lines.append("")
    # 按严重度排
    lines.append("## 全部发现（按严重度降序）")
    lines.append("")
    allf = sorted([f for r in results if not r.skipped for f in r.findings], key=lambda f: (-f.severity, f.dimension))
    for f in allf:
        icon = {"pass": "✅", "warn": "⚠️", "fail": "❌", "info": "ℹ️"}[f.verdict]
        src = "🔍" if f.source == "deterministic" else "🧠"
        lines.append(f"- {icon} **[L{f.severity}]** `{f.check_id}` · {dims.get(f.dimension, {}).get('name', f.dimension)} · {mask_sensitive(f.message)} {src}")
        lines.append(f"  - 来源：{'确定性检查' if f.source == 'deterministic' else 'LLM judge'}")
        if f.location:
            lines.append(f"  - 位置：{mask_sensitive(f.location)}")
        for e in f.evidence[:4]:
            lines.append(f"  - 证据：{mask_sensitive(str(e))[:220]}")
        if f.failure_mode:
            fm_name = rubric.get("failure_modes", {}).get(f.failure_mode, {}).get("name", "") if isinstance(rubric.get("failure_modes", {}).get(f.failure_mode), dict) else ""
            lines.append(f"  - 失败模式：`{f.failure_mode}` {fm_name}")
        if f.remediation:
            lines.append(f"  - 建议：{mask_sensitive(f.remediation)}")
    lines.append("")
    lines.append("---")
    lines.append(f"*框架：论文 arXiv:2609.22127（CLAUSE + LENS-CRAFT + Max Severity）→ FA-TS 八维迁移；rubric 版本 {rubric.get('version')}*")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--context", required=True)
    ap.add_argument("--det-only", action="store_true", help="只跑确定性检查，不调 LLM judge")
    ap.add_argument("--judge", default=str(HERE / "judge" / "llm_judge.py"))
    ap.add_argument("--judge-result", default=None,
                    help="直接读取已有的 judge 输出 JSON（跳过 judge 脚本调用）；与 --judge 互斥")
    ap.add_argument("--out", default=str(HERE / "reports"))
    ap.add_argument("--tag", default=None, help="报告文件名后缀，默认取 artifact 文件名")
    a = ap.parse_args()

    ctx = load_context(HERE / a.context if not Path(a.context).is_absolute() else a.context)
    # 相对路径基于 HERE
    if not Path(ctx.artifact_path).is_absolute():
        ctx.artifact_path = str(HERE / ctx.artifact_path)
    ctx.sources = {k: (str(HERE / p) if not Path(p).is_absolute() else p) for k, p in ctx.sources.items()}

    rubric = json.loads((HERE / "rubric" / "fa_ts_rubric.json").read_text(encoding="utf-8"))
    doc = extract(ctx.artifact_path)
    print(f"[eval] {Path(ctx.artifact_path).name}: {len(doc.blocks)} blocks, {len(doc.headings)} headings, {doc.char_count} chars")

    results = run_deterministic(doc, ctx)
    print(f"[eval] deterministic: {sum(len(r.findings) for r in results)} findings")

    if a.judge_result:
        jr = Path(a.judge_result)
        if not jr.is_absolute():
            jr = HERE / jr
        results += load_judge_result(jr)
        print(f"[eval] + llm judge (precomputed {jr.name}): total {sum(len(r.findings) for r in results)} findings")
    elif not a.det_only:
        results += run_judge(doc, ctx, rubric, a.judge, HERE / "reports" / "_tmp")
        print(f"[eval] + llm judge: total {sum(len(r.findings) for r in results)} findings")

    report = aggregate(results, rubric)
    tag = a.tag or Path(ctx.artifact_path).stem
    out_dir = Path(a.out); out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / f"{tag}.json").write_text(json.dumps({
        "report": report,
        "checks": [{"check_id": r.check_id, "title": r.title, "skipped": r.skipped,
                    "findings": [f.to_dict() for f in r.findings]} for r in results],
        "context": {"artifact": ctx.artifact_path, "generated_on": str(ctx.generated_on), "sources": ctx.sources},
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    md = render_markdown(report, results, ctx, rubric)
    (out_dir / f"{tag}.md").write_text(md, encoding="utf-8")
    print(f"[eval] final: Level {report['final_severity']} ({report['final_label']})  → {out_dir / tag}.md")
    print(f"[eval]   avg={report['ablation']['avg_all_findings']}  max={report['ablation']['max_severity']}")
    return 0 if report["final_severity"] <= 2 else 1


if __name__ == "__main__":
    sys.exit(main())
