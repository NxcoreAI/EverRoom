import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DocumentEvent, RoomDocument, TiptapJsonContent } from "@nxcore/agent-contract";
import { and, asc, desc, eq, inArray, isNotNull, isNull, like, lt, or, sql } from "drizzle-orm";
import type { KnowledgeLlmConfig } from "../../config.js";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  contextRooms,
  documents,
  entities as entitiesTable,
  faRelations as faRelationsTable,
  fileBlobs,
  fileEntries,
  fileVersions,
  gatewayMetadata,
  ingestEvents,
  jobs,
  roomDocumentLinks,
  roomEntityFacts,
  roomEntityMentions,
  roomSourceMemberships,
  roomWikis,
  routeDecisions,
  routingRules,
  rooms,
  uploadedFiles,
} from "../../infrastructure/database/schema.js";
import { FilesService } from "../files/service.js";
import { fileIdOf } from "../files/storage.js";
import { cosineSimilarity, decodeCentroid, EmbeddingClient } from "./embedding.js";
import {
  EntityRegistry,
  type EntityLinkRow,
  type EntityRow,
  type SourceKind,
} from "./entity-registry.js";
import { bestMatch } from "./entity-index.js";
import { buildDocumentEnvelope, envelopeFilename, type DocEnvelope } from "./envelope.js";
import { truncateUtf8 } from "../ingest/normalizers.js";
import { enqueueSearchIndex } from "../search/jobs.js";
import { convertUploadedFile } from "./file-convert.js";
import {
  KnowledgeLlm,
  type RegisterResult,
  type RoomContextResult,
} from "./llm.js";
import { tiptapToMarkdown } from "./tiptap-markdown.js";
import { OpenAiCompletionAgentRuntime } from "../agent/openai-completion-runtime.js";
import { AgentResolver, BUILTIN_AGENT_IDS } from "../agent/resolver.js";
import type { AgentDebugTraceStore } from "../agent-debug/trace-store.js";
import { loadBuiltinAgentBundle } from "../agent/builtin-bundles.js";
import { bundledAgentDefinitionsDir } from "../../config.js";
import { KsAdminClient, KsBusyError, type KsWikiDetail, type KsWikiPageItem } from "./ks-client.js";
import { RoomWikiRegistry } from "./registry.js";
import { FaRelationStore } from "./fa-relations.js";
import { KnowledgeRouter, fallbackSummary } from "./router.js";
import {
  ROOM_RELATION_INDEX_JOB_TYPE,
  RoomRelationRegistry,
  type RelationIndexFactInput,
  type RelationIndexInput,
  type RoomGraphDto,
  type RoomRelationDto,
  type RoomRelationManualType,
  type RoomRelationVisibility,
} from "./room-relations.js";

export interface KnowledgeServiceConfig {
  baseUrl: string;
  serviceId: string;
  teamId: string;
  /** gateway dataDir：上传文件对象库（files/sha256/…）的根。 */
  dataDir: string;
  /** Room 级 wiki 总开关（NXCORE_KNOWLEDGE_ROOM_WIKIS_ENABLED）。 */
  roomWikisEnabled: boolean;
  /** 文档落定后的入队防抖窗口（plan §5.1，默认 10 分钟）。 */
  ingestDebounceMs: number;
  /** 自动归类路由总开关（NXCORE_KNOWLEDGE_ROUTER_ENABLED）。 */
  routerEnabled: boolean;
  /** V2 标准路径证据分阈值（默认 2.4）。 */
  entityPromoteScore: number;
  /** V2 标准路径最小有效证据组数（默认 3）。 */
  entityPromoteSources: number;
  /** 弱-弱确定性自动合并线（默认 0.75，免 LLM）。 */
  mergeAutoDice: number;
  /** LLM 同一性判定带下限（默认 0.6）。 */
  mergeJudgeDice: number;
  /** 抽取/判定 LLM 端点；null = 无 LLM，全部落未识别栏。 */
  llm: KnowledgeLlmConfig | null;
  /** embedding 端点；null 或 embeddingModel 空 = 关闭（消歧回退证据分）。 */
  embeddingLlm: KnowledgeLlmConfig | null;
  embeddingModel: string;
  /** Minimum automatic Room relation score (default 1.0). */
  roomRelationMinScore?: number;
}

/** KnowledgeService 的可选装配项。 */
export interface KnowledgeServiceOptions {
  /** Agent 调试页数据面：知识模块自建 resolver 的 runtime 也接入 trace。 */
  agentDebugStore?: AgentDebugTraceStore;
  /** 测试注入替身 KS 客户端（缺省构造真实 KsAdminClient）。 */
  ksClient?: KsAdminClient;
}

export interface KnowledgeServiceLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  warn(bindings: Record<string, unknown>, message: string): void;
  error(bindings: Record<string, unknown>, message: string): void;
}

function createKnowledgeAgentResolver(
  dataDir: string,
  llm: KnowledgeLlmConfig,
  agentDebugStore?: AgentDebugTraceStore,
): AgentResolver {
  const resolver = new AgentResolver(agentDebugStore);
  const id = BUILTIN_AGENT_IDS.knowledge;
  const bundle = loadBuiltinAgentBundle(bundledAgentDefinitionsDir(), id);
  const root = join(dataDir, "agent", "runtimes", id);
  const configDirectory = join(root, "config");
  resolver.register({ id, name: bundle.name, description: bundle.description, configDirectory, kind: "builtin" }, () => (
    new OpenAiCompletionAgentRuntime({
      runtimeId: id,
      ...llm,
      systemPrompt: bundle.systemPrompt,
      skillPrompts: bundle.skillPrompts,
      temperature: 0.1,
      // GLM-5.3 等推理型模型的思考段实测就要烧 3.5K+ token：4096 下长邮件
      // 必然截断（finish_reason=length 无正文）。16384 首次即过；runtime 侧
      // 还有 4 倍加预算重试兜底（openai-completion-runtime length 防护）。
      maxTokens: 16_384,
      timeoutMs: 60_000,
      sessionsDir: join(root, "sessions"),
      workingDirectory: join(root, "workspace"),
      agentDirectory: configDirectory,
    })
  ));
  return resolver;
}

const INGEST_JOB_TYPE = "knowledge.ingest";
const ROUTE_JOB_TYPE = "knowledge.route";
const CLEANUP_JOB_TYPE = "knowledge.cleanup";
const PROMOTE_JOB_TYPE = "knowledge.entity-promote";
/** ingest 完成轮询 / get 的间隔与总超时（plan §5.3 步骤 5）。 */
const INGEST_POLL_INTERVAL_MS = 2_000;
const INGEST_POLL_TIMEOUT_MS = 10 * 60_000;
/** 409 busy / 瞬时不可达的退避间隔与最大尝试次数。 */
const BUSY_RETRY_DELAY_MS = 5_000;
const MAX_TRANSIENT_ATTEMPTS = 5;
/** 未识别栏超期自动忽略：30 天未人工处理的 awaiting_review 转 ignored（治理）。 */
const UNMATCHED_EXPIRY_DAYS = 30;
/** 超期忽略巡检间隔（打包版常驻数周，不能只在启动时扫一次）。 */
const UNMATCHED_SWEEP_INTERVAL_MS = 60 * 60_000;
/** 未识别栏 / 候选实体列表单页上限。 */
const LIST_PAGE_SIZE = 100;
/** 晋升 backlog 的收敛轮次上限（防止持续新链接把晋升 job 变成长驻循环）。 */
const BACKLOG_MAX_PASSES = 3;

/** wiki 消费端 markdown 上限（unified-ingest-plan §7：截断在消费端，不在引擎）。 */
const WIKI_MAX_MARKDOWN_BYTES = 512 * 1024;

interface IngestJobPayload {
  sourceKind: SourceKind;
  sourceId: string;
  sourceVersion: number;
  roomId: string;
  decisionId: string;
}

interface RouteJobPayload {
  sourceKind: SourceKind;
  sourceId: string;
  sourceVersion: number;
  /** revert 后重路由：跳过 ①，否则同 Room 直连死循环（plan §5.5）。 */
  skipEntry?: boolean;
  entryRoomId?: string;
  /** 外部信封（连接器契约）：无表可查时的路由直接输入。 */
  envelope?: {
    title: string;
    markdown: string;
    occurredAt?: string;
    entrySignals?: DocEnvelope["entrySignals"];
  };
}

interface CleanupJobPayload {
  sourceKind: SourceKind;
  sourceId: string;
  /**
   * restore 时给已入队的站内文档清理打的标记。清理与恢复是两条独立的异步链，
   * 只靠「入队时有没有撤销」处理不了「清理已被 worker 认领、恢复随后发生」
   * 的窗口：执行前复查到文档已恢复（或已不存在）就跳过。
   * 查询靠 jobs.restored_at 这个按 payload 生成的列（迁移 0104），不改老行。
   */
  restoredAt?: number;
}

interface PromoteJobPayload {
  entityId: string;
  /** 手动转正（REST）：审计用，执行路径与自动晋升一致。 */
  manual?: boolean;
  /** 用户已在中置信重复提示中明确选择继续新建。 */
  forceNew?: boolean;
  previousStatus?: "weak" | "ready";
}

export interface ExistingRoomMatch {
  roomId: string;
  roomTitle: string;
  entityId: string;
  confidence: "high" | "medium";
  score: number;
  reasons: string[];
}

interface RelationIndexJobPayload {
  sourceKind: SourceKind;
  sourceId: string;
  sourceVersion: number;
  roomIds: string[];
}

export type PromotionStage =
  | "queued"
  | "checking_identity"
  | "registering_entity"
  | "creating_room"
  | "creating_wiki"
  | "importing_documents"
  | "completed"
  | "failed";

interface PromotionJobResult {
  stage: PromotionStage;
  message: string;
  current?: number;
  total?: number;
  roomId?: string;
}

export interface PromotionProgress {
  jobId: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: PromotionStage;
  message: string;
  current: number | null;
  total: number | null;
  queuePosition: number | null;
  roomId: string | null;
  error: string | null;
  updatedAt: Date;
}

