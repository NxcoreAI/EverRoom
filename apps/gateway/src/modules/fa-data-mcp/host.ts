/**
 * FA 数据 MCP 服务：登记工具、执行工具、对接 MCP 协议。
 * 同一份工具定义有两个入口：应用里的助手在进程里直接调 callTool；本机的 MCP 客户端走 POST /v1/mcp/fa。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import { ExchangeTransport } from "../agent/channel-mcp-host.js";
import { assertFaAccess } from "../fa-data/ownership.js";
import { FA_RESOURCES } from "../fa-data/resources.js";
import { FA_RESOURCE_LABELS } from "./dictionary.js";
import { FA_GUIDE_TOPICS, guideCatalog, guideText } from "./guides.js";
import { failure, isErrorResult, textOf, type FaMcpResult } from "./result.js";
import { schemaText } from "./schema-text.js";
import type { FaMcpCaller } from "./scope.js";
import { guideDataOf, type FaDataMcpDeps } from "./shared.js";
import { actionTools } from "./tools-actions.js";
import { briefTools } from "./tools-brief.js";
import { fileTools } from "./tools-files.js";
import { matchTools } from "./tools-match.js";
import { readTools } from "./tools-read.js";
import { writeTools } from "./tools-write.js";
import { checkArgs, invalidArgs, type FaMcpTool } from "./tool.js";

/** 随 initialize 返回的服务说明。和工具定义一起构成常驻的那一层。 */
export const FA_MCP_INSTRUCTIONS = [
  "这是谦恒资本（HKirin）的本地数据服务：项目、工作项、对接记录、待办、日程、机构、投资人这些本地数据都从这里读和写。",
  "用法：第一次写某一类记录以前，先用 fa_schema 查字段；改以前先用 fa_list 或 fa_get 看现状；拿不准工具怎么配合时读 fa_guide。",
  "只在用户要求时写入，写的内容要和用户说的一致。不要自己编编号和取值。",
  "写入只落在本地库，云端同步还没有接上。不要对用户说数据已经同步。",
  "写入被拦下时，按返回的下一步处理，不要换办法绕过。",
].join("\n");

/** 服务最多同时留着的 MCP 会话。本机用，够了。 */
const MAX_SESSIONS = 32;
/** 一次 MCP 调用最多等多久。 */
const EXCHANGE_TIMEOUT_MS = 120_000;

export interface FaMcpToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly generalOnly: boolean;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
  };
}

interface HostSession {
  readonly server: Server;
  readonly transport: ExchangeTransport;
}

interface FaMcpResource {
  readonly uri: string;
  readonly name: string;
  readonly text: string;
}

export class FaDataMcpHost {
  private readonly tools: readonly FaMcpTool[];
  private readonly sessions = new Map<string, Promise<HostSession>>();

  constructor(readonly deps: FaDataMcpDeps) {
    this.tools = [...readTools(deps), ...writeTools(deps), ...actionTools(deps), ...fileTools(deps), ...matchTools(deps), ...(deps.meetingBrief ? briefTools(deps.meetingBrief) : [])];
  }

  instructions(): string {
    return FA_MCP_INSTRUCTIONS;
  }

