# EverRoom Agent 开发环境：现状对照与落地路线图

> 对照方法论：Lauren Tan（@poteto，SpaceXSI Grok Bot 团队）"信任倒金字塔"——投资优先级为 **API/架构设计 > lint/类型/编译器 > 运行时验证 > 自然语言规则（prose）> 人肉 review**。
> 方法论原文调研见 [lauren-tan-poteto-agent-engineering-methodology.zh-CN.md](./lauren-tan-poteto-agent-engineering-methodology.zh-CN.md)。
> 本文档回答两个问题：① 仓库里有没有给 agent 看的"功能地图"；② 她的方法论在我们这里的落地现状与差距。审计时间 2026-11-23，证据均经人工复核。

---

## 一、直接回答：功能地图没有，规范只有半页

**功能地图（feature map，从用户视角列出应用全部功能、每个功能的入口与"正常"判据）不存在。** 仓库里最接近的资产是 [README.md](../../README.md) 的 Architecture 节（L208-303）和 [docs/agent-document-development-sop.md](../agent-document-development-sop.md)，但它们是给人看的架构叙述，不是 agent 可导航的功能清单：gateway 39 个 modules、desktop 数百个 renderer 组件、22 个内置 agent，都没有一张"谁在哪、改哪找谁"的地图。

现有 agent 向自然语言上下文全军覆没级别的薄：