interface PendingSchedule {
  timer: NodeJS.Timeout;
  version: number;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * ingest 落盘账本（evidence.rooms）：多对多沉淀下同一资料会同时/先后
 * 进多个 Room wiki——路由命中多个已晋升实体、mention 实体后晋升的补账，
 * 都让资料出现在第二个 wiki。删除/撤销/补账去重必须按账本逐房判断，
 * 只认最新 primaryRoomId 会漏掉旧落点（导出供单测）。
 */
export function mergeIngestLedger(
  evidence: unknown,
  roomId: string,
  knowledgeId: string,
  filename: string,
): Record<string, unknown> {
  const base = (evidence ?? {}) as Record<string, unknown>;
  const rooms = Array.isArray(base.rooms)
    ? [...base.rooms as Array<Record<string, unknown>>]
    : [];
  const entry = { roomId, knowledgeId, filename };
  const index = rooms.findIndex((item) => item.roomId === roomId);
  if (index >= 0) rooms[index] = entry;
  else rooms.push(entry);
  return { ...base, filename, knowledgeId, rooms };
}

/**
 * 仅链接计分标记（unified-ingest-plan §6.3）：引擎台账快照 wiki=false 的
 * 源，路由/晋升照常建链接，但不沉淀正文。linkOnlyRooms 与 rooms 账本
 * 平行记录——不影响 ingestLedgerOf 的落点枚举（没有落盘就没有可清页面）。
 */
export function markLinkOnlyRoom(evidence: unknown, roomId: string): Record<string, unknown> {
  const base = (evidence ?? {}) as Record<string, unknown>;
  const list = Array.isArray(base.linkOnlyRooms)
    ? base.linkOnlyRooms.filter((item): item is string => typeof item === "string")
    : [];
  return { ...base, linkOnlyRooms: list.includes(roomId) ? list : [...list, roomId] };
}

/** 决策标记为仅链接计分的 Room 列表（markLinkOnlyRoom 的读取侧）。 */
export function linkOnlyRoomsOf(decision: { evidence: unknown }): string[] {
  const evidence = (decision.evidence ?? {}) as { linkOnlyRooms?: unknown };
  return Array.isArray(evidence.linkOnlyRooms)
    ? evidence.linkOnlyRooms.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * 台账快照判定（导出供单测）：源最近一次 ingest_events 的 wiki 开关。
 * 无台账行（旧入口）一律 false——既有沉淀行为不变。
 */
export function wikiDisabledForSource(
  db: GatewayDatabase,
  sourceKind: string,
  sourceId: string,
): boolean {
  const row = db.select({ pipelines: ingestEvents.pipelines })
    .from(ingestEvents)
    .where(and(
      eq(ingestEvents.sourceKind, sourceKind as typeof ingestEvents.sourceKind.enumValues[number]),
      eq(ingestEvents.sourceId, sourceId),
    ))
    .orderBy(desc(ingestEvents.createdAt), desc(ingestEvents.id))
    .limit(1)
    .get();
  return row?.pipelines?.wiki === false;
}

/** 决策历史上落过盘的全部 wiki 位点（账本优先，旧数据回退单点记录）。 */
export function ingestLedgerOf(decision: {
  evidence: unknown;
  primaryRoomId: string | null;
}): Array<{ roomId: string; filename: string }> {
  const evidence = (decision.evidence ?? {}) as { rooms?: unknown; filename?: unknown };
  if (Array.isArray(evidence.rooms)) {
    const entries = evidence.rooms
      .filter((item): item is { roomId: string; filename: string } =>
        typeof item === "object" && item !== null
        && typeof (item as { roomId?: unknown }).roomId === "string"
        && typeof (item as { filename?: unknown }).filename === "string")
      .map((item) => ({ roomId: item.roomId, filename: item.filename }));
    if (entries.length > 0) return entries;
  }
  if (decision.primaryRoomId && typeof evidence.filename === "string") {
    return [{ roomId: decision.primaryRoomId, filename: evidence.filename }];
  }
  return [];
}

// ───────────────────────── wiki 内链图谱（Karpathy LLM-wiki 式 link graph） ─────────────────────────

/** 图谱派生的单页读取上限（防大 wiki 把网关拖进长轮询）。 */
const WIKI_GRAPH_MAX_PAGES = 200;

/**
 * 解析 markdown 里的内链目标（去重）：`[[目标]]`/`[[目标|标签]]` 维基链与
 * `[标签](相对路径)` markdown 链。外链（http/mailto/锚点）不算内链。
 */
export function parseWikiLinks(markdown: string): string[] {
  const targets = new Set<string>();
  for (const match of markdown.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)) {
    const target = match[1]!.trim();
    if (target) targets.add(target);
  }
  for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = match[1]!.trim();
    if (!href || /^(https?:|mailto:|#|\/\/)/i.test(href)) continue;
    targets.add(href);
  }
  return [...targets];
}

/** 链接目标归一化：去锚点、去 ./ 与首尾 /、去 md 扩展名（比对用）。 */
function normalizeLinkTarget(target: string): string {
  let value = target.split("#")[0]!.trim();
  while (value.startsWith("./")) value = value.slice(2);
  return value.replace(/^\/+|\/+$/g, "").replace(/\.(md|markdown)$/i, "");
}

/** 内链目标 → 页面 id 的解析：精确 path > 标题 > path 末段（去扩展名）。 */
export function resolveWikiLinkTarget(target: string, pages: KsWikiPageItem[]): string | null {
  const normalized = normalizeLinkTarget(target);
  if (!normalized) return null;
  const byPath = pages.find((page) => normalizeLinkTarget(page.path) === normalized);
  if (byPath) return byPath.id;
  const byTitle = pages.find((page) => page.title.trim() === target.trim());
  if (byTitle) return byTitle.id;
  const byBasename = pages.find((page) => {
    const segments = normalizeLinkTarget(page.path).split("/");
    return segments[segments.length - 1] === normalized.split("/").pop();
  });
  return byBasename?.id ?? null;
}

/** 页面集合 + 各页 markdown → 链接图（节点=页面，边=内链；自环与重复合并）。 */
export function buildWikiGraph(
  pages: KsWikiPageItem[],
  contents: Map<string, string | null>,
): {
  nodes: Array<{ id: string; title: string; path: string; inLinks: number }>;
  edges: Array<{ source: string; target: string }>;
} {
  const edgeKeys = new Set<string>();
  const edges: Array<{ source: string; target: string }> = [];
  const inLinks = new Map<string, number>();
  for (const page of pages) {
    const content = contents.get(page.id);
    if (!content) continue;
    for (const target of parseWikiLinks(content)) {
      const resolved = resolveWikiLinkTarget(target, pages);
      if (!resolved || resolved === page.id) continue;
      const key = `${page.id}→${resolved}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ source: page.id, target: resolved });
      inLinks.set(resolved, (inLinks.get(resolved) ?? 0) + 1);
    }
  }
  edges.sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  return {
    nodes: pages.map((page) => ({
      id: page.id,
      title: page.title,
      path: page.path,
      inLinks: inLinks.get(page.id) ?? 0,
    })),
    edges,
  };
}

/**
 * Knowledge 路由与 ingest 编排（docs/entity-room-plan.md）。
 *
 * routerEnabled=false：M0 行为——① 入口直连（EverRoom 内文档天然带
 * roomId，confidence=1 直连 ingest）。
 * routerEnabled=true：commit → 防抖 → route job → ①/②b/③′③″④ →
 * execute（命中已晋升实体）派生 ingest job；linked 留弱实体孵化；
 * 达阈值实体翻 ready 进推荐池——建 Room 只经用户确认（promoteEntity）。
 *
 * worker 约束：ingest per-room 串行、promote per-entity 串行（KS /ingest
 * 并发 409），busy 退避重试；决策记 route_decisions 审计流水，
 * 归属事实源在 entity_doc_links。
 */
export class KnowledgeService {
  private readonly ks: KsAdminClient;
  private readonly registry: RoomWikiRegistry;
  private readonly entityRegistry: EntityRegistry;
  private readonly relationRegistry: RoomRelationRegistry;
  /** FA 实体级语义关系（工作项一：抽取候选 → 待确认 → 确认后投影房边）。 */
  private readonly faRelations: FaRelationStore;
  private readonly router: KnowledgeRouter;
  private llm: KnowledgeLlm | null;
  private readonly externalAgentResolver: AgentResolver | null;
  /** Agent 调试页数据面：知识模块自建 resolver 的 runtime 也接入 trace。 */
  private readonly agentDebugStore: AgentDebugTraceStore | undefined;
  private readonly roomContextCache = new Map<string, { key: string; value: RoomContextSummary }>();
  private ownedAgentResolver: AgentResolver | null;
  /** 字节与登记表的唯一所有者是 modules/files（U9）；此处仅编排路由/ingest。 */
  private readonly files: FilesService;
  private readonly pendingSchedules = new Map<string, PendingSchedule>();
  private readonly busyRoomKeys = new Set<string>();
  private readonly retryAfter = new Map<string, number>();
  private readonly transientAttempts = new Map<string, number>();
  private drainTimer: NodeJS.Timeout | null = null;
  private draining = false;
  private drainRequested = false;
  private promotionDraining = false;
  private promotionDrainRequested = false;
  private stopped = false;
  private drainInFlight: Promise<void> | null = null;
  private promotionDrainInFlight: Promise<void> | null = null;
  /** 下次超期忽略巡检时间（wake() 每秒触发，按小时节流）。 */
  private nextUnmatchedSweepAt: number | undefined;
  private roomDuplicateIndexTrigger: (() => void) | null = null;
  /** 路由投影/文档沉淀完成 → 通知 room-overview 自动再生调度（装配后生效）。 */
  private roomOverviewRefreshTrigger: ((roomIds: string[], reason: string) => void) | null = null;
  /** M3 知识整理偏好（注入摘要与统计/洞察宿主），装配后生效。 */
  private knowledgePreferences: import("./preferences.js").KnowledgePreferences | null = null;

  setKnowledgePreferences(preferences: import("./preferences.js").KnowledgePreferences): void {
    this.knowledgePreferences = preferences;
  }

  /** M3：整理偏好实例（装配后非空；REST 层据此判定 503）。 */
  getKnowledgePreferences(): import("./preferences.js").KnowledgePreferences | null {
    return this.knowledgePreferences;
  }

  /** M3：整理偏好的 LLM 提供者入口（结构兼容 chatForPreferences；replaceLlm 后自动跟随）。 */
  currentLlm(): import("./llm.js").KnowledgeLlm | null {
    return this.llm;
  }

  constructor(
    private readonly db: GatewayDatabase,
    private readonly config: KnowledgeServiceConfig,
    private readonly logger: KnowledgeServiceLogger,
    agentResolver?: AgentResolver,
    options: KnowledgeServiceOptions = {},
  ) {
    this.agentDebugStore = options.agentDebugStore;
    this.files = new FilesService(db, config.dataDir);
    this.ks = options.ksClient ?? new KsAdminClient({
      baseUrl: config.baseUrl,
      serviceId: config.serviceId,
      teamId: config.teamId,
    });
    this.registry = new RoomWikiRegistry(this.db, this.ks);
    this.entityRegistry = new EntityRegistry(this.db, {
      promoteScore: config.entityPromoteScore,
      promoteSources: config.entityPromoteSources,
    });
    this.relationRegistry = new RoomRelationRegistry(this.db, config.roomRelationMinScore ?? 1);
    this.faRelations = new FaRelationStore(this.db, this.logger);
    this.ownedAgentResolver = config.llm && !agentResolver
      ? createKnowledgeAgentResolver(config.dataDir, config.llm, this.agentDebugStore)
      : null;
    this.llm = config.llm ? new KnowledgeLlm(agentResolver ?? this.ownedAgentResolver!) : null;
    this.externalAgentResolver = agentResolver ?? null;
    const embedding = config.embeddingLlm && config.embeddingModel
      ? { client: new EmbeddingClient(config.embeddingLlm, config.embeddingModel), model: config.embeddingModel }
      : null;
    this.router = new KnowledgeRouter({
      db,
      registry: this.entityRegistry,
      llm: this.llm,
      embedding,
      thresholds: {
        promoteScore: config.entityPromoteScore,
        promoteSources: config.entityPromoteSources,
        mergeAutoDice: config.mergeAutoDice,
        mergeJudgeDice: config.mergeJudgeDice,
      },
      // M3 注入点：路由抽取的建议性偏好摘要（开关关闭时空串）。
      preferenceDigest: () => this.knowledgePreferences?.digestForInjection() ?? "",
      // FA 语义关系候选落库（fa-relations；工作项一）。
      faRelations: this.faRelations,
      // entryRoomId 兜底解析（时序竞争修复）：rooms 未上报时从 context_rooms 补注册。
      ensureEntryRoom: (roomId) => this.ensureRoomRegistered(roomId),
      logger: {
        info: (bindings, message) => this.logger.info(bindings, message),
        warn: (bindings, message) => this.logger.warn(bindings, message),
      },
    });
  }

  /** runtime config 变更后替换消歧 tie-break 的 embedding 端点（null = 关闭）。 */
  replaceEmbedding(embedding: { client: EmbeddingClient; model: string } | null): void {
    this.router.replaceEmbedding(embedding);
  }

  setRoomDuplicateIndexTrigger(trigger: () => void): void {
    this.roomDuplicateIndexTrigger = trigger;
  }

  /** FA 实体级语义关系 store（fa-archive 路由消费：待确认队列/确认/忽略）。 */
  get faRelationStore(): FaRelationStore {
    return this.faRelations;
  }

  setRoomOverviewRefreshTrigger(trigger: (roomIds: string[], reason: string) => void): void {
    this.roomOverviewRefreshTrigger = trigger;
  }

  /**
   * runtime config 变更后替换抽取/判定 LLM（null = 关闭）。boot 时 env 未配
   * NXCORE_KNOWLEDGE_LLM_*、SaaS/用户配置稍后到达的场景由此补上；llm 到位
   * 同时按需自建 ownedAgentResolver（主进程注入的 resolver 缺 knowledge
   * agent 时 registerAgent 兜底在 create-server onChange 里做）。
   */
  replaceLlm(llm: KnowledgeLlmConfig | null): void {
    if (!llm) return;
    if (!this.llm && !this.ownedAgentResolver && !this.externalAgentResolver) {
      this.ownedAgentResolver = createKnowledgeAgentResolver(this.config.dataDir, llm, this.agentDebugStore);
    }
    this.llm = new KnowledgeLlm(this.externalAgentResolver ?? this.ownedAgentResolver!);
    this.router.replaceLlm(this.llm);
  }

  /** supervisor 生命周期钩子：崩溃恢复清扫 + 启动 worker 轮询。 */
  start(): void {
    // 存量 file 决策迁移到确定性身份（一次性，失败不阻塞启动）
    void this.backfillUploadedFiles().catch((error) => {
      this.logger.error(
        { event: "knowledge.files.backfill_failed", error: error instanceof Error ? error.message : String(error) },
        "uploaded files backfill failed",
      );
    });
    // FA 关系端点自愈：手动合并实体后 fa_relations 若未跟改（mergeEntity
    // 曾漏调 rewriteEntity），关系行永远指向 archived 实体、确认后投影不了
    // 房边。按 aliases 反查合并目标修复（幂等，失败不阻塞启动）。
    try {
      const healed = this.healFaRelationEntityRefs();
      if (healed > 0) {
        this.logger.warn(
          { event: "knowledge.fa.relation_refs_healed", healed },
          "stale FA relation entity refs healed after merges",
        );
      }
    } catch (error) {
      this.logger.warn(
        { event: "knowledge.fa.relation_refs_heal_failed", error: error instanceof Error ? error.message : String(error) },
        "FA relation ref heal failed (non-blocking)",
      );
    }
    // FA 关系全自动投影补投：存量 pending 行若两端 Room 已齐备（自动投影上线前
    // 回填过 roomId，或合并后重新 backfill），启动时一次补齐——图谱不再依赖人工
    // 在控制台逐条确认。失败不阻塞启动。
    try {
      const projected = this.faRelations.projectAllReady((roomId) => this.canonicalRoomId(roomId));
      if (projected > 0) {
        this.logger.info(
          { event: "knowledge.fa.relations_auto_projected", projected },
          "pending FA relations auto-projected on startup (both endpoints are rooms)",
        );
      }
    } catch (error) {
      this.logger.warn(
        { event: "knowledge.fa.relations_auto_project_failed", error: error instanceof Error ? error.message : String(error) },
        "FA relations auto-project failed (non-blocking)",
      );
    }
    // 崩溃/热重载恢复：运行中的本地任务没有外部 worker 接管，必须重新排队。
    const recoveredJobs = this.db.update(jobs).set({ status: "pending", updatedAt: new Date() })
      .where(and(
        eq(jobs.status, "running"),
        inArray(jobs.type, [INGEST_JOB_TYPE, ROUTE_JOB_TYPE, CLEANUP_JOB_TYPE, PROMOTE_JOB_TYPE, ROOM_RELATION_INDEX_JOB_TYPE]),
      )).run() as { changes: number | bigint };
    if (Number(recoveredJobs.changes) > 0) {
      this.logger.warn(
        { event: "knowledge.jobs.recovered", count: Number(recoveredJobs.changes) },
        "stuck running knowledge jobs moved back to pending",
      );
    }
    const deduplicatedJobs = this.deduplicatePendingJobs();
    if (deduplicatedJobs > 0) {
      this.logger.warn(
        { event: "knowledge.jobs.deduplicated", count: deduplicatedJobs },
        "duplicate pending knowledge jobs cancelled",
      );
    }
    // 旧版本允许重复点击产生多条晋升任务。恢复时每个实体只保留最早一条，
    // 其余任务作为同一意图的重复提交取消，避免重启后重复执行 backlog。
    const deduplicatedPromotions = this.deduplicatePendingPromotions();
    if (deduplicatedPromotions > 0) {
      this.logger.warn(
        { event: "knowledge.promotion_jobs.deduplicated", count: deduplicatedPromotions },
        "duplicate entity promotion jobs cancelled",
      );
    }
    // 晋升崩溃恢复：promoting 滞留 → 回 weak；下方阈值补账会恢复 ready。
    const released = this.entityRegistry.releaseStuckPromotions();
    if (released > 0) {
      this.logger.warn(
        { event: "knowledge.entity.promoting_released", released },
        "stuck promoting entities reset to weak",
      );
    }
    // V2 可重入回算：补评分快照、邮件线程聚合，并同步 weak/ready 双向状态。
    const rescored = this.entityRegistry.rescoreAll();
    if (rescored.links > 0 || rescored.entities > 0) {
      this.logger.info(
        { event: "knowledge.entity.v2_rescored", ...rescored },
        "knowledge evidence rescored with V2 rules",
      );
    }
    // 合并残留自愈：旧版合并只迁移户口实体，被认领实体的 roomId 悬在已
    // merged Room 上（推荐/挂载读侧显示「已建 Room」但 Room 已不存在）。
    const healedEntityRooms = this.entityRegistry.healMergedEntityRooms();
    if (healedEntityRooms > 0) {
      this.logger.warn(
        { event: "knowledge.entity.merged_room_healed", healed: healedEntityRooms },
        "room-bound entities repointed to surviving rooms after merges",
      );
    }
    // 户口实体补种：图谱重建/数据重置会让 auto Room 丢失 entity_id（direct_mention
    // 通路随之瘫痪）。每次启动幂等补种；认领优先，让既有 mentions 直接种到 Room 头上。
    const homeEntitiesBackfilled = this.entityRegistry.backfillRoomHomeEntities();
    if (homeEntitiesBackfilled > 0) {
      this.logger.info(
        { event: "knowledge.room_entities.backfilled", rooms: homeEntitiesBackfilled },
        "room home entities re-seeded after graph rebuild",
      );
    }
    const relationBackfill = this.relationRegistry.rebuildFromFacts();
    const pendingRelationDocuments = this.relationRegistry.pendingDocumentIndexes();
    if (pendingRelationDocuments.length > 0) {
      this.relationRegistry.markIndexing(this.llm ? "building" : "degraded");
      if (this.llm) {
        for (const pending of pendingRelationDocuments) {
          this.insertJob(ROOM_RELATION_INDEX_JOB_TYPE, {
            sourceKind: "everroom-doc",
            sourceId: pending.sourceId,
            sourceVersion: pending.sourceVersion,
            roomIds: pending.roomIds,
          });
        }
      }
    }
    // 事实记忆存量回填：老来源补抽 facts（PRD CR-014：Room 记忆 = 实体 + 事实）。
    // 一次性：完成后记标记；无 LLM 时不标记，等配置后下次启动再补。
    const pendingFactSources = this.relationRegistry.pendingFactBackfill();
    if (pendingFactSources.length > 0) {
      if (this.llm) {
        this.relationRegistry.markIndexing("building");
        for (const source of pendingFactSources) {
          this.insertJob(ROOM_RELATION_INDEX_JOB_TYPE, {
            sourceKind: source.sourceKind,
            sourceId: source.sourceId,
            sourceVersion: source.sourceVersion,
            roomIds: source.roomIds,
          });
        }
        this.relationRegistry.markFactBackfillCompleted();
        this.logger.info(
          { event: "knowledge.room_facts.backfill_enqueued", sources: pendingFactSources.length },
          "fact memory backfill enqueued for indexed sources",
        );
      }
    }
    this.logger.info(
      { event: "knowledge.room_relations.backfilled", ...relationBackfill },
      "Room relation projections rebuilt from durable facts",
    );
    if (this.drainTimer || !this.config.roomWikisEnabled) return;
    this.drainTimer = setInterval(() => this.wake(), 1_000);
    this.drainTimer.unref();
    this.wake();
  }

  async dispose(): Promise<void> {
    this.stopped = true;
    if (this.drainTimer) clearInterval(this.drainTimer);
    this.drainTimer = null;
    await this.drainInFlight;
    await this.promotionDrainInFlight;
    void this.ownedAgentResolver?.dispose();
    for (const schedule of this.pendingSchedules.values()) clearTimeout(schedule.timer);
    this.pendingSchedules.clear();
  }

  /** Room 当前 wiki 解析（会话级挂载用，plan §6.1）。 */
  resolveRoomWikiId(roomId: string): string | null {
    return this.registry.resolveRoomWikiId(this.canonicalRoomId(roomId));
  }

  private canonicalRoomId(roomId: string): string {
    let current = roomId.trim();
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = this.db.select({ lifecycle: rooms.lifecycle, mergedIntoRoomId: rooms.mergedIntoRoomId })
        .from(rooms).where(eq(rooms.id, current)).get();
      if (!row || row.lifecycle === "active") return current;
      if (row.lifecycle !== "merged" || !row.mergedIntoRoomId) return current;
      current = row.mergedIntoRoomId;
    }
    return roomId.trim();
  }

  /** 路由开关透出（REST 层据此决定外部信封入口是否可用）。 */
  get routerEnabled(): boolean {
    return this.config.routerEnabled;
  }

  /** Room wiki/路由 worker 是否启用。 */
  get enabled(): boolean {
    return this.config.roomWikisEnabled;
  }

  /**
   * 台账快照读取（unified-ingest-plan §6.3）：源经 /v1/ingest 进入时，
   * 取其最近一次 ingest_events 的策略快照——wiki=false 则路由/晋升只计
   * 链接分不沉淀正文。旧入口（无台账行）不受影响：维持既有沉淀行为。
   */
  private wikiDisabledForSource(sourceKind: string, sourceId: string): boolean {
    return wikiDisabledForSource(this.db, sourceKind, sourceId);
  }

  listRoomWikis(): Array<{ roomId: string; knowledgeId: string; status: string; createdAt: Date }> {
    return this.registry.listRoomWikis();
  }

  /** Room duplicate service reuses the existing identity judge; it never auto-merges Rooms. */
  async judgeRoomIdentity(
    a: { name: string; aliases: string[]; kind: string; evidenceSamples: string[]; priorVerdictNote?: string },
    b: { name: string; aliases: string[]; kind: string; evidenceSamples: string[]; priorVerdictNote?: string },
  ): Promise<{ same: boolean; reason: string }> {
    if (!this.llm) throw new Error("knowledge_identity_judge_unavailable");
    // M3 注入点：整理偏好摘要（建议性；注入开关关闭返回空串 → 不注入，行为回到 M2）。
    const digest = this.knowledgePreferences?.digestForInjection() || undefined;
    return this.llm.judgeEntityIdentity(
      { ...a, ...(digest ? { preferenceDigest: digest } : {}) },
      b,
    );
  }

  /** Page count is used only by the user-facing merge impact preview. */
  async roomWikiFileCount(roomId: string): Promise<number> {
    const pages = await this.listRoomWikiPages(roomId);
    return pages.pageCount ?? pages.items.length;
  }

  /**
   * Finalize the Knowledge projection after the local ownership transaction.
   * The source wiki is retired and every target document is queued for a fresh,
   * authoritative target-wiki ingest. No reverse snapshot is retained.
   */
  async mergeRoomKnowledge(sourceRoomId: string, targetRoomId: string): Promise<void> {
    const source = this.db.select().from(rooms).where(eq(rooms.id, sourceRoomId)).get();
    const target = this.db.select().from(rooms).where(eq(rooms.id, targetRoomId)).get();
    if (source?.entityId && target?.entityId && source.entityId !== target.entityId) {
      this.entityRegistry.mergeEntities({
        intoId: target.entityId,
        fromId: source.entityId,
        reason: "user_confirmed_room_merge",
      });
      this.relationRegistry.rewriteEntity(source.entityId, target.entityId);
    } else if (source?.entityId && target && !target.entityId) {
      this.db.update(rooms).set({ entityId: source.entityId, updatedAt: new Date() })
        .where(eq(rooms.id, targetRoomId)).run();
      this.db.update(entitiesTable).set({ roomId: targetRoomId, updatedAt: new Date() })
        .where(eq(entitiesTable.id, source.entityId)).run();
    }

    this.db.update(roomWikis).set({ status: "archived" })
      .where(eq(roomWikis.roomId, sourceRoomId)).run();
    if (this.config.roomWikisEnabled) {
      const documentIds = this.db.select({ id: roomDocumentLinks.documentId }).from(roomDocumentLinks)
        .where(eq(roomDocumentLinks.roomId, targetRoomId)).all().map((item) => item.id);
      for (const documentId of documentIds) this.routeDocumentNow(documentId);
    }
    this.relationRegistry.rebuildFromFacts();
    this.roomContextCache.delete(sourceRoomId);
    this.roomContextCache.delete(targetRoomId);
  }

  rebuildRoomRelations(): void {
    this.relationRegistry.rebuildFromFacts();
  }

  // ───────────────────────── Wiki 页面读取（渲染器 Wiki Tab 数据源） ─────────────────────────

  /**
   * Room wiki 页面清单 + 处理状态（processing 徽标，plan §10 竞态对策）。
   * Room 尚无 wiki（懒创建未触发）返回 status="none"，Tab 显示"尚无沉淀"。
   * summary：KS ingest 成功后生成的 ≤100 字内容摘要（创建时的身份卡不算概览）。
   */
  async listRoomWikiPages(roomId: string): Promise<{
    status: string;
    items: KsWikiPageItem[];
    pageCount: number | null;
    summary: string | null;
    updatedAt: string | null;
    pendingSources: number | null;
    totalSources: number | null;
  }> {
    const knowledgeId = this.resolveRoomWikiId(roomId);
    if (!knowledgeId) return { status: "none", items: [], pageCount: null, summary: null, updatedAt: null, pendingSources: null, totalSources: null };
    const wiki = await this.ks.getWiki(knowledgeId);
    if (!wiki) return { status: "none", items: [], pageCount: null, summary: null, updatedAt: null, pendingSources: null, totalSources: null };
    const items = await this.ks.listPages(knowledgeId);
    // 构建期 page_count 停在上一轮成功值（KS 整轮结束才落账），页数不动会像
    // 卡死——附上源级剩余量（uploaded/failed），让 UI 能透出「还有 N 份在排队」。
    let pendingSources: number | null = null;
    let totalSources: number | null = null;
    if (wiki.status === "processing" || wiki.status === "pending") {
      try {
        const sources = await this.ks.rawLs(knowledgeId);
        totalSources = sources.length;
        pendingSources = sources.filter((source) => source.status !== "ingested").length;
      } catch {
        // 进度是增强信号：raw/ls 失败不拖垮页面清单
      }
    }
    return {
      status: wiki.status,
      items,
      pageCount: wiki.page_count,
      summary: this.wikiContentSummary(wiki),
      updatedAt: wiki.last_sync_at ?? wiki.updated_at ?? null,
      pendingSources,
      totalSources,
    };
  }

  /** KS 内容摘要（ingest 成功后 LLM 生成）；创建时 registry 写的身份卡不算概览，不透出。 */
  private wikiContentSummary(wiki: KsWikiDetail): string | null {
    return wiki.summary && !wiki.summary.endsWith("的资料空间") ? wiki.summary : null;
  }

  /**
   * wiki 清单行的价值信号（页面数/内容摘要/最近同步），Wiki 应用左栏排序展示用。
   * KS 不可达或单行失败时字段全 null——清单不因个别 wiki 拖垮。
   */
  async wikiMeta(knowledgeId: string): Promise<{
    pageCount: number | null;
    summary: string | null;
    updatedAt: string | null;
  }> {
    try {
      const wiki = await this.ks.getWiki(knowledgeId);
      if (!wiki) return { pageCount: null, summary: null, updatedAt: null };
      return {
        pageCount: wiki.page_count,
        summary: this.wikiContentSummary(wiki),
        updatedAt: wiki.last_sync_at ?? wiki.updated_at ?? null,
      };
    } catch {
      return { pageCount: null, summary: null, updatedAt: null };
    }
  }

  /**
   * 手动重试构建（status=failed 的 Room wiki）：重新触发 KS ingest。
   * await 触发结果（202 即受理）：busy/失败直接抛给客户端，别让
   * fire-and-forget 把失败吞掉——客户端拿不到错误就无法提示。
   */
  async retryRoomWikiIngest(roomId: string): Promise<{ ok: true }> {
    const knowledgeId = this.resolveRoomWikiId(roomId);
    if (!knowledgeId) throw new Error("room has no wiki");
    await this.ks.ingest(knowledgeId);
    return { ok: true };
  }

  /** 读单页 Markdown 全文（ref = page/ls 的 path）；无 wiki 或页面缺失返回 null。 */
  async readRoomWikiPage(roomId: string, ref: string): Promise<string | null> {
    const knowledgeId = this.resolveRoomWikiId(roomId);
    if (!knowledgeId) return null;
    const item = await this.ks.readPage(knowledgeId, ref);
    if (!item || item.not_found) return null;
    return item.content ?? "";
  }

  /**
   * 项目工作底稿的写入口：按文件名覆盖写进项目 Room 的 wiki，等构建结束再返回。
   * 与导入的资料走同一条 raw/write → ingest 链路，文件名由调用方固定（前缀区分底稿）。
   * 同一份底稿重写时同名覆盖，引擎会把旧版本换掉。
   */
  async writeRoomWikiSource(roomId: string, filename: string, markdown: string): Promise<{ knowledgeId: string }> {
    if (!this.config.roomWikisEnabled) throw new Error("room wiki is disabled");
    const knowledgeId = await this.registry.ensureWikiForRoom(roomId);
    await this.ks.rawWrite(knowledgeId, [{ filename, content: markdown }]);
    await this.ks.ingest(knowledgeId);
    await this.waitUntilSettled(knowledgeId);
    return { knowledgeId };
  }

  /**
   * Room wiki 的内链图谱（页面=节点、md 内链=边）：逐页 readPage 后在网关侧
   * 派生。无 wiki / KS 不可达返回空图（图谱是增强视图，不阻塞浏览）。
   */
  async wikiGraph(roomId: string): Promise<{
    nodes: Array<{ id: string; title: string; path: string; inLinks: number }>;
    edges: Array<{ source: string; target: string }>;
  }> {
    const knowledgeId = this.resolveRoomWikiId(roomId);
    if (!knowledgeId) return { nodes: [], edges: [] };
    // getWiki/listPages 失败直接抛（KS 瞬时故障 → 500）：返回空图会被
    // 客户端当「无内链」缓存住，一次抖动 = 图谱永远空白。
    const wiki = await this.ks.getWiki(knowledgeId);
    if (!wiki) return { nodes: [], edges: [] };
    const items = (await this.ks.listPages(knowledgeId)).slice(0, WIKI_GRAPH_MAX_PAGES);
    const contents = new Map<string, string | null>();
    for (const item of items) {
      try {
        const page = await this.ks.readPage(knowledgeId, item.path);
        contents.set(item.id, page && !page.not_found ? page.content ?? "" : null);
      } catch {
        contents.set(item.id, null); // 单页失败不拖垮整图
      }
    }
    return buildWikiGraph(items, contents);
  }

  /**
   * Room 的上传文件清单（资料单一查询面，file 部分），双源并集后取每
   * file_id 最新一条：
   * a. primary_room_id = roomId 的决策——入口/规则/手动挂载/主 Room
   *    （分量最高晋升实体）回填的归属；
   * b. 房间实体链接派生——多对多沉淀下 mention 链接的文件同样落在
   *    本 Room，primary_room_id 只记主房，不看链接会漏。
   * 弱实体期（无已晋升链接）的文件不在任何 Room 名下。
   * 目录侧额外带版本诚实度字段：versionNo = 该 entry 的 max(versionNo)，
   * updatedAt = 最新版本的 createdAt；legacy 无版本链 → null / 元数据时间，
   * 绝不伪造成 v1。
   */
  listRoomFiles(roomId: string): Array<{
    id: string;
    originalName: string;
    bytes: number;
    title: string | null;
    status: string;
    decidedBy: string | null;
    confidence: number | null;
    sourceKind: string;
    uploadedAt: Date;
    /** 最新版本号；无版本链（legacy uploaded_files）为 null。 */
    versionNo: number | null;
    /** 最新版本时间；无版本链回落文件元数据时间。 */
    updatedAt: Date;
  }> {
    roomId = this.canonicalRoomId(roomId);
    const decisions = this.db.select().from(routeDecisions)
      .where(and(eq(routeDecisions.sourceKind, "file"), eq(routeDecisions.primaryRoomId, roomId)))
      .orderBy(desc(routeDecisions.createdAt))
      .all();
    const latestBySource = new Map<string, typeof decisions[number]>();
    for (const decision of decisions) {
      if (!latestBySource.has(decision.sourceId)) latestBySource.set(decision.sourceId, decision);
    }

    // b 源：房间户口实体的文件链接 → 各源最新决策（存在性并入，不覆盖 a 源）
    const room = this.db.select({ entityId: rooms.entityId }).from(rooms)
      .where(eq(rooms.id, roomId)).get();
    if (room?.entityId) {
      const linkSources = this.entityRegistry.linksOfEntity(room.entityId)
        .filter((link) => link.sourceKind === "file");
      const seen = new Set<string>();
      for (const link of linkSources) {
        if (seen.has(link.sourceId)) continue;
        seen.add(link.sourceId);
        const decision = this.db.select().from(routeDecisions)
          .where(and(
            eq(routeDecisions.sourceKind, "file"),
            eq(routeDecisions.sourceId, link.sourceId),
          ))
          .orderBy(desc(routeDecisions.createdAt))
          .get();
        // 覆盖写入：链接派生取的是该源真·最新决策（a 源按 primary_room_id
        // 过滤出的行可能早被重路由取代）
        if (decision) latestBySource.set(decision.sourceId, decision);
      }
    }

    const wanted = [...latestBySource.values()];
    if (wanted.length === 0) return [];
    // 元信息双轨：统一导入管线（/v1/file-imports）只写 file_entries 目录，
    // uploaded_files 仅为遗留字节通道；先旧表后目录表补齐，两边都缺才算不存在
    type FileMeta = {
      originalName: string;
      bytes: number;
      uploadedAt: Date;
      updatedAt: Date;
      versionNo: number | null;
      sourceKind: string;
    };
    const fileMetaById = new Map<string, FileMeta>();
    const sourceIds = wanted.map((decision) => decision.sourceId);
    for (const row of this.db.select().from(uploadedFiles)
      .where(inArray(uploadedFiles.id, sourceIds)).all()) {
      // legacy 通道只有单条字节记录、无版本链：versionNo 留 null
      fileMetaById.set(row.id, {
        originalName: row.originalName,
        bytes: row.bytes,
        uploadedAt: row.createdAt,
        updatedAt: row.updatedAt,
        versionNo: null,
        sourceKind: "legacy-upload",
      });
    }
    const missingIds = sourceIds.filter((id) => !fileMetaById.has(id));
    if (missingIds.length > 0) {
      const catalogRows = this.db.select({
        id: fileEntries.id,
        originalName: fileEntries.originalName,
        bytes: fileBlobs.byteSize,
        createdAt: fileEntries.createdAt,
        sourceKind: fileEntries.sourceKind,
      }).from(fileEntries)
        .leftJoin(fileVersions, eq(fileEntries.currentVersionId, fileVersions.id))
        .leftJoin(fileBlobs, eq(fileVersions.contentHash, fileBlobs.contentHash))
        .where(and(inArray(fileEntries.id, missingIds), isNull(fileEntries.deletedAt)))
        .all();
      // 目录侧版本链：取每个 entry 的 max(versionNo) 与那条版本的 createdAt
      const latestVersionByEntry = new Map<string, { versionNo: number; createdAt: Date }>();
      for (const row of this.db.select({
        fileEntryId: fileVersions.fileEntryId,
        versionNo: fileVersions.versionNo,
        createdAt: fileVersions.createdAt,
      }).from(fileVersions)
        .where(inArray(fileVersions.fileEntryId, missingIds)).all()) {
        const latest = latestVersionByEntry.get(row.fileEntryId);
        if (!latest || row.versionNo > latest.versionNo) {
          latestVersionByEntry.set(row.fileEntryId, { versionNo: row.versionNo, createdAt: row.createdAt });
        }
      }
      for (const row of catalogRows) {
        const latest = latestVersionByEntry.get(row.id);
        fileMetaById.set(row.id, {
          originalName: row.originalName,
          bytes: row.bytes ?? 0,
          uploadedAt: row.createdAt,
          updatedAt: latest?.createdAt ?? row.createdAt,
          versionNo: latest?.versionNo ?? null,
          sourceKind: row.sourceKind,
        });
      }
    }
    return wanted
      .map((decision) => {
        const file = fileMetaById.get(decision.sourceId);
        if (!file) return null;
        return {
          id: decision.sourceId,
          originalName: file.originalName,
          bytes: file.bytes,
          title: decision.sourceTitle,
          status: decision.status,
          decidedBy: decision.decidedBy,
          confidence: decision.confidence ?? null,
          sourceKind: file.sourceKind,
          uploadedAt: file.uploadedAt,
          versionNo: file.versionNo,
          updatedAt: file.updatedAt,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }

  /** 文件当前解析产物的 markdown（预览用）；无文件或未解析返回 null。 */
  readFileMarkdown(fileId: string): string | null {
    // 双轨：目录文件（统一导入管线）走 catalog 解析产物
    if (this.files.isCatalogEntry(fileId)) return this.files.catalogMarkdownOf(fileId);
    return this.files.markdownOf(fileId);
  }

  /** 文件本体的绝对路径（主进程 reveal/open 用）；无文件返回 null。 */
  fileStoragePath(fileId: string): string | null {
    if (this.files.isCatalogEntry(fileId)) return this.files.catalogStoragePathOf(fileId);
    return this.files.storagePathOf(fileId);
  }

  // ───────────────────────── 文档事件入口（① 层） ─────────────────────────

  /** documents 模块事件回调：committed/updated 触发防抖入队，deleted 触发清理。 */
  handleDocumentEvent(event: DocumentEvent): void {
    if (!this.config.roomWikisEnabled) return;
    switch (event.type) {
      case "document.changed": {
        const document = (event.payload as { document?: RoomDocument }).document;
        if (document && document.version > 0) this.scheduleIngest(document);
        break;
      }
      case "document.deleted": {
        const schedule = this.pendingSchedules.get(event.documentId);
        if (schedule) {
          clearTimeout(schedule.timer);
          this.pendingSchedules.delete(event.documentId);
        }
        this.enqueueCleanup("everroom-doc", event.documentId);
        break;
      }
      default:
        break;
    }
  }

  /**
   * 防抖（plan §5.1）：同一文档窗口内多次 commit/save 只入队最后一次。
   * 版本单调性兜底：低版本事件不重置已排定的更高版本。
   */
  private scheduleIngest(document: RoomDocument): void {
    const existing = this.pendingSchedules.get(document.id);
    if (existing && document.version <= existing.version) return;
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      this.pendingSchedules.delete(document.id);
      this.enqueueFromDocument(document.id);
    }, this.config.ingestDebounceMs);
    timer.unref();
    this.pendingSchedules.set(document.id, { timer, version: document.version });
  }

  /**
   * 产物跨 Room 移动后的知识侧同步（documents 模块 document.moved 钩子）：
   * 迁移来源成员关系、实体提及与事实投影，改写历史路由决策指向目标房（避免
   * 启动回填把旧房归属复活），重算 Room 关系图、重排搜索索引并触发两房概览再生。
   * 只做投影搬运，不复制文档本体。
   */
  handleDocumentMoved(input: { documentId: string; fromRoomId: string; toRoomId: string }): void {
    const { documentId, fromRoomId, toRoomId } = input;
    if (!documentId || !fromRoomId || !toRoomId || fromRoomId === toRoomId) return;
    let movedMemberships = 0;
    try {
      this.db.transaction((tx) => {
        const now = new Date();
        // 1) 来源成员关系：目标已有则折叠版本/权重，否则整行改挂。
        const sourceMemberships = tx.select().from(roomSourceMemberships).where(and(
          eq(roomSourceMemberships.roomId, fromRoomId),
          eq(roomSourceMemberships.sourceKind, "everroom-doc"),
          eq(roomSourceMemberships.sourceId, documentId),
        )).all();
        const targetMembership = tx.select().from(roomSourceMemberships).where(and(
          eq(roomSourceMemberships.roomId, toRoomId),
          eq(roomSourceMemberships.sourceKind, "everroom-doc"),
          eq(roomSourceMemberships.sourceId, documentId),
        )).get();
        for (const row of sourceMemberships) {
          movedMemberships += 1;
          if (targetMembership) {
            tx.update(roomSourceMemberships).set({
              sourceVersion: Math.max(targetMembership.sourceVersion, row.sourceVersion),
              sourceTitle: row.sourceTitle ?? targetMembership.sourceTitle,
              effectiveWeight: Math.max(targetMembership.effectiveWeight, row.effectiveWeight),
              trusted: targetMembership.trusted || row.trusted,
              entityIndexed: targetMembership.entityIndexed || row.entityIndexed,
              updatedAt: now,
            }).where(eq(roomSourceMemberships.id, targetMembership.id)).run();
            tx.delete(roomSourceMemberships).where(eq(roomSourceMemberships.id, row.id)).run();
          } else {
            tx.update(roomSourceMemberships).set({ roomId: toRoomId, updatedAt: now })
              .where(eq(roomSourceMemberships.id, row.id)).run();
          }
        }

        // 2) 实体提及：按 (room, entity, source) 唯一键折叠。
        for (const mention of tx.select().from(roomEntityMentions).where(and(
          eq(roomEntityMentions.roomId, fromRoomId),
          eq(roomEntityMentions.sourceKind, "everroom-doc"),
          eq(roomEntityMentions.sourceId, documentId),
        )).all()) {
          const existing = tx.select().from(roomEntityMentions).where(and(
            eq(roomEntityMentions.roomId, toRoomId),
            eq(roomEntityMentions.entityId, mention.entityId),
            eq(roomEntityMentions.sourceKind, "everroom-doc"),
            eq(roomEntityMentions.sourceId, documentId),
          )).get();
          if (existing) {
            tx.update(roomEntityMentions).set({
              sourceVersion: Math.max(existing.sourceVersion, mention.sourceVersion),
              salience: Math.max(existing.salience, mention.salience),
              relevanceFactor: Math.max(existing.relevanceFactor, mention.relevanceFactor),
              trusted: existing.trusted || mention.trusted,
              evidence: existing.evidence ?? mention.evidence,
              updatedAt: now,
            }).where(eq(roomEntityMentions.id, existing.id)).run();
            tx.delete(roomEntityMentions).where(eq(roomEntityMentions.id, mention.id)).run();
          } else {
            tx.update(roomEntityMentions).set({ roomId: toRoomId, updatedAt: now })
              .where(eq(roomEntityMentions.id, mention.id)).run();
          }
        }

        // 3) 事实记忆：按 (room, source, factId) 唯一键折叠。
        for (const fact of tx.select().from(roomEntityFacts).where(and(
          eq(roomEntityFacts.roomId, fromRoomId),
          eq(roomEntityFacts.sourceKind, "everroom-doc"),
          eq(roomEntityFacts.sourceId, documentId),
        )).all()) {
          const existing = tx.select().from(roomEntityFacts).where(and(
            eq(roomEntityFacts.roomId, toRoomId),
            eq(roomEntityFacts.sourceKind, "everroom-doc"),
            eq(roomEntityFacts.sourceId, documentId),
            eq(roomEntityFacts.factId, fact.factId),
          )).get();
          if (existing) {
            tx.update(roomEntityFacts).set({
              sourceVersion: Math.max(existing.sourceVersion, fact.sourceVersion),
              updatedAt: now,
            }).where(eq(roomEntityFacts.id, existing.id)).run();
            tx.delete(roomEntityFacts).where(eq(roomEntityFacts.id, fact.id)).run();
          } else {
            tx.update(roomEntityFacts).set({ roomId: toRoomId, updatedAt: now })
              .where(eq(roomEntityFacts.id, fact.id)).run();
          }
        }

        // 4) 历史路由决策改指目标房：启动/实体合并后的 rebuildFromFacts 只认
        //    最新决策，若仍记旧房会把已移动的文档重新投影回旧房（记忆复活）。
        for (const decision of tx.select().from(routeDecisions).where(and(
          eq(routeDecisions.sourceKind, "everroom-doc"),
          eq(routeDecisions.sourceId, documentId),
        )).all()) {
          if (decision.status === "reverted") continue;
          const evidence = decision.evidence && typeof decision.evidence === "object"
            ? { ...(decision.evidence as Record<string, unknown>) }
            : {};
          evidence.rooms = [{ roomId: toRoomId }];
          evidence.linkOnlyRooms = [];
          tx.update(routeDecisions).set({
            primaryRoomId: toRoomId,
            linkedRoomIds: [],
            evidence,
            updatedAt: now,
          }).where(eq(routeDecisions.id, decision.id)).run();
        }
      });
    } catch (error) {
      this.logger.warn(
        { event: "knowledge.document-move.failed", documentId, fromRoomId, toRoomId, error },
        "document move knowledge sync failed",
      );
    }

    try {
      if (movedMemberships === 0) this.relationRegistry.rebuildFromFacts();
      else this.relationRegistry.recomputeAll();
    } catch (error) {
      this.logger.warn({ event: "knowledge.document-move.relations", documentId, error }, "relation recompute failed");
    }
    enqueueSearchIndex(this.db, { itemType: "document", refId: documentId, priority: "high" });
    this.roomOverviewRefreshTrigger?.([fromRoomId, toRoomId], "document-moved");
    this.logger.info(
      { event: "knowledge.document-moved", documentId, fromRoomId, toRoomId, movedMemberships },
      "document moved between rooms",
    );
  }

  /** 手动"立即沉淀"入口（REST route/manual）：绕过防抖直接入队。 */
  routeDocumentNow(documentId: string): { queued: boolean; roomId: string | null } {
    const target = this.getDocumentWithRoom(documentId);
    if (!target) return { queued: false, roomId: null };
    this.enqueueFromDocument(documentId);
    return { queued: true, roomId: target.roomId };
  }

  /**
   * 统一 ingest 的文档扇出入口：实体 router 开启时提交完整信封；关闭时
   * 使用 documents -> room_doc_links 的权威归属，直接进入该 Room。
   */
  submitCommittedDocument(input: {
    documentId: string;
    sourceVersion: number;
    title: string;
    markdown: string;
    occurredAt?: string;
  }): { queued: boolean; jobId: string } {
    if (this.config.routerEnabled) {
      return this.submitEnvelope({
        sourceKind: "everroom-doc",
        sourceId: input.documentId,
        sourceVersion: input.sourceVersion,
        title: input.title,
        markdown: input.markdown,
        ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      });
    }
    const target = this.getDocumentWithRoom(input.documentId);
    if (!target || target.document.version !== input.sourceVersion) {
      throw new Error(`committed document ${input.documentId}@${input.sourceVersion} has no current Room`);
    }
    return { queued: true, jobId: this.enqueueEntryIngest(target.document, target.roomId) };
  }

  private getDocumentWithRoom(documentId: string): { document: RoomDocument; roomId: string } | null {
    // 回收站文档视同不存在：软删除后不再进入路由/抽取（恢复时 lifecycle 会
    // 重发 document.changed 重新入队），避免已删文档被重新投影。
    const row = this.db.select({ document: documents, roomId: roomDocumentLinks.roomId })
      .from(documents)
      .innerJoin(roomDocumentLinks, eq(roomDocumentLinks.documentId, documents.id))
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .orderBy(asc(roomDocumentLinks.linkedAt))
      .get();
    if (!row) return null;
    return { document: this.toRoomDocument(row.document, row.roomId), roomId: row.roomId };
  }

  private getDocument(documentId: string): RoomDocument | null {
    // 同上：回收站文档对抽取管线不可见（job 兜底抽取/信封还原都会据此跳过）。
    const row = this.db.select().from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt))).get();
    if (!row) return null;
    return this.toRoomDocument(row, null);
  }

  /**
   * @param roomId 文档的 Room 语境：执行/路由时由调用方指定（信封 frontmatter
   *   的 room 字段写目标 Room）；无链接语境时置空串，不虚构归属。
   */
  private toRoomDocument(row: typeof documents.$inferSelect, roomId: string | null): RoomDocument {
    return {
      id: row.id,
      roomId: roomId ?? "",
      title: row.title,
      contentJson: row.contentJson as RoomDocument["contentJson"],
      contentSchemaVersion: row.contentSchemaVersion,
      version: row.version,
      status: row.status,
      origin: row.origin,
      activeTransactionId: row.activeTransactionId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** 防抖到点 / 手动触发：按 router 开关走瀑布或 M0 直连。 */
  private enqueueFromDocument(documentId: string): string | null {
    const target = this.getDocumentWithRoom(documentId);
    if (!target) return null;
    if (this.config.routerEnabled) {
      const payload: RouteJobPayload = {
        sourceKind: "everroom-doc",
        sourceId: target.document.id,
        sourceVersion: target.document.version,
      };
      const jobId = this.insertJob(ROUTE_JOB_TYPE, payload);
      this.wake();
      return jobId;
    }
    return this.enqueueEntryIngest(target.document, target.roomId);
  }

  /** M0 路径（router 关闭）：① 入口决策 + ingest job 一步到位。 */
  private enqueueEntryIngest(document: RoomDocument, roomId: string): string {
    const decisionId = randomUUID();
    this.db.insert(routeDecisions).values({
      id: decisionId,
      sourceKind: "everroom-doc",
      sourceId: document.id,
      sourceVersion: document.version,
      primaryRoomId: roomId,
      confidence: 1,
      decidedBy: "entry",
      reason: "文档创建于该 Room（入口确定性）",
      status: "auto",
      createdAt: new Date(),
      updatedAt: new Date(),
    }).run();
    const payload: IngestJobPayload = {
      sourceKind: "everroom-doc",
      sourceId: document.id,
      sourceVersion: document.version,
      roomId,
      decisionId,
    };
    const jobId = this.insertJob(INGEST_JOB_TYPE, payload);
    this.wake();
    return jobId;
  }

  /**
   * Room 户口兜底注册（时序竞争修复）：手动新建的 Room 先落在 context_rooms
   * （网关直建），rooms 行要等渲染端 syncKnowledgeRooms 异步上报。若导入抢在
   * 上报前，显式归属会被「查无此房」丢弃、异步路由落瀑布做实体抽取。这里查
   * rooms 无存活行时从 context_rooms 兜底补一行（含户口实体种子化，ED4 同
   * 语义）。刻意不走 upsertRoom：不带 recomputeAll/重复索引/搜索索引等重副
   * 作用——渲染端稍后的上报会幂等覆盖，这里只求归属链路可用。
   * 返回存活 roomId；房间不存在（或已软删/已合并到别房）返回 null。
   */
  private ensureRoomRegistered(roomId: string): string | null {
    const trimmed = roomId.trim();
    if (!trimmed) return null;
    const living = this.db.select({
      id: rooms.id,
      deletedAt: rooms.deletedAt,
      lifecycle: rooms.lifecycle,
      mergedIntoRoomId: rooms.mergedIntoRoomId,
    })
      .from(rooms).where(eq(rooms.id, trimmed)).get();
    if (living) {
      if (living.lifecycle === "active" && !living.deletedAt) return living.id;
      // 合并态跟随 canonical 目标；其余（软删等）不可用
      const canonical = this.canonicalRoomId(trimmed);
      return canonical !== trimmed ? this.ensureRoomRegistered(canonical) : null;
    }
    // context_rooms 兜底（手动新建未上报的窗口期）
    const context = this.db.select({ id: contextRooms.id, title: contextRooms.title, kind: contextRooms.kind })
      .from(contextRooms)
      .where(and(eq(contextRooms.id, trimmed), isNull(contextRooms.deletedAt), eq(contextRooms.lifecycle, "active")))
      .get();
    if (!context) return null;
    const now = new Date();
    this.db.insert(rooms).values({
      id: context.id,
      title: context.title.trim().slice(0, 120) || context.id,
      kind: context.kind?.trim() || "议题",
      origin: "user",
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing().run();
    // ED4：户口实体种子化（幂等；失败不阻断——归属决策本身不依赖它）
    try {
      const seeded = this.entityRegistry.seedRoomEntity({
        id: context.id,
        title: context.title.trim().slice(0, 120) || context.id,
        kind: context.kind?.trim() || "议题",
      });
      // FA 关系端点回填：渲染器上报 Room 与手动建 Room 同源（backfill 路径）
      if (seeded) {
        try { this.faRelations.backfillRoomIds(seeded.id, context.id); } catch { /* best-effort */ }
      }
    } catch {
      // best-effort：上报路径会重试种子化
    }
    this.logger.info(
      { event: "knowledge.room.backfill_registered", roomId: context.id },
      "room backfilled from context_rooms before renderer sync",
    );
    return context.id;
  }

  /**
   * 显式 roomId 导入的入口决策（同步落库）：Room 文件清单读侧只认
   * route_decisions，而常规链路（file.ingest job → route job）是异步的，
   * router 关闭时甚至整单拒绝——导入方拿到 202 时归属尚不存在，Room 里
   * 看不到刚进的文件。这里在导入请求内先落一条 entry 决策保底；router
   * 稍后的同名决策 latest-wins，语义不变（entry 本就确定性直连）。
   */
  recordImportRoomDecision(input: { fileEntryId: string; roomId: string; sourceTitle: string }): void {
    const room = this.ensureRoomRegistered(input.roomId);
    if (!room) return;
    this.db.insert(routeDecisions).values({
      id: randomUUID(),
      sourceKind: "file",
      sourceId: input.fileEntryId,
      sourceVersion: 1,
      sourceTitle: input.sourceTitle,
      primaryRoomId: room,
      decidedBy: "entry",
      confidence: 1,
      reason: "导入时显式指定 Room（入口确定性）",
      status: "auto",
      createdAt: new Date(),
      updatedAt: new Date(),
    }).run();
  }

  /**
   * 外部信封入口（route/manual 全量信封）：router 必须开启。
   */
  submitEnvelope(input: {
    sourceKind: SourceKind;
    title: string;
    markdown: string;
    occurredAt?: string;
    entrySignals?: DocEnvelope["entrySignals"];
    sourceId?: string;
    sourceVersion?: number;
    entryRoomId?: string;
  }): { queued: boolean; jobId: string } {
    const payload: RouteJobPayload = {
      sourceKind: input.sourceKind,
      sourceId: input.sourceId ?? `ext-${randomUUID().slice(0, 12)}`,
      sourceVersion: input.sourceVersion ?? 1,
      ...(input.entryRoomId ? { entryRoomId: input.entryRoomId } : {}),
      envelope: {
        title: input.title,
        markdown: input.markdown,
        ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
        ...(input.entrySignals ? { entrySignals: input.entrySignals } : {}),
      },
    };
    const jobId = this.insertJob(ROUTE_JOB_TYPE, payload);
    this.wake();
    return { queued: true, jobId };
  }

  /**
   * 上传文件入口（用户主路径：拖个文件进来 → 抽取实体 → 弱实体累积）。
   * 四道判重闸门的前两道在此：闸1 同名同内容 → 全跳过（零成本）；
   * 同名新内容 → 版本更新（同 sourceId，重新抽取解析——链接跟随实体走，
   * plan §4.6，不再"永久锁死第一个 Room"）。
   */
  async submitFileUpload(input: {
    filename: string;
    buffer: Buffer;
    occurredAt?: string;
    entrySignals?: DocEnvelope["entrySignals"];
  }): Promise<{ queued: boolean; sourceId: string; title: string; deduped: boolean }> {
    const converted = convertUploadedFile(input.filename, input.buffer);
    const sourceId = fileIdOf(input.filename);

    // 资产段经 modules/files（U9）：闸1 同名同内容 → 全跳过；同名新内容 →
    // 版本更新（身份不变）。存储完成后这里只做解析回填与路由入队。
    const uploaded = await this.files.upload({ filename: input.filename, buffer: input.buffer });
    if (uploaded.deduped) {
      // 闸1：同名且内容未变——不存、不解析、不入队（链接与归属必然没变）
      this.logger.info(
        { event: "knowledge.file.deduped", sourceId, filename: input.filename },
        "file re-upload with unchanged content skipped",
      );
      return { queued: false, sourceId, title: uploaded.originalName, deduped: true };
    }
    const parsedId = this.files.ensureParsed(uploaded.contentHash, converted.markdown);
    this.files.touchParsed(sourceId, parsedId);

    const sourceVersion = this.nextFileVersion(sourceId);
    this.submitEnvelope({
      sourceKind: "file",
      sourceId,
      sourceVersion,
      title: converted.title,
      markdown: converted.markdown,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      // 文件名进 ②b 规则信号（如 "发票-" 前缀规则）；用户显式传的字段优先
      entrySignals: {
        filenamePrefix: input.filename,
        ...(input.entrySignals ?? {}),
      },
    });
    this.logger.info(
      { event: "knowledge.file.uploaded", sourceId, filename: input.filename, bytes: input.buffer.byteLength, version: sourceVersion },
      uploaded.versionUpdated ? "file version updated for routing" : "file uploaded for routing",
    );
    return { queued: true, sourceId, title: converted.title, deduped: false };
  }

  /** file 的下一个版本号：取该源已有决策的最大 source_version + 1。 */
  nextFileVersion(sourceId: string): number {
    const rows = this.db.select({ sourceVersion: routeDecisions.sourceVersion })
      .from(routeDecisions)
      .where(and(eq(routeDecisions.sourceKind, "file"), eq(routeDecisions.sourceId, sourceId)))
      .orderBy(desc(routeDecisions.sourceVersion))
      .limit(1)
      .all();
    return (rows[0]?.sourceVersion ?? 0) + 1;
  }

  /**
   * 存量回填（一次性，gateway_metadata 打标）：旧随机 sourceId 的 file
   * 决策改写为确定性 ID，快照 markdown 补落 parsed、字节补落对象库，
   * 让既有资料进入新身份体系（重传即可被闸 1 认出）。
   */
  private async backfillUploadedFiles(): Promise<void> {
    const flag = this.db.select().from(gatewayMetadata)
      .where(eq(gatewayMetadata.key, "knowledge.files_backfill_v1")).get();
    if (flag) return;

    const rows = this.db.select({
      sourceId: routeDecisions.sourceId,
      sourceTitle: routeDecisions.sourceTitle,
      sourceMarkdown: routeDecisions.sourceMarkdown,
      createdAt: routeDecisions.createdAt,
    }).from(routeDecisions)
      .where(eq(routeDecisions.sourceKind, "file"))
      .orderBy(asc(routeDecisions.createdAt))
      .all();

    // 每个旧 sourceId 取最新一份快照（重传场景后写的覆盖先写的）
    const latestByLegacyId = new Map<string, { title: string; markdown: string }>();
    for (const row of rows) {
      if (!row.sourceTitle || row.sourceMarkdown == null) continue;
      latestByLegacyId.set(row.sourceId, { title: row.sourceTitle, markdown: row.sourceMarkdown });
    }

    let migrated = 0;
    for (const [legacyId, snapshot] of latestByLegacyId) {
      const originalName = /\.md$/i.test(snapshot.title) ? snapshot.title : `${snapshot.title}.md`;
      const registered = await this.files.registerBackfillFile({
        originalName,
        markdown: snapshot.markdown,
      });
      if (!registered) {
        this.logger.warn(
          { event: "knowledge.files.backfill_blob_failed", legacyId },
          "backfill blob write failed, row skipped",
        );
        continue;
      }
      this.db.update(routeDecisions)
        .set({ sourceId: registered.fileId, updatedAt: new Date() })
        .where(and(eq(routeDecisions.sourceKind, "file"), eq(routeDecisions.sourceId, legacyId)))
        .run();
      migrated += 1;
    }

    this.db.insert(gatewayMetadata).values({
      key: "knowledge.files_backfill_v1",
      value: JSON.stringify({ migrated, at: new Date().toISOString() }),
    }).onConflictDoNothing().run();
    if (migrated > 0) {
      this.logger.info(
        { event: "knowledge.files.backfilled", migrated },
        "legacy file decisions migrated to deterministic ids",
      );
    }
  }

  /**
   * 文件删除级联入口（modules/files 调用）：Room/wiki 侧清理——按落盘
   * 账本逐房 raw/rm + 决策回退（与 document.deleted 同款异步 job）。
   */
  requestFileCleanup(sourceId: string): void {
    this.requestSourceCleanup("file", sourceId);
  }

  /** 任意统一 ingest 来源的 Room/wiki 清理入口。 */
  requestSourceCleanup(sourceKind: SourceKind, sourceId: string): void {
    this.enqueueCleanup(sourceKind, sourceId);
  }

  /**
   * 批量版（连接器删除级联用）：一次查询去重既有 pending/running 清理 job，
   * 批内也去重，剩余整批插入——避免逐条 insertJob 的 O(n²) dedupe 扫描。
   */
  requestSourceCleanups(items: Array<{ sourceKind: SourceKind; sourceId: string }>): void {
    if (items.length === 0) return;
    const wanted = new Map<string, { sourceKind: SourceKind; sourceId: string }>();
    for (const item of items) wanted.set(`${item.sourceKind}:${item.sourceId}`, item);
    const active = this.db.select({ payload: jobs.payload }).from(jobs)
      .where(and(eq(jobs.type, CLEANUP_JOB_TYPE), inArray(jobs.status, ["pending", "running"])))
      .all();
    for (const row of active) {
      const payload = row.payload as CleanupJobPayload;
      if (payload && typeof payload === "object") wanted.delete(`${payload.sourceKind}:${payload.sourceId}`);
    }
    if (wanted.size === 0) return;
    this.db.insert(jobs).values([...wanted.values()].map((item) => ({
      id: randomUUID(),
      type: CLEANUP_JOB_TYPE,
      status: "pending" as const,
      payload: { sourceKind: item.sourceKind, sourceId: item.sourceId },
    }))).run();
    this.wake();
  }

  /** 文档永久删除后的可靠清理入口，由持久化 document outbox 调用。 */
  requestDocumentCleanup(documentId: string): void {
    this.enqueueCleanup("everroom-doc", documentId);
  }

  /**
   * 文档恢复后处理它还排着的知识清理（restore 场景）：
   * - pending 的还没执行，可以直接删掉；
   * - running 的不能安全打断（wiki 重 ingest 中途撤销，KS 侧会停在半截），
   *   给它打上 restoredAt 标记，runCleanupJob 执行到一半复查到就跳过。
   * 返回处理过的清理任务数。
   */
  restoreSourceCleanup(sourceKind: SourceKind, sourceId: string): number {
    const serializedPayload = JSON.stringify({ sourceKind, sourceId });
    const active = this.db.select({ id: jobs.id, status: jobs.status, payload: jobs.payload }).from(jobs)
      .where(and(eq(jobs.type, CLEANUP_JOB_TYPE), inArray(jobs.status, ["pending", "running"])))
      .all()
      .filter((job) => {
        const payload = job.payload as CleanupJobPayload | null;
        return payload && payload.restoredAt === undefined
          && JSON.stringify({ sourceKind: payload.sourceKind, sourceId: payload.sourceId }) === serializedPayload;
      });
    const now = Date.now();
    for (const job of active) {
      if (job.status === "pending") {
        this.db.delete(jobs).where(eq(jobs.id, job.id)).run();
      } else {
        const payload = job.payload as CleanupJobPayload;
        this.db.update(jobs)
          .set({ payload: { ...payload, restoredAt: now }, updatedAt: new Date(now) })
          .where(eq(jobs.id, job.id)).run();
      }
    }
    if (active.length > 0) {
      this.logger.info(
        { event: "knowledge.cleanup.restored", sourceKind, sourceId, count: active.length },
        "document cleanup cancelled or marked by restore",
      );
    }
    return active.length;
  }

  /** 站内文档在清理执行到一半时是否已被恢复（runCleanupJob 在每个阶段前复查）。 */
  private documentRestoredSince(documentId: string): boolean {
    const row = this.db.select({ deletedAt: documents.deletedAt }).from(documents)
      .where(eq(documents.id, documentId)).get();
    return row?.deletedAt === null;
  }

  private enqueueCleanup(sourceKind: SourceKind, sourceId: string): void {
    const payload: CleanupJobPayload = { sourceKind, sourceId };
    this.insertJob(CLEANUP_JOB_TYPE, payload);
    this.wake();
  }

  private insertJob(
    type: string,
    payload: IngestJobPayload | RouteJobPayload | CleanupJobPayload | PromoteJobPayload | RelationIndexJobPayload,
    result?: Record<string, unknown>,
  ): string {
    if (type !== PROMOTE_JOB_TYPE) {
      const serializedPayload = JSON.stringify(payload);
      const existing = this.db.select({ id: jobs.id, payload: jobs.payload }).from(jobs)
        .where(and(eq(jobs.type, type), inArray(jobs.status, ["pending", "running"])))
        .orderBy(asc(jobs.createdAt))
        .all()
        .find((job) => JSON.stringify(job.payload) === serializedPayload);
      if (existing) {
        this.logger.info(
          { event: "knowledge.job.reused", jobId: existing.id, type },
          `knowledge job already active: ${type}`,
        );
        return existing.id;
      }
    }
    const id = randomUUID();
    this.db.insert(jobs).values({ id, type, status: "pending", payload, ...(result ? { result } : {}) }).run();
    this.logger.info({ event: "knowledge.job.enqueued", jobId: id, type }, `knowledge job enqueued: ${type}`);
    return id;
  }

  private wake(): void {
    this.drainRequested = true;
    this.promotionDrainRequested = true;
    if (this.nextUnmatchedSweepAt === undefined || Date.now() >= this.nextUnmatchedSweepAt) {
      this.nextUnmatchedSweepAt = Date.now() + UNMATCHED_SWEEP_INTERVAL_MS;
      this.sweepExpiredUnmatched();
    }
    void this.drain();
    void this.drainPromotions();
  }

  // ───────────────────────── worker（plan §5.3 + §4.4 晋升） ─────────────────────────

  private drain(): Promise<void> {
    if (this.draining) {
      this.drainRequested = true;
      return this.drainInFlight ?? Promise.resolve();
    }
    this.draining = true;
    this.drainInFlight = this.runDrainLoop().finally(() => {
      this.draining = false;
      this.drainInFlight = null;
    });
    return this.drainInFlight;
  }

  private async runDrainLoop(): Promise<void> {
    try {
      do {
        this.drainRequested = false;
        for (;;) {
          if (this.stopped) return;
          const candidate = this.nextRunnableJob();
          if (!candidate) break;
          await this.processJob(candidate.job, candidate.lockKey);
        }
      } while (this.drainRequested && !this.stopped);
    } catch (error) {
      this.logger.error(
        { event: "knowledge.worker.error", error: error instanceof Error ? error.message : String(error) },
        "knowledge worker drain failed",
      );
    }
  }

  /**
   * 每完成一项后重新取队，使新产生的 Room 资料任务可以优先于历史连接器
   * route backlog 执行，而不是沿用 worker 启动时的一次性队列快照。
   */
  private nextRunnableJob(): { job: typeof jobs.$inferSelect; lockKey: string | null } | null {
    const candidates = this.db.select().from(jobs)
      .where(and(
        eq(jobs.status, "pending"),
        inArray(jobs.type, [INGEST_JOB_TYPE, ROUTE_JOB_TYPE, CLEANUP_JOB_TYPE, ROOM_RELATION_INDEX_JOB_TYPE]),
      ))
      // Room 的资料沉淀和清理先于连接器批量路由，缩短新 Room 可用时间。
      .orderBy(
        sql`case when ${jobs.type} = ${INGEST_JOB_TYPE} then 0 when ${jobs.type} = ${CLEANUP_JOB_TYPE} then 1 when ${jobs.type} = ${ROOM_RELATION_INDEX_JOB_TYPE} then 2 else 3 end`,
        asc(jobs.createdAt),
      )
      .limit(100)
      .all();
    const now = Date.now();
    for (const job of candidates) {
      const retryAt = this.retryAfter.get(job.id);
      if (retryAt && retryAt > now) continue;
      const lockKey = this.lockKeyOf(job);
      if (lockKey && this.busyRoomKeys.has(lockKey)) continue;
      return { job, lockKey };
    }
    return null;
  }

  /**
   * 用户触发的 Room 创建使用独立 worker。知识服务处理某个大 Wiki 时，
   * 创建任务仍可完成实体登记和 Room 落库，不被 route/ingest 的网络等待阻塞。
   */
  private drainPromotions(): Promise<void> {
    if (this.promotionDraining) {
      this.promotionDrainRequested = true;
      return this.promotionDrainInFlight ?? Promise.resolve();
    }
    this.promotionDraining = true;
    this.promotionDrainInFlight = this.runPromotionDrainLoop().finally(() => {
      this.promotionDraining = false;
      this.promotionDrainInFlight = null;
    });
    return this.promotionDrainInFlight;
  }

  private async runPromotionDrainLoop(): Promise<void> {
    try {
      do {
        this.promotionDrainRequested = false;
        for (;;) {
          if (this.stopped) return;
          const candidate = this.nextRunnablePromotion();
          if (!candidate) break;
          await this.processJob(candidate.job, candidate.lockKey);
        }
      } while (this.promotionDrainRequested && !this.stopped);
    } catch (error) {
      this.logger.error(
        { event: "knowledge.promotion_worker.error", error: error instanceof Error ? error.message : String(error) },
        "knowledge promotion worker drain failed",
      );
    }
  }

  private nextRunnablePromotion(): { job: typeof jobs.$inferSelect; lockKey: string | null } | null {
    const candidates = this.db.select().from(jobs)
      .where(and(eq(jobs.status, "pending"), eq(jobs.type, PROMOTE_JOB_TYPE)))
      .orderBy(asc(jobs.createdAt))
      .limit(100)
      .all();
    const now = Date.now();
    for (const job of candidates) {
      const retryAt = this.retryAfter.get(job.id);
      if (retryAt && retryAt > now) continue;
      const lockKey = this.lockKeyOf(job);
      if (lockKey && this.busyRoomKeys.has(lockKey)) continue;
      return { job, lockKey };
    }
    return null;
  }

  /**
   * 串行锁键：ingest 用 roomId（wiki 1:1 Room）、promote 用 entity:
   * （晋升与增量 ingest 都写同一 wiki）；route/cleanup 无锁。
   */
  private lockKeyOf(job: typeof jobs.$inferSelect): string | null {
    if (job.type === INGEST_JOB_TYPE) {
      return (job.payload as IngestJobPayload).roomId;
    }
    if (job.type === PROMOTE_JOB_TYPE) {
      return `entity:${(job.payload as PromoteJobPayload).entityId}`;
    }
    return null;
  }

  private async processJob(job: typeof jobs.$inferSelect, lockKey: string | null): Promise<void> {
    if (lockKey) this.busyRoomKeys.add(lockKey);
    this.db.update(jobs).set({
      status: "running",
      ...(job.type === PROMOTE_JOB_TYPE ? {
        result: { stage: "checking_identity", message: "正在确认实体身份", current: 1, total: 5 },
      } : {}),
      updatedAt: new Date(),
    })
      .where(eq(jobs.id, job.id)).run();
    try {
      if (job.type === INGEST_JOB_TYPE) {
        await this.runIngestJob(job.payload as IngestJobPayload);
      } else if (job.type === ROUTE_JOB_TYPE) {
        await this.runRouteJob(job.payload as RouteJobPayload);
      } else if (job.type === ROOM_RELATION_INDEX_JOB_TYPE) {
        await this.runRelationIndexJob(job.payload as RelationIndexJobPayload);
      } else if (job.type === PROMOTE_JOB_TYPE) {
        await this.runPromotionJob(job.id, job.payload as PromoteJobPayload);
      } else {
        await this.runCleanupJob(job.payload as CleanupJobPayload);
      }
      this.db.update(jobs).set({
        status: "completed",
        ...(job.type === PROMOTE_JOB_TYPE ? {
          result: {
            ...((this.db.select({ result: jobs.result }).from(jobs).where(eq(jobs.id, job.id)).get()?.result ?? {}) as Record<string, unknown>),
            stage: "completed",
            message: "Room 已创建，关联资料将在后台继续导入",
          },
        } : {}),
        updatedAt: new Date(),
      }).where(eq(jobs.id, job.id)).run();
      this.retryAfter.delete(job.id);
      this.transientAttempts.delete(job.id);
      this.roomDuplicateIndexTrigger?.();
    } catch (error) {
      if (error instanceof KsBusyError) {
        // 409 busy：回 pending 退避重试（per-wiki 串行约束的来源）。
        this.db.update(jobs).set({ status: "pending", updatedAt: new Date() }).where(eq(jobs.id, job.id)).run();
        if (job.type === PROMOTE_JOB_TYPE) {
          this.setPromotionProgress(job.id, "queued", "知识服务正忙，稍后继续");
        }
        this.retryAfter.set(job.id, Date.now() + BUSY_RETRY_DELAY_MS);
      } else {
        const attempts = (this.transientAttempts.get(job.id) ?? 0) + 1;
        const message = error instanceof Error ? error.message : String(error);
        // 速率限制（429/1302）是账户级瞬态：退避拉长（30s 起步，按次翻倍，
        // 上限 5 分钟），避免限速窗口内反复撞墙烧尝试次数。
        const rateLimited = KnowledgeLlm.isRateLimited(error);
        const maxAttempts = rateLimited ? MAX_TRANSIENT_ATTEMPTS * 4 : MAX_TRANSIENT_ATTEMPTS;
        const backoffMs = rateLimited
          ? Math.min(30_000 * 2 ** (attempts - 1), 300_000)
          : BUSY_RETRY_DELAY_MS * attempts;
        // LLM 配置缺失是永久态：改配置前重试必失败（曾以 15 秒一轮连烧两天），
        // 一次落败即可，配置修复后新 job 自然走通。
        const configMissing = KnowledgeLlm.isLlmUnconfigured(error);
        if (attempts < maxAttempts && !configMissing) {
          this.db.update(jobs).set({ status: "pending", updatedAt: new Date() }).where(eq(jobs.id, job.id)).run();
          this.retryAfter.set(job.id, Date.now() + backoffMs);
          this.transientAttempts.set(job.id, attempts);
          if (job.type === PROMOTE_JOB_TYPE) {
            this.setPromotionProgress(job.id, "queued", `暂时失败，准备第 ${String(attempts + 1)} 次尝试`);
          }
          this.logger.warn(
            { event: "knowledge.job.retry", jobId: job.id, attempts, backoffMs, rateLimited, error: message },
            "knowledge job failed, scheduled retry",
          );
        } else {
          this.db.update(jobs).set({
            status: "failed",
            error: { message },
            updatedAt: new Date(),
          }).where(eq(jobs.id, job.id)).run();
          this.transientAttempts.delete(job.id);
          if (job.type === PROMOTE_JOB_TYPE) {
            const payload = job.payload as PromoteJobPayload;
            this.setPromotionProgress(job.id, "failed", message);
            this.entityRegistry.releasePromotion(payload.entityId, payload.previousStatus ?? "ready");
          }
          if (job.type === ROUTE_JOB_TYPE) {
            // 死信落未识别栏：只写 jobs 表的话用户完全无感知，资料会凭空消失。
            this.deadLetterRoute(job.payload as RouteJobPayload, message);
          }
          this.logger.error(
            { event: "knowledge.job.failed", jobId: job.id, configMissing, error: message },
            "knowledge job failed permanently",
          );
        }
      }
    } finally {
      if (lockKey) this.busyRoomKeys.delete(lockKey);
    }
  }

  /** route job：重建信封 → 瀑布 → execute 派生 ingest、达阈值派生 promote。 */
  private async runRouteJob(payload: RouteJobPayload): Promise<void> {
    let envelope: DocEnvelope | null = null;
    if (payload.envelope) {
      const { occurredAt, entrySignals, ...rest } = payload.envelope;
      envelope = {
        ref: { kind: payload.sourceKind, id: payload.sourceId, version: payload.sourceVersion },
        ...rest,
        ...(occurredAt ? { occurredAt } : {}),
        ...(entrySignals ? { entrySignals } : {}),
      };
    } else if (payload.sourceKind === "everroom-doc") {
      const document = this.getDocument(payload.sourceId);
      if (!document) return; // 文档已删除：cleanup job 负责 wiki 侧
      if (document.version !== payload.sourceVersion) return; // 已被更新版本取代
      envelope = buildDocumentEnvelope(document);
    }
    if (!envelope) {
      this.logger.warn(
        { event: "knowledge.route.noenvelope", sourceKind: payload.sourceKind, sourceId: payload.sourceId },
        "route job has no envelope source, skipping",
      );
      return;
    }

    const result = await this.router.route(envelope, {
      skipEntry: payload.skipEntry ?? false,
      ...(payload.entryRoomId ? { entryRoomId: payload.entryRoomId } : {}),
    });
    if (result.disposition === "execute" && result.roomIds.length > 0) {
      // 多对多沉淀：每个已晋升链接实体的 Room 各入队一个 ingest job
      // （lockKeyOf 按 roomId 加锁，各 wiki 独立串行，互不阻塞）
      for (const roomId of result.roomIds) {
        this.insertJob(INGEST_JOB_TYPE, {
          sourceKind: envelope.ref.kind,
          sourceId: envelope.ref.id,
          sourceVersion: envelope.ref.version,
          roomId,
          decisionId: result.decisionId,
        });
      }
      this.insertJob(ROOM_RELATION_INDEX_JOB_TYPE, {
        sourceKind: envelope.ref.kind,
        sourceId: envelope.ref.id,
        sourceVersion: envelope.ref.version,
        roomIds: result.roomIds,
      });
    }
    this.logger.info(
      {
        event: "knowledge.route.decided",
        sourceId: envelope.ref.id,
        disposition: result.disposition,
        decidedBy: result.decidedBy,
        roomId: result.roomId,
        roomIds: result.roomIds,
      },
      `route decision: ${result.disposition}`,
    );
  }

  /** Relation projection is asynchronous and never changes routing or recommendation state. */
  private async runRelationIndexJob(payload: RelationIndexJobPayload): Promise<void> {
    // 回收站文档直接跳过：积压 job 里可能还排着删除前入队的投影任务，
    // 放行会把已删文档的投影行重新写回（读侧剔除只是展示层兜底）。
    if (payload.sourceKind === "everroom-doc" && !this.getDocument(payload.sourceId)) return;
    const activeRoomIds = this.db.select({ id: rooms.id }).from(rooms)
      .where(and(inArray(rooms.id, payload.roomIds), isNull(rooms.deletedAt))).all().map((room) => room.id);
    if (activeRoomIds.length === 0) {
      this.relationRegistry.removeSource(payload.sourceKind, payload.sourceId);
      return;
    }
    const decision = this.db.select().from(routeDecisions).where(and(
      eq(routeDecisions.sourceKind, payload.sourceKind),
      eq(routeDecisions.sourceId, payload.sourceId),
      eq(routeDecisions.sourceVersion, payload.sourceVersion),
    )).orderBy(desc(routeDecisions.createdAt)).get();
    const evidence = (decision?.evidence ?? {}) as {
      entities?: Array<{ entityId?: unknown; role?: unknown; salience?: unknown; evidence?: unknown }>;
      facts?: Array<{ content?: unknown; type?: unknown; entityIds?: unknown[]; grade?: unknown; numeric?: unknown }>;
    };
    let sourceTitle = decision?.sourceTitle ?? payload.sourceId;
    let mentions: RelationIndexInput["mentions"] = [];
    if (Array.isArray(evidence.entities)) {
      mentions = evidence.entities.flatMap((item) => typeof item.entityId === "string" ? [{
        entityId: item.entityId,
        salience: typeof item.salience === "number" ? item.salience : 0.5,
        evidence: typeof item.evidence === "string" ? item.evidence : null,
      }] : []);
    }
    let facts: RelationIndexInput["facts"] = [];
    if (Array.isArray(evidence.facts)) {
      facts = evidence.facts.flatMap((item) => {
        if (typeof item.content !== "string" || !item.content.trim()) return [];
        const grade = (item as { grade?: unknown }).grade;
        const numericRaw = (item as { numeric?: unknown }).numeric;
        return [{
          content: item.content,
          type: item.type === "关系" ? "关系" as const : "属性" as const,
          entityIds: (item.entityIds ?? []).flatMap((entityId) => typeof entityId === "string" ? [entityId] : []),
          ...(grade === "fact" || grade === "analysis" || grade === "forecast" || grade === "unknown"
            ? { grade: grade as "fact" | "analysis" | "forecast" | "unknown" } : {}),
          ...(numericRaw && typeof numericRaw === "object"
            ? { numeric: numericRaw as NonNullable<RelationIndexFactInput["numeric"]> } : {}),
        }];
      });
    }
    // 兜底抽取：mentions 或 facts 任一缺失且 LLM 可用即补抽一次（入口文档 ED5 无路由抽取，靠这里补实体+事实）
    if ((mentions.length === 0 || facts.length === 0) && this.llm) {
      let envelope: DocEnvelope | null = null;
      if (payload.sourceKind === "everroom-doc") {
        const document = this.getDocument(payload.sourceId);
        if (!document || document.version !== payload.sourceVersion) return;
        sourceTitle = document.title;
        envelope = buildDocumentEnvelope({ ...document, roomId: activeRoomIds[0]! });
      } else if (decision?.sourceMarkdown) {
        envelope = {
          ref: { kind: payload.sourceKind, id: payload.sourceId, version: payload.sourceVersion },
          title: decision.sourceTitle ?? payload.sourceId,
          markdown: decision.sourceMarkdown,
        };
      }
      if (envelope) {
        const extracted = await this.llm.extract(envelope.title, envelope.markdown);
        const extractedEntityIds = new Map(extracted.entities.map((item) =>
          [item.name, this.relationRegistry.resolveMentionEntity(item.name, item.kind)]));
        if (mentions.length === 0) {
          mentions = extracted.entities.map((item) => ({
            entityId: extractedEntityIds.get(item.name)!,
            salience: item.salience,
            evidence: item.evidence || null,
          }));
        }
        if (facts.length === 0) {
          facts = extracted.facts.map((fact) => ({
            content: fact.content,
            type: fact.type,
            entityIds: fact.entities.flatMap((name) => {
              const entityId = extractedEntityIds.get(name);
              return entityId ? [entityId] : [];
            }),
            ...(fact.grade ? { grade: fact.grade } : {}),
            ...(fact.numeric ? { numeric: fact.numeric } : {}),
          }));
        }
      }
    } else if (mentions.length === 0) {
      this.relationRegistry.markIndexing("degraded");
    }
    const roomRoles: RelationIndexInput["roomRoles"] = {};
    for (const roomId of activeRoomIds) {
      roomRoles[roomId] = decision?.decidedBy === "entry"
        ? "entry"
        : decision?.decidedBy === "rule"
          ? "rule"
          : decision?.decidedBy === "user" ? "manual" : "primary";
    }
    for (const item of evidence.entities ?? []) {
      if (typeof item.entityId !== "string") continue;
      const entity = this.entityRegistry.getEntity(item.entityId);
      if (entity?.roomId && activeRoomIds.includes(entity.roomId)) {
        roomRoles[entity.roomId] = item.role === "mention" ? "mention" : item.role === "manual" ? "manual" : "primary";
      }
    }
    this.relationRegistry.replaceSource({
      sourceKind: payload.sourceKind,
      sourceId: payload.sourceId,
      sourceVersion: payload.sourceVersion,
      sourceTitle,
      roomIds: activeRoomIds,
      roomRoles,
      mentions,
      facts,
    });
    this.roomOverviewRefreshTrigger?.(activeRoomIds, "relation-index");
  }

  private async runIngestJob(payload: IngestJobPayload): Promise<void> {
    const decision = this.db.select().from(routeDecisions)
      .where(eq(routeDecisions.id, payload.decisionId)).get();
    if (!decision) return; // 决策被清理：无可执行

    const envelope = await this.buildExecutionEnvelope(payload, decision);
    if (!envelope) return;

    // 台账快照过滤（§6.3）：经引擎进入且 wiki=false 的源只计链接分，
    // 不沉淀正文（快照而非实时 policy——事后改策略不漂移已进入的资料）
    if (this.wikiDisabledForSource(payload.sourceKind, payload.sourceId)) {
      this.db.update(routeDecisions).set({
        status: "confirmed",
        evidence: markLinkOnlyRoom(decision.evidence, payload.roomId),
        updatedAt: new Date(),
      }).where(eq(routeDecisions.id, payload.decisionId)).run();
      this.logger.info(
        { event: "knowledge.ingest.link_only", sourceId: payload.sourceId, roomId: payload.roomId },
        "source wiki-disabled at ingest: link-only, no deposition",
      );
      return;
    }

    const filename = envelopeFilename(envelope);
    if (ingestLedgerOf(decision).some((entry) => entry.roomId === payload.roomId && entry.filename === filename)) {
      this.logger.info(
        { event: "knowledge.ingest.already_confirmed", sourceId: payload.sourceId, roomId: payload.roomId },
        "document already present in room wiki, skipping duplicate job",
      );
      return;
    }
    const knowledgeId = await this.registry.ensureWikiForRoom(payload.roomId);

    await this.ks.rawWrite(knowledgeId, [{ filename, content: envelope.markdown }]);
    await this.ks.ingest(knowledgeId);
    await this.waitUntilSettled(knowledgeId);

    this.db.update(routeDecisions).set({
      status: "confirmed",
      // 合并写入（不覆写路由审计：summary/entities 保留；rooms 为落盘账本）
      evidence: mergeIngestLedger(decision.evidence, payload.roomId, knowledgeId, filename),
      updatedAt: new Date(),
    }).where(eq(routeDecisions.id, payload.decisionId)).run();

    this.logger.info(
      { event: "knowledge.ingest.confirmed", sourceId: payload.sourceId, roomId: payload.roomId, knowledgeId },
      "document ingested into room wiki",
    );
    this.roomOverviewRefreshTrigger?.([payload.roomId], "ingest");
  }

  // ───────────────────────── 晋升 job（entity-room-plan §4.4） ─────────────────────────

  /**
   * 弱实体 → Room 的创建流程：同名扫描 → 转正登记 → rooms 插行 →
   * 将全部链接资料（不分角色，每源最新版本）展开为后台 ingest job。
   *
   * 幂等性：room 行已建（roomId 回填）时只补排 backlog；重复 ingest job
   * 在 runIngestJob 通过 Room/filename 台账跳过。
   */
  private async runPromotionJob(jobId: string, payload: PromoteJobPayload): Promise<void> {
    const entity = this.entityRegistry.getEntity(payload.entityId);
    if (!entity || entity.status === "archived") return;

    if (entity.roomId) {
      // 已建 Room（含崩溃恢复/重复入队）：补账拆成普通 ingest job，
      // 不让慢 Wiki 阻塞其他 Room 的创建。
      const queued = this.enqueueEntityBacklog(entity.id);
      this.setPromotionProgress(jobId, "importing_documents", `已安排 ${String(queued)} 份资料后台导入`, 0, queued, entity.roomId);
      this.enqueueEntityRelationBacklog(entity.id, entity.roomId);
      return;
    }
    if (entity.status !== "weak" && entity.status !== "ready" && entity.status !== "promoting") return;
    if (!this.entityRegistry.claimForPromotion(entity.id)) return; // 并行晋升在处理：静默退出

    // 步骤 2：同名扫描——撞已晋升实体（Dice ≥ judge 线）→ LLM 同一性判定
    const collision = payload.forceNew
      ? { outcome: "promote" as const, target: null, reason: "用户确认保留为独立 Room" }
      : await this.scanPromotedCollision(entity);
    if (collision.outcome === "hold") {
      // 判定失败：保留 promoting 与任务进度，交给 worker 退避重试。
      throw new Error(`promotion identity judge failed for entity ${entity.id}`);
    }
    if (collision.target) {
      // 判定同一：弱实体整体并入既有实体，不建新 Room（验收 4：同名不重建）
      this.entityRegistry.mergeEntities({
        intoId: collision.target.id,
        fromId: entity.id,
        reason: collision.reason,
      });
      this.relationRegistry.rewriteEntity(entity.id, collision.target.id);
      // fa_relations 跟随实体合并迁移（from 的关系行改指 target；撞唯一索引的行删除）
      try { this.faRelations.rewriteEntity(entity.id, collision.target.id); } catch { /* best-effort */ }
      const queued = this.enqueueEntityBacklog(collision.target.id);
      if (collision.target.roomId) this.enqueueEntityRelationBacklog(collision.target.id, collision.target.roomId);
      this.setPromotionProgress(
        jobId,
        "importing_documents",
        `已安排 ${String(queued)} 份资料后台导入`,
        0,
        queued,
        collision.target.roomId,
      );
      this.logger.info(
        { event: "knowledge.entity.merged_on_promote", fromId: entity.id, intoId: collision.target.id, reason: collision.reason },
        "weak entity merged into existing promoted entity",
      );
      return;
    }

    // 步骤 3：转正登记（LLM 一次；失败用现有 name + 首条依据拼底稿）
    this.setPromotionProgress(jobId, "registering_entity", "正在整理 Room 名称与概述", 2, 5);
    const registration = await this.registerEntityOrFallback(entity);

    // 步骤 4：rooms 插行 + status=room + roomId 回填——先于链接查询（竞态防护：
    // 晋升中途到达的链接，其资料经 backlog 补账不会被漏掉）
    this.setPromotionProgress(jobId, "creating_room", "正在创建 Room", 3, 5);
    const roomId = `auto-${randomUUID().slice(0, 8)}`;
    this.db.insert(rooms).values({
      id: roomId,
      title: registration.name,
      kind: entity.kind,
      // origin 出生即 user：确认晋升=用户亲手点的，「认领」环节已废除（2026-09-02）；
      // 历史 auto 行由迁移 0051 统一翻为 user。
      origin: "user",
      summary: registration.summary || null,
      aliases: registration.aliases.length > 0 ? registration.aliases : null,
      entityId: entity.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    }).onConflictDoNothing().run();
    enqueueSearchIndex(this.db, { itemType: "room", refId: roomId, priority: "high" });
    this.entityRegistry.promoteToRoom(entity.id, roomId);
    // FA 关系端点回填：实体晋升后，其作为 subject/object 的关系才能投影房边
    try { this.faRelations.backfillRoomIds(entity.id, roomId); } catch { /* best-effort */ }

    // 资料沉淀拆为 per-room 串行的普通 ingest job。Room 创建在这里即可完成，
    // 后台 Wiki 处理不会继续占用高优先级 promotion worker。
    const queued = this.enqueueEntityBacklog(entity.id);
    this.enqueueEntityRelationBacklog(entity.id, roomId);
    this.setPromotionProgress(jobId, "importing_documents", `已安排 ${String(queued)} 份资料后台导入`, 0, queued, roomId);
    this.logger.info(
      { event: "knowledge.entity.promoted", entityId: entity.id, roomId, name: registration.name, manual: payload.manual ?? false },
      "weak entity promoted to room",
    );
  }

  private enqueueEntityRelationBacklog(entityId: string, roomId: string): void {
    for (const link of this.entityRegistry.linksOfEntity(entityId)) {
      const decision = this.db.select().from(routeDecisions).where(and(
        eq(routeDecisions.sourceKind, link.sourceKind),
        eq(routeDecisions.sourceId, link.sourceId),
      )).orderBy(desc(routeDecisions.createdAt)).get();
      const evidence = (decision?.evidence ?? {}) as { rooms?: Array<{ roomId?: unknown }>; linkOnlyRooms?: unknown[] };
      const roomIds = new Set<string>([roomId]);
      if (decision?.primaryRoomId) roomIds.add(decision.primaryRoomId);
      for (const linked of decision?.linkedRoomIds ?? []) roomIds.add(linked);
      for (const entry of evidence.rooms ?? []) if (typeof entry.roomId === "string") roomIds.add(entry.roomId);
      for (const linked of evidence.linkOnlyRooms ?? []) if (typeof linked === "string") roomIds.add(linked);
      this.insertJob(ROOM_RELATION_INDEX_JOB_TYPE, {
        sourceKind: link.sourceKind,
        sourceId: link.sourceId,
        sourceVersion: link.sourceVersion,
        roomIds: [...roomIds],
      });
    }
    this.wake();
  }

  /**
   * 晋升前同名扫描（plan §4.4 步骤 2）：与全部已晋升实体比对
   * name+aliases，Dice ≥ judge 线 → LLM 同一性判定。
   * 判定失败 → hold（调用方回 weak 重试）；不同 → 正常晋升。
   */
  private async scanPromotedCollision(
    entity: EntityRow,
  ): Promise<{ outcome: "promote" | "merge" | "hold"; target: EntityRow | null; reason: string }> {
    const promoted = this.entityRegistry.listEntities("room");
    let target: EntityRow | null = null;
    let bestScore = 0;
    for (const candidate of promoted) {
      if (candidate.id === entity.id) continue;
      const match = bestMatch(entity.name, [candidate.name, ...candidate.aliases]);
      if (match && match.score > bestScore) {
        target = candidate;
        bestScore = match.score;
      }
    }
    if (!target || bestScore < this.config.mergeJudgeDice) {
      return { outcome: "promote", target: null, reason: `同名扫描无碰撞（best=${bestScore.toFixed(2)}）` };
    }

    if (!this.llm) {
      // 无 LLM 无法判定：保守放行晋升（分立无害，E3 可手动合并）
      return { outcome: "promote", target: null, reason: "无 LLM，同名碰撞按分立处理" };
    }
    try {
      const judge = await this.llm.judgeEntityIdentity(
        {
          name: entity.name,
          aliases: entity.aliases,
          kind: entity.kind,
          evidenceSamples: this.evidenceSamplesOf(entity.id),
        },
        {
          name: target.name,
          aliases: target.aliases,
          kind: target.kind,
          evidenceSamples: this.evidenceSamplesOf(target.id),
        },
      );
      if (judge.same) return { outcome: "merge", target, reason: judge.reason };
      return { outcome: "promote", target: null, reason: judge.reason };
    } catch (error) {
      this.logger.warn(
        {
          event: "knowledge.entity.promote_judge_failed",
          entityId: entity.id,
          targetId: target.id,
          error: error instanceof Error ? error.message : String(error),
        },
        "promotion identity judge failed, holding promotion",
      );
      return { outcome: "hold", target: null, reason: "" };
    }
  }

  /** 实体的依据句样本（≤5，登记与判定的输入）。 */
  private evidenceSamplesOf(entityId: string): string[] {
    return this.entityRegistry.linksOfEntity(entityId)
      .map((link) => link.evidence)
      .filter((evidence): evidence is string => Boolean(evidence))
      .slice(0, 5);
  }

  /** 转正登记（plan §4.4 步骤 3）：LLM 失败降级现有 name + 首条依据。 */
  private async registerEntityOrFallback(entity: EntityRow): Promise<RegisterResult> {
    const links = this.entityRegistry.linksOfEntity(entity.id);
    const evidenceLines = links
      .map((link) => link.evidence)
      .filter((evidence): evidence is string => Boolean(evidence))
      .slice(0, 30);
    const docSummaries = this.docSummariesOf(links);

    if (this.llm) {
      try {
        const registration = await this.llm.registerEntity({
          name: entity.name,
          kind: entity.kind,
          evidenceLines,
          docSummaries,
        });
        this.entityRegistry.updateEntityIdentity(entity.id, {
          name: registration.name,
          summary: registration.summary || null,
          addAliases: registration.aliases,
        });
        return registration;
      } catch (error) {
        this.logger.warn(
          {
            event: "knowledge.entity.register_failed",
            entityId: entity.id,
            error: error instanceof Error ? error.message : String(error),
          },
          "entity registration LLM failed, using fallback identity",
        );
      }
    }
    const fallback: RegisterResult = {
      name: entity.name,
      summary: evidenceLines[0] ?? `${entity.kind}（证据分 ${entity.evidenceScore.toFixed(1)}）`,
      aliases: [],
    };
    this.entityRegistry.updateEntityIdentity(entity.id, { summary: fallback.summary });
    return fallback;
  }

  /** 实体关联资料的摘要（每源最新决策的 evidence.summary / 快照头部）。 */
  private docSummariesOf(links: EntityLinkRow[]): string[] {
    const summaries: string[] = [];
    const seen = new Set<string>();
    for (const link of links) {
      const key = `${link.sourceKind}:${link.sourceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const decision = this.db.select().from(routeDecisions)
        .where(and(
          eq(routeDecisions.sourceKind, link.sourceKind),
          eq(routeDecisions.sourceId, link.sourceId),
        ))
        .orderBy(desc(routeDecisions.createdAt))
        .get();
      if (!decision) continue;
      const evidence = (decision.evidence ?? {}) as { summary?: string };
      summaries.push(
        evidence.summary
        ?? (decision.sourceMarkdown ? this.markdownHead(decision.sourceMarkdown) : decision.sourceTitle ?? "")
        ?? decision.sourceId,
      );
    }
    return summaries.slice(0, 10);
  }

  private markdownHead(markdown: string): string {
    return markdown.replace(/[#>*`|\[\]()]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  }

  /**
   * 将实体存量资料展开成普通 ingest job。创建 Room 只负责落库和排队，
   * 资料写入沿用 per-room 锁、失败重试和统一 worker，不阻塞创建队列。
   */
  private enqueueEntityBacklog(entityId: string): number {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity?.roomId) return 0;

    const latestBySource = new Map<string, EntityLinkRow>();
    for (const link of this.entityRegistry.linksOfEntity(entityId)) {
      const key = `${link.sourceKind}:${link.sourceId}`;
      const existing = latestBySource.get(key);
      if (!existing || link.sourceVersion > existing.sourceVersion) latestBySource.set(key, link);
    }

    let queued = 0;
    for (const link of latestBySource.values()) {
      const decision = this.db.select().from(routeDecisions)
        .where(and(
          eq(routeDecisions.sourceKind, link.sourceKind),
          eq(routeDecisions.sourceId, link.sourceId),
        ))
        .orderBy(desc(routeDecisions.createdAt))
        .get();
      if (!decision) continue;
      this.insertJob(INGEST_JOB_TYPE, {
        sourceKind: link.sourceKind,
        sourceId: link.sourceId,
        sourceVersion: link.sourceVersion,
        roomId: entity.roomId,
        decisionId: decision.id,
      });
      queued += 1;
    }
    if (queued > 0) this.wake();
    return queued;
  }

  /**
   * 批量补账：把实体全部链接（不分角色——mention 链接的实体晋升后
   * 同样收正文）的资料（每源最新版本）落进实体 Room 的 wiki。收敛循环
   * 兜住晋升/合并中途到达的新链接；账本已含 {roomId, filename} 者跳过
   * （幂等，重复入队零副作用，其他 Room 的确认不挡本房补账）。
   */
  private async ingestEntityBacklog(
    entityId: string,
    onProgress?: (stage: PromotionStage, message: string, current?: number, total?: number) => void,
  ): Promise<void> {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity?.roomId) return;
    const roomId = entity.roomId;
    // 懒 ensure：全部链接源都被台账快照判为仅链接计分时不建空 wiki
    let knowledgeId: string | null = null;

    for (let pass = 0; pass < BACKLOG_MAX_PASSES; pass += 1) {
      const links = this.entityRegistry.linksOfEntity(entityId);
      const latestBySource = new Map<string, EntityLinkRow>();
      for (const link of links) {
        const key = `${link.sourceKind}:${link.sourceId}`;
        const existing = latestBySource.get(key);
        if (!existing || link.sourceVersion > existing.sourceVersion) latestBySource.set(key, link);
      }

      let ingested = 0;
      let processed = 0;
      const total = latestBySource.size;
      if (pass === 0) onProgress?.("creating_wiki", "正在准备 Room Wiki", 4, 5);
      for (const link of latestBySource.values()) {
        onProgress?.("importing_documents", `正在导入资料 ${String(processed)}/${String(total)}`, processed, total);
        const decision = this.db.select().from(routeDecisions)
          .where(and(
            eq(routeDecisions.sourceKind, link.sourceKind),
            eq(routeDecisions.sourceId, link.sourceId),
          ))
          .orderBy(desc(routeDecisions.createdAt))
          .get();
        if (!decision) {
          processed += 1;
          onProgress?.("importing_documents", `正在导入资料 ${String(processed)}/${String(total)}`, processed, total);
          continue; // 无决策行（信封已丢）：跳过，链接仍在
        }

        // 台账快照过滤（§6.3）：wiki=false 的源晋升补账也只计链接分
        if (this.wikiDisabledForSource(link.sourceKind, link.sourceId)) {
          if (!ingestLedgerOf(decision).some((entry) => entry.roomId === roomId)
            && !linkOnlyRoomsOf(decision).includes(roomId)) {
            this.db.update(routeDecisions).set({
              evidence: markLinkOnlyRoom(decision.evidence, roomId),
              updatedAt: new Date(),
            }).where(eq(routeDecisions.id, decision.id)).run();
          }
          processed += 1;
          onProgress?.("importing_documents", `正在导入资料 ${String(processed)}/${String(total)}`, processed, total);
          continue;
        }

        const envelope = await this.buildExecutionEnvelope(
          {
            sourceKind: link.sourceKind,
            sourceId: link.sourceId,
            sourceVersion: link.sourceVersion,
            roomId,
            decisionId: decision.id,
          },
          decision,
        );
        if (!envelope) {
          processed += 1;
          onProgress?.("importing_documents", `正在导入资料 ${String(processed)}/${String(total)}`, processed, total);
          continue;
        }
        const filename = envelopeFilename(envelope);
        // 账本制跳过：本房本文件已沉淀过才跳——多对多下其他 Room 的
        // 确认（primaryRoomId 指向别房）不是跳过理由
        if (ingestLedgerOf(decision).some((entry) => entry.roomId === roomId && entry.filename === filename)) {
          processed += 1;
          onProgress?.("importing_documents", `正在导入资料 ${String(processed)}/${String(total)}`, processed, total);
          continue;
        }

        knowledgeId ??= await this.registry.ensureWikiForRoom(roomId);
        await this.ks.rawWrite(knowledgeId, [{ filename, content: envelope.markdown }]);
        await this.ks.ingest(knowledgeId);
        await this.waitUntilSettled(knowledgeId);

        this.db.update(routeDecisions).set({
          // 仅空时回填：主 Room（分量最高晋升实体）指针不被后补账覆盖
          primaryRoomId: decision.primaryRoomId ?? roomId,
          status: "confirmed",
          evidence: mergeIngestLedger(decision.evidence, roomId, knowledgeId, filename),
          updatedAt: new Date(),
        }).where(eq(routeDecisions.id, decision.id)).run();
        ingested += 1;
        processed += 1;
        onProgress?.("importing_documents", `正在导入资料 ${String(processed)}/${String(total)}`, processed, total);
      }
      if (ingested === 0) return; // 收敛：本轮无新沉淀
    }
    this.logger.warn(
      { event: "knowledge.entity.backlog_unstable", entityId },
      `entity backlog did not converge within ${BACKLOG_MAX_PASSES} passes`,
    );
  }

  /** 执行时还原信封：everroom-doc 回查 documents（版本校验），外部源取决策快照。 */
  private async buildExecutionEnvelope(
    payload: IngestJobPayload,
    decision: typeof routeDecisions.$inferSelect,
  ): Promise<DocEnvelope | null> {
    if (payload.sourceKind === "everroom-doc") {
      const document = this.getDocument(payload.sourceId);
      if (!document) return null; // 已删除：cleanup job 负责
      if (document.version !== payload.sourceVersion) {
        this.logger.info(
          { event: "knowledge.job.superseded", sourceId: payload.sourceId, jobVersion: payload.sourceVersion, currentVersion: document.version },
          "ingest job superseded by newer document version",
        );
        return null;
      }
      // frontmatter 的 room 写执行目标（路由/晋升可能指向非源 Room）
      return buildDocumentEnvelope({ ...document, roomId: payload.roomId });
    }
    if (!decision.sourceMarkdown) {
      this.logger.warn(
        { event: "knowledge.job.nosnapshot", sourceId: payload.sourceId },
        "external decision missing markdown snapshot",
      );
      return null;
    }
    return {
      ref: { kind: payload.sourceKind, id: payload.sourceId, version: payload.sourceVersion },
      title: decision.sourceTitle ?? payload.sourceId,
      // 消费端截断（§7）：全文住 parsed_contents/决策快照，送 KS 前按 512KB 截
      // （everroom-doc 路径已在 buildDocumentEnvelope 内截）
      markdown: truncateUtf8(
        decision.sourceMarkdown,
        WIKI_MAX_MARKDOWN_BYTES,
        "<!-- 截断：原文超 wiki 512KB 上限，全文见文件中心 -->",
      ),
    };
  }

  private async runCleanupJob(payload: CleanupJobPayload): Promise<void> {
    // 清理与恢复是两条独立的异步链：执行前、以及每做完一步（有网络等待）后
    // 复查站内文档是否已从回收站恢复。恢复的 ingest 会重建投影，这里再删
    // 就是删新数据。只认 everroom-doc，别的来源没有「恢复」这回事。
    const restored = () => payload.sourceKind === "everroom-doc" && this.documentRestoredSince(payload.sourceId);
    if (restored()) {
      this.logger.info(
        { event: "knowledge.cleanup.skipped_restored", sourceId: payload.sourceId },
        "document restored; cleanup skipped",
      );
      return;
    }
    this.entityRegistry.removeSourceLinks(payload.sourceKind, payload.sourceId);
    this.relationRegistry.removeSource(payload.sourceKind, payload.sourceId);
    const decisions = this.db.select().from(routeDecisions)
      .where(and(
        eq(routeDecisions.sourceKind, payload.sourceKind),
        eq(routeDecisions.sourceId, payload.sourceId),
        eq(routeDecisions.status, "confirmed"),
      ))
      .orderBy(desc(routeDecisions.createdAt))
      .all();
    if (decisions.length === 0) return;

    // 按落盘账本逐房清理：多对多沉淀下一份资料会进多个 wiki（路由命中
    // 多个已晋升实体 + mention 实体后晋升的补账），只看最新 primaryRoomId 会漏。
    // 源文件删尽后 KS 会拒绝 ingest（"wiki has no source files"→400），且决策
    // 必须及时 revert（否则启动 rebuildFromFacts 会按 confirmed 决策复活
    // membership 投影）——因此 rawRm 成功即记为已清，KS 重 ingest 失败只降级
    // 告警，不阻断 revert、不让 job 失败重试（源已删，重试无意义）。
    const handledWikis = new Set<string>();
    const degradedWikis: string[] = [];
    for (const decision of decisions) {
      for (const entry of ingestLedgerOf(decision)) {
        const key = `${entry.roomId}:${entry.filename}`;
        if (handledWikis.has(key)) continue;
        handledWikis.add(key);
        const knowledgeId = this.registry.resolveRoomWikiId(entry.roomId);
        if (!knowledgeId) continue;
        await this.ks.rawRm(knowledgeId, [entry.filename]);
        if (restored()) {
          this.logger.info(
            { event: "knowledge.cleanup.stopped_restored", sourceId: payload.sourceId },
            "document restored mid-cleanup; remaining cleanup stopped",
          );
          return;
        }
        try {
          await this.ks.ingest(knowledgeId);
          await this.waitUntilSettled(knowledgeId);
        } catch (error) {
          // 源删尽（400 no source files）或 KS 暂不可用：源已删是终态，
          // 页面级联是 KS 侧的降级残留（下次有新源 ingest 时会整体重建）。
          const message = error instanceof Error ? error.message : String(error);
          const noSourcesLeft = /no source files/i.test(message);
          this.logger[noSourcesLeft ? "info" : "warn"](
            { event: "knowledge.cleanup.wiki_ingest_degraded", knowledgeId, sourceId: payload.sourceId, reason: message },
            noSourcesLeft
              ? "wiki has no source files left; skipped re-ingest (pages rebuilt on next upload)"
              : "wiki re-ingest after cleanup failed; kept source removal only",
          );
          if (!noSourcesLeft) degradedWikis.push(knowledgeId);
        }
      }
    }
    this.db.update(routeDecisions).set({ status: "reverted", updatedAt: new Date() })
      .where(and(
        eq(routeDecisions.sourceKind, payload.sourceKind),
        eq(routeDecisions.sourceId, payload.sourceId),
        eq(routeDecisions.status, "confirmed"),
      ))
      .run();
    this.logger.info(
      { event: "knowledge.cleanup.done", sourceId: payload.sourceId, wikis: [...handledWikis], degradedWikis },
      "document removed from room wikis",
    );
  }

  /** 轮询 /v3/wiki/get 直到 ingest 落定（ready/failed/draft）。 */
  private async waitUntilSettled(knowledgeId: string): Promise<void> {
    const deadline = Date.now() + INGEST_POLL_TIMEOUT_MS;
    for (;;) {
      const wiki = await this.ks.getWiki(knowledgeId);
      if (!wiki) throw new Error(`wiki disappeared during ingest: ${knowledgeId}`);
      if (wiki.status === "failed") {
        // 带上 KS 的失败原因（含「LLM apiKey 未配置」等配置类根因），
        // 让 job 错误可诊断、可按类分流（配置缺失不退避重试）。
        throw new Error(`wiki ingest failed: ${knowledgeId}${wiki.sync_error ? `（${wiki.sync_error}）` : ""}`);
      }
      if (wiki.status === "ready" || wiki.status === "draft") return;
      if (Date.now() > deadline) throw new Error(`wiki ingest timed out: ${knowledgeId}`);
      await delay(INGEST_POLL_INTERVAL_MS);
    }
  }

  // ───────────────────────── 候选实体与未识别栏（entity-room-plan §4.7/§7） ─────────────────────────

  private existingRoomMatch(entity: EntityRow): ExistingRoomMatch | null {
    if (entity.status === "room" || entity.status === "archived" || entity.roomId) return null;
    const sourceGroups = new Set(this.entityRegistry.linksOfEntity(entity.id)
      .filter((link) => link.trusted && (link.qualityLevel === "normal" || link.qualityLevel === "high"))
      .map((link) => link.evidenceGroupKey));
    const activeRooms = new Map(this.db.select().from(rooms)
      .where(and(isNull(rooms.deletedAt), eq(rooms.lifecycle, "active"))).all()
      .map((room) => [room.id, room]));
    const trustedMentions = this.db.select().from(roomEntityMentions).all()
      .filter((mention) => mention.trusted && (mention.qualityLevel === "normal" || mention.qualityLevel === "high"));
    const sourceEntityIds = new Set(trustedMentions
      .filter((mention) => sourceGroups.has(mention.evidenceGroupKey))
      .map((mention) => mention.entityId));

    let best: ExistingRoomMatch | null = null;
    for (const target of this.entityRegistry.listEntities("room")) {
      if (!target.roomId) continue;
      const room = activeRooms.get(target.roomId);
      if (!room) continue;

      let nameScore = 0;
      for (const name of [entity.name, ...entity.aliases]) {
        nameScore = Math.max(nameScore, bestMatch(name, [target.name, ...target.aliases])?.score ?? 0);
      }
      const centroidScore = entity.centroid && target.centroid && entity.centroidModel === target.centroidModel
        ? Math.max(0, cosineSimilarity(decodeCentroid(entity.centroid), decodeCentroid(target.centroid)))
        : 0;
      const targetGroups = new Set(this.entityRegistry.linksOfEntity(target.id)
        .filter((link) => link.trusted && (link.qualityLevel === "normal" || link.qualityLevel === "high"))
        .map((link) => link.evidenceGroupKey));
      const overlapBase = Math.min(sourceGroups.size, targetGroups.size);
      const contentOverlap = overlapBase > 0
        ? [...sourceGroups].filter((group) => targetGroups.has(group)).length / overlapBase
        : 0;
      const targetEntityIds = new Set(trustedMentions
        .filter((mention) => mention.roomId === room.id)
        .map((mention) => mention.entityId));
      let entityIntersection = 0;
      for (const entityId of sourceEntityIds) if (targetEntityIds.has(entityId)) entityIntersection += 1;
      const entityUnion = sourceEntityIds.size + targetEntityIds.size - entityIntersection;
      const entityOverlap = entityUnion > 0 ? entityIntersection / entityUnion : 0;
      const score = Math.round((nameScore * 0.3 + centroidScore * 0.3 + contentOverlap * 0.25 + entityOverlap * 0.15) * 10_000) / 10_000;
      const sameKind = entity.kind === target.kind;
      const exactName = nameScore === 1;
      const confidence = sameKind && (exactName || (score >= 0.82 && (contentOverlap >= 0.5 || entityOverlap >= 0.35)))
        ? "high"
        : sameKind && score >= 0.68 ? "medium" : null;
      if (!confidence) continue;
      const reasons = [
        ...(exactName ? ["exact_name_or_alias"] : nameScore >= 0.6 ? ["similar_name_or_alias"] : []),
        ...(centroidScore >= 0.82 ? ["similar_centroid"] : []),
        ...(contentOverlap >= 0.35 ? ["shared_evidence"] : []),
        ...(entityOverlap >= 0.4 ? ["shared_entities"] : []),
      ];
      const match = { roomId: room.id, roomTitle: room.title, entityId: target.id, confidence, score, reasons } satisfies ExistingRoomMatch;
      if (!best || confidence === "high" && best.confidence !== "high" || confidence === best.confidence && score > best.score) {
        best = match;
      }
    }
    return best;
  }

  /** 候选实体列表（默认 weak；ready = 推荐池，首页"推荐 Room"数据源）。 */
  listCandidateEntities(status: "weak" | "ready" | "promoting" | "room" | "archived" | "suppressed" = "weak"): Array<{
    id: string;
    name: string;
    kind: string;
    status: string;
    roomId: string | null;
    /** roomId 经 merged 链 canonical 化后对应的 Room 标题（无归属为 null）。 */
    roomTitle: string | null;
    evidenceScore: number;
    sourceCount: number;
    eligibleSourceCount: number;
    trustedSourceCount: number;
    strongSourceCount: number;
    readinessPath: "standard" | "strong" | null;
    sourceKinds: SourceKind[];
    excludedSourceCount: number;
    promoteScore: number;
    promoteSources: number;
    firstEvidence: string | null;
    lastLinkedAt: Date | null;
    updatedAt: Date;
    promotion: PromotionProgress | null;
    existingRoomMatch: ExistingRoomMatch | null;
  }> {
    return this.entityRegistry.listEntities(status)
      .slice(0, LIST_PAGE_SIZE)
      .map((entity) => {
        const links = this.entityRegistry.linksOfEntity(entity.id);
        const sourceKinds = [...new Set(links
          .filter((link) => link.effectiveWeight > 0)
          .sort((a, b) => b.effectiveWeight - a.effectiveWeight)
          .map((link) => link.sourceKind))].slice(0, 3);
        // 残留防御：roomId 经 merged 链 canonical 化（合并后指向退休 Room 的
        // 实体映射到幸存 Room），并带出标题供读侧展示归属。
        const roomId = entity.roomId ? this.canonicalRoomId(entity.roomId) : null;
        const roomTitle = roomId
          ? this.db.select({ title: rooms.title }).from(rooms).where(eq(rooms.id, roomId)).get()?.title ?? null
          : null;
        return {
        id: entity.id,
        name: entity.name,
        kind: entity.kind,
        status: entity.status,
        roomId,
        roomTitle,
        evidenceScore: entity.evidenceScore,
        sourceCount: entity.sourceCount,
        eligibleSourceCount: entity.eligibleSourceCount,
        trustedSourceCount: entity.trustedSourceCount,
        strongSourceCount: entity.strongSourceCount,
        readinessPath: entity.readinessPath,
        sourceKinds,
        excludedSourceCount: links.filter((link) => link.effectiveWeight === 0).length,
        promoteScore: this.config.entityPromoteScore,
        promoteSources: this.config.entityPromoteSources,
        firstEvidence: this.evidenceSamplesOf(entity.id)[0] ?? null,
        lastLinkedAt: entity.lastLinkedAt,
        updatedAt: entity.updatedAt,
        promotion: this.promotionProgress(entity.id),
        existingRoomMatch: this.existingRoomMatch(entity),
      };
      });
  }

  /**
   * on-demand Room 推荐（创建入口「智能推荐」页签）：用户描述 + 已导入文件 →
   * 先取这些文件在路由阶段抽出的实体锚点（weak/ready 才值得建 Room），
   * 再让 LLM 围绕锚点组织推荐卡。anchorName 命中实体才带 entityId——
   * 创建时可走晋升链路，文件证据自动成为 Room 数据。
   */
  async proposeRooms(input: { description: string; fileEntryIds: string[] }): Promise<
    | {
      ok: true;
      items: Array<{
        entityId: string | null;
        anchorName: string;
        name: string;
        kind: string;
        description: string;
        reason: string;
        sourceNames: string[];
        fileCount: number;
        evidenceScore: number | null;
        sourceCount: number | null;
      }>;
    }
    | { ok: false; error: string }
  > {
    if (!this.llm) return { ok: false, error: "llm_not_configured" };
    const fileIds = [...new Set(input.fileEntryIds)].slice(0, 20);
    if (fileIds.length === 0 && !input.description.trim()) {
      return { ok: false, error: "proposal_input_empty" };
    }

    const documents: Array<{ title: string; markdown: string }> = [];
    for (const fileId of fileIds) {
      const entry = this.db.select({ name: uploadedFiles.originalName }).from(uploadedFiles)
        .where(eq(uploadedFiles.id, fileId)).get();
      const markdown = this.readFileMarkdown(fileId);
      if (markdown) documents.push({ title: entry?.name ?? fileId, markdown });
    }

    const anchorIds = new Set<string>();
    for (const fileId of fileIds) {
      for (const link of this.entityRegistry.linksOfSource("file", fileId)) anchorIds.add(link.entityId);
    }
    const anchors = [...anchorIds]
      .map((id) => this.entityRegistry.getEntity(id))
      .filter((entity): entity is EntityRow => Boolean(entity))
      .filter((entity) => entity.status === "weak" || entity.status === "ready")
      .sort((left, right) => right.evidenceScore - left.evidenceScore)
      .slice(0, 12);
    const nameIndex = new Map<string, EntityRow>();
    for (const entity of anchors) {
      for (const name of [entity.name, ...entity.aliases]) {
        const key = name.trim().toLocaleLowerCase();
        if (key && !nameIndex.has(key)) nameIndex.set(key, entity);
      }
    }

    let proposals;
    try {
      proposals = await this.llm.proposeRooms({
        description: input.description,
        documents,
        anchors: anchors.map((entity) => ({
          name: entity.name,
          kind: entity.kind,
          evidenceScore: entity.evidenceScore,
          sourceCount: entity.sourceCount,
        })),
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }

    return {
      ok: true,
      items: proposals.map((proposal) => {
        const entity = nameIndex.get(proposal.anchorName.trim().toLocaleLowerCase()) ?? null;
        return {
          entityId: entity?.id ?? null,
          anchorName: proposal.anchorName,
          name: entity?.name ?? proposal.name,
          kind: proposal.kind,
          description: proposal.description,
          reason: proposal.reason,
          sourceNames: proposal.sourceNames,
          fileCount: fileIds.length,
          evidenceScore: entity?.evidenceScore ?? null,
          sourceCount: entity?.sourceCount ?? null,
        };
      }),
    };
  }

  suppressEntity(entityId: string): { ok: true } | { ok: false; error: string } {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity) return { ok: false, error: "entity_not_found" };
    if (entity.status !== "weak" && entity.status !== "ready") return { ok: false, error: "entity_not_suppressible" };
    this.entityRegistry.suppress(entityId);
    return { ok: true };
  }

  restoreSuppressedEntity(entityId: string): { ok: true } | { ok: false; error: string } {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity) return { ok: false, error: "entity_not_found" };
    if (entity.status !== "suppressed") return { ok: false, error: "entity_not_suppressed" };
    this.entityRegistry.restoreSuppressed(entityId);
    return { ok: true };
  }

  /** 实体详情：链接资料 + 依据句 + 归属 Room（可解释性，验收 6）。 */
  getEntityDetail(entityId: string): {
    ok: true;
    entity: EntityRow;
    room: { id: string; title: string; kind: string } | null;
    links: Array<EntityLinkRow & { sourceTitle: string | null }>;
  } | { ok: false; error: string } {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity) return { ok: false, error: "entity_not_found" };
    let room: { id: string; title: string; kind: string } | null = null;
    if (entity.roomId) {
      // canonical 化：合并残留的 roomId 指向退休 Room 时映射到幸存 Room。
      const row = this.db.select().from(rooms).where(eq(rooms.id, this.canonicalRoomId(entity.roomId))).get();
      if (row && !row.deletedAt) room = { id: row.id, title: row.title, kind: row.kind };
    }
    const links = this.entityRegistry.linksOfEntity(entity.id).map((link) => ({
      ...link,
      sourceTitle: this.sourceTitleOf(link),
    }));
    return { ok: true, entity, room, links };
  }

  private sourceTitleOf(link: EntityLinkRow): string | null {
    if (link.sourceKind === "everroom-doc") {
      return this.db.select({ title: documents.title }).from(documents)
        .where(eq(documents.id, link.sourceId)).get()?.title ?? null;
    }
    if (link.sourceKind === "file") {
      const legacy = this.db.select({ name: uploadedFiles.originalName }).from(uploadedFiles)
        .where(eq(uploadedFiles.id, link.sourceId)).get()?.name;
      if (legacy) return legacy;
      // 目录文件（统一导入管线）取登记行原名
      return this.db.select({ name: fileEntries.originalName }).from(fileEntries)
        .where(eq(fileEntries.id, link.sourceId)).get()?.name ?? null;
    }
    return this.db.select({ title: routeDecisions.sourceTitle }).from(routeDecisions)
      .where(and(
        eq(routeDecisions.sourceKind, link.sourceKind),
        eq(routeDecisions.sourceId, link.sourceId),
      ))
      .orderBy(desc(routeDecisions.createdAt))
      .get()?.title ?? null;
  }

  /** Room 创建进度：优先返回仍在执行的任务，否则返回最近一次结果。 */
  promotionProgress(entityId: string): PromotionProgress | null {
    const promotionJobs = this.db.select().from(jobs)
      .where(eq(jobs.type, PROMOTE_JOB_TYPE))
      .orderBy(asc(jobs.createdAt))
      .all()
      .filter((job) => job.status !== "cancelled"
        && (job.payload as PromoteJobPayload).entityId === entityId);
    const job = promotionJobs.find((candidate) => candidate.status === "running")
      ?? promotionJobs.find((candidate) => candidate.status === "pending")
      ?? promotionJobs.at(-1);
    if (!job) return null;
    const result = (job.result ?? {}) as Partial<PromotionJobResult>;
    const error = (job.error ?? {}) as { message?: unknown };
    const status = job.status === "pending" ? "queued"
      : job.status === "running" ? "running"
        : job.status === "completed" ? "completed" : "failed";
    const stage = result.stage
      ?? (status === "queued" ? "queued" : status === "completed" ? "completed" : status === "failed" ? "failed" : "checking_identity");
    const defaultMessage = status === "queued" ? "已加入 Room 创建队列"
      : status === "running" ? "正在创建 Room"
        : status === "completed" ? "Room 与知识资料已创建完成" : "Room 创建失败";
    const pending = status === "queued"
      ? this.db.select().from(jobs).where(and(eq(jobs.type, PROMOTE_JOB_TYPE), eq(jobs.status, "pending")))
        .orderBy(asc(jobs.createdAt)).all()
      : [];
    const queueIndex = pending.findIndex((candidate) => candidate.id === job.id);
    return {
      jobId: job.id,
      status,
      stage,
      message: result.message ?? defaultMessage,
      current: typeof result.current === "number" ? result.current : null,
      total: typeof result.total === "number" ? result.total : null,
      queuePosition: queueIndex >= 0 ? queueIndex + 1 : null,
      roomId: typeof result.roomId === "string" ? result.roomId : null,
      error: typeof error.message === "string" ? error.message : null,
      updatedAt: job.updatedAt,
    };
  }

  private activePromotionJob(entityId: string): typeof jobs.$inferSelect | null {
    return this.db.select().from(jobs)
      .where(and(eq(jobs.type, PROMOTE_JOB_TYPE), inArray(jobs.status, ["pending", "running"])))
      .orderBy(asc(jobs.createdAt))
      .all()
      .find((job) => (job.payload as PromoteJobPayload).entityId === entityId) ?? null;
  }

  private deduplicatePendingPromotions(): number {
    const pending = this.db.select().from(jobs)
      .where(and(eq(jobs.type, PROMOTE_JOB_TYPE), eq(jobs.status, "pending")))
      .orderBy(asc(jobs.createdAt))
      .all();
    const canonicalByEntity = new Map<string, string>();
    let cancelled = 0;
    for (const job of pending) {
      const entityId = (job.payload as PromoteJobPayload).entityId;
      if (!entityId) continue;
      const canonicalJobId = canonicalByEntity.get(entityId);
      if (!canonicalJobId) {
        canonicalByEntity.set(entityId, job.id);
        continue;
      }
      const result = this.db.update(jobs).set({
        status: "cancelled",
        result: {
          ...((job.result ?? {}) as Record<string, unknown>),
          stage: "queued",
          message: "重复请求已合并到已有创建任务",
          supersededBy: canonicalJobId,
        },
        updatedAt: new Date(),
      }).where(and(eq(jobs.id, job.id), eq(jobs.status, "pending"))).run() as { changes: number | bigint };
      cancelled += Number(result.changes);
    }
    return cancelled;
  }

  /** 热重载或重复补账可能留下完全相同的活动任务；保留最早一条即可。 */
  private deduplicatePendingJobs(): number {
    const pending = this.db.select().from(jobs)
      .where(and(eq(jobs.status, "pending"), inArray(jobs.type, [INGEST_JOB_TYPE, ROUTE_JOB_TYPE, CLEANUP_JOB_TYPE, ROOM_RELATION_INDEX_JOB_TYPE])))
      .orderBy(asc(jobs.createdAt))
      .all();
    const canonicalByPayload = new Map<string, string>();
    let cancelled = 0;
    for (const job of pending) {
      const key = `${job.type}:${JSON.stringify(job.payload)}`;
      const canonicalJobId = canonicalByPayload.get(key);
      if (!canonicalJobId) {
        canonicalByPayload.set(key, job.id);
        continue;
      }
      const result = this.db.update(jobs).set({
        status: "cancelled",
        result: { message: "重复任务已合并到已有任务", supersededBy: canonicalJobId },
        updatedAt: new Date(),
      }).where(and(eq(jobs.id, job.id), eq(jobs.status, "pending"))).run() as { changes: number | bigint };
      cancelled += Number(result.changes);
    }
    return cancelled;
  }

  private setPromotionProgress(
    jobId: string,
    stage: PromotionStage,
    message: string,
    current?: number,
    total?: number,
    roomId?: string | null,
  ): void {
    const existing = this.db.select({ result: jobs.result }).from(jobs).where(eq(jobs.id, jobId)).get();
    this.db.update(jobs).set({
      result: {
        ...((existing?.result ?? {}) as Record<string, unknown>),
        stage,
        message,
        ...(current !== undefined ? { current } : {}),
        ...(total !== undefined ? { total } : {}),
        ...(roomId ? { roomId } : {}),
      },
      updatedAt: new Date(),
    }).where(eq(jobs.id, jobId)).run();
  }

  /**
   * 用户确认创建（推荐确认制的唯一建 Room 入口）：ready/weak 实体走完整
   * 晋升流程（含同名扫描与 LLM 转正登记）。用户出手即是明确信号——
   * 不设阈值门槛（ED8 修订：建 Room 收回用户确认权）。
   */
  promoteEntity(entityId: string, options?: { forceNew?: boolean }): { ok: true; queued: boolean; jobId: string } | { ok: false; error: string } {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity) return { ok: false, error: "entity_not_found" };
    const active = this.activePromotionJob(entityId);
    if (active) return { ok: true, queued: false, jobId: active.id };
    if (entity.status !== "weak" && entity.status !== "ready") {
      return { ok: false, error: "entity_not_promotable" };
    }
    const existingRoomMatch = this.existingRoomMatch(entity);
    if (existingRoomMatch?.confidence === "high") {
      return { ok: false, error: "existing_room_match_high_confidence" };
    }
    if (existingRoomMatch && !options?.forceNew) {
      return { ok: false, error: "existing_room_review_required" };
    }
    const jobId = this.insertJob(
      PROMOTE_JOB_TYPE,
      { entityId, manual: true, forceNew: options?.forceNew === true, previousStatus: entity.status },
      { stage: "queued", message: "已加入 Room 创建队列", current: 0, total: 5 },
    );
    this.entityRegistry.claimForPromotion(entityId);
    this.wake();
    return { ok: true, queued: true, jobId };
  }

  /** 推荐池批量确认：逐项回算门槛并幂等入队，允许部分成功。 */
  promoteEntities(entityIds: string[]): Array<{
    entityId: string;
    status: "queued" | "already_queued" | "rejected";
    jobId: string | null;
    error: string | null;
  }> {
    return [...new Set(entityIds)].slice(0, 20).map((entityId) => {
      const active = this.activePromotionJob(entityId);
      if (active) return { entityId, status: "already_queued" as const, jobId: active.id, error: null };
      const entity = this.entityRegistry.recomputeEntity(entityId);
      if (!entity) return { entityId, status: "rejected" as const, jobId: null, error: "entity_not_found" };
      if (entity.status !== "ready") {
        return { entityId, status: "rejected" as const, jobId: null, error: "recommendation_below_threshold" };
      }
      if (this.existingRoomMatch(entity)) {
        return { entityId, status: "rejected" as const, jobId: null, error: "existing_room_review_required" };
      }
      const promoted = this.promoteEntity(entityId);
      if (!promoted.ok) return { entityId, status: "rejected" as const, jobId: null, error: promoted.error };
      return {
        entityId,
        status: promoted.queued ? "queued" as const : "already_queued" as const,
        jobId: promoted.jobId,
        error: null,
      };
    });
  }

  /** 推荐池批量忽略：幂等处理 suppressed，逐项返回结果。 */
  suppressEntities(entityIds: string[]): Array<{
    entityId: string;
    status: "suppressed" | "already_suppressed" | "rejected";
    error: string | null;
  }> {
    return [...new Set(entityIds)].slice(0, 20).map((entityId) => {
      const entity = this.entityRegistry.getEntity(entityId);
      if (!entity) return { entityId, status: "rejected" as const, error: "entity_not_found" };
      if (entity.status === "suppressed") {
        return { entityId, status: "already_suppressed" as const, error: null };
      }
      const suppressed = this.suppressEntity(entityId);
      if (!suppressed.ok) return { entityId, status: "rejected" as const, error: suppressed.error };
      return { entityId, status: "suppressed" as const, error: null };
    });
  }

  /**
   * 手动合并（plan §4.5 用户主动治理）：from 并入 into；已晋升侧的 wiki
   * 级联（from Room 的源文件清理 + 目标 re-ingest）走 backlog 补账。
   */
  /**
   * 实体 kind 纠正：抽取口径纠错入口。实体已绑 Room 时同步 rooms.kind——
   * 两张表的 kind 列各自独立写入，不同步会让 Room 列表按 kind 筛选时错位。
   * room.kind 的更新不碰 title/origin，只改归类。
   */
  updateEntityKind(entityId: string, kind: string): { ok: true; kind: string } | { ok: false; error: string } {
    const entity = this.entityRegistry.getEntity(entityId);
    if (!entity) return { ok: false, error: "entity_not_found" };
    const updated = this.entityRegistry.updateEntityKind(entityId, kind);
    if (!updated) return { ok: false, error: "entity_not_found" };
    if (updated.roomId) {
      this.db.update(rooms).set({ kind: updated.kind, updatedAt: new Date() })
        .where(eq(rooms.id, updated.roomId)).run();
    }
    return { ok: true, kind: updated.kind };
  }

  async mergeEntity(fromId: string, intoId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const from = this.entityRegistry.getEntity(fromId);
    const into = this.entityRegistry.getEntity(intoId);
    if (!from || !into) return { ok: false, error: "entity_not_found" };
    if (from.id === into.id) return { ok: false, error: "cannot_merge_into_self" };
    if (from.roomId) {
      return { ok: false, error: "room_merge_confirmation_required" };
    }

    // 仅候选实体可以复用已有 Room。Room 对 Room 必须走不可撤销合并的
    // preview + 用户确认流程，不能从旧实体治理接口旁路执行。
    this.entityRegistry.mergeEntities({ intoId: into.id, fromId: from.id, reason: "用户手动合并" });
    this.relationRegistry.rewriteEntity(from.id, into.id);
    // FA 语义关系同步迁移：端点实体改指合并目标（与晋升路径的 rewrite 对齐；
    // 漏掉会让 fa_relations 永远指向 archived 实体，确认后投影不了房边）
    try { this.faRelations.rewriteEntity(from.id, into.id); } catch { /* best-effort */ }
    try { this.faRelations.backfillRoomIds(into.id, into.roomId!); } catch { /* best-effort */ }
    if (into.roomId) {
      this.enqueueEntityBacklog(into.id);
      this.enqueueEntityRelationBacklog(into.id, into.roomId);
      this.wake();
    } else {
      await this.ingestEntityBacklog(into.id);
    }
    return { ok: true };
  }

  /** mergeEntity 的 FA 关系迁移补丁（对存量已合并但 fa_relations 未跟改的行）：
   * 把仍指向 archived from 实体的关系行改指 into。幂等，可重复调用。 */
  healFaRelationEntityRefs(): number {
    const archived = this.db.select({ id: entitiesTable.id, name: entitiesTable.name }).from(entitiesTable)
      .where(eq(entitiesTable.status, "archived")).all();
    let healed = 0;
    for (const from of archived) {
      // aliases 是 JSON 数组文本列；用 LIKE 匹配精确 JSON 字符串元素
      // （'"清蓝"' 带引号，避免 '"清蓝X"' 这类前缀误中）。
      const aliasTargets = this.db.select({ id: entitiesTable.id }).from(entitiesTable)
        .where(and(
          like(entitiesTable.aliases, `%"${from.name}"%`),
          inArray(entitiesTable.status, ["weak", "ready", "room"]),
        )).all();
      if (aliasTargets.length !== 1) continue;
      const into = aliasTargets[0]!;
      const before = this.db.select({ id: faRelationsTable.id }).from(faRelationsTable)
        .where(or(
          eq(faRelationsTable.subjectEntityId, from.id),
          eq(faRelationsTable.objectEntityId, from.id),
        )).all().length;
      if (before === 0) continue;
      try { this.faRelations.rewriteEntity(from.id, into.id); healed += before; } catch { /* best-effort */ }
    }
    return healed;
  }

  /** Room 软删 + wiki 归档（合并/删除共用；KS 数据保留，可整卷恢复）。 */
  private async retireRoomWiki(roomId: string, reason: string): Promise<void> {
    this.db.update(rooms).set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(rooms.id, roomId)).run();
    enqueueSearchIndex(this.db, { itemType: "room", refId: roomId, priority: "high" });
    this.db.update(roomWikis).set({ status: "archived" })
      .where(eq(roomWikis.roomId, roomId)).run();
    this.logger.info(
      { event: "knowledge.room.retired", roomId, reason },
      "room retired (soft-deleted, wiki archived)",
    );
  }

  /**
   * 未识别资料手动挂实体（plan §4.7）：role=manual（+1.5 证据分）。
   * 实体已晋升 → 直接派生 ingest；达阈值 → 翻 ready 进推荐池。
   */
  attachDoc(input: {
    sourceKind: SourceKind;
    sourceId: string;
    entityId?: string;
    createEntity?: { name: string; kind: string };
  }): {
    ok: true;
    entityId: string;
    learnedRule?: { id: string; matcher: Record<string, string>; replayed: number };
  } | { ok: false; error: string } {
    if (!input.entityId && !input.createEntity?.name) {
      return { ok: false, error: "entity_id_or_create_entity_required" };
    }
    const decision = this.db.select().from(routeDecisions)
      .where(and(
        eq(routeDecisions.sourceKind, input.sourceKind),
        eq(routeDecisions.sourceId, input.sourceId),
      ))
      .orderBy(desc(routeDecisions.createdAt))
      .get();
    if (!decision) return { ok: false, error: "source_not_routed" };

    let entity: EntityRow | null;
    if (input.entityId) {
      entity = this.entityRegistry.getEntity(input.entityId);
      if (!entity) return { ok: false, error: "entity_not_found" };
    } else {
      entity = this.entityRegistry.createEntity({
        name: input.createEntity!.name,
        kind: input.createEntity!.kind,
      });
    }

    const updated = this.entityRegistry.upsertLink({
      entityId: entity.id,
      sourceKind: input.sourceKind,
      sourceId: input.sourceId,
      sourceVersion: decision.sourceVersion,
      role: "manual",
      salience: 1,
      evidence: "用户手动挂载",
      decidedBy: "user",
    });

    let learnedRule: { id: string; matcher: Record<string, string>; replayed: number } | null = null;
    // 决策流水补记归属（挂到已晋升实体时立即可 ingest）
    if (updated.status === "room" && updated.roomId) {
      this.db.update(routeDecisions).set({
        primaryRoomId: updated.roomId,
        decidedBy: "user",
        confidence: 1,
        reason: `手动挂载到已晋升实体「${updated.name}」`,
        status: "auto",
        updatedAt: new Date(),
      }).where(eq(routeDecisions.id, decision.id)).run();
      this.insertJob(INGEST_JOB_TYPE, {
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        sourceVersion: decision.sourceVersion,
        roomId: updated.roomId,
        decisionId: decision.id,
      });
      // 挂载即学习（B 线）：挂到 Room 的资料带入口信号时派生规则并回填
      learnedRule = this.learnRuleFromMount(decision, updated.roomId);
    } else {
      this.db.update(routeDecisions).set({
        decidedBy: "user",
        reason: `手动挂载到弱实体「${updated.name}」（证据累积中）`,
        updatedAt: new Date(),
      }).where(eq(routeDecisions.id, decision.id)).run();
      // upsertLink 已按 V2 规则回算 weak/ready；创建仍等待用户确认。
    }
    this.wake();
    return { ok: true, entityId: entity.id, ...(learnedRule ? { learnedRule } : {}) };
  }

  /**
   * 挂载即学习（B 线）：手动挂到已晋升实体（Room）的资料，从决策行入口
   * 信号自动派生一条确定性路由规则——信号优先级 creatorId > listId >
   * calendarId > filenamePrefix，取最强的一个字段（窄规则宁可漏配不错配）。
   * 历史决策无 signals 快照时从 sourceId/markdown 确定性还原。派生后立即
   * 回填存量无归属决策（挂一封邮件 → 该发件人的 backlog 整体进 Room）。
   * 幂等：同 matcher + 同目标 Room 的规则已存在则不再创建。可撤销：
   * 返回规则 id，UI toast 提供「撤销」直接删规则。
   */
  private learnRuleFromMount(
    decision: typeof routeDecisions.$inferSelect,
    roomId: string,
  ): { id: string; matcher: Record<string, string>; replayed: number } | null {
    if (decision.sourceKind === "everroom-doc") return null;
    const signals = ((decision.evidence ?? {}) as { signals?: DocEnvelope["entrySignals"] }).signals ?? {};
    const calendarId = signals.calendarId ?? calendarOrganizerOf(decision.sourceMarkdown ?? "");
    const listId = signals.listId ?? todoListIdOf(decision.sourceMarkdown ?? "");
    const candidate: Record<string, string> | null = signals.creatorId
      ? { creatorId: signals.creatorId }
      : listId
        ? { listId }
        : calendarId
          ? { calendarId }
          : decision.sourceKind === "file" && signals.filenamePrefix
            ? { filenamePrefix: signals.filenamePrefix.replace(/\.[^.]+$/, "") }
            : null;
    if (!candidate) return null;

    for (const rule of this.db.select({ matcher: routingRules.matcher, targetRoomId: routingRules.targetRoomId })
      .from(routingRules).all()) {
      const existing = (rule.matcher ?? {}) as Record<string, string>;
      if (rule.targetRoomId !== roomId) continue;
      if (Object.keys(existing).length !== Object.keys(candidate).length) continue;
      if (Object.entries(candidate).every(([key, value]) => existing[key] === value)) return null;
    }

    const id = randomUUID();
    this.db.insert(routingRules).values({
      id,
      matcher: candidate,
      targetRoomId: roomId,
      origin: "learned",
      enabled: true,
      createdAt: new Date(),
    }).run();
    const backfill = this.replayRoutingRule(id);
    this.logger.info(
      { event: "knowledge.rule.learned", ruleId: id, roomId, matcher: candidate, replayed: backfill.ok ? backfill.replayed : 0 },
      "routing rule learned from manual mount",
    );
    return { id, matcher: candidate, replayed: backfill.ok ? backfill.replayed : 0 };
  }

  /** 未识别栏（plan §7）：抽取空/失败的资料，等待人工挂载。 */
  listUnmatched(): Array<{
    decisionId: string;
    sourceKind: string;
    sourceId: string;
    title: string;
    summary: string | null;
    reason: string | null;
    createdAt: Date;
  }> {
    const rows = this.db.select().from(routeDecisions)
      .where(eq(routeDecisions.status, "awaiting_review"))
      .orderBy(desc(routeDecisions.createdAt))
      .limit(LIST_PAGE_SIZE)
      .all();
    return rows.map((row) => {
      const evidence = (row.evidence ?? {}) as { summary?: string };
      const title = row.sourceKind === "everroom-doc"
        ? (this.db.select({ title: documents.title }).from(documents).where(eq(documents.id, row.sourceId)).get()?.title ?? row.sourceId)
        : (row.sourceTitle ?? row.sourceId);
      return {
        decisionId: row.id,
        sourceKind: row.sourceKind,
        sourceId: row.sourceId,
        title,
        summary: evidence.summary ?? null,
        reason: row.reason,
        createdAt: row.createdAt,
      };
    });
  }

  /**
   * route job 最终失败后的死信：落一条 awaiting_review 决策行，让资料在
   * 未识别栏可见、可批量重路由——只写 jobs 表 failed 行的话用户无感知，
   * 资料会凭空消失。幂等：同 (kind, id, version) 已有 awaiting_review 行
   * 则只刷新原因与时间。
   */
  private deadLetterRoute(payload: RouteJobPayload, message: string): void {
    if (payload.sourceKind === "everroom-doc" || !payload.envelope) return;
    const existing = this.db.select({ id: routeDecisions.id }).from(routeDecisions)
      .where(and(
        eq(routeDecisions.sourceKind, payload.sourceKind),
        eq(routeDecisions.sourceId, payload.sourceId),
        eq(routeDecisions.sourceVersion, payload.sourceVersion),
        eq(routeDecisions.status, "awaiting_review"),
      )).get();
    const reason = `实体抽取失败（已退避重试 ${String(MAX_TRANSIENT_ATTEMPTS)} 次）：${message.slice(0, 300)}`;
    if (existing) {
      this.db.update(routeDecisions).set({ reason, updatedAt: new Date() })
        .where(eq(routeDecisions.id, existing.id)).run();
      return;
    }
    this.db.insert(routeDecisions).values({
      id: randomUUID(),
      sourceKind: payload.sourceKind,
      sourceId: payload.sourceId,
      sourceVersion: payload.sourceVersion,
      sourceTitle: payload.envelope.title,
      sourceMarkdown: payload.envelope.markdown,
      primaryRoomId: null,
      decidedBy: null,
      confidence: 0,
      evidence: { summary: fallbackSummary(payload.envelope.markdown) },
      reason,
      status: "awaiting_review",
      createdAt: new Date(),
      updatedAt: new Date(),
    }).run();
  }

  /**
   * 批量重路由未识别资料（治理入口）：awaiting_review / ignored 决策重新
   * 入队走完整瀑布（外部源用决策行快照重建信封，everroom-doc 回查表）。
   * 旧决策行标记 reverted 保留审计轨迹，重路由会落新行。批量路径按源
   * 去重取最高版本，避免同源多版本重复入队。
   */
  retryUnmatched(decisionIds?: string[]): { ok: true; requeued: number } | { ok: false; error: string } {
    const retryable = (row: typeof routeDecisions.$inferSelect) =>
      row.status === "awaiting_review" || row.status === "ignored";
    let rows: typeof routeDecisions.$inferSelect[];
    if (decisionIds && decisionIds.length > 0) {
      rows = decisionIds.flatMap((id) => {
        const row = this.db.select().from(routeDecisions).where(eq(routeDecisions.id, id)).get();
        return row && retryable(row) ? [row] : [];
      });
    } else {
      const latest = new Map<string, typeof routeDecisions.$inferSelect>();
      for (const row of this.db.select().from(routeDecisions)
        .where(eq(routeDecisions.status, "awaiting_review"))
        .orderBy(desc(routeDecisions.sourceVersion), desc(routeDecisions.createdAt))
        .limit(LIST_PAGE_SIZE * 3).all()) {
        const key = `${row.sourceKind}\x00${row.sourceId}`;
        if (!latest.has(key)) latest.set(key, row);
      }
      rows = [...latest.values()];
      // 同源低版本的遗留 awaiting_review 行一并翻 reverted，防止重路由后旧行仍挂在栏里。
      for (const row of this.db.select().from(routeDecisions)
        .where(eq(routeDecisions.status, "awaiting_review")).all()) {
        const key = `${row.sourceKind}\x00${row.sourceId}`;
        if (latest.has(key) && latest.get(key)!.id !== row.id) {
          this.db.update(routeDecisions).set({ status: "reverted", updatedAt: new Date() })
            .where(eq(routeDecisions.id, row.id)).run();
        }
      }
    }
    let requeued = 0;
    for (const decision of rows) {
      this.db.update(routeDecisions).set({ status: "reverted", updatedAt: new Date() })
        .where(eq(routeDecisions.id, decision.id)).run();
      const signals = ((decision.evidence ?? {}) as { signals?: DocEnvelope["entrySignals"] }).signals;
      const payload: RouteJobPayload = {
        sourceKind: decision.sourceKind,
        sourceId: decision.sourceId,
        sourceVersion: decision.sourceVersion,
        ...(decision.sourceMarkdown ? {
          envelope: {
            title: decision.sourceTitle ?? decision.sourceId,
            markdown: decision.sourceMarkdown,
            ...(signals ? { entrySignals: signals } : {}),
          },
        } : {}),
      };
      this.insertJob(ROUTE_JOB_TYPE, payload);
      requeued += 1;
    }
    if (requeued > 0) this.wake();
    return { ok: true, requeued };
  }

  /** 忽略未识别资料（治理）：显式移出未识别栏，不再出现在待挂载列表。 */
  ignoreUnmatched(decisionIds: string[]): { ok: true; ignored: number } {
    let ignored = 0;
    for (const id of decisionIds) {
      const result = this.db.update(routeDecisions)
        .set({ status: "ignored", updatedAt: new Date() })
        .where(and(eq(routeDecisions.id, id), eq(routeDecisions.status, "awaiting_review")))
        .run();
      if (result.changes > 0) ignored += result.changes;
    }
    return { ok: true, ignored };
  }

  /** 超期自动忽略（治理）：awaiting_review 超 30 天未处理转 ignored。 */
  private sweepExpiredUnmatched(): void {
    const cutoff = Date.now() - UNMATCHED_EXPIRY_DAYS * 24 * 60 * 60_000;
    const expired = this.db.select({ id: routeDecisions.id }).from(routeDecisions)
      .where(and(
        eq(routeDecisions.status, "awaiting_review"),
        lt(routeDecisions.createdAt, new Date(cutoff)),
      )).all();
    if (expired.length === 0) return;
    this.db.update(routeDecisions)
      .set({ status: "ignored", reason: "超期自动忽略（30 天未处理）", updatedAt: new Date() })
      .where(inArray(routeDecisions.id, expired.map((row) => row.id))).run();
    this.logger.info(
      { event: "knowledge.unmatched.expired", count: expired.length },
      "expired unmatched decisions auto-ignored",
    );
  }

  /**
   * 最近已落定（confirmed）决策：撤销入口的数据源（plan §5.4 误归类纠正）。
   * 标题口径与 listUnmatched 一致：everroom-doc 回查 documents，外部源取快照。
   */
  listRecentDecisions(limit = 20): Array<{
    decisionId: string;
    sourceKind: string;
    sourceId: string;
    title: string;
    roomId: string | null;
    roomTitle: string | null;
    decidedBy: string | null;
    confidence: number;
    reason: string | null;
    status: string;
    createdAt: Date;
  }> {
    const rows = this.db.select().from(routeDecisions)
      .where(eq(routeDecisions.status, "confirmed"))
      .orderBy(desc(routeDecisions.createdAt))
      .limit(Math.min(Math.max(limit, 1), 100))
      .all();
    if (rows.length === 0) return [];

    const roomIds = [...new Set(rows.map((row) => row.primaryRoomId).filter((id): id is string => Boolean(id)))];
    const roomTitles = new Map<string, string>();
    if (roomIds.length > 0) {
      const roomRows = this.db.select({ id: rooms.id, title: rooms.title }).from(rooms)
        .where(inArray(rooms.id, roomIds)).all();
      for (const room of roomRows) roomTitles.set(room.id, room.title);
    }
    return rows.map((row) => ({
      decisionId: row.id,
      sourceKind: row.sourceKind,
      sourceId: row.sourceId,
      title: row.sourceKind === "everroom-doc"
        ? (this.db.select({ title: documents.title }).from(documents).where(eq(documents.id, row.sourceId)).get()?.title ?? row.sourceId)
        : (row.sourceTitle ?? row.sourceId),
      roomId: row.primaryRoomId,
      roomTitle: row.primaryRoomId ? roomTitles.get(row.primaryRoomId) ?? null : null,
      decidedBy: row.decidedBy,
      confidence: row.confidence,
      reason: row.reason,
      status: row.status,
      createdAt: row.createdAt,
    }));
  }

  /**
   * 路由状态查询（推荐会话进度轮询用）：按 sourceId 取最新决策，不做
   * confirmed 过滤——新落库的 awaiting_review/auto 就是「已解析」本身，
   * 而 listRecentDecisions 只面向最近归类（confirmed 历史）。
   */
  routeStatusOf(sourceIds: string[]): Array<{
    sourceId: string;
    status: string;
    title: string | null;
    updatedAt: Date;
  }> {
    if (sourceIds.length === 0) return [];
    const rows = this.db.select({
      sourceId: routeDecisions.sourceId,
      status: routeDecisions.status,
      title: routeDecisions.sourceTitle,
      updatedAt: routeDecisions.updatedAt,
    }).from(routeDecisions)
      .where(and(
        eq(routeDecisions.sourceKind, "file"),
        inArray(routeDecisions.sourceId, sourceIds),
      ))
      .orderBy(desc(routeDecisions.updatedAt))
      .all();
    const latest = new Map<string, { sourceId: string; status: string; title: string | null; updatedAt: Date }>();
    for (const row of rows) {
      if (!latest.has(row.sourceId)) latest.set(row.sourceId, row);
    }
    return [...latest.values()];
  }

  /**
   * 撤销已确认路由（plan §5.4）：按落盘账本逐房清源 → 重路由
   * （skipEntry，从 ② 起步）。
   */
  async revertDecision(decisionId: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const decision = this.db.select().from(routeDecisions).where(eq(routeDecisions.id, decisionId)).get();
    if (!decision) return { ok: false, error: "decision_not_found" };
    if (decision.status !== "confirmed") return { ok: false, error: "decision_not_confirmed" };
    const ledger = ingestLedgerOf(decision);
    if (ledger.length === 0) return { ok: false, error: "decision_has_no_ingest" };

    // 账本里可能有多个落点 wiki（晋升补账迁移归属）：全部清一遍再各触发一次 ingest
    const settledWikis = new Set<string>();
    for (const entry of ledger) {
      const knowledgeId = this.registry.resolveRoomWikiId(entry.roomId);
      if (!knowledgeId) continue;
      await this.ks.rawRm(knowledgeId, [entry.filename]);
      if (settledWikis.has(knowledgeId)) continue;
      settledWikis.add(knowledgeId);
      await this.ks.ingest(knowledgeId);
      await this.waitUntilSettled(knowledgeId);
    }

    this.db.update(routeDecisions).set({ status: "reverted", updatedAt: new Date() })
      .where(eq(routeDecisions.id, decisionId)).run();

    // 重新路由：外部源靠决策行的 markdown 快照，everroom-doc 回查表
    const payload: RouteJobPayload = {
      sourceKind: decision.sourceKind,
      sourceId: decision.sourceId,
      sourceVersion: decision.sourceVersion,
      skipEntry: true,
      ...(decision.sourceMarkdown ? {
        envelope: {
          title: decision.sourceTitle ?? decision.sourceId,
          markdown: decision.sourceMarkdown,
        },
      } : {}),
    };
    this.insertJob(ROUTE_JOB_TYPE, payload);
    this.wake();
    return { ok: true };
  }

  // ───────────────────────── ②b 规则 CRUD（plan §3.1 逃生舱） ─────────────────────────

  listRules(): Array<{
    id: string;
    matcher: Record<string, unknown>;
    targetRoomId: string;
    roomTitle: string | null;
    origin: string;
    enabled: boolean;
    hitCount: number;
    lastHitAt: Date | null;
    createdAt: Date;
  }> {
    const roomIds = [...new Set(this.db.select({ targetRoomId: routingRules.targetRoomId }).from(routingRules).all()
      .map((rule) => rule.targetRoomId))];
    const titles = new Map<string, string>();
    if (roomIds.length > 0) {
      for (const room of this.db.select({ id: rooms.id, title: rooms.title }).from(rooms)
        .where(inArray(rooms.id, roomIds)).all()) {
        titles.set(room.id, room.title);
      }
    }
    return this.db.select().from(routingRules).orderBy(desc(routingRules.createdAt)).all().map((rule) => ({
      id: rule.id,
      matcher: (rule.matcher ?? {}) as Record<string, unknown>,
      targetRoomId: rule.targetRoomId,
      roomTitle: titles.get(rule.targetRoomId) ?? null,
      origin: rule.origin,
      enabled: rule.enabled,
      hitCount: rule.hitCount,
      lastHitAt: rule.lastHitAt,
      createdAt: rule.createdAt,
    }));
  }

  createRule(input: {
    matcher: { sourceTag?: string; filenamePrefix?: string; threadId?: string; titleKeyword?: string; creatorId?: string; calendarId?: string; listId?: string };
    targetRoomId: string;
  }): { ok: true; id: string } | { ok: false; error: string } {
    const keys = Object.keys(input.matcher).filter((key) => {
      const value = (input.matcher as Record<string, string | undefined>)[key];
      return typeof value === "string" && value.trim().length > 0;
    });
    if (keys.length === 0) return { ok: false, error: "matcher_required" };
    const target = this.db.select({ id: rooms.id }).from(rooms)
      .where(and(eq(rooms.id, input.targetRoomId), isNull(rooms.deletedAt))).get();
    if (!target) return { ok: false, error: "target_room_not_found" };

    const id = randomUUID();
    const cleanMatcher: Record<string, string> = {};
    for (const key of keys) {
      cleanMatcher[key] = ((input.matcher as Record<string, string | undefined>)[key] ?? "").trim();
    }
    this.db.insert(routingRules).values({
      id,
      matcher: cleanMatcher,
      targetRoomId: input.targetRoomId,
      origin: "manual",
      enabled: true,
      createdAt: new Date(),
    }).run();
    return { ok: true, id };
  }

  deleteRule(id: string): boolean {
    const existing = this.db.select({ id: routingRules.id }).from(routingRules).where(eq(routingRules.id, id)).get();
    if (!existing) return false;
    this.db.delete(routingRules).where(eq(routingRules.id, id)).run();
    return true;
  }

  /**
   * 规则回填：对存量「无归属」（primaryRoomId 空，如 linked/awaiting_review）的
   * 连接器来源重放 ②b 规则层。sourceTag 从 sourceId 确定性推导，titleKeyword
   * 对决策快照标题匹配；creatorId/threadId/filenamePrefix 从决策 evidence 的
   * signals 快照还原（router persist 已写入；更早的历史行无快照，该行跳过——
   * 宁可漏配不可错配）。命中即落 rule/execute 决策并排 relation-index job 补
   * Room 投影（不排 wiki ingest——回填零 LLM 成本，新到事件走完整链路）。
   * 幂等：最新决策已 execute（primaryRoomId 非空）的来源天然跳过。
   */
  replayRoutingRule(ruleId: string): { ok: true; matched: number; replayed: number } | { ok: false; error: string } {
    const rule = this.db.select().from(routingRules).where(eq(routingRules.id, ruleId)).get();
    if (!rule) return { ok: false, error: "rule_not_found" };
    if (!rule.enabled) return { ok: false, error: "rule_disabled" };
    const matcher = (rule.matcher ?? {}) as Record<string, string | undefined>;

    const latest = new Map<string, typeof routeDecisions.$inferSelect>();
    for (const decision of this.db.select().from(routeDecisions)
      .where(inArray(routeDecisions.sourceKind, ["mail", "cloud-doc", "calendar-event", "todo", "connector-record"]))
      .orderBy(desc(routeDecisions.createdAt)).all()) {
      const key = `${decision.sourceKind}\x00${decision.sourceId}`;
      if (!latest.has(key) && decision.status !== "reverted") latest.set(key, decision);
    }

    let matched = 0;
    let replayed = 0;
    for (const decision of latest.values()) {
      // 最新决策已归房（含上次回填写入的 rule/execute 行）：幂等跳过。
      if (decision.primaryRoomId) continue;
      const signals = ((decision.evidence ?? {}) as { signals?: NonNullable<DocEnvelope["entrySignals"]> }).signals ?? {};
      const sourceTag = signals.sourceTag ?? connectorSourceTagOf(decision.sourceId);
      if (matcher.sourceTag !== undefined && sourceTag !== matcher.sourceTag) continue;
      // 日历级 calendarId：优先 signals 快照，历史行从 markdown 组织者行近似推导
      const calendarId = matcher.calendarId !== undefined
        ? (signals.calendarId ?? calendarOrganizerOf(decision.sourceMarkdown ?? ""))
        : undefined;
      if (matcher.calendarId !== undefined && calendarId !== matcher.calendarId) continue;
      // 清单级 listId：优先 signals 快照，历史行从 markdown frontmatter 还原
      const listId = matcher.listId !== undefined
        ? (signals.listId ?? todoListIdOf(decision.sourceMarkdown ?? ""))
        : undefined;
      if (matcher.listId !== undefined && listId !== matcher.listId) continue;
      // 个人级信号只在 signals 快照存在时可比（历史行缺失 → 跳过该行）
      if (matcher.creatorId !== undefined && signals.creatorId !== matcher.creatorId) continue;
      if (matcher.threadId !== undefined && signals.threadId !== matcher.threadId) continue;
      if (matcher.filenamePrefix !== undefined && !(signals.filenamePrefix ?? "").startsWith(matcher.filenamePrefix)) continue;
      if (matcher.titleKeyword !== undefined && !(decision.sourceTitle ?? "").includes(matcher.titleKeyword)) continue;
      matched += 1;
      const entrySignals = {
        ...(sourceTag ? { sourceTag } : {}),
        ...(calendarId ? { calendarId } : {}),
        ...(listId ? { listId } : {}),
        ...(signals.creatorId ? { creatorId: signals.creatorId } : {}),
        ...(signals.threadId ? { threadId: signals.threadId } : {}),
        ...(signals.filenamePrefix ? { filenamePrefix: signals.filenamePrefix } : {}),
      };
      const result = this.router.routeByRule({
        ref: { kind: decision.sourceKind, id: decision.sourceId, version: decision.sourceVersion },
        title: decision.sourceTitle ?? decision.sourceId,
        markdown: decision.sourceMarkdown ?? "",
        ...(Object.keys(entrySignals).length > 0 ? { entrySignals } : {}),
      });
      if (!result) continue;
      replayed += 1;
      this.insertJob(ROOM_RELATION_INDEX_JOB_TYPE, {
        sourceKind: decision.sourceKind,
        sourceId: decision.sourceId,
        sourceVersion: decision.sourceVersion,
        roomIds: result.roomIds,
      });
    }
    if (replayed > 0) this.wake();
    return { ok: true, matched, replayed };
  }

  // ───────────────────────── Room 注册表（plan §3.1/§7.2） ─────────────────────────

  roomGraph(visibility: RoomRelationVisibility = "active"): RoomGraphDto {
    return this.relationRegistry.graph(visibility);
  }

  roomRelations(roomId: string, visibility: RoomRelationVisibility = "active"): RoomGraphDto | null {
    return this.relationRegistry.relationsOfRoom(this.canonicalRoomId(roomId), visibility);
  }

  roomRelationEvidence(id: string, offset = 0, limit = 50) {
    return this.relationRegistry.relationEvidence(id, offset, limit);
  }

  createRoomRelation(input: {
    fromRoomId: string;
    toRoomId: string;
    type: RoomRelationManualType;
    directed?: boolean;
    label?: string | null;
    note?: string | null;
  }): RoomRelationDto | null {
    const relation = this.relationRegistry.createManual({
      ...input,
      fromRoomId: this.canonicalRoomId(input.fromRoomId),
      toRoomId: this.canonicalRoomId(input.toRoomId),
    });
    this.roomDuplicateIndexTrigger?.();
    return relation;
  }

  updateRoomRelation(id: string, input: Parameters<RoomRelationRegistry["updateManual"]>[1]): RoomRelationDto | null {
    const relation = this.relationRegistry.updateManual(id, input);
    this.roomDuplicateIndexTrigger?.();
    return relation;
  }

  removeManualRoomRelation(id: string): RoomRelationDto | null | undefined {
    const relation = this.relationRegistry.removeManual(id);
    this.roomDuplicateIndexTrigger?.();
    return relation;
  }

  listRooms(origin?: "user" | "auto"): Array<{
    id: string;
    title: string;
    kind: string;
    origin: string;
    summary: string | null;
    aliases: string[];
    createdAt: Date;
    updatedAt: Date;
  }> {
    const conditions = [isNull(rooms.deletedAt), eq(rooms.lifecycle, "active")];
    if (origin) conditions.push(eq(rooms.origin, origin));
    return this.db.select().from(rooms)
      .where(and(...conditions))
      .orderBy(desc(rooms.updatedAt))
      .all()
      .map((row) => this.toRoomDto(row));
  }

  private toRoomDto(row: typeof rooms.$inferSelect): {
    id: string;
    title: string;
    kind: string;
    origin: string;
    summary: string | null;
    aliases: string[];
    createdAt: Date;
    updatedAt: Date;
  } {
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      origin: row.origin,
      summary: row.summary,
      aliases: row.aliases ?? [],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * 渲染器上报 Room 的 upsert 语义（plan §7.2）：
   * 命中 origin=auto 行视为认领——翻转为 user，旧 title 记入 aliases；
   * ED4：无户口实体的 Room 顺手种子化（已晋升态，evidence 视为已满足）。
   */
  upsertRoom(input: { id: string; title: string; kind?: string }): {
    id: string;
    title: string;
    kind: string;
    origin: string;
    summary: string | null;
    aliases: string[];
    createdAt: Date;
    updatedAt: Date;
  } {
    const now = new Date();
    const existing = this.db.select().from(rooms).where(eq(rooms.id, input.id)).get();
    if (existing && existing.lifecycle !== "active") {
      const canonical = this.db.select().from(rooms).where(eq(rooms.id, this.canonicalRoomId(input.id))).get();
      return this.toRoomDto(canonical ?? existing);
    }
    if (!existing) {
      this.db.insert(rooms).values({
        id: input.id,
        title: input.title.trim().slice(0, 120),
        kind: input.kind?.trim() || "议题",
        origin: "user",
        createdAt: now,
        updatedAt: now,
      }).run();
    } else {
      const aliases = new Set(existing.aliases ?? []);
      if (existing.title !== input.title.trim()) aliases.add(existing.title);
      this.db.update(rooms).set({
        title: input.title.trim().slice(0, 120),
        ...(input.kind?.trim() ? { kind: input.kind.trim() } : {}),
        origin: "user",
        aliases: aliases.size > 0 ? [...aliases] : null,
        deletedAt: null,
        updatedAt: now,
      }).where(eq(rooms.id, input.id)).run();
    }
    const row = this.db.select().from(rooms).where(eq(rooms.id, input.id)).get();
    // 户口实体同步：新建种子化；改名同步到实体（旧名进 aliases）
    const entity = this.entityRegistry.seedRoomEntity({
      id: row!.id,
      title: row!.title,
      kind: row!.kind,
      aliases: row!.aliases ?? [],
    });
    // 手动建/更新 Room：户口实体绑定后 FA 关系端点 Room 引用同步回填
    // （与晋升/认领路径对齐；无条件执行——同名 Room 也可能有待回填的关系行）。
    if (entity) {
      try { this.faRelations.backfillRoomIds(entity.id, row!.id); } catch { /* best-effort */ }
    }
    if (entity && entity.name !== row!.title) {
      this.entityRegistry.updateEntityIdentity(entity.id, {
        name: row!.title,
        addAliases: row!.aliases ?? [],
      });
      // 手动建/改名 Room 的户口实体：FA 关系端点 Room 引用同步回填
      // （upsertRoom 也是手动建 Room 的路径，与晋升/认领路径对齐）。
      try { this.faRelations.backfillRoomIds(entity.id, row!.id); } catch { /* best-effort */ }
    }
    this.relationRegistry.recomputeAll();
    this.roomDuplicateIndexTrigger?.();
    enqueueSearchIndex(this.db, { itemType: "room", refId: input.id, priority: "high" });
    return this.toRoomDto(row!);
  }

  /**
   * 手动建 Room 的实体认领（ContextRoom enrich 回写触发）：绑定后本 Room
   * 成为路由目标，后续资料解析命中这些实体即沉淀进来（与推荐晋升同语义）。
   * 返回实际认领数。
   */
  claimRoomEntities(roomId: string, entities: Array<{ name: string; kind: string }>): number {
    const canonical = this.canonicalRoomId(roomId);
    const claimed = this.entityRegistry.claimEntitiesForRoom(canonical, entities);
    if (claimed > 0) {
      // 认领即晋升（weak/ready → room）：FA 关系端点的 Room 引用同步回填，
      // 否则以该实体为端点的语义关系确认后投影不了房边（与晋升路径对齐）。
      const bound = this.db.select({ id: entitiesTable.id }).from(entitiesTable)
        .where(eq(entitiesTable.roomId, canonical)).all();
      for (const entity of bound) {
        try { this.faRelations.backfillRoomIds(entity.id, canonical); } catch { /* best-effort */ }
      }
      this.relationRegistry.recomputeAll();
      this.roomDuplicateIndexTrigger?.();
    }
    return claimed;
  }

  /** 软删除（默认策略：wiki 归档不删、documents/links 保留、候选池剔除）。 */
  deleteRoom(roomId: string): boolean {
    const existing = this.db.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, roomId)).get();
    if (!existing) return false;
    void this.retireRoomWiki(roomId, "渲染器上报删除");
    this.db.update(entitiesTable).set({ status: "archived", updatedAt: new Date() })
      .where(eq(entitiesTable.roomId, roomId)).run();
    this.relationRegistry.recomputeAll();
    this.roomDuplicateIndexTrigger?.();
    return true;
  }

