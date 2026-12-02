import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { sql } from "drizzle-orm";
import type { StartRuntimeRunInput } from "@nxcore/agent-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FA_MCP_INSTRUCTIONS, FaDataMcpHost } from "../src/modules/fa-data-mcp/host.js";
import { faDataMcpRoutes } from "../src/modules/fa-data-mcp/mcp-routes.js";
import { createFaDataPiTools } from "../src/modules/fa-data-mcp/pi-tools.js";
import { createMcpDb, type McpDb } from "./fa-data-mcp-testkit.js";
import { claimDataFor, setActiveAccount } from "../src/modules/fa-data/ownership.js";

/**
 * FA 数据 MCP 的协议和接入：握手、列工具、调工具、资源、端点、接进运行时。
 */

let test: McpDb;
let app: ReturnType<typeof Fastify>;

beforeAll(async () => {
  test = createMcpDb();
  // 本机数据归属：测试库里有预置数据，账号锁要求数据有主人（产品里登录时认领）。
  claimDataFor(test.db, "user-mcp");
  setActiveAccount(test.db, "user-mcp");
  app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
  await app.register(faDataMcpRoutes(test.host));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await test.host.close();
  test.cleanup();
});

type Message = Record<string, unknown>;
const first = (messages: unknown): Message => (messages as Message[])[0]!;

const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "测试", version: "1" } } };

describe("FA 数据 MCP：协议", () => {
  it("握手：返回协议版本、工具和资源的能力、服务说明", async () => {
    const messages = await test.host.exchange("handshake", initialize);
    const reply = first(messages) as { id: number; result: Record<string, unknown> };
    expect(reply.id).toBe(1);
    expect(reply.result.protocolVersion).toBe("2025-06-18");
    expect(reply.result.capabilities).toEqual({ tools: {}, resources: {} });
    expect(reply.result.serverInfo).toEqual({ name: "perago-fa-data", version: "1.0.0" });
    expect(reply.result.instructions).toBe(FA_MCP_INSTRUCTIONS);
    await test.host.closeSession("handshake");
  });

  it("工具列表：23 个，顺序固定。注解说明哪些只读、哪些会改数据。只给总助手的标记不出现在协议里", async () => {
    const listed = first(await test.host.exchange("list", { jsonrpc: "2.0", id: 2, method: "tools/list" })) as { result: { tools: Array<Record<string, unknown>> } };
    const tools = listed.result.tools;
    expect(tools).toHaveLength(23);
    expect(tools.map((tool) => tool.name)).toEqual([
      "fa_guide", "fa_schema", "fa_list", "fa_get", "fa_inbox_list",
      "fa_create", "fa_update", "fa_delete", "fa_project_summary", "fa_batch",
      "fa_project_create", "fa_transition_deal", "fa_set_work_item", "fa_set_disclosure", "fa_record_feedback", "fa_inbox_decide",
      "fa_document_add", "fa_distribute", "fa_export_tracklog", "fa_import_preview", "fa_import_run",
      "fa_meeting_brief", "fa_meeting_brief_export",
    ]);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName.fa_get).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } });
    expect(byName.fa_create).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: false } });
    expect(byName.fa_delete).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true } });
    expect(byName.fa_update).toMatchObject({ annotations: { destructiveHint: true } });
    for (const tool of tools) {
      expect(Object.keys(tool).sort(), String(tool.name)).toEqual(["annotations", "description", "inputSchema", "name", "title"]);
      expect((tool.inputSchema as { type: string }).type).toBe("object");
    }
    await test.host.closeSession("list");
  });

  it("调工具：做成时 isError 是 false，文字和结构各给一份。没做成时 isError 是 true，文字里说原因和下一步", async () => {
    const ok = first(await test.host.exchange("call", {
      jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "fa_create", arguments: { resource: "investment_firms", fields: { org_name: "协议测试的机构" } } },
    })) as { result: { isError: boolean; content: Array<{ type: string; text: string }>; structuredContent: Record<string, unknown> } };
    expect(ok.result.isError).toBe(false);
    expect(ok.result.structuredContent.status).toBe("ok");
    expect(ok.result.content[0]!.text).toContain("已新增机构。");

    const failed = first(await test.host.exchange("call", {
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "fa_create", arguments: { resource: "deal_todos", fields: { title: "没有截止时间" } } },
    })) as { result: { isError: boolean; content: Array<{ text: string }>; structuredContent: Record<string, unknown> } };
    expect(failed.result.isError).toBe(true);
    expect(failed.result.structuredContent.status).toBe("invalid_input");
    expect(failed.result.content[0]!.text).toContain("没有做成：新增时必须给");
    expect(failed.result.content[0]!.text).toContain("下一步：");

    const guide = first(await test.host.exchange("call", { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "fa_guide", arguments: { topic: "start" } } })) as {
      result: { content: Array<{ text: string }> };
    };
    expect(guide.result.content[0]!.text).toContain("【数据地图】");
    await test.host.closeSession("call");
  });

  it("不先握手也能调用。通知没有回复。未知的方法和工具各有回应", async () => {
    const direct = first(await test.host.exchange("direct", { jsonrpc: "2.0", id: 6, method: "tools/list" })) as { result: { tools: unknown[] } };
    expect(direct.result.tools).toHaveLength(23);
    expect(await test.host.exchange("direct", { jsonrpc: "2.0", method: "notifications/initialized" })).toEqual([]);
    const unknownMethod = first(await test.host.exchange("direct", { jsonrpc: "2.0", id: 7, method: "resources/subscribe" })) as { error: { code: number } };
    expect(unknownMethod.error.code).toBe(-32601);
    const unknownTool = first(await test.host.exchange("direct", { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "fa_nope" } })) as {
      result: { isError: boolean; structuredContent: { status: string } };
    };
    expect(unknownTool.result.isError).toBe(true);
    expect(unknownTool.result.structuredContent.status).toBe("invalid_input");
    await test.host.closeSession("direct");
  });

  it("指南和字段说明同时是资源，不调工具也能读", async () => {
    const listed = first(await test.host.exchange("resources", { jsonrpc: "2.0", id: 9, method: "resources/list" })) as { result: { resources: Array<{ uri: string }> } };
    const uris = listed.result.resources.map((resource) => resource.uri);
    expect(uris).toContain("fa://guide/catalog");
    expect(uris).toContain("fa://guide/project");
    expect(uris).toContain("fa://schema/deals");
    expect(uris).toHaveLength(11 + 20);
    const read = first(await test.host.exchange("resources", { jsonrpc: "2.0", id: 10, method: "resources/read", params: { uri: "fa://guide/todos" } })) as {
      result: { contents: Array<{ uri: string; text: string }> };
    };
    expect(read.result.contents[0]).toMatchObject({ uri: "fa://guide/todos" });
    expect(read.result.contents[0]!.text).toContain("【待办】");
    await test.host.closeSession("resources");
  });
});

