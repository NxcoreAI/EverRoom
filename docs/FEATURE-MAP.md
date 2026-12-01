# EverRoom 功能地图（Feature Map）

> 用户视角的功能 → 实现位置 → 验证判据。**改任何功能前先在此定位，改完跑对应验证。**
> 建立于 2026-11-23。新增页面/模块/agent 时同步本表；表名等细节以代码为单一真源（数据库表看 [schema.ts](../apps/gateway/src/infrastructure/database/schema.ts)，页面全集看 [navigation.ts](../apps/desktop/src/renderer/src/data/navigation.ts)）。

## 主视图（15 个 PageId）

视图切换无路由库：`App.tsx` 的 `useState<PageId>` + [navigation.ts](../apps/desktop/src/renderer/src/data/navigation.ts) 定义全集，[PageCanvas.tsx](../apps/desktop/src/renderer/src/components/PageCanvas.tsx) 条件渲染。侧栏点击 / `nxcore:app:navigate` DOM 事件 / Agent 导航请求三路触发。

| 视图 (PageId) | 用户看到什么 | renderer 位置 | gateway 模块 | 涉及 agent | 验证 |
|---|---|---|---|---|---|
| Home `home` | 最近 Room、快捷入口 | `components/pages/HomePage.tsx` | diary, context-rooms | main / main-lite | 手动：起 `pnpm dev` 看首页渲染 |
| Context Room `rooms` | Room 列表 + 详情（文档/资料/记忆/关系图/日程/待办/邮件） | `components/context-room/`（`ContextRoomPage.tsx`、`ported/` 移植编辑器、`operations/`） | context-rooms, knowledge, documents, memory, materials | context-room, room-corrector, knowledge | desktop `tests/context-room*`（28 个）+ gateway `tests/context-room* room-context*`（11 个） |
| 文档 `docs` | 全部文档库、预览 | `components/pages/DocsPage.tsx` | documents, files | doc-writer, multimodal-document-parser | gateway `tests/document* doc-* word-* office-* yjs-*`（39 个） |
| 现实感知 `recording` | 事件卡实时转写、屏幕/视觉感知面板；**常驻 DOM 不卸载**。FA 版侧栏没有录音入口（2026-11-26 晚用户要求先隐藏，页面代码都在） | `components/reality/`（内嵌 `recording/`） | reality, perception, asr, screen-memory | transcription-summary | gateway `tests/reality* asr* perception*` |
| 数据源 `sources` | 本地目录/GitHub/Obsidian/连接器、飞书（lark-cli）/腾讯会议（tmeet）本地授权 + 文档/会议录制导入（二级页 ingest/connectors）。FA 版不再占整页：从名单一栏底部的“连接应用”打开弹窗，已连接在前、待连接在后，可按名称和分类筛（`fa-workbench/dialogs/FaConnectDialog.tsx` + `SourcesPage embedded`）；整页保留作兜底 | `components/pages/SourcesPage.tsx` + `pages/sources/` + `ConnectorDocumentImportPanel.tsx` | ingest, connectors, documents(import) | connector-mapper, ingest-filter | desktop `tests/*source* tmeet-auth-controller agent-auth-controller` + gateway `tests/ingest* connector* document-import-*` |
| 文件 `files` | 文件库、Office 原生预览标签、导入 | `components/pages/FilesPage.tsx` | files, ingest | — | gateway `tests/file*`（6 个）+ desktop `tests/files-*` |
| 记忆 `memory` | 总览/原子记忆/对话/场景/画像/写作风格等 10+ 面板 | `components/pages/MemoryPage.tsx` + `pages/memory/` | memory | knowledge | gateway `tests/memory*`（6 个）+ desktop `tests/memory-*` |
| Wiki `wiki` | Wiki 树 + Markdown 正文 + 图视图 | `components/pages/WikiPage.tsx` | knowledge | knowledge | gateway `tests/knowledge*`（16 个）+ desktop `tests/wiki-*` |
| Agent Office `office` | 本机 agent 状态、昼夜时钟 | `components/pages/AgentStatusPage.tsx` | local-agents, agent | main 系列 | desktop `tests/local-agent*` |
| 日记 `diary` | 时间轴（最新在上）、事件跳转 | `components/diary/` | diary | diary | gateway `tests/diary-*`（2 个） |
| 定时任务 `schedules` | agent 定时任务创建/启停 | `components/pages/AgentSchedulesPage.tsx` | agent-scheduler | — | gateway `tests/agent-scheduler*` |
| Agent 连接 `agent-connections` | 外部 agent 接入（token/端口） | `components/pages/AgentConnectionsPage.tsx` | agent-access | 外部 agent | gateway `tests/agent-access*`（2 个） |
| 设置 `settings` | 账号/runtime/MCP/连接器/屏幕记忆/预算/更新；onboarding 宿主。FA 版从名单一栏左下角的账号头像打开弹窗，左导航加右侧卡片（`fa-workbench/dialogs/FaSettingsDialog.tsx`，设置页本身不改）；整页保留，引导流程仍用 | `components/pages/SettingsPage.tsx` + `settings/` | runtime-config, system, ai-relay, external-calls, mcp | — | gateway `tests/runtime-config* config*`（4 个） |
| Office 文档 `office-document` | 顶栏动态标签；**页体由主进程 WebContentsView 叠加渲染**，React 侧只是空态兜底 | `App.tsx` + `PageCanvas.tsx` 分支 | files + office 桥 | slides-* 系列 | desktop `tests/office-*`（15 个） |
| 灵感 `inspiration` | 截图捕获/视觉理解查看；**当前无导航入口（遗留/隐藏）** | `components/pages/InspirationPage.tsx` | files, vision-ocr | ? | — |