  /** Room 资料清单 = 派生视图（room_doc_links ⨝ documents，plan §3.2），不进 rooms 行。 */
  roomMaterials(roomId: string): Array<{
    documentId: string;
    title: string;
    version: number;
    updatedAt: Date;
    ingested: boolean;
  }> {
    roomId = this.canonicalRoomId(roomId);
    const docs = this.db.select({ document: documents, linkedAt: roomDocumentLinks.linkedAt })
      .from(roomDocumentLinks)
      .innerJoin(documents, eq(roomDocumentLinks.documentId, documents.id))
      .where(eq(roomDocumentLinks.roomId, roomId))
      .orderBy(asc(roomDocumentLinks.linkedAt))
      .all();
    if (docs.length === 0) return [];
    const confirmed = this.db.select({
      sourceId: routeDecisions.sourceId,
      primaryRoomId: routeDecisions.primaryRoomId,
      evidence: routeDecisions.evidence,
    })
      .from(routeDecisions)
      .where(and(
        eq(routeDecisions.sourceKind, "everroom-doc"),
        eq(routeDecisions.status, "confirmed"),
      ))
      .all();
    const ingested = new Set<string>();
    for (const row of confirmed) {
      // 多对多沉淀：主房指针或落盘账本任一命中本房即算已沉淀
      if (row.primaryRoomId === roomId
        || ingestLedgerOf(row).some((entry) => entry.roomId === roomId)) {
        ingested.add(row.sourceId);
      }
    }
    return docs.map(({ document }) => ({
      documentId: document.id,
      title: document.title,
      version: document.version,
      updatedAt: document.updatedAt,
      ingested: ingested.has(document.id),
    }));
  }

