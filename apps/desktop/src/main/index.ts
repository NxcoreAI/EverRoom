import { createReadStream, readFileSync } from 'node:fs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, parse, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { existsSync, accessSync, constants as fsConstants, statSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { loadEnvFile } from 'node:process'

import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, nativeImage, nativeTheme, Notification, protocol, screen, session, shell, systemPreferences } from 'electron'
import { convertOfficeFileToPdf } from './office/legacy-convert'
import type {
  ImportRoomDocumentInput,
  DocumentOperationCommandInput,
  ExternalDocumentProvider,
  LocalAgentInvocationTarget,
  LocalAcpAdapterSpawn,
  SaveRoomDocumentInput,
  StartAgentRunInput,
  StartDocumentOperationInput,
} from '@nxcore/agent-contract'

import type { CloudAccountStatus, DefaultLocalFolder, DefaultLocalFolderConnectionResult, FaDataOwnership } from '../shared/sources'
import type { SearchItemType, SearchRequestDto } from '../shared/search'
import type { PrivateTranscriptionSyncCompletedEvent, RuntimeConfigSnapshot } from '../shared/sources'
import { officePreviewKindForFileName, type OfficePreviewKind } from '../shared/sources'
import { CURSOR_COMPLETION_AGENT_ERROR_KEY } from '../shared/cursor-completion'
import type { OpenConnectorExecutionInput } from '../shared/open-connector'
import { ConnectorRegistry } from './connectors/connector-registry'
import { wipePreservingLogin } from './clear-user-data'
import { LocalFolderConnector } from './connectors/local-folder-connector'
import { GitHubConnector, type GitHubConfig } from './connectors/github-connector'
import { GoogleDocsConnector, type GoogleDocsConfig } from './connectors/google-docs-connector'
import { NotionConnector, type NotionConfig } from './connectors/notion-connector'
import { LocalDataService } from './core/local-data-service'
import { LOCAL_AUTO_SCAN_EXTENSIONS } from './file-format-policy'
import { HighRiskImportCoordinator } from './high-risk-import-coordinator'
import { CredentialStore } from './security/credential-store'
import { AccountKeyringService } from './security/account-keyring-service'
import { AgentGatewayBridge } from './gateway/agent-gateway-bridge'
import { AsrGatewayBridge } from './gateway/asr-gateway-bridge'
import { GatewaySupervisor } from './gateway/gateway-supervisor'
import { AgentAccessSettingsStore, isValidFixedPort } from './agent-access/settings-store'
import { AgentAccessInstaller } from './agent-access/installer'
import { AgentAccessGatewayBridge } from './gateway/agent-access-gateway-bridge'
import { cleanupStaleProcessRecords, installExitCleanupHook } from './process-cleanup'
import { startDesktopUpdater } from './updater'
import { RuntimeConfigBridge, type RuntimeMemoryConfig } from './gateway/runtime-config-bridge'
import { cursorCompletionEnvFromConfig } from './gateway/cursor-completion-env'
import { MemoryGatewayBridge } from './gateway/memory-gateway-bridge'
import { SearchGatewayBridge } from './gateway/search-gateway-bridge'
import { KnowledgeServiceSupervisor } from './knowledge/knowledge-supervisor'
import { knowledgeServiceLlmEnv } from './knowledge/llm-env'
import { MEMORY_CORE_DEFAULT_BASE_URL, MemoryCoreSupervisor } from './memory/memory-core-supervisor'
import { embeddingFieldsFromConfig, isRelaySlotUrl, memoryCoreEmbeddingEnv, memoryCoreEnvironment, relayEmbeddingDimensions, withStableRelayKey } from './memory/embedding-env'
import type { KnowledgeAttachInput } from '../shared/knowledge'
import type { McpServersMutation } from '../shared/mcp'
import type { ExternalCallPolicyInput, ExternalCallQuery } from '../shared/external-calls'
import type { IngestPipelines } from '../shared/ingest'
import type {
  MemoryAtomicListOptions,
  MemoryConversationListOptions,
  MemoryDocumentRewriteInput,
  MemoryOnboardingInput,
} from '../shared/memory'
import { DocumentGatewayBridge } from './gateway/document-gateway-bridge'
import { KnowledgeGatewayBridge } from './gateway/knowledge-gateway-bridge'
import { McpGatewayBridge } from './gateway/mcp-gateway-bridge'
import { ExternalCallsGatewayBridge } from './gateway/external-calls-gateway-bridge'
import { cleanupLegacyGatewaySecretKey } from './security/gateway-secret-key'
import { FilesGatewayBridge } from './gateway/files-gateway-bridge'
import { ThesisFormatGatewayBridge } from './gateway/thesis-format-gateway-bridge'
import { IngestGatewayBridge } from './gateway/ingest-gateway-bridge'
import { ContextRoomGatewayBridge } from './gateway/context-room-gateway-bridge'
import { SlidesGatewayBridge } from './gateway/slides-gateway-bridge'
import { RealityGatewayBridge } from './gateway/reality-gateway-bridge'
import { PerceptionGatewayBridge } from './gateway/perception-gateway-bridge'
import { DiaryGatewayBridge } from './gateway/diary-gateway-bridge'
import { WritingStyleGatewayBridge } from './gateway/writing-style-gateway-bridge'
import { AgentSchedulerGatewayBridge } from './gateway/agent-scheduler-gateway-bridge'
import { FaWorkbenchGatewayBridge, isFaWorkbenchRoomId } from './gateway/fa-workbench-gateway-bridge'
import { FaMaterialsGatewayBridge, isFaMaterialsId, isFaMaterialsRoomId } from './gateway/fa-materials-gateway-bridge'
import type { FaDataFailure, FaFields, FaListQuery, FaResourceName, FaSaveRequest, FaSaveResult } from '../shared/fa-data'
import { FaDataGatewayBridge, FaDataRequestError, isFaDataFields, isFaDataQuery, isFaDataRecordId, isFaDataResource } from './gateway/fa-data-gateway-bridge'
import { FaSyncGatewayBridge } from './gateway/fa-sync-gateway-bridge'
import { FaLogoDownloader } from './gateway/fa-logo-downloader'
import {
  FaMeetingGatewayBridge,
  FaMeetingRequestError,
  isFaMeetingId,
  isFaMeetingImportText,
  meetingConfirmBodyOf,
} from './gateway/fa-meeting-gateway-bridge'
import type { FaMeetingFailure } from '../shared/fa-meeting'
import { ConnectorGatewayBridge } from './gateway/connector-gateway-bridge'
import { providerOfService, SaasConnectorBridge } from './gateway/saas-connector-bridge'
import { createConnectorTombstoneStore } from './core/connector-tombstone-store'
import { RecordingStore } from './recording/recording-store'
import { RecordingSegmentUploader } from './recording/recording-segment-uploader'
import { isSaasRateLimitError, OIDC_CALLBACK_URL, SaasClient, SaasRequestError, type ConnectorOoSession, type OidcCallbackOutcome } from './cloud/saas-client'
import { AgentStatusReporter } from './cloud/agent-status-reporter'
import { SessionLeaseKeeper } from './cloud/session-lease-keeper'
import { AiRelayKeeper, type AiRelayKeeperEvent } from './cloud/ai-relay-keeper'
import { RemoteAgentCommandClient } from './cloud/remote-agent-command-client'
import { AgentNotificationBridgeServer } from './cloud/agent-notification-bridge'
import {
  OfficeBridgeServer,
  type OfficeAgentToolsRequest,
  type OfficeExportPdfRequest,
  type OfficeExportPdfResult,
  type OfficeOpenRequest,
} from './gateway/office-bridge'
import { exportDocxToPdf } from './office/docx-pdf-export'
import type { OfficeAgentFileEvent, OfficeAskAnchor, OfficeAskQueueActionEvent } from '../shared/office'
import type { AgentAskForwardEvent } from './office/office-generation'
import { createEverroomMaterialResolver } from './office/office-material-resolver'
import { MacosPushNotificationService } from './cloud/macos-push-notifications'
import { parseAgentNotificationTarget, type AgentNotificationTarget, type NotificationPreferences } from '../shared/notifications'
import { AsrCoordinator } from './asr/asr-coordinator'
import {
  configureDesktopLogger,
  flushDesktopLogs,
  logDesktop,
  logLocalDesktop,
  logDocumentCursorCompletion,
} from './logging/desktop-logger'
import { configureSentry, isSentryRemoteDebugEnabled, syncSentryAccount } from './monitoring/sentry'
import { PrivateTranscriptionSyncService } from './transcription/private-transcription-sync'
import { PrivateSyncScheduler } from './transcription/private-sync-scheduler'
import { TranscriptionProcessingCoordinator } from './transcription/processing-coordinator'
import { PrivateAudioSyncService } from './transcription/private-audio-sync'
import {
  captureUserScreen,
  createWindowScreenshotScheduler,
} from './screenshot/window-screenshot-service'
import { ScreenshotOutbox } from './screenshot/screenshot-outbox'
import { readdir, readFile, stat as statFile } from 'node:fs/promises'
import {
  createScreenMemoryController,
  SCREEN_MEMORY_CHANNELS,
  type ScreenMemoryController,
  type ScreenMemoryIntervalPersistence,
} from './screen-memory/screen-memory-controller'
import { VisionOcrClient, resolveVisionOcrExecutable } from './vision-ocr/vision-ocr-client'
import { ScreenMemoryGatewayBridge } from './screen-memory/screen-memory-gateway-bridge'
import { getScreenCapturePermission } from './screen-memory/capture-current-screen'
import { getScreenMemoryDirectory } from './screen-memory/screen-memory-settings'
import { runScreenMemoryBackfill } from './screen-memory/screen-memory-backfill'
import { registerDocumentPdfExportHandler } from './document-pdf-export'
import { registerSystemClipboardHandler } from './system-clipboard'
import { installCrossOriginIsolation } from './cross-origin-isolation'
import { desktopText, setDesktopLocale } from './desktop-locale'
import {
  assertNoEmbeddedDocumentImages,
  DocumentAssetStore,
  DOCUMENT_ASSET_SCHEME,
} from './document-asset-store'
import { OoCliBridge } from '@nxcore/desktop-connector-host/oo-cli-bridge'
import { createConnectorModeStore } from '@nxcore/desktop-connector-host/connector-mode-store'
import {
  OpenConnectorSupervisor,
  type OpenConnectorConnection,
} from '@nxcore/desktop-connector-host/open-connector-supervisor'
import { LarkAuthRunner } from './agent-auth/lark-auth-runner'
import { AgentAuthController } from './agent-auth/controller'
import { ExternalDocumentsGatewayBridge } from './gateway/external-documents-gateway-bridge'
import { startDocumentAssetBridge, type DocumentAssetBridge } from './document-asset-bridge'
import { NtnAuthRunner } from './agent-auth/ntn-auth-runner'
import { TmeetAuthRunner } from './agent-auth/tmeet-auth-runner'
import { createAgentAuthPersistence } from './agent-auth/persistence'
import type {
  AgentAuthEnvironmentStatus,
  AgentAuthStartInput,
  DesktopAgentAuthChallenge,
} from '../shared/agent-auth'
import { BrowserExtensionService } from './browser-extension/browser-extension-service'
import { CLIPPER_ASSET_SCHEME, type BrowserExtensionStatus } from '../shared/browser-extension'
import { OBSIDIAN_VAULT_ASSET_SCHEME, type ObsidianImportResult, type ObsidianImportTarget } from '../shared/obsidian'
import { ObsidianVaultService } from './obsidian/obsidian-vault-service'
import { pushDocumentSaveToVault, trashDocumentInVault } from './obsidian/vault-document-sync'
import { createLocalAgentDiscovery, isSafeLocalAgentPath, probeLocalAgentAcpAdapter } from './local-agents/discovery'
import { installLocalAgentAcpAdapter, resolveLocalAcpAdapterSpawn } from './local-agents/adapter-install'
import { bundledAcpAdaptersRoot, bundledNpmCliPath, localAgentAdaptersRoot } from './local-agents/local-agent-paths'
import { LocalAgentWorkspaceBindingStore } from './local-agents/workspace-binding-store'
import type { LocalAgentInstallation, LocalAgentWorkspaceBinding } from '../shared/local-agents'
import { MigrationsGatewayBridge } from './gateway/migrations-gateway-bridge'
import { MigrationCoordinator } from './migrations/coordinator'
import { OfficePreviewRegistry, type AgentArtifactFailureReason } from './office/office-preview-registry'
import { notifyPreviewRequested, previewRequestFromOpenResult } from './office/preview-request'

// 应用名（悬停图标、窗口标题、安装包）的单一来源是 package.json 的 productName。
const APP_NAME = (createRequire(join(app.getAppPath(), 'package.json'))('./package.json') as { productName?: string })
  .productName || 'EverRoom'
// 数据目录名不跟显示名走：改名时沿用 Perago，已有的账号、对话和本地数据原地仍在。
const DATA_DIRECTORY_NAME = 'Perago'

function loadPackagedEnvironment(): void {
  if (!app.isPackaged) return
  try {
    const values = JSON.parse(readFileSync(join(process.resourcesPath, 'packaged-env.json'), 'utf8')) as Record<string, unknown>
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === 'string' && !process.env[name]) process.env[name] = value
    }
  } catch (error) {
    console.warn('Packaged environment file unavailable; using process environment.', error)
  }
}

loadPackagedEnvironment()

interface IpcRateLimitNotice {
  __everroomRateLimited: true
  message: string
}

async function rateLimitAware<T>(operation: () => Promise<T>): Promise<T | IpcRateLimitNotice> {
  try {
    return await operation()
  } catch (error) {
    if (!isSaasRateLimitError(error)) throw error
    return { __everroomRateLimited: true, message: error.message }
  }
}

const appDataDirectory = app.getPath('appData')
const defaultDataDirectory = join(appDataDirectory, DATA_DIRECTORY_NAME)
const envFilePath = process.env.NXCORE_ENV_FILE?.trim() || join(defaultDataDirectory, '.env')
if (existsSync(envFilePath)) loadEnvFile(envFilePath)
const dataDirectory = process.env.NXCORE_DATA_DIR?.trim() || defaultDataDirectory
const resolvedDataDirectory = resolve(dataDirectory)

app.setPath('userData', dataDirectory)
app.setName(APP_NAME)
if (app.isPackaged) {
  const esbuildExecutable = process.platform === 'win32' ? 'esbuild.exe' : join('bin', 'esbuild')
  process.env.ESBUILD_BINARY_PATH = join(
    process.resourcesPath,
    'app.asar.unpacked',
    'node_modules',
    '@esbuild',
    `${process.platform}-${process.arch}`,
    esbuildExecutable,
  )
}
configureDesktopLogger(dataDirectory)
configureSentry(app.getVersion(), app.isPackaged)
if (process.platform === 'darwin') process.title = APP_NAME

protocol.registerSchemesAsPrivileged([
  {
    scheme: DOCUMENT_ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: CLIPPER_ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: OBSIDIAN_VAULT_ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: 'screen-memory-asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    // 网关素材按内容哈希寻址（slides 素材图、风格卡候选/演示页图共用）。
    scheme: 'everroom-material',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
])

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

const SOURCE_CHANNELS = {
  list: 'sources:list',
  listFiles: 'sources:list-files',
  listEvidence: 'sources:list-evidence',
  previewFile: 'sources:preview-file',
  searchEvidence: 'sources:search-evidence',
  changed: 'sources:changed',
  showFile: 'sources:show-file',
  addLocalFolder: 'sources:add-local-folder',
  listDefaultLocalFolders: 'sources:list-default-local-folders',
  connectDefaultLocalFolders: 'sources:connect-default-local-folders',
  addGitHub: 'sources:add-github',
  addGoogleDocs: 'sources:add-google-docs',
  addNotion: 'sources:add-notion',
  sync: 'sources:sync',
  setPaused: 'sources:set-paused',
  disconnect: 'sources:disconnect',
} as const

const OBSIDIAN_CHANNELS = {
  discover: 'obsidian:discover',
  pickCandidate: 'obsidian:pick-candidate',
  importCandidate: 'obsidian:import-candidate',
  discoveryChanged: 'obsidian:discovery-changed',
  list: 'obsidian:list',
  tree: 'obsidian:tree',
  readNote: 'obsidian:read-note',
  saveNote: 'obsidian:save-note',
  createNote: 'obsidian:create-note',
  moveNote: 'obsidian:move-note',
  trashNote: 'obsidian:trash-note',
  addAttachment: 'obsidian:add-attachment',
  rescan: 'obsidian:rescan',
  disconnect: 'obsidian:disconnect',
  changed: 'obsidian:changed',
} as const

const GATEWAY_CHANNELS = {
  status: 'gateway:status',
} as const
const MIGRATION_CHANNELS = {
  discover: 'migrations:discover', chooseOpenClaw: 'migrations:choose-openclaw', importOpenClaw: 'migrations:import-openclaw',
  localAgentSources: 'migrations:local-agent-sources', chooseLocalAgentDirectory: 'migrations:choose-local-agent-directory', importLocalAgentMigration: 'migrations:import-local-agent-migration',
  importCherry: 'migrations:import-cherry', setCherrySync: 'migrations:set-cherry-sync', exportCherry: 'migrations:export-cherry',
  importNotionZip: 'migrations:import-notion-zip', sources: 'migrations:sources', runs: 'migrations:runs', cancel: 'migrations:cancel',
  retry: 'migrations:retry', reimport: 'migrations:reimport', clear: 'migrations:clear', conversations: 'migrations:conversations',
  preview: 'migrations:preview', progress: 'migrations:progress',
} as const
const BROWSER_EXTENSION_CHANNELS = {
  status: 'browser-extension:status',
  install: 'browser-extension:install',
  openDirectory: 'browser-extension:open-directory',
  openBrowserPage: 'browser-extension:open-browser-page',
  createPairing: 'browser-extension:create-pairing',
  revoke: 'browser-extension:revoke',
} as const
const RUNTIME_CONFIG_CHANNELS = {
  get: 'runtime-config:get',
  saveUser: 'runtime-config:save-user',
  clearUser: 'runtime-config:clear-user',
  relayReady: 'runtime-config:relay-ready',
  selectSource: 'runtime-config:select-source',
  test: 'runtime-config:test',
} as const

const CONNECTOR_CHANNELS = {
  runtimeStatus: 'nango-connector:runtime-status', status: 'nango-connector:status', providers: 'nango-connector:providers', oauthConfigs: 'nango-connector:oauth-configs', startAuthorization: 'nango-connector:start-authorization', authorizationStatus: 'nango-connector:authorization-status', remoteAccount: 'nango-connector:remote-account', registerConnection: 'nango-connector:register-connection', createWebcalSubscription: 'nango-connector:create-webcal-subscription', disableConnection: 'nango-connector:disable-connection', enableConnection: 'nango-connector:enable-connection', purgeConnection: 'nango-connector:purge-connection', triggerSync: 'nango-connector:trigger-sync', cancelRun: 'nango-connector:cancel-run', listScopes: 'nango-connector:list-scopes', listRuns: 'nango-connector:list-runs', listMail: 'nango-connector:list-mail', listFailures: 'nango-connector:list-failures', listDocuments: 'nango-connector:list-documents', readDocument: 'nango-connector:read-document', listRecords: 'nango-connector:list-records', recordTotals: 'nango-connector:record-totals', armFault: 'nango-connector:arm-fault',
} as const
const OPEN_CONNECTOR_CHANNELS = {
  status: 'open-connector:status',
  execute: 'open-connector:execute',
  cancel: 'open-connector:cancel',
  openConsole: 'open-connector:open-console',
  mode: 'open-connector:mode',
  setMode: 'open-connector:set-mode',
  startAuthorization: 'open-connector:start-authorization',
} as const

const AGENT_AUTH_CHANNELS = {
  status: 'agent-auth:status',
  start: 'agent-auth:start',
  resume: 'agent-auth:resume',
  cancel: 'agent-auth:cancel',
  disconnect: 'agent-auth:disconnect',
} as const

const EXTERNAL_DOCUMENT_CHANNELS = {
  importSearch: 'external-documents:import-search',
  importList: 'external-documents:import-list',
  importListOlder: 'external-documents:import-list-older',
  importExistingInRoom: 'external-documents:import-existing-in-room',
  importBatch: 'external-documents:import-batch',
  importBatchStatus: 'external-documents:import-batch-status',
  activeImportBatch: 'external-documents:active-import-batch',
  cancelImportBatch: 'external-documents:cancel-import-batch',
  importPreview: 'external-documents:import-preview',
  importCommit: 'external-documents:import-commit',
  importRun: 'external-documents:import-run',
  cancelImportRun: 'external-documents:cancel-import-run',
  importHistory: 'external-documents:import-history',
  checkExternalUpdate: 'external-documents:check-external-update',
  applyCandidate: 'external-documents:apply-candidate',
  createExport: 'external-documents:create-export',
  getExport: 'external-documents:get-export',
  confirmExport: 'external-documents:confirm-export',
  retryExport: 'external-documents:retry-export',
  cancelExport: 'external-documents:cancel-export',
  listExports: 'external-documents:list-exports',
  importDiff: 'external-documents:import-diff',
  importStructuredDiff: 'external-documents:import-structured-diff',
  searchExportTargets: 'external-documents:search-export-targets',
} as const

const CONTEXT_ROOM_CHANNELS = {
  list: 'context-rooms:list',
  create: 'context-rooms:create',
  syncSnapshot: 'context-rooms:sync-snapshot',
  checkDuplicates: 'context-rooms:check-duplicates',
  listDuplicateCandidates: 'context-rooms:list-duplicate-candidates',
  updateDuplicateCandidate: 'context-rooms:update-duplicate-candidate',
  previewMerge: 'context-rooms:preview-merge',
  startMerge: 'context-rooms:start-merge',
  suggestMergeNames: 'context-rooms:suggest-merge-names',
  checkRoomDuplicates: 'context-rooms:check-room-duplicates',
  getMergeOperation: 'context-rooms:get-merge-operation',
  retryMerge: 'context-rooms:retry-merge',
  cancelMerge: 'context-rooms:cancel-merge',
  dispatchSelectionRewrite: 'context-rooms:dispatch-selection-rewrite',
  getSubagentInvocation: 'context-rooms:get-subagent-invocation',
  cancelSubagentInvocation: 'context-rooms:cancel-subagent-invocation',
  listRunSubagentInvocations: 'context-rooms:list-run-subagent-invocations',
  listSubagentInvocationEvents: 'context-rooms:list-subagent-invocation-events',
  refreshBrief: 'context-rooms:refresh-brief',
  promoteMemoryItem: 'context-rooms:promote-memory-item',
  overview: 'context-rooms:overview',
  refreshOverview: 'context-rooms:refresh-overview',
  listMails: 'context-rooms:list-mails',
  readMail: 'context-rooms:read-mail',
  roomEntities: 'context-rooms:room-entities',
  completeLocalAction: 'context-rooms:complete-local-action',
} as const

const AGENT_CHANNELS = {
  discoverLocalAgents: 'agent:discover-local-agents',
  checkLocalAgentAdapters: 'agent:check-local-agent-adapters',
  installLocalAgentAdapter: 'agent:install-local-agent-adapter',
  importLocalAgentHistory: 'agent:import-local-agent-history',
  bindLocalAgentWorkspace: 'agent:bind-local-agent-workspace',
  getStatus: 'agent:get-status',
  getUsage: 'agent:get-usage',
  listSessions: 'agent:list-sessions',
  createSession: 'agent:create-session',
  createSessionLink: 'agent:create-session-link',
  listSessionLinks: 'agent:list-session-links',
  markSessionLinkReturned: 'agent:mark-session-link-returned',
  updateSession: 'agent:update-session',
  generateSessionTitle: 'agent:generate-session-title',
  suggestConversationPrompt: 'agent:suggest-conversation-prompt',
  suggestStarterPrompts: 'agent:suggest-starter-prompts',
  deleteSession: 'agent:delete-session',
  getSession: 'agent:get-session',
  getEvents: 'agent:get-events',
  getLocalAgentDispatch: 'agent:get-local-agent-dispatch',
  startRun: 'agent:start-run',
  submitPendingIntent: 'agent:submit-pending-intent',
  cancelRun: 'agent:cancel-run',
  resolveApproval: 'agent:resolve-approval',
  getPermissionMode: 'agent:get-permission-mode',
  setPermissionMode: 'agent:set-permission-mode',
  subscribe: 'agent:subscribe',
  unsubscribe: 'agent:unsubscribe',
} as const

const CURSOR_COMPLETION_AGENT_CHANNELS = {
  createSession: 'cursor-completion-agent:create-session',
  deleteSession: 'cursor-completion-agent:delete-session',
  getEvents: 'cursor-completion-agent:get-events',
  startRun: 'cursor-completion-agent:start-run',
  cancelRun: 'cursor-completion-agent:cancel-run',
  subscribe: 'cursor-completion-agent:subscribe',
  unsubscribe: 'cursor-completion-agent:unsubscribe',
} as const

const DOCUMENT_CHANNELS = {
  list: 'documents:list',
  listTrash: 'documents:list-trash',
  get: 'documents:get',
  listBlocks: 'documents:list-blocks',
  listBlockBacklinks: 'documents:list-block-backlinks',
  listVersions: 'documents:list-versions',
  getVersionSnapshot: 'documents:get-version-snapshot',
  getDiff: 'documents:get-diff',
  versionChangeSummary: 'documents:version-change-summary',
  listDocumentComments: 'documents:list-document-comments',
  createDocumentComment: 'documents:create-document-comment',
  resolveDocumentComment: 'documents:resolve-document-comment',
  deleteDocumentComment: 'documents:delete-document-comment',
  getOverview: 'documents:get-overview',
  generateOverview: 'documents:generate-overview',
  getSectionPreview: 'documents:get-section-preview',
  restoreVersion: 'documents:restore-version',
  resolveBlockReferences: 'documents:resolve-block-references',
  listOperations: 'documents:list-operations',
  startOperation: 'documents:start-operation',
  getOperation: 'documents:get-operation',
  executeOperationCommand: 'documents:execute-operation-command',
  storeImage: 'documents:store-image',
  import: 'documents:import',
  save: 'documents:save',
  delete: 'documents:delete',
  move: 'documents:move',
  moveMany: 'documents:move-many',
  restore: 'documents:restore',
  deletePermanently: 'documents:delete-permanently',
  emptyTrash: 'documents:empty-trash',
  subscribe: 'documents:subscribe',
  unsubscribe: 'documents:unsubscribe',
} as const

const ASR_CHANNELS = {
  requestMicrophoneAccess: 'asr:request-microphone-access',
  getMicrophoneAccessStatus: 'asr:get-microphone-access-status',
  openMicrophoneSettings: 'asr:open-microphone-settings',
  openSystemAudioSettings: 'asr:open-system-audio-settings',
  beginRecording: 'asr:begin-recording',
  appendRecording: 'asr:append-recording',
  uploadRecordingSegment: 'asr:upload-recording-segment',
  segmentTranscribed: 'asr:segment-transcribed',
  finishRecording: 'asr:finish-recording',
  cancelRecording: 'asr:cancel-recording',
  createJob: 'asr:create-job',
  getJob: 'asr:get-job',
  renameSpeaker: 'asr:rename-speaker',
} as const
const PRIVATE_AUDIO_CHANNELS = {
  list: 'private-audio:list',
  download: 'private-audio:download',
  read: 'private-audio:read',
} as const

const REALITY_CHANNELS = {
  listEvents: 'reality:list-events',
  getEvent: 'reality:get-event',
  createEvent: 'reality:create-event',
  finishCapture: 'reality:finish-capture',
  updateTranscript: 'reality:update-transcript',
  addMarker: 'reality:add-marker',
  setImportant: 'reality:set-important',
  confirm: 'reality:confirm',
  discard: 'reality:discard',
  fail: 'reality:fail',
  readAudio: 'reality:read-audio',
  exportTranscript: 'reality:export-transcript',
  subscribe: 'reality:subscribe',
  unsubscribe: 'reality:unsubscribe',
} as const

const ACCOUNT_CHANNELS = {
  status: 'account:status',
  devices: 'account:devices',
  login: 'account:login',
  changePassword: 'account:change-password',
  oidcLogin: 'account:oidc-login',
  invitationCodeValidate: 'account:invitation-code-validate',
  invitationCodeRedeem: 'account:invitation-code-redeem',
  oidcCancel: 'account:oidc-cancel',
  logout: 'account:logout',
  keyringStatus: 'account:keyring-status',
  createPairingSession: 'account:create-pairing-session',
  getPairingSession: 'account:get-pairing-session',
  approvePairingSession: 'account:approve-pairing-session',
  /** 扫码登录：renderer 只传可选 session id，桌面交换凭证不离开主进程。 */
  qrLoginCreate: 'account:qr-login-create',
  qrLoginStatus: 'account:qr-login-status',
  qrLoginExchange: 'account:qr-login-exchange',
  qrLoginCancel: 'account:qr-login-cancel',
  deviceAdmissionReplace: 'account:device-admission-replace',
  deviceAdmissionDismiss: 'account:device-admission-dismiss',
  /** 中转额度视图：必须挂在被路由的分组里——handle() 只写注册表，
   *  通道不在 channelGroups 中就不会安装 ipcMain.handle（引入提交漏了这行，
   *  已登录开设置页每次都报 No handler registered）。 */
  aiRelayStatus: 'ai-relay:status',
  /** SaaS 权威额度判定（402/403 后置 true）：启动闸门用它区分「额度耗尽」
   *  与「服务未就绪」，keeper 未起/未判定返回 false。 */
  aiRelayVerdict: 'ai-relay:verdict',
} as const

const TRANSCRIPTION_CHANNELS = {
  syncPrivate: 'transcription:sync-private',
  listPrivate: 'transcription:list-private',
  listTags: 'transcription:list-tags',
  replaceSummaryTags: 'transcription:replace-summary-tags',
  renameTag: 'transcription:rename-tag',
  mergeTag: 'transcription:merge-tag',
} as const

const MEMORY_CHANNELS = {
  overview: 'memory:overview',
  startOnboarding: 'memory:onboarding:start',
  /** 渲染层记忆引导结束（完成/跳过/放行）→ 解除云端同步延迟。 */
  onboardingFinished: 'memory:onboarding-finished',
  listAtomic: 'memory:list-atomic',
  listRoomMemories: 'memory:list-room-memories',
  searchAtomic: 'memory:search-atomic',
  updateAtomic: 'memory:update-atomic',
  deleteAtomic: 'memory:delete-atomic',
  setAtomicRoom: 'memory:set-atomic-room',
  listScenarios: 'memory:list-scenarios',
  readScenario: 'memory:read-scenario',
  readCore: 'memory:read-core',
  writeCore: 'memory:write-core',
  listConversations: 'memory:list-conversations',
  searchConversations: 'memory:search-conversations',
  deleteConversations: 'memory:delete-conversations',
  importMarkdown: 'memory:import-markdown',
  pickMarkdownFiles: 'memory:pick-markdown-files',
  listDocuments: 'memory:documents:list',
  getDocument: 'memory:documents:get',
  deleteDocument: 'memory:documents:delete',
  atomicProvenance: 'memory:atomic-provenance',
  captureDocumentRewrite: 'memory:capture-document-rewrite',
} as const

const SEARCH_CHANNELS = {
  invoke: 'search:invoke',
  status: 'search:status',
  prioritize: 'search:prioritize',
  messageContext: 'search:message-context',
} as const

const MCP_CHANNELS = {
  listServers: 'mcp:servers:list',
  saveServers: 'mcp:servers:save',
} as const

const EXTERNAL_CALL_CHANNELS = {
  listPolicies: 'external-calls:policies:list',
  savePolicy: 'external-calls:policies:save',
  deletePolicy: 'external-calls:policies:delete',
  listUsage: 'external-calls:usage:list',
  listAudits: 'external-calls:audits:list',
} as const

const KNOWLEDGE_CHANNELS = {
  listRooms: 'knowledge:rooms:list',
  getRoomContext: 'knowledge:rooms:context',
  upsertRoom: 'knowledge:rooms:upsert',
  deleteRoom: 'knowledge:rooms:delete',
  getRoomGraph: 'knowledge:room-graph:get',
  getRoomRelations: 'knowledge:room-relations:list',
  getRoomRelationEvidence: 'knowledge:room-relations:evidence',
  createRoomRelation: 'knowledge:room-relations:create',
  updateRoomRelation: 'knowledge:room-relations:update',
  removeManualRoomRelation: 'knowledge:room-relations:remove-manual',
  listWikiPages: 'knowledge:wiki:pages',
  retryWikiBuild: 'knowledge:wiki:rebuild',
  readWikiPage: 'knowledge:wiki:page-read',
  listWikis: 'knowledge:wikis:list',
  getWikiGraph: 'knowledge:wiki:graph',
  listEntities: 'knowledge:entities:list',
  getEntity: 'knowledge:entities:get',
  promoteEntity: 'knowledge:entities:promote',
  promoteEntities: 'knowledge:entities:promote-batch',
  suppressEntity: 'knowledge:entities:suppress',
  suppressEntities: 'knowledge:entities:suppress-batch',
  restoreSuppressedEntity: 'knowledge:entities:restore',
  mergeEntity: 'knowledge:entities:merge',
  listUnmatched: 'knowledge:unmatched:list',
  retryUnmatched: 'knowledge:unmatched:retry',
  ignoreUnmatched: 'knowledge:unmatched:ignore',
  listRules: 'knowledge:rules:list',
  deleteRule: 'knowledge:rules:delete',
  attachDoc: 'knowledge:docs:attach',
  listRecentDecisions: 'knowledge:decisions:list',
  routeStatus: 'knowledge:route:status',
  proposeRooms: 'knowledge:rooms:propose',
  emergence: 'knowledge:rooms:emergence',
  getRouteMindmap: 'knowledge:rooms:route-mindmap',
  routeMindmapAction: 'knowledge:rooms:route-mindmap-action',
  revertDecision: 'knowledge:route:revert',
  getPreferences: 'knowledge:preferences:get',
  updatePreferenceContent: 'knowledge:preferences:user-content',
  updatePreferenceSettings: 'knowledge:preferences:settings',
  refreshPreferences: 'knowledge:preferences:refresh',
  listRoomFiles: 'knowledge:files:list',
  readFileMarkdown: 'knowledge:files:markdown',
  revealFile: 'knowledge:files:reveal',
  openFile: 'knowledge:files:open',
} as const

const FILES_CHANNELS = {
  list: 'files:list',
  catalogEntry: 'files:catalog-entry',
  listClipCaptures: 'files:clipper-captures:list',
  getClipCaptureDetail: 'files:clipper-captures:detail',
  setClipCaptureFavorite: 'files:clipper-captures:favorite',
  get: 'files:get',
  readMarkdown: 'files:read-markdown',
  readDataUrl: 'files:read-data-url',
  getClipCapture: 'files:clipper-capture:get',
  rename: 'files:rename',
  pinClusterTitle: 'files:pin-cluster-title',
  delete: 'files:delete',
  reveal: 'files:reveal',
  exportReveal: 'files:export-reveal',
  openOriginal: 'files:open-original',
  pickAndImport: 'files:pick-and-import',
  pickPaths: 'files:pick-paths',
  importPathsOnce: 'files:import-paths-once',
  cancelImport: 'files:cancel-import',
  importArtifacts: 'files:import-artifacts',
  importAgentAttachments: 'files:import-agent-attachments',
  importProgress: 'files:import-progress',
  listHighRiskReviews: 'files:high-risk-reviews:list',
  resolveHighRiskReview: 'files:high-risk-reviews:resolve',
  highRiskReviewsChanged: 'files:high-risk-reviews:changed',
} as const

const INGEST_CHANNELS = {
  listEvents: 'ingest:events:list',
  getFilterRules: 'ingest:filter-rules:get',
  updateFilterPreference: 'ingest:filter-rules:update-preference',
  reinstateEvent: 'ingest:events:reinstate',
  deleteEvent: 'ingest:events:delete',
  getEventContent: 'ingest:events:content',
  getPause: 'ingest:pause:get',
  setPause: 'ingest:pause:set',
} as const

const THESIS_FORMAT_CHANNELS = {
  listCards: 'thesis-format:cards:list',
  parseFromLibrary: 'thesis-format:parse:library',
  pickAndParse: 'thesis-format:parse:pick',
  parseUpload: 'thesis-format:parse:upload',
  removeCard: 'thesis-format:cards:remove',
  deleteTemplate: 'thesis-format:template:delete',
  reformat: 'thesis-format:reformat',
  reformatStart: 'thesis-format:reformat:start',
  reformatStatus: 'thesis-format:reformat:status',
  exportPdf: 'thesis-format:export:pdf',
  cardChanged: 'thesis-format:card-changed',
} as const

const SCREEN_CAPTURE_CHANNELS = {
  captureCurrentWindow: 'screen-capture:capture-current-window',
  start: 'screen-capture:start',
  updateInterval: 'screen-capture:update-interval',
  stop: 'screen-capture:stop',
  status: 'screen-capture:status',
  appInfo: 'screen-capture:app-info',
  openPermissionSettings: 'screen-capture:open-permission-settings',
  startAppDrag: 'screen-capture:start-app-drag',
  relaunchApp: 'screen-capture:relaunch-app',
} as const

const PERCEPTION_CHANNELS = {
  settings: 'perception:settings',
  updateOnlineVlm: 'perception:update-online-vlm',
  nodes: 'perception:nodes',
  node: 'perception:node',
  retry: 'perception:retry',
  delete: 'perception:delete',
} as const

const DIARY_CHANNELS = {
  settings: 'diary:settings',
  updateSettings: 'diary:update-settings',
  generate: 'diary:generate',
  run: 'diary:run',
  activeRun: 'diary:active-run',
  days: 'diary:days',
  day: 'diary:day',
} as const

/** FA 工作台只读数据：名单、今日、项目详情与时间线、机构档案。 */
/** 资料整理：读结果、发起整理、读一处原文、标缺口、确认一条。 */
const FA_MATERIALS_CHANNELS = {
  summary: 'fa-materials:summary',
  run: 'fa-materials:run',
  evidence: 'fa-materials:evidence',
  markGap: 'fa-materials:mark-gap',
  confirm: 'fa-materials:confirm',
} as const

const FA_WORKBENCH_CHANNELS = {
  sidebar: 'fa-workbench:sidebar',
  today: 'fa-workbench:today',
  project: 'fa-workbench:project',
  timeline: 'fa-workbench:timeline',
  materials: 'fa-workbench:materials',
  institution: 'fa-workbench:institution',
  summary: 'fa-workbench:summary',
} as const

/** FA 内容区的数据通道：项目、工作项、对接记录等每张表一套列出、取一条、新增、修改、删除。 */
const FA_DATA_CHANNELS = {
  list: 'fa-data:list',
  get: 'fa-data:get',
  create: 'fa-data:create',
  update: 'fa-data:update',
  remove: 'fa-data:remove',
  save: 'fa-data:save',
  confirm: 'fa-data:confirm',
  confirmWithEdits: 'fa-data:confirm-with-edits',
  registerRoom: 'fa-data:register-room',
  moveOnBoard: 'fa-data:move-on-board',
  importPreview: 'fa-data:import-preview',
  importRun: 'fa-data:import-run',
  importLast: 'fa-data:import-last',
} as const

/** FA 云端同步：设置页看状态、立即同步；打不开的项目文件从云端取原件。 */
const FA_SYNC_CHANNELS = {
  status: 'fa-sync:status',
  ownership: 'fa-sync:ownership',
  ownershipAfterSync: 'fa-sync:ownership-after-sync',
  ownershipChanged: 'fa-sync:ownership-changed',
  run: 'fa-sync:run',
  materializeDocument: 'fa-sync:materialize-document',
  materializeLogo: 'fa-sync:materialize-logo',
  replaceDealLogo: 'fa-sync:replace-deal-logo',
  importLogos: 'fa-sync:import-logos',
} as const

/** FA 团队：管理员在本机管理本团队的在职成员。 */
const FA_TEAM_CHANNELS = {
  members: 'fa-team:members',
  invite: 'fa-team:invite',
  updateProfile: 'fa-team:update-profile',
  changeRole: 'fa-team:change-role',
  offboard: 'fa-team:offboard',
  reactivate: 'fa-team:reactivate',
} as const

/** FA 会议：会前简报、会议条目的确认和驳回、按链接导入、项目里的会议。 */
const FA_MEETING_CHANNELS = {
  brief: 'fa-meeting:brief',
  refreshBrief: 'fa-meeting:brief-refresh',
  refreshBriefReport: 'fa-meeting:brief-report-refresh',
  exportBrief: 'fa-meeting:brief-export',
  inboxItem: 'fa-meeting:inbox-item',
  confirm: 'fa-meeting:confirm',
  reject: 'fa-meeting:reject',
  importMeeting: 'fa-meeting:import',
  projectMeetings: 'fa-meeting:project-meetings',
  status: 'fa-meeting:status',
} as const

/** slides 配图过目卡：后台逐张生成期间的会话快照轮询。 */
const SLIDES_CHANNELS = {
  pageImagesStatus: 'slides:page-images-status',
} as const

const WRITING_STYLE_CHANNELS = {
  profile: 'writing-style:get',
  settings: 'writing-style:get-settings',
  updateSettings: 'writing-style:update-settings',
  userContent: 'writing-style:get-user-content',
  replaceUserContent: 'writing-style:replace-user-content',
  regenerateUserContent: 'writing-style:regenerate-user-content',
  recompute: 'writing-style:recompute',
  backfill: 'writing-style:backfill',
  corpus: 'writing-style:list-corpus',
  setExclusion: 'writing-style:set-exclusion',
  insights: 'writing-style:list-insights',
  snoozeInsight: 'writing-style:snooze-insight',
  confirmInsight: 'writing-style:confirm-insight',
  completionFeedback: 'writing-style:completion-feedback',
} as const

const AGENT_SCHEDULER_CHANNELS = {
  list: 'agent-scheduler:list',
  create: 'agent-scheduler:create',
  update: 'agent-scheduler:update',
  remove: 'agent-scheduler:remove',
  runNow: 'agent-scheduler:run-now',
} as const

// 外部 Agent 访问（PRD 第 7 章）：连接管理/自检/示例查询/安装代写/调试数据 +
// 桌面侧固定端口设置与网关重启（安装到外部工具的配置依赖稳定地址）。
const AGENT_ACCESS_CHANNELS = {
  listConnections: 'agent-access:list-connections',
  createConnection: 'agent-access:create-connection',
  updateConnection: 'agent-access:update-connection',
  revokeConnection: 'agent-access:revoke-connection',
  rotateToken: 'agent-access:rotate-token',
  submissions: 'agent-access:submissions',
  events: 'agent-access:events',
  selftest: 'agent-access:selftest',
  exampleQuery: 'agent-access:example-query',
  install: 'agent-access:install',
  uninstall: 'agent-access:uninstall',
  settingsGet: 'agent-access:settings-get',
  settingsSetFixedPort: 'agent-access:settings-set-fixed-port',
  restartGateway: 'agent-access:restart-gateway',
} as const

// 窗口先显示、服务后台初始化:所有 IPC 通道提前挂上路由,处理器注册前先等待就绪。
// IpcHandler 的 never 参数让任意签名的处理器都可直接注册。
type IpcHandler = (event: Electron.IpcMainInvokeEvent, ...args: never[]) => unknown
type StoredHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown
type IpcHandlerGroup<TChannels extends Record<string, string>> = {
  [TKey in keyof TChannels]: IpcHandler
}
const handlerRegistry = new Map<string, StoredHandler>()
let resolveServicesReady: (() => void) | null = null
let rejectServicesReady: ((error: Error) => void) | null = null
const servicesReady = new Promise<void>((resolve, reject) => {
  resolveServicesReady = resolve
  rejectServicesReady = reject
})
servicesReady.catch(() => {
  // 初始化失败的传播由启动流程负责;这里只吞掉无调用方时的未处理拒绝。
})

function handle(channel: string, handler: IpcHandler): void {
  handlerRegistry.set(channel, handler as StoredHandler)
}

function handleGroup<TChannels extends Record<string, string>>(
  channels: TChannels,
  handlers: IpcHandlerGroup<TChannels>,
): void {
  for (const key of Object.keys(channels) as Array<keyof TChannels>) {
    handle(channels[key], handlers[key])
  }
}

function installIpcRouters(): void {
  const channelGroups = [
    SOURCE_CHANNELS,
    OBSIDIAN_CHANNELS,
    GATEWAY_CHANNELS,
    RUNTIME_CONFIG_CHANNELS,
    OPEN_CONNECTOR_CHANNELS,
    AGENT_AUTH_CHANNELS,
    EXTERNAL_DOCUMENT_CHANNELS,
    CONTEXT_ROOM_CHANNELS,
    AGENT_CHANNELS,
    CURSOR_COMPLETION_AGENT_CHANNELS,
    DOCUMENT_CHANNELS,
    ASR_CHANNELS,
    PRIVATE_AUDIO_CHANNELS,
    REALITY_CHANNELS,
    ACCOUNT_CHANNELS,
    TRANSCRIPTION_CHANNELS,
    MEMORY_CHANNELS,
    SEARCH_CHANNELS,
    KNOWLEDGE_CHANNELS,
    MCP_CHANNELS,
    EXTERNAL_CALL_CHANNELS,
    FILES_CHANNELS,
    INGEST_CHANNELS,
    MIGRATION_CHANNELS,
    SCREEN_CAPTURE_CHANNELS,
    SCREEN_MEMORY_CHANNELS,
    BROWSER_EXTENSION_CHANNELS,
    PERCEPTION_CHANNELS,
    DIARY_CHANNELS,
    FA_WORKBENCH_CHANNELS,
    FA_MATERIALS_CHANNELS,
    FA_DATA_CHANNELS,
    FA_SYNC_CHANNELS,
    FA_TEAM_CHANNELS,
    FA_MEETING_CHANNELS,
    AGENT_SCHEDULER_CHANNELS,
    AGENT_ACCESS_CHANNELS,
    WRITING_STYLE_CHANNELS,
    SLIDES_CHANNELS,
    THESIS_FORMAT_CHANNELS,
  ]
  for (const group of channelGroups) {
    for (const channel of Object.values(group)) {
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        const handler = handlerRegistry.get(channel)
        if (handler) return handler(event, ...args)
        return servicesReady.then(() => {
          const ready = handlerRegistry.get(channel)
          if (!ready) throw new Error(`服务尚未提供 ${channel}。`)
          return ready(event, ...args)
        })
      })
    }
  }
}