## 全局层（非 PageId）

| 层 | 位置 | 说明 |
|---|---|---|
| Agent 对话面板 | `components/agent/`（约 30 文件）+ `AgentPanel.tsx` | 右侧常驻：聊天、@点名、执行时间线、slides 进度卡 |
| ⌘K 搜索 | `fa-workbench/search/`（`FaSearchPalette.tsx` 是面板，其余是检索层，走查记录见 [fa-pages-audit-2026-11-28.zh-CN.md](design/fa-pages-audit-2026-11-28.zh-CN.md)）。名单顶部的搜索按钮和 ⌘K 打开。找的是工作台里展示的全部数据，分八类：项目、投资人、事件、日程、通讯录、待办、资料、对话；选“全部”时按类分组、每类列前四条，右侧“查看全部”进那一类。结构化数据在渲染层从数据底座的行建索引、当场匹配（`index*.ts` 建记录，`match.ts` 打分，`query.ts` 分组和没输入时的建议）；文件、文档、对话的内容走网关 `search` 模块的全文检索，由 `content.ts` 转成记录并进“资料”“对话”。没有输入时列最近打开、即将开始的日程、快到期的待办。点了结果由 `navigate.ts` 带到那一处（项目开到哪一块、总助手切到哪一页、文件在哪里打开），`reveal.ts` 把落到的那一行滚到眼前并高亮。联系方式是隐藏字段：搜得到，不显示（下一行也不露，`tests/fa-search-contact.test.ts`）。样式在 `search/search.css`；`components/search/` 只剩高亮分段和面板文案的登记 | `tests/fa-search.test.ts`、`tests/fa-search-palette.test.tsx`、`components/search/search-highlight.test.ts`；浏览器验证页 `mock-search.html` |
| 顶栏/侧栏 | `TopBar.tsx`（Room/Office 标签）、`fa-workbench/FaSidebar.tsx`（名单一栏：网关状态、账号、连接应用） | |
| Onboarding 闸门 | `components/onboarding/` | RuntimeConfigGate → Memory/Room Gate 五级 |
| 高风险导入审查 | `HighRiskImportReview` | 配合 main 进程 `high-risk-import-coordinator.ts` |

## Gateway 模块（apps/gateway/src/modules/，41 个，按域分组）

组合根 [create-server.ts](../apps/gateway/src/server/create-server.ts)（2387 行，56 处 register）；OpenAPI 在 `http://127.0.0.1:<port>/docs`。

**会话与运行时**
| 模块 | 职责 | 测试 |
|---|---|---|
| agent | 会话/run 全生命周期；**AgentResolver 是业务模块拿模型 runtime 的唯一边界**；runtime-factory 注册 agent 档位 | 11 |
| agent-access | 外部 agent 接入 token（scope 签发/吊销）+ MCP 读写工具 | 2 |
| agent-debug | 调试 trace 环形缓冲 + 归档 + 只读查询 | 2 |
| agent-scheduler | 定时任务 CRUD + 本地时区→UTC 触发 | 1 |
| local-agents | ACP 子进程 runtime 适配、本地 agent 派发与委托 | 3 |
| ai-relay | new-api 中转（短期令牌，进程内不落盘） | 1 |
| runtime-config | runtime 配置 REST + 真实连通测试 | 4 |