  /** Room 详情投影：资料集合是事实源，LLM 只负责汇总，不直接改用户 Room 数据。 */
  async roomContext(roomId: string): Promise<RoomContextSummary> {
    roomId = this.canonicalRoomId(roomId);
    const rows = this.db.select({ document: documents })
      .from(roomDocumentLinks)
      .innerJoin(documents, eq(roomDocumentLinks.documentId, documents.id))
      .where(and(eq(roomDocumentLinks.roomId, roomId), isNull(documents.deletedAt)))
      .orderBy(desc(documents.updatedAt))
      .all()
      .filter(({ document }) => document.status === "active");
    const sourceDocuments = rows.map(({ document }) => ({
      documentId: document.id,
      title: document.title,
      version: document.version,
      updatedAt: document.updatedAt.toISOString(),
    }));
    // 已路由进本 Room 的连接器邮件/日历：详情的日程、待办生成由此覆盖（正文取路由审计快照）。
    const connectorSources = this.roomConnectorSources(roomId);
    const key = [
      ...sourceDocuments.map((item) => `${item.documentId}:${item.version}`),
      ...connectorSources.map((item) => `${item.sourceKind}:${item.sourceId}:${item.version}`),
    ].join("\u0000");
    const cached = this.roomContextCache.get(roomId);
    if (cached?.key === key) return cached.value;

    const fallbackStatus = sourceDocuments.length > 0
      ? `已收录 ${sourceDocuments.length} 份文档，最新资料《${sourceDocuments[0]!.title}》已更新。`
      : "";
    let context: RoomContextResult = {
      overview: fallbackStatus,
      status: fallbackStatus,
      nextSteps: [],
      entities: [],
      actionItems: [],
      meetings: [],
    };
    const sourceCount = rows.length + connectorSources.length;
    let cacheable = !this.llm || sourceCount === 0;
    if (this.llm && sourceCount > 0) {
      const room = this.db.select({ title: rooms.title }).from(rooms).where(eq(rooms.id, roomId)).get();
      try {
        const generated = await this.llm.summarizeRoom(
          room?.title ?? roomId,
          [
            ...rows.map(({ document }) => ({
              title: document.title,
              markdown: tiptapToMarkdown(document.contentJson as TiptapJsonContent),
            })),
            ...connectorSources.map((item) => ({
              title: item.title,
              markdown: item.markdown,
              label: item.sourceKind === "calendar-event"
                ? "日历事件"
                : item.sourceKind === "todo" ? "待办" : "邮件",
            })),
          ],
        );
        const sourceTitles = new Set([
          ...sourceDocuments.map((document) => document.title),
          ...connectorSources.map((item) => item.title),
        ]);
        context = {
          ...generated,
          status: generated.status || fallbackStatus,
          actionItems: generated.actionItems.filter((item) => sourceTitles.has(item.sourceTitle)),
          meetings: generated.meetings.filter((item) => sourceTitles.has(item.sourceTitle)),
        };
        cacheable = true;
      } catch (error) {
        this.logger.warn(
          { event: "knowledge.room_context.failed", roomId, error: error instanceof Error ? error.message : String(error) },
          "Room context refresh failed; using document fallback",
        );
      }
    }
    const value: RoomContextSummary = {
      roomId,
      generatedAt: new Date().toISOString(),
      sourceDocuments,
      sourceConnectors: connectorSources.map(({ sourceKind, sourceId, version, title }) => ({
        sourceKind, sourceId, version, title,
      })),
      ...context,
    };
    if (cacheable) this.roomContextCache.set(roomId, { key, value });
    return value;
  }

