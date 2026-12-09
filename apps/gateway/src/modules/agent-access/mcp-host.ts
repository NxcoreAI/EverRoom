import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import { ExchangeTransport } from "../agent/channel-mcp-host.js";
import { listSkillResourcesForConnection } from "./context-guides.js";
import type { AgentAccessService } from "./service.js";
import type { AgentAccessTool } from "./tools-read.js";
import type { AgentAccessState, ResolvedAgentConnection } from "./types.js";

/**
 * 外部 Agent 访问的 MCP host（PRD 第 7 章 / 附录 A.3）。
 *
 * 与 ChannelMcpHost 的关键差异：
 * - 凭证是持久化的连接 token（Authorization: Bearer，agent_connections 落库），
 *   而非进程内存的 24h token——网关重启后连接仍有效。
 * - 会话自愈：重启后客户端未重新 initialize 直接调用时自动重建会话
 *   （渠道版此时报错；持久连接的客户端可能带着旧状态直接续用）。
 * - 工具面按连接 capabilities 过滤，数据按 roomIds 过滤（tools 层执行）。
 * - 每次调用落 agent_access_events（PRD 7.5 调试页；只记工具名/状态/耗时/参数
 *   体积，不记内容）。
 */

const SERVER_INSTRUCTIONS = [
  "本服务器作为 EverRoom Context 聚合层，把记忆层、用户画像层、知识管理/Room 层、文档文件与云盘层按授权范围提供给外部 Agent。",
  "推荐工作流：先调用 everroom_get_status / everroom_guide 了解已授权层与指引 → everroom_get_profile 读取画像与偏好 → everroom_list / everroom_search / everroom_query_graph 收敛定位 → everroom_fetch 按 everroom:// URI 精读原文（引用时携带 version）。",
  "所有工具返回 structuredContent.status：ok / empty / no_permission / source_lost / parse_failed / stale / duplicate / pending_review / invalid_input。",
  "云盘读写（everroom_cloud_write / everroom_cloud_to_material）严格绑定 Room 挂载目录；回写用 everroom_submit（复用 submissionId 保证幂等），候选仅进待确认队列。",
].join(" ");

/** isError 语义：ok/empty/stale/duplicate/pending_review 是正常业务结果，其余按工具错误上抛。 */
const ERROR_LIKE_STATES = new Set(["no_permission", "source_lost", "parse_failed", "invalid_input"]);

interface HostSession {
  server: Server;
  transport: ExchangeTransport;
  tools: AgentAccessTool[];
  connection: ResolvedAgentConnection;
}

export class AgentAccessMcpHost {
  private readonly sessions = new Map<string, Promise<HostSession>>();

  constructor(
    private readonly service: AgentAccessService,
    private readonly toolsFactory: (connection: ResolvedAgentConnection) => AgentAccessTool[],
    private readonly log?: (
      level: "info" | "warn" | "error",
      event: string,
      fields?: Record<string, unknown>,
    ) => void,
  ) {}

  async exchangeTrusted(
    bearerToken: unknown,
    message: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    const token = typeof bearerToken === "string" ? bearerToken.replace(/^Bearer\s+/i, "").trim() : "";
    const connection = token ? this.service.verifyBearer(token) : null;
    if (!connection) {
      throw new Error("MCP_CONNECTION_INVALID: EverRoom connection token is missing, paused or revoked");
    }
    if (message.jsonrpc !== "2.0") throw new Error("Invalid MCP JSON-RPC message");

    if (message.method === "initialize") {
      const previous = this.sessions.get(connection.id);
      if (previous) await (await previous).server.close().catch(() => undefined);
      this.sessions.set(connection.id, this.createSession(connection));
      const clientInfo = (message.params as { clientInfo?: { name?: string } } | undefined)?.clientInfo;
      this.service.recordEvent(connection.id, "connect", {
        status: "ok",
        detail: { client: clientInfo?.name ?? null },
      });
    } else if (!this.sessions.has(connection.id)) {
      this.sessions.set(connection.id, this.createSession(connection));
    }
    const session = await this.sessions.get(connection.id)!;
    return (await session.transport.exchange(message as JSONRPCMessage)) as Record<string, unknown>[];
  }

  /** 连接范围/状态/令牌变更后失效进程内会话缓存，下次请求按新 scopes 重建工具面。 */
  async invalidateConnection(connectionId: string): Promise<void> {
    const session = this.sessions.get(connectionId);
    this.sessions.delete(connectionId);
    if (session) await (await session).server.close().catch(() => undefined);
  }