**知识与房间（FA 业务域）**
| 模块 | 职责 | 测试 |
|---|---|---|
| knowledge | 最大域（1.3 万行）：Room wiki、实体注册、四步路由瀑布、关系图（默认只显示 FA 语义边 + 手动边，共现边隐藏）、FA 关系自动抽取→两端 Room 齐备即自动投影房边（`fa-relations.ts`，队列退化为纠错队列）、写作路线导图、FA 关系 | 16 |
| context-rooms | Room 核心：CRUD/概览投影/重复合并/纠正/本地动作 | 11 |
| fa-archive | FA 机构档案：基金/投资/仓位确认制三表、事实五档、会议简报、机构匹配；会后反馈确认可给跟进任务指定负责人 | 7 |
| fa-console | FA 分析控制台只读 REST（节点注册表，不代执行） | 归入 fa 组 |
| fa-workbench | FA 工作台数据底座：交易（十五环节 + 环节历史，一个项目只有一笔进行中）、接触记录、待确认队列（逐条 / 批量 / 自动入库可撤销）三张表；只读 REST `/v1/fa-workbench/*`：名单（带十五环节清单）、今日、项目详情、时间线、项目资料（文档 + 知识库归到项目的文件，文件清单由 knowledge 模块提供）、机构档案。写服务已备，写接口在落地第三段接入 | 3 |
| fa-source-import | 数据迁移：设置页选一份线上库的备份（SQL 文本；二进制备份交给本机 pg_restore 转），预览、导入。项目、机构、投资人各建房间，项目还要在界面的房间表里有一行（对话和助手写文档认的是这一行；空记录的形状在 `modules/fa-data/project-room.ts`），导完紧跟一次补数据把它补上，旧模型两张表补行，按线上版触发器补自动打勾。接口 `POST /v1/fa/source-import/preview`、`/run`、`GET /last`；解析在 `modules/fa-source-import/dump.ts`，写入在 `service.ts`；流水表 `fa_source_imports`（迁移 0092）。设置页入口 `components/settings/DataMigrationSettingsSection.tsx` | gateway `tests/fa-source-import.test.ts` |
| fa-sync | 和云端 FA（everroom_fa_saas 的 `/api/v1/fa`）同步。SaaS 定：整表拉取，不做变更流水、墓碑和过期校验；云端为准；规则在云端跑；先推后拉。本地：写入观察点把人工和助手的写入放进出站箱（`fa_sync_outbox`），推 create/update/delete；拉取按表翻页写本地，再用云端编号集合删掉本地多出来的行；账号对照 `fa_sync_account_map`；同步状态 `fa_sync_state`（迁移 0096）。云端登录态由桌面端主进程推进网关（`POST /v1/fa-sync/session`），登录后每 5 分钟一轮。接口 `/v1/fa-sync/status`、`/run`；设置页入口 `components/settings/FaSyncSettingsSection.tsx`。方案 [fa-cloud-sync-plan.zh-CN.md](design/fa-cloud-sync-plan.zh-CN.md) | gateway `tests/fa-sync.test.ts` |
| fa-data | FA 内容区的数据底座：照 SaaS 的表新建 20 张（项目、工作项进度、对接记录、立项评估、交割、待办、会议、项目文件、分发记录、路演小结、机构、投资人、选项、同事，加四张扩展表和一张新旧编号对照）。读写走一个接口 `/v1/fa/<资源名>`：列出、取一条、新增、修改、删除。规则写在接口里（成员；导过备份的本地库，本地当前用户是超级管理员；线索的立项评估检查、不接和丢失的原因、待办自动建日程、分发和排会自动打勾），每次写入记活动（来源是人工、助手或规则，可带依据）。启动时把旧模型的数据抄进新表，建本地当前用户和选项预置，给界面的房间表里缺行的项目补一行（缺着时在项目里发一句话会被拒）。界面从内容区改版的第二段起接，方案见 [fa-project-content-area-plan.zh-CN.md](design/fa-project-content-area-plan.zh-CN.md) | 6 |
| fa-meeting | 会议前后自动化：从腾讯会议（随包 tmeet 命令行）和飞书会议（lark-cli，`vc` 和 `minutes` 两组命令）只读地收录制和转写。对上日历里的会后（`calendar_events`，按时间 ±60 分钟、参会人、标题打分；单候选有证据自动对，多候选领先 2 分才自动对），转写和平台纪要写进项目的 Room 文档，助手（agents/fa-meeting）整理成草稿进“等你确认”（`fa_inbox_items` 的 `minutes`，经 `fa-workbench/inbox-handler.ts` 的扩展点）；会前 24 小时内出简报，要点由助手写。确认一次写日程、对接记录、待办和勾，来源记助手，一个事务；驳回什么都不写。同一场会只出一份草稿（重复录制、重启补跑都不重复）。两张表 `fa_meeting_records`、`fa_meeting_briefs`（迁移 0094）。接口 `/v1/fa-meeting/*`。飞书搜会议、搜妙记按企业算月度额度，用完记“停到什么时候”，下一个 1 号恢复 | gateway `tests/fa-meeting-*`（6 个）|
| fa-data-mcp | FA 数据的 MCP 服务：助手读写 FA 数据的唯一入口，21 个工具（读 5 个、写 10 个、文件类 5 个，另含新建项目、改状态、记工作项、打勾、记反馈 5 个专门工具；写里的 `fa_project_summary` 往项目概览页写一条成果）。写入全部走 `fa-data` 的 `FaDataService`，权限、规则、动态和界面一致。提示词分四层加载：常驻的只有工具定义（约 3200 个 token），操作指南（10 篇）用 `fa_guide` 按主题读，字段说明（19 类）用 `fa_schema` 按需读，全文字段用 `fa_get`。两个入口：应用里的助手在进程里调（`pi-tools.ts`，只在页面标签以 `FA ` 开头的对话里出现），本机 MCP 客户端走 `POST /v1/mcp/fa`（网关令牌）。守三样界面上没有的保护：范围（项目对话只动当前项目、总助手不改项目档案）、并发（`expected_updated_at`）、删除确认。给云端同步留的接缝：`FaDataService.observeWrites` 写入观察点、结果里的 `sync` 标记。方案见 [fa-data-mcp-plan.zh-CN.md](design/fa-data-mcp-plan.zh-CN.md) | gateway `tests/fa-data-mcp-*`（7 个）|
| fa-materials | 资料整理：读各种格式的文件，逐句逐格找数（约 90 个数据项：融资、公司、财务、客户、市场、团队、条款），每个数带期间、单位、实际/预测、原话和原文位置；找七类冲突（值/口径/单位/正文对表格/图对文字/期间/算术）；冲突和该有而没有的数进“等你确认”（`fact` 种，经 `fa-workbench/inbox-handler.ts` 的扩展点），确认后写定论和 `room_entity_facts`（带 `numeric.verifiedBy`，“已核事实”只出确认过的）。给主助手两个工具：`fa_materials_check`（写材料前取核实结果）、`fa_materials_organize`（发起整理）。六张表 `fa_material_*`（迁移 0097）。接口 `/v1/fa-materials/projects/:roomId/*`；桌面通道 `fa-materials` | gateway `tests/fa-materials.test.ts` |
| bp-template | BP 模板静态源（13 模块/赛道 T01-T18）+ `bp_template_get` 工具 | 2 |