function publishBrowserExtensionStatus(status: BrowserExtensionStatus): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(BROWSER_EXTENSION_CHANNELS.status, status)
    }
  }
}

function registerBrowserExtensionHandlers(service: BrowserExtensionService): void {
  browserExtensionService = service
  service.onStatus((status) => publishBrowserExtensionStatus(status))
  service.onMessage((message) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('browser-extension:message', message)
      }
    }
  })
  handle(BROWSER_EXTENSION_CHANNELS.status, () => service.getStatus())
  handle(BROWSER_EXTENSION_CHANNELS.install, () => service.install())
  handle(BROWSER_EXTENSION_CHANNELS.openDirectory, () => service.openDevelopmentExtension())
  handle(BROWSER_EXTENSION_CHANNELS.openBrowserPage, () => service.openBrowserExtensionsPage())
  handle(BROWSER_EXTENSION_CHANNELS.createPairing, () => service.createPairing())
  handle(BROWSER_EXTENSION_CHANNELS.revoke, () => service.revoke())
}

let localDataService: LocalDataService | null = null
let obsidianVaultService: ObsidianVaultService | null = null
let gatewaySupervisor: GatewaySupervisor | null = null
let agentAccessSettingsStore: AgentAccessSettingsStore | null = null
/** 系统代理探测结果（app 启动时求值一次，supervisor getter 每次 respawn 读取）。 */
let gatewayProxyEnv: Record<string, string> = {}
/** gateway:recover 的 in-flight 去重（网络失败风暴时并发请求只触发一次恢复）。 */
let gatewayRecoverInFlight: Promise<{ ok: boolean; reason?: 'not-started' | 'recover-failed' }> | null = null
let browserExtensionService: BrowserExtensionService | null = null
let clipperAssetBridge: FilesGatewayBridge | null = null
let runtimeConfigBridge: RuntimeConfigBridge | null = null
let cursorCompletionSupervisor: GatewaySupervisor | null = null
let ooCliBridge: OoCliBridge | null = null
/** OpenConnector 控制台地址（local=本地运行时；SaaS=oo 会话 baseUrl）；bridge 未建时为 null。 */
let connectorConsoleBaseUrl: string | null = null
let agentAuthController: AgentAuthController | null = null
let documentAssetBridge: DocumentAssetBridge | null = null
let openConnectorSupervisor: OpenConnectorSupervisor | null = null
let connectorModeStoreRef: ReturnType<typeof createConnectorModeStore> | null = null
const activeConnectorModeStore = () => connectorModeStoreRef
// SaaS 连接层（connector-mode = 'saas'）：oo 会话由登录后向 SaaS 换取
// （POST /app/connectors/oo/token → {baseUrl, token}），客户端直连 oo 数据面。
let connectorOoGatewayEnv: Record<string, string> = {}
let connectorOoAppliedEnvJson = '{}'
let connectorOoSessionCache: { userId: string; session: ConnectorOoSession | null } | null = null
let connectorOoUserId: string | null = null
let saasConnectorBridge: SaasConnectorBridge | null = null
const connectorTombstones = createConnectorTombstoneStore(dataDirectory)
let connectorReconcileTimer: NodeJS.Timeout | null = null
let openConnectorConsoleWindow: BrowserWindow | null = null
let memoryCoreSupervisor: MemoryCoreSupervisor | null = null
let knowledgeServiceSupervisor: KnowledgeServiceSupervisor | null = null
let agentGatewayBridge: AgentGatewayBridge | null = null
let cursorCompletionAgentBridge: AgentGatewayBridge | null = null
let documentGatewayBridge: DocumentGatewayBridge | null = null
let realityGatewayBridge: RealityGatewayBridge | null = null
let perceptionGatewayBridge: PerceptionGatewayBridge | null = null
let diaryGatewayBridge: DiaryGatewayBridge | null = null
let faWorkbenchGatewayBridge: FaWorkbenchGatewayBridge | null = null
let faMaterialsGatewayBridge: FaMaterialsGatewayBridge | null = null
let faDataGatewayBridge: FaDataGatewayBridge | null = null
let faSyncGatewayBridge: FaSyncGatewayBridge | null = null
/** 本机 FA 数据归属：上次交给网关的账号、交账号那一轮还没跑完、最近一次结果。 */
let lastPushedAccountId: string | null = null
let ownershipSyncInFlight: Promise<FaDataOwnership | null> | null = null
/** 在途那次交的是哪个账号。 */
let ownershipPushedId: string | null = null
let lastFaOwnership: FaDataOwnership | null = null
/** FA 云同步的后台同步器：登录后每 5 分钟一次，登出停。 */
let faSyncScheduler: ReturnType<typeof setInterval> | null = null
let faLogoDownloader: FaLogoDownloader | null = null
let faMeetingGatewayBridge: FaMeetingGatewayBridge | null = null
let writingStyleGatewayBridge: WritingStyleGatewayBridge | null = null
let agentSchedulerGatewayBridge: AgentSchedulerGatewayBridge | null = null
let agentAccessGatewayBridge: AgentAccessGatewayBridge | null = null
let agentAccessInstaller: AgentAccessInstaller | null = null
let connectorGatewayBridge: ConnectorGatewayBridge | null = null
let migrationCoordinator: MigrationCoordinator | null = null
let recordingStore: RecordingStore | null = null
let recordingSegmentUploader: RecordingSegmentUploader | null = null
let privateAudioSync: PrivateAudioSyncService | null = null
let saasClient: SaasClient | null = null
let agentStatusReporter: AgentStatusReporter | null = null
let sessionLeaseKeeper: SessionLeaseKeeper | null = null
let aiRelayKeeper: AiRelayKeeper | null = null
let remoteAgentCommandClient: RemoteAgentCommandClient | null = null
let agentNotificationBridgeServer: AgentNotificationBridgeServer | null = null
let officeBridgeServer: OfficeBridgeServer | null = null
/** Agent 生成文档入库用的长驻 FilesGatewayBridge（启动流程 L3662 实例就位后赋值）。 */
let officeFilesBridge: FilesGatewayBridge | null = null
let macosPushNotifications: MacosPushNotificationService | null = null
let pendingAgentNotificationTarget: AgentNotificationTarget | null = null
let privateTranscriptionSync: PrivateTranscriptionSyncService | null = null
let privateSyncScheduler: PrivateSyncScheduler | null = null
let transcriptionProcessingCoordinator: TranscriptionProcessingCoordinator | null = null
let shutdownStarted = false
let clearUserDataOnQuit = false
const officePreviewRegistry = new OfficePreviewRegistry(
  8_000,
  // everroom-material:// 素材回源：文件桥惰性取（网关启动后才赋值），每次调用现建（闭包零成本）。
  () => createEverroomMaterialResolver(() => officeFilesBridge),
)
/** 论文格式网关桥：网关就绪后赋值；pick 直传共用同一实例。 */
let thesisFormatBridgeRef: ThesisFormatGatewayBridge | null = null

/** office:agent-file 事件扇出到所有渲染窗口（生成进度/完成 + 编辑回填结果共用通道）。 */
function broadcastOfficeAgentFileEvent(event: OfficeAgentFileEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('office:agent-file', event)
  }
}

/** office:agent-ask 扇出：slides「AI 修改」弹层转发 → 渲染层注入对应 Room 对话框。 */
function broadcastAgentAskEvent(event: AgentAskForwardEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('office:agent-ask', event)
  }
}

/** office:ask-queue-action 扇出：编辑器内批注锚点的动作（全部发送 / 移除 / 改写）→ 渲染层队列事实。 */
function broadcastAskQueueActionEvent(event: OfficeAskQueueActionEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('office:ask-queue-action', event)
  }
}

/** 数值锚点字段：有限数字才收（渲染层可能传 NaN/字符串）。 */
function askAnchorNumber(value: unknown): number | undefined {
  return Number.isFinite(Number(value)) ? Number(value) : undefined
}

/** 文本锚点字段：截断长度上限，避免渲染层把长文本塞进编辑器 IPC。 */
function askAnchorText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text ? text.slice(0, max) : undefined
}

/**
 * office:ask-queue-sync 的单条归一化：只保留四种编辑器契约里的锚点字段。
 * 队列事实在渲染层，主进程只做透传，不理解的字段一律丢弃。
 */
function normalizeAskQueueAnchor(raw: unknown): OfficeAskAnchor | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const anchor: OfficeAskAnchor = {}
  const fromBlockIndex = askAnchorNumber(value.fromBlockIndex)
  const toBlockIndex = askAnchorNumber(value.toBlockIndex)
  if (fromBlockIndex !== undefined) anchor.fromBlockIndex = Math.max(0, Math.trunc(fromBlockIndex))
  if (toBlockIndex !== undefined) anchor.toBlockIndex = Math.max(0, Math.trunc(toBlockIndex))
  const kind = askAnchorText(value.kind, 24)
  if (kind) anchor.kind = kind
  const sheetId = askAnchorText(value.sheetId, 120)
  if (sheetId) anchor.sheetId = sheetId
  const sheetName = askAnchorText(value.sheetName, 120)
  if (sheetName) anchor.sheetName = sheetName
  const range = askAnchorText(value.range, 64)
  if (range) anchor.range = range
  const slideIndex = askAnchorNumber(value.slideIndex)
  if (slideIndex !== undefined) anchor.slideIndex = Math.max(0, Math.trunc(slideIndex))
  if (Array.isArray(value.elementIds)) {
    const elementIds = value.elementIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .slice(0, 20)
      .map((id) => id.slice(0, 120))
    if (elementIds.length > 0) anchor.elementIds = elementIds
  }
  const pageIndex = askAnchorNumber(value.pageIndex)
  if (pageIndex !== undefined) anchor.pageIndex = Math.max(0, Math.trunc(pageIndex))
  if (Array.isArray(value.quads)) {
    const quads = value.quads
      .filter((quad): quad is unknown[] => Array.isArray(quad))
      .slice(0, 200)
      .map((quad) => quad.slice(0, 8).map((entry) => Number(entry)))
      .filter((quad) => quad.length >= 4 && quad.every((entry) => Number.isFinite(entry)))
    if (quads.length > 0) anchor.quads = quads
  }
  return Object.keys(anchor).length > 0 ? anchor : undefined
}

const queuedProtocolUrls: string[] = []
let screenshotOutbox: ScreenshotOutbox | null = null
const captureAndQueueCurrentWindow = async () => {
  const result = await captureUserScreen()
  if (result.ok) await screenshotOutbox?.enqueue(result).catch(() => undefined)
  return result
}
const screenshotScheduler = createWindowScreenshotScheduler(captureAndQueueCurrentWindow)

const visionOcrClient = new VisionOcrClient()
let screenMemoryPersistence: ScreenMemoryIntervalPersistence = { saveInterval: async () => undefined }
let screenMemoryControllerSummaryDispatch: ((allowed: boolean) => Promise<void>) | undefined
const screenMemoryController: ScreenMemoryController = createScreenMemoryController({
  ocr: visionOcrClient,
  persist: { saveInterval: (interval) => screenMemoryPersistence.saveInterval(interval) },
  setSummaryDispatch: (allowed) => screenMemoryControllerSummaryDispatch?.(allowed) ?? Promise.resolve(),
})

function sendPendingAgentNotificationTarget(): void {
  const target = pendingAgentNotificationTarget
  const window = BrowserWindow.getAllWindows()[0]
  if (!target || !window || window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.isLoadingMainFrame()) return
  pendingAgentNotificationTarget = null
  window.webContents.send('notifications:open-target', target)
}

function openAgentNotificationTarget(target: AgentNotificationTarget): void {
  pendingAgentNotificationTarget = target
  let window = BrowserWindow.getAllWindows()[0]
  if (!window || window.isDestroyed()) {
    window = createWindow()
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  sendPendingAgentNotificationTarget()
}

app.on('ready', (_event, launchInfo) => {
  const target = parseAgentNotificationTarget(launchInfo)
  if (target) pendingAgentNotificationTarget = target
})

ipcMain.on('notifications:renderer-ready', () => sendPendingAgentNotificationTarget())

function logRendererRequestError(input: unknown): void {
  if (!input || typeof input !== 'object') return
  const value = input as { channel?: unknown; message?: unknown; severity?: unknown }
  if (typeof value.channel !== 'string' || typeof value.message !== 'string') return
  const channel = value.channel.slice(0, 120)
  const message = value.message.slice(0, 2_000)
  const notice = value.severity === 'notice'
  logDesktop('renderer', notice ? 'warn' : 'error', { event: notice ? 'renderer.request.notice' : 'renderer.request.error', channel, message })
}

ipcMain.on('app:request-error', (_event, input: unknown) => logRendererRequestError(input))
const getSystemLocale = (): string => app.getSystemLocale()
ipcMain.on('app:get-system-locale-sync', (event) => {
  event.returnValue = getSystemLocale()
})
ipcMain.handle('app:get-system-locale', () => getSystemLocale())
ipcMain.handle('app:clear-user-data', () => {
  const target = parse(resolvedDataDirectory)
  if (resolvedDataDirectory === target.root || resolvedDataDirectory === resolve(appDataDirectory) || resolvedDataDirectory === resolve(process.cwd())) {
    throw new Error('Refusing to clear an unsafe application data path.')
  }
  clearUserDataOnQuit = true
  app.quit()
})
ipcMain.on('app:set-locale', (_event, locale: unknown) => setDesktopLocale(locale))

// Windows 自绘标题栏的窗口控制（macOS 用系统红绿灯按钮，不经过这里）。
ipcMain.handle('window:minimize', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize()
})
ipcMain.handle('window:toggle-maximize', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return
  if (window.isMaximized()) window.unmaximize()
  else window.maximize()
})
ipcMain.handle('window:close', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close()
})
ipcMain.handle('window:get-state', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  return { maximized: window?.isMaximized() ?? false }
})

function logRendererDiagnostic(input: unknown): void {
  if (!input || typeof input !== 'object') return
  const value = input as { module?: unknown; level?: unknown; event?: unknown }
  if (value.module !== 'document-cursor-completion' && value.module !== 'context-room-overview'
    && value.module !== 'block-index-mark' && value.module !== 'document-focus') return
  if (value.level !== 'info' && value.level !== 'warn' && value.level !== 'error') return
  if (!value.event || typeof value.event !== 'object' || Array.isArray(value.event)) return
  try {
    const serialized = JSON.stringify(value.event)
    if (serialized.length > 16_000) return
    const event = JSON.parse(serialized) as Record<string, unknown>
    if (value.module === 'document-cursor-completion') logDocumentCursorCompletion(value.level, event)
    else logLocalDesktop(value.module, value.level, event)
  } catch {
    // Ignore malformed renderer diagnostics rather than affecting the editor.
  }
}

ipcMain.on('app:diagnostic-log', (_event, input: unknown) => logRendererDiagnostic(input))

ipcMain.handle('office:instance:set-active', (event, id: unknown) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window.isDestroyed()) throw new Error('谦恒资本主窗口不可用。')
  if (id !== null && typeof id !== 'string') return false
  return officePreviewRegistry.setActive(id === null ? null : id)
})

ipcMain.handle('office:instance:close', async (event, id: unknown) => {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window || window.isDestroyed()) throw new Error('谦恒资本主窗口不可用。')
  if (typeof id !== 'string') return false
  // false = 可编辑实例在脏关闭守卫里被取消：渲染层保留标签不卸载。
  return officePreviewRegistry.close(id)
})

function focusMainWindow(): void {
  const window = BrowserWindow.getAllWindows()[0]
  // 窗口已销毁（如 before-quit 异步清理挂起后用户再点图标）：重建窗口，
  // 否则第二实例退出 + 第一实例无窗 = 点图标零反应（issue #179）。
  if (!window || window.isDestroyed()) {
    void createWindow()
    return
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function handleProtocolUrl(url: string): void {
  if (!url.startsWith(OIDC_CALLBACK_URL)) return
  let outcome: OidcCallbackOutcome = 'unrelated'
  if (saasClient) outcome = saasClient.handleOidcCallback(url)
  else queuedProtocolUrls.push(url)
  focusMainWindow()
  if (outcome === 'no-login-in-progress') notifyLoginCallbackDropped()
}

/**
 * 浏览器授权已完成，但主进程已没有对应的登录（等待超时/应用重启过）：
 * 授权码无处可用，明确告知用户重新发起登录，不再静默丢弃后让用户停在登录页。
 */
function notifyLoginCallbackDropped(): void {
  const options = {
    type: 'warning' as const,
    title: `${APP_NAME} 登录`,
    message: '浏览器授权已完成，但应用内没有正在进行的登录。',
    detail: '登录等待可能已超时或应用重启过，请回到登录页重新点击登录。',
    buttons: ['好'],
    defaultId: 0,
  }
  const window = BrowserWindow.getAllWindows()[0]
  if (window && !window.isDestroyed()) void dialog.showMessageBox(window, options)
  else void dialog.showMessageBox(options)
}

app.on('open-url', (event, url) => {
  event.preventDefault()
  handleProtocolUrl(url)
})

if (hasSingleInstanceLock) {
  app.on('second-instance', (_event, argv) => {
    const protocolUrl = argv.find((argument) => argument.startsWith(OIDC_CALLBACK_URL))
    if (protocolUrl) handleProtocolUrl(protocolUrl)
    else focusMainWindow()
  })
}

function requireSourceId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 100) {
    throw new Error('无效的数据源标识。')
  }
  return value
}

function requireSearchQuery(value: unknown): string {
  if (typeof value !== 'string') throw new Error('无效的搜索内容。')
  const query = value.trim()
  if (query.length < 1 || query.length > 200) throw new Error('请输入 1 到 200 个字符。')
  return query
}

function registerObsidianHandlers(service: ObsidianVaultService): void {
  const cleanupRemovedVault = async (event: {
    vaultId: string
    roomId: string
    mountMode: 'dedicated' | 'embedded' | 'memory'
    sourceType: 'obsidian-vault' | 'local-directory'
    projectionFileIds: string[]
    memoryProjectionFileIds: string[]
  }, attemptsRemaining = 120): Promise<void> => {
    if (!gatewaySupervisor) {
      if (attemptsRemaining > 0) {
        const timer = setTimeout(() => {
          void cleanupRemovedVault(event, attemptsRemaining - 1)
        }, 1_000)
        timer.unref()
      }
      return
    }
    const files = new FilesGatewayBridge(gatewaySupervisor)
    const fileIds = new Set([...event.projectionFileIds, ...event.memoryProjectionFileIds])
    for (const fileId of fileIds) await files.delete(fileId).catch(() => undefined)
    await new DocumentGatewayBridge(gatewaySupervisor).removeExternalProjections(event.vaultId, undefined, event.sourceType).catch(() => undefined)
    if (event.mountMode === 'dedicated') {
      await new KnowledgeGatewayBridge(gatewaySupervisor).deleteRoom(event.roomId).catch(() => undefined)
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('knowledge:changed')
    }
  }
  const syncMemoryVault = async (vaultId: string) => {
    if (!gatewaySupervisor) return []
    const vault = service.list().find((item) => item.id === vaultId)
    if (!vault || !vault.memoryEnabled) return []
    const bridge = new FilesGatewayBridge(gatewaySupervisor)
    const resources = (await service.tree(vaultId)).resources
    const outcomes = await bridge.importObsidianProject({
      rootPath: service.vaultRootPath(vaultId),
      projectId: vault.id,
      projectName: vault.name,
      pipelines: { room: false, wiki: false, memory: true },
      resourceIdsByRelativePath: Object.fromEntries(resources.map((resource) => [resource.relativePath, resource.id])),
    })
    for (const outcome of outcomes) {
      if (outcome.fileId) await service.setMemoryProjectionFileId(vaultId, outcome.filename, outcome.fileId)
    }
    // vault 图片的视觉库注册由网关导入链路完成（VLM 描述在 file.ingest 内生成，
    // 结果直接落 visual_nodes），桌面端不再补注册。
    for (const fileId of service.takeRemovedMemoryProjectionFileIds(vaultId)) {
      await bridge.delete(fileId).catch(() => undefined)
    }
    return outcomes
  }
  const projectRoomVault = async (vaultId: string, changedResourceIds?: string[]) => {
    if (!gatewaySupervisor) return
    const vault = service.list().find((item) => item.id === vaultId)
    if (!vault || vault.mountMode === 'memory') return
    const bridge = new FilesGatewayBridge(gatewaySupervisor)
    const documents = new DocumentGatewayBridge(gatewaySupervisor)
    const changedIds = changedResourceIds ? new Set(changedResourceIds) : null
    const notes = service.projectionNotes(vaultId)
      .filter((note) => !changedIds || changedIds.has(note.resourceId))
    for (const note of notes) {
      await bridge.projectVaultNote(note).then(async (result) => {
        await service.setProjectionFileId(vaultId, note.resourceId, result.fileEntryId)
      }).catch((error) => {
        console.warn('Unable to project Obsidian note', { vaultId, relativePath: note.relativePath, error })
      })
      await service.readNote(vaultId, note.resourceId).then(async (snapshot) => {
        const projected = await documents.syncExternalProjection({
          sourceKind: vault.sourceType,
          sourceId: vaultId,
          resourceId: note.resourceId,
          roomId: note.roomId,
          relativePath: note.relativePath,
          sourceHash: snapshot.sourceHash,
          title: basename(note.relativePath, extname(note.relativePath)),
          markdown: snapshot.markdown,
        })
        await service.setProjectionDocumentId(vaultId, note.resourceId, projected.documentId)
      }).catch((error) => {
        console.warn('Unable to sync Obsidian document projection', { vaultId, relativePath: note.relativePath, error })
      })
    }
    for (const fileId of service.takeRemovedProjectionFileIds(vaultId)) {
      await bridge.delete(fileId).catch(() => undefined)
    }
    for (const documentId of service.takeRemovedProjectionDocumentIds(vaultId)) {
      await documents.removeExternalDocumentProjection(documentId).catch(() => undefined)
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('knowledge:changed')
    }
  }
  // 用户主动挂载完成后的收尾：投影落库后触发一次概览再生（一次性，不接增量）。
  const projectRoomVaultAndKickOverview = async (vaultId: string): Promise<void> => {
    await projectRoomVault(vaultId)
    if (!gatewaySupervisor) return
    const vault = service.list().find((item) => item.id === vaultId)
    if (!vault || vault.mountMode === 'memory') return
    if (service.projectionNotes(vaultId).length === 0) return
    void new ContextRoomGatewayBridge(gatewaySupervisor)
      .refreshOverview(vault.roomId)
      .catch((error) => console.warn('Overview refresh after mount failed', { vaultId, error }))
  }
  const mountAsNewRoom = async (rootPath: string, registryId: string | null) => {
    if (!gatewaySupervisor) throw new Error('本地服务尚未就绪。')
    const vault = await service.mount(rootPath, undefined, 'dedicated', registryId)
    await new KnowledgeGatewayBridge(gatewaySupervisor).upsertRoom({
      id: vault.roomId,
      title: vault.name,
      kind: '项目',
    })
    await projectRoomVaultAndKickOverview(vault.id)
    return vault
  }
  service.onChanged((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(OBSIDIAN_CHANNELS.changed, event)
    }
    const vault = service.list().find((item) => item.id === event.vaultId)
    if (vault?.memoryEnabled) void syncMemoryVault(event.vaultId)
    if (vault && vault.mountMode !== 'memory') void projectRoomVault(event.vaultId, event.changedResourceIds)
  })
  service.onRemoved(async (event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(OBSIDIAN_CHANNELS.changed, event)
    }
    await cleanupRemovedVault(event)
  })
  service.onDiscoveryChanged((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(OBSIDIAN_CHANNELS.discoveryChanged, event)
    }
    void localDataService?.rescanLocalFolders()
  })
  for (const vault of service.list()) {
    if (vault.memoryEnabled) void syncMemoryVault(vault.id)
    if (vault.mountMode !== 'memory') void projectRoomVault(vault.id)
  }
  handle(OBSIDIAN_CHANNELS.discover, () => service.discover())
  handle(OBSIDIAN_CHANNELS.pickCandidate, async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: '选择目录',
      buttonLabel: '添加到列表',
      properties: ['openDirectory'],
    }
    const selection = parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    const rootPath = selection.filePaths[0]
    return selection.canceled || !rootPath ? null : service.registerCandidate(rootPath)
  })
  handle(OBSIDIAN_CHANNELS.importCandidate, async (
    _event,
    candidateId: string,
    target: ObsidianImportTarget,
  ): Promise<ObsidianImportResult> => {
    if (!gatewaySupervisor) throw new Error('本地服务尚未就绪。')
    const rootPath = service.candidatePath(candidateId)
    const registryId = service.candidateRegistryId(candidateId)
    const candidate = await service.registerCandidate(rootPath)
    if (target.kind === 'new-room') {
      const vault = await mountAsNewRoom(rootPath, registryId)
      return { kind: 'new-room', vault }
    }
    if (target.kind === 'room') {
      if (typeof target.roomId !== 'string' || !target.roomId.trim()) throw new Error('请选择目标 Room。')
      const vault = await service.mount(rootPath, target.roomId, 'embedded', registryId)
      await projectRoomVaultAndKickOverview(vault.id)
      return { kind: 'room' as const, vault }
    }
    const vault = await service.mount(rootPath, undefined, 'memory', registryId)
    const outcomes = await syncMemoryVault(vault.id)
    if (registryId && target.enableRegistryAutoImport !== false) await service.setRegisteredVaultAutoImport(true)
    return {
      kind: 'memory' as const,
      projectName: candidate.name,
      total: outcomes.length,
      succeeded: outcomes.filter((outcome) => !outcome.error).length,
      failed: outcomes.filter((outcome) => Boolean(outcome.error)).length,
    }
  })
  handle(OBSIDIAN_CHANNELS.list, () => service.list())
  handle(OBSIDIAN_CHANNELS.rescan, async (_event, vaultId: string) => service.rescan(vaultId))
  handle(OBSIDIAN_CHANNELS.tree, (_event, vaultId: string) => service.tree(vaultId))
  handle(OBSIDIAN_CHANNELS.readNote, (_event, vaultId: string, resourceId: string) =>
    service.readNote(vaultId, resourceId))
  handle(OBSIDIAN_CHANNELS.saveNote, (_event, vaultId: string, resourceId: string, markdown: string, expectedSourceHash: string) =>
    service.saveNote(vaultId, resourceId, markdown, expectedSourceHash))
  handle(OBSIDIAN_CHANNELS.createNote, (_event, vaultId: string, relativePath: string, markdown?: string) =>
    service.createNote(vaultId, relativePath, markdown))
  handle(OBSIDIAN_CHANNELS.moveNote, (_event, vaultId: string, resourceId: string, relativePath: string, expectedSourceHash: string) =>
    service.moveNote(vaultId, resourceId, relativePath, expectedSourceHash))
  handle(OBSIDIAN_CHANNELS.trashNote, (_event, vaultId: string, resourceId: string, expectedSourceHash: string) =>
    service.trashNote(vaultId, resourceId, expectedSourceHash))
  handle(OBSIDIAN_CHANNELS.addAttachment, async (event, vaultId: string, noteRelativePath?: string) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: '添加 Vault 附件',
      buttonLabel: '添加',
      properties: ['openFile'],
      filters: [{ name: '图片与 PDF', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'] }],
    }
    const selection = parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    const sourcePath = selection.filePaths[0]
    return selection.canceled || !sourcePath ? null : service.addAttachment(vaultId, sourcePath, noteRelativePath)
  })
  handle(OBSIDIAN_CHANNELS.disconnect, async (_event, vaultId: string) => {
    await service.disconnect(vaultId)
  })
}

function registerSourceHandlers(service: LocalDataService, credentials: CredentialStore): void {
  service.onChanged((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(SOURCE_CHANNELS.changed, event)
    }
  })
  handle(SOURCE_CHANNELS.list, () => service.listSources())
  handle(SOURCE_CHANNELS.listFiles, (_event, id: unknown) =>
    service.listFiles(requireSourceId(id)),
  )
  handle(
    SOURCE_CHANNELS.listEvidence,
    (_event, id: unknown, fileId: unknown) =>
      service.listEvidence(requireSourceId(id), requireSourceId(fileId)),
  )
  handle(
    SOURCE_CHANNELS.previewFile,
    (_event, id: unknown, fileId: unknown) =>
      service.previewFile(requireSourceId(id), requireSourceId(fileId)),
  )
  handle(
    SOURCE_CHANNELS.searchEvidence,
    (_event, query: unknown, id: unknown) => {
      const sourceId = id === undefined ? null : requireSourceId(id)
      return service.searchEvidence(requireSearchQuery(query), sourceId)
    },
  )
  handle(
    SOURCE_CHANNELS.showFile,
    (_event, id: unknown, fileId: unknown) => {
      const location = service.getSourceItemLocation(
        requireSourceId(id),
        requireSourceId(fileId),
      )
      if (location.kind === 'local') shell.showItemInFolder(location.value)
      else void shell.openExternal(location.value)
    },
  )

  const showFolderDialog = (
    event: Electron.IpcMainInvokeEvent,
    options: Electron.OpenDialogOptions,
  ) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (parent && !parent.isDestroyed()) return dialog.showOpenDialog(parent, options)
    return dialog.showOpenDialog(options)
  }

  handle(SOURCE_CHANNELS.addLocalFolder, async (event) => {
    const result = await showFolderDialog(event, {
      title: desktopText('dialog.chooseFolder.title'),
      buttonLabel: desktopText('dialog.chooseFolder.button'),
      properties: ['openDirectory', 'createDirectory'],
    })
    const rootPath = result.filePaths[0]
    return result.canceled || !rootPath ? null : service.addLocalFolder(rootPath)
  })
  handle(SOURCE_CHANNELS.listDefaultLocalFolders, () => {
    const sources = service.listSources().filter((source) => source.kind === 'local-folder')
    const normalize = (value: string) => value.replace(/[\\/]+$/, '').toLowerCase()
    return (['documents', 'desktop'] as const).map((folder) => {
      const expected = normalize(app.getPath(folder))
      return {
        folder,
        connected: sources.some((source) => {
          if (source.status === 'disconnected' || normalize(source.rootPath) !== expected) return false
          try { accessSync(source.rootPath, fsConstants.R_OK); return true } catch { return false }
        }),
      }
    })
  })
  handle(SOURCE_CHANNELS.connectDefaultLocalFolders, async (_event, folders: unknown) => {
    if (!Array.isArray(folders)) throw new Error('无效的默认文件夹配置。')
    if (folders.some((folder) => folder !== 'documents' && folder !== 'desktop')) {
      throw new Error('无效的默认文件夹配置。')
    }
    const selected = [...new Set(folders as DefaultLocalFolder[])]
    const results: DefaultLocalFolderConnectionResult[] = []
    for (const folder of selected) {
      try {
        const rootPath = app.getPath(folder)
        // Accessing the protected default directory is what lets macOS show
        // its privacy prompt. Only custom folders use the folder picker above.
        await access(rootPath, fsConstants.R_OK)
        await service.addLocalFolder(rootPath)
        results.push({ folder, connected: true })
      } catch (error) {
        results.push({ folder, connected: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  })
  handle(SOURCE_CHANNELS.addGitHub, async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('无效的 GitHub 配置。')
    const value = input as Partial<GitHubConfig> & { token?: unknown }
    if (typeof value.repository !== 'string' || !value.repository.trim()) throw new Error('请输入 GitHub 仓库。')
    if (value.token !== undefined && typeof value.token !== 'string') throw new Error('GitHub Token 格式无效。')
    const tokenCredentialKey = value.token?.trim() ? await credentials.set(value.token.trim()) : undefined
    const config: GitHubConfig = {
      repository: value.repository.trim(),
      branch: typeof value.branch === 'string' && value.branch.trim() ? value.branch.trim() : undefined,
      syncIssues: value.syncIssues !== false,
      tokenCredentialKey,
    }
    return service.addConnection('github', config.repository, config)
  })
  handle(SOURCE_CHANNELS.addGoogleDocs, async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('无效的 Google Docs 配置。')
    const value = input as Partial<GoogleDocsConfig>
    if (!Array.isArray(value.documentIds) || value.documentIds.length < 1 || value.documentIds.length > 100) throw new Error('请至少提供一个 Google Docs 文档 ID。')
    if (typeof value.token !== 'string' || !value.token.trim()) throw new Error('Google Docs access token 不能为空。')
    const tokenCredentialKey = await credentials.set(value.token.trim())
    const config = { documentIds: value.documentIds.map((id) => String(id).trim()).filter(Boolean), tokenCredentialKey }
    return service.addConnection('google-docs', 'Google Docs', config)
  })
  handle(SOURCE_CHANNELS.addNotion, async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('无效的 Notion 配置。')
    const value = input as Partial<NotionConfig>
    if (!Array.isArray(value.pageIds) || value.pageIds.length < 1 || value.pageIds.length > 100) throw new Error('请至少提供一个 Notion 页面 ID。')
    if (typeof value.token !== 'string' || !value.token.trim()) throw new Error('Notion integration token 不能为空。')
    const tokenCredentialKey = await credentials.set(value.token.trim())
    const config = { pageIds: value.pageIds.map((id) => String(id).trim()).filter(Boolean), tokenCredentialKey }
    return service.addConnection('notion', 'Notion', config)
  })

  handle(SOURCE_CHANNELS.sync, (_event, id: unknown) => service.sync(requireSourceId(id)))
  handle(
    SOURCE_CHANNELS.setPaused,
    (_event, id: unknown, paused: unknown) => {
      if (typeof paused !== 'boolean') throw new Error('无效的暂停状态。')
      return service.setPaused(requireSourceId(id), paused)
    },
  )
  handle(
    SOURCE_CHANNELS.disconnect,
    (_event, id: unknown, deleteLocalData: unknown) => {
      if (typeof deleteLocalData !== 'boolean') throw new Error('无效的清理选项。')
      return service.disconnect(requireSourceId(id), deleteLocalData)
    },
  )
}

