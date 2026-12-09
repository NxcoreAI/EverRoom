import { createHash } from "node:crypto";
import { and, desc, eq, inArray, ne, or } from "drizzle-orm";
import {
  contextRooms,
  entities,
  fileEntries,
  knowledgePreferenceSettings,
  knowledgePreferences,
  roomEntityFacts,
  roomMemoryAttributions,
  roomRelations,
} from "../../infrastructure/database/schema.js";
import { notFromArtifactFile } from "../files/file-kind.js";
import { CONTEXT_GUIDE_TOPICS, type ContextGuideTopic, getGuideForConnection } from "./context-guides.js";
import { listCloudDir, listCloudImages } from "./tools-cloud-drive.js";
import { listDiaryDays, listRealityEvents, listScreenIntervals } from "./tools-extensions.js";
import type { AgentAccessTool, AgentAccessToolDeps } from "./tools-read.js";
import type {
  AgentAccessCapability,
  AgentAccessState,
  AgentAccessStateStatus,
  ResolvedAgentConnection,
} from "./types.js";
import { roomInScope } from "./types.js";

export type ProfileAspect = "core" | "persona" | "instructions" | "writing_style" | "preferences";
const ALL_PROFILE_ASPECTS: readonly ProfileAspect[] = [
  "core",
  "persona",
  "instructions",
  "writing_style",
  "preferences",
];

function state<T>(status: AgentAccessStateStatus, data?: T, message?: string): AgentAccessState<T> {
  const result: AgentAccessState<T> = { status };
  if (data !== undefined) result.data = data;
  if (message !== undefined) result.message = message;
  return result;
}

function hasCapability(connection: ResolvedAgentConnection, capability: AgentAccessCapability): boolean {
  return connection.scopes.capabilities.includes(capability);
}

function noPermission(capability: AgentAccessCapability): AgentAccessState {
  return {
    status: "no_permission",
    requiredCapability: capability,
    message: `本次连接未授予 ${capability} 能力；请在连接页调整范围，或向用户补问`,
  };
}

