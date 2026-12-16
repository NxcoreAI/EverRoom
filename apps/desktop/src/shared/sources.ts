export type DataSourceStatus = 'connected' | 'syncing' | 'paused' | 'disconnected' | 'error'
export type DataSourceKind = 'local-folder' | 'obsidian-vault' | 'web-page' | 'github' | 'feishu' | 'google-docs' | 'notion'
export type SourceFileStatus =
  | 'added'
  | 'updated'
  | 'renamed'
  | 'moved'
  | 'restored'
  | 'unchanged'
  | 'missing'
  | 'error'
export type EvidenceParseStatus = 'pending' | 'running' | 'success' | 'failed' | 'unsupported'

import type {
  AgentEvent,
  AgentAttachmentReference,
  AgentUsageRange,
  AgentUsageSnapshot,
  PendingAgentIntent,
  AgentRun,
  AgentStatusSnapshot,
  AgentSession,
  AgentSessionLink,
  AgentSessionSnapshot,
  AgentSocketFrame,
  ContextRoomSnapshot,
  ContextRoomSnapshotItem,
  CreateContextRoomInput,
  CreateContextRoomResult,
  RoomDuplicateCandidate,
  RoomDuplicateCandidateStatus,
  RoomDuplicateCheckInput,
  RoomDuplicateCheckResult,
  RoomAppliedEntitiesResult,
  RoomOverviewProjection,
  MovedRoomDocument,
  MoveRoomDocumentsResult,
  RoomMergeOperation,
  RoomMergePreview,
  RoomMail,
  SubagentInvocation,
  CreateAgentSessionInput,
  CreateAgentSessionLinkInput,
  DocumentEventFrame,
  DocumentOperation,
  DocumentOperationCommandInput,
  DocumentOperationCommandResult,
  DocumentOperationStatus,
  DocumentOperationSummary,
  DocumentBlockList,
  DocumentBlockBacklinkList,
  DocumentOverviewView,
  DocumentSectionPreviewInput,
  DocumentSectionPreviewResult,
  DocumentVersionSummary,
  DocumentVersionListOptions,
  DocumentVersionSnapshot,
  DocumentDiffResult,
  ImportRoomDocumentInput,
  RoomDocument,
  ResolveDocumentBlockReferencesInput,
  ResolveDocumentBlockReferencesResult,
  SaveRoomDocumentInput,
  SaveContextRoomSnapshotInput,
  StartAgentRunInput,
  SubmitPendingAgentIntentInput,
  StartDocumentOperationInput,
  UpdateAgentSessionInput,
  AgentDocumentExportMode,
  AgentDocumentExportRunView,
  AgentDocumentExportTarget,
  DocumentImportCommentDiffSummary,
  DocumentImportBatchMode,
  DocumentImportBatchView,
  DocumentImportHistoryEntry,
  DocumentImportRunView,
  ExternalDocumentCommentView,
  ExternalDocumentListResponse,
  ExternalDocumentPreview,
  ExternalDocumentProvider,
  ExternalDocumentSearchResponse,
  ImportCandidateDiffView,
  AgentPermissionMode,
  AgentPermissionModeState,
} from '@nxcore/agent-contract'
import type { BrowserExtensionMessage, BrowserExtensionStatus } from './browser-extension'
import type { ObsidianVaultApi } from './obsidian'
import type { OfficeAgentAskEvent, OfficeAgentFileEvent, OfficeAskAnchor, OfficeAskQueueActionEvent } from './office'
import type {
  AgentAuthEnvironmentStatus,
  AgentAuthEventFrame,
  AgentAuthStartInput,
  DesktopAgentAuthChallenge,
} from './agent-auth'
import type { LocalAgentAcpAdapterInfo, LocalAgentAdapterInstallResult, LocalAgentDispatchDetail, LocalAgentHistoryImportResult, LocalAgentInstallation, LocalAgentWorkspaceBinding } from './local-agents'

export interface LocalAgentAdapterCheck {
  agentId: string
  provider: string
  displayName: string
  adapter: LocalAgentAcpAdapterInfo
}
import type { MigrationApi } from './migrations'
import type { BrowserExtensionClipperCapture, BrowserExtensionClipperListInput, BrowserExtensionClipperListResult } from './browser-extension'
import type {
  CreateRealityEventInput,
  FinishRealityCaptureInput,
  MarkRealityEventInput,
  RealityEvent,
  RealityInsights,
  RealityTag,
  RealityEventStatus,
  RealitySocketFrame,
  UpdateRealityTranscriptInput,
} from '@nxcore/reality-contract'
import type {
  ConnectorAuthorizationAttempt,
  ConnectorConnection,
  ConnectorJsonRecord,
  ConnectorProvidersResponse,
  ConnectorRemoteAccount,
  ConnectorStatus,
  MailMessage,
  SyncMode,
  SyncRun,
  SyncScope,
  WikiDocumentPreview,
  WikiDocumentSummary,
} from '@nxcore/connector-contract'
export type {
  ConnectorProviderSummary,
  ConnectorProvidersResponse,
} from '@nxcore/connector-contract'
import type {
  EmergenceProjectionResultDto,
  EmergenceRequest,
  RouteMindmapActionInput,
  RouteMindmapStatusDto,
  KnowledgeAttachInput,
  KnowledgeAttachResult,
  KnowledgeDecisionDto,
  KnowledgeEntityDetailDto,
  KnowledgeEntityDto,
  KnowledgeEntityStatus,
  KnowledgeFileDto,
  KnowledgeFileUploadResult,
  KnowledgeRuleDto,
  KnowledgeRoomContextDto,
  KnowledgeRoomGraphDto,
  KnowledgeRoomDto,
  KnowledgeRoomProposalDto,
  KnowledgeRoomRelationDto,
  KnowledgeRoomRelationVisibility,
  KnowledgePreferencesDto,
  KnowledgeRouteStatusDto,
  CreateKnowledgeRoomRelationInput,
  UpdateKnowledgeRoomRelationInput,
  KnowledgeUnmatchedItemDto,
  KnowledgeWikiDto,
  KnowledgeWikiGraphDto,
  KnowledgeWikiPagesResultDto,
} from './knowledge'
import type { DesktopLocale } from './i18n/desktop'
import type {
  AgentNotificationTarget,
  CloudAgentMessagePage,
  CloudAgentSessionSummary,
  NotificationPreferences,
} from './notifications'

export interface LocalDocumentComment {
  id: string
  parentId: string | null
  blockId: string | null
  quotedText: string | null
  body: string
  authorName: string
  resolved: boolean
  createdAt: string
  updatedAt: string
}

export interface EvidenceBlock {
  id: string
  kind: 'heading' | 'paragraph'
  ordinal: number
  parentId: string | null
  headingLevel: number | null
  headingPath: string[]
  pageNumber: number | null
  startLine: number
  endLine: number
  startOffset: number
  endOffset: number
  text: string
  contentHash: string
}

export interface EvidenceDocument {
  sourceId: string
  fileId: string
  versionId: string
  fileName: string
  relativePath: string
  extension: string
  modifiedAt: string
  contentHash: string
  exists: boolean
  status: EvidenceParseStatus
  parser: string | null
  error: string | null
  parsedAt: string | null
  blocks: EvidenceBlock[]
}

export interface EvidenceSearchResult extends EvidenceBlock {
  sourceId: string
  sourceName: string
  fileId: string
  fileName: string
  relativePath: string
  versionId: string
  modifiedAt: string
}

export interface SourceFileSummary {
  id: string
  name: string
  relativePath: string
  previousRelativePath: string | null
  originalPath: string
  extension: string
  size: number
  modifiedAt: string
  exists: boolean
  status: SourceFileStatus
  changedAt: string
  versionCount: number
  contentHash: string | null
  lastSeenAt: string
  parseStatus: EvidenceParseStatus
  evidenceCount: number
}

export interface MarkdownPreview {
  fileName: string
  relativePath: string
  modifiedAt: string
  content: string
}

export interface DataSourceSummary {
  id: string
  kind: DataSourceKind
  name: string
  rootPath: string
  status: DataSourceStatus
  fileCount: number
  versionCount: number
  totalBytes: number
  lastSyncedAt: string | null
  lastError: string | null
  createdAt: string
}

export interface SyncResult {
  source: DataSourceSummary
  discovered: number
  added: number
  updated: number
  moved: number
  unchanged: number
  removed: number
  failed: number
}

export type DefaultLocalFolder = 'documents' | 'desktop'

export interface DefaultLocalFolderStatus {
  folder: DefaultLocalFolder
  connected: boolean
}

export interface DefaultLocalFolderConnectionResult {
  folder: DefaultLocalFolder
  connected: boolean
  error?: string
}

export interface SourceChangeEvent {
  sourceId: string
  filesChanged: boolean
  deletion?: {
    stage: 'queued' | 'waiting' | 'database' | 'objects' | 'completed' | 'failed'
    percent: number
    message: string
  }
}

export type GatewayState = 'starting' | 'ready' | 'stopped' | 'error'

export interface GatewayStatus {
  state: GatewayState
  pid: number | null
  baseUrl: string | null
  version: string | null
  message: string | null
}

export type AsrJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface AsrSegment {
  text: string
  beginTime: number
  endTime: number
  speakerId: number | string | null
  speakerName?: string | null
}

export interface AsrResult {
  transcript: string
  segments: AsrSegment[]
  insights?: RealityInsights
}