| 资产 | 现状 | 问题 |
|---|---|---|
| 根 AGENTS.md / CLAUDE.md | **不存在** | 通用 agent 工具（Codex/Claude/Cursor）在仓库根找不到任何入口文件 |
| [CODEX.md](../../CODEX.md) | 27 行，仅前端三节 | 只覆盖视觉移植/组件/样式；gateway、数据库、agent runtime、测试、提交流程全部无规范 |
| README Repository layout | 列了 apps/packages 骨架 | 未列 migration-kit、browser-extension；gateway 39 modules 无地图 |
| packages/*/README、apps/desktop/README | **全部不存在** | 六个契约/运行时包是导航黑洞，agent 只能逐文件猜 |
| docs/ 目录 | 71 份顶层 md | 47 份是 plan/design/report（slides 方向 44 份），无架构总览、无常驻索引 |

**为什么功能地图值得建**：poteto 团队把 feature map 列为验证基础设施的第一块拼图（官方演讲 P1/P2 10:19）——agent 收到"左侧栏那个东西"这类模糊指代时不再靠猜，人机共享一套词汇表；且它是 verify skill（Launch/Doctor/Drive/Evidence/Cleanup 五段）的目录页。我们做 FA 场景的 Room/BP/尽调流，恰恰有大量"用户口语指代 → 具体功能"的映射需求，这张图同时服务人类新人和 agent。

---

## 二、方法论落地现状总表（倒金字塔逐层）

| 层 | 落地度 | 现状 | 关键差距 |
|---|---|---|---|
| **API/架构** | 中高 | 统一 AgentResolver（业务模块禁直连模型 API，只能 `resolve(agentId)`）；agent.yaml 声明 capabilities+tools 白名单；契约包 agent-contract/reality-contract；不可变 Revision、每 agent 独立运行目录、最小权限 ContextGrant | desktop main/preload/renderer/shared 四层共用一个 tsconfig、无强制隔离；已发现反向越界 [saas-client.ts:37](../../apps/desktop/src/main/cloud/saas-client.ts#L37)（main import renderer 资产）；[main/index.ts](../../apps/desktop/src/main/index.ts) 5387 行 god file |
| **lint/类型** | 低-中 | 8 包 strict 类型链（gateway 六包含 noUncheckedIndexedAccess + exactOptionalPropertyTypes）；typecheck 在 CI | **全仓库零 linter、零 formatter、零 pre-commit hook**（pnpm-workspace.yaml L11-12 的 `publicHoistPattern: *eslint*/*prettier*` 是从未兑现的遗迹）；desktop tsconfig 缺 noUncheckedIndexedAccess；无 import 边界检查；CODEX.md "300 行规则"零固化——排除 vendor/build 后仍有 47 个 >1000 行源文件 |
| **运行时验证** | 中低 | 411 个测试文件；3 个确定性 e2e 冒烟脚本（agent-debug-smoke/offline-smoke/archive-e2e）；`render-layout-skills.mjs --check` 单一真源门禁已进 CI | CI 只跑 ~5/411 个测试（test:ci）；`pnpm test` 全量不在任何 CI；无 coverage；sync-slides-semantic-schemas.ts 的 `--check` 是现成门禁却未接入；无 macOS CI（开发目标平台！） |
| **prose 规则** | 低 | CODEX.md 27 行 | 无根 AGENTS.md；SYSTEM.md 公共段落在 18/22 个 agent 逐字复制无一致性检查；main 的 SYSTEM.md 24.8KB；无后端/DB/测试/提交规范 |
| **（对照）人肉 review** | 现行主力 | codex-review.yml AI review + 高风险文件人工批准 | AI review 被明确指示不跑测试——prose 层在补 lint 层的缺，正是方法论里的反模式 |

**最有"poteto 味"的三个现存实践**（说明团队本能方向是对的，缺的是体系化）：
1. [`render-layout-skills.mjs --check`](../../scripts/render-layout-skills.mjs)——从单一真源 spec 生成 agent skill 文档，CI 校验一致性：这就是"纠正 → 确定性检查"的标准范式；
2. agent.yaml 声明式权限 + 不可变 Revision——架构层消灭"agent 越权"这类错误；
3. agent-debug 冒烟脚本——agent 可自查的确定性验证。

---

## 三、落地路线图（按倒金字塔从宽到窄排序）

依方法论的顺序警告：**先把内环做实，再谈自动化放大**。以下 P0→P2 按投资回报排。

### P0 · 架构层（改造成让错误无法表达）

1. **desktop 分层 tsconfig + import 边界禁令**
   - `main`/`preload`/`renderer`/`shared` 各自 tsconfig（shared 被三方引用、不引任何一方）；
   - 用 ESLint `no-restricted-imports`（或 dependency-cruiser）禁止 renderer→main、main→renderer（连类型都不放行，共享类型进 shared/）——poteto 团队原话 "not even types"；
   - 顺手修掉 saas-client.ts:37 的反向资产引用（logo 移到 shared/assets）。
2. **根 AGENTS.md：仓库导航 + 规范入口**（对 Claude/Codex/Cursor 通用）
   - 精简为"地图 + 指针"，规范本体分域放 `docs/standards/`：frontend（现 CODEX.md 迁入）、gateway（模块边界、drizzle migration 规范）、agents（SYSTEM.md 编写规则、schema 同步流程）、testing（测试分层、冒烟脚本用法）；
   - 明确命令词汇表：typecheck / test / test:ci / 各冒烟脚本何时跑；
   - 每节 ≤30 行，总长可控——prose 层只写机器查不了的判断性规则。
3. **功能地图 `docs/FEATURE-MAP.md`**（金字塔地基，同时是 prose 层入口）
   - 按用户视角组织：桌面端各主视图（Home/Rooms/Documents/Memory/Sources/Files/Diary/Agent Office/Settings）→ 每个功能一行：入口路径 → 关键实现目录（renderer 组件 + gateway module + 涉及 agent）→ "什么结果证明它正常"（验证判据）；
   - gateway 39 modules 做一张模块清单表：模块 → 职责一句话 → 依赖的表/契约 → 测试文件；
   - 建立生成式维护：mock entry/路由/agent.yaml 都是结构化数据，可写脚本半自动生成骨架，人工补验证判据（参照 render-layout-skills 的单一真源思路，防漂移）。

### P1 · 静态检查层（每次纠正 agent 都沉淀为检查）

4. **引入 ESLint（flat config）+ 逐步累积规则**，优先级从高到低：
   - import 边界（上述 no-restricted-imports）；
   - `max-lines`（先 800 报 warn，压向 CODEX 的 300 目标）+ 对 47 个千行文件建豁免清单只减不增；
   - renderer 禁裸 `import electron`（必须走 preload API）；
   - 数据库 migration 目录变更必须伴随 schema 变更的检查；
   - 每条规则的报错信息写清"根因 + 正确做法"（把 CODEX.md 的 prose 变成现场触发的诊断信息）；
   - lint 进 CI（Windows CI 已有 typecheck，加一步成本极低）。
5. **把两个现成门禁接进 CI**：`sync-slides-semantic-schemas.ts --check`；`pnpm test` 全量（或分片）——411 个测试文件写出来却在 CI 只跑 5 个，是最大的浪费。
6. **SYSTEM.md 去重**：公共段落（回复风格/硬边界模式）提取到共享 include 或由脚本从单一真源生成（render-layout-skills 同款模式），加 `--check` 进 CI；修 main-lite 的序号 bug。

### P2 · 验证闭环层（给 agent 手和眼睛）

7. **verify skill 化**：把三个 agent-debug 冒烟脚本 + 功能地图组合成 `verify-everroom` skill（Launch/Doctor/Drive/Evidence/Cleanup 五段），agent 改完代码自己跑、自己留证（截图/日志断言输出）；
8. **desktop 端 Playwright/CDP 冒烟**：Electron 支持 CDP，agent 可驱动真实窗口截图比对——先覆盖主窗口启动 + Room 打开 + 文档编辑三条核心路径；
9. **测试分层入 CI**：unit（全量）+ smoke（每 PR）+ e2e（release 前）；补 macOS CI（当前只有 Windows runner，而 macOS 是开发目标平台）；
10. **schema/生成物漂移检查**：agents/*/schemas 与 gateway 契约的同步检查（第 5 条）、drizzle 迁移一致性检查。

### P3 · 多 agent 编组（内环稳定后再上）

11. coordinator 模式试点：一个常驻 agent 只管"跑验证 + 汇总证据"，不写码；
12. transcript 挖掘：定期把 AI review 和人工纠正记录过一遍，转成 lint 规则或 skill（pstack `/correct` 思路）——前提是 P1 的规则框架已就位，否则转化无处落地。

### 治理类（不占金字塔层但值得做）

- 根目录 [index.js](../../index.js)（22.9 万字符构建产物）已被 git 跟踪，.gitignore 写了但不生效——`git rm --cached` 移除；
- renderer 里 21 个 mock-*.html + 19 个 mock-*-entry.tsx 迁到 `apps/desktop/debug/`（那里已有隔离先例和"不参与生产打包"的配置注释）；
- docs/ 生命周期：plan→report 闭环后归档到 `docs/archive/`，slides 44 份收进子目录；二进制（docx/pdf）与试点原始数据移出 docs。

---

## 四、一句话总结

EverRoom 的 agent **运行时**架构（声明式权限、子代理调度、契约包）已经相当"poteto"，但 agent **开发时**环境恰好建反了：prose 层薄如纸（无地图、无 AGENTS.md），lint 层整层缺失，验证层有弹药（411 测试 + 3 冒烟 + 1 生成门禁）却没接上火。修正顺序不是补文档，而是**自上而下补金字塔：先分层隔离与功能地图，再上 lint 与 CI 全量测试，最后才是 verify skill 和多 agent 自动化**。
