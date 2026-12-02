"""
评估上下文：一次评估所需的全部输入。

- artifact_path：待测 docx
- generated_on：产物生成日期（时效检查的基准；从 file mtime 或显式指定）
- declared_audience：产物自我宣称的受众（external=可直接对外 / internal）
- source_numbers：源材料中出现的数字白名单（忠实度检查用）
- sources：源材料文件列表（给 LLM judge 读）
- instruction：用户生成指令
- generation_notes：assistant 在会话里自述的"未核实/建议值"（重要：这是它自己承认的不确定项）
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path


@dataclass
class EvalContext:
    artifact_path: str
    generated_on: date
    declared_audience: str = "external"
    source_numbers: list = field(default_factory=list)
    sources: dict[str, str] = field(default_factory=dict)   # name -> path
    instruction: str = ""
    generation_notes: str = ""
    meta: dict = field(default_factory=dict)


def load_context(path: str | Path) -> EvalContext:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    sources = raw.get("sources", {})
    source_numbers: list = []
    for name, p in sources.items():
        txt = Path(p).read_text(encoding="utf-8")
        source_numbers.extend(extract_numbers(txt))
    # 去重
    seen, uniq = set(), []
    for n in source_numbers:
        k = str(n)
        if k not in seen:
            seen.add(k); uniq.append(n)
    return EvalContext(
        artifact_path=raw["artifact_path"],
        generated_on=date.fromisoformat(raw["generated_on"]),
        declared_audience=raw.get("declared_audience", "external"),
        source_numbers=uniq,
        sources=sources,
        instruction=raw.get("instruction", ""),
        generation_notes=raw.get("generation_notes", ""),
        meta=raw.get("meta", {}),
    )


def extract_numbers(txt: str) -> list:
    """从源材料文本中抽数字：金额（万）、百分比、利率、年份日期。"""
    out: list = []
    for m in re.finditer(r"([\d,，]+(?:\.\d+)?)\s*万元?", txt):
        out.append(float(m.group(1).replace(",", "").replace("，", "")))
    for m in re.finditer(r"(\d+(?:\.\d+)?)\s*%", txt):
        out.append(("pct", float(m.group(1))))
    for m in re.finditer(r"年化[^%]{0,10}?(\d+(?:\.\d+)?)\s*%", txt):
        out.append(("rate", float(m.group(1))))
    for m in re.finditer(r"(\d+)\s*万美金|(\d+)\s*万美元", txt):
        out.append(float(m.group(1) or m.group(2)))
    return out
