import type { FaMcpResult } from "../fa-data-mcp/result.js";
import type { AgentAccessTool } from "./tools-read.js";
import type {
  AgentAccessCapability,
  AgentAccessState,
  AgentAccessStateStatus,
  ResolvedAgentConnection,
} from "./types.js";
import { roomInScope } from "./types.js";

const TRANSCRIPT_CHAR_LIMIT = 80_000;

export interface AgentAccessDiaryDeps {
  listDays(
    limit?: number,
    offset?: number,
    start?: string,
    end?: string,
  ): Array<{
    date: string;
    status: string;
    currentVersionId: string | null;
    eventCount: number;
    updatedAt: Date;
  }>;
  getDay(date: string): {
    day: { date: string; status: string; eventCount: number; updatedAt: Date } | null;
    currentVersion: {
      id: string;
      version: number;
      content: {
        headline: string;
        summary: string;
        reflection: string;
        range: { start: string; end: string };
        events: Array<{
          time: string;
          endTime?: string;
          title: string;
          summary: string;
          sourceRefs: string[];
          tags?: string[];
        }>;
        closing: string;
      };
      createdAt: Date;
    } | null;
    sources: Array<{
      sourceId: string;
      sourceKind: string;
      occurredAt: Date;
      evidenceSummary: string;
      documentId: string | null;
      roomId: string | null;
      realityEventId: string | null;
    }>;
  };
}

export interface AgentAccessRealityDeps {
  listEvents(filters: { status?: string; search?: string }): Array<{
    id: string;
    title: string;
    status: string;
    processingState: string;
    currentTopic: string | null;
    transcript: string;
    durationMs: number | null;
    important: boolean;
    version: number;
    startedAt: string;
    endedAt: string | null;
    updatedAt: string;
  }>;
  getEvent(id: string): {
    id: string;
    title: string;
    status: string;
    processingState: string;
    currentTopic: string | null;
    transcript: string;
    transcriptSegments: unknown;
    insights: unknown;
    markers: unknown;
    durationMs: number | null;
    important: boolean;
    version: number;
    startedAt: string;
    endedAt: string | null;
    updatedAt: string;
  } | null;
}

export interface AgentAccessScreenMemoryDeps {
  listIntervals(query: {
    from?: Date | undefined;
    to?: Date | undefined;
    bundleId?: string | undefined;
    limit: number;
    offset: number;
  }): Promise<{
    total: number;
    items: Array<{
      id: string;
      bundleId: string;
      appName: string;
      windowTitle: string | null;
      title: string;
      startedAt: string;
      endedAt: string;
      summaryStatus: string;
      summary: string | null;
      summaryKeyPoints: string[];
      textLines: string[];
      textBlocks: string[];
    }>;
  }>;
  getInterval(id: string): Promise<{
    id: string;
    bundleId: string;
    appName: string;
    windowTitle: string | null;
    title: string;
    startedAt: string;
    endedAt: string;
    summaryStatus: string;
    summary: string | null;
    summaryKeyPoints: string[];
    textLines: string[];
    textBlocks: string[];
    keyframeCount: number;
  } | null>;
  searchIntervals(query: {
    q: string;
    bundleId?: string | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
    limit: number;
  }): Promise<{
    items: Array<{
      id: string;
      bundleId: string;
      appName: string;
      windowTitle: string | null;
      title: string;
      startedAt: string;
      endedAt: string;
      summary: string | null;
      textLines: string[];
    }>;
  }>;
}

export interface AgentAccessFaDataDeps {
  instructions(): string;
  listTools(): Array<{
    name: string;
    title: string;
    description: string;
    generalOnly: boolean;
    inputSchema: Record<string, unknown>;
    annotations: {
      readonly readOnlyHint: boolean;
      readonly destructiveHint: boolean;
      readonly idempotentHint: boolean;
      readonly openWorldHint: boolean;
    };
  }>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    caller: {
      readonly kind: "run" | "http";
      readonly sessionId: string;
      readonly roomId?: string | null;
      readonly pageLabel?: string;
    },
  ): Promise<FaMcpResult>;
  listResources(): Array<{ uri: string; name: string }>;
  readResource(uri: string): { readonly uri: string; readonly name: string; readonly text: string } | null;
}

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

