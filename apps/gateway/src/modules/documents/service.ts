import { randomUUID } from "node:crypto";
import type {
  AgentActiveDocumentContext,
  DocumentBlockResolution,
  DocumentBlockBacklink,
  DocumentBlockSummary,
  DocumentEvent,
  DocumentOverviewView,
  DocumentSectionPreviewInput,
  DocumentSectionPreviewResult,
  DocumentVersionSummary,
  DocumentVersionSnapshot,
  DocumentDiffResult,
  ImportRoomDocumentInput,
  MoveRoomDocumentInput,
  MoveRoomDocumentsResult,
  MovedRoomDocument,
  ResolveDocumentBlockReferencesInput,
  RoomDocument,
  SaveRoomDocumentInput,
  TiptapJsonContent,
} from "@nxcore/agent-contract";
import { and, asc, eq, sql } from "drizzle-orm";
import { freshenDocumentContent } from "@nxcore/document-model";
import type { AgentRuntime } from "@nxcore/agent-runtime";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  documentVersions,
  documents,
  jobs,
  roomDocumentLinks,
} from "../../infrastructure/database/schema.js";
import {
  documentBodyContent,
  findBlockPath,
  nodeAtPath,
  tiptapText,
} from "./content-model.js";
import { DocumentEventBroker } from "./event-broker.js";
import { DocumentServiceError } from "./errors.js";
import { DOCUMENT_HISTORY_BACKFILL_JOB_TYPE } from "./integration-outbox.js";
import {
  DocumentCommitService,
  DocumentContentEngine,
  DocumentLifecycleService,
  DocumentQueryService,
  DocumentRepository,
  DocumentRoomMoveService,
  YjsHistoryService,
  type AtomicDocumentCreateInput,
  type AtomicDocumentCommitInput,
} from "./core/index.js";
import { agentDocumentMarkdown, parseImportedMarkdown, sanitizeAgentDocumentTables } from "./agent-markdown.js";
import {
  canonicalOverviewText,
  invokeOverviewGeneration,
  overviewEligibility,
  parseCanonicalOverview,
  type ParsedOverview,
} from "./overview.js";
import {
  invokeSectionPreviewGeneration,
  sectionEligibility,
  sectionPlainText,
} from "./section-preview.js";
import type { SelectionRewriteContentResolver } from "./capabilities/selection-rewrite-content.js";
import type { DocWriterDraftResolver } from "./capabilities/doc-writer-content.js";

export { DocumentServiceError } from "./errors.js";

const TRANSACTION_MAX_BYTES = 2 * 1024 * 1024;

class DocumentWriteQueue {
  private tail = Promise.resolve();

  enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

export interface CommittedAgentDocument {
  sessionId: string;
  roomId: string;
  runId: string;
  documentId: string;
  title: string;
  markdown: string;
}

export interface PreparedAgentDocumentCommit {
  commit: AtomicDocumentCommitInput;
  afterCommit: (document?: RoomDocument) => void;
}

export type DocumentCommittedHandler = (document: CommittedAgentDocument) => void;

export interface AppliedAgentDocumentRewrite {
  sessionId: string;
  roomId: string;
  runId: string;
  operationId: string;
  documentId: string;
  title: string;
  instruction: string;
  originalText: string;
  replacementText: string;
}

export type DocumentRewriteAppliedHandler = (patch: AppliedAgentDocumentRewrite) => void;
export interface DocumentVersionAdvanceCoordination {
  mutate(tx: GatewayDatabase, now: Date): void;
  afterCommit?(): void;
}

export type DocumentVersionCommittedHandler = (
  documentId: string,
  currentVersion: number,
) => DocumentVersionAdvanceCoordination;

export type DocumentAfterCommitErrorHandler = (
  error: unknown,
  documentId: string,
  currentVersion: number,
) => void;

function assertContentJson(value: unknown): asserts value is TiptapJsonContent {
  if (!value || typeof value !== "object" || (value as { type?: unknown }).type !== "doc") {
    throw new DocumentServiceError("INVALID_CONTENT", "Document content must be a Tiptap document");
  }
}

function comparableDocumentTitle(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}\s]+/gu, "");
}

function stripRedundantLeadingDocumentHeading(
  source: TiptapJsonContent,
  title: string,
): { content: TiptapJsonContent; changed: boolean; removedHeadingLevel: number | null } {
  const content = structuredClone(documentBodyContent(source));
  const children = [...(content.content ?? [])];
  let changed = JSON.stringify(content) !== JSON.stringify(source);
  let removedHeadingLevel: number | null = null;
  const firstVisibleIndex = children.findIndex((node) =>
    tiptapText(node).trim().length > 0 || node.type !== "paragraph");
  const firstVisible = firstVisibleIndex >= 0 ? children[firstVisibleIndex] : undefined;
  if (
    firstVisible?.type === "heading"
    && comparableDocumentTitle(tiptapText(firstVisible)) === comparableDocumentTitle(title)
  ) {
    removedHeadingLevel = typeof firstVisible.attrs?.level === "number"
      ? firstVisible.attrs.level
      : null;
    children.splice(firstVisibleIndex, 1);
    changed = true;
  }
  return { content: { ...content, content: children }, changed, removedHeadingLevel };
}

function promoteBodyHeadings(
  source: TiptapJsonContent,
): { content: TiptapJsonContent; changed: boolean } {
  const children = [...(source.content ?? [])];
  const levels = children.flatMap((node) =>
    node.type === "heading" && typeof node.attrs?.level === "number"
      ? [node.attrs.level]
      : []);
  const shallowest = levels.length ? Math.min(...levels) : 2;
  const offset = Math.max(0, shallowest - 2);
  if (!offset) return { content: source, changed: false };
  return {
    content: {
      ...source,
      content: children.map((node) => {
        const level = node.type === "heading" ? node.attrs?.level : undefined;
        return typeof level === "number"
          ? { ...node, attrs: { ...node.attrs, level: Math.max(2, level - offset) } }
          : node;
      }),
    },
    changed: true,
  };
}

