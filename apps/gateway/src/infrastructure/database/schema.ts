import { sql } from "drizzle-orm";
import {
  index,
  integer,
  blob,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type {
  AgentNavigationTarget,
  AgentDocumentExportMode,
  AgentDocumentExportStatus,
  AgentDocumentExportTarget,
  AgentAuthChallengeView,
  CanonicalComment,
  DocumentImportBatchItemView,
  DocumentImportBatchMode,
  DocumentImportBatchStatus,
  DocumentImportRunStatus,
  ExternalCommentsStatus,
  ExternalDocumentListItem,
  ExternalDocumentProvider,
  ExternalDocumentWarning,
  DocumentOperationCommandInput,
  DocumentOperationInteractionMode,
  DocumentOperationItemStatus,
  DocumentOperationStatus,
  DocumentMutationTarget,
  SubagentInvocationResult,
  TiptapJsonContent,
} from "@nxcore/agent-contract";
import type {
  RealityCaptureDevice,
  RealityInsights,
  RealityMarker,
  RealityTag,
  RealityTranscriptSegment,
} from "@nxcore/reality-contract";

export const gatewayMetadata = sqliteTable("gateway_metadata", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const runtimeConfigStore = sqliteTable("runtime_config_store", {
  source: text("source", { enum: ["user"] }).primaryKey(),
  payload: text("payload", { mode: "json" }).notNull(),
  schemaVersion: integer("schema_version").notNull().default(1),
  configVersion: integer("config_version").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    status: text("status", {
      enum: ["pending", "running", "completed", "failed", "cancelled"],
    })
      .notNull()
      .default("pending"),
    payload: text("payload", { mode: "json" }).notNull(),
    result: text("result", { mode: "json" }),
    error: text("error", { mode: "json" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("jobs_type_status_created_idx").on(table.type, table.status, table.createdAt)],
);

export const auditLogs = sqliteTable("audit_logs", {
  id: text("id").primaryKey(),
  action: text("action").notNull(),
  actor: text("actor").notNull(),
  resourceType: text("resource_type").notNull(),
  resourceId: text("resource_id"),
  metadata: text("metadata", { mode: "json" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const externalCallPolicies = sqliteTable(
  "external_call_policies",
  {
    id: text("id").primaryKey(),
    subjectScope: text("subject_scope", { enum: ["user", "workspace", "service"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    service: text("service", { enum: ["WEB_SEARCH", "MCP", "CONNECTOR"] }).notNull(),
    period: text("period", { enum: ["UTC_DAY", "UTC_MONTH"] }).notNull(),
    callLimit: integer("call_limit").notNull(),
    warningThreshold: integer("warning_threshold").notNull(),
    enforcement: text("enforcement", { enum: ["BLOCK", "AUDIT_ONLY"] }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("external_call_policies_subject_idx")
    .on(table.subjectScope, table.subjectId, table.service, table.period)],
);

export const externalCallUsage = sqliteTable(
  "external_call_usage",
  {
    policyId: text("policy_id").notNull().references(() => externalCallPolicies.id, { onDelete: "cascade" }),
    periodStart: integer("period_start", { mode: "timestamp_ms" }).notNull(),
    reservedCalls: integer("reserved_calls").notNull().default(0),
    consumedCalls: integer("consumed_calls").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.policyId, table.periodStart] }),
    index("external_call_usage_period_idx").on(table.periodStart),
  ],
);

export const externalCallReservations = sqliteTable("external_call_reservations", {
  id: text("id").primaryKey(),
  policyIds: text("policy_ids", { mode: "json" }).$type<string[]>().notNull(),
  service: text("service", { enum: ["WEB_SEARCH", "MCP", "CONNECTOR"] }).notNull(),
  tool: text("tool").notNull(),
  state: text("state", { enum: ["RESERVED", "CONSUMED", "RELEASED"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const externalCallAudits = sqliteTable(
  "external_call_audits",
  {
    id: text("id").primaryKey(),
    subjectScope: text("subject_scope", { enum: ["user", "workspace", "service"] }).notNull(),
    subjectId: text("subject_id").notNull(),
    workspaceId: text("workspace_id"),
    userId: text("user_id"),
    service: text("service", { enum: ["WEB_SEARCH", "MCP", "CONNECTOR"] }).notNull(),
    tool: text("tool").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    source: text("source").notNull(),
    runId: text("run_id"),
    correlationId: text("correlation_id"),
    reservedCalls: integer("reserved_calls").notNull(),
    consumedCalls: integer("consumed_calls").notNull(),
    durationMs: integer("duration_ms").notNull(),
    outcome: text("outcome", { enum: ["SUCCEEDED", "FAILED", "RELEASED", "BLOCKED"] }).notNull(),
    failureCode: text("failure_code", {
      enum: ["PROVIDER_FAILURE", "NOT_DISPATCHED", "BUDGET_EXCEEDED", "CANCELLED"],
    }),
  },
  (table) => [
    index("external_call_audits_subject_idx").on(table.subjectScope, table.subjectId, table.occurredAt),
    index("external_call_audits_service_idx").on(table.service, table.occurredAt),
  ],
);

export const connectorAccounts = sqliteTable(
  "connector_accounts",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    service: text("service").notNull(),
    connectionName: text("connection_name").notNull(),
    displayName: text("display_name"),
    accountLabel: text("account_label"),
    credentialRef: text("credential_ref"),
    status: text("status", {
      enum: ["active", "needs_connection", "disabled"],
    }).notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("connector_accounts_owner_service_connection_idx")
      .on(table.ownerId, table.service, table.connectionName),
    index("connector_accounts_owner_idx").on(table.ownerId),
  ],
);

export const connectorRecords = sqliteTable(
  "connector_records",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    service: text("service").notNull(),
    dataset: text("dataset").notNull(),
    sourceRecordId: text("source_record_id").notNull(),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }),
    contentHash: text("content_hash").notNull(),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("connector_records_owner_source_idx")
      .on(table.ownerId, table.service, table.dataset, table.sourceRecordId),
    index("connector_records_owner_dataset_idx").on(table.ownerId, table.dataset),
    index("connector_records_synced_idx").on(table.syncedAt),
  ],
);

const connectorDomainColumns = {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  service: text("service").notNull(),
  connectionName: text("connection_name"),
  sourceRecordId: text("source_record_id").notNull(),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }),
  syncedAt: integer("synced_at", { mode: "timestamp_ms" }).notNull(),
  schemaVersion: integer("schema_version").notNull(),
  promptVersion: integer("prompt_version").notNull(),
  contentHash: text("content_hash").notNull(),
  extensionPayload: text("extension_payload", { mode: "json" }).$type<Record<string, unknown>>(),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
};

export const connectorEmails = sqliteTable(
  "connector_emails",
  {
    ...connectorDomainColumns,
    messageId: text("message_id").notNull(),
    threadId: text("thread_id"),
    senderName: text("sender_name"),
    senderAddress: text("sender_address"),
    recipients: text("recipients", { mode: "json" }).$type<Array<{ name?: string; address: string }>>().notNull(),
    subject: text("subject").notNull(),
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
    bodyText: text("body_text").notNull(),
    labels: text("labels", { mode: "json" }).$type<string[]>().notNull(),
    hasAttachments: integer("has_attachments", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [
    uniqueIndex("connector_emails_owner_source_idx")
      .on(table.ownerId, table.service, table.connectionName, table.sourceRecordId),
    index("connector_emails_owner_sent_idx").on(table.ownerId, table.sentAt),
    index("connector_emails_owner_sender_idx").on(table.ownerId, table.senderAddress),
    index("connector_emails_owner_message_idx").on(table.ownerId, table.messageId),
  ],
);

export const connectorDocuments = sqliteTable(
  "connector_documents",
  {
    ...connectorDomainColumns,
    documentId: text("document_id").notNull(),
    title: text("title").notNull(),
    ownerName: text("owner_name"),
    documentType: text("document_type"),
    bodyText: text("body_text").notNull(),
    sourceUrl: text("source_url"),
  },
  (table) => [
    uniqueIndex("connector_documents_owner_source_idx")
      .on(table.ownerId, table.service, table.connectionName, table.sourceRecordId),
    index("connector_documents_owner_updated_idx").on(table.ownerId, table.sourceUpdatedAt),
    index("connector_documents_owner_document_idx").on(table.ownerId, table.documentId),
  ],
);

export const connectorCalendarEvents = sqliteTable(
  "connector_calendar_events",
  {
    ...connectorDomainColumns,
    eventId: text("event_id").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    organizer: text("organizer", { mode: "json" }).$type<{ name?: string; address?: string }>(),
    attendees: text("attendees", { mode: "json" }).$type<Array<{ name?: string; address?: string; status?: string }>>().notNull(),
    startAt: integer("start_at", { mode: "timestamp_ms" }),
    endAt: integer("end_at", { mode: "timestamp_ms" }),
    allDay: integer("all_day", { mode: "boolean" }).notNull().default(false),
    status: text("status"),
    location: text("location"),
  },
  (table) => [
    uniqueIndex("connector_calendar_events_owner_source_idx")
      .on(table.ownerId, table.service, table.connectionName, table.sourceRecordId),
    index("connector_calendar_events_owner_start_idx").on(table.ownerId, table.startAt),
    index("connector_calendar_events_owner_event_idx").on(table.ownerId, table.eventId),
  ],
);

export const connectorTodos = sqliteTable(
  "connector_todos",
  {
    ...connectorDomainColumns,
    todoId: text("todo_id").notNull(),
    title: text("title").notNull(),
    notes: text("notes").notNull(),
    /** null = 来源未提供（needsAction/completed 等语义由连接器 Skill 归一）。 */
    status: text("status"),
    dueAt: integer("due_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    priority: text("priority"),
    listId: text("list_id"),
    listName: text("list_name"),
  },
  (table) => [
    uniqueIndex("connector_todos_owner_source_idx")
      .on(table.ownerId, table.service, table.connectionName, table.sourceRecordId),
    index("connector_todos_owner_due_idx").on(table.ownerId, table.dueAt),
    index("connector_todos_owner_todo_idx").on(table.ownerId, table.todoId),
  ],
);

/**
 * 格式映射体系：provider 原始格式 → canonical schema 的 JSONata 映射（缓存复用）。
 * 每 (service, record_kind) 一行；agent 首次见到该格式时后台生成，之后同步直通。
 */
export const connectorFormatMappings = sqliteTable(
  "connector_format_mappings",
  {
    id: text("id").primaryKey(),
    service: text("service").notNull(),
    recordKind: text("record_kind").notNull(),
    version: integer("version").notNull().default(0),
    status: text("status").notNull().$type<"generating" | "active" | "failed">(),
    mappingJson: text("mapping_json", { mode: "json" }).$type<Record<string, unknown>>(),
    samplesJson: text("samples_json", { mode: "json" }).$type<unknown[]>().notNull().default([]),
    error: text("error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    activatedAt: integer("activated_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("connector_format_mappings_service_kind_idx").on(table.service, table.recordKind),
  ],
);

export const connectorMarkdownArtifacts = sqliteTable(
  "connector_markdown_artifacts",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    service: text("service").notNull(),
    connectionName: text("connection_name").notNull(),
    resourceType: text("resource_type", { enum: ["email", "document", "calendar", "todo", "generic"] }).notNull(),
    sourceRecordId: text("source_record_id").notNull(),
    ingestSourceId: text("ingest_source_id").notNull(),
    activePath: text("active_path").notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    markdownContentHash: text("markdown_content_hash"),
    rendererVersion: text("renderer_version").notNull(),
    version: integer("version").notNull().default(1),
    status: text("status", { enum: ["pending", "ready", "failed", "deleted"] }).notNull().default("pending"),
    ingestStatus: text("ingest_status", { enum: ["pending", "succeeded", "failed", "skipped"] }).notNull().default("pending"),
    lastError: text("last_error"),
    parsedId: text("parsed_id"),
    ingestEventId: text("ingest_event_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("connector_markdown_artifacts_source_idx").on(
      table.ownerId, table.service, table.connectionName, table.resourceType, table.sourceRecordId,
    ),
    uniqueIndex("connector_markdown_artifacts_ingest_source_idx").on(table.resourceType, table.ingestSourceId),
    index("connector_markdown_artifacts_status_idx").on(table.status, table.ingestStatus, table.updatedAt),
  ],
);

export const connectorMarkdownOutbox = sqliteTable(
  "connector_markdown_outbox",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    resourceType: text("resource_type", { enum: ["email", "document", "calendar", "todo", "generic"] }).notNull(),
    ingestSourceId: text("ingest_source_id").notNull(),
    operation: text("operation", { enum: ["upsert", "delete"] }).notNull(),
    sourceContentHash: text("source_content_hash").notNull(),
    status: text("status", { enum: ["pending", "processing", "done", "dead"] }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: integer("available_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    leaseOwner: text("lease_owner"),
    leaseUntil: integer("lease_until", { mode: "timestamp_ms" }),
    lastError: text("last_error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("connector_markdown_outbox_due_idx").on(table.status, table.availableAt, table.leaseUntil),
    index("connector_markdown_outbox_source_idx").on(table.resourceType, table.ingestSourceId, table.createdAt),
  ],
);

export const connectorAuditEvents = sqliteTable(
  "connector_audit_events",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    requestId: text("request_id").notNull(),
    actor: text("actor").notNull(),
    operation: text("operation").notNull(),
    effect: text("effect").notNull(),
    result: text("result", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("connector_audit_events_owner_created_idx").on(table.ownerId, table.createdAt),
    index("connector_audit_events_request_idx").on(table.requestId),
  ],
);

export const agentSessions = sqliteTable("agent_sessions", {
  id: text("id").primaryKey(),
  roomId: text("room_id"),
  pageLabel: text("page_label").notNull(),
  runtimeId: text("runtime_id").notNull(),
  runtimeSessionRef: text("runtime_session_ref"),
  activeAgentId: text("active_agent_id").notNull().default("main"),
  title: text("title"),
  /** 会话权限模式（provider 中立语义档）；null = 未显式设置，按运行时默认（pi: accept_edits，ACP: 适配器 currentModeId）。 */
  permissionMode: text("permission_mode", {
    enum: ["ask_before_write", "accept_edits", "auto", "full_access"],
  }),
  status: text("status", {
    enum: ["idle", "running", "interrupted", "closed"],
  })
    .notNull()
    .default("idle"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const agentSessionLinks = sqliteTable(
  "agent_session_links",
  {
    id: text("id").primaryKey(),
    sourceSessionId: text("source_session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    targetSessionId: text("target_session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    sourceRunId: text("source_run_id").notNull(),
    sourcePageId: text("source_page_id").notNull(),
    sourcePageLabel: text("source_page_label").notNull(),
    sourceRoomId: text("source_room_id"),
    targetKey: text("target_key").notNull(),
    target: text("target", { mode: "json" }).$type<AgentNavigationTarget>().notNull(),
    returnedAt: integer("returned_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("agent_session_links_source_target_idx").on(table.sourceRunId, table.targetKey),
    index("agent_session_links_source_session_idx").on(table.sourceSessionId),
    index("agent_session_links_target_session_idx").on(table.targetSessionId),
  ],
);

export const contextRooms = sqliteTable(
  "context_rooms",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    kind: text("kind"),
    data: text("data", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    position: integer("position").notNull().default(0),
    lifecycle: text("lifecycle", { enum: ["active", "merging", "merged"] }).notNull().default("active"),
    mergedIntoRoomId: text("merged_into_room_id"),
    mergedAt: integer("merged_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("context_rooms_deleted_idx").on(table.deletedAt),
    index("context_rooms_updated_idx").on(table.updatedAt),
  ],
);

export const roomOverviews = sqliteTable(
  "room_overviews",
  {
    roomId: text("room_id").primaryKey().references(() => contextRooms.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull().default(1),
    baseProjection: text("base_projection", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    projection: text("projection", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    generatedAt: integer("generated_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    /** 最近一次 LLM 合成成功时间（regenerate 落；确定性重投影保留旧值）。初始扫描据此识别从未合成过的 Room。 */
    synthesisAt: integer("synthesis_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("room_overviews_updated_idx").on(table.updatedAt)],
);

/**
 * Room 内的本地日程/待办（agent 或用户创建）：与连接器域表平行的本地数据，
 * 不回写第三方账号。房间归属直挂 roomId（不走路由瀑布），确定性投影按 kind
 * 并入 next_steps 的 schedule/task claim 与时间轴。
 */
export const roomLocalActions = sqliteTable(
  "room_local_actions",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull().references(() => contextRooms.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["task", "schedule"] }).notNull(),
    title: text("title").notNull(),
    notes: text("notes"),
    /** task：needsAction|completed（null = 未知，投影按 completedAt 兜底判断）。 */
    status: text("status"),
    priority: text("priority"),
    dueAt: integer("due_at", { mode: "timestamp_ms" }),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    endAt: integer("end_at", { mode: "timestamp_ms" }),
    allDay: integer("all_day", { mode: "boolean" }),
    location: text("location"),
    /** 负责人（FA 工作台的任务负责人，可空：本人或创始人团队的人）。 */
    assignee: text("assignee"),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by", { enum: ["agent", "user"] }).notNull(),
    createdViaRunId: text("created_via_run_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("room_local_actions_room_idx").on(table.roomId, table.kind, table.deletedAt),
    index("room_local_actions_room_due_idx").on(table.roomId, table.kind, table.dueAt, table.startedAt),
  ],
);

export const roomContextCorrections = sqliteTable(
  "room_context_corrections",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull().references(() => contextRooms.id, { onDelete: "cascade" }),
    operation: text("operation", {
      enum: ["content_replace", "content_add", "content_suppress", "fact_correct", "fact_add", "source_remove", "source_reassign"],
    }).notNull(),
    section: text("section", {
      enum: ["overview", "status", "next_steps", "timeline", "entities"],
    }).notNull(),
    targetClaimId: text("target_claim_id"),
    targetSource: text("target_source", { mode: "json" }).$type<Record<string, unknown> | null>(),
    targetRoomId: text("target_room_id"),
    originalText: text("original_text"),
    replacementText: text("replacement_text"),
    rationale: text("rationale").notNull(),
    status: text("status", { enum: ["proposed", "applied", "revoked"] }).notNull().default("proposed"),
    entryPoint: text("entry_point", { enum: ["overview", "section", "agent"] }).notNull(),
    sessionId: text("session_id"),
    proposedByRunId: text("proposed_by_run_id"),
    appliedAt: integer("applied_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("room_context_corrections_room_status_idx").on(table.roomId, table.status),
    index("room_context_corrections_session_idx").on(table.sessionId),
  ],
);

export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull().default("main"),
    invocationMode: text("invocation_mode", {
      enum: ["explicit_switch", "delegated_subagent"],
    }).notNull().default("explicit_switch"),
    idempotencyKey: text("idempotency_key").notNull(),
    /** Persisted per-run Room attribution. Sessions may span multiple Rooms. */
    roomId: text("room_id"),
    status: text("status", {
      enum: ["accepted", "running", "completed", "failed", "cancelled", "interrupted"],
    })
      .notNull()
      .default("accepted"),
    prompt: text("prompt").notNull(),
    lastEventSeq: integer("last_event_seq").notNull().default(0),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("agent_runs_session_idempotency_idx").on(table.sessionId, table.idempotencyKey)],
);

export const agentMessages = sqliteTable("agent_messages", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => agentSessions.id, { onDelete: "cascade" }),
  runId: text("run_id")
    .notNull()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["user", "assistant", "system"] }).notNull(),
  authorAgentId: text("author_agent_id"),
  content: text("content").notNull(),
  /** 文档批注卡片（JSON 序列化的 AgentNoteCard[]；普通消息为 null）。 */
  noteCards: text("note_cards"),
  /** 批注消息的气泡正文（空＝只有卡片没有气泡）；null 回退 content。 */
  displayContent: text("display_content"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const dataMigrationSources = sqliteTable(
  "data_migration_sources",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: ["notion", "openclaw", "codex", "claude", "cherry", "hermes"] }).notNull(),
    transport: text("transport", { enum: ["oauth", "zip", "local-sqlite", "local-jsonl", "archive", "directory"] }).notNull(),
    stableSourceKey: text("stable_source_key").notNull(),
    displayName: text("display_name").notNull(),
    status: text("status", { enum: ["ready", "importing", "completed", "error", "unavailable", "deleting"] }).notNull().default("ready"),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }),
    error: text("error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("data_migration_sources_stable_idx").on(table.provider, table.stableSourceKey)],
);

export const dataMigrationRuns = sqliteTable(
  "data_migration_runs",
  {
    id: text("id").primaryKey(),
    sourceId: text("source_id").notNull().references(() => dataMigrationSources.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["notion", "openclaw", "codex", "claude", "cherry", "hermes"] }).notNull(),
    transport: text("transport", { enum: ["oauth", "zip", "local-sqlite", "local-jsonl", "archive", "directory"] }).notNull(),
    status: text("status", { enum: ["queued", "running", "completed", "failed", "cancelled"] }).notNull().default("queued"),
    phase: text("phase", { enum: ["discovering", "reading", "normalizing", "saving", "memory", "finalizing", "completed"] }).notNull().default("discovering"),
    pagesTotal: integer("pages_total").notNull().default(0),
    pagesCompleted: integer("pages_completed").notNull().default(0),
    threadsTotal: integer("threads_total").notNull().default(0),
    threadsCompleted: integer("threads_completed").notNull().default(0),
    messagesTotal: integer("messages_total").notNull().default(0),
    messagesCompleted: integer("messages_completed").notNull().default(0),
    cancelRequested: integer("cancel_requested", { mode: "boolean" }).notNull().default(false),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("data_migration_runs_source_started_idx").on(table.sourceId, table.startedAt)],
);

export const migrationJobs = sqliteTable(
  "migration_jobs",
  {
    id: text("id").primaryKey(),
    runId: text("run_id"),
    sourceId: text("source_id"),
    type: text("type", { enum: ["memory_index", "source_gc"] }).notNull(),
    payload: text("payload").notNull().default("{}"),
    status: text("status", { enum: ["pending", "running", "done", "failed"] }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAt: integer("run_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("migration_jobs_status_run_at_idx").on(table.status, table.runAt),
    index("migration_jobs_run_idx").on(table.runId),
    index("migration_jobs_source_idx").on(table.sourceId),
  ],
);

export const externalAgentThreads = sqliteTable(
  "external_agent_threads",
  {
    id: text("id").primaryKey(),
    sourceId: text("source_id").notNull().references(() => dataMigrationSources.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["openclaw", "codex", "claude", "cherry", "hermes"] }).notNull(),
    stableKey: text("stable_key").notNull(),
    agentId: text("agent_id"),
    externalSessionId: text("external_session_id").notNull(),
    title: text("title").notNull(),
    importVersion: integer("import_version").notNull().default(1),
    memorySessionId: text("memory_session_id").notNull(),
    memoryStatus: text("memory_status", { enum: ["pending", "indexed", "error"] }).notNull().default("pending"),
    contentHash: text("content_hash"),
    memoryRuleVersion: integer("memory_rule_version").notNull().default(1),
    available: integer("available", { mode: "boolean" }).notNull().default(true),
    messageCount: integer("message_count").notNull().default(0),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    lastMessageAt: integer("last_message_at", { mode: "timestamp_ms" }),
    lastMessageExcerpt: text("last_message_excerpt").notNull().default(""),
    lastSeenRunId: text("last_seen_run_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("external_agent_threads_source_key_idx").on(table.sourceId, table.stableKey),
    index("external_agent_threads_recent_idx").on(table.available, table.lastMessageAt),
  ],
);

export const externalAgentMessages = sqliteTable(
  "external_agent_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull().references(() => externalAgentThreads.id, { onDelete: "cascade" }),
    stableKey: text("stable_key").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    attachments: text("attachments").notNull().default("[]"),
    ordinal: integer("ordinal").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("external_agent_messages_thread_key_idx").on(table.threadId, table.stableKey),
    index("external_agent_messages_thread_order_idx").on(table.threadId, table.ordinal),
  ],
);

export const migrationSourceCapabilities = sqliteTable(
  "migration_source_capabilities",
  {
    sourceId: text("source_id").primaryKey().references(() => dataMigrationSources.id, { onDelete: "cascade" }),
    importState: text("import_state", { enum: ["not_available", "available", "active", "error", "paused"] }).notNull().default("not_available"),
    syncState: text("sync_state", { enum: ["not_available", "available", "active", "error", "paused"] }).notNull().default("not_available"),
    onDemandState: text("on_demand_state", { enum: ["not_available", "available", "active", "error", "paused"] }).notNull().default("not_available"),
    writeBackState: text("write_back_state", { enum: ["not_available", "available", "active", "error", "paused"] }).notNull().default("not_available"),
    nativeRestoreState: text("native_restore_state", { enum: ["not_available", "available", "active", "error", "paused"] }).notNull().default("not_available"),
    syncDetail: text("sync_detail").notNull().default("{}"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
);

export const agentSessionExternalThreads = sqliteTable(
  "agent_session_external_threads",
  {
    sessionId: text("session_id").primaryKey().references(() => agentSessions.id, { onDelete: "cascade" }),
    externalThreadId: text("external_thread_id").notNull().references(() => externalAgentThreads.id, { onDelete: "restrict" }),
    importVersion: integer("import_version").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("agent_session_external_threads_thread_idx").on(table.externalThreadId)],
);

export const agentSessionParticipants = sqliteTable(
  "agent_session_participants",
  {
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    runtimeId: text("runtime_id").notNull(),
    runtimeSessionRef: text("runtime_session_ref"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    workspaceRoot: text("workspace_root"),
    permissionProfile: text("permission_profile", {
      enum: ["inspect", "workspace_write", "full_access"],
    }).notNull().default("inspect"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.agentId] }),
    index("agent_session_participants_agent_idx").on(table.agentId),
  ],
);

export const agentEvents = sqliteTable(
  "agent_events",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("agent_events_run_seq_idx").on(table.runId, table.seq)],
);

export const pendingAgentIntents = sqliteTable(
  "pending_agent_intents",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    sourceRunId: text("source_run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    originalPrompt: text("original_prompt").notNull(),
    targetCapability: text("target_capability", {
      enum: ["document.create", "document.edit", "document.continue", "task.clarify"],
    }).notNull(),
    allowedRoomIds: text("allowed_room_ids", { mode: "json" }).$type<string[]>().notNull(),
    allowedDocumentIds: text("allowed_document_ids", { mode: "json" }).$type<string[]>().notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("pending_agent_intents_session_idx").on(table.sessionId),
    index("pending_agent_intents_source_run_idx").on(table.sourceRunId),
    index("pending_agent_intents_expires_idx").on(table.expiresAt),
  ],
);

export const documents = sqliteTable("documents", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  contentJson: text("content_json", { mode: "json" }).notNull(),
  contentSchemaVersion: integer("content_schema_version").notNull().default(1),
  version: integer("version").notNull().default(0),
  status: text("status", { enum: ["draft", "active"] }).notNull().default("draft"),
  /** native=用户在 EverRoom 创建（产物）；import=外部导入（工作资料）。 */
  origin: text("origin", { enum: ["native", "import"] }).notNull().default("native"),
  activeTransactionId: text("active_transaction_id"),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  overviewText: text("overview_text"),
  overviewVersion: integer("overview_version"),
  overviewGeneratedAt: integer("overview_generated_at", { mode: "timestamp_ms" }),
}, (table) => [
  index("documents_updated_idx").on(table.updatedAt),
]);

/** 章节刻度线 hover 的 AI 章节预览：content_hash 命中即缓存，正文变化才重生成。 */
export const documentSectionPreviews = sqliteTable("document_section_previews", {
  documentId: text("document_id")
    .notNull()
    .references(() => documents.id, { onDelete: "cascade" }),
  blockId: text("block_id").notNull(),
  headingText: text("heading_text").notNull(),
  previewText: text("preview_text").notNull(),
  contentHash: text("content_hash").notNull(),
  generatedAt: integer("generated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  primaryKey({ columns: [table.documentId, table.blockId] }),
]);

export const roomFolders = sqliteTable(
  "room_folders",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    /** 任务夹当前唯一形态；预留后续普通文件夹。 */
    kind: text("kind", { enum: ["task"] }).notNull().default("task"),
    title: text("title").notNull(),
    /** 任务元数据（stage/kind/artifacts 等）冗余在此，供列表投影免解析 workplan 文档。 */
    data: text("data", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    position: integer("position").notNull().default(0),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("room_folders_room_idx").on(table.roomId, table.deletedAt),
  ],
);

export const roomDocumentLinks = sqliteTable(
  "room_doc_links",
  {
    roomId: text("room_id").notNull(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    folderId: text("folder_id"),
    linkedAt: integer("linked_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_doc_links_room_document_idx").on(table.roomId, table.documentId),
    index("room_doc_links_room_idx").on(table.roomId),
    index("room_doc_links_folder_idx").on(table.folderId),
  ],
);

export const documentVersions = sqliteTable(
  "doc_versions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    title: text("title").notNull().default("无标题文档"),
    // Only retained snapshots have a JSON body. Other versions are
    // reconstructed from the Yjs history chain.
    contentJson: text("content_json", { mode: "json" }),
    contentSchemaVersion: integer("content_schema_version").notNull().default(1),
    sourceTransactionId: text("source_transaction_id"),
    /** 变更概览（重要变更保存时自动生成；其余懒加载回填）。source: ai|local。 */
    changeSummary: text("change_summary"),
    changeSummarySource: text("change_summary_source"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("doc_versions_document_version_idx").on(table.documentId, table.version)],
);

export const documentYjsCheckpoints = sqliteTable(
  "document_yjs_checkpoints",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    throughVersion: integer("through_version").notNull(),
    docState: blob("doc_state", { mode: "buffer" }).notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("document_yjs_checkpoints_document_version_idx").on(table.documentId, table.throughVersion),
    index("document_yjs_checkpoints_document_idx").on(table.documentId),
  ],
);

export const documentYjsUpdates = sqliteTable(
  "document_yjs_updates",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    update: blob("update", { mode: "buffer" }).notNull(),
    source: text("source").notNull().default("commit"),
    contentHash: text("content_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("document_yjs_updates_document_version_idx").on(table.documentId, table.version),
    index("document_yjs_updates_document_idx").on(table.documentId, table.version),
  ],
);

export const documentYjsVersions = sqliteTable(
  "document_yjs_versions",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    updateId: text("update_id")
      .notNull()
      .references(() => documentYjsUpdates.id, { onDelete: "cascade" }),
    checkpointId: text("checkpoint_id").references(() => documentYjsCheckpoints.id, { onDelete: "set null" }),
    backfilled: integer("backfilled", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.version] }),
    index("document_yjs_versions_update_idx").on(table.updateId),
  ],
);

export const documentOperations = sqliteTable(
  "document_operations",
  {
    id: text("id").primaryKey(),
    capabilityId: text("capability_id").notNull(),
    capabilityVersion: integer("capability_version").notNull(),
    interactionMode: text("interaction_mode", {
      enum: ["streaming_commit", "atomic_review", "incremental_review", "preview_replace"],
    }).$type<DocumentOperationInteractionMode>().notNull(),
    presenterKey: text("presenter_key").notNull(),
    roomId: text("room_id").notNull(),
    documentId: text("document_id").references(() => documents.id, { onDelete: "cascade" }),
    documentTitle: text("document_title").notNull(),
    agentSessionId: text("agent_session_id").notNull(),
    runId: text("run_id").notNull(),
    baseVersion: integer("base_version"),
    status: text("status", {
      enum: [
        "created", "running", "awaiting_input", "awaiting_review", "applying",
        "completed", "rejected", "conflicted", "failed", "cancelled", "expired",
      ],
    }).$type<DocumentOperationStatus>().notNull().default("created"),
    revision: integer("revision").notNull().default(1),
    summary: text("summary").notNull(),
    input: text("input", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    result: text("result", { mode: "json" }).$type<Record<string, unknown>>(),
    conflictVersion: integer("conflict_version"),
    error: text("error", { mode: "json" }).$type<Record<string, unknown>>(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("document_operations_document_status_idx").on(table.documentId, table.status),
    index("document_operations_room_status_idx").on(table.roomId, table.status),
    index("document_operations_session_status_idx").on(table.agentSessionId, table.status),
    index("document_operations_expiry_idx").on(table.status, table.expiresAt),
  ],
);

export const documentOperationItems = sqliteTable(
  "document_operation_items",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull()
      .references(() => documentOperations.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    operation: text("operation", {
      enum: ["insert", "replace", "delete", "stream_chunk", "replace_selection"],
    }).notNull(),
    target: text("target", { mode: "json" }).$type<DocumentMutationTarget>(),
    beforeJson: text("before_json", { mode: "json" }).$type<TiptapJsonContent[]>().notNull(),
    afterJson: text("after_json", { mode: "json" }).$type<TiptapJsonContent[]>().notNull(),
    markdown: text("markdown").notNull().default(""),
    contentHash: text("content_hash").notNull(),
    status: text("status", {
      enum: ["pending", "accepted", "rejected", "applied", "skipped"],
    }).$type<DocumentOperationItemStatus>().notNull().default("pending"),
    appliedVersion: integer("applied_version"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("document_operation_items_sequence_idx").on(table.operationId, table.sequence),
    index("document_operation_items_status_idx").on(table.operationId, table.status),
  ],
);

export const documentOperationCommands = sqliteTable(
  "document_operation_commands",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull()
      .references(() => documentOperations.id, { onDelete: "cascade" }),
    expectedRevision: integer("expected_revision").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    result: text("result", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [uniqueIndex("document_operation_commands_operation_id_idx").on(table.operationId, table.id)],
);

export const externalDocumentBindings = sqliteTable(
  "external_document_bindings",
  {
    documentId: text("document_id").primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    sourceKind: text("source_kind", { enum: ["obsidian-vault", "local-directory"] }).notNull(),
    sourceId: text("source_id").notNull(),
    resourceId: text("resource_id").notNull(),
    roomId: text("room_id").notNull(),
    relativePath: text("relative_path").notNull(),
    sourceHash: text("source_hash").notNull(),
    projectedMarkdown: text("projected_markdown").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("external_document_bindings_source_idx").on(
      table.sourceKind,
      table.sourceId,
      table.resourceId,
    ),
  ],
);

export const externalDocumentPatchPreparations = sqliteTable(
  "external_document_patch_preparations",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull()
      .references(() => documentOperations.id, { onDelete: "cascade" }),
    commandId: text("command_id").notNull(),
    expectedRevision: integer("expected_revision").notNull(),
    command: text("command", { mode: "json" }).$type<DocumentOperationCommandInput>().notNull(),
    expectedSourceHash: text("expected_source_hash").notNull(),
    patch: text("patch").notNull(),
    preparedMarkdown: text("prepared_markdown").notNull(),
    status: text("status", { enum: ["pending", "completed"] }).notNull().default("pending"),
    resultingSourceHash: text("resulting_source_hash"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("external_document_patch_command_idx").on(table.operationId, table.commandId),
    index("external_document_patch_expiry_idx").on(table.status, table.expiresAt),
  ],
);

export const documentOperationEvents = sqliteTable(
  "document_operation_events",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull()
      .references(() => documentOperations.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("document_operation_events_revision_idx").on(table.operationId, table.revision),
    index("document_operation_events_created_idx").on(table.createdAt),
  ],
);

export const documentBlocks = sqliteTable(
  "document_blocks",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    parentBlockId: text("parent_block_id"),
    rootBlockId: text("root_block_id").notNull(),
    type: text("type").notNull(),
    siblingIndex: integer("sibling_index").notNull(),
    ordinal: integer("ordinal").notNull(),
    path: text("path", { mode: "json" }).$type<number[]>().notNull(),
    depth: integer("depth").notNull(),
    textPreview: text("text_preview").notNull(),
    indexedVersion: integer("indexed_version").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.blockId] }),
    uniqueIndex("document_blocks_document_ordinal_idx").on(table.documentId, table.ordinal),
    index("document_blocks_document_idx").on(table.documentId),
    index("document_blocks_root_idx").on(table.documentId, table.rootBlockId),
  ],
);

export const documentBlockReferences = sqliteTable(
  "document_block_references",
  {
    sourceDocumentId: text("source_document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    sourceBlockId: text("source_block_id").notNull(),
    targetRoomId: text("target_room_id").notNull(),
    targetDocumentId: text("target_document_id").notNull(),
    targetBlockId: text("target_block_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    indexedVersion: integer("indexed_version").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sourceDocumentId, table.ordinal] }),
    index("document_block_references_source_idx").on(table.sourceDocumentId, table.sourceBlockId),
    index("document_block_references_target_idx").on(table.targetDocumentId, table.targetBlockId),
  ],
);

// ═══════════════════ 外部文档导入（feishu-notion-document-export-plan.md） ═══════════════════
// 飞书/Notion 文档经 OpenConnector 只读导入：来源登记、不可变快照（正文/评论内容
// 存 files 模块 sha256 内容寻址存储，表内只留 artifact 引用）、导入任务与 Room
// 关联。document_import_sources 只用于识别"同一来源再次导入"和审计，不代表持续
// 同步关系。

/** 外部文档来源登记（owner + provider + remote id 唯一）。 */
export const documentImportSources = sqliteTable(
  "document_import_sources",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull().default("local-user"),
    provider: text("provider", { enum: ["feishu", "notion"] }).$type<ExternalDocumentProvider>().notNull(),
    remoteDocumentId: text("remote_document_id").notNull(),
    sourceUrl: text("source_url"),
    displayTitle: text("display_title"),
    externalAccountRef: text("external_account_ref"),
    lastSeenRevision: text("last_seen_revision"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("document_import_sources_owner_remote_idx").on(
      table.ownerId,
      table.provider,
      table.remoteDocumentId,
    ),
    index("document_import_sources_provider_idx").on(table.provider),
  ],
);

/** 导入任务：一次"搜索→读取→预览→（可选）提交到 Room"的完整过程。 */
export const documentImportRuns = sqliteTable(
  "document_import_runs",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    ownerId: text("owner_id").notNull().default("local-user"),
    provider: text("provider", { enum: ["feishu", "notion"] }).$type<ExternalDocumentProvider>().notNull(),
    sourceId: text("source_id").references(() => documentImportSources.id, { onDelete: "cascade" }),
    remoteDocumentId: text("remote_document_id").notNull(),
    targetRoomId: text("target_room_id"),
    targetDocumentId: text("target_document_id"),
    actionRefsJson: text("action_refs_json", { mode: "json" }).$type<string[]>().notNull().default([]),
    snapshotId: text("snapshot_id"),
    status: text("status", {
      enum: ["searching", "reading", "preview", "committing", "succeeded", "failed", "cancelled"],
    }).$type<DocumentImportRunStatus>().notNull().default("searching"),
    warningsJson: text("warnings_json", { mode: "json" }).$type<ExternalDocumentWarning[]>().notNull().default([]),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("document_import_runs_owner_created_idx").on(table.ownerId, table.createdAt),
    index("document_import_runs_source_idx").on(table.sourceId),
    index("document_import_runs_target_idx").on(table.targetRoomId, table.targetDocumentId),
  ],
);

/** 不可变外部快照；artifact_ref 指向 files CAS 中的 CanonicalDocumentArtifact JSON。 */
export const documentImportSnapshots = sqliteTable(
  "document_import_snapshots",
  {
    id: text("id").primaryKey(),
    sourceId: text("source_id")
      .notNull()
      .references(() => documentImportSources.id, { onDelete: "cascade" }),
    importRunId: text("import_run_id")
      .notNull()
      .references(() => documentImportRuns.id, { onDelete: "cascade" }),
    artifactRef: text("artifact_ref").notNull(),
    contentHash: text("content_hash").notNull(),
    sourceRevision: text("source_revision"),
    commentsStatus: text("comments_status", {
      enum: ["complete", "partial", "unavailable", "failed"],
    }).$type<ExternalCommentsStatus>().notNull(),
    commentsHash: text("comments_hash"),
    capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    warningsJson: text("warnings_json", { mode: "json" }).$type<ExternalDocumentWarning[]>().notNull().default([]),
  },
  (table) => [
    index("document_import_snapshots_source_idx").on(table.sourceId, table.capturedAt),
    index("document_import_snapshots_run_idx").on(table.importRunId),
    index("document_import_snapshots_content_idx").on(table.contentHash),
  ],
);

/** 快照随附的评论记录（只读，不参与正文版本编号）。 */
export const documentImportComments = sqliteTable(
  "document_import_comments",
  {
    id: text("id").primaryKey(),
    snapshotId: text("snapshot_id")
      .notNull()
      .references(() => documentImportSnapshots.id, { onDelete: "cascade" }),
    remoteCommentId: text("remote_comment_id").notNull(),
    parentRemoteCommentId: text("parent_remote_comment_id"),
    authorJson: text("author_json", { mode: "json" }).$type<{ name: string | null } | null>(),
    body: text("body").notNull(),
    quotedText: text("quoted_text"),
    anchorJson: text("anchor_json", { mode: "json" }).$type<CanonicalComment["anchor"]>(),
    status: text("status", { enum: ["open", "resolved", "unknown"] }).notNull().default("unknown"),
    sourceUrl: text("source_url"),
    locationStatus: text("location_status", {
      enum: ["located", "unlocated", "unsupported"],
    }).$type<CanonicalComment["locationStatus"]>().notNull().default("unlocated"),
    commentCreatedAt: integer("comment_created_at", { mode: "timestamp_ms" }),
    commentUpdatedAt: integer("comment_updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("document_import_comments_snapshot_remote_idx").on(table.snapshotId, table.remoteCommentId),
    index("document_import_comments_snapshot_idx").on(table.snapshotId),
  ],
);

/** 导入与 Room 文档的关联；relation=candidate 表示"再次导入候选"，不覆盖当前版本。 */
export const documentRoomImports = sqliteTable(
  "document_room_imports",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    importRunId: text("import_run_id")
      .notNull()
      .references(() => documentImportRuns.id, { onDelete: "cascade" }),
    snapshotId: text("snapshot_id")
      .notNull()
      .references(() => documentImportSnapshots.id, { onDelete: "cascade" }),
    importedVersion: integer("imported_version"),
    relation: text("relation", { enum: ["primary", "candidate"] }).notNull().default("primary"),
    /** relation=candidate 时物化出的临时候选文档；应用后保留供追溯。 */
    candidateDocumentId: text("candidate_document_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("document_room_imports_room_document_idx").on(table.roomId, table.documentId),
    index("document_room_imports_run_idx").on(table.importRunId),
  ],
);

/** 连接器页批量导入：一次批量一行，逐项结果内联 JSON（≤50 项整行读写）。 */
export const documentImportBatches = sqliteTable(
  "document_import_batches",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    ownerId: text("owner_id").notNull().default("local-user"),
    provider: text("provider", { enum: ["feishu", "notion"] }).$type<ExternalDocumentProvider>().notNull(),
    connectionName: text("connection_name"),
    mode: text("mode", { enum: ["room", "auto"] }).$type<DocumentImportBatchMode>().notNull(),
    targetRoomId: text("target_room_id"),
    status: text("status", {
      enum: ["running", "completed", "failed", "cancelled"],
    }).$type<DocumentImportBatchStatus>().notNull().default("running"),
    total: integer("total").notNull(),
    processed: integer("processed").notNull().default(0),
    succeeded: integer("succeeded").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    itemsJson: text("items_json", { mode: "json" })
      .$type<DocumentImportBatchItemView[]>()
      .notNull()
      .default([]),
    cancelRequested: integer("cancel_requested", { mode: "boolean" }).notNull().default(false),
    /** mode=room 且 true：跳过来源去重，同来源一律新建文档（用户明确选"创建新的"）。 */
    forceNew: integer("force_new", { mode: "boolean" }).notNull().default(false),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("document_import_batches_owner_created_idx").on(table.ownerId, table.createdAt)],
);

/** 连接器页全量列举缓存：每 (provider, connectionName) 一行，面板打开先回显
 * 上次结果再按需刷新，避免每次进入都全量拉取远端。 */
export const documentImportListCache = sqliteTable(
  "document_import_list_cache",
  {
    provider: text("provider", { enum: ["feishu", "notion"] }).$type<ExternalDocumentProvider>().notNull(),
    /** 空 = 默认连接语义；与列表请求的 connectionName 一致。 */
    connectionName: text("connection_name").notNull().default(""),
    itemsJson: text("items_json", { mode: "json" })
      .$type<ExternalDocumentListItem[]>()
      .notNull()
      .default([]),
    truncated: integer("truncated", { mode: "boolean" }).notNull().default(false),
    warningsJson: text("warnings_json", { mode: "json" })
      .$type<ExternalDocumentWarning[]>()
      .notNull()
      .default([]),
    itemCount: integer("item_count").notNull().default(0),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    /** 最近一次写入的同步方式：full=全量替换（清删除），delta=增量合并。 */
    syncMode: text("sync_mode", { enum: ["full", "delta"] }),
    /** 增量水位线（取已见条目最大 updatedAt）：delta 从此时间往前 5 分钟重叠窗拉取。 */
    watermarkAt: integer("watermark_at", { mode: "timestamp_ms" }),
    /** 最近一次全量对账时间：超过 24h 由同步 worker 触发全量，清掉远端已删文档。 */
    lastFullAt: integer("last_full_at", { mode: "timestamp_ms" }),
  },
  (table) => [primaryKey({ columns: [table.provider, table.connectionName] })],
);

// ═══════════════════ 文档本地评论（与外部导入评论共用面板） ═══════════════════

/** 文档本地评论：正文内用户手动添加，支持回复与解决；与导入的飞书评论相互独立。 */
export const documentComments = sqliteTable(
  "document_comments",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    blockId: text("block_id"),
    quotedText: text("quoted_text"),
    body: text("body").notNull(),
    authorName: text("author_name").notNull().default("我"),
    resolved: integer("resolved", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("document_comments_document_idx").on(table.documentId, table.createdAt),
    index("document_comments_parent_idx").on(table.parentId),
  ],
);

// ═══════════════════ Agent 文档导出（一次性发布，无远端 binding） ═══════════════════

/** 一次性导出任务：记录由哪个 Room 文档版本、何时、以何种 CLI/skill 写到哪里。 */
export const agentDocumentExports = sqliteTable(
  "agent_document_exports",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    ownerId: text("owner_id").notNull().default("local-user"),
    roomId: text("room_id").notNull(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    provider: text("provider", { enum: ["feishu", "notion"] }).$type<ExternalDocumentProvider>().notNull(),
    mode: text("mode", { enum: ["create", "update", "export_file"] }).$type<AgentDocumentExportMode>().notNull(),
    targetJson: text("target_json", { mode: "json" }).$type<AgentDocumentExportTarget | null>(),
    rendererVersion: text("renderer_version"),
    payloadHash: text("payload_hash"),
    payloadMarkdownRef: text("payload_markdown_ref"),
    cliSkillRef: text("cli_skill_ref"),
    status: text("status", {
      enum: [
        "preparing",
        "environment_not_ready",
        "awaiting_auth",
        "awaiting_confirmation",
        "running",
        "succeeded",
        "failed",
        "needs_review",
        "cancelled",
      ],
    }).$type<AgentDocumentExportStatus>().notNull().default("preparing"),
    challengeJson: text("challenge_json", { mode: "json" }).$type<AgentAuthChallengeView | null>(),
    confirmationJson: text("confirmation_json", { mode: "json" }).$type<Record<string, unknown> | null>(),
    remoteResultJson: text("remote_result_json", { mode: "json" }).$type<Record<string, unknown> | null>(),
    warningsJson: text("warnings_json", { mode: "json" }).$type<ExternalDocumentWarning[]>().notNull().default([]),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("agent_document_exports_owner_created_idx").on(table.ownerId, table.createdAt),
    index("agent_document_exports_document_idx").on(table.documentId),
  ],
);

// ═══════════════════ Knowledge 路由层（docs/entity-room-plan.md） ═══════════════════
// Room 注册表：Room 长期只存在于渲染器 localStorage，gateway 侧此前无实体表。
// 渲染器 Room 打开/创建/改名时上报 upsert（origin=user），删除时写 deletedAt；
// 实体晋升产出的 Room 写 origin=auto，渲染器经 REST 拉取显示。
// 新表对 rooms 一律松引用（存量 roomId 无注册行不阻塞），完整性由 service 层校验。
export const rooms = sqliteTable("rooms", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  /** 对齐渲染器 ContextRoomKind 七值枚举（人物/项目/机构/主题/长期目标/议题/事件）。 */
  kind: text("kind").notNull().default("议题"),
  /** user = 渲染器上报；auto = 实体证据累积晋升时自动创建。上报命中 auto 行 = 认领，翻转为 user。 */
  origin: text("origin", { enum: ["user", "auto"] }).notNull().default("user"),
  /** Room 简介（晋升时"转正登记"综合产出；user Room 由用户维护）。 */
  summary: text("summary"),
  /** 曾用名/同义词（重名去重比对用）；rename/认领时把旧 title 追加。 */
  aliases: text("aliases", { mode: "json" }).$type<string[]>(),
  /** Room 的户口实体（ED4：现有 Room 一律种子化为已晋升实体；渲染器上报时同步维护）。 */
  entityId: text("entity_id"),
  lifecycle: text("lifecycle", { enum: ["active", "merging", "merged"] }).notNull().default("active"),
  mergedIntoRoomId: text("merged_into_room_id"),
  mergedAt: integer("merged_at", { mode: "timestamp_ms" }),
  /** 软删除（null = 存活）：候选池/auto 同步/wiki 挂载全部过滤。 */
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Durable Room-pair duplicate assessment. Formal Rooms are never auto-merged. */
export const roomDuplicateCandidates = sqliteTable(
  "room_duplicate_candidates",
  {
    id: text("id").primaryKey(),
    roomAId: text("room_a_id").notNull(),
    roomBId: text("room_b_id").notNull(),
    nameScore: real("name_score").notNull().default(0),
    centroidScore: real("centroid_score").notNull().default(0),
    contentOverlap: real("content_overlap").notNull().default(0),
    entityOverlap: real("entity_overlap").notNull().default(0),
    duplicateScore: real("duplicate_score").notNull().default(0),
    confidence: text("confidence", { enum: ["high", "medium", "related", "distinct", "pending"] }).notNull(),
    llmVerdict: text("llm_verdict", { enum: ["same", "different", "unavailable"] }),
    reasons: text("reasons", { mode: "json" }).$type<string[]>().notNull(),
    status: text("status", { enum: ["open", "related", "distinct", "merged"] }).notNull().default("open"),
    // 用户终审台账（M2-C 判定消费）：最近一次 related/distinct 判定的时间与
    // 结论，供证据修订后的降级重现与 LLM 同一性判定注入历史使用。
    decidedStatus: text("decided_status", { enum: ["related", "distinct"] }),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    evidenceRevision: text("evidence_revision").notNull(),
    scoringVersion: integer("scoring_version").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_duplicate_candidates_pair_idx").on(table.roomAId, table.roomBId),
    index("room_duplicate_candidates_status_idx").on(table.status, table.confidence),
    index("room_duplicate_candidates_room_a_idx").on(table.roomAId),
    index("room_duplicate_candidates_room_b_idx").on(table.roomBId),
  ],
);

/** User-confirmed, irreversible Room merge orchestration state. */
export const roomMergeOperations = sqliteTable(
  "room_merge_operations",
  {
    id: text("id").primaryKey(),
    sourceRoomId: text("source_room_id").notNull(),
    targetRoomId: text("target_room_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    previewHash: text("preview_hash").notNull(),
    status: text("status", { enum: ["queued", "running", "completed", "failed", "cancelled"] }).notNull().default("queued"),
    stage: text("stage").notNull().default("queued"),
    progress: integer("progress").notNull().default(0),
    commitReached: integer("commit_reached", { mode: "boolean" }).notNull().default(false),
    impact: text("impact", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    error: text("error"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_merge_operations_idempotency_idx").on(table.idempotencyKey),
    index("room_merge_operations_rooms_idx").on(table.sourceRoomId, table.targetRoomId),
    index("room_merge_operations_status_idx").on(table.status, table.updatedAt),
  ],
);

/** Execution journal used for crash recovery before the irreversible commit point. */
export const roomMergeItems = sqliteTable(
  "room_merge_items",
  {
    id: text("id").primaryKey(),
    operationId: text("operation_id").notNull().references(() => roomMergeOperations.id, { onDelete: "cascade" }),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    beforeRoomId: text("before_room_id"),
    afterRoomId: text("after_room_id"),
    beforeValue: text("before_value", { mode: "json" }).$type<Record<string, unknown>>(),
    fingerprint: text("fingerprint"),
    status: text("status", { enum: ["pending", "moved", "folded", "skipped"] }).notNull().default("pending"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_merge_items_operation_resource_idx").on(table.operationId, table.resourceType, table.resourceId),
    index("room_merge_items_operation_idx").on(table.operationId, table.status),
  ],
);

/** Gateway-owned provenance for memories that can be attributed to one Room. */
export const roomMemoryAttributions = sqliteTable(
  "room_memory_attributions",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    memoryId: text("memory_id").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceId: text("source_id"),
    confidence: text("confidence", { enum: ["explicit", "derived"] }).notNull().default("explicit"),
    /** 绑定时的记忆内容快照（Room 记忆注入/工具过滤的数据源；绑定未带快照为 null）。 */
    content: text("content"),
    memoryType: text("memory_type"),
    memoryUpdatedAt: text("memory_updated_at"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_memory_attributions_memory_idx").on(table.memoryId),
    index("room_memory_attributions_room_idx").on(table.roomId),
  ],
);

/**
 * 记忆自动绑定的永久压制表：用户清除过归属行的记忆不再被 worker 自动绑回
 * （手动重绑不受影响）。行由 assignAtomicRoom 清除分支写入，deleteAtomic 随记忆清理。
 */
export const roomMemorySuppressions = sqliteTable("room_memory_suppressions", {
  memoryId: text("memory_id").primaryKey(),
  /** 被清除的归属行当时的 roomId（审计用；Room 可能已删/合并，松引用不建 FK）。 */
  roomId: text("room_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

/**
 * 实体注册表（entity-room-plan §3.1）：弱 Room 的本体，也是 Room 的"户口"。
 * weak = 候选（无 wiki 无 ingest，证据累积中）；ready = 推荐（达阈值，等用户
 * 确认创建）；room = 已晋升（roomId 回填）；promoting = 晋升 job 的原子抢占态
 * （崩溃后由启动清扫回 weak）；archived = 老化归档/被合并（不参与解析，新链
 * 接可复活回 weak）。status 列无 CHECK 约束（TEXT 枚举仅类型层），加态免迁移。
 */
export const entities = sqliteTable(
  "entities",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** 曾用名/同义词：解析命中不同叫法时累积；合并时并集。 */
    aliases: text("aliases", { mode: "json" }).$type<string[]>(),
    /** 人物/项目/机构/主题/长期目标/议题/事件（FA 行业版新增"机构"）。 */
    kind: text("kind", {
      enum: ["人物", "项目", "机构", "主题", "长期目标", "议题", "事件"],
    }).notNull().default("主题"),
    /** 晋升时"转正登记"一次性综合产出（弱期为 NULL——依据句日志即事实源，ED7）。 */
    summary: text("summary"),
    status: text("status", {
      enum: ["weak", "ready", "promoting", "room", "archived", "suppressed"],
    }).notNull().default("weak"),
    /** 晋升后回填 rooms.id。 */
    roomId: text("room_id"),
    /** V2 有效证据分：按 evidence_group_key 分组取最大贡献后求和。 */
    evidenceScore: real("evidence_score").notNull().default(0),
    /** 原始关联资料数（按 sourceKind + sourceId 去重）。 */
    sourceCount: integer("source_count").notNull().default(0),
    /** V2 聚合计数：有效/可信/强证据组。 */
    eligibleSourceCount: integer("eligible_source_count").notNull().default(0),
    trustedSourceCount: integer("trusted_source_count").notNull().default(0),
    strongSourceCount: integer("strong_source_count").notNull().default(0),
    /** 达标路径：standard（三份合格证据）或 strong（两份独立强证据）。 */
    readinessPath: text("readiness_path", { enum: ["standard", "strong"] }),
    scoringVersion: integer("scoring_version").notNull().default(2),
    /** 质心：弱实体从第一份资料就开始累积（ED：冷启动问题随模型消失）。 */
    centroid: text("centroid"),
    centroidDocs: integer("centroid_docs").notNull().default(0),
    centroidModel: text("centroid_model"),
    /** 审计：被合并进本实体的实体 id（自动/手动合并都记）。 */
    mergedFrom: text("merged_from", { mode: "json" }).$type<string[]>(),
    /** 最近一次链接时间（老化归档依据，E3）。 */
    lastLinkedAt: integer("last_linked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("entities_status_idx").on(table.status),
    index("entities_name_idx").on(table.name),
  ],
);

/**
 * 资料 → 实体链接：归属的单一事实源（原 route_decisions 的归属语义迁到这里）。
 * 一份资料对同一实体只一行（新版本覆盖更新 role/salience/version）。
 */
export const entityDocLinks = sqliteTable(
  "entity_doc_links",
  {
    id: text("id").primaryKey(),
    entityId: text("entity_id").notNull(),
    sourceKind: text("source_kind", {
      enum: ["everroom-doc", "reality-event", "visual-event", "screen-interval", "mail", "file", "cloud-doc", "calendar-event", "todo", "connector-record"],
    }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    /** primary = 资料核心主题（网关侧从 salience 推导）；mention = 顺带提及；manual = 用户挂载。 */
    role: text("role", { enum: ["primary", "mention", "manual"] }).notNull(),
    /** 抽取时的分量快照（0~1）。 */
    salience: real("salience").notNull().default(0),
    /** V2 推荐评分快照；规则升级时可从来源元数据重新计算。 */
    evidenceGroupKey: text("evidence_group_key").notNull().default(""),
    roleWeight: real("role_weight").notNull().default(0),
    sourceWeight: real("source_weight").notNull().default(0),
    qualityFactor: real("quality_factor").notNull().default(0),
    relevanceFactor: real("relevance_factor").notNull().default(0),
    effectiveWeight: real("effective_weight").notNull().default(0),
    qualityLevel: text("quality_level", {
      enum: ["excluded", "uncertain", "low", "normal", "high"],
    }).notNull().default("excluded"),
    trusted: integer("trusted", { mode: "boolean" }).notNull().default(false),
    strong: integer("strong", { mode: "boolean" }).notNull().default(false),
    scoreReasons: text("score_reasons", { mode: "json" }).$type<string[]>(),
    scoringVersion: integer("scoring_version").notNull().default(2),
    /** 抽取依据句（原文短句）——实体详情"为什么存在"的可解释性来源。 */
    evidence: text("evidence"),
    decidedBy: text("decided_by", { enum: ["resolution", "user"] }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("entity_doc_links_entity_source_idx").on(
      table.entityId,
      table.sourceKind,
      table.sourceId,
    ),
    index("entity_doc_links_source_idx").on(table.sourceKind, table.sourceId),
  ],
);

/**
 * Room relation source projection. This is deliberately separate from
 * entity_doc_links: relation indexing must not change routing or recommendation
 * scores. One source can belong to multiple Rooms, while a mail thread remains
 * one evidence group.
 */
export const roomSourceMemberships = sqliteTable(
  "room_source_memberships",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    sourceKind: text("source_kind", {
      enum: ["everroom-doc", "reality-event", "visual-event", "screen-interval", "mail", "file", "cloud-doc", "calendar-event", "todo", "connector-record"],
    }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    sourceTitle: text("source_title"),
    /** 任务夹归属：Office 产物（file）等挂 Room 的条目归入任务夹展示。 */
    folderId: text("folder_id"),
    evidenceGroupKey: text("evidence_group_key").notNull(),
    role: text("role", { enum: ["entry", "primary", "mention", "manual", "rule"] }).notNull(),
    effectiveWeight: real("effective_weight").notNull().default(0),
    qualityLevel: text("quality_level", {
      enum: ["excluded", "uncertain", "low", "normal", "high"],
    }).notNull().default("excluded"),
    trusted: integer("trusted", { mode: "boolean" }).notNull().default(false),
    scoreReasons: text("score_reasons", { mode: "json" }).$type<string[]>(),
    scoringVersion: integer("scoring_version").notNull().default(1),
    /** Entity extraction completed for this source version, including an empty result. */
    entityIndexed: integer("entity_indexed", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_source_memberships_room_source_idx").on(table.roomId, table.sourceKind, table.sourceId),
    index("room_source_memberships_source_idx").on(table.sourceKind, table.sourceId),
    index("room_source_memberships_group_idx").on(table.evidenceGroupKey),
    index("room_source_memberships_room_idx").on(table.roomId),
  ],
);

/** Normalized entities mentioned by a Room's source material. */
export const roomEntityMentions = sqliteTable(
  "room_entity_mentions",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    entityId: text("entity_id").notNull(),
    sourceKind: text("source_kind", {
      enum: ["everroom-doc", "reality-event", "visual-event", "screen-interval", "mail", "file", "cloud-doc", "calendar-event", "todo", "connector-record"],
    }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    evidenceGroupKey: text("evidence_group_key").notNull(),
    salience: real("salience").notNull().default(0),
    relevanceFactor: real("relevance_factor").notNull().default(0),
    qualityLevel: text("quality_level", {
      enum: ["excluded", "uncertain", "low", "normal", "high"],
    }).notNull().default("excluded"),
    trusted: integer("trusted", { mode: "boolean" }).notNull().default(false),
    evidence: text("evidence"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_entity_mentions_room_entity_source_idx").on(
      table.roomId,
      table.entityId,
      table.sourceKind,
      table.sourceId,
    ),
    index("room_entity_mentions_entity_idx").on(table.entityId),
    index("room_entity_mentions_room_idx").on(table.roomId),
    index("room_entity_mentions_source_idx").on(table.sourceKind, table.sourceId),
  ],
);

/**
 * 事实记忆投影（PRD 6.6.1：描述实体属性或实体间关系的明确陈述）。
 * 与 room_entity_mentions 同语义：来源级投影，replaceSource 按来源整体替换；
 * 同一事实跨来源 = 多行，读取侧按 factId（sha256(content) 指纹）聚合去重。
 * FA 行业版（fa-industry-iteration）扩展：grade 五档可信度分级 + 数字元数据。
 */
export const roomEntityFacts = sqliteTable(
  "room_entity_facts",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    /** 全局内容指纹：sha256(content) 前 20 位，跨来源去重键。 */
    factId: text("fact_id").notNull(),
    content: text("content").notNull(),
    /** 属性 = 单一实体的性质/状态/归属；关系 = 实体间关系。 */
    type: text("type", { enum: ["属性", "关系"] }).notNull().default("属性"),
    /**
     * FA 可信度分级（fa-industry-iteration 工作项二；抽取时由提示词标注，
     * verified 由人工确认动作升级）：fact 有来源可核验的事实；analysis 基于事实
     * 的分析推断；forecast 管理层预测或前瞻假设；opinion 主观判断/观点；
     * unknown 目前未知（禁止 AI 补写）。缺省 opinion——未标注分级的旧数据与
     * 模糊陈述不冒充事实。
     */
    grade: text("grade", { enum: ["fact", "analysis", "forecast", "opinion", "unknown"] })
      .notNull()
      .default("opinion"),
    /**
     * 数字元数据（关键数字必挂，材料引用与口径冲突检测的依据）：
     * value 数值、unit 单位、period 口径期间（如 2025H1）、currency 币种、
     * audited 是否经审计、verifiedBy 确认人。content 含关键数字时尽量填写。
     */
    numeric: text("numeric", { mode: "json" }).$type<{
      value?: number;
      unit?: string;
      period?: string;
      currency?: string;
      audited?: boolean;
      verifiedBy?: string;
    } | null>(),
    /** 涉及实体（抽取名称经 resolveMentionEntity 解析后的 id；解析不到的不进表）。 */
    entityIds: text("entity_ids", { mode: "json" }).$type<string[]>(),
    sourceKind: text("source_kind", {
      enum: ["everroom-doc", "reality-event", "visual-event", "screen-interval", "mail", "file", "cloud-doc", "calendar-event", "todo", "connector-record"],
    }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    evidenceGroupKey: text("evidence_group_key").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_entity_facts_room_source_fact_idx").on(
      table.roomId,
      table.sourceKind,
      table.sourceId,
      table.factId,
    ),
    index("room_entity_facts_room_idx").on(table.roomId),
    index("room_entity_facts_source_idx").on(table.sourceKind, table.sourceId),
    index("room_entity_facts_fact_idx").on(table.factId),
    index("room_entity_facts_room_grade_idx").on(table.roomId, table.grade),
  ],
);

/** Materialized, explainable Room-to-Room relations plus user overrides. */
export const roomRelations = sqliteTable(
  "room_relations",
  {
    id: text("id").primaryKey(),
    roomAId: text("room_a_id").notNull(),
    roomBId: text("room_b_id").notNull(),
    autoScore: real("auto_score").notNull().default(0),
    autoType: text("auto_type", { enum: ["shared_evidence", "shared_entity", "mixed"] }),
    strength: text("strength", { enum: ["weak", "medium", "strong"] }),
    sharedSourceCount: integer("shared_source_count").notNull().default(0),
    sharedEntityCount: integer("shared_entity_count").notNull().default(0),
    directMentionCount: integer("direct_mention_count").notNull().default(0),
    topReasons: text("top_reasons", { mode: "json" }).$type<Array<Record<string, unknown>>>(),
    scoringVersion: integer("scoring_version").notNull().default(1),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    manualType: text("manual_type", {
      enum: ["related", "depends_on", "part_of", "supports", "blocks", "owns",
        // FA 行业版语义关系（fa-industry-iteration 工作项一）
        "employed_by", // 任职：人物 → 机构（带时间区间，manualNote 记角色）
        "invested_in", // 投资：机构/基金 → 项目
        "founder_of", // 创始人：人物 → 项目
        "introduced_by", // 介绍路径：项目/人物 → 人物（manualNote 记介绍人）
        "fa_engaged", // FA 聘用：FA 机构 → 项目（签了财务顾问协议）
        "custom"],
    }),
    manualFromRoomId: text("manual_from_room_id"),
    manualToRoomId: text("manual_to_room_id"),
    manualLabel: text("manual_label"),
    manualNote: text("manual_note"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("room_relations_pair_idx").on(table.roomAId, table.roomBId),
    index("room_relations_room_a_idx").on(table.roomAId),
    index("room_relations_room_b_idx").on(table.roomBId),
    index("room_relations_updated_idx").on(table.updatedAt),
  ],
);

/** Room ↔ wiki 映射；懒创建（第一份文档路由到该 Room 时才 ensure，见 plan D1）。 */
export const roomWikis = sqliteTable("room_wikis", {
  roomId: text("room_id").primaryKey(),
  /** KS（MemoryKnowledge）侧的 wiki_id。 */
  knowledgeId: text("knowledge_id").notNull(),
  status: text("status", { enum: ["active", "archived"] }).notNull().default("active"),
  /** ④ 向量层用：质心（float32 数组 base64，null = 未初始化）。 */
  centroid: text("centroid"),
  centroidDocs: integer("centroid_docs").notNull().default(0),
  /** 生成质心所用 embedding 模型标识：换模型后旧质心不可比，检测到不一致时整体重算。 */
  centroidModel: text("centroid_model"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * FA 机构档案三表（fa-industry-iteration 工作项一：机构成为一等实体）。
 * 设计原则：结构化字段直接读库参与筛选与计算，不经模型生成；每条记录带
 * 来源与确认状态，确认制对齐事实分级（confirmed 由人工确认后置位）。
 */

/** 机构旗下的基金记录（挂在机构 Room 下；币种/期数/投资期/投资约束）。 */
export const faFunds = sqliteTable(
  "fa_funds",
  {
    id: text("id").primaryKey(),
    /** 机构 Room id（kind=机构）。 */
    institutionRoomId: text("institution_room_id").notNull(),
    name: text("name").notNull(),
    /** 期数（如 "三期"）。 */
    sequence: text("sequence"),
    /** 币种（CNY/USD/EUR…）。 */
    currency: text("currency"),
    /** 设立年份。 */
    vintageYear: integer("vintage_year"),
    /** 目标/已知规模（数值 + 单位分开存，避免字符串解析）。 */
    targetSize: real("target_size"),
    sizeUnit: text("size_unit"),
    /** 投资期截止年（过投资期不可领投新项目）。 */
    investmentPeriodEnd: integer("investment_period_end"),
    /** 投资约束（JSON string[]：地域/行业/LP 要求等文字条款）。 */
    constraints: text("constraints", { mode: "json" }).$type<string[]>(),
    /** active = 当前在投；inactive = 已过投资期/关账。 */
    status: text("status", { enum: ["active", "inactive", "unknown"] }).notNull().default("unknown"),
    /** 来源与确认（导入待核对 → 人工确认）。 */
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    confirmedBy: text("confirmed_by"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    note: text("note"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_funds_institution_idx").on(table.institutionRoomId),
    uniqueIndex("fa_funds_institution_name_idx").on(table.institutionRoomId, table.name),
  ],
);

/**
 * 投资记录（机构/基金 → 被投公司）：轮次、日期、领投/跟投、票面区间。
 * 一行一条投资事件；未公开票面存 null（未知不冒充数据，对齐蓝图 §12.4）。
 */
export const faInvestments = sqliteTable(
  "fa_investments",
  {
    id: text("id").primaryKey(),
    /** 投资方：机构 Room 或基金 id（fundId 优先）。 */
    institutionRoomId: text("institution_room_id").notNull(),
    fundId: text("fund_id"),
    /** 被投公司名（未建 Room 的历史案例直接挂名；建 Room 后回填 projectRoomId）。 */
    portfolioCompany: text("portfolio_company").notNull(),
    projectRoomId: text("project_room_id"),
    /** 轮次（种子/天使/Pre-A/A/B/C/D/Pre-IPO/并购/战略）。 */
    round: text("round"),
    /** 投资日期（YYYY-MM-DD 或 YYYY-MM，精度随来源）。 */
    investedOn: text("invested_on"),
    /** lead = 领投；follow = 跟投；unknown = 未确认。 */
    role: text("role", { enum: ["lead", "follow", "unknown"] }).notNull().default("unknown"),
    /** 已知票面（数值，币种单列；未公开 = null）。 */
    ticketSize: real("ticket_size"),
    ticketCurrency: text("ticket_currency"),
    /** 与当前项目的协同或竞争标记（matching 硬筛的组合冲突输入）。 */
    relationToPortfolio: text("relation_to_portfolio", { enum: ["synergy", "conflict", "neutral", "unknown"] })
      .notNull()
      .default("unknown"),
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    sourceUrl: text("source_url"),
    confirmedBy: text("confirmed_by"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    note: text("note"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_investments_institution_idx").on(table.institutionRoomId),
    index("fa_investments_project_idx").on(table.projectRoomId),
    index("fa_investments_company_idx").on(table.portfolioCompany),
    /** 同机构同公司同轮次同日期视为同一事件（导入去重键）。 */
    uniqueIndex("fa_investments_dedup_idx").on(
      table.institutionRoomId,
      table.portfolioCompany,
      table.round,
      table.investedOn,
    ),
  ],
);

/**
 * 任职关系（人物 → 机构，带时间区间与角色）：
 * "个人观点不自动变成机构策略"的结构保障——观点挂人物，任职只是归属事实。
 */
export const faPositions = sqliteTable(
  "fa_positions",
  {
    id: text("id").primaryKey(),
    /** 人物 Room id（kind=人物）。 */
    personRoomId: text("person_room_id").notNull(),
    /** 机构 Room id（kind=机构）。 */
    institutionRoomId: text("institution_room_id").notNull(),
    /** 职位（合伙人/MD/VP/投资总监…）。 */
    title: text("title"),
    /** 任职起年（null = 未知起始）。 */
    fromYear: integer("from_year"),
    /** 任职止年（null = 在任）。 */
    toYear: integer("to_year"),
    /** 是否进投委会（决策链输入）。 */
    icMember: integer("ic_member", { mode: "boolean" }),
    /** 能否领投（决策链/匹配输入）。 */
    canLead: integer("can_lead", { mode: "boolean" }),
    /** 覆盖赛道（JSON string[]）。 */
    sectors: text("sectors", { mode: "json" }).$type<string[]>(),
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    confirmedBy: text("confirmed_by"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    note: text("note"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_positions_person_idx").on(table.personRoomId),
    index("fa_positions_institution_idx").on(table.institutionRoomId),
    uniqueIndex("fa_positions_pair_title_idx").on(
      table.personRoomId,
      table.institutionRoomId,
      table.title,
    ),
  ],
);

/**
 * FA 实体级语义关系（fa-industry-iteration 工作项一：语义关系自动抽取）。
 * 与 room_relations（房级共现统计）互补：本表是实体间的业务三元组，
 * 由 entity-extraction 抽出、经实体解析落到已注册实体上，确认制入档。
 * subject/object 两端实体晋升为 Room 后，可投影为房图谱的类型化边。
 */
export const faRelations = sqliteTable(
  "fa_relations",
  {
    id: text("id").primaryKey(),
    /** 关系类型（与 room_relations.manualType 的 FA 子集对齐，另加 partner_of）。 */
    type: text("type", {
      enum: ["founder_of", "employed_by", "invested_in", "introduced_by", "partner_of"],
    }).notNull(),
    /** subject 实体 id（entities 表引用；晋升后回填 roomId）。 */
    subjectEntityId: text("subject_entity_id").notNull(),
    /** object 实体 id。 */
    objectEntityId: text("object_entity_id").notNull(),
    /** subject 晋升后的 Room id（可空：实体未晋升）。 */
    subjectRoomId: text("subject_room_id"),
    /** object 晋升后的 Room id。 */
    objectRoomId: text("object_room_id"),
    /** 职位/头衔（employed_by/founder_of）。 */
    title: text("title"),
    /** 起始年。 */
    fromYear: integer("from_year"),
    /** 止年（null = 在任/至今）。 */
    toYear: integer("to_year"),
    /** 投资轮次（invested_in）。 */
    round: text("round"),
    /** 领投/跟投（invested_in）。 */
    role: text("role", { enum: ["lead", "co_follow"] }),
    /** 首见来源（抽取时的资料引用）。 */
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    /** 原句支撑（可解释性）。 */
    evidence: text("evidence"),
    /** 待确认队列：pending → confirmed / dismissed；确认制对齐 FA 三表。 */
    status: text("status", { enum: ["pending", "confirmed", "dismissed"] })
      .notNull()
      .default("pending"),
    confirmedBy: text("confirmed_by"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    /** 确认后投影的房关系 id（回填，避免重复投影）。 */
    roomRelationId: text("room_relation_id"),
    note: text("note"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_relations_subject_idx").on(table.subjectEntityId),
    index("fa_relations_object_idx").on(table.objectEntityId),
    index("fa_relations_status_idx").on(table.status),
    index("fa_relations_subject_room_idx").on(table.subjectRoomId),
    index("fa_relations_object_room_idx").on(table.objectRoomId),
    // 同 type+subject+object 去重（首轮插入确定；重复候选靠指纹跳过）
    uniqueIndex("fa_relations_triple_idx").on(
      table.type,
      table.subjectEntityId,
      table.objectEntityId,
    ),
  ],
);

/**
 * FA 会后反馈（fa-industry-iteration 工作项三）：一场会议的结构化整理与
 * 三路待确认变更（项目/人物/机构）。确认制核心：AI 只产建议，未确认的
 * 变更不回写档案；反馈结论用统一分类，拒绝必须带标准原因与可重启条件。
 */
export const faMeetingFeedbacks = sqliteTable(
  "fa_meeting_feedbacks",
  {
    id: text("id").primaryKey(),
    /** 反馈挂在哪个 Room（通常是项目 Room；会议可关联多 Room，主 Room 承载）。 */
    roomId: text("room_id").notNull(),
    /** 会议来源（asr 会话/上传纪要/手工登记）。 */
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    /** 参会机构 Room（可空：非投资人会议也有反馈）。 */
    institutionRoomId: text("institution_room_id"),
    /** 主要参会人 Room（可多个时取最主要）。 */
    personRoomId: text("person_room_id"),
    meetingAt: text("meeting_at"),
    /** 反馈结论四分类（蓝图 §15.3）。 */
    disposition: text("disposition", {
      enum: ["strong_interest", "interest", "watch", "pass", "unknown"],
    }).notNull().default("unknown"),
    /** 拒绝/暂缓的标准原因（多选，JSON string[]；pass/watch 必填至少一条）。 */
    passReasons: text("pass_reasons", { mode: "json" }).$type<string[]>(),
    /** 重新联系条件（"客户续费数据出来再聊"这类可重启约定）。 */
    reopenConditions: text("reopen_conditions"),
    /** 项目侧：进展、暂缓原因、补充材料要求与期限。 */
    projectUpdates: text("project_updates"),
    /** 人物侧：参会人关注点与沟通偏好（待确认后回写人物档案）。 */
    personSignals: text("person_signals"),
    /** 机构侧：策略信号与决策进展（待确认后回写机构档案）。 */
    institutionSignals: text("institution_signals"),
    /** 会议原文要点（问题、承诺、下一步；供回查）。 */
    meetingNotes: text("meeting_notes"),
    /** 状态：draft 整理完成待确认 → confirmed 已确认（变更已回写）→ dismissed。 */
    status: text("status", { enum: ["draft", "confirmed", "dismissed"] }).notNull().default("draft"),
    confirmedBy: text("confirmed_by"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    /** 确认动作的回写结果（JSON：facts 写入数/任务 id 等），供审计。 */
    applyResult: text("apply_result", { mode: "json" }).$type<Record<string, unknown> | null>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_meeting_feedbacks_room_idx").on(table.roomId, table.status, table.deletedAt),
    index("fa_meeting_feedbacks_institution_idx").on(table.institutionRoomId),
    index("fa_meeting_feedbacks_source_idx").on(table.sourceKind, table.sourceId),
  ],
);

/**
 * FA 交易（fa-workbench）：一个项目的一次融资（股权融资 / 老股转让 / 并购），
 * 承载融资条款、当前环节（1–15）与计划。一个项目同时只有一笔进行中的交易，
 * 由部分唯一索引保证；stepHistory 记录每次环节变化，供项目时间线展示。
 */

/** 数据迁移的流水：哪一次从哪个备份导了什么。设置页里用来显示上次导的是哪一份。 */
export const faSourceImports = sqliteTable("fa_source_imports", {
  id: text("id").primaryKey(),
  fileName: text("file_name").notNull(),
  fileSize: integer("file_size").notNull(),
  /** 这次导了哪几张表，用 JSON 存。 */
  tables: text("tables", { mode: "json" }).$type<string[]>().notNull(),
  /** 各表导了几行。 */
  result: text("result", { mode: "json" }).$type<Record<string, number>>().notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const faDeals = sqliteTable(
  "fa_deals",
  {
    id: text("id").primaryKey(),
    projectRoomId: text("project_room_id").notNull(),
    dealType: text("deal_type", { enum: ["equity", "secondary", "ma"] }).notNull().default("equity"),
    round: text("round"),
    askAmount: real("ask_amount"),
    askCurrency: text("ask_currency"),
    valuation: real("valuation"),
    valuationCurrency: text("valuation_currency"),
    targetCloseAt: integer("target_close_at", { mode: "timestamp_ms" }),
    currentStep: integer("current_step").notNull().default(1),
    stepEnteredAt: integer("step_entered_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    stepHistory: text("step_history", { mode: "json" }).$type<Array<{ step: number; enteredAt: number }>>().notNull(),
    plan: text("plan"),
    status: text("status", { enum: ["active", "closed", "archived"] }).notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_deals_project_idx").on(table.projectRoomId, table.status),
    index("fa_deals_status_idx").on(table.status, table.currentStep),
    uniqueIndex("fa_deals_active_project_idx")
      .on(table.projectRoomId)
      .where(sql`${table.status} = 'active'`),
  ],
);

/**
 * FA 接触记录：一个项目里与一个投资人的往来快照——谈到哪一步、态度、下一步、
 * 还欠对方什么。一个项目对一家机构只有一条记录。"出局"用 status 标记。
 */
export const faEngagements = sqliteTable(
  "fa_engagements",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id"),
    projectRoomId: text("project_room_id").notNull(),
    institutionRoomId: text("institution_room_id").notNull(),
    personRoomId: text("person_room_id"),
    step: text("step"),
    disposition: text("disposition", {
      enum: ["strong_interest", "interest", "watch", "pass", "pending", "unknown", "none"],
    }).notNull().default("none"),
    reasons: text("reasons", { mode: "json" }).$type<string[]>(),
    lastContactAt: integer("last_contact_at", { mode: "timestamp_ms" }),
    nextAction: text("next_action"),
    nextDueAt: integer("next_due_at", { mode: "timestamp_ms" }),
    owed: text("owed"),
    reopenCondition: text("reopen_condition"),
    note: text("note"),
    status: text("status", { enum: ["active", "out"] }).notNull().default("active"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_engagements_project_idx").on(table.projectRoomId, table.status),
    index("fa_engagements_institution_idx").on(table.institutionRoomId, table.status),
    uniqueIndex("fa_engagements_project_institution_idx").on(table.projectRoomId, table.institutionRoomId),
  ],
);

/**
 * FA 待确认队列：分级确认制的落点。tier = single / batch 停在 pending 等人确认；
 * tier = auto 直接生效（applied），可在"已自动入库"里撤销。payload 存类别专属的
 * 待确认内容，writes 存确认时实际写入了什么。
 */
export const faInboxItems = sqliteTable(
  "fa_inbox_items",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["feedback", "signal", "minutes", "task", "fact"] }).notNull(),
    tier: text("tier", { enum: ["single", "batch", "auto"] }).notNull(),
    status: text("status", { enum: ["pending", "confirmed", "rejected", "applied", "undone"] })
      .notNull()
      .default("pending"),
    title: text("title").notNull(),
    meta: text("meta"),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    projectRoomId: text("project_room_id").notNull(),
    dealId: text("deal_id"),
    institutionRoomId: text("institution_room_id"),
    personRoomId: text("person_room_id"),
    sourceRef: text("source_ref"),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown> | null>(),
    writes: text("writes", { mode: "json" }).$type<Record<string, unknown> | null>(),
    resolvedBy: text("resolved_by"),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("fa_inbox_items_status_idx").on(table.status, table.tier, table.occurredAt),
    index("fa_inbox_items_project_idx").on(table.projectRoomId, table.status),
    index("fa_inbox_items_institution_idx").on(table.institutionRoomId),
  ],
);

/* ── FA 内容区：确认事实的表 ──
   照 SaaS 的 fa 模式逐列镜像：列名、含义、可空、默认值都跟着它，同步时一行对一行，不用翻译。
   来源是 SaaS 仓库 apps/api/src/fa/fa-columns.ts 和 apps/api/src/database/migration.ts。
   和 SaaS 不同的四处，记在 docs/design/fa-project-content-area-plan.zh-CN.md 的对照表里：
   1. 项目表叫 fa_projects，因为 fa_deals 这个名字被旧模型占着；接口上的资源名仍是 deals。
   2. 多一列 room_id：我们的项目、机构、人物都是房间。
   3. 多一列 updated_by：SaaS 只有一部分表有，这里每张都有。
   4. 状态的默认值是 Leads，不是线上版旧的“拟接触”。
   时间戳存毫秒，日期存 YYYY-MM-DD，数组和小对象存 JSON 文本。 */
const faAt = (name: string) => integer(name, { mode: "timestamp_ms" });
const faDay = (name: string) => text(name);
/** 字符串数组，存 JSON 文本；本地一律非空，默认空数组。 */
const faStrings = (name: string) => text(name, { mode: "json" }).$type<string[]>().notNull().default([]);
const faObject = <T>(name: string) => text(name, { mode: "json" }).$type<T>();

/** 项目（SaaS 的 deals）。一个项目一行，room_id 连到项目的房间。 */
export const faProjects = sqliteTable(
  "fa_projects",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    shortName: text("short_name").notNull(),
    projectCode: text("project_code"),
    companyFullName: text("company_full_name"),
    track: faStrings("track"),
    fundingRound: text("funding_round"),
    fundingAmount: text("funding_amount"),
    status: text("status").notNull().default("Leads"),
    highlights: text("highlights"),
    founder: text("founder"),
    founderContact: text("founder_contact"),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    dealOwner: text("deal_owner"),
    internalSource: text("internal_source"),
    externalSourceType: text("external_source_type").notNull().default(""),
    externalSourceContactId: text("external_source_contact_id"),
    externalSourceText: text("external_source_text").notNull().default(""),
    teamMembers: faStrings("team_members"),
    logoUrl: text("logo_url").notNull().default(""),
    faSigningDate: faDay("fa_signing_date"),
    faExpiryDate: faDay("fa_expiry_date"),
    isExclusive: integer("is_exclusive", { mode: "boolean" }),
    faFeeRate: text("fa_fee_rate").notNull().default(""),
    estimatedFundingMin: integer("estimated_funding_min"),
    estimatedFundingMax: integer("estimated_funding_max"),
    companyAddress: text("company_address").notNull().default(""),
    teamMemberRoles: faObject<Record<string, string>>("team_member_roles").notNull().default({}),
    founderTeamBackground: text("founder_team_background").notNull().default(""),
    fundingHistory: text("funding_history").notNull().default(""),
    businessDetails: text("business_details").notNull().default(""),
    launchDate: faDay("launch_date"),
    priority: text("priority").notNull().default("中"),
    tracklogSortConfig: faObject<unknown>("tracklog_sort_config"),
    loseReason: text("lose_reason").notNull().default(""),
    investmentLogic: text("investment_logic"),
    rejectionReason: text("rejection_reason"),
    updatedBy: text("updated_by"),
    /** 看板里同一列内的排位，只在本机用，不同步云端（见 fa-sync 的 LOCAL_ONLY_COLUMNS）。 */
    boardRank: integer("board_rank"),
  },
  (table) => [uniqueIndex("fa_projects_room_idx").on(table.roomId), index("fa_projects_status_idx").on(table.status)],
);

/** 每项工作的进度：启动、结束、不适用三个勾和日期。一项一行。我们加的日期和原因在 fa_ext_deal_progress。 */
export const faDealProgress = sqliteTable(
  "fa_deal_progress",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    phase: text("phase").notNull(),
    started: integer("started", { mode: "boolean" }).notNull().default(false),
    startedAt: faDay("started_at"),
    ended: integer("ended", { mode: "boolean" }).notNull().default(false),
    endedAt: faDay("ended_at"),
    notApplicable: integer("not_applicable", { mode: "boolean" }).notNull().default(false),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
  },
  (table) => [uniqueIndex("fa_deal_progress_deal_phase_idx").on(table.dealId, table.phase)],
);

/** 对接记录：一个项目乘一家机构，最多一行。九种跟进状态、十一个带日期的勾、反馈。我们加的态度等在 fa_ext_deal_tracklog。 */
export const faDealTracklog = sqliteTable(
  "fa_deal_tracklog",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    firmId: text("firm_id").notNull(),
    contactId: text("contact_id"),
    priority: text("priority").default("中"),
    followStatus: text("follow_status").notNull().default("待推荐"),
    investorFeedback: text("investor_feedback").default(""),
    feedbackUpdatedAt: faAt("feedback_updated_at"),
    feedbackUpdatedBy: text("feedback_updated_by"),
    teaserSent: integer("teaser_sent", { mode: "boolean" }).default(false),
    teaserSentAt: faAt("teaser_sent_at"),
    bpSent: integer("bp_sent", { mode: "boolean" }).default(false),
    bpSentAt: faAt("bp_sent_at"),
    dpSent: integer("dp_sent", { mode: "boolean" }).default(false),
    dpSentAt: faAt("dp_sent_at"),
    fmSent: integer("fm_sent", { mode: "boolean" }).default(false),
    fmSentAt: faAt("fm_sent_at"),
    ddMaterialsSent: integer("dd_materials_sent", { mode: "boolean" }).default(false),
    ddMaterialsSentAt: faAt("dd_materials_sent_at"),
    tsSent: integer("ts_sent", { mode: "boolean" }).default(false),
    tsSentAt: faAt("ts_sent_at"),
    spaShaSent: integer("spa_sha_sent", { mode: "boolean" }).default(false),
    spaShaSentAt: faAt("spa_sha_sent_at"),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    contactIds: faStrings("contact_ids"),
    investorFeedbacks: faObject<unknown[]>("investor_feedbacks").notNull().default([]),
    paymentSent: integer("payment_sent", { mode: "boolean" }).default(false),
    paymentSentAt: faAt("payment_sent_at"),
    tsIssued: integer("ts_issued", { mode: "boolean" }).default(false),
    tsIssuedAt: faAt("ts_issued_at"),
    tsSigned: integer("ts_signed", { mode: "boolean" }).default(false),
    tsSignedAt: faAt("ts_signed_at"),
    spaShaIssued: integer("spa_sha_issued", { mode: "boolean" }).default(false),
    spaShaIssuedAt: faAt("spa_sha_issued_at"),
    spaShaSigned: integer("spa_sha_signed", { mode: "boolean" }).default(false),
    spaShaSignedAt: faAt("spa_sha_signed_at"),
    ndaSent: integer("nda_sent", { mode: "boolean" }).default(false),
    ndaSentAt: faAt("nda_sent_at"),
    updatedBy: text("updated_by"),
  },
  (table) => [
    uniqueIndex("fa_deal_tracklog_deal_firm_idx").on(table.dealId, table.firmId),
    index("fa_deal_tracklog_firm_idx").on(table.firmId),
  ],
);

/** 立项评估（SaaS 叫通话报告）。一个项目一份。 */
export const faDealCallReports = sqliteTable(
  "fa_deal_call_reports",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    meetingDate: faDay("meeting_date").notNull(),
    clientAttendees: text("client_attendees").notNull().default(""),
    internalAttendees: faStrings("internal_attendees"),
    expectedFundingCurrency: text("expected_funding_currency").notNull().default("CNY"),
    expectedFundingAmount: real("expected_funding_amount"),
    expectedValuationCurrency: text("expected_valuation_currency").notNull().default("CNY"),
    expectedValuationAmount: real("expected_valuation_amount"),
    competingFa: text("competing_fa").notNull().default(""),
    scoreIndustry: real("score_industry"),
    scoreTeam: real("score_team"),
    scoreCompetitiveness: real("score_competitiveness"),
    scoreFinancials: real("score_financials"),
    scoreValuation: real("score_valuation"),
    scoreIndustryNa: integer("score_industry_na", { mode: "boolean" }).notNull().default(false),
    scoreTeamNa: integer("score_team_na", { mode: "boolean" }).notNull().default(false),
    scoreCompetitivenessNa: integer("score_competitiveness_na", { mode: "boolean" }).notNull().default(false),
    scoreFinancialsNa: integer("score_financials_na", { mode: "boolean" }).notNull().default(false),
    scoreValuationNa: integer("score_valuation_na", { mode: "boolean" }).notNull().default(false),
    meetingNotes: text("meeting_notes").notNull().default(""),
    teamBackground: text("team_background").notNull().default(""),
    businessDetails: text("business_details").notNull().default(""),
    fundingHistoryExpectation: text("funding_history_expectation").notNull().default(""),
    otherNotes: text("other_notes").notNull().default(""),
    coreShareholders: faObject<unknown[]>("core_shareholders").notNull().default([]),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
  },
  (table) => [index("fa_deal_call_reports_deal_idx").on(table.dealId)],
);

/** 交割：一行一家投资机构。顾问费不存，读的时候按“投资额 × 费率 ÷ 100”算。 */
export const faDealClosings = sqliteTable(
  "fa_deal_closings",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    firmId: text("firm_id").notNull(),
    investorType: text("investor_type").notNull().default("新股东"),
    investmentAmount: integer("investment_amount").notNull().default(0),
    chargeableAmount: integer("chargeable_amount").notNull().default(0),
    feeRate: real("fee_rate").notNull().default(0),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
  },
  (table) => [index("fa_deal_closings_deal_idx").on(table.dealId)],
);

/** 项目文件：Pitch Deck、Teaser、BP、其他。file_url 连到本地文件库。 */
export const faDealDocuments = sqliteTable(
  "fa_deal_documents",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    docType: text("doc_type").notNull().default("other"),
    fileName: text("file_name").notNull(),
    fileUrl: text("file_url").notNull(),
    /** 原件在本地的文件库条目编号。云端没有这一列，同步不推也不拉。 */
    localFileId: text("local_file_id"),
    /** 这一版是不是当前版。同一份文件的各版里只标一版；历史版留着备查。云端没有这一列，同步不推也不拉。 */
    isCurrent: integer("is_current", { mode: "boolean" }).notNull().default(true),
    uploadedBy: text("uploaded_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("fa_deal_documents_deal_idx").on(table.dealId), index("fa_deal_documents_local_file_idx").on(table.localFileId)],
);

/** 云端对象到本地缓存的对应：同一个对象路径只下载一次。 */
export const faCloudObjects = sqliteTable(
  "fa_cloud_objects",
  {
    objectKey: text("object_key").primaryKey(),
    localFileId: text("local_file_id").notNull(),
    updatedAt: faAt("updated_at").notNull(),
  },
  (table) => [index("fa_cloud_objects_local_file_idx").on(table.localFileId)],
);

/** 分发记录：一份打了水印的文件发给了谁。 */
export const faWatermarkLogs = sqliteTable(
  "fa_watermark_logs",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull(),
    watermarkText: text("watermark_text").notNull(),
    recipientType: text("recipient_type").notNull().default("other"),
    firmId: text("firm_id"),
    contactId: text("contact_id"),
    distributedBy: text("distributed_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("fa_watermark_logs_document_idx").on(table.documentId)],
);

/** 路演小结：一周一条。 */
export const faDealRoadshowSummaries = sqliteTable(
  "fa_deal_roadshow_summaries",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    weekStart: faDay("week_start").notNull(),
    summary: text("summary").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
  },
  (table) => [index("fa_deal_roadshow_summaries_deal_idx").on(table.dealId)],
);

/** 项目待办。新建时自动建一条日程，编号记在 calendar_event_id。 */
export const faDealTodos = sqliteTable(
  "fa_deal_todos",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    deadline: faAt("deadline").notNull(),
    assignees: faStrings("assignees"),
    createdBy: text("created_by"),
    calendarEventId: text("calendar_event_id"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    completedAt: faAt("completed_at"),
    updatedBy: text("updated_by"),
  },
  (table) => [index("fa_deal_todos_deal_idx").on(table.dealId)],
);

/** FA 的会议：路演、管理层访谈、本机构会议等。不用助手记日程的那张表。 */
export const faCalendarEvents = sqliteTable(
  "fa_calendar_events",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id"),
    isCustom: integer("is_custom", { mode: "boolean" }).notNull().default(false),
    customMeetingName: text("custom_meeting_name").default(""),
    meetingType: text("meeting_type").notNull(),
    meetingName: text("meeting_name").notNull(),
    startTime: faAt("start_time").notNull(),
    endTime: faAt("end_time").notNull(),
    locationType: text("location_type").notNull().default("线下"),
    locationAddress: text("location_address").default(""),
    attendees: faStrings("attendees"),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    firmId: text("firm_id"),
    contactId: text("contact_id"),
    notes: text("notes").notNull().default(""),
    updatedBy: text("updated_by"),
  },
  (table) => [
    index("fa_calendar_events_deal_idx").on(table.dealId),
    index("fa_calendar_events_start_idx").on(table.startTime),
  ],
);

/** 投资机构。room_id 连到机构的房间。 */
export const faInvestmentFirms = sqliteTable(
  "fa_investment_firms",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id"),
    orgName: text("org_name").notNull(),
    orgEnglishName: text("org_english_name").notNull().default(""),
    preferredTracks: faStrings("preferred_tracks"),
    orgDescription: text("org_description").notNull().default(""),
    icMechanism: text("ic_mechanism").notNull().default(""),
    fundType: faStrings("fund_type"),
    investmentStages: faStrings("investment_stages"),
    latestMeetingNotes: text("latest_meeting_notes").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
  },
  (table) => [uniqueIndex("fa_investment_firms_room_idx").on(table.roomId)],
);

/** 投资人（机构的联系人）。room_id 连到人物的房间。联系方式默认打码，点开才能看本机存的全文；每天最多看 3 人的限制等登录接上再做。 */
export const faInvestorContacts = sqliteTable(
  "fa_investor_contacts",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id"),
    firmId: text("firm_id"),
    name: text("name").notNull(),
    englishName: text("english_name").notNull().default(""),
    preferredTracks: faStrings("preferred_tracks"),
    investmentStages: faStrings("investment_stages"),
    email: text("email").notNull().default(""),
    wechat: text("wechat").notNull().default(""),
    phone: text("phone").notNull().default(""),
    title: text("title").notNull().default(""),
    pastInvestments: text("past_investments").notNull().default(""),
    latestMeetingNotes: text("latest_meeting_notes").notNull().default(""),
    educationBackground: text("education_background").notNull().default(""),
    workExperience: text("work_experience").notNull().default(""),
    investmentPreference: text("investment_preference").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
  },
  (table) => [index("fa_investor_contacts_firm_idx").on(table.firmId)],
);

/** 投资事件库：市场上别的公司融了哪一轮，一家公司一条。deal_id 是从已交割的项目复制来时记的项目，界面上不显示。 */
export const faInvestmentEvents = sqliteTable("fa_investment_events", {
  id: text("id").primaryKey(),
  dealId: text("deal_id"),
  shortName: text("short_name").notNull(),
  companyFullName: text("company_full_name").notNull().default(""),
  primaryTrack: text("primary_track").notNull().default(""),
  secondaryTrack: text("secondary_track").notNull().default(""),
  description: text("description").notNull().default(""),
  createdBy: text("created_by"),
  createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
  updatedBy: text("updated_by"),
});

/** 一轮融资记录。投资机构、投资人各存名字和库里那一家（那位）的编号，库里没有的编号是 null。 */
export const faInvestmentEventRounds = sqliteTable(
  "fa_investment_event_rounds",
  {
    id: text("id").primaryKey(),
    eventId: text("event_id").notNull(),
    fundingDate: text("funding_date").notNull().default(""),
    fundingRound: text("funding_round").notNull().default(""),
    investorFirms: faObject<Array<{ id: string | null; name: string }>>("investor_firms").notNull().default([]),
    investorContacts: faObject<Array<{ id: string | null; name: string }>>("investor_contacts").notNull().default([]),
    firmIds: faStrings("firm_ids"),
    contactIds: faStrings("contact_ids"),
    fundingAmount: text("funding_amount").notNull().default(""),
    valuation: text("valuation").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
    updatedBy: text("updated_by"),
    faInfo: faStrings("fa_info"),
  },
  (table) => [index("fa_investment_event_rounds_event_idx").on(table.eventId)],
);

/** 选项表：状态、跟进状态、会议类型、原因清单、轮次、机构性质、投资阶段。客户端只读。 */
export const faCustomOptions = sqliteTable("fa_custom_options", {
  id: text("id").primaryKey(),
  category: text("category").notNull(),
  label: text("label").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
});

/** 赛道：两级的树。这一期是空的，等 SaaS 的数据。 */
export const faTrackCategories = sqliteTable("fa_track_categories", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  parentId: text("parent_id"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
});

/** 同事。现在只有本地当前用户一行，登录接上以后换成 SaaS 的同事。 */
export const faProfiles = sqliteTable("fa_profiles", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  chineseName: text("chinese_name").notNull().default(""),
  englishName: text("english_name").notNull().default(""),
  title: text("title").notNull().default(""),
  joinedAt: faDay("joined_at"),
  /** 在职同事目录里有这一行。离职不删档案行：历史记录里的负责人还要靠它显示姓名。 */
  inDirectory: integer("in_directory", { mode: "boolean" }).notNull().default(true),
  createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
});

/* ── FA 内容区：扩展表 ──
   我们加的字段单独放，用镜像表的编号做外键。接口上和镜像表当成同一个资源。 */

/** 每项工作我们加的日期和原因。 */
export const faExtDealProgress = sqliteTable("fa_ext_deal_progress", {
  recordId: text("record_id").primaryKey(),
  plannedDate: faDay("planned_date"),
  redoAt: faDay("redo_at"),
  redoReason: text("redo_reason"),
  notApplicableReason: text("not_applicable_reason"),
});

/** 对接记录我们加的态度、原因、下一步。 */
export const faExtDealTracklog = sqliteTable("fa_ext_deal_tracklog", {
  recordId: text("record_id").primaryKey(),
  disposition: text("disposition"),
  reasons: faStrings("reasons"),
  nextAction: text("next_action"),
  nextDueAt: faAt("next_due_at"),
  owed: text("owed"),
  reopenCondition: text("reopen_condition"),
  note: text("note"),
  /** 接触阶段，例如“电话初筛”“二次会议”。 */
  step: text("step"),
  lastContactAt: faDay("last_contact_at"),
});

/** 项目的状态变更：从哪种到哪种、原因、谁定的。 */
export const faExtDealStateChanges = sqliteTable(
  "fa_ext_deal_state_changes",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    reason: text("reason").notNull().default(""),
    actorId: text("actor_id"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("fa_ext_deal_state_changes_deal_idx").on(table.dealId)],
);

/** 活动记录：谁、何时、人工还是助手还是规则、改了什么、依据是哪一段。项目里的“动态”读它。 */
export const faExtActivityLog = sqliteTable(
  "fa_ext_activity_log",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id"),
    source: text("source", { enum: ["human", "agent", "rule"] }).notNull(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    action: text("action", { enum: ["create", "update", "delete"] }).notNull(),
    dealId: text("deal_id"),
    changes: faObject<Array<{ field: string; before: unknown; after: unknown }>>("changes"),
    evidence: faObject<unknown>("evidence"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("fa_ext_activity_log_deal_idx").on(table.dealId, table.createdAt),
    index("fa_ext_activity_log_created_idx").on(table.createdAt),
  ],
);

/**
 * 概览页上的助手成果：助手在项目对话里做完一件事，按一段话写在这里，概览页按时间倒序读。
 * 对话记录本身不在这里；这里只放“这件做完了、结果是什么”。人自己写的写入不产生这一行。
 * meeting 是后台写成的会前简报（一场会一条，session_id 记成 fa-meeting-brief:<会议编号>）。
 */
export const faExtDealInsights = sqliteTable(
  "fa_ext_deal_insights",
  {
    id: text("id").primaryKey(),
    dealId: text("deal_id").notNull(),
    kind: text("kind", { enum: ["summary", "eval", "document", "file", "task", "meeting"] }).notNull().default("task"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** 点开能回到出处：项目的哪一份文档、哪一次会话。 */
    documentId: text("document_id"),
    sessionId: text("session_id"),
    actorId: text("actor_id"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("fa_ext_deal_insights_deal_idx").on(table.dealId, table.createdAt)],
);

/**
 * 项目概览的自动总结：后台的 fa-summary Agent 按项目现在的资料写一段，不靠用户先聊天。
 * 一个项目一行；资料变了以后重写。note 是没找过助手时的一句说明，项目有了第一条助手成果以后就不再写。
 */
export const faExtDealSummaries = sqliteTable(
  "fa_ext_deal_summaries",
  {
    dealId: text("deal_id").primaryKey(),
    overview: text("overview").notNull().default(""),
    status: text("status").notNull().default(""),
    nextSteps: faObject<string[]>("next_steps"),
    /**
     * 每条下一步对应的待办行编号，按 nextSteps 的顺序；还没有记录的那一条记 null。
     * 写完总结就按这一列和待办表逐条核对：这一条建过（包括勾掉的）就跳过，没建过才建。
     */
    stepTodos: faObject<Array<string | null>>("step_todos"),
    /**
     * 和上面对齐的原话：建待办时的下一步文字。用户删了待办，下次核对按这句话找同一句的待办，不重复建。
     */
    stepTodoSteps: faObject<Array<string | null>>("step_todo_steps"),
    /**
     * 这一轮概览的下一步建的待办：编号、原话、到期（时刻）。概览卡上不画下一步，这一列是给下一次写概览的提示词用的：
     * 助手已经按上一轮概览建了这些待办，写新一轮时看它们还在不在、做没做、有没有新变化，不重复提。
     * stepTodos 仍是这一轮的核对记录（删掉、勾掉的记着，不再建）；这一列只增不减，删掉的、勾掉的照样留着。
     */
    stepTodoHistory: faObject<Array<{ id: string; step: string; createdAt: string }>>("step_todo_history"),
    note: text("note"),
    /** 写这段总结时读进去的资料指纹。和现在的不一样就是过时了。 */
    sourceFingerprint: text("source_fingerprint").notNull().default(""),
    generatedAt: faAt("generated_at").notNull().$defaultFn(() => new Date()),
  },
);

/**
 * 项目对投资人的批量匹配结果：一个项目一行。
 * 资料或权重变了，指纹就对不上，下次调用时重算。payload 是完整的名单 JSON。
 */
export const faExtDealMatches = sqliteTable("fa_ext_deal_matches", {
  dealId: text("deal_id").primaryKey(),
  /** 算法版本：算法改了以后旧缓存自动作废。 */
  algorithm: text("algorithm").notNull().default("v1"),
  fingerprint: text("fingerprint").notNull(),
  payload: text("payload").notNull(),
  generatedAt: faAt("generated_at").notNull().$defaultFn(() => new Date()),
});

/**
 * 项目工作底稿的本地账：哪些项目写过底稿、写时读的资料指纹是什么。
 * 底稿本身存在项目 Room 的 wiki 里，表里只存指纹和写入结果，供页面显示“什么时候写过”。
 */
export const faExtDraftRuns = sqliteTable("fa_ext_draft_runs", {
  dealId: text("deal_id").primaryKey(),
  roomId: text("room_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  /** 写了哪几页（文件名）。 */
  files: faObject<string[]>("files").notNull().default([]),
  state: text("state", { enum: ["writing", "ready", "failed"] }).notNull().default("writing"),
  error: text("error"),
  generatedAt: faAt("generated_at").notNull().$defaultFn(() => new Date()),
});

/** 旧编号到新编号的对照。抄数据时写，旧的待确认项里还记着旧的接触记录编号。 */
export const faExtIdMap = sqliteTable(
  "fa_ext_id_map",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    oldId: text("old_id").notNull(),
    newId: text("new_id").notNull(),
  },
  (table) => [uniqueIndex("fa_ext_id_map_old_idx").on(table.kind, table.oldId)],
);

/* ── FA 会议前后自动化：工作过程的表 ──
   只在本机，不进同步。内容的长相由 modules/fa-meeting 管，这里只存 JSON 文本。 */

/** 会议记录：一行是一次录制或一份转写。平台上的一个编号在这里只有一行，所以同一场会不会整理两次。 */
export const faMeetingRecords = sqliteTable(
  "fa_meeting_records",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: ["tencent-meeting", "feishu"] }).notNull(),
    remoteId: text("remote_id").notNull(),
    remoteUrl: text("remote_url"),
    title: text("title").notNull().default(""),
    startTime: faAt("start_time"),
    endTime: faAt("end_time"),
    participants: faStrings("participants"),
    /** 对上的项目、机构、联系人和日历里的那一场。对不上时都是空。 */
    dealId: text("deal_id"),
    firmId: text("firm_id"),
    contactId: text("contact_id"),
    eventId: text("event_id"),
    /** 怎么对上的：自动对上的带分数和证据，人选的记人。 */
    match: faObject<Record<string, unknown>>("match"),
    state: text("state", {
      enum: [
        "unmatched", // 对不上项目，等人选
        "ready", // 对上了，等取转写或等整理
        "drafting", // 正在整理
        "drafted", // 草稿已经进了待确认
        "confirmed", // 人确认了，已经写进新表
        "rejected", // 人驳回了
        "no_transcript", // 平台上没有可读的转写
        "failed", // 整理失败，重试过还不行
        "ignored", // 人说这一条不要了
      ],
    }).notNull().default("unmatched"),
    inboxItemId: text("inbox_item_id"),
    documentId: text("document_id"),
    contentHash: text("content_hash"),
    segmentCount: integer("segment_count").notNull().default(0),
    /** 转写，按段：第几段、第几秒、谁、说了什么。 */
    transcript: faObject<unknown[]>("transcript"),
    platformMinutes: text("platform_minutes"),
    platformTodos: faStrings("platform_todos"),
    /** 助手整理出来、核对过的草稿。 */
    draft: faObject<Record<string, unknown>>("draft"),
    /** 确认或驳回的结果：写了哪些行。 */
    result: faObject<Record<string, unknown>>("result"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: faAt("next_attempt_at"),
    error: text("error"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("fa_meeting_records_remote_idx").on(table.provider, table.remoteId),
    index("fa_meeting_records_deal_idx").on(table.dealId, table.startTime),
    index("fa_meeting_records_event_idx").on(table.eventId),
    index("fa_meeting_records_state_idx").on(table.state, table.nextAttemptAt),
  ],
);

/** 会前简报：一场会一行。正文打开时现算，这里只存助手写的要点和数据指纹。 */
export const faMeetingBriefs = sqliteTable("fa_meeting_briefs", {
  id: text("id").primaryKey(),
  eventId: text("event_id").notNull(),
  dealId: text("deal_id"),
  firmId: text("firm_id"),
  contactId: text("contact_id"),
  /** 生成要点时底下数据的指纹。数据变了，要点重写。 */
  inputHash: text("input_hash"),
  points: faObject<unknown[]>("points"),
  /** 助手写的参会简报：背景、上次说到哪、今天的议题、要问的问题、分寸。 */
  report: faObject<unknown>("report"),
  /** 助手写的对外版：已经不用了，一直是空。保留这一列是因为不改已发布的表。 */
  shareable: text("shareable"),
  /** 导出过的 Word 和 PDF：文件库编号、文件名、导出时间。 */
  exports: faObject<unknown>("exports"),
  /** 参会简报写到哪一步。和 state 分开：state 管要点，这里管报告，各自的次数和间隔互不挤占。 */
  reportState: text("report_state", { enum: ["pending", "ready", "failed"] }),
  reportAttempts: integer("report_attempts").notNull().default(0),
  reportNextAt: faAt("report_next_at"),
  reportGeneratedAt: faAt("report_generated_at"),
  state: text("state", { enum: ["pending", "ready", "failed"] }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: faAt("next_attempt_at"),
  generatedAt: faAt("generated_at"),
  error: text("error"),
  createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  updatedAt: faAt("updated_at").notNull().$defaultFn(() => new Date()),
}, (table) => [uniqueIndex("fa_meeting_briefs_event_idx").on(table.eventId)]);

/*
 * FA 云端同步（方案 docs/design/fa-cloud-sync-plan.zh-CN.md）。
 * 云端是 everroom_fa_saas 的 /api/v1/fa；桌面端的写入进箱，同步任务按箱推、按全量拉。
 */

/** 出站箱：写入观察点在事务提交前插一行。推成功后推到哪一步记在 pushed_at、attempts、last_error。 */
export const faSyncOutbox = sqliteTable(
  "fa_sync_outbox",
  {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    action: text("action", { enum: ["create", "update", "delete"] }).notNull(),
    /** 推给云端的行：改后的值，删除时是 null。只存一次合并后的最新值，同一行多次改只留最后一条。 */
    payload: faObject<Record<string, unknown> | null>("payload"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
    pushedAt: faAt("pushed_at"),
  },
  (table) => [
    index("fa_sync_outbox_pending_idx").on(table.pushedAt, table.createdAt),
    uniqueIndex("fa_sync_outbox_record_idx").on(table.resource, table.recordId),
  ],
);

/** 同步状态：每张资源上次拉到的更新时间、整表拉取时间、最近一次错误。 */
export const faSyncState = sqliteTable("fa_sync_state", {
  resource: text("resource").primaryKey(),
  /** 上次拉到的 updated_at（一行的成功拉取游标）；整表全量的表不用。 */
  cursor: text("cursor"),
  lastFullSyncAt: faAt("last_full_sync_at"),
  lastError: text("last_error"),
});

/** 账号对照：本地人员行对云端 users.id。导入时原编号保留，多数两边相同；试用期新建的本地账号在这里补。 */
export const faSyncAccountMap = sqliteTable(
  "fa_sync_account_map",
  {
    localId: text("local_id").primaryKey(),
    remoteId: text("remote_id").notNull(),
    email: text("email"),
    createdAt: faAt("created_at").notNull().$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("fa_sync_account_map_remote_idx").on(table.remoteId)],
);

/** 写作路线导图（聚焦改版 2026-09）：新文档创建时由 route-planner subAgent 逐层
 * 生成的路线选择图，一行一文档。全图（含未选分支与回退历史）记录在 graph，
 * 展示层按 selectionPath 过滤；拍板（finalize）后锁只读并派 doc-writer 写正文。
 */
export const routeMindmaps = sqliteTable(
  "route_mindmaps",
  {
    documentId: text("document_id").primaryKey(),
    /** 归属 Room。 */
    roomId: text("room_id").notNull(),
    /** 根节点标题 = 创建时的文档标题原文。 */
    title: text("title").notNull(),
    /** 用户需求描述（对话入口可空）。 */
    description: text("description"),
    /** expanding=正在生成（expandingNodeRef 指明层）；active=可选路；failed；finalized=已拍板。 */
    status: text("status", { enum: ["expanding", "active", "failed", "finalized"] }).notNull().default("expanding"),
    /** 全图 JSON：{ root: { ref, label, note?, children? } }，服务端赋 ref（route:root / route:b{i}-…）。 */
    graph: text("graph", { mode: "json" }).$type<unknown>(),
    /** 当前已选路径（nodeRef 数组，含根到当前节点）。 */
    selectionPath: text("selection_path", { mode: "json" }).$type<string[]>(),
    /** expanding 时正在续生的节点；null=初始层生成。 */
    expandingNodeRef: text("expanding_node_ref"),
    /** 用户跳过自动生成（不阻止手动补生成）。 */
    skipped: integer("skipped", { mode: "boolean" }),
    /** 拍板后 doc-writer 写正文进行中。 */
    writing: integer("writing", { mode: "boolean" }),
    error: text("error"),
    promptVersion: integer("prompt_version"),
    /** 本轮生成 dispatch 的 idempotencyKey；重启对账用。 */
    generationKey: text("generation_key"),
    /** 拍板写正文 dispatch 的 idempotencyKey；重启对账用。 */
    writingKey: text("writing_key"),
    contentHash: text("content_hash"),
    finalizedAt: integer("finalized_at", { mode: "timestamp_ms" }),
    generatedAt: integer("generated_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("route_mindmaps_room_idx").on(table.roomId),
  ],
);

/**
 * 抽取审计流水（entity-room-plan §3.2）：归属语义已迁 entity_doc_links，
 * 本表降级为每次路由运行的审计记录（抽取原始输出 + 解析结果 + ingest 状态）。
 * primaryRoomId 回填 primary 实体晋升后的 Room（供撤销/清单 join 用）。
 */
export const routeDecisions = sqliteTable(
  "route_decisions",
  {
    id: text("id").primaryKey(),
    sourceKind: text("source_kind", {
      enum: ["everroom-doc", "reality-event", "visual-event", "screen-interval", "mail", "file", "cloud-doc", "calendar-event", "todo", "connector-record"],
    }).notNull().default("everroom-doc"),
    sourceId: text("source_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    /** 外部信封的快照（连接器类源没有 documents 行，晋升批量 ingest 时要还原内容）。 */
    sourceTitle: text("source_title"),
    sourceMarkdown: text("source_markdown"),
    /** primary 实体晋升后的 Room（落 ingest）；null = 弱实体孵化中/未识别。 */
    primaryRoomId: text("primary_room_id"),
    /** 附带 Room（仅写 room_doc_links 链接，不 ingest）——入口直连多 Room 时使用。 */
    linkedRoomIds: text("linked_room_ids", { mode: "json" }).$type<string[]>(),
    newRoomName: text("new_room_name"),
    newRoomSummary: text("new_room_summary"),
    newRoomKind: text("new_room_kind"),
    confidence: real("confidence").notNull(),
    /**
     * entry/rule = 确定性入口；resolution = 实体解析命中已晋升实体；
     * user = 手动挂载；null = 未识别（抽取空/失败）。
     */
    decidedBy: text("decided_by", { enum: ["entry", "rule", "resolution", "user"] }),
    /** 抽取输出与解析结果的快照（JSON：summary/entities/resolution/ingested）。 */
    evidence: text("evidence", { mode: "json" }),
    reason: text("reason"),
    status: text("status", {
      enum: ["pending", "auto", "linked", "awaiting_review", "confirmed", "reverted", "ignored"],
    }).notNull().default("pending"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("route_decisions_source_idx").on(table.sourceKind, table.sourceId),
    index("route_decisions_status_idx").on(table.status),
  ],
);

/** ②b 层映射规则：仅 manual（用户显式配置），默认为空，纯可选逃生舱；不做自动回写。 */
export const routingRules = sqliteTable("routing_rules", {
  id: text("id").primaryKey(),
  /** 匹配条件（JSON）：{ sourceTag?, filenamePrefix?, threadId?, titleKeyword?, creatorId? }，字段间 AND。 */
  matcher: text("matcher", { mode: "json" }).notNull(),
  targetRoomId: text("target_room_id").notNull(),
  origin: text("origin").notNull().default("manual"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  hitCount: integer("hit_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastHitAt: integer("last_hit_at", { mode: "timestamp_ms" }),
});

/**
 * 上传文件本体登记（room-wiki 方案 §资料模型修订）。
 * 身份 = 规范化文件名（B 案：同名重传同 ID = 版本更新，改名 = 新文件）；
 * 内容 = 版本：content_hash 变化即新版本，原始字节住对象库。
 */
export const uploadedFiles = sqliteTable("uploaded_files", {
  /** file-<规范化文件名 sha256 前 12 位>：确定性派生，判重闸 1 的身份键。 */
  id: text("id").primaryKey(),
  /** 当前版本的原始字节 sha256（判重闸 1 的内容键）。 */
  contentHash: text("content_hash").notNull(),
  /** 对象库相对路径（相对 gateway dataDir）：files/sha256/<前2字符>/<hash>。 */
  storagePath: text("storage_path").notNull(),
  originalName: text("original_name").notNull(),
  bytes: integer("bytes").notNull(),
  mime: text("mime").notNull().default("text/markdown"),
  /** Asset semantics are explicit so diary/perception never infer privacy from filenames. */
  assetKind: text("asset_kind", {
    enum: ["document", "screenshot", "photo", "audio", "other"],
  }).notNull().default("document"),
  originChannel: text("origin_channel").notNull().default("upload"),
  visibility: text("visibility", { enum: ["private", "shared"] }).notNull().default("private"),
  capturedAt: integer("captured_at", { mode: "timestamp_ms" }),
  /** 当前生效的解析产物（后级路由/ingest 只读 parsed_contents.markdown）。 */
  currentParsedId: text("current_parsed_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * 统一文件目录（统一文件目录与 ingest 设计）。
 * uploaded_files 在兼容期继续存在；新入口以 file_entries/file_versions 为
 * 权威目录，原始字节按 hash 复用 file_blobs。
 */
export const fileBlobs = sqliteTable("file_blobs", {
  contentHash: text("content_hash").primaryKey(),
  storagePath: text("storage_path").notNull().unique(),
  byteSize: integer("byte_size").notNull(),
  mime: text("mime").notNull().default("application/octet-stream"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const fileEntries = sqliteTable(
  "file_entries",
  {
    id: text("id").primaryKey(),
    sourceKind: text("source_kind", {
      enum: ["manual-upload", "local-folder", "connector", "migration", "web-clipper", "legacy-upload", "agent-generated", "artifact-imported"],
    }).notNull(),
    sourceKey: text("source_key").notNull(),
    originalName: text("original_name").notNull(),
    displayName: text("display_name"),
    extension: text("extension").notNull(),
    provider: text("provider"),
    connectionId: text("connection_id"),
    localSourceId: text("local_source_id"),
    localItemId: text("local_item_id"),
    /** 本地文件只引用用户磁盘上的原路径，不在 EverRoom 对象库保留原始字节镜像。 */
    sourcePath: text("source_path"),
    relativePath: text("relative_path"),
    sourceUri: text("source_uri"),
    currentVersionId: text("current_version_id"),
    state: text("state", {
      enum: ["processing", "ready", "failed", "missing", "deleted"],
    }).notNull().default("processing"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("file_entries_source_key_idx").on(table.sourceKind, table.sourceKey),
    index("file_entries_state_updated_idx").on(table.state, table.updatedAt),
    index("file_entries_local_item_idx").on(table.localSourceId, table.localItemId),
  ],
);

export const fileVersions = sqliteTable(
  "file_versions",
  {
    id: text("id").primaryKey(),
    fileEntryId: text("file_entry_id").notNull().references(() => fileEntries.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    contentHash: text("content_hash").notNull().references(() => fileBlobs.contentHash),
    sourceModifiedAt: integer("source_modified_at", { mode: "timestamp_ms" }),
    parserId: text("parser_id").notNull(),
    parserVersion: integer("parser_version").notNull(),
    parsedId: text("parsed_id").references(() => parsedContents.id),
    ingestEventId: text("ingest_event_id"),
    status: text("status", {
      enum: ["stored", "queued", "parsing", "parsed", "failed"],
    }).notNull().default("stored"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("file_versions_entry_version_idx").on(table.fileEntryId, table.versionNo),
    uniqueIndex("file_versions_entry_hash_idx").on(table.fileEntryId, table.contentHash),
    index("file_versions_hash_idx").on(table.contentHash),
    index("file_versions_status_created_idx").on(table.status, table.createdAt),
  ],
);

export const clipperCaptures = sqliteTable(
  "clipper_captures",
  {
    id: text("id").primaryKey(),
    captureKey: text("capture_key").notNull().unique(),
    fileEntryId: text("file_entry_id").references(() => fileEntries.id, { onDelete: "cascade" }),
    fileVersionId: text("file_version_id").references(() => fileVersions.id, { onDelete: "cascade" }),
    sourceUrl: text("source_url").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    title: text("title").notNull(),
    author: text("author"),
    publishedAt: text("published_at"),
    capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull(),
    extractionMode: text("extraction_mode", { enum: ["selection", "article", "full-page"] }).notNull(),
    rawContentHash: text("raw_content_hash").notNull(),
    extractorVersion: text("extractor_version").notNull(),
    parserVersion: text("parser_version").notNull(),
    status: text("status", {
      enum: ["storing", "assets_pending", "ready", "ready_with_missing_assets", "failed"],
    }).notNull().default("storing"),
    assetCount: integer("asset_count").notNull().default(0),
    storedAssetCount: integer("stored_asset_count").notNull().default(0),
    failedAssetCount: integer("failed_asset_count").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    favoritedAt: integer("favorited_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("clipper_captures_file_entry_idx").on(table.fileEntryId, table.capturedAt),
    index("clipper_captures_canonical_idx").on(table.canonicalUrl, table.capturedAt),
    index("clipper_captures_status_idx").on(table.status, table.updatedAt),
  ],
);

export const clipperAssets = sqliteTable(
  "clipper_assets",
  {
    id: text("id").primaryKey(),
    captureId: text("capture_id").notNull().references(() => clipperCaptures.id, { onDelete: "cascade" }),
    fileVersionId: text("file_version_id").notNull().references(() => fileVersions.id, { onDelete: "cascade" }),
    referenceKey: text("reference_key").notNull(),
    contentHash: text("content_hash").references(() => fileBlobs.contentHash),
    originalUrl: text("original_url").notNull(),
    mime: text("mime"),
    byteSize: integer("byte_size"),
    altText: text("alt_text"),
    width: integer("width"),
    height: integer("height"),
    status: text("status", { enum: ["pending", "stored", "failed"] }).notNull().default("pending"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    visualStatus: text("visual_status", {
      enum: ["pending", "processing", "ready", "skipped", "failed"],
    }).notNull().default("pending"),
    visualKind: text("visual_kind", {
      enum: ["photo", "illustration", "chart", "diagram", "screenshot", "logo", "decoration", "other"],
    }),
    visualSummary: text("visual_summary"),
    visualOcrText: text("visual_ocr_text"),
    visualKeyPoints: text("visual_key_points", { mode: "json" }).$type<string[]>(),
    visualEntities: text("visual_entities", { mode: "json" }).$type<Array<{
      name: string;
      kind: string;
      evidence: string;
    }>>(),
    visualRelevance: real("visual_relevance"),
    visualQuality: real("visual_quality"),
    visualContentRole: text("visual_content_role", {
      enum: ["primary", "supporting", "noise"],
    }),
    visualNoiseReason: text("visual_noise_reason", {
      enum: ["none", "emoji", "qr_code", "advertisement", "avatar", "logo", "social_widget", "navigation", "decoration", "tracking", "other"],
    }),
    visualModel: text("visual_model"),
    visualPromptVersion: text("visual_prompt_version"),
    coverScore: real("cover_score"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("clipper_assets_capture_idx").on(table.captureId, table.status),
    index("clipper_assets_reference_idx").on(table.referenceKey, table.createdAt),
    index("clipper_assets_hash_idx").on(table.contentHash),
  ],
);

/**
 * 网页剪藏的规范化产物。displayMarkdown 忠实用于阅读；semanticMarkdown
 * 融合图片 VLM 描述，仅供 Memory/Knowledge 下游消费。
 */
export const clipperArtifacts = sqliteTable("clipper_artifacts", {
  captureId: text("capture_id").primaryKey().references(() => clipperCaptures.id, { onDelete: "cascade" }),
  schemaVersion: integer("schema_version").notNull().default(1),
  displayMarkdown: text("display_markdown").notNull(),
  semanticMarkdown: text("semantic_markdown").notNull(),
  excerpt: text("excerpt").notNull().default(""),
  coverAssetId: text("cover_asset_id"),
  parseStatus: text("parse_status", {
    enum: ["pending", "processing", "ready", "partial", "failed"],
  }).notNull().default("pending"),
  visualStatus: text("visual_status", {
    enum: ["pending", "processing", "ready", "partial", "skipped", "failed"],
  }).notNull().default("pending"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

/**
 * 文件版本的结构化多模态解析产物。第一阶段将完整 Canonical Artifact
 * 保存在 JSON 中；高频的 page/block/table 索引在查询需求稳定后再拆表。
 */
export const parsedDocuments = sqliteTable(
  "parsed_documents",
  {
    id: text("id").primaryKey(),
    fileVersionId: text("file_version_id").notNull().references(() => fileVersions.id, { onDelete: "cascade" }),
    parserRevision: text("parser_revision").notNull(),
    // 这一列只是文字，没有约束。新格式只加在这里，不用迁移。
    format: text("format", {
      enum: ["pdf", "docx", "xlsx", "pptx", "legacy-office", "html", "eml", "text", "csv", "json", "image"],
    }).notNull(),
    artifact: text("artifact", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    markdown: text("markdown").notNull(),
    quality: text("quality", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("parsed_documents_version_revision_idx").on(table.fileVersionId, table.parserRevision),
    index("parsed_documents_format_created_idx").on(table.format, table.createdAt),
  ],
);

export const fileClassifications = sqliteTable(
  "file_classifications",
  {
    id: text("id").primaryKey(),
    fileVersionId: text("file_version_id").notNull().references(() => fileVersions.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    summary: text("summary").notNull(),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
    embedding: text("embedding", { mode: "json" }).$type<number[]>(),
    confidence: real("confidence").notNull(),
    model: text("model").notNull(),
    promptVersion: integer("prompt_version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("file_classifications_version_idx").on(table.fileVersionId)],
);

export const fileClusters = sqliteTable("file_clusters", {
  id: text("id").primaryKey(),
  canonicalTitle: text("canonical_title").notNull(),
  titleSource: text("title_source", { enum: ["agent", "user", "fallback"] }).notNull(),
  titlePinned: integer("title_pinned", { mode: "boolean" }).notNull().default(false),
  summary: text("summary").notNull().default(""),
  embedding: text("embedding", { mode: "json" }).$type<number[]>(),
  embeddingModel: text("embedding_model"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const fileClusterMemberships = sqliteTable(
  "file_cluster_memberships",
  {
    fileEntryId: text("file_entry_id").primaryKey().references(() => fileEntries.id, { onDelete: "cascade" }),
    clusterId: text("cluster_id").notNull().references(() => fileClusters.id, { onDelete: "cascade" }),
    confidence: real("confidence").notNull(),
    decidedBy: text("decided_by", { enum: ["exact-hash", "agent", "fallback", "user"] }).notNull(),
    model: text("model"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("file_cluster_memberships_cluster_idx").on(table.clusterId)],
);

/**
 * 解析产物表（判重闸 2）：md 是唯一权威派生形态，后级只处理 md。
 * (content_hash, parser_version) 唯一 —— 同内容同解析器零重复解析；
 * 解析器升级（版本号变）是唯一合法的重解析场景。
 */
export const parsedContents = sqliteTable(
  "parsed_contents",
  {
    id: text("id").primaryKey(),
    contentHash: text("content_hash").notNull(),
    parserVersion: text("parser_version").notNull(),
    markdown: text("markdown").notNull(),
    parsedAt: integer("parsed_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("parsed_contents_hash_parser_idx").on(table.contentHash, table.parserVersion),
  ],
);

export const realityEvents = sqliteTable(
  "reality_events",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    status: text("status", {
      enum: ["ongoing", "completed", "failed", "pending_sync"],
    }).notNull(),
    processingState: text("processing_state", {
      enum: ["capturing", "saving", "transcribing", "understanding", "ready", "failed"],
    }).notNull(),
    captureDevice: text("capture_device", { mode: "json" }).$type<RealityCaptureDevice>().notNull(),
    processingDevice: text("processing_device").notNull(),
    audioSource: text("audio_source", { enum: ["microphone", "system"] }).notNull(),
    audioFileName: text("audio_file_name"),
    audioMimeType: text("audio_mime_type"),
    durationMs: integer("duration_ms").notNull().default(0),
    currentTopic: text("current_topic"),
    transcript: text("transcript").notNull().default(""),
    transcriptSegments: text("transcript_segments", { mode: "json" })
      .$type<RealityTranscriptSegment[]>().notNull(),
    transcriptEditedAt: integer("transcript_edited_at", { mode: "timestamp_ms" }),
    insights: text("insights", { mode: "json" }).$type<RealityInsights>().notNull(),
    markers: text("markers", { mode: "json" }).$type<RealityMarker[]>().notNull(),
    important: integer("important", { mode: "boolean" }).notNull().default(false),
    asrJobId: text("asr_job_id"),
    asrSource: text("asr_source", { enum: ["local", "saas"] }),
    resultVersion: integer("result_version").notNull().default(0),
    error: text("error"),
    version: integer("version").notNull().default(1),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("reality_events_asr_job_idx").on(table.asrJobId)],
);

// ═══════════════════ Local visual perception and diary ═══════════════════

export const perceptionSettings = sqliteTable("perception_settings", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  captureEnabled: integer("capture_enabled", { mode: "boolean" }).notNull().default(false),
  captureIntervalSeconds: integer("capture_interval_seconds").notNull().default(300),
  onlineVlmEnabled: integer("online_vlm_enabled", { mode: "boolean" }).notNull().default(false),
  configVersion: integer("config_version").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const visualNodes = sqliteTable(
  "visual_nodes",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["screenshot", "photo"] }).notNull(),
    startAt: integer("start_at", { mode: "timestamp_ms" }).notNull(),
    endAt: integer("end_at", { mode: "timestamp_ms" }).notNull(),
    sampleCount: integer("sample_count").notNull().default(1),
    representativeObservationId: text("representative_observation_id"),
    latestPerceptualHash: text("latest_perceptual_hash"),
    vlmStatus: text("vlm_status", {
      enum: ["disabled", "pending", "processing", "ready", "failed"],
    }).notNull().default("disabled"),
    eventType: text("event_type"),
    title: text("title"),
    summary: text("summary"),
    keyPoints: text("key_points", { mode: "json" }).$type<string[]>().notNull().default([]),
    representativeTags: text("representative_tags", { mode: "json" }).$type<RealityTag[]>().notNull().default([]),
    confidence: real("confidence"),
    model: text("model"),
    promptVersion: integer("prompt_version").notNull().default(1),
    resultVersion: integer("result_version").notNull().default(0),
    error: text("error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("visual_nodes_range_idx").on(table.startAt, table.endAt),
    index("visual_nodes_status_idx").on(table.vlmStatus, table.updatedAt),
  ],
);

export const visualObservations = sqliteTable(
  "visual_observations",
  {
    id: text("id").primaryKey(),
    nodeId: text("node_id").notNull().references(() => visualNodes.id, { onDelete: "cascade" }),
    fileId: text("file_id").notNull().references(() => uploadedFiles.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: ["screenshot", "photo"] }).notNull(),
    capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull(),
    perceptualHash: text("perceptual_hash"),
    width: integer("width"),
    height: integer("height"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("visual_observations_file_idx").on(table.fileId),
    index("visual_observations_node_captured_idx").on(table.nodeId, table.capturedAt),
    index("visual_observations_captured_idx").on(table.capturedAt),
  ],
);

export const visualProcessingJobs = sqliteTable(
  "visual_processing_jobs",
  {
    id: text("id").primaryKey(),
    nodeId: text("node_id").notNull().references(() => visualNodes.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["pending", "running", "completed", "failed"] }).notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: integer("lease_expires_at", { mode: "timestamp_ms" }),
    error: text("error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("visual_processing_jobs_node_idx").on(table.nodeId),
    index("visual_processing_jobs_due_idx").on(table.status, table.nextAttemptAt, table.leaseExpiresAt),
  ],
);

export const screenIntervals = sqliteTable(
  "screen_intervals",
  {
    id: text("id").primaryKey(),
    bundleId: text("bundle_id").notNull(),
    appName: text("app_name").notNull(),
    windowTitle: text("window_title"),
    title: text("title").notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }).notNull(),
    endReason: text("end_reason", {
      enum: ["app-switch", "lock", "suspend", "idle", "out-of-scope", "paused", "stopped"],
    }).notNull(),
    keyframeCount: integer("keyframe_count").notNull().default(0),
    textLines: text("text_lines", { mode: "json" }).$type<string[]>().notNull().default([]),
    textBlocks: text("text_blocks", { mode: "json" }).$type<string[]>(),
    summaryStatus: text("summary_status", {
      enum: ["pending", "processing", "ready", "waiting", "failed"],
    }).notNull().default("pending"),
    summary: text("summary"),
    summaryKeyPoints: text("summary_key_points", { mode: "json" }).$type<string[]>().notNull().default([]),
    summaryCompletedAt: integer("summary_completed_at", { mode: "timestamp_ms" }),
    userEdited: integer("user_edited", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("screen_intervals_range_idx").on(table.startedAt, table.endedAt),
    index("screen_intervals_app_idx").on(table.bundleId, table.startedAt),
    index("screen_intervals_summary_idx").on(table.summaryStatus, table.updatedAt),
  ],
);

export const screenKeyframes = sqliteTable(
  "screen_keyframes",
  {
    id: text("id").primaryKey(),
    intervalId: text("interval_id").notNull().references(() => screenIntervals.id, { onDelete: "cascade" }),
    capturedAt: integer("captured_at", { mode: "timestamp_ms" }).notNull(),
    imagePath: text("image_path").notNull(),
    imageBytes: integer("image_bytes").notNull().default(0),
    perceptualHash: text("perceptual_hash"),
    width: integer("width"),
    height: integer("height"),
    lineCount: integer("line_count").notNull().default(0),
    elapsedMs: real("elapsed_ms"),
    materialHash: text("material_hash"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("screen_keyframes_interval_idx").on(table.intervalId, table.capturedAt),
    index("screen_keyframes_material_idx").on(table.materialHash),
  ],
);

export const diarySchedules = sqliteTable("diary_schedules", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  localTime: text("local_time").notNull().default("23:30"),
  timezone: text("timezone").notNull(),
  enabledFrom: text("enabled_from"),
  nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }),
  configVersion: integer("config_version").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

/** User-managed Agent schedules. Built-in tasks (for example diary.daily)
 * remain outside this table and are exposed by the scheduler as immutable
 * records. */
export const agentSchedules = sqliteTable(
  "agent_schedules",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    prompt: text("prompt").notNull(),
    scheduleType: text("schedule_type", { enum: ["daily"] }).notNull().default("daily"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    localTime: text("local_time").notNull().default("09:00"),
    timezone: text("timezone").notNull().default("UTC"),
    nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }),
    lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
    lastStatus: text("last_status", { enum: ["pending", "running", "completed", "failed"] }),
    lastError: text("last_error"),
    configVersion: integer("config_version").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("agent_schedules_due_idx").on(table.enabled, table.nextRunAt)],
);

export const diaryDays = sqliteTable(
  "diary_days",
  {
    date: text("date").primaryKey(),
    status: text("status", { enum: ["pending", "generating", "ready", "stale", "failed"] }).notNull().default("pending"),
    currentVersionId: text("current_version_id"),
    sourceFingerprint: text("source_fingerprint"),
    eventCount: integer("event_count").notNull().default(0),
    lastError: text("last_error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [index("diary_days_status_date_idx").on(table.status, table.date)],
);

export interface DiaryPayload {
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
}

export const diaryVersions = sqliteTable(
  "diary_versions",
  {
    id: text("id").primaryKey(),
    date: text("date").notNull().references(() => diaryDays.date, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    content: text("content", { mode: "json" }).$type<DiaryPayload>().notNull(),
    windowStart: integer("window_start", { mode: "timestamp_ms" }).notNull(),
    windowEnd: integer("window_end", { mode: "timestamp_ms" }).notNull(),
    sourceFingerprint: text("source_fingerprint").notNull(),
    agentModel: text("agent_model"),
    promptVersion: integer("prompt_version").notNull().default(1),
    runId: text("run_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("diary_versions_date_version_idx").on(table.date, table.version)],
);

export const diaryVersionSources = sqliteTable(
  "diary_version_sources",
  {
    versionId: text("version_id").notNull().references(() => diaryVersions.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    sourceKind: text("source_kind").notNull(),
    sourceVersion: text("source_version").notNull(),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
    endedAt: integer("ended_at", { mode: "timestamp_ms" }),
    timeBasis: text("time_basis").notNull().default("recorded_at"),
    contentFingerprint: text("content_fingerprint").notNull(),
    evidenceSummary: text("evidence_summary").notNull(),
    assetFileId: text("asset_file_id").references(() => uploadedFiles.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.versionId, table.sourceId] }),
    index("diary_version_sources_source_idx").on(table.sourceKind, table.sourceId),
  ],
);

export const diaryRuns = sqliteTable(
  "diary_runs",
  {
    id: text("id").primaryKey(),
    date: text("date").notNull().references(() => diaryDays.date, { onDelete: "cascade" }),
    trigger: text("trigger", { enum: ["scheduled", "catch_up", "manual", "refresh"] }).notNull(),
    status: text("status", { enum: ["pending", "running", "completed", "failed"] }).notNull().default("pending"),
    windowStart: integer("window_start", { mode: "timestamp_ms" }).notNull(),
    windowEnd: integer("window_end", { mode: "timestamp_ms" }).notNull(),
    attempt: integer("attempt").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: integer("lease_expires_at", { mode: "timestamp_ms" }),
    error: text("error"),
    versionId: text("version_id").references(() => diaryVersions.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("diary_runs_due_idx").on(table.status, table.nextAttemptAt, table.leaseExpiresAt),
    index("diary_runs_date_idx").on(table.date, table.createdAt),
  ],
);

// ═══════════════════ 统一理解引擎（docs/unified-ingest-plan.md）═══════════════════

/** 三链路开关（Room / wiki / 记忆）。wiki 依赖 Room（U2：无 Room 不设全局 wiki）。 */
export interface IngestPipelines {
  room: boolean;
  wiki: boolean;
  memory: boolean;
}

/** 记忆链路扇出结果：成功摘要或错误（失败不阻塞 Room 链路）。 */
export interface IngestMemoryOk {
  documentId: string;
  chunkCount: number;
  deduplicated: boolean;
}

/** agent 过滤器判定（ingest 第一级闸门）：无价值资料不进下游链路。 */
export interface IngestFilterVerdict {
  informative: boolean;
  /** 判定依据（台账可见，用户能理解为什么被过滤）。 */
  reason: string;
  /** 细分类：bot-noise | trivial | template | empty | other */
  category: string;
  /** 置信 0~1，低于阈值放行（宁漏勿错杀）。 */
  confidence: number;
  /** 状态/参考分流（2026-09-24 定案）：这条数据会被更新/覆盖、需要唯一
   * 权威版本吗。true 时即便类型默认 memory:false（参考型兜底）也单独打开
   * 记忆链路；缺省 = 未判定，不触发恢复（fail-closed，保 token）。 */
  stateLike?: boolean;
}

/**
 * 统一进入台账（§6.1/U3）：每次经 /v1/ingest 进入的资料一行，
 * 含类型识别结果与策略快照——晋升/增量 ingest 的 wiki 判定读快照而非
 * 实时 policy（策略事后变化不应让已进入的资料行为漂移）。
 * 引擎只记自己做的；Room/wiki 下游状态继续查 knowledge 既有表（§6.3）。
 */
export const ingestEvents = sqliteTable(
  "ingest_events",
  {
    /** ing-<uuid12> */
    id: text("id").primaryKey(),
    sourceKind: text("source_kind", {
      enum: ["everroom-doc", "reality-event", "visual-event", "screen-interval", "mail", "file", "cloud-doc", "calendar-event", "todo", "connector-record"],
    }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    dataType: text("data_type").notNull(),
    /** 识别依据（U1 全确定性）：explicit | json-type | extension | source-kind | sniff */
    detectedBy: text("detected_by").notNull(),
    title: text("title").notNull(),
    /** 源内容指纹（原始字节 / 表引用的规范化序列化）。 */
    contentHash: text("content_hash").notNull(),
    /** 归一化产物（parsed_contents 行；全文，消费端各自截断）。 */
    parsedId: text("parsed_id").notNull(),
    /** 策略快照（U3）json {room, wiki, memory}。 */
    pipelines: text("pipelines", { mode: "json" }).$type<IngestPipelines>().notNull(),
    /** 记忆链路即时结果 json {documentId, chunkCount, deduplicated} | {error} | null */
    memoryResult: text("memory_result", { mode: "json" })
      .$type<IngestMemoryOk | { error: string }>(),
    /** Room 链路 route job 引用（knowledge.route）。 */
    routeJobId: text("route_job_id"),
    /**
     * 过滤闸状态（agent 过滤器，ingest 第一级）：
     * null = 未经过闸（豁免/过滤关闭时的直通）；pending = 待判定；
     * passed | filtered | bypassed（fail-open 放行，verdict 记录失败原因）
     */
    filterStatus: text("filter_status", {
      enum: ["pending", "passed", "filtered", "bypassed"],
    }),
    /** 过滤器判定 json {informative, reason, category, confidence}（含 bypassed 的失败说明）。 */
    filterVerdict: text("filter_verdict", { mode: "json" })
      .$type<IngestFilterVerdict>(),
    /**
     * 误杀恢复时间戳（POST reinstate 写入）：用户明确表达"过滤器拦错了"的
     * 精确记录——洞察 job 的误杀样本只认这列，不拿 verdict 近似。
     */
    reinstatedAt: integer("reinstated_at", { mode: "timestamp_ms" }),
    /** file | paste-file | connector | reality | everroom-doc | upload */
    originChannel: text("origin_channel").notNull().default("upload"),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("ingest_events_source_idx").on(table.sourceKind, table.sourceId),
    index("ingest_events_source_hash_idx").on(table.sourceId, table.contentHash),
  ],
);

export const subagentDefinitions = sqliteTable("subagent_definitions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  currentRevisionId: text("current_revision_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const subagentRevisions = sqliteTable(
  "subagent_revisions",
  {
    id: text("id").primaryKey(),
    agentDefinitionId: text("agent_definition_id").notNull().references(() => subagentDefinitions.id, { onDelete: "restrict" }),
    version: integer("version").notNull(),
    digest: text("digest").notNull(),
    manifest: text("manifest", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    systemPrompt: text("system_prompt").notNull(),
    agentDirectory: text("agent_directory").notNull(),
    mcpServers: text("mcp_servers", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    policy: text("policy", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    inputSchema: text("input_schema", { mode: "json" }).$type<Record<string, unknown>>(),
    outputSchema: text("output_schema", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("subagent_revisions_definition_version_idx").on(table.agentDefinitionId, table.version),
    uniqueIndex("subagent_revisions_definition_digest_idx").on(table.agentDefinitionId, table.digest),
  ],
);

export const subagentInvocations = sqliteTable(
  "subagent_invocations",
  {
    id: text("id").primaryKey(),
    agentDefinitionId: text("agent_definition_id").notNull().references(() => subagentDefinitions.id, { onDelete: "restrict" }),
    agentRevisionId: text("agent_revision_id").notNull().references(() => subagentRevisions.id, { onDelete: "restrict" }),
    source: text("source", { enum: ["primary_agent", "scheduler", "internal_workflow"] }).notNull(),
    parentSessionId: text("parent_session_id"),
    parentRunId: text("parent_run_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    task: text("task").notNull(),
    input: text("input", { mode: "json" }).$type<unknown>().notNull(),
    status: text("status", { enum: ["accepted", "running", "completed", "failed", "cancelled", "interrupted", "timed_out"] }).notNull().default("accepted"),
    runtimeSessionRef: text("runtime_session_ref"),
    lastEventSeq: integer("last_event_seq").notNull().default(0),
    result: text("result", { mode: "json" }).$type<SubagentInvocationResult>(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("subagent_invocations_source_idempotency_idx").on(table.source, table.parentRunId, table.idempotencyKey),
    index("subagent_invocations_status_created_idx").on(table.status, table.createdAt),
  ],
);

export interface LocalAgentDispatchMaterialRecord {
  id: string;
  kind: string;
  title: string;
  chars: number;
  truncated: boolean;
  agentOutput: boolean;
  sourceDispatchId: string | null;
}

/** slides 风格会话（无模版风格管线的跨轮次状态）。 */
export const slidesStyleSessions = sqliteTable(
  "slides_style_sessions",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    draftDocumentId: text("draft_document_id"),
    instruction: text("instruction").notNull().default(""),
    /** 用户累积反馈（「不要太蓝」等），逐条进入下轮生图提示词。 */
    feedback: text("feedback", { mode: "json" }).$type<string[]>().notNull().default([]),
    /** 候选纵览图（contentHash 寻址回源 /v1/materials/:hash）。 */
    overviewImages: text("overview_images", { mode: "json" })
      .$type<Array<{ contentHash: string; generation: number }>>()
      .notNull()
      .default([]),
    selectedImageHash: text("selected_image_hash"),
    styleParams: text("style_params", { mode: "json" }).$type<unknown>(),
    demoImageHash: text("demo_image_hash"),
    stage: text("stage", { enum: ["images_ready", "extracting", "card_ready", "confirmed"] }).notNull(),
    /** 第几次「不满意」重生成（提示词反馈累积层数）。 */
    generation: integer("generation").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("slides_style_sessions_room_idx").on(table.roomId, table.stage),
  ],
);

/** slides 正文配图会话（配图缺口的确认/过目两等待阶段的跨轮次状态）。 */
export const slidesPageImageSessions = sqliteTable(
  "slides_page_image_sessions",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    draftDocumentId: text("draft_document_id").notNull(),
    styleSessionId: text("style_session_id"),
    stage: text("stage", { enum: ["confirm", "review", "settling", "resolved"] }).notNull(),
    /** 第几轮重生成（单张重掷递增，前端凭它重开过目卡）。 */
    generation: integer("generation").notNull().default(1),
    /** arrange 全量落页方案（等待期间唯一事实来源，resume 不重排）。 */
    plan: text("plan", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /** 待配图页：pageIndex 指向 plan.pages 下标；rejected=过目打回（落页时剥图）。 */
    pages: text("pages", { mode: "json" })
      .$type<Array<{ pageIndex: number; title: string; imagePrompt: string; contentHash: string | null; rejected?: boolean }>>()
      .notNull()
      .default([]),
    /** 创建时从风格卡固化的调色板（重生成复用，避免跨存储回查）。 */
    stylePalette: text("style_palette", { mode: "json" })
      .$type<{ primary?: string; accent?: string; background?: string } | null>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("slides_page_image_sessions_draft_idx").on(table.roomId, table.draftDocumentId),
  ],
);

/** Durable generation progress; identity includes content, agent revisions and model configuration. */
export const slidesGenerationCheckpoints = sqliteTable("slides_generation_checkpoints", {
  key: text("key").primaryKey(),
  state: text("state", { mode: "json" })
    .$type<import("../../modules/subagents/slides-generation-checkpoints.js").SlidesGenerationCheckpoint>().notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** slides 编辑层 storyboard（M1 影子模式）：按草稿 + 内容 hash 存最近一次的压缩结果与验收报告。 */
export const slidesStoryboards = sqliteTable(
  "slides_storyboards",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    draftDocumentId: text("draft_document_id").notNull(),
    /** 用户确认后草稿内容 hash：同一草稿再编辑即视为新版本。 */
    draftHash: text("draft_hash").notNull(),
    /** storyboard/v2 全量 JSON（editor 输出）。 */
    storyboard: text("storyboard", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /** 网关确定性验收报告（errors/warnings/字数）。 */
    report: text("report", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("slides_storyboards_draft_idx").on(table.roomId, table.draftDocumentId),
  ],
);

/** 论文格式卡（thesis-format 管线）：一 Room 多卡，同 Room 内 (room_id, source_name) 唯一，重传同名模版即覆盖。 */
export const thesisFormatCards = sqliteTable(
  "thesis_format_cards",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id").notNull(),
    /** validate 后的 ThesisFormatCard 全量 JSON。 */
    formatCard: text("format_card", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /** 设为模版的库内文件（parseFromDisk 直传时为空）。 */
    sourceFileEntryId: text("source_file_entry_id"),
    sourceName: text("source_name").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("thesis_format_cards_room_source_idx").on(table.roomId, table.sourceName),
  ],
);

export const localAgentDispatches = sqliteTable(
  "local_agent_dispatches",
  {    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    parentRunId: text("parent_run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    displayName: text("display_name").notNull(),
    provider: text("provider").notNull(),
    assignment: text("assignment").notNull(),
    sharedGoal: text("shared_goal"),
    constraints: text("constraints", { mode: "json" }).$type<string[]>().notNull().default([]),
    materials: text("materials", { mode: "json" }).$type<LocalAgentDispatchMaterialRecord[]>().notNull().default([]),
    packageJson: text("package_json").notNull(),
    packageDigest: text("package_digest").notNull(),
    packageVersion: integer("package_version").notNull(),
    status: text("status", {
      enum: ["pending", "running", "completed", "failed", "cancelled", "timed_out"],
    }).notNull().default("pending"),
    resultText: text("result_text"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    subRunId: text("sub_run_id"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [
    index("local_agent_dispatches_parent_run_idx").on(table.parentRunId),
    index("local_agent_dispatches_session_created_idx").on(table.sessionId, table.createdAt),
  ],
);

export const subagentInvocationEvents = sqliteTable(
  "subagent_invocation_events",
  {
    id: text("id").primaryKey(),
    invocationId: text("invocation_id").notNull().references(() => subagentInvocations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payload: text("payload", { mode: "json" }).$type<unknown>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("subagent_invocation_events_invocation_seq_idx").on(table.invocationId, table.seq)],
);

// ═══════════════════ Writing style profile ═══════════════════
// docs/writing-style-profile-plan.zh-CN.md：统计层（管线产物）与用户指令层
// （用户手写）物理隔离——Worker/refresh/recompute 永不写 user_directives 表。

export const writingStyleSettings = sqliteTable("writing_style_settings", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  completionEnabled: integer("completion_enabled", { mode: "boolean" }).notNull().default(false),
  generationEnabled: integer("generation_enabled", { mode: "boolean" }).notNull().default(false),
  configVersion: integer("config_version").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const writingStyleDocumentSketches = sqliteTable(
  "writing_style_document_sketches",
  {
    documentId: text("document_id").primaryKey(),
    roomId: text("room_id").notNull(),
    sourceVersion: integer("source_version").notNull(),
    contentHash: text("content_hash").notNull(),
    origin: text("origin", { enum: ["user", "agent"] }).notNull().default("user"),
    excluded: integer("excluded", { mode: "boolean" }).notNull().default(false),
    charCount: integer("char_count").notNull().default(0),
    status: text("status", {
      enum: ["pending", "extracted", "failed", "skipped"],
    })
      .notNull()
      .default("pending"),
    statsJson: text("stats_json", { mode: "json" }).$type<Record<string, unknown>>(),
    truncated: integer("truncated", { mode: "boolean" }).notNull().default(false),
    attempts: integer("attempts").notNull().default(0),
    extractedAt: integer("extracted_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("writing_style_sketches_status_idx").on(table.status)],
);

export const writingStyleProfiles = sqliteTable("writing_style_profiles", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  profileVersion: integer("profile_version").notNull().default(0),
  statsJson: text("stats_json", { mode: "json" }).$type<Record<string, unknown>>(),
  qualitativeJson: text("qualitative_json", { mode: "json" }).$type<Record<string, unknown>>(),
  digestCompletion: text("digest_completion"),
  digestGeneration: text("digest_generation"),
  sampleDocumentCount: integer("sample_document_count").notNull().default(0),
  sampleCharCount: integer("sample_char_count").notNull().default(0),
  confidenceTier: text("confidence_tier", {
    enum: ["empty", "sparse", "established", "mature"],
  })
    .notNull()
    .default("empty"),
  lastRefreshedAt: integer("last_refreshed_at", { mode: "timestamp_ms" }),
  lastLlmAt: integer("last_llm_at", { mode: "timestamp_ms" }),
  llmMaterialCursor: text("llm_material_cursor"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 行为信号（方案 §4 扩展）：用户让 agent 改文档的原话、划词改写 instruction、
// 用户对 agent 输出的手改 diff。refresh 时只读回溯写入，与 sketches 平行。
export const writingStyleSignals = sqliteTable(  "writing_style_signals",
  {
    // 幂等键：`rw:{operationId}` / `edit:{operationId}` / `rev:{documentId}:{version}` / `rvw:{operationId}`
    id: text("id").primaryKey(),
    type: text("type", {
      enum: ["rewrite_instruction", "edit_instruction", "revision_delta", "review_decision", "completion_feedback"],
    })
      .notNull(),
    documentId: text("document_id"),
    roomId: text("room_id"),
    /** 指令类：用户原话（截断 400 字符）。 */
    instruction: text("instruction"),
    /** 指令类：表驱动归类结果（concise/formal/...；未命中为 null）。 */
    category: text("category"),
    /** revision_delta：agent 版本摘录（截断 600）。 */
    before: text("before"),
    /** revision_delta：用户改后摘录（截断 600）。 */
    after: text("after"),
    /** revision_delta：方向统计（lenDelta/sentenceLenDelta 等小 JSON）。 */
    deltaMeta: text("delta_meta", { mode: "json" }).$type<Record<string, number>>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("writing_style_signals_type_idx").on(table.type)],
);

// 协作轮洞察（写作风格 v2）：一轮文档协作安静收尾后，把该轮行为信号
// 蒸馏成偏好陈述待用户确认；pending=横幅待确认，snoozed=稍后（记忆页可
// 找回），confirmed=已并入画像（用户显式意图层，重生成时高优先进文本）。
export const writingStyleInsights = sqliteTable("writing_style_insights", {
  id: text("id").primaryKey(),
  /** 洞察正文：偏好陈述 2-4 条（LLM 蒸馏，失败回退规则式陈述），≤500 字。 */
  summary: text("summary").notNull(),
  /** 覆盖的行为信号 id 集（JSON 数组，溯源与防重用）。 */
  signalIds: text("signal_ids", { mode: "json" }).$type<string[]>(),
  status: text("status", {
    enum: ["pending", "snoozed", "confirmed"],
  })
    .notNull()
    .default("pending"),
  llmGenerated: integer("llm_generated", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
}, (table) => [index("writing_style_insights_status_idx").on(table.status)]);

// 风格画像正文：系统生成初稿、用户可直接在其上编辑（画像式）。
// userEdited = true 后 refresh 永不自动覆盖（编辑即接管）；generatedFromCursor
// 记录生成时语料指纹，用于"系统有新沉淀"提示与重新生成判断。
/**
 * 知识整理偏好（M3 习惯学习）：三段式，参照 writing_style_profiles +
 * 过滤规则双段。统计段为确定性可复现快照；洞察段由 LLM 修订式重写
 * （失败保旧）；用户偏好段编辑即接管，注入时优先于系统洞察。
 */
export const knowledgePreferences = sqliteTable("knowledge_preferences", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  statsJson: text("stats_json", { mode: "json" }).$type<Record<string, unknown>>(),
  insight: text("insight"),
  userPreference: text("user_preference").notNull().default(""),
  userEdited: integer("user_edited", { mode: "boolean" }).notNull().default(false),
  /** 洞察素材指纹（统计 JSON sha256）：不变则跳过 LLM 重写。 */
  llmMaterialCursor: text("llm_material_cursor"),
  lastRefreshedAt: integer("last_refreshed_at", { mode: "timestamp_ms" }),
  lastLlmAt: integer("last_llm_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** 学习总开关与注入开关分离（writing_style_settings 同款哲学）：关注入=行为回到 M2。 */
export const knowledgePreferenceSettings = sqliteTable("knowledge_preference_settings", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  learningEnabled: integer("learning_enabled", { mode: "boolean" }).notNull().default(true),
  injectionEnabled: integer("injection_enabled", { mode: "boolean" }).notNull().default(true),
  configVersion: integer("config_version").notNull().default(1),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const writingStyleUserContent = sqliteTable("writing_style_user_content", {
  ownerId: text("owner_id").primaryKey().default("local-user"),
  content: text("content").notNull().default(""),
  userEdited: integer("user_edited", { mode: "boolean" }).notNull().default(false),
  generatedFromCursor: text("generated_from_cursor"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * 统一搜索索引（PRD 0.2.0 §2.5）：每类内容一行，itemType+refId 即去重身份。
 * 元信息先行（status=meta_only），正文解析后经队列写入 FTS（status=indexed）。
 * FTS5 虚拟表 search_index_fts 由应用层维护，rowid 对齐本表 id 的 INTEGER 行号。
 */
export const searchIndex = sqliteTable(
  "search_index",
  {
    id: text("id").primaryKey(),
    itemType: text("item_type", {
      enum: ["file", "message", "room", "document", "export"],
    }).notNull(),
    refId: text("ref_id").notNull(),
    title: text("title").notNull(),
    bodyPreview: text("body_preview").notNull().default(""),
    sourceKind: text("source_kind"),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }),
    ingestedAt: integer("ingested_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    timeBasis: text("time_basis", { enum: ["occurred", "ingested"] }).notNull().default("ingested"),
    fileVersionId: text("file_version_id"),
    versionLabel: text("version_label"),
    /** itemType=message 时存所属会话 id（结果跳转用）；其余为 null。 */
    sessionId: text("session_id"),
    status: text("status", {
      enum: ["meta_only", "indexed", "failed"],
    })
      .notNull()
      .default("meta_only"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("search_index_item_ref_idx").on(table.itemType, table.refId),
    index("search_index_status_idx").on(table.status),
    index("search_index_item_type_idx").on(table.itemType),
  ],
);

/** 搜索索引与 Room 的多对多关联（筛选维度独立成表，改名/移出不触碰 FTS token）。 */
export const searchIndexRooms = sqliteTable(
  "search_index_rooms",
  {
    indexId: text("index_id").notNull(),
    roomId: text("room_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.indexId, table.roomId] }),
    index("search_index_rooms_room_idx").on(table.roomId),
  ],
);

/**
 * 外部 Agent 连接（PRD 0.2.0 第 7 章 L2.5）：Agent 连接页签发的持久凭证。
 * token 只存 sha256（tokenHash），创建/轮换时明文返回一次；status=paused
 * 拒绝校验但保留，revoked 终结。scopes 为能力 + Room 范围 + 回写位置的快照。
 */
export const agentConnections = sqliteTable(
  "agent_connections",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    tool: text("tool", {
      enum: ["claude-code", "cursor", "codex", "cherry-studio", "openclaw", "hermes", "generic"],
    }).notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<{
      roomIds: string[] | "all";
      capabilities: string[];
      writebackRoomId: string | null;
    }>().notNull(),
    status: text("status", { enum: ["active", "paused", "revoked"] }).notNull().default("active"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    exampleQueryAt: integer("example_query_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("agent_connections_token_hash_idx").on(table.tokenHash),
    index("agent_connections_status_idx").on(table.status),
  ],
);

/**
 * 外部 Agent 幂等提交（PRD 7.4 / A.3 提交键）：会话增量、结果文本、产物文件、
 * 来源引用与候选统一落此表，(connectionId, clientSubmissionId) 唯一去重，
 * 重试重放返回已存结果（duplicate）。items 保留原始载荷（含两链合并键：
 * 平台/线程/消息 ID + 内容），results 为逐项处理结果。
 */
export const agentSubmissions = sqliteTable(
  "agent_submissions",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id").notNull().references(() => agentConnections.id, { onDelete: "cascade" }),
    clientSubmissionId: text("client_submission_id").notNull(),
    items: text("items", { mode: "json" }).$type<unknown[]>().notNull(),
    status: text("status", {
      enum: ["received", "completed", "partial_failed", "rejected"],
    }).notNull().default("received"),
    results: text("results", { mode: "json" }).$type<unknown[] | null>(),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("agent_submissions_connection_client_idx").on(table.connectionId, table.clientSubmissionId),
    index("agent_submissions_recent_idx").on(table.connectionId, table.createdAt),
  ],
);

/** 外部 Agent 访问事件（PRD 7.5 调试页）：每次 MCP 调用/连接/提交一行，每连接保留最近 200 条。 */
export const agentAccessEvents = sqliteTable(
  "agent_access_events",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id").notNull().references(() => agentConnections.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["call", "connect", "submit"] }).notNull(),
    tool: text("tool"),
    status: text("status").notNull(),
    durationMs: integer("duration_ms"),
    detail: text("detail", { mode: "json" }).$type<Record<string, unknown> | null>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("agent_access_events_recent_idx").on(table.connectionId, table.createdAt)],
);

export const projectCloudMounts = sqliteTable(
  "project_cloud_mounts",
  {
    /** FA 项目编号（fa_projects.id）：一个项目一条挂载，改挂即覆盖。 */
    projectId: text("project_id").primaryKey(),
    drivePath: text("drive_path").notNull(),
    mountedAt: integer("mounted_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
);