  /** DELETE /v1/mcp/agents：只结束进程内会话；连接本身与凭证不受影响。 */
  async closeSession(bearerToken: unknown): Promise<void> {
    const token = typeof bearerToken === "string" ? bearerToken.replace(/^Bearer\s+/i, "").trim() : "";
    const connection = token ? this.service.verifyBearer(token) : null;
    if (!connection) return;
    const session = this.sessions.get(connection.id);
    this.sessions.delete(connection.id);
    if (session) await (await session).server.close().catch(() => undefined);
  }

  /** REST 侧（自检/示例查询）直接执行某连接的工具；可见性规则与 MCP 调用一致。 */
  async runTool(
    connection: ResolvedAgentConnection,
    name: string,
    args: Record<string, unknown>,
  ): Promise<AgentAccessState> {
    const tools = this.toolsFactory(connection);
    const tool = tools.find((entry) => entry.name === name && (entry.capabilities === "always"
      || entry.capabilities.some((capability) => connection.scopes.capabilities.includes(capability))));
    if (!tool) throw new Error(`agent_access_tool_unavailable:${name}`);
    const startedAt = Date.now();
    const result = await tool.execute(args);
    this.service.recordEvent(connection.id, "call", {
      tool: name,
      status: result.status,
      durationMs: Date.now() - startedAt,
      detail: { internal: true },
    });
    return result;
  }

  async close(): Promise<void> {
    const sessions = await Promise.allSettled(this.sessions.values());
    this.sessions.clear();
    await Promise.all(sessions.flatMap((result) => result.status === "fulfilled"
      ? [result.value.server.close().catch(() => undefined)]
      : []));
  }

  private createSession(connection: ResolvedAgentConnection): Promise<HostSession> {
    const transport = new ExchangeTransport();
    const tools = this.toolsFactory(connection);
    const holder: HostSession = {
      server: null as unknown as Server,
      transport,
      tools,
      connection,
    };
    const visibleTools = () => tools.filter((tool) => tool.capabilities === "always"
      || tool.capabilities.some((capability) => connection.scopes.capabilities.includes(capability)));

    const server = new Server(
      { name: "everroom-agent-access", version: "1.0.0" },
      { capabilities: { tools: {}, resources: {} }, instructions: SERVER_INSTRUCTIONS },
    );
    holder.server = server;

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: visibleTools().map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      })),
    }));

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: listSkillResourcesForConnection(connection).map((res) => ({
        uri: res.uri,
        name: res.name,
        description: res.description,
        mimeType: "text/markdown",
      })),
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const uri = request.params.uri;
      if (uri.startsWith("skill://everroom/")) {
        const match = listSkillResourcesForConnection(connection).find((res) => res.uri === uri);
        if (!match) {
          throw new Error(`Resource not found or not permitted: ${uri}`);
        }
        return {
          contents: [{ uri: match.uri, mimeType: "text/markdown", text: match.text }],
        };
      }
      if (uri.startsWith("everroom://")) {
        const fetchTool = tools.find((entry) => entry.name === "everroom_fetch");
        if (!fetchTool) {
          throw new Error(`everroom_fetch tool unavailable for resource: ${uri}`);
        }
        const startedAt = Date.now();
        const result = await fetchTool.execute({ uri });
        this.service.recordEvent(connection.id, "call", {
          tool: "everroom_fetch",
          status: result.status,
          durationMs: Date.now() - startedAt,
          detail: { resourceRead: true },
        });
        return {
          contents: [{ uri, mimeType: "application/json", text: JSON.stringify(result) }],
        };
      }
      throw new Error(`Unsupported resource URI: ${uri}`);
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const name = request.params.name;
      const args = request.params.arguments ?? {};
      const tool = visibleTools().find((entry) => entry.name === name);
      if (!tool) {
        return {
          content: [{ type: "text" as const, text: `Unknown tool: ${name}` }],
          isError: true,
        };
      }
      const startedAt = Date.now();
      try {
        const result: AgentAccessState = await tool.execute(args as Record<string, unknown>);
        this.service.recordEvent(connection.id, "call", {
          tool: name,
          status: result.status,
          durationMs: Date.now() - startedAt,
          detail: { argsBytes: JSON.stringify(args).length },
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
          structuredContent: result as unknown as Record<string, unknown>,
          isError: ERROR_LIKE_STATES.has(result.status),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.log?.("warn", "agent_access.tool.error", { tool: name, connectionId: connection.id, message });
        this.service.recordEvent(connection.id, "call", {
          tool: name,
          status: "error",
          durationMs: Date.now() - startedAt,
          detail: { message },
        });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ status: "parse_failed", message }) }],
          structuredContent: { status: "parse_failed", message },
          isError: true,
        };
      }
    });

    return server.connect(transport).then(() => holder);
  }
}
