import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDatabase, type DatabaseClient } from "../src/infrastructure/database/client.js";
import {
  contextRooms,
  entities,
  fileEntries,
  knowledgePreferenceSettings,
  knowledgePreferences,
  roomEntityFacts,
  roomMemoryAttributions,
  roomOverviews,
  roomRelations,
  writingStyleSettings,
} from "../src/infrastructure/database/schema.js";
import { buildPortableSkillsBundle } from "../src/modules/agent-access/context-guides.js";
import { buildInstallPlan } from "../src/modules/agent-access/install.js";
import { AgentAccessMcpHost } from "../src/modules/agent-access/mcp-host.js";
import { AgentAccessService } from "../src/modules/agent-access/service.js";
import { createAgentAccessTools } from "../src/modules/agent-access/tools.js";
import type { AgentAccessToolDeps } from "../src/modules/agent-access/tools-read.js";
import { CLOUD_DRIVE_ERROR_CODES } from "../src/modules/cloud-drive/contract.js";
import { CloudDriveError } from "../src/modules/cloud-drive/service.js";

/**
 * 外部 Agent 访问（PRD 第 7 章）阶段 1 覆盖：
 * 连接生命周期、范围过滤（工具可见性 + 数据行过滤）、MCP 交换（含重启自愈）、
 * 提交幂等与状态语义。服务依赖全部为窄接口假件（开发规范 §5：不依赖外部服务）。
 */

interface ArtifactCall {
  filename: string;
  roomId: string | null;
  sourceKey: string;
  byteSize: number;
}

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "agent-access-test-"));
  const client: DatabaseClient = createDatabase(join(dataDir, "gateway.sqlite"), resolve("drizzle"));

  client.db.insert(contextRooms).values([
    { id: "room-a", title: "Room A", kind: "topic", data: {} },
    { id: "room-b", title: "Room B", kind: "topic", data: {} },
  ]).run();
  client.db.insert(roomOverviews).values([
    { roomId: "room-a", baseProjection: {}, projection: {}, generatedAt: new Date(), updatedAt: new Date(), revision: 3 },
    { roomId: "room-b", baseProjection: {}, projection: {}, generatedAt: new Date(), updatedAt: new Date(), revision: 1 },
  ]).run();

  const artifactCalls: ArtifactCall[] = [];
  const importArtifact = async (input: {
    filename: string;
    buffer: Buffer;
    roomId: string | null;
    sourceKey: string;
  }) => {
    artifactCalls.push({
      filename: input.filename,
      roomId: input.roomId,
      sourceKey: input.sourceKey,
      byteSize: input.buffer.byteLength,
    });
    const seq = artifactCalls.length;
    return { fileEntryId: `file-${seq}`, contentHash: `sha-${seq}`, filename: input.filename };
  };

  const service = new AgentAccessService(client.db, { importArtifact });

  // 搜索假件：room-b 过滤时有一条会话命中，其他范围返回空（验证 roomIds 透传）。
  const deps: AgentAccessToolDeps = {
    db: client.db,
    search: {
      search: (query, filters, _limit, _offset) => {
        const allowed = !filters.roomIds || filters.roomIds.includes("room-b");
        if (!allowed || query !== "讨论") {
          return { items: [], total: 0 };
        }
        return {
          items: [{
            itemType: "message",
            refId: "m-1",
            title: "旧讨论",
            snippet: "关于上线的讨论",
            roomIds: ["room-b"],
            versionLabel: null,
            ingestedAt: "2026-10-01T00:00:00.000Z",
            sessionId: "s-1",
            status: "indexed",
          }, {
            itemType: "room",
            refId: "room-b",
            title: "Room B",
            snippet: "Room B",
            roomIds: ["room-b"],
            versionLabel: "rev1",
            ingestedAt: "2026-10-01T00:00:00.000Z",
            sessionId: null,
            status: "indexed",
          }],
          total: 2,
        };
      },
      status: () => ({ indexed: 1 }),
    },
    memory: null,
    documents: {
      get: (id) => id === "doc-1"
        ? { id: "doc-1", roomId: "room-b", title: "文档一", version: 2, deletedAt: null }
        : null,
      readDocumentForAgent: (id) => ({
        document: { id, roomId: "room-b", title: "文档一", version: 2 },
        blocks: [],
        markdown: "# 文档一\n正文",
      }),
    },
    files: {
      markdownOf: (id) => (id === "f-1" ? "# 文件一" : null),
      contentOf: async (id) => (id === "f-1"
        ? { buffer: Buffer.from("# 文件一"), mime: "text/markdown", filename: "one.md" }
        : null),
    },
    agent: {
      getSnapshot: (id) => (id === "s-1"
        ? {
            session: { id: "s-1", roomId: "room-b", title: "旧会话" },
            messages: [{ id: "m-1", role: "user", content: "上线时间定了吗", createdAt: "2026-10-01T00:00:00.000Z" }],
          }
        : null),
    },
  };

  const makeHost = () => new AgentAccessMcpHost(
    service,
    (connection) => createAgentAccessTools(deps, connection, service, importArtifact),
  );

  return { client, service, deps, makeHost, artifactCalls, dataDir, importArtifact };
}

const ALL_CAPS = [
  "read_metadata", "search", "read_documents", "read_conversations", "read_files",
  "read_rules", "read_memory", "read_profile", "read_knowledge",
  "read_cloud_drive", "write_cloud_drive",
  "read_timeline", "read_fa_data", "write_fa_data",
  "write_session", "write_candidates", "register_files",
] as const;
const READ_ONLY_CAPS = ALL_CAPS.filter((cap) => cap.startsWith("read") || cap === "search");

let nextRpcId = 0;

async function rpc(host: AgentAccessMcpHost, token: string, method: string, params: Record<string, unknown> = {}) {
  const id = ++nextRpcId;
  return await host.exchangeTrusted(`Bearer ${token}`, { jsonrpc: "2.0", id, method, params });
}

function resultOf(messages: Array<Record<string, unknown>>): Record<string, unknown> {
  const first = messages[0] as { result?: Record<string, unknown> } | undefined;
  if (!first?.result) throw new Error("missing result");
  return first.result;
}