// 窗口先显示,服务在后台初始化;supervisor 尚未创建时视为启动中。
function registerGatewayHandlers(): void {
  handle(GATEWAY_CHANNELS.status, () =>
    gatewaySupervisor
      ? gatewaySupervisor.getStatus()
      : { state: 'starting', pid: null, baseUrl: null, version: null, message: null })

  // 渲染端网络类失败后的自愈入口：拉起/恢复 gateway 连接后由 preload 重试原请求。
  // in-flight 去重防止并发失败风暴触发重复重启。
  ipcMain.handle('gateway:recover', () => {
    if (!gatewaySupervisor) return { ok: false, reason: 'not-started' as const }
    if (!gatewayRecoverInFlight) {
      gatewayRecoverInFlight = gatewaySupervisor.ensureConnection()
        .then(() => ({ ok: true as const }))
        .catch((error: unknown) => {
          console.error('[gateway] 网络失败后自动恢复连接未成功：', error)
          return { ok: false as const, reason: 'recover-failed' as const }
        })
        .finally(() => {
          gatewayRecoverInFlight = null
        })
    }
    return gatewayRecoverInFlight
  })
  ipcMain.handle(CONNECTOR_CHANNELS.runtimeStatus, () =>
    ({ state: 'disabled', message: 'nango runtime removed (P3); link-A runs on OpenConnector' }))
}

function registerRuntimeConfigHandlers(): void {
  handle(RUNTIME_CONFIG_CHANNELS.get, () => runtimeConfigBridge?.get())
  handle(RUNTIME_CONFIG_CHANNELS.saveUser, async (_event, input: unknown) => {
    const snapshot = await runtimeConfigBridge?.saveUser(input)
    if (snapshot) void syncManagedChildProcesses(snapshot)
    return runtimeConfigBridge?.get()
  })
  handle(RUNTIME_CONFIG_CHANNELS.clearUser, async () => {
    const snapshot = await runtimeConfigBridge?.clearUser()
    if (snapshot) void syncManagedChildProcesses(snapshot)
    return runtimeConfigBridge?.get()
  })
  // 登录 gate 放行前的中转就绪闸：触发一次令牌签发（幂等，keeper 20min
  // 周期外的主力路径），随后轮询快照直至 primary 四要素齐（gateway 在
  // 会话 PUT 内同步完成槽位重写），~15s 超时后返回末次快照由 gate 兜底。
  handle(RUNTIME_CONFIG_CHANNELS.relayReady, async () => {
    await aiRelayKeeper?.renewNow().catch(() => undefined)
    const deadline = Date.now() + 15_000
    for (;;) {
      const snapshot = await runtimeConfigBridge?.get().catch(() => null)
      if (snapshot?.primaryConfigured || Date.now() >= deadline) return snapshot ?? null
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
  handle(RUNTIME_CONFIG_CHANNELS.test, () => runtimeConfigBridge?.test())
  handle(RUNTIME_CONFIG_CHANNELS.selectSource, async (_event, source: unknown) => {
    if (source !== 'user' && source !== 'default') throw new Error('无效的运行时配置来源。')
    const snapshot = await runtimeConfigBridge?.selectSource(source)
    if (snapshot) void syncManagedChildProcesses(snapshot)
    return runtimeConfigBridge?.get()
  })
}

/** 上次注入 MemoryCore 的 AI 覆盖 env（JSON 串比较），null = 未注入过。 */
let memoryCoreAiEnvApplied: string | null = null

/**
 * runtime config 保存后同步 MemoryCore 的 AI 环境变量（LLM + embedding）：
 * - primary 三要素（baseUrl/apiKey/model）→ TDAI_LLM_*（提炼管道主 LLM）；
 * - knowledge.embedding 四要素齐全 → /test 拿真实向量维度 → TDAI_EMBEDDING_*。
 * 两路皆未配置且之前注入过 → 重启清空（恢复 .env 透传）。
 * 变化才重启（MemoryCore 无热加载），失败只记日志不影响保存结果。
 * embedding 配了但 /embeddings 探测失败 → 保持现 env 不动。
 * 非托管/未启动实例跳过（外部部署的 MemoryCore 由用户自行配置）。
 * 并发由 syncManagedChildProcesses 统一串行化。
 */
async function syncMemoryCoreEnvironment(snapshot: RuntimeConfigSnapshot): Promise<void> {
  const bridge = runtimeConfigBridge
  try {
    const supervisor = memoryCoreSupervisor
    const initialConnection = supervisor?.getConnection() ?? null
    if (!supervisor || !initialConnection) {
      // MemoryCoreSupervisor returns null for an explicitly configured
      // external instance. In that mode Gateway already inherited the
      // NXCORE_MEMORY_* env and must keep using it.
      const externalMemory = process.env.NXCORE_MEMORY_ENABLED?.trim() !== 'false'
        && (process.env.NXCORE_MEMORY_MANAGED?.trim() === 'false'
          || Boolean(process.env.NXCORE_MEMORY_BASE_URL?.trim()
            && process.env.NXCORE_MEMORY_BASE_URL.trim() !== MEMORY_CORE_DEFAULT_BASE_URL))
      if (!externalMemory) await bridge?.disableMemory().catch(() => undefined)
      return
    }
    const fields = embeddingFieldsFromConfig(snapshot.config)
    let embeddingEnv: Record<string, string> | null = null
    let applyAiEnvironment = true
    const relay = gatewaySupervisor?.getConnection() ?? null
    if (fields && isRelaySlotUrl(fields.baseUrl, relay) && relay) {
      // relay 槽位：API_KEY 换成 gateway 稳定 token，dimensions 走静态表——
      // SaaS 中转 token 的 25min 轮换留在 gateway /ai-relay 内，MemoryCore env
      // 恒定；不做 /test 探测（relay 会话未激活时探测必失败，会把本可用的
      // 配置卡在未注入状态）。
      embeddingEnv = memoryCoreEmbeddingEnv(
        { ...fields, apiKey: relay.token },
        fields.dimensions ?? relayEmbeddingDimensions(fields.model),
      )
    } else if (fields) {
      // BYOK 直连：/test 真实探测 /embeddings 维度；失败保持现 env 不动。
      const result = await bridge?.test()
      if (!result?.embedding?.valid || !result.embedding.dimensions) {
        console.warn('[memory-core] embedding config saved but /embeddings test failed; keeping current env')
        applyAiEnvironment = false
      } else {
        embeddingEnv = memoryCoreEmbeddingEnv(fields, result.embedding.dimensions)
      }
    }
    const nextEnv = withStableRelayKey(memoryCoreEnvironment(snapshot.config, embeddingEnv), relay)
    const nextJson = nextEnv ? JSON.stringify(nextEnv) : null
    if (applyAiEnvironment && initialConnection.managed && nextJson !== memoryCoreAiEnvApplied) {
      const restarted = await supervisor.restart(nextEnv)
      if (!restarted?.managed) {
        // 复用模式（外部实例或残留进程占着端口）：env 没真正应用，不标记
        // applied——下次 sync 还会重试；提示用户有残留实例。
        console.warn(`[memory-core] instance at ${MEMORY_CORE_DEFAULT_BASE_URL} is not managed by this app; ai env NOT applied (stray process?)`)
      } else {
        memoryCoreAiEnvApplied = nextJson
        console.info(`[memory-core] ai env ${nextEnv ? 'applied' : 'cleared'} (instance restarted)`)
      }
    }

    const connection = supervisor.getConnection()
    if (!connection) {
      await bridge?.disableMemory().catch(() => undefined)
      return
    }
    const runtimeMemory = snapshot.config.memory && typeof snapshot.config.memory === 'object'
      ? snapshot.config.memory as Record<string, unknown>
      : {}
    // The bundled runtime-config file carries legacy placeholders. They must
    // not override custom local identity values supplied through NXCORE_* env.
    const runtimeMemoryPlaceholders: Record<string, string> = {
      serviceId: 'everroom',
      teamId: 'everroom',
      agentId: 'everroom',
      userId: 'local-user',
    }
    const envText = (name: string, fallback: string): string => process.env[name]?.trim() || fallback
    const text = (name: string, fallback: string): string => {
      const value = runtimeMemory[name]
      const normalized = typeof value === 'string' ? value.trim() : ''
      return normalized && normalized !== runtimeMemoryPlaceholders[name] ? normalized : fallback
    }
    const integer = (name: string, fallback: number): number => {
      const value = runtimeMemory[name]
      if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
      const parsed = Number.parseInt(process.env[name] ?? '', 10)
      return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
    }
    const memoryConfig: RuntimeMemoryConfig = {
      enabled: true,
      baseUrl: connection.baseUrl,
      apiKey: connection.apiKey,
      serviceId: text('serviceId', envText('NXCORE_MEMORY_SERVICE_ID', 'everroom')),
      teamId: text('teamId', envText('NXCORE_MEMORY_TEAM_ID', 'everroom')),
      agentId: text('agentId', envText('NXCORE_MEMORY_AGENT_ID', 'pi-agent')),
      userId: text('userId', envText('NXCORE_MEMORY_USER_ID', 'local-user')),
      recallLimit: integer('NXCORE_MEMORY_RECALL_LIMIT', 5),
      charBudget: integer('NXCORE_MEMORY_CHAR_BUDGET', 2_000),
    }
    const timeoutMs = runtimeMemory.timeoutMs
    if (typeof timeoutMs === 'number' && Number.isInteger(timeoutMs) && timeoutMs >= 100) {
      memoryConfig.timeoutMs = timeoutMs
    }
    await bridge?.injectMemory(memoryConfig)
  } catch (error) {
    console.error('[memory-core] failed to sync ai env:', error)
    await bridge?.disableMemory().catch(() => undefined)
  }
}

/** 补全服务子进程的 AI env 缓存：spawn 时经 getter 求值（惰性），配置变更时更新。 */
let cursorCompletionAiEnv: Record<string, string> = {}
let cursorCompletionAiEnvApplied: string = JSON.stringify({})

/**
 * runtime config 变更后同步补全服务子进程的 AI env：算新 env → 变化才动作。
 * 已拉起的实例带旧 env——shutdown 后由下一次 renderer 请求惰性重生（带新 env）；
 * 飞行中的补全流被杀是接受的取舍（秒级操作）。未拉起则只更新缓存。
 */
async function syncCursorCompletionEnvironment(snapshot: RuntimeConfigSnapshot): Promise<void> {
  try {
    const nextEnv = cursorCompletionEnvFromConfig(snapshot.config)
    const nextJson = JSON.stringify(nextEnv)
    cursorCompletionAiEnv = nextEnv
    if (nextJson === cursorCompletionAiEnvApplied) return
    cursorCompletionAiEnvApplied = nextJson
    if (cursorCompletionSupervisor?.isRunning()) await cursorCompletionSupervisor.shutdown()
    console.info(`[cursor-completion] ai env ${Object.keys(nextEnv).length ? 'updated' : 'cleared'} (instance will respawn on demand)`)
  } catch (error) {
    console.error('[cursor-completion] failed to sync ai env:', error)
  }
}

/**
 * 托管子进程（MemoryCore / 补全服务）的 runtime config 同步总入口。
 * 所有 runtime config 变更路径（IPC 保存/清除、SaaS 下发、source 切换、
 * 启动一次性 sync）统一走这里，避免再出现绕过某条子进程的路径。
 * 整体串行化：并发触发（登录时 SaaS 恢复 + account watch 同秒各来一次）
 * 排队执行，避免 MemoryCore 双 restart 竞态。
 */
let managedChildSyncQueue: Promise<void> = Promise.resolve()

async function syncManagedChildProcesses(snapshot: RuntimeConfigSnapshot): Promise<void> {
  const run = managedChildSyncQueue.then(async () => {
    // 子进程 env 派生需要真密钥；调用方传入的 snapshot 来自 IPC/save 响应，
    // 是脱敏版（渲染层安全边界）。排队执行时 gateway 里已是最新配置，这里
    // 统一取未脱敏 snapshot；取失败回退脱敏版——env helper 会把掩码视为
    // 缺失，子进程明确报「未配置」而非静默 401。
    let secrets = snapshot
    try {
      secrets = await runtimeConfigBridge?.getSecrets() ?? snapshot
    } catch (error) {
      console.warn('[managed-children] unredacted runtime config unavailable; falling back to redacted snapshot:', error instanceof Error ? error.message : error)
    }
    await syncMemoryCoreEnvironment(secrets)
    await syncCursorCompletionEnvironment(secrets)
    await syncKnowledgeServiceEnvironment(secrets)
  })
  managedChildSyncQueue = run.catch(() => undefined)
  return run
}

/**
 * Knowledge Service（Wiki 引擎）的 runtime config 同步：primary 三要素 →
 * LLM_* 重启托管实例。KS 的 wiki ingest 依赖 LLM；.env 清空迁移 runtime
 * config 后 spawn env 里 LLM_API_KEY 为空，ingest 会报「LLM apiKey 未配置」。
 * 与 MemoryCore 同款 JSON 比较去重（配置没变不重启）。
 */
let knowledgeServiceAiEnvApplied: string | null = null

async function syncKnowledgeServiceEnvironment(snapshot: RuntimeConfigSnapshot): Promise<void> {
  try {
    const supervisor = knowledgeServiceSupervisor
    const initialConnection = supervisor?.getConnection() ?? null
    if (!supervisor || !initialConnection) return
    // relay 槽位注入 gateway 稳定 token，25min 轮换不再反复重启 KS。
    const nextEnv = knowledgeServiceLlmEnv(snapshot.config, gatewaySupervisor?.getConnection() ?? null)
    const nextJson = JSON.stringify(nextEnv)
    if (nextJson === knowledgeServiceAiEnvApplied) return
    if (initialConnection.managed) {
      const restarted = await supervisor.restart(nextEnv)
      if (restarted?.managed) {
        knowledgeServiceAiEnvApplied = nextJson
        console.info(`[knowledge] ai env ${nextEnv ? 'applied' : 'cleared'} (instance restarted)`)
      } else {
        // 复用模式（外部实例/残留进程占着端口）：env 未真正应用，不标记
        // applied，下次 sync 重试。
        console.warn('[knowledge] instance is not managed by this app; ai env NOT applied (stray process?)')
      }
    }
  } catch (error) {
    console.error('[knowledge] failed to sync ai env:', error)
  }
}

function registerConnectorHandlers(bridge: ConnectorGatewayBridge): void {
  ipcMain.handle(CONNECTOR_CHANNELS.status, () => bridge.status())
  ipcMain.handle(CONNECTOR_CHANNELS.providers, () => bridge.providers())
  // saas 连接层返回 SaaS 已配置 OAuth 的 provider 名单，local 模式返回 null（渲染层回落注册表）。
  ipcMain.handle(CONNECTOR_CHANNELS.oauthConfigs, () => bridge.configuredProviders())
  ipcMain.handle(CONNECTOR_CHANNELS.startAuthorization, (_event, provider) => bridge.startAuthorization(provider))
  ipcMain.handle(CONNECTOR_CHANNELS.authorizationStatus, (_event, id) => bridge.authorizationStatus(id))
  ipcMain.handle(CONNECTOR_CHANNELS.remoteAccount, (_event, provider) => bridge.remoteAccount(provider))
  ipcMain.handle(CONNECTOR_CHANNELS.registerConnection, (_event, input) => bridge.registerConnection(input))
  ipcMain.handle(CONNECTOR_CHANNELS.createWebcalSubscription, (_event, url) => bridge.createWebcalSubscription(url))
  ipcMain.handle(CONNECTOR_CHANNELS.disableConnection, (_event, id) => bridge.disableConnection(id))
  ipcMain.handle(CONNECTOR_CHANNELS.enableConnection, (_event, id) => bridge.enableConnection(id))
  ipcMain.handle(CONNECTOR_CHANNELS.purgeConnection, async (_event, id) => {
    // saas 模式删除不上行（远端 oo 凭据保留）：purge 前取 provider 记墓碑，
    // 否则重登录后 reconcile 对账会把连接自动补注册复活。
    const userId = connectorOoSessionCache?.userId
    const provider = userId
      ? (await bridge.status().catch(() => null))?.connections.find((item) => item.id === id)?.provider
      : null
    await bridge.purgeConnection(id)
    if (userId && provider) await connectorTombstones.add(userId, provider)
  })
  ipcMain.handle(CONNECTOR_CHANNELS.triggerSync, (_event, id, mode) => bridge.triggerSync(id, mode))
  ipcMain.handle(CONNECTOR_CHANNELS.cancelRun, (_event, id) => bridge.cancelRun(id))
  ipcMain.handle(CONNECTOR_CHANNELS.listScopes, (_event, connectionId) => bridge.scopes(connectionId))
  ipcMain.handle(CONNECTOR_CHANNELS.listRuns, (_event, connectionId) => bridge.runs(connectionId))
  ipcMain.handle(CONNECTOR_CHANNELS.listMail, (_event, query) => bridge.mail(query))
  ipcMain.handle(CONNECTOR_CHANNELS.listFailures, (_event, query) => bridge.failures(query))
  ipcMain.handle(CONNECTOR_CHANNELS.listDocuments, (_event, connectionId) => bridge.documents(connectionId))
  ipcMain.handle(CONNECTOR_CHANNELS.readDocument, (_event, connectionId, documentId) => bridge.document(connectionId, documentId))
  ipcMain.handle(CONNECTOR_CHANNELS.listRecords, (_event, connectionId, type) => bridge.records(connectionId, type))
  ipcMain.handle(CONNECTOR_CHANNELS.recordTotals, (_event, connectionId) => bridge.recordTotals(connectionId))
  ipcMain.handle(CONNECTOR_CHANNELS.armFault, (_event, point) => {
    if (process.env.NXCORE_CONNECTOR_DEBUG_FAULTS !== '1') throw new Error('故障注入未启用。')
    return bridge.armFault(point)
  })
}
function resolveOoCliExecutable(): string {
  const configured = process.env.NXCORE_OO_CLI_PATH?.trim()
  if (configured) return configured
  const executableName = process.platform === 'win32' ? 'oo.exe' : 'oo'
  const packagedCandidates = [
    join(process.resourcesPath, 'oo', `${process.platform}-${process.arch}`, executableName),
    join(process.resourcesPath, 'oo', executableName),
    join(app.getAppPath(), 'build', 'oo', `${process.platform}-${process.arch}`, executableName),
  ]
  return packagedCandidates.find((candidate) => existsSync(candidate)) ?? 'oo'
}

function resolveLarkCliExecutable(): string {
  const configured = process.env.NXCORE_LARK_CLI_PATH?.trim()
  if (configured) return configured
  const executableName = process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli'
  const packagedCandidates = [
    join(process.resourcesPath, 'lark-cli', `${process.platform}-${process.arch}`, executableName),
    join(app.getAppPath(), 'build', 'lark-cli', `${process.platform}-${process.arch}`, executableName),
  ]
  return packagedCandidates.find((candidate) => existsSync(candidate)) ?? 'lark-cli'
}

/** tmeet npm 包内的平台产物名（与 scripts/prepare-tmeet.mjs 的 PLATFORM_BINARY 同源）。 */
const TMEET_PLATFORM_BINARY: Record<string, string> = {
  'darwin-x64': 'tmeet-macOS-Intel',
  'darwin-arm64': 'tmeet-macOS-AppleSilicon',
  'linux-x64': 'tmeet-Linux-x86_64',
  'linux-arm64': 'tmeet-Linux-ARM64',
  'win32-x64': 'tmeet-Windows-x86_64.exe',
}

/** ntn（Notion 官方 CLI）随包分发，当前仅 macOS 支持 Notion 导出；其余平台返回 null。 */
function resolveNtnCliExecutable(): string | null {
  const configured = process.env.NXCORE_NTN_CLI_PATH?.trim()
  if (configured) return configured
  if (process.platform !== 'darwin') return null
  const packagedCandidates = [
    join(process.resourcesPath, 'ntn', `${process.platform}-${process.arch}`, 'ntn'),
    join(app.getAppPath(), 'build', 'ntn', `${process.platform}-${process.arch}`, 'ntn'),
  ]
  return packagedCandidates.find((candidate) => existsSync(candidate)) ?? null
}

/** tmeet（腾讯会议 CLI）随包分发：npm 包内五平台二进制，prepare-tmeet.mjs 拷到 build/tmeet/。 */
function resolveTmeetCliExecutable(): string | null {
  const configured = process.env.NXCORE_TMEET_CLI_PATH?.trim()
  if (configured) return configured
  const binaryName = TMEET_PLATFORM_BINARY[`${process.platform}-${process.arch}`]
  if (!binaryName) return null
  const packagedCandidates = [
    join(process.resourcesPath, 'tmeet', `${process.platform}-${process.arch}`, binaryName),
    join(app.getAppPath(), 'build', 'tmeet', `${process.platform}-${process.arch}`, binaryName),
  ]
  return packagedCandidates.find((candidate) => existsSync(candidate)) ?? null
}

function createOoCliBridge(connection: OpenConnectorConnection): OoCliBridge {
  const root = join(dataDirectory, 'open-connector')
  // 控制台兜底地址：SaaS 模式没有 supervisor，openConsole 用它打开 SaaS 侧控制台。
  connectorConsoleBaseUrl = connection.baseUrl
  return new OoCliBridge({
    executable: resolveOoCliExecutable(),
    baseUrl: connection.baseUrl,
    runtimeToken: connection.runtimeToken,
    managed: connection.managed,
    gatewayPid: connection.pid,
    gatewayVersion: connection.version,
    configDirectory: join(root, 'oo-config'),
    dataDirectory: join(root, 'oo-data'),
  })
}

function attachOpenConnectorBridge(bridge: OoCliBridge): void {
  bridge.onCommand((frame) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('open-connector:event', frame)
    }
  })
}

// ---- SaaS 连接层（connector-mode = 'saas'）----
// 登录 EverRoom 后从 SaaS 换取 oo 用户会话（SaaS 代发并登记用户 runtime token），
// 桌面与 gateway 均持该 token 直连 oo 数据面；连接层不再经 SaaS 转发。
let connectorOoLoginSeen = false

/** 按 userId 去重换取 oo 会话；成功才缓存，失败返回 null 并由下次账号事件重试。 */
async function fetchConnectorOoSession(userId: string): Promise<ConnectorOoSession | null> {
  if (connectorOoSessionCache?.userId === userId) return connectorOoSessionCache.session
  const session = await saasClient?.connectorOoSession().catch((error: unknown) => {
    console.warn('[connector-mode] obtaining oo session from EverRoomSass failed:', error instanceof Error ? error.message : error)
    return null
  }) ?? null
  connectorOoSessionCache = session ? { userId, session } : null
  return session
}

/**
 * 应用 oo 会话：重建直连 oo 的 bridge；gateway 侧走两条路——
 * 运行中：热推送（PUT/DELETE /v1/connector-session，gateway 原地 patch
 * 连接配置并热重载 agent 工具，不重启进程）；启动期调用时 gateway 未起，
 * env 在首次 spawn 生效（extraEnvironment 每次启动求值）。
 */
async function applyConnectorOoSession(session: ConnectorOoSession | null): Promise<void> {
  ooCliBridge?.shutdown()
  ooCliBridge = session
    ? createOoCliBridge({ baseUrl: session.baseUrl, runtimeToken: session.token, managed: false, pid: null, version: null })
    : null
  if (!session) connectorConsoleBaseUrl = null
  if (ooCliBridge) attachOpenConnectorBridge(ooCliBridge)
  if (!session) connectorOoSessionCache = null
  connectorOoGatewayEnv = session
    ? {
      NXCORE_CLI_CONNECTOR_URL: session.baseUrl,
      NXCORE_CLI_CONNECTOR_RUNTIME_TOKEN: session.token,
      NXCORE_CLI_CONNECTOR_MANAGED: 'false',
    }
    : {}
  const nextJson = JSON.stringify(connectorOoGatewayEnv)
  if (nextJson === connectorOoAppliedEnvJson) return
  connectorOoAppliedEnvJson = nextJson
  const supervisor = gatewaySupervisor
  if (!supervisor?.isRunning()) {
    // 启动期：env 随首次 spawn 生效，gateway 就绪后由 scheduleSaasConnectorReconcile 对账。
    scheduleSaasConnectorReconcile(20_000)
    return
  }
  // 运行中热推送，不再重启 gateway：重启窗口会把登录瞬间的 refresh-saas
  // 等在途请求报成「正在停止」，已成功的登录被渲染层显示为登录失败。
  try {
    const applied = await connectorGatewayBridge?.applyConnectorSession(
      session ? { baseUrl: session.baseUrl, runtimeToken: session.token } : null,
    )
    console.info(`[connector-mode] oo session applied to gateway (configured=${String(applied?.configured ?? false)})`)
    scheduleSaasConnectorReconcile()
  } catch (error) {
    console.error('[connector-mode] applying oo session to gateway failed:', error)
  }
}

/**
 * 连接注册对账：oo 租户里已有、而 gateway 注册表（连接器列表/scope/同步的
 * 数据源）缺失的连接，补调 register。覆盖两类缺口——重启前完成的授权
 * （pending 表不跨重启）与注册时 gateway 暂不可达的授权。只对注册表认识的
 * provider 补注册（oo 的公共 no_auth 应用不在其中，不产生噪音连接）。
 *
 * 用户主动 purge 过的 provider 有墓碑（远端凭据仍在），对账跳过不复活——
 * 重连由数据源页弹窗显式选择（使用旧账号免授权复活 / 切换其他账号重新授权）。
 */
async function reconcileSaasConnectorConnections(attempt = 1): Promise<void> {
  const bridge = saasConnectorBridge
  const cache = connectorOoSessionCache
  const session = cache?.session
  if (!bridge || !session || !cache?.userId) return
  const userId = cache.userId
  try {
    const [status, providersResponse, appsResponse] = await Promise.all([
      bridge.status(),
      bridge.providers(),
      fetch(`${session.baseUrl}/v1/apps`, {
        headers: { authorization: `Bearer ${session.token}` },
        signal: AbortSignal.timeout(5_000),
      })
        .then((response) => (response.ok ? response.json() as Promise<{ data?: unknown[] } | null> : null))
        .catch(() => null),
    ])
    if (!Array.isArray(appsResponse?.data)) return
    // oo service（googlecalendar 等）↔ 注册表 provider（google-calendar）命名
    // 分裂：对账必须先映射，Google 系才能命中注册表白名单。
    const knownProviders = new Set(providersResponse.providers.map((item) => item.provider))
    const registered = new Set(status.connections.map((item) => item.provider))
    for (const value of appsResponse.data) {
      const account = (value ?? {}) as { service?: unknown; alias?: unknown; connectionName?: unknown; status?: unknown }
      const service = typeof account.service === 'string' ? account.service : ''
      const connectionName = typeof account.alias === 'string' ? account.alias
        : typeof account.connectionName === 'string' ? account.connectionName : ''
      const activeStatus = typeof account.status === 'string' ? account.status.toLowerCase() : ''
      if (!service || !connectionName) continue
      const provider = providerOfService(service)
      if (!provider || !knownProviders.has(provider)) continue
      if (activeStatus && !['active', 'connected', 'ready'].includes(activeStatus)) continue
      if (registered.has(provider)) {
        // 连接已回到本地注册表（用户显式重连成功）：清墓碑，恢复对账自愈。
        await connectorTombstones.remove(userId, provider)
        continue
      }
      if (await connectorTombstones.has(userId, provider)) continue
      // 云端凭证后台对账注册：登记但不启用（registerPaused）——授权不是用户
      // 在本设备主动发起的，静默开同步会在无意识时导入大量杂乱数据。
      // 用户在数据源页看到连接卡（显示「已停用」），点「启用连接」才开始同步。
      await bridge.registerConnection({ provider, service, connectionName, registerPaused: true }).catch((error: unknown) => {
        console.warn('[connector-mode] connector reconcile register failed:', error instanceof Error ? error.message : error)
      })
    }
  } catch (error) {
    console.warn('[connector-mode] connector reconcile failed:', error instanceof Error ? error.message : error)
    // gateway 刚拉起时可能尚未就绪：退避重试，最多三轮。
    if (attempt < 3) scheduleSaasConnectorReconcile(30_000, attempt + 1)
  }
}

function scheduleSaasConnectorReconcile(delayMs = 2_000, attempt = 1): void {
  // saasConnectorBridge 仅在 saas 模式下创建，作为模式判据。
  if (!saasConnectorBridge) return
  if (connectorReconcileTimer) clearTimeout(connectorReconcileTimer)
  connectorReconcileTimer = setTimeout(() => {
    connectorReconcileTimer = null
    void reconcileSaasConnectorConnections(attempt)
  }, delayMs)
}

function openExternalUrl(value: string): void {  try {
    const url = new URL(value)
    if (url.protocol === 'http:' || url.protocol === 'https:') void shell.openExternal(url.toString())
  } catch {
    // 忽略格式非法或协议不受支持的外部导航（仅放行 http/https）。
  }
}

async function openConnectorManagementConsole(): Promise<void> {
  const connection = openConnectorSupervisor?.getConnection()
  // SaaS 模式不拉本地 supervisor：回退到 oo 会话 bridge 记录的 baseUrl（浏览器
  // 打开 SaaS 侧控制台）；两者皆无（未登录/运行时未起）才视为未就绪。
  const fallbackBaseUrl = connection?.baseUrl ?? connectorConsoleBaseUrl
  if (!fallbackBaseUrl) throw new Error('OpenConnector 尚未就绪（未登录 SaaS 或本地运行时未启动）。')
  if (!connection?.managed || !connection?.adminToken) {
    await shell.openExternal(`${fallbackBaseUrl}/`)
    return
  }
  if (openConnectorConsoleWindow && !openConnectorConsoleWindow.isDestroyed()) {
    openConnectorConsoleWindow.show()
    openConnectorConsoleWindow.focus()
    return
  }
  const origin = new URL(connection.baseUrl).origin
  const window = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    show: false,
    title: 'OpenConnector 管理台',
    backgroundColor: '#ffffff',
    webPreferences: {
      partition: 'persist:everroom-open-connector-console',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  openConnectorConsoleWindow = window
  window.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: [`${origin}/*`] },
    (details, callback) => callback({
      requestHeaders: { ...details.requestHeaders, Authorization: `Bearer ${connection.adminToken}` },
    }),
  )
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return
    event.preventDefault()
    openExternalUrl(url)
  })
  window.once('ready-to-show', () => window.show())
  window.once('closed', () => {
    if (openConnectorConsoleWindow === window) openConnectorConsoleWindow = null
  })
  await window.loadURL(`${connection.baseUrl}/`)
}

