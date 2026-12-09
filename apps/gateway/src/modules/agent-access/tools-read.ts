import { createHash } from "node:crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  contextRooms,
  entities,
  knowledgePreferenceSettings,
  knowledgePreferences,
  roomMemoryAttributions,
  roomOverviews,
  roomSourceMemberships,
  writingStyleSettings,
} from "../../infrastructure/database/schema.js";
import { enabledGuideTopics } from "./context-guides.js";
import { type AgentAccessCloudDriveDeps, readCloudDriveFile } from "./tools-cloud-drive.js";
import { buildProfileSnapshot, queryRoomGraphData, readEntityDetail } from "./tools-context.js";
import {
  type AgentAccessDiaryDeps,
  type AgentAccessFaDataDeps,
  type AgentAccessRealityDeps,
  type AgentAccessScreenMemoryDeps,
  fetchDiaryDay,
  fetchFaResource,
  fetchRealityEvent,
  fetchScreenInterval,
  searchTimeline,
} from "./tools-extensions.js";
import type {
  AgentAccessCapability,
  AgentAccessState,
  AgentAccessStateStatus,
  ResolvedAgentConnection,
} from "./types.js";
import { roomInScope } from "./types.js";

/**
 * 对外 MCP 工具的结构化服务依赖（全部为窄接口，测试可替换；
 * 与 channel-mcp-host 的 ChannelMcpTool 同哲学：能力在接口，方法在 Skill）。
 */
export interface AgentAccessToolDeps {
  db: GatewayDatabase;
  search: {
    search(
      query: string,
      filters: { types?: string[] | undefined; roomIds?: string[] | undefined },
      limit: number,
      offset: number,
    ): {
      items: Array<{
        itemType: string;
        refId: string;
        title: string;
        snippet: string;
        roomIds: string[];
        versionLabel: string | null;
        ingestedAt: string;
        sessionId: string | null;
        status: string;
      }>;
      total: number;
    };
    status?(): unknown;
  } | null;
  memory: {
    enabled: boolean;
    searchAtomic(
      query: string,
      limit: number,
    ): Promise<{ items: Array<{ id: string; content: string; updatedAt?: string | null }> }>;
    searchRoomMemories(
      roomId: string,
      query: string,
      limit: number,
    ): Promise<Array<{ memoryId: string; content: string; updatedAt?: string | null }>>;
    readCore?(): Promise<{ content: string | null; version: number; updatedAt: string }>;
    listAtomic?(options: {
      type?: string | undefined;
      limit: number;
      offset: number;
    }): Promise<{
      items: Array<{
        id: string;
        type: string;
        content: string;
        background: string | null;
        createdAt: string;
        updatedAt: string;
        roomId: string | null;
        roomTitle: string | null;
      }>;
      total: number;
    }>;
    listScenarios?(pathPrefix?: string): Promise<{
      entries: Array<{
        path: string;
        summary: string | null;
        isDirectory: boolean;
        createdAt: string;
        updatedAt: string;
      }>;
      total: number;
    }>;
    readScenario?(path: string): Promise<{
      path: string;
      content: string | null;
      version?: number;
      updatedAt?: string | null;
    } | null>;
    atomicProvenanceOrNull?(memoryId: string): Promise<{
      memoryId: string;
      type: string;
      content: string;
      kind: string;
      room: { roomId: string | null; roomTitle: string | null };
      session: { sessionId: string | null; sessionKey: string | null } | null;
      document: {
        documentId: string;
        title: string;
        callerRef: string;
        version: number;
        sessionId: string;
      } | null;
      anchorMessageIds: string[];
      anchors: unknown[];
    } | null>;
  } | null;
  knowledge?: {
    listRoomWikiPages(roomId: string): Promise<{
      status: string;
      items: Array<{ id: string; path: string; title?: string | null }>;
      pageCount: number | null;
      summary: string | null;
      updatedAt: string | null;
    }>;
    readRoomWikiPage(roomId: string, ref: string): Promise<string | null>;
    wikiGraph(roomId: string): Promise<{
      nodes: Array<{ id: string; title: string; path: string; inLinks: number }>;
      edges: Array<{ source: string; target: string }>;
    }>;
  } | null;
  writingStyle?: {
    getProfileText(): {
      content: string;
      userEdited: boolean;
      systemUpdateAvailable: boolean;
      updatedAt: string;
    };
    confirmedInsightLines(): string[];
    getSettings(): {
      completionEnabled: boolean;
      generationEnabled: boolean;
      configVersion: number;
    };
  } | null;
  cloudDrive?: AgentAccessCloudDriveDeps | null;
  diary?: AgentAccessDiaryDeps | null;
  reality?: AgentAccessRealityDeps | null;
  screenMemory?: AgentAccessScreenMemoryDeps | null;
  faData?: AgentAccessFaDataDeps | null;
  documents: {
    get(documentId: string): {
      id: string;
      roomId: string;
      title: string;
      version: number;
      deletedAt?: string | null;
    } | null;
    readDocumentForAgent(
      documentId: string,
      roomId: string,
    ): {
      document: { id: string; roomId: string; title: string; version: number };
      blocks: Array<{ blockId: string; type: string; textPreview: string }>;
      markdown: string;
    };
  } | null;
  files: {
    markdownOf(fileId: string): string | null;
    contentOf(fileId: string): Promise<{ buffer: Buffer; mime: string; filename: string } | null>;
  } | null;
  agent: {
    getSnapshot(sessionId: string): {
      session: { id: string; roomId?: string | null; title?: string | null };
      messages: Array<{ id: string; role: string; content: string; createdAt: string }>;
    } | null;
  } | null;
}