function normalizePersistedDocumentBody(
  source: TiptapJsonContent,
  title: string,
): { content: TiptapJsonContent; changed: boolean } {
  const stripped = stripRedundantLeadingDocumentHeading(source, title);
  const promoted = promoteBodyHeadings(stripped.content);
  return {
    content: promoted.content,
    changed: stripped.changed || promoted.changed,
  };
}

function normalizeAgentDocumentBody(
  source: TiptapJsonContent,
  title: string,
): { content: TiptapJsonContent; changed: boolean } {
  const stripped = stripRedundantLeadingDocumentHeading(source, title);
  const promoted = stripped.removedHeadingLevel !== null
    ? promoteBodyHeadings(stripped.content)
    : { content: stripped.content, changed: false };
  const children = [...(promoted.content.content ?? [])];
  let changed = stripped.changed || promoted.changed;
  const shiftHeadingHierarchy = children.some((node) =>
    node.type === "heading" && node.attrs?.level === 1);
  const normalizedChildren = children.map((node) => {
    const level = node.type === "heading" ? node.attrs?.level : undefined;
    if (!shiftHeadingHierarchy || typeof level !== "number") return node;
    changed = true;
    return { ...node, attrs: { ...node.attrs, level: Math.min(level + 1, 6) } };
  });
  return { content: { ...promoted.content, content: normalizedChildren }, changed };
}

function normalizeCompleteAgentDocumentBody(
  source: TiptapJsonContent,
  title: string,
): { content: TiptapJsonContent; changed: boolean } {
  const agentNormalized = normalizeAgentDocumentBody(source, title);
  const persisted = normalizePersistedDocumentBody(agentNormalized.content, title);
  const tables = sanitizeAgentDocumentTables(persisted.content);
  return {
    content: tables.content,
    changed: agentNormalized.changed || persisted.changed || tables.changed,
  };
}

export class DocumentService {
  private readonly queue = new DocumentWriteQueue();
  private readonly repository: DocumentRepository;
  private readonly contentEngine: DocumentContentEngine;
  private readonly commitService: DocumentCommitService;
  private readonly queryService: DocumentQueryService;
  private readonly lifecycleService: DocumentLifecycleService;
  private readonly moveService: DocumentRoomMoveService;
  private readonly yjsHistory: YjsHistoryService;

  /**
   * 改写信任收口（agent-architecture-optimization-plan §3）：
   * document.selection-rewrite 携带 invocationId 时的内容解析器。
   * 由 create-server 装配注入（orchestrator 取数 + 授权判定），
   * documents 模块不直接依赖 subagents / context-rooms。
   */
  resolveSelectionRewriteContent: SelectionRewriteContentResolver | null = null;

  /**
   * doc-writer 引用透传（doc-writer-subagent-plan M3/V2）：
   * write_append / patch_hunk 携带 invocationId 时的草稿内容解析器。
   * 由 create-server 装配注入（orchestrator 取数 + run 绑定授权）。
   */
  resolveDocWriterDraft: DocWriterDraftResolver | null = null;

  /**
   * Room 产物移动完成后的知识侧同步钩子（create-server 装配注入）：
   * 迁移 room_source_memberships / room_entity_mentions / room_entity_facts /
   * route_decisions 投影，重排搜索索引并触发两房概览再生成。
   * documents 模块不直接依赖 knowledge。
   */
  onDocumentMoved: ((moved: MovedRoomDocument) => void) | null = null;

  /**
   * 文档恢复后的知识侧撤销钩子（create-server 装配注入）：trash 期间知识清理
   * 已排队时，恢复要把还没执行的清掉，否则会删掉刚重建的投影。
   */
  restoreDocumentKnowledge: ((document: RoomDocument) => void) | null = null;

  constructor(
    private readonly db: GatewayDatabase,
    readonly broker: DocumentEventBroker,
    private readonly onDocumentCommitted?: DocumentCommittedHandler,
    private readonly onDocumentRewriteApplied?: DocumentRewriteAppliedHandler,
    private readonly onDocumentVersionCommitted?: DocumentVersionCommittedHandler,
    private readonly onAfterCommitError?: DocumentAfterCommitErrorHandler,
  ) {
    this.repository = new DocumentRepository(db);
    this.contentEngine = new DocumentContentEngine({
      findDocumentRoom: (documentId) => this.repository.get(documentId)?.roomId ?? null,
    });
    this.yjsHistory = new YjsHistoryService();
    this.commitService = new DocumentCommitService(db, this.repository, this.contentEngine, {}, this.yjsHistory);
    this.queryService = new DocumentQueryService(db, this.repository, this.contentEngine);
    this.moveService = new DocumentRoomMoveService(db);
    this.lifecycleService = new DocumentLifecycleService(db, this.repository, {
      trashed: (document) => this.publish(
        document.roomId,
        document.id,
        null,
        "document.changed",
        { document },
      ),
      restored: (document) => this.publish(
        document.roomId,
        document.id,
        null,
        "document.changed",
        { document },
      ),
      restoreKnowledge: (document) => this.restoreDocumentKnowledge?.(document),
      deleted: (document) => this.publish(
        document.roomId,
        document.id,
        null,
        "document.deleted",
        { documentId: document.id },
      ),
    });
    this.normalizeStoredDocuments();
  }

  list(roomId: string, trashed = false, origin?: "native" | "import"): RoomDocument[] {
    return this.queryService.list(roomId, trashed, origin);
  }

  /**
   * 单个产物移动到其它 Room：改属归属链接后，向源房广播 document.moved
   * （清单摘除）与向目标房广播 document.changed（清单新增），再交知识侧
   * 钩子同步索引与记忆投影。
   */
  moveToRoom(documentId: string, input: MoveRoomDocumentInput): Promise<MovedRoomDocument> {
    return this.queue.enqueue(() => {
      const moved = this.moveService.move(documentId, input.fromRoomId, input.roomId);
      this.publishMoved(moved);
      return moved;
    });
  }