function registerOpenConnectorHandlers(): void {
  handle(OPEN_CONNECTOR_CHANNELS.mode, async () => activeConnectorModeStore()?.read() ?? { mode: 'saas', switchedAt: null })
  handle(OPEN_CONNECTOR_CHANNELS.setMode, async (_event, mode: unknown) => {
    const store = activeConnectorModeStore()
    if (!store) throw new Error('connector mode store unavailable')
    const next = mode === 'local' ? 'local' as const : mode === 'saas' ? 'saas' as const : null
    if (!next) throw new Error('invalid connector mode')
    return store.write(next)
  })
  handle(OPEN_CONNECTOR_CHANNELS.status, async () => {
    if (ooCliBridge) return ooCliBridge.status()
    const mode = (await activeConnectorModeStore()?.read())?.mode ?? 'saas'
    if (mode === 'saas') {
      // SaaS 连接层尚未拿到 oo 会话（未登录 / SaaS 暂不可达）：
      // 给出可读状态，避免永远停在 'starting' 的假态。
      return {
        baseUrl: connectorOoSessionCache?.session?.baseUrl ?? '',
        managed: false,
        gatewayPid: null,
        gatewayVersion: null,
        gatewayState: 'unreachable' as const,
        gatewayMessage: connectorOoLoginSeen
          ? '云端连接层暂不可用，请稍后重试。'
          : '登录谦恒资本后将自动连接云端连接层。',
        runtimeTokenConfigured: false,
        cliState: 'checking' as const,
        cliVersion: null,
        cliPath: resolveOoCliExecutable(),
        cliMessage: null,
      }
    }
    const status = openConnectorSupervisor?.getStatus()
    return {
      baseUrl: status?.baseUrl ?? '',
      managed: status?.managed ?? true,
      gatewayPid: status?.pid ?? null,
      gatewayVersion: status?.version ?? null,
      gatewayState: status?.state === 'starting' || !status ? 'starting' : 'unreachable',
      gatewayMessage: status?.message ?? null,
      runtimeTokenConfigured: false,
      cliState: 'checking',
      cliVersion: null,
      cliPath: resolveOoCliExecutable(),
      cliMessage: null,
    }
  })
  handle(OPEN_CONNECTOR_CHANNELS.execute, (_event, input: unknown) => {
    if (!ooCliBridge) throw new Error('OpenConnector 尚未就绪。')
    if (!input || typeof input !== 'object') throw new Error('无效的 OpenConnector 命令。')
    return ooCliBridge.execute(input as OpenConnectorExecutionInput)
  })
  handle(OPEN_CONNECTOR_CHANNELS.cancel, (_event, requestId: unknown) => {
    if (!ooCliBridge) return false
    if (typeof requestId !== 'string') throw new Error('无效的命令请求标识。')
    return ooCliBridge.cancel(requestId)
  })
  handle(OPEN_CONNECTOR_CHANNELS.openConsole, () => openConnectorManagementConsole())
  // 一键发起 provider OAuth：本地模式直调运行时（adminToken）；SaaS 模式由
  // SaaS 代发起（桌面只持 runtime token，admin 面在服务端）。返回授权页并在
  // 系统浏览器打开；完成后由调用方轮询连接状态感知新连接。
  handle(OPEN_CONNECTOR_CHANNELS.startAuthorization, async (_event, service: unknown) => {
    if (typeof service !== 'string' || !/^[a-z][a-z0-9_-]{1,63}$/.test(service)) {
      throw new Error('无效的服务标识。')
    }
    let authorizationUrl: string | null = null
    const connection = openConnectorSupervisor?.getConnection()
    if (connection?.managed && connection.adminToken) {
      const response = await fetch(new URL('/api/oauth/authorizations', connection.baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${connection.adminToken}` },
        body: JSON.stringify({ service }),
        signal: AbortSignal.timeout(20_000),
      })
      const payload = await response.json().catch(() => null) as {
        authorizationUrl?: unknown
        error?: { code?: unknown } | null
      } | null
      if (!response.ok || typeof payload?.authorizationUrl !== 'string') {
        // 飞书等 provider 走"用户自建应用"模式：先在控制台配 OAuth client 才能发起。
        if (payload?.error?.code === 'oauth_client_config_required') {
          throw new Error(
            `尚未配置 ${service} 的应用凭据（OAuth client）。请在连接器管理中为 ${service} 填入自建应用的 App ID/Secret，`
            + `并把回调地址 ${new URL('/oauth/callback', connection.baseUrl).toString()} 加入该应用的重定向 URL 白名单后重试。`,
          )
        }
        throw new Error(`OpenConnector 授权发起失败（HTTP ${String(response.status)}）。`)
      }
      authorizationUrl = payload.authorizationUrl
    } else {
      const client = saasClient
      if (!client) throw new Error('尚未登录 SaaS，无法发起授权；请先登录或切换本地连接器模式。')
      try {
        authorizationUrl = (await client.startConnectorAuthorization(service)).authorizationUrl
      } catch (error) {
        throw new Error(
          `SaaS 代发起 ${service} 授权失败（${error instanceof Error ? error.message : String(error)}）。`
          + '该平台可能尚未在 SaaS 侧开放；可切换本地连接器模式并使用自建应用凭据。',
        )
      }
    }
    const url = new URL(authorizationUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('授权地址协议不受支持。')
    await shell.openExternal(url.toString())
    return { authorizationUrl: url.toString() }
  })
}

function registerAgentAuthHandlers(): void {
  handle(AGENT_AUTH_CHANNELS.status, () => {
    if (!agentAuthController) {
      const missing = (cliPath: string, message: string) => ({
        cliState: 'missing' as const,
        cliPath,
        appConfigured: null,
        userAuthorized: null,
        userName: null,
        message,
      })
      return {
        feishu: missing(resolveLarkCliExecutable(), '授权控制器尚未就绪。'),
        tencentMeeting: missing(resolveTmeetCliExecutable() ?? 'tmeet', '授权控制器尚未就绪。'),
        activeChallenge: null,
      }
    }
    return agentAuthController.status()
  })
  handle(AGENT_AUTH_CHANNELS.start, (_event, input: unknown) => {
    if (!agentAuthController) throw new Error('授权控制器尚未就绪。')
    const value = input as AgentAuthStartInput
    if (!value || typeof value !== 'object') throw new Error('无效的授权请求。')
    if (value.provider !== 'feishu' && value.provider !== 'tencent-meeting' && value.provider !== 'notion') {
      throw new Error('provider 只支持 feishu、tencent-meeting 或 notion。')
    }
    if (value.phase !== undefined && value.phase !== 'app_setup' && value.phase !== 'user_auth') throw new Error('phase 只支持 app_setup 或 user_auth。')
    return agentAuthController.start({
      provider: value.provider,
      phase: value.phase,
      exportRunId: typeof value.exportRunId === 'string' && value.exportRunId.trim()
        ? value.exportRunId.trim()
        : undefined,
    }) as Promise<DesktopAgentAuthChallenge>
  })
  handle(AGENT_AUTH_CHANNELS.disconnect, (_event, provider: unknown) => {
    if (!agentAuthController) throw new Error('授权控制器尚未就绪。')
    if (provider !== 'feishu' && provider !== 'tencent-meeting') throw new Error('断开仅支持飞书或腾讯会议。')
    return agentAuthController.disconnect(provider) as Promise<AgentAuthEnvironmentStatus>
  })
  handle(AGENT_AUTH_CHANNELS.resume, (_event, challengeId: unknown) => {
    if (!agentAuthController) throw new Error('授权控制器尚未就绪。')
    if (typeof challengeId !== 'string' || !challengeId.trim()) throw new Error('无效的授权流程标识。')
    return agentAuthController.resume(challengeId.trim())
  })
  handle(AGENT_AUTH_CHANNELS.cancel, (_event, challengeId: unknown) => {
    if (!agentAuthController) return null
    if (challengeId !== undefined && typeof challengeId !== 'string') throw new Error('无效的授权流程标识。')
    return agentAuthController.cancel(typeof challengeId === 'string' ? challengeId : undefined)
  })
}

const EXTERNAL_DOCUMENT_PROVIDERS: readonly ExternalDocumentProvider[] = ['feishu', 'notion', 'tencent-meeting']

/** 渲染层传来的 provider 字符串 → 契约类型（白名单校验，拒绝未知来源）。 */
function externalDocumentProviderOf(value: string): ExternalDocumentProvider {
  if ((EXTERNAL_DOCUMENT_PROVIDERS as readonly string[]).includes(value)) return value as ExternalDocumentProvider
  throw new Error(`无效的文档来源：${value}`)
}

function registerExternalDocumentHandlers(bridge: ExternalDocumentsGatewayBridge): void {
  handle(EXTERNAL_DOCUMENT_CHANNELS.importSearch, (_event, provider: unknown, query: unknown) => {
    if (typeof provider !== 'string' || typeof query !== 'string') throw new Error('无效的导入搜索请求。')
    return bridge.importSearch(externalDocumentProviderOf(provider), query)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importList, (_event, provider: unknown, connectionName: unknown, cachedOnly: unknown, mode: unknown) => {
    if (typeof provider !== 'string') throw new Error('无效的文档列举请求。')
    if (connectionName !== undefined && typeof connectionName !== 'string') throw new Error('无效的连接名。')
    if (cachedOnly !== undefined && typeof cachedOnly !== 'boolean') throw new Error('无效的缓存参数。')
    if (mode !== undefined && mode !== 'full' && mode !== 'delta') throw new Error('无效的列举模式。')
    return bridge.importList(externalDocumentProviderOf(provider), connectionName, cachedOnly, mode as 'full' | 'delta' | undefined)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importListOlder, (_event, provider: unknown, connectionName: unknown, before: unknown) => {
    if (typeof provider !== 'string') throw new Error('无效的文档列举请求。')
    if (connectionName !== undefined && typeof connectionName !== 'string') throw new Error('无效的连接名。')
    if (before !== undefined && typeof before !== 'string') throw new Error('无效的时间点。')
    return bridge.importListOlder(externalDocumentProviderOf(provider), connectionName, before)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importExistingInRoom, (_event, provider: unknown, roomId: unknown, ids: unknown) => {
    if (typeof provider !== 'string' || typeof roomId !== 'string' || !Array.isArray(ids)) throw new Error('无效的已导入检查请求。')
    return bridge.importExistingInRoom(externalDocumentProviderOf(provider), roomId, ids as string[])
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importBatch, (_event, input: unknown) => bridge.importBatch(input as never))
  handle(EXTERNAL_DOCUMENT_CHANNELS.importBatchStatus, (_event, batchId: unknown) => {
    if (typeof batchId !== 'string') throw new Error('无效的批量导入标识。')
    return bridge.importBatchStatus(batchId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.activeImportBatch, (_event, provider: unknown, connectionName: unknown) => {
    if (typeof provider !== 'string') throw new Error('无效的文档来源。')
    if (connectionName !== undefined && typeof connectionName !== 'string') throw new Error('无效的连接名。')
    return bridge.activeImportBatch(externalDocumentProviderOf(provider), connectionName)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.cancelImportBatch, (_event, batchId: unknown) => {
    if (typeof batchId !== 'string') throw new Error('无效的批量导入标识。')
    return bridge.cancelImportBatch(batchId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importPreview, (_event, provider: unknown, remoteDocumentId: unknown) => {
    if (typeof provider !== 'string' || typeof remoteDocumentId !== 'string') throw new Error('无效的导入预览请求。')
    return bridge.importPreview(externalDocumentProviderOf(provider), remoteDocumentId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importCommit, (_event, input: unknown) => bridge.importCommit(input as never))
  handle(EXTERNAL_DOCUMENT_CHANNELS.importRun, (_event, runId: unknown) => {
    if (typeof runId !== 'string') throw new Error('无效的导入任务标识。')
    return bridge.importRun(runId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.cancelImportRun, (_event, runId: unknown) => {
    if (typeof runId !== 'string') throw new Error('无效的导入任务标识。')
    return bridge.cancelImportRun(runId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importHistory, (_event, roomId: unknown, documentId: unknown) => {
    if (typeof roomId !== 'string' || typeof documentId !== 'string') throw new Error('无效的文档标识。')
    return bridge.importHistory(roomId, documentId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.checkExternalUpdate, (_event, roomId: unknown, documentId: unknown) => {
    if (typeof roomId !== 'string' || typeof documentId !== 'string') throw new Error('无效的文档标识。')
    return bridge.checkExternalUpdate(roomId, documentId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importStructuredDiff, (_event, roomImportId: unknown) => {
    if (typeof roomImportId !== 'string') throw new Error('无效的导入关联标识。')
    return bridge.importStructuredDiff(roomImportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.applyCandidate, (_event, roomImportId: unknown) => {
    if (typeof roomImportId !== 'string') throw new Error('无效的导入关联标识。')
    return bridge.applyCandidate(roomImportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.createExport, (_event, input: unknown) => bridge.createExport(input as never))
  handle(EXTERNAL_DOCUMENT_CHANNELS.getExport, (_event, exportId: unknown) => {
    if (typeof exportId !== 'string') throw new Error('无效的导出任务标识。')
    return bridge.getExport(exportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.confirmExport, (_event, exportId: unknown) => {
    if (typeof exportId !== 'string') throw new Error('无效的导出任务标识。')
    return bridge.confirmExport(exportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.retryExport, (_event, exportId: unknown) => {
    if (typeof exportId !== 'string') throw new Error('无效的导出任务标识。')
    return bridge.retryExport(exportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.cancelExport, (_event, exportId: unknown) => {
    if (typeof exportId !== 'string') throw new Error('无效的导出任务标识。')
    return bridge.cancelExport(exportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.importDiff, (_event, roomImportId: unknown) => {
    if (typeof roomImportId !== 'string') throw new Error('无效的导入关联标识。')
    return bridge.importDiff(roomImportId)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.searchExportTargets, (_event, provider: unknown, query: unknown) => {
    if (typeof provider !== 'string' || typeof query !== 'string') throw new Error('无效的目标搜索请求。')
    return bridge.searchExportTargets(provider as 'feishu' | 'notion', query)
  })
  handle(EXTERNAL_DOCUMENT_CHANNELS.listExports, (_event, documentId: unknown) => {
    if (documentId !== undefined && typeof documentId !== 'string') throw new Error('无效的文档标识。')
    return bridge.listExports(typeof documentId === 'string' ? documentId : undefined)
  })
}

function registerContextRoomHandlers(bridge: ContextRoomGatewayBridge): void {
  handle(CONTEXT_ROOM_CHANNELS.list, () => bridge.list())
  handle(CONTEXT_ROOM_CHANNELS.create, (_event, input) => bridge.create(input))
  handle(CONTEXT_ROOM_CHANNELS.syncSnapshot, (_event, input) => bridge.syncSnapshot(input))
  handle(CONTEXT_ROOM_CHANNELS.checkDuplicates, (_event, input) => bridge.checkDuplicates(input))
  handle(CONTEXT_ROOM_CHANNELS.listDuplicateCandidates, (_event, status) => bridge.listDuplicateCandidates(status))
  handle(CONTEXT_ROOM_CHANNELS.updateDuplicateCandidate, (_event, id, status) => bridge.updateDuplicateCandidate(id, status))
  handle(CONTEXT_ROOM_CHANNELS.previewMerge, (_event, sourceAId: string, sourceBId: string) => bridge.previewMerge(sourceAId, sourceBId))
  handle(CONTEXT_ROOM_CHANNELS.startMerge, (_event, input: Parameters<typeof bridge.startMerge>[0]) => bridge.startMerge(input))
  handle(CONTEXT_ROOM_CHANNELS.suggestMergeNames, (_event, input: Parameters<typeof bridge.suggestMergeNames>[0]) => bridge.suggestMergeNames(input))
  handle(CONTEXT_ROOM_CHANNELS.checkRoomDuplicates, (_event, roomId: string) => bridge.checkRoomDuplicates(roomId))
  handle(CONTEXT_ROOM_CHANNELS.getMergeOperation, (_event, id) => bridge.getMergeOperation(id))
  handle(CONTEXT_ROOM_CHANNELS.retryMerge, (_event, id) => bridge.retryMerge(id))
  handle(CONTEXT_ROOM_CHANNELS.cancelMerge, (_event, id) => bridge.cancelMerge(id))
  handle(CONTEXT_ROOM_CHANNELS.dispatchSelectionRewrite, (_event, input) => bridge.dispatchSelectionRewrite(input))
  handle(CONTEXT_ROOM_CHANNELS.getSubagentInvocation, (_event, invocationId) =>
    bridge.getSubagentInvocation(invocationId))
  handle(CONTEXT_ROOM_CHANNELS.cancelSubagentInvocation, (_event, invocationId) =>
    bridge.cancelSubagentInvocation(invocationId))
  handle(CONTEXT_ROOM_CHANNELS.listRunSubagentInvocations, (_event, rootRunId: string) =>
    bridge.listRunSubagentInvocations(rootRunId))
  handle(CONTEXT_ROOM_CHANNELS.listSubagentInvocationEvents, (_event, invocationId: string, afterSeq = 0) =>
    bridge.listSubagentInvocationEvents(invocationId, afterSeq))
  handle(CONTEXT_ROOM_CHANNELS.refreshBrief, (_event, roomId) => bridge.refreshBrief(roomId))
  handle(CONTEXT_ROOM_CHANNELS.promoteMemoryItem, (_event, roomId: string, itemId: string) =>
    bridge.promoteMemoryItem(roomId, itemId))
  handle(CONTEXT_ROOM_CHANNELS.overview, (_event, roomId) => bridge.overview(roomId))
  handle(CONTEXT_ROOM_CHANNELS.refreshOverview, (_event, roomId) => bridge.refreshOverview(roomId))
  handle(CONTEXT_ROOM_CHANNELS.listMails, (_event, roomId) => bridge.listMails(roomId))
  handle(CONTEXT_ROOM_CHANNELS.readMail, (_event, roomId: string, sourceId: string) => bridge.readMail(roomId, sourceId))
  handle(CONTEXT_ROOM_CHANNELS.roomEntities, (_event, roomId) => bridge.roomEntities(roomId))
  handle(CONTEXT_ROOM_CHANNELS.completeLocalAction, (_event, roomId: string, actionId: string, completed?: boolean) =>
    bridge.completeLocalAction(roomId, actionId, completed !== false))
}

function registerMigrationHandlers(coordinator: MigrationCoordinator): void {
  handle(MIGRATION_CHANNELS.discover, () => coordinator.discover())
  handle(MIGRATION_CHANNELS.chooseOpenClaw, () => coordinator.chooseOpenClaw())
  handle(MIGRATION_CHANNELS.importOpenClaw, (_event, id?: string) => coordinator.importOpenClaw(id))
  handle(MIGRATION_CHANNELS.localAgentSources, (_event, provider: 'codex' | 'claude') => coordinator.localAgentSources(provider))
  handle(MIGRATION_CHANNELS.chooseLocalAgentDirectory, (_event, provider: 'codex' | 'claude') => coordinator.chooseLocalAgentDirectory(provider))
  handle(MIGRATION_CHANNELS.importLocalAgentMigration, (_event, provider: 'codex' | 'claude', id?: string) => coordinator.importLocalAgentMigration(provider, id))
  handle(MIGRATION_CHANNELS.importNotionZip, () => coordinator.importNotionZip())
  handle(MIGRATION_CHANNELS.importCherry, (_event, id?: string) => coordinator.importCherry(id))
  handle(MIGRATION_CHANNELS.setCherrySync, (_event, sourceId: string, active: boolean) => coordinator.setCherrySync(sourceId, active))
  handle(MIGRATION_CHANNELS.exportCherry, (_event, sourceId: string) => coordinator.exportCherryConversations(sourceId))
  handle(MIGRATION_CHANNELS.sources, () => coordinator.sources())
  handle(MIGRATION_CHANNELS.runs, (_event, sourceId?: string) => coordinator.runs(sourceId))
  handle(MIGRATION_CHANNELS.cancel, (_event, runId: string) => coordinator.cancel(runId))
  handle(MIGRATION_CHANNELS.retry, (_event, runId: string) => coordinator.retry(runId))
  handle(MIGRATION_CHANNELS.reimport, (_event, sourceId: string) => coordinator.reimport(sourceId))
  handle(MIGRATION_CHANNELS.clear, (_event, sourceId: string) => coordinator.clear(sourceId))
  handle(MIGRATION_CHANNELS.conversations, (_event, input) => new MigrationsGatewayBridge(gatewaySupervisor!).conversations(input))
  handle(MIGRATION_CHANNELS.preview, (_event, id: string) => new MigrationsGatewayBridge(gatewaySupervisor!).preview(id))
  coordinator.onProgress((progress) => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(MIGRATION_CHANNELS.progress, progress)))
}

function registerAgentHandlers(bridge: AgentGatewayBridge, migrationCoordinator: MigrationCoordinator): void {
  const localAgentDiscovery = createLocalAgentDiscovery({ adaptersRoot: localAgentAdaptersRoot(), bundledRoot: bundledAcpAdaptersRoot() })
  let localAgents: LocalAgentInstallation[] = []
  // 派发 target 的适配器 spawn 覆盖缓存（登录 shell PATH 探测较慢，命中后复用；
  // 安装/复检/重扫后失效）。
  const adapterSpawnCache = new Map<string, LocalAcpAdapterSpawn | null>()
  const invalidateAdapterSpawnCache = () => adapterSpawnCache.clear()
  const workspaceBindings = new Map<string, LocalAgentWorkspaceBinding>()
  const workspaceBindingStore = new LocalAgentWorkspaceBindingStore(
    join(app.getPath('userData'), 'local-agent-workspaces.json'),
    join(app.getPath('userData'), 'backups'),
  )
  const unboundSessionRoot = (sessionId: string) => join(
    app.getPath('userData'),
    'local-agent-sandboxes',
    createHash('sha256').update(sessionId).digest('hex'),
  )
  const unboundWorkspaceRoot = (agentId: string, sessionId: string) => {
    const agentKey = createHash('sha256').update(agentId).digest('hex')
    return join(unboundSessionRoot(sessionId), agentKey)
  }
  const scanLocalAgents = async () => {
    localAgents = await localAgentDiscovery.scan()
    invalidateAdapterSpawnCache()
    return localAgents
  }
  // id 形如 `provider:/path`。CLI 路径会漂移（版本管理器换版本、旧会话缓存的
  // multishell 路径等），精确 id 未命中时按 provider 兜底，避免 @ 引用失效。
  const findLocalAgent = (id: string) =>
    localAgents.find((agent) => agent.id === id)
    ?? localAgents.find((agent) => id.startsWith(`${agent.provider}:`))
  handle(AGENT_CHANNELS.discoverLocalAgents, scanLocalAgents)
  handle(AGENT_CHANNELS.checkLocalAgentAdapters, async (_event, agentIds: string[]) => {
    const wanted = [...new Set((agentIds ?? []).filter((id) => typeof id === 'string' && id))]
    if (!wanted.length) return []
    if (wanted.some((id) => !findLocalAgent(id))) {
      await scanLocalAgents()
    }
    invalidateAdapterSpawnCache()
    const targets = wanted
      .map((id) => findLocalAgent(id))
      .filter((agent): agent is LocalAgentInstallation => Boolean(agent?.invocationSupported))
    return Promise.all(targets.map(async (agent) => ({
      agentId: agent.id,
      provider: agent.provider,
      displayName: agent.displayName,
      adapter: await probeLocalAgentAcpAdapter(agent, { adaptersRoot: localAgentAdaptersRoot(), bundledRoot: bundledAcpAdaptersRoot() }),
    })))
  })
  handle(AGENT_CHANNELS.installLocalAgentAdapter, async (_event, agentId: string) => {
    const id = typeof agentId === 'string' ? agentId : ''
    let installation = findLocalAgent(id)
    if (!installation) {
      await scanLocalAgents()
      installation = findLocalAgent(id)
    }
    if (!installation?.invocationSupported) {
      throw new Error('选择的本机 Agent 当前不可调用。')
    }
    const result = await installLocalAgentAcpAdapter(installation, {
      adaptersRoot: localAgentAdaptersRoot(),
      bundledRoot: bundledAcpAdaptersRoot(),
      npmCliPath: bundledNpmCliPath(),
      proxyEnv: await detectSystemProxyEnvironment(),
    })
    invalidateAdapterSpawnCache()
    return result
  })
  handle(AGENT_CHANNELS.bindLocalAgentWorkspace, async (event, agentId: string, sessionId: string) => {
    if (!findLocalAgent(agentId)?.invocationSupported) {
      await scanLocalAgents()
    }
    if (!findLocalAgent(agentId)?.invocationSupported) {
      throw new Error('选择的本机 Agent 当前不可调用。')
    }
    let existing = [...workspaceBindings.values()].find((binding) => (
      binding.agentId === agentId && binding.sessionId === sessionId
    ))
    if (!existing) {
      const stored = await workspaceBindingStore.find(agentId, sessionId)
      if (stored) {
        existing = { ...stored, token: randomUUID() }
        workspaceBindings.set(existing.token, existing)
      }
    }
    if (existing) return existing
    const parent = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = {
      title: '选择 Agent 工作区',
      buttonLabel: '授权并使用此目录',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = parent && !parent.isDestroyed()
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    const rootPath = result.filePaths[0]
    if (result.canceled || !rootPath) return null
    const stored = await workspaceBindingStore.save({
      agentId,
      sessionId,
      rootPath,
      permissionProfile: 'workspace_write',
    })
    const binding: LocalAgentWorkspaceBinding = {
      ...stored,
      token: randomUUID(),
    }
    workspaceBindings.set(binding.token, binding)
    return binding
  })
  handle(AGENT_CHANNELS.importLocalAgentHistory, async (_event, agentId: string) => {
    let installation = localAgents.find((agent) => agent.id === agentId)
    if (!installation) {
      await scanLocalAgents()
      installation = localAgents.find((agent) => agent.id === agentId)
    }
    if (!installation?.historyAvailable) throw new Error('未找到该本机 Agent 的聊天记录。')
    return migrationCoordinator.importLocalAgentHistory(installation)
  })
  handle(AGENT_CHANNELS.getStatus, () => bridge.getStatus())
  handle(AGENT_CHANNELS.getUsage, (_event, range) => bridge.getUsage(range))
  handle(AGENT_CHANNELS.listSessions, (_event, pageLabel, roomId) => bridge.listSessions(pageLabel, roomId))
  handle(AGENT_CHANNELS.createSession, (_event, input) => bridge.createSession(input))
  handle(AGENT_CHANNELS.createSessionLink, (_event, input) => bridge.createSessionLink(input))
  handle(AGENT_CHANNELS.listSessionLinks, (_event, sessionId) => bridge.listSessionLinks(sessionId))
  handle(AGENT_CHANNELS.markSessionLinkReturned, (_event, linkId) => bridge.markSessionLinkReturned(linkId))
  handle(AGENT_CHANNELS.updateSession, (_event, sessionId, input) => bridge.updateSession(sessionId, input))
  handle(AGENT_CHANNELS.generateSessionTitle, (_event, input) => bridge.generateSessionTitle(input))
  handle(AGENT_CHANNELS.suggestConversationPrompt, (_event, input) => bridge.suggestConversationPrompt(input))
  handle(AGENT_CHANNELS.suggestStarterPrompts, (_event, input) => bridge.suggestStarterPrompts(input))
  handle(AGENT_CHANNELS.deleteSession, async (_event, sessionId) => {
    await bridge.deleteSession(sessionId)
    await workspaceBindingStore.removeSession(sessionId)
    await rm(unboundSessionRoot(sessionId), { recursive: true, force: true })
    for (const [token, binding] of workspaceBindings) {
      if (binding.sessionId === sessionId) workspaceBindings.delete(token)
    }
  })
  handle(AGENT_CHANNELS.getSession, (_event, sessionId) => bridge.getSession(sessionId))
  handle(AGENT_CHANNELS.getEvents, (_event, sessionId, runId, afterSeq) =>
    bridge.getEvents(sessionId, runId, afterSeq))
  handle(AGENT_CHANNELS.getLocalAgentDispatch, (_event, sessionId, taskId) =>
    bridge.getLocalAgentDispatch(sessionId, taskId))
  handle(AGENT_CHANNELS.startRun, async (_event, sessionId, input) => {
    const request = input as StartAgentRunInput
    // 本机 Agent 的 invocation target 一律由 main 进程从本机发现结果重建
    // （渲染端传入的 localAgent 被丢弃），workspace 授权与沙箱兜底逻辑两路共用。
    const resolveLocalAgentTarget = async (
      targetSessionId: string,
      agentId: string,
      workspaceBindingToken?: string,
    ): Promise<LocalAgentInvocationTarget> => {
      let installation = findLocalAgent(agentId)
      if (!installation) {
        await scanLocalAgents()
        installation = findLocalAgent(agentId)
      }
      if (!installation?.callable || !installation.invocationSupported || !installation.executablePath) {
        throw new Error('选择的本机 Agent 当前不可调用。请重新扫描或检查安装。')
      }
      if (!isSafeLocalAgentPath(installation.executablePath)) {
        throw new Error('本机 Agent 的可执行文件路径无效。')
      }
      const binding = workspaceBindingToken
        ? workspaceBindings.get(workspaceBindingToken)
        : null
      if (workspaceBindingToken
        && (!binding || binding.agentId !== installation.id || binding.sessionId !== targetSessionId)) {
        throw new Error('Agent 工作区授权已失效，请重新选择。')
      }
      const storedBinding = binding ?? await workspaceBindingStore.find(installation.id, targetSessionId)
      const validatedBinding = storedBinding
        ? await workspaceBindingStore.validate(storedBinding)
        : null
      const workingDirectory = validatedBinding?.rootPath
        ?? unboundWorkspaceRoot(installation.id, targetSessionId)
      await mkdir(workingDirectory, { recursive: true })
      // gateway 继承 GUI 瘦 PATH，bare bin 名常常解析不到——把桌面端（登录 shell
      // 合并 PATH + 私有安装/内置目录）解析出的绝对路径 spawn 覆盖随 target 下发。
      if (!adapterSpawnCache.has(installation.provider)) {
        adapterSpawnCache.set(
          installation.provider,
          await resolveLocalAcpAdapterSpawn(installation, { adaptersRoot: localAgentAdaptersRoot(), bundledRoot: bundledAcpAdaptersRoot() })
            .catch(() => null),
        )
      }
      return {
        id: installation.id,
        provider: installation.provider,
        displayName: installation.displayName,
        executablePath: installation.executablePath,
        workingDirectory,
        permissionProfile: validatedBinding?.permissionProfile ?? 'inspect',
        card: installation.card,
        acpAdapter: adapterSpawnCache.get(installation.provider) ?? null,
      }
    }
    const referencedLocalAgentIds = request.context?.referencedLocalAgentIds ?? []
    if (!request.targetAgentId || request.targetAgentId === 'main') {
      const { localAgent: _discarded, ...safeRequest } = request
      return bridge.startRun(sessionId, {
        ...safeRequest,
        ...(request.targetAgentId === 'main' ? { targetAgentId: 'main' } : {}),
        ...(referencedLocalAgentIds.length
          ? {
              referencedLocalAgents: await Promise.all(referencedLocalAgentIds.map((agentId) =>
                resolveLocalAgentTarget(sessionId, agentId, request.workspaceBindingToken))),
            }
          : {}),
      })
    }
    return bridge.startRun(sessionId, {
      ...request,
      localAgent: await resolveLocalAgentTarget(sessionId, request.targetAgentId, request.workspaceBindingToken),
    })
  })
  handle(AGENT_CHANNELS.submitPendingIntent, (_event, intentId, input) =>
    bridge.submitPendingIntent(intentId, input))
  handle(AGENT_CHANNELS.cancelRun, (_event, runId) => bridge.cancelRun(runId))
  handle(AGENT_CHANNELS.resolveApproval, (_event, approvalId, decision, feedback) =>
    bridge.resolveApproval(approvalId, decision, feedback))
  handle(AGENT_CHANNELS.getPermissionMode, (_event, sessionId) => bridge.getPermissionMode(sessionId))
  handle(AGENT_CHANNELS.setPermissionMode, (_event, sessionId, mode) => bridge.setPermissionMode(sessionId, mode))
  handle(AGENT_CHANNELS.subscribe, (event, sessionId) => bridge.subscribe(event.sender, sessionId))
  handle(AGENT_CHANNELS.unsubscribe, (event) => bridge.unsubscribe(event.sender.id))
}

function registerCursorCompletionAgentHandlers(bridge: AgentGatewayBridge): void {
  // 预期失败（409 session_busy、网络瞬断等）以哨兵 payload 返回而非 reject：
  // 渲染端会分类重试，每次 reject 都会被 Electron 记成一条 ERROR 级 console 噪音。
  const quiet = <Args extends unknown[]>(
    handler: (event: Electron.IpcMainInvokeEvent, ...args: Args) => unknown,
  ) => async (event: Electron.IpcMainInvokeEvent, ...args: Args) => {
    try {
      return await handler(event, ...args)
    } catch (error) {
      return {
        [CURSOR_COMPLETION_AGENT_ERROR_KEY]: error instanceof Error ? error.message : String(error),
      }
    }
  }
  handleGroup(CURSOR_COMPLETION_AGENT_CHANNELS, {
    createSession: quiet((_event, input) => bridge.createSession(input)),
    deleteSession: quiet((_event, sessionId) => bridge.deleteSession(sessionId)),
    getEvents: quiet((_event, sessionId, runId, afterSeq) =>
      bridge.getEvents(sessionId, runId, afterSeq)),
    startRun: quiet((_event, sessionId, input) => bridge.startRun(sessionId, input)),
    cancelRun: quiet((_event, runId) => bridge.cancelRun(runId)),
    subscribe: quiet((event, sessionId) => bridge.subscribe(event.sender, sessionId)),
    unsubscribe: quiet((event) => bridge.unsubscribe(event.sender.id)),
  })
}

function registerDocumentHandlers(
  bridge: DocumentGatewayBridge,
  assets: DocumentAssetStore,
  vaults?: ObsidianVaultService | null,
): void {
  // 挂载目录笔记的写回依赖（见 vault-document-sync）：序列化走网关、回滚走投影 PUT。
  const vaultSyncDeps = vaults ? {
    vaults,
    documentMarkdown: (documentId: string) => bridge.documentMarkdown(documentId),
    revertDocumentToDisk: async (input: {
      documentId: string
      vaultId: string
      resourceId: string
      relativePath: string
      sourceHash: string
      title: string
      markdown: string
    }) => {
      const vault = vaults.list().find((item) => item.id === input.vaultId)
      if (!vault) throw new Error(`Vault room not found for ${input.vaultId}`)
      await bridge.syncExternalProjection({
        sourceKind: vault.sourceType,
        sourceId: input.vaultId,
        resourceId: input.resourceId,
        roomId: vault.roomId,
        relativePath: input.relativePath,
        sourceHash: input.sourceHash,
        title: input.title,
        markdown: input.markdown,
      })
    },
  } : null
  handleGroup(DOCUMENT_CHANNELS, {
    list: (_event, roomId) => bridge.list(roomId),
    listTrash: (_event, roomId) => bridge.listTrash(roomId),
    get: (_event, documentId) => bridge.get(documentId),
    listBlocks: (_event, documentId) => bridge.listBlocks(documentId),
    listBlockBacklinks: (_event, documentId, blockId) =>
      bridge.listBlockBacklinks(documentId, blockId),
    listVersions: (_event, documentId, options) => bridge.listVersions(documentId, options),
    getVersionSnapshot: (_event, documentId, version) => bridge.getVersionSnapshot(documentId, version),
    getDiff: (_event, documentId, fromVersion, toVersion) => bridge.getDiff(documentId, fromVersion, toVersion),
    versionChangeSummary: (_event, documentId, version) => bridge.versionChangeSummary(documentId, version),
    listDocumentComments: (_event, documentId) => bridge.listDocumentComments(documentId),
    createDocumentComment: (_event, documentId, input) => bridge.createDocumentComment(documentId, input),
    resolveDocumentComment: (_event, documentId, commentId, resolved) => bridge.resolveDocumentComment(documentId, commentId, resolved),
    deleteDocumentComment: (_event, documentId, commentId) => bridge.deleteDocumentComment(documentId, commentId),
    getOverview: (_event, documentId) => bridge.getDocumentOverview(documentId),
    generateOverview: (_event, documentId) => bridge.generateDocumentOverview(documentId),
    getSectionPreview: (_event, documentId, input) => bridge.getSectionPreview(documentId, input),
    restoreVersion: (_event, documentId, version, baseVersion) =>
      bridge.restoreVersion(documentId, version, baseVersion),
    resolveBlockReferences: (_event, input) => bridge.resolveBlockReferences(input),
    listOperations: (_event, filters) => bridge.listOperations(filters),
    startOperation: (_event, input: StartDocumentOperationInput) => {
      assertNoEmbeddedDocumentImages(input)
      return bridge.startOperation(input)
    },
    getOperation: (_event, operationId, context) => bridge.getOperation(operationId, context),
    executeOperationCommand: async (_event, operationId: string, input: DocumentOperationCommandInput) => {
      if (!vaults || (input.type !== 'review.apply' && input.type !== 'item.accept')) {
        return bridge.executeOperationCommand(operationId, input)
      }
      const operation = await bridge.getOperation(operationId, input.context)
      const note = operation.documentId ? vaults.noteForDocument(operation.documentId) : null
      if (!note || !input.context) return bridge.executeOperationCommand(operationId, input)
      const prepared = await bridge.prepareExternalPatch({ operationId, command: input })
      const current = await vaults.readNote(note.vaultId, note.resourceId)
      let resultingSourceHash = current.sourceHash
      if (current.sourceHash === prepared.expectedSourceHash) {
        const saved = await vaults.saveNoteForAgent(
          note.vaultId,
          note.resourceId,
          prepared.markdown,
          prepared.expectedSourceHash,
        )
        if (saved.status === 'conflict') {
          throw new Error('VAULT_SOURCE_CONFLICT: Obsidian 已修改该笔记，请比较磁盘版本后重新审阅。')
        }
        resultingSourceHash = saved.snapshot.sourceHash
      } else if (current.markdown !== prepared.markdown) {
        throw new Error('VAULT_SOURCE_CONFLICT: Obsidian 已修改该笔记，请比较磁盘版本后重新审阅。')
      }
      const completed = await bridge.completeExternalPatch({
        preparationId: prepared.preparationId,
        resultingSourceHash,
        context: input.context,
      })
      vaults.notifyChanged(note.vaultId)
      return completed
    },
    storeImage: (_event, documentId, input) => assets.storeImage(documentId, input),
    import: (_event, input: ImportRoomDocumentInput) => {
      assertNoEmbeddedDocumentImages(input?.contentJson)
      return bridge.import(input)
    },
    save: async (_event, documentId, input: SaveRoomDocumentInput) => {
      assertNoEmbeddedDocumentImages(input?.contentJson)
      // 挂载目录的笔记：网关保存成功后写回原文件（文件是事实源）。
      // vault 未绑定/离线时跳过写回；文件被外部改过则回滚文档并报冲突（编辑器保留草稿）。
      if (vaultSyncDeps && vaultSyncDeps.vaults.noteForDocument(documentId)) {
        const previous = await bridge.get(documentId).catch(() => null)
        const updated = await bridge.save(documentId, input)
        await pushDocumentSaveToVault(vaultSyncDeps, {
          documentId,
          previousTitle: previous?.title,
          nextTitle: updated.title,
        })
        return updated
      }
      return bridge.save(documentId, input)
    },
    delete: async (_event, documentId) => {
      const deleted = await bridge.delete(documentId)
      if (vaultSyncDeps) await trashDocumentInVault(vaultSyncDeps, documentId)
      return deleted
    },
    move: (_event, documentId, fromRoomId, roomId) => bridge.move(documentId, fromRoomId, roomId),
    moveMany: (_event, documentIds, fromRoomId, roomId) => bridge.moveMany(documentIds, fromRoomId, roomId),
    restore: (_event, documentId) => bridge.restore(documentId),
    deletePermanently: async (_event, documentId) => {
      if (vaultSyncDeps) await trashDocumentInVault(vaultSyncDeps, documentId)
      await bridge.deletePermanently(documentId)
      await assets.deleteDocument(documentId).catch((error) => {
        console.error('Failed to delete local document assets', { documentId, error })
      })
    },
    emptyTrash: async (_event, roomId) => {
      const trashed = await bridge.listTrash(roomId)
      await bridge.emptyTrash(roomId)
      await Promise.all(trashed.map((document) => assets.deleteDocument(document.id).catch((error) => {
        console.error('Failed to delete local document assets', { documentId: document.id, error })
      })))
    },
    subscribe: (event, roomId) => bridge.subscribe(event.sender, roomId),
    unsubscribe: (event, roomId) => bridge.unsubscribe(event.sender.id, roomId),
  })
}

function registerMcpHandlers(bridge: McpGatewayBridge): void {
  handle(MCP_CHANNELS.listServers, () => bridge.list())
  handle(MCP_CHANNELS.saveServers, (_event, servers: McpServersMutation) => bridge.save(servers))
}

function registerExternalCallHandlers(bridge: ExternalCallsGatewayBridge): void {
  handle(EXTERNAL_CALL_CHANNELS.listPolicies, (_event, query?: ExternalCallQuery) => bridge.listPolicies(query))
  handle(EXTERNAL_CALL_CHANNELS.savePolicy, (_event, input: ExternalCallPolicyInput) => bridge.savePolicy(input))
  handle(EXTERNAL_CALL_CHANNELS.deletePolicy, (_event, id: string) => bridge.deletePolicy(id))
  handle(EXTERNAL_CALL_CHANNELS.listUsage, (_event, query?: ExternalCallQuery) => bridge.listUsage(query))
  handle(EXTERNAL_CALL_CHANNELS.listAudits, (_event, query?: ExternalCallQuery) => bridge.listAudits(query))
}

function registerKnowledgeHandlers(bridge: KnowledgeGatewayBridge): void {
  handle(KNOWLEDGE_CHANNELS.listRooms, (_event, origin?: 'user' | 'auto') => bridge.listRooms(origin))
  handle(KNOWLEDGE_CHANNELS.getRoomContext, (_event, roomId: string) => bridge.getRoomContext(roomId))
  handle(KNOWLEDGE_CHANNELS.upsertRoom, (_event, input) => bridge.upsertRoom(input))
  handle(KNOWLEDGE_CHANNELS.deleteRoom, (_event, roomId) => bridge.deleteRoom(roomId))
  handle(KNOWLEDGE_CHANNELS.getRoomGraph, (_event, visibility) => bridge.getRoomGraph(visibility))
  handle(KNOWLEDGE_CHANNELS.getRoomRelations, (_event, roomId, visibility) => bridge.getRoomRelations(roomId, visibility))
  handle(KNOWLEDGE_CHANNELS.getRoomRelationEvidence, (_event, relationId, offset, limit) =>
    bridge.getRoomRelationEvidence(relationId, offset, limit))
  handle(KNOWLEDGE_CHANNELS.createRoomRelation, (_event, input) => bridge.createRoomRelation(input))
  handle(KNOWLEDGE_CHANNELS.updateRoomRelation, (_event, relationId, input) =>
    bridge.updateRoomRelation(relationId, input))
  handle(KNOWLEDGE_CHANNELS.removeManualRoomRelation, (_event, relationId) =>
    bridge.removeManualRoomRelation(relationId))
  handle(KNOWLEDGE_CHANNELS.listWikiPages, (_event, roomId) => bridge.listWikiPages(roomId))
  handle(KNOWLEDGE_CHANNELS.retryWikiBuild, (_event, roomId) => bridge.retryWikiBuild(roomId))
  handle(KNOWLEDGE_CHANNELS.readWikiPage, (_event, roomId, ref) => bridge.readWikiPage(roomId, ref))
  handle(KNOWLEDGE_CHANNELS.listWikis, () => bridge.listWikis())
  handle(KNOWLEDGE_CHANNELS.getWikiGraph, (_event, roomId: string) => bridge.getWikiGraph(roomId))
  handle(KNOWLEDGE_CHANNELS.listEntities, (_event, status: 'weak' | 'ready' | 'promoting' | 'room' | 'archived' | 'suppressed') =>
    bridge.listEntities(status))
  handle(KNOWLEDGE_CHANNELS.getEntity, (_event, entityId: string) => bridge.getEntity(entityId))
  handle(KNOWLEDGE_CHANNELS.promoteEntity, (_event, entityId: string, options?: { forceNew?: boolean }) => bridge.promoteEntity(entityId, options))
  handle(KNOWLEDGE_CHANNELS.promoteEntities, (_event, entityIds: string[]) => bridge.promoteEntities(entityIds))
  handle(KNOWLEDGE_CHANNELS.suppressEntity, (_event, entityId: string) => bridge.suppressEntity(entityId))
  handle(KNOWLEDGE_CHANNELS.suppressEntities, (_event, entityIds: string[]) => bridge.suppressEntities(entityIds))
  handle(KNOWLEDGE_CHANNELS.restoreSuppressedEntity, (_event, entityId: string) => bridge.restoreSuppressedEntity(entityId))
  handle(KNOWLEDGE_CHANNELS.mergeEntity, (_event, fromId: string, targetId: string) =>
    bridge.mergeEntity(fromId, targetId))
  handle(KNOWLEDGE_CHANNELS.listUnmatched, () => bridge.listUnmatched())
  handle(KNOWLEDGE_CHANNELS.retryUnmatched, (_event, decisionIds?: string[]) => bridge.retryUnmatched(decisionIds))
  handle(KNOWLEDGE_CHANNELS.ignoreUnmatched, (_event, decisionIds: string[]) => bridge.ignoreUnmatched(decisionIds))
  handle(KNOWLEDGE_CHANNELS.listRules, () => bridge.listRules())
  handle(KNOWLEDGE_CHANNELS.deleteRule, (_event, ruleId: string) => bridge.deleteRule(ruleId))
  handle(KNOWLEDGE_CHANNELS.attachDoc, (_event, sourceKind: string, sourceId: string, input: KnowledgeAttachInput) =>
    bridge.attachDoc(sourceKind, sourceId, input))
  handle(KNOWLEDGE_CHANNELS.listRecentDecisions, (_event, limit?: number) =>
    bridge.listRecentDecisions(limit))
  handle(KNOWLEDGE_CHANNELS.routeStatus, (_event, sourceIds: string[]) =>
    bridge.routeStatus(sourceIds))
  handle(KNOWLEDGE_CHANNELS.proposeRooms, (_event, input: { description: string; fileEntryIds: string[] }) =>
    bridge.proposeRooms(input))
  handle(KNOWLEDGE_CHANNELS.revertDecision, (_event, decisionId) => bridge.revertDecision(decisionId))
  handle(KNOWLEDGE_CHANNELS.getPreferences, () => bridge.getKnowledgePreferences())
  handle(KNOWLEDGE_CHANNELS.updatePreferenceContent, (_event, content: string) => bridge.updateKnowledgePreferenceContent(content))
  handle(KNOWLEDGE_CHANNELS.updatePreferenceSettings, (_event, input: { learningEnabled?: boolean; injectionEnabled?: boolean }) => bridge.updateKnowledgePreferenceSettings(input))
  handle(KNOWLEDGE_CHANNELS.refreshPreferences, () => bridge.refreshKnowledgePreferences())
  handle(KNOWLEDGE_CHANNELS.listRoomFiles, (_event, roomId: string) => bridge.listRoomFiles(roomId))
  handle(KNOWLEDGE_CHANNELS.readFileMarkdown, (_event, fileId: string) => bridge.readFileMarkdown(fileId))
  handle(KNOWLEDGE_CHANNELS.revealFile, (_event, fileId: string) => bridge.revealFile(fileId))
  handle(KNOWLEDGE_CHANNELS.openFile, (_event, fileId: string) => bridge.openFile(fileId))
  handle(KNOWLEDGE_CHANNELS.emergence, (_event, roomId: string, request: import('../shared/knowledge').EmergenceRequest) =>
    bridge.emergence(roomId, request))
  handle(KNOWLEDGE_CHANNELS.getRouteMindmap, (_event, roomId: string, query: { documentId: string; requestVersion: number }) =>
    bridge.getRouteMindmap(roomId, query))
  handle(KNOWLEDGE_CHANNELS.routeMindmapAction, (_event, roomId: string, input: import('../shared/knowledge').RouteMindmapActionInput) =>
    bridge.routeMindmapAction(roomId, input))
}

/** 本体字节的 sha256（流式；与网关 fileBlobs.contentHash 同算法），预览实例的内容指纹。 */
async function hashFileBytes(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/** 磁盘选择模版直传（zip/docx/doc/pdf；zip 不进文件库）。用户取消返回 canceled:true。 */
/**
 * 上一次选择但**尚未解析**的模版（同名冲突时暂存，等用户点「替换原文件」）。
 * 只按 room 记一份：同一时刻用户不可能同时上传两份模版。
 */
const pendingTemplatePick = new Map<string, string>()

/**
 * 拖拽直传的模版字节缓存：这类卡片没有资料区文件条目，预览时先落到临时文件
 * 再导入资料区（按内容去重，重复预览不会产生重复文件）后打开真预览。
 */
const uploadedTemplateBytes = new Map<string, { name: string; bytes: Uint8Array }>()

/** files 桥的模块级引用（模版导入资料区要用；bridge 初始化时赋值）。 */
let filesGatewayBridgeRef: {
  importPathsOnce: (paths: string[], options?: { roomId?: string }) => Promise<Array<{ fileId: string | null }>>
  list?: (limit?: number, offset?: number) => Promise<{ items: unknown[]; total: number }>
} | null = null

async function pickThesisTemplateFromDisk(
  roomId: string,
  options?: { wordOnly?: boolean; overwrite?: boolean },
): Promise<{
  canceled: boolean
  cardId: string
  sourceName: string
  factGaps?: string[]
  /** true = 同名模版已存在，尚未解析；UI 弹「替换 / 取消」二选一。 */
  duplicate?: boolean
}> {
  const thesisBridgeForPick = thesisFormatBridgeRef
  if (!thesisBridgeForPick) return { canceled: true, cardId: '', sourceName: '', factGaps: [] }

  // 「替换原文件」：直接解析上次暂存的那份，不再弹选择框
  if (options?.overwrite) {
    const pending = pendingTemplatePick.get(roomId)
    if (!pending) return { canceled: true, cardId: '', sourceName: '', factGaps: [] }
    pendingTemplatePick.delete(roomId)
    const fileEntryId = await importTemplateFileIntoLibrary(roomId, pending)
    return { canceled: false, ...await thesisBridgeForPick.parseFromDisk(roomId, pending, fileEntryId) }
  }

  const picked = await dialog.showOpenDialog({
    title: options?.wordOnly ? '选择论文模版（Word）' : '选择论文格式模版',
    properties: ['openFile'],
    // 产物区「排版工具」只收 Word：管理员模版也多是 .docx，给更窄的选择面降低误选。
    filters: options?.wordOnly
      ? [{ name: 'Word 文档', extensions: ['docx'] }]
      : [{ name: '论文格式模版', extensions: ['zip', 'docx', 'doc', 'dotx', 'pdf'] }],
  })
  const filePath = picked.filePaths[0]
  if (!filePath) return { canceled: true, cardId: '', sourceName: '', factGaps: [] }

  // 重名校验：同名模版已存在就先问用户，别直接覆盖（解析要几分钟，覆盖了没法撤回）
  const sourceName = basename(filePath)
  const cards = await thesisBridgeForPick.listCards(roomId).catch(() => [])
  const clash = cards.find((card) => card.sourceName.trim().toLowerCase() === sourceName.trim().toLowerCase())
  if (clash) {
    pendingTemplatePick.set(roomId, filePath)
    return { canceled: false, cardId: clash.id, sourceName, duplicate: true }
  }
  // 先导入资料区（按内容去重）：卡片因此持有真实文件条目 —— 预览能打开原文件、
  // 删除能级联清文件、日后也能「从资料区重新解析」。
  const fileEntryId = await importTemplateFileIntoLibrary(roomId, filePath)
  return { canceled: false, ...await thesisBridgeForPick.parseFromDisk(roomId, filePath, fileEntryId) }
}

/**
 * 把模版文件导入资料区并返回文件条目 id（失败返回 null，不阻断解析）。
 * 导入走既有 ingest 管道（内容哈希去重）：同一个模版重复导入不会产生第二份文件。
 */
/**
 * 按文件名在资料区找文件（老卡片自愈用）：仅在唯一同名时采用，避免张冠李戴。
 */
async function findLibraryFileByName(name: string | undefined): Promise<string | null> {
  if (!name) return null
  try {
    const catalog = await filesGatewayBridgeRef?.list?.()
    const items = (catalog?.items ?? []) as Array<{ id?: string; originalName?: string }>
    const hits = items.filter((item) => item.originalName === name && item.id)
    return hits.length === 1 ? (hits[0]!.id as string) : null
  } catch {
    return null
  }
}

async function importTemplateBytesIntoLibrary(
  roomId: string,
  name: string,
  bytes: Uint8Array,
): Promise<string | null> {
  try {
    const tempDir = join(app.getPath('temp'), 'everroom-thesis-import')
    await mkdir(tempDir, { recursive: true })
    const safeName = name.replace(/[\\/:*?"<>|]/g, '_') || '模版.docx'
    const tempPath = join(tempDir, `${Date.now()}-${safeName}`)
    await writeFile(tempPath, bytes)
    return await importTemplateFileIntoLibrary(roomId, tempPath)
  } catch (error) {
    console.warn('模版字节导入资料区失败（不影响解析）:', error instanceof Error ? error.message : String(error))
    return null
  }
}

async function importTemplateFileIntoLibrary(roomId: string, filePath: string): Promise<string | null> {
  try {
    const imported = await filesGatewayBridgeRef?.importPathsOnce([filePath], { roomId })
    return imported?.map((entry) => entry.fileId).find((id): id is string => Boolean(id)) ?? null
  } catch (error) {
    console.warn('模版导入资料区失败（不影响解析）:', error instanceof Error ? error.message : String(error))
    return null
  }
}

function registerThesisFormatHandlers(
  bridge: ThesisFormatGatewayBridge,
  registry: OfficePreviewRegistry,
  files: FilesGatewayBridge,
): void {
  const cardChanged = () => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(THESIS_FORMAT_CHANNELS.cardChanged)
    }
    registry.notifyThesisCardsChanged()
  }
  handle(THESIS_FORMAT_CHANNELS.listCards, (_event, roomId: string) => bridge.listCards(roomId))
  handle(THESIS_FORMAT_CHANNELS.parseFromLibrary, async (_event, roomId: string, fileEntryId: string) => {
    const meta = await bridge.parseFromLibrary(roomId, fileEntryId)
    cardChanged()
    return meta
  })
  handle(THESIS_FORMAT_CHANNELS.pickAndParse, async (
    _event,
    roomId: string,
    options?: { wordOnly?: boolean; overwrite?: boolean },
  ) => {
    const meta = await pickThesisTemplateFromDisk(roomId, options)
    if (!meta.canceled) cardChanged()
    return meta
  })
  handle(THESIS_FORMAT_CHANNELS.removeCard, async (_event, roomId: string, cardId: string) => {
    await bridge.removeCard(roomId, cardId)
    cardChanged()
  })
  /**
   * 彻底删除一份模版：**先删模版文件再删格式卡**。
   * 「只删卡」会把模版文件留在资料区，用户看到的就是"删了还残留"。
   * 文件删除走 /v1/files/:id（硬删 + Room 成员引用级联），失败不阻断删卡。
   */
  handle(THESIS_FORMAT_CHANNELS.parseUpload, async (_event, roomId: string, name: string, bytes: ArrayBuffer) => {
    const data = new Uint8Array(bytes)
    // 先落盘导入资料区（内容去重）→ 卡片关联真实文件，预览/删除级联才成立
    const fileEntryId = await importTemplateBytesIntoLibrary(roomId, name, data)
    const meta = await bridge.parseFromBytes(roomId, name, data, fileEntryId)
    if (meta.cardId) {
      uploadedTemplateBytes.set(meta.cardId, { name, bytes: data })
      if (uploadedTemplateBytes.size > 8) {
        const oldest = uploadedTemplateBytes.keys().next().value
        if (oldest) uploadedTemplateBytes.delete(oldest)
      }
    }
    cardChanged()
    return meta
  })
  handle(THESIS_FORMAT_CHANNELS.deleteTemplate, async (_event, roomId: string, cardId: string) => {
    const cards = await bridge.listCards(roomId)
    const card = cards.find((entry) => entry.id === cardId)
    let fileDeleted = false
    if (card?.sourceFileEntryId) {
      try {
        const result = await files.delete(card.sourceFileEntryId)
        fileDeleted = result.deleted
      } catch (error) {
        // 文件可能早已被删：记日志继续删卡，接口照常返回
        console.warn('[thesis] 删除模版文件失败（继续删卡）：', error instanceof Error ? error.message : String(error))
      }
    }
    await bridge.removeCard(roomId, cardId)
    cardChanged()
    return { fileDeleted, hadFile: Boolean(card?.sourceFileEntryId) }
  })
  handle(THESIS_FORMAT_CHANNELS.reformatStart, (
    _event,
    roomId: string,
    fileEntryId: string,
    cardId?: string,
    options?: Parameters<typeof bridge.reformat>[3],
  ) => bridge.startReformatJob(roomId, fileEntryId, cardId, options))
  handle(THESIS_FORMAT_CHANNELS.reformatStatus, (_event, jobId: string) => bridge.reformatJobStatus(jobId))
  /** 导出 PDF：LibreOffice 转换 → ~/Downloads/EverRoom/，并定位到文件。 */
  handle(THESIS_FORMAT_CHANNELS.exportPdf, async (_event, fileEntryId: string) => {
    const storagePath = await files.storagePath(fileEntryId)
    const entry = await files.catalogEntry(fileEntryId)
    const outcome = await convertOfficeFileToPdf(
      storagePath,
      entry.originalName,
      join(app.getPath('downloads'), APP_NAME),
    )
    if ('unavailable' in outcome) return { unavailable: true as const }
    shell.showItemInFolder(outcome.pdfPath)
    return { unavailable: false as const, path: outcome.pdfPath }
  })
  handle(THESIS_FORMAT_CHANNELS.reformat, (
    _event,
    roomId: string,
    fileEntryId: string,
    cardId?: string,
    options?: Parameters<typeof bridge.reformat>[3],
  ) => bridge.reformat(roomId, fileEntryId, cardId, options))
}

/**
 * 应用内 Office 预览：文件页「打开」与论文面板「预览模板」共用同一条路。
 * 不依赖具体 IPC 事件（面板的宿主钩子拿不到 event）——目标窗口取第一个存活的
 * 主窗口；同一 fileId 复用预览实例，内容变化原地重建。
 */
/** 同一 Room 内同名的 agent 生成 PDF：导出复用该条目走版本链，不新增重复文件。 */
async function findReusableAgentPdf(
  files: FilesGatewayBridge | null,
  name: string,
  roomId: string | null | undefined,
): Promise<string | null> {
  if (!files || !name || !roomId) return null
  try {
    const catalog = await files.list(200, 0)
    const hits = (catalog?.items ?? []).filter(
      (item) => item.originalName === name && item.sourceKind === 'agent-generated',
    )
    return hits.length === 1 ? hits[0]!.id : null
  } catch {
    return null
  }
}

async function openFileInAppPreview(
  bridge: FilesGatewayBridge,
  fileId: string,
  originalName: string,
  options?: { contentHash?: string; editable?: boolean; roomId?: string; focusWindow?: boolean },
): Promise<{ openedWith: 'office' | 'external'; instanceId?: string; kind?: OfficePreviewKind; title?: string }> {
  const extension = extname(originalName).toLowerCase()
  const legacy = extension === '.doc' || extension === '.xls' || extension === '.ppt'
  if (officePreviewKindForFileName(originalName) === null) {
    await bridge.openOriginal(fileId)
    return { openedWith: 'external' }
  }

  const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed()) ?? null
  if (!window) throw new Error('谦恒资本主窗口不可用。')
  if (options?.focusWindow) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  const storagePath = await bridge.storagePath(fileId)
  const effectiveHash = options?.contentHash ?? await hashFileBytes(storagePath)
  let descriptor
  try {
    descriptor = await officePreviewRegistry.open(window, {
      id: fileId,
      contentHash: effectiveHash,
      originalName,
      storagePath,
      ...(options?.editable ? { editable: true } : {}),
      ...(options?.roomId ? { roomId: options.roomId } : {}),
    })
  } catch (error) {
    if (!legacy) throw error
    logDesktop('office', 'warn', {
      event: 'office.legacy-preview-conversion-failed',
      originalName,
      message: error instanceof Error ? error.message : String(error),
    })
    await bridge.openOriginal(fileId)
    return { openedWith: 'external' }
  }
  return { openedWith: 'office' as const, instanceId: descriptor.id, kind: descriptor.kind, title: descriptor.title }
}

function registerFilesHandlers(
  bridge: FilesGatewayBridge,
  highRiskImports: HighRiskImportCoordinator,
): void {
  highRiskImports.onChanged(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(FILES_CHANNELS.highRiskReviewsChanged)
    }
  })
  handle(FILES_CHANNELS.list, (_event, limit?: number, offset?: number) => bridge.list(limit, offset))
  handle(FILES_CHANNELS.catalogEntry, (_event, fileId: string) => bridge.catalogEntry(fileId))
  handle(FILES_CHANNELS.listClipCaptures, (_event, input) => bridge.listClipCaptures(input))
  handle(FILES_CHANNELS.setClipCaptureFavorite, (_event, captureId: string, favorite: boolean) =>
    bridge.setClipCaptureFavorite(captureId, favorite))
  handle(FILES_CHANNELS.getClipCaptureDetail, (_event, captureId: string) => bridge.getClipCaptureDetail(captureId))
  handle(FILES_CHANNELS.get, (_event, fileId: string) => bridge.get(fileId))
  handle(
    FILES_CHANNELS.readMarkdown,
    (_event, fileId: string, options?: { waitMs?: number; pollMs?: number }) => bridge.readMarkdown(fileId, options),
  )
  handle(FILES_CHANNELS.readDataUrl, (_event, fileId: string) => bridge.readDataUrl(fileId))
  handle(FILES_CHANNELS.getClipCapture, (_event, fileId: string) => bridge.getClipCapture(fileId))
  handle(FILES_CHANNELS.rename, (_event, fileId: string, displayName: string) =>
    bridge.rename(fileId, displayName))
  handle(FILES_CHANNELS.pinClusterTitle, (_event, clusterId: string, sharedTitle: string) =>
    bridge.pinClusterTitle(clusterId, sharedTitle))
  handle(FILES_CHANNELS.delete, (_event, fileId: string) => bridge.delete(fileId))
  handle(FILES_CHANNELS.reveal, (_event, fileId: string) => bridge.reveal(fileId))
  handle(FILES_CHANNELS.exportReveal, (_event, fileId: string, originalName: string) =>
    bridge.exportReveal(fileId, originalName))
  handle(FILES_CHANNELS.openOriginal, async (
    _event,
    fileId: string,
    originalName?: string,
    contentHash?: string,
    options?: { editable?: unknown; roomId?: unknown },
  ) => {
    if (!originalName) {
      await bridge.openOriginal(fileId)
      return { openedWith: 'external' as const }
    }
    return openFileInAppPreview(bridge, fileId, originalName, {
      ...(contentHash ? { contentHash } : {}),
      ...(options?.editable === true ? { editable: true } : {}),
      ...(typeof options?.roomId === 'string' && options.roomId ? { roomId: options.roomId } : {}),
    })
  })
  bridge.onImportProgress((event) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(FILES_CHANNELS.importProgress, event)
    }
  })
  handle(
    FILES_CHANNELS.pickAndImport,
    (_event, options?: { pipelines?: IngestPipelines; roomId?: string; extensions?: string[] }) => bridge.pickAndImport(options),
  )
  handle(FILES_CHANNELS.pickPaths, () => bridge.pickImportPaths())
  handle(
    FILES_CHANNELS.importPathsOnce,
    (_event, paths: string[], options?: { pipelines?: IngestPipelines; roomId?: string }) =>
      bridge.importPathsOnce(paths, options),
  )
  handle(FILES_CHANNELS.cancelImport, (_event, batchId?: string) => bridge.cancelImport(batchId))
  handle(
    FILES_CHANNELS.importArtifacts,
    (_event, paths: string[], roomId: string) => {
      if (typeof roomId !== 'string' || !roomId) throw new Error('缺少目标 Room。')
      if (!Array.isArray(paths)) throw new Error('无效的导入请求。')
      return bridge.importArtifactFiles(
        paths.filter((path: unknown): path is string => typeof path === 'string'),
        roomId,
      )
    },
  )
  handle(
    FILES_CHANNELS.importAgentAttachments,
    (_event, paths: string[]) => bridge.importAgentAttachments(paths),
  )
  handle(FILES_CHANNELS.listHighRiskReviews, () => ({ items: highRiskImports.list() }))
  handle(
    FILES_CHANNELS.resolveHighRiskReview,
    (_event, id: unknown, accepted: unknown) => {
      if (typeof id !== 'string' || id.length < 1 || id.length > 100 || typeof accepted !== 'boolean') {
        throw new Error('无效的文件确认请求。')
      }
      return highRiskImports.resolve(id, accepted)
    },
  )
}

function registerIngestHandlers(bridge: IngestGatewayBridge): void {
  handle(
    INGEST_CHANNELS.listEvents,
    (_event, query: { limit?: number; offset?: number; sourceKind?: string; sourceId?: string }) =>
      bridge.listEvents(query),
  )
  // 过滤规则文档（记忆页「过滤规则」入口）：偏好段可读写，洞察段只读。
  handle(INGEST_CHANNELS.getFilterRules, () => bridge.getFilterRules())
  handle(
    INGEST_CHANNELS.updateFilterPreference,
    (_event, content: string) => bridge.updateFilterPreference(content),
  )
  // 误杀恢复（导入记录页「恢复」按钮）
  handle(INGEST_CHANNELS.reinstateEvent, (_event, eventId: string) => bridge.reinstateEvent(eventId))
  handle(INGEST_CHANNELS.deleteEvent, (_event, eventId: string) => bridge.deleteEvent(eventId))
  // 事件详情：归一化产物全文
  handle(INGEST_CHANNELS.getEventContent, (_event, eventId: string) => bridge.getEventContent(eventId))
  // 记忆引擎暂停闸（记忆页顶部「继续/暂停」按钮）
  handle(INGEST_CHANNELS.getPause, () => bridge.getPause())
  handle(INGEST_CHANNELS.setPause, (_event, paused: boolean) => bridge.setPause(paused))
}

function registerAsrHandlers(store: RecordingStore, coordinator: AsrCoordinator, segments: RecordingSegmentUploader): void {
  handle(ASR_CHANNELS.requestMicrophoneAccess, async () => {
    if (process.platform !== 'darwin') return true
    const status = systemPreferences.getMediaAccessStatus('microphone')
    if (status === 'granted') return true
    if (status === 'denied' || status === 'restricted') return false
    return systemPreferences.askForMediaAccess('microphone')
  })
  handle(ASR_CHANNELS.getMicrophoneAccessStatus, () => {
    if (process.platform !== 'darwin') return 'granted' as const
    const status = systemPreferences.getMediaAccessStatus('microphone')
    console.info(`[asr] microphone access status: ${status}`)
    return status
  })
  handle(ASR_CHANNELS.openMicrophoneSettings, () => {
    if (process.platform !== 'darwin') throw new Error('麦克风隐私设置仅适用于 macOS。')
    return shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    )
  })
  handle(ASR_CHANNELS.openSystemAudioSettings, () => {
    if (process.platform !== 'darwin') throw new Error('系统音频录制设置仅适用于 macOS。')
    return shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    )
  })
  handle(ASR_CHANNELS.beginRecording, (_event, mimeType) => store.begin(mimeType))
  handle(ASR_CHANNELS.appendRecording, (_event, id, chunk) => store.append(id, chunk))
  handle(ASR_CHANNELS.uploadRecordingSegment, (_event, id: string, index: number, chunk: unknown, durationMs: number, meta: { mimeType?: string; languageHints?: string[] }) => {
    // MediaRecorder 会给 'audio/webm;codecs=opus' 这类带编解码器后缀的类型，
    // SaaS 建单只收白名单裸类型。
    const normalized = typeof meta?.mimeType === 'string' ? meta.mimeType.split(';')[0]!.trim() : ''
    const mimeType = ['audio/aac','audio/flac','audio/mp4','audio/mpeg','audio/ogg','audio/wav','audio/webm','video/mp4'].includes(normalized) ? normalized : 'audio/webm'
    const languageHints = Array.isArray(meta?.languageHints) ? meta.languageHints.filter((hint): hint is string => typeof hint === 'string') : undefined
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(0)
    return segments.onSegment(String(id ?? ''), Number(index), bytes, Number(durationMs), { mimeType, languageHints })
  })
  handle(ASR_CHANNELS.finishRecording, (_event, id) => store.finish(id))
  handle(ASR_CHANNELS.cancelRecording, async (_event, id) => {
    await segments.abort(String(id ?? '')).catch(() => undefined)
    await store.cancel(id)
  })
  handle(ASR_CHANNELS.createJob, (_event, input) => rateLimitAware(() => coordinator.createJob(input)))
  handle(ASR_CHANNELS.getJob, (_event, id) => rateLimitAware(() => coordinator.getJob(id)))
  handle(ASR_CHANNELS.renameSpeaker, (_event, id: string, speakerId: string, name: string | null) => rateLimitAware(() => coordinator.renameSpeaker(id, speakerId, name)))
}

function registerPrivateAudioHandlers(service: PrivateAudioSyncService): void {
  handle(PRIVATE_AUDIO_CHANNELS.list, (_event, cursor?: number) => rateLimitAware(() => service.list(cursor ?? 0)))
  handle(PRIVATE_AUDIO_CHANNELS.download, (_event, assetId: string, outputPath: string) => rateLimitAware(() => service.downloadById(assetId, outputPath)))
  handle(PRIVATE_AUDIO_CHANNELS.read, (_event, assetId: string) => rateLimitAware(() => service.read(assetId)))
}

/**
 * 云端转写物化（materializeCached）延迟到记忆引导结束：
 * 首登新设备上，materialize 会把云端历史转写经 ingest 写入 MemoryCore L0，
 * 若先于 MemoryOnboardingGate 的 overview 判定完成，L0 非空会被误判为
 * 「用户已完成记忆设置」而跳过引导。引导结束（完成/跳过/直接放行）或超时
 * 后才放行；轮询同步（performSync）不受影响——只有启动时的一次性物化受控。
 */
let cloudMaterializeGateOpen = false
const cloudMaterializeWaiters: Array<() => void> = []
const CLOUD_MATERIALIZE_GATE_TIMEOUT_MS = 5 * 60_000

function openCloudMaterializeGate(): void {
  if (cloudMaterializeGateOpen) return
  cloudMaterializeGateOpen = true
  for (const release of cloudMaterializeWaiters.splice(0)) release()
}

/** 等待引导结束（或超时兜底）后才执行启动物化。 */
async function waitForCloudMaterializeGate(): Promise<void> {
  if (cloudMaterializeGateOpen) return
  // 兜底超时：引导页卡死/异常时不让云端同步永远悬空。
  const timeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      if (!cloudMaterializeGateOpen) {
        console.warn('[private-sync] cloud materialize gate timed out; proceeding')
        openCloudMaterializeGate()
      }
      resolve()
    }, CLOUD_MATERIALIZE_GATE_TIMEOUT_MS)
  })
  const gate = new Promise<void>((resolve) => cloudMaterializeWaiters.push(resolve))
  await Promise.race([gate, timeout])
}

function registerSearchHandlers(bridge: SearchGatewayBridge): void {
  handle(SEARCH_CHANNELS.invoke, (_event, request: SearchRequestDto) =>
    bridge.invoke(request))
  handle(SEARCH_CHANNELS.status, () => bridge.status())
  handle(
    SEARCH_CHANNELS.prioritize,
    (_event, itemType: SearchItemType, refId: string) =>
      bridge.prioritize(itemType, refId),
  )
  handle(
    SEARCH_CHANNELS.messageContext,
    (_event, messageId: string, before?: number, after?: number) =>
      bridge.messageContext(messageId, before, after),
  )
}


function registerMemoryHandlers(bridge: MemoryGatewayBridge): void {
  handle(MEMORY_CHANNELS.overview, () => bridge.overview())
  ipcMain.on(MEMORY_CHANNELS.onboardingFinished, () => openCloudMaterializeGate())
  handle(MEMORY_CHANNELS.startOnboarding, (_event, input: MemoryOnboardingInput) =>
    bridge.startOnboarding(input))
  handle(MEMORY_CHANNELS.listAtomic, (_event, options: MemoryAtomicListOptions) =>
    bridge.listAtomic(options))
  handle(MEMORY_CHANNELS.listRoomMemories, (_event, roomId: string) =>
    bridge.listRoomMemories(roomId))
  handle(MEMORY_CHANNELS.searchAtomic, (_event, query: string, limit?: number) =>
    bridge.searchAtomic(query, limit))
  handle(
    MEMORY_CHANNELS.updateAtomic,
    (_event, id: string, content: string, background?: string) =>
      bridge.updateAtomic(id, content, background),
  )
  handle(MEMORY_CHANNELS.deleteAtomic, (_event, ids: string[]) => bridge.deleteAtomic(ids))
  handle(MEMORY_CHANNELS.setAtomicRoom, (
    _event,
    id: string,
    roomId: string | null,
    snapshot?: { content: string; type: string; memoryUpdatedAt: string },
  ) =>
    bridge.setAtomicRoom(id, roomId, snapshot))
  handle(MEMORY_CHANNELS.listScenarios, (_event, pathPrefix?: string) =>
    bridge.listScenarios(pathPrefix))
  handle(MEMORY_CHANNELS.readScenario, (_event, path: string) => bridge.readScenario(path))
  handle(MEMORY_CHANNELS.readCore, () => bridge.readCore())
  handle(MEMORY_CHANNELS.writeCore, (_event, content: string) => bridge.writeCore(content))
  handle(
    MEMORY_CHANNELS.listConversations,
    (_event, options: MemoryConversationListOptions) => bridge.listConversations(options),
  )
  handle(
    MEMORY_CHANNELS.searchConversations,
    (_event, query: string, limit?: number, sessionId?: string) =>
      bridge.searchConversations(query, limit, sessionId),
  )
  handle(
    MEMORY_CHANNELS.deleteConversations,
    (_event, target: { sessionIds?: string[]; messageIds?: string[] }) =>
      bridge.deleteConversations(target),
  )
  handle(
    MEMORY_CHANNELS.importMarkdown,
    (_event, input: { title: string; markdown: string; filename?: string }) =>
      bridge.importMarkdown(input),
  )
  handle(MEMORY_CHANNELS.pickMarkdownFiles, () => bridge.pickMarkdownFiles())
  handle(
    MEMORY_CHANNELS.listDocuments,
    (_event, limit?: number, offset?: number) => bridge.listDocuments(limit, offset),
  )
  handle(MEMORY_CHANNELS.getDocument, (_event, id: string) => bridge.getDocument(id))
  handle(MEMORY_CHANNELS.deleteDocument, (_event, id: string) => bridge.deleteDocument(id))
  handle(MEMORY_CHANNELS.atomicProvenance, (_event, id: string) => bridge.atomicProvenance(id))
  handle(
    MEMORY_CHANNELS.captureDocumentRewrite,
    (_event, input: MemoryDocumentRewriteInput) => bridge.captureDocumentRewrite(input),
  )
}

function registerRealityHandlers(bridge: RealityGatewayBridge): void {
  handle(REALITY_CHANNELS.listEvents, (_event, filters) => bridge.listEvents(filters))
  handle(REALITY_CHANNELS.getEvent, (_event, id) => bridge.getEvent(id))
  handle(REALITY_CHANNELS.createEvent, (_event, input) => bridge.createEvent(input))
  handle(REALITY_CHANNELS.finishCapture, (_event, id, input) => bridge.finishCapture(id, input))
  handle(REALITY_CHANNELS.updateTranscript, (_event, id, input) => bridge.updateTranscript(id, input))
  handle(REALITY_CHANNELS.addMarker, (_event, id, input) => bridge.addMarker(id, input))
  handle(REALITY_CHANNELS.setImportant, (_event, id, important) => bridge.setImportant(id, important))
  handle(REALITY_CHANNELS.confirm, (_event, id) => bridge.confirm(id))
  handle(REALITY_CHANNELS.discard, (_event, id) => bridge.discard(id))
  handle(REALITY_CHANNELS.fail, (_event, id, error) => bridge.fail(id, error))
  handle(REALITY_CHANNELS.readAudio, (_event, id) => bridge.readAudio(id))
  handle(REALITY_CHANNELS.exportTranscript, async (event, input: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner || owner.isDestroyed() || event.sender.isDestroyed()) throw new Error(desktopText('error.transcript.invalidSource'))
    if (!input || typeof input !== 'object' || typeof (input as { content?: unknown }).content !== 'string') {
      throw new Error(desktopText('error.transcript.invalidRequest'))
    }
    const defaultTranscriptName = desktopText('dialog.exportTranscript.defaultName')
    const rawName = typeof (input as { fileName?: unknown }).fileName === 'string' ? (input as { fileName: string }).fileName : `${defaultTranscriptName}.txt`
    const fileName = rawName.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 180) || defaultTranscriptName
    const selection = await dialog.showSaveDialog(owner, {
      title: desktopText('dialog.exportTranscript.title'),
      defaultPath: fileName.toLowerCase().endsWith('.txt') ? fileName : `${fileName}.txt`,
      buttonLabel: desktopText('dialog.exportTranscript.button'),
      filters: [{ name: desktopText('dialog.exportTranscript.textFile'), extensions: ['txt'] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (selection.canceled || !selection.filePath) return { canceled: true }
    await writeFile(selection.filePath, (input as { content: string }).content, 'utf8')
    return { canceled: false, filePath: selection.filePath }
  })
  handle(REALITY_CHANNELS.subscribe, (event) => bridge.subscribe(event.sender))
  handle(REALITY_CHANNELS.unsubscribe, (event) => bridge.unsubscribe(event.sender.id))
}

async function syncAccountMonitoring(status: Promise<CloudAccountStatus>): Promise<CloudAccountStatus> {
  const account = await status
  syncSentryAccount(account)
  return account
}

/**
 * 探测系统 HTTP 代理并转成 gateway 子进程环境变量。Chromium 网络栈（渲染层
 * 与桌面主进程 net.fetch）自动遵循系统/PAC 代理；gateway 是纯 Node 进程，
 * 必须显式注入。只认 PROXY/HTTPS 条目（SOCKS 对 undici EnvHttpProxyAgent
 * 不可用，直接跳过避免半残配置）；DIRECT / 探测失败返回空对象，行为不变。
 */
async function detectSystemProxyEnvironment(): Promise<Record<string, string>> {
  try {
    const rules = await session.defaultSession.resolveProxy('https://r.nxcore.ai')
    const match = /(?:^|;\s*)(?:PROXY|HTTPS)\s+([^\s;]+)/i.exec(rules)
    if (!match?.[1]) return {}
    const endpoint = match[1].trim()
    const proxyUrl = /^https?:\/\//i.test(endpoint) ? endpoint : `http://${endpoint}`
    const noProxy = 'localhost,127.0.0.1,::1'
    return {
      HTTPS_PROXY: proxyUrl,
      HTTP_PROXY: proxyUrl,
      NO_PROXY: noProxy,
      https_proxy: proxyUrl,
      http_proxy: proxyUrl,
      no_proxy: noProxy,
    }
  } catch (error) {
    console.warn('System proxy detection failed; gateway will connect directly.', error)
    return {}
  }
}

function registerAccountHandlers(
  client: SaasClient,
  onAccountChanged?: (account: CloudAccountStatus, context?: { explicitLogout?: boolean }) => void,
  beforeLogout?: () => Promise<void>,
): void {
  handle(ACCOUNT_CHANNELS.status, (_event, refreshSubscription?: unknown) => rateLimitAware(async () => {
    const account = await syncAccountMonitoring(client.status(refreshSubscription === true))
    onAccountChanged?.(account)
    return account
  }))
  handle(ACCOUNT_CHANNELS.devices, () => rateLimitAware(() => client.listDevices()))
  handle(ACCOUNT_CHANNELS.changePassword, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('无效的密码。')
    const value = input as { currentPassword?: unknown; newPassword?: unknown }
    if (typeof value.currentPassword !== 'string' || typeof value.newPassword !== 'string') {
      throw new Error('请输入当前密码和新密码。')
    }
    return rateLimitAware(async () => {
      await client.changePassword(value.currentPassword as string, value.newPassword as string)
      const account = await syncAccountMonitoring(client.status())
      onAccountChanged?.(account)
      return account
    })
  })
  handle(ACCOUNT_CHANNELS.login, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('无效的登录信息。')
    const value = input as { identifier?: unknown; password?: unknown }
    if (typeof value.identifier !== 'string' || typeof value.password !== 'string') {
      throw new Error('请输入账号和密码。')
    }
    const identifier = value.identifier
    const password = value.password
    return rateLimitAware(async () => {
      const account = await syncAccountMonitoring(client.login(identifier, password))
      onAccountChanged?.(account)
      return account
    })
  })
  handle(ACCOUNT_CHANNELS.invitationCodeValidate, (_event, invitationCode: unknown) => {
    if (typeof invitationCode !== 'string') throw new Error('无效的邀请码。')
    return rateLimitAware(() => client.validateInvitationCode(invitationCode))
  })
  handle(ACCOUNT_CHANNELS.invitationCodeRedeem, (_event, invitationCode: unknown) => {
    if (typeof invitationCode !== 'string') throw new Error('无效的邀请码。')
    return rateLimitAware(() => client.redeemInvitationCode(invitationCode))
  })
  handle(ACCOUNT_CHANNELS.oidcLogin, (_event, input: unknown) => {
    const value=typeof input==='string'?{provider:input}:input&&typeof input==='object'?input as {provider?:unknown;invitationCode?:unknown}:{}
    const provider=value.provider
    if (provider !== 'apple' && provider !== 'google') throw new Error('不支持的登录方式。')
    if (value.invitationCode !== undefined && typeof value.invitationCode !== 'string') throw new Error('无效的邀请码。')
    const invitationCode=typeof value.invitationCode==='string'?value.invitationCode:undefined
    return rateLimitAware(async () => {
      const account = await syncAccountMonitoring(client.loginWithOidc(provider,invitationCode))
      onAccountChanged?.(account)
      return account
    })
  })
  handle(ACCOUNT_CHANNELS.oidcCancel, () => client.cancelOidcLogin())
  handle(ACCOUNT_CHANNELS.qrLoginCreate, () => rateLimitAware(async () => client.createQrLoginSession()))
  handle(ACCOUNT_CHANNELS.qrLoginStatus, (_event, sessionId?: unknown) => {
    if (sessionId !== undefined && typeof sessionId !== 'string') throw new Error('无效的扫码会话。')
    return rateLimitAware(() => client.getQrLoginStatus(sessionId))
  })
  handle(ACCOUNT_CHANNELS.qrLoginExchange, (_event, sessionId?: unknown) => {
    if (sessionId !== undefined && typeof sessionId !== 'string') throw new Error('无效的扫码会话。')
    return rateLimitAware(async () => {
      const account = await syncAccountMonitoring(client.exchangeQrLoginSession(sessionId))
      onAccountChanged?.(account)
      return account
    })
  })
  handle(ACCOUNT_CHANNELS.qrLoginCancel, (_event, sessionId?: unknown) => {
    if (sessionId !== undefined && typeof sessionId !== 'string') throw new Error('无效的扫码会话。')
    return rateLimitAware(() => client.cancelQrLoginSession(sessionId))
  })
  handle(ACCOUNT_CHANNELS.deviceAdmissionReplace, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('无效的设备准入请求。')
    const value = input as { admissionToken?: unknown; replaceDeviceId?: unknown }
    if (typeof value.admissionToken !== 'string' || typeof value.replaceDeviceId !== 'string') {
      throw new Error('无效的设备准入请求。')
    }
    const admissionToken = value.admissionToken
    const replaceDeviceId = value.replaceDeviceId
    return rateLimitAware(async () => {
      const account = await syncAccountMonitoring(client.replaceDeviceAdmission(admissionToken, replaceDeviceId))
      onAccountChanged?.(account)
      return account
    })
  })
  handle(ACCOUNT_CHANNELS.deviceAdmissionDismiss, () => {
    client.clearAdmissionChallenge()
    return { dismissed: true }
  })
  handle(ACCOUNT_CHANNELS.logout, () => rateLimitAware(async () => {
    await beforeLogout?.()
    const connection = gatewaySupervisor?.isRunning() ? gatewaySupervisor.getConnection() : null
    if (connection) {
      await fetch(`${connection.baseUrl}/v1/security/secrets/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${connection.token}` },
      }).catch(() => undefined)
    }
    const account = await syncAccountMonitoring(client.logout())
    onAccountChanged?.(account, { explicitLogout: true })
    return account
  }))
}