export interface AgentAccessTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  /** 工具可见所需能力；数组表示任一即可；"always" 表示任何有效连接可见。 */
  capabilities: AgentAccessCapability[] | "always";
  execute: (args: Record<string, unknown>) => Promise<AgentAccessState>;
}

const MARKDOWN_CHAR_LIMIT = 80_000;
const FILE_BYTES_LIMIT = 5 * 1024 * 1024;

function state<T>(status: AgentAccessStateStatus, data?: T, message?: string): AgentAccessState<T> {
  const result: AgentAccessState<T> = { status };
  if (data !== undefined) result.data = data;
  if (message !== undefined) result.message = message;
  return result;
}

function deepLink(kind: string, id: string): string {
  return `everroom://open/${kind}/${id}`;
}

function hasCapability(connection: ResolvedAgentConnection, capability: AgentAccessCapability): boolean {
  return connection.scopes.capabilities.includes(capability);
}

function noPermission(capability: AgentAccessCapability): AgentAccessState {
  return {
    status: "no_permission",
    requiredCapability: capability,
    message: `本次连接未授予 ${capability} 能力；请在谦恒资本 Agent 连接页调整范围，或向用户补问`,
  };
}

function versionState<T extends { version: string }>(
  payload: T,
  basedOnVersion: string | null,
): AgentAccessState<T> {
  if (basedOnVersion !== null && basedOnVersion !== payload.version) {
    return {
      status: "stale",
      latestVersion: payload.version,
      data: payload,
      message: "basedOnVersion 已过期；data 为最新内容，请刷新本地副本后引用",
    };
  }
  return { status: "ok", data: payload };
}

/** room_source_memberships（sourceKind=file）反查文件归属 Room。 */
function roomIdsForFile(deps: AgentAccessToolDeps, fileId: string): string[] {
  const rows = deps.db
    .select({ roomId: roomSourceMemberships.roomId })
    .from(roomSourceMemberships)
    .where(and(eq(roomSourceMemberships.sourceKind, "file"), eq(roomSourceMemberships.sourceId, fileId)))
    .all();
  return rows.map((row) => row.roomId);
}

/** 文件范围判定：有 Room 归属时按归属判；无归属条目仅 roomIds="all" 可读。 */
function fileInScope(deps: AgentAccessToolDeps, connection: ResolvedAgentConnection, fileId: string): boolean {
  const roomIds = roomIdsForFile(deps, fileId);
  if (roomIds.length === 0) return connection.scopes.roomIds === "all";
  return roomIds.some((roomId) => roomInScope(connection.scopes, roomId));
}

const FETCH_URI_PATTERN =
  /^everroom:\/\/(rooms|conversations|documents|files|memory)\/([A-Za-z0-9._:-]+)(?:\/overview)?$/;

type FetchTarget = "rooms" | "conversations" | "documents" | "files" | "memory";