  /** 批量移动（同源房多选 → 同一目标房）：逐条发事件，失败整体回滚到调用方提示。 */
  moveManyToRoom(
    documentIds: string[],
    input: MoveRoomDocumentInput,
  ): Promise<MoveRoomDocumentsResult> {
    return this.queue.enqueue(() => {
      const items = this.moveService.moveMany(documentIds, input.fromRoomId, input.roomId);
      for (const moved of items) this.publishMoved(moved);
      return { items };
    });
  }

  private publishMoved(moved: MovedRoomDocument): void {
    this.publish(moved.fromRoomId, moved.documentId, null, "document.moved", {
      documentId: moved.documentId,
      fromRoomId: moved.fromRoomId,
      toRoomId: moved.toRoomId,
      title: moved.title,
    });
    this.publish(moved.toRoomId, moved.documentId, null, "document.changed", {
      document: moved.document,
    });
    try {
      this.onDocumentMoved?.(moved);
    } catch {
      // 知识侧同步失败不回滚移动（清单归属已正确），索引在下次重排时自愈。
    }
  }

  get(documentId: string): RoomDocument | null {
    return this.queryService.get(documentId);
  }

  listBlocks(documentId: string): DocumentBlockSummary[] {
    return this.queryService.listBlocks(documentId);
  }

  listBlockBacklinks(documentId: string, blockId?: string): DocumentBlockBacklink[] {
    return this.queryService.listBlockBacklinks(documentId, blockId);
  }

  /**
   * 版本变更概览（历史面板"AI 概览标题"，也是懒加载升级入口）：已有 AI
   * 概览直接返回缓存；只有本地摘要（不重要变更保存时的占位，或先前 AI
   * 失败的回退）或没有摘要时才重新生成。AI 可用时用 background 模型对
   * diff 摘要生成一句话标题（如"标题更改为《X》"）；不可用/失败时退回本地
   * 规则摘要（标题对比 + 段落增删计数 + 首个变更小标题）。
   */
  async versionChangeSummary(
    documentId: string,
    version: number,
    runtime?: AgentRuntime | null,
  ): Promise<{ version: number; summary: string; source: "ai" | "local" }> {
    // AI 概览已生成过（保存时自动生成或先前懒加载回填）直接返回；本地
    // 占位摘要不走缓存，让面板每次打开都能升级重试 AI。
    const cached = this.repository.getVersion(documentId, version);
    if (cached?.changeSummary && cached.changeSummarySource === "ai") {
      return { version, summary: cached.changeSummary, source: "ai" };
    }
    const evidence = this.computeChangeEvidence(documentId, version);
    const result = await this.generateChangeSummary(documentId, version, evidence, runtime);
    // 懒加载结果回填落库（下次 listVersions 直接带上）。
    this.repository.updateVersionChangeSummary(documentId, version, result.summary, result.source);
    return result;
  }

  /**
   * 保存时自动生成入口：由 change-summary worker 在 document.changed 事件后
   * 异步驱动，不阻塞保存事务。重要变更生成 AI 概览；不重要变更不调 AI，
   * 先把本地规则摘要（变更内容摘录）落库占位，等历史面板打开时再懒加载
   * 升级为 AI 概览（versionChangeSummary）。
   */
  async maybeGenerateSummaryOnCommit(
    documentId: string,
    version: number,
    runtime?: AgentRuntime | null,
  ): Promise<{ generated: boolean; summary?: string }> {
    const existing = this.repository.getVersion(documentId, version);
    if (!existing) return { generated: false };
    if (existing.changeSummary) return { generated: false, summary: existing.changeSummary };
    const evidence = this.computeChangeEvidence(documentId, version);
    if (!evidence.important) {
      this.repository.updateVersionChangeSummary(documentId, version, evidence.localSummary, "local");
      return { generated: false, summary: evidence.localSummary };
    }
    const result = await this.generateChangeSummary(documentId, version, evidence, runtime);
    this.repository.updateVersionChangeSummary(documentId, version, result.summary, result.source);
    return { generated: true, summary: result.summary };
  }

  /**
   * 文档速览读取：overview 3 列 + 基于当前正文的空短判定。落库值是
   * canonical 三段式文本，读回解析必成功；极端情况（库被外部改动）解析
   * 失败时降级为原文当主题，绝不让 GET 500。
   */
  getDocumentOverview(documentId: string): Omit<DocumentOverviewView, "aiAvailable"> {
    const document = this.get(documentId);
    if (!document) throw new DocumentServiceError("NOT_FOUND", `Document ${documentId} not found`, 404);
    const eligibility = overviewEligibility(
      tiptapText(documentBodyContent(document.contentJson)).trim().length,
    );
    const row = this.repository.getOverview(documentId);
    if (!row?.overviewText) {
      return {
        documentId,
        topic: null,
        points: [],
        conclusion: null,
        generatedAtVersion: null,
        generatedAt: null,
        ...eligibility,
      };
    }
    let parsed: ParsedOverview | null;
    try {
      parsed = parseCanonicalOverview(row.overviewText);
    } catch {
      // canonical 落库值理论上必可解析；被外部改动时降级为原文当主题。
      parsed = { topic: row.overviewText.trim(), points: [], conclusion: "" };
    }
    return {
      documentId,
      topic: parsed.topic,
      points: parsed.points,
      conclusion: parsed.conclusion || null,
      generatedAtVersion: row.overviewVersion,
      generatedAt: row.overviewGeneratedAt?.toISOString() ?? null,
      ...eligibility,
    };
  }