function registerNotificationHandlers(client: SaasClient): void {
  handle('notifications:preferences', () => rateLimitAware(() => client.notificationPreferences()))
  handle('notifications:update-preferences', (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid notification preferences')
    const value = input as Partial<NotificationPreferences>
    if ([value.enabled, value.iosEnabled, value.macosEnabled].some((item) => item !== undefined && typeof item !== 'boolean')) {
      throw new Error('Invalid notification preferences')
    }
    return rateLimitAware(() => client.updateNotificationPreferences(value))
  })
  handle('notifications:cloud-sessions', (_event, deviceId: unknown) => {
    if (typeof deviceId !== 'string' || !deviceId.trim()) throw new Error('Invalid notification device')
    return rateLimitAware(() => client.listCloudAgentSessions(deviceId))
  })
  handle('notifications:cloud-messages', (_event, deviceId: unknown, sessionId: unknown, before: unknown) => {
    if (typeof deviceId !== 'string' || !deviceId.trim() || typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new Error('Invalid notification session')
    }
    if (before !== undefined && typeof before !== 'string') throw new Error('Invalid notification cursor')
    return rateLimitAware(() => client.listCloudAgentSessionMessages(deviceId, sessionId, before))
  })
}

function registerPrivateTranscriptionHandlers(
  sync: PrivateTranscriptionSyncService,
  onCompleted?: (event: PrivateTranscriptionSyncCompletedEvent) => void,
): void {
  handle(ACCOUNT_CHANNELS.keyringStatus, () => rateLimitAware(() => sync.keyringStatus()))
  handle(ACCOUNT_CHANNELS.createPairingSession, () => rateLimitAware(() => sync.createPairingSession()))
  handle(ACCOUNT_CHANNELS.getPairingSession, (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('无效的配对会话。')
    return rateLimitAware(() => sync.getPairingSession(id))
  })
  handle(ACCOUNT_CHANNELS.approvePairingSession, (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('无效的配对会话。')
    return rateLimitAware(() => sync.approvePairingSession(id))
  })
  handle(TRANSCRIPTION_CHANNELS.syncPrivate, () => rateLimitAware(async () => {
    const result = await sync.sync()
    onCompleted?.({ completedAt: new Date().toISOString() })
    return result
  }))
  handle(TRANSCRIPTION_CHANNELS.listPrivate, () => sync.list())
  handle(TRANSCRIPTION_CHANNELS.listTags, () => rateLimitAware(() => sync.listTags()))
  handle(TRANSCRIPTION_CHANNELS.replaceSummaryTags, (_event, summaryRecordId, tags) =>
    rateLimitAware(() => sync.replaceSummaryTags(summaryRecordId, tags)))
  handle(TRANSCRIPTION_CHANNELS.renameTag, (_event, tagId, label) =>
    rateLimitAware(() => sync.renameTag(tagId, label)))
  handle(TRANSCRIPTION_CHANNELS.mergeTag, (_event, targetTagId, sourceTagId) =>
    rateLimitAware(() => sync.mergeTag(targetTagId, sourceTagId)))
}