**文档**
| 模块 | 职责 | 测试 |
|---|---|---|
| documents | 文档域核心（7100+ 行）：CRUD/版本/Yjs 协作/capabilities 插件（patch/重写/office 桥/审阅/配图）/导入导出；**外部导入**（`import/`）三通道：飞书 lark-cli / Notion OpenConnector / 腾讯会议 tmeet CLI（`tmeet-provider.ts`：一场云录制 → 纪要+待办+参会人+转写 一篇 Room 文档）；**office_create 生成前跑确定性自检**（`capabilities/office-quality.ts`：算术/时效/内部批注/身份证/空占位符/表格/标题，结果随 qualityFindings 回 Agent，只检查不拦截） | 39 + `document-import-*`（含 tmeet 17）+ `office-quality` |
| document-understanding | PDF/OOXML → CanonicalDocumentArtifact 缓存。各种格式按结构读（`readers/`）：PDF 文字层恢复表格和位置、扫描页和图片走本机 Vision 识图；docx/xlsx/pptx（含旧版经 LibreOffice 转换）读段落、表格、图表、批注、备注；html/eml/msg/文本/Markdown/CSV/JSON/XML/压缩包各有读取器（Outlook msg 的 GBK 正文按代码页解、只有富文本的正文自己解析 RTF）。依赖登记在 [docs/standards/document-parsing.md](standards/document-parsing.md) | `tests/document-understanding*`（2 个） |
| thesis-format | 论文模板解析与装订（子代理 parse/bind） | 5 |
| writing-style | 写作风格：确定性信号 → LLM 洞察（失败保旧） | 5 |

**内容输入**
| 模块 | 职责 | 测试 |
|---|---|---|
| ingest | 统一摄取：connector/本地文件/reality → room/wiki/memory 三链路 + LLM 过滤 + outbox | 6 |
| files | 文件库：CAS 去重存储、docx/xlsx 就地编辑、聚类。**产物（agent-generated/artifact-imported）不进 Room 抽取链路**（`file-kind.ts`：写入侧 `effectiveIngestPipelines` 强制 room/wiki=false；读取侧 `notFromArtifactFile` 在 Room 上下文/已应用实体/FA 会前简报三处剔除产物来源的事实行——防生成产物回流污染 `room_entity_facts`） | 6 + `files-artifact-facts-guard` |
| materials | 素材对象库：内容哈希回源图片字节 | 1 |
| clipper | 浏览器剪藏：截图/选区/VLM 分析 | 1 |
| connectors | 连接器网关侧粘合：JSONata 映射、删除级联清理 | 11 |
| data-migrations | 外部数据迁入（notion/openclaw/codex/claude/cherry/hermes 六源） | 3 |

**现实与感知**
| 模块 | 职责 | 测试 |
|---|---|---|
| reality | 现实事件 CRUD、转写段落编辑、事件广播 | 2 |
| perception | VLM 视觉推断落视觉节点（vlm-client 是全仓 VLM/OCR 客户端） | 4 |
| asr | 语音转写 job（阿里云 Paraformer） | 2 |
| processing | 转写后处理：分块摘要、标题、对话建议 | 1 |
| screen-memory | 屏幕 keyframe/interval 归段 + agent 摘要 | 1 |
| diary | 日记：多源采集 → LLM 生成 → 版本管理 | 2 |

**生成管线（slides）**
| 模块 | 职责 | 测试 |
|---|---|---|
| subagents | 子代理框架（1.17 万行）：bundle 注册/编排/并发预算/checkpoint + slides 全链路 | 31 |
| slides-layout | 布局树引擎：树 schema v1/v2 → pptxgenjs 指令编译 | 3 |
| slides-style | 风格卡提取（像素聚类）、预设缩略图、AI 生图 | 7 |
| slides-visual-review | 落页视觉复检（VLM 只判客观项） | 模块内嵌 |
| slides | 仅 1 路由：配图过目卡轮询 | 归入链路 |

**基础**
| 模块 | 职责 | 测试 |
|---|---|---|
| search | FTS5 全局搜索五类索引 + 中文分词 + 回填。搜索面板只用其中文件、文档、消息三类 | 模块内嵌 |
| memory | MemoryCore 客户端封装、Room 记忆归因/清退 | 6 |
| notifications | send_notification 工具（iOS/macOS） | 1 |
| external-calls | 外部调用预算（3 服务 × 3 scope × 日/月） | 1 |
| system | 健康检查 | server.test 间接 |
| demo | 演示种子 Room（幂等） | 无 |