function parseOptionalDate(raw: unknown): { ok: true; date: Date | undefined } | { ok: false } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: true, date: undefined };
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) return { ok: false };
  return { ok: true, date: parsed };
}

// ---------------------------------------------------------------- Timeline / Reality

export function listDiaryDays(
  diary: AgentAccessDiaryDeps | null | undefined,
  args: { limit: number; offset: number; start?: string | undefined; end?: string | undefined },
): AgentAccessState {
  if (!diary) return state("parse_failed", undefined, "日记服务不可用");
  const rows = diary.listDays(args.limit, args.offset, args.start, args.end);
  if (rows.length === 0) {
    return state("empty", { kind: "diary_days", items: [] }, "指定范围内暂无日记记录");
  }
  return state("ok", {
    kind: "diary_days",
    items: rows.map((row) => ({
      date: row.date,
      status: row.status,
      eventCount: row.eventCount,
      updatedAt: row.updatedAt.toISOString(),
      uri: `everroom://diary/${row.date}`,
    })),
    limit: args.limit,
    offset: args.offset,
  });
}

export function fetchDiaryDay(
  diary: AgentAccessDiaryDeps | null | undefined,
  connection: ResolvedAgentConnection,
  date: string,
  basedOnVersion: string | null,
): AgentAccessState {
  if (!diary) return state("parse_failed", undefined, "日记服务不可用");
  const res = diary.getDay(date);
  if (!res.day) return state("source_lost", undefined, `日期 ${date} 暂无日记`);
  const sources = res.sources
    .filter((source) => !source.roomId || roomInScope(connection.scopes, source.roomId))
    .map((source) => ({
      sourceId: source.sourceId,
      sourceKind: source.sourceKind,
      occurredAt: source.occurredAt.toISOString(),
      evidenceSummary: source.evidenceSummary,
      documentId: source.documentId,
      roomId: source.roomId,
      realityEventId: source.realityEventId,
      ...(source.realityEventId ? { realityUri: `everroom://reality/${source.realityEventId}` } : {}),
      ...(source.documentId ? { documentUri: `everroom://documents/${source.documentId}` } : {}),
    }));
  const version = `v${res.currentVersion?.version ?? 0}`;
  return versionState(
    {
      kind: "diary",
      date: res.day.date,
      status: res.day.status,
      eventCount: res.day.eventCount,
      version,
      updatedAt: res.day.updatedAt.toISOString(),
      content: res.currentVersion?.content ?? null,
      sources,
      uri: `everroom://diary/${res.day.date}`,
      deepLink: `everroom://open/diary/${res.day.date}`,
    },
    basedOnVersion,
  );
}

export function listRealityEvents(
  reality: AgentAccessRealityDeps | null | undefined,
  args: { limit: number; offset: number },
): AgentAccessState {
  if (!reality) return state("parse_failed", undefined, "现实感知服务不可用");
  const events = reality.listEvents({});
  const page = events.slice(args.offset, args.offset + args.limit).map((event) => ({
    eventId: event.id,
    title: event.title,
    status: event.status,
    processingState: event.processingState,
    currentTopic: event.currentTopic,
    durationMs: event.durationMs,
    important: event.important,
    startedAt: event.startedAt,
    endedAt: event.endedAt,
    version: `v${event.version}`,
    uri: `everroom://reality/${event.id}`,
  }));
  return page.length === 0
    ? state("empty", { kind: "reality_events", items: [], total: events.length }, "暂无现实感知事件")
    : state("ok", { kind: "reality_events", items: page, total: events.length, limit: args.limit, offset: args.offset });
}

