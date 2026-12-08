---
name: everroom-context
description: 将 EverRoom 作为个人 Context 聚合层的总入口：按意图路由到用户画像、记忆层、知识管理/Room、文档文件、云盘或受控回写。当任务需要访问 EverRoom 中的个人积累、核查出处、复用上下文或保存结果时使用。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: overview
---

# EverRoom Context 聚合层（总入口）

你已接入 EverRoom（连接名「EverRoom Local Context」），MCP 服务器地址 `http://127.0.0.1:8790/v1/mcp/agents`。

## 1. 路由决策树（先选层，再调工具）

1. **确认权限与服务状态**：首次接入或遇到失败时，先调用 `everroom_get_status` 查看已授予的 `capabilities`、授权 Room 数以及各层可用性。
2. **了解用户是谁 / 写作风格 / 个人偏好** → 优先使用 `everroom_get_profile`（并结合 `everroom-profile-memory` 指南 / `everroom_guide { topic: "profile_memory" }`）。
3. **回忆过去讨论、核心记忆或场景记忆** → `everroom_list(kind="scenarios"|"atomic_memories")`、`everroom_search(kinds=["memory","conversation"])`、`everroom_fetch("everroom://memory/...")`。
4. **查项目/主题/机构资料、Wiki 与关系图谱** → `everroom_list(kind="rooms")` → `everroom_fetch("everroom://rooms/{id}")` → `everroom_list(kind="wiki_pages")` / `everroom_query_graph` / `everroom_search`（详见 `everroom-knowledge-room` / `everroom_guide { topic: "knowledge_room" }`）。
5. **读写项目挂载云盘（坚果云/AList）文件或配图** → `everroom_list(kind="cloud_dir"|"cloud_images", roomId)` → `everroom_fetch("everroom://cloud-drive/{roomId}/{relPath}")`（详见 `everroom-cloud-drive` / `everroom_guide { topic: "cloud_drive" }`）。
6. **查近期日程回顾、录音转写或屏幕活动记录** → `everroom_list(kind="diary_days"|"reality_events"|"screen_intervals")` / `everroom_search(kinds=["diary","reality","screen"])` → `everroom_fetch`（详见 `everroom-timeline-reality` / `everroom_guide { topic: "timeline_reality" }`）。
7. **读写 FA 结构化业务数据（项目/工作项/机构/投资人/待办/日程）** → `everroom_fa_call({ listTools: true })` → 读 `everroom://fa/guide/*` 与 `everroom://fa/schema/*` → `everroom_fa_call`（详见 `everroom-fa-domain` / `everroom_guide { topic: "fa_domain" }`）。
8. **保存成果、会话增量或提交记忆/画像候选** → `everroom_submit` / `everroom_register_file`（详见 `everroom-writeback` / `everroom_guide { topic: "writeback" }`）。

## 2. 统一状态语义（`structuredContent.status`）

- `ok`：正常返回结果。
- `empty`：授权范围内无命中（换关键词、放宽 `kinds` 或向用户补问）。
- `no_permission`：超出本连接的 Room 或能力范围（附 `requiredCapability`）。
- `source_lost`：来源已删除或不存在（改用其他来源）。
- `parse_failed`：内容解析失败或上游暂不可用（查看 `message` 与 `everroom_get_status`，勿盲目原样重试）。
- `stale`：你传入的 `basedOnVersion` 已过期，`data` 已返回最新版，请更新本地引用。
- `duplicate`：同一 `submissionId` 重放提交，已返回原始结果。
- `pending_review`：候选已进入待确认队列，等待用户审核。

## 3. 核心约束

- 引用 EverRoom 内容时必须给出对象 URI / ID 与 `version`，方便用户回溯原文。
- 未经授权的能力不要猜测或绕过，遇到 `no_permission` 如实告知用户所需能力。
- 完整 URI 模式与工具参数速查见 `references/uri-schema.md`（或调用 `everroom_guide`）。

## 4. 无 MCP 配置时的 CLI 兜底脚本

如果宿主工具尚未配置 EverRoom MCP 服务器，可直接通过本技能内置的零依赖脚本 `scripts/everroom-call.mjs`（需设置环境变量 `EVERROOM_URL` 与 `EVERROOM_TOKEN`）调用：
- `node scripts/everroom-call.mjs tools` / `resources` / `read <uri>` / `call <toolName> '<jsonArgs>'`