## packages（7 个）

| 包 | 职责 |
|---|---|
| @nxcore/agent-contract | Agent 协议契约单一真源（session/run/message 类型） |
| @nxcore/agent-runtime | Runtime 抽象 + AsyncEventQueue + Unconfigured/Fake runtime |
| @nxcore/agent-runtime-pi | Pi coding-agent 适配：会话、MCP、上下文预算、工具守卫、工具按运行显隐（`when`，FA 数据工具靠它只在 FA 的对话里出现） |
| @nxcore/document-model | 文档内容 schema v3、块类型、索引探针 |
| @nxcore/reality-contract | Reality 事件协议契约 |
| @nxcore/migration-kit | 版本化迁移工具箱（registry/runner/备份/版本化存储） |
| @nxcore/connector-contract | 连接器平台契约（**在 submodules/everroom-connectors/ 下**） |

## 桌面端进程结构

- **main**（25 个子目录，根 [index.ts](../apps/desktop/src/main/index.ts) 5387 行）：核心枢纽是 `gateway/`（supervisor 拉起 Gateway + 32 个 `*-gateway-bridge.ts` IPC 转发）；其他大块：`office/`（28 文件）、`cloud/`、`security/`、`screen-memory/`、`recording/`、`agent-auth/`（飞书 lark-cli / 腾讯会议 tmeet / Notion ntn 三 CLI 本地授权控制器）
- **preload**：[index.ts](../apps/desktop/src/preload/index.ts)（1132 行）暴露 47 个命名空间（window.nxcore.*）。renderer 访问系统能力只经此处
- **shared**：跨层共享类型
- **随包预装 CLI**（构建期 `scripts/prepare-*.mjs` 拷到 `build/<name>/`，electron-builder extraResources 打包，运行时零网络安装）：lark-cli（飞书）、tmeet（腾讯会议）、ntn（Notion）、oo / open-connector、vision-ocr、acp-adapters、genoffice-runtime

## 入口分类（renderer）

| 类别 | 位置 | 说明 |
|---|---|---|
| 生产入口（2） | `renderer/index.html`、`renderer/permission-card.html` | electron.vite.config.ts 仅打包这两个 |
| mock 脚手架（22） | `renderer/mock-*.html` + `src/mock-*-entry.tsx` | 注入 mock `window.nxcore` 纯浏览器验证；**计划中应迁出产品树** |
| debug 页面（2） | `debug/agent-debug.html`、`debug/fa-console.html` | 独立 vite 配置，不参与生产打包 |

## FA 工作台（renderer 功能目录 `renderer/src/fa-workbench/`）

分支 FA 上，`home` 这个页面编号放的是 FA 工作台，不再是通用首页。改这里之前先看 [CODEX.md](../CODEX.md) 的 FA Workbench 节：视觉以原型 `docs/design/fa-workbench-demo.html` 为准，令牌是 `--fa-*`，类名一律 `fa-` 前缀，样式写在 `fa-workbench/styles.css`、`sidebar.css` 和 `dialogs/styles.css`。