describe("FA 数据 MCP：端点", () => {
  const call = (payload: Record<string, unknown>, headers: Record<string, string> = {}) => app.inject({ method: "POST", url: "/v1/mcp/fa", headers, payload });

  it("握手时发一个会话编号，之后带回来。通知回 202。DELETE 结束会话", async () => {
    const hello = await call(initialize);
    expect(hello.statusCode).toBe(200);
    const session = hello.headers["mcp-session-id"];
    expect(typeof session).toBe("string");

    const listed = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { "mcp-session-id": String(session) });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().result.tools).toHaveLength(23);

    const nothing = await call({ jsonrpc: "2.0", method: "notifications/initialized" }, { "mcp-session-id": String(session) });
    expect(nothing.statusCode).toBe(202);

    // 不带会话编号的两个客户端共用一个服务，照样能用。
    const anonymous = await call({ jsonrpc: "2.0", id: 3, method: "ping" });
    expect(anonymous.statusCode).toBe(200);

    const closed = await app.inject({ method: "DELETE", url: "/v1/mcp/fa", headers: { "mcp-session-id": String(session) } });
    expect(closed.statusCode).toBe(204);
  });

  it("消息不是 JSON-RPC 的形状时被挡回去", async () => {
    const bad = await app.inject({ method: "POST", url: "/v1/mcp/fa", payload: { hello: "world" } });
    expect(bad.statusCode).toBe(400);
  });
});

describe("FA 数据 MCP：接进运行时", () => {
  const runOf = (pageLabel: string, roomId: string | null): StartRuntimeRunInput => ({
    runId: "run-1", sessionId: "session-1", pageLabel, roomId, prompt: "帮我看看",
  } as StartRuntimeRunInput);

  it("FA 工作台的两种对话里有这些工具，别的对话里一个都没有", () => {
    const tools = createFaDataPiTools(test.host);
    expect(tools).toHaveLength(23);
    expect(tools.map((tool) => tool.name)).toEqual(test.host.listTools().map((tool) => tool.name));
    for (const tool of tools) {
      expect(tool.when?.(runOf("FA 总助手", null)), tool.name).toBe(true);
      expect(tool.when?.(runOf("FA 项目", "room-1")), tool.name).toBe(!tool.name.match(/^(fa_project_create|fa_import_preview|fa_import_run|fa_inbox_list|fa_inbox_decide)$/u));
      expect(tool.when?.(runOf("Agent", "room-1")), tool.name).toBe(false);
      expect(tool.when?.(runOf("Agent", null)), tool.name).toBe(false);
      expect(tool.when?.(runOf("FAx 别的页面", null)), tool.name).toBe(false);
    }
    // 只读的工具可以并行调用。
    expect(tools.find((tool) => tool.name === "fa_list")?.executionMode).toBe("parallel");
    expect(tools.find((tool) => tool.name === "fa_update")?.executionMode).toBe("sequential");
  });

  it("运行里的调用带着对话、运行和用户原话。返回的文字给模型，结构给界面", async () => {
    const tools = createFaDataPiTools(test.host);
    const create = tools.find((tool) => tool.name === "fa_create")!;
    const result = await create.execute({ ...runOf("FA 总助手", null), prompt: "帮我建一家机构" }, { resource: "investment_firms", fields: { org_name: "运行时建的机构" } }, undefined, undefined);
    expect(result.content).toContain("已新增机构");
    expect(result.details).toMatchObject({ status: "ok" });
    const log = test.db.get(sql`select source, evidence from fa_ext_activity_log where resource = 'investment_firms' order by rowid desc limit 1`) as { source: string; evidence: string };
    expect(log.source).toBe("agent");
    expect(JSON.parse(log.evidence)).toMatchObject({ kind: "agent_run", session_id: "session-1", run_id: "run-1", prompt: "帮我建一家机构" });
    const guide = tools.find((tool) => tool.name === "fa_guide")!;
    const text = await guide.execute(runOf("FA 总助手", null), { topic: "sync" }, undefined, undefined);
    expect(text.content).toContain("云端");
    expect(text.details).not.toHaveProperty("text");
  });

  it("一个服务可以关掉。关掉以后再调会重建", async () => {
    const single = new FaDataMcpHost({ db: test.db, service: test.service, now: () => new Date() });
    expect(first(await single.exchange("s", { jsonrpc: "2.0", id: 1, method: "ping" }))).toMatchObject({ result: {} });
    await single.close();
    expect(first(await single.exchange("s", { jsonrpc: "2.0", id: 2, method: "ping" }))).toMatchObject({ result: {} });
    await single.close();
  });
});