export function fetchRealityEvent(
  reality: AgentAccessRealityDeps | null | undefined,
  eventId: string,
  basedOnVersion: string | null,
): AgentAccessState {
  if (!reality) return state("parse_failed", undefined, "现实感知服务不可用");
  const event = reality.getEvent(eventId);
  if (!event) return state("source_lost", undefined, "现实感知事件不存在或已删除");
  const truncated = event.transcript.length > TRANSCRIPT_CHAR_LIMIT;
  return versionState(
    {
      kind: "reality_event",
      eventId: event.id,
      title: event.title,
      status: event.status,
      processingState: event.processingState,
      currentTopic: event.currentTopic,
      transcript: truncated ? event.transcript.slice(0, TRANSCRIPT_CHAR_LIMIT) : event.transcript,
      truncated,
      transcriptSegments: event.transcriptSegments,
      insights: event.insights,
      markers: event.markers,
      durationMs: event.durationMs,
      important: event.important,
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      updatedAt: event.updatedAt,
      version: `v${event.version}`,
      uri: `everroom://reality/${event.id}`,
    },
    basedOnVersion,
  );
}

export async function listScreenIntervals(
  screenMemory: AgentAccessScreenMemoryDeps | null | undefined,
  args: { start?: unknown; end?: unknown; bundleId?: string | undefined; limit: number; offset: number },
): Promise<AgentAccessState> {
  if (!screenMemory) return state("parse_failed", undefined, "屏幕记忆服务不可用");
  const from = parseOptionalDate(args.start);
  const to = parseOptionalDate(args.end);
  if (!from.ok || !to.ok) {
    return state("invalid_input", undefined, "start/end 必须是有效的 ISO8601 时间字符串");
  }
  const res = await screenMemory.listIntervals({
    from: from.date,
    to: to.date,
    bundleId: args.bundleId,
    limit: args.limit,
    offset: args.offset,
  });
  if (res.items.length === 0) {
    return state("empty", { kind: "screen_intervals", items: [], total: res.total }, "指定范围内暂无屏幕记忆区间");
  }
  return state("ok", {
    kind: "screen_intervals",
    items: res.items.map((item) => ({
      intervalId: item.id,
      bundleId: item.bundleId,
      appName: item.appName,
      windowTitle: item.windowTitle,
      title: item.title,
      startedAt: item.startedAt,
      endedAt: item.endedAt,
      summaryStatus: item.summaryStatus,
      summary: item.summary,
      uri: `everroom://screen-memory/${item.id}`,
    })),
    total: res.total,
    limit: args.limit,
    offset: args.offset,
  });
}

export async function fetchScreenInterval(
  screenMemory: AgentAccessScreenMemoryDeps | null | undefined,
  intervalId: string,
): Promise<AgentAccessState> {
  if (!screenMemory) return state("parse_failed", undefined, "屏幕记忆服务不可用");
  const item = await screenMemory.getInterval(intervalId);
  if (!item) return state("source_lost", undefined, "屏幕记忆区间不存在或已删除");
  return state("ok", {
    kind: "screen_interval",
    intervalId: item.id,
    bundleId: item.bundleId,
    appName: item.appName,
    windowTitle: item.windowTitle,
    title: item.title,
    startedAt: item.startedAt,
    endedAt: item.endedAt,
    summaryStatus: item.summaryStatus,
    summary: item.summary,
    summaryKeyPoints: item.summaryKeyPoints,
    textBlocks: item.textBlocks,
    textLines: item.textLines.slice(0, 200),
    keyframeCount: item.keyframeCount,
    version: item.endedAt,
    uri: `everroom://screen-memory/${item.id}`,
  });
}