| 部分 | 位置 | 验证 |
|---|---|---|
| 名单一栏 | `fa-workbench/FaSidebar.tsx` + `FaSidebarNav.tsx`，样式在 `sidebar.css`。顶部三个圆按钮（收起、搜索、新建项目），总助手卡片，项目名单；底部是账号头像（开设置弹窗）和“连接应用”胶囊（开连接应用弹窗，带已连接应用的图标）。投资人一栏已隐藏，机构档案从项目页进入；录音没有入口。名单区撑满剩余高度，底栏始终贴在窗口底部。项目名单按八种状态排（在推进、暂停、已结束），已结束收在最后、默认折起来，打开已结束的项目时自动展开；行下面是状态加正在做的工作。行首的头像是项目自己的：项目表里 logo 是完整网址或本地文件库条目（`file-…`）就用它，本地条目按文件编号读出图片；没有就用名字的缩写（`roster.ts` 的 `whoOf`、`faInitials`），圆点是状态。旧系统的头像存在已停用的 Supabase 桶里，用 `scripts/fa-import-legacy-logos.mjs` 下到本机、经 `POST /v1/fa-sync/import-logos?from=<目录>` 补进本地文件库（网关 `fa-workbench/import-logos.ts`），设置页「云端同步」也有一个直接补的按钮（走桌面端 `fa-logo-downloader.ts` 的下载程序，桶的密钥只在 `SUPABASE_SERVICE_ROLE_KEY` 环境变量里）。整份名单只有一个 Tab 停靠点，上下键走，Home 和 End 到头，回车打开。收成窄栏后照 Grok Bot 折叠后的样子排：上面是总助手的方块卡片和一条分隔线，中间只有项目头像（当前项目是浅灰方块，不描边），底部从上到下是展开、新建项目、连接应用三个图标和账号头像；在窄栏里新建项目时，起名输入框在该项目头像下面 | `tests/fa-workbench-views.test.tsx`、`tests/fa-sidebar.test.tsx`、`tests/fa-styles.test.ts` |
| 设置和连接应用弹窗 | `fa-workbench/dialogs/`：`FaDialog.tsx` 是外壳，里面的页面出错只在弹窗里提示；里层还开着抽屉或确认框时，Esc 和点外面只关里层。`FaDialogs.tsx` 持有三个弹窗（设置、连接应用、新建项目）的开关，开关的仓在 `dialogs/store.ts`，开关不放在 `App.tsx` 的状态里，开和关都不重画工作台。设置页装进弹窗时用 `lazySections`：第一次只画第一节，切到哪一节才挂载哪一节，挂过的留着。弹窗排在遮罩上面，投影只出现在底边以下。从弹窗里打开、又挂在窗口上的几层（数据源的管理抽屉、授权框）由 `dialogs/styles.css` 里的 `body:has(.fa-dlg) …` 规则抬到弹窗上面并恢复鼠标响应，清单在 `FaDialog.tsx` 的 `FA_DIALOG_PORTAL_NESTED`；弹窗开着时 ⌘K 不打开搜索面板 | `tests/fa-dialogs.test.tsx`、`tests/sources-page-connect-dialog.test.tsx`、`tests/settings-page-lazy-sections.test.tsx`、`tests/connect-filter.test.ts`、`tests/fa-styles.test.ts` |
| 新建项目 | 名单一栏顶部的加号（没收起时在顶部，窄栏里在底部）打开“新建项目”弹窗（`dialogs/FaNewProjectDialog.tsx`，照 Grok Bot 的“创建新 Bot”）：放大的头像预览、起名（预填不重名的默认名并全选）、六个形状和六个颜色的圆点、底部取消和创建。点创建才建项目：`createProject` 按默认名建好，再 `renameProject` 改成输入的名字；选的头像记在本机（`config.ts` 的 `setFaAvatarChoice`），名单里这一行直接用它。界面生成编号，房间状态提供方同步房间记录，再经 `knowledge.upsertRoom` 到知识库登记（名单读的是这一行）。不走通用的建房间接口，那个接口把类别定成"主题"并派子 Agent 整理 | 同上 + `tests/fa-sidebar.test.tsx`（加号打开弹窗） |
| 内容区 | `FaWorkbenchPage.tsx` 的框架 + `rail/FaRail.tsx` + `content/`：中间一栏，是主体，常驻，占剩余宽度。项目下分五页（2026-12-01 按用户的要求定）：概览只放助手做的东西（先自动总结、再成果）；进展放会变的进度（状态与关键数字、等你确认、项目甘特图、待办、交割合计）；投资人是机构的清单、分发和按周安排；资料放不怎么会变的资料（档案、立项评估、交割明细、文档和项目文件）；动态是时间线。概览（`content/InsightsBlock.tsx`）最上面是自动总结：后台 `fa-summary` Agent（`agents/fa-summary/`，无工具、后台模型档）按项目现在的资料写“项目是什么、现在到哪一步、下一步做什么”，存 `fa_ext_deal_summaries`（迁移 0100，一个项目一行，带资料指纹）。不靠用户先聊天：网关启动时给没有总结、或资料变过的项目补一次，之后每 10 分钟扫一次；打开没写过的项目时读接口顺带排一次重写；同一项目两次成功隔 1 小时（`apps/gateway/src/modules/fa-summary/service.ts` 的 `FaSummaryScheduler`，和 Room 概览再生一个做法）。资料没变过就不重写；过时时页面上说一句“正在重写”，打开着每 8 秒看一次。总结下面是助手成果：读 `deal_insights` 资源（表 `fa_ext_deal_insights`），助手在项目对话里做完一件事，用工具 `fa_project_summary` 写一行（类型、标题、正文、文件编号），这里按时间倒序画；人自己改的写入不产生这一行。两样都没有时写一句说明，并给到对话去的入口。进展（`content/ProgressOverview.tsx`、`StatusBlock.tsx`、`ConfirmBlock.tsx`、`GanttSection.tsx`、`ProgressBits.tsx`）：状态与关键数字、等你确认、项目甘特图、待办、交割合计。投资人（`InvestorsBlock.tsx`）单独一页：机构清单、分发、按周安排；线索没有这一页。资料（`ProfileBlock.tsx`、`MaterialsBlock.tsx`）：档案、立项评估、交割明细、文档和文件。动态（`ActivityBlock.tsx`）单独一页：时间线、打开会前简报和会议记录。一页里点数字或状态胶囊能滚到对应的那一段，或换到对应的页（欠材料去投资人页；资料页的档案段是 `#fa-sec-profile`，投资人页的机构段是 `#fa-sec-investors`）。数据在整页最外层一份（`content/FaLibrary.tsx` 的 `FaLibraryProvider`），名单和内容区共用，写完就地替换。投资人块在 `InvestorsBlock.tsx` + `InvestorDetail.tsx` + `InvestorPanels.tsx` + `InvestorWeekly.tsx`。总助手的内容区在 `content/FaGeneralContent.tsx`；概览上的“资料整理”是 `content/general/MaterialsOverview.tsx`（一行一个项目，冲突、缺口、数据几条，带“去处理”展开“等你确认”那一条和“看整理结果”打开项目资料块；接口回缺字段时整段不画）。项目资料块的整理结果在 `content/MaterialsIntelligence.tsx`（每个数的出处带值，关键数据已定几个）。每块自己的状态在 `content/model.ts`（纯逻辑）。身份行的状态胶囊点了跳到要处理的那一段（外壳上的 `FA_JUMP` 事件；`rail/FaRail.tsx` 的 `RailShell` 收）。各块开关状态记在 `FaWorkbenchPage.tsx` 的一个 Map 里，换项目回来还停在原来那一块 | `tests/fa-workbench-views.test.tsx`、`tests/fa-workbench-overview.test.tsx`、`tests/fa-content-model.test.ts`、`tests/fa-materials-overview.test.ts`、`tests/fa-office-preview.test.tsx`；验证页 `renderer/mock-fa-workbench.html`（`?bare=1` 让资料整理回缺字段的一份）（假数据在 `renderer/mock-fa-data.tsx`）；走查脚本 `.claude/fa-demo-check/real/app-workbench*.js` |
| 资料原位预览 | `fa-workbench/preview/`：`officeOpen.ts`（把“打开文件”的请求交给内容区）、`useFaOfficePreview.ts`、`FaOfficePreview.tsx`，样式在同目录的 `preview.css`。工作台页面上，点“资料”里的 Word、Excel、PPT、PDF 不进顶栏标签，在内容区里原位预览，清单让位；docx、pptx、xlsx 可编辑，保存走现有的版本链，PDF 只读。复用 Room 页的内嵌机制（`embeddedOffice.ts`、`officeViewport.ts`）。资料清单收到页面事件 `fa:materials-changed`（detail 带 roomId，一致才重取）就重新取数。原生视图在浏览器里看不到，要在真实应用里看 | `tests/fa-office-preview.test.tsx` + 真实应用 |
| 会议前后自动化 | `fa-workbench/meeting/`：`api.tsx`（经预加载层 `faMeeting` 取数，注入点 `FaWorkbenchProvider` 的 `meeting`）、`model.ts`（纯计算）、`MeetingInboxDetail.tsx`（“等你确认”里 `minutes` 这一种：草稿、对不上项目的录制、没有转写的录制，经 `content/inbox-details.tsx` 的登记表接进 `ConfirmBlock.tsx`）、`MeetingDraftDetail.tsx`（八段草稿，来源标记点开看原话，待办、新日程、跟进状态能去掉，态度能改）、`FaMeetingBriefView.tsx`（会前简报，占满内容区）、`TodayMeetings.tsx`（总助手的“今天的会”）、`ImportMeeting.tsx`（资料标题行的“导入会议”）、`hooks.ts`（简报开合和焦点、后台文档的轮询）、样式 `meeting.css`。会话按 3 秒出草稿、“今天”每 30 秒重取一次，验证页 `mock-fa-workbench.html?meetings=none\|one\|many[&paused]`；走查 `.claude/fa-meeting-check/real/meeting.js` | `tests/fa-meeting-inbox.test.tsx`、`tests/fa-meeting-model.test.ts`、`tests/fa-meeting-bridge.test.ts`；网关 `tests/fa-meeting-*` |
| 对话区 | `views/FaGeneralView.tsx`、`views/FaProjectView.tsx` + `brief.ts`（把数据写成 markdown）+ `thread.tsx` 的 `FaMarkdown`：右侧固定宽度的栏，只渲染 markdown，不放卡片。这一栏可以收起（见下面“页面骨架”那一行）：收起后内容区排到右边，只剩一条细边。总助手下是当天的简报，项目下是进展、待确认、投资人接触、待办。项目名和机构名是站内链接 | `tests/fa-workbench-brief.test.ts`、视图测试 |
| 项目对话 | `fa-workbench/chat/`：`FaChat.tsx`（两个对话共用的那一块：简报在前，对话在后，输入框在最下面；用户气泡、助手 markdown、打字提示（一轮回复在出字以前只画一行，这一轮有了助手消息就不再画“等回复”的占位行）、停止、允许和拒绝、选文档、选项目）、`FaProjectChat.tsx` + `useFaProjectChat.ts`（每个项目一段独立对话，每一轮带着当前项目）、`outputs.ts`（认出生成的云文档和文件，做成站内链接），样式在同目录的 `chat.css`。会话按作用域分开存（`components/agent/agentSessionScope.ts`），网关建会话时存下项目编号。助手写完东西发页面事件 `fa:materials-changed`；打开文件走 `nxcore:office:open`。在项目的文件里选中一段写下的批注（Word、Excel、PPT、PDF 的“评论”）由外壳记进待发送清单，列在输入框上面，发下一条消息时一并带给助手，不打字也能只发批注（`notes.ts`）；选“立即发送”的经页面事件 `fa:office:ask` 交给这段对话（`preview/officeAsk.ts`），工作台页面上外壳不切到旧房间页 | `tests/fa-workbench-chat.test.tsx`、`tests/fa-workbench-chat-notes.test.tsx`、`tests/fa-workbench-chat-typing.test.tsx`、`tests/ask-queue-sync.test.ts`、`agentSessionScope.test.ts`；验证页 `renderer/mock-fa-chat.html` |
| 总助手对话 | `fa-workbench/chat/FaGeneralChat.tsx` + `useFaGeneralChat.ts` + `runContext.ts`：会话归在“FA 总助手”名下、不归属项目，全局面板和项目对话都不列它。每一轮把当天的简报和全部项目的现状跟在用户原话后面带给助手（展开展示的只有原话），数据变了或隔五轮才再带一次；这段对话不写记忆。原话里只提到一个项目时不开运行，转给那个项目的对话并跳过去（`handoff.ts`），这里留一句已转给谁；助手问哪个项目或哪篇文档时列出来让用户点，点了同样转交，点过或取消过的按工具编号记着，回来不再问。 | `tests/fa-workbench-chat.test.tsx`；验证页 `renderer/mock-fa-chat.html`（导航里的“总助手”，加 `?frame=1` 只挂骨架和这段对话） |
| 页面骨架 | `fa-workbench/FaWorkbenchFrame.tsx`：每页中间是内容区、右边是对话区。对话区的开合在 `chat/chatPanel.tsx`，记在本机；收起后那一栏让出宽度，内容区排到右边一条 34px 的细边，细边中间的按钮放回来；收起只是藏起来，会话和正在写的回复都不受影响。收起和展开按钮的焦点互相交接，展开后对话滚回最下面。机构页没有对话区，也不出这个按钮 | `tests/fa-workbench-chat.test.tsx`（框架的 3 条）；验证页 `mock-fa-chat.html?frame=1` |
| 机构档案 | `views/FaInstitutionView.tsx`：整页，分栏表。从对话区的机构名进入 | 视图测试 |
| 数据通道 | `shared/fa-workbench.ts` ↔ `main/gateway/fa-workbench-gateway-bridge.ts` ↔ `preload` 的 `faWorkbench`；渲染层只经 `fa-workbench/api.ts` 取数 | `tests/fa-workbench-gateway-bridge.test.ts` |
| 内容区的数据通道 | `shared/fa-data.ts` ↔ `main/gateway/fa-data-gateway-bridge.ts` ↔ `preload` 的 `faData`。网关拦下的读写带着代码和出错的列回来（渲染层用 `faDataErrorOf` 取），不走全局的错误上报；应用还没重启时如实报“数据通道不可用”。渲染层的客户端在 `renderer/src/fa-workbench/content/FaLibrary.tsx` | `tests/fa-data-gateway-bridge.test.ts` |
| 外壳接线 | `App.tsx`：`data-shell="fa"`；工作台页面在 mac 上不出顶栏（名单一栏顶部的按钮行是拖动区）、不出全局 Agent 面板；不再自动启动首次引导。`navigate` 把 `settings` 和 `sources` 两个页面编号拦下来，调 `openFaDialog` 开弹窗；`nxcore:office:open` 在工作台页面上先交给项目的内容区，没人接手再开顶栏标签；名单收起后留一条窄栏（`data-fa-nav`） | 类型检查 + 真实应用 |
| 浏览器验证 | `renderer/mock-fa-workbench.html`（demo 里的虚构数据）；名单一栏和两个弹窗用 `mock-fa-shell.html` 和 `mock-settings.html?dialog=1`；项目对话用 `mock-fa-chat.html`（假的助手通道，按消息里的关键词演）；服务用 `vite.browser.config.mts`，`mock-fa-chat.html` 也能从应用自带的开发服务打开 | 逐页截图 |
| 文案 | `i18n/locales/*/faWorkbench.json`（命名空间 `faWorkbench`） | `tests/i18n.test.ts` |

