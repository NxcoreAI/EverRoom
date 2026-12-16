import { existsSync } from "node:fs";
import { readFile as readFileFromDisk, stat as statOnDisk } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { LogController } from "fastify";
import type { FastifyError } from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import websocket from "@fastify/websocket";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import {
  bundledAgentDefinitionsDir,
  DEFAULT_BACKGROUND_MAX_CONCURRENT,
  DEFAULT_DEFAULT_MAX_CONCURRENT,
  DEFAULT_SLIDES_DECK_CONCURRENCY,
  DEFAULT_SLIDES_MAX_CONCURRENT,
  type GatewayConfig,
} from "../config.js";
import { createDatabase } from "../infrastructure/database/client.js";
import { agentSessions } from "../infrastructure/database/schema.js";
import { eq, inArray } from "drizzle-orm";
import { channelAgentIdFromAgentId } from "@nxcore/agent-contract";
import { KnowledgeServiceClient, createKnowledgeTools } from "@nxcore/agent-runtime-pi";
import { systemRoutes } from "../modules/system/routes.js";
import { AgentEventBroker } from "../modules/agent/event-broker.js";
import { agentRoutes } from "../modules/agent/routes.js";
import { McpConfigManager, mcpRoutes } from "../modules/agent/mcp-routes.js";
import {
  ChannelMcpHost,
  channelToolsFromPiTools,
  channelToolsFromRuntimeTools,
} from "../modules/agent/channel-mcp-host.js";
import { channelMcpRoutes } from "../modules/agent/channel-mcp-routes.js";
import { AgentAccessMcpHost } from "../modules/agent-access/mcp-host.js";
import { agentAccessMcpRoutes } from "../modules/agent-access/mcp-routes.js";
import { agentAccessRoutes } from "../modules/agent-access/routes.js";
import { AgentAccessService } from "../modules/agent-access/service.js";
import { createAgentAccessTools } from "../modules/agent-access/tools.js";
import { AgentService } from "../modules/agent/service.js";
import { DocumentEventBroker } from "../modules/documents/event-broker.js";
import { DocumentMcpHost } from "../modules/documents/mcp-host.js";
import { DocumentOperationService } from "../modules/documents/operations/service.js";
import { documentMcpRoutes } from "../modules/documents/mcp-routes.js";
import { NotificationBridgeClient } from "../modules/notifications/bridge-client.js";
import { NotificationMcpHost } from "../modules/notifications/mcp-host.js";
import { notificationMcpRoutes } from "../modules/notifications/mcp-routes.js";
import { createNotificationPiTools } from "../modules/notifications/pi-tools.js";
import { documentRoutes } from "../modules/documents/routes.js";
import { documentOperationRoutes } from "../modules/documents/operations/routes.js";
import { DocumentService } from "../modules/documents/service.js";
import { TaskFolderService } from "../modules/documents/task-folders.js";
import { DocumentCommentService } from "../modules/documents/comments.js";
import { documentCommentRoutes } from "../modules/documents/comment-routes.js";
import { documentOverviewRoutes } from "../modules/documents/overview-routes.js";
import { documentSectionPreviewRoutes } from "../modules/documents/section-preview-routes.js";
import { createSelectionRewriteContentResolver } from "../modules/documents/capabilities/selection-rewrite-content.js";
import { createBuiltinDocumentCapabilityRegistry } from "../modules/documents/capabilities/builtins.js";
import type { DocumentIllustrationPorts } from "../modules/documents/capabilities/office-plugin.js";
import { createFileReadPiTool, createFileSearchPiTool } from "../modules/files/pi-tools.js";
import { SlidesVisualReviewer } from "../modules/slides-visual-review/review.js";
import { OfficeBridgeClient } from "../modules/documents/capabilities/office-bridge-client.js";
import { DocumentReadAuthority } from "../modules/documents/capabilities/read-authority.js";
import { ExternalDocumentProjectionService } from "../modules/documents/external-projections/service.js";
import { externalDocumentProjectionRoutes } from "../modules/documents/external-projections/routes.js";
import { DocumentImportService } from "../modules/documents/import/service.js";
import { documentImportRoutes } from "../modules/documents/import/routes.js";
import { DocumentBatchImportService } from "../modules/documents/import/batch-service.js";
import { documentImportBatchRoutes } from "../modules/documents/import/batch-routes.js";
import { RoomAssignmentClassifier } from "../modules/documents/import/room-classifier.js";
import { AgentDocumentExportService } from "../modules/documents/agent-export/service.js";
import { agentDocumentExportRoutes } from "../modules/documents/agent-export/routes.js";
import { createDocumentExportPiTools } from "../modules/documents/agent-export/tools.js";
import { createDocumentImportPiTools } from "../modules/documents/import/tools.js";
import {
  createAgentResolver,
  createDocumentOverviewRuntime,
  createConversationSuggestionRuntime,
  createIngestFilterAgentRuntime,
  createIndexBackfillRuntime,
  createImportClassifierRuntime,
  createSessionTitleRuntime,
  createWritingStyleRuntime,
  isPiRuntimeConfigured,
  registerDiaryAgent,
  registerFaMeetingAgent,
  registerFaSummaryAgent,
  registerLiteAgentIfMissing,
  registerModelTierAgents,
  registerPrimaryAgent,
  registerTranscriptionSummaryAgent,
  type AgentRuntimeIntegrationOptions,
} from "../modules/agent/runtime-factory.js";
import { BUILTIN_AGENT_IDS } from "../modules/agent/resolver.js";
import { registerWebSearchAgentIfMissing, registerConnectorMapperAgent } from "../modules/agent/runtime-factory.js";
import { connectorSessionRoutes } from "../modules/connectors/session-routes.js";
import { FormatMappingService } from "../modules/connectors/format-mapping-service.js";
import { loadBuiltinAgentBundle } from "../modules/agent/builtin-bundles.js";
import { OpenAiCompletionAgentRuntime } from "../modules/agent/openai-completion-runtime.js";
import { UnconfiguredAgentRuntime, type AgentRuntime } from "@nxcore/agent-runtime";
import { DocumentServiceError } from "../modules/documents/errors.js";
import { contextRoomRoutes } from "../modules/context-rooms/routes.js";
import { RoomDuplicateService } from "../modules/context-rooms/duplicate-service.js";
import { ContextRoomService } from "../modules/context-rooms/service.js";
import { ContextRoomAgentDispatcher } from "../modules/context-rooms/room-agent.js";
import { DocWriterAgentDispatcher, isSelectionRewriteInvocationAuthorized } from "../modules/subagents/doc-writer-dispatcher.js";
import { createContextRoomAgentTools } from "../modules/context-rooms/room-agent-tools.js";
import { createDocumentPiTools } from "../modules/documents/pi-tools.js";
import { createWebSearchPiTools } from "../modules/agent/web-search-tools.js";
import { createDocWriterAgentTools } from "../modules/subagents/doc-writer-tools.js";
import { SlidesGenerationCheckpointStore } from "../modules/subagents/slides-generation-checkpoints.js";
import { createSlidesPlannerAgentTools, createSlidesBuilderAgentTools, createSlidesLayouterAgentTools, createSlidesTreeResultValidator } from "../modules/subagents/slides-agent-tools.js";
import { buildRoomContextDigest } from "../modules/context-rooms/room-context-digest.js";
import { RoomOverviewService } from "../modules/context-rooms/overview-service.js";
import { RoomOverviewScheduler } from "../modules/context-rooms/overview-scheduler.js";
import { createRoomOverviewAgentTools } from "../modules/context-rooms/overview-agent-tools.js";
import { AsrError } from "../modules/asr/errors.js";
import { createAsrProvider } from "../modules/asr/provider-factory.js";
import { asrRoutes } from "../modules/asr/routes.js";
import { AsrService } from "../modules/asr/service.js";
import type { AsrProvider } from "../modules/asr/types.js";
import { MemoryGatewayError } from "../modules/memory/errors.js";
import { memoryRoutes } from "../modules/memory/routes.js";
import { MemoryService } from "../modules/memory/service.js";
import { RoomMemoryDeriveWorker } from "../modules/memory/room-derive-worker.js";
import { DocumentIndexBackfillWorker } from "../modules/documents/index-backfill/worker.js";
import { DocumentIndexBackfillReadTrigger } from "../modules/documents/index-backfill/read-trigger.js";
import { IndexBackfillLlm } from "../modules/documents/index-backfill/llm.js";
import { DataMigrationService } from "../modules/data-migrations/service.js";
import { SearchService } from "../modules/search/service.js";
import { SearchBackfill } from "../modules/search/backfill.js";
import { searchRoutes } from "../modules/search/routes.js";
import { dataMigrationRoutes } from "../modules/data-migrations/routes.js";
import { filesRoutes } from "../modules/files/routes.js";
import { materialsRoutes } from "../modules/materials/routes.js";
import { MaterialsService } from "../modules/materials/service.js";
import { FilesService } from "../modules/files/service.js";
import { ARTIFACT_SOURCE_KINDS } from "../modules/files/file-kind.js";
import { ImageDescribeService } from "../modules/files/image-describe.js";
import { withLocalOcrDescriber } from "../modules/files/image-ocr-describer.js";
import { FileClusteringService } from "../modules/files/clustering-service.js";
import { ClipperService } from "../modules/clipper/service.js";
import { clipperRoutes } from "../modules/clipper/routes.js";
import { EmbeddingClient } from "../modules/knowledge/embedding.js";
import { ingestRoutes } from "../modules/ingest/routes.js";
import { IngestService } from "../modules/ingest/service.js";
import { IngestFilterService } from "../modules/ingest/filter-agent.js";
import { FilterRulesStore } from "../modules/ingest/rules.js";
import { FilterInsightJob } from "../modules/ingest/rules-insight.js";
import { DocumentOutboxWorker } from "../modules/ingest/document-outbox-worker.js";
import { DocumentListSyncWorker } from "../modules/documents/import/list-sync-worker.js";
import { DocumentHistoryBackfillWorker } from "../modules/ingest/document-history-backfill-worker.js";
import { loadPolicyOverrides, loadProjectDefaults } from "../modules/ingest/policy.js";
import { knowledgeRoutes } from "../modules/knowledge/routes.js";
import { faArchiveRoutes } from "../modules/fa-archive/routes.js";
import { faConsoleRoutes } from "../modules/fa-console/routes.js";
import { ensureFaLocalData } from "../modules/fa-data/backfill.js";
import { accessOf as faAccessOf, rebindLocalActor } from "../modules/fa-data/ownership.js";
import { faAccessGuard } from "../modules/fa-data/access-guard.js";
import { faAccountRoutes } from "../modules/fa-data/account-routes.js";
import { FaDataMcpHost } from "../modules/fa-data-mcp/host.js";
import { faDataMcpRoutes } from "../modules/fa-data-mcp/mcp-routes.js";
import { createFaDataPiTools } from "../modules/fa-data-mcp/pi-tools.js";
import { CloudDriveService } from "../modules/cloud-drive/service.js";
import { cloudDriveRoutes } from "../modules/cloud-drive/routes.js";
import { cloudDriveMcpRoutes } from "../modules/cloud-drive/mcp-routes.js";
import { createCloudDrivePiTools } from "../modules/cloud-drive/pi-tools.js";
import { FaDataService } from "../modules/fa-data/service.js";
import { collectProjectFileIds, createProjectDossierPiTool } from "../modules/fa-materials/project-dossier-tool.js";
import { FaDataError } from "../modules/fa-data/errors.js";
import { faDataRoutes } from "../modules/fa-data/routes.js";
import { faSyncRoutes } from "../modules/fa-sync/routes.js";
import { FaCloudSession } from "../modules/fa-sync/session.js";
import { faSourceImportRoutes } from "../modules/fa-source-import/routes.js";
import { FaSourceImportService } from "../modules/fa-source-import/service.js";
import { tracklogExportRoutes } from "../modules/fa-data/tracklog-export-routes.js";
import { watermarkRoutes } from "../modules/fa-data/watermark-routes.js";
import { FaInboxService } from "../modules/fa-workbench/inbox.js";
import { faWorkbenchRoutes } from "../modules/fa-workbench/routes.js";
import { systemTimezone } from "../modules/fa-workbench/shared.js";
import { FaSummaryScheduler, FaSummaryService } from "../modules/fa-summary/service.js";
import { FaDraftScheduler, FaDraftService } from "../modules/fa-draft/service.js";
import { invokeAgent } from "../modules/agent/invoke.js";
import { createFaMeetingModule } from "../modules/fa-meeting/mount.js";
import { KnowledgeService } from "../modules/knowledge/service.js";
import { KnowledgePreferences } from "../modules/knowledge/preferences.js";
import { KnowledgeLlm } from "../modules/knowledge/llm.js";
import { EmergenceService } from "../modules/knowledge/emergence-service.js";
import { emergenceRoutes } from "../modules/knowledge/emergence-routes.js";
import { RouteMindmapService } from "../modules/knowledge/route-mindmap-service.js";
import { routeMindmapRoutes } from "../modules/knowledge/route-mindmap-routes.js";
import { nangoConnectorRoutes } from "@nxcore/connectors-module/routes.js";
import { purgeConnectorConnectionCascade } from "../modules/connectors/connection-purge.js";
import { ConversationSuggestionService } from "../modules/processing/conversation-suggestion.js";
import { processingRoutes } from "../modules/processing/routes.js";
import { SessionTitleService } from "../modules/processing/session-title.js";
import { TranscriptionSummaryService } from "../modules/processing/service.js";
import { RealityError } from "../modules/reality/errors.js";
import { realityRoutes } from "../modules/reality/routes.js";
import { RealityService } from "../modules/reality/service.js";
import { perceptionRoutes } from "../modules/perception/routes.js";
import { PerceptionService } from "../modules/perception/service.js";
import { screenMemoryRoutes } from "../modules/screen-memory/routes.js";
import { ScreenMemoryService } from "../modules/screen-memory/service.js";
import { createScreenMemorySearchPiTools } from "../modules/screen-memory/agent-tool.js";
import { DocumentUnderstandingService } from "../modules/document-understanding/service.js";
import { LocalOcr } from "../infrastructure/local-ocr.js";
import { documentUnderstandingRoutes } from "../modules/document-understanding/routes.js";
import { renderPdfPage } from "../modules/document-understanding/pdf.js";
import { setPdfVlmOcr } from "@nxcore/connectors-module/converters.js";
import {
  createDocumentAnalysisResultValidator,
  createDocumentUnderstandingTools,
} from "../modules/document-understanding/tools.js";
import { diaryRoutes } from "../modules/diary/routes.js";
import { DiaryService } from "../modules/diary/service.js";
import { AgentSchedulerService } from "../modules/agent-scheduler/service.js";
import { agentSchedulerRoutes } from "../modules/agent-scheduler/routes.js";
import { agentSchedulerMcpRoutes } from "../modules/agent-scheduler/mcp-routes.js";
import { DiaryAgentGenerator } from "../modules/diary/agent-generator.js";
import type { DiarySource } from "../modules/diary/types.js";
import { auth } from "./auth.js";
import { createGatewayLogger } from "./logger.js";
import "./types.js";
import { createConnectorDatabase } from "../infrastructure/connectors/client.js";
import { ConnectorRepository } from "@nxcore/connectors-module/repository.js";
import { ConnectorManager } from "@nxcore/connectors-module/manager.js";
import { ConnectorDomainProjection, backfillDomainProjection, rewriteConnectorRefIdentities } from "@nxcore/connectors-module/domain-projection.js";
import { SYNC_PROVIDERS, assertSyncProvidersValid } from "@nxcore/connectors-module/sync-providers/index.js";
import { SyncEngine } from "@nxcore/connectors-module/sync-engine.js";
import { OpenConnectorSyncExecutor } from "@nxcore/connectors-module/open-connector-sync-executor.js";
import { OpenConnectorAuthorizationService } from "@nxcore/connectors-module/open-connector-authorization.js";
import { ConnectorDocumentStore } from "@nxcore/connectors-module/document-store.js";
import { SubagentRegistry } from "../modules/subagents/registry.js";
import { SubagentRuntimeManager } from "../modules/subagents/runtime-manager.js";
import { SubagentOrchestrator } from "../modules/subagents/orchestrator.js";
import { SlidesProgressTracker } from "../modules/subagents/slides-progress-tracker.js";
import { createSubagentPiTools, inferMaterialSourcesFromReads } from "../modules/subagents/tools.js";
import { createBpTemplatePiTool } from "../modules/bp-template/tool.js";
import { createDocWriterResultValidator } from "../modules/subagents/document-draft.js";
import { createDocWriterDraftResolver } from "../modules/subagents/doc-writer-content.js";
import { LocalAgentRuntimeRegistry } from "../modules/local-agents/runtime-registry.js";
import { subagentRoutes } from "../modules/subagents/routes.js";
import { AgentStatusService } from "../modules/agent/status-service.js";
import { AgentDebugArchive } from "../modules/agent-debug/archive.js";
import { AgentDebugTraceStore } from "../modules/agent-debug/trace-store.js";
import { agentDebugRoutes, debugAgentsFromStatusSnapshot } from "../modules/agent-debug/routes.js";
import { createReferencedAgentConversationTools } from "../modules/agent/reference-tools.js";
import { createLocalAgentDispatchTools } from "../modules/local-agents/dispatch-tools.js";
import { LocalAgentDispatchStore } from "../modules/local-agents/dispatch-store.js";
import type { LocalAgentDispatchSource } from "../modules/local-agents/dispatch-tools.js";
import { RuntimeConfigManager } from "../runtime-config.js";
import { runtimeConfigRoutes } from "../modules/runtime-config/routes.js";
import { AiRelaySessionStore, relayPathPrefix } from "../modules/ai-relay/session.js";
import { SlidesStyleImageGenerator } from "../modules/slides-style/image-gen.js";
import { SlidesStyleSessionStore } from "../modules/slides-style/style-session.js";
import { SlidesPageImageSessionStore } from "../modules/subagents/slides-page-images-store.js";
import { SlidesStoryboardStore } from "../modules/subagents/slides-storyboards-store.js";
import { SlidesPageImageRunner } from "../modules/subagents/slides-page-images-runner.js";
import { slidesPageImagesRoutes } from "../modules/slides/page-images-routes.js";
import { ThesisFormatService } from "../modules/thesis-format/service.js";
import { thesisFormatRoutes } from "../modules/thesis-format/routes.js";
import type { SlidesStyleStageDeps } from "../modules/subagents/slides-style-stage.js";
import { aiRelayRoutes } from "../modules/ai-relay/routes.js";
import { WritingStyleService } from "../modules/writing-style/service.js";
import { WritingStyleLlm } from "../modules/writing-style/llm.js";
import { writingStyleRoutes } from "../modules/writing-style/routes.js";
import { WritingStyleWorker } from "../modules/writing-style/worker.js";
import type { RuntimeConfig } from "../runtime-config.js";
import { OpenAiCompatibleVlmClient } from "../modules/perception/vlm-client.js";
import { isPrimaryConfigured as isRuntimePrimaryConfigured } from "../modules/runtime-config/validate.js";
import { DEFAULT_SECRET_STORE_MASTER_KEY, SecretStore } from "../security/secret-store.js";
import { redactSecrets, redactText } from "../security/secret-redaction.js";
import { ExternalCallBudgetService } from "../modules/external-calls/service.js";
import { externalCallRoutes } from "../modules/external-calls/routes.js";