export async function searchTimeline(
  deps: {
    diary?: AgentAccessDiaryDeps | null | undefined;
    reality?: AgentAccessRealityDeps | null | undefined;
    screenMemory?: AgentAccessScreenMemoryDeps | null | undefined;
  },
  query: string,
  kinds: readonly string[],
  limit: number,
): Promise<Array<Record<string, unknown>>> {
  const hits: Array<Record<string, unknown>> = [];
  const lowerQuery = query.toLowerCase();

  if (kinds.includes("diary") && deps.diary) {
    const days = deps.diary.listDays(60, 0);
    for (const day of days) {
      if (hits.length >= limit) break;
      const detail = deps.diary.getDay(day.date);
      const content = detail.currentVersion?.content;
      if (!content) continue;
      const haystack = [
        content.headline,
        content.summary,
        content.reflection,
        ...content.events.map((e) => `${e.title} ${e.summary}`),
      ].join("\n").toLowerCase();
      if (!haystack.includes(lowerQuery)) continue;
      hits.push({
        kind: "diary",
        objectId: day.date,
        title: content.headline || day.date,
        snippet: content.summary.slice(0, 200),
        version: `v${detail.currentVersion?.version ?? 0}`,
        updatedAt: day.updatedAt.toISOString(),
        uri: `everroom://diary/${day.date}`,
      });
    }
  }

  if (kinds.includes("reality") && deps.reality) {
    const events = deps.reality.listEvents({ search: query }).slice(0, limit);
    for (const event of events) {
      hits.push({
        kind: "reality",
        objectId: event.id,
        title: event.title,
        snippet: (event.currentTopic || event.transcript).slice(0, 200),
        version: `v${event.version}`,
        updatedAt: event.updatedAt,
        uri: `everroom://reality/${event.id}`,
      });
    }
  }

  if (kinds.includes("screen") && deps.screenMemory) {
    try {
      const res = await deps.screenMemory.searchIntervals({ q: query, limit });
      for (const item of res.items) {
        hits.push({
          kind: "screen",
          objectId: item.id,
          title: item.title || item.windowTitle || item.appName,
          snippet: (item.summary ?? item.textLines.slice(0, 5).join(" ")).slice(0, 200),
          version: item.endedAt,
          updatedAt: item.endedAt,
          uri: `everroom://screen-memory/${item.id}`,
        });
      }
    } catch {
      // 屏幕记忆搜索异常不阻断其他搜索命中。
    }
  }

  return hits;
}

// ---------------------------------------------------------------- FA Domain Plugin

export function fetchFaResource(
  faData: AgentAccessFaDataDeps | null | undefined,
  connection: ResolvedAgentConnection,
  kind: "guide" | "schema",
  key: string,
): AgentAccessState {
  if (!hasCapability(connection, "read_fa_data") && !hasCapability(connection, "write_fa_data")) {
    return noPermission("read_fa_data");
  }
  if (!faData) return state("parse_failed", undefined, "FA 数据服务不可用");
  const resource = faData.readResource(`fa://${kind}/${key}`);
  if (!resource) {
    return state("source_lost", undefined, `FA ${kind}「${key}」不存在`);
  }
  return state("ok", {
    kind: `fa_${kind}`,
    key,
    name: resource.name,
    text: resource.text,
    uri: `everroom://fa/${kind}/${key}`,
  });
}

function mapFaResult(result: FaMcpResult): AgentAccessState {
  if (result.status === "ok" || result.status === "empty" || result.status === "duplicate") {
    return state(result.status, {
      faStatus: result.status,
      ...(result.message ? { message: result.message } : {}),
      ...(result.data !== undefined ? { data: result.data } : {}),
      ...(result.text ? { text: result.text } : {}),
      ...(result.hint ? { hint: result.hint } : {}),
    }, result.message);
  }
  const status: AgentAccessStateStatus = result.status === "scope_blocked"
    ? "no_permission"
    : result.status === "not_found"
      ? "source_lost"
      : result.status === "invalid_input" || result.status === "rule_blocked" || result.status === "conflict"
        ? "invalid_input"
        : "parse_failed";
  return state(status, {
    faStatus: result.status,
    ...(result.field ? { field: result.field } : {}),
    ...(result.hint ? { hint: result.hint } : {}),
    ...(result.data !== undefined ? { data: result.data } : {}),
  }, result.message);
}