  /**
   * 文档速览生成：整篇正文 →「主题/要点/结论」。同步调用（两次尝试，
   * 第二次带解析反馈）；生成只写 overview 3 列，不触碰 content_json /
   * version——速览绝不修改正文。AI 未配置 / 空短文档是调用方需展示的
   * 明确状态（503 / 422），不是内部错误。
   */
  async generateDocumentOverview(
    documentId: string,
    runtime?: AgentRuntime | null,
  ): Promise<Omit<DocumentOverviewView, "aiAvailable">> {
    const document = this.get(documentId);
    if (!document) throw new DocumentServiceError("NOT_FOUND", `Document ${documentId} not found`, 404);
    if (document.deletedAt) throw new DocumentServiceError("DOCUMENT_TRASHED", "Document is in trash", 409);
    const eligibility = overviewEligibility(
      tiptapText(documentBodyContent(document.contentJson)).trim().length,
    );
    if (!eligibility.eligible) {
      throw new DocumentServiceError(
        "DOCUMENT_OVERVIEW_TOO_SHORT",
        eligibility.reason === "empty" ? "文档没有正文内容，无法生成速览" : "文档内容过短，无需生成速览",
        422,
        { reason: eligibility.reason },
      );
    }
    if (!runtime) {
      throw new DocumentServiceError("DOCUMENT_OVERVIEW_AI_UNAVAILABLE", "AI 服务未配置，无法生成文档速览", 503);
    }
    // 优先 markdown 序列化（保留标题/列表结构，摘要质量更高），失败回退纯文本。
    let contentMarkdown: string;
    try {
      contentMarkdown = agentDocumentMarkdown.serialize(documentBodyContent(document.contentJson));
    } catch {
      contentMarkdown = tiptapText(documentBodyContent(document.contentJson));
    }
    let parsed: ParsedOverview;
    try {
      parsed = await invokeOverviewGeneration(runtime, {
        title: document.title,
        contentMarkdown,
        sessionId: `doc-overview-${documentId}`,
      });
    } catch (error) {
      throw new DocumentServiceError(
        "DOCUMENT_OVERVIEW_GENERATION_FAILED",
        error instanceof Error ? error.message : "速览生成失败，请稍后重试",
        502,
      );
    }
    this.repository.updateDocumentOverview(documentId, canonicalOverviewText(parsed), document.version);
    return {
      documentId,
      topic: parsed.topic,
      points: parsed.points,
      conclusion: parsed.conclusion,
      generatedAtVersion: document.version,
      generatedAt: new Date().toISOString(),
      eligible: true,
      reason: "ok",
    };
  }

  /**
   * 章节刻度线 hover 的 AI 章节预览：正文 markdown 与 contentHash 由渲染层
   * 随请求携带（网关不解析章节结构）。contentHash 命中持久缓存直接返回
   * （优先于 AI 未配置——撤配置后旧预览仍可看）；未命中且正文没变才不重
   * 生成。只写 document_section_previews 表，不触碰 documents 行。
   */
  async getOrGenerateSectionPreview(
    documentId: string,
    input: DocumentSectionPreviewInput,
    runtime?: AgentRuntime | null,
  ): Promise<DocumentSectionPreviewResult> {
    const document = this.get(documentId);
    if (!document) throw new DocumentServiceError("NOT_FOUND", `Document ${documentId} not found`, 404);
    if (document.deletedAt) throw new DocumentServiceError("DOCUMENT_TRASHED", "Document is in trash", 409);
    const eligibility = sectionEligibility(sectionPlainText(input.sectionMarkdown).length);
    if (!eligibility.eligible) {
      throw new DocumentServiceError(
        "SECTION_PREVIEW_TOO_SHORT",
        eligibility.reason === "empty" ? "章节没有正文内容，无法生成预览" : "章节内容过短，无需生成预览",
        422,
        { reason: eligibility.reason },
      );
    }
    const cached = this.repository.getSectionPreview(documentId, input.blockId);
    if (cached && cached.contentHash === input.contentHash) {
      return {
        documentId,
        blockId: input.blockId,
        preview: cached.previewText,
        generatedAt: cached.generatedAt.toISOString(),
        cached: true,
      };
    }
    if (!runtime) {
      throw new DocumentServiceError("SECTION_PREVIEW_AI_UNAVAILABLE", "AI 服务未配置，无法生成章节预览", 503);
    }
    let preview: string;
    try {
      preview = await invokeSectionPreviewGeneration(runtime, {
        headingText: input.headingText,
        sectionMarkdown: input.sectionMarkdown,
      }, `doc-section-preview-${documentId}-${input.blockId}`);
    } catch (error) {
      throw new DocumentServiceError(
        "SECTION_PREVIEW_GENERATION_FAILED",
        error instanceof Error ? error.message : "章节预览生成失败，请稍后重试",
        502,
      );
    }
    this.repository.upsertSectionPreview(documentId, {
      blockId: input.blockId,
      headingText: input.headingText,
      previewText: preview,
      contentHash: input.contentHash,
    });
    return {
      documentId,
      blockId: input.blockId,
      preview,
      generatedAt: new Date().toISOString(),
      cached: false,
    };
  }