  /** 顺序固定，方便客户端缓存。 */
  listTools(): FaMcpToolDefinition[] {
    return this.tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      generalOnly: tool.generalOnly === true,
      inputSchema: tool.inputSchema,
      annotations: {
        readOnlyHint: tool.readOnly,
        destructiveHint: !tool.readOnly && !tool.additive,
        idempotentHint: tool.readOnly,
        openWorldHint: false,
      },
    }));
  }

  /** tools/list 的内容。只放协议里有的字段。 */
  private mcpTools(): Array<Omit<FaMcpToolDefinition, "generalOnly">> {
    return this.listTools().map(({ generalOnly: _generalOnly, ...definition }) => definition);
  }

  /** 调一个工具。参数先校验；工具抛出的错也翻成返回，不往外抛。 */
  async callTool(name: string, args: Record<string, unknown>, caller: FaMcpCaller): Promise<FaMcpResult> {
    const tool = this.tools.find((entry) => entry.name === name);
    if (!tool) return failure("invalid_input", `没有这个工具：${name}。`, { hint: "能用的工具见工具列表。" });
    const problem = checkArgs(tool, args);
    if (problem) return invalidArgs(problem);
    // 数据锁住时读写都不放（本机数据归属规则，见 fa-data/ownership）：读会把整份数据带给助手。
    try {
      assertFaAccess(this.deps.db);
    } catch (error) {
      return failure("scope_blocked", error instanceof Error ? error.message : String(error), { hint: "换回这份数据的账号再试，或者在设置页的数据管理里删除本机数据。" });
    }
    try {
      return await tool.execute(args, caller);
    } catch (error) {
      return failure("failed", error instanceof Error ? error.message : String(error));
    }
  }

  /** 指南和字段说明同时挂成 MCP 资源，给支持资源的客户端直接读。 */
  listResources(): Array<{ uri: string; name: string }> {
    return this.resources().map((resource) => ({ uri: resource.uri, name: resource.name }));
  }

  readResource(uri: string): FaMcpResource | null {
    return this.resources().find((resource) => resource.uri === uri) ?? null;
  }

  private resources(): FaMcpResource[] {
    const data = guideDataOf(this.deps);
    const guides: FaMcpResource[] = [
      { uri: "fa://guide/catalog", name: "操作指南目录", text: guideCatalog() },
      ...FA_GUIDE_TOPICS.map((topic): FaMcpResource => ({ uri: `fa://guide/${topic}`, name: `操作指南：${topic}`, text: guideText(topic, data) })),
    ];
    const schemas = (Object.keys(FA_RESOURCES) as Array<keyof typeof FA_RESOURCES>).map((name): FaMcpResource => ({
      uri: `fa://schema/${name}`,
      name: `字段说明：${FA_RESOURCE_LABELS[name]}`,
      text: schemaText(FA_RESOURCES[name], this.deps),
    }));
    return [...guides, ...schemas];
  }

  /** 处理一条 MCP 消息，返回要回给客户端的消息。通知没有回复。 */
  async exchange(sessionKey: string, message: Record<string, unknown>): Promise<JSONRPCMessage[]> {
    if (message.method === "initialize") {
      // 重新握手就换一个新服务，旧的状态不留。
      await this.closeSession(sessionKey);
      this.sessions.set(sessionKey, this.openSession(sessionKey));
    } else if (!this.sessions.has(sessionKey)) {
      // 没握手就调用（网关重启过、客户端没察觉）：SDK 的服务不要求先握手，建一个直接用。
      this.sessions.set(sessionKey, this.openSession(sessionKey));
    }
    const session = await this.sessions.get(sessionKey)!;
    while (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next();
      if (oldest.done) break;
      await this.closeSession(oldest.value);
    }
    return withTimeout(session.transport.exchange(message as JSONRPCMessage) as Promise<JSONRPCMessage[]>, EXCHANGE_TIMEOUT_MS);
  }

  async closeSession(sessionKey: string): Promise<void> {
    const session = this.sessions.get(sessionKey);
    this.sessions.delete(sessionKey);
    if (session) (await session).server.close().catch(() => undefined);
  }

  async close(): Promise<void> {
    const sessions = await Promise.allSettled(this.sessions.values());
    this.sessions.clear();
    await Promise.all(sessions.flatMap((result) => (result.status === "fulfilled"
      ? [result.value.server.close().catch(() => undefined)]
      : [])));
  }

  private openSession(sessionKey: string): Promise<HostSession> {
    const transport = new ExchangeTransport();
    const server = new Server(
      { name: "perago-fa-data", version: "1.0.0" },
      { capabilities: { tools: {}, resources: {} }, instructions: FA_MCP_INSTRUCTIONS },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this.mcpTools() }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const caller: FaMcpCaller = { kind: "http", sessionId: sessionKey };
      const result = await this.callTool(request.params.name, request.params.arguments ?? {}, caller);
      return {
        content: [{ type: "text" as const, text: textOf(result) }],
        structuredContent: result as unknown as Record<string, unknown>,
        isError: isErrorResult(result),
      };
    });
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: this.listResources() }));
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const resource = this.readResource(request.params.uri);
      if (!resource) throw new Error(`Resource not found: ${request.params.uri}`);
      return { contents: [{ uri: resource.uri, mimeType: "text/plain", text: resource.text }] };
    });
    return server.connect(transport).then(() => ({ server, transport }));
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("MCP_EXCHANGE_TIMEOUT")), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}
