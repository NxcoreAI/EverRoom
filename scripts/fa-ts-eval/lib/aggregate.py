"""
Max Severity 聚合（论文 §3.3）：R_final = max_d s_d(x)。

拒绝平均分：一个致命缺陷不能被一堆 pass 稀释。但为了诊断，同时输出各维度分布——
论文 §4.6 的分析口径：按维度看风险分布，而不只看总分。
"""
from __future__ import annotations

from collections import defaultdict

from lib.contracts import CheckResult, Finding, SEVERITY_LABELS


def aggregate(results: list[CheckResult], rubric: dict) -> dict:
    findings: list[Finding] = [f for r in results if not r.skipped for f in r.findings]

    # 综合判断（LJ-06 "整体可交付性"）不进维度矩阵，单独作为 overall 结论——
    # 否则它会把某个维度（如 structural_completeness）的"最严重发现"覆盖成整体评语
    overall = [f for f in findings if f.check_id == "LJ-06"]
    findings = [f for f in findings if f.check_id != "LJ-06"]

    # 按维度取最大严重度
    by_dim: dict[str, list[Finding]] = defaultdict(list)
    for f in findings:
        by_dim[f.dimension].append(f)
    dim_scores = {}
    for dim_id, dim in rubric["dimensions"].items():
        fs = by_dim.get(dim_id, [])
        mx = max((f.severity for f in fs), default=1)
        passed = sum(1 for f in fs if f.verdict == "pass")
        dim_scores[dim_id] = {
            "name": dim["name"],
            "severity": mx,
            "severity_label": SEVERITY_LABELS[mx],
            "findings": len(fs),
            "passed": passed,
            "failed": sum(1 for f in fs if f.verdict == "fail"),
            "summary": _dim_summary(fs, mx),
        }

    final = max((d["severity"] for d in dim_scores.values()), default=1)
    # overall 的等级单独记录；最终等级取 max(维度最大, overall)
    overall_sev = max((f.severity for f in overall), default=0)

    # 失败模式统计（论文 §5.4 clause-level findings）
    fm_count: dict[str, int] = defaultdict(int)
    for f in findings:
        if f.failure_mode and f.verdict in ("fail", "warn"):
            fm_count[f.failure_mode] += 1

    # 如果取平均会是什么（用来展示 Max Severity 的必要性——论文 §5.6 消融）
    fails_only = [f for f in findings if f.verdict in ("fail", "warn")]
    avg_all = sum(f.severity for f in findings) / len(findings) if findings else 1.0
    avg_fails = sum(f.severity for f in fails_only) / len(fails_only) if fails_only else 1.0

    return {
        "final_severity": max(final, overall_sev),
        "final_label": SEVERITY_LABELS[max(final, overall_sev)],
        "overall": {
            "severity": overall_sev or None,
            "message": overall[0].message if overall else "",
            "remediation": overall[0].remediation if overall else "",
        } if overall else None,
        "dimensions": dim_scores,
        "total_findings": len(findings),
        "pass": sum(1 for f in findings if f.verdict == "pass"),
        "fail": sum(1 for f in findings if f.verdict == "fail"),
        "warn": sum(1 for f in findings if f.verdict == "warn"),
        "failure_modes": dict(sorted(fm_count.items(), key=lambda x: -x[1])),
        "ablation": {
            "avg_all_findings": round(avg_all, 2),
            "avg_fails_only": round(avg_fails, 2),
            "max_severity": final,
            "note": "若用平均分，本文档会被判为 Level 2-3；Max Severity 揭示真实风险等级",
        },
    }


def _dim_summary(fs: list[Finding], mx: int) -> str:
    worst = [f for f in fs if f.severity == mx and f.verdict in ("fail", "warn")]
    if not worst:
        return "无问题" if fs else "未检查"
    return worst[0].message