  /**
   * 本 Room 已路由命中的连接器来源（邮件/日历）：按 (kind,id) 取最新一版
   * route_decisions 的正文快照，按路由时间倒序截 8 条（LLM 预算内，排在文档之后）。
   * nango 历史日历曾落 "mail" kind，一并列回收敛。
   */
  private roomConnectorSources(roomId: string): Array<{
    sourceKind: "mail" | "calendar-event" | "todo";
    sourceId: string;
    version: number;
    title: string;
    markdown: string;
  }> {
    const memberships = this.db.select({
      sourceKind: roomSourceMemberships.sourceKind,
      sourceId: roomSourceMemberships.sourceId,
    })
      .from(roomSourceMemberships)
      .where(and(
        eq(roomSourceMemberships.roomId, roomId),
        inArray(roomSourceMemberships.sourceKind, ["mail", "calendar-event", "todo"]),
      ))
      .all();
    if (memberships.length === 0) return [];
    const snapshots = this.db.select({
      sourceKind: routeDecisions.sourceKind,
      sourceId: routeDecisions.sourceId,
      sourceVersion: routeDecisions.sourceVersion,
      sourceTitle: routeDecisions.sourceTitle,
      sourceMarkdown: routeDecisions.sourceMarkdown,
      createdAt: routeDecisions.createdAt,
    })
      .from(routeDecisions)
      .where(and(
        inArray(routeDecisions.sourceKind, ["mail", "calendar-event", "todo"]),
        or(...memberships.map((item) =>
          and(eq(routeDecisions.sourceKind, item.sourceKind), eq(routeDecisions.sourceId, item.sourceId)))),
        isNotNull(routeDecisions.sourceMarkdown),
      ))
      .orderBy(desc(routeDecisions.sourceVersion))
      .all();
    const latest = new Map<string, (typeof snapshots)[number]>();
    for (const snapshot of snapshots) {
      const key = `${snapshot.sourceKind}\x00${snapshot.sourceId}`;
      if (!latest.has(key)) latest.set(key, snapshot);
    }
    return [...latest.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 8)
      .map((snapshot) => ({
        sourceKind: snapshot.sourceKind as "mail" | "calendar-event" | "todo",
        sourceId: snapshot.sourceId,
        version: snapshot.sourceVersion,
        title: snapshot.sourceTitle?.trim() || "（无标题）",
        markdown: snapshot.sourceMarkdown ?? "",
      }))
      .filter((item) => item.markdown.length > 0);
  }
}

