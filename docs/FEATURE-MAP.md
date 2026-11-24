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
| 现实感知 `recording` | 事件卡实时转写、屏幕/视觉感知面板；**常驻 DOM 不卸载** | `components/reality/`（内嵌 `recording/`） | reality, perception, asr, screen-memory | transcription-summary | gateway `tests/reality* asr* perception*` |
| 数据源 `sources` | 本地目录/GitHub/Obsidian/连接器、飞书（lark-cli）/腾讯会议（tmeet）本地授权 + 文档/会议录制导入（二级页 ingest/connectors） | `components/pages/SourcesPage.tsx` + `pages/sources/` + `ConnectorDocumentImportPanel.tsx` | ingest, connectors, documents(import) | connector-mapper, ingest-filter | desktop `tests/*source* tmeet-auth-controller agent-auth-controller` + gateway `tests/ingest* connector* document-import-*` |
| 文件 `files` | 文件库、Office 原生预览标签、导入 | `components/pages/FilesPage.tsx` | files, ingest | — | gateway `tests/file*`（6 个）+ desktop `tests/files-*` |
| 记忆 `memory` | 总览/原子记忆/对话/场景/画像/写作风格等 10+ 面板 | `components/pages/MemoryPage.tsx` + `pages/memory/` | memory | knowledge | gateway `tests/memory*`（6 个）+ desktop `tests/memory-*` |
| Wiki `wiki` | Wiki 树 + Markdown 正文 + 图视图 | `components/pages/WikiPage.tsx` | knowledge | knowledge | gateway `tests/knowledge*`（16 个）+ desktop `tests/wiki-*` |
| Agent Office `office` | 本机 agent 状态、昼夜时钟 | `components/pages/AgentStatusPage.tsx` | local-agents, agent | main 系列 | desktop `tests/local-agent*` |
| 日记 `diary` | 时间轴（最新在上）、事件跳转 | `components/diary/` | diary | diary | gateway `tests/diary-*`（2 个） |
| 定时任务 `schedules` | agent 定时任务创建/启停 | `components/pages/AgentSchedulesPage.tsx` | agent-scheduler | — | gateway `tests/agent-scheduler*` |
| Agent 连接 `agent-connections` | 外部 agent 接入（token/端口） | `components/pages/AgentConnectionsPage.tsx` | agent-access | 外部 agent | gateway `tests/agent-access*`（2 个） |
| 设置 `settings` | 账号/runtime/MCP/连接器/屏幕记忆/预算/更新；onboarding 宿主 | `components/pages/SettingsPage.tsx` + `settings/` | runtime-config, system, ai-relay, external-calls, mcp | — | gateway `tests/runtime-config* config*`（4 个） |
| Office 文档 `office-document` | 顶栏动态标签；**页体由主进程 WebContentsView 叠加渲染**，React 侧只是空态兜底 | `App.tsx` + `PageCanvas.tsx` 分支 | files + office 桥 | slides-* 系列 | desktop `tests/office-*`（15 个） |
| 灵感 `inspiration` | 截图捕获/视觉理解查看；**当前无导航入口（遗留/隐藏）** | `components/pages/InspirationPage.tsx` | files, vision-ocr | ? | — |

## 全局层（非 PageId）

| 层 | 位置 | 说明 |
|---|---|---|
| Agent 对话面板 | `components/agent/`（约 30 文件）+ `AgentPanel.tsx` | 右侧常驻：聊天、@点名、执行时间线、slides 进度卡 |
| ⌘K 搜索 | `components/search/` | 走 gateway `search` 模块（FTS5 五类索引） |
| 顶栏/侧栏 | `TopBar.tsx`（Room/Office 标签）、`Sidebar.tsx`（导航+网关状态） | |
| Onboarding 闸门 | `components/onboarding/` | RuntimeConfigGate → Memory/Room Gate 五级 |
| 高风险导入审查 | `HighRiskImportReview` | 配合 main 进程 `high-risk-import-coordinator.ts` |

## Gateway 模块（apps/gateway/src/modules/，39 个，按域分组）

组合根 [create-server.ts](../apps/gateway/src/server/create-server.ts)（2328 行，55 处 register）；OpenAPI 在 `http://127.0.0.1:<port>/docs`。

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
| fa-archive | FA 机构档案：基金/投资/仓位确认制三表、事实五档、会议简报、机构匹配 | 7 |
| fa-console | FA 分析控制台只读 REST（节点注册表，不代执行） | 归入 fa 组 |
| bp-template | BP 模板静态源（13 模块/赛道 T01-T18）+ `bp_template_get` 工具 | 2 |

**文档**
| 模块 | 职责 | 测试 |
|---|---|---|
| documents | 文档域核心（7100+ 行）：CRUD/版本/Yjs 协作/capabilities 插件（patch/重写/office 桥/审阅/配图）/导入导出；**外部导入**（`import/`）三通道：飞书 lark-cli / Notion OpenConnector / 腾讯会议 tmeet CLI（`tmeet-provider.ts`：一场云录制 → 纪要+待办+参会人+转写 一篇 Room 文档）；**office_create 生成前跑确定性自检**（`capabilities/office-quality.ts`：算术/时效/内部批注/身份证/空占位符/表格/标题，结果随 qualityFindings 回 Agent，只检查不拦截） | 39 + `document-import-*`（含 tmeet 17）+ `office-quality` |
| document-understanding | PDF/OOXML → CanonicalDocumentArtifact 缓存 | 1 |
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
| search | FTS5 全局搜索五类索引 + 中文分词 + 回填 | 模块内嵌 |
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
| @nxcore/agent-runtime-pi | Pi coding-agent 适配：会话、MCP、上下文预算、工具守卫 |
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
| mock 脚手架（19） | `renderer/mock-*.html` + `src/mock-*-entry.tsx` | 注入 mock `window.nxcore` 纯浏览器验证；**计划中应迁出产品树** |
| debug 页面（2） | `debug/agent-debug.html`、`debug/fa-console.html` | 独立 vite 配置，不参与生产打包 |

## 已知暗礁（改相关区域前必读）

1. `inspiration` 页无导航入口；`ConnectorConsolePage` 无消费方——动它们前先确认是否遗留
2. `recording` 页常驻 DOM 不卸载（PageCanvas 特殊处理），改动需保持此行为
3. `office-document` 页体在主进程 WebContentsView，renderer 侧改动不影响实际渲染
4. knowledge 与 context-rooms 共享多张表（room_entity_facts/room_relations 等），跨模块 schema 改动两头都要看
5. 主进程 `main/` 已有 47 个 >1000 行源文件（含 index.ts 5387 行）——新增逻辑优先建子目录而非续写大文件
