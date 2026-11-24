# Lauren Tan（@poteto）AI Coding Agent 开发提效方法论调研报告

> 调研对象：Lauren Tan（网名 poteto / Potato），SpaceXSI Grok Bot 团队，pstack 作者，前 Meta React Compiler 核心团队、Cursor（现并入 SpaceX AI）。
> 调研时间：2026-11-23。方法：基于高可信一手来源（官方演讲整理页、YouTube 演讲/访谈逐字稿、pstack 开源仓库原文）逐条核实，二手转述仅作交叉参考并明确标注。

---

## 0. TL;DR

她的核心主张一句话：**AI 不生产垃圾，AI 是代码库环境的放大器——你的工作不是管 agent，而是把"纠正 agent"的每一次动作变成代码库里确定性的约束（更好的 API > lint/类型/编译器 > 运行时与形式化验证 > 自然语言规则），直到 agent 能自己验证、自己合并 PR。**

成果（一手数字，见 §4）：个人 3,127 PR/月（2026-10），团队 11,000 PR/月，revert 率约 0.5% 且随量上升而下降，稳定版约每天一发，性能（启动/打字/聊天切换）反而比发布时更快。

⚠️ 重要澄清：用户线索中"人工写的 AGENTS.md 平均只提升 ~4% 成功率"**不是 Lauren Tan 说的**，它来自 ETH Zurich 论文 [arXiv:2602.11988](https://arxiv.org/abs/2602.11988)（+4% 出现在 AGENTBENCH 子集；论文摘要结论是"不普遍提升成功率且推理成本 +20% 以上"）。她本人从未在演讲/访谈中引用该数字，只是把 AGENTS.md 归入倒金字塔中投资优先级最低的"prose"层。详见 §3-8 与 §5。

---

## 1. 来源清单与可信度分级

### 一手来源（本报告原则部分的依据）

| # | 来源 | 类型 | URL |
|---|------|------|-----|
| P1 | AI Engineer CODE 2026 官方演讲整理页《All Code Is Slop (Except Mine)》 | 大会官方编辑稿 + 官方幻灯片逐张整理（含确定性检查 7→167 图表、183 timers 时间线、月度 PR 柱状图 68→3,127） | https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine |
| P2 | 同上，官方 Markdown 全文（含逐字稿节选） | 官方 | https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine.md |
| P3 | 演讲原片（AI Engineer 频道，17:31） | 视频 | https://www.youtube.com/watch?v=O_zcc6Xl12g |
| P4 | Matt Pocock 访谈《LIVE: Poteto (creator of pstack) on shipping 1,000's of PR's a month at SpaceX》完整逐字稿 | 访谈转录（youtube-transcript.ai 抓取官方视频字幕） | https://youtube-transcript.ai/docs/live-poteto-creator-of-pstack-on-shipping-1-000-s-of-pr-s-a/download?kind=source （原片 https://www.youtube.com/watch?v=MN9dGgmLyso） |
| P5 | pstack 仓库 README（backnotprop/pstandalone 镜像，上游 cursor/plugins/pstack） | 开源仓库原文 | https://raw.githubusercontent.com/backnotprop/pstack/main/README.md （镜像 https://github.com/backnotprop/pstack ，上游 https://github.com/cursor/plugins/tree/main/pstack ） |
| P6 | pstack 官方指南《Verify the result and open a PR》 | 官方文档 | https://raw.githubusercontent.com/backnotprop/pstack/main/docs/guide/06-verify-and-ship.md |

### 学术来源（独立于 Lauren Tan，用于核验"AGENTS.md 作用有限"的外部证据）

| # | 来源 | URL |
|---|------|-----|
| A1 | Gloaguen, Mündler-Sasahara, Müller, Raychev, Vechev（ETH Zurich）：《Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?》arXiv:2602.11988 | https://arxiv.org/abs/2602.11988 |

### 二手来源（credible 技术媒体/社区整理，仅交叉参考，不作为原则依据）

| # | 来源 | 要点 | URL |
|---|------|------|-----|
| S1 | 量子位（QbitAI）中文整理 | 倒金字塔、月 3000/11000 PR、0.5% 撤回 | https://www.qbitai.com/2026/11/511830.html |
| S2 | Paul Kuo 英文澄清文 | 数字口径澄清（3000/11000/227 人/0.5%/6 个月） | https://paulkuo.tw/en/articles/agent-mistakes-into-checks/ |
| S3 | locdd.com 论坛帖 | 把 arXiv 论文与演讲绑定的中文拆解（含 +4% 数字来源） | https://locdd.com/t/topic/111229 |
| S4 | readcopilot 中文整理 | 2500 PR 时期的四层能力框架转述 | https://readcopilot.ionichina.com/articles/49789 |
| S5 | huangchiyu.com 观后感 | 183 timers、7→167 检查等细节转述 | https://huangchiyu.com/ChiYu-Blog/posts/lauren-tan-all-code-is-slop/ |
| S6 | teamday.ai 整理 | 倒金字塔英文摘要 | https://www.teamday.ai/ai/lauren-tan-spacexsi-grok-bot-11000-agent-prs-lint-rules |
| S7 | xiaohu.ai | outer/inner loop 转述 | https://xiaohu.ai/en/article/poteto-agent-engineering/ |

---

## 2. 方法论核心原则清单（每条注明来源与一手/二手属性）

### 原则 1：信任倒金字塔——投资优先级从上到下

把工程时间按"每单位信任产出"排序，金字塔越宽的层越值得投入，**成本沿箭头向下递增**：

```
codebase（好的 API 设计、架构、重构）          ← 最宽，最值得投入
static analysis（lints、types、compilers、tests、CI）
verification（formal、runtime）
prose（rules、skills、AGENTS.md）             ← 最窄
human review                                   ← 金字塔尖，最贵
```

- API/重构能**彻底移除**一个错误选项；lint/类型/编译器/测试能**拦截**代码仍允许的错误；运行时与形式化验证回答"属性是否成立、行为是否符合意图"；prose 只留给仍需判断力的决定。
- 一手：[P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)（官方整理页 "What would you trust an agent to merge in your sleep?" 一节 + 官方幻灯片逐张整理 "the poteto pyramid"）
- 二手一致：[S1](https://www.qbitai.com/2026/11/511830.html)、[S6](https://www.teamday.ai/ai/lauren-tan-spacexsi-grok-bot-11000-agent-prs-lint-rules)

### 原则 2：代码库花园（codebase garden）——现有代码是 agent 最大的输入源

- "code is memory"：代码库是 agent 看到的最大输入之一。留在仓库里的 workaround 会被下一个 agent 合理地当作"本项目的既定模式"；**每一份拷贝都让下一份拷贝更可能出现**（官方幻灯片：one workaround → copy → copy → the pattern）。
- 她的切身体感：2024 年上班审同事 3 个 PR，演讲时同期约 300 个。
- 清理 deprecated 代码改变的是"agent 从仓库学到什么"。
- 一手：[P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)（"The codebase itself is one of the largest inputs an agent sees… her analogy is gardening"）；[P4] 访谈 46:00（"a lot of the work actually is spent on gardening"）
- 二手一致：[S1](https://www.qbitai.com/2026/11/511830.html)

### 原则 3：确定性约束优先——"每次纠正 agent，都变成确定性检查或更好的 API"

- 原话（P2 逐字稿 9:10）："every time we correct our agents, it turns into one of these deterministic checks or we think about how to categorically eliminate that problem in the code through better API design, through better architecture."
- 具体实例（均在 P1/P2 官方页确认）：
  - **封禁 useEffect（业务层）**：Dune 框架只在选定的框架 API 内允许 `useEffect`，产品代码一律禁止——"nuance tends to lead slop, just design better APIs"。
  - **目录物理隔离**：顶层两个目录 `electron-renderer/` 与 `electron-main/`，依赖图分析器 + lint 规则禁止互相 import——官方幻灯片标注 **"not even types"**（连类型都不行），共享类型放 `shared/`。背景：Cursor 时代 agent 把 main 进程代码 import 进 renderer 造成 long task 卡顿。
  - **禁 99% 代码注释**：注释易过期、没人读、给 agent 提供"不做正确事情的 escape hatch"，且不可执行。指引放进 lint 诊断信息，在违规现场精准触发并指向根因。
  - **确定性检查累积**：官方幻灯片图表显示团队确定性检查从 2026-07 的 7 条涨到 11-01 的 **167 条**（7→17→38→90→139→149→157→167）。
- 反面案例（183 timers，P1/P2 官方时间线）：Cursor 某 agent 9 月 9 日用 `setTimeout(fn, 0)` 修了一个 flicker，旁边还写了注释解释为什么合理；10 月 3 日该 workaround 被拷进共享模块；10 月 17 日全库已有 **183 个 timers**，频繁创建销毁引发 major GC 卡顿——注释为每个局部决定辩护，而整个应用承受了它们的总成本。
- 一手：[P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)、[P2](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine.md)
- 二手一致：[S5](https://huangchiyu.com/ChiYu-Blog/posts/lauren-tan-all-code-is-slop/)（167/183 细节）、[S1](https://www.qbitai.com/2026/11/511830.html)

### 原则 4：验证闭环——"给 agent 手和眼睛"

- **runtime verification**：让 agent 自己把应用跑起来，用人类开发者同样的调试工具（Chrome DevTools Protocol）操作、截图、录屏、抓 trace/heap snapshot。如果 agent 看不到自己工作的结果，它就无法迭代——验证是"loop 之所以成为 loop"的部分（P4 16:00-18:00）。
- **feature map**：从用户视角给应用全部功能画一张"站点地图"，agent 收到"左侧栏那个东西"这类模糊指代时不再靠猜，形成人机共享词汇表（P1/P2 10:19）。
- **自定义 CLI**：把验证中确定性的部分封装成可复用的 CLI/driver——省 token、可测试、每个 agent 不再"每次重建世界"（P4 23:00 前：没有 CLI 时 agent 会各自重新发明验证脚本）。
- **形式化验证**（实验中、非银弹，P1/P2 10:52-11:30）：
  - **TLA+** 模型检查跨设备/平台的通知等主要用户流；
  - **Lean** 证明自研虚拟化库算法不会产生 flicker/jitter；
  - **Bombadil** property-based UI 测试，已抓到若干 UI bug；
  - statechart skill（pstack）从 TLA+ 模型生成用户视角的 Mermaid 状态图，供 reviewer 与截图/录屏对照。
- **review 收缩为看证据**："our code review process has now really shrunk into looking at verification artifacts instead — videos, screenshots, diagrams, formal verification"（P2 9:49）。
- token 结构：引用 Cindy Sridharan 案例——70% 日常 token 花在验证上，Tan 自己亦然；这些技术不新颖，是 agent 把"过去贵到用不起的好工程实践"变便宜了（P2 11:51-12:50）。
- 一手：[P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)、[P2](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine.md)、[P4](https://youtube-transcript.ai/docs/live-poteto-creator-of-pstack-on-shipping-1-000-s-of-pr-s-a/download?kind=source)、[P6](https://raw.githubusercontent.com/backnotprop/pstack/main/docs/guide/06-verify-and-ship.md)

### 原则 5：确定性/非确定性分界——机械的部分写成代码，判断留给 agent

- "我试图把确定性的部分抽出来变成代码（script/CLI），只把真正需要判断的部分留给 agent"（P4 21:50 附近）。迁移同理：codemod/AST 变换这种机械工作用脚本做，不让 agent 每次临场发挥。
- CLI 的价值：压缩上下文（早期上下文窗口是主要矛盾）、提高一致性、提速（agent 不用先写脚本再测试）。
- 一手：[P4] 访谈 19:39-24:50
- 二手一致：[S4](https://readcopilot.ionichina.com/articles/49789)

### 原则 6：多 agent 编组——幕僚长 + 领域 Bot + 云端 agent 群

- "我有超过 10 个幕僚长（chief of staff），各管一个领域：一个管 Grok Bot 桌面端性能，一个修用户报告的 bug，一个纯粹为了好玩在探索用别的语言重写"（P4 52:13）。
- Cursor Projects = 云端 coordinator agent（"executive chef / chief of staff"）：自己不干活，接收任务列表、派发并监督 sub agents；一次涌入 30 个 issue 时能自动决定分发拓扑（P4 42:41-44:00）。
- **full autopilot**：pstack 的玩法是每个 PR spawn 一组（可到 ~10 个）verifier agent 去 fuzz 应用、像真人一样点击找回归，自我修复后再进入可合并状态（P4 52:50）。
- **睡觉时自动合并（dark factory）**：验证 + 环境两者到位后，agent 合并自己的 PR，她睡醒后看 commit history 抽查，有问题就 revert/加 lint 规则（P4 52:00-54:00）。
- **review 变成抽样（sampling）**：像工厂质检员一样每天抽查，发现多个 agent 犯同类错误 → 修环境（skills/约束/lint/类型系统），而不是修那一个 agent（P4 49:34-51:45）。
- 一手：[P4]；automerge/fuzz 闭环见 [P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine) 第 7 节
- 注意：用户线索中的"领域工程 Bot 各自长期领域记忆"是转述概括；一手表述是"每个幕僚长负责一个领域（性能/bug/重写探索）"，"长期记忆"并非原话。区分见 §5。

### 原则 7：outer loop / inner loop——connector 自动拉上下文，消灭"人肉传话"

- inner loop = agent 工程师朝着一个"意图快照"写代码；快照会过期，新信息（bug 报告、约束变化）落在 Slack/Linear/X/email 里，人被迫当代理搬运工（P4 35:00-36:30）。
- outer loop = Grok Bot 这类带 connectors（Slack、email、calendar、Linear、X、Plaid 等）的个人 agent，持续订阅外部信号，把上下文直接喂给 inner loop 的 Cursor Projects——"你甚至不用打开 Cursor"（P4 40:49-44:00）。
- 具体例：让 agent 订阅 Slack 频道，每次出现 bug 报告就自动 triage——先用验证技能在 main 上复现（排除用户环境/数据/依赖问题），再修复。
- **发布触发自动化**：每次 cut release，Grok Bot 自动起一个新 Cursor project，对整个 build 做 fuzz（像真实用户一样使用），每发现一个 bug 就开一个 fix PR 并**自动合并**（P1/P2 16:07-16:50）。
- 她的管理哲学出处：Netflix 的 "context, not control"——教 agent 自给自足，而不是 micromanage（P4 41:37）。
- 一手：[P4]、[P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine)
- 二手一致：[S7](https://xiaohu.ai/en/article/poteto-agent-engineering/)

### 原则 8：技能库 pstack——把工程判断固化成可复用流程

- pstack 自述："pstack helps you write less, but higher quality code… gives you fearless parallelism"（[P5]）。
- 关键设计：
  - `poteto-mode` 是主入口，22 个 playbook（bug fix 先复现再修、perf 溯源、hillclimb、visual parity、overnight run、autopilot-full、babysit、shipping 等）；
  - **`/correct` skill**：挖掘历史对话中反复纠正的模式，"在最高层级修：architecture，然后 types/lint/CI，然后 tests，docs 放最后"，并维护一张"规则 ↔ 执行者"对照表——这是原则 3 的产品化；
  - **`/no-comments` + Comment Sicko 子代理**：评审前剥掉注释，把声称的约束转成可执行编码；
  - 验证技能族：`create-verification-skill`（生成项目本地 `verify-<app>` skill + feature map）、`maintain-verification-skill`（每日审计防漂移）、`create-formal-verification-skill`（TLA+/verifier 选型）、`statechart`；
  - **`create-verification-skill` 的自证要求**：生成器必须先端到端证明一次（launch → doctor → drive → evidence → cleanup，且 evidence 在 cleanup 后仍在），证明失败则不许用产出；
  - **形式化验证的诚实性要求**：验证一个属性时必须先在"故意破坏的变体"上看到检查失败——"a check you've never seen fail proves nothing"；
  - `benchmark-checklist`：七个问题审一个性能数字（限制因素、两侧是否同调优、是否违反物理上限、是否报错、交替运行中位数与极差、端到端是否相关、工作是否真在计时区域内）；
  - shipping：每个 PR 由一个**全新 agent** 独立验证（判断者 ≠ 写作者），只从底部连片验证通过的 PR 逐个合并；
  - `automations/benny`：Slack 收 bug 报告 → triage → 复现 → 修复并附真实 UI 证据。
  - "i don't believe in planning. the best spec is code."
- 一手：[P5](https://raw.githubusercontent.com/backnotprop/pstack/main/README.md)、[P6](https://raw.githubusercontent.com/backnotprop/pstack/main/docs/guide/06-verify-and-ship.md)

### 原则 9：顺序警告——先修内环，再谈工厂

- 结尾建议的执行顺序（P2 15:11 逐字稿）：agent 犯错时 → 先改 codebase（加 lint 规则防新增反模式）→ 清理旧 pattern → 把 verification story 做强。**"如果 inner coding loop 产 slop，自动化这个 loop 只会产出更多 slop，而且要往问题里砸越来越多的 token。"** 这些投资是自动化的前提。
- 一手：[P1](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine) 第 7 节、[P2]
- 二手一致：[S1](https://www.qbitai.com/2026/11/511830.html)

### 原则 10（补充，访谈）：领域专家比以往更值钱 + 可验证性是"暗工厂"的边界

- 模型越强，瓶颈越从 agent 转向"你能否把意图讲清楚"——领域专家（懂行 + tech-savvy）优势巨大（P4 06:51）。
- 对 one-way door（不可逆）领域的回答：**可验证性决定一切**。领域可验证 → one-way door 在某种意义上变 two-way（证明对了就敢合并）；无法程序化验证的领域，她明说没有答案（P4 55:46-59:30）。
- 一手：[P4]

---

## 3. 可落地实践清单（具体到仓库里要有什么）

以下按"你明天就能在仓库里做什么"组织，每条注明出处原则。

### 3.1 仓库结构（对应原则 1/2/3）

| 实践 | 具体做法 | 出处 |
|------|---------|------|
| 目录即上下文 | 顶层物理目录命名直接表达进程/层级边界，如 `electron-renderer/`、`electron-main/`、`shared/`（共享类型）| P1 Dune 节 |
| feature 目录约定 | 每个 feature 一个目录（Dune 的 features/ 注册发现机制；访谈：早期 Grok Bot 是 8 个 ≥1 万行的 god file，拆成 feature 目录后才约束住） | P4 30:32 |
| 文件命名承载约束 | 她的 side project 用 `tick.hot.ts` 命名表达"每 tick 运行、禁止分配"的约定 | P1 官方幻灯片 "Directory structure is a form of context" |
| 拆 god file | 大文件是 agent 复制坏模式的温床 | P4 31:26 |

### 3.2 Lint / 类型 / 静态检查（对应原则 3）

| 实践 | 具体做法 | 出处 |
|------|---------|------|
| no-restricted-imports 禁跨层 import | 用 ESLint `no-restricted-imports`（或 dependency-cruiser 等依赖图分析器）禁止 renderer↔main 互相引用，含类型；违反即 CI 失败 | P1/P2 |
| 禁业务层 useEffect | `no-restricted-syntax`/自定义规则：`useEffect` 只在框架白名单目录可用，产品代码报错；错误信息直接说明根因和正确做法 | P1 Dune 节 |
| 注释策略 | 禁绝大部分注释（团队口径"99%"）；把"为什么不能 X"的说明写进 lint 报错信息而非注释 | P2 8:20 |
| 纠正→检查的转化流程 | 每次在 review 中纠正 agent，问两个问题：① 能否改成一条会失败的检查？② 能否改 API 让这个错误无法表达？维护"规则↔执行者"表（pstack `/correct`） | P2 9:10；P5 |
| 检查数量追踪 | 团队确定性检查 5 个月内 7→167；把它当健康指标持续累积 | P1 官方图表 |
| 禁 unsolicited Markdown | 阻止 agent 自行写文档/规则文件自我正当化（"Source?" "I made it up"） | P1 官方幻灯片 |

### 3.3 验证基础设施（对应原则 4/5，最核心）

| 实践 | 具体做法 | 出处 |
|------|---------|------|
| 项目本地 verify skill | 运行 pstack `/create-verification-skill` 或等效：生成 `.cursor/skills/verify-<app>/`，含 **Launch / Doctor / Drive / Evidence / Cleanup** 五段说明 + `features/` feature map（每 feature 一个文件、4 个必需 H2），并要求生成器先自证一轮 | P6 |
| feature map | 从用户视角列出全部功能及"什么结果证明该功能正常"，作为人机共享词汇表 | P1/P2/P6 |
| control CLI | 给 agent 一个稳定 driver：少而可组合的子命令、破坏性操作带 `--dry-run`、渐进式子命令、错误信息说"该做什么"、rich `--help`、JSON 机器可读输出 | P6 |
| 证据即交付物 | PR 必须附 artifact：先红后绿的测试、before/after 视频、trace、截图；"A confident reply without evidence is a warning sign"；无法运行要回答 "inconclusive" | P6 |
| 完成条件前置 | 第一条 prompt 就写清 done 的判定（"text output stays byte-identical, the json parses… show me the evidence"），让 agent 面对"三个可运行的检查"而非"一种情绪" | P6 |
| 验证技能防漂移 | `/maintain-verification-skill` 每日（最好 cron/scheduled automation）审计：只读源扫描 + 实际驱动每个 feature，结局三选一 clean/changed/blocked，绝不改产品代码 | P6 |
| CDP 驱动 | runtime verification 用 Chrome DevTools Protocol（Playwright 胶水）让 agent 操作真实应用 | P2/P4 |
| fuzz 发布验证 | 每次 release 自动起 agent 项目对整个 build 做用户式 fuzz，发现的 bug 自动开 fix PR（验证充分后才敢 automerge） | P1 第 7 节 |
| 性能数字审查 | 任何 speedup/regression 过 `/benchmark-checklist` 七问，输出 faster/slower/no difference/inconclusive + run count、range、limiter | P6 |
| 判断者≠写作者 | shipping 时每个 PR 派一个全新 agent 独立验证；只合并底部连片验证通过的链 | P6 |

### 3.4 形式化验证（对应原则 4，按需）

| 实践 | 具体做法 | 出处 |
|------|---------|------|
| 事件顺序类属性 → TLA+ | "事件是否可能以坏顺序发生"类问题默认用模型检查器（TLA+ 任意语言可用）；如 job lease "a job must never run twice at once" | P6 |
| 算法/每输入类属性 → verifier/证明 | 自研核心算法（如虚拟化库）用 Lean 证明不会 flicker/jitter；"A property that must hold at every size can need a proof" | P1/P2/P6 |
| 检查必须见过失败 | 新检查必须先在故意破坏的变体上失败一次；TLA+ 覆盖记录"代码 ↔ commit"对应，重构后跑 maintain 更新 | P6 |
| 状态机可视化 | `/statechart` 从 TLA+ 模型生成 Mermaid 状态图，读者规则变 invariants，标出违规状态与最短路径；交付前在真实代码中复现每条 bug 路径 | P6 |
| property-based UI 测试 | Bombadil 这类库对 UI 做属性测试（实验性） | P2 |

### 3.5 多 agent 编排（对应原则 6/7）

| 实践 | 具体做法 | 出处 |
|------|---------|------|
| outer loop connector | 给个人 agent（Grok Bot 等）挂 Slack/email/Linear/X connector，订阅 bug 报告频道，自动 triage → 复现 → 派发到 inner loop 项目 | P4 35:00-44:00 |
| coordinator/chief-of-staff 模式 | 每个领域一个常驻 coordinator（性能、bug、探索性重写各一个），自己不写码，管理和派发 sub agents | P4 52:13 |
| burst 分发 | 一批（如 30 个）issue 涌入时让 coordinator 决定 agent 拓扑并分发 | P4 43:27 |
| 反模式巡逻 + 缓冲队列 | 常驻 agent 持续找 React 反模式，但**先只 append 到文档不修**；人每隔几天看一次聚成的模式再统一治理（避免纯执行模式丢失大局观） | P4 47:35 |
| full autopilot | 每个 PR spawn 一组 verifier agents fuzz + 自修复循环，达到可合并态 | P4 52:50 |
| 睡眠合并 + 晨间抽查 | agent 夜间自动合并，早上看 commit history 抽样，出问题 revert + 补 lint 规则 | P4 52:00-54:00 |
| transcript 挖掘 | 把过往会话当"流程的物化"：挖掘自己反复干预之处，转成 lint 规则或新 skill（pstack `/recall`、Matt 的同类建议） | P4 60:35-63:40 |

### 3.6 文化/角色（对应原则 10）

| 实践 | 具体做法 | 出处 |
|------|---------|------|
| 工程师新职责 | "the new job of the engineer is really to spend time on the environment"；不磨刀（Notepad 而非 Vim 类比）就会陷在低信任 micromanage 泥潭 | P4 26:14 |
| context not control | 沿用 Netflix 管理哲学：给上下文而非下指令 | P4 41:37 |
| 可验证性评估 | 上自动化前先问：本领域的改动能否被程序化验证？one-way door 占比高且不可验证 → 缓行 | P4 55:46 |

---

## 4. 已核实的关键数字（一手出处）

| 数字 | 出处 |
|------|------|
| 个人月 PR：68(3月)→254→352→685→1,113→2,401→2,732→3,127(10月)，累计 10,732 | P1 官方幻灯片柱状图 |
| 团队 11,000 PR/月；revert 约 0.5% 且随量上升下降；稳定版约每天一发；2026-10 约 227 人贡献过至少一个 PR | P1/P2 |
| 环境改造历时约 6 个月 | P1 |
| 确定性检查 7(7月)→167(11-01) | P1 官方图表 |
| Cursor timers：9/9 一个 → 10/3 进共享模块 → 10/17 共 183 个 | P1 官方时间线 |
| 验证占日常 token ~70%（Cindy Sridharan 案例 + Tan 自述一致） | P1/P2 |
| 早期 Grok Bot：8 个 ≥10,000 行的 god file | P4 |
| ">10 个幕僚长"、每 PR 可达 ~10 个 verifier、30 issue burst 分发 | P4 |
| （对照）访谈口径为"2,500 PR"，演讲口径为"3,000/3,127"——不同时点 | P4 / P1 |

> 二手澄清文 [S2](https://paulkuo.tw/en/articles/agent-mistakes-into-checks/) 补充：0.5% 只计 revert；后续 PR 修复的 bug 不在该统计内。此为对一手的合理限定。

---

## 5. "一手说的" vs "二手转述的" 对照

| 说法 | 属性 | 说明 |
|------|------|------|
| 信任倒金字塔五层结构与优先级 | ✅ 一手 | P1 官方整理页 + 幻灯片原文 |
| "代码库花园"、workground 被复制放大 | ✅ 一手 | P1（gardening 类比）+ P4 |
| 封禁 useEffect（业务层）、目录物理隔离 + 依赖图分析器 | ✅ 一手 | P1 Dune 节，"not even types" |
| 禁 99% 注释、lint 诊断给根因指引 | ✅ 一手 | P2 逐字稿 8:20 |
| "把 99% 的 review 注释变成 lint 规则" | ⚠️ 二手变体 | 原话是"禁 99% 注释"+"每次纠正变确定性检查"两件事，转述合并成了一句。检查数 7→167 是一手 |
| CDP 自查 + 截图/录屏/trace 作为 review 对象 | ✅ 一手 | P2 9:40 起 |
| TLA+ 模型检查、Lean 证明、Bombadil 属性测试 | ✅ 一手 | P1/P2（注明"实验中、非银弹"） |
| 幕僚长 + 云端 coordinator + 大量 agent | ✅ 一手 | P4 52:13、42:41 |
| "领域工程 Bot 各自长期领域记忆" | ⚠️ 二手概括 | 一手只说各幕僚长分管一个领域；"长期领域记忆"非原话 |
| 睡觉时自动合并、月合并上千 PR | ✅ 一手 | P4 52:00+、P1 数字 |
| outer/inner loop、connector 拉 Slack/Linear | ✅ 一手 | P4 35:00-44:00 |
| release → 自动 fuzz → 自动 fix PR → automerge | ✅ 一手 | P1 第 7 节 |
| "人工写的 AGENTS.md 平均只提升 ~4% 成功率" | ❌ 不是她说的 | 来自 [arXiv:2602.11988](https://arxiv.org/abs/2602.11988)：developer-written 在 AGENTBENCH +4%（SWE-bench Lite 上不显著），LLM 生成 -3%，推理成本 +20%+；摘要结论是"不普遍提升成功率"。该论文独立于她，[S3](https://locdd.com/t/topic/111229) 等中文帖把两者绑定。她本人只把 AGENTS.md 放进金字塔最低投资层，未引用此数字 |
| "Control Glass"、“Feature map 保存功能入口”等四层框架术语 | ⚠️ 二手（S4） | readcoplot 整理稿使用"Control Glass"等名词，一手演讲/访谈中未见该产品名；功能存在（CDP 采集 trace/heap snapshot）但名称是转述 |
| "70% token 砸在运行时与形式化验证" | ⚠️ 半二手 | 70% 用于验证是一手（引自 Cindy Sridharan 推文 + 自述）；"运行时与形式化"的细分是转述添加 |

---

## 6. 方法论的一句话执行顺序（综合一手）

1. 每次纠正 agent → 尝试改成 lint 规则/类型约束，或改 API 让错误无法表达（最高层优先）。
2. 清理仓库里会被复制的旧 pattern（除草）。
3. 建验证能力：verify skill + feature map + control CLI + CDP，让 agent 自己跑、自己留证。
4. 高风险属性上 TLA+/Lean/property-based（记得先看检查失败一次）。
5. 内环稳定后，再挂 outer loop（connector 订阅 Slack/Linear/release 事件）驱动云端 coordinator 与 agent 群。
6. review 退化为抽样 + 晨间看 commit history；可验证性不足的领域不要上 dark factory。

---

## 7. 全部引用 URL 列表

**一手：**
1. https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine （AI Engineer 官方演讲整理页）
2. https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine.md （同上 Markdown 全文）
3. https://www.youtube.com/watch?v=O_zcc6Xl12g （演讲原片）
4. https://youtube-transcript.ai/docs/live-poteto-creator-of-pstack-on-shipping-1-000-s-of-pr-s-a/download?kind=source （Matt Pocock 访谈完整逐字稿；主页版 https://youtube-transcript.ai/docs/live-poteto-creator-of-pstack-on-shipping-1-000-s-of-pr-s-a ）
5. https://www.youtube.com/watch?v=MN9dGgmLyso （访谈原片）
6. https://raw.githubusercontent.com/backnotprop/pstack/main/README.md （pstack README）
7. https://github.com/backnotprop/pstack （pstack 镜像仓库；上游 https://github.com/cursor/plugins/tree/main/pstack ）
8. https://raw.githubusercontent.com/backnotprop/pstack/main/docs/guide/06-verify-and-ship.md （pstack 验证指南）

**学术：**
9. https://arxiv.org/abs/2602.11988 （Evaluating AGENTS.md, ETH Zurich）

**二手（交叉参考）：**
10. https://www.qbitai.com/2026/11/511830.html （量子位）
11. https://paulkuo.tw/en/articles/agent-mistakes-into-checks/ （数字口径澄清）
12. https://locdd.com/t/topic/111229 （中文拆解，+4% 出处之一）
13. https://readcopilot.ionichina.com/articles/49789 （四层能力框架转述）
14. https://huangchiyu.com/ChiYu-Blog/posts/lauren-tan-all-code-is-slop/ （观后感，167/183 细节）
15. https://www.teamday.ai/ai/lauren-tan-spacexsi-grok-bot-11000-agent-prs-lint-rules
16. https://xiaohu.ai/en/article/poteto-agent-engineering/ （outer/inner loop）
17. https://ai.engineer/code/2026 （AI Engineer CODE 2026 大会页）
