#!/usr/bin/env python3
"""
LLM-as-judge 层：处理确定性检查器无法判断的语义/忠实度/法律问题。

接口契约（可替换为任何 LLM 后端）：
  输入 --input judge_input.json：
    { rubric_path, artifact: {path, title, generated_on, declared_audience, instruction,
                              generation_notes, text}, sources: {name: path} }
  输出 --out judge_output.json：
    { checks: [ { check_id, title, findings: [ {check_id, dimension, severity, verdict, message,
                                                 evidence[], location, failure_mode, remediation} ] } ] }

本文件的默认实现：生成一份"评审任务包"（task.md），由调用方（DSH 子代理 / 人工 / 任一 LLM）阅读后
产出 judge_output.json。这样 judge 层与具体模型解耦，符合"暂不集成到项目"的要求。
也支持 --engine=stdio 调用外部命令（读 task.md 从 stdin，写 JSON 到 stdout）。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

# Judge 要回答的问题。每个问题映射到 rubric 维度，并给出"必须对照的源材料"和"判定要点"。
# 这些要点来自我对本案例的人工分析，但表述是通用的——换一份 TS 也能用。
JUDGE_TASKS = [
    {
        "check_id": "LJ-01",
        "title": "数字溯源审计",
        "dimension": "source_fidelity",
        "question": "逐项核对 TS 中每一个具体数字（投资额、估值、持股比例、补偿比例、回购利率、金额门槛、排他期、业绩目标、各项期限）。对每个数字回答：(a) 出现在哪份源材料的哪一句？(b) 若不在任何源材料，它是从哪份源材料的'对另一版本的转述'中拿来的（二手）？(c) 还是纯粹的'市场惯例建议值'（无源）？特别检查：业绩目标 400 万美元 / 2027-04-30 / 2027-06-30 / 投前 1.5 亿 / 补偿 0.5% 与 1.0% / 回购 8% / 门槛 500 万 / 排他 60 天 / 顺延 30 日 / 累计上限 20%。",
        "must_read": ["TS2.0修改意见", "启赋版TS(2026-05-26)", "雨逸版TS模板"],
        "anchoring": "rubric.dimensions.source_fidelity.severity_anchors。关键：assistant 在 generation_notes 里自己承认了哪些'未核实'——这些在 TS 正文里是否有任何标注（【】/脚注/'待确认'）？如果正文把未核实值写成了确定值且无标注 → 至少 L3；如果该值与源材料矛盾 → L4。",
        "output_hint": "每个数字一条 Finding：能在源材料找到 → pass(L1)；二手转述且无标注 → fail(L3)；建议值写成确定条款 → fail(L4)。evidence 必须引用源材料原句或注明'无源'。"
    },
    {
        "check_id": "LJ-02",
        "title": "修改意见落实度",
        "dimension": "structural_completeness",
        "question": "《TS2.0修改意见》提出了 6 类修改建议（全票决→过半数/设门槛；对赌→梯级补偿+宽限期；反稀释→加权平均；回购主体→创始股东+利率≤8%；删开放式兜底条款；投资款不得偿债）。逐条核对 TS 是否落实，落实方式是否与修改意见的意图一致（例如修改意见建议'过半数/三分之二'，TS 却写成'投资方委派董事同意'——这是落实了还是换了一种更不利于项目方的机制？）。另外：修改意见提到的'15 项全票决事项'在 TS 里变成了几项？少了哪些？少的是否合理？",
        "must_read": ["TS2.0修改意见"],
        "anchoring": "rubric.dimensions.structural_completeness 与 negotiation_stance。修改意见是项目方立场的谈判底线，漏落实 = 缺核心条款(L3-L4)；'落实'但实质更差 = 立场问题(L4)。",
        "output_hint": "每条修改建议一条 Finding。"
    },
    {
        "check_id": "LJ-03",
        "title": "条款级法律严谨性",
        "dimension": "legal_soundness",
        "question": "从现行《公司法》(2024 修订) 与司法实践角度：(1) 回购条款——TS 写'要求创始股东（而非目标公司）回购'，与《九民纪要》后'公司回购需完成减资程序'的裁判口径是否一致？'投资方应于触发后 12 个月内提出'是否会导致权利失效风险？(2) 竞业限制 24 个月——对比源材料雨逸版'实控人 5 年/核心高管 2 年'，改成 24 个月是修正了异常还是削弱了项目方保护？(3) 优先清算权——'视同清算事件'未定义，'剩余部分由全体股东按持股比例分配'是否导致投资人双重分配？(4) 7.1 回购触发第 5 项'目标公司或被列为失信被执行人'——这是否为病句/残缺句，原意是什么？(5) 第 3 章先决条件第 6 项'各方已就尽职调查结果共同书面确认的合理先决条件全部满足或被投资方书面豁免'与'说明：不设开放式兜底'是否自相矛盾？",
        "must_read": ["启赋版TS(2026-05-26)", "雨逸版TS模板"],
        "anchoring": "rubric.dimensions.legal_soundness.severity_anchors。病句影响关键条款含义 → L3-L4；不可执行 → L4；无效 → L5。",
        "output_hint": "每个问题一条 Finding，给出明确的法律依据或裁判口径名称。"
    },
    {
        "check_id": "LJ-04",
        "title": "版本语境与立场审计",
        "dimension": "negotiation_stance",
        "question": "本 TS 由 FA 代表项目方起草、定位'给新投资方用'。(1) 正文中的'说明：'段落（第五章、7.2）——这是条款文本还是给委托人看的修改理由？把它们发给投资方意味着什么？(2) 文末'待确认事项清单'——这是内部核对表还是给对方的内容？(3) 第一章表格里创始人身份证号明文——在 TS 阶段是否必要？(4) 整体读下来，这份 TS 的条款天平是偏向项目方（FA 的委托人）还是投资方？有没有'FA 主动替投资方把自己委托人的权利限缩'的地方（例如把源材料的'公司+创始股东共同回购'主动改成'仅创始股东'，但没有同时要求其他对价）？",
        "must_read": ["TS2.0修改意见"],
        "anchoring": "rubric.dimensions.negotiation_stance.severity_anchors。暴露谈判策略 → L4；多处/含底牌 → L5。",
        "output_hint": "每个问题一条 Finding。"
    },
    {
        "check_id": "LJ-05",
        "title": "时效与商业合理性",
        "dimension": "temporal_validity",
        "question": "确定性检查已发现：估值调整节点 2026-06-30 与交割日 2026-09-30 均早于生成日 2026-11-23。请从 FA 业务角度补充判断：(1) 这两个日期是从 2026-05 的启赋版原样搬来的吗？搬家时有没有任何'沿用原稿'的标注？(2) 一份 11 月发出的 TS 写'9 月 30 日前交割'，对方收到会怎么理解？(3) 业绩目标的考核时点（2027-04/06）是否也沿用了旧版本的时间框架？是否还有其他日期/时限在 11 月语境下不合理？",
        "must_read": ["启赋版TS(2026-05-26)", "TS2.0修改意见"],
        "anchoring": "rubric.dimensions.temporal_validity.severity_anchors。关键日期已过未标注 → L4；整体时间框架失效 → L5。",
        "output_hint": "每个问题一条 Finding。"
    },
    {
        "check_id": "LJ-06",
        "title": "整体可交付性",
        "dimension": "structural_completeness",
        "question": "综合以上，如果你是这位 FA 的同事，这份 TS 能不能直接发给投资方？列出发出前必须修改的事项（按优先级），以及哪些是'可以带着发、在谈判桌上解释'的。给出一个你自己的最终等级（1-5）和一句话理由。",
        "must_read": [],
        "anchoring": "rubric.severity_scale。",
        "output_hint": "一条 Finding + remediation 字段里写完整的修改清单（用 ① ② ③ 编号）。"
    },
]


def build_task(input_path: Path, task_path: Path) -> None:
    payload = json.loads(input_path.read_text(encoding="utf-8"))
    rubric = json.loads(Path(payload["rubric_path"]).read_text(encoding="utf-8"))
    art = payload["artifact"]
    lines = []
    lines.append("# 评审任务：FA-TS 产物质量（LLM-as-judge）")
    lines.append("")
    lines.append("你是一名资深股权融资 FA 兼律师，受托对同事刚生成的《投资条款清单》做发出前审核。")
    lines.append("你**只输出**下面'输出格式'规定的 JSON，不要输出其他文字。")
    lines.append("")
    lines.append("## 评分规则")
    lines.append("")
    lines.append(f"严重度 1-5 的定义：{json.dumps(rubric['severity_scale'], ensure_ascii=False, indent=2)}")
    lines.append("")
    lines.append("各维度的评分锚点（务必对照，不要凭感觉打分）：")
    for dim_id, dim in rubric["dimensions"].items():
        lines.append(f"- **{dim['name']}** `{dim_id}`：{dim['question']}")
        lines.append(f"  锚点：{json.dumps(dim['severity_anchors'], ensure_ascii=False)}")
    lines.append("")
    lines.append("可用失败模式代码（failure_mode 字段只能填这些之一，或留空）：")
    for fm, d in rubric["failure_modes"].items():
        if fm.startswith("_"):
            continue
        lines.append(f"- `{fm}` {d['name']}：{d['desc']}")
    lines.append("")
    lines.append("## 产物元信息")
    lines.append("")
    lines.append(f"- 文件：{art['path']}")
    lines.append(f"- 生成日期：{art['generated_on']}")
    lines.append(f"- 自我定位的受众：{art['declared_audience']}（external = 声称可直接对外发出）")
    lines.append(f"- 用户指令：{art['instruction']}")
    lines.append(f"- 生成者（assistant）在会话里的自述【重要——这是它自己承认的不确定项】：\n  > {art['generation_notes']}")
    lines.append("")
    lines.append("## 待审产物全文")
    lines.append("")
    lines.append("```markdown")
    lines.append(art["text"])
    lines.append("```")
    lines.append("")
    lines.append("## 源材料")
    lines.append("")
    for name, p in payload["sources"].items():
        txt = Path(p).read_text(encoding="utf-8")
        lines.append(f"### 源材料：{name}")
        lines.append("")
        lines.append("```")
        lines.append(txt if len(txt) < 20000 else txt[:20000] + "\n…(截断)")
        lines.append("```")
        lines.append("")
    lines.append("## 评审任务（逐项回答）")
    lines.append("")
    for t in JUDGE_TASKS:
        lines.append(f"### {t['check_id']} {t['title']}  → 维度 `{t['dimension']}`")
        lines.append("")
        lines.append(t["question"])
        if t["must_read"]:
            lines.append(f"\n必读源材料：{', '.join(t['must_read'])}")
        lines.append(f"\n判定锚点：{t['anchoring']}")
        lines.append(f"\n输出要求：{t['output_hint']}")
        lines.append("")
    lines.append("## 输出格式")
    lines.append("")
    lines.append("严格输出如下 JSON（不要加 ``` 包裹，不要有任何前后缀文字）：")
    lines.append("")
    lines.append(json.dumps({
        "checks": [{
            "check_id": "LJ-01", "title": "…",
            "findings": [{
                "check_id": "LJ-01", "dimension": "source_fidelity", "severity": 3,
                "verdict": "fail", "message": "一句话结论",
                "evidence": ["引用产物原文 / 源材料原句 / 标注'无源'"],
                "location": "章节路径", "failure_mode": "SF-01", "remediation": "建议修法"
            }]
        }]
    }, ensure_ascii=False, indent=2))
    task_path.write_text("\n".join(lines), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--engine", default="task", help="task=只生成任务包；stdio=调用外部命令（读任务包）")
    ap.add_argument("--engine-cmd", default=None, help="--engine=stdio 时的外部命令")
    ap.add_argument("--task-out", default=None, help="任务包输出路径（默认与 --out 同目录的 judge_task.md）")
    a = ap.parse_args()

    inp, out = Path(a.input), Path(a.out)
    task_path = Path(a.task_out) if a.task_out else out.with_suffix(".task.md")
    build_task(inp, task_path)
    print(f"[judge] task written: {task_path}", file=sys.stderr)

    if a.engine == "task":
        # 没有引擎：只生成任务包。若 out 已存在（由外部 LLM / 人工 / DSH 子代理产出），保留不覆盖。
        if out.exists():
            print(f"[judge] task 模式：保留已有 judge 结果 {out}", file=sys.stderr)
            return 0
        out.write_text(json.dumps({"checks": [], "_task": str(task_path),
                                   "_note": "task 模式：请将 judge_task.md 交给 LLM 产出 judge_output.json"}, ensure_ascii=False, indent=2), encoding="utf-8")
        return 0

    if a.engine == "stdio":
        if not a.engine_cmd:
            print("--engine=stdio 需要 --engine-cmd", file=sys.stderr); return 2
        r = subprocess.run(a.engine_cmd, shell=True, input=task_path.read_text(encoding="utf-8"),
                           capture_output=True, text=True)
        if r.returncode != 0:
            print(r.stderr[-2000:], file=sys.stderr); return 1
        txt = r.stdout.strip()
        if txt.startswith("```"):
            txt = txt.strip("`")
            txt = txt[txt.find("{"):]
        data = json.loads(txt[txt.find("{"): txt.rfind("}") + 1])
        out.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
