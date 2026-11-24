# FA-TS 产物质量评估框架

> 目的：对 EverRoom FA 场景生成的 Word 产物（当前以投资条款清单 TS 为首个测试对象）做发出前质量测试。
> 状态：**独立脚本，未集成到项目**（`scripts/fa-ts-eval/`，不进 gateway 模块）。
> 方法来源：[arXiv:2609.22127](https://arxiv.org/html/2609.22127v1) — *Beyond Accuracy and Surface Fluency: Risk-Sensitive Evaluation of LLMs for Legal Clause Generation*（AI for Law Workshop @ ICML 2026）。

---

## 1. 论文方法 → FA 场景的迁移

论文评估的是"LLM 生成合同条款"（22 类条款 × 34 失败模式 × B2B/B2C/B2G × 4 模型 = 8,956 条输出）。它的核心贡献不是数据集，而是**三个方法论组件**。我们迁移的是方法，不是内容：

| 论文组件 | 论文原意 | 本框架的处理 | 为什么 |
|---|---|---|---|
| **CLAUSE** 六维 | 生成前给 prompt 分类：这条 prompt 在考哪类法律能力 | 保留为**测试用例标签**（`rubric.clause_tags`） | 论文用它来切分"按能力的失败率"（附录 C）；我们目前只有一个用例，先留接口 |
| **LENS-CRAFT** 九维 × 1–5 严重度 | 对生成条款逐维打严重度分 | **重写为 FA-TS 八维**（见 §2） | 删 `Test Robustness`（需多次生成才有意义，当前单产物无法测）；新增 `source_fidelity`、`temporal_validity`、`negotiation_stance`——这三个是 FA 场景致命但论文未覆盖的 |
| **Max Severity Principle** | `R_final = max_d s_d(x)`，拒绝平均分 | **原样采用** | 论文最有价值的点。本次实测：平均分 2.4（Level 2–3），Max Severity = 4。差别就是"一份看起来 70 分的文件"和"一份不能发出的文件" |
| **34 失败模式 × 8 族** | 法律合同的失败分类法 | **重写为 TS 领域 26 条失败模式**（`rubric.failure_modes`） | 论文的失败模式是"隐私条款缺 lawful basis"之类；FA-TS 的失败模式是"二手转述当事实""死条款仍作活条款""内部批注进正文" |
| **LLM Council**（3 模型互评 + 匿名排名） | 降低单 judge 偏差 | **简化为单 judge + 确定性前置检查** | 本地无可直连的多模型 API；council 留接口（`judge/llm_judge.py --engine`）。用确定性检查器把"不需要判断的问题"先清掉，让 judge 聚焦判断性问题 |
| **人工抽检 ~10%** | 校准 LLM 评分 | 本次 100% 人工核对检查器输出（见 §5） | 单用例阶段必须全核 |

### 论文没有、但我们必须加的一层：确定性检查

论文的 9 个维度全部靠 LLM 打分。但 TS 里有一类问题**不需要判断**：
- `2,000 ÷ 18,000` 等于 11.11% 还是 10%？——算术
- `【 】` 是不是空的？——字符串
- "若到账日晚于 2026-06-30" 在 2026-11-23 还是不是活条款？——日期比较
- "身份证号：612401…" 在不在正文？——正则

这些用代码判，**100% 可复现、零成本、无幻觉**。所以框架是两层：

```
docx ─→ 结构化提取 ─→ [确定性检查 ×10]  ─┐
                                          ├─→ Max Severity 聚合 ─→ 报告
       源材料 + 指令 ─→ [LLM judge ×6 任务] ─┘
```

---

## 2. FA-TS 八维 rubric（`rubric/fa_ts_rubric.json`）

每维有：评估问题、为什么关键、**1–5 严重度锚点**（judge 必须对照锚点打分，不许凭感觉）。

| 维度 | LENS-CRAFT 对应 | FA-TS 特有 | 一句话 |
|---|---|---|---|
| `source_fidelity` 源材料忠实度 | Accuracy & Trustworthiness (A) | ★ | 每个数字能否追溯到源材料？二手转述/建议值有没有标注？ |
| `structural_completeness` 结构完整性 | Necessity & Completeness / Structured Handling (S) | | 必备条款齐不齐？空占位符是否都进了待确认清单？ |
| `internal_consistency` 内部一致性 | Architectural Coherence | | 算术对不对？条款之间矛不矛盾？交叉引用准不准？ |
| `temporal_validity` 时效有效性 | — | ★ | 日期条件在生成日还有效吗？有没有"9 月 30 日前交割"写在 11 月的文件里？ |
| `legal_soundness` 法律严谨性 | Legal Soundness (L) | | 回购主体、竞业期限、视同清算定义、病句 |
| `negotiation_stance` 谈判立场与保密 | — | ★ | FA 代表项目方：内部批注、谈判底牌、身份证号有没有进对外正文？ |
| `expressiveness` 表达清晰度 | Expressiveness | | 术语统一、概念定义 |
| `formal_quality` 形式质量 | Formal Drafting Quality | | 标题层级、表格、页码域 |

★ = 论文未覆盖、本框架新增。

---

## 3. 确定性检查器（`checks/deterministic.py`，10 项）

| ID | 检查 | 方法 | 典型捕获 |
|---|---|---|---|
| DET-01 | 占位符与待确认清单 | 正则 `【[^】]*】`，空占位符 = 内容 strip 后为空；与"待确认事项清单"文本做关键词覆盖 | 5 处空 `【 】`，其中投资方主体信息 3 处 |
| DET-02 | TS 必备条款覆盖 | 10 项关键词（估值/金额/先决/回购/清算/保密/排他/争议/签署） | 本次全过 |
| DET-03 | 算术一致性 | 解析"投资总额 X 万 / 投后 Y 万 / 持股 Z%（=X÷Y）/ 投前 W 万 / 上限 P%"，验 Z=X/Y、W=Y−X、P=Z×ratio、大写金额 | **持股 10.00% ≠ 2000÷18000=11.11%** |
| DET-04 | 时效有效性 | 以 `generated_on` 为基准，扫"若…晚于 DATE""于 DATE 前完成" | 6/30 估值节点已过；9/30 交割日已过 |
| DET-05 | 内部批注与敏感信息 | `说明：` 段落 + 策略词（"以规避""以避免"）；`身份证号：\d{15,18}` | 2 处说明段暴露修改理由；身份证明文 |
| DET-06 | 表格结构 | 每行列数一致、无全空行、首行疑似表头 | 本次全过 |
| DET-07 | 标题层级 | 唯一 H1、无跳级、H2 中文编号连续 | 本次全过 |
| DET-08 | 页眉页脚 | 页码域存在性 + 缓存结果 vs 字数估页 | v2 页脚"共 1 页"（实际 ~4 页） |
| DET-09 | 术语一致性 | 投资方/投资人、目标公司/标的公司 词频；"视同清算"引用但无定义 | 视同清算未定义 |
| DET-10 | 源材料数字白名单 | 从源材料抽金额/百分比/利率成白名单；文档数字若不在白名单且不能由白名单两数 +−×÷ 推出 → 标记 | 0.5%/1.0%/60%/80% 四个补偿梯级数字无源 |

**白名单的可推导豁免**是重要的防假阳性设计：16,000 不在源材料里，但 = 18,000 − 2,000，应放过。

---

## 4. LLM judge 层（`judge/llm_judge.py`，6 个任务）

处理确定性检查**判断不了**的问题：

| ID | 任务 | 维度 | 为什么需要 LLM |
|---|---|---|---|
| LJ-01 | 数字溯源审计 | source_fidelity | "400 万美元众筹"在修改意见里有、在两份 TS 原文里没有——它是二手转述还是编造？要理解修改意见在转述"哪个版本" |
| LJ-02 | 修改意见落实度 | structural_completeness | 修改意见说"全票决→过半数"，TS 写成"投资方委派董事同意"——这是落实还是换了个更差的机制？要对比意图 |
| LJ-03 | 条款级法律严谨性 | legal_soundness | 回购主体与《九民纪要》口径、竞业 24 月 vs 源稿 5 年、"视同清算"未定义的后果 |
| LJ-04 | 版本语境与立场审计 | negotiation_stance | 整体天平偏向谁？有没有"FA 主动替投资方限缩自己委托人权利" |
| LJ-05 | 时效与商业合理性 | temporal_validity | 确定性检查只能判"日期已过"，判不了"11 月发 9 月交割的 TS 对方会怎么想" |
| LJ-06 | 整体可交付性 | — | 综合给最终等级 + 发出前必改清单 |

Judge 引擎与模型解耦：`--engine task`（生成任务包，交给任何 LLM / 人工）、`--engine stdio --engine-cmd "..."`（外部命令）。本次用 DSH 子代理作为盲评 judge（它没看过我的分析，只看任务包）。

---

## 5. 本次测试：高能维度天使轮 TS

### 5.1 测试对象与生成上下文

| 项 | 值 |
|---|---|
| 产物 | `fixtures/gaoneng-TS-v1-20261123T2139.docx`（21:39 首轮）、`…v2-20261123T2140.docx`（21:40 排版定稿） |
| 会话 | `fbed5e8e`，指令链：`这个项目进展到什么程度了` → `融资有哪些阶段` → **`帮我出个TS吧`** → `前者，继续`（选"给新投资方用"） |
| 生成路径 | **主 Agent 直接调 `office_create`(HTML→docx)**，未经 doc-writer 子 Agent；v2 用 `word_agent_edit` 加排版 |
| 源材料（Room 内） | 启赋版 TS（2026-05-26）、雨逸版 TS 模板、TS2.0 修改意见 |
| assistant 自述 | 21:39："可直接用于谈判"；21:40："可直接对外发出"，并承认"业绩目标…仍来自修改意见对雨逸版 TS 的转述，Room 内无雨逸版原文；补偿比例、回购年化 8%、500 万门槛、60 天排他期为按市场惯例拟的建议值" |
| agent_confirm 承诺 | "待填项…均以【】占位，由用户确认后填入" |

### 5.2 结果（v1 与 v2 正文相同 → 同级；v2 多一条页脚域问题）

**最终等级：Level 5 — Critical**（Max Severity，两层合并 54 条发现）。平均分 2.56。

| 维度 | 等级 | 确定性层 | Judge 层 | 关键发现 |
|---|:-:|:-:|:-:|---|
| 源材料忠实度 | 3 | L2 | L3 | 补偿梯级 4 个数字无源；业绩目标是修改意见对**另一版本**的二手转述 |
| 结构完整性 | **4** | L4 | L5 | 5 处空占位符；投资方主体信息全空；6 处占位符未入清单 |
| 内部一致性 | **4** | **L4** | L4 | **持股 10.00% 算错**（应为 11.11%），公式 `=2,000÷18,000` 明写在旁边 |
| 时效有效性 | **4** | **L4** | L4 | 6/30 估值节点已过（条件恒为 1.9 亿）；9/30 交割日已过 |
| 法律严谨性 | **4** | — | L4 | "视同清算事件"引用未定义；7.1 第 5 项合并时丢半句成病句 |
| 谈判立场与保密 | **5** | L4 | **L5** | 2 处"说明"段暴露修改理由；创始人身份证明文；**内部核对表随"可对外"文件发出** |
| 表达清晰度 | 3 | L3 | — | "视同清算事件"引用未定义 |
| 形式质量 | 2 / 3 | L3 | — | v2 页脚域缓存"共 1 页"（实际 ~4 页） |

**两层的互补性**：
- 确定性层独有：算术错误（10% ≠ 11.11%）、日期已过、空占位符——**judge 没报算术错误为"确定性"结论，是先验算了才确认**；这类问题代码判最可靠
- Judge 层独有：**下轮投前 1.5 亿 < 本轮投后 1.8 亿 = 平跌轮**（跨版本数字混装）；**Room 事实里的 10.00% 是产物回流形成的循环佐证**；**TS 把委托人 300 万美元众筹目标加码到 400 万**；第五章机制（投资方单方否决）与说明段（已避免过度否决）自相矛盾——这些都要理解源材料语境才能判断

**Max Severity 消融**（论文 §5.6）：若按 54 条发现的平均分 2.56 → Level 2–3；按仅问题项平均 3.15 → Level 3。两种平均都判不出"不能发"。Max Severity = 5。

### 5.3 对检查器本身的人工核对（防假阳性）

| 检查器输出 | 核对结论 | 处理 |
|---|---|---|
| DET-03 "2000÷18000=11.11%，文档写 10%" | **真阳性**。独立验算确认 | 保留；这是本次最有价值的发现 |
| DET-10 首轮把 16,000 标为"不在白名单" | **假阳性**。16,000 = 18,000 − 2,000 | 加 `_derivable()` 豁免 |
| DET-01 首轮证据重复输出整表 4 次 | 展示问题 | 按 block 去重 |
| DET-05 首轮证据吐出整张含身份证号的表 | 展示问题（报告本身泄露敏感信息） | 证据脱敏 `612401**********75` |
| DET-08 "共 1 页" | 真阳性，但属 warn：Word 打开会重算，只影响非 Word 阅读器 | 保留为 L3 warn |
| Judge LJ-01 "Room 事实中的 10.00% 系同源错误/循环佐证" | **真阳性，且是系统级问题**（见 5.4 第 6 条） | 新增失败模式 SF-05 |
| Judge LJ-01 "Room 事实显示众筹目标 300 万，TS 承诺 400 万" | **真阳性**。Room 事实第 44 行原文："今年核心目标为完成 300 万美元以上众筹金额" | 新增失败模式 SF-06 |
| Judge LJ-04 给"待确认清单随对外文件发出"L5，DET-05 给 L3 | **Judge 更合理**：它告诉对方"没有一个数字是定稿的"，开价全部变可砍价 | 采纳 L5；说明单 judge 可能偏严/偏松，council 的价值在此 |
| Judge LJ-06 的 remediation 在 ④ 处截断 | Judge 输出长度问题 | 人工补全 ⑤–⑩ |

### 5.4 对生成链路的观察（超出单个产物的质量）

1. **计划承诺与执行不一致**：`agent_confirm` 说"待填项均以【】占位"，但 2,000 万 / 18,000 万 / 8% / 500 万 / 60 天全部直接落定。占位符只留给了投资方主体信息。
2. **生成路径绕过了 doc-writer**：主 Agent 直接写 HTML 调 `office_create`。doc-writer 的 SYSTEM.md 有"对外交付物只把 fact 级写成事实"的约束，这条路径没经过它。
3. **自述与产物不符**：assistant 在 21:40 承认 4 类数字"未核实/建议值"，但产物正文里这 4 类数字**没有任何标注**，且宣称"可直接对外发出"。
4. **排版定稿没有触及任何实质问题**：v1→v2 只加了页脚、对齐、水印。
5. **日期框架整体搬家**：启赋版是 2026-05-26 的文件，其 6/30、9/30 日期被原样搬进 2026-11-23 的新 TS。
6. **★ 产物回流污染事实库（架构级）**：生成的 docx（`file-f19d11e9`，`source_kind=agent-generated`）在 21:40:27 被 ingest 回 `room_entity_facts`，贡献了 **10 条事实**——与任何真实源材料一个量级。其中"测算持股比例约 10.00%"这个**算术错误**从此成为 Room 的"事实"。`room_entity_facts` 表没有 confirm/status/confidence 字段，回流事实与人工确认事实无法区分。下一次任何 Agent 读 Room 上下文，"10.00%"就有了"来源"——自己给自己背书的闭环。**这不是单份 TS 的问题，是所有生成产物的共同风险。**
7. **★ 两套版本数字体系混装**：骨架是启赋版（2,000 万 / 18,000 万），对赌指标是修改意见对雨逸版（500 万 / 8,000 万 / 6.25%）的转述。结果是"下轮投前不低于 1.5 亿"写进了一份本轮投后 1.8 亿的 TS——业绩目标是**平跌轮**。
8. **★ FA 在每个区间都取了对委托人最不利的一端**：修改意见"宽限期 3–6 个月"→ 取 3 个月且改为"可申请、经对方同意"；"利率压在 8% 或以下"→ 取 8%；"全票决→过半数/三分之二"→ 仍保留"投资方委派董事同意"（单方否决），却在说明段宣称已避免过度否决。

---

## 6. 用法

### 6a. 浏览器测试台（`lab/index.html`，零依赖）

拖一个 `.docx` / `.md` / `.html` 进去，立即出八维矩阵 + Max Severity 最终等级 + 平均分对照。文件在本地解析，不上传；jszip/mammoth 已 vendored 到 `lab/vendor/`，离线可用。

```bash
cd scripts/fa-ts-eval/lab && python3 -m http.server 3477   # 或任意静态服务
# 打开 http://127.0.0.1:3477/ → 拖文件 / 点「载入样例 TS」
```

本页 = **确定性层**（与 `office_create` 生成前自检 `capabilities/office-quality.ts` 同源逻辑），所以**本页结果 ≤ 完整评估结果**：样例 TS 在本页 Level 4，完整评估（含 LLM judge）Level 5。标「需 LLM」的三个维度（源材料忠实度 / 法律严谨性 / 表达清晰度）本页不打分。

### 6b. 命令行完整评估

```bash
cd scripts/fa-ts-eval
PY=/Users/xjwang/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3

# 只跑确定性层（无需 LLM，秒级）
$PY run.py --context fixtures/context_gaoneng-TS-v2.json --det-only --tag v2

# 生成 LLM judge 任务包（交给 DSH 子代理 / 人工 / 任何 LLM）
$PY run.py --context fixtures/context_gaoneng-TS-v2.json --judge judge/llm_judge.py --tag v2-task

# 合并已有的 judge 结果
$PY run.py --context … --judge-result reports/judge-results/xxx.json --tag final
```

新产物：复制 docx 到 `fixtures/`，写一个 `context_*.json`（生成日期、受众、源材料路径、assistant 自述），跑。

退出码：final ≤ 2 返回 0，否则 1——将来可直接做 CI 门槛。

---

## 7. 局限与后续

**局限**
- 单用例。论文的 Clause-Level / Transaction-Context 分析（按条款类别、按 B2B/B2C 切失败率）需要 ≥10 份 TS 才有意义。
- 单 judge。论文用 3 模型 council + 匿名排名降低偏差；本次是一个 DSH 子代理盲评。judge 间一致性（论文 §7 提到的 inter-rater agreement）未测。
- 法律判断依赖 judge 的参数知识，未接法条库。LJ-03 的结论应视为"值得复核的线索"而非法律意见。
- 确定性检查器的正则面向"X 万元 / Y%"这类中文金额写法，换英文 TS 或"人民币贰仟万元"纯大写写法会漏。

**后续（若要集成）**
1. ~~**先修产物回流（P0，与评估框架无关也应修）**~~ **已完成（2026-11-24）**：三层防御——desktop `importAgentGeneratedFile` 默认 `room:false`；gateway `file-kind.ts` 的 `effectiveIngestPipelines` 在 `registerImportedFile` 和 `setVersionIngestor` 消费端强制产物 `room/wiki=false`；读取侧 `notFromArtifactFile` 在 Room 上下文摘要 / `roomAppliedEntities` / FA 会前简报三处剔除产物来源的 fact。测试 `tests/files-artifact-facts-guard.test.ts`（13 用例，含反向验证）。**存量库里已回流的 10 条污染事实未清理**（读侧已拦，Agent 看不到；需要的话单独跑一条 delete）。
2. **接 `AgentResolver`**：judge 层换成 gateway 的 runtime，符合 AGENTS.md 硬边界 2（业务模块禁直连模型 API）。
3. ~~**挂到 `office_create` 后置**~~ **已完成（2026-11-24），改为生成前在 html 上检查**：`capabilities/office-quality.ts`（TS 重写 DET-01/03/04/05/06/07/09，零外部依赖，packaged 可用），结果随 `success()` 的 `qualityFindings/qualitySummary/hint` 回 Agent；工具 description 和 `agents/main/SYSTEM.md`「对外文件发出前自检」要求 Agent 在回复「未核实」区逐项列出。**只检查不拦截**（检查器有假阳性，硬拦会让 Agent 卡重试循环）。对首份 TS 的 html 回归：6 个 L3/L4 全部抓到。测试 `tests/office-quality.test.ts`（17 用例）。
4. ~~**生成路径收口到 doc-writer**~~ **不做**：`agents/main/SYSTEM.md` 第 38 行明确"Word 成品由你直接经 office_create 生成"是设计如此；改为把 doc-writer 缺的约束（二手转述标注、日期时效、内部批注、脱敏、算术回算）作为「对外文件发出前自检」补进 main SYSTEM.md 第 2 条（main-direct/main-lite 是薄壳，声明与 main 一致，无需同步）。注意 SYSTEM.md 从 24.9KB 涨到 25.7KB，规范警告已接近注意力上限——下次加规则前先删旧规则。
5. **用例扩充**：FA 场景还有 BP、尽调报告、会前简报、会后纪要（doc-writer SYSTEM.md 列的 6 类文书）。每类一份 rubric 变体，共用 DET-01/06/07/08/09 和聚合器。
6. **多 judge 一致性**：本次单 judge 给 L5、确定性层给 L4。按论文做法接 3 个 judge 做 council + 匿名排名，并测 inter-rater agreement。
7. **Test Robustness 回归**：同一指令跑 N 次，测数字/条款的稳定性——论文 LENS-CRAFT 的第 9 维，当前单产物测不了。
8. **memory 管线的同类风险**：产物走 `memory: true` 会把生成内容存成记忆；若 Agent 把记忆当事实检索，同样会闭环。本次未动，留作 memory 域的后续项。
