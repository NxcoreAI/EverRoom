---
name: everroom-fa-domain
description: 通过渐进式代理访问 EverRoom FA 业务数据底座（项目、工作项、对接记录、立项评估、交割、待办、会议、机构、投资人等）。在需要读写 FA 结构化台账或查询项目进度时使用。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: fa_domain
---

# EverRoom FA 业务域（渐进式调用）

## 1. 四层渐进加载规范（勿盲猜字段）

1. **发现可用工具**：先调 `everroom_fa_call { listTools: true }` 获取本连接权限内可见的 FA 工具清单、服务说明与可用指南 URI。
2. **按需读指南与字段说明**：
   - 读操作指南：`everroom_fetch { uri: "everroom://fa/guide/{topic}" }`（如 `everroom://fa/guide/catalog`）
   - 写之前必查字段：`everroom_fetch { uri: "everroom://fa/schema/{resource}" }`（如 `everroom://fa/schema/projects`）
3. **执行调用**：`everroom_fa_call { tool: "<工具名>", args: { ... }, roomId?: "<RoomID>" }`。

## 2. 权限与作用域约束

- 仅授予 `read_fa_data` 时，写工具与 `generalOnly` 工具不可调用；尝试写入会返回 `no_permission`。
- 当连接限定了部分 Room（非 `roomIds="all"`）时，调用自动锁定在目标 `roomId`（多 Room 授权需显式传 `roomId`），且仅限首页的全局工具不可用。