第二段只读，能写的只有新建项目、起名和项目对话区里的发消息（2026-11-27 加）；总助手的对话 2026-11-27 也接上了（自己能答跨项目的事，写进某个项目的事转交给那个项目）。确认、驳回、新建任务都还没有，在第三段接入；对话区的问题按钮和引用在第四段接入。

内容区按五块改版的方案是 [fa-project-content-area-plan.zh-CN.md](design/fa-project-content-area-plan.zh-CN.md)，分五段做，每段做完停下来等用户过目。第一段“底座”只动了网关和桌面端的数据通道，界面还没变。

**应用身份**：这个分支打出来的应用是 Perago，不是 EverRoom。应用名的单一来源是 [package.json](../apps/desktop/package.json) 的 `productName`，包名是 `build.appId`（`ai.nxcore.perago`）。数据目录是 `~/Library/Application Support/Perago`。托管的记忆服务和知识服务用 8430、8431 两个端口（EverRoom 是 8420、8421），这样两个应用可以同时运行、各用各的数据。排障时看的数据目录和端口都是这一套，对照表在实施方案 `fa-workbench-implementation-plan.zh-CN.md` 的 16.6 节。

## 已知暗礁（改相关区域前必读）

1. `inspiration` 页无导航入口；`ConnectorConsolePage` 无消费方——动它们前先确认是否遗留
2. `recording` 页常驻 DOM 不卸载（PageCanvas 特殊处理），改动需保持此行为
3. `office-document` 页体在主进程 WebContentsView，renderer 侧改动不影响实际渲染
4. knowledge 与 context-rooms 共享多张表（room_entity_facts/room_relations 等），跨模块 schema 改动两头都要看
5. 主进程 `main/` 已有 47 个 >1000 行源文件（含 index.ts 5387 行）——新增逻辑优先建子目录而非续写大文件