describe("AgentAccessService 连接生命周期", () => {
  it("签发/暂停/恢复/轮换/吊销，列表脱敏", () => {
    const { client, service, dataDir } = setup();
    try {
      const created = service.createConnection({
        name: "Claude Code 笔记本",
        tool: "claude-code",
        scopes: { roomIds: ["room-a"], capabilities: [...ALL_CAPS], writebackRoomId: "room-a" },
      });
      expect(created.token).toMatch(/^evr_[A-Za-z0-9_-]{20,}$/);
      expect(created.connection.status).toBe("active");
      expect(JSON.stringify(service.listConnections())).not.toContain(created.token);

      expect(service.verifyBearer(created.token)?.id).toBe(created.connection.id);
      expect(service.verifyBearer("evr_not-a-real-token")).toBeNull();

      service.updateConnection(created.connection.id, { status: "paused" });
      expect(service.verifyBearer(created.token)).toBeNull();

      service.updateConnection(created.connection.id, { status: "active" });
      expect(service.verifyBearer(created.token)?.id).toBe(created.connection.id);

      const rotated = service.rotateToken(created.connection.id)!;
      expect(service.verifyBearer(created.token)).toBeNull();
      expect(service.verifyBearer(rotated.token)?.id).toBe(created.connection.id);
      expect(service.verifyTokenMatch(created.connection.id, rotated.token)).toBe(true);

      const revoked = service.revokeConnection(created.connection.id)!;
      expect(revoked.status).toBe("revoked");
      expect(service.verifyBearer(rotated.token)).toBeNull();
      expect(service.updateConnection(created.connection.id, { status: "active" })).toBeNull();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("AgentAccessMcpHost 范围与状态语义", () => {
  it("initialize → tools/list 按能力过滤；无写能力看不到 everroom_submit", async () => {
    const { client, service, makeHost, dataDir } = setup();
    const host = makeHost();
    try {
      const scoped = service.createConnection({
        name: "只读",
        tool: "cursor",
        scopes: { roomIds: ["room-a"], capabilities: [...READ_ONLY_CAPS], writebackRoomId: null },
      });
      const init = await rpc(host, scoped.token, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "cursor", version: "1" },
      });
      expect(resultOf(init)).toMatchObject({ serverInfo: { name: "everroom-agent-access" } });

      const listed = resultOf(await rpc(host, scoped.token, "tools/list")) as {
        tools: Array<{ name: string }>;
      };
      const names = listed.tools.map((tool) => tool.name);
      expect(names).toContain("everroom_search");
      expect(names).toContain("everroom_fetch");
      expect(names).not.toContain("everroom_submit");
      expect(names).not.toContain("everroom_register_file");

      const full = service.createConnection({
        name: "全权",
        tool: "codex",
        scopes: { roomIds: "all", capabilities: [...ALL_CAPS], writebackRoomId: "room-a" },
      });
      const fullNames = (resultOf(await rpc(host, full.token, "tools/list")) as {
        tools: Array<{ name: string }>;
      }).tools.map((tool) => tool.name);
      expect(fullNames).toContain("everroom_submit");
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("数据行过滤：list_rooms 只见授权 Room；越权 fetch 返回 no_permission", async () => {
    const { client, service, makeHost, dataDir } = setup();
    const host = makeHost();
    try {
      const scoped = service.createConnection({
        name: "A 房间",
        tool: "claude-code",
        scopes: { roomIds: ["room-a"], capabilities: [...ALL_CAPS], writebackRoomId: "room-a" },
      });
      await rpc(host, scoped.token, "initialize", {});

      const rooms = resultOf(await rpc(host, scoped.token, "tools/call", {
        name: "everroom_list_rooms",
        arguments: {},
      })) as { structuredContent: { status: string; data: { rooms: Array<{ roomId: string; revision: number }> } } };
      expect(rooms.structuredContent.status).toBe("ok");
      expect(rooms.structuredContent.data.rooms.map((room) => room.roomId)).toEqual(["room-a"]);
      expect(rooms.structuredContent.data.rooms[0]!.revision).toBe(3);

      const deniedDoc = resultOf(await rpc(host, scoped.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://documents/doc-1" },
      })) as { structuredContent: { status: string } };
      expect(deniedDoc.structuredContent.status).toBe("no_permission");

      const deniedSearch = resultOf(await rpc(host, scoped.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "讨论" },
      })) as { structuredContent: { status: string } };
      expect(deniedSearch.structuredContent.status).toBe("empty");
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("搜索命中带会话/消息 ID；精读支持 basedOnVersion 的 stale 语义", async () => {
    const { client, service, makeHost, dataDir } = setup();
    const host = makeHost();
    try {
      const full = service.createConnection({
        name: "全库",
        tool: "generic",
        scopes: { roomIds: "all", capabilities: [...ALL_CAPS], writebackRoomId: null },
      });
      await rpc(host, full.token, "initialize", {});

      const search = resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "讨论" },
      })) as { structuredContent: { data: { hits: Array<Record<string, unknown>> } } };
      const hit = search.structuredContent.data.hits.find((item) => item.kind === "conversation");
      expect(hit).toMatchObject({ conversationId: "s-1", messageId: "m-1" });
      // 搜索命中的 uri 必须能被 everroom_fetch 解析（rooms/documents/files 复数段）。
      const roomHit = search.structuredContent.data.hits.find((item) => item.kind === "room");
      expect(roomHit?.uri).toBe("everroom://rooms/room-b");

      const fresh = resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://conversations/s-1", basedOnVersion: "2026-10-01T00:00:00.000Z" },
      })) as { structuredContent: { status: string } };
      expect(fresh.structuredContent.status).toBe("ok");

      const stale = resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://conversations/s-1", basedOnVersion: "1999-01-01T00:00:00.000Z" },
      })) as { structuredContent: { status: string; latestVersion: string } };
      expect(stale.structuredContent.status).toBe("stale");
      expect(stale.structuredContent.latestVersion).toBe("2026-10-01T00:00:00.000Z");

      const lost = resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://conversations/s-nope" },
      })) as { structuredContent: { status: string } };
      expect(lost.structuredContent.status).toBe("source_lost");

      const fileRead = resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_read_file",
        arguments: { fileId: "f-1" },
      })) as { structuredContent: { status: string; data: { version: string; markdown: string } } };
      expect(fileRead.structuredContent.status).toBe("ok");
      expect(fileRead.structuredContent.data.version).toMatch(/^[a-f0-9]{64}$/);
      expect(fileRead.structuredContent.data.markdown).toContain("文件一");
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("无效 token 拒绝；重启自愈（新 host 实例无需重新 initialize）", async () => {
    const { client, service, makeHost, dataDir } = setup();
    try {
      const full = service.createConnection({
        name: "重启",
        tool: "claude-code",
        scopes: { roomIds: "all", capabilities: [...ALL_CAPS], writebackRoomId: null },
      });
      await expect(rpc(makeHost(), "evr_broken", "tools/list"))
        .rejects.toThrow("MCP_CONNECTION_INVALID");
      await expect(rpc(makeHost(), "evr_broken", "tools/call", {
        name: "everroom_get_status",
        arguments: {},
      })).rejects.toThrow("MCP_CONNECTION_INVALID");

      const firstHost = makeHost();
      await rpc(firstHost, full.token, "initialize", {});
      await firstHost.close();

      const restarted = makeHost();
      const listed = resultOf(await rpc(restarted, full.token, "tools/list")) as {
        tools: Array<{ name: string }>;
      };
      expect(listed.tools.length).toBeGreaterThan(0);
      await restarted.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("提交幂等（PRD 7.4 重试复用同一提交标识）", () => {
  it("五类条目各自落位；重放返回 duplicate 且不再入库", async () => {
    const { client, service, dataDir, artifactCalls } = setup();
    try {
      const created = service.createConnection({
        name: "回写",
        tool: "codex",
        scopes: { roomIds: ["room-a"], capabilities: [...ALL_CAPS], writebackRoomId: "room-a" },
      });
      const connection = service.verifyBearer(created.token)!;
      const outcome = await service.submit(connection, "task-42-run-1", [
        { kind: "session_increment", platform: "codex", threadId: "t-1", messages: [{ messageId: "m-1", role: "user", content: "做了调研" }] },
        { kind: "result_text", title: "调研结论", content: "# 结论\n……" },
        { kind: "artifact_file", filename: "report.md", contentBase64: Buffer.from("# 报告").toString("base64") },
        { kind: "citation", targetUri: "everroom://documents/doc-1", quote: "上线时间" },
        { kind: "candidate", candidateType: "memory", content: "用户偏好结论先行" },
      ]);
      expect(outcome.status).toBe("accepted");
      expect(outcome.results.map((item) => item.status)).toEqual([
        "recorded", "saved", "saved", "recorded", "pending_review",
      ]);
      expect(artifactCalls).toHaveLength(2); // result_text + artifact_file

      const replay = await service.submit(connection, "task-42-run-1", [
        { kind: "citation", targetUri: "everroom://self" },
      ]);
      expect(replay.status).toBe("duplicate");
      expect(replay.results.map((item) => item.status)).toEqual([
        "recorded", "saved", "saved", "recorded", "pending_review",
      ]);
      expect(artifactCalls).toHaveLength(2);

      const record = service.getSubmission(created.connection.id, "task-42-run-1")!;
      expect(record.duplicateCount).toBe(1);
      expect(record.status).toBe("completed");

      await expect(service.submit(connection, "bad id!", [])).rejects.toThrow("agent_access_submission");
      await expect(
        service.submit(connection, "ok-id", [{ kind: "candidate", candidateType: "memory", content: "  " }]),
      ).resolves.toMatchObject({ status: "accepted", results: [{ status: "rejected" }] });
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("MCP 端 everroom_submit 幂等 + submit_status 可查；事件落 agent_access_events", async () => {
    const { client, service, makeHost, dataDir } = setup();
    const host = makeHost();
    try {
      const full = service.createConnection({
        name: "提交",
        tool: "claude-code",
        scopes: { roomIds: "all", capabilities: [...ALL_CAPS], writebackRoomId: "room-a" },
      });
      await rpc(host, full.token, "initialize", {});

      const call = async (args: Record<string, unknown>) => resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_submit",
        arguments: args,
      })) as { structuredContent: { status: string; data: { results: Array<{ status: string }> } } };

      const first = await call({
        submissionId: "sub-1",
        items: [{ kind: "candidate", candidateType: "preference", content: "PPT 浅色少字" }],
      });
      expect(first.structuredContent.status).toBe("ok");
      expect(first.structuredContent.data.results[0]!.status).toBe("pending_review");

      const replay = await call({
        submissionId: "sub-1",
        items: [{ kind: "candidate", candidateType: "preference", content: "PPT 浅色少字" }],
      });
      expect(replay.structuredContent.status).toBe("duplicate");

      const status = resultOf(await rpc(host, full.token, "tools/call", {
        name: "everroom_submit_status",
        arguments: { submissionId: "sub-1" },
      })) as { structuredContent: { status: string } };
      expect(status.structuredContent.status).toBe("ok");

      const events = service.listEvents(full.connection.id);
      expect(events.some((event) => event.kind === "connect")).toBe(true);
      expect(events.filter((event) => event.kind === "call" && event.tool === "everroom_submit").length).toBe(2);
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

function setupFullContext() {
  const base = setup();
  const { client, service, deps, importArtifact } = base;

  client.db.insert(contextRooms).values([
    { id: "room-c", title: "Room C (Unscoped)", kind: "topic", data: {} },
  ]).run();
  client.db.insert(roomMemoryAttributions).values([
    {
      id: "rma-1",
      roomId: "room-a",
      memoryId: "mem-a1",
      sourceKind: "conversation",
      confidence: "explicit",
      content: "项目 A 决定采用端云混合架构",
      memoryType: "episodic",
      memoryUpdatedAt: "2026-11-01T00:00:00.000Z",
    },
  ]).run();
  client.db.insert(entities).values([
    { id: "ent-1", name: "星辰科技", aliases: ["StarTech"], kind: "项目", summary: "AI 基础设施项目", status: "room", roomId: "room-a", evidenceScore: 3, sourceCount: 2 },
    { id: "ent-2", name: "机密基金", aliases: [], kind: "机构", summary: "未授权房间实体", status: "room", roomId: "room-c", evidenceScore: 2, sourceCount: 1 },
  ]).run();
  client.db.insert(roomRelations).values([
    { id: "rel-ab", roomAId: "room-a", roomBId: "room-b", autoScore: 5, autoType: "shared_entity", strength: "strong", sharedEntityCount: 2 },
    { id: "rel-ac", roomAId: "room-a", roomBId: "room-c", autoScore: 8, autoType: "shared_evidence", strength: "strong", sharedSourceCount: 3 },
  ]).run();
  client.db.insert(fileEntries).values([
    { id: "file-real", sourceKind: "manual-upload", sourceKey: "k1", originalName: "deck.pdf", extension: ".pdf", state: "ready" },
    { id: "file-artifact", sourceKind: "agent-generated", sourceKey: "k2", originalName: "draft.md", extension: ".md", state: "ready" },
  ]).run();
  client.db.insert(roomEntityFacts).values([
    { id: "fact-ok", roomId: "room-a", factId: "f1", content: "2025年营收 1.2 亿元", type: "属性", grade: "fact", sourceKind: "file", sourceId: "file-real", sourceVersion: 1 },
    { id: "fact-artifact", roomId: "room-a", factId: "f2", content: "产物自说自话：估值 999 亿", type: "属性", grade: "fact", sourceKind: "file", sourceId: "file-artifact", sourceVersion: 1 },
  ]).run();
  client.db.insert(writingStyleSettings).values({
    ownerId: "local-user",
    completionEnabled: true,
    generationEnabled: true,
    configVersion: 2,
  }).run();
  client.db.insert(knowledgePreferenceSettings).values({
    ownerId: "local-user",
    learningEnabled: true,
    injectionEnabled: true,
    configVersion: 3,
  }).run();
  client.db.insert(knowledgePreferences).values({
    ownerId: "local-user",
    userPreference: "偏好先给结论再列依据",
    userEdited: true,
  }).run();

  const cloudWrites: Array<{ dealId: string; fileName: string; text: string }> = [];
  const fullDeps: AgentAccessToolDeps = {
    ...deps,
    memory: {
      enabled: true,
      searchAtomic: async (query) => ({
        items: [{ id: "mem-a1", content: `命中记忆: ${query}`, updatedAt: "2026-11-01T00:00:00.000Z" }],
      }),
      searchRoomMemories: async (_roomId, _query) => [
        { memoryId: "mem-a1", content: "Room A 记忆", updatedAt: "2026-11-01T00:00:00.000Z" },
      ],
      readCore: async () => ({ content: "# 核心记忆\n长期关注 AI Infra", version: 4, updatedAt: "2026-11-02T00:00:00.000Z" }),
      listAtomic: async (options) => ({
        items: [
          { id: "mem-p1", type: options.type ?? "persona", content: "投资偏好硬科技", background: null, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", roomId: null, roomTitle: null },
        ],
        total: 1,
      }),
      listScenarios: async (prefix) => ({
        entries: [
          { path: "work/ai-infra.md", summary: "AI 基础设施跟踪", isDirectory: false, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
        ].filter((e) => !prefix || e.path.startsWith(prefix)),
        total: 1,
      }),
      readScenario: async (path) => path === "work/ai-infra.md"
        ? { path, content: "# AI Infra\n重点看推理优化", version: 2, updatedAt: "2026-11-01T00:00:00.000Z" }
        : null,
      atomicProvenanceOrNull: async (id) => {
        if (id === "mem-a1") {
          return {
            memoryId: "mem-a1",
            type: "episodic",
            content: "项目 A 决定采用端云混合架构",
            kind: "conversation",
            room: { roomId: "room-a", roomTitle: "Room A" },
            session: { sessionId: "s-1", sessionKey: null },
            document: null,
            anchorMessageIds: ["m-1"],
            anchors: [{ messageId: "m-1", content: "端云混合" }],
          };
        }
        if (id === "mem-c1") {
          return {
            memoryId: "mem-c1",
            type: "episodic",
            content: "Room C 记忆",
            kind: "conversation",
            room: { roomId: "room-c", roomTitle: "Room C" },
            session: null,
            document: null,
            anchorMessageIds: [],
            anchors: [],
          };
        }
        return null;
      },
    },
    knowledge: {
      listRoomWikiPages: async (roomId) => roomId === "room-a"
        ? {
            status: "ready",
            items: [{ id: "wp-1", path: "overview/architecture.md", title: "系统架构" }],
            pageCount: 1,
            summary: "Room A Wiki",
            updatedAt: "2026-11-03T00:00:00.000Z",
          }
        : { status: "none", items: [], pageCount: 0, summary: null, updatedAt: null },
      readRoomWikiPage: async (roomId, ref) => (roomId === "room-a" && ref === "overview/architecture.md")
        ? "# 系统架构\n本地网关 + Context 聚合层"
        : null,
      wikiGraph: async (roomId) => roomId === "room-a"
        ? { nodes: [{ id: "wp-1", title: "系统架构", path: "overview/architecture.md", inLinks: 1 }], edges: [] }
        : { nodes: [], edges: [] },
    },
    writingStyle: {
      getProfileText: () => ({
        content: "克制、客观、数据驱动",
        userEdited: true,
        systemUpdateAvailable: false,
        updatedAt: "2026-11-03T00:00:00.000Z",
      }),
      confirmedInsightLines: () => ["- 避免空洞形容词"],
      getSettings: () => ({ completionEnabled: true, generationEnabled: true, configVersion: 2 }),
    },
    cloudDrive: {
      status: async () => ({ configured: true, baseUrl: "https://alist.example", reachable: true, username: "demo", error: null }),
      dealIdOfRoom: (roomId) => (roomId === "room-a" ? "deal-a" : null),
      getMount: (dealId) => (dealId === "deal-a" ? { dealId: "deal-a", drivePath: "/Projects/RoomA", mountedAt: new Date("2026-11-01T00:00:00.000Z") } : null),
      list: async (dirPath) => dirPath === "/Projects/RoomA"
        ? [{ name: "现金流量表.xlsx", isDir: false, size: 1024, modified: null }, { name: "产品图", isDir: true, size: 0, modified: null }]
        : [],
      readText: async (_dealId, fileName) => {
        if (fileName === "missing.md") {
          throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.notFound, false, "文件不存在");
        }
        if (fileName === "现金流量表.xlsx") {
          return { relativePath: fileName, text: "资产负债表\n总资产 1000 万" };
        }
        return { relativePath: fileName, text: "云盘正文内容" };
      },
      writeFile: async (dealId, fileName, buffer) => {
        cloudWrites.push({ dealId, fileName, text: buffer.toString("utf8") });
        return `/Projects/RoomA/${fileName}`;
      },
      listImages: async () => ({
        root: "/Projects/RoomA",
        scannedDirs: 2,
        truncated: false,
        images: [{ relativePath: "产品图/1.png", size: 2048 }],
      }),
      registerImageAsMaterial: async (_dealId, fileName) => ({
        ref: "everroom-material://sha-img-1",
        relativePath: fileName,
        bytes: 1024,
        sourceBytes: 2048,
        resized: true,
        width: 800,
        height: 600,
      }),
    },
    diary: {
      listDays: () => [
        { date: "2026-11-05", status: "ready", currentVersionId: "dv-1", eventCount: 2, updatedAt: new Date("2026-11-05T22:00:00.000Z") },
      ],
      getDay: (date) => date === "2026-11-05"
        ? {
            day: { date: "2026-11-05", status: "ready", eventCount: 2, updatedAt: new Date("2026-11-05T22:00:00.000Z") },
            currentVersion: {
              id: "dv-1",
              version: 3,
              content: {
                headline: "完成 AI Infra 尽调会议",
                summary: "与星辰科技讨论端云协同架构并核对财务预测。",
                reflection: "需继续跟踪现金流。",
                range: { start: "09:00", end: "18:00" },
                events: [{ time: "14:00", title: "管理层访谈", summary: "确认推理延迟指标", sourceRefs: ["recording:rev-1"] }],
                closing: "明日继续。",
              },
              createdAt: new Date("2026-11-05T22:00:00.000Z"),
            },
            sources: [
              { sourceId: "recording:rev-1", sourceKind: "reality", occurredAt: new Date("2026-11-05T14:00:00.000Z"), evidenceSummary: "访谈录音", documentId: null, roomId: "room-a", realityEventId: "rev-1" },
              { sourceId: "document_version:dv-secret", sourceKind: "document", occurredAt: new Date("2026-11-05T16:00:00.000Z"), evidenceSummary: "未授权房间文档", documentId: "doc-c", roomId: "room-c", realityEventId: null },
            ],
          }
        : { day: null, currentVersion: null, sources: [] },
    },
    reality: {
      listEvents: (filters) => {
        const event = {
          id: "rev-1",
          title: "星辰科技管理层访谈",
          status: "completed",
          processingState: "completed",
          currentTopic: "推理引擎与现金流",
          transcript: "张三：端云混合推理成本下降 40%。",
          durationMs: 180_000,
          important: true,
          version: 2,
          startedAt: "2026-11-05T14:00:00.000Z",
          endedAt: "2026-11-05T14:30:00.000Z",
          updatedAt: "2026-11-05T14:35:00.000Z",
        };
        if (filters.search && !event.transcript.includes(filters.search) && !event.title.includes(filters.search)) {
          return [];
        }
        return [event];
      },
      getEvent: (id) => id === "rev-1"
        ? {
            id: "rev-1",
            title: "星辰科技管理层访谈",
            status: "completed",
            processingState: "completed",
            currentTopic: "推理引擎与现金流",
            transcript: "张三：端云混合推理成本下降 40%。",
            transcriptSegments: [{ text: "端云混合推理成本下降 40%。" }],
            insights: { summary: "成本下降明显" },
            markers: [],
            durationMs: 180_000,
            important: true,
            version: 2,
            startedAt: "2026-11-05T14:00:00.000Z",
            endedAt: "2026-11-05T14:30:00.000Z",
            updatedAt: "2026-11-05T14:35:00.000Z",
          }
        : null,
    },
    screenMemory: {
      listIntervals: async () => ({
        total: 1,
        items: [{
          id: "si-1",
          bundleId: "com.microsoft.Excel",
          appName: "Excel",
          windowTitle: "财务三表.xlsx",
          title: "核对毛利率模型",
          startedAt: "2026-11-05T15:00:00.000Z",
          endedAt: "2026-11-05T15:20:00.000Z",
          summaryStatus: "done",
          summary: "正在核对 2025 年毛利率预测",
          summaryKeyPoints: ["毛利率 62%"],
          textLines: ["毛利率 62%"],
          textBlocks: ["毛利率 62%"],
        }],
      }),
      getInterval: async (id) => id === "si-1"
        ? {
            id: "si-1",
            bundleId: "com.microsoft.Excel",
            appName: "Excel",
            windowTitle: "财务三表.xlsx",
            title: "核对毛利率模型",
            startedAt: "2026-11-05T15:00:00.000Z",
            endedAt: "2026-11-05T15:20:00.000Z",
            summaryStatus: "done",
            summary: "正在核对 2025 年毛利率预测",
            summaryKeyPoints: ["毛利率 62%"],
            textLines: ["毛利率 62%"],
            textBlocks: ["毛利率 62%"],
            keyframeCount: 4,
          }
        : null,
      searchIntervals: async ({ q }) => ({
        items: q.includes("毛利率")
          ? [{
              id: "si-1",
              bundleId: "com.microsoft.Excel",
              appName: "Excel",
              windowTitle: "财务三表.xlsx",
              title: "核对毛利率模型",
              startedAt: "2026-11-05T15:00:00.000Z",
              endedAt: "2026-11-05T15:20:00.000Z",
              summary: "正在核对 2025 年毛利率预测",
              textLines: ["毛利率 62%"],
            }]
          : [],
      }),
    },
    faData: {
      instructions: () => "FA 数据服务说明",
      listTools: () => [
        {
          name: "fa_list",
          title: "列出 FA 记录",
          description: "列出记录",
          generalOnly: false,
          inputSchema: { type: "object", properties: { resource: { type: "string" } } },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
        {
          name: "fa_create",
          title: "新建 FA 记录",
          description: "新建记录",
          generalOnly: false,
          inputSchema: { type: "object", properties: { resource: { type: "string" } } },
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        },
        {
          name: "fa_create_project",
          title: "新建项目",
          description: "仅首页可用的新建项目",
          generalOnly: true,
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        },
      ],
      callTool: async (name, args, caller) => {
        if (name === "fa_list") {
          return { status: "ok", data: { callerKind: caller.kind, roomId: caller.roomId ?? null, pageLabel: caller.pageLabel ?? null, args } };
        }
        if (name === "fa_create") {
          return { status: "ok", message: "created", data: { roomId: caller.roomId ?? null } };
        }
        return { status: "invalid_input", message: "unknown" };
      },
      listResources: () => [
        { uri: "fa://guide/projects", name: "项目操作指南" },
        { uri: "fa://schema/projects", name: "项目字段说明" },
      ],
      readResource: (uri) => {
        if (uri === "fa://guide/projects") return { uri, name: "项目操作指南", text: "# 项目指南" };
        if (uri === "fa://schema/projects") return { uri, name: "项目字段说明", text: "shortName: 简称" };
        return null;
      },
    },
  };

  const makeFullHost = () => new AgentAccessMcpHost(
    service,
    (connection) => createAgentAccessTools(fullDeps, connection, service, importArtifact),
  );

  return { ...base, fullDeps, makeFullHost, cloudWrites };
}

describe("Context 聚合层（记忆 / 画像 / 知识图谱 / 云盘 / 1+N Skills）", () => {
  it("记忆层与用户画像层：core/scenarios/atomic/provenance 与 everroom_get_profile（含降级）", async () => {
    const { client, service, dataDir, fullDeps, makeFullHost, importArtifact } = setupFullContext();
    const host = makeFullHost();
    try {
      const conn = service.createConnection({
        name: "画像与记忆",
        tool: "claude-code",
        scopes: { roomIds: ["room-a", "room-b"], capabilities: ["read_memory", "read_profile", "read_rules"], writebackRoomId: null },
      });
      await rpc(host, conn.token, "initialize", {});

      const core = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://memory/core" },
      })) as { structuredContent: { status: string; data: { content: string; version: string } } };
      expect(core.structuredContent.status).toBe("ok");
      expect(core.structuredContent.data.content).toContain("AI Infra");

      const scenarios = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "scenarios" },
      })) as { structuredContent: { status: string; data: { items: Array<{ uri: string }> } } };
      expect(scenarios.structuredContent.status).toBe("ok");
      expect(scenarios.structuredContent.data.items[0]!.uri).toBe("everroom://memory/scenarios/work/ai-infra.md");

      const scenarioDetail = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: scenarios.structuredContent.data.items[0]!.uri },
      })) as { structuredContent: { status: string; data: { content: string } } };
      expect(scenarioDetail.structuredContent.status).toBe("ok");
      expect(scenarioDetail.structuredContent.data.content).toContain("推理优化");

      const atomics = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "atomic_memories", roomId: "room-a" },
      })) as { structuredContent: { status: string; data: { items: Array<{ memoryId: string }> } } };
      expect(atomics.structuredContent.data.items.map((i) => i.memoryId)).toEqual(["mem-a1"]);

      const provOk = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://memory/atomic/mem-a1/provenance" },
      })) as { structuredContent: { status: string } };
      expect(provOk.structuredContent.status).toBe("ok");

      const provDenied = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://memory/atomic/mem-c1/provenance" },
      })) as { structuredContent: { status: string } };
      expect(provDenied.structuredContent.status).toBe("no_permission");

      const profile = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_get_profile",
        arguments: {},
      })) as { structuredContent: { status: string; data: { degraded: string[]; profile: { core: { content: string }; writingStyle: { content: string }; preferences: { userPreference: string } } } } };
      expect(profile.structuredContent.status).toBe("ok");
      expect(profile.structuredContent.data.degraded).toEqual([]);
      expect(profile.structuredContent.data.profile.core.content).toContain("AI Infra");
      expect(profile.structuredContent.data.profile.writingStyle.content).toContain("克制");
      expect(profile.structuredContent.data.profile.preferences.userPreference).toContain("结论");

      // Memory 不可用时画像优雅降级，不报错。
      const degradedHost = new AgentAccessMcpHost(
        service,
        (c) => createAgentAccessTools({ ...fullDeps, memory: null }, c, service, importArtifact),
      );
      const degradedProfile = resultOf(await rpc(degradedHost, conn.token, "tools/call", {
        name: "everroom_get_profile",
        arguments: {},
      })) as { structuredContent: { status: string; data: { degraded: string[]; profile: { writingStyle: { content: string } } } } };
      expect(degradedProfile.structuredContent.status).toBe("ok");
      expect(degradedProfile.structuredContent.data.degraded).toContain("memory_core");
      expect(degradedProfile.structuredContent.data.profile.writingStyle.content).toContain("克制");
      await degradedHost.close();
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("知识管理层：Wiki、实体搜索与图谱（验证对端 Room 隔离 + notFromArtifactFile 守卫）", async () => {
    const { client, service, dataDir, makeFullHost } = setupFullContext();
    const host = makeFullHost();
    try {
      const conn = service.createConnection({
        name: "知识图谱",
        tool: "cursor",
        scopes: { roomIds: ["room-a", "room-b"], capabilities: ["search", "read_knowledge"], writebackRoomId: null },
      });
      await rpc(host, conn.token, "initialize", {});

      const wikiList = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "wiki_pages", roomId: "room-a" },
      })) as { structuredContent: { status: string; data: { items: Array<{ uri: string }> } } };
      expect(wikiList.structuredContent.status).toBe("ok");
      expect(wikiList.structuredContent.data.items[0]!.uri).toBe("everroom://wiki/room-a/overview/architecture.md");

      const wikiPage = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://wiki/room-a/overview/architecture.md" },
      })) as { structuredContent: { status: string; data: { markdown: string } } };
      expect(wikiPage.structuredContent.status).toBe("ok");
      expect(wikiPage.structuredContent.data.markdown).toContain("Context 聚合层");

      const searchWikiEntity = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "架构", kinds: ["wiki", "entity"] },
      })) as { structuredContent: { status: string; data: { hits: Array<{ kind: string; uri: string }> } } };
      expect(searchWikiEntity.structuredContent.status).toBe("ok");
      expect(searchWikiEntity.structuredContent.data.hits.some((h) => h.kind === "wiki")).toBe(true);

      const entitySearch = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "星辰", kinds: ["entity"] },
      })) as { structuredContent: { data: { hits: Array<{ objectId: string }> } } };
      expect(entitySearch.structuredContent.data.hits.map((h) => h.objectId)).toEqual(["ent-1"]);

      const deniedEntity = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://entities/ent-2" },
      })) as { structuredContent: { status: string } };
      expect(deniedEntity.structuredContent.status).toBe("no_permission");

      const graph = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_query_graph",
        arguments: { roomId: "room-a", includeFacts: true, includeWikiGraph: true },
      })) as {
        structuredContent: {
          status: string;
          data: {
            relations: Array<{ peerRoomId: string }>;
            facts: Array<{ content: string }>;
            wikiGraph: { nodes: unknown[] };
          };
        };
      };
      expect(graph.structuredContent.status).toBe("ok");
      // room-c 未授权，对端关系必须被严格过滤；仅保留 room-b。
      expect(graph.structuredContent.data.relations.map((r) => r.peerRoomId)).toEqual(["room-b"]);
      // 产物文件（sourceKind=agent-generated）的事实必须被 notFromArtifactFile 剔除。
      expect(graph.structuredContent.data.facts.map((f) => f.content)).toEqual(["2025年营收 1.2 亿元"]);
      expect(graph.structuredContent.data.wikiGraph.nodes).toHaveLength(1);
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("云盘层：列表/图片分组/读取（含错表提示）/写入与配图登记/越权拒绝", async () => {
    const { client, service, dataDir, makeFullHost, cloudWrites } = setupFullContext();
    const host = makeFullHost();
    try {
      const conn = service.createConnection({
        name: "云盘连接",
        tool: "claude-code",
        scopes: { roomIds: ["room-a", "room-b"], capabilities: ["read_cloud_drive", "write_cloud_drive"], writebackRoomId: null },
      });
      await rpc(host, conn.token, "initialize", {});

      const dir = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "cloud_dir", roomId: "room-a" },
      })) as { structuredContent: { status: string; data: { entries: Array<{ name: string; uri?: string }> } } };
      expect(dir.structuredContent.status).toBe("ok");
      const xlsx = dir.structuredContent.data.entries.find((e) => e.name === "现金流量表.xlsx")!;
      expect(xlsx.uri).toBeDefined();

      const readMismatch = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: xlsx.uri },
      })) as { structuredContent: { status: string; data: { warning: string | null; text: string } } };
      expect(readMismatch.structuredContent.status).toBe("ok");
      expect(readMismatch.structuredContent.data.warning).toContain("数据源异常提示");

      const images = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "cloud_images", roomId: "room-a" },
      })) as { structuredContent: { status: string; data: { groups: Record<string, unknown[]> } } };
      expect(images.structuredContent.status).toBe("ok");
      expect(images.structuredContent.data.groups["产品图"]).toHaveLength(1);

      const mat = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_cloud_to_material",
        arguments: { roomId: "room-a", fileName: "产品图/1.png" },
      })) as { structuredContent: { status: string; data: { ref: string } } };
      expect(mat.structuredContent.status).toBe("ok");
      expect(mat.structuredContent.data.ref).toBe("everroom-material://sha-img-1");

      const wrote = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_cloud_write",
        arguments: { roomId: "room-a", fileName: "memo.md", text: "# 纪要" },
      })) as { structuredContent: { status: string } };
      expect(wrote.structuredContent.status).toBe("ok");
      expect(cloudWrites).toEqual([{ dealId: "deal-a", fileName: "memo.md", text: "# 纪要" }]);

      // 非法路径 / 未授权 Room / 未挂载 Room
      const badPath = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://cloud-drive/room-a/../secret.txt" },
      })) as { structuredContent: { status: string } };
      expect(badPath.structuredContent.status).toBe("invalid_input");

      const unmounted = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "cloud_dir", roomId: "room-b" },
      })) as { structuredContent: { status: string } };
      expect(unmounted.structuredContent.status).toBe("empty");

      const deniedRoom = resultOf(await rpc(host, conn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "cloud_dir", roomId: "room-c" },
      })) as { structuredContent: { status: string } };
      expect(deniedRoom.structuredContent.status).toBe("no_permission");
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("1+N Skills 与 everroom_guide 单一真源 + PATCH scopes 会话即时失效", async () => {
    const { client, service, dataDir, makeFullHost } = setupFullContext();
    const host = makeFullHost();
    try {
      const created = service.createConnection({
        name: "受限连接",
        tool: "claude-code",
        scopes: { roomIds: ["room-a"], capabilities: ["read_profile", "read_knowledge"], writebackRoomId: null },
      });
      const plan = buildInstallPlan({
        target: "claude-code",
        connection: created.connection,
        url: "http://127.0.0.1:8790/v1/mcp/agents",
        token: created.token,
      });
      expect(plan.skillRoot).toBe("~/.claude/skills/");
      expect(plan.skillDirs).toEqual(["everroom-context", "everroom-profile-memory", "everroom-knowledge-room"]);
      expect(plan.skillDirs).not.toContain("everroom-cloud-drive");
      expect(plan.skillDirs).not.toContain("everroom-writeback");
      expect(plan.skillFiles.some((f) => f.path === "everroom-context/references/uri-schema.md")).toBe(true);

      await rpc(host, created.token, "initialize", {});
      const guideOk = resultOf(await rpc(host, created.token, "tools/call", {
        name: "everroom_guide",
        arguments: { topic: "profile_memory" },
      })) as { structuredContent: { status: string; data: { skillName: string; content: string } } };
      expect(guideOk.structuredContent.status).toBe("ok");
      expect(guideOk.structuredContent.data.skillName).toBe("everroom-profile-memory");

      const guideDenied = resultOf(await rpc(host, created.token, "tools/call", {
        name: "everroom_guide",
        arguments: { topic: "cloud_drive" },
      })) as { structuredContent: { status: string } };
      expect(guideDenied.structuredContent.status).toBe("no_permission");

      // 升级能力并失效缓存会话后，tools/list 立即反映新工具面。
      service.updateConnection(created.connection.id, {
        scopes: { roomIds: ["room-a"], capabilities: ["read_profile", "read_knowledge", "write_cloud_drive"], writebackRoomId: null },
      });
      await host.invalidateConnection(created.connection.id);
      const listed = resultOf(await rpc(host, created.token, "tools/list")) as {
        tools: Array<{ name: string }>;
      };
      expect(listed.tools.map((t) => t.name)).toContain("everroom_cloud_write");
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("时间轴与现实感知层：diary / reality / screen-memory 列举、搜索、精读与 stale/权限校验", async () => {
    const { client, service, dataDir, makeFullHost } = setupFullContext();
    const host = makeFullHost();
    try {
      const timelineConn = service.createConnection({
        name: "时间轴连接",
        tool: "claude-code",
        scopes: { roomIds: ["room-a"], capabilities: ["search", "read_timeline"], writebackRoomId: null },
      });
      await rpc(host, timelineConn.token, "initialize", {});

      const days = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "diary_days" },
      })) as { structuredContent: { status: string; data: { items: Array<{ uri: string }> } } };
      expect(days.structuredContent.status).toBe("ok");
      expect(days.structuredContent.data.items[0]!.uri).toBe("everroom://diary/2026-11-05");

      const events = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "reality_events" },
      })) as { structuredContent: { status: string; data: { items: Array<{ uri: string }> } } };
      expect(events.structuredContent.data.items[0]!.uri).toBe("everroom://reality/rev-1");

      const screens = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_list",
        arguments: { kind: "screen_intervals" },
      })) as { structuredContent: { status: string; data: { items: Array<{ uri: string }> } } };
      expect(screens.structuredContent.data.items[0]!.uri).toBe("everroom://screen-memory/si-1");

      const searchHits = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "端云", kinds: ["diary", "reality"] },
      })) as { structuredContent: { status: string; data: { hits: Array<{ kind: string }> } } };
      expect(searchHits.structuredContent.status).toBe("ok");
      expect(searchHits.structuredContent.data.hits.map((h) => h.kind)).toEqual(["diary", "reality"]);

      const screenHits = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "毛利率", kinds: ["screen"] },
      })) as { structuredContent: { status: string; data: { hits: Array<{ uri: string }> } } };
      expect(screenHits.structuredContent.data.hits[0]!.uri).toBe("everroom://screen-memory/si-1");

      // 日记来源自动过滤掉未授权 room-c 的 source。
      const diaryStale = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://diary/2026-11-05", basedOnVersion: "v1" },
      })) as { structuredContent: { status: string; latestVersion: string; data: { sources: Array<{ roomId: string | null }> } } };
      expect(diaryStale.structuredContent.status).toBe("stale");
      expect(diaryStale.structuredContent.latestVersion).toBe("v3");
      expect(diaryStale.structuredContent.data.sources.map((s) => s.roomId)).toEqual(["room-a"]);

      const realityDoc = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://reality/rev-1" },
      })) as { structuredContent: { status: string; data: { transcript: string } } };
      expect(realityDoc.structuredContent.status).toBe("ok");
      expect(realityDoc.structuredContent.data.transcript).toContain("40%");

      const screenDoc = resultOf(await rpc(host, timelineConn.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://screen-memory/si-1" },
      })) as { structuredContent: { status: string; data: { keyframeCount: number } } };
      expect(screenDoc.structuredContent.status).toBe("ok");
      expect(screenDoc.structuredContent.data.keyframeCount).toBe(4);

      // 无 read_timeline 权限拒绝
      const noTimeline = service.createConnection({
        name: "无时间轴权限",
        tool: "cursor",
        scopes: { roomIds: ["room-a"], capabilities: ["search"], writebackRoomId: null },
      });
      const denied = resultOf(await rpc(host, noTimeline.token, "tools/call", {
        name: "everroom_search",
        arguments: { query: "端云", kinds: ["diary"] },
      })) as { structuredContent: { status: string; requiredCapability: string } };
      expect(denied.structuredContent.status).toBe("no_permission");
      expect(denied.structuredContent.requiredCapability).toBe("read_timeline");
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("FA 业务域插件与 MCP Resources（skill:// + everroom://）", async () => {
    const { client, service, dataDir, makeFullHost } = setupFullContext();
    const host = makeFullHost();
    try {
      const readOnlyFa = service.createConnection({
        name: "FA 只读",
        tool: "claude-code",
        scopes: { roomIds: ["room-a"], capabilities: ["read_fa_data", "read_timeline"], writebackRoomId: null },
      });

      const plan = buildInstallPlan({
        target: "claude-code",
        connection: readOnlyFa.connection,
        url: "http://127.0.0.1:8790/v1/mcp/agents",
        token: readOnlyFa.token,
      });
      expect(plan.skillDirs).toEqual(["everroom-context", "everroom-timeline-reality", "everroom-fa-domain"]);

      await rpc(host, readOnlyFa.token, "initialize", {});

      // FA 工具发现：只读连接过滤掉写工具与 generalOnly 工具
      const faList = resultOf(await rpc(host, readOnlyFa.token, "tools/call", {
        name: "everroom_fa_call",
        arguments: { listTools: true },
      })) as { structuredContent: { status: string; data: { tools: Array<{ name: string }>; canWrite: boolean } } };
      expect(faList.structuredContent.status).toBe("ok");
      expect(faList.structuredContent.data.canWrite).toBe(false);
      expect(faList.structuredContent.data.tools.map((t) => t.name)).toEqual(["fa_list"]);

      // 只读调用写工具被拒；越权 Room 被拒
      const writeDenied = resultOf(await rpc(host, readOnlyFa.token, "tools/call", {
        name: "everroom_fa_call",
        arguments: { tool: "fa_create", args: { resource: "projects" } },
      })) as { structuredContent: { status: string; requiredCapability: string } };
      expect(writeDenied.structuredContent.status).toBe("no_permission");
      expect(writeDenied.structuredContent.requiredCapability).toBe("write_fa_data");

      const faRun = resultOf(await rpc(host, readOnlyFa.token, "tools/call", {
        name: "everroom_fa_call",
        arguments: { tool: "fa_list", args: { resource: "projects" } },
      })) as { structuredContent: { status: string; data: { data: { callerKind: string; roomId: string; pageLabel: string } } } };
      expect(faRun.structuredContent.status).toBe("ok");
      expect(faRun.structuredContent.data.data).toMatchObject({
        callerKind: "run",
        roomId: "room-a",
        pageLabel: "FA ExternalAgent",
      });

      const roomDenied = resultOf(await rpc(host, readOnlyFa.token, "tools/call", {
        name: "everroom_fa_call",
        arguments: { tool: "fa_list", roomId: "room-c", args: {} },
      })) as { structuredContent: { status: string } };
      expect(roomDenied.structuredContent.status).toBe("no_permission");

      const faGuide = resultOf(await rpc(host, readOnlyFa.token, "tools/call", {
        name: "everroom_fetch",
        arguments: { uri: "everroom://fa/schema/projects" },
      })) as { structuredContent: { status: string; data: { text: string } } };
      expect(faGuide.structuredContent.status).toBe("ok");
      expect(faGuide.structuredContent.data.text).toContain("shortName");

      // MCP resources/list + resources/read
      const resources = resultOf(await rpc(host, readOnlyFa.token, "resources/list")) as {
        resources: Array<{ uri: string }>;
      };
      const uris = resources.resources.map((r) => r.uri);
      expect(uris).toContain("skill://everroom/everroom-context");
      expect(uris).toContain("skill://everroom/everroom-timeline-reality");
      expect(uris).toContain("skill://everroom/everroom-fa-domain");
      expect(uris).not.toContain("skill://everroom/everroom-cloud-drive");

      const skillRead = resultOf(await rpc(host, readOnlyFa.token, "resources/read", {
        uri: "skill://everroom/everroom-timeline-reality",
      })) as { contents: Array<{ text: string; mimeType: string }> };
      expect(skillRead.contents[0]!.mimeType).toBe("text/markdown");
      expect(skillRead.contents[0]!.text).toContain("diary_days");

      const dataRead = resultOf(await rpc(host, readOnlyFa.token, "resources/read", {
        uri: "everroom://diary/2026-11-05",
      })) as { contents: Array<{ text: string; mimeType: string }> };
      expect(dataRead.contents[0]!.mimeType).toBe("application/json");
      expect(JSON.parse(dataRead.contents[0]!.text)).toMatchObject({ status: "ok" });

      // 未授权的 skill 资源读取应拒绝
      const unpermitted = await rpc(host, readOnlyFa.token, "resources/read", {
        uri: "skill://everroom/everroom-cloud-drive",
      });
      expect((unpermitted[0] as { error?: unknown }).error).toBeDefined();
      await host.close();
    } finally {
      client.sqlite.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("buildPortableSkillsBundle 生成全量 7 个技能、CLI 脚本与示例配置", () => {
    const bundle = buildPortableSkillsBundle("http://127.0.0.1:8790/v1/mcp/agents");
    expect(bundle.archiveName).toBe("everroom-context-skills.zip");
    expect(bundle.skillDirs).toEqual([
      "everroom-context",
      "everroom-profile-memory",
      "everroom-knowledge-room",
      "everroom-cloud-drive",
      "everroom-timeline-reality",
      "everroom-fa-domain",
      "everroom-writeback",
    ]);
    const paths = bundle.files.map((file) => file.path);
    expect(paths).toContain("everroom-context/SKILL.md");
    expect(paths).toContain("everroom-context/references/uri-schema.md");
    expect(paths).toContain("everroom-context/scripts/everroom-call.mjs");
    expect(paths).toContain("mcp.example.json");
    expect(paths).toContain("README.md");
  });
});