export interface RoomContextSummary extends RoomContextResult {
  roomId: string;
  generatedAt: string;
  sourceDocuments: Array<{
    documentId: string;
    title: string;
    version: number;
    updatedAt: string;
  }>;
  /** 参与本次生成的已路由连接器来源（邮件/日历），供前端展示与测试断言。 */
  sourceConnectors: Array<{
    sourceKind: "mail" | "calendar-event" | "todo";
    sourceId: string;
    version: number;
    title: string;
  }>;
}

/**
 * 连接器来源的确定性标签：sourceId 形如 connector:<provider>:<connectionId>:<kind>:<id>
 * （nango 直传）时推导为连接级 `connector:<provider>:<connectionId>`，与 nango
 * ingest 入口写入信封的 entrySignals.sourceTag 同构；非连接器 sourceId 返回 null。
 */
export function connectorSourceTagOf(sourceId: string): string | null {
  if (!sourceId.startsWith("connector:")) return null;
  const [provider, connectionId] = sourceId.slice("connector:".length).split(":");
  return provider && connectionId ? `connector:${provider}:${connectionId}` : null;
}

/**
 * 决策快照 markdown 的「组织者：」行 → 日历地址。回填用：历史决策没有
 * entrySignals 快照，日历级 calendarId 只能从组织者行近似（自己日历上的
 * 事件组织者即日历 id；新建决策走 ingest entrySignals 的精确 scope id）。
 */
export function calendarOrganizerOf(markdown: string): string | null {
  const line = markdown.split("\n").find((candidate) => candidate.startsWith("组织者："));
  if (!line) return null;
  const bracket = line.match(/<([^>]+)>/);
  const address = (bracket?.[1] ?? line.slice("组织者：".length)).trim();
  return address.includes("@") ? address : null;
}

/**
 * 决策快照 markdown frontmatter 的 `list_id:` → 待办清单 id。回填用：
 * 历史决策没有 entrySignals 快照，清单级 listId 从渲染器写进 markdown 的
 * frontmatter 确定性还原（connectorTodoToMarkdown 恒写 list_id 键）。
 */
export function todoListIdOf(markdown: string): string | null {
  if (!markdown.startsWith("---")) return null;
  const end = markdown.indexOf("\n---", 3);
  if (end < 0) return null;
  const line = markdown.slice(0, end).split("\n").find((candidate) => candidate.startsWith("list_id:"));
  if (!line) return null;
  const value = line.slice("list_id:".length).trim().replace(/^["']|["']$/g, "");
  return value && value !== "null" ? value : null;
}