let screenPermissionCardWindow: BrowserWindow | null = null

// 拖拽授权悬浮卡：系统设置打开时置顶悬浮在屏幕下半部，用户从卡上把应用
// 图标拖进「屏幕录制」列表；权限到手后自动收卡。
// 卡片必须不可聚焦且用 showInactive：show/focus 会激活谦恒资本应用，
// macOS 会连带把主窗口顶到系统设置之上，遮住设置页。
function showScreenPermissionCard(): void {
  if (screenPermissionCardWindow && !screenPermissionCardWindow.isDestroyed()) {
    screenPermissionCardWindow.showInactive()
    return
  }
  const cardWidth = 420
  const cardHeight = 150
  const workArea = screen.getPrimaryDisplay().workArea
  const card = new BrowserWindow({
    width: cardWidth,
    height: cardHeight,
    x: Math.round(workArea.x + (workArea.width - cardWidth) / 2),
    y: Math.round(workArea.y + workArea.height - cardHeight - 96),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    transparent: true,
    show: false,
    alwaysOnTop: true,
    focusable: false,
    title: APP_NAME,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  screenPermissionCardWindow = card
  card.setAlwaysOnTop(true, 'screen-saver')
  card.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const permissionWatcher = setInterval(() => {
    if (card.isDestroyed()) {
      clearInterval(permissionWatcher)
      return
    }
    if (getScreenCapturePermission() === 'granted') card.close()
  }, 2000)
  card.on('closed', () => {
    clearInterval(permissionWatcher)
    if (screenPermissionCardWindow === card) screenPermissionCardWindow = null
  })
  card.once('ready-to-show', () => card.showInactive())
  if (process.env.ELECTRON_RENDERER_URL) {
    void card.loadURL(`${process.env.ELECTRON_RENDERER_URL}/permission-card.html`)
  } else {
    void card.loadFile(join(__dirname, '../renderer/permission-card.html'))
  }
}

function registerScreenCaptureHandlers(): void {
  const isAuthorized = (event: { sender: Electron.WebContents }): boolean => {
    const window = BrowserWindow.getAllWindows().find((candidate) => candidate !== screenPermissionCardWindow)
    return Boolean(
      ((window && !window.isDestroyed() && !window.webContents.isDestroyed() && event.sender === window.webContents)
        || (screenPermissionCardWindow && !screenPermissionCardWindow.isDestroyed()
          && event.sender === screenPermissionCardWindow.webContents)),
    )
  }

  let cachedAppInfo: { appPath: string; appName: string; iconDataUrl: string; dragIcon: Electron.NativeImage } | null = null
  const getScreenCaptureAppInfo = async () => {
    if (cachedAppInfo) return cachedAppInfo
    const appPath = dirname(dirname(dirname(process.execPath)))
    const icon = await app.getFileIcon(appPath, { size: 'normal' }).catch(() => null)
    const dragIcon = icon && !icon.isEmpty() ? icon : nativeImage.createEmpty()
    const info = {
      appPath,
      appName: basename(appPath).replace(/\.app$/i, ''),
      iconDataUrl: dragIcon.isEmpty() ? '' : dragIcon.toDataURL(),
      dragIcon,
    }
    cachedAppInfo = info
    return info
  }

  ipcMain.on(SCREEN_CAPTURE_CHANNELS.startAppDrag, (event) => {
    if (!isAuthorized(event)) return
    void getScreenCaptureAppInfo().then((info) => {
      if (info.dragIcon.isEmpty()) return
      event.sender.startDrag({ file: info.appPath, icon: info.dragIcon })
    })
  })

  handle(SCREEN_CAPTURE_CHANNELS.captureCurrentWindow, async (event) => {
    if (!isAuthorized(event)) {
      return { ok: false, code: 'window-unavailable', message: desktopText('error.screenshot.invalidSource') }
    }
    return captureAndQueueCurrentWindow()
  })
  handle(SCREEN_CAPTURE_CHANNELS.start, async (event, intervalMs: unknown) => {
    if (!isAuthorized(event)) return screenshotScheduler.getStatus()
    const status = await screenshotScheduler.start(typeof intervalMs === 'number' ? intervalMs : NaN)
    await perceptionGatewayBridge?.updateCapture({ enabled: true, intervalMs: status.intervalMs }).catch(() => undefined)
    return status
  })
  handle(SCREEN_CAPTURE_CHANNELS.updateInterval, async (event, intervalMs: unknown) => {
    if (!isAuthorized(event)) return screenshotScheduler.getStatus()
    const status = screenshotScheduler.updateInterval(typeof intervalMs === 'number' ? intervalMs : NaN)
    await perceptionGatewayBridge?.updateCapture({ intervalMs: status.intervalMs }).catch(() => undefined)
    return status
  })
  handle(SCREEN_CAPTURE_CHANNELS.stop, async (event) => {
    if (!isAuthorized(event)) return screenshotScheduler.getStatus()
    const status = screenshotScheduler.stop()
    await perceptionGatewayBridge?.updateCapture({ enabled: false }).catch(() => undefined)
    return status
  })
  handle(SCREEN_CAPTURE_CHANNELS.status, (event) => {
    if (!isAuthorized(event)) return screenshotScheduler.getStatus()
    return screenshotScheduler.getStatus()
  })
  handle(SCREEN_CAPTURE_CHANNELS.appInfo, async (event) => {
    if (!isAuthorized(event)) return null
    const { appPath, appName, iconDataUrl } = await getScreenCaptureAppInfo()
    return { appPath, appName, iconDataUrl, devMode: !app.isPackaged }
  })
  handle(SCREEN_CAPTURE_CHANNELS.openPermissionSettings, (event) => {
    if (!isAuthorized(event)) return
    showScreenPermissionCard()
    const opened = shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture')
    // 系统设置启动会抢走层级，延迟两次把卡片顶回去（保持卡片第一、系统设置第二）。
    for (const delay of [600, 1600]) {
      setTimeout(() => {
        if (screenPermissionCardWindow && !screenPermissionCardWindow.isDestroyed()) {
          screenPermissionCardWindow.setAlwaysOnTop(true, 'screen-saver')
          screenPermissionCardWindow.moveTop()
        }
      }, delay)
    }
    return opened
  })
  handle(SCREEN_CAPTURE_CHANNELS.relaunchApp, (event) => {
    if (!isAuthorized(event)) return
    // dev 下 relaunch 会丢 electron-vite 注入的环境，重启出裸 Electron 窗口。
    if (!app.isPackaged) {
      app.quit()
      return
    }
    app.relaunch()
    app.quit()
  })
}

function registerScreenMemoryHandlers(): void {
  const gatewayJson = async (path: string, init?: { method?: string; body?: unknown }): Promise<unknown> => {
    const supervisor = gatewaySupervisor
    if (!supervisor) throw new Error('网关未就绪。')
    const connection = await supervisor.ensureConnection()
    const response = await fetch(`${connection.baseUrl}${path}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
    if (!response.ok) throw new Error(`screen-memory gateway ${String(response.status)}`)
    return response.json()
  }
  handle(SCREEN_MEMORY_CHANNELS.status, () => screenMemoryController.getStatus())
  handle(SCREEN_MEMORY_CHANNELS.settings, () => screenMemoryController.getSettings())
  handle(SCREEN_MEMORY_CHANNELS.updateSettings, (_event, patch: unknown) => {
    if (!patch || typeof patch !== 'object') return screenMemoryController.getSettings()
    const row = patch as Record<string, unknown>
    const next: Record<string, unknown> = {}
    if (typeof row.enabled === 'boolean') next.enabled = row.enabled
    if (typeof row.paused === 'boolean') next.paused = row.paused
    if (row.scopeMode === 'all' || row.scopeMode === 'allowlist') next.scopeMode = row.scopeMode
    if (Array.isArray(row.allowedApps)) next.allowedApps = row.allowedApps.filter((item): item is string => typeof item === 'string')
    if (Array.isArray(row.excludedApps)) next.excludedApps = row.excludedApps.filter((item): item is string => typeof item === 'string')
    return screenMemoryController.updateSettings(next)
  })
  handle(SCREEN_MEMORY_CHANNELS.search, (_event, query: { q: string; bundleId?: string; from?: string; to?: string; limit?: number }) => {
    const params = new URLSearchParams({ q: String(query.q ?? '') })
    if (query.bundleId) params.set('bundleId', query.bundleId)
    if (query.from) params.set('from', query.from)
    if (query.to) params.set('to', query.to)
    if (typeof query.limit === 'number') params.set('limit', String(query.limit))
    return gatewayJson(`/v1/screen-memory/search?${params.toString()}`)
  })
  handle(SCREEN_MEMORY_CHANNELS.intervals, (_event, query: { from?: string; to?: string; bundleId?: string; summaryStatus?: string; limit?: number; offset?: number }) => {
    const params = new URLSearchParams()
    if (query.from) params.set('from', query.from)
    if (query.to) params.set('to', query.to)
    if (query.bundleId) params.set('bundleId', query.bundleId)
    if (query.summaryStatus) params.set('summaryStatus', query.summaryStatus)
    if (typeof query.limit === 'number') params.set('limit', String(query.limit))
    if (typeof query.offset === 'number') params.set('offset', String(query.offset))
    return gatewayJson(`/v1/screen-memory/intervals?${params.toString()}`)
  })
  handle(SCREEN_MEMORY_CHANNELS.interval, (_event, id: string) => {
    if (typeof id !== 'string' || id.length < 8) throw new Error('无效的区间 id。')
    return gatewayJson(`/v1/screen-memory/intervals/${encodeURIComponent(id)}`)
  })
  handle(SCREEN_MEMORY_CHANNELS.stats, () => gatewayJson('/v1/screen-memory/stats'))
  handle(SCREEN_MEMORY_CHANNELS.correct, (_event, input: { id: string; title?: string; textLines?: string[] }) => {
    return gatewayJson(`/v1/screen-memory/intervals/${encodeURIComponent(input.id)}`, { method: 'PATCH', body: input })
  })
  handle(SCREEN_MEMORY_CHANNELS.frontmost, async () => {
    return visionOcrClient.frontmost()
  })
  handle(SCREEN_MEMORY_CHANNELS.registerMaterial, (_event, id: string) => {
    if (typeof id !== 'string' || id.length < 8) throw new Error('无效的区间 id。')
    return gatewayJson(`/v1/screen-memory/intervals/${encodeURIComponent(id)}/register-material`, { method: 'POST' })
  })
  handle(SCREEN_MEMORY_CHANNELS.backfillEstimate, (_event, input: { from: string; to: string }) => {
    return gatewayJson('/v1/screen-memory/backfill/estimate', { method: 'POST', body: input })
  })
  handle(SCREEN_MEMORY_CHANNELS.backfillRun, async (_event, input: { from: string; to: string; maxItems: number }) => {
    return runScreenMemoryBackfill(
      {
        ocr: visionOcrClient,
        persist: { saveInterval: (interval) => screenMemoryPersistence.saveInterval(interval) },
        gatewayJson,
        baseDirectory: getScreenMemoryDirectory(),
        onError: (message) => console.warn(`[screen-memory] ${message}`),
      },
      { from: input.from, to: input.to, maxItems: Math.min(500, Math.max(1, input.maxItems)) },
    )
  })
  handle(SCREEN_MEMORY_CHANNELS.storage, async () => {
    const imagesRoot = join(getScreenMemoryDirectory(), 'images')
    const totalBytes = await computeDirectorySize(imagesRoot)
    return { imagesBytes: totalBytes }
  })
}

async function computeDirectorySize(root: string): Promise<number> {
  let total = 0
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const entryPath = join(root, entry.name)
    if (entry.isDirectory()) total += await computeDirectorySize(entryPath)
    else if (entry.isFile()) total += (await statFile(entryPath)).size
  }
  return total
}

function registerWritingStyleHandlers(): void {
  handle(WRITING_STYLE_CHANNELS.profile, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.profile()
  })
  handle(WRITING_STYLE_CHANNELS.settings, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.settings()
  })
  handle(WRITING_STYLE_CHANNELS.updateSettings, (_event, input: unknown) => {
    if (!writingStyleGatewayBridge || !input || typeof input !== 'object') throw new Error('写作风格设置参数无效。')
    return writingStyleGatewayBridge.updateSettings(input as { completionEnabled?: boolean; generationEnabled?: boolean })
  })
  handle(WRITING_STYLE_CHANNELS.userContent, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.userContent()
  })
  handle(WRITING_STYLE_CHANNELS.replaceUserContent, (_event, content: unknown) => {
    if (!writingStyleGatewayBridge || typeof content !== 'string') throw new Error('写作风格正文参数无效。')
    return writingStyleGatewayBridge.replaceUserContent(content)
  })
  handle(WRITING_STYLE_CHANNELS.regenerateUserContent, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.regenerateUserContent()
  })
  handle(WRITING_STYLE_CHANNELS.recompute, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.recompute()
  })
  handle(WRITING_STYLE_CHANNELS.backfill, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.backfill()
  })
  handle(WRITING_STYLE_CHANNELS.corpus, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.corpus()
  })
  handle(WRITING_STYLE_CHANNELS.setExclusion, (_event, documentId: unknown, excluded: unknown) => {
    if (!writingStyleGatewayBridge || typeof documentId !== 'string' || typeof excluded !== 'boolean') {
      throw new Error('写作风格语料参数无效。')
    }
    return writingStyleGatewayBridge.setExclusion(documentId, excluded)
  })
  handle(WRITING_STYLE_CHANNELS.insights, () => {
    if (!writingStyleGatewayBridge) throw new Error('写作风格服务尚未就绪。')
    return writingStyleGatewayBridge.insights()
  })
  handle(WRITING_STYLE_CHANNELS.snoozeInsight, (_event, insightId: unknown) => {
    if (!writingStyleGatewayBridge || typeof insightId !== 'string') throw new Error('写作风格洞察参数无效。')
    return writingStyleGatewayBridge.snoozeInsight(insightId)
  })
  handle(WRITING_STYLE_CHANNELS.confirmInsight, (_event, insightId: unknown) => {
    if (!writingStyleGatewayBridge || typeof insightId !== 'string') throw new Error('写作风格洞察参数无效。')
    return writingStyleGatewayBridge.confirmInsight(insightId)
  })
  handle(WRITING_STYLE_CHANNELS.completionFeedback, (_event, input: unknown) => {
    if (!writingStyleGatewayBridge || !input || typeof input !== 'object') throw new Error('写作风格补全反馈参数无效。')
    const { accepted, rejected, samples } = input as { accepted?: unknown; rejected?: unknown; samples?: unknown }
    if (typeof accepted !== 'number' || typeof rejected !== 'number'
      || !Array.isArray(samples) && samples !== undefined) {
      throw new Error('写作风格补全反馈参数无效。')
    }
    return writingStyleGatewayBridge.reportCompletionFeedback({
      accepted,
      rejected,
      samples: Array.isArray(samples) ? samples.filter((sample): sample is string => typeof sample === 'string') : [],
    })
  })
}

function registerFaMaterialsHandlers(): void {
  const bridge = (): FaMaterialsGatewayBridge => {
    if (!faMaterialsGatewayBridge) throw new Error('资料整理服务尚未就绪。')
    return faMaterialsGatewayBridge
  }
  handleGroup(FA_MATERIALS_CHANNELS, {
    summary: (_event, roomId: unknown) => {
      if (!isFaMaterialsRoomId(roomId)) throw new Error('资料整理项目编号参数无效。')
      return bridge().summary(roomId)
    },
    run: (_event, roomId: unknown, trigger: unknown) => {
      if (!isFaMaterialsRoomId(roomId)) throw new Error('资料整理项目编号参数无效。')
      return bridge().run(roomId, trigger === 'agent' ? 'agent' : 'manual')
    },
    evidence: (_event, roomId: unknown, evidenceId: unknown) => {
      if (!isFaMaterialsRoomId(roomId) || !isFaMaterialsId(evidenceId)) throw new Error('资料整理出处编号参数无效。')
      return bridge().evidence(roomId, evidenceId)
    },
    markGap: (_event, roomId: unknown, key: unknown, note: unknown) => {
      if (!isFaMaterialsRoomId(roomId) || !isFaMaterialsId(key)) throw new Error('资料整理缺口编号参数无效。')
      return bridge().markGap(roomId, key, typeof note === 'string' ? note : '')
    },
    confirm: (_event, itemId: unknown, edits: unknown) => {
      if (!isFaMaterialsId(itemId)) throw new Error('待确认条目编号参数无效。')
      return bridge().confirm(itemId, edits && typeof edits === 'object' && !Array.isArray(edits) ? edits as Record<string, unknown> : {})
    },
  })
}

function registerFaWorkbenchHandlers(): void {
  const bridge = (): FaWorkbenchGatewayBridge => {
    if (!faWorkbenchGatewayBridge) throw new Error('FA 工作台服务尚未就绪。')
    return faWorkbenchGatewayBridge
  }
  const timezoneOf = (timezone: unknown): string | undefined =>
    typeof timezone === 'string' && timezone ? timezone : undefined
  handleGroup(FA_WORKBENCH_CHANNELS, {
    sidebar: (_event, timezone: unknown) => bridge().sidebar(timezoneOf(timezone)),
    today: (_event, timezone: unknown) => bridge().today(timezoneOf(timezone)),
    project: (_event, roomId: unknown, timezone: unknown) => {
      if (!isFaWorkbenchRoomId(roomId)) throw new Error('FA 工作台项目编号参数无效。')
      return bridge().project(roomId, timezoneOf(timezone))
    },
    timeline: (_event, roomId: unknown, timezone: unknown) => {
      if (!isFaWorkbenchRoomId(roomId)) throw new Error('FA 工作台项目编号参数无效。')
      return bridge().timeline(roomId, timezoneOf(timezone))
    },
    summary: (_event, roomId: unknown) => {
      if (!isFaWorkbenchRoomId(roomId)) throw new Error('FA 工作台项目编号参数无效。')
      return bridge().summary(roomId)
    },
    materials: (_event, roomId: unknown) => {
      if (!isFaWorkbenchRoomId(roomId)) throw new Error('FA 工作台项目编号参数无效。')
      return bridge().materials(roomId)
    },
    institution: (_event, roomId: unknown, timezone: unknown) => {
      if (!isFaWorkbenchRoomId(roomId)) throw new Error('FA 工作台机构编号参数无效。')
      return bridge().institution(roomId, timezoneOf(timezone))
    },
  })
}

/** 一次最多存几份文件。分发打水印一次通常只有几家。 */
const FA_SAVE_MAX = 50

/** 文件名里的路径分隔符和特殊字符换成短横线，太长的截短。不能用就返回 null。 */
function faSafeFileName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = [...value].filter((char) => char.charCodeAt(0) > 31).join('')
    .replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 180)
  return name && name !== '.' && name !== '..' ? name : null
}

function faSaveRequests(input: unknown): FaSaveRequest[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > FA_SAVE_MAX) throw new Error('FA 数据接口的保存参数无效。')
  return input.map((item) => {
    const request = item as { path?: unknown; body?: unknown; name?: unknown } | null
    const name = faSafeFileName(request?.name)
    if (!request || typeof request.path !== 'string' || !request.path.startsWith('/v1/fa/') || !name) {
      throw new Error('FA 数据接口的保存参数无效。')
    }
    return { path: request.path, body: request.body, name }
  })
}

/** 同一个文件夹里已经有同名的文件，就在名字后面加序号，不覆盖别人的文件。 */
function faUnusedName(folder: string, name: string): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  let candidate = name
  for (let n = 2; existsSync(join(folder, candidate)); n += 1) candidate = `${stem} ${String(n)}${extension}`
  return candidate
}

/** 把网关生成的文件存到用户电脑上：一份弹保存框；多份先选一个文件夹，都存进去，再在访达里定位。用户取消时 saved 是空的。 */
async function saveFaFiles(event: Electron.IpcMainInvokeEvent, input: unknown): Promise<FaSaveResult | FaDataFailure> {
  const requests = faSaveRequests(input)
  if (!faDataGatewayBridge) throw new Error('FA 数据服务尚未就绪。')
  const files: Array<{ name: string; bytes: Uint8Array }> = []
  for (const request of requests) {
    try {
      files.push({ name: request.name, bytes: await faDataGatewayBridge.file(request.path, { body: request.body }) })
    } catch (error) {
      if (error instanceof FaDataRequestError) return { __faDataError: { code: error.code, field: error.field, message: error.message } }
      throw error
    }
  }
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || owner.isDestroyed()) return { saved: [] }
  const downloads = app.getPath('downloads')
  if (files.length === 1) {
    const file = files[0]!
    const extension = file.name.toLowerCase().match(/\.(xlsx|pdf)$/u)?.[1]
    const selection = await dialog.showSaveDialog(owner, {
      title: desktopText('dialog.faSave.title'),
      defaultPath: join(downloads, file.name),
      buttonLabel: desktopText('dialog.faSave.button'),
      ...(extension ? { filters: [{ name: desktopText(extension === 'xlsx' ? 'dialog.faSave.xlsx' : 'dialog.faSave.pdf'), extensions: [extension] }] } : {}),
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    })
    if (selection.canceled || !selection.filePath) return { saved: [] }
    await writeFile(selection.filePath, file.bytes)
    return { saved: [{ name: file.name, path: selection.filePath }] }
  }
  const folder = await dialog.showOpenDialog(owner, {
    title: desktopText('dialog.faSave.folderTitle'),
    defaultPath: downloads,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (folder.canceled || !folder.filePaths[0]) return { saved: [] }
  const saved: FaSaveResult['saved'] = []
  for (const file of files) {
    const target = join(folder.filePaths[0], faUnusedName(folder.filePaths[0], file.name))
    await writeFile(target, file.bytes)
    saved.push({ name: file.name, path: target })
  }
  shell.showItemInFolder(saved[0]!.path)
  return { saved }
}

/** 数据迁移选过的那一份，导入时只认这一条路径。 */
let faImportPicked: string | null = null

/** 备份文件的大小上限：线上库整份导出在几 MB 到几十 MB，超过 500 MB 的不当备份处理。 */
const FA_IMPORT_MAX_BYTES = 500 * 1024 * 1024

async function importFaBackup(event: Electron.IpcMainInvokeEvent | null, path: unknown, mode: 'preview' | 'run'): Promise<unknown> {
  if (!faDataGatewayBridge) throw new Error('FA 数据服务尚未就绪。')
  if (mode === 'preview') {
    const owner = event ? BrowserWindow.fromWebContents(event.sender) : null
    const options: Electron.OpenDialogOptions = {
      title: desktopText('dialog.faImport.title'),
      properties: ['openFile'],
      filters: [{ name: desktopText('dialog.faImport.filter'), extensions: ['sql', 'backup', 'dump', 'txt'] }],
    }
    const picked = owner && !owner.isDestroyed() ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    if (picked.canceled || !picked.filePaths[0]) return null
    const file = picked.filePaths[0]
    const size = statSync(file).size
    if (size > FA_IMPORT_MAX_BYTES) throw new Error(desktopText('dialog.faImport.tooLarge'))
    faImportPicked = file
    const preview = await faDataGatewayBridge.importPreview(file) as { tables: unknown; problem?: string }
    return { ...preview, path: file, fileName: basename(file) }
  }
  if (typeof path !== 'string' || !faImportPicked || path !== faImportPicked) throw new Error('要先用“选择备份文件”选一份备份。')
  const result = await faDataGatewayBridge.importRun(path) as Record<string, unknown>
  return { path, counts: result, skipped: Array.isArray(result.skipped) ? result.skipped : [] }
}

/** FA 内容区的数据通道。网关拦下的读写带着代码和出错的列交回去，由界面在出事的地方显示。 */
function registerFaDataHandlers(): void {
  const call = async <T>(step: (bridge: FaDataGatewayBridge) => Promise<T>): Promise<T | FaDataFailure> => {
    try {
      if (!faDataGatewayBridge) throw new Error('FA 数据服务尚未就绪。')
      return await step(faDataGatewayBridge)
    } catch (error) {
      if (error instanceof FaDataRequestError) return { __faDataError: { code: error.code, field: error.field, message: error.message } }
      throw error
    }
  }
  const resource = (value: unknown): FaResourceName => {
    if (!isFaDataResource(value)) throw new Error('FA 数据接口的资源名参数无效。')
    return value
  }
  const recordId = (value: unknown): string => {
    if (!isFaDataRecordId(value)) throw new Error('FA 数据接口的记录编号参数无效。')
    return value
  }
  const fields = <K extends FaResourceName>(value: unknown): FaFields<K> => {
    if (!isFaDataFields(value)) throw new Error('FA 数据接口的字段参数无效。')
    return value as FaFields<K>
  }
  const query = (value: unknown): FaListQuery => {
    if (!isFaDataQuery(value)) throw new Error('FA 数据接口的查询参数无效。')
    return value ?? {}
  }
  handleGroup(FA_DATA_CHANNELS, {
    list: (_event, name: unknown, conditions: unknown) => call((bridge) => bridge.list(resource(name), query(conditions))),
    get: (_event, name: unknown, id: unknown) => call((bridge) => bridge.get(resource(name), recordId(id))),
    create: (_event, name: unknown, input: unknown, evidence: unknown) => call((bridge) => bridge.create(resource(name), fields(input), evidence)),
    update: (_event, name: unknown, id: unknown, input: unknown, evidence: unknown) =>
      call((bridge) => bridge.update(resource(name), recordId(id), fields(input), evidence)),
    remove: (_event, name: unknown, id: unknown) => call((bridge) => bridge.remove(resource(name), recordId(id))),
    save: (event, input: unknown) => saveFaFiles(event, input),
    confirm: (_event, id: unknown, reject: unknown) => call((bridge) => bridge.confirmInbox(recordId(id), reject === true)),
    confirmWithEdits: (_event, id: unknown, edits: unknown) => call((bridge) => bridge.confirmWithEdits(recordId(id), edits && typeof edits === 'object' && !Array.isArray(edits) ? edits as Record<string, unknown> : {})),
    registerRoom: (_event, input: unknown) => {
      const value = input as { id?: unknown; title?: unknown } | null
      if (!value || typeof value.id !== 'string' || !value.id || typeof value.title !== 'string' || !value.title) {
        throw new Error('FA 数据接口的登记参数无效。')
      }
      const id = String(value.id)
      const title = String(value.title)
      return call((bridge) => bridge.registerRoom({ id, title }))
    },
    moveOnBoard: (_event, id: unknown, input: unknown) => {
      const value = input as { column?: unknown; rank?: unknown; reason?: unknown } | null
      if (!value || !Number.isInteger(value.column) || !Number.isInteger(value.rank)) throw new Error('FA 看板拖拽的参数无效。')
      const reason = typeof value.reason === 'string' && value.reason ? value.reason.slice(0, 300) : undefined
      return call((bridge) => bridge.moveOnBoard(recordId(id), {
        column: value.column as number,
        rank: value.rank as number,
        ...(reason ? { reason } : {}),
      }))
    },
    importPreview: (event, path: unknown) => importFaBackup(event, path, 'preview'),
    importRun: (_event, path: unknown) => importFaBackup(null, path, 'run'),
    importLast: () => call((bridge) => bridge.importLast()),
  })
}

/** 归属有变化时推给所有窗口：内容区据此切「可用 / 要登录 / 别的账号」。 */
function publishFaOwnership(ownership: FaDataOwnership | null): void {
  if (!ownership) return
  const changed = JSON.stringify(ownership) !== JSON.stringify(lastFaOwnership)
  lastFaOwnership = ownership
  if (!changed) return
  for (const target of BrowserWindow.getAllWindows()) {
    if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
      target.webContents.send(FA_SYNC_CHANNELS.ownershipChanged, ownership)
    }
  }
}

/**
 * 把“现在登录的是谁”交给网关。数据只属于一个账号：登录后网关按这个判能不能用本机数据。
 * 并发时共用同一次请求，交完推送变化。没连上网关时抛错，由调用方决定要不要重试。
 */
function syncFaOwnership(userId: string | null): Promise<FaDataOwnership | null> {
  if (!faSyncGatewayBridge) return Promise.resolve(null)
  // 在途的那次交的不是同一个账号：等它结束再交一次，别把旧账号的结果当成新的。
  const current = ownershipSyncInFlight
  const previous = ownershipPushedId
  if (current && previous !== userId) return current.then(() => syncFaOwnership(userId))
  ownershipPushedId = userId
  ownershipSyncInFlight ??= faSyncGatewayBridge.setAccount(userId)
    .then((ownership) => {
      lastPushedAccountId = userId
      publishFaOwnership(ownership)
      return ownership
    })
    .catch(() => null)
    .finally(() => { ownershipSyncInFlight = null; ownershipPushedId = null })
  return ownershipSyncInFlight
}

/** 网关重启或刚起来：把当前账号再交一次（网关只在内存里记，重启就丢）。 */
async function resyncFaOwnership(): Promise<void> {
  const currentId = saasClient?.cloudSession()?.userId ?? null
  await syncFaOwnership(currentId)
}

/** FA 云端同步的后台循环：登录后推送登录态，之后每 5 分钟一轮。云端为准，冲突在动态里留痕。 */
function startFaSyncLoop(): void {
  const tick = async (): Promise<void> => {
    const bridge = faSyncGatewayBridge
    const session = saasClient?.cloudSession()
    if (!bridge || !session) return
    try {
      // 账号变了或者网关重启丢了记录：先把账号交给网关，再同步。
      if (lastPushedAccountId !== session.userId) await syncFaOwnership(session.userId)
      await bridge.setSession(cloudSessionWithLogos(session))
      await bridge.run()
    } catch (error) {
      // 网关重启时登录态会丢一次，下一轮补；网络错误同样下一轮重试。
      console.warn('FA cloud sync failed; it retries on the next tick.', error)
    }
  }
  void tick()
  faSyncScheduler ??= (() => {
    const timer = setInterval(() => void tick(), 5 * 60_000)
    timer.unref()
    return timer
  })()
}

function stopFaSyncLoop(): void {
  if (faSyncScheduler) clearInterval(faSyncScheduler)
  faSyncScheduler = null
  void faSyncGatewayBridge?.clearSession().catch(() => undefined)
  // 登出后本机数据锁住：网关不再有当前账号。
  void syncFaOwnership(null)
}

/** FA 云同步的通道：设置页看状态、立即同步。 */
function registerFaSyncHandlers(): void {
  handle(FA_SYNC_CHANNELS.status, async () => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    return faSyncGatewayBridge.status()
  })
  handle(FA_SYNC_CHANNELS.ownership, async () => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    return faSyncGatewayBridge.ownership()
  })
  // 进内容区以前：先把当前账号交给网关（登录后可能还没交），再读归属。
  handle(FA_SYNC_CHANNELS.ownershipAfterSync, async () => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    const currentId = saasClient?.cloudSession()?.userId ?? null
    if (lastPushedAccountId !== currentId || ownershipSyncInFlight) {
      await syncFaOwnership(currentId).catch(() => undefined)
    }
    return faSyncGatewayBridge.ownership()
  })
  handle(FA_SYNC_CHANNELS.run, async () => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    const session = saasClient?.cloudSession()
    if (!session) throw new Error('还没有登录云端账号。')
    await faSyncGatewayBridge.setSession(cloudSessionWithLogos(session))
    return faSyncGatewayBridge.run()
  })
  handle(FA_SYNC_CHANNELS.materializeDocument, async (_event, documentId: unknown, roomId: unknown) => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    if (typeof documentId !== 'string' || !documentId) throw new Error('缺少项目文件编号。')
    const session = saasClient?.cloudSession()
    if (!session) throw new Error('还没有登录云端账号，取不了原件。')
    await faSyncGatewayBridge.setSession(cloudSessionWithLogos(session))
    return faSyncGatewayBridge.materializeDocument(documentId, typeof roomId === 'string' && roomId ? roomId : undefined)
  })
  /* 项目头像按云端对象路径取：经网关取回并缓存到本地文件库。拿不到就画缩写，不报错。 */
  handle(FA_SYNC_CHANNELS.materializeLogo, async (_event, objectKey: unknown) => {
    if (!faSyncGatewayBridge || typeof objectKey !== 'string' || !objectKey) return null
    const session = saasClient?.cloudSession()
    if (!session) return null
    try {
      await faSyncGatewayBridge.setSession(cloudSessionWithLogos(session))
      return await faSyncGatewayBridge.materializeLogo(objectKey)
    } catch {
      return null
    }
  })
  handle(FA_SYNC_CHANNELS.replaceDealLogo, async (_event, dealId: unknown, localFileId: unknown) => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    if (typeof dealId !== 'string' || !dealId) throw new Error('缺少项目编号。')
    if (typeof localFileId !== 'string' || !localFileId) throw new Error('缺少图片文件编号。')
    const session = saasClient?.cloudSession()
    if (!session) throw new Error('还没有登录云端账号，改不了头像。')
    await faSyncGatewayBridge.setSession(cloudSessionWithLogos(session))
    return faSyncGatewayBridge.replaceDealLogo(dealId, localFileId)
  })
  handle(FA_SYNC_CHANNELS.importLogos, async () => {
    if (!faSyncGatewayBridge) throw new Error('FA 同步服务尚未就绪。')
    const session = saasClient?.cloudSession()
    if (!session) throw new Error('还没有登录云端账号。')
    await faSyncGatewayBridge.setSession(cloudSessionWithLogos(session))
    return faSyncGatewayBridge.importLogos()
  })
}

/** 交登录态时带上旧头像下载程序：网关补头像时按桶里的路径来这里取。 */
function cloudSessionWithLogos(session: { baseUrl: string; accessToken: string; userId: string }): {
  baseUrl: string
  accessToken: string
  userId: string
  logoBaseUrl?: string
  logoToken?: string
} {
  const logo = faLogoDownloader?.connection
  return logo ? { ...session, logoBaseUrl: logo.baseUrl, logoToken: logo.token } : session
}

/** FA 团队的通道：管理员在本机管理本团队成员。桌面端令牌直连 SaaS 的 /fa/team。 */
function registerFaTeamHandlers(): void {
  const client = () => {
    if (!saasClient) throw new Error('账号服务尚未就绪。')
    return saasClient
  }
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
  handle(FA_TEAM_CHANNELS.members, () => rateLimitAware(() => client().listTeamMembers()))
  handle(FA_TEAM_CHANNELS.invite, (_event, input: unknown) => {
    const value = input as Record<string, unknown> | null
    const email = text(value?.email)
    const password = text(value?.password)
    if (!email || !password) throw new Error('请填写邮箱和初始密码。')
    return rateLimitAware(() => client().inviteTeamMember({
      email, password,
      chineseName: text(value?.chineseName),
      englishName: text(value?.englishName),
      phone: text(value?.phone),
      title: text(value?.title),
      role: value?.role === 'admin' || value?.role === 'super_admin' ? value.role : 'user',
    }))
  })
  handle(FA_TEAM_CHANNELS.updateProfile, (_event, userId: unknown, patch: unknown) => {
    if (typeof userId !== 'string') throw new Error('缺少成员编号。')
    const value = (patch ?? {}) as Record<string, unknown>
    return rateLimitAware(() => client().updateTeamProfile(userId, {
      chineseName: typeof value.chineseName === 'string' ? value.chineseName : undefined,
      englishName: typeof value.englishName === 'string' ? value.englishName : undefined,
      phone: typeof value.phone === 'string' ? value.phone : undefined,
      title: typeof value.title === 'string' ? value.title : undefined,
      canViewContacts: typeof value.canViewContacts === 'boolean' ? value.canViewContacts : undefined,
    }))
  })
  handle(FA_TEAM_CHANNELS.changeRole, (_event, userId: unknown, role: unknown) => {
    if (typeof userId !== 'string') throw new Error('缺少成员编号。')
    if (role !== 'admin' && role !== 'user') throw new Error('只能设成管理员或普通成员。')
    return rateLimitAware(() => client().changeTeamRole(userId, role))
  })
  handle(FA_TEAM_CHANNELS.offboard, (_event, userId: unknown, input: unknown) => {
    if (typeof userId !== 'string') throw new Error('缺少成员编号。')
    const value = (input ?? {}) as Record<string, unknown>
    return rateLimitAware(() => client().offboardTeamMember(userId, {
      reason: typeof value.reason === 'string' ? value.reason : undefined,
      rehireEligibility: typeof value.rehireEligibility === 'string' ? value.rehireEligibility : undefined,
    }))
  })
  handle(FA_TEAM_CHANNELS.reactivate, (_event, userId: unknown) => {
    if (typeof userId !== 'string') throw new Error('缺少成员编号。')
    return rateLimitAware(() => client().reactivateTeamMember(userId))
  })
}

/** FA 会议的通道。网关没办成的事带着代码和说明交回去，不靠抛错过通道。 */
function registerFaMeetingHandlers(): void {
  const call = async <T>(step: (bridge: FaMeetingGatewayBridge) => Promise<T>): Promise<T | FaMeetingFailure> => {
    if (!faMeetingGatewayBridge) throw new Error('FA 会议服务尚未就绪。')
    try {
      return await step(faMeetingGatewayBridge)
    } catch (error) {
      if (error instanceof FaMeetingRequestError) return { __faMeetingError: { code: error.code, message: error.message } }
      throw error
    }
  }
  const id = (value: unknown): string => {
    if (!isFaMeetingId(value)) throw new Error('FA 会议接口的编号参数无效。')
    return value
  }
  handleGroup(FA_MEETING_CHANNELS, {
    brief: (_event, eventId: unknown) => call((bridge) => bridge.brief(id(eventId))),
    refreshBrief: (_event, eventId: unknown) => call((bridge) => bridge.refreshBrief(id(eventId))),
    refreshBriefReport: (_event, eventId: unknown) => call((bridge) => bridge.refreshBriefReport(id(eventId))),
    exportBrief: (_event, eventId: unknown, input: unknown) => {
      const value = input as { pdf?: unknown } | null
      if (value !== null && value !== undefined && (typeof value !== 'object' || Array.isArray(value))) throw new Error('FA 会议接口的导出参数无效。')
      if (value && value.pdf !== undefined && typeof value.pdf !== 'boolean') throw new Error('FA 会议接口的导出参数无效。')
      return call((bridge) => bridge.exportBrief(id(eventId), { pdf: value?.pdf === true }))
    },
    inboxItem: (_event, itemId: unknown) => call((bridge) => bridge.inboxItem(id(itemId))),
    confirm: (_event, itemId: unknown, input: unknown) => call((bridge) => bridge.confirmInbox(id(itemId), meetingConfirmBodyOf(input))),
    reject: (_event, itemId: unknown) => call((bridge) => bridge.rejectInbox(id(itemId))),
    importMeeting: (_event, input: unknown) => {
      const value = input as { text?: unknown; dealId?: unknown } | null
      if (!value || !isFaMeetingImportText(value.text)) throw new Error('FA 会议接口的导入内容无效。')
      const text = value.text
      const dealId = value.dealId
      if (dealId !== undefined && dealId !== null && !isFaMeetingId(dealId)) throw new Error('FA 会议接口的项目编号参数无效。')
      return call((bridge) => bridge.importMeeting({ text, dealId: dealId ?? null }))
    },
    projectMeetings: (_event, dealId: unknown) => call((bridge) => bridge.projectMeetings(id(dealId))),
    status: () => call((bridge) => bridge.status()),
  })
}

function registerPerceptionAndDiaryHandlers(): void {
  handle(PERCEPTION_CHANNELS.settings, () => {
    if (!perceptionGatewayBridge) throw new Error('现实感知服务尚未就绪。')
    return perceptionGatewayBridge.getSettings()
  })
  handle(PERCEPTION_CHANNELS.updateOnlineVlm, (_event, enabled: unknown, configVersion: unknown) => {
    if (!perceptionGatewayBridge || typeof enabled !== 'boolean' || typeof configVersion !== 'number') {
      throw new Error('感知设置参数无效。')
    }
    return perceptionGatewayBridge.updateOnlineVlm(enabled, configVersion)
  })
  handle(PERCEPTION_CHANNELS.nodes, (_event, query: unknown) => {
    if (!perceptionGatewayBridge) throw new Error('现实感知服务尚未就绪。')
    return perceptionGatewayBridge.listNodes(query && typeof query === 'object' ? query as never : {})
  })
  handle(PERCEPTION_CHANNELS.node, (_event, id: unknown) => {
    if (!perceptionGatewayBridge || typeof id !== 'string') throw new Error('感知节点参数无效。')
    return perceptionGatewayBridge.getNode(id)
  })
  handle(PERCEPTION_CHANNELS.retry, (_event, id: unknown) => {
    if (!perceptionGatewayBridge || typeof id !== 'string') throw new Error('感知节点参数无效。')
    return perceptionGatewayBridge.retryNode(id)
  })
  handle(PERCEPTION_CHANNELS.delete, (_event, id: unknown, deleteAssets: unknown) => {
    if (!perceptionGatewayBridge || typeof id !== 'string') throw new Error('感知节点参数无效。')
    return perceptionGatewayBridge.deleteNode(id, deleteAssets === true)
  })
  handle(DIARY_CHANNELS.settings, () => {
    if (!diaryGatewayBridge) throw new Error('日记服务尚未就绪。')
    return diaryGatewayBridge.settings()
  })
  handle(DIARY_CHANNELS.updateSettings, (_event, input: unknown) => {
    if (!diaryGatewayBridge || !input || typeof input !== 'object') throw new Error('日记设置参数无效。')
    return diaryGatewayBridge.updateSettings(input as Parameters<DiaryGatewayBridge['updateSettings']>[0])
  })
  handle(DIARY_CHANNELS.generate, async (_event, date: unknown) => {
    if (!diaryGatewayBridge || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('日记日期参数无效。')
    }
    logLocalDesktop('diary', 'info', { event: 'diary.generate.requested', date })
    try {
      const result = await diaryGatewayBridge.generate(date)
      logLocalDesktop('diary', 'info', { event: 'diary.generate.accepted', date, runId: result.runId })
      return result
    } catch (error) {
      logLocalDesktop('diary', 'error', {
        event: 'diary.generate.rejected',
        date,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  })
  handle(DIARY_CHANNELS.run, (_event, id: unknown) => {
    if (!diaryGatewayBridge || typeof id !== 'string' || id.length < 1 || id.length > 100) {
      throw new Error('日记运行参数无效。')
    }
    return diaryGatewayBridge.run(id)
  })
  handle(DIARY_CHANNELS.activeRun, () => {
    if (!diaryGatewayBridge) throw new Error('日记服务尚未就绪。')
    return diaryGatewayBridge.activeRun()
  })
  handle(DIARY_CHANNELS.days, (_event, start: unknown, end: unknown) => {
    if (!diaryGatewayBridge || typeof start !== 'string' || typeof end !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
      throw new Error('日记日期范围参数无效。')
    }
    return diaryGatewayBridge.days(start, end)
  })
  handle(DIARY_CHANNELS.day, (_event, date: unknown) => {
    if (!diaryGatewayBridge || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('日记日期参数无效。')
    }
    return diaryGatewayBridge.day(date)
  })
  handle(AGENT_SCHEDULER_CHANNELS.list, () => {
    if (!agentSchedulerGatewayBridge) throw new Error('Agent 定时任务服务尚未就绪。')
    return agentSchedulerGatewayBridge.list()
  })
  handle(AGENT_SCHEDULER_CHANNELS.create, (_event, input: unknown) => {
    if (!agentSchedulerGatewayBridge || !input || typeof input !== 'object') throw new Error('Agent 定时任务参数无效。')
    return agentSchedulerGatewayBridge.create(input as never)
  })
  handle(AGENT_SCHEDULER_CHANNELS.update, (_event, id: unknown, input: unknown) => {
    if (!agentSchedulerGatewayBridge || typeof id !== 'string' || !input || typeof input !== 'object') throw new Error('Agent 定时任务参数无效。')
    return agentSchedulerGatewayBridge.update(id, input as never)
  })
  handle(AGENT_SCHEDULER_CHANNELS.runNow, (_event, id: unknown) => {
    if (!agentSchedulerGatewayBridge || typeof id !== 'string') throw new Error('Agent 定时任务参数无效。')
    return agentSchedulerGatewayBridge.runNow(id)
  })
  handle(AGENT_SCHEDULER_CHANNELS.remove, (_event, id: unknown) => {
    if (!agentSchedulerGatewayBridge || typeof id !== 'string') throw new Error('Agent 定时任务参数无效。')
    return agentSchedulerGatewayBridge.remove(id)
  })
}

function registerAgentAccessHandlers(): void {
  const requireBridge = (): AgentAccessGatewayBridge => {
    if (!agentAccessGatewayBridge) throw new Error('Agent 连接服务尚未就绪。')
    return agentAccessGatewayBridge
  }
  const requireString = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}无效。`)
    return value
  }
  handle(AGENT_ACCESS_CHANNELS.listConnections, () => requireBridge().listConnections())
  handle(AGENT_ACCESS_CHANNELS.createConnection, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Agent 连接参数无效。')
    return requireBridge().createConnection(input as never)
  })
  handle(AGENT_ACCESS_CHANNELS.updateConnection, (_event, id: unknown, input: unknown) => {
    if (typeof id !== 'string' || !input || typeof input !== 'object') throw new Error('Agent 连接参数无效。')
    return requireBridge().updateConnection(id, input as never)
  })
  handle(AGENT_ACCESS_CHANNELS.revokeConnection, (_event, id: unknown) =>
    requireBridge().revokeConnection(requireString(id, '连接 ID')))
  handle(AGENT_ACCESS_CHANNELS.rotateToken, (_event, id: unknown) =>
    requireBridge().rotateToken(requireString(id, '连接 ID')))
  handle(AGENT_ACCESS_CHANNELS.submissions, (_event, id: unknown) =>
    requireBridge().submissions(requireString(id, '连接 ID')))
  handle(AGENT_ACCESS_CHANNELS.events, (_event, id: unknown) =>
    requireBridge().events(requireString(id, '连接 ID')))
  handle(AGENT_ACCESS_CHANNELS.selftest, (_event, id: unknown) =>
    requireBridge().selftest(requireString(id, '连接 ID')))
  handle(AGENT_ACCESS_CHANNELS.exampleQuery, (_event, id: unknown, query: unknown) => {
    if (typeof query !== 'string' && query !== undefined) throw new Error('查询参数无效。')
    return requireBridge().exampleQuery(requireString(id, '连接 ID'), query)
  })
  handle(AGENT_ACCESS_CHANNELS.install, async (_event, connectionId: unknown, target: unknown, token: unknown) => {
    const plan = await requireBridge().install(
      requireString(connectionId, '连接 ID'),
      requireString(target, '目标工具'),
      requireString(token, '连接 token'),
    )
    if (!agentAccessInstaller) throw new Error('安装服务尚未就绪。')
    const outcome = agentAccessInstaller.apply(plan.install)
    return { plan: plan.install, outcome }
  })
  handle(AGENT_ACCESS_CHANNELS.uninstall, (_event, target: unknown) => {
    if (!agentAccessInstaller) throw new Error('安装服务尚未就绪。')
    return agentAccessInstaller.uninstall(requireString(target, '目标工具'))
  })
  handle(AGENT_ACCESS_CHANNELS.settingsGet, () => {
    if (!agentAccessSettingsStore || !gatewaySupervisor) throw new Error('Agent 连接服务尚未就绪。')
    return {
      fixedPort: agentAccessSettingsStore.read().fixedPort,
      currentPort: agentAccessSettingsStore.currentGatewayPort(gatewaySupervisor),
    }
  })
  handle(AGENT_ACCESS_CHANNELS.settingsSetFixedPort, async (_event, port: unknown) => {
    if (!agentAccessSettingsStore) throw new Error('Agent 连接服务尚未就绪。')
    if (port === null) {
      agentAccessSettingsStore.write({ fixedPort: null })
      return { fixedPort: null as number | null, needsRestart: true }
    }
    if (typeof port !== 'number' || !isValidFixedPort(port)) {
      throw new Error('端口必须是 1024–65535 的整数。')
    }
    if (!(await AgentAccessSettingsStore.isPortFree(port))) {
      throw new Error(`端口 ${port} 已被占用，请换一个。`)
    }
    agentAccessSettingsStore.write({ fixedPort: port })
    return { fixedPort: port, needsRestart: true }
  })
  handle(AGENT_ACCESS_CHANNELS.restartGateway, async () => {
    if (!gatewaySupervisor) throw new Error('网关尚未就绪。')
    await gatewaySupervisor.shutdown()
    const connection = await gatewaySupervisor.start()
    return { baseUrl: connection.baseUrl }
  })
}

function isAppWindowNavigationAllowed(url: string): boolean {
  try {
    if (process.env.ELECTRON_RENDERER_URL) {
      return new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
    }
    return new URL(url).href === pathToFileURL(join(__dirname, '../renderer/index.html')).href
  } catch {
    return false
  }
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    title: APP_NAME,
    backgroundColor: '#f5f5f5',
    // macOS 走 hiddenInset + 系统红绿灯；Windows 隐藏整条系统标题栏，
    // 由渲染端 TopBar/引导页头部绘制谦恒资本风格的自绘窗口按钮。
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 16 } }
      : { titleBarStyle: 'hidden' as const }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  const sendMaximizedChanged = () => {
    if (!window.isDestroyed()) window.webContents.send('window:maximized-changed', window.isMaximized())
  }
  window.on('maximize', sendMaximizedChanged)
  window.on('unmaximize', sendMaximizedChanged)

  installCrossOriginIsolation(window.webContents.session, process.env.ELECTRON_RENDERER_URL)

  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`Failed to load preload script: ${preloadPath}`, error)
  })
  window.webContents.session.setPermissionCheckHandler((_webContents, permission, _origin, details) => {
    return permission === 'media' && details.mediaType === 'audio'
  })
  window.webContents.session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    if (permission !== 'media' || !('mediaTypes' in details)) {
      callback(false)
      return
    }
    callback(details.mediaTypes?.includes('audio') ?? false)
  })
  if (process.platform === 'darwin') {
    window.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
      const respond = (streams: Parameters<typeof callback>[0]) => {
        try {
          callback(streams)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          console.info(`macOS system audio capture request ended: ${message}`)
        }
      }
      if (
        request.frame !== window.webContents.mainFrame
        || !request.audioRequested
        || !request.videoRequested
      ) {
        respond({})
        return
      }
      try {
        void desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 0, height: 0 },
        }).then(
          (sources) => {
            const source = sources[0]
            if (!source || window.isDestroyed()) respond({})
            else respond({ video: source, audio: 'loopback' })
          },
          (error) => {
            const message = error instanceof Error ? error.message : String(error)
            console.info(`macOS system audio capture permission was not granted: ${message}`)
            respond({})
          },
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.info(`macOS system audio capture permission was not granted: ${message}`)
        respond({})
      }
    }, {
      // macOS 15+ 上自定义 desktopCapturer 授权拿到的 loopback 音轨会立即 ended
      // (CoreAudio tap 权限探测被系统拒绝，且不弹系统授权窗，见 electron#52738)。
      // 系统原生选择器会正确触发「录屏与系统音频」TCC 授权并返回可用音轨；
      // macOS 15 以下该选项被忽略，仍走上方 handler 回退逻辑。
      useSystemPicker: true,
    })
  }
  window.once('ready-to-show', () => window.show())
  window.webContents.on('did-finish-load', () => sendPendingAgentNotificationTarget())
  // 渲染进程崩溃（OOM/原生崩溃）默认留下永久白屏窗口；记日志并整页重载。
  window.webContents.on('render-process-gone', (_event, details) => {
    if (window.isDestroyed()) return
    console.error(`[window] 渲染进程异常退出（reason=${details.reason}），正在重载页面。`)
    window.webContents.reload()
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url)
    return { action: 'deny' }
  })

  // 同窗口导航只放行应用自身页面（dev 服务器 origin / 生产 index.html）。
  // 文档里的外链（Notion/飞书导入等）不得把主窗口带去远端页面——否则该页面
  // 会拿到 preload 暴露的网关桥；拦截后降级为系统浏览器打开。
  window.webContents.on('will-navigate', (event, url) => {
    if (isAppWindowNavigationAllowed(url)) return
    event.preventDefault()
    openExternalUrl(url)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return window
}

if (hasSingleInstanceLock) app.whenReady().then(async () => {
  nativeTheme.themeSource = 'light'
  if (process.defaultApp && process.argv[1] && process.platform !== 'darwin') {
    app.setAsDefaultProtocolClient('everroom', process.execPath, [app.getAppPath()])
  } else {
    app.setAsDefaultProtocolClient('everroom')
  }
  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'))
  }
  // 主密钥改内置（gateway 端默认值），清掉 Keychain 时代的遗留文件再拉起网关。
  await cleanupLegacyGatewaySecretKey(join(dataDirectory, 'security'))
  // 先清上次残留的受管子进程树（父进程被强杀后 gateway/memory-core/knowledge
  // 会残留并锁 SQLite/端口，导致新实例启动超时或被 probe 误复用，issue #179）。
  const staleProcesses = await cleanupStaleProcessRecords(join(dataDirectory, 'runtime'))
  if (staleProcesses.length > 0) {
    console.warn(`[startup] 已清理上次残留进程：${staleProcesses.join('、')}`)
  }
  // 退出兜底（win32）：崩溃/强杀路径 before-quit 不会执行，exit 钩子同步击杀
  // 仍存活的受管子进程；POSIX 正常退出已有进程组语义，不注册。
  installExitCleanupHook()
  // 窗口先显示,Gateway 等服务在后台初始化,状态由左下角 Gateway 指示器呈现。
  const documentAssets = new DocumentAssetStore(join(dataDirectory, 'document-assets'))
  await documentAssets.initialize().catch((error: unknown) => {
    console.error('Failed to initialize local document assets', error)
  })
  // 文档资产本地桥：飞书导出时 lark-cli 经此下载本地图并上传（token 只进网关 env）。
  documentAssetBridge = await startDocumentAssetBridge(documentAssets).catch((error: unknown) => {
    console.warn('Document asset bridge unavailable; exports degrade to placeholders.', error)
    return null
  })
  obsidianVaultService = new ObsidianVaultService(dataDirectory, (path) => shell.trashItem(path))
  await obsidianVaultService.initialize().catch((error) => {
    console.error('Failed to initialize Obsidian Vault service', error)
  })
  screenshotOutbox = new ScreenshotOutbox(
    join(dataDirectory, 'perception', 'screenshot-outbox.json'),
    () => gatewaySupervisor,
    join(dataDirectory, 'backups'),
  )
  await screenshotOutbox.initialize()
  protocol.handle(DOCUMENT_ASSET_SCHEME, (request) => documentAssets.response(request.url))
  protocol.handle(CLIPPER_ASSET_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const assetId = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (url.hostname !== 'local' || !/^[a-zA-Z0-9_-]{8,200}$/.test(assetId) || !clipperAssetBridge) {
        return new Response('Not found', { status: 404 })
      }
      const asset = await clipperAssetBridge.readClipAsset(assetId)
      return new Response(new Uint8Array(asset.buffer), {
        headers: { 'Content-Type': asset.mime, 'Cache-Control': 'private, max-age=31536000, immutable' },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  protocol.handle(OBSIDIAN_VAULT_ASSET_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const [vaultId, resourceId] = url.pathname.replace(/^\//, '').split('/').map(decodeURIComponent)
      if (url.hostname !== 'local' || !vaultId || !resourceId || !obsidianVaultService) {
        return new Response('Not found', { status: 404 })
      }
      const asset = await obsidianVaultService.asset(vaultId, resourceId)
      return new Response(new Uint8Array(asset.buffer), {
        headers: { 'Content-Type': asset.mime, 'Cache-Control': 'private, max-age=60' },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  protocol.handle('screen-memory-asset', async (request) => {
    // screen-memory-asset://local/<YYYY-MM>/<file>.jpg → 本地屏幕记忆压缩原图。
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'local') return new Response('Not found', { status: 404 })
      const relative = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (!/^\d{4}-\d{2}\/[A-Za-z0-9._-]+\.jpg$/.test(relative)) {
        return new Response('Bad request', { status: 400 })
      }
      const imagesRoot = join(getScreenMemoryDirectory(), 'images')
      const filePath = join(imagesRoot, relative)
      if (!filePath.startsWith(imagesRoot)) return new Response('Forbidden', { status: 403 })
      const data = await readFile(filePath)
      return new Response(new Uint8Array(data), {
        headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  protocol.handle('everroom-material', async (request) => {
    // everroom-material://<64位sha256> → 网关 /v1/materials/:hash（文件桥惰性取）。
    try {
      const url = new URL(request.url)
      const hash = `${url.hostname}${url.pathname}`.replace(/\/+$/, '').toLowerCase()
      if (!/^[a-f0-9]{64}$/.test(hash) || !officeFilesBridge) {
        return new Response('Not found', { status: 404 })
      }
      const content = await officeFilesBridge.readMaterial(hash)
      if (!content) return new Response('Not found', { status: 404 })
      return new Response(new Uint8Array(content.buffer), {
        headers: { 'Content-Type': content.mime, 'Cache-Control': 'private, max-age=86400' },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
  installIpcRouters()
  registerObsidianHandlers(obsidianVaultService)
  registerSystemClipboardHandler()
  registerGatewayHandlers()
  browserExtensionService = new BrowserExtensionService(dataDirectory)
  try {
    await browserExtensionService.start()
  } catch (error) {
    console.warn('Browser extension bridge unavailable; extension settings stay disabled.', error)
  }
  registerBrowserExtensionHandlers(browserExtensionService)
  registerOpenConnectorHandlers()
  // Agent 授权引导（飞书 lark-cli）：不依赖 gateway/OpenConnector，尽早可用。
  agentAuthController = new AgentAuthController(
    new LarkAuthRunner(resolveLarkCliExecutable()),
    {
      onEvent: (frame) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.send('agent-auth:event', frame)
          }
        }
      },
      // 授权链接一到即自动拉起浏览器（数据源卡片点击后直达授权页）。
      onVerificationUrl: (url) => openExternalUrl(url),
      // 非 token 授权状态加密落盘（本地静态密钥，不依赖 safeStorage/钥匙串）。
      persist: createAgentAuthPersistence(join(dataDirectory, 'agent-auth', 'challenge.bin')),
    },
    resolveNtnCliExecutable() ? new NtnAuthRunner(resolveNtnCliExecutable()!) : null,
    resolveTmeetCliExecutable()
      ? new TmeetAuthRunner(resolveTmeetCliExecutable()!, join(dataDirectory, 'tmeet'))
      : null,
  )
  registerAgentAuthHandlers()
  // 中转额度视图：窗口即将创建而 SaaS 客户端要到启动链后段才构造，设置页
  // 登录态一挂载即查询——这里提前注册，客户端未就绪时返回 null 静默降级
  // （此前启动期查询必报 No handler registered，console 错误还上 Sentry）。
  handle(ACCOUNT_CHANNELS.aiRelayStatus, () => {
    const client = saasClient
    if (!client) return Promise.resolve(null)
    return rateLimitAware(() => client.aiGatewayStatus())
  })
  handle(ACCOUNT_CHANNELS.aiRelayVerdict, () => ({ quotaExhausted: aiRelayKeeper?.isQuotaExhausted() ?? false }))
  // 屏幕记忆/截图通道同理：首页一挂载就查 status/settings，注册晚于窗口
  // 创建必报 No handler registered。依赖均为模块级或调用期懒解析，可提前注册。
  registerScreenCaptureHandlers()
  registerScreenMemoryHandlers()
  createWindow()
  // SaaS 客户端先于连接器栈构造：saas 连接层在 gateway 启动前就需要登录态换 oo 会话。
  const credentials = new CredentialStore(join(app.getPath('userData'), 'credentials.json'), join(app.getPath('userData'), 'backups'))
  await credentials.initialize()
  const recordingsDirectory=join(dataDirectory,'recordings')
  recordingStore = new RecordingStore(recordingsDirectory)
  saasClient=new SaasClient(credentials,app,recordingsDirectory,(url)=>shell.openExternal(url))
  void saasClient.initialize()
  recordingSegmentUploader = new RecordingSegmentUploader(saasClient, recordingsDirectory)
  recordingSegmentUploader.setPreviewListener((event) => {
    console.log('[segment-asr] preview push', event.recordingId, 'index', event.index, 'segments', event.result.segments.length, 'windows', BrowserWindow.getAllWindows().length)
    for (const target of BrowserWindow.getAllWindows()) {
      if (!target.isDestroyed() && !target.webContents.isDestroyed()) target.webContents.send(ASR_CHANNELS.segmentTranscribed, event)
    }
  })
  void recordingSegmentUploader.cleanupAtStartup()
  startDesktopUpdater(saasClient)
  // 连接器栈在所有页面可用（sources/connectors 页面模式分叉已删除）
  const connectorModeStore = connectorModeStoreRef ?? createConnectorModeStore(dataDirectory)
  connectorModeStoreRef = connectorModeStore
  const connectorModeState = await connectorModeStore.read()
  try {
    // SaaS 模式（默认）：不拉本地实例；local 模式拉起
    if (connectorModeState.mode === 'local') {
      openConnectorSupervisor = new OpenConnectorSupervisor(join(dataDirectory, 'open-connector'))
      const openConnector = await openConnectorSupervisor.start().catch((error) => {
        console.error('Managed OpenConnector failed to start; connector tools stay disabled.', error)
        return null
      })
      if (openConnector) {
        ooCliBridge = createOoCliBridge(openConnector)
        attachOpenConnectorBridge(ooCliBridge)
      }
    }
    if (connectorModeState.mode === 'saas') {
      // SaaS 连接层：已登录则先向 SaaS 换 oo 会话（bridge 与 gateway env 工厂都用它）；
      // 未登录/暂不可达时不阻断启动，由账号事件钩子补拉。
      await saasClient.initialize()
      const account = await saasClient.status().catch(() => null)
      connectorOoLoginSeen = Boolean(account?.authenticated)
      connectorOoUserId = account?.authenticated ? account.user?.id ?? null : null
      await applyConnectorOoSession(
        account?.authenticated && account.user?.id
          ? await fetchConnectorOoSession(account.user.id)
          : null,
      )
    }
    // 先拉起/探测 MemoryCore(独立可复用),再把连接信息注入 gateway 的记忆配置,
    // 让队友拉代码后无需手工部署即可使用记忆功能。
    memoryCoreSupervisor = new MemoryCoreSupervisor(dataDirectory)
    const memoryCore = await memoryCoreSupervisor.start().catch((error) => {
      console.error('Managed MemoryCore failed to start; memory stays disabled.', error)
      return null
    })
    // P2-5：Nango supervisor 启动分支删除（Seam1 后取数走 oo；P3 删 Nango 全家）。
    // Knowledge Service(Wiki)与 MemoryCore 同款托管;失败仅禁用 wiki 工具,不阻塞启动。
    knowledgeServiceSupervisor = new KnowledgeServiceSupervisor(dataDirectory)
    // 冷启动先带 .env 透传起 KS（gateway 未起，runtime config 读不到）；
    // gateway ready 后的 startup syncManagedChildProcesses 会按已存 primary
    // 三要素重启注入 LLM_*（同 MemoryCore 的窗口收窄策略）。
    const knowledge = await knowledgeServiceSupervisor.start().catch((error) => {
      console.error('Managed Knowledge service failed to start; wiki tools stay disabled.', error)
      return null
    })
    agentNotificationBridgeServer = new AgentNotificationBridgeServer(
      () => saasClient,
      (local) => {
        // 来源桌面端本机兜底通知：远程推送按设计排除来源设备，这里直接弹出
        // 内容相同的通知，点击后定位到对应 Agent 会话。
        if (!Notification.isSupported()) return
        const sourceDeviceId = saasClient?.deviceId
        if (!sourceDeviceId) return
        const notification = new Notification({ title: local.title, body: local.body })
        notification.on('click', () => openAgentNotificationTarget({
          kind: 'agent_session',
          notificationId: local.notificationId,
          sourceDeviceId,
          sessionId: local.sessionId,
          runId: local.runId,
          roomId: local.roomId,
        }))
        notification.on('failed', (_event, reason) => console.warn('Local agent notification failed to display', reason, local.notificationId))
        notification.show()
      },
    )
    const notificationBridge = await agentNotificationBridgeServer.start().catch((error) => {
      console.warn('Agent notification bridge unavailable; notification tool stays disabled.', error)
      agentNotificationBridgeServer = null
      return null
    })
    // 系统代理探测（PAC/手动代理均覆盖）：gateway 的 Node fetch 不读系统代理，
    // 外网端点（LLM 连通测试、ai-relay 上游、embedding/VLM）在代理环境下会
    // 整体 unreachable。注入 HTTPS_PROXY + NO_PROXY（loopback 桥接不走代理），
    // gateway 侧由 proxyFetch 的 EnvHttpProxyAgent 消费。DIRECT 环境零改动。
    const gatewayProxyEnvironment = await detectSystemProxyEnvironment()
    gatewayProxyEnv = gatewayProxyEnvironment
    // Agent 生成 Word：gateway capability 工具 → 桥 → 隐藏 GenOffice docs view
    // → file-imports 入库。失败只禁用工具，不阻塞启动。
    // 生成进度/完成事件推给所有渲染窗口（进度提示 + 完成自动打开预览）。
    officeBridgeServer = new OfficeBridgeServer(
      () => officeFilesBridge,
      broadcastOfficeAgentFileEvent,
      // Agent 编辑已打开的 slides 产物：registry 持有可编辑实例 → fork 活会话事务
      // （编辑实时重绘 + 静默保存回填版本链）。
      () => (fileId, req) => officePreviewRegistry.editSlidesArtifact(fileId, req),
      // 视觉复检：已打开 slides 产物的一页 → 1x PNG（渲染层离屏栅格化）。
      () => (fileId, slideIndex) => officePreviewRegistry.renderSlidesPagePng(fileId, slideIndex),
      // Agent 改写当前打开的 Word/Excel：字节 → 工作副本 → 版本链（含访达写回）→ 重开视图。
      () => (fileId, bytes, expectedContentHash) =>
        officePreviewRegistry.applyAgentFileBytes(fileId, bytes, expectedContentHash),
      // 活 Word/Excel/PDF 宿主执行器：read = describe（上下文+词汇表+指南）；
      // apply = 渲染层执行 docs/sheets AI 工具调用 + 静默保存（fileSaved → 版本链回填）。
      () => async (req: OfficeAgentToolsRequest): Promise<
        | { ok: true; data: Record<string, unknown> }
        | {
          ok: false
          reason: AgentArtifactFailureReason
          message?: string
          open?: unknown[]
        }
      > => {
        const hints = { roomId: req.roomId ?? null }
        if (req.mode === 'read') {
          const outcome = req.kind === 'docx'
            ? await officePreviewRegistry.describeDocArtifact(req.fileId, hints)
            : req.kind === 'pdf'
              ? await officePreviewRegistry.describePdfArtifact(req.fileId, hints)
              : await officePreviewRegistry.describeSpreadsheetArtifact(req.fileId, hints)
          return outcome.ok
            ? { ok: true, data: { describe: outcome.describe } as unknown as Record<string, unknown> }
            : outcome
        }
        const calls = (req.calls ?? []).map((call) => ({
          id: call.id,
          name: call.name,
          input: call.input ?? {},
        }))
        const outcome = req.kind === 'docx'
          ? await officePreviewRegistry.applyDocAgentTools(req.fileId, calls, hints)
          : req.kind === 'pdf'
            ? await officePreviewRegistry.applyPdfAgentTools(req.fileId, calls, hints)
            : await officePreviewRegistry.applySpreadsheetAgentTools(req.fileId, calls, hints)
        return outcome.ok
          ? {
            ok: true,
            data: {
              results: outcome.results,
              ...(outcome.error ? { error: outcome.error } : {}),
              ...(outcome.version ? { version: outcome.version } : {}),
            } as unknown as Record<string, unknown>,
          }
          : outcome
      },
      // Word → PDF 导出并入库（word_export_pdf）：优先 genoffice 进程内渲染
      // （无外部依赖），老运行时/渲染失败回退 LibreOffice；转换 catalog 里的
      // docx 后把 PDF 作为新文件导入文件库（不覆盖原 Word）。未注入则不暴露。
      () => async (req: OfficeExportPdfRequest): Promise<
        OfficeExportPdfResult | { ok: false; message: string }
      > => {
        const files = officeFilesBridge
        if (!files) return { ok: false, message: '文件网关不可用，暂时无法导出 PDF。' }
        try {
          const catalogEntry = await files.catalogEntry(req.fileId).catch(() => null)
          const legacyEntry = catalogEntry ? null : await files.get(req.fileId).catch(() => null)
          const originalName = catalogEntry?.originalName ?? legacyEntry?.originalName ?? ''
          if (!originalName) return { ok: false, message: `文件 ${req.fileId} 不在文件库中（可能已删除）。` }
          if (!/\.docx$/i.test(originalName)) {
            return { ok: false, message: `《${originalName}》不是 Word 文档，无法导出 PDF。` }
          }
          const storagePath = await files.storagePath(req.fileId)
          const exportDirectory = join(app.getPath('userData'), 'office-exports')
          const converted = await exportDocxToPdf({
            registry: officePreviewRegistry,
            fileId: req.fileId,
            storagePath,
            originalName,
            targetDir: exportDirectory,
            ...(req.roomId ? { hints: { roomId: req.roomId } } : {}),
          })
          if (!converted.ok) {
            return { ok: false, message: converted.message }
          }
          const rawName = (req.fileName ?? '').trim()
            || `${basename(originalName, extname(originalName))}.pdf`
          const safeName = (rawName.replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120) || 'document.pdf')
          const pdfName = /\.pdf$/i.test(safeName) ? safeName : `${safeName}.pdf`
          // 同一 Room 已有同名（agent 生成的）PDF：这次导出按「更新那份文件」走版本链，
          // 不再新增重复条目——用户要的是「改完还是那份文件」。
          const reuseEntryId = await findReusableAgentPdf(files, pdfName, req.roomId)
          try {
            const imported = await files.importAgentGeneratedFile({
              filePath: converted.pdfPath,
              originalName: pdfName,
              sourceKey: reuseEntryId
                ? `agent:word:pdf:update:${reuseEntryId}`
                : `agent:word:pdf:${req.fileId}:${Date.now()}`,
              ...(reuseEntryId ? { fileEntryId: reuseEntryId } : {}),
              ...(req.roomId ? { roomId: req.roomId } : {}),
            })
            // 导出完成即「打开」：按与对话文件卡同一条预览管线建实例，再补一条
            // 预览请求让工作台在归属 Room 的产物区里显示它。打开失败不改变导出
            // 成功的语义（文件已入库，文件卡仍是可靠入口）。
            const opened = await openFileInAppPreview(files, imported.fileEntryId, pdfName, {
              ...(req.roomId ? { roomId: req.roomId } : {}),
              // 从对话/文档面板发起：把主窗口提到前台，否则右侧开了也看不见。
              focusWindow: true,
            }).catch((error: unknown) => {
              console.warn('[office] 导出 PDF 后自动打开失败：', error instanceof Error ? error.message : String(error))
              return null
            })
            return {
              ok: true,
              fileId: imported.fileEntryId,
              originalName,
              ...(imported.contentHash ? { contentHash: imported.contentHash } : {}),
            }
          } finally {
            await rm(converted.pdfPath, { force: true }).catch(() => undefined)
          }
        } catch (error) {
          return {
            ok: false,
            message: `导出 PDF 失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
      // Agent 在界面打开文件（gateway file_open 工具 → /v1/office-open）：
      // 与资料库「打开」同一条 openFileInAppPreview 链路，并补 office:preview-request
      // 通知让工作台开标签接管实例（否则实例建好了也不可见）。
      () => async (req: OfficeOpenRequest): Promise<
        | { ok: true; openedWith: 'office' | 'external'; fileId: string; originalName: string; kind?: string }
        | { ok: false; code: 'not_found' | 'error'; message: string }
      > => {
        const bridge = officeFilesBridge
        if (!bridge) return { ok: false, code: 'error', message: '文件网关不可用，暂时无法打开文件。' }
        try {
          const entry = await bridge.catalogEntry(req.fileId).catch(() => null)
          const originalName = entry?.originalName?.trim() || ''
          if (!originalName) {
            return { ok: false, code: 'not_found', message: `文件 ${req.fileId} 不在文件库中（可能已删除）。` }
          }
          const opened = await openFileInAppPreview(bridge, req.fileId, originalName, {
            ...(req.editable ? { editable: true } : {}),
            ...(req.roomId ? { roomId: req.roomId } : {}),
            // Agent 打开是用户明确要看的动作：把交互窗口提到前台，页签才可见。
            focusWindow: true,
          })
          const previewRequest = previewRequestFromOpenResult(opened)
          if (previewRequest) notifyPreviewRequested(previewRequest)
          return {
            ok: true,
            openedWith: opened.openedWith,
            fileId: req.fileId,
            originalName,
            ...(opened.kind ? { kind: opened.kind } : {}),
          }
        } catch (error) {
          return {
            ok: false,
            code: 'error',
            message: `打开失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
    )
    const officeBridge = await officeBridgeServer.start().catch((error) => {
      console.warn('Office bridge unavailable; office generation tool stays disabled.', error)
      officeBridgeServer = null
      return null
    })
    agentAccessSettingsStore = new AgentAccessSettingsStore(dataDirectory)
    const visionOcrExecutable = resolveVisionOcrExecutable()
    gatewaySupervisor = new GatewaySupervisor(
      dataDirectory,
      () => ({
        // packaged app 无 .env，gateway 默认 agentRuntime=fake（假流式响应）；
        // 显式注入 pi——AI 四要素由 runtime config 兜底（降级启动到配置完成）。
        NXCORE_AGENT_RUNTIME: 'pi',
        ...gatewayProxyEnv,
        ...(notificationBridge
          ? {
            NXCORE_NOTIFICATION_BRIDGE_URL: notificationBridge.baseUrl,
            NXCORE_NOTIFICATION_BRIDGE_TOKEN: notificationBridge.token,
          }
          : {}),
        ...(officeBridge
          ? {
            NXCORE_OFFICE_BRIDGE_URL: officeBridge.baseUrl,
            NXCORE_OFFICE_BRIDGE_TOKEN: officeBridge.token,
          }
          : {}),
        ...(ooCliBridge ? ooCliBridge.environment() : {}),
        ...connectorOoGatewayEnv,
        // 飞书导出：lark-cli 路径注入 gateway（网关只执行写入命令，授权在桌面本地）。
        ...(agentAuthController ? agentAuthController.gatewayEnvironment() : {}),
        // 文档资产桥：网关把本地图改写为该 loopback URL，lark-cli markdown 导入自动下载。
        ...(documentAssetBridge
          ? { NXCORE_DOCUMENT_ASSET_BRIDGE_URL: documentAssetBridge.baseUrl }
          : {}),        ...(memoryCore
          ? {
            NXCORE_MEMORY_ENABLED: 'true',
            NXCORE_MEMORY_BASE_URL: memoryCore.baseUrl,
            NXCORE_MEMORY_API_KEY: memoryCore.apiKey,
          }
          : {}),
        ...(knowledge
          ? {
            NXCORE_KNOWLEDGE_ENABLED: 'true',
            NXCORE_KNOWLEDGE_BASE_URL: knowledge.baseUrl,
            NXCORE_KNOWLEDGE_SERVICE_ID: knowledge.serviceId,
            NXCORE_KNOWLEDGE_TEAM_ID: knowledge.teamId,
            // Room 级 wiki 模式（docs/room-wiki-plan.md）：wiki 由 gateway 按
            // Room 懒创建并随会话解析，桌面端不再注入全局 wiki_id。
            NXCORE_KNOWLEDGE_ROOM_WIKIS_ENABLED: 'true',
          }
          : {}),
        // 本机文字识别：把可执行文件的路径给网关。扫描件、图片、文档里的图在网关里读字。
        ...(visionOcrExecutable ? { NXCORE_VISION_OCR_PATH: visionOcrExecutable } : {}),
      }),
      {
        // 外部 Agent 访问（PRD 第 7 章）固定端口：连接页可设置；设置后安装到
        // 外部工具的 MCP 配置在网关重启后仍有效（随机端口会失效）。
        portProvider: () => agentAccessSettingsStore?.portProvider() ?? null,
        // gateway 连接变化（dev 热重载换端口/token）时，MemoryCore/KS 等子进程
        // 指向 /ai-relay 的稳定 token 随之失效——联动补一次 env 同步。
        onConnectionChanged: () => {
          void runtimeConfigBridge?.get()
            .then(snapshot => (snapshot ? syncManagedChildProcesses(snapshot) : undefined))
            .catch(() => undefined)
          // 网关重启后登录态只在内存里，丢了：重新把云端登录态推给它，不然同步和取原件都报未连接。
          void resyncFaOwnership()
          const session = saasClient?.cloudSession()
          if (session) {
            void faSyncGatewayBridge?.setSession(session)
              .then(() => faSyncGatewayBridge?.run())
              .catch(() => undefined)
          }
        },
      },
    )
    // agent-access 桥只包 supervisor（ensureConnection 惰性等待网关就绪），处理器
    // 提前到 start() 前注册：否则早期 IPC 会排队等 servicesReady（全量服务初始化），
    // 冷启动即开连接页时列表加载会超时失败（需点「应用」触发二次加载才成功）。
    agentAccessGatewayBridge = new AgentAccessGatewayBridge(gatewaySupervisor)
    agentAccessInstaller = new AgentAccessInstaller()
    registerAgentAccessHandlers()
    const gateway = await gatewaySupervisor.start()
    console.info(`NxCore Gateway ready at ${gateway.baseUrl} (pid=${gateway.pid})`)
    void screenshotOutbox.flush()
    perceptionGatewayBridge = new PerceptionGatewayBridge(gatewaySupervisor)
    const screenMemoryBridge = new ScreenMemoryGatewayBridge(() => gatewaySupervisor, (message) => console.warn(`[screen-memory] ${message}`))
    screenMemoryPersistence = screenMemoryBridge
    screenMemoryControllerSummaryDispatch = (allowed) => screenMemoryBridge.setSummaryDispatch(allowed)
    runtimeConfigBridge = new RuntimeConfigBridge(gatewaySupervisor)
    // 冷启动 MemoryCore/补全服务只带 .env 透传；gateway 就绪后按已存 runtime
    // config 补一次（把“每次冷启动回退 .env”的窗口收窄到 gateway ready 之前）。
    // 现在这两个 sync 都是 no-op 风格：配置没变不会重启任何实例。
    void runtimeConfigBridge.get()
      .then((snapshot) => syncManagedChildProcesses(snapshot))
      .catch((error) => console.warn('[managed-children] startup runtime-config sync skipped:', error))
    diaryGatewayBridge = new DiaryGatewayBridge(gatewaySupervisor)
    writingStyleGatewayBridge = new WritingStyleGatewayBridge(gatewaySupervisor)
    registerWritingStyleHandlers()
    agentSchedulerGatewayBridge = new AgentSchedulerGatewayBridge(gatewaySupervisor)
    faWorkbenchGatewayBridge = new FaWorkbenchGatewayBridge(gatewaySupervisor)
    registerFaWorkbenchHandlers()
    faMaterialsGatewayBridge = new FaMaterialsGatewayBridge(gatewaySupervisor)
    registerFaMaterialsHandlers()
    faDataGatewayBridge = new FaDataGatewayBridge(gatewaySupervisor)
    registerFaDataHandlers()
    faSyncGatewayBridge = new FaSyncGatewayBridge(gatewaySupervisor)
    faLogoDownloader = new FaLogoDownloader(join(dataDirectory, 'fa-logo-downloader.json'))
    registerFaSyncHandlers()
    await faLogoDownloader?.start().catch((error: unknown) => {
      // 没配旧桶的密钥就不起：补头像时会报出要补多少，不在这里拦启动。
      console.warn('旧头像下载程序没起来；补项目头像时只会报出要补多少。', error)
      faLogoDownloader = null
    })
    registerFaTeamHandlers()
    faMeetingGatewayBridge = new FaMeetingGatewayBridge(gatewaySupervisor)
    registerFaMeetingHandlers()
    registerPerceptionAndDiaryHandlers()
    const perceptionSettings = await perceptionGatewayBridge.getSettings().catch(() => null)
    if (perceptionSettings?.captureEnabled) {
      await screenshotScheduler.start(perceptionSettings.captureIntervalSeconds * 1_000)
      void screenMemoryController.ensureRunningState().catch(() => undefined)
    } else if (perceptionSettings) {
      // Keep the local scheduler's interval in sync even while capture is off.
      // Otherwise the settings page falls back to the five-minute default and
      // enabling capture later overwrites a saved custom interval.
      screenshotScheduler.updateInterval(perceptionSettings.captureIntervalSeconds * 1_000)
    }
    cursorCompletionSupervisor = new GatewaySupervisor(
      join(dataDirectory, 'cursor-completion-service'),
      // getter：惰性 respawn 时重新求值，拿到最新 runtime config 派生的 AI env。
      () => ({
        NXCORE_MEMORY_ENABLED: 'false',
        NXCORE_AGENT_RUNTIME: 'pi',
        ...gatewayProxyEnv,
        ...cursorCompletionAiEnv,
      }),
      {
        devScript: 'dev:cursor-completion',
        packagedEntry: 'cursor-completion-serve.js',
        logLabel: 'cursor-completion',
        devPortEnvironment: 'NXCORE_CURSOR_COMPLETION_DEV_PORT',
      },
    )
    registerContextRoomHandlers(new ContextRoomGatewayBridge(gatewaySupervisor))
    // slides 配图过目卡轮询（后台逐张生成期间渲染层拉最新会话快照）。
    const slidesGatewaySupervisor = gatewaySupervisor
    handle(SLIDES_CHANNELS.pageImagesStatus, (_event, documentId: string) => {
      if (!slidesGatewaySupervisor) throw new Error('gateway_not_ready')
      return new SlidesGatewayBridge(slidesGatewaySupervisor).pageImagesStatus(documentId)
    })
    realityGatewayBridge = new RealityGatewayBridge(gatewaySupervisor)
    registerRealityHandlers(realityGatewayBridge)
    connectorGatewayBridge = new ConnectorGatewayBridge(gatewaySupervisor, (url) => shell.openExternal(url))
    // saas 连接层：授权面走 SaaS 代发起 + oo 数据面探测（客户端不持 oo admin
    // token，gateway 无法代发起）；其余数据面通道仍走 gateway。local 模式不变。
    saasConnectorBridge = new SaasConnectorBridge(gatewaySupervisor, (url) => shell.openExternal(url), {
      startAuthorization: (service) => {
        const client = saasClient
        if (!client) return Promise.reject(new Error('SaaS 客户端尚未就绪。'))
        // 预热 oo 会话：启动期换会话失败（如 SaaS 短暂不可用）后没有重试时机，
        // 授权完成前必须把探测会话与 gateway env 补齐。
        if (connectorOoUserId && !connectorOoSessionCache) {
          void fetchConnectorOoSession(connectorOoUserId)
            .then((session) => applyConnectorOoSession(session))
            .catch(() => undefined)
        }
        return client.startConnectorAuthorization(service)
      },
      ooSession: () => {
        const session = connectorOoSessionCache?.session
        return session ? { baseUrl: session.baseUrl, token: session.token } : null
      },
      oauthConfigs: () => {
        const client = saasClient
        if (!client) return Promise.reject(new Error('SaaS 客户端尚未就绪。'))
        return client.connectorOAuthConfigs()
      },
    })
    const connectorIpcBridge = connectorModeState.mode === 'saas' ? saasConnectorBridge : connectorGatewayBridge
    registerConnectorHandlers(connectorIpcBridge)
    // Agent status reporting is attached after the authenticated SaaS client is created below.
    const memoryGatewayBridge = new MemoryGatewayBridge(gatewaySupervisor)
    registerMemoryHandlers(memoryGatewayBridge)
    registerSearchHandlers(new SearchGatewayBridge(gatewaySupervisor))
    documentGatewayBridge = new DocumentGatewayBridge(gatewaySupervisor)
    registerDocumentHandlers(documentGatewayBridge, documentAssets, obsidianVaultService)
    registerExternalDocumentHandlers(new ExternalDocumentsGatewayBridge(gatewaySupervisor))
    registerDocumentPdfExportHandler()
    registerKnowledgeHandlers(new KnowledgeGatewayBridge(gatewaySupervisor))
    registerMcpHandlers(new McpGatewayBridge(gatewaySupervisor))
    registerExternalCallHandlers(new ExternalCallsGatewayBridge(gatewaySupervisor))
    const highRiskImports = new HighRiskImportCoordinator(join(dataDirectory, 'high-risk-imports.json'), join(dataDirectory, 'backups'))
    await highRiskImports.initialize()
    const filesGatewayBridge = new FilesGatewayBridge(gatewaySupervisor, highRiskImports)
    filesGatewayBridgeRef = filesGatewayBridge
    migrationCoordinator = new MigrationCoordinator(new MigrationsGatewayBridge(gatewaySupervisor), filesGatewayBridge, () => BrowserWindow.getAllWindows()[0] ?? null, join(dataDirectory, 'migrations', 'sources.json'), join(dataDirectory, 'backups'))
    await migrationCoordinator.initialize()
    registerMigrationHandlers(migrationCoordinator)
    void migrationCoordinator.restoreCherrySync()
    clipperAssetBridge = filesGatewayBridge
    officeFilesBridge = filesGatewayBridge
    // 后台 Office 会话的文件解析入口（word_agent_* / sheets_agent_* / pdf_agent_*）：
    // catalog 直查（拿当前版本指纹），legacy 条目回退 get；解析失败返回 null。
    officePreviewRegistry.setAgentFileResolver(async (fileId) => {
      try {
        let originalName = ''
        let contentHash = ''
        try {
          const entry = await filesGatewayBridge.catalogEntry(fileId)
          if (entry) {
            originalName = entry.originalName
            contentHash = entry.contentHash
          }
        } catch {
          /* fall through to legacy get */
        }
        if (!originalName) {
          const legacy = await filesGatewayBridge.get(fileId)
          originalName = legacy.originalName
        }
        if (!originalName) return null
        const storagePath = await filesGatewayBridge.storagePath(fileId)
        if (!contentHash) contentHash = await hashFileBytes(storagePath)
        return { fileId, originalName, storagePath, contentHash, roomId: null }
      } catch (error) {
        console.warn('office: 后台 Office 会话解析文件失败', {
          fileId,
          error: error instanceof Error ? error.message : String(error),
        })
        return null
      }
    })
    // Room 产物 docx 人手编辑：保存 → 去抖重导入（fileEntryId 钉条目走版本链）→ 广播刷新。
    officePreviewRegistry.setEditSync({
      importAgentFile: (input) => {
        if (!officeFilesBridge) return Promise.reject(new Error('文件网关不可用。'))
        return officeFilesBridge.importAgentGeneratedFile(input)
      },
      broadcast: broadcastOfficeAgentFileEvent,
    })
    // slides「AI 修改」弹层 → 反查 Room → 渲染层注入对话框（hook 在运行时首用时懒装）。
    officePreviewRegistry.setAgentAskForward(broadcastAgentAskEvent)
    officePreviewRegistry.setAskQueueActionForward(broadcastAskQueueActionEvent)

    // 批注队列快照（渲染层→主进程→对应文件的编辑器视图）：文档内锚点据此渲染。
    // 空数组同样下发，用来清掉已发送/已移除的锚点。锚点字段按实例格式透传。
    ipcMain.on('office:ask-queue-sync', (_event, payload?: unknown) => {
      const value = (payload ?? {}) as { fileId?: unknown; items?: unknown }
      if (typeof value.fileId !== 'string' || !value.fileId || !Array.isArray(value.items)) return
      const items = value.items
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .slice(0, 20)
        .map((item) => {
          const anchor = normalizeAskQueueAnchor(item.anchor)
          return {
            id: String(item.id ?? '').slice(0, 80),
            instruction: String(item.instruction ?? '').slice(0, 2000),
            ...(typeof item.excerpt === 'string' && item.excerpt
              ? { excerpt: item.excerpt.slice(0, 400) }
              : {}),
            ...(anchor ? { anchor } : {}),
          }
        })
        .filter((item) => item.id && item.instruction)
      officePreviewRegistry.pushAskQueue(value.fileId, items)
    })
    browserExtensionService?.setCaptureHandlers({
      create: (capture) => filesGatewayBridge.createClipCapture(capture),
      uploadAsset: (captureId, assetId, data) => filesGatewayBridge.uploadClipAsset(captureId, assetId, data),
      finalize: (captureId, failures) => filesGatewayBridge.finalizeClipCapture(captureId, failures),
      retry: (captureId) => filesGatewayBridge.retryClipCapture(captureId),
    })
    registerFilesHandlers(filesGatewayBridge, highRiskImports)
    const thesisFormatBridge = new ThesisFormatGatewayBridge(gatewaySupervisor)
    thesisFormatBridgeRef = thesisFormatBridge
    registerThesisFormatHandlers(thesisFormatBridge, officePreviewRegistry, filesGatewayBridge)
    // AI 页签（docs 视图内）论文排版桥：复用同一网关实现，pick 走磁盘选择直传。
    officePreviewRegistry.setThesisPanelBridge({
      listCards: (roomId) => thesisFormatBridge.listCards(roomId),
      pickAndSet: (roomId, options) => pickThesisTemplateFromDisk(roomId, options),
      removeCard: (roomId, cardId) => thesisFormatBridge.removeCard(roomId, cardId),
      // 彻底删除：先删模版文件（连带 Room 成员引用），再删格式卡
      deleteTemplate: (roomId, cardId, options) =>
        thesisFormatBridge.deleteTemplate(
          roomId,
          cardId,
          (fileEntryId) => filesGatewayBridge.delete(fileEntryId),
          options?.keepCard === true,
        ),
      reformat: (roomId, fileEntryId, cardId, options) =>
        thesisFormatBridge.reformat(roomId, fileEntryId, cardId, options),
      // 任务化排版：面板提交作业后每秒轮询一次状态（网关 30 分钟保留，重启丢、报错清晰）
      startReformatJob: (roomId, fileEntryId, cardId, options) =>
        thesisFormatBridge.startReformatJob(roomId, fileEntryId, cardId, options),
      reformatJobStatus: (jobId) => thesisFormatBridge.reformatJobStatus(jobId),
      // 真预览：直接用 files.openOriginal 的主进程实现打开模板原文件
      previewTemplate: async (roomId, cardId) => {
        const cards = await thesisFormatBridge.listCards(roomId)
        const card = cards.find((entry) => entry.id === cardId)
        if (!card) return { opened: false, reason: 'card_not_found' }

        // 打开真预览：与应用内「打开 Office 文件」同一条路径（失败会抛错，不再静默）
        const open = async (fileId: string, originalName: string) => {
          const result = await openFileInAppPreview(filesGatewayBridge, fileId, originalName, {
            ...(roomId ? { roomId } : {}),
            // 预览标签开在主窗口：从 docs 面板点预览时要把主窗口提到前台，
            // 否则用户看着 docs 窗口会觉得「点了没反应」。
            focusWindow: true,
          })
          // 光把窗口提到前台不够：实例的 WebContentsView 默认是隐藏的，可见性由
          // 渲染端驱动（开标签 → 上报矩形 → setActiveInstance）。docs 面板发起的
          // 打开不经过渲染端的 openOriginal，所以必须在这里补一条通知，否则
          // 用户看到的就是「点了 👁 完全没反应」。
          const request = previewRequestFromOpenResult(result)
          if (request) notifyPreviewRequested(request)
          return { opened: true as const }
        }

        if (card.sourceFileEntryId) {
          const meta = (await filesGatewayBridge.get(card.sourceFileEntryId).catch(() => null)) as
            | { originalName?: string } | null
          return open(card.sourceFileEntryId, meta?.originalName ?? card.sourceName ?? '模版.docx')
        }
        // 老卡片（创建于「上传自动入库」之前）没有文件条目：
        //  ① 资料区里有唯一同名文件 → 直接用那份打开
        //  ② 本次运行还留着上传字节 → 落盘导入（内容去重）后打开
        const sameName = await findLibraryFileByName(card.sourceName)
        if (sameName) return open(sameName, card.sourceName ?? '模版.docx')

        const cached = uploadedTemplateBytes.get(cardId)
        if (!cached) return { opened: false, reason: 'no_file' }
        const tempDir = join(app.getPath('temp'), 'everroom-thesis-preview')
        await mkdir(tempDir, { recursive: true })
        const safeName = cached.name.replace(/[\\/:*?"<>|]/g, '_') || '模版.docx'
        const tempPath = join(tempDir, `${cardId}-${safeName}`)
        await writeFile(tempPath, cached.bytes)
        const imported = await filesGatewayBridge.importPathsOnce([tempPath], { roomId })
        const fileId = imported.map((entry) => entry.fileId).find((id): id is string => Boolean(id))
        if (!fileId) return { opened: false, reason: 'no_file' }
        return open(fileId, cached.name)
      },
    })
    registerIngestHandlers(new IngestGatewayBridge(gatewaySupervisor))
    macosPushNotifications = new MacosPushNotificationService(() => saasClient, openAgentNotificationTarget)
    macosPushNotifications.install()
    registerNotificationHandlers(saasClient)
    agentStatusReporter = new AgentStatusReporter(saasClient)
    agentGatewayBridge = new AgentGatewayBridge(gatewaySupervisor, agentStatusReporter, {
      // 当前浏览的 Office 文件页签：registry 的焦点实例 → run context.activeFile，
      // 打开的全部页签 → context.openFiles（Agent 感知“这份文档”指谁）。
      openFiles: () => officePreviewRegistry.openOfficeFiles(),
    })
    agentStatusReporter.setSessionsProvider(async () => (await agentGatewayBridge!.listAllSessionSnapshots()).map((snapshot) => ({
      ...snapshot.session,
      activeRun: snapshot.activeRun,
      lastEventSeq: snapshot.lastEventSeq,
      messages: snapshot.messages.slice(-120),
    })))
    remoteAgentCommandClient = new RemoteAgentCommandClient(saasClient, agentGatewayBridge)
    registerAgentHandlers(agentGatewayBridge, migrationCoordinator)
    // 独立 event channel：与主 Agent UI 的 'agent:event' 隔离，避免两个桥的
    // websocket 帧在渲染进程串台。
    cursorCompletionAgentBridge = new AgentGatewayBridge(cursorCompletionSupervisor, undefined, {
      eventChannel: 'cursor-completion-agent:event',
    })
    registerCursorCompletionAgentHandlers(cursorCompletionAgentBridge)
    agentStatusReporter.start()
    sessionLeaseKeeper = new SessionLeaseKeeper(saasClient, () => {
      // 设备额度被占满：拉取含准入挑战的账号状态并推给所有窗口，renderer
      // 据此进入设备准入 UI（renderer 侧 AccountContext 监听该事件）。
      const client = saasClient
      if (!client) return
      void client.status(true).then((status) => {
        for (const target of BrowserWindow.getAllWindows()) {
          if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
            target.webContents.send('account:admission-required', status)
          }
        }
      }).catch(() => undefined)
    })
    // Sentry 门控只在账号 IPC 时同步：启动时订阅拉取失败会让整个会话静默。
    // 未开闸时低频重试，网络恢复后自动补开（status() 内部有订阅缓存与退避）。
    const sentryAccountResyncTimer = setInterval(() => {
      const client = saasClient
      if (!client || isSentryRemoteDebugEnabled()) return
      void syncAccountMonitoring(client.status()).catch(() => undefined)
    }, 5 * 60_000)
    sentryAccountResyncTimer.unref()
    aiRelayKeeper = new AiRelayKeeper(saasClient, gatewaySupervisor, (event: AiRelayKeeperEvent) => {
      if (event.type === 'session-activated' || event.type === 'models-changed') {
        // relay 会话就绪后 gateway 才把槽位重写为 /ai-relay——补一次子进程
        // env 同步，闭合「boot 时会话未就绪 → MemoryCore/KS 缺 embedding/LLM」
        // 的冷启动窗口（token 轮换不再触发，见 withStableRelayKey）。
        // models-changed：续签时 SaaS 侧套餐场景模型变更，gateway 槽位已热
        // 更新，托管子进程的 env 需要重派生（含 embedding 维度）。
        void runtimeConfigBridge?.get()
          .then(snapshot => (snapshot ? syncManagedChildProcesses(snapshot) : undefined))
          .catch(() => undefined)
      }
      for (const target of BrowserWindow.getAllWindows()) {
        if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
          target.webContents.send(`ai-relay:${event.type}`, event)
        }
      }
    })
    const keyring = new AccountKeyringService(join(dataDirectory, 'account-keyring.json'), join(dataDirectory, 'backups'))
    privateAudioSync = new PrivateAudioSyncService(saasClient, keyring, recordingsDirectory, join(dataDirectory, 'private-audio-sync.json'), join(dataDirectory, 'backups'))
    void privateAudioSync.drainPending().catch(() => undefined)
    privateTranscriptionSync = new PrivateTranscriptionSyncService(
      join(dataDirectory, 'private-transcription-sync.json'),
      saasClient,
      keyring,
      realityGatewayBridge,
      join(dataDirectory, 'backups'),
    )
    await privateTranscriptionSync.initialize()
    // 云端历史转写的物化统一延迟到记忆引导结束（scheduler 登录即跑的首轮
    // sync 与启动一次性 materializeCached 都经 materialize——闸门下沉到
    // service 内，两条路都拦住），避免 L0 先被填充导致引导判定误跳过。
    privateTranscriptionSync.setMaterializeGate(waitForCloudMaterializeGate)
    const publishSyncCompleted = () => {
      const event: PrivateTranscriptionSyncCompletedEvent = { completedAt: new Date().toISOString() }
      for (const target of BrowserWindow.getAllWindows()) {
        if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
          target.webContents.send('transcription:sync-completed', event)
        }
      }
    }
    privateSyncScheduler = new PrivateSyncScheduler(privateTranscriptionSync, 15_000, publishSyncCompleted)
    const initialAccount = await saasClient.status().catch(() => null)
    privateSyncScheduler.setAuthenticated(Boolean(initialAccount?.authenticated))
    if (initialAccount?.authenticated) remoteAgentCommandClient.start()
    if (initialAccount?.authenticated) aiRelayKeeper?.start()
    if (initialAccount?.authenticated) void macosPushNotifications.registerAuthenticatedDevice()
    privateAudioSync.setEventResolver((recordingId) => privateTranscriptionSync!.eventIdForSegment(recordingId))
    // 物化闸门已下沉到 service.materialize（见 setMaterializeGate 注释），
    // 这里只管启动一次性物化本身。
    void privateTranscriptionSync?.materializeCached().catch((error) => {
      console.warn('Unable to import cached private transcriptions into Reality.', error)
    })
    transcriptionProcessingCoordinator = new TranscriptionProcessingCoordinator(
      join(dataDirectory, 'transcription-processing-state.json'),
      saasClient,
      keyring,
      agentGatewayBridge,
      privateTranscriptionSync,
      join(dataDirectory, 'backups'),
    )
    await transcriptionProcessingCoordinator.initialize()
    transcriptionProcessingCoordinator.start()
    if (process.platform !== 'darwin') {
      const startupProtocolUrl = process.argv.find((argument) => argument.startsWith(OIDC_CALLBACK_URL))
      if (startupProtocolUrl) queuedProtocolUrls.push(startupProtocolUrl)
    }
    for (const url of queuedProtocolUrls.splice(0)) {
      if (saasClient.handleOidcCallback(url) === 'no-login-in-progress') notifyLoginCallbackDropped()
    }
    let lastAccountId = initialAccount?.user?.id ?? null
    registerAccountHandlers(saasClient, (account, context) => {
      // saas 连接层跟随登录态：登录（或切换账号）后换 oo 会话，登出即拆除。
      connectorOoLoginSeen = account.authenticated
      connectorOoUserId = account.authenticated ? account.user?.id ?? null : null
      void (account.authenticated && account.user?.id
        ? fetchConnectorOoSession(account.user.id).then((session) => applyConnectorOoSession(session))
        : applyConnectorOoSession(null))
      if (!account.authenticated && context?.explicitLogout) {
        // 显式登出：拆除中转会话后把子进程 env 同步回清空态（内置默认源与
        // BYOK user 源都是本地自足状态，无需切源；keeper.stop 幂等，下方
        // !authenticated 分支的 stop 会再跑一次空清理）。
        void aiRelayKeeper?.stop()
          .then(() => runtimeConfigBridge?.get())
          .then((snapshot) => (snapshot ? syncManagedChildProcesses(snapshot) : undefined))
          .catch(() => undefined)
      }
      privateSyncScheduler?.setAuthenticated(account.authenticated)
      if (account.authenticated) {
        // 先把账号交给网关，再拉数据：顺序反了会有一小段时间网关不知道是谁。
        void syncFaOwnership(account.user?.id ?? null).then(() => startFaSyncLoop())
      }
      else stopFaSyncLoop()
      if (!account.authenticated) {
        remoteAgentCommandClient?.stop()
        agentStatusReporter?.reset()
        sessionLeaseKeeper?.stop()
        aiRelayKeeper?.stop()
        lastAccountId = null
      } else {
        if (lastAccountId !== account.user?.id) agentStatusReporter?.reset()
        lastAccountId = account.user?.id ?? null
        remoteAgentCommandClient?.start()
        agentStatusReporter?.reportNow()
        sessionLeaseKeeper?.reset()
        aiRelayKeeper?.start()
        transcriptionProcessingCoordinator?.wake()
        void macosPushNotifications?.registerAuthenticatedDevice()
      }
    }, () => macosPushNotifications?.beforeLogout() ?? Promise.resolve())
    registerRuntimeConfigHandlers()
    registerPrivateTranscriptionHandlers(privateTranscriptionSync, publishSyncCompleted)
    registerAsrHandlers(recordingStore,new AsrCoordinator(new AsrGatewayBridge(gatewaySupervisor),saasClient,realityGatewayBridge,privateAudioSync,privateTranscriptionSync,recordingSegmentUploader ?? undefined),recordingSegmentUploader!)
    registerPrivateAudioHandlers(privateAudioSync)

    const fileCapabilities = await filesGatewayBridge.capabilities().catch((error) => {
      console.warn('Unable to load file capabilities; automatic local scanning stays disabled.', error)
      return { items: [] }
    })
    const autoScanExtensions = new Set(fileCapabilities.items
      .filter((item) => item.autoScan && LOCAL_AUTO_SCAN_EXTENSIONS.has(item.extension.toLowerCase()))
      .map((item) => item.extension.toLowerCase()))
    const connectorImportExtensions = new Set(fileCapabilities.items
      .filter((item) => item.connectorImport)
      .map((item) => item.extension.toLowerCase()))
    const connectors = new ConnectorRegistry()
      .register(new LocalFolderConnector(autoScanExtensions, (path) => obsidianVaultService?.isPathExcluded(path) ?? false))
      .register(new GitHubConnector((key) => credentials.get(key)))
      .register(new GoogleDocsConnector((key) => credentials.get(key)))
      .register(new NotionConnector((key) => credentials.get(key)))
    localDataService = new LocalDataService(
      dataDirectory,
      connectors,
      filesGatewayBridge,
      autoScanExtensions,
      connectorImportExtensions,
      highRiskImports,
    )
    await localDataService.initialize()
    registerSourceHandlers(localDataService, credentials)
    // Default folders are only connected after the user consents in the
    // folder onboarding dialog (sources:connect-default-local-folders).
    resolveServicesReady?.()
  } catch (error) {
    rejectServicesReady?.(error instanceof Error ? error : new Error(String(error)))
    privateSyncScheduler?.stop()
    privateSyncScheduler = null
    await browserExtensionService?.stop()
    browserExtensionService = null
    await agentNotificationBridgeServer?.stop()
    agentNotificationBridgeServer = null
    await officeBridgeServer?.stop()
    officeBridgeServer = null
    macosPushNotifications?.stop()
    macosPushNotifications = null
    const service = localDataService
    localDataService = null
    await service?.shutdown()
    agentGatewayBridge?.dispose()
    agentGatewayBridge = null
    remoteAgentCommandClient?.stop()
    remoteAgentCommandClient = null
    agentStatusReporter?.stop()
    agentStatusReporter = null
    cursorCompletionAgentBridge?.dispose()
    cursorCompletionAgentBridge = null
    documentGatewayBridge?.dispose()
    documentGatewayBridge = null
    realityGatewayBridge?.dispose()
    realityGatewayBridge = null
    perceptionGatewayBridge = null
    diaryGatewayBridge = null
    agentSchedulerGatewayBridge = null
    connectorGatewayBridge = null
    clipperAssetBridge = null
    await recordingStore?.dispose()
    recordingStore = null
    await gatewaySupervisor?.shutdown()
    gatewaySupervisor = null
    await cursorCompletionSupervisor?.shutdown()
    cursorCompletionSupervisor = null
    await memoryCoreSupervisor?.shutdown()
    memoryCoreSupervisor = null
    await knowledgeServiceSupervisor?.shutdown()
    knowledgeServiceSupervisor = null
    console.error('Failed to initialize Everroom desktop services', error)
    // 静默退出 = 用户看到白屏数分钟后应用消失且毫无提示（issue #179）。
    // 用原生错误框告知原因与日志位置，再退出。
    const failureDetail = error instanceof Error ? error.message : String(error)
    dialog.showErrorBox(
      desktopText('error.gatewayStart.title'),
      desktopText('error.gatewayStart.body')
        .replace('{error}', failureDetail)
        .replace('{logs}', join(dataDirectory, 'logs')),
    )
    app.quit()
    return
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', (event) => {
  faLogoDownloader?.stop()
  if (shutdownStarted) return
  event.preventDefault()
  shutdownStarted = true
  const service = localDataService
  const vaults = obsidianVaultService
  const browserExtension = browserExtensionService
  const gateway = gatewaySupervisor
  const connectorCli = ooCliBridge
  const connectorRuntime = openConnectorSupervisor
  const connectorConsole = openConnectorConsoleWindow
  const cursorCompletion = cursorCompletionSupervisor
  const memoryCore = memoryCoreSupervisor
  const knowledgeService = knowledgeServiceSupervisor
  const agentBridge = agentGatewayBridge
  const statusReporter = agentStatusReporter
  const leaseKeeper = sessionLeaseKeeper
  const relayKeeper = aiRelayKeeper
  const remoteCommands = remoteAgentCommandClient
  const cursorCompletionBridge = cursorCompletionAgentBridge
  const documentBridge = documentGatewayBridge
  const realityBridge = realityGatewayBridge
  const recordings = recordingStore
  const pendingScreenshots = screenshotOutbox
  const cloud = saasClient
  const privateSync = privateSyncScheduler
  const notificationBridge = agentNotificationBridgeServer
  const pushNotificationsService = macosPushNotifications
  localDataService = null
  obsidianVaultService = null
  browserExtensionService = null
  gatewaySupervisor = null
  ooCliBridge = null
  connectorConsoleBaseUrl = null
  openConnectorSupervisor = null
  openConnectorConsoleWindow = null
  cursorCompletionSupervisor = null
  memoryCoreSupervisor = null
  knowledgeServiceSupervisor = null
  agentGatewayBridge = null
  agentStatusReporter = null
  sessionLeaseKeeper = null
  remoteAgentCommandClient = null
  cursorCompletionAgentBridge = null
  documentGatewayBridge = null
  realityGatewayBridge = null
  perceptionGatewayBridge = null
  diaryGatewayBridge = null
  faWorkbenchGatewayBridge = null
  faMaterialsGatewayBridge = null
  faDataGatewayBridge = null
  faMeetingGatewayBridge = null
  agentSchedulerGatewayBridge = null
  connectorGatewayBridge = null
  clipperAssetBridge = null
  officeFilesBridge = null
  recordingStore = null
  saasClient = null
  screenshotOutbox = null
  screenshotScheduler.stop()
  void screenMemoryController.dispose()
  privateSyncScheduler = null
  agentNotificationBridgeServer = null
  macosPushNotifications = null
  agentAuthController?.shutdown()
  agentAuthController = null
  void documentAssetBridge?.stop()
  documentAssetBridge = null
  privateSync?.stop()
  void notificationBridge?.stop()
  pushNotificationsService?.stop()
  void officePreviewRegistry.disposeAll()
  if (connectorConsole && !connectorConsole.isDestroyed()) connectorConsole.destroy()
  connectorCli?.shutdown()
  agentBridge?.dispose()
  statusReporter?.stop()
  leaseKeeper?.stop()
  relayKeeper?.stop()
  remoteCommands?.stop()
  cursorCompletionBridge?.dispose()
  documentBridge?.dispose()
  realityBridge?.dispose()
  cloud?.cancelOidcLogin('谦恒资本正在退出。')
  void Promise.allSettled([
    service?.shutdown(),
    vaults?.shutdown(),
    browserExtension?.stop(),
    recordings?.dispose(),
    pendingScreenshots?.dispose(),
    gateway?.shutdown(),
    connectorRuntime?.shutdown(),
    cursorCompletion?.shutdown(),
    memoryCore?.shutdown(),
    knowledgeService?.shutdown(),
  ]).then(async () => {
    await flushDesktopLogs()
  }).finally(() => app.quit())
})

// 数据清理放在 will-quit（所有窗口已销毁、Chromium 释放自身缓存句柄后）执行：
// 在 before-quit 里直接删，Windows 上会因句柄未释放而整目录删除失败。
// 重试/登录态备份还原的完整语义见 clear-user-data.ts。
app.on('will-quit', (event) => {
  if (!clearUserDataOnQuit) return
  event.preventDefault()
  void wipePreservingLogin({ dataDirectory: resolvedDataDirectory, pid: process.pid, removeAccountData: true })
    .catch((error) => {
      console.error('EverRoom data wipe failed unexpectedly', error)
      return { wiped: false, preservedFiles: [] as string[] }
    })
    .then((result) => {
      if (result.wiped) app.relaunch()
      // 直接 exit：绕过再一次的 will-quit，避免清理流程重入。
      app.exit(0)
    })
})
app.on('window-all-closed', () => app.quit())
