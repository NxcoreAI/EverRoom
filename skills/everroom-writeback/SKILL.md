---
name: everroom-writeback
description: 将外部 Agent 的会话增量、结论文本、产物文件、出处引用或记忆/Wiki/偏好/画像候选安全回写到 EverRoom。需要持久化产出、记录引用或提交待审核候选时使用。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: writeback
---

# EverRoom 受控回写与治理边界

## 1. 幂等提交规范（`everroom_submit`）

- 每次提交前由你生成稳定的 `submissionId`（仅含 `A-Za-z0-9._:-`，例如 `task-20261207-1`）。
- **重试必须复用同一个 `submissionId`**：服务端按 `(connectionId, submissionId)` 幂等去重，重放会返回 `status: "duplicate"` 及原始结果，绝不会重复入库。
- 提交后可用 `everroom_submit_status { submissionId }` 核查落库状态。

## 2. 五类提交载荷（`items[]`）

| kind | 作用 | 处理结果 |
|---|---|---|
| `session_increment` | 外部会话增量（`platform`, `threadId`, `messages[]`） | 幂等记录（`recorded`） |
| `result_text` | Markdown 结论正文（`title`, `content`, `roomId?`） | 作为 `agent-generated` 产物入库（`saved`） |
| `artifact_file` | 二进制/文本产物附件（`filename`, `contentBase64`, `roomId?`） | 校验白名单与 sha256 后入库（`saved`） |
| `citation` | 出处引用链（`targetUri`, `quote?`, `note?`） | 记录引用证据（`recorded`） |
| `candidate` | `memory` / `wiki` / `preference` / `profile` 候选 | 进入待确认队列（`pending_review`） |

## 3. 文件登记与防回流守卫

- 大文件或单独交付物也可直接调用 `everroom_register_file { filename, contentBase64, roomId? }`（上限 20MB）。
- 所有通过外部 Agent 写入的产物均标记为 `sourceKind="agent-generated"`：它们在 Room 文件列表可见，但不会自动进入 `room_entity_facts` 抽取链，防止生成内容反向污染事实库。
- `candidate` 在用户确认前始终处于 `pending_review`，禁止声称已写入长期记忆或已修改用户画像。