function encodePathSegments(value: string): string {
  return value
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** 聚合用户画像：Core Memory + persona/instruction 记忆 + 写作风格 + 整理偏好。 */
export async function buildProfileSnapshot(
  deps: AgentAccessToolDeps,
  connection: ResolvedAgentConnection,
  requestedAspects?: readonly ProfileAspect[],
): Promise<AgentAccessState> {
  const aspects = requestedAspects && requestedAspects.length > 0
    ? [...new Set(requestedAspects)]
    : [...ALL_PROFILE_ASPECTS];
  const degraded: string[] = [];
  const profile: Record<string, unknown> = {};

  if (aspects.includes("core")) {
    if (!deps.memory?.enabled || !deps.memory.readCore) {
      degraded.push("memory_core");
      profile.core = null;
    } else {
      try {
        profile.core = await deps.memory.readCore();
      } catch {
        degraded.push("memory_core");
        profile.core = null;
      }
    }
  }

  const wantsPersona = aspects.includes("persona");
  const wantsInstructions = aspects.includes("instructions");
  if (wantsPersona || wantsInstructions) {
    if (!deps.memory?.enabled || !deps.memory.listAtomic) {
      // 降级：若只能从本地快照读取绑定记忆，按授权 Room 回退。
      if (wantsPersona) profile.persona = [];
      if (wantsInstructions) profile.instructions = [];
      degraded.push("memory_atomic");
    } else {
      const fetchByType = async (type: "persona" | "instruction") => {
        try {
          const res = await deps.memory!.listAtomic!({ type, limit: 50, offset: 0 });
          return res.items
            .filter((item) => !item.roomId || roomInScope(connection.scopes, item.roomId))
            .map((item) => ({
              id: item.id,
              content: item.content,
              background: item.background,
              roomId: item.roomId,
              roomTitle: item.roomTitle,
              updatedAt: item.updatedAt,
              uri: `everroom://memory/atomic/${item.id}/provenance`,
            }));
        } catch {
          degraded.push(`memory_${type}`);
          return [];
        }
      };
      if (wantsPersona) profile.persona = await fetchByType("persona");
      if (wantsInstructions) profile.instructions = await fetchByType("instruction");
    }
  }

  if (aspects.includes("writing_style")) {
    if (!deps.writingStyle) {
      degraded.push("writing_style");
      profile.writingStyle = null;
    } else {
      const text = deps.writingStyle.getProfileText();
      const settings = deps.writingStyle.getSettings();
      const insights = deps.writingStyle.confirmedInsightLines();
      profile.writingStyle = {
        content: text.content,
        userEdited: text.userEdited,
        systemUpdateAvailable: text.systemUpdateAvailable,
        updatedAt: text.updatedAt,
        confirmedInsights: insights,
        settings,
      };
    }
  }

  if (aspects.includes("preferences")) {
    const pref = deps.db.select().from(knowledgePreferences).get();
    const prefSettings = deps.db.select().from(knowledgePreferenceSettings).get();
    profile.preferences = {
      userPreference: pref?.userPreference ?? "",
      userEdited: pref?.userEdited ?? false,
      insight: pref?.insight ?? null,
      updatedAt: pref?.updatedAt ? pref.updatedAt.toISOString() : null,
      settings: prefSettings
        ? {
            learningEnabled: prefSettings.learningEnabled,
            injectionEnabled: prefSettings.injectionEnabled,
            configVersion: prefSettings.configVersion,
            updatedAt: prefSettings.updatedAt.toISOString(),
          }
        : null,
    };
  }

  const version = createHash("sha256").update(JSON.stringify(profile)).digest("hex").slice(0, 16);
  return state("ok", {
    kind: "profile",
    aspects,
    profile,
    degraded,
    version,
    uri: "everroom://profile/self",
  });
}

/** Room 关系图谱、可信事实（剔除产物回流）与 Wiki 内链图谱。 */
export async function queryRoomGraphData(
  deps: AgentAccessToolDeps,
  connection: ResolvedAgentConnection,
  options: { roomId: string; includeFacts?: boolean | undefined; includeWikiGraph?: boolean | undefined; limit?: number | undefined },
): Promise<AgentAccessState> {
  const { roomId } = options;
  if (!roomInScope(connection.scopes, roomId)) {
    return noPermission("read_knowledge");
  }
  const room = deps.db
    .select({ id: contextRooms.id, title: contextRooms.title, kind: contextRooms.kind, deletedAt: contextRooms.deletedAt })
    .from(contextRooms)
    .where(eq(contextRooms.id, roomId))
    .get();
  if (!room || room.deletedAt) {
    return state("source_lost", undefined, "Room 不存在或已删除");
  }

  const limit = Math.min(Math.max(Number(options.limit ?? 50), 1), 200);
  const rawRelations = deps.db
    .select()
    .from(roomRelations)
    .where(and(
      eq(roomRelations.hidden, false),
      or(eq(roomRelations.roomAId, roomId), eq(roomRelations.roomBId, roomId)),
    ))
    .orderBy(desc(roomRelations.pinned), desc(roomRelations.autoScore))
    .all();

  const peerIds = rawRelations
    .map((rel) => (rel.roomAId === roomId ? rel.roomBId : rel.roomAId))
    .filter((peerId) => roomInScope(connection.scopes, peerId));

  const peerRoomsMap = new Map<string, { id: string; title: string; kind: string | null }>();
  if (peerIds.length > 0) {
    const rows = deps.db
      .select({ id: contextRooms.id, title: contextRooms.title, kind: contextRooms.kind, deletedAt: contextRooms.deletedAt })
      .from(contextRooms)
      .where(inArray(contextRooms.id, [...new Set(peerIds)]))
      .all();
    for (const row of rows) {
      if (!row.deletedAt) peerRoomsMap.set(row.id, { id: row.id, title: row.title, kind: row.kind });
    }
  }

  const relations = rawRelations
    .filter((rel) => {
      const peerId = rel.roomAId === roomId ? rel.roomBId : rel.roomAId;
      return roomInScope(connection.scopes, peerId) && peerRoomsMap.has(peerId);
    })
    .slice(0, limit)
    .map((rel) => {
      const peerId = rel.roomAId === roomId ? rel.roomBId : rel.roomAId;
      const peer = peerRoomsMap.get(peerId)!;
      return {
        relationId: rel.id,
        peerRoomId: peerId,
        peerTitle: peer.title,
        peerKind: peer.kind,
        type: rel.manualType ?? rel.autoType ?? "related",
        strength: rel.strength,
        score: rel.autoScore,
        pinned: rel.pinned,
        label: rel.manualLabel,
        note: rel.manualNote,
        sharedSourceCount: rel.sharedSourceCount,
        sharedEntityCount: rel.sharedEntityCount,
        uri: `everroom://rooms/${peerId}`,
      };
    });

  const includeFacts = options.includeFacts !== false;
  const facts = includeFacts
    ? deps.db
        .select({
          factId: roomEntityFacts.factId,
          content: roomEntityFacts.content,
          type: roomEntityFacts.type,
          grade: roomEntityFacts.grade,
          numeric: roomEntityFacts.numeric,
          entityIds: roomEntityFacts.entityIds,
          sourceKind: roomEntityFacts.sourceKind,
          sourceId: roomEntityFacts.sourceId,
          sourceVersion: roomEntityFacts.sourceVersion,
          updatedAt: roomEntityFacts.updatedAt,
        })
        .from(roomEntityFacts)
        .leftJoin(
          fileEntries,
          and(eq(fileEntries.id, roomEntityFacts.sourceId), eq(roomEntityFacts.sourceKind, "file")),
        )
        .where(and(eq(roomEntityFacts.roomId, roomId), notFromArtifactFile(roomEntityFacts)))
        .orderBy(desc(roomEntityFacts.updatedAt))
        .limit(limit)
        .all()
        .map((row) => ({
          factId: row.factId,
          content: row.content,
          type: row.type,
          grade: row.grade,
          numeric: row.numeric ?? null,
          entityIds: row.entityIds ?? [],
          sourceKind: row.sourceKind,
          sourceId: row.sourceId,
          sourceVersion: row.sourceVersion,
          updatedAt: row.updatedAt.toISOString(),
        }))
    : undefined;

  let wikiGraph: { nodes: Array<{ id: string; title: string; path: string; inLinks: number }>; edges: Array<{ source: string; target: string }> } | null = null;
  if (options.includeWikiGraph === true && deps.knowledge) {
    try {
      wikiGraph = await deps.knowledge.wikiGraph(roomId);
    } catch {
      wikiGraph = null;
    }
  }

  return state("ok", {
    kind: "room_graph",
    room: { roomId: room.id, title: room.title, kind: room.kind },
    relations,
    ...(facts !== undefined ? { facts } : {}),
    ...(wikiGraph !== null ? { wikiGraph } : {}),
    uri: `everroom://graph/rooms/${roomId}`,
  });
}

/** 实体详情（校验 Room 范围并剔除产物来源的事实）。 */
export function readEntityDetail(
  deps: AgentAccessToolDeps,
  connection: ResolvedAgentConnection,
  entityId: string,
): AgentAccessState {
  const entity = deps.db
    .select()
    .from(entities)
    .where(and(eq(entities.id, entityId), ne(entities.status, "suppressed")))
    .get();
  if (!entity) {
    return state("source_lost", undefined, "实体不存在或已压制");
  }
  if (entity.roomId && !roomInScope(connection.scopes, entity.roomId)) {
    return noPermission("read_knowledge");
  }
  if (!entity.roomId && connection.scopes.roomIds !== "all") {
    return noPermission("read_knowledge");
  }
  const facts = entity.roomId
    ? deps.db
        .select({
          factId: roomEntityFacts.factId,
          content: roomEntityFacts.content,
          type: roomEntityFacts.type,
          grade: roomEntityFacts.grade,
          numeric: roomEntityFacts.numeric,
          sourceKind: roomEntityFacts.sourceKind,
          sourceId: roomEntityFacts.sourceId,
          updatedAt: roomEntityFacts.updatedAt,
        })
        .from(roomEntityFacts)
        .leftJoin(
          fileEntries,
          and(eq(fileEntries.id, roomEntityFacts.sourceId), eq(roomEntityFacts.sourceKind, "file")),
        )
        .where(and(eq(roomEntityFacts.roomId, entity.roomId), notFromArtifactFile(roomEntityFacts)))
        .orderBy(desc(roomEntityFacts.updatedAt))
        .limit(50)
        .all()
        .map((row) => ({
          factId: row.factId,
          content: row.content,
          type: row.type,
          grade: row.grade,
          numeric: row.numeric ?? null,
          sourceKind: row.sourceKind,
          sourceId: row.sourceId,
          updatedAt: row.updatedAt.toISOString(),
        }))
    : [];

  return state("ok", {
    kind: "entity",
    entityId: entity.id,
    name: entity.name,
    aliases: entity.aliases ?? [],
    entityKind: entity.kind,
    status: entity.status,
    summary: entity.summary ?? null,
    roomId: entity.roomId ?? null,
    evidenceScore: entity.evidenceScore,
    sourceCount: entity.sourceCount,
    version: entity.updatedAt.toISOString(),
    facts,
    uri: `everroom://entities/${entity.id}`,
    ...(entity.roomId ? { roomUri: `everroom://rooms/${entity.roomId}` } : {}),
  });
}

/** Context 聚合层新增工具：guide、list、get_profile、query_graph。 */
export function createContextTools(
  deps: AgentAccessToolDeps,
  connection: ResolvedAgentConnection,
): AgentAccessTool[] {
  const guideTool: AgentAccessTool = {
    name: "everroom_guide",
    title: "读取 Context 层操作指南",
    description:
      "按主题读取 EverRoom 各 Context 层（总览路由、画像与记忆、知识库与图谱、云盘、受控回写）的使用指南与 URI 速查。适用于首次使用或不确认哪一层工具适用时按需加载。",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: [...CONTEXT_GUIDE_TOPICS],
          description: "指南主题；省略时返回总览（overview）与已启用的全部主题目录",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: "always",
    execute: async (args) => {
      const rawTopic = typeof args.topic === "string" ? args.topic : undefined;
      if (rawTopic && !(CONTEXT_GUIDE_TOPICS as readonly string[]).includes(rawTopic)) {
        return state("invalid_input", undefined, `未知主题：${rawTopic}`);
      }
      return getGuideForConnection(connection, rawTopic as ContextGuideTopic | undefined);
    },
  };

  const listTool: AgentAccessTool = {
    name: "everroom_list",
    title: "统一列举 Context 资源",
    description:
      "按 kind 列举 EverRoom 各层目录：rooms、scenarios、atomic_memories、wiki_pages、cloud_dir、cloud_images、diary_days、reality_events、screen_intervals。",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: [
            "rooms",
            "scenarios",
            "atomic_memories",
            "wiki_pages",
            "cloud_dir",
            "cloud_images",
            "diary_days",
            "reality_events",
            "screen_intervals",
          ],
        },
        roomId: { type: "string", minLength: 1, maxLength: 128 },
        path: { type: "string", maxLength: 500 },
        pathPrefix: { type: "string", maxLength: 500 },
        memoryType: { type: "string", enum: ["episodic", "persona", "instruction"] },
        start: { type: "string", maxLength: 40 },
        end: { type: "string", maxLength: 40 },
        bundleId: { type: "string", maxLength: 200 },
        maxDepth: { type: "integer", minimum: 1, maximum: 5 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        offset: { type: "integer", minimum: 0, maximum: 10000 },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["read_metadata", "read_memory", "read_knowledge", "read_cloud_drive", "read_timeline"],
    execute: async (args) => {
      const kind = String(args.kind ?? "");
      const roomId = typeof args.roomId === "string" && args.roomId.trim() ? args.roomId.trim() : undefined;
      const limit = Math.min(Math.max(Number(args.limit ?? 50), 1), 200);
      const offset = Math.max(Number(args.offset ?? 0), 0);

      if (kind === "rooms") {
        if (!hasCapability(connection, "read_metadata")) return noPermission("read_metadata");
        const rooms = deps.db
          .select({ id: contextRooms.id, title: contextRooms.title, kind: contextRooms.kind, updatedAt: contextRooms.updatedAt, deletedAt: contextRooms.deletedAt })
          .from(contextRooms)
          .all()
          .filter((room) => !room.deletedAt && roomInScope(connection.scopes, room.id));
        const page = rooms.slice(offset, offset + limit).map((room) => ({
          roomId: room.id,
          title: room.title,
          kind: room.kind,
          updatedAt: room.updatedAt.toISOString(),
          uri: `everroom://rooms/${room.id}`,
        }));
        return page.length === 0
          ? state("empty", { kind, items: [], total: rooms.length }, "授权范围内没有 Room")
          : state("ok", { kind, items: page, total: rooms.length, limit, offset });
      }

      if (kind === "scenarios") {
        if (!hasCapability(connection, "read_memory")) return noPermission("read_memory");
        if (!deps.memory?.enabled || !deps.memory.listScenarios) {
          return state("parse_failed", undefined, "记忆服务未启用或不支持场景目录列举");
        }
        const pathPrefix = typeof args.pathPrefix === "string" ? args.pathPrefix : undefined;
        try {
          const res = await deps.memory.listScenarios(pathPrefix);
          const page = res.entries.slice(offset, offset + limit).map((entry) => ({
            path: entry.path,
            summary: entry.summary,
            isDirectory: entry.isDirectory,
            updatedAt: entry.updatedAt,
            ...(entry.isDirectory ? {} : { uri: `everroom://memory/scenarios/${encodePathSegments(entry.path)}` }),
          }));
          return page.length === 0
            ? state("empty", { kind, items: [], total: res.total }, "没有匹配的情景记忆目录")
            : state("ok", { kind, items: page, total: res.total, limit, offset });
        } catch (error) {
          return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
        }
      }

      if (kind === "atomic_memories") {
        if (!hasCapability(connection, "read_memory")) return noPermission("read_memory");
        const memoryType = typeof args.memoryType === "string" ? args.memoryType : undefined;
        if (roomId) {
          if (!roomInScope(connection.scopes, roomId)) return noPermission("read_memory");
          const rows = deps.db
            .select()
            .from(roomMemoryAttributions)
            .where(eq(roomMemoryAttributions.roomId, roomId))
            .orderBy(desc(roomMemoryAttributions.updatedAt))
            .all()
            .filter((row) => (!memoryType || row.memoryType === memoryType));
          const page = rows.slice(offset, offset + limit).map((row) => ({
            memoryId: row.memoryId,
            type: row.memoryType ?? "episodic",
            content: row.content ?? "",
            roomId: row.roomId,
            updatedAt: row.memoryUpdatedAt ?? row.updatedAt.toISOString(),
            uri: `everroom://memory/atomic/${row.memoryId}/provenance`,
          }));
          return page.length === 0
            ? state("empty", { kind, roomId, items: [], total: rows.length }, "该 Room 下暂无归属记忆")
            : state("ok", { kind, roomId, items: page, total: rows.length, limit, offset });
        }
        if (connection.scopes.roomIds === "all" && deps.memory?.enabled && deps.memory.listAtomic) {
          try {
            const res = await deps.memory.listAtomic({ type: memoryType, limit, offset });
            const items = res.items.map((item) => ({
              memoryId: item.id,
              type: item.type,
              content: item.content,
              background: item.background,
              roomId: item.roomId,
              roomTitle: item.roomTitle,
              updatedAt: item.updatedAt,
              uri: `everroom://memory/atomic/${item.id}/provenance`,
            }));
            return items.length === 0
              ? state("empty", { kind, items: [], total: res.total }, "暂无原子记忆")
              : state("ok", { kind, items, total: res.total, limit, offset });
          } catch (error) {
            return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
          }
        }
        // 受限 Room 范围（或 MemoryCore 未开）：读本地授权 Room 归属快照。
        const scopedIds = connection.scopes.roomIds === "all" ? null : connection.scopes.roomIds;
        if (scopedIds && scopedIds.length === 0) {
          return state("empty", { kind, items: [], total: 0 }, "授权范围内没有 Room");
        }
        const rows = (scopedIds
          ? deps.db.select().from(roomMemoryAttributions).where(inArray(roomMemoryAttributions.roomId, scopedIds)).orderBy(desc(roomMemoryAttributions.updatedAt)).all()
          : deps.db.select().from(roomMemoryAttributions).orderBy(desc(roomMemoryAttributions.updatedAt)).all()
        ).filter((row) => !memoryType || row.memoryType === memoryType);
        const page = rows.slice(offset, offset + limit).map((row) => ({
          memoryId: row.memoryId,
          type: row.memoryType ?? "episodic",
          content: row.content ?? "",
          roomId: row.roomId,
          updatedAt: row.memoryUpdatedAt ?? row.updatedAt.toISOString(),
          uri: `everroom://memory/atomic/${row.memoryId}/provenance`,
        }));
        return page.length === 0
          ? state("empty", { kind, items: [], total: rows.length }, "授权范围内暂无归属记忆")
          : state("ok", { kind, items: page, total: rows.length, limit, offset });
      }

      if (kind === "wiki_pages") {
        if (!hasCapability(connection, "read_knowledge")) return noPermission("read_knowledge");
        if (!roomId) return state("invalid_input", undefined, "列 Wiki 页面（wiki_pages）必须提供 roomId");
        if (!roomInScope(connection.scopes, roomId)) return noPermission("read_knowledge");
        if (!deps.knowledge) return state("parse_failed", undefined, "知识库服务不可用");
        try {
          const res = await deps.knowledge.listRoomWikiPages(roomId);
          if (res.status === "none" || res.items.length === 0) {
            return state("empty", { kind, roomId, wikiStatus: res.status, items: [] }, "该 Room 尚无 Wiki 页面");
          }
          const page = res.items.slice(offset, offset + limit).map((item) => ({
            id: item.id,
            title: item.title ?? item.path,
            path: item.path,
            uri: `everroom://wiki/${roomId}/${encodePathSegments(item.path)}`,
          }));
          return state("ok", {
            kind,
            roomId,
            wikiStatus: res.status,
            summary: res.summary,
            updatedAt: res.updatedAt,
            items: page,
            total: res.items.length,
            limit,
            offset,
          });
        } catch (error) {
          return state("parse_failed", undefined, error instanceof Error ? error.message : String(error));
        }
      }

      if (kind === "cloud_dir") {
        if (!hasCapability(connection, "read_cloud_drive")) return noPermission("read_cloud_drive");
        return await listCloudDir(deps.cloudDrive, connection, {
          roomId,
          path: typeof args.path === "string" ? args.path : undefined,
        });
      }

      if (kind === "cloud_images") {
        if (!hasCapability(connection, "read_cloud_drive")) return noPermission("read_cloud_drive");
        return await listCloudImages(deps.cloudDrive, connection, {
          roomId,
          maxDepth: typeof args.maxDepth === "number" ? args.maxDepth : undefined,
        });
      }

      if (kind === "diary_days") {
        if (!hasCapability(connection, "read_timeline")) return noPermission("read_timeline");
        return listDiaryDays(deps.diary, {
          limit,
          offset,
          start: typeof args.start === "string" ? args.start : undefined,
          end: typeof args.end === "string" ? args.end : undefined,
        });
      }

      if (kind === "reality_events") {
        if (!hasCapability(connection, "read_timeline")) return noPermission("read_timeline");
        return listRealityEvents(deps.reality, { limit, offset });
      }

      if (kind === "screen_intervals") {
        if (!hasCapability(connection, "read_timeline")) return noPermission("read_timeline");
        return await listScreenIntervals(deps.screenMemory, {
          start: args.start,
          end: args.end,
          bundleId: typeof args.bundleId === "string" ? args.bundleId : undefined,
          limit,
          offset,
        });
      }

      return state("invalid_input", undefined, `不支持的列举类型：${kind}`);
    },
  };

  const getProfileTool: AgentAccessTool = {
    name: "everroom_get_profile",
    title: "读取用户画像",
    description:
      "聚合读取用户画像：长期 Core Memory、persona/instruction 原子记忆、写作风格正文与已确认洞察、整理偏好。写作或对齐个人习惯前优先调用。",
    inputSchema: {
      type: "object",
      properties: {
        aspects: {
          type: "array",
          items: { type: "string", enum: [...ALL_PROFILE_ASPECTS] },
          maxItems: 5,
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["read_profile"],
    execute: async (args) => {
      const aspects = Array.isArray(args.aspects)
        ? (args.aspects.filter((value): value is ProfileAspect =>
            typeof value === "string" && (ALL_PROFILE_ASPECTS as readonly string[]).includes(value),
          ))
        : undefined;
      return await buildProfileSnapshot(deps, connection, aspects);
    },
  };

  const queryGraphTool: AgentAccessTool = {
    name: "everroom_query_graph",
    title: "查询 Room 关系图谱与事实",
    description:
      "查询指定 Room 的关联关系图（自动剔除未授权的对端 Room）、经护栏过滤的可信事实（room_entity_facts，已剔除生成产物）及可选 Wiki 内链图谱。",
    inputSchema: {
      type: "object",
      properties: {
        roomId: { type: "string", minLength: 1, maxLength: 128 },
        includeFacts: { type: "boolean" },
        includeWikiGraph: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["roomId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["read_knowledge"],
    execute: async (args) => {
      const roomId = String(args.roomId ?? "").trim();
      if (!roomId) return state("invalid_input", undefined, "roomId 不能为空");
      return await queryRoomGraphData(deps, connection, {
        roomId,
        includeFacts: typeof args.includeFacts === "boolean" ? args.includeFacts : true,
        includeWikiGraph: args.includeWikiGraph === true,
        limit: typeof args.limit === "number" ? args.limit : undefined,
      });
    },
  };

  return [guideTool, listTool, getProfileTool, queryGraphTool];
}