  /** 重要性判定：标题变更 / 小节增删 / 变更块 ≥3 / 首个版本。 */
  private computeChangeEvidence(documentId: string, version: number): {
    important: boolean;
    localSummary: string;
    aiEvidence: string;
  } {
    const target = this.getVersionSnapshot(documentId, version);
    if (!target) throw new DocumentServiceError("NOT_FOUND", `版本 ${String(version)} 不存在`, 404);
    const previousVersion = version - 1;
    const previous = previousVersion >= 1 ? this.getVersionSnapshot(documentId, previousVersion) : null;

    const titleChanged = previous !== null && previous.title !== target.title;
    const localParts: string[] = [];
    if (!previous) localParts.push("初始版本");
    if (titleChanged) localParts.push(`标题更改为《${target.title}》`);
    const diff = previous ? this.diff(documentId, previousVersion, version) : null;
    let addedText = "";
    let removedText = "";
    let added = 0;
    let removed = 0;
    let headingChanged = false;
    if (diff) {
      for (const block of diff.blocks) {
        if (block.status === "removed") {
          removed += 1;
          if (!removedText) removedText = this.plainExcerpt(block.before);
          if (block.type === "heading") headingChanged = true;
        } else if (block.status === "added" || block.status === "modified") {
          added += 1;
          if (!addedText) {
            const heading = this.firstHeadingText(block.after);
            addedText = heading ?? this.plainExcerpt(block.after);
          }
          if (block.type === "heading") headingChanged = true;
        }
      }
    }
    if (added > 0 || removed > 0) {
      const parts: string[] = [];
      if (added > 0) parts.push(`新增/修改 ${String(added)} 段`);
      if (removed > 0) parts.push(`删除 ${String(removed)} 段`);
      if (addedText) parts.push(`「${addedText.slice(0, 30)}」`);
      localParts.push(parts.join("，"));
    } else if (!titleChanged && previous) {
      localParts.push("无重点改动");
    }
    const important = !previous || titleChanged || headingChanged || added + removed >= 3;
    const aiEvidence = [
      `旧标题：${previous?.title ?? "（无）"}`,
      `新标题：${target.title}`,
      `变更统计：新增/修改 ${String(added)} 段，删除 ${String(removed)} 段`,
      addedText ? `新增内容摘录：${addedText.slice(0, 200)}` : null,
      removedText ? `删除内容摘录：${removedText.slice(0, 120)}` : null,
    ].filter(Boolean).join("\n");
    return { important, localSummary: localParts.join("；") || "无重点改动", aiEvidence };
  }

  private async generateChangeSummary(
    documentId: string,
    version: number,
    evidence: { localSummary: string; aiEvidence: string },
    runtime?: AgentRuntime | null,
  ): Promise<{ version: number; summary: string; source: "ai" | "local" }> {
    if (!runtime) return { version, summary: evidence.localSummary, source: "local" };
    try {
      const { invokeRuntime } = await import("../agent/invoke.js");
      const content = await invokeRuntime(runtime, [
        "任务：为文档版本变更生成一句概览标题（内部 UI 用）。输入是本地计算的变更证据。",
        "要求：中文，≤24 字，一个短语；优先点出最重要的变化（标题变更>新增章节>内容增删）。",
        "禁止编造证据中没有的内容；无实质变化时输出「细微调整」。",
        "只输出这一句话本身，不要任何前后缀、引号或解释。",
        "",
        evidence.aiEvidence,
      ].join("\n\n"), { sessionId: `doc-summary-${documentId}`, pageLabel: "internal", timeoutMs: 20_000 });
      const summary = content.trim().split("\n")[0]?.trim().slice(0, 40) ?? "";
      if (summary) return { version, summary, source: "ai" };
    } catch {
      // AI 失败退回本地摘要。
    }
    return { version, summary: evidence.localSummary, source: "local" };
  }

  private firstHeadingText(node: TiptapJsonContent | undefined): string | null {
    if (!node) return null;
    if (node.type === "heading") {
      const text = tiptapText(node);
      return text.trim() ? text.trim() : null;
    }
    for (const child of node.content ?? []) {
      const found = this.firstHeadingText(child);
      if (found) return found;
    }
    return null;
  }

  private plainExcerpt(node: TiptapJsonContent | undefined): string {
    if (!node) return "";
    return tiptapText(node).replace(/\s+/g, " ").trim();
  }

  listVersions(documentId: string, options: { limit?: number; beforeVersion?: number } = {}): DocumentVersionSummary[] {
    return this.queryService.listVersions(documentId, options);
  }

  getVersionSnapshot(documentId: string, version: number): DocumentVersionSnapshot | null {
    if (!this.get(documentId)) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
    return this.queryService.getVersionSnapshot(documentId, version);
  }

  diff(documentId: string, fromVersion: number | null, toVersion: number): DocumentDiffResult | null {
    if (!this.get(documentId)) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
    return this.queryService.diff(documentId, fromVersion, toVersion);
  }

  /**
   * 任意两份内容快照的结构化 diff（版本 diff 核心；外部导入候选 vs 当前版本
   * 等跨文档比较复用同一算法与渲染契约）。meta 里 toVersion 仅作展示回填。
   */
  diffContents(
    documentId: string,
    fromContent: TiptapJsonContent | null,
    toContent: TiptapJsonContent,
    meta: { fromVersion: number | null; toVersion: number },
  ): DocumentDiffResult {
    return this.queryService.yjsHistory.diffContents(documentId, fromContent, toContent, meta);
  }

  backfillYjsHistory(documentId: string, maxVersions = 50): number {
    if (!this.get(documentId)) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
    return this.yjsHistory.backfillDocument(this.db, documentId, maxVersions);
  }

  isYjsHistoryComplete(documentId: string): boolean {
    if (!this.get(documentId)) return false;
    return this.yjsHistory.isHistoryComplete(this.db, documentId);
  }

  retryYjsHistoryBackfill(documentId: string): void {
    if (!this.get(documentId)) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
    this.db.transaction((tx) => {
      const id = `document-history-backfill:${documentId}`;
      const existing = tx.select({ id: jobs.id }).from(jobs).where(and(
        eq(jobs.id, id),
        eq(jobs.type, DOCUMENT_HISTORY_BACKFILL_JOB_TYPE),
      )).get();
      const now = new Date();
      if (!existing) {
        tx.insert(jobs).values({
          id,
          type: DOCUMENT_HISTORY_BACKFILL_JOB_TYPE,
          status: "pending",
          payload: { documentId, attempts: 0 },
          createdAt: now,
          updatedAt: now,
        }).run();
        return;
      }
      tx.update(jobs).set({
        status: "pending",
        payload: { documentId, attempts: 0 },
        result: null,
        error: null,
        updatedAt: now,
      }).where(eq(jobs.id, id)).run();
    });
  }