function applyRuntimeConfig(config: GatewayConfig, runtime: RuntimeConfig): void {
  // runtime config（尤其默认文件）里的 "" 是「未配置」占位，不是「清空」指令；
  // 空串直接覆盖会把 env 兜底（如 NXCORE_MEMORY_BASE_URL）打掉，导致
  // MemoryCoreClient baseUrl 为空、fetch 相对路径报 Failed to parse URL。
  const apply = (target: Record<string, unknown> | null | undefined, source: unknown) => {
    if (!target || !source || typeof source !== "object") return;
    const value = source as Record<string, unknown>;
    for (const key of ["provider", "model", "baseUrl", "api", "apiKey", "maxTokens", "contextWindow", "temperature", "reasoning"]) {
      if (value[key] !== undefined && value[key] !== "") target[key] = value[key];
    }
  };
  apply(config.pi as unknown as Record<string, unknown> | null, runtime.primary);
  apply(config.backgroundPi as unknown as Record<string, unknown> | null, runtime.background);
  apply(config.transcriptionSummaryPi as unknown as Record<string, unknown> | null, runtime.transcriptionSummary);
  apply(config.litePi as unknown as Record<string, unknown> | null, runtime.lite);
  apply(config.cursorCompletionPi as unknown as Record<string, unknown> | null, runtime.cursorCompletion);
  // background/cursorCompletion 对齐 env 构建语义（config.ts 的 {...pi} 拷贝）：
  // runtime 段只携带部分覆盖（默认配置里这两段仅预置 api）时，四要素缺失项
  // 继承 primary——否则 patch 永远凑不齐 isPiRuntimeConfigured，后台转写总结
  // runtime 一直停留在未配置占位，任务永远 runtime_config_not_ready。
  inheritPrimaryDefaults(config.pi, config.backgroundPi);
  inheritPrimaryDefaults(config.pi, config.transcriptionSummaryPi);
  inheritPrimaryDefaults(config.pi, config.cursorCompletionPi);
  // lite 档连接三要素（provider/baseUrl/apiKey）缺省继承 primary，但 model
  // 不继承——model 空＝未配置 lite＝档位隐藏，回落主模型会冒充轻量档。
  if (config.pi && config.litePi) {
    for (const key of ["provider", "baseUrl", "apiKey"] as const) {
      if (!config.litePi[key] && config.pi[key]) {
        (config.litePi as unknown as Record<string, unknown>)[key] = config.pi[key];
      }
    }
  }
  // webSearch：boot 时 config.webSearch 仅由 env 构造（config.ts 的
  // NXCORE_WEB_SEARCH_API_KEY 门），env 未配时为 null 且 apply 无法从 null
  // 构造——runtime 四要素齐全时直接构造，让云端下发的搜索配置真正生效。
  const runtimeWebSearch = runtime.webSearch as Record<string, unknown> | undefined;
  const webSearchText = (key: string): string =>
    runtimeWebSearch && typeof runtimeWebSearch[key] === "string" ? (runtimeWebSearch[key] as string).trim() : "";
  if (webSearchText("baseUrl") && webSearchText("apiKey") && webSearchText("model")) {
    config.webSearch = {
      baseUrl: webSearchText("baseUrl"),
      apiKey: webSearchText("apiKey"),
      model: webSearchText("model"),
    };
  } else config.webSearch = null;
  // VLM：runtime 三字段齐全可直接构造（否则 env 没配时 runtime.vlm 是死配置）；
  // 不齐全时保持补丁行为——env 已配的键由 apply 补，缺的键沿用 env 值。
  const runtimeVlm = runtime.vlm as Record<string, unknown> | undefined;
  const vlmText = (key: string): string =>
    runtimeVlm && typeof runtimeVlm[key] === "string" ? (runtimeVlm[key] as string).trim() : "";
  if (vlmText("baseUrl") && vlmText("apiKey") && vlmText("model")) {
    config.vlm = { baseUrl: vlmText("baseUrl"), apiKey: vlmText("apiKey"), model: vlmText("model") };
  } else {
    apply(config.vlm as unknown as Record<string, unknown> | null, runtime.vlm);
  }
  // ASR（仅 aliyun provider）：runtime 标量 + OSS 必填项齐全可直接构造
  // （含 OSS——env 从未应用 runtime.asr.oss，而阿里云提交转写无 OSS 直接抛错）；
  // 仅标量齐全时保持补丁行为，env 配置的 OSS 保留。
  const runtimeAsr = runtime.asr as Record<string, unknown> | undefined;
  const asrText = (key: string): string =>
    runtimeAsr && typeof runtimeAsr[key] === "string" ? (runtimeAsr[key] as string).trim() : "";
  const runtimeOss = runtimeAsr?.oss as Record<string, unknown> | undefined;
  const ossText = (key: string): string =>
    runtimeOss && typeof runtimeOss[key] === "string" ? (runtimeOss[key] as string).trim() : "";
  if (asrText("apiKey") && asrText("baseUrl") && asrText("model")
    && ossText("region") && ossText("bucket") && ossText("accessKeyId") && ossText("accessKeySecret")) {
    config.asr = {
      apiKey: asrText("apiKey"),
      baseUrl: asrText("baseUrl"),
      model: asrText("model"),
      oss: {
        region: ossText("region"),
        bucket: ossText("bucket"),
        accessKeyId: ossText("accessKeyId"),
        accessKeySecret: ossText("accessKeySecret"),
        ...(ossText("stsToken") ? { stsToken: ossText("stsToken") } : {}),
        prefix: ossText("prefix") || "nxcore-asr",
      },
    };
  } else if (config.asr && runtimeAsr) {
    for (const key of ["provider", "baseUrl", "model", "apiKey"] as const) {
      if (asrText(key)) (config.asr as unknown as Record<string, unknown>)[key] = asrText(key);
    }
  }
  // memory / knowledge 不参与 runtime config 覆盖：桌面端两者都是主进程
  // supervisor 托管的本地服务（baseUrl 127.0.0.1，apiKey 每次启动随机轮换），
  // 云端下发的凭据必然对不上本地实例（401）；NXCORE_MEMORY_*/NXCORE_KNOWLEDGE_*
  // env 由桌面主进程在 spawn gateway 时注入，永远比云端值准确。
  // 唯一例外：knowledge.embedding 四要素齐全时覆盖 env 消歧/聚类的
  // embedding 端点——它指向外部 LLM 服务（非托管本地实例），与 env 语义
  // 完全一致（NXCORE_KNOWLEDGE_EMBEDDING_* 的 runtime-config 版本）。
  const embedding = runtime.knowledge?.embedding as Record<string, unknown> | undefined;
  if (embedding && config.knowledge) {
    const embeddingText = (key: string): string =>
      typeof embedding[key] === "string" ? (embedding[key] as string).trim() : "";
    const baseUrl = embeddingText("baseUrl");
    const apiKey = embeddingText("apiKey");
    const model = embeddingText("model");
    if (baseUrl && apiKey && model) {
      config.knowledge.embeddingLlm = { baseUrl, apiKey, model };
      config.knowledge.embeddingModel = model;
    }
  }
  // 抽取 LLM（knowledge.llm）：runtime 四要素齐全时覆盖；未配置时回退
  // runtime primary——env 时代 NXCORE_KNOWLEDGE_LLM_* 缺省回退 NXCORE_AI_*
  // （config.ts ⑤ 段）的 runtime-config 等价物，否则 env 清理后 wiki 抽取
  // 会静默降级为启发式聚类。
  if (config.knowledge) {
    const runtimeKnowledgeLlm = runtime.knowledge?.llm as Record<string, unknown> | undefined;
    const llmText = (source: Record<string, unknown> | undefined, key: string): string =>
      source && typeof source[key] === "string" ? (source[key] as string).trim() : "";
    const llmBaseUrl = llmText(runtimeKnowledgeLlm, "baseUrl") || llmText(runtime.primary as Record<string, unknown> | undefined, "baseUrl");
    const llmApiKey = llmText(runtimeKnowledgeLlm, "apiKey") || llmText(runtime.primary as Record<string, unknown> | undefined, "apiKey");
    const llmModel = llmText(runtimeKnowledgeLlm, "model") || llmText(runtime.primary as Record<string, unknown> | undefined, "model");
    if (llmBaseUrl && llmApiKey && llmModel) {
      config.knowledge.llm = { baseUrl: llmBaseUrl, apiKey: llmApiKey, model: llmModel };
    }
  }
}

/**
 * 派生段（background/cursorCompletion）四要素缺省继承 primary：与 env 构建
 * 语义（config.ts 的 backgroundPi = {...pi, model: 背景模型}）一致。runtime
 * config 的派生段只带部分覆盖（默认配置仅预置 api）时靠 patch 凑不齐
 * isPiRuntimeConfigured，派生 runtime 会永远停留在 UnconfiguredAgentRuntime。
 */
function inheritPrimaryDefaults(
  primary: GatewayConfig["pi"],
  target: GatewayConfig["pi"],
): void {
  if (!primary || !target) return;
  for (const key of ["provider", "model", "baseUrl", "apiKey"] as const) {
    if (!target[key] && primary[key]) target[key] = primary[key];
  }
}

/** 从 GatewayConfig 构造 gateway 侧 embedding 客户端（未配置返回 null）。 */
function embeddingFromConfig(
  config: GatewayConfig,
): { client: EmbeddingClient; model: string } | null {
  const llm = config.knowledge?.embeddingLlm;
  const model = config.knowledge?.embeddingModel;
  if (!llm || !model) return null;
  return { client: new EmbeddingClient(llm, model), model };
}

function createVlmProvider(config: GatewayConfig): OpenAiCompatibleVlmClient | null {
  const vlm = config.vlm;
  return vlm && vlm.baseUrl && vlm.apiKey && vlm.model
    ? new OpenAiCompatibleVlmClient({ baseUrl: vlm.baseUrl, apiKey: vlm.apiKey, model: vlm.model })
    : null;
}

/**
 * 扫描件 PDF 的 VLM OCR 通道装配（2026-11-23 排障引入）：converters 的
 * pdfToMarkdown 文字层为空时逐页渲染 → 视觉模型 OCR。模型来自 SaaS 下发
 * 的 vlm 槽位（config.vlm 经 applyRuntimeConfig 热更新，onChange 时重注入）。
 * null（VLM 未配置）时 converters 保持旧行为：empty_content 报错提示先 OCR。
 */
function setPdfVlmOcrChannel(vlm: OpenAiCompatibleVlmClient | null): void {
  if (!vlm) {
    setPdfVlmOcr(null);
    return;
  }
  setPdfVlmOcr({
    model: vlm.model,
    async ocrPage(buffer: Buffer, pageNo: number, total: number): Promise<string> {
      const image = await renderPdfPage(buffer, pageNo);
      const ocr = await vlm.ocrDocumentPage({ buffer: image, mime: "image/png" });
      // blocks 按版面顺序拼正文；只有整页 text 时直接用。
      if (ocr.blocks.length > 0) return ocr.blocks.map((block) => block.text).join("\n\n");
      return ocr.text;
    },
  });
}

