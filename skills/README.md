# EverRoom Context Skills 便携包

本目录（或压缩包）包含 EverRoom 全部 Context 聚合层的标准 Skills（7 个）、MCP 配置模板与零依赖 CLI 调用脚本，可用于 Claude Code、Cursor、Codex、OpenClaw 等外部 Agent。

## 目录结构

- `everroom-context/SKILL.md`
- `everroom-profile-memory/SKILL.md`
- `everroom-knowledge-room/SKILL.md`
- `everroom-cloud-drive/SKILL.md`
- `everroom-timeline-reality/SKILL.md`
- `everroom-fa-domain/SKILL.md`
- `everroom-writeback/SKILL.md`
- `everroom-context/references/uri-schema.md` — 全量 `everroom://` URI 寻址与工具参数速查
- `everroom-context/scripts/everroom-call.mjs` — 无 MCP 时的兜底 CLI 调用脚本
- `mcp.example.json` — MCP 客户端配置示例
- `README.md` — 本说明

## 快速接入（3 步）

1. **安装 Skills**：将 `everroom-*` 子目录复制（或软链）到外部 Agent 的技能目录：
   - Claude Code：`~/.claude/skills/`
   - Cursor：`~/.cursor/skills/`
   - Codex：`~/.codex/skills/`
   - 通用 Agent 目录：`~/.agents/skills/`
2. **获取连接 Token**：在 EverRoom「设置 → 外部 Agent 技能包」或「Agent 连接」页创建一个连接并复制 `evr_...` token（建议在「Agent 连接」页设置固定端口，如 `8790`）。
3. **连接网关（二选一）**：
   - **方式 A（推荐，MCP 客户端）**：参考 `mcp.example.json` 将 `url`（`http://127.0.0.1:8790/v1/mcp/agents`）和 `Bearer <YOUR_EVR_TOKEN>` 填入客户端配置。
   - **方式 B（无需 MCP 配置，纯 CLI）**：设置环境变量后直接用内置脚本：
     ```bash
     export EVERROOM_URL="http://127.0.0.1:8790/v1/mcp/agents"
     export EVERROOM_TOKEN="evr_你的token"
     node ~/.claude/skills/everroom-context/scripts/everroom-call.mjs tools
     ```
