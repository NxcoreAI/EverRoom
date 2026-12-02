import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GatewayConfig } from "../src/config.js";
import { createServer } from "../src/server/create-server.js";

/**
 * FA 数据 MCP 端到端：起一个真的网关，用 MCP 的正式客户端走一遍握手、列工具、调工具。
 * 别的测试用的是假的房间网关。这里对着真的：新建的项目要真的进知识库的房间、房间状态和项目那一行。
 */

if (!process.env.NXCORE_SECRET_STORE_KEY) process.env.NXCORE_SECRET_STORE_KEY = randomBytes(32).toString("base64url");

async function testConfig(): Promise<GatewayConfig> {
  const dataDir = await mkdtemp(join(tmpdir(), "nxcore-fa-mcp-test-"));
  return {
    host: "127.0.0.1",
    port: 0,
    dataDir,
    databasePath: join(dataDir, "database", "gateway.sqlite"),
    migrationsDir: resolve("drizzle"),
    runtimeManifestPath: join(dataDir, "runtime", "gateway.json"),
    logLevel: "silent",
    authToken: "test-token-0123456789",
    agentRuntime: "fake",
    memory: null,
    pi: null,
    cursorCompletionPi: null,
    litePi: null,
    knowledge: null,
    ingestFilter: { enabled: false, mode: "observe", confidenceThreshold: 0.7, batchSize: 5, batchDelayMs: 0, exemptSourceKinds: [], toolsEnabled: false, maxToolCalls: 8, rulesFile: "", rulesMaxBytes: 2048, insightEnabled: false, insightIntervalMs: 3_600_000 },
    backgroundPi: null,
    transcriptionSummaryPi: null,
    asrInputDir: join(dataDir, "recordings"),
    webSearch: null,
    mcpConfigPath: join(dataDir, "agent", "mcp.json"),
    asr: null,
  };
}

let config: GatewayConfig;
let app: Awaited<ReturnType<typeof createServer>>;
let client: Client;
let reader: Database.Database;

beforeAll(async () => {
  config = await testConfig();
  app = await createServer(config);
  const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
  // 本机数据归属：桌面端登录后把账号交给网关。端到端测试照做一遍，FA 接口才开放。
  const ownership = await app.inject({
    method: "POST", url: "/v1/fa/account",
    headers: { authorization: `Bearer ${config.authToken}` },
    payload: { userId: "user-e2e" },
  });
  expect(ownership.statusCode).toBe(200);
  reader = new Database(config.databasePath, { readonly: true });
  client = new Client({ name: "fa-mcp-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("/v1/mcp/fa", baseUrl), {
    requestInit: { headers: { authorization: `Bearer ${config.authToken}` } },
  });
  await client.connect(transport as unknown as Parameters<Client["connect"]>[0]);
});

afterAll(async () => {
  await client.close();
  reader.close();
  await app.close();
  await rm(config.dataDir, { recursive: true, force: true });
});

type CallResult = { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ type: string; text?: string }> };
const call = async (name: string, args: Record<string, unknown>): Promise<CallResult> =>
  (await client.callTool({ name, arguments: args })) as CallResult;
const dataOf = (result: CallResult): Record<string, unknown> => result.structuredContent?.data as Record<string, unknown>;