function swaggerAssetsDirectory(): string {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDirectory, "static"),
    resolve(moduleDirectory, "..", "..", "node_modules", "@fastify", "swagger-ui", "static"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

// AI 中转余额类失败（new-api insufficient_user_quota / OpenAI insufficient quota
// / 预扣费额度失败）。这类错误以普通 Error 形态从 agent runtime 冒出，若不识别
// 会落进 500 兜底，桌面端只会看到笼统的 "An internal gateway error occurred"。
export function isAiQuotaError(message: string): boolean {
  return /insufficient_user_quota|insufficient quota|exceeded your current quota|预扣费额度失败|额度不足/i.test(message);
}

export interface ServerOverrides {
  asrProvider?: AsrProvider | null;
}

export async function createServer(config: GatewayConfig, overrides: ServerOverrides = {}) {
  const gatewayLogger = await createGatewayLogger(config.dataDir, config.logLevel);
  // Fastify emits one INFO line for both sides of every request. Keep those
  // access logs disabled by default; warn/error paths still reach the logger.
  const gatewayHttpLogLevel = process.env.NXCORE_GATEWAY_HTTP_LOG_LEVEL?.trim().toLowerCase() ?? "warn";
  const disableRequestLogging = gatewayHttpLogLevel !== "debug" && gatewayHttpLogLevel !== "info";
  const app = Fastify({
    loggerInstance: gatewayLogger.logger,
    logController: new LogController({ disableRequestLogging }),
    routerOptions: {
      // knowledge 文件路由的 id 可能是 caller_ref（如 connector:provider:<uuid>:<docId>），
      // URL 编码后超 Fastify 默认 100 上限被拒。500 覆盖最长组合。
      maxParamLength: 500,
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  const { db, sqlite } = createDatabase(config.databasePath, config.migrationsDir);
  app.decorate("db", db);
  const secretStore = new SecretStore(
    join(config.dataDir, "security", "credentials.enc"),
    // 空白（.env.example 复制来的空值）视为未设置，回落到内置默认。
    process.env.NXCORE_SECRET_STORE_KEY?.trim() || DEFAULT_SECRET_STORE_MASTER_KEY,
  );
  const mcpConfigManager = new McpConfigManager(config, secretStore);
  const externalCalls = new ExternalCallBudgetService(sqlite, undefined, {
    userId: config.externalCallUserId ?? "local-user",
    workspaceId: config.externalCallWorkspaceId ?? "local-workspace",
  });
  const aiRelaySessions = new AiRelaySessionStore();
  const runtimeConfigManager = new RuntimeConfigManager(db, secretStore, undefined, config.webSearch
    ? { provider: "openai-compatible", api: "openai-completions", ...config.webSearch }
    : null, () => {
      const session = aiRelaySessions.current();
      if (!session) return null;
      // 槽位重写目标的 API 前缀由会话 baseUrl 决定（推导见 relayPathPrefix，
      // 与会话续期短路共用）。旧槽位路径不参与。
      return { proxyOrigin: session.proxyOrigin, token: config.authToken, pathPrefix: relayPathPrefix(session.baseUrl), models: session.models ?? undefined };
    });
  const initialRuntimeSnapshot = runtimeConfigManager.snapshot();
  applyRuntimeConfig(config, initialRuntimeSnapshot.config);
  const redactedRuntimeSnapshot = runtimeConfigManager.snapshot(true);
  app.log.info({
    event: "runtime_config.selected",
    source: initialRuntimeSnapshot.selectedSource,
    availableSources: initialRuntimeSnapshot.availableSources,
    configVersion: initialRuntimeSnapshot.configVersion,
    primaryConfigured: isRuntimePrimaryConfigured(initialRuntimeSnapshot.config),
    memoryConfigured: Boolean(config.memory),
    knowledgeConfigured: Boolean(config.knowledge),
    configJson: JSON.stringify(redactedRuntimeSnapshot.config),
  }, "runtime config selected");
  const nangoConnectorConfig = config.nangoConnector ?? { enabled:false, databasePath:resolve(config.dataDir,"database","connectors.sqlite"), nangoUrl:"", nangoSecret:"", gmailConfigKey:"", outlookConfigKey:"", googleDocsConfigKey:"", notionConfigKey:"", googleCalendarConfigKey:"", googleClientId:"", googleClientSecret:"", notionClientId:"", notionClientSecret:"", outlookClientId:"", outlookClientSecret:"", pollingIntervalMs:300_000, providerConfigKeys:{} };
  // 阶段二：注册表启动自检（补偿 union 放宽后丢失的编译期穷尽性）——违例拒启。
  assertSyncProvidersValid();
  const pollingIntervalMs = "pollingIntervalMs" in nangoConnectorConfig
    ? nangoConnectorConfig.pollingIntervalMs
    : 300_000;
  const nangoConnectorDb = createConnectorDatabase(nangoConnectorConfig.enabled ? nangoConnectorConfig.databasePath : ":memory:");
  // Seam 1（连接器统一 P1，P3 Nango 删除定稿）：链路A取数走 OpenConnector action。
  // executor 恒在场（env 会话缺席时 baseUrl 留空）：登录态热更新（PUT
  // /v1/connector-session）原地 patch 同一对象即生效，无需重启 gateway；登出态
  // 由 SyncEngine.canServe 按 isAvailable 静默跳过（与 executor 缺席同语义）。
  config.cliConnector ??= { baseUrl: "" };
  const ooSyncExecutor = new OpenConnectorSyncExecutor({ config: config.cliConnector, logger: app.log });
  const nangoExecutor = ooSyncExecutor;
  // 阶段三：拉取引擎（nango 代理 + direct 直连双路）；direct 凭据取连接的 credentialsRef。
  const nangoSyncEngine = new SyncEngine(
    nangoExecutor,
    (connection) => connection.credentialsRef ?? null,
  );
  const nangoConnectorDocumentStore = nangoConnectorConfig.enabled
    ? new ConnectorDocumentStore(resolve(config.dataDir, "connectors", "documents"))
    : null;
  const nangoConnectorManager = new ConnectorManager(
    new ConnectorRepository(nangoConnectorDb.sqlite),
    nangoExecutor,
    nangoConnectorDocumentStore,
    nangoSyncEngine,
  );
  // Nango 连接器的 agent 工具（连接发现 / 触发同步 / 只读代理请求）。
  const nangoConnectorAuthorization = config.cliConnector?.adminToken
    ? new OpenConnectorAuthorizationService(config.cliConnector, nangoConnectorManager)
    : undefined;
  // When the configured value is a bootstrap placeholder, wait for the
  // dashboard API key before polling. Nango rejects non-UUID secrets with a
  // noisy 401 on every scheduled sync.
  if (nangoConnectorConfig.enabled) {
    // 轮询常开：引擎门控在 secret 未就绪期间跳过 OAuth 源（无 401 噪音），
    // direct 源（WebCal 订阅）不受 Nango 冷启动影响、立即按周期同步。
    nangoSyncEngine.setNangoReady(true); // P3：Nango 门控移除，oo executor 即绪即放行
    nangoConnectorManager.startPolling(pollingIntervalMs);
  }
  // 阶段一域投影（connector-platform-refactor-plan）：Nango 拉取的邮件/日程
  // 与 CLI 推送路径同落主库 connector_* 域表，Room 读侧单轨；启动后延迟 1s
  // 幂等回填 connectors.sqlite 存量（唯一键 upsert，重复执行产出 unchanged）。
  const connectorDomainOwner = "local-user";
  nangoConnectorManager.setDomainProjection(new ConnectorDomainProjection(db, connectorDomainOwner));
  // 格式映射体系：agent 生成的 JSONata 映射缓存直通；未就绪时同步 pending，后台生成。
  const formatMappingService = new FormatMappingService(db, app.log);
  nangoConnectorManager.setFormatMapper(formatMappingService);
  if (nangoConnectorConfig.enabled) {
    const backfillTimer = setTimeout(() => {
      try {
        const summary = backfillDomainProjection(db, nangoConnectorManager.repository, connectorDomainOwner);
        if (summary.mail + summary.calendar + summary.failures > 0)
          app.log.info({ module: "connector-domain-backfill", ...summary }, "Connector domain backfill applied");
        // M4：回填保证域行存在后，把六张身份表的 connector ref 原地改写为域行 id
        // （幂等；解析失败的 ref 留给读侧兜底通道，只计数）。
        const rewrite = rewriteConnectorRefIdentities(db);
        if (rewrite.refs > 0)
          app.log.info({ module: "connector-identity-rewrite", ...rewrite }, "Connector identity rewrite applied");
      } catch (error) {
        app.log.warn(
          { module: "connector-domain-backfill", error: error instanceof Error ? error.message : String(error) },
          "Connector domain backfill failed; incremental sync will keep projecting new records",
        );
      }
    }, 1_000);
    backfillTimer.unref?.();
  }

  // /v1/runtime-config/secrets 是唯一允许真密钥出站的端点：主进程派生托管
  // 子进程 env 用（token 鉴权，token 只在主进程）；若在此脱敏，子进程会拿
  // "[REDACTED]" 当 key 起服务并静默 401。其余响应一律按键名/注册密钥脱敏。
  // agent-access 的连接签发/轮换/安装代写同为有意出站的密钥面（连接 token
  // 仅创建时返回一次；三端点都走全局 bearer，install 另需 token 匹配）。
  app.addHook("preSerialization", async (request, _reply, payload) => {
    if (request.routeOptions.url === "/v1/runtime-config/secrets") return payload;
    if (request.routeOptions.url === "/v1/agent-access/connections"
      || request.routeOptions.url === "/v1/agent-access/connections/:id/token"
      || request.routeOptions.url === "/v1/agent-access/connections/:id/install/:target"
      || request.routeOptions.url === "/v1/agent-access/skills-bundle") {
      return payload;
    }
    return redactSecrets(payload);
  });

  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    request.log.error({ err: error }, "request failed");
    if (error instanceof AsrError) {
      await reply.code(error.statusCode).send({
        error: error.code,
        message: redactText(error.message),
        requestId: request.id,
      });
      return;
    }
    if (error instanceof MemoryGatewayError || error instanceof RealityError) {
      await reply.code(error.statusCode).send({
        error: error.code,
        message: redactText(error.message),
        requestId: request.id,
      });
      return;
    }
    if (error instanceof DocumentServiceError) {
      await reply.code(error.statusCode).send({
        error: error.code,
        message: redactText(error.message),
        ...error.details,
        requestId: request.id,
      });
      return;
    }
    // AI 中转余额耗尽：给出结构化 402，桌面端据此提示"额度不足"而不是笼统 500。
    if (isAiQuotaError(error.message)) {
      await reply.code(402).send({
        error: "ai_quota_exhausted",
        message: "AI relay account is out of quota",
        requestId: request.id,
      });
      return;
    }
    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    await reply.code(statusCode).send({
      error: statusCode === 500 ? "internal_error" : "request_error",
      message: statusCode === 500 ? "An internal gateway error occurred" : redactText(error.message),
      requestId: request.id,
    });
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: "NxCore Gateway API",
        version: "0.1.0",
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer" },
        },
      },
      security: [{ bearerAuth: [] }],
    },
  });
  await app.register(swaggerUi, { routePrefix: "/docs", baseDir: swaggerAssetsDirectory() });
  await app.register(websocket);
  await app.register(auth, { token: config.authToken });
  // 本机数据归属：数据锁住时 FA 内容区一律 403（助手和本机 MCP 也走这条）。
  await app.register(faAccessGuard(db));
  await app.register(systemRoutes);
  await app.register(runtimeConfigRoutes(runtimeConfigManager));
  await app.register(aiRelayRoutes({ sessions: aiRelaySessions, runtimeConfigManager }));
  const contextRoomService = new ContextRoomService(db);
  const memoryService = new MemoryService(config.memory, app.log, { db, dataDir: config.dataDir }, contextRoomService);
  // 参考型文档存量记忆清退（幂等；MemoryCore 由桌面端启动后注入连接，故周期
  // 重试直至完成打标——见 MemoryService.purgeReferenceMemoryDocuments）。
  const runReferenceDocPurge = (): void => {
    void memoryService.purgeReferenceMemoryDocuments()
      .then((summary) => {
        if (!summary) return;
        clearInterval(referenceDocPurgeTimer);
        app.log.info(
          { module: "memory-reference-purge", purged: summary.purged },
          "reference-type memory documents purged (state/reference split)",
        );
      })
      .catch((error: unknown) => {
        app.log.warn(
          { module: "memory-reference-purge", error: error instanceof Error ? error.message : String(error) },
          "reference memory purge attempt failed; will retry",
        );
      });
  };
  const referenceDocPurgeTimer = setInterval(runReferenceDocPurge, 60_000);
  referenceDocPurgeTimer.unref?.();
  setTimeout(runReferenceDocPurge, 10_000).unref?.();
  const roomOverviewService = new RoomOverviewService(db, contextRoomService);
  const documentEventBroker = new DocumentEventBroker();
  const documentOperationService = new DocumentOperationService(db, documentEventBroker);
  // 写作路线导图服务依赖 orchestrator，在下方构造；对话链路空正文 commit 的
  // 自动开流钩子在此先挂引用、构造后绑定（聚焦改版 2026-09）。
  const routeMindmapServiceRef: { current: RouteMindmapService | null } = { current: null };
  // 任务管线：澄清意图签发器——AgentService 在下方构造，经 getter 惰性取用。
  const agentServiceRef: { current: AgentService | null } = { current: null };
  // 任务夹服务（task pipeline）：room_folders 的 CRUD/归夹，注册表与 REST 路由共用。
  const taskFolderService = new TaskFolderService(db);
  const documentService = new DocumentService(db, documentEventBroker, (document) => {
    void memoryService.captureDocumentCreation(document).catch((error: unknown) => {
      app.log.warn({ err: error, documentId: document.documentId }, "document memory capture failed");
    });
    if (!document.markdown.trim()) {
      void routeMindmapServiceRef.current?.start(document.roomId, {
        documentId: document.documentId,
        requestVersion: 0,
      }).catch((error: unknown) => {
        app.log.warn({ err: error, documentId: document.documentId }, "route mindmap auto start failed");
      });
    }
  }, (patch) => {
    void memoryService.captureSelectionRewrite({
      roomId: patch.roomId,
      documentId: patch.documentId,
      documentTitle: patch.title,
      instruction: patch.instruction,
      originalText: patch.originalText,
      replacementText: patch.replacementText,
    }).catch((error: unknown) => {
      app.log.warn({ err: error, operationId: patch.operationId }, "document rewrite memory capture failed");
    });
  }, (documentId, currentVersion) => (
    documentOperationService.prepareExternalVersionAdvance(documentId, currentVersion)
  ), (error, documentId, currentVersion) => {
    app.log.warn({ err: error, documentId, currentVersion }, "document after-commit observer failed");
  });
  // dispatch 期软租约的崩溃残留清扫（agent-modification:* 不属于任何 Operation）。
  const orphanLeases = documentService.clearOrphanModificationLeases();
  if (orphanLeases > 0) {
    app.log.info({ orphanLeases }, "agent modification leases cleared after restart");
  }
  const recoveredDocumentOperations = documentOperationService.recoverInterrupted();
  if (recoveredDocumentOperations > 0) {
    app.log.info({ recoveredDocumentOperations }, "interrupted document operations recovered");
  }
  const documentOperationExpiryTimer = setInterval(() => {
    const expiredDocumentOperations = documentOperationService.expire();
    if (expiredDocumentOperations > 0) {
      app.log.info({ expiredDocumentOperations }, "document operations expired");
    }
  }, 30_000);
  documentOperationExpiryTimer.unref();
  // 外部文档导入（飞书 lark-cli / Notion OpenConnector，只读）与 Agent 一次性
  // 导出（飞书 lark-cli / Notion 官方 ntn CLI）：与导入连接、导出授权两套凭据域
  // 解耦，Gateway 不保存任何 CLI token。
  const documentImportService = new DocumentImportService(
    db,
    documentService,
    config.cliConnector ?? null,
    config.dataDir,
    {
      assetBridgeUrl: config.documentAssetBridgeUrl ?? null,
      // Notion 行内评论按块查询走官方 ntn（macOS；缺省自动跳过并告警）。
      notionCli: config.notionCli ?? null,
      // 飞书导入通道（列举/正文/评论/媒体）换轨 lark-cli。
      larkCli: config.larkCli ?? null,
      // 腾讯会议导入通道（录制列举 / 纪要 / 待办 / 参会人 / 转写）走 tmeet。
      tmeetCli: config.tmeetCli ?? null,
    },
  );
  const agentDocumentExportService = new AgentDocumentExportService(
    db,
    documentService,
    config.larkCli ?? null,
    config.dataDir,
    {
      logger: { info: (obj, msg) => app.log.info(obj, msg), warn: (obj, msg) => app.log.warn(obj, msg) },
      assetBridgeUrl: config.documentAssetBridgeUrl ?? null,
      notionCli: config.notionCli ?? null,
    },
  );
  // 共享读凭证权威（doc-writer-subagent-plan §5.3）：document_draft 代发的 receipt 与
  // patch_begin 的 requireLatest 必须落在同一实例；registry 由 create-server 显式构建后
  // 注入 host，避免 host 内部自建私有实例。
  const documentReadAuthority = new DocumentReadAuthority((documentId) => documentService.get(documentId));
  // 评论服务在 host 之前构建并共享单实例：registry 的 AI 审阅工具与 REST 路由共用。
  const documentCommentService = new DocumentCommentService(db, (documentId) => Boolean(documentService.get(documentId)));
  // PPT 逐页进度上报器（只报不定）：早于 documentMcpHost 构建共享单实例——
  // registry 的 set_page 落页即广播快照，slides_draft 布闸挂转发。
  const slidesProgress = new SlidesProgressTracker();
  // Office 桥与视觉复检器共享单实例：office-plugin 工具与 slides-layout-tail 落页尾部共用。
  const officeBridgeClient = config.officeBridge ? new OfficeBridgeClient(config.officeBridge) : null;
  const slidesVisualReviewer = new SlidesVisualReviewer({ vlm: () => createVlmProvider(config) });
  // Word 配图（word_agent_illustration）：生图走 ai-relay 中转、字节按内容哈希进
  // 素材对象库（与 PPT 配图同一套 CAS）；materialsService 在更后面创建，getter 惰性取。
  const illustrationRef: { current: DocumentIllustrationPorts | null } = { current: null };
  const documentIllustration: DocumentIllustrationPorts = {
    generate: async (prompt) => {
      const images = illustrationRef.current;
      if (!images) throw new Error("illustration_unavailable: 素材服务尚未就绪");
      const generated = await images.generate(prompt);
      return { contentHash: generated.contentHash };
    },
    read: (contentHash) => illustrationRef.current?.read(contentHash) ?? Promise.resolve(null),
  };
  // 无模版风格管线依赖 filesService/materials（晚于工具装配创建）：getter 惰性取。
  const slidesStyleDepsRef: { current: SlidesStyleStageDeps | null } = { current: null };
  const documentMcpHost = new DocumentMcpHost(
    documentService,
    contextRoomService,
    createBuiltinDocumentCapabilityRegistry(
      documentService,
      contextRoomService,
      documentOperationService,
      documentReadAuthority,
      // patch_begin 注入 memoryIndex：直写模式挂块索引标记时 memoryId 有权威来源可抄。
      (roomId) => memoryService.listRoomAttributedMemories(roomId),
      documentCommentService,
      (event) => documentService.broker.publish(event),
      // agent 写 Word：桌面注入 NXCORE_OFFICE_BRIDGE_URL/TOKEN 后启用。
      officeBridgeClient,
      // 写作路线拍板工具：服务在 orchestrator 之后构造，getter 惰性取用。
      () => routeMindmapServiceRef.current,
      // 任务生产管线（PPT/长文档）：夹 + workplan + 澄清表单。
      taskFolderService,
      () => agentServiceRef.current,
      // PPT 逐页进度上报：set_page 成功落页即广播快照。
      slidesProgress,
      // PPT 落页视觉复检：配置 vlm 时启用（内部自带降级）。惰性解析——
      // 设置页保存 vlm 段后 runtime config 热替换，复检无需重启网关即生效。
      slidesVisualReviewer,
      // 改任意已入库 Word/Excel/PDF：filesService 在更后面创建，惰性取。
      () => filesService,
      // Word 配图：宿主生图（ai-relay）+ 素材对象库，一步生成并插入。
      documentIllustration,
    ),
    documentOperationService,
    (diagnostic) => {
      const { level, event, ...fields } = diagnostic;
      app.log[level](fields, event);
    },
  );
  const notificationMcpHost = new NotificationMcpHost(
    config.notificationBridge ? new NotificationBridgeClient(config.notificationBridge) : null,
  );
  const externalDocumentProjectionService = new ExternalDocumentProjectionService(
    db,
    documentService,
    documentOperationService,
    documentMcpHost.capabilities,
  );
  await documentMcpHost.capabilities.recover();
  // Agent 调试页（独立浏览器调试台）的内存 trace：不落库、不参与业务链路，
  // 仅在 runtime 边界旁路记录，供 /v1/agent-debug/* 只读查询。
  // run 终态后异步落到 dataDir/agent-debug/main（文件型归档，重启后仍可回放）；
  // 归档关闭（NXCORE_AGENT_DEBUG_ARCHIVE=0）时不创建实例，store 只保留内存缓冲。
  const agentDebugArchiveConfig = config.agentDebugArchive;
  const agentDebugArchive = agentDebugArchiveConfig?.enabled === false
    ? undefined
    : new AgentDebugArchive({
        dir: join(config.dataDir, "agent-debug", "main"),
        ...(agentDebugArchiveConfig
          ? {
              retentionDays: agentDebugArchiveConfig.retentionDays,
              maxRuns: agentDebugArchiveConfig.maxRuns,
              maxBytes: agentDebugArchiveConfig.maxBytes,
            }
          : {}),
        warn: (message, error) => app.log.warn({ err: error }, message),
      });
  const agentDebugStore = new AgentDebugTraceStore(agentDebugArchive);
  // 调试页 run 列表补全会话标题：唯一 sessionId 一次 inArray 查询；查不到为 null。
  const agentDebugSessionTitles = (
    sessionIds: readonly string[],
  ): ReadonlyMap<string, string | null> => {
    const titles = new Map<string, string | null>();
    if (sessionIds.length === 0) return titles;
    try {
      const rows = db
        .select({ id: agentSessions.id, title: agentSessions.title })
        .from(agentSessions)
        .where(inArray(agentSessions.id, [...sessionIds]))
        .all();
      for (const row of rows) titles.set(row.id, row.title ?? null);
    } catch (error) {
      app.log.warn({ err: error }, "agent debug session titles lookup failed");
    }
    return titles;
  };
  const agentResolver = createAgentResolver(config, agentDebugStore);
  // knowledge 模块先行构建：pi runtime 的会话级 Room wiki 解析依赖它。
  const knowledgeService = new KnowledgeService(
    db,
    {
      baseUrl: config.knowledge?.baseUrl ?? "",
      serviceId: config.knowledge?.serviceId ?? "everroom",
      teamId: config.knowledge?.teamId ?? "everroom",
      dataDir: config.dataDir,
      roomWikisEnabled: config.knowledge?.roomWikisEnabled ?? false,
      ingestDebounceMs: config.knowledge?.ingestDebounceMs ?? 600_000,
      routerEnabled: config.knowledge?.routerEnabled ?? false,
      entityPromoteScore: config.knowledge?.entityPromoteScore ?? 2.4,
      entityPromoteSources: config.knowledge?.entityPromoteSources ?? 3,
      roomRelationMinScore: config.knowledge?.roomRelationMinScore ?? 1,
      mergeAutoDice: config.knowledge?.mergeAutoDice ?? 0.75,
      mergeJudgeDice: config.knowledge?.mergeJudgeDice ?? 0.6,
      llm: config.knowledge?.llm ?? null,
      embeddingLlm: config.knowledge?.embeddingLlm ?? null,
      embeddingModel: config.knowledge?.embeddingModel ?? "",
    },
    app.log,
    agentResolver,
    { agentDebugStore },
  );
  const roomDuplicateService = new RoomDuplicateService(db, {
    judgeIdentity: (a, b) => knowledgeService.judgeRoomIdentity(a, b),
    mergeKnowledge: (sourceRoomId, targetRoomId) => knowledgeService.mergeRoomKnowledge(sourceRoomId, targetRoomId),
    rebuildRelations: () => knowledgeService.rebuildRoomRelations(),
    wikiFileCount: (roomId) => knowledgeService.roomWikiFileCount(roomId),
    // M2-B：合并完成 → 新 Room 占位简报自动再生成（守卫在 refreshBriefIfPlaceholder 内）。
    onMergeCompleted: (newRoomId) => contextRoomService.refreshBriefIfPlaceholder(newRoomId),
  });
  contextRoomService.setDuplicateService(roomDuplicateService);
  knowledgeService.setRoomDuplicateIndexTrigger(() => roomDuplicateService.requestRebuild());
  // 产物跨 Room 移动：documents 只改归属链接并广播事件，知识侧投影（成员关系/
  // 实体提及/事实/路由决策）、搜索索引与两房概览在此跟随同步。
  documentService.onDocumentMoved = (moved) => {
    knowledgeService.handleDocumentMoved({
      documentId: moved.documentId,
      fromRoomId: moved.fromRoomId,
      toRoomId: moved.toRoomId,
    });
  };
  // 文档恢复：撤销 trash 期间已排队的知识清理（document.delete 被认领后清理
  // 才会入队；没撤销会删掉刚重建的投影）。running 的清理无法安全打断，由恢复
  // 入队的 ingest 在清理结束后重建。
  documentService.restoreDocumentKnowledge = (document) => {
    if (knowledgeService.enabled) knowledgeService.restoreSourceCleanup("everroom-doc", document.id);
  };
  // 知识涌现（思路板块）：漫步的四源投影，只读不写回基础图谱。
  // 聚焦模式由 RouteMindmapService（写作路线导图）承接。
  const emergenceService = new EmergenceService({
    db,
    knowledge: knowledgeService,
    contextRooms: contextRoomService,
    log: app.log,
  });
  // M3 知识整理偏好：统计（确定性）+ 洞察（LLM 修订式，失败保旧）+ 建议性注入
  // （extract/judgeEntityIdentity；开关关闭=不注入）。job 延迟 3 分钟首跑。
  const knowledgePreferences = new KnowledgePreferences(
    db,
    () => knowledgeService.currentLlm(),
    app.log,
  );
  knowledgeService.setKnowledgePreferences(knowledgePreferences);
  knowledgePreferences.start();
  // 手动建 Room：enrich 实体回写时认领到本 Room，使后续资料路由能命中（与推荐晋升同语义）
  contextRoomService.setRoomEntityClaimer((roomId, entities) =>
    knowledgeService.claimRoomEntities(roomId, entities));
  // 记忆条目确认晋升：经合成会话交 MemoryCore 蒸馏（worker room-memory: 链回填归属）。
  contextRoomService.setMemoryPromoter((input) => memoryService.captureRoomMemoryItem(input));
  roomDuplicateService.initialize();
  // 格式映射 agent：就绪即 attach（映射生成依赖它；未配置 AI 时保持 pending 语义）。
  registerConnectorMapperAgent(agentResolver, config, formatMappingService);
  if (agentResolver.has(BUILTIN_AGENT_IDS.connectorMapper)) {
    formatMappingService.attachAgentRuntime(agentResolver.resolve(BUILTIN_AGENT_IDS.connectorMapper));
  }
  const subagentConfig = config.subagents ?? {
    enabled: true,
    definitionsDir: bundledAgentDefinitionsDir(),
    runtimeDir: resolve(config.dataDir, "agent", "subagents"),
    defaultTimeoutMs: 300_000,
    maxConcurrent: DEFAULT_SLIDES_MAX_CONCURRENT + DEFAULT_DEFAULT_MAX_CONCURRENT + DEFAULT_BACKGROUND_MAX_CONCURRENT,
    slidesMaxConcurrent: DEFAULT_SLIDES_MAX_CONCURRENT,
    defaultMaxConcurrent: DEFAULT_DEFAULT_MAX_CONCURRENT,
    backgroundMaxConcurrent: DEFAULT_BACKGROUND_MAX_CONCURRENT,
    slidesDeckConcurrency: DEFAULT_SLIDES_DECK_CONCURRENCY,
  };
  const subagentRegistry = new SubagentRegistry(
    db,
    subagentConfig,
    config.pi?.mcp?.mcpServers ?? {},
    app.log,
  );
  await subagentRegistry.initialize();
  const subagentRuntimeManager = new SubagentRuntimeManager(config, subagentConfig, externalCalls, agentDebugStore);
  // context-room 子 Agent 的网关只读工具：记忆检索 + Room 文档上下文。
  // registerAgentTools 必须发生在任何 acquire 之前（首次 dispatch 前）。
  subagentRuntimeManager.registerAgentTools(
    "context-room",
    () => createContextRoomAgentTools({ db, memory: memoryService, overview: roomOverviewService }),
  );
  // doc-writer 输出的跨字段校验（doc-writer-subagent-plan §3.4）：baseVersion 回显、
  // hunks 目标 ∈ blockIndex、分块预算。须在首次 dispatch 前注册。
  subagentRuntimeManager.registerAgentResultValidator("doc-writer", createDocWriterResultValidator());
  // doc-writer 研究工具面（用户决策：与主 Agent 同等的工具使用）——检索/读取/
  // 分析类全给，写入/调度/通知类由工厂内 allowlist 拒绝。须在首次 dispatch 前注册。
  subagentRuntimeManager.registerAgentTools("doc-writer", () => createDocWriterAgentTools({
    roomTools: createContextRoomAgentTools({ db, memory: memoryService, overview: roomOverviewService }),
    documentTools: createDocumentPiTools(documentMcpHost),
    analysisTools: subagentConfig.enabled
      ? createSubagentPiTools(subagentRegistry, subagentOrchestrator, {
          resolveRoomContext: async (roomId) => buildRoomContextDigest(db, roomId),
          roomExists: (roomId) => documentMcpHost.roomExists(roomId),
        })
      : [],
    webSearchTools: config.webSearch
      ? createWebSearchPiTools(agentResolver, externalCalls)
      : [],
  }));
  // slides 两段式子代理工具面（create：slides-planner 出内容方案 → slides-builder
  // 落页；edit：slides-builder 直改）——方案代理拿只读面（无 PPT 工具、不落页；
  // 素材检索也不在工具面，arrange 前由网关按页预取随输入下发），
  // 落页代理只拿 PPT 四件套（方案已带内容，不再检索）；写入/调度类由工厂内 allowlist 拒绝。须在首次 dispatch 前注册。
  subagentRuntimeManager.registerAgentTools("slides-planner", () => createSlidesPlannerAgentTools({
    roomTools: createContextRoomAgentTools({ db, memory: memoryService, overview: roomOverviewService }),
    documentTools: createDocumentPiTools(documentMcpHost),
    webSearchTools: config.webSearch
      ? createWebSearchPiTools(agentResolver, externalCalls)
      : [],
  }));
  subagentRuntimeManager.registerAgentTools("slides-builder", () => createSlidesBuilderAgentTools({
    documentTools: createDocumentPiTools(documentMcpHost),
  }));
  // slides-layouter（每页布局树设计代理）工具面：只有 slides_layout_validate——
  // 归一→编译→量测的确定性环，契约经 deck-contract-context 按 token 取用。须在首次 dispatch 前注册。
  subagentRuntimeManager.registerAgentTools("slides-layouter", () => createSlidesLayouterAgentTools());
  // 布局代理的提交期树校验：validate 过的好树在 submit 一步被模型抄坏过（2026-10-17
  // 深圳 deck 第 6 页，根节点 direction 丢失静默兜底）——坏树在 submit 处拒收，让模型当场重交。
  // 审页代理已砍：布局代理写完页面用渲染图自审，不再有独立的 slides-reviewer。
  subagentRuntimeManager.registerAgentResultValidator("slides-layouter", createSlidesTreeResultValidator());
  // room-corrector 输出校验：edits 的 targetClaimId 必须来自网关组装的 claims 快照
  //（服务端 applyCitations 还有二次强校验，这里提前拒绝省一次转发）。
  subagentRuntimeManager.registerAgentResultValidator("room-corrector", (invocationInput, result) => {
    const input = invocationInput !== null && typeof invocationInput === "object" && !Array.isArray(invocationInput)
      ? invocationInput as Record<string, unknown>
      : {};
    const known = new Set(
      Array.isArray(input.claims)
        ? input.claims
          .filter((entry): entry is Record<string, unknown> =>
            entry !== null && typeof entry === "object" && !Array.isArray(entry))
          .map((entry) => String(entry.claimId ?? ""))
          .filter(Boolean)
        : [],
    );
    const edits = Array.isArray(result.edits) ? result.edits : [];
    for (const edit of edits) {
      if (edit === null || typeof edit !== "object" || Array.isArray(edit)) continue;
      const claimId = (edit as Record<string, unknown>).targetClaimId;
      if (typeof claimId === "string" && claimId && known.size > 0 && !known.has(claimId)) {
        throw new Error(`room_corrector_target_claim_not_in_snapshot: ${claimId}`);
      }
    }
  });
  for (const developerAgent of subagentRegistry.listAvailable()) {
    agentResolver.register({
      id: developerAgent.id,
      name: developerAgent.name,
      description: developerAgent.description,
      configDirectory: developerAgent.revision.agentDirectory,
      kind: "developer",
    }, () => subagentRuntimeManager.acquire(developerAgent.revision), { disposeRuntime: false });
  }
  const subagentOrchestrator = new SubagentOrchestrator(
    db,
    subagentConfig,
    subagentRegistry,
    subagentRuntimeManager,
    app.log,
  );
  // Room 创建整理走 internal_workflow 异步调度；logger 供失败降级日志。
  // 写作风格服务提前创建（仅需 db）：dispatcher 与 agentService 的注入
  // provider 在此接线，worker/路由仍在文档 worker 附近启动注册。
  // 版本变更概览（历史面板 AI 概览标题）复用 background 模型；失败由服务退回本地规则摘要。
  let versionSummaryRuntime = createWritingStyleRuntime(config);
  let writingStyleRuntime = createWritingStyleRuntime(config);
  // 文档速览（文章级 AI 摘要）：独立隔离 runtime；未配置时路由层置 aiAvailable=false。
  // let + 热替换：SaaS 登录后 runtime 配置才到达，boot 快照的 null 会让速览/
  // 章节预览在首次登录后一直 503（下方 onChange 重建）。
  let documentOverviewRuntime = createDocumentOverviewRuntime(config);
  const writingStyleService = new WritingStyleService(
    db,
    writingStyleRuntime ? new WritingStyleLlm(writingStyleRuntime) : null,
    app.log,
  );
  const contextRoomAgentDispatcher = new ContextRoomAgentDispatcher(subagentOrchestrator);
  // 写作路线导图（聚焦改版 2026-09）：新文档创建时 route-planner 逐层出
  // 路线选项，拍板后 doc-writer 照路线写正文；依赖 orchestrator，须在上方构造。
  const routeMindmapService = new RouteMindmapService({
    db,
    orchestrator: subagentOrchestrator,
    emergence: emergenceService,
    documents: documentService,
    log: app.log,
  });
  routeMindmapServiceRef.current = routeMindmapService;
  // doc-writer 调度封装（doc-writer-subagent-plan §8/M2）：编辑器划词改写迁入
  // rewrite task；写作风格注入段对 doc-writer 全部 task 附加。
  const docWriterDispatcher = new DocWriterAgentDispatcher(
    subagentOrchestrator,
    { getGenerationPromptSection: () => writingStyleService.getGenerationPromptSection() },
  );
  contextRoomService.setRoomAgentDispatcher(contextRoomAgentDispatcher, (bindings, message) => {
    app.log.warn(bindings, message);
  });
  roomOverviewService.setRoomAgentDispatcher(contextRoomAgentDispatcher);
  // room-overview 后台自动再生（connector 路由/文档落库 → 去抖 + 每 Room 1h 冷却；
  // 新建 Room 初始一次）。子 Agent 未启用时不接线，保持纯手动 regenerate 语义。
  let roomOverviewScheduler: RoomOverviewScheduler | null = null;
  if (subagentConfig.enabled) {
    roomOverviewScheduler = new RoomOverviewScheduler(app.log);
    roomOverviewScheduler.setRegenerate((roomId) => roomOverviewService.regenerate(roomId));
    knowledgeService.setRoomOverviewRefreshTrigger((roomIds, reason) =>
      roomOverviewScheduler!.notifySourcesChanged(roomIds, reason));
    contextRoomService.setRoomOverviewKickoff((roomId) => roomOverviewScheduler!.notifyRoomCreated(roomId));
    // 初始扫描：从未成功合成过（仍显示 fallback 简报）的存量 Room 补一次再生成。
    // boot 后 30s 起逐房错峰 10s；runtime config 变更（如 SaaS 登录 AI 才就绪）时
    // 重跑——已合成的房间被查询本身排除，不会重复烧。
    const scheduleInitialOverviewSweep = () => {
      const scheduler = roomOverviewScheduler;
      if (!scheduler) return;
      const roomIds = roomOverviewService.roomIdsNeedingInitialSynthesis();
      if (roomIds.length === 0) return;
      app.log.info(
        { event: "room_overview.initial_sweep_scheduled", count: roomIds.length },
        "scheduling initial room-overview synthesis for rooms without one",
      );
      roomIds.forEach((roomId, index) => {
        scheduler.notifySourcesChanged([roomId], "initial-sweep", {
          delayMs: 30_000 + index * 10_000,
          ignoreFailureCooldown: true,
        });
      });
    };
    scheduleInitialOverviewSweep();
    runtimeConfigManager.onChange(() => scheduleInitialOverviewSweep());
  }
  // 改写信任收口（agent-architecture-optimization-plan §3）：documents 插件经
  // CapabilityBackend 注入 resolver——从 subagent_invocations 完成态取替换文本并复核授权。
  // 与 writingStyleProvider 同款 provider 注入模式；documents 模块不直接依赖
  // subagents / context-rooms，模块边界只在此装配点跨越。
  // M2：内容生产者已迁至 doc-writer，授权判定随迁（isSelectionRewriteInvocationAuthorized
  // 现校验 agentDefinitionId === "doc-writer"）；结果优先读 structuredOutput.replacementText。
  documentService.resolveSelectionRewriteContent = createSelectionRewriteContentResolver({
    getInvocation: (invocationId) => subagentOrchestrator.getInvocation(invocationId),
    isInvocationAuthorized: (invocation, roomId) => isSelectionRewriteInvocationAuthorized(
      invocation,
      { capabilityId: "document.selection-rewrite", roomId },
    ),
    getDocument: (documentId) => documentService.get(documentId),
  });
  // 引用透传（doc-writer-subagent-plan M3/V2）：write_append / patch_hunk 的
  // invocationId → 草稿内容解析；授权绑定本 run 的 document_draft 派发。
  documentService.resolveDocWriterDraft = createDocWriterDraftResolver({
    getInvocation: (invocationId) => subagentOrchestrator.getInvocation(invocationId),
  });
  let resolveFileMarkdown: ((fileId: string) => Promise<string | null>) | undefined;
  let resolveAgentConversation: ((threadId: string, query: string) => Promise<string | null>) | undefined;
  const recoveredSubagentInvocations = subagentOrchestrator.initialize();
  if (recoveredSubagentInvocations > 0) {
    app.log.info({ recoveredSubagentInvocations }, "subagent invocations interrupted after restart");
  }
  // 渠道会话（Claude Code / Codex 整段锁定）的 EverRoom 工具 MCP host：
  // token-in-path 鉴权，文档能力复用 documentMcpHost 的全量 context_room_* 读写，
  // 检索类工具 = Room 记忆/对话/上下文工具 + wiki 知识库工具。
  const gatewayLoopbackHost = ["0.0.0.0", "::"].includes(config.host) ? "127.0.0.1" : config.host;
  // 渠道 MCP 注入 URL 必须用 listen 后的实际绑定地址：桌面 main 以 --port 0 拉起网关，
  // 构造期的 config.port 是 0，注入 http://127.0.0.1:0 会让 CLI 连接失败并静默丢弃该 MCP 服务器。
  const channelMcpBaseUrl = (): string => {
    const bound = app.server?.address();
    if (bound && typeof bound === "object" && bound.port > 0) {
      return `http://${["0.0.0.0", "::"].includes(bound.address) ? "127.0.0.1" : bound.address}:${bound.port}`;
    }
    return `http://${gatewayLoopbackHost}:${config.port}`;
  };
  // config.knowledge 是网关侧 KnowledgeGatewayConfig（无 searchLimit/wikiId），
  // 这里显式映射成 pi 侧 KnowledgeRuntimeConfig；与 config.ts 组装 pi runtime 的口径一致。
  const channelKnowledgeClient = config.knowledge
    ? new KnowledgeServiceClient({
        baseUrl: config.knowledge.baseUrl,
        serviceId: config.knowledge.serviceId,
        teamId: config.knowledge.teamId,
        searchLimit: 5,
      })
    : null;
  const channelRoomTools = createContextRoomAgentTools({
    db,
    memory: memoryService,
    overview: roomOverviewService,
  });
  const channelMcpHost = new ChannelMcpHost(
    documentMcpHost.capabilities,
    channelMcpBaseUrl,
    (scope) => {
      if (!channelKnowledgeClient) return channelToolsFromRuntimeTools(channelRoomTools, scope);
      // Room 级 wiki：会话锁定 Room 时解析该 Room 的 wiki；未命中回退配置默认集。
      const roomWikiId = scope.roomId && config.knowledge?.roomWikisEnabled
        ? knowledgeService.resolveRoomWikiId(scope.roomId)
        : null;
      const wikiIds = roomWikiId ? [roomWikiId] : channelKnowledgeClient.defaultWikiIds;
      return [
        ...channelToolsFromRuntimeTools(channelRoomTools, scope),
        ...channelToolsFromPiTools(
          createKnowledgeTools(channelKnowledgeClient, () => ({ wikiIds })),
        ),
      ];
    },
    (level, event, fields) => app.log[level](fields ?? {}, event),
  );
  // 提前实例化：主 Agent 的 local_agent_dispatch 工具（@ 点名本机 Agent）需要闭包它。
  // MCP 注入仅限渠道锁定会话（activeAgentId 非内置档位）；@ 点名派发的子任务
  // 走最小材料模型，不开放 EverRoom 工具。人工审批与 MCP 注入同一判据：
  // 渠道会话的 CLI 工具权限走 UI 审批，派发子任务维持 mutationAllowed 自动应答。
  const isChannelAgentSession = (sessionId: string): boolean => {
    const session = db.select({ activeAgentId: agentSessions.activeAgentId })
      .from(agentSessions)
      .where(eq(agentSessions.id, sessionId))
      .get();
    return Boolean(session && channelAgentIdFromAgentId(session.activeAgentId));
  };
  const localAgentRuntimeRegistry = new LocalAgentRuntimeRegistry(
    async (input) => {
      if (!isChannelAgentSession(input.sessionId)) return [];
      return channelMcpHost.mcpServersForRun(input);
    },
    (input) => isChannelAgentSession(input.sessionId),
    agentDebugStore,
  );
  const localAgentDispatchStore = new LocalAgentDispatchStore(db);
  // dispatch 工具先于 AgentService 构建，run 级分发来源用晚绑定引用接线。
  const localAgentDispatchSourceRef: { current: ((runId: string) => LocalAgentDispatchSource | undefined) | null } = {
    current: null,
  };
  // diaryService 在其后构造，用晚绑定引用注入标脏回调。
  const screenMemoryMarkDiaryStaleRef: { current: ((at: Date) => void) | null } = { current: null };
  const screenMemoryMaterialsRef: { current: MaterialsService | null } = { current: null };
  // materialsService 晚于主 Agent 工具装配创建：slides arrange 的素材预取走这个晚绑定引用。
  const materialsSearchRef: { current: MaterialsService | null } = { current: null };
  const screenMemoryService = new ScreenMemoryService(db, app.log, agentResolver, undefined, (at) => screenMemoryMarkDiaryStaleRef.current?.(at), (buffer, mime) => {
    const materials = screenMemoryMaterialsRef.current;
    if (!materials) throw new Error("materials_service_unavailable");
    return materials.saveImageBlob(buffer, mime);
  }, config.dataDir);
  screenMemoryService.initialize();
  const filesServiceRef: { current: FilesService | null } = { current: null };
  // 云盘图片登记成配图素材用：materialsService 与 filesService 都在本函数后半段创建，晚绑定取。
  const cloudDriveMaterialsRef: { current: MaterialsService | null } = { current: null };
  const cloudDriveFilesRef: { current: FilesService | null } = { current: null };
  const documentUnderstandingRef: { current: DocumentUnderstandingService | null } = { current: null };
  // FA 数据 MCP：助手读写 FA 数据的入口。工具都走 FaDataService，和界面改的是同一份数据、守同一套规则。
  // 文件库晚于这里创建，调用时才取。
  const filesServiceNow = (): FilesService => {
    const service = filesServiceRef.current;
    if (!service) throw new Error("files_service_unavailable");
    return service;
  };
  const readFaFile = async (fileId: string): Promise<Buffer> => {
    const service = filesServiceNow();
    const content = service.isCatalogEntry(fileId)
      ? await service.catalogContentOf(fileId)
      : await service.contentOf(fileId);
    if (!content) throw new FaDataError("record_not_found", "文件不存在");
    return content.buffer;
  };