  restoreVersion(documentId: string, version: number, baseVersion: number): Promise<RoomDocument> {
    return this.queue.enqueue(() => {
      const document = this.get(documentId);
      if (!document) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
      if (document.deletedAt) throw new DocumentServiceError("DOCUMENT_TRASHED", "Document is in trash", 409);
      if (document.activeTransactionId) throw new DocumentServiceError("DOCUMENT_BUSY", "Document is busy", 409);
      if (document.version !== baseVersion) {
        throw new DocumentServiceError("DOCUMENT_CONFLICT", "Document version has changed", 409);
      }
      const historical = this.db.select().from(documentVersions).where(and(
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.version, version),
      )).get();
      if (!historical) throw new DocumentServiceError("VERSION_NOT_FOUND", "Document version not found", 404);
      const historicalContent = this.yjsHistory.materialize(this.db, documentId, version)?.content
        ?? historical.contentJson as TiptapJsonContent | null;
      if (!historicalContent) throw new DocumentServiceError("VERSION_CONTENT_UNAVAILABLE", "Document version content is unavailable", 409);
      const nextVersion = document.version + 1;
      const coordination = this.onDocumentVersionCommitted?.(documentId, nextVersion);
      const content = normalizePersistedDocumentBody(
        historicalContent,
        historical.title,
      ).content;
      const restored = this.commitService.commit({
        documentId,
        roomId: document.roomId,
        title: historical.title,
        content,
        expectedVersion: baseVersion,
        version: nextVersion,
        ...(coordination ? { mutate: (tx, _normalized, now) => coordination.mutate(tx, now) } : {}),
      });
      this.completeVersionAdvance(coordination, documentId, restored.version);
      this.publish(restored.roomId, documentId, null, "document.changed", { document: restored });
      return restored;
    });
  }

  resolveBlockReferences(input: ResolveDocumentBlockReferencesInput): DocumentBlockResolution[] {
    return this.queryService.resolveBlockReferences(input);
  }

  validateActiveDocumentContext(
    context: AgentActiveDocumentContext,
    roomId: string | null,
  ): AgentActiveDocumentContext {
    const document = this.get(context.documentId);
    if (!document) throw new DocumentServiceError("NOT_FOUND", "Active document not found", 404);
    if (document.deletedAt) throw new DocumentServiceError("DOCUMENT_TRASHED", "Active document is in trash", 409);
    if (document.activeTransactionId) throw new DocumentServiceError("DOCUMENT_BUSY", "Active document is busy", 409);
    if (document.roomId !== context.roomId || (roomId && document.roomId !== roomId)) {
      throw new DocumentServiceError("ROOM_MISMATCH", "Active document belongs to another Room", 409);
    }
    if (document.version !== context.version) {
      throw new DocumentServiceError("DOCUMENT_CONFLICT", "Active document version has changed", 409, {
        currentVersion: document.version,
        currentDocument: document,
      });
    }
    const candidate = context.cursorAnchorCandidate;
    if (candidate) {
      const path = findBlockPath(document.contentJson, candidate.blockId);
      if (!path) throw new DocumentServiceError("BLOCK_NOT_FOUND", "Cursor block was not found", 409);
      const text = tiptapText(nodeAtPath(document.contentJson, path));
      const length = text.length;
      if (!Number.isSafeInteger(candidate.offset) || candidate.offset < 0 || candidate.offset > length) {
        throw new DocumentServiceError("ANCHOR_INVALID", "Cursor offset is outside the target block", 409);
      }
      if (candidate.offset > 0 && candidate.offset < length) {
        const previous = text.charCodeAt(candidate.offset - 1);
        const next = text.charCodeAt(candidate.offset);
        if (previous >= 0xD800 && previous <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) {
          throw new DocumentServiceError("ANCHOR_INVALID", "Cursor offset splits a Unicode character", 409);
        }
      }
    }
    return {
      ...context,
      roomId: document.roomId,
      documentId: document.id,
      title: document.title,
      version: document.version,
      defaultAnchor: "end",
    };
  }

  readDocumentForAgent(documentId: string, roomId: string): {
    document: RoomDocument;
    blocks: DocumentBlockSummary[];
    markdown: string;
  } {
    const document = this.get(documentId);
    if (!document) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
    if (document.roomId !== roomId) {
      throw new DocumentServiceError("ROOM_MISMATCH", "Document belongs to another Room", 409);
    }
    if (document.deletedAt) throw new DocumentServiceError("DOCUMENT_TRASHED", "Document is in trash", 409);
    const blocks = this.listBlocks(documentId);
    let markdown: string;
    try {
      markdown = agentDocumentMarkdown.serialize(documentBodyContent(document.contentJson));
    } catch {
      markdown = blocks.map((block) => `<!-- block:${block.blockId} type:${block.type} -->\n${block.textPreview}`).join("\n\n");
    }
    return { document, blocks, markdown };
  }

  import(input: ImportRoomDocumentInput): Promise<RoomDocument> {
    assertContentJson(input.contentJson);
    return this.queue.enqueue(() => {
      const existing = this.get(input.id);
      if (existing) {
        if (existing.roomId !== input.roomId) {
          throw new DocumentServiceError("ROOM_MISMATCH", "Document belongs to another Room", 409);
        }
        return existing;
      }
      const title = input.title.trim().slice(0, 120);
      const content = normalizePersistedDocumentBody(input.contentJson, title).content;
      const imported = this.commitService.create({
        documentId: input.id,
        roomId: input.roomId,
        title,
        content: freshenDocumentContent(content, input.id),
        version: 1,
        origin: input.origin ?? "import",
      });
      this.publish(input.roomId, input.id, null, "document.changed", { document: imported });
      return imported;
    });
  }

  syncExternalMarkdown(input: {
    documentId: string;
    roomId: string;
    title: string;
    markdown: string;
    /** 任务产物（workplan.md 等）标 native：出现在 Room 文档列表且可编辑。 */
    origin?: "native" | "import";
  }): Promise<RoomDocument> {
    const title = input.title.trim().slice(0, 120);
    if (!title) throw new DocumentServiceError("INVALID_TITLE", "Document title cannot be empty");
    const contentJson = normalizePersistedDocumentBody(this.parseMarkdown(input.markdown), title).content;
    const existing = this.get(input.documentId);
    if (!existing) {
      return this.import({
        id: input.documentId,
        roomId: input.roomId,
        title,
        contentJson,
        origin: input.origin ?? "import",
      });
    }
    if (existing.roomId !== input.roomId) {
      throw new DocumentServiceError("ROOM_MISMATCH", "Document belongs to another Room", 409);
    }
    return this.save(input.documentId, {
      baseVersion: existing.version,
      title,
      contentJson,
    });
  }

  save(documentId: string, input: SaveRoomDocumentInput): Promise<RoomDocument> {
    assertContentJson(input.contentJson);
    return this.queue.enqueue(() => {
      const current = this.get(documentId);
      if (!current) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
      if (current.deletedAt) {
        throw new DocumentServiceError("DOCUMENT_TRASHED", "Restore the document before editing it", 409);
      }
      if (current.activeTransactionId) {
        throw new DocumentServiceError("DOCUMENT_BUSY", "Agent is writing this document", 409);
      }
      const title = input.title === undefined ? current.title : input.title.trim();
      if (!title) throw new DocumentServiceError("INVALID_TITLE", "Document title cannot be empty");
      if (title.length > 120) {
        throw new DocumentServiceError("INVALID_TITLE", "Document title cannot exceed 120 characters");
      }
      const nextVersion = current.version + 1;
      const content = normalizePersistedDocumentBody(input.contentJson, title).content;
      const normalized = this.contentEngine.normalizeDocument(content, documentId, current.roomId, nextVersion);
      const contentChanged = JSON.stringify(current.contentJson) !== JSON.stringify(normalized.content);
      const titleChanged = current.title !== title;
      if (!contentChanged && !titleChanged) return current;
      if (current.version !== input.baseVersion) {
        throw new DocumentServiceError("DOCUMENT_CONFLICT", "Document version has changed", 409, {
          documentId,
          currentVersion: current.version,
          currentDocument: current,
          retryable: true,
          nextAction: "refresh_document_before_save",
        });
      }
      const coordination = this.onDocumentVersionCommitted?.(documentId, nextVersion);
      const updated = this.commitService.commit({
        documentId,
        roomId: current.roomId,
        title,
        content: normalized.content,
        expectedVersion: input.baseVersion,
        version: nextVersion,
        ...(coordination ? { mutate: (tx, _normalized, now) => coordination.mutate(tx, now) } : {}),
      });
      this.completeVersionAdvance(coordination, documentId, updated.version);
      this.publish(updated.roomId, documentId, null, "document.changed", { document: updated });
      return updated;
    });
  }

  prepareOperationCommit(documentId: string, input: SaveRoomDocumentInput): AtomicDocumentCommitInput {
    assertContentJson(input.contentJson);
    const current = this.get(documentId);
    if (!current) throw new DocumentServiceError("NOT_FOUND", "Document not found", 404);
    if (current.deletedAt) {
      throw new DocumentServiceError("DOCUMENT_TRASHED", "Restore the document before editing it", 409);
    }
    if (current.activeTransactionId) {
      throw new DocumentServiceError("DOCUMENT_BUSY", "Agent is writing this document", 409);
    }
    if (current.version !== input.baseVersion) {
      throw new DocumentServiceError("DOCUMENT_CONFLICT", "Document version has changed", 409, {
        currentVersion: current.version,
        currentDocument: current,
      });
    }
    const title = input.title === undefined ? current.title : input.title.trim();
    if (!title) throw new DocumentServiceError("INVALID_TITLE", "Document title cannot be empty");
    if (title.length > 120) {
      throw new DocumentServiceError("INVALID_TITLE", "Document title cannot exceed 120 characters");
    }
    const content = normalizePersistedDocumentBody(input.contentJson, title).content;
    return {
      documentId,
      roomId: current.roomId,
      title,
      content,
      expectedVersion: current.version,
      version: current.version + 1,
    };
  }

  prepareAgentDocumentDraft(input: {
    documentId: string;
    roomId: string;
    title: string;
    markdown: string;
  }): AtomicDocumentCreateInput {
    const title = input.title.trim();
    if (!title) throw new DocumentServiceError("INVALID_TITLE", "Document title cannot be empty");
    if (title.length > 120) {
      throw new DocumentServiceError("INVALID_TITLE", "Document title cannot exceed 120 characters");
    }
    if (Buffer.byteLength(input.markdown, "utf8") > TRANSACTION_MAX_BYTES) {
      throw new DocumentServiceError("SIZE_LIMIT", "Document operation exceeds 2 MiB");
    }
    const content = normalizeCompleteAgentDocumentBody(this.parseMarkdown(input.markdown), title).content;
    return {
      documentId: input.documentId,
      roomId: input.roomId,
      title,
      content,
    };
  }

  normalizeAgentDocumentChunk(title: string, markdown: string): string {
    if (!markdown) return markdown;
    const normalized = normalizeAgentDocumentBody(this.parseMarkdown(markdown), title);
    const tables = sanitizeAgentDocumentTables(normalized.content);
    return normalized.changed || tables.changed
      ? agentDocumentMarkdown.serialize(tables.content)
      : markdown;
  }

  /**
   * dispatch 期"agent 修改中"软租约（doc-writer 方案增补）：document_draft 在
   * doc-writer 计算期间占用文档，走既有 activeTransactionId 通路——编辑器
   * writing 态自动只读、手动保存服务端 DOCUMENT_BUSY。命名空间
   * `agent-modification:*`，绝不覆盖/清除 Operation Kernel 的真实租约；
   * patch_begin 接管前必须清掉（Kernel 租约获取要求 NULL）。
   */
  setAgentModificationLease(documentId: string, value: string | null): void {
    const document = this.get(documentId);
    if (!document) return;
    if (value === null) {
      if (!document.activeTransactionId?.startsWith("agent-modification:")) return;
      this.db.update(documents).set({ activeTransactionId: null }).where(eq(documents.id, documentId)).run();
    } else {
      if (document.activeTransactionId) return; // 真实租约或并发标记在场，让位
      this.db.update(documents).set({ activeTransactionId: value }).where(eq(documents.id, documentId)).run();
    }
    this.publish(document.roomId, documentId, null, "document.changed", { document: this.get(documentId) });
  }

  /** 启动清扫：崩溃残留的软租约（不属于任何 building Operation 的标记）。 */
  clearOrphanModificationLeases(): number {
    const rows = this.db.select({ id: documents.id }).from(documents)
      .where(sql`${documents.activeTransactionId} LIKE 'agent-modification:%'`).all();
    for (const row of rows) this.setAgentModificationLease(row.id, null);
    return rows.length;
  }

  prepareAgentDocumentFinalize(input: {
    operationId: string;
    documentId: string;
    roomId: string;
    title: string;
    markdown: string;
    sessionId: string;
    runId: string;
  }): PreparedAgentDocumentCommit {
    const draft = this.get(input.documentId);
    if (!draft
      || draft.roomId !== input.roomId
      || draft.status !== "draft"
      || draft.version !== 0
      || draft.activeTransactionId !== input.operationId) {
      throw new DocumentServiceError("DOCUMENT_BUSY", "Document draft is not owned by this operation", 409);
    }
    const normalizedBody = normalizeCompleteAgentDocumentBody(
      this.parseMarkdown(input.markdown),
      input.title,
    ).content;
    const markdown = agentDocumentMarkdown.serialize(normalizedBody);
    const prepared = this.prepareAgentDocumentDraft({ ...input, markdown });
    return {
      commit: {
        ...prepared,
        expectedVersion: 0,
        version: 1,
        status: "active",
        activeTransactionId: null,
        sourceTransactionId: input.operationId,
      },
      afterCommit: (document) => {
        if (!document) return;
        this.onDocumentCommitted?.({
          sessionId: input.sessionId,
          roomId: input.roomId,
          runId: input.runId,
          documentId: input.documentId,
          title: document.title,
          markdown,
        });
      },
    };
  }

  notifyDocumentRewriteApplied(input: AppliedAgentDocumentRewrite): void {
    this.onDocumentRewriteApplied?.(input);
  }

  delete(documentId: string): Promise<void> {
    return this.queue.enqueue(() => {
      this.lifecycleService.trash(documentId);
    });
  }

  restore(documentId: string): Promise<RoomDocument> {
    return this.queue.enqueue(() => {
      return this.lifecycleService.restore(documentId);
    });
  }

  deletePermanently(documentId: string): Promise<void> {
    return this.queue.enqueue(() => {
      this.lifecycleService.deletePermanently(documentId);
    });
  }

  emptyTrash(roomId: string): Promise<void> {
    return this.queue.enqueue(() => {
      this.lifecycleService.emptyTrash(roomId);
    });
  }


  private parseMarkdown(markdown: string): TiptapJsonContent {
    return parseImportedMarkdown(markdown) as TiptapJsonContent;
  }

  private normalizeStoredDocuments(): void {
    const rows = this.db.select({ document: documents, roomId: roomDocumentLinks.roomId })
      .from(documents)
      .innerJoin(roomDocumentLinks, eq(roomDocumentLinks.documentId, documents.id))
      .orderBy(asc(documents.createdAt)).all();
    for (const row of rows) {
      try {
        this.db.transaction((tx) => {
          const body = normalizePersistedDocumentBody(
            row.document.contentJson as TiptapJsonContent,
            row.document.title,
          );
          const normalized = this.contentEngine.normalizeStoredDocument(
            body.content,
            row.document.id,
            row.roomId,
            row.document.contentSchemaVersion,
            row.document.version,
          );
          // Each document is repaired atomically so one unavailable history
          // cannot leave partial writes or prevent healthy documents loading.
          if (body.changed || normalized.changed || row.document.contentSchemaVersion !== normalized.schemaVersion) {
            tx.update(documents).set({
              contentJson: normalized.content,
              contentSchemaVersion: normalized.schemaVersion,
            }).where(eq(documents.id, row.document.id)).run();
            tx.update(documentVersions).set({
              title: row.document.title,
              contentJson: normalized.content,
              contentSchemaVersion: normalized.schemaVersion,
            }).where(and(
              eq(documentVersions.documentId, row.document.id),
              eq(documentVersions.version, row.document.version),
            )).run();
            this.yjsHistory.rebuildDocument(tx, row.document.id);
          }
          this.repository.replaceProjection(tx, row.document.id, normalized);
        });
      } catch (error) {
        try {
          this.onAfterCommitError?.(error, row.document.id, row.document.version);
        } catch {}
      }
    }
  }

  private publish(
    roomId: string,
    documentId: string,
    operationId: string | null,
    type: DocumentEvent["type"],
    payload: unknown,
  ): void {
    this.broker.publish(this.createEvent(roomId, documentId, operationId, type, payload));
  }

  private completeVersionAdvance(
    coordination: DocumentVersionAdvanceCoordination | undefined,
    documentId: string,
    currentVersion: number,
  ): void {
    try {
      coordination?.afterCommit?.();
    } catch (error) {
      try {
        this.onAfterCommitError?.(error, documentId, currentVersion);
      } catch {}
    }
  }

  private createEvent(
    roomId: string,
    documentId: string,
    operationId: string | null,
    type: DocumentEvent["type"],
    payload: unknown,
  ): DocumentEvent {
    return {
      id: randomUUID(),
      roomId,
      documentId,
      operationId,
      type,
      occurredAt: new Date().toISOString(),
      payload,
    };
  }
}