/** 读五件套 + 自述。按连接闭包构造（capabilities 过滤由 host 做，数据过滤在这里做）。 */
export function createReadTools(
  deps: AgentAccessToolDeps,
  connection: ResolvedAgentConnection,
): AgentAccessTool[] {
  const scopeRoomFilter = (): string[] | undefined =>
    connection.scopes.roomIds === "all" ? undefined : connection.scopes.roomIds;

  const fetchConversation = (
    sessionId: string,
    args: Record<string, unknown>,
    basedOnVersion: string | null,
  ): AgentAccessState => {
    const snapshot = deps.agent?.getSnapshot(sessionId) ?? null;
    if (!snapshot) return state("source_lost", undefined, "会话不存在或已删除；请换来源或补问用户");
    const roomId = snapshot.session.roomId ?? null;
    if (!roomInScope(connection.scopes, roomId)) {
      return state("no_permission", undefined, "会话不在本连接授权的 Room 范围内");
    }
    const offset = Math.max(Number(args.offset ?? 0), 0);
    const limit = Math.min(Math.max(Number(args.limit ?? 100), 1), 200);
    const messages = snapshot.messages.slice(offset, offset + limit).map((message) => ({
      messageId: message.id,
      conversationId: sessionId,
      role: message.role,
      content: message.content,
      occurredAt: message.createdAt,
    }));
    const lastMessage = snapshot.messages[snapshot.messages.length - 1];
    return versionState(
      {
        kind: "conversation",
        conversationId: sessionId,
        title: snapshot.session.title ?? null,
        roomId,
        version: lastMessage?.createdAt ?? "empty",
        totalMessages: snapshot.messages.length,
        offset,
        messages,
        nextOffset: offset + messages.length < snapshot.messages.length ? offset + messages.length : null,
        uri: `everroom://conversations/${sessionId}`,
        deepLink: deepLink("conversation", sessionId),
      },
      basedOnVersion,
    );
  };

  const fetchDocument = (documentId: string, basedOnVersion: string | null): AgentAccessState => {
    const document = deps.documents?.get(documentId) ?? null;
    if (!document || document.deletedAt) {
      return state("source_lost", undefined, "文档不存在、已删除或已进回收站");
    }
    if (!roomInScope(connection.scopes, document.roomId)) {
      return state("no_permission", undefined, "文档不在本连接授权的 Room 范围内");
    }
    let read: ReturnType<NonNullable<AgentAccessToolDeps["documents"]>["readDocumentForAgent"]>;
    try {
      read = deps.documents!.readDocumentForAgent(documentId, document.roomId);
    } catch {
      return state("parse_failed", undefined, "文档正文序列化失败；可改用 everroom_search 的命中片段");
    }
    const truncated = read.markdown.length > MARKDOWN_CHAR_LIMIT;
    return versionState(
      {
        kind: "document",
        documentId,
        roomId: document.roomId,
        title: read.document.title,
        version: `v${read.document.version}`,
        markdown: truncated ? read.markdown.slice(0, MARKDOWN_CHAR_LIMIT) : read.markdown,
        truncated,
        blocks: read.blocks.slice(0, 200).map((block) => ({
          blockId: block.blockId,
          type: block.type,
          preview: block.textPreview,
        })),
        uri: `everroom://documents/${documentId}`,
        deepLink: deepLink("document", documentId),
      },
      basedOnVersion,
    );
  };

  const fetchFile = async (
    fileId: string,
    args: Record<string, unknown>,
  ): Promise<AgentAccessState> => {
    const variant = args.variant === "content" ? "content" : "markdown";
    const loaded = (await deps.files?.contentOf(fileId).catch(() => null)) ?? null;
    if (!loaded) return state("source_lost", undefined, "文件不存在或已删除");
    if (!fileInScope(deps, connection, fileId)) {
      return state("no_permission", undefined, "文件不在本连接授权的 Room 范围内");
    }
    const contentHash = createHash("sha256").update(loaded.buffer).digest("hex");
    const base = {
      kind: "file",
      fileId,
      filename: loaded.filename,
      mime: loaded.mime,
      byteSize: loaded.buffer.byteLength,
      version: contentHash,
      uri: `everroom://files/${fileId}`,
      deepLink: deepLink("file", fileId),
    };
    if (variant === "content") {
      if (loaded.buffer.byteLength > FILE_BYTES_LIMIT) {
        return state("invalid_input", base, `文件超过 ${FILE_BYTES_LIMIT} 字节上限；请用 markdown 变体`);
      }
      return state("ok", { ...base, contentBase64: loaded.buffer.toString("base64") });
    }
    const markdown = deps.files?.markdownOf(fileId) ?? null;
    if (markdown === null) {
      return state("parse_failed", base, "该文件类型暂无 markdown 正文；可改用 content 变体取原始字节");
    }
    const truncated = markdown.length > MARKDOWN_CHAR_LIMIT;
    return state("ok", {
      ...base,
      markdown: truncated ? markdown.slice(0, MARKDOWN_CHAR_LIMIT) : markdown,
      truncated,
    });
  };

  const fetchMemory = (memoryId: string, basedOnVersion: string | null): AgentAccessState => {
    const row = deps.db
      .select()
      .from(roomMemoryAttributions)
      .where(eq(roomMemoryAttributions.memoryId, memoryId))
      .get();
    if (!row) return state("source_lost", undefined, "记忆条目不存在（可能未绑定 Room 或已删除）");
    if (!roomInScope(connection.scopes, row.roomId)) {
      return state("no_permission", undefined, "记忆条目不在本连接授权的 Room 范围内");
    }
    return versionState(
      {
        kind: "memory",
        memoryId,
        roomId: row.roomId,
        content: row.content,
        confidence: row.confidence,
        version: row.updatedAt.toISOString(),
        uri: `everroom://memory/${memoryId}`,
        deepLink: deepLink("memory", memoryId),
      },
      basedOnVersion,
    );
  };

  const fetchRoomOverview = (roomId: string, basedOnVersion: string | null): AgentAccessState => {
    const room = deps.db
      .select()
      .from(contextRooms)
      .where(and(eq(contextRooms.id, roomId), isNull(contextRooms.deletedAt)))
      .get();
    if (!room) return state("source_lost", undefined, "Room 不存在或已删除");
    if (!roomInScope(connection.scopes, roomId)) {
      return state("no_permission", undefined, "Room 不在本连接授权范围内");
    }
    const overview = deps.db.select().from(roomOverviews).where(eq(roomOverviews.roomId, roomId)).get();
    return versionState(
      {
        kind: "room_overview",
        roomId,
        title: room.title,
        kindLabel: room.kind,
        revision: overview?.revision ?? 0,
        version: `rev${overview?.revision ?? 0}`,
        synthesisAt: overview?.synthesisAt ? overview.synthesisAt.toISOString() : null,
        projection: overview?.projection ?? null,
        uri: `everroom://rooms/${roomId}`,
        deepLink: deepLink("room", roomId),
      },
      basedOnVersion,
    );
  };

  const capabilityByTarget: Record<FetchTarget, AgentAccessCapability> = {
    rooms: "read_metadata",
    conversations: "read_conversations",
    documents: "read_documents",
    files: "read_files",
    memory: "search",
  };

  const decodeSafePath = (raw: string): string | null => {
    try {
      const decoded = raw
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
      const normalized = decoded.trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
      if (!normalized || normalized.includes("\0")) return null;
      const segments = normalized.split("/");
      if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
      return segments.join("/");
    } catch {
      return null;
    }
  };

  const fetchExtendedUri = async (
    uri: string,
    basedOnVersion: string | null,
  ): Promise<AgentAccessState | null> => {
    const profileMatch = /^everroom:\/\/profile\/(self|writing-style|preferences)$/.exec(uri);
    if (profileMatch) {
      const target = profileMatch[1]!;
      if (target === "self") {
        if (!hasCapability(connection, "read_profile")) return noPermission("read_profile");
        return await buildProfileSnapshot(deps, connection);
      }
      if (!hasCapability(connection, "read_profile") && !hasCapability(connection, "read_rules")) {
        return noPermission("read_profile");
      }
      return await buildProfileSnapshot(
        deps,
        connection,
        [target === "writing-style" ? "writing_style" : "preferences"],
      );
    }

    if (uri === "everroom://memory/core") {
      if (!hasCapability(connection, "read_memory")) return noPermission("read_memory");
      if (!deps.memory?.enabled || !deps.memory.readCore) {
        return state("parse_failed", undefined, "记忆服务未启用或不支持读取核心记忆");
      }
      try {
        const core = await deps.memory.readCore();
        return versionState(
          {
            kind: "memory_core",
            content: core.content ?? "",
            version: `v${core.version}`,
            updatedAt: core.updatedAt,
            uri: "everroom://memory/core",
          },
          basedOnVersion,
        );
      } catch (error) {
        return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
      }
    }

    const scenarioMatch = /^everroom:\/\/memory\/scenarios\/(.+)$/.exec(uri);
    if (scenarioMatch) {
      if (!hasCapability(connection, "read_memory")) return noPermission("read_memory");
      const scenarioPath = decodeSafePath(scenarioMatch[1]!);
      if (!scenarioPath) return state("invalid_input", undefined, "情景记忆路径不合法");
      if (!deps.memory?.enabled || !deps.memory.readScenario) {
        return state("parse_failed", undefined, "记忆服务未启用或不支持读取情景记忆");
      }
      try {
        const scenario = await deps.memory.readScenario(scenarioPath);
        if (!scenario) return state("source_lost", undefined, "情景记忆节点不存在");
        return versionState(
          {
            kind: "memory_scenario",
            path: scenario.path,
            content: scenario.content ?? "",
            version: scenario.version !== undefined ? `v${scenario.version}` : (scenario.updatedAt ?? "unknown"),
            updatedAt: scenario.updatedAt ?? null,
            uri: `everroom://memory/scenarios/${scenarioPath.split("/").map((s) => encodeURIComponent(s)).join("/")}`,
          },
          basedOnVersion,
        );
      } catch (error) {
        return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
      }
    }

    const provenanceMatch = /^everroom:\/\/memory\/atomic\/([A-Za-z0-9._:-]+)\/provenance$/.exec(uri);
    if (provenanceMatch) {
      if (!hasCapability(connection, "read_memory")) return noPermission("read_memory");
      const memoryId = provenanceMatch[1]!;
      if (!deps.memory?.enabled || !deps.memory.atomicProvenanceOrNull) {
        return state("parse_failed", undefined, "记忆服务未启用或不支持记忆溯源");
      }
      try {
        const provenance = await deps.memory.atomicProvenanceOrNull(memoryId);
        if (!provenance) return state("source_lost", undefined, "原子记忆不存在或已删除");
        if (provenance.room.roomId && !roomInScope(connection.scopes, provenance.room.roomId)) {
          return noPermission("read_memory");
        }
        if (!provenance.room.roomId && connection.scopes.roomIds !== "all") {
          return noPermission("read_memory");
        }
        return state("ok", {
          ...provenance,
          provenanceKind: provenance.kind,
          kind: "memory_provenance",
          uri,
        });
      } catch (error) {
        return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
      }
    }

    const wikiMatch = /^everroom:\/\/wiki\/([A-Za-z0-9._:-]+)\/(.+)$/.exec(uri);
    if (wikiMatch) {
      if (!hasCapability(connection, "read_knowledge")) return noPermission("read_knowledge");
      const roomId = wikiMatch[1]!;
      if (!roomInScope(connection.scopes, roomId)) return noPermission("read_knowledge");
      const pagePath = decodeSafePath(wikiMatch[2]!);
      if (!pagePath) return state("invalid_input", undefined, "Wiki 页面路径不合法");
      if (!deps.knowledge) return state("parse_failed", undefined, "知识库服务不可用");
      try {
        const content = await deps.knowledge.readRoomWikiPage(roomId, pagePath);
        if (content === null) return state("source_lost", undefined, "Wiki 页面不存在或该 Room 尚无 Wiki");
        const truncated = content.length > MARKDOWN_CHAR_LIMIT;
        return state("ok", {
          kind: "wiki_page",
          roomId,
          path: pagePath,
          markdown: truncated ? content.slice(0, MARKDOWN_CHAR_LIMIT) : content,
          truncated,
          uri,
        });
      } catch (error) {
        return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
      }
    }

    const entityMatch = /^everroom:\/\/entities\/([A-Za-z0-9._:-]+)$/.exec(uri);
    if (entityMatch) {
      if (!hasCapability(connection, "read_knowledge")) return noPermission("read_knowledge");
      return readEntityDetail(deps, connection, entityMatch[1]!);
    }

    const graphMatch = /^everroom:\/\/graph\/rooms\/([A-Za-z0-9._:-]+)$/.exec(uri);
    if (graphMatch) {
      if (!hasCapability(connection, "read_knowledge")) return noPermission("read_knowledge");
      return await queryRoomGraphData(deps, connection, {
        roomId: graphMatch[1]!,
        includeFacts: true,
        includeWikiGraph: true,
      });
    }

    const cloudMatch = /^everroom:\/\/cloud-drive\/([A-Za-z0-9._:-]+)\/(.+)$/.exec(uri);
    if (cloudMatch) {
      if (!hasCapability(connection, "read_cloud_drive")) return noPermission("read_cloud_drive");
      const roomId = cloudMatch[1]!;
      const relPath = decodeSafePath(cloudMatch[2]!);
      if (!relPath) return state("invalid_input", undefined, "云盘相对路径不合法");
      return await readCloudDriveFile(deps.cloudDrive, connection, roomId, relPath);
    }

    const diaryMatch = /^everroom:\/\/diary\/(\d{4}-\d{2}-\d{2})$/.exec(uri);
    if (diaryMatch) {
      if (!hasCapability(connection, "read_timeline")) return noPermission("read_timeline");
      return fetchDiaryDay(deps.diary, connection, diaryMatch[1]!, basedOnVersion);
    }

    const realityMatch = /^everroom:\/\/reality\/([A-Za-z0-9._:-]+)$/.exec(uri);
    if (realityMatch) {
      if (!hasCapability(connection, "read_timeline")) return noPermission("read_timeline");
      return fetchRealityEvent(deps.reality, realityMatch[1]!, basedOnVersion);
    }

    const screenMatch = /^everroom:\/\/screen-memory\/([A-Za-z0-9._:-]+)$/.exec(uri);
    if (screenMatch) {
      if (!hasCapability(connection, "read_timeline")) return noPermission("read_timeline");
      return await fetchScreenInterval(deps.screenMemory, screenMatch[1]!);
    }

    const faMatch = /^everroom:\/\/fa\/(guide|schema)\/([A-Za-z0-9._:-]+)$/.exec(uri);
    if (faMatch) {
      return fetchFaResource(deps.faData, connection, faMatch[1] as "guide" | "schema", faMatch[2]!);
    }

    return null;
  };

  const fetchTool: AgentAccessTool = {
    name: "everroom_fetch",
    title: "按 URI 精读",
    description:
      "精读 everroom:// URI 指向的原文或结构化节点：会话消息（分页）、文档（markdown+块锚点）、文件、Room 概览、记忆（core/scenarios/atomic/provenance）、用户画像、Wiki 页面、实体与图谱、云盘文件。可传 basedOnVersion 校验副本新鲜度。",
    inputSchema: {
      type: "object",
      properties: {
        uri: { type: "string", pattern: "^everroom://", maxLength: 600 },
        basedOnVersion: { type: "string", maxLength: 128 },
        offset: { type: "integer", minimum: 0, maximum: 100000 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        variant: { type: "string", enum: ["markdown", "content"] },
      },
      required: ["uri"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: [
      "read_conversations",
      "read_documents",
      "read_files",
      "read_metadata",
      "search",
      "read_memory",
      "read_profile",
      "read_knowledge",
      "read_cloud_drive",
      "read_timeline",
      "read_fa_data",
      "write_fa_data",
      "read_rules",
    ],
    execute: async (args) => {
      const uri = String(args.uri ?? "");
      const basedOnVersion = args.basedOnVersion === undefined ? null : String(args.basedOnVersion);
      const extended = await fetchExtendedUri(uri, basedOnVersion);
      if (extended !== null) return extended;

      const match = FETCH_URI_PATTERN.exec(uri);
      if (!match) {
        return state("invalid_input", undefined, "uri 无法解析；合法形如 everroom://conversations/{sessionId}");
      }
      const target = match[1] as FetchTarget;
      const id = match[2]!;
      if (!hasCapability(connection, capabilityByTarget[target])) {
        return noPermission(capabilityByTarget[target]);
      }
      if (target === "conversations") return fetchConversation(id, args, basedOnVersion);
      if (target === "documents") return fetchDocument(id, basedOnVersion);
      if (target === "files") return await fetchFile(id, args);
      if (target === "memory") return fetchMemory(id, basedOnVersion);
      return fetchRoomOverview(id, basedOnVersion);
    },
  };

  const listRoomsTool: AgentAccessTool = {
    name: "everroom_list_rooms",
    title: "列出可访问的 Room",
    description:
      "发现元信息：列出本连接授权范围内的 Room（标题、类型、概览 revision、更新时间与可打开位置）。用于了解可检索的范围。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["read_metadata"],
    execute: async () => {
      const rooms = deps.db
        .select({
          roomId: contextRooms.id,
          title: contextRooms.title,
          kind: contextRooms.kind,
          updatedAt: contextRooms.updatedAt,
        })
        .from(contextRooms)
        .where(isNull(contextRooms.deletedAt))
        .all()
        .filter((room) => roomInScope(connection.scopes, room.roomId));
      const overviews = new Map(
        deps.db
          .select({ roomId: roomOverviews.roomId, revision: roomOverviews.revision })
          .from(roomOverviews)
          .all()
          .map((row) => [row.roomId, row.revision]),
      );
      const items = rooms.slice(0, 200).map((room) => ({
        roomId: room.roomId,
        title: room.title,
        kind: room.kind,
        revision: overviews.get(room.roomId) ?? null,
        updatedAt: room.updatedAt.toISOString(),
        uri: `everroom://rooms/${room.roomId}`,
        deepLink: deepLink("room", room.roomId),
      }));
      return items.length === 0
        ? state("empty", { rooms: [] }, "授权范围内没有 Room")
        : state("ok", { rooms: items, total: rooms.length });
    },
  };

  const searchTool: AgentAccessTool = {
    name: "everroom_search",
    title: "跨类型搜索",
    description:
      "搜索谦恒资本积累：会话消息、文档、文件、Room、原子记忆、Wiki 页面与实体。每个命中带稳定对象 ID、版本、everroom:// URI 与精读入口；会话命中含 conversationId 与 messageId，用 everroom_fetch 继续精读原文。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, maxLength: 500 },
        kinds: {
          type: "array",
          items: { type: "string", enum: ["room", "conversation", "document", "file", "artifact", "memory", "wiki", "entity", "diary", "reality", "screen"] },
          maxItems: 11,
        },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        offset: { type: "integer", minimum: 0, maximum: 10000 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["search"],
    execute: async (args) => {
      const query = String(args.query ?? "").trim();
      const explicitKinds = Array.isArray(args.kinds) && args.kinds.length > 0
        ? (args.kinds as string[])
        : null;
      const kinds = explicitKinds ?? ["room", "conversation", "document", "file", "artifact", "memory", "wiki", "entity", "diary", "reality", "screen"];
      const limit = Math.min(Math.max(Number(args.limit ?? 20), 1), 50);
      const offset = Math.max(Number(args.offset ?? 0), 0);

      if (
        explicitKinds
        && explicitKinds.every((kind) => kind === "wiki" || kind === "entity")
        && !hasCapability(connection, "read_knowledge")
      ) {
        return noPermission("read_knowledge");
      }
      if (
        explicitKinds
        && explicitKinds.every((kind) => kind === "diary" || kind === "reality" || kind === "screen")
        && !hasCapability(connection, "read_timeline")
      ) {
        return noPermission("read_timeline");
      }

      const hits: Array<Record<string, unknown>> = [];
      const typeByKind: Record<string, string> = {
        room: "room",
        conversation: "message",
        document: "document",
        file: "file",
        artifact: "export",
      };
      const ftsKinds = kinds.filter((kind) => typeByKind[kind]);
      if (deps.search && ftsKinds.length > 0) {
        const page = deps.search.search(
          query,
          { types: ftsKinds.map((kind) => typeByKind[kind]!), roomIds: scopeRoomFilter() },
          limit,
          offset,
        );
        // 搜索命中的 uri 必须与 everroom_fetch 的解析方案一致（rooms/documents/files 复数段）。
        const uriSegmentByType: Record<string, string> = {
          room: "rooms",
          document: "documents",
          file: "files",
        };
        hits.push(
          ...page.items.map((item) => {
            const kind = item.itemType === "message"
              ? "conversation"
              : item.itemType === "export"
                ? "artifact"
                : item.itemType;
            const isMessage = item.itemType === "message" && item.sessionId;
            const uri = isMessage
              ? `everroom://conversations/${item.sessionId}`
              : `everroom://${uriSegmentByType[item.itemType] ?? item.itemType}/${item.refId}`;
            return {
              kind,
              objectId: item.refId,
              title: item.title,
              snippet: item.snippet,
              roomIds: item.roomIds,
              version: item.versionLabel,
              updatedAt: item.ingestedAt,
              indexed: item.status === "indexed",
              uri,
              ...(isMessage ? { conversationId: item.sessionId, messageId: item.refId } : {}),
              deepLink: isMessage
                ? deepLink("conversation", item.sessionId!)
                : deepLink(kind, item.refId),
            };
          }),
        );
      }
      if (deps.memory?.enabled && kinds.includes("memory")) {
        try {
          const memoryHits = connection.scopes.roomIds === "all"
            ? (await deps.memory.searchAtomic(query, limit)).items.map((item) => ({
                kind: "memory",
                objectId: item.id,
                title: item.content.slice(0, 60),
                snippet: item.content.slice(0, 200),
                version: null as string | null,
                updatedAt: item.updatedAt ?? null,
                uri: `everroom://memory/${item.id}`,
                deepLink: deepLink("memory", item.id),
              }))
            : (await Promise.all(
                connection.scopes.roomIds.slice(0, 10).map((roomId) =>
                  deps.memory!.searchRoomMemories(roomId, query, 5),
                ),
              )).flat().map((item) => ({
                kind: "memory",
                objectId: item.memoryId,
                title: item.content.slice(0, 60),
                snippet: item.content.slice(0, 200),
                version: null as string | null,
                updatedAt: item.updatedAt ?? null,
                uri: `everroom://memory/${item.memoryId}`,
                deepLink: deepLink("memory", item.memoryId),
              }));
          hits.push(...memoryHits);
        } catch {
          // 记忆服务不可用不阻断 FTS 命中；可用性以 everroom_get_status 为准。
        }
      }
      const lowerQuery = query.toLowerCase();
      if (hasCapability(connection, "read_knowledge") && deps.knowledge && kinds.includes("wiki")) {
        const rooms = deps.db
          .select({ id: contextRooms.id })
          .from(contextRooms)
          .where(isNull(contextRooms.deletedAt))
          .all()
          .filter((room) => roomInScope(connection.scopes, room.id))
          .slice(0, 20);
        const wikiLists = await Promise.all(
          rooms.map(async (room) => {
            try {
              const res = await deps.knowledge!.listRoomWikiPages(room.id);
              return { roomId: room.id, updatedAt: res.updatedAt, items: res.items };
            } catch {
              return { roomId: room.id, updatedAt: null, items: [] };
            }
          }),
        );
        for (const group of wikiLists) {
          for (const page of group.items) {
            const title = page.title ?? page.path;
            if (!title.toLowerCase().includes(lowerQuery) && !page.path.toLowerCase().includes(lowerQuery)) continue;
            const encodedPath = page.path.split("/").filter(Boolean).map((seg) => encodeURIComponent(seg)).join("/");
            hits.push({
              kind: "wiki",
              objectId: page.id,
              title,
              snippet: page.path,
              roomIds: [group.roomId],
              version: group.updatedAt,
              updatedAt: group.updatedAt,
              uri: `everroom://wiki/${group.roomId}/${encodedPath}`,
              deepLink: deepLink("room", group.roomId),
            });
            if (hits.length >= limit * 2) break;
          }
        }
      }
      if (hasCapability(connection, "read_knowledge") && kinds.includes("entity")) {
        const entityRows = deps.db
          .select()
          .from(entities)
          .where(ne(entities.status, "suppressed"))
          .all()
          .filter((entity) => (
            entity.roomId
              ? roomInScope(connection.scopes, entity.roomId)
              : connection.scopes.roomIds === "all"
          ))
          .filter((entity) => {
            if (entity.name.toLowerCase().includes(lowerQuery)) return true;
            if (entity.summary && entity.summary.toLowerCase().includes(lowerQuery)) return true;
            return (entity.aliases ?? []).some((alias) => alias.toLowerCase().includes(lowerQuery));
          })
          .slice(0, limit);
        for (const entity of entityRows) {
          hits.push({
            kind: "entity",
            objectId: entity.id,
            title: entity.name,
            snippet: entity.summary ?? (entity.aliases?.join(", ") || entity.kind),
            roomIds: entity.roomId ? [entity.roomId] : [],
            version: entity.updatedAt.toISOString(),
            updatedAt: entity.updatedAt.toISOString(),
            uri: `everroom://entities/${entity.id}`,
            ...(entity.roomId ? { deepLink: deepLink("room", entity.roomId) } : {}),
          });
        }
      }
      if (hasCapability(connection, "read_timeline") && kinds.some((k) => k === "diary" || k === "reality" || k === "screen")) {
        const timelineHits = await searchTimeline(deps, query, kinds, limit);
        hits.push(...timelineHits);
      }
      return hits.length === 0
        ? state("empty", { hits: [], query }, "没有匹配结果；可换关键词、放宽类型或补问用户")
        : state("ok", { hits, query, limit, offset });
    },
  };

  const readFileTool: AgentAccessTool = {
    name: "everroom_read_file",
    title: "读取源文件",
    description:
      "读取源文件原文（markdown 或 base64 内容），带 sha256 内容指纹与版本。记忆/搜索命中的文件可用此工具继续读原文。",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", minLength: 1, maxLength: 200 },
        variant: { type: "string", enum: ["markdown", "content"] },
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["read_files"],
    execute: async (args) => {
      const fileId = String(args.fileId ?? "");
      const result = await fetchFile(fileId, args);
      if (result.status === "no_permission") return noPermission("read_files");
      return result;
    },
  };

  const getRulesTool: AgentAccessTool = {
    name: "everroom_get_rules",
    title: "获取本次规则",
    description:
      "获取本次任务适用的规则：连接授权范围摘要 + 当前生效的写作风格与整理偏好底料（含版本与开关）。统一技能/偏好/模板库上线后返回完整规则集。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["read_rules"],
    execute: async () => {
      const writing = deps.db.select().from(writingStyleSettings).get();
      const organizing = deps.db.select().from(knowledgePreferenceSettings).get();
      const preference = deps.db.select().from(knowledgePreferences).get();
      return state("ok", {
        scope: {
          roomIds: connection.scopes.roomIds,
          capabilities: connection.scopes.capabilities,
          writebackRoomId: connection.scopes.writebackRoomId,
        },
        rules: [
          writing
            ? {
                type: "writing_style",
                enabled: writing.generationEnabled || writing.completionEnabled,
                version: `v${writing.configVersion}`,
                updatedAt: writing.updatedAt.toISOString(),
              }
            : { type: "writing_style", enabled: false, version: null, updatedAt: null },
          organizing
            ? {
                type: "organizing_preference",
                learningEnabled: organizing.learningEnabled,
                injectionEnabled: organizing.injectionEnabled,
                version: `v${organizing.configVersion}`,
                updatedAt: organizing.updatedAt.toISOString(),
              }
            : { type: "organizing_preference", enabled: false, version: null, updatedAt: null },
          preference
            ? {
                type: "user_preference",
                content: preference.userPreference.slice(0, 400),
                userEdited: preference.userEdited,
                updatedAt: preference.updatedAt.toISOString(),
              }
            : { type: "user_preference", content: "", userEdited: false, updatedAt: null },
        ],
        note: "统一技能/偏好/模板库（PRD 6.7）上线后，本工具将返回完整规则集（触发场景、优先级、参考资源）",
      });
    },
  };

  const getStatusTool: AgentAccessTool = {
    name: "everroom_get_status",
    title: "连接与能力自述",
    description:
      "返回连接信息、各服务可用性（搜索索引、记忆服务）与授权范围。遇到失败先调用本工具判断是能力未开还是服务暂不可用，避免盲目重试。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: "always",
    execute: async () => {
      const scopedRooms = deps.db
        .select({ id: contextRooms.id })
        .from(contextRooms)
        .where(isNull(contextRooms.deletedAt))
        .all()
        .filter((room) => roomInScope(connection.scopes, room.id));
      return state("ok", {
        connection: {
          name: connection.name,
          tool: connection.tool,
          capabilities: connection.scopes.capabilities,
          roomIds: connection.scopes.roomIds,
          writebackRoomId: connection.scopes.writebackRoomId,
        },
        services: {
          search: deps.search
            ? { available: true, status: deps.search.status?.() ?? null }
            : { available: false },
          memory: deps.memory
            ? { available: true, enabled: deps.memory.enabled }
            : { available: false },
          knowledge: deps.knowledge ? { available: true } : { available: false },
          writingStyle: deps.writingStyle ? { available: true } : { available: false },
          cloudDrive: deps.cloudDrive ? { available: true } : { available: false },
          diary: deps.diary ? { available: true } : { available: false },
          reality: deps.reality ? { available: true } : { available: false },
          screenMemory: deps.screenMemory ? { available: true } : { available: false },
          faData: deps.faData ? { available: true } : { available: false },
          documents: deps.documents ? { available: true } : { available: false },
          files: deps.files ? { available: true } : { available: false },
        },
        enabledGuideTopics: enabledGuideTopics(connection.scopes.capabilities),
        scopedRoomCount: scopedRooms.length,
      });
    },
  };

  return [listRoomsTool, searchTool, fetchTool, readFileTool, getRulesTool, getStatusTool];
}