// 机构、投资人带着房间时，删掉它们要连房间一起删。删房间是知识库的事，这里把那个做法交给 FA 的读写接口和助手工具。
  const retireFaRoom = (roomId: string): void => {
    knowledgeService.deleteRoom(roomId);
  };
  // 会议前后自动化：会前简报、会后整理进“等你确认”。模型走 AgentResolver 上的 fa-meeting 入口，
  // 腾讯会议和飞书走桌面注入的两个命令行。先于下面两处建好：它们确认会议条目时要同一个处理器。
  const faMeeting = createFaMeetingModule({
    db,
    documents: documentService,
    larkCli: config.larkCli ?? null,
    tmeetCli: config.tmeetCli ?? null,
    dataDir: config.dataDir,
    // 导出会前简报的 Word / PDF 走桌面注入的 office-bridge；没有时导出如实报不可用。
    officeBridge: officeBridgeClient,
    // fake runtime（测试）下不调模型：没有要点，也不出草稿。
    generate: config.agentRuntime === "fake" ? null : (prompt) => invokeAgent(agentResolver, BUILTIN_AGENT_IDS.faMeeting, prompt, {
      pageLabel: "Meeting automation internal workflow",
      timeoutMs: 5 * 60_000,
    }),
    modelAvailable: () => config.agentRuntime !== "fake" && isPiRuntimeConfigured(config.backgroundPi),
    logger: {
      info: (obj, msg) => app.log.info(obj, msg),
      warn: (obj, msg) => app.log.warn(obj, msg),
      error: (obj, msg) => app.log.error(obj, msg),
    },
  });
  await app.register(faMeeting.plugin);
  // 内容区和助手工具共用一个 FA 数据服务：写入观察点（云同步的出站箱）才盖得住两边。
  const faDataService = new FaDataService(db, undefined, { retireRoom: retireFaRoom });
  // 工作底稿的调度器在下面装配：这里的写入只留一个按按钮，装配后指向真调度器。
  let faDraftSchedulerNow: FaDraftScheduler | null = null;
  const faDataMcpHost = new FaDataMcpHost({
    db,
    service: faDataService,
    now: () => new Date(),
    rooms: {
      upsertRoom: (input) => knowledgeService.upsertRoom(input),
      saveRoom: (room) => contextRoomService.saveSnapshot({ rooms: [room], deletedRooms: [] }),
      renameRoom: (roomId, title) => contextRoomService.renameRoom(roomId, title),
    },
    files: {
      readFile: readFaFile,
      importPdf: async ({ path, roomId }) => {
        // 和界面手动上传是同一条路：同一个路径重复登记，命中文件库里的同一条。
        const [info, buffer] = await Promise.all([statOnDisk(path), readFileFromDisk(path)]);
        const originalName = basename(path);
        const imported = await filesServiceNow().importFile({
          sourceKind: "manual-upload",
          sourceKey: `manual:path:${createHash("sha256").update(path).digest("hex").slice(0, 40)}`,
          originalName,
          relativePath: originalName,
          buffer,
          mime: "application/pdf",
          sourceModifiedAt: info.mtime,
          roomId: roomId ?? undefined,
        });
        return { fileId: imported.fileEntryId };
      },
    },
    exportsDir: join(config.dataDir, "fa-exports"),
    backup: new FaSourceImportService(db, sqlite),
    inbox: new FaInboxService(db, undefined, undefined, faMeeting.inboxHandlers),
    meetingBrief: { meeting: () => faMeeting.service },
    // faDraftScheduler 在下面装配；写入时再取，避免这里依赖它的声明顺序。
    draftKick: (dealId, reason) => faDraftSchedulerNow?.kick(dealId, reason),
  });
  // 云盘（坚果云，经 SaaS）：凭证走 fa-sync 的云端登录态，客户端零配置；
  // faCloudSession 在下面才创建，这里用引用晚绑定。界面挂载流和助手工具共用这一个服务。
  let faCloudSessionForCloudDrive: import("../modules/fa-sync/session.js").FaCloudSession | null = null;
  // 本机文字识别在函数后半段才建，云盘读文件时要它识别扫描页，用引用晚绑定。
  const localOcrRef: { current: LocalOcr | null } = { current: null };
  const cloudDriveService = new CloudDriveService(db, {
    session: () => faCloudSessionForCloudDrive?.currentSession() ?? null,
    // 读文件时把 PDF/Office 这类二进制解析成文字（readDocument），纯文本原样读。
    extract: { dataDir: config.dataDir, ocr: () => localOcrRef.current },
    // 云盘图片登记成 PPT 配图素材：素材库按内容哈希存字节，文件库让 file_search 能按文件名找到。
    materials: () => cloudDriveMaterialsRef.current,
    files: () => cloudDriveFilesRef.current,
  });
  const primaryIntegrations: AgentRuntimeIntegrationOptions = {
    externalCalls,
    tools: [
      // 当前浏览的 Office 文件正文读取 + 按文件名定位 fileId：filesService 与
      // documentUnderstanding 都晚于本对象创建，惰性取（office 工具链的读入口）。
      createFileReadPiTool({
        files: () => filesServiceRef.current,
        understanding: () => documentUnderstandingRef.current,
      }),
      createFileSearchPiTool({
        files: () => filesServiceRef.current,
        roomFileIds: (roomId) => collectProjectFileIds(db, roomId, knowledgeService),
      }),
      createProjectDossierPiTool({
        db,
        faDataService: () => faDataService,
        knowledgeService: () => knowledgeService,
        roomOverviewService: () => roomOverviewService,
        cloudDriveService: () => cloudDriveService,
      }),
      // BP 赛道模板读取（PPT 直生路径）：主 Agent 写 pptxgenjs 脚本前按赛道取模块骨架。
      createBpTemplatePiTool(),
      ...createRoomOverviewAgentTools(roomOverviewService),
      ...createScreenMemorySearchPiTools(screenMemoryService),
      ...createDocumentExportPiTools(agentDocumentExportService),
      ...createDocumentImportPiTools(documentImportService),
      ...(subagentConfig.enabled
        ? createSubagentPiTools(subagentRegistry, subagentOrchestrator, {
            resolveFileMarkdown: async (fileId) => resolveFileMarkdown?.(fileId) ?? null,
            // slides arrange 素材预取：materialsService 在本函数后半段创建，晚绑定取。
            searchMaterials: (query, limit) => materialsSearchRef.current?.search(query, limit) ?? [],
            // 分析任务合并（方案 §4.2 B2）：room_analysis 网关侧组装材料的数据源
            // （Room 不存在时 buildRoomContextDigest 抛 context_room_not_found，语义一致）。
            resolveRoomContext: async (roomId) => buildRoomContextDigest(db, roomId),
            // document_draft 组装与代发凭证（doc-writer-subagent-plan §4/§5.3）：
            // 读权威文档快照 + 以主 run 名义签发 read receipt（与 document_read 同构）。
            resolveDocumentForDraft: (documentId, roomId) => documentService.readDocumentForAgent(documentId, roomId),
            roomExists: (roomId) => documentMcpHost.roomExists(roomId),
            // dispatch 期软租约：agent 修改中文档只读（编辑器 writing 态 + 保存
            // DOCUMENT_BUSY），patch_begin 接管前由工具侧清除。
            setDocumentModificationLease: (documentId, value) =>
              documentService.setAgentModificationLease(documentId, value),
            // 块索引标记：Room 记忆项由 gateway 注入 memoryIndex，主 Agent 不经手记忆 id。
            // 块索引标记（blockIndexMark）：Room 内记忆项权威数据，gateway 注入 memoryIndex；
            // 主 agent 以自由文本 material 引用 Room 文档却没传 materialSources 时，
            // 从本 run 的 document_read 台账兜底推断来源块（确定性注入，不依赖主 agent 自觉）。
            resolveRoomMemoryItems: (roomId) => memoryService.listRoomAttributedMemories(roomId),
            inferMaterialSources: (runId, roomId, material) => inferMaterialSourcesFromReads(
              documentReadAuthority,
              (documentId, docRoomId) => {
                try {
                  return documentService.readDocumentForAgent(documentId, docRoomId);
                } catch {
                  return null;
                }
              },
              runId,
              roomId,
              material,
            ),
            issueDraftReadReceipt: (context, documentId, version, blockIds) =>
              documentReadAuthority.issue(context, documentId, version, blockIds),
            // 写作风格生成段迁移（§7）：主 Agent 不再注入，doc-writer dispatch 全 task 附加。
            writingStyleProvider: {
              getGenerationPromptSection: () => writingStyleService.getGenerationPromptSection(),
            },
            // room_correction_draft 的组装数据源：总览投影的 claims 快照（主 Agent 不再
            // 经 context_get 携带全量总览；引用/模糊纠正的计算归 room-corrector 子 Agent）。
            resolveRoomCorrectionContext: (roomId) => {
              try {
                const projection = roomOverviewService.get(roomId);
                const claims = (["overview", "status", "nextSteps", "timeline", "entities"] as const)
                  .flatMap((key) => projection[key].map((claim) => ({
                    claimId: claim.id,
                    section: key === "nextSteps" ? "next_steps" as const : key,
                    text: claim.text,
                    origin: claim.origin,
                    corrected: claim.corrected,
                    evidence: claim.evidence.slice(0, 3).map((item) => ({
                      sourceKind: item.sourceKind,
                      sourceId: item.sourceId,
                      sourceTitle: item.sourceTitle ?? null,
                    })),
                  })));
                return { claims };
              } catch {
                return null;
              }
            },
            // PPT 逐页进度：create 编排方案产出后登记，落页即广播快照。
            slidesProgress,
            slidesCheckpoints: new SlidesGenerationCheckpointStore(db),
            // PPT 无模版风格管线（纵览图→提取→风格卡→自校）。
            slidesStyle: subagentConfig.enabled ? () => slidesStyleDepsRef.current : null,
            // slides 语义内容链路（storyboard/v3）：内容契约装配——storyboard 落库 + 实验隔离 hash。
            slidesEditor: subagentConfig.enabled
              ? {
                  store: new SlidesStoryboardStore(db), active: true,
                  generationConfig: () => ({
                    // 内容链路实际用到的模型：planner/editor 走 background，layouter 走主模型。
                    models: [config.backgroundPi, config.pi].map(model => model ? {
                      provider: model.provider, model: model.model, baseUrl: model.baseUrl,
                      api: model.api, reasoning: model.reasoning, maxTokens: model.maxTokens,
                      contextWindow: model.contextWindow, temperature: model.temperature,
                    } : null),
                    slidesReasoning: subagentConfig.slidesReasoning,
                  }),
                }
              : null,
            // 布局树落页装配（generate 尾部）：与 office-plugin 共享同一批实例；
            // readMaterialBlob 供图片 AR 解析（everroom-material:// 按 hash 回源）。
            slidesLayoutOffice: subagentConfig.enabled
              ? {
                  bridge: officeBridgeClient,
                  deckConcurrency: subagentConfig.slidesDeckConcurrency ?? DEFAULT_SLIDES_DECK_CONCURRENCY,
                  readMaterialBlob: async (hash) => {
                    const content = await materialsService.readByHash(hash).catch(() => null);
                    return content ? new Uint8Array(content.buffer) : null;
                  },
                  fetchImageHead: async (url) => {
                    try {
                      const response = await fetch(url, {
                        headers: { Range: "bytes=0-65535" },
                        signal: AbortSignal.timeout(3000),
                        redirect: "follow",
                      });
                      if (!response.ok && response.status !== 206) return null;
                      return new Uint8Array(await response.arrayBuffer());
                    } catch {
                      return null;
                    }
                  },
                }
              : null,
            // PPT 草稿文档：planner 内容方案 → 落成 Room 可编辑文档（用户确认后再生成）。
            createSlidesDraftDocument: async ({ roomId, title, markdown }) => {
              const documentId = randomUUID();
              const prepared = documentService.prepareAgentDocumentDraft({ documentId, roomId, title, markdown });
              await documentService.import({
                id: prepared.documentId,
                roomId: prepared.roomId,
                title: prepared.title,
                contentJson: prepared.content,
                origin: "native",
              });
              return { documentId: prepared.documentId, title: prepared.title };
            },
            // 草稿回收：落页成功后网关侧进回收站（可恢复），桌面清单随之移除。
            trashSlidesDraftDocument: async (documentId) => {
              await documentService.delete(documentId);
            },
         })
        : []),
      ...createNotificationPiTools(notificationMcpHost),
      ...createFaDataPiTools(faDataMcpHost),
      ...createCloudDrivePiTools(cloudDriveService),
      ...createLocalAgentDispatchTools({
        registry: localAgentRuntimeRegistry,
        store: localAgentDispatchStore,
        resolveDispatchSource: (runId) => localAgentDispatchSourceRef.current?.(runId),
      }),
      ...createReferencedAgentConversationTools(async (threadId, query) => (
        resolveAgentConversation?.(threadId, query) ?? null
      )),
    ],
    // Room 级 wiki：会话按 roomId 解析本 Room wiki；未命中回退配置默认集。
    ...(config.knowledge?.roomWikisEnabled
      ? {
          resolveKnowledgeWikiIds: async (input) => {
            if (!input.roomId) return [];
            const wikiId = knowledgeService.resolveRoomWikiId(input.roomId);
            return wikiId ? [wikiId] : [];
          },
        }
      : {}),
    // 限定 Room 记忆注入：run 绑定 Room 时取该 Room 的甄选记忆（归属表快照）。
    resolveRoomMemories: async (input) => (
      input.roomId ? memoryService.listRoomMemories(input.roomId) : []
    ),
    roomMemorySearch: async (roomId, query, limit) => {
      const snapshots = await memoryService.searchRoomMemories(roomId, query, limit);
      return snapshots.map((item) => ({
        id: item.memoryId,
        type: item.type,
        content: item.content,
        created_at: item.updatedAt,
        updated_at: item.updatedAt,
      }));
    },
  };
  registerPrimaryAgent(agentResolver, config, documentMcpHost, primaryIntegrations);
  // 会话档位衍生 runtime（main-direct / main-lite）：与 main 共用 integrations。
  registerModelTierAgents(agentResolver, config, documentMcpHost, primaryIntegrations);
  const agentRuntime = agentResolver.resolve(BUILTIN_AGENT_IDS.primary);
  app.log.info(
    {
      runtimeId: agentRuntime.id,
      ...(config.pi
        ? {
            provider: config.pi.provider,
            model: config.pi.model,
            baseUrl: config.pi.baseUrl,
            api: config.pi.api,
          }
        : {}),
      ...(isPiRuntimeConfigured(config.litePi)
        ? { liteModel: config.litePi!.model }
        : {}),
    },
    "agent runtime configured",
  );
  const agentService = new AgentService(
    db,
    agentRuntime,
    new AgentEventBroker(),
    app.log,
    contextRoomService,
    documentService,
    documentMcpHost,
    false,
    (target) => localAgentRuntimeRegistry.resolve(target),
  );
  // 档位 runtime 解析：现取 resolver 缓存（热重载后自然换新）；配置缺席时
  // 返回 null，service 回落 primary——main-direct 未配置（AI 全空）时与
  // main 同为占位，回落行为一致。
  agentService.setTierRuntimeResolver((agentId) => {
    if (!agentResolver.has(agentId)) return null;
    if (agentId === BUILTIN_AGENT_IDS.lite && !isPiRuntimeConfigured(config.litePi)) return null;
    if (agentId === BUILTIN_AGENT_IDS.primaryDirect && !isPiRuntimeConfigured(config.pi)) return null;
    return agentResolver.resolve(agentId);
  });
  agentService.setChannelSessionRevoker((sessionId) => channelMcpHost.revokeAgentSession(sessionId));
  localAgentDispatchSourceRef.current = (runId) => agentService.getLocalAgentDispatchSource(runId);
  // 任务管线澄清签发器：注册表经 getter 惰性取用，此处绑定实例。
  agentServiceRef.current = agentService;
  await agentService.initialize();
  registerTranscriptionSummaryAgent(agentResolver, config);
  const backgroundAgentRuntime = agentResolver.resolve(BUILTIN_AGENT_IDS.transcriptionSummary);
  app.log.info(
    {
      runtimeId: backgroundAgentRuntime.id,
      ...(config.backgroundPi
        ? {
            provider: config.backgroundPi.provider,
            model: config.backgroundPi.model,
            maxTokens: config.backgroundPi.maxTokens,
          }
        : {}),
    },
    "background transcription runtime configured",
  );
  const transcriptionSummaryService = new TranscriptionSummaryService(backgroundAgentRuntime, false);
  const sessionTitleService = new SessionTitleService(createSessionTitleRuntime(config));
  const conversationSuggestionService = new ConversationSuggestionService(createConversationSuggestionRuntime(config));
  let asrProvider = Object.hasOwn(overrides, "asrProvider")
    ? overrides.asrProvider ?? null
    : createAsrProvider(config, app.log);
  const asrService = new AsrService(db, config.asrInputDir, asrProvider, app.log);
  // ingest 过滤器/洞察 runtime 的统一构造（boot 与 onChange 共用；下方声明
  // 后回填，emit 只从 HTTP handler 触发，届时早已初始化）。
  let buildIngestFilterRuntime: () => AgentRuntime | null = () => null;
  runtimeConfigManager.onChange((snapshot) => {
    app.log.info({
      event: "runtime_config.selected",
      source: snapshot.selectedSource,
      availableSources: snapshot.availableSources,
      configVersion: snapshot.configVersion,
      primaryConfigured: isRuntimePrimaryConfigured(snapshot.config),
      runtimeSections: Object.keys(snapshot.config).filter((key) =>
        ["primary", "background", "cursorCompletion", "asr", "vlm", "webSearch", "memory", "knowledge"].includes(key)),
    }, "runtime config selected");
    applyRuntimeConfig(config, snapshot.config);
    // embedding 端点热替换（runtime knowledge.embedding 覆盖 env）。
    const embedding = embeddingFromConfig(config);
    knowledgeService.replaceEmbedding(embedding ? { client: embedding.client, model: embedding.model } : null);
    fileClusteringService.replaceEmbedding(embedding?.client ?? null, embedding?.model ?? null);
    asrProvider = createAsrProvider(config, app.log);
    asrService.replaceProvider(asrProvider);
    // webSearch：boot 时 env 未配、runtime config 保存后才注册的场景。
    if (registerWebSearchAgentIfMissing(agentResolver, config)) {
      app.log.info("web search agent registered from runtime config");
    }
    // main-lite：boot 时 litePi 未配置、runtime config 保存 lite 段后注册。
    if (registerLiteAgentIfMissing(agentResolver, config, documentMcpHost, primaryIntegrations)) {
      app.log.info("lite tier agent registered from runtime config");
    }
    // knowledge agent：boot 时 env 未配 knowledge.llm、runtime config
    // （或 primary 回退）补齐后注册。
    if (config.knowledge?.llm && !agentResolver.has(BUILTIN_AGENT_IDS.knowledge)) {
      const id = BUILTIN_AGENT_IDS.knowledge;
      const bundle = loadBuiltinAgentBundle(bundledAgentDefinitionsDir(), id);
      const directories = join(config.dataDir, "agent", "runtimes", id);
      agentResolver.register({
        id,
        name: bundle.name,
        description: bundle.description,
        configDirectory: join(directories, "config"),
        kind: "builtin",
      }, () => {
        const llm = config.knowledge?.llm;
        if (!llm) return new UnconfiguredAgentRuntime(id);
        return new OpenAiCompletionAgentRuntime({
          runtimeId: id,
          ...llm,
          systemPrompt: bundle.systemPrompt,
          skillPrompts: bundle.skillPrompts,
          temperature: 0.1,
          maxTokens: 4_096,
          timeoutMs: 60_000,
          sessionsDir: join(directories, "sessions"),
          workingDirectory: join(directories, "workspace"),
          agentDirectory: join(directories, "config"),
        });
      });
      app.log.info("knowledge agent registered from runtime config");
    }
    // 文件分类聚类：resolver 跟随 knowledge agent 注册状态热替换（构造时
    // agent 可能尚未注册——SaaS relay 会话激活才补齐，冷启动窗口内构造
    // 会把 null 冻结，之后所有分类静默 fallback）。
    fileClusteringService.replaceAgentResolver(
      agentResolver.has(BUILTIN_AGENT_IDS.knowledge) ? agentResolver : null,
    );
    // 抽取/判定 LLM 同步热替换：KnowledgeService 构造于 runtime config 到达
    // 之前，boot 时 llm 冻结为 null——不替换的话路由永远走「未识别」出口。
    if (config.knowledge?.llm) {
      knowledgeService.replaceLlm(config.knowledge.llm);
    }
    void hotReloadAgentRuntimes();
  });

  /**
   * agent runtime 全量热重载：runtime config 保存与 connector 会话变更
   * （PUT/DELETE /v1/connector-session）共用。connector 会话变更只影响
   * primary 的 oo pi-tools（工具列表在 createAgentRuntime 闭包里求值）。
   */
  async function hotReloadAgentRuntimes(): Promise<void> {
    try {
      const primary = agentResolver.reload(BUILTIN_AGENT_IDS.primary);
      // await 进本函数的 catch：replaceRuntime 的 dispose 链可能 reject，
      // void 调用漏接即未处理拒绝、直接杀死网关进程（2026-10-17 排障）。
      await agentService.replaceRuntime(primary.current);
      // 档位 runtime 热替换：main-direct 恒重载（占位/真身都由工厂决定）；
      // main-lite 仅在仍配置时重载（工厂返回 null 会炸 trackedRuntime），
      // 配置被移除时注册残留但 tier resolver 拦截，会话回落 primary。
      const direct = agentResolver.reload(BUILTIN_AGENT_IDS.primaryDirect);
      await direct.previous?.dispose();
      if (isPiRuntimeConfigured(config.litePi) && agentResolver.has(BUILTIN_AGENT_IDS.lite)) {
        const lite = agentResolver.reload(BUILTIN_AGENT_IDS.lite);
        await lite.previous?.dispose();
      }
      // 会议自动化、项目概览总结用的后台 runtime 跟着后台模型档热替换；没配置时工厂给占位。
      if (agentResolver.has(BUILTIN_AGENT_IDS.faMeeting)) {
        const meeting = agentResolver.reload(BUILTIN_AGENT_IDS.faMeeting);
        await meeting.previous?.dispose();
      }
      if (agentResolver.has(BUILTIN_AGENT_IDS.faSummary)) {
        const summary = agentResolver.reload(BUILTIN_AGENT_IDS.faSummary);
        await summary.previous?.dispose();
      }
      faSummaryReady = config.agentRuntime !== "fake" && isPiRuntimeConfigured(config.backgroundPi);
      if (faSummaryReady) setTimeout(sweepSummaries, 5_000).unref();
      const background = agentResolver.reload(BUILTIN_AGENT_IDS.transcriptionSummary);
      await transcriptionSummaryService.replaceRuntime(background.current);
      for (const agentId of [BUILTIN_AGENT_IDS.cursorCompletion, BUILTIN_AGENT_IDS.webSearch, BUILTIN_AGENT_IDS.knowledge]) {
        if (!agentResolver.has(agentId)) continue;
        const { previous } = agentResolver.reload(agentId);
        await previous?.dispose();
      }
      // 格式映射 agent 热替换（初始 attach 见 registerConnectorMapperAgent 处）。
      if (agentResolver.has(BUILTIN_AGENT_IDS.connectorMapper)) {
        const mapper = agentResolver.reload(BUILTIN_AGENT_IDS.connectorMapper);
        formatMappingService.attachAgentRuntime(mapper.current);
        await mapper.previous?.dispose();
      }
      // 过滤器/洞察 job 持有的冻结 runtime 同步热替换。
      const nextFilterRuntime = buildIngestFilterRuntime();
      ingestFilterService?.replaceRuntime(nextFilterRuntime);
      filterInsightJob?.replaceRuntime(nextFilterRuntime);
      // 子 Agent 缓存作废（下次 acquire 以新 backgroundPi 重建）。
      await subagentRuntimeManager.invalidate();
    } catch (error) {
      app.log.error({ error: error instanceof Error ? error.message : String(error) }, "runtime config reload failed");
    }
  }
  // 文件管理中心（U9 唯一字节入口）：对象库 + uploaded/parsed 登记；
  // 删除级联经钩子回调 knowledge（wiki 清理）与 memory（文档删除）。
  const filesService = new FilesService(db, config.dataDir);
  filesServiceRef.current = filesService;
  cloudDriveFilesRef.current = filesService;
  // 论文排版管线：模版解析与装订映射走子代理，渲染走桌面 office-bridge。
  const thesisFormatService = new ThesisFormatService({
    db,
    files: filesService,
    orchestrator: subagentOrchestrator,
    officeBridge: config.officeBridge ? new OfficeBridgeClient(config.officeBridge) : null,
  });
  // 本地素材库（PPT 配图）：检索走结构化表（perception/剪藏/文档内嵌图），
  // 取图按内容哈希回源本地字节。/v1/materials/:hash + slides arrange 的按页预取。
  const materialsService = new MaterialsService(db, config.dataDir);
  screenMemoryMaterialsRef.current = materialsService;
  materialsSearchRef.current = materialsService;
  cloudDriveMaterialsRef.current = materialsService;
  // Word 配图（word_agent_illustration）与 PPT 配图共用素材对象库：
  // 生图产物按内容哈希入库，读回字节再插进文档。
  const illustrationImageGenerator = new SlidesStyleImageGenerator(aiRelaySessions, materialsService);
  illustrationRef.current = {
    generate: async (prompt) => {
      const generated = await illustrationImageGenerator.generateImage({ prompt });
      return { contentHash: generated.contentHash };
    },
    read: (contentHash) => materialsService.readByHash(contentHash),
  };
  filesService.initializeCatalog();
  // PPT 无模版风格管线装配：生图走 ai-relay 会话、读图走素材按哈希回源、
  // 演示页渲染走桌面 office-bridge 的只渲染端点、VLM 走 runtime vlm 槽位。
  const slidesStyleOfficeClient = config.officeBridge ? new OfficeBridgeClient(config.officeBridge) : null;
  // 配图会话存储与后台逐张生成循环（过目卡轮询路由共用存储实例）。
  const pageImageSessionsStore = new SlidesPageImageSessionStore(db);
  const pageImageRunner = new SlidesPageImageRunner();
  slidesStyleDepsRef.current = {
    sessions: new SlidesStyleSessionStore(db),
    images: new SlidesStyleImageGenerator(aiRelaySessions, materialsService),
    // vlm 惰性解析：boot 时 relay 会话尚未推送、runtime vlm 槽位为空，冻结求值
    // 会让风格提取/配图质检静默降级整个进程周期；getter 每次现取 config.vlm，
    // 与下方 slidesVisualReviewer 的惰性模式一致。
    vlm: () => createVlmProvider(config),
    readMaterialBytes: (hash) => materialsService.readByHash(hash),
    demoRenderer: slidesStyleOfficeClient
      ? {
        renderPptx: async (title, pages) => slidesStyleOfficeClient.renderPptx({
          title,
          pages: pages.map((page) => JSON.stringify(page)),
        }),
      }
      : {
        renderPptx: async () => {
          throw new Error("office_bridge_unavailable");
        },
      },
    saveDemoPng: async (png) => materialsService.saveImageBlob(png, "image/png"),
    pageImageSessions: pageImageSessionsStore,
    pageImageRunner: pageImageRunner,
    // settle 的 outlineRoles 来源：按风格会话绑定的草稿读回页结构（读取失败时省略该输入）。
    resolveDraftDocument: (documentId, roomId) => {
      try {
        return documentService.readDocumentForAgent(documentId, roomId);
      } catch {
        return null;
      }
    },
  };
  const dataMigrationService = new DataMigrationService(db, sqlite, memoryService);
  const searchService = new SearchService(db, sqlite);
  await app.register(searchRoutes(searchService));
  dataMigrationService.setFilesService(filesService);
  dataMigrationService.recover();
  // @ 引用解析：先查导入的外部线程；未命中（本应用自有会话 id）回退读 agent_sessions 历史。
  resolveAgentConversation = async (threadId, query) => {
    try {
      return await dataMigrationService.buildReferenceContext(threadId, query);
    } catch {
      return agentService.buildSessionReferenceContext(threadId);
    }
  };
  agentService.setExternalConversationResolver(dataMigrationService);
  agentService.setFilesService(filesService);
  const clipperService = new ClipperService(db, filesService, config.dataDir, createVlmProvider(config));
  await clipperService.initialize();
  // 随包的本机文字识别：扫描页、图片、文档里的图靠它读字，不联网。
  const localOcr = config.visionOcrExecutable ? new LocalOcr(config.visionOcrExecutable) : null;
  localOcrRef.current = localOcr;
  const documentUnderstandingService = new DocumentUnderstandingService(
    db,
    filesService,
    createVlmProvider(config),
    config.dataDir,
    localOcr,
  );
  documentUnderstandingRef.current = documentUnderstandingService;
  resolveFileMarkdown = async (fileId) => {
    const deadline = Date.now() + 120_000;
    while (Date.now() <= deadline) {
      const markdown = filesService.markdownOf(fileId)
        ?? filesService.catalogMarkdownOf(fileId)
        ?? documentUnderstandingService.markdownForFile(fileId);
      if (markdown !== null) return markdown;
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    return null;
  };
  runtimeConfigManager.onChange(() => {
    const visualProvider = createVlmProvider(config);
    documentUnderstandingService.replaceVisualProvider(visualProvider);
    clipperService.replaceVisualProvider(visualProvider);
    setPdfVlmOcrChannel(visualProvider);
  });
  // boot 即注入一次（env/已存 runtime config 已带 vlm 槽位时不必等首次 onChange）。
  setPdfVlmOcrChannel(createVlmProvider(config));
  subagentRuntimeManager.registerAgentTools(
    "multimodal-document-parser",
    () => createDocumentUnderstandingTools(documentUnderstandingService),
  );
  subagentRuntimeManager.registerAgentResultValidator(
    "multimodal-document-parser",
    createDocumentAnalysisResultValidator(documentUnderstandingService),
  );
  const fileClusteringService = new FileClusteringService(
    db,
    agentResolver.has(BUILTIN_AGENT_IDS.knowledge) ? agentResolver : null,
    embeddingFromConfig(config)?.client ?? null,
    config.knowledge?.embeddingModel ?? null,
  );
  filesService.setVersionClassifier((fileEntryId, fileVersionId) => {
    fileClusteringService.enqueue(fileEntryId, fileVersionId);
  });
  fileClusteringService.initialize();
  const diaryGenerator = config.agentRuntime !== "fake" && config.backgroundPi
    ? new DiaryAgentGenerator(config.backgroundPi.model || "diary-agent", app.log)
    : null;
  if (diaryGenerator) {
    registerDiaryAgent(agentResolver, config, diaryGenerator);
    diaryGenerator.attachRuntime(agentResolver.resolve(BUILTIN_AGENT_IDS.diary));
  }
  registerFaMeetingAgent(agentResolver, config);
  registerFaSummaryAgent(agentResolver, config);
  const diaryMemory = {
    query: async ({ start, end }: { start: Date; end: Date }): Promise<DiarySource[]> => {
      if (!memoryService.enabled) return [];
      const items: Awaited<ReturnType<typeof memoryService.listAtomic>>["items"] = [];
      // Keep the diary manifest bounded. A large imported memory set can
      // otherwise exhaust the Agent context before it returns JSON.
      const page = await memoryService.listAtomic({
        // MemoryCore caps atomic pagination at 100.
        limit: 30,
        offset: 0,
        timeStart: start.toISOString(),
        timeEnd: end.toISOString(),
      });
      items.push(...page.items);
      return items.map((item) => ({
        sourceId: `memory:${item.id}`,
        kind: "memory" as const,
        version: item.updatedAt,
        occurredAt: item.createdAt,
        timeBasis: "memory_created",
        fingerprint: JSON.stringify([item.id, item.updatedAt, item.content, item.background]),
        evidenceSummary: item.content.slice(0, 500),
        content: [item.content, item.background].filter(Boolean).join("\n\n"),
      }));
    },
  };
  const diaryService = new DiaryService(db, {
    logger: app.log,
    scheduleManagedExternally: true,
    ...(diaryGenerator ? { generator: diaryGenerator } : {}),
    memory: diaryMemory,
  });
  if (diaryGenerator) {
    runtimeConfigManager.onChange(() => {
      if (!agentResolver.has(BUILTIN_AGENT_IDS.diary)) return;
      const { current } = agentResolver.reload(BUILTIN_AGENT_IDS.diary);
      // replaceRuntime 的 dispose 链可能 reject；onChange 回调是 fire-and-forget，
      // 漏接即未处理拒绝、直接杀死网关进程（2026-10-17 排障）。
      diaryGenerator.replaceRuntime(current).catch((error: unknown) => {
        app.log.error({ error: error instanceof Error ? error.message : String(error) }, "diary generator runtime replace failed");
      });
    });
  }
  const agentSchedulerService = new AgentSchedulerService(db, diaryService, agentService);
  agentSchedulerService.initialize();
  diaryService.initialize();
  screenMemoryMarkDiaryStaleRef.current = (at) => diaryService.markStaleAt(at);
  const perceptionService = new PerceptionService(db, filesService, createVlmProvider(config), app.log, (at) => diaryService.markStaleAt(at));
  runtimeConfigManager.onChange(() => perceptionService.replaceVlm(createVlmProvider(config)));
  const purgedUnsupportedFiles = await filesService.purgeUnsupportedFiles();
  if (purgedUnsupportedFiles > 0) {
    app.log.info({ purgedUnsupportedFiles }, "purged unsupported JSON file records");
  }
  const realityService = new RealityService(db, config.asrInputDir, app.log);
  const recoveredCaptures = realityService.recoverInterruptedCaptures();
  if (recoveredCaptures > 0) {
    app.log.info({ recoveredCaptures }, "interrupted reality captures recovered");
  }
  // Knowledge consumes durable jobs; document commits enter Ingest through the outbox worker.
  if (config.knowledge?.roomWikisEnabled) {
    knowledgeService.start();
    app.log.info(
      {
        debounceMs: config.knowledge.ingestDebounceMs,
        router: config.knowledge.routerEnabled,
        embedding: Boolean(config.knowledge.embeddingModel),
      },
      "knowledge entity-room routing enabled",
    );
  }
  let documentOutboxWorker: DocumentOutboxWorker | null = null;
  let documentListSyncWorker: DocumentListSyncWorker | null = null;
  let documentHistoryBackfillWorker: DocumentHistoryBackfillWorker | null = null;
  let writingStyleWorker: WritingStyleWorker | null = null;
  let roomMemoryDeriveWorker: RoomMemoryDeriveWorker | null = null;
  let documentIndexBackfillWorker: DocumentIndexBackfillWorker | null = null;
  app.addHook("onClose", async () => {
    // Stop producers while all ingest/classification dependencies are still alive.
    await clipperService.dispose();
    await filesService.dispose();
    await fileClusteringService.dispose();
    await nangoConnectorManager.dispose();
    nangoConnectorDb.close();
    clearInterval(documentOperationExpiryTimer);
    await agentService.dispose();
    await localAgentRuntimeRegistry.dispose();
    await channelMcpHost.close();
    await subagentOrchestrator.dispose();
    slidesProgress.dispose();
    await transcriptionSummaryService.dispose();
    await documentMcpHost.close();
    await documentOutboxWorker?.dispose();
    await documentListSyncWorker?.dispose();
    await documentHistoryBackfillWorker?.dispose();
    await writingStyleWorker?.dispose();
    await roomMemoryDeriveWorker?.dispose();
    await documentIndexBackfillWorker?.dispose();
    filterInsightJob?.dispose();
    ingestService.disposeFilter();
    await perceptionService.dispose();
    await agentSchedulerService.dispose();
    await diaryService.dispose();
    roomDuplicateService.dispose();
    roomOverviewScheduler?.dispose();
    await knowledgeService.dispose();
    knowledgePreferences.dispose();
    await asrService.dispose();
    await agentResolver.dispose();
    // 先把自己仍在 running 的 run 归档为 interrupted，再等待写盘队列排空。
    await agentDebugStore.dispose();
    await notificationMcpHost.close();
    await faDataMcpHost.close();
    sqlite.close();
    await gatewayLogger.close();
  });
  const agentStatusService = new AgentStatusService(agentResolver, subagentOrchestrator);
  await app.register(agentRoutes(agentService, agentStatusService, localAgentDispatchStore));
  // 调试页 Agent 目录复用同一份 status 快照；store 观测到的本机 CLI Agent 由路由合并。
  await app.register(agentDebugRoutes(
    agentDebugStore,
    () => debugAgentsFromStatusSnapshot(agentStatusService.snapshot()),
    { sessionTitles: agentDebugSessionTitles },
  ));
  await app.register(subagentRoutes(subagentOrchestrator));
  const reloadMcpRuntimes = async (): Promise<void> => {
    const primary = agentResolver.reload(BUILTIN_AGENT_IDS.primary);
    await agentService.replaceRuntime(primary.current);
    await primary.previous?.dispose();
    const background = agentResolver.reload(BUILTIN_AGENT_IDS.transcriptionSummary);
    await transcriptionSummaryService.replaceRuntime(background.current);
    await background.previous?.dispose();
  };
  await app.register(mcpRoutes(mcpConfigManager, reloadMcpRuntimes));
  app.post("/v1/security/secrets/logout", { schema: { tags: ["security"] } }, async () => {
    runtimeConfigManager.clearManagedSecrets();
    if (agentResolver.has(BUILTIN_AGENT_IDS.webSearch)) {
      const search = agentResolver.reload(BUILTIN_AGENT_IDS.webSearch);
      await search.previous?.dispose();
    }
    return { cleared: true };
  });
  await app.register(externalCallRoutes(externalCalls));
  await app.register(contextRoomRoutes(
    contextRoomService,
    roomDuplicateService,
    subagentConfig.enabled ? docWriterDispatcher : undefined,
    roomOverviewService,
  ));
  await app.register(documentMcpRoutes(documentMcpHost));
  await app.register(channelMcpRoutes(channelMcpHost));
  // 外部 Agent 访问（PRD 0.2.0 第 7 章 L2.5）：持久连接 token + 范围过滤的对外
  // MCP 端点。REST（/v1/agent-access/*，连接页）走全局 bearer；MCP 端点
  // /v1/mcp/agents 以连接 token 自鉴权（auth 插件已豁免全局 bearer）。
  // 产物入库走 files 管线（sourceKind=agent-generated，CAS sha256 去重），
  // 与渠道 MCP 互不影响：渠道面向 EverRoom 自己拉起的 CLI，这里面向用户
  // 自行安装的外部工具。
  const agentAccessImportArtifact = async (input: {
    filename: string;
    buffer: Buffer;
    roomId: string | null;
    sourceKey: string;
  }) => {
    const result = await filesService.importFileStream({
      sourceKind: "agent-generated",
      sourceKey: input.sourceKey,
      originalName: input.filename,
      stream: Readable.from(input.buffer),
      // room 管线关闭：外部 Agent 提交的产物归属 Room 但不抽事实（同 setVersionIngestor 守卫理由）。
      ...(input.roomId ? { roomId: input.roomId, pipelines: { room: false, wiki: false, memory: true } } : {}),
    });
    return {
      fileEntryId: result.fileEntryId,
      contentHash: result.contentHash,
      filename: input.filename,
    };
  };
  const agentAccessService = new AgentAccessService(db, {
    importArtifact: agentAccessImportArtifact,
    log: (level, event, fields) => app.log[level](fields ?? {}, event),
  });
  const agentAccessMcpHost = new AgentAccessMcpHost(
    agentAccessService,
    (connection) => createAgentAccessTools(
      {
        db,
        search: searchService,
        memory: memoryService,
        knowledge: knowledgeService,
        writingStyle: writingStyleService,
        cloudDrive: cloudDriveService,
        diary: diaryService,
        reality: realityService,
        screenMemory: screenMemoryService,
        faData: faDataMcpHost,
        documents: documentService,
        files: filesService,
        agent: agentService,
      },
      connection,
      agentAccessService,
      agentAccessImportArtifact,
    ),
    (level, event, fields) => app.log[level](fields ?? {}, event),
  );
  await app.register(agentAccessRoutes(agentAccessService, agentAccessMcpHost, channelMcpBaseUrl));
  await app.register(agentAccessMcpRoutes(agentAccessMcpHost));
  await app.register(notificationMcpRoutes(notificationMcpHost));
  // FA 数据 MCP 端点：走全局网关令牌，不另开口子。
  await app.register(faDataMcpRoutes(faDataMcpHost));
  // 云盘：界面的浏览/挂载接口 + 助手的 MCP 端点，都走全局网关令牌。
  await app.register(cloudDriveRoutes(cloudDriveService));
  await app.register(cloudDriveMcpRoutes(cloudDriveService));
  // 版本概览 worker：保存（document.changed）后异步判定重要性。重要变更
  // （标题变更/小节增删/变更块 ≥3/首版）直接生成 AI 概览；不重要变更先把
  // 本地规则摘要落库占位，等历史面板打开时懒加载升级为 AI 概览。
  const summaryPending = new Set<string>();
  documentEventBroker.listen((event) => {
    if (event.type !== "document.changed") return
    const document = (event.payload as { document?: { id?: unknown; version?: unknown } }).document
    const documentId = typeof document?.id === "string" ? document.id : null
    const version = typeof document?.version === "number" ? document.version : null
    if (!documentId || version === null || version < 1) return
    const key = `${documentId}:${String(version)}`
    if (summaryPending.has(key)) return
    summaryPending.add(key)
    // 稍等片刻让保存事务与事件可见，再后台生成；失败静默（懒加载兜底）。
    const timer = setTimeout(() => {
      summaryPending.delete(key)
      void documentService.maybeGenerateSummaryOnCommit(documentId, version, versionSummaryRuntime)
        .catch(() => undefined)
    }, 1_500)
    timer.unref?.()
  })
  // 文档读取触发：UI 打开文档即投递回溯任务，热文档不等游标扫描/24h 重扫。
  const indexBackfillReadTrigger = config.documentIndexBackfill?.enabled !== false
    ? new DocumentIndexBackfillReadTrigger(
      db,
      app.log,
      config.documentIndexBackfill?.readTriggerCooldownMs ?? 1_800_000,
    )
    : null;
  await app.register(documentRoutes(documentService, () => versionSummaryRuntime, indexBackfillReadTrigger, taskFolderService));
  await app.register(documentCommentRoutes(documentCommentService));
  await app.register(documentOverviewRoutes(documentService, () => documentOverviewRuntime));
  await app.register(documentSectionPreviewRoutes(documentService, () => documentOverviewRuntime));
  await app.register(documentOperationRoutes(
    documentOperationService,
    documentMcpHost.capabilities,
    (context) => {
      // dispatch 子 Agent（doc-writer 划词改写，M2 迁移）溯源：按 completed Invocation 校验。
      if (context.invocationId) {
        if (!isSelectionRewriteInvocationAuthorized(
          subagentOrchestrator.getInvocation(context.invocationId),
          { capabilityId: context.capabilityId, roomId: context.roomId },
        )) {
          throw new Error("agent_operation_context_invalid");
        }
        return;
      }
      agentService.validateDocumentOperationContext(context);
    },
  ));
  await app.register(externalDocumentProjectionRoutes(
    externalDocumentProjectionService,
    (context) => agentService.validateDocumentOperationContext(context),
  ));
  await app.register(documentImportRoutes(documentImportService));
  await app.register(agentDocumentExportRoutes(agentDocumentExportService));
  await app.register(asrRoutes(asrService));
  await app.register(memoryRoutes(memoryService));
  await app.register(materialsRoutes(materialsService));
  await app.register(slidesPageImagesRoutes(pageImageSessionsStore));
  await app.register(thesisFormatRoutes(thesisFormatService));
  await app.register(dataMigrationRoutes(dataMigrationService));
  await app.register(filesRoutes(filesService, {
    // 删除级联（§8.2）：Room/wiki 走 knowledge cleanup job，记忆按 caller_ref 删文档
    requestKnowledgeCleanup: (fileId) => {
      if (config.knowledge?.roomWikisEnabled) knowledgeService.requestFileCleanup(fileId);
    },
    deleteMemoryDocuments: (fileId) => memoryService.deleteDocumentsByCallerRef(fileId),
    // 整源清理级联（桌面「清空数据源」→ DELETE /v1/local-file-references）：
    // 记忆一次批量扫描；台账软删 + knowledge 批量清理由 ingest 统一收口。
    deleteMemoryDocumentsBatch: (fileEntryIds) => memoryService.deleteDocumentsByCallerRefs({ refs: fileEntryIds }),
    cleanupIngestSources: (fileEntryIds) => {
      ingestService.cleanupSources(fileEntryIds.map((id) => ({ sourceKind: "file" as const, sourceId: id })));
    },
  }, fileClusteringService));
  await app.register(clipperRoutes(clipperService));
  await app.register(documentUnderstandingRoutes(documentUnderstandingService));
  // 统一理解引擎（U1）：接入面唯一，台账 + 三链路扇出（§7）。
  // 策略两层文件启动时整表读入：①工程默认 ingest-policy-defaults.json（包根，工程师改）
  // ②部署覆盖 ingest-policies.json（dataDir，运行环境改）。缺文件/坏条目告警降级，不阻塞启动。
  const policyWarn = (message: string) => app.log.warn({ module: "ingest.policy" }, message);
  // agent 过滤器（ingest 第一级闸门）：偏好化改造（ingest-filter-agent-plan）——
  // ① 规则文档（用户偏好段 + 系统洞察段）注入 prompt；② toolsEnabled 时换用
  // 过滤器专用 runtime（只读 memory/wiki 工具 + 全局 wiki 作用域），关闭时退回
  // 零工具 background runtime（现行为）；③ 降级链 agent → knowledge LLM → fail-open。
  const filterRulesStore = new FilterRulesStore({
    filePath: config.ingestFilter.rulesFile,
    maxBytes: config.ingestFilter.rulesMaxBytes,
  }, app.log);
  // boot 与 runtime config onChange 共用的构造器（回填给上方 onChange 闭包）。
  buildIngestFilterRuntime = () => (config.ingestFilter.toolsEnabled
    ? createIngestFilterAgentRuntime(
        config,
        // 全局 wiki 作用域（§4.2 方案 A）：过滤是全局闸门，一批可横跨多 Room，
        // 忽略 roomId 返回全部活跃 wiki（Room wikis + 配置默认集）。解析失败由
        // pi runtime 回退配置默认集。
        knowledgeService.enabled
          ? async () => {
              const ids = knowledgeService.listRoomWikis()
                .filter((wiki) => wiki.status === "active")
                .map((wiki) => wiki.knowledgeId);
              return [...new Set(ids)];
            }
          : undefined,
      )
    : backgroundAgentRuntime);
  const ingestFilterRuntime = buildIngestFilterRuntime();
  const ingestFilterService = config.ingestFilter.enabled
    ? new IngestFilterService(
      ingestFilterRuntime ?? backgroundAgentRuntime,
      agentResolver.has(BUILTIN_AGENT_IDS.knowledge) ? agentResolver : null,
        config.ingestFilter,
        app.log,
        filterRulesStore,
    )
    : null;
  // 系统洞察维护 job（§4.4）：每小时洞察 agent 蒸馏记忆 L2/L3 + wiki + 误杀样本
  // 重写 insight 段。素材域不含 L1（原子记忆琐碎噪音大）；agent 不可用或失败
  // 保留旧洞察——洞察是增强，不是依赖，无 LLM 降级路径。
  let filterInsightJob: FilterInsightJob | null = null;
  if (ingestFilterService) {
    filterInsightJob = new FilterInsightJob(
      db,
      ingestFilterRuntime,
      filterRulesStore,
      { enabled: config.ingestFilter.insightEnabled, intervalMs: config.ingestFilter.insightIntervalMs },
      app.log,
    );
    filterInsightJob.start();
    app.log.info(
      {
        mode: config.ingestFilter.mode,
        threshold: config.ingestFilter.confidenceThreshold,
        exempt: config.ingestFilter.exemptSourceKinds,
        tools: config.ingestFilter.toolsEnabled,
        insight: config.ingestFilter.insightEnabled,
      },
      "ingest filter gate enabled",
    );
  }
  // 图片描述器：VLM 结果同时喂文件链路（markdown 解析产物）与视觉库（素材检索）。
  // 视觉模型没开时，图片的正文改用本机文字识别。
  const imageDescribeService = withLocalOcrDescriber(
    new ImageDescribeService(filesService, perceptionService, app.log),
    localOcr,
  );
  const ingestService = new IngestService(
    db,
    filesService,
    knowledgeService,
    memoryService,
    app.log,
    {
      project: await loadProjectDefaults(policyWarn),
      deploy: await loadPolicyOverrides(config.dataDir, policyWarn),
    },
    ingestFilterService,
    // 暂停闸状态文件（记忆页「继续/暂停」，重启保持）
    resolve(config.dataDir, "ingest-gate.json"),
    imageDescribeService,
  );
  // 启动恢复：进程被杀时 pending 滞留的过滤事件重新入队（幂等）
  ingestService.recoverPendingFilters();
  // 暂停闸也拦对话捕获：暂停期间 Agent 聊天不写 L0（ingest 闸只管文档链路，
  // 对话路径在 AgentService.startRun 单点接闸，否则侧栏记忆指示器仍会跳动）。
  agentService.setMemoryCaptureGate(() => ingestService.getPause().paused);
  // 连接器页批量导入（fire-and-forget + DB 状态行，蓝本 runFrom）；启动时把
  // 进程死亡遗留的 running 批置 failed。auto 模式 = 归房+孵化混合：分类器用
  // 隔离内部 runtime（缺席则 UI 侧按 BATCH_AUTO_UNAVAILABLE 禁用），孵化走
  // ingestConnector cloud-doc（knowledge 弱实体 → 待处理面板晋升）。
  const importRoomClassifier = new RoomAssignmentClassifier(createImportClassifierRuntime(config));
  const documentBatchImportService = new DocumentBatchImportService(
    db,
    documentImportService,
    app.log,
    {
      classifier: importRoomClassifier,
      roster: () => Promise.resolve(knowledgeService.listRooms().map((room) => ({
        id: room.id,
        title: room.title,
        kind: room.kind,
        aliases: room.aliases,
      }))),
      incubate: async (unit) => {
        await ingestService.ingestConnector({
          kind: "cloud-doc",
          sourceId: unit.sourceId,
          dataType: "document",
          title: unit.title,
          markdown: unit.markdown,
          entrySignals: { sourceTag: unit.sourceTag },
          // knowledge router 未开启时降级 memory-only（room/wiki 管线依赖
          // router），与文件导入同款策略——孵化仍进记忆引擎，auto 批不因
          // 路由关闭被拒（拒绝曾让导入入口整个不可用且提示指向不存在的设置）。
          ...(knowledgeService.routerEnabled
            ? {}
            : { pipelines: { room: false, wiki: false, memory: true } }),
        });
      },
    },
  );
  documentBatchImportService.recoverInterrupted();
  await app.register(documentImportBatchRoutes(documentBatchImportService, documentImportService));
  // SaaS 登录后 runtime 配置才到达：boot 快照的文档速览/章节预览/归房分类器/
  // 会话标题 runtime 是 null，配置热替换时同步重建（此前首次登录后这些能力
  // 一直 503 或静默降级，直到重启）。
  runtimeConfigManager.onChange(() => {
    documentOverviewRuntime = createDocumentOverviewRuntime(config);
    importRoomClassifier.replaceRuntime(createImportClassifierRuntime(config));
    sessionTitleService.replaceRuntime(createSessionTitleRuntime(config));
    conversationSuggestionService.replaceRuntime(createConversationSuggestionRuntime(config));
    versionSummaryRuntime = createWritingStyleRuntime(config);
    writingStyleRuntime = createWritingStyleRuntime(config);
    writingStyleService.replaceLlm(writingStyleRuntime ? new WritingStyleLlm(writingStyleRuntime) : null);
    const backfillRuntime = config.documentIndexBackfill?.llmEnabled === false
      ? null
      : createIndexBackfillRuntime(config);
    documentIndexBackfillWorker?.replaceLlm(backfillRuntime ? new IndexBackfillLlm(backfillRuntime) : null);
  });
  filesService.setRoomEntrySink((input) => knowledgeService.recordImportRoomDecision(input));
  filesService.setVersionIngestor(async (input) => {
    await documentUnderstandingService.parseVersion(input.fileEntryId, input.fileVersionId);
    const versionContext = filesService.getVersionContext(input.fileEntryId, input.fileVersionId);
    // 产物（agent-generated / artifact-imported）不进 Room 抽取链路：防止生成产物被抽成
    // "事实"回流 room_entity_facts（fa-ts-eval 实测：TS 里的算术错误被标成 grade=fact）。
    // 入口（registerImportedFile）已对显式 pipelines 做了同样处理；这里兜住 payload 无
    // pipelines 走策略层默认（room: true）的情况，以及旧 job 残留。归属 Room 不受影响。
    const sourceKind = versionContext?.entry.sourceKind;
    const isArtifact = sourceKind !== undefined && (ARTIFACT_SOURCE_KINDS as readonly string[]).includes(sourceKind);
    // memory 链路：显式 pipelines 听调用方的；否则沿用 router 开关（关=仅记忆，开=策略层默认 memory:false）。
    const artifactMemory = input.pipelines
      ? input.pipelines.memory
      : config.knowledge?.routerEnabled
        ? false
        : true;
    return ingestService.ingest({
      source: { ref: {
        sourceKind: "file",
        sourceId: input.fileEntryId,
        sourceVersionId: input.fileVersionId,
      } },
      // knowledge router 未开启时降级为仅记忆链路（引擎约束：room 依赖
      // router），与连接器 sink 同款策略；桌面 packaged 环境不注入
      // NXCORE_KNOWLEDGE_ROUTER_ENABLED，不降级会把每个文件导入整单
      // router_disabled 拒绝。显式 pipelines（如测试/内部调用）原样透传。
      ...(isArtifact
        ? { pipelines: { room: false, wiki: false, memory: artifactMemory } }
        : input.pipelines
          ? { pipelines: input.pipelines }
          : config.knowledge?.routerEnabled
            ? {}
            : { pipelines: { room: false, wiki: false, memory: true } }),
      ...(input.roomId ? { roomId: input.roomId } : {}),
      ...(sourceKind === "web-clipper" ? { originChannel: "web-clipper" as const } : {}),
    });
  });
  realityService.setReadySink(async (event) => {
    diaryService.markStaleAt(new Date(event.startedAt));
    const roomEnabled = knowledgeService.routerEnabled;
    const memoryEnabled = memoryService.enabled;
    if (!roomEnabled && !memoryEnabled) return;
    await ingestService.ingest({
      source: { ref: { sourceKind: "reality-event", sourceId: event.id } },
      dataType: "meeting-minutes",
      occurredAt: event.endedAt ?? event.startedAt,
      pipelines: { room: roomEnabled, wiki: roomEnabled, memory: memoryEnabled },
      originChannel: "reality",
    });
  });
  perceptionService.setReadySink(async (evidence) => {
    const roomEnabled = knowledgeService.routerEnabled;
    const memoryEnabled = memoryService.enabled;
    if (!roomEnabled && !memoryEnabled) return;
    await ingestService.ingestVisualEvent({
      ...evidence,
      pipelines: { room: roomEnabled, wiki: roomEnabled, memory: memoryEnabled },
    });
  });
  perceptionService.initialize();
  // 屏幕记忆下沉：摘要就绪且过新颖度三规则的区间进记忆链路（room/wiki 不走，加入 Room 由用户显式操作）。
  screenMemoryService.setIntervalSink(async (unit) => {
    if (!memoryService.enabled) return;
    await ingestService.ingestScreenInterval({
      sourceId: unit.id,
      sourceVersion: unit.version,
      title: unit.title,
      markdown: unit.markdown,
      occurredAt: unit.occurredAt,
      pipelines: { room: false, wiki: false, memory: memoryService.enabled },
    });
  });
  // 连接器同步到的文档/邮件/日程接入统一 ingest 引擎（台账幂等 + 记忆/Room/wiki 三链路扇出）。
  // knowledge router 未开启时降级为仅记忆链路（引擎约束：room 依赖 router）。
  // 日历事件走独立 sourceKind "calendar-event"（与 CLI 引用路径同词表），
  // 否则 room 路由投影里的来源标签/关联记忆都会把它当邮件。
  nangoConnectorManager.setMemorySink((input) =>
    ingestService.ingestConnector({
      kind: input.kind === "document" ? "cloud-doc" : input.kind === "calendar" ? "calendar-event" : "mail",
      // M4 身份规范化：mail/calendar 的 sourceId = 域行 id（读侧直查域表）；
      // document 无域行，保持 connector ref。
      sourceId: input.domainRowId ?? `connector:${input.provider}:${input.connectionId}:${input.kind === "document" ? "" : `${input.kind}:`}${input.documentId}`,
      dataType: input.kind,
      title: input.title,
      markdown: input.markdown,
      // 连接级 sourceTag 进 ②b 规则信号：规则可把整个连接（如学校日历）确定性归到 Room。
      // 日历同步额外带 calendarId（scope 的 providerScopeId）：同一条连接里可只归因某个日历。
      entrySignals: {
        sourceTag: `connector:${input.provider}:${input.connectionId}`,
        ...(input.calendarId ? { calendarId: input.calendarId } : {}),
      },
      ...(config.knowledge?.routerEnabled ? {} : { pipelines: { room: false, wiki: false, memory: true } }),
    }).then(() => undefined));
  documentOutboxWorker = new DocumentOutboxWorker(
    db,
    ingestService,
    knowledgeService,
    memoryService,
    app.log,
    {
      debounceMs: knowledgeService.enabled ? config.knowledge?.ingestDebounceMs ?? 600_000 : 0,
    },
  );
  documentOutboxWorker.start();
  // 文档列举后台增量同步（15 分钟 delta + 每日全量对账）：只处理已有缓存行的
  // 连接，连接断开等预期失败在 worker 内静默跳过。
  documentListSyncWorker = new DocumentListSyncWorker(db, documentImportService, app.log);
  documentListSyncWorker.start();
  documentHistoryBackfillWorker = new DocumentHistoryBackfillWorker(
    db,
    documentService,
    app.log,
  );
  documentHistoryBackfillWorker.start();
  writingStyleWorker = new WritingStyleWorker(db, writingStyleService, app.log);
  writingStyleWorker.start();
  // 统一搜索索引 worker（2s 轮询 + 启动回填）。
  searchService.start();
  const searchBackfill = new SearchBackfill(db);
  searchBackfill.schedule();
  // 新记忆自动绑定 Room（推导 worker）：构造不以 config.memory 为前提——runtime
  // config 可事后热注入，drain 内自查 memory.enabled 兜底。
  if (config.memoryRoomDerive?.enabled !== false) {
    roomMemoryDeriveWorker = new RoomMemoryDeriveWorker(db, memoryService, app.log, {
      intervalMs: config.memoryRoomDerive?.intervalMs ?? 300_000,
    });
    roomMemoryDeriveWorker.start();
    app.log.info(
      { intervalMs: config.memoryRoomDerive?.intervalMs ?? 300_000 },
      "memory room derive worker enabled",
    );
  }
  // 文档索引回溯（blockIndexMark）：确定性匹配 + LLM 兜底给存量文档补挂来源索引；
  // 安静窗避开用户编辑，零新增标记不写库，未配置 AI 时只跑确定性。
  if (config.documentIndexBackfill?.enabled !== false) {
    const indexBackfillRuntime = config.documentIndexBackfill?.llmEnabled === false
      ? null
      : createIndexBackfillRuntime(config);
    documentIndexBackfillWorker = new DocumentIndexBackfillWorker(
      db,
      documentService,
      indexBackfillRuntime ? new IndexBackfillLlm(indexBackfillRuntime) : null,
      app.log,
      {
        scanIntervalMs: config.documentIndexBackfill?.scanIntervalMs ?? 60_000,
        quietWindowMs: config.documentIndexBackfill?.quietWindowMs ?? 300_000,
        rescanMs: config.documentIndexBackfill?.rescanMs ?? 24 * 60 * 60_000,
        listMemoryItems: (roomId) => memoryService.listRoomAttributedMemories(roomId),
        // 复检存在性 = 归属 ∪ 快照条目（禁用 shadow / legacy id 的已挂标记不误摘）；
        // 归属在前（漂移探针用最新快照内容），候选生成仍只走 listMemoryItems。
        listAllMemoryItems: (roomId) => {
          const attributed = memoryService.listRoomAttributedMemories(roomId);
          const attributedIds = new Set(attributed.map((item) => item.id));
          return [
            ...attributed,
            ...contextRoomService.listSnapshotMemoryItems(roomId)
              .filter((item) => !attributedIds.has(item.id)),
          ];
        },
      },
    );
    documentIndexBackfillWorker.start();
    app.log.info(
      {
        scanIntervalMs: config.documentIndexBackfill?.scanIntervalMs ?? 60_000,
        quietWindowMs: config.documentIndexBackfill?.quietWindowMs ?? 300_000,
        llm: indexBackfillRuntime !== null,
      },
      "document index backfill worker enabled",
    );
  }
  // 写作风格生成注入已迁移至 doc-writer（doc-writer-subagent-plan §7）：
  // 主 Agent 不再持有 writingStyleProvider，四信号门控随 writing-style-gate.ts 退役。
  await app.register(writingStyleRoutes(writingStyleService));
  await app.register(ingestRoutes(
    ingestService,
    filterRulesStore,
    filterInsightJob ? () => filterInsightJob!.refreshNow() : null,
  ));
  await app.register(processingRoutes(transcriptionSummaryService, sessionTitleService, conversationSuggestionService));
  await app.register(realityRoutes(realityService));
  await app.register(perceptionRoutes(perceptionService));
  await app.register(screenMemoryRoutes(screenMemoryService));
  await app.register(diaryRoutes(diaryService));
  await app.register(agentSchedulerRoutes(agentSchedulerService));
  await app.register(agentSchedulerMcpRoutes(agentSchedulerService));
  await app.register(nangoConnectorRoutes(
    nangoConnectorManager,
    nangoConnectorConfig.enabled,
    nangoConnectorAuthorization,
    // 连接删除级联：先清 gateway.sqlite 下游（域表/记忆/台账/knowledge/落盘文档），
    // 再由路由内 repository.purgeConnection 收尾 connectors.sqlite。失败抛错则
    // 连接保留（路由 500），各步幂等、重试安全。
    async (id) => {
      const connection = nangoConnectorManager.repository.getConnection(id);
      if (!connection) return;
      await purgeConnectorConnectionCascade(
        {
          db,
          memory: memoryService,
          knowledge: knowledgeService,
          documentStore: nangoConnectorDocumentStore,
          ownerId: connectorDomainOwner,
          log: app.log,
        },
        connection,
      );
    },
  ));
  await app.register(connectorSessionRoutes({
    config,
    onSessionChanged: () => {
      void hotReloadAgentRuntimes();
    },
  }));

  // 阶段三 M3b：REST 前缀泛化——/v1/connectors/* 为主入口。Fastify v5 路由先于
  // onRequest（改写 URL 无效），别名经 404 兜底内部转发（app.inject 不走网络，
  // 鉴权/解析全生命周期照常）；旧前缀由插件作用域钩子打弃用头。
  // /v1/connectors/connections 是独立的通用连接入口，不参与转发。
  app.setNotFoundHandler(async (request, reply) => {
    if (
      request.url.startsWith("/v1/connectors/") &&
      request.url !== "/v1/connectors/connections" &&
      !request.url.startsWith("/v1/connectors/connections/")
    ) {
      const rewritten = `/v1/nango-connectors/${request.url.slice("/v1/connectors/".length)}`;
      let body: unknown;
      if (request.method !== "GET" && request.method !== "HEAD") body = request.body;
      const injectOptions: Record<string, unknown> = {
        method: request.method,
        url: rewritten,
        headers: { ...request.headers, "x-internal-alias": "1" },
      };
      if (body !== undefined) injectOptions.payload = body;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- InjectOptions 联合类型在 exactOptionalPropertyTypes 下与动态 payload 不兼容
      const response = await app.inject(injectOptions as any);
      reply.code(response.statusCode);
      for (const [key, value] of Object.entries(response.headers)) {
        if (["content-length", "connection", "transfer-encoding", "date", "keep-alive"].includes(key)) continue;
        reply.header(key, value);
      }
      reply.send(response.rawPayload);
      return;
    }
    reply.code(404).send({ error: "not_found", path: request.url });
  });
  if (config.knowledge) await app.register(knowledgeRoutes(knowledgeService));
  if (config.knowledge) await app.register(emergenceRoutes(emergenceService));
  if (config.knowledge) await app.register(routeMindmapRoutes(routeMindmapService));
  // FA 机构档案 + 已核事实（fa-industry-iteration 第一批）。fa-archive 全部
  // 读写网关本地表（fa_* / room_entity_facts），不依赖外部 knowledge 服务，
  // 与控制台一样放开 knowledge 门控——独立 `pnpm dev` 网关也能跑 FA 全链。
  // faRelationStore 语义关系队列随 knowledgeService 常驻构建（fa-relations
  // 也只写本地表，router 关闭时队列空转、无害）。
  // FA 内容区：先把旧模型的数据抄到新表（只补缺的，重复执行无变化），再挂读写接口。
  // 接口读写网关本地表（fa_projects / fa_deal_* 等），不依赖外部服务，不做门控。
  // 抄数据出错不挡启动：接口照常挂上，写入口会报“本地当前用户还没有建好”。
  // 启动时桌面端还没把账号交来（登录在网关起来之后）：先不补，也不记错。账号一到，
  // 账号接口的回调会补一次；账号不是这份数据的主人（包括还没认领）时那次也不会补（见 ownership）。
  try {
    const access = faAccessOf(db);
    if (access.canUse && access.userId) {
      rebindLocalActor(db, access.userId);
      const copied = ensureFaLocalData(db);
      if (Object.values(copied).some((count) => count > 0)) app.log.info({ faData: copied }, "fa content area backfilled");
    }
  } catch (error) {
    app.log.error({ err: error }, "fa content area backfill failed");
  }
  // 云端同步：设置页的同步状态、立即同步。云端登录态由桌面端主进程推进来（它持有登录令牌）；
  // 写入观察点挂在同一个服务实例上，人工和助手的写入进箱。
  const faCloudSession = new FaCloudSession();
  faCloudSessionForCloudDrive = faCloudSession;
  // 账号归属：登录、恢复会话、登出时由桌面端主进程推来；设置页和内容区看状态也用它。
  await app.register(faAccountRoutes(db, {
    afterAccount: () => {
      // 只在账号确实是这份数据的主人时补：未认领、别的账号都不能把数据补出来。
      if (!faAccessOf(db).canUse) return;
      try {
        rebindLocalActor(db, faAccessOf(db).userId);
        const copied = ensureFaLocalData(db);
        if (Object.values(copied).some((count) => count > 0)) app.log.info({ faData: copied }, "fa content area backfilled after account");
      } catch (error) {
        app.log.error({ err: error }, "fa content area backfill after account failed");
      }
    },
  }));
  await app.register(faSyncRoutes(db, { service: faDataService, session: faCloudSession, files: () => filesServiceNow() }));
  await app.register(faDataRoutes(db, { retireRoom: retireFaRoom, service: faDataService }));
  // 数据迁移：从线上 FA 库的备份导入。写的是同一份库，事务用数据库连接本身。
  await app.register(faSourceImportRoutes(db, { sqlite }));
  // 导出机构清单、打水印：写死的路径排在通用的 /v1/fa/:resource/:id 后面也能匹配，但插件必须一起登记。
  await app.register(tracklogExportRoutes(db));
  await app.register(watermarkRoutes(db, { readFile: readFaFile }));
  await app.register(faArchiveRoutes(db, knowledgeService.faRelationStore));
  // FA 全阶段分析控制台：节点注册表 + 模板纯读 + Room/事实流。只读网关本地
  // 表（rooms/room_entity_facts）与 bp-template 配置库，不依赖外部 knowledge
  // 服务，因此不做 knowledge 门控——独立 `pnpm dev` 网关也能用控制台。
  await app.register(faConsoleRoutes(db));
  // 项目概览的自动总结：后台 fa-summary Agent 按项目资料写一段，不靠用户先聊天；
// 写完把下一步逐条建成待办。没配后台模型时只读现有的总结，不排重写。闸门跟着后台模型档走，热替换时打开。
  const faSummaryService = new FaSummaryService(db, faDataService, () => new Date(), systemTimezone());
  const faSummaryScheduler = new FaSummaryScheduler({
    info: (bindings, message) => app.log.info(bindings, message),
    warn: (bindings, message) => app.log.warn(bindings, message),
  });
  faSummaryScheduler.attach((dealId) => faSummaryService.regenerate(dealId, agentResolver));
  let faSummaryReady = config.agentRuntime !== "fake" && isPiRuntimeConfigured(config.backgroundPi);
  const kickSummary = (dealId: string, reason: string): void => {
    if (!faSummaryReady) return;
    faSummaryScheduler.kick(dealId, reason);
  };
  // 启动时给没有总结、或资料变过的项目补一次，之后每 10 分钟看一次。
  const sweepSummaries = (): void => { if (faSummaryReady) faSummaryScheduler.sweep(faSummaryService.pendingDeals()); };
  sweepSummaries();
  const summaryTimer = setInterval(sweepSummaries, 10 * 60_000);
  summaryTimer.unref();
  app.addHook("onClose", async () => { clearInterval(summaryTimer); faSummaryScheduler.dispose(); });
  // 项目工作底稿：把项目档案、进展、对接、日程、动态、待办写成几页 Markdown，写进项目 Room 的 wiki。
  // 确定性模板，不花模型调用；资料指纹没变就不重写。知识库没开时调度器不排任务。
  const faDraftService = new FaDraftService(db, faDataService, () => new Date());
  const faDraftScheduler = new FaDraftScheduler({
    info: (bindings, message) => app.log.info(bindings, message),
    warn: (bindings, message) => app.log.warn(bindings, message),
  });
  faDraftScheduler.attach(faDraftService, {
    available: () => knowledgeService.enabled,
    write: async (roomId, filename, markdown) => {
      await knowledgeService.writeRoomWikiSource(roomId, filename, markdown);
    },
  });
  const kickDraft = (dealId: string, reason: string): void => faDraftScheduler.kick(dealId, reason);
  faDraftSchedulerNow = faDraftScheduler;
  // 启动时给没写过、或资料变过的项目补一次，之后每 30 分钟看一次。
  setTimeout(() => faDraftScheduler.sweep(), 20_000).unref();
  const draftTimer = setInterval(() => faDraftScheduler.sweep(), 30 * 60_000);
  draftTimer.unref();
  app.addHook("onClose", async () => { clearInterval(draftTimer); faDraftScheduler.dispose(); });
  // FA 工作台：侧栏名单、今日、项目详情、时间线、资料、机构档案（另有概览总结的读接口）。只有只读接口。
  // 资料清单里的文件取自 knowledge 模块的本地表，不依赖外部 knowledge 服务，不做门控。
  await app.register(faWorkbenchRoutes(db, {
    listRoomFiles: (roomId) => knowledgeService.listRoomFiles(roomId),
    // 会议的条目（会后整理、对不上项目的录制）由会议模块确认；“今天的会”带上会议记录到了哪一步。
    inboxHandlers: [...faMeeting.inboxHandlers],
    meetingStates: faMeeting.service.statesOf,
    summary: { service: faSummaryService, kick: kickSummary, canGenerate: () => faSummaryReady },
    draft: {
      stateOf: (roomId) => faDraftService.stateOf(roomId),
      kick: kickDraft,
      canGenerate: () => faDraftScheduler.ready,
    },
    match: { service: faDataService },
  }));

  return app;
}