export interface AsrJob {
  id: string
  source: 'local' | 'saas'
  provider: string
  status: AsrJobStatus
  fileName: string
  languageHints: string[]
  diarizationEnabled: boolean
  contextPrompt: string
  result: AsrResult | null
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateAsrJobInput {
  filePath: string
  mode: 'local' | 'cloud'
  recordingId?: string
  durationMs?: number
  retryToken?: string
  languageHints?: string[]
  diarizationEnabled: boolean
  contextPrompt?: string
}

/** 本机 FA 数据的账号归属：归哪个账号、现在能不能用。见 gateway fa-data/ownership.ts。 */
export interface FaDataOwnership {
  /** fresh 全新库；unclaimed 有数据还没记归属；mine 就是当前账号；other 别的账号；login-required 没登录。 */
  state: 'fresh' | 'unclaimed' | 'mine' | 'other' | 'login-required'
  ownerUserId: string | null
  userId: string | null
  canUse: boolean
}

export interface CloudAccountStatus {
  authenticated: boolean
  apiBaseUrl: string
  /** 已保存登录凭据但网络原因无法验证（≠ 未登录）：UI 应提示网络问题并提供
   *  重试，而不是把用户踹回登录页。null/缺省 = 无此情况。 */
  authBlocked?: 'network' | null
  user?: { id:string;tenantId:string;email?:string|null;phone?:string|null;name?:string }
  device?: { id:string;name?:string;platform?:string }
  subscription?: {
    status: string
    planCode: string
    planName: string
    periodStart: string
    periodEnd: string
    quotaSeconds: number
    usedSeconds: number
    remainingSeconds: number
  }
  registration?: {
    accountCreated: boolean
    invitationApplied: boolean
    invitationRejected?: 'pro_plan_active'
  }
  /** 设备额度已满时的准入挑战：renderer 展示设备列表并选择替换。 */
  admission?: {
    reason: string
    maxDevices: number
    admissionToken: string
    expiresAt: string
    devices: CloudDevice[]
  }
  /** 团队：登录人是哪个团队、什么角色、还有几个空位。FA 接口读不到时整组缺省，界面不显示。 */
  team?: {
    tenantId: string
    name: string
    role: 'user' | 'admin' | 'super_admin'
    activeCount: number
    /** 套餐设了席位上限时是数字；不限是 null。 */
    seatLimit: number | null
    planName: string | null
    /** 套餐到期日（ISO）。 */
    planEnd: string | null
  }
  /** 管理员设的初始密码还没改过：登录后要先改密。 */
  mustChangePassword?: boolean
}

export interface CloudDevice {
  id: string
  name: string
  platform: string
  appVersion?: string | null
  connectionStatus?: 'online' | 'offline'
  lastSeenAt: string
  createdAt?: string
}

/** 中转额度视图（`GET /app/ai-gateway/status`，按订阅周期开窗）。 */
export interface AiGatewayStatus {
  configured: boolean
  subscriptionStatus: string | null
  llmCredits: number | null
  usedCredits: number
  remainingCredits: number
  periodEnd: string | null
}

/** LLM 额度换算：new-api 原生 quota 单位 ↔ 美元（QuotaPerUnit 默认 500000 = $1）。 */
export const QUOTA_PER_USD = 500000

export function formatLlmUsd(quota: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(quota / QUOTA_PER_USD)
}

export type AiRelayKeeperEventType = 'quota-exhausted' | 'session-activated'

/** 扫码登录 renderer 可见的展示信息（二维码载荷要素，无桌面交换凭证）。 */
export interface QrLoginPresentation {
  qrLoginSessionId: string
  qrScanToken: string
  /** 主进程组装好的完整二维码 JSON 载荷（origin 为主进程真实 SaaS 源）。 */
  qrPayload: string
  confirmationCode: string
  expiresAt: string
  status: 'pending_scan'
}

export type QrLoginStatusPayload =
  | { status: 'pending_scan'; expiresAt: string }
  | { status: 'scanned'; expiresAt: string; confirmationCode: string }
  | {
      status: 'confirmed'
      expiresAt: string
      confirmationCode: string
      account: { userId: string; displayName: string; identifierHint: string | null }
    }
  | { status: 'rejected' | 'cancelled' | 'expired' | 'exchanged' }

export type KeyringDeviceStatus = 'unregistered' | 'pending' | 'ready'

export interface AccountKeyringStatus {
  enabled: boolean
  reason?: string
  initialized: boolean
  umkId: string | null
  activeVersion: number | null
  deviceStatus: KeyringDeviceStatus
  verificationCode: string | null
}

export interface PrivateTranscriptionRecord {
  recordId: string
  revision: number
  createdAt: string
  updatedAt: string
  transcript: string
  segments: AsrSegment[]
  metadata?: Record<string, unknown>
}

export interface PrivateTranscriptionSyncResult {
  status: AccountKeyringStatus
  cursor: number
  synced: number
  removed: number
  records: PrivateTranscriptionRecord[]
}

export interface PrivateTranscriptionSyncCompletedEvent {
  completedAt: string
}
export interface SyncedPrivateAudioAsset {
  id: string
  recordingId: string
  eventId?: string
  sequence?: number
  mimeType: string
  status: string
}

export type CloudOidcProvider = 'apple' | 'google'

/**
 * 用户取消 OIDC 登录时主进程 reject 的固定文案。
 * preload 据此跳过全局错误上报，renderer 据此区分「取消」与「失败」——
 * 跨 IPC 只有 message 字符串可携带语义，故以常量共享三处判定。
 */
export const OIDC_LOGIN_CANCELLED_MESSAGE = '登录已取消。'

export interface DesktopRequestError {
  channel: string
  message: string
  title?: string
  severity?: 'error' | 'notice'
  action?: 'open-microphone-settings' | 'open-system-audio-settings'
  actionLabel?: string
}

export type WindowScreenshotResult =
  | {
      ok: true
      filePath: string
      fileName: string
      width: number
      height: number
      bytes: number
      capturedAt: string
      perceptualHash?: string
    }
  | {
      ok: false
      code: 'window-unavailable' | 'permission-denied' | 'capture-failed' | 'save-failed'
      message: string
    }


export interface ScreenMemorySettingsDto {
  enabled: boolean
  paused: boolean
  scopeMode: 'all' | 'allowlist'
  allowedApps: string[]
  excludedApps: string[]
}

export interface ScreenMemorySchedulerStatusDto {
  running: boolean
  permission: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'
  helperAvailable: boolean
  paused: boolean
  enabled: boolean
  currentBundleId: string | null
  currentAppName: string | null
  openIntervalSince: string | null
  currentKeyframes: number
  heartbeatMs: number
  lastBeatAt: string | null
  lastError: string | null
}

export interface ScreenMemoryStatusDto extends ScreenMemorySchedulerStatusDto {
  directory: string
  deviceReady: ScreenMemoryDeviceReadinessDto
}

export interface ScreenMemoryKeyframeDto {
  id: string
  capturedAt: string
  imagePath: string
  imageBytes: number
  perceptualHash: string | null
  width: number | null
  height: number | null
  lineCount: number
  elapsedMs: number | null
}

export interface ScreenMemoryIntervalDto {
  id: string
  bundleId: string
  appName: string
  windowTitle: string | null
  title: string
  startedAt: string
  endedAt: string
  endReason: string
  keyframeCount: number
  textLines: string[]
  summaryStatus: 'pending' | 'processing' | 'ready' | 'waiting' | 'failed'
  summary: string | null
  summaryKeyPoints: string[]
  userEdited: boolean
  keyframes?: ScreenMemoryKeyframeDto[]
}

export interface ScreenMemorySearchQuery {
  q: string
  bundleId?: string
  from?: string
  to?: string
  limit?: number
}

export interface ScreenMemoryListQuery {
  from?: string
  to?: string
  bundleId?: string
  summaryStatus?: string
  limit?: number
  offset?: number
}

export interface ScreenMemoryStatsDto {
  intervals: number
  keyframes: number
  pendingSummaries: number
  summariesToday: number
  dailySummaryCap: number
  dispatchAllowed: boolean
}

export interface ScreenMemoryStorageDto {
  imagesBytes: number
}

export interface ScreenMemoryDeviceReadinessDto {
  archOk: boolean
  memoryOk: boolean
  diskOk: boolean
}

export interface ScreenMemoryBackfillSummaryDto {
  processed: number
  intervals: number
  keyframes: number
}

export interface ScreenMemoryFrontmostDto {
  bundleId: string | null
  appName: string | null
  pid: number | null
  windowTitle: string | null
}

export interface WindowScreenshotStatus {
  enabled: boolean
  intervalMs: number
  permission: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'
  lastResult: WindowScreenshotResult | null
}

export interface PerceptionSettings {
  captureEnabled: boolean
  captureIntervalSeconds: number
  onlineVlmEnabled: boolean
  configVersion: number
  updatedAt: string
}

export interface RuntimeConfigSnapshot {
  config: Record<string, unknown>
  /** user 源原始 payload（脱敏后）；从未保存过自定义配置时为 null。 */
  userConfig: Record<string, unknown> | null
  source: 'user' | 'default'
  selectedSource: 'user' | 'default'
  availableSources: Array<'user' | 'default'>
  configVersion: number
  updatedAt: string
  webSearchCredential?: {
    configured: boolean
    source: 'user' | 'env' | 'none'
  }
  /** primary AI 四要素（provider/model/baseUrl/apiKey）是否已填写（占位空串视为未配置）。 */
  primaryConfigured?: boolean
}

/** gateway 侧两种密钥占位值：快照 redact() 的 "********" 与响应序列化器的 "[REDACTED]"。 */
export const RUNTIME_CONFIG_SECRET_MASKS = ['********', '[REDACTED]'] as const

/**
 * 值是否为脱敏占位。派生托管子进程 env 时掩码等同缺失：注入占位串
 * 子进程能正常起服务、随后每个上游请求静默 401；宁可整套不注入，让它明确报「未配置」。
 */
export function isMaskedRuntimeConfigSecret(value: unknown): boolean {
  return typeof value === 'string' && (RUNTIME_CONFIG_SECRET_MASKS as readonly string[]).includes(value.trim())
}

export interface RuntimeConfigTestResult {
  valid: boolean
  error?: string
  /** knowledge.embedding 四要素齐全时才返回的 /embeddings 连通测试结果。 */
  embedding?: {
    valid: boolean
    error?: string
    /** 成功时的向量维度(MemoryCore TDAI_EMBEDDING_DIMENSIONS 注入用)。 */
    dimensions?: number
  }
  /** vlm 四要素齐全时才返回的 chat/completions 连通测试结果。 */
  vlm?: {
    valid: boolean
    error?: string
  }
}

export type PerceptionNodeKind = 'audio' | 'screenshot' | 'photo' | 'document' | 'file'
export type VisualPerceptionStatus = 'disabled' | 'pending' | 'processing' | 'ready' | 'failed'

export interface PerceptionNode {
  id: string
  kind: PerceptionNodeKind
  startAt: string
  endAt: string
  title: string
  summary: string
  status: string
  eventType: string | null
  tags: string[]
  keyPoints: string[]
  insightTags: RealityTag[]
  confidence: number | null
  model: string | null
  error: string | null
  sampleCount: number
  mediaFileId: string | null
}

export interface VisualObservation {
  id: string
  nodeId: string
  fileId: string
  kind: 'screenshot' | 'photo'
  capturedAt: string
  perceptualHash: string | null
  width: number | null
  height: number | null
  createdAt: string
}

export interface PerceptionNodeDetail extends PerceptionNode {
  observations?: VisualObservation[]
}

export interface PerceptionNodeQuery {
  from?: string
  to?: string
  kind?: PerceptionNodeKind
  status?: string
}

export interface DiarySettings {
  ownerId: string
  enabled: boolean
  localTime: string
  timezone: string
  enabledFrom: string | null
  nextRunAt: string | null
  configVersion: number
  createdAt: string
  updatedAt: string
}

export interface AgentScheduledTask {
  id: string
  agentId: string
  name: string
  description: string
  prompt?: string
  builtin: boolean
  enabled: boolean
  scheduleType: 'daily'
  localTime: string
  timezone: string
  nextRunAt: string | null
  lastRunAt: string | null
  lastStatus: 'pending' | 'running' | 'completed' | 'failed' | null
  lastError: string | null
  configVersion: number
}

export type DiaryRunStatus = 'pending' | 'running' | 'completed' | 'failed'

export interface DiaryRun {
  id: string
  date: string
  trigger: 'scheduled' | 'catch_up' | 'manual' | 'refresh'
  status: DiaryRunStatus
  attempt: number
  error: string | null
  versionId: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export interface DiaryContent {
  headline: string
  summary: string
  reflection: string
  range: { start: string; end: string }
  events: Array<{
    time: string
    endTime?: string
    title: string
    summary: string
    sourceRefs: string[]
    tags?: string[]
  }>
  closing: string
}

export interface DiaryDayDetails {
  day: {
    date: string
    status: 'pending' | 'generating' | 'ready' | 'stale' | 'failed'
    eventCount: number
    lastError: string | null
  }
  currentVersion: {
    id: string
    date: string
    version: number
    content: DiaryContent
    agentModel: string | null
    createdAt: string
  } | null
  sources: Array<{
    sourceId: string
    sourceKind: string
    occurredAt: string
    endedAt: string | null
    timeBasis: string
    evidenceSummary: string
    assetFileId: string | null
    assetKind: 'document' | 'screenshot' | 'photo' | 'audio' | 'other' | null
    mime: string | null
    documentId?: string | null
    roomId?: string | null
    realityEventId?: string | null
  }>
}

export interface ExportDocumentPdfInput {
  fileName: string
  title: string
  html: string
}

export type ExportDocumentPdfResult =
  | { canceled: true }
  | { canceled: false; filePath: string; fileName: string }

export type DocumentImageMimeType =
  | 'image/avif'
  | 'image/gif'
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'

export interface StoreDocumentImageInput {
  fileName: string
  mimeType: DocumentImageMimeType
  bytes: ArrayBuffer
}

export interface StoredDocumentImage {
  assetId: string
  src: string
  mimeType: DocumentImageMimeType
  bytes: number
}

export interface DesktopDiagnosticLogInput {
  module: string
  level: 'info' | 'warn' | 'error'
  event: Record<string, unknown>
}

export interface NangoRuntimeStatus {
  state: 'starting' | 'ready' | 'error' | 'disabled'
  message: string | null
}

export interface OfficeWorkspaceBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 内嵌 Office 预览的实例类型（genoffice docs / sheets / slides / pdf 运行时）。 */
export type OfficePreviewKind = 'docx' | 'spreadsheet' | 'slides' | 'pdf' | 'markdown'

/** 顶栏 Office 预览标签（对齐 ContextRoomWorkspaceTab 的标签形状）。 */
export interface OfficePreviewTab {
  id: string
  title: string
  kind: OfficePreviewKind
}

/**
 * 主进程主动发起的预览：实例已经在主进程建好（例：排版面板点 👁 预览模版原文件），
 * 渲染端只需要开一个顶栏标签并激活它。
 *
 * 少了这条通知，实例的 WebContentsView 会一直是 setVisible(false)：没人开标签、
 * 没人上报矩形、没人调 setActiveInstance，用户看到的就是「点了预览完全没反应」。
 */
export interface OfficePreviewRequest {
  instanceId: string
  title: string
  kind: OfficePreviewKind
}

/** 主进程 → 主窗口渲染端：请把已建好的预览实例显示出来。 */
export const OFFICE_PREVIEW_REQUEST_CHANNEL = 'office:preview-request'

/** 内嵌 Office 预览的文件名分流（主进程白名单与渲染端入口共用；旧格式经 LibreOffice 转换后同样内嵌）。 */
export function officePreviewKindForFileName(fileName: string): OfficePreviewKind | null {
  const dot = fileName.lastIndexOf('.')
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : ''
  if (extension === '.docx' || extension === '.doc') return 'docx'
  if (extension === '.pptx' || extension === '.ppt') return 'slides'
  if (extension === '.xlsx' || extension === '.xlsm' || extension === '.xls') return 'spreadsheet'
  if (extension === '.pdf') return 'pdf'
  if (extension === '.md' || extension === '.markdown') return 'markdown'
  return null
}

/** 产物库认可的 Room 文件来源：Agent 生成 + 用户导入的 Office 产物（其余 sourceKind 归资料）。 */
export const ROOM_ARTIFACT_SOURCE_KINDS = ['agent-generated', 'artifact-imported'] as const

export function isRoomArtifactSourceKind(sourceKind: string | null | undefined): boolean {
  return sourceKind === 'agent-generated' || sourceKind === 'artifact-imported'
}

/** 产物库导入的 Office 扩展名（内嵌预览/编辑覆盖的格式；PDF 走资料导入，不在此列）。 */
export const ARTIFACT_IMPORT_EXTENSIONS = [
  '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsm', '.xlsx',
] as const

export function isArtifactImportFileName(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.')
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : ''
  return (ARTIFACT_IMPORT_EXTENSIONS as readonly string[]).includes(extension)
}

/** Context Room 子 Agent（划词改写）dispatch 入参，见 gateway /v1/context-rooms/selection-rewrite。 */
export interface RoomAgentSelectionRewriteInput {
  roomId?: string
  documentName?: string
  selectedText: string
  instruction?: string
  contextBefore?: string
  contextAfter?: string
  blockType?: string
  responseLanguage?: string
}

/** Room 本地日程/待办（agent/用户创建，非第三方数据）的对外形状。 */
export interface RoomLocalAction {
  id: string
  roomId: string
  kind: 'task' | 'schedule'
  title: string
  notes: string | null
  status: string | null
  priority: string | null
  dueAt: string | null
  startedAt: string | null
  endAt: string | null
  allDay: boolean
  location: string | null
  completedAt: string | null
  createdBy: 'agent' | 'user'
  createdAt: string
  updatedAt: string
}

/** 本地日程/待办写操作的返回：新行 + 重建后的总览投影（面板据此刷新）。 */
export interface RoomLocalActionResult {
  action: RoomLocalAction
  overview: RoomOverviewProjection
}

/** Agent 审批表态：bash 命令审批三态。 */
export type AgentApprovalDecision =
  | 'approved'
  | 'approved_session'
  | 'denied'

export interface NxcoreDesktopApi {
  platform: string
  app: {
    clearUserData(): Promise<void>
  }
  updater: {
    /** 当前版本、渠道与安装标识（诊断/白名单登记用） */
    getStatus(): Promise<{ version: string; channel: 'stable' | 'nightly' | 'fa'; installId: string; supported: boolean; lastError: string | null; hasFeed?: boolean }>
    /** 手动检查更新：update-found=有新版正在后台下载（完成后弹窗）；no-update=已是最新 */
    checkNow(): Promise<'update-found' | 'no-update' | 'busy' | 'error'>
    /** 订阅下载进度（percent 0-100、bytesPerSecond），返回取消函数 */
    onProgress(listener: (progress: { percent: number; bytesPerSecond: number }) => void): () => void
    /** 订阅下载完成（version），返回取消函数 */
    onDownloaded(listener: (info: { version: string }) => void): () => void
    /** 订阅更新链路错误（检查/下载/校验/安装失败），返回取消函数 */
    onError(listener: (payload: { message: string }) => void): () => void
  }
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    getState(): Promise<{ maximized: boolean }>
    onMaximizedChange(listener: (maximized: boolean) => void): () => void
  }
  office: {
    /** 激活指定 Office 预览实例并隐藏其余实例；null = 全部隐藏（标签仍保留）。 */
    setActiveInstance(id: string | null): Promise<void>
    /** 关闭并销毁一个预览实例（标签关闭时调用）。 */
    /** 关闭预览实例；false = 可编辑实例在脏关闭守卫里被取消（保留标签）。 */
    closeInstance(id: string): Promise<boolean>
    setWorkspaceBounds(bounds: OfficeWorkspaceBounds): void
    /** 极简模式：收起该实例编辑器自己的操作栏（Ribbon、状态栏等），只留正文。 */
    setChromeHidden(id: string, hidden: boolean): void
    /** 资料页预览：把悬浮返回按钮摆到内容区里这块位置（相对窗口内容区的 CSS 像素）。 */
    showFloatBack(rect: OfficeWorkspaceBounds): void
    hideFloatBack(): void
    /** 悬浮按钮条上的极简开关：切换当前预览实例编辑器操作栏的显隐。 */
    floatBackToggleChrome(): void
    /** 悬浮返回按钮窗里按了返回：告诉主窗口收起预览。 */
    closeFloatBack(): void
    /** 主窗口侧：给按钮窗发的唯一一条消息。 */
    onFloatBackClose(listener: () => void): () => void
    /** 主进程主动打开的预览实例（渲染端负责开标签并激活；如排版面板预览模版原文件）。 */
    onPreviewRequest(listener: (request: OfficePreviewRequest) => void): () => void
    /** Agent 生成 Office 文件的进度/完成事件（完成带 fileId 用于自动打开预览）。 */
    onAgentFile(listener: (event: OfficeAgentFileEvent) => void): () => void
    /** slides/Word/Excel/PDF「AI 修改」弹层转发事件（切到对应 Room 并自动发送注入消息）。 */
    onAgentAsk(listener: (event: OfficeAgentAskEvent) => void): () => void
    /** 批注队列快照：渲染层（队列事实）→ 主进程 → 对应文件的编辑器视图（文档内锚点）。 */
    syncAskQueue(input: {
      fileId: string
      items: Array<{
        id: string
        instruction: string
        excerpt?: string
        /** 各格式自己的定位字段（Word 块索引 / Excel 区域 / PPT 元素 / PDF 页面 quads）。 */
        anchor?: OfficeAskAnchor
      }>
    }): void
    /** 文档内批注面板动作（全部发送 / 移除 / 改写一条）→ 渲染层队列事实。 */
    onAskQueueAction(listener: (event: OfficeAskQueueActionEvent) => void): () => void
    /** Agent 改写后实例被重开：重新挂一次视口，把新原生视图的矩形上报给主进程。 */
    onInstanceReloaded(listener: (event: { id: string; kind: OfficePreviewKind }) => void): () => void
  }
  locale: {
    system: string
    getSystem(): Promise<string>
    set(locale: DesktopLocale): void
  }
  clipboard: {
    writeText(text: string): Promise<void>
  }
  errors: {
    onRequestError(listener: (error: DesktopRequestError) => void): () => void
    report(error: DesktopRequestError): void
  }
  diagnostics?: {
    log(input: DesktopDiagnosticLogInput): void
  }
  gateway: {
    status(): Promise<GatewayStatus>
  }
  migrations: MigrationApi
  browserExtension: {
    status(): Promise<BrowserExtensionStatus>
    install(): Promise<BrowserExtensionStatus>
    openDirectory(): Promise<void>
    openBrowserPage(): Promise<void>
    createPairing(): Promise<BrowserExtensionStatus>
    revoke(): Promise<BrowserExtensionStatus>
    onStatus(listener: (status: BrowserExtensionStatus) => void): () => void
    onMessage(listener: (message: BrowserExtensionMessage) => void): () => void
  }
  runtimeConfig: {
    get(): Promise<RuntimeConfigSnapshot>
    saveUser(input: unknown): Promise<RuntimeConfigSnapshot>
    clearUser(): Promise<RuntimeConfigSnapshot>
    relayReady(): Promise<RuntimeConfigSnapshot | null>
    selectSource(source: 'user' | 'default'): Promise<RuntimeConfigSnapshot | undefined>
    test(): Promise<RuntimeConfigTestResult>
  }
  nangoConnector: {
    runtimeStatus(): Promise<NangoRuntimeStatus>
    status(): Promise<ConnectorStatus>
    providers(): Promise<ConnectorProvidersResponse>
    /** SaaS 已配置 OAuth 的 provider 名单；null = 不可用（未登录/旧主进程），渲染层回落注册表全量。 */
    oauthConfigs?(): Promise<string[] | null>
    startAuthorization(provider: string): Promise<ConnectorAuthorizationAttempt>
    authorizationStatus(id: string): Promise<ConnectorAuthorizationAttempt>
    /** 远端 oo 租户的活跃旧授权探测（saas 模式；local/无会话返回 null）——重连弹窗选择用。 */
    remoteAccount(provider: string): Promise<ConnectorRemoteAccount | null>
    registerConnection(input: { provider: string; service: string; connectionName: string; filters?: Record<string, unknown> }): Promise<ConnectorConnection>
    createWebcalSubscription(url: string): Promise<ConnectorConnection>
    disableConnection(id: string): Promise<void>
    enableConnection(id: string): Promise<void>
    purgeConnection(id: string): Promise<void>
    triggerSync(id: string, mode: SyncMode): Promise<SyncRun>
    cancelRun(id: string): Promise<SyncRun>
    scopes(connectionId?: string): Promise<SyncScope[]>
    runs(connectionId?: string): Promise<SyncRun[]>
    mail(query?: { connectionId?: string; scopeId?: string; search?: string; limit?: number; cursor?: string }): Promise<MailMessage[]>
    documents(connectionId: string): Promise<WikiDocumentSummary[]>
    document(connectionId: string, documentId: string): Promise<WikiDocumentPreview>
    records(connectionId: string, type: 'mail' | 'calendar'): Promise<ConnectorJsonRecord[]>
    recordTotals(connectionId: string): Promise<{ mail: number; calendar: number }>
  }
  cliConnector: {
    openConsole(): Promise<void>
    /** 发起 provider OAuth（由 SaaS 代发起），返回授权页 URL 并由主进程打开。 */
    startAuthorization(service: string): Promise<{ authorizationUrl: string }>
  }
  agentAuth: {
    status(): Promise<AgentAuthEnvironmentStatus>
    start(input: AgentAuthStartInput): Promise<DesktopAgentAuthChallenge>
    resume(challengeId: string): Promise<DesktopAgentAuthChallenge | null>
    cancel(challengeId?: string): Promise<DesktopAgentAuthChallenge | null>
    disconnect(provider: 'feishu' | 'tencent-meeting'): Promise<AgentAuthEnvironmentStatus>
    onEvent(listener: (frame: AgentAuthEventFrame) => void): () => void
  }
  externalDocuments: {
    importSearch(provider: ExternalDocumentProvider, query: string): Promise<ExternalDocumentSearchResponse>
    /** 连接器页按连接列举（飞书云空间+知识库 / Notion 共享页面）；cachedOnly 时读上次缓存；
     *  mode=full 全量替换（重新拉取/对账），mode=delta 增量合并、不可用回退全量。 */
    importList(provider: ExternalDocumentProvider, connectionName?: string, cachedOnly?: boolean, mode?: 'full' | 'delta'): Promise<ExternalDocumentListResponse>
    /** 往前翻一段历史（腾讯会议按天限次，每翻一次花一次额度，由用户点按钮触发）。 */
    importListOlder(provider: ExternalDocumentProvider, connectionName?: string, before?: string): Promise<ExternalDocumentListResponse & { exhausted: boolean; nextCursor: string; added: number }>
    /** 目标 Room 已导入检查：返回这批远端文档中已在该 Room 落 primary 的 remoteDocumentId。 */
    importExistingInRoom(provider: ExternalDocumentProvider, roomId: string, remoteDocumentIds: string[]): Promise<{ existingRemoteIds: string[] }>
    importBatch(input: {
      provider: ExternalDocumentProvider
      connectionName?: string
      remoteDocumentIds: string[]
      mode: DocumentImportBatchMode
      roomId?: string
      /** true：跳过来源去重，同来源一律新建（UI"创建新的"）。 */
      forceNew?: boolean
    }): Promise<{ batchId: string; total: number }>
    importBatchStatus(batchId: string): Promise<DocumentImportBatchView>
    /** 面板重挂载找回进行中批次（按 provider+连接名查最近一条 running，无则 null）。 */
    activeImportBatch(provider: ExternalDocumentProvider, connectionName?: string): Promise<DocumentImportBatchView | null>
    cancelImportBatch(batchId: string): Promise<DocumentImportBatchView>
    importPreview(provider: ExternalDocumentProvider, remoteDocumentId: string): Promise<ExternalDocumentPreview>
    importCommit(input: { runId: string; roomId: string; targetDocumentId?: string }): Promise<{
      run: DocumentImportRunView
      roomImportId: string | null
      relation: 'primary' | 'candidate'
      /** 远端内容与已应用快照相同：未创建候选/记录。 */
      noChange?: boolean
      documentId: string
    }>
    importRun(runId: string): Promise<DocumentImportRunView>
    cancelImportRun(runId: string): Promise<DocumentImportRunView>
    importHistory(roomId: string, documentId: string): Promise<{
      entries: DocumentImportHistoryEntry[]
      commentDiff: DocumentImportCommentDiffSummary | null
      comments: ExternalDocumentCommentView[]
    }>
    importDiff(roomImportId: string): Promise<{
      candidateTitle: string
      currentTitle: string
      appliedVersion: number | null
      hunks: Array<{ type: 'ctx' | 'add' | 'del'; text: string }>
      commentsComparable: boolean
    }>
    /** 候选 vs 当前版本的结构化 diff（复用版本 diff UI 契约）。 */
    importStructuredDiff(roomImportId: string): Promise<ImportCandidateDiffView>
    searchExportTargets(provider: ExternalDocumentProvider, query: string): Promise<{
      items: Array<{ remoteId: string; title: string; url: string; updatedAt: string | null; ownerName: string | null }>
    }>
    checkExternalUpdate(roomId: string, documentId: string): Promise<{
      run: DocumentImportRunView
      roomImportId: string | null
      relation: 'primary' | 'candidate'
      noChange?: boolean
      documentId: string
    }>
    applyCandidate(roomImportId: string): Promise<{ documentId: string; version: number }>
    createExport(input: {
      roomId: string
      documentId: string
      version?: number
      provider: ExternalDocumentProvider
      mode: AgentDocumentExportMode
      target?: AgentDocumentExportTarget | null
    }): Promise<AgentDocumentExportRunView>
    getExport(exportId: string): Promise<AgentDocumentExportRunView>
    confirmExport(exportId: string): Promise<AgentDocumentExportRunView>
    retryExport(exportId: string): Promise<AgentDocumentExportRunView>
    cancelExport(exportId: string): Promise<AgentDocumentExportRunView>
    listExports(documentId?: string): Promise<{ items: AgentDocumentExportRunView[] }>
  }
  mcp: {
    listServers(): Promise<McpServersSnapshot>
    saveServers(servers: import('./mcp').McpServersMutation): Promise<McpServersSnapshot>
  }
  externalCalls: {
    listPolicies(query?: import('./external-calls').ExternalCallQuery): Promise<import('./external-calls').ExternalCallPage<import('./external-calls').ExternalCallPolicy>>
    savePolicy(input: import('./external-calls').ExternalCallPolicyInput): Promise<import('./external-calls').ExternalCallPolicy>
    deletePolicy(id: string): Promise<void>
    listUsage(query?: import('./external-calls').ExternalCallQuery): Promise<import('./external-calls').ExternalCallPage<import('./external-calls').ExternalCallUsage>>
    listAudits(query?: import('./external-calls').ExternalCallQuery): Promise<import('./external-calls').ExternalCallPage<import('./external-calls').ExternalCallAudit>>
  }
  screenCapture: {
    captureCurrentWindow(): Promise<WindowScreenshotResult>
    start(intervalMs: number): Promise<WindowScreenshotStatus>
    updateInterval(intervalMs: number): Promise<WindowScreenshotStatus>
    stop(): Promise<WindowScreenshotStatus>
    status(): Promise<WindowScreenshotStatus>
    appInfo(): Promise<{ appPath: string; appName: string; iconDataUrl: string; devMode: boolean } | null>
    openPermissionSettings(): Promise<void>
    startAppDrag(): void
    relaunchApp(): Promise<void>
    perceptionSettings(): Promise<PerceptionSettings>
    updateOnlineVlm(enabled: boolean, configVersion: number): Promise<PerceptionSettings>
    listPerceptionNodes(query?: PerceptionNodeQuery): Promise<{ items: PerceptionNode[] }>
    getPerceptionNode(id: string): Promise<PerceptionNodeDetail>
    retryPerceptionNode(id: string): Promise<{ accepted: boolean }>
    deletePerceptionNode(id: string, deleteAssets?: boolean): Promise<{
      deleted: boolean
      deletedAssets: string[]
      retainedAssets: string[]
    }>
  }
  screenMemory: {
    status(): Promise<ScreenMemoryStatusDto>
    settings(): Promise<ScreenMemorySettingsDto>
    updateSettings(patch: Partial<ScreenMemorySettingsDto>): Promise<ScreenMemorySettingsDto>
    search(query: ScreenMemorySearchQuery): Promise<{ items: ScreenMemoryIntervalDto[] }>
    listIntervals(query?: ScreenMemoryListQuery): Promise<{ total: number; items: ScreenMemoryIntervalDto[] }>
    getInterval(id: string): Promise<ScreenMemoryIntervalDto>
    stats(): Promise<ScreenMemoryStatsDto>
    correctInterval(input: { id: string; title?: string; textLines?: string[] }): Promise<ScreenMemoryIntervalDto>
    storage(): Promise<ScreenMemoryStorageDto>
    frontmost(): Promise<ScreenMemoryFrontmostDto>
    registerMaterial(intervalId: string): Promise<{ ref: string }>
    backfillEstimate(input: { from: string; to: string }): Promise<{ count: number }>
    backfillRun(input: { from: string; to: string; maxItems: number }): Promise<ScreenMemoryBackfillSummaryDto>
  }
  diary: {
    settings(): Promise<DiarySettings>
    updateSettings(input: Partial<Pick<DiarySettings, 'enabled' | 'localTime' | 'timezone'>> & { configVersion: number }): Promise<DiarySettings>
    generate(date: string): Promise<{ runId: string }>
    run(id: string): Promise<DiaryRun | null>
    activeRun(): Promise<DiaryRun | null>
    days(start: string, end: string): Promise<DiaryDayDetails['day'][]>
    day(date: string): Promise<DiaryDayDetails | null>
  }
  writingStyle: {
    profile(): Promise<import('./writing-style').WritingStyleProfileDto>
    settings(): Promise<import('./writing-style').WritingStyleSettingsDto>
    updateSettings(input: Partial<Pick<import('./writing-style').WritingStyleSettingsDto, 'completionEnabled' | 'generationEnabled'>>): Promise<import('./writing-style').WritingStyleSettingsDto>
    userContent(): Promise<import('./writing-style').WritingStyleUserContentDto>
    replaceUserContent(content: string): Promise<import('./writing-style').WritingStyleUserContentDto>
    regenerateUserContent(): Promise<import('./writing-style').WritingStyleUserContentDto>
    recompute(): Promise<{ queuedDocuments: number }>
    backfill(): Promise<{ queuedDocuments: number }>
    corpus(): Promise<{ documents: Array<import('./writing-style').WritingStyleCorpusEntryDto> }>
    setExclusion(documentId: string, excluded: boolean): Promise<{ ok: boolean }>
    insights(): Promise<{ insights: Array<import('./writing-style').WritingStyleInsightDto> }>
    snoozeInsight(insightId: string): Promise<import('./writing-style').WritingStyleInsightDto>
    confirmInsight(insightId: string): Promise<import('./writing-style').WritingStyleInsightDto>
    reportCompletionFeedback(input: { accepted: number; rejected: number; samples?: string[] }): Promise<{ ok: boolean }>
  }
  agentSchedules: {
    list(): Promise<AgentScheduledTask[]>
    create(input: { agentId: string; name: string; description?: string; prompt: string; localTime?: string; timezone?: string; enabled?: boolean }): Promise<AgentScheduledTask>
    update(id: string, input: Partial<Pick<AgentScheduledTask, 'name' | 'description' | 'prompt' | 'enabled' | 'localTime' | 'timezone'>> & { configVersion: number }): Promise<AgentScheduledTask>
    remove(id: string): Promise<void>
    runNow(id: string): Promise<{ runId: string }>
  }
  agentAccess: {
    listConnections(): Promise<{ connections: import('./agent-access').AgentConnectionDto[] }>
    createConnection(input: import('./agent-access').AgentAccessCreateInput): Promise<{ connection: import('./agent-access').AgentConnectionDto; token: string }>
    updateConnection(id: string, input: import('./agent-access').AgentAccessUpdateInput): Promise<{ connection: import('./agent-access').AgentConnectionDto }>
    revokeConnection(id: string): Promise<{ connection: import('./agent-access').AgentConnectionDto }>
    rotateToken(id: string): Promise<{ connection: import('./agent-access').AgentConnectionDto; token: string }>
    submissions(id: string): Promise<{ submissions: Array<Record<string, unknown>> }>
    events(id: string): Promise<{ events: Array<Record<string, unknown>> }>
    selftest(id: string): Promise<import('./agent-access').AgentAccessSelftestDto>
    exampleQuery(id: string, query?: string): Promise<import('./agent-access').AgentAccessExampleQueryDto>
    install(connectionId: string, target: string, token: string): Promise<{ outcome: import('./agent-access').AgentAccessInstallOutcomeDto; plan: { url: string; notes: string[] } }>
    uninstall(target: string): Promise<import('./agent-access').AgentAccessUninstallOutcomeDto>
    settingsGet(): Promise<import('./agent-access').AgentAccessSettingsDto>
    setFixedPort(port: number | null): Promise<{ fixedPort: number | null; needsRestart: boolean }>
    restartGateway(): Promise<{ baseUrl: string }>
    skillsBundleStatus(): Promise<import('./agent-access').AgentAccessSkillsBundleStatusDto>
    exportSkillsBundle(): Promise<import('./agent-access').AgentAccessSkillsBundleStatusDto>
    openSkillsBundleFolder(): Promise<import('./agent-access').AgentAccessOpenSkillsBundleOutcomeDto>
    downloadSkillsBundle(): Promise<import('./agent-access').AgentAccessDownloadSkillsBundleOutcomeDto>
  }
  slides: {
    pageImagesStatus(documentId: string): Promise<import('./slides').SlidesPageImagesStatus | null>
  }
  faWorkbench: import('./fa-workbench').FaWorkbenchApi
  cloudDrive: import('./cloud-drive').CloudDriveApi
  faData: import('./fa-data').FaDataApi
  faSync: import('./fa-sync').FaSyncApi
  faTeam: import('./fa-team').FaTeamApi
  faMeeting: import('./fa-meeting').FaMeetingApi
  contextRooms: {
    list(): Promise<ContextRoomSnapshot>
    create(input: CreateContextRoomInput): Promise<CreateContextRoomResult>
    syncSnapshot(input: SaveContextRoomSnapshotInput): Promise<ContextRoomSnapshot>
    checkDuplicates(input: RoomDuplicateCheckInput): Promise<RoomDuplicateCheckResult>
    listDuplicateCandidates(status?: RoomDuplicateCandidateStatus): Promise<{ items: RoomDuplicateCandidate[] }>
    updateDuplicateCandidate(id: string, status: 'related' | 'distinct'): Promise<RoomDuplicateCandidate>
    previewMerge(sourceAId: string, sourceBId: string): Promise<RoomMergePreview>
    startMerge(input: { sourceAId: string; sourceBId: string; title: string; kind?: string; previewHash: string; idempotencyKey: string; wait?: boolean }): Promise<RoomMergeOperation>
    suggestMergeNames(input: { sourceAId: string; sourceBId: string; responseLanguage?: string }): Promise<{ names: string[] }>
    checkRoomDuplicates(roomId: string): Promise<{ newCandidates: number }>
    getMergeOperation(id: string): Promise<RoomMergeOperation>
    retryMerge(id: string): Promise<RoomMergeOperation>
    cancelMerge(id: string): Promise<RoomMergeOperation>
    dispatchSelectionRewrite(input: RoomAgentSelectionRewriteInput): Promise<{ invocationId: string }>
    getSubagentInvocation(invocationId: string): Promise<SubagentInvocation>
    cancelSubagentInvocation(invocationId: string): Promise<SubagentInvocation>
    listRunSubagentInvocations(rootRunId: string): Promise<import('@nxcore/agent-contract').SubagentInvocationNode[]>
    listSubagentInvocationEvents(invocationId: string, afterSeq?: number): Promise<import('@nxcore/agent-contract').SubagentInvocationEvent[]>
    refreshBrief(roomId: string): Promise<ContextRoomSnapshotItem>
    /** 记忆条目晋升（待确认→已确认）：MemoryCore 蒸馏后 worker 回填归属。 */
    promoteMemoryItem(roomId: string, itemId: string): Promise<{ promotionSessionId: string | null }>
    overview(roomId: string): Promise<RoomOverviewProjection>
    refreshOverview(roomId: string): Promise<RoomOverviewProjection>
    listMails(roomId: string): Promise<{ items: RoomMail[] }>
    readMail(roomId: string, sourceId: string): Promise<import('@nxcore/agent-contract').RoomMailDetail>
    roomEntities(roomId: string): Promise<RoomAppliedEntitiesResult>
    completeLocalAction(roomId: string, actionId: string, completed?: boolean): Promise<RoomLocalActionResult>
  }
  account: {
    status(options?: { quiet?: boolean }): Promise<CloudAccountStatus>
    devices(options?: { quiet?: boolean }): Promise<CloudDevice[]>
    login(input:{identifier:string;password:string}): Promise<CloudAccountStatus>
    /** 改自己的密码。成功后其他设备会话注销，本机继续用。 */
    changePassword(input: { currentPassword: string; newPassword: string }): Promise<CloudAccountStatus>
    validateInvitationCode(invitationCode: string): Promise<{ valid: true }>
    redeemInvitationCode(invitationCode: string): Promise<{ applied: boolean; rejected?: 'pro_plan_active' }>
    loginWithOidc(provider: CloudOidcProvider, invitationCode?: string): Promise<CloudAccountStatus>
    cancelOidcLogin(): Promise<void>
    logout(): Promise<CloudAccountStatus>
    keyringStatus(options?: { quiet?: boolean }): Promise<AccountKeyringStatus>
    createPairingSession(): Promise<{ pairingSessionId: string; pairingToken?: string; status: string; confirmationCode: string; expiresAt: string; origin?: string }>
    getPairingSession(id: string, options?: { quiet?: boolean }): Promise<{ pairingSessionId: string; status: string; confirmationCode: string; expiresAt: string; targetDeviceId?: string | null; targetDeviceName?: string | null; targetPublicKey?: string | null; targetAlgorithm?: string | null }>
    approvePairingSession(id: string): Promise<{ pairingSessionId: string; status: string; targetDeviceId?: string | null }>
    /** 扫码登录：返回的展示信息只含 qrScanToken（进入二维码），无桌面交换凭证。 */
    createQrLoginSession(): Promise<QrLoginPresentation>
    getQrLoginStatus(sessionId?: string): Promise<QrLoginStatusPayload>
    exchangeQrLoginSession(sessionId?: string): Promise<CloudAccountStatus>
    cancelQrLoginSession(sessionId?: string): Promise<void>
    replaceDeviceAdmission(input: { admissionToken: string; replaceDeviceId: string }): Promise<CloudAccountStatus>
    dismissDeviceAdmission(): Promise<{ dismissed: boolean }>
    onAdmissionRequired(listener: (status: CloudAccountStatus) => void): () => void
  }
  aiRelay: {
    /** 中转额度视图（订阅周期开窗）；未登录/未配置时为 null。 */
    status(): Promise<AiGatewayStatus | null>
    /** SaaS 权威额度判定；keeper 未启动/未判定时 false。 */
    verdict(): Promise<{ quotaExhausted: boolean }>
    onEvent(listener: (event: { type: AiRelayKeeperEventType }) => void): () => void
  }
  notifications: {
    preferences(): Promise<NotificationPreferences>
    updatePreferences(input: Partial<NotificationPreferences>): Promise<NotificationPreferences>
    cloudSessions(deviceId: string): Promise<CloudAgentSessionSummary[]>
    cloudMessages(deviceId: string, sessionId: string, before?: string): Promise<CloudAgentMessagePage>
    onOpenTarget(listener: (target: AgentNotificationTarget) => void): () => void
  }
  asr: {
    requestMicrophoneAccess(): Promise<boolean>
    getMicrophoneAccessStatus(): Promise<'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'>
    openMicrophoneSettings(): Promise<void>
    openSystemAudioSettings(): Promise<void>
    beginRecording(mimeType: string): Promise<{ id: string }>
    appendRecording(id: string, chunk: Uint8Array): Promise<void>
    uploadRecordingSegment(id: string, index: number, chunk: Uint8Array, durationMs: number, meta: { mimeType: string; languageHints?: string[] }): Promise<void>
    onSegmentTranscription(listener: (event: { recordingId: string; index: number; result: AsrResult }) => void): () => void
    finishRecording(id: string): Promise<{ filePath: string }>
    cancelRecording(id: string): Promise<void>
    createJob(input: CreateAsrJobInput): Promise<AsrJob>
    getJob(id: string): Promise<AsrJob>
    renameSpeaker(jobId: string, speakerId: string, name: string | null): Promise<AsrJob>
  }
  privateAudio: {
    list(cursor?: number): Promise<{ assets: SyncedPrivateAudioAsset[]; nextCursor: number }>
    download(assetId: string, outputPath: string): Promise<string>
    read(assetId: string): Promise<{ bytes: Uint8Array; mimeType: string }>
  }
  transcriptions: {
    syncPrivate(options?: { quiet?: boolean }): Promise<PrivateTranscriptionSyncResult>
    onSyncCompleted(listener: (event: PrivateTranscriptionSyncCompletedEvent) => void): () => void
    listPrivate(): Promise<PrivateTranscriptionRecord[]>
    listTags(): Promise<RealityTag[]>
    replaceSummaryTags(summaryRecordId: string, tags: RealityTag[]): Promise<void>
    renameTag(tagId: string, label: string): Promise<void>
    mergeTag(targetTagId: string, sourceTagId: string): Promise<void>
  }
  search: {
    invoke(request: SearchRequestDto): Promise<SearchPageDto>
    status(): Promise<SearchScopeDto>
    prioritize(itemType: SearchItemType, refId: string): Promise<{ ok: boolean }>
    messageContext(messageId: string, before?: number, after?: number): Promise<SearchMessageContextDto>
  }
  memory: {
    overview(): Promise<MemoryOverviewDto>
    startOnboarding(input: MemoryOnboardingInput): Promise<MemoryOnboardingResultDto>
    /** 引导结束通知（fire-and-forget）：解除主进程云端同步延迟。 */
    onboardingFinished(): void
    listAtomic(options: MemoryAtomicListOptions): Promise<MemoryAtomicPageDto>
    /** Room 归属记忆列表（room_memory_attributions 快照直读）。 */
    listRoomMemories(roomId: string): Promise<MemoryRoomMemoriesPageDto>
    searchAtomic(query: string, limit?: number): Promise<{ items: MemoryAtomicItemDto[] }>
    updateAtomic(id: string, content: string, background?: string): Promise<{ id: string; version: number; updatedAt: string }>
    deleteAtomic(ids: string[]): Promise<{ deletedCount: number }>
    /** 指派/清除原子记忆的 Room 归属（roomId=null 清除）。 */
    setAtomicRoom(
      id: string,
      roomId: string | null,
      snapshot?: { content: string; type: string; memoryUpdatedAt: string },
    ): Promise<{ memoryId: string; roomId: string | null }>
    listScenarios(pathPrefix?: string): Promise<{ entries: MemoryScenarioEntryDto[]; total: number }>
    readScenario(path: string): Promise<MemoryScenarioContentDto>
    readCore(): Promise<MemoryCoreDto>
    writeCore(content: string): Promise<{ version: number; updatedAt: string }>
    listConversations(options: MemoryConversationListOptions): Promise<MemoryConversationPageDto>
    searchConversations(query: string, limit?: number, sessionId?: string): Promise<{ messages: MemoryConversationMessageDto[] }>
    deleteConversations(target: { sessionIds?: string[]; messageIds?: string[] }): Promise<{ deletedCount: number }>
    /** md 文档导入（gateway 资产化 + MemoryCore 登记，title 必填）。 */
    importMarkdown(input: { title: string; markdown: string; filename?: string }): Promise<MemoryImportMarkdownResultDto>
    /** 系统文件选择框（仅 .md，≤2MB）→ 文本（取消返回空数组；失败项带 error）。 */
    pickMarkdownFiles(): Promise<Array<{ filename: string; markdown: string } | { filename: string; error: string }>>
    /** 导入文档登记清单（每身份键最新版本）。 */
    listDocuments(limit?: number, offset?: number): Promise<{ documents: MemoryDocumentDto[]; total: number }>
    /** 文档详情：登记行 + 分块（含正文与行区间）+ 派生 L1。 */
    getDocument(id: string): Promise<MemoryDocumentDetailDto>
    deleteDocument(id: string): Promise<{ documentId: string; deleted: boolean }>
    /** 原子记忆一站式溯源（文档锚点/会话原话）。 */
    atomicProvenance(id: string): Promise<MemoryAtomicProvenanceDto>
    captureDocumentRewrite(input: MemoryDocumentRewriteInput): Promise<{ captured: boolean }>
  }
  reality: {
    listEvents(filters?: { status?: RealityEventStatus; search?: string }): Promise<RealityEvent[]>
    getEvent(id: string): Promise<RealityEvent>
    createEvent(input: CreateRealityEventInput): Promise<RealityEvent>
    finishCapture(id: string, input: FinishRealityCaptureInput): Promise<RealityEvent>
    updateTranscript(id: string, input: UpdateRealityTranscriptInput): Promise<RealityEvent>
    addMarker(id: string, input: MarkRealityEventInput): Promise<RealityEvent>
    setImportant(id: string, important: boolean): Promise<RealityEvent>
    confirm(id: string): Promise<RealityEvent>
    discard(id: string): Promise<void>
    fail(id: string, error: string): Promise<RealityEvent>
    readAudio(id: string): Promise<Uint8Array>
    exportTranscript(input: { fileName: string; content: string }): Promise<{ canceled: boolean; filePath?: string }>
    subscribe(): Promise<void>
    unsubscribe(): Promise<void>
    onEvent(listener: (frame: RealitySocketFrame) => void): () => void
  }
  agent: {
    discoverLocalAgents(): Promise<LocalAgentInstallation[]>
    checkLocalAgentAdapters(agentIds: string[]): Promise<LocalAgentAdapterCheck[]>
    installLocalAgentAdapter(agentId: string): Promise<LocalAgentAdapterInstallResult>
    importLocalAgentHistory(agentId: string): Promise<LocalAgentHistoryImportResult>
    bindLocalAgentWorkspace(agentId: string, sessionId: string): Promise<LocalAgentWorkspaceBinding | null>
    getStatus(): Promise<AgentStatusSnapshot>
    getUsage(range?: AgentUsageRange): Promise<AgentUsageSnapshot>
    listSessions(pageLabel?: string, roomId?: string | null): Promise<AgentSession[]>
    createSession(input: CreateAgentSessionInput): Promise<AgentSession>
    createSessionLink(input: CreateAgentSessionLinkInput): Promise<AgentSessionLink>
    listSessionLinks(sessionId: string): Promise<AgentSessionLink[]>
    markSessionLinkReturned(linkId: string): Promise<AgentSessionLink>
    updateSession(sessionId: string, input: UpdateAgentSessionInput): Promise<AgentSession>
    generateSessionTitle(input: {
      sessionId: string
      userText: string
      assistantText: string
      language?: string
    }): Promise<{ title: string }>
    suggestConversationPrompt(input: {
      sessionId: string | null
      pageLabel?: string
      roomTitle: string | null
      messages: Array<{ role: 'user' | 'assistant'; text: string }>
      recentSessions?: Array<{ title: string | null; updatedAt: string }>
      language?: string
    }): Promise<{ suggestion: string }>
    suggestStarterPrompts(input: {
      pageLabel?: string
      roomTitle: string | null
      recentSessions: Array<{ title: string | null; updatedAt: string }>
      language?: string
    }): Promise<{ prompts: string[] }>
    deleteSession(sessionId: string): Promise<void>
    getSession(sessionId: string): Promise<AgentSessionSnapshot>
    getEvents(sessionId: string, runId: string, afterSeq: number): Promise<AgentEvent[]>
    getLocalAgentDispatch(sessionId: string, taskId: string): Promise<LocalAgentDispatchDetail>
    startRun(sessionId: string, input: StartAgentRunInput): Promise<AgentRun>
    submitPendingIntent(
      intentId: string,
      input: SubmitPendingAgentIntentInput,
    ): Promise<{ intent: PendingAgentIntent; run: AgentRun }>
    cancelRun(runId: string): Promise<AgentRun>
    resolveApproval(
      approvalId: string,
      decision: AgentApprovalDecision,
      feedback?: string,
    ): Promise<{ approvalId: string; decision: string }>
    getPermissionMode(sessionId: string): Promise<AgentPermissionModeState>
    setPermissionMode(sessionId: string, mode: AgentPermissionMode): Promise<{ mode: AgentPermissionMode; applied: boolean }>
    subscribe(sessionId: string): Promise<void>
    /**
     * 退订。带会话名只退这个会话的那份；多个对话区共存时旧层退订不能拆掉新页的推流。
     * 不带会话名全部退掉。
     */
    unsubscribe(sessionId?: string): Promise<void>
    onEvent(listener: (frame: AgentSocketFrame) => void): () => void
  }
  cursorCompletionAgent: {
    createSession(input: CreateAgentSessionInput): Promise<AgentSession>
    deleteSession(sessionId: string): Promise<void>
    getEvents(sessionId: string, runId: string, afterSeq: number): Promise<AgentEvent[]>
    startRun(sessionId: string, input: StartAgentRunInput): Promise<AgentRun>
    cancelRun(runId: string): Promise<AgentRun>
    subscribe(sessionId: string): Promise<void>
    unsubscribe(): Promise<void>
    onEvent(listener: (frame: AgentSocketFrame) => void): () => void
  }
  documents: {
    list(roomId: string): Promise<RoomDocument[]>
    listTrash(roomId: string): Promise<RoomDocument[]>
    get(documentId: string): Promise<RoomDocument>
    listBlocks(documentId: string): Promise<DocumentBlockList>
    listBlockBacklinks(documentId: string, blockId?: string): Promise<DocumentBlockBacklinkList>
    listVersions(documentId: string, options?: DocumentVersionListOptions): Promise<DocumentVersionSummary[]>
    getVersionSnapshot(documentId: string, version: number): Promise<DocumentVersionSnapshot>
    getDiff(documentId: string, fromVersion: number | null, toVersion: number): Promise<DocumentDiffResult>
    versionChangeSummary(documentId: string, version: number): Promise<{ version: number; summary: string; source: 'ai' | 'local' }>
    listDocumentComments(documentId: string): Promise<{ items: LocalDocumentComment[] }>
    createDocumentComment(documentId: string, input: { body: string; parentId?: string | null; blockId?: string | null; quotedText?: string | null }): Promise<LocalDocumentComment>
    resolveDocumentComment(documentId: string, commentId: string, resolved: boolean): Promise<LocalDocumentComment>
    deleteDocumentComment(documentId: string, commentId: string): Promise<void>
    getOverview(documentId: string): Promise<DocumentOverviewView>
    generateOverview(documentId: string): Promise<DocumentOverviewView>
    getSectionPreview(documentId: string, input: DocumentSectionPreviewInput): Promise<DocumentSectionPreviewResult>
    restoreVersion(documentId: string, version: number, baseVersion: number): Promise<RoomDocument>
    resolveBlockReferences(input: ResolveDocumentBlockReferencesInput): Promise<ResolveDocumentBlockReferencesResult>
    listOperations(filters?: {
      roomId?: string
      documentId?: string
      sessionId?: string
      status?: DocumentOperationStatus
    }): Promise<DocumentOperationSummary[]>
    startOperation(input: StartDocumentOperationInput): Promise<DocumentOperation>
    getOperation(operationId: string, context?: { roomId: string; sessionId: string; runId: string }): Promise<DocumentOperation>
    executeOperationCommand(
      operationId: string,
      input: DocumentOperationCommandInput,
    ): Promise<DocumentOperationCommandResult>
    storeImage(documentId: string, input: StoreDocumentImageInput): Promise<StoredDocumentImage>
    import(input: ImportRoomDocumentInput): Promise<RoomDocument>
    save(documentId: string, input: SaveRoomDocumentInput): Promise<RoomDocument>
    delete(documentId: string): Promise<void>
    move(documentId: string, fromRoomId: string, roomId: string): Promise<MovedRoomDocument>
    moveMany(documentIds: string[], fromRoomId: string, roomId: string): Promise<MoveRoomDocumentsResult>
    restore(documentId: string): Promise<RoomDocument>
    deletePermanently(documentId: string): Promise<void>
    emptyTrash(roomId: string): Promise<void>
    exportPdf(input: ExportDocumentPdfInput): Promise<ExportDocumentPdfResult>
    subscribe(roomId: string): Promise<void>
    unsubscribe(roomId?: string): Promise<void>
    onEvent(listener: (frame: DocumentEventFrame) => void): () => void
    onOperationChanged(listener: (operationId: string) => void): () => void
    onReady(listener: (roomId: string) => void): () => void
  }
  sources: {
    list(): Promise<DataSourceSummary[]>
    listFiles(id: string): Promise<SourceFileSummary[]>
    listEvidence(id: string, fileId: string): Promise<EvidenceDocument>
    previewFile(id: string, fileId: string): Promise<MarkdownPreview>
    searchEvidence(query: string, id?: string): Promise<EvidenceSearchResult[]>
    onChanged(listener: (event: SourceChangeEvent) => void): () => void
    showFile(id: string, fileId: string): Promise<void>
    addLocalFolder(): Promise<SyncResult | null>
    listDefaultLocalFolders(): Promise<DefaultLocalFolderStatus[]>
    connectDefaultLocalFolders(folders: DefaultLocalFolder[]): Promise<DefaultLocalFolderConnectionResult[]>
    addGitHub(input: { repository: string; branch?: string; token?: string; syncIssues?: boolean }): Promise<SyncResult>
    addGoogleDocs(input: { documentIds: string[]; token: string }): Promise<SyncResult>
    addNotion(input: { pageIds: string[]; token: string }): Promise<SyncResult>
    sync(id: string): Promise<SyncResult>
    setPaused(id: string, paused: boolean): Promise<DataSourceSummary>
    disconnect(id: string, deleteLocalData: boolean): Promise<void>
  }
  obsidian: ObsidianVaultApi
  knowledge: {
    listRooms(origin?: 'user' | 'auto'): Promise<{ items: KnowledgeRoomDto[] }>
    getRoomContext(roomId: string): Promise<KnowledgeRoomContextDto>
    upsertRoom(input: { id: string; title: string; kind?: string }): Promise<KnowledgeRoomDto>
    deleteRoom(roomId: string): Promise<void>
    getRoomGraph(visibility?: KnowledgeRoomRelationVisibility): Promise<KnowledgeRoomGraphDto>
    getRoomRelations(roomId: string, visibility?: KnowledgeRoomRelationVisibility): Promise<KnowledgeRoomGraphDto>
    getRoomRelationEvidence(relationId: string, offset?: number, limit?: number): Promise<{
      items: import('./knowledge').KnowledgeRoomRelationReasonDto[]
      total: number
    }>
    createRoomRelation(input: CreateKnowledgeRoomRelationInput): Promise<KnowledgeRoomRelationDto>
    updateRoomRelation(relationId: string, input: UpdateKnowledgeRoomRelationInput): Promise<KnowledgeRoomRelationDto>
    removeManualRoomRelation(relationId: string): Promise<{ relation: KnowledgeRoomRelationDto | null }>
    listWikiPages(roomId: string): Promise<KnowledgeWikiPagesResultDto>
    /** 手动重试构建失败的 Room wiki（重新触发 ingest，进度照旧轮询）。 */
    retryWikiBuild(roomId: string): Promise<{ ok: boolean }>
    readWikiPage(roomId: string, ref: string): Promise<{ ref: string; markdown: string }>
    /** 全部 Room 的 wiki 映射（Wiki 应用清单）。 */
    listWikis(): Promise<{ items: KnowledgeWikiDto[] }>
    /** Room wiki 内链图谱（页面=节点、md 内链=边；无 wiki/失败为空图）。 */
    getWikiGraph(roomId: string): Promise<KnowledgeWikiGraphDto>
    /** Room 的上传文件清单（含路由状态徽标数据）。 */
    listRoomFiles(roomId: string): Promise<{ items: KnowledgeFileDto[] }>
    /** 文件解析产物 markdown（预览）。 */
    readFileMarkdown(fileId: string): Promise<{ markdown: string }>
    /** 在系统文件管理器中定位文件本体。 */
    revealFile(fileId: string): Promise<void>
    /** 使用操作系统默认查看器打开文件本体。 */
    openFile(fileId: string): Promise<void>
    /** 候选实体列表（ready = 首页推荐池；挂载下拉用 weak）。 */
    listEntities(status: KnowledgeEntityStatus): Promise<{ items: KnowledgeEntityDto[] }>
    getEntity(entityId: string): Promise<KnowledgeEntityDetailDto>
    /** 用户确认创建（推荐态实体走完整晋升流程）。 */
    promoteEntity(entityId: string, options?: { forceNew?: boolean }): Promise<{ queued: boolean; jobId: string }>
    promoteEntities(entityIds: string[]): Promise<{ items: import('./knowledge').KnowledgeBatchPromoteResultDto[] }>
    suppressEntity(entityId: string): Promise<{ ok: boolean }>
    suppressEntities(entityIds: string[]): Promise<{ items: import('./knowledge').KnowledgeBatchSuppressResultDto[] }>
    restoreSuppressedEntity(entityId: string): Promise<{ ok: boolean }>
    /** 手动合并：from 并入 target。 */
    mergeEntity(fromId: string, targetId: string): Promise<{ ok: boolean }>
    listUnmatched(): Promise<{ items: KnowledgeUnmatchedItemDto[] }>
    /** 批量重路由未识别资料（不传 ids = 全部）：重走完整路由瀑布。 */
    retryUnmatched(decisionIds?: string[]): Promise<{ requeued: number }>
    /** 忽略未识别资料：显式移出待挂载列表。 */
    ignoreUnmatched(decisionIds: string[]): Promise<{ ignored: number }>
    /** 归集规则清单（挂载即学习 + 手动创建）。 */
    listRules(): Promise<{ items: KnowledgeRuleDto[] }>
    /** 删除归集规则（撤销学习结果）。 */
    deleteRule(ruleId: string): Promise<void>
    /** 未识别资料手动挂实体（role=manual）；挂到 Room 时可带回学习规则。 */
    attachDoc(sourceKind: string, sourceId: string, input: KnowledgeAttachInput): Promise<KnowledgeAttachResult>
    listRecentDecisions(limit?: number): Promise<{ items: KnowledgeDecisionDto[] }>
    /** 按 sourceId 查最新路由决策（任意状态）：推荐会话轮询解析进度（驱动阶段推进）。 */
    routeStatus(sourceIds: string[]): Promise<{ items: KnowledgeRouteStatusDto[] }>
    /** on-demand Room 推荐（创建入口「智能推荐」页签）：描述 + 已导入文件 → 推荐卡。 */
    proposeRooms(input: { description: string; fileEntryIds: string[] }): Promise<{ items: KnowledgeRoomProposalDto[] }>
    /** 知识涌现投影（思路板块）：聚焦/漫步共用一个端点。 */
    emergence(roomId: string, request: EmergenceRequest): Promise<EmergenceProjectionResultDto>
    /** 写作路线导图状态：expanding/writing 由渲染端轮询。 */
    getRouteMindmap(roomId: string, query: { documentId: string; requestVersion: number }): Promise<RouteMindmapStatusDto>
    /** 五动作合一：start/expand/back/skip/finalize。 */
    routeMindmapAction(roomId: string, input: RouteMindmapActionInput): Promise<RouteMindmapStatusDto>
    revertDecision(decisionId: string): Promise<{ ok: boolean }>
    /** M3 知识整理偏好：统计/洞察/用户接管/开关。 */
    getPreferences(): Promise<KnowledgePreferencesDto>
    updatePreferenceContent(content: string): Promise<KnowledgePreferencesDto>
    updatePreferenceSettings(input: { learningEnabled?: boolean; injectionEnabled?: boolean }): Promise<KnowledgePreferencesDto>
    refreshPreferences(): Promise<KnowledgePreferencesDto>
  }
  files: {
    list(limit?: number, offset?: number): Promise<{ items: FileCatalogDto[]; total: number }>
    catalogEntry(fileId: string): Promise<FileCatalogDto>
    listClipCaptures(input?: BrowserExtensionClipperListInput): Promise<BrowserExtensionClipperListResult>
    setClipCaptureFavorite(captureId: string, favorite: boolean): Promise<BrowserExtensionClipperCapture>
    getClipCaptureDetail(captureId: string): Promise<BrowserExtensionClipperCapture>
    get(fileId: string): Promise<FileDto & { storagePath: string; currentParsedId: string | null }>
    /** 解析产物 markdown（未进过链路的裸上传 404）。 */
    readMarkdown(fileId: string, options?: { waitMs?: number; pollMs?: number }): Promise<{ markdown: string }>
    readDataUrl(fileId: string): Promise<{ dataUrl: string }>
    getClipCapture(fileId: string): Promise<BrowserExtensionClipperCapture>
    rename(fileId: string, displayName: string): Promise<FileCatalogDto>
    pinClusterTitle(clusterId: string, sharedTitle: string): Promise<{ id: string; canonicalTitle: string; titlePinned: boolean }>
    /** 删除：级联 knowledge cleanup + memory 文档 + 对象库 GC。 */
    delete(fileId: string): Promise<{
      deleted: boolean
      knowledgeCleanup: boolean
      deletedMemoryDocuments: string[]
      blobCollected: boolean
    }>
    /** 在系统文件管理器中定位文件本体。 */
    reveal(fileId: string): Promise<void>
    /** 把文件本体按原始文件名复制到 ~/Downloads/EverRoom/（同名覆盖）并在系统文件管理器中定位。 */
    exportReveal(fileId: string, originalName: string): Promise<void>
    /** DOCX/XLSX/XLSM/PPTX 用内置 Office 预览标签打开（可多开，instanceId=fileId）；其他格式走操作系统默认查看器。
     * originalName/contentHash 缺省时（Context Room 等只带 fileId 的入口）由主进程向网关补齐。
     * options.editable：Room 产物 docx 的编辑预览（保存回填版本链）；缺省只读。 */
    openOriginal(
      fileId: string,
      originalName?: string,
      contentHash?: string,
      options?: { editable?: boolean; roomId?: string; external?: boolean },
    ): Promise<
      | { openedWith: 'office'; instanceId: string; kind: OfficePreviewKind; title: string }
      | { openedWith: 'external' }
    >
    /** 统一导入：选择框 → /v1/files → /v1/ingest（逐文件结果）。roomId（Room 内上传）= 显式归属直达该 Room。 */
    /** extensions 给了时选择框只列这几类文件，也不能选文件夹（项目文件只收 PDF）。 */
    pickAndImport(options?: { pipelines?: IngestPipelines; roomId?: string; extensions?: string[] }): Promise<FileImportOutcome[]>
    /** 仅选择：返回文件/文件夹路径，不导入（创建 Room 弹窗暂存用）。 */
    pickPaths(): Promise<string[]>
    /** 提交后的一次性导入：把暂存路径交给统一导入链路。 */
    importPaths(paths: string[], options?: { pipelines?: IngestPipelines; roomId?: string }): Promise<FileImportOutcome[]>
    /** 拖拽文件/目录的一次性导入；不注册数据源，也不持续监听。 */
    importDropped(files: File[], options?: { pipelines?: IngestPipelines; roomId?: string }): Promise<FileImportOutcome[]>
    /** 产物库导入：本地 Office 文件以 artifact-imported 直达 Room 产物库（成功项逐个回报）。 */
    importArtifacts(files: File[], roomId: string): Promise<Array<{ fileId: string; originalName: string }>>
    importAgentAttachments(files: File[]): Promise<AgentAttachmentReference[]>
    onImportProgress(listener: (event: FileImportProgressEvent) => void): () => void
    /** 取消进行中的导入（进度条取消按钮）：当前文件完成后停批，返回是否命中活动批。 */
    cancelImport(batchId?: string): Promise<{ cancelled: boolean; batchId: string | null }>
    listHighRiskReviews(): Promise<{ items: HighRiskImportReview[] }>
    resolveHighRiskReview(id: string, accepted: boolean): Promise<HighRiskImportResolution>
    onHighRiskReviewsChanged(listener: () => void): () => void
  }
  thesisFormat: {
    /** Room 的论文格式卡列表（最新在前）；card 为 ThesisFormatCard 全量 JSON（样张预览数据源）。 */
    listCards(roomId: string): Promise<Array<{
      id: string
      sourceName: string
      sourceFileEntryId: string | null
      updatedAt: string
      card: Record<string, unknown>
    }>>
    /** 资料库内文件设为论文模版（docx/doc/pdf；同名模版覆盖旧卡）。factGaps 非空 = 模版部分信息未能解析（UI 必须提示，不得静默）。 */
    setFromLibrary(roomId: string, fileEntryId: string): Promise<{ cardId: string; sourceName: string; factGaps?: string[] }>
    /** 系统选择框直传模版（zip/docx/doc/pdf；zip 不进文件库）。用户取消返回 canceled=true。factGaps 语义同 setFromLibrary。
     *  options.wordOnly（产物区「排版工具」用）：选择框只接受 Word .docx。 */
    pickAndSet(roomId: string, options?: { wordOnly?: boolean }): Promise<{ canceled: boolean; cardId: string; sourceName: string; factGaps?: string[] }>
    /** 删除一张格式卡。 */
    removeCard(roomId: string, cardId: string): Promise<void>
    /** 工作台拖拽上传：字节直传网关解析成格式卡（不落盘）。factGaps 语义同 setFromLibrary。 */
    parseUpload(roomId: string, name: string, bytes: ArrayBuffer): Promise<{ cardId: string; sourceName: string; factGaps?: string[] }>
    /** 彻底删除模版：模版文件 + 格式卡。 */
    deleteTemplate(roomId: string, cardId: string): Promise<{ fileDeleted: boolean; hadFile: boolean }>
    /** 一键装订：按指定格式卡（缺省最新）把 docx 论文装订成 xxx-排版版.docx 新文件。
     *  report 为 v2 槽位映射报告（守恒核对/规则/未匹配块/待复核章节）。 */
    reformat(
      roomId: string,
      fileEntryId: string,
      cardId?: string,
      /** 工作台规则面板：严格/融合、Logo 与页眉页脚保留、标题层级映射。 */
      options?: {
        keepLogo?: boolean
        keepHeaderFooter?: boolean
        headingMapping?: { chapter?: number; section?: number; subsection?: number }
        /** 允许 AI 补写空白小节（默认关）。 */
        aiFill?: boolean
      },
    ): Promise<{
      fileEntryId: string
      originalName: string
      report?: Record<string, unknown>
    }>
    /** 任务化排版：提交即返回 jobId（长任务不占客户端请求槽）。 */
    reformatStart(
      roomId: string,
      fileEntryId: string,
      cardId?: string,
      options?: {
        keepLogo?: boolean
        keepHeaderFooter?: boolean
        headingMapping?: { chapter?: number; section?: number; subsection?: number }
      },
    ): Promise<{ jobId: string; phase: string }>
    /** 轮询排版作业：phase ∈ parsing|mapping|rendering|done，progress 0–100。 */
    reformatStatus(jobId: string): Promise<{
      id: string
      status: 'running' | 'completed' | 'failed'
      phase: string
      progress: number
      result?: { fileEntryId: string; originalName: string; report?: Record<string, unknown> }
      error?: string
    }>
    /** 导出 PDF：本机无 LibreOffice 时 unavailable=true（UI 需给出可执行说明）。 */
    exportPdf(roomId: string, fileEntryId: string): Promise<
      { unavailable: true } | { unavailable: false; path: string }
    >
    onCardChanged(listener: () => void): () => void
  }
  ingest: {
    /** 统一进入台账（导入记录）。策略不在此面：defaults 在代码，覆盖走部署期配置文件。 */
    listEvents(query: {
      limit?: number
      offset?: number
      sourceKind?: string
      sourceId?: string
    }): Promise<{ items: IngestEventDto[]; total: number }>
    /** 过滤规则文档（记忆页「过滤规则」入口）：偏好段 + 洞察段。 */
    getFilterRules(): Promise<IngestFilterRulesDto>
    /** 只重写用户偏好段（洞察段由系统维护）。 */
    updateFilterPreference(content: string): Promise<IngestFilterRulesDto>
    /** 误杀恢复：filtered 事件重新放行扇出（FilesPage「恢复」按钮）。 */
    reinstateEvent(eventId: string): Promise<IngestEventDto>
    /** 台账事件级删除：级联清记忆/知识归属（邮件类数据的手动删除入口）。 */
    deleteEvent(eventId: string): Promise<{ deleted: number }>
    /** 事件归一化产物全文（台账详情查看）。 */
    getEventContent(eventId: string): Promise<{ markdown: string; parsedAt: string }>
    /** 记忆引擎暂停闸读取（记忆页顶部「继续/暂停」）。 */
    getPause(): Promise<{ paused: boolean; updatedAt: string | null }>
    /** 切换暂停闸：暂停期间新内容只进台账不扇出（重启保持）。 */
    setPause(paused: boolean): Promise<{ paused: boolean; updatedAt: string }>
  }
}
import type {
  MemoryAtomicItemDto,
  MemoryAtomicListOptions,
  MemoryAtomicPageDto,
  MemoryAtomicProvenanceDto,
  MemoryConversationListOptions,
  MemoryConversationMessageDto,
  MemoryConversationPageDto,
  MemoryCoreDto,
  MemoryDocumentDetailDto,
  MemoryDocumentDto,
  MemoryImportMarkdownResultDto,
  MemoryDocumentRewriteInput,
  MemoryOnboardingInput,
  MemoryOnboardingResultDto,
  MemoryOverviewDto,
  MemoryRoomMemoriesPageDto,
  MemoryScenarioContentDto,
  MemoryScenarioEntryDto,
} from './memory'
import type { SearchItemType, SearchMessageContextDto, SearchPageDto, SearchRequestDto, SearchScopeDto } from './search'
import type {
  FileCatalogDto,
  FileDto,
  FileImportOutcome,
  FileImportProgressEvent,
  HighRiskImportResolution,
  HighRiskImportReview,
  IngestEventDto,
  IngestFilterRulesDto,
  IngestPipelines,
} from './ingest'
import type { McpServersSnapshot } from './mcp'
export type {
  CreateRealityEventInput,
  FinishRealityCaptureInput,
  MarkRealityEventInput,
  RealityEvent,
  RealityEventType,
  RealityInsights,
  RealityTag,
  RealityEventStatus,
  RealitySocketFrame,
  UpdateRealityTranscriptInput,
} from '@nxcore/reality-contract'
