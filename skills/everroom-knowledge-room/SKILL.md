---
name: everroom-knowledge-room
description: 在授权 Context Room 内发现、收敛并精读知识库：Room 概览、Wiki 页面与内链、实体详情、Room 关系图谱、可信事实（room_entity_facts）以及绑定文档和源文件。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: knowledge_room
---

# EverRoom 知识管理层（Room / Wiki / 图谱 / 文档）

## 1. Room 作用域收敛顺序（勿直接全库盲扫）

1. **发现范围**：调用 `everroom_list { kind: "rooms" }`（或 `everroom_list_rooms`）拿到 `roomId`、标题和 `revision`。
2. **读 Room 概览**：`everroom_fetch { uri: "everroom://rooms/{roomId}" }` 获取当前 Room 的结构化概览（goal/status/people/decisions 等）。
3. **看知识结构与关系**：
   - 列 Wiki 页面：`everroom_list { kind: "wiki_pages", roomId }` → 用 `everroom_fetch { uri: "everroom://wiki/{roomId}/{encodedPagePath}" }` 读单页 Markdown。
   - 查图谱与可信事实：`everroom_query_graph { roomId, includeFacts: true, includeWikiGraph: true }`（或 `everroom_fetch { uri: "everroom://graph/rooms/{roomId}" }`）。图谱已自动过滤未授权的对端 Room，事实列表已自动剔除生成产物文件，避免自我背书污染。
4. **精确检索与原文精读**：
   - `everroom_search { query, kinds: ["wiki", "entity", "document", "file", "conversation"] }`
   - 命中后按 URI 用 `everroom_fetch` 精读原文，或用 `everroom_read_file { fileId, variant }` 读文件原文/base64。

## 2. 版本新鲜度校验

- 再次读取已知版本对象时传入 `basedOnVersion`；若返回 `status: "stale"`，`data` 中已是最新内容，请同步更新你的引用版本号。
- 事实（`facts`）带有 `grade`（`fact | analysis | forecast | opinion | unknown`）与 `numeric` 元数据，引用数据时注意区分已核验事实与主观判断。
