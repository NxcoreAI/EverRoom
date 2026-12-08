---
name: everroom-profile-memory
description: 读取 EverRoom 的用户画像（Core Memory、persona/instruction 记忆、写作风格正文与已确认洞察、整理偏好）以及分层记忆与消息溯源。在需要贴合用户风格写作、对齐个人偏好或追溯过往记忆依据时使用。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: profile_memory
---

# EverRoom 用户画像与记忆层

## 1. 先读画像，再动笔

- **聚合画像（首选）**：调用 `everroom_get_profile`（默认返回 `core`、`persona`、`instructions`、`writing_style`、`preferences` 五个维度；也可按 `aspects` 精选）。
- **单维度 URI 精读**：
  - `everroom://profile/self`（完整画像聚合）
  - `everroom://profile/writing-style`（写作风格正文与已确认洞察）
  - `everroom://profile/preferences`（整理偏好与学习开关）
  - `everroom://memory/core`（长期核心记忆）

## 2. 分层记忆检索与溯源

1. **列场景目录**：`everroom_list { kind: "scenarios", pathPrefix? }` 查看记忆场景树，再用 `everroom_fetch { uri: "everroom://memory/scenarios/{encodedPath}" }` 读场景详情。
2. **列原子记忆**：`everroom_list { kind: "atomic_memories", roomId?, memoryType?: "episodic"|"persona"|"instruction", limit?, offset? }`。
3. **语义/关键词搜索**：`everroom_search { query, kinds: ["memory", "conversation"] }`。
4. **出处溯源**：拿到原子记忆 ID 后，用 `everroom_fetch { uri: "everroom://memory/atomic/{id}/provenance" }` 追查它来自哪段会话或文档锚点。

## 3. 边界与降级

- 若 `everroom_get_profile` 的 `degraded` 字段包含 `memory`，说明本机 MemoryCore 服务暂未开启或不可达；此时仍可正常使用写作风格与整理偏好，请向用户如实说明记忆服务状态，不要编造过往记忆。
- 若通过 `everroom_submit` 提交了 `memory` / `profile` / `preference` 候选，它们只进入待确认队列（`pending_review`），**绝不要对用户声称"我已经记住了"**。