/** 垂直业务域插件（FA 数据底座）：渐进发现 + Room/读写权限门禁代理。 */
export function createFaDomainTools(
  faData: AgentAccessFaDataDeps | null | undefined,
  connection: ResolvedAgentConnection,
): AgentAccessTool[] {
  const faCallTool: AgentAccessTool = {
    name: "everroom_fa_call",
    title: "调用 FA 结构化业务域",
    description:
      "渐进式代理调用 EverRoom FA 业务数据工具（项目、工作项、对接记录、立项评估、交割、待办、会议、机构、投资人等）。传 listTools: true 先列出授权工具与指南 URI；写记录前先用 everroom_fetch 读 everroom://fa/schema/<resource>。",
    inputSchema: {
      type: "object",
      properties: {
        listTools: { type: "boolean", description: "为 true 时返回本连接可见的 FA 工具目录、指南 URI 与使用说明" },
        tool: { type: "string", minLength: 1, maxLength: 80, description: "要调用的 FA 工具名（如 fa_list / fa_get / fa_create）" },
        args: { type: "object", description: "传给该 FA 工具的参数对象" },
        roomId: { type: "string", minLength: 1, maxLength: 128, description: "当连接仅授权多个指定 Room 时，指定本次操作的目标 Room" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    capabilities: ["read_fa_data", "write_fa_data"],
    execute: async (rawArgs) => {
      if (!faData) return state("parse_failed", undefined, "FA 数据服务不可用");
      const canWrite = hasCapability(connection, "write_fa_data");
      const isAllRooms = connection.scopes.roomIds === "all";
      const toolName = typeof rawArgs.tool === "string" ? rawArgs.tool.trim() : "";

      if (rawArgs.listTools === true || !toolName) {
        const visibleTools = faData.listTools().filter((def) => {
          if (!canWrite && !def.annotations.readOnlyHint) return false;
          if (!isAllRooms && def.generalOnly) return false;
          return true;
        });
        const resourceUris = faData.listResources().map((res) => res.uri.replace(/^fa:\/\//, "everroom://fa/"));
        return state("ok", {
          instructions: faData.instructions(),
          scopeMode: isAllRooms ? "unrestricted" : "room_scoped",
          canWrite,
          tools: visibleTools,
          resourceUris,
        });
      }

      const def = faData.listTools().find((item) => item.name === toolName);
      if (!def) {
        return state("invalid_input", undefined, `未找到 FA 工具「${toolName}」；请先传 listTools: true 查看可用工具`);
      }
      if (!def.annotations.readOnlyHint && !canWrite) {
        return noPermission("write_fa_data");
      }

      const toolArgs = rawArgs.args && typeof rawArgs.args === "object" && !Array.isArray(rawArgs.args)
        ? (rawArgs.args as Record<string, unknown>)
        : {};
      const sessionId = `agent-access:${connection.id}`;

      if (isAllRooms) {
        const result = await faData.callTool(toolName, toolArgs, { kind: "http", sessionId });
        return mapFaResult(result);
      }

      if (def.generalOnly) {
        return state("no_permission", { requiredScope: "roomIds=all" }, `工具「${toolName}」仅允许全库范围连接使用`);
      }
      const requestedRoomId = typeof rawArgs.roomId === "string" && rawArgs.roomId.trim()
        ? rawArgs.roomId.trim()
        : (connection.scopes.roomIds.length === 1 ? connection.scopes.roomIds[0]! : null);
      if (!requestedRoomId) {
        return state("invalid_input", undefined, "连接绑定了多个 Room，请显式传入 roomId");
      }
      if (!roomInScope(connection.scopes, requestedRoomId)) {
        return state("no_permission", undefined, `Room「${requestedRoomId}」不在本连接授权范围内`);
      }

      const result = await faData.callTool(toolName, toolArgs, {
        kind: "run",
        sessionId,
        roomId: requestedRoomId,
        pageLabel: "FA ExternalAgent",
      });
      return mapFaResult(result);
    },
  };

  return [faCallTool];
}
