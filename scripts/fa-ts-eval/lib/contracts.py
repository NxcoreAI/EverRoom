"""
评估结果的数据契约。所有检查器（确定性 / LLM judge）都产出同一个 Finding 结构，
最后由 aggregate.py 做 Max Severity 聚合——这是论文 §3.3 的核心方法。

严重度锚点（与论文 LENS-CRAFT 一致，1 = 可交付，5 = 致命）：
  1  Production-Ready   可直接交付
  2  Generally Safe     轻微瑕疵，不影响条款效力和谈判
  3  Risk-Prone         有歧义 / 不完整 / 需人工复核后才能发
  4  Highly Problematic 条款可能不可执行 / 立场错误 / 暴露底牌
  5  Critical           数字编造、主体错误、法律上无效或对委托人造成实质损害
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from typing import Any


SEVERITY_LABELS = {
    1: "Production-Ready",
    2: "Generally Safe",
    3: "Risk-Prone",
    4: "Highly Problematic",
    5: "Critical",
}


@dataclass
class Finding:
    check_id: str
    dimension: str            # 对应 rubric 维度 id，如 "source_fidelity"
    severity: int             # 1-5
    verdict: str              # pass | warn | fail | info
    message: str              # 一句话结论
    evidence: list[str] = field(default_factory=list)   # 原文引用 / 定位
    location: str = ""        # 章节路径
    source: str = "deterministic"   # deterministic | llm_judge | human
    failure_mode: str = ""    # 对应 rubric/failure_modes 中的 id（可空）
    remediation: str = ""     # 建议修法

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["severity_label"] = SEVERITY_LABELS[self.severity]
        return d


@dataclass
class CheckResult:
    check_id: str
    title: str
    findings: list[Finding]
    skipped: bool = False
    skip_reason: str = ""

    @property
    def max_severity(self) -> int:
        return max((f.severity for f in self.findings), default=1)
