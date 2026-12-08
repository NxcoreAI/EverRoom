import { buildContextSkillFiles } from "./context-guides.js";
import type { AgentAccessToolTarget, AgentConnectionView } from "./types.js";

/**
 * 安装代写内容（PRD 7.1.3「安装技能与 MCP／CLI 连接」）：网关只生成内容，
 * 桌面连接页（阶段 2）负责把 1+N Context 技能文件写入各工具 skills 目录、把配置片段并入对应
 * 配置文件。skill 遵循 agentskills.io 开放标准（可移植到 Claude Code/Cursor/Codex 等）。
 */

export interface InstallPlan {
  target: AgentAccessToolTarget;
  url: string;
  headers: Record<string, string>;
  /** 目标工具的 MCP 配置片段（JSON/TOML 文本，桌面端原样并入）。 */
  mcpConfig: string;
  /** 启用的技能子目录名列表（例如 everroom-context / everroom-profile-memory ...）。 */
  skillDirs: string[];
  /** 需写入的 skill 文件（相对 skill 根目录的路径 → 内容）。 */
  skillFiles: Array<{ path: string; content: string }>;
  /** skill 安装根目录（空表示该宿主无 skill 机制）。 */
  skillRoot: string | null;
  notes: string[];
}

export function buildInstallPlan(input: {
  target: AgentAccessToolTarget;
  connection: AgentConnectionView;
  url: string;
  token: string;
}): InstallPlan {
  const { target, connection, url, token } = input;
  const headers = { Authorization: `Bearer ${token}` };
  const { skillDirs, skillFiles } = buildContextSkillFiles(connection, url);
  const skillRootByTarget: Record<AgentAccessToolTarget, string | null> = {
    "claude-code": "~/.claude/skills/",
    cursor: "~/.cursor/skills/",
    codex: "~/.codex/skills/",
    "cherry-studio": null,
    openclaw: null,
    hermes: null,
    generic: null,
  };
  const notes = [
    "网关当前地址写入配置；请在 Agent 连接页固定端口以免重启后端口变化。",
    `已按连接权限生成 ${String(skillDirs.length)} 个 Context Skill（${skillDirs.join("、")}）。`,
  ];

  switch (target) {
    case "claude-code":
      return {
        target,
        url,
        headers,
        mcpConfig: JSON.stringify(
          { mcpServers: { everroom: { type: "http", url, headers } } },
          null,
          2,
        ),
        skillDirs,
        skillFiles,
        skillRoot: skillRootByTarget[target],
        notes: [
          ...notes,
          "项目级写入 .mcp.json；用户级写入 ~/.claude.json 的 mcpServers（Claude Code 会请求批准项目级服务器）。",
        ],
      };
    case "cursor":
      return {
        target,
        url,
        headers,
        mcpConfig: JSON.stringify({ mcpServers: { everroom: { url, headers } } }, null, 2),
        skillDirs,
        skillFiles,
        skillRoot: skillRootByTarget[target],
        notes: [...notes, "写入 ~/.cursor/mcp.json（用户级）；Cursor 兼容读取 ~/.claude/skills 目录。"],
      };
    case "codex":
      return {
        target,
        url,
        headers,
        mcpConfig: [
          "[mcp_servers.everroom]",
          `url = "${url}"`,
          'http_headers = { Authorization = "Bearer <token>" }',
        ].join("\n"),
        skillDirs,
        skillFiles,
        skillRoot: skillRootByTarget[target],
        notes: [
          ...notes,
          "写入 ~/.codex/config.toml；<token> 占位需替换为本响应 headers 中的实际值（TOML 不便嵌 JSON，桌面端落盘时替换）。",
        ],
      };
    case "cherry-studio":
      return {
        target,
        url,
        headers,
        mcpConfig: JSON.stringify({ mcpServers: { everroom: { url, headers } } }, null, 2),
        skillDirs,
        skillFiles,
        skillRoot: null,
        notes: [
          ...notes,
          "Cherry Studio 在 设置 → MCP 服务器 手动添加（类型 StreamableHTTP）；不支持本地 Skills 时可通过 everroom_guide 工具按需读取同等指南。",
        ],
      };
    case "openclaw":
    case "hermes":
    case "generic":
    default:
      return {
        target,
        url,
        headers,
        mcpConfig: JSON.stringify({ mcpServers: { everroom: { url, headers } } }, null, 2),
        skillDirs,
        skillFiles,
        skillRoot: skillRootByTarget[target],
        notes: [...notes, "按宿主实际支持的 MCP 配置方式接入；技能文件内容可手工放入宿主技能目录，或直接通过 everroom_guide 获取指南。"],
      };
  }
}