describe("FA 数据 MCP：对着真的网关", () => {
  it("没有网关令牌进不来", async () => {
    const denied = await app.inject({ method: "POST", url: "/v1/mcp/fa", payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect(denied.statusCode).toBe(401);
    const allowed = await app.inject({
      method: "POST", url: "/v1/mcp/fa", headers: { authorization: `Bearer ${config.authToken}` },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it("正式的 MCP 客户端能握手、看到服务说明和 22 个工具", async () => {
    const version = client.getServerVersion();
    expect(version?.name).toBe("perago-fa-data");
    expect(client.getInstructions()).toContain("谦恒资本（HKirin）的本地数据服务");
    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(23);
    expect(listed.tools[0]?.name).toBe("fa_guide");
    const resources = await client.listResources();
    expect(resources.resources.map((resource) => resource.uri)).toContain("fa://schema/deals");
  });

  it("新建项目：知识库的房间、房间状态、项目那一行都写进去了", async () => {
    const created = await call("fa_project_create", { title: "端到端的项目", fields: { founder: "张三", funding_round: "A轮" } });
    expect(created.isError).toBe(false);
    const data = dataOf(created);
    const roomId = String(data.room_id);
    const dealId = String(data.id);

    expect(reader.prepare("select title, kind from rooms where id = ?").get(roomId)).toEqual({ title: "端到端的项目", kind: "项目" });
    const state = reader.prepare("select title, kind, lifecycle, data from context_rooms where id = ?").get(roomId) as { title: string; kind: string; lifecycle: string; data: string };
    expect(state).toMatchObject({ title: "端到端的项目", kind: "项目", lifecycle: "active" });
    const roomData = JSON.parse(state.data) as Record<string, unknown>;
    // 界面认房间记录的形状：编号、标题、类别、简报、统计、资料这几样都要在。
    expect(roomData).toMatchObject({ id: roomId, title: "端到端的项目", kind: "项目", brief: { status: "进行中" } });
    expect(Array.isArray(roomData.materials)).toBe(true);
    expect(Array.isArray(roomData.fileItems)).toBe(true);
    expect(reader.prepare("select short_name, founder, funding_round, room_id, status from fa_projects where id = ?").get(dealId))
      .toEqual({ short_name: "端到端的项目", founder: "张三", funding_round: "A轮", room_id: roomId, status: "Leads" });
    expect(reader.prepare("select count(*) as n from fa_ext_activity_log where resource = 'deals' and record_id = ? and source = 'agent'").get(dealId)).toEqual({ n: 1 });
  });

  it("改简称：名单里的名字和房间状态里的名字一起改，房间的位置不动", async () => {
    const listed = await call("fa_list", { resource: "deals", search: "端到端" });
    const deal = (dataOf(listed).items as Array<Record<string, unknown>>)[0]!;
    const roomId = String(deal.room_id);
    const position = (reader.prepare("select position from context_rooms where id = ?").get(roomId) as { position: number }).position;

    const renamed = await call("fa_update", { resource: "deals", id: deal.id, fields: { short_name: "改过的名字" } });
    expect(renamed.isError).toBe(false);
    expect(reader.prepare("select short_name from fa_projects where id = ?").get(String(deal.id))).toEqual({ short_name: "改过的名字" });
    expect(reader.prepare("select title from rooms where id = ?").get(roomId)).toEqual({ title: "改过的名字" });
    const state = reader.prepare("select title, position, data from context_rooms where id = ?").get(roomId) as { title: string; position: number; data: string };
    expect(state.title).toBe("改过的名字");
    expect(state.position).toBe(position);
    expect((JSON.parse(state.data) as { cloudDoc: { title: string } }).cloudDoc.title).toBe("改过的名字");
  });

  it("删掉带房间的机构，走的是知识库的删房间：房间收起，绑在房间上的实体归档；角色从 /v1/fa/actor 读得到", async () => {
    const writer = new Database(config.databasePath);
    const headers = { authorization: `Bearer ${config.authToken}` };
    try {
      // 导过备份的库：本地当前用户是超级管理员。
      writer.prepare("insert into fa_source_imports (id, file_name, file_size, tables, result, created_at) values ('import-e2e', 'backup.sql', 1, '[\"deals\"]', '{}', 1)").run();
      writer.prepare("insert into rooms (id, title, kind, origin, created_at, updated_at) values ('inst-e2e', '端到端的机构', '机构', 'user', 1, 1)").run();
      writer.prepare("insert into entities (id, name, status, room_id, created_at, updated_at) values ('entity-e2e', '端到端的机构', 'room', 'inst-e2e', 1, 1)").run();

      expect((await app.inject({ method: "GET", url: "/v1/fa/actor", headers })).json().data).toMatchObject({ items: [{ super_admin: true }], total: 1 });
      const created = await app.inject({ method: "POST", url: "/v1/fa/investment_firms", headers, payload: { org_name: "端到端的机构", room_id: "inst-e2e" } });
      expect(created.statusCode).toBe(201);

      const removed = await app.inject({ method: "DELETE", url: `/v1/fa/investment_firms/${String(created.json().data.id)}`, headers });
      expect(removed.statusCode).toBe(200);
      expect(reader.prepare("select count(*) as n from fa_investment_firms where room_id = 'inst-e2e'").get()).toEqual({ n: 0 });
      expect((reader.prepare("select deleted_at from rooms where id = 'inst-e2e'").get() as { deleted_at: number }).deleted_at).toBeGreaterThan(0);
      // 实体归档是知识库删房间时做的事：说明走的确实是它，不是只把房间标成删掉。
      expect(reader.prepare("select status from entities where id = 'entity-e2e'").get()).toEqual({ status: "archived" });
    } finally {
      writer.close();
    }
  });

  it("助手的 fa_delete 删带房间的机构：房间同样收起", async () => {
    const writer = new Database(config.databasePath);
    const headers = { authorization: `Bearer ${config.authToken}` };
    try {
      writer.prepare("insert into rooms (id, title, kind, origin, created_at, updated_at) values ('inst-e2e-2', '助手删的机构', '机构', 'user', 1, 1)").run();
      const created = await app.inject({ method: "POST", url: "/v1/fa/investment_firms", headers, payload: { org_name: "助手删的机构", room_id: "inst-e2e-2" } });
      expect(created.statusCode).toBe(201);

      const result = await call("fa_delete", { resource: "investment_firms", id: created.json().data.id, confirm: true });
      expect(result.isError).toBe(false);
      expect(result.structuredContent?.status).toBe("ok");
      expect((reader.prepare("select deleted_at from rooms where id = 'inst-e2e-2'").get() as { deleted_at: number }).deleted_at).toBeGreaterThan(0);
    } finally {
      writer.close();
    }
  });

  it("没做成时 isError 是 true，原因和下一步都在文字里", async () => {
    const failed = await call("fa_transition_deal", { deal_id: "00000000-0000-4000-8000-000000000000", to: "Pitch" });
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent?.status).toBe("not_found");
    expect(failed.content[0]?.text).toContain("没有做成：");
    expect(failed.content[0]?.text).toContain("下一步：");
  });
});
