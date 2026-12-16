import '@sentry/electron/preload'

import { contextBridge, ipcRenderer, webUtils } from 'electron'

import type { KnowledgeAttachInput, KnowledgeEntityStatus } from '../shared/knowledge'
import type {
  FaInstitutionProfileView,
  FaProjectMatchView,
  FaProjectSummaryView,
  FaMaterialItem,
  FaProjectWorkbenchView,
  FaSidebarView,
  FaTimelineEntry,
  FaTodayView,
} from '../shared/fa-workbench'
import type {
  AgentAccessCreateInput,
  AgentAccessExampleQueryDto,
  AgentAccessInstallOutcomeDto,
  AgentAccessSelftestDto,
  AgentAccessSettingsDto,
  AgentAccessUninstallOutcomeDto,
  AgentAccessUpdateInput,
  AgentConnectionDto,
} from '../shared/agent-access'
import type {
  CreateContextRoomInput,
  RoomDuplicateCheckInput,
  RoomDuplicateCandidateStatus,
  SaveContextRoomSnapshotInput,
} from '@nxcore/agent-contract'
import type {
  MemoryAtomicListOptions,
  MemoryConversationListOptions,
  MemoryDocumentRewriteInput,
  MemoryOnboardingInput,
  MemoryRoomMemoriesPageDto,
} from '../shared/memory'
import type {
  SearchItemType,
  SearchMessageContextDto,
  SearchPageDto,
  SearchRequestDto,
  SearchScopeDto,
} from '../shared/search'
import type { IngestPipelines } from '../shared/ingest'
import type { McpServersSnapshot } from '../shared/mcp'
import type { OfficeAgentAskEvent, OfficeAgentFileEvent, OfficeAskAnchor, OfficeAskQueueActionEvent } from '../shared/office'
import type { OfficePreviewKind } from '../shared/sources'
import type { SlidesPageImagesStatus } from '../shared/slides'
import type {
  CloudDriveEntryDto,
  CloudDriveMountDto,
  CloudDriveStatusDto,
  CloudDriveSuggestionDto,
  CloudDriveUploadResultDto,
  LocalNutstoreDetectionDto,
  NutstoreInstallResultDto,
} from '../shared/cloud-drive'
import { OFFICE_PREVIEW_REQUEST_CHANNEL, OIDC_LOGIN_CANCELLED_MESSAGE, type AiRelayKeeperEventType, type AsrResult, type CloudAccountStatus, type DesktopRequestError, type NxcoreDesktopApi, type OfficePreviewRequest, type RoomAgentSelectionRewriteInput } from '../shared/sources'
import type { BrowserExtensionMessage, BrowserExtensionStatus } from '../shared/browser-extension'
import { isCursorCompletionAgentErrorPayload } from '../shared/cursor-completion'
import { FA_DATA_CHANNEL_UNAVAILABLE, faDataFailureMessage, isFaDataFailure, type FaFields, type FaListQuery, type FaPage, type FaResourceName, type FaRow, type FaSaveRequest, type FaSaveResult, type FaImportPreview, type FaImportResult, type FaImportSummary } from '../shared/fa-data'
import {
  FA_MEETING_CHANNEL_UNAVAILABLE,
  faMeetingFailureMessage,
  isFaMeetingFailure,
  type FaMeetingApi,
  type FaMeetingConfirmInput,
  type FaMeetingLinkInput,
} from '../shared/fa-meeting'
import {
  isDesktopLocale,
  translateDesktopMessage,
  type DesktopLocale,
} from '../shared/i18n/desktop'

const requestErrorListeners = new Set<(error: DesktopRequestError) => void>()
let pendingRequestError: DesktopRequestError | null = null
let pendingRequestErrorAt = 0
/** 无监听者（AppErrorDialog 未挂载，如登录页阶段）时错误的暂存时效：
 * 只重放挂载间隙内的新鲜错误；陈年错误（登录页积压的登录超时等用户
 * 早已知情并处理过）不该在进入应用后突然弹出。 */
const PENDING_REQUEST_ERROR_TTL_MS = 10_000
let currentLocale: DesktopLocale = 'zh-CN'

function desktopText(key: Parameters<typeof translateDesktopMessage>[1]): string {
  return translateDesktopMessage(currentLocale, key)
}

function isRateLimitMessage(message: string): boolean {
  return message === translateDesktopMessage('zh-CN', 'error.rateLimited.message')
    || message === translateDesktopMessage('en-US', 'error.rateLimited.message')
}

function isQuotaMessage(message: string): boolean {
  return message === translateDesktopMessage('zh-CN', 'error.quota.message')
    || message === translateDesktopMessage('en-US', 'error.quota.message')
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return desktopText('error.requestFailed')
  const message = error.message
    .replace(/^Error invoking remote method '[^']+': (?:[A-Za-z][A-Za-z0-9]*Error|Error):\s*/, '')
    .replace(/^Error:\s*/, '')
  return isRateLimitMessage(message) ? desktopText('error.rateLimited.message') : message
}

function networkOperation(channel: string): string {
  if (/agent.*session|session.*agent/i.test(channel)) return desktopText('error.network.agentSessions')
  if (/runtime-config/i.test(channel)) return desktopText('error.network.runtimeConfig')
  if (/gateway.*status/i.test(channel)) return desktopText('error.network.gatewayStatus')
  if (/memory/i.test(channel)) return desktopText('error.network.memory')
  if (/knowledge|wiki/i.test(channel)) return desktopText('error.network.knowledge')
  if (/document/i.test(channel)) return desktopText('error.network.document')
  if (/source|file/i.test(channel)) return desktopText('error.network.files')
  if (/nango|connector/i.test(channel)) return desktopText('error.network.connectors')
  return channel ? channel.replace(/^[^:]+:/, '').replace(/[-_]/g, ' ') : desktopText('error.network.service')
}

function networkErrorDetail(channel: string, error: unknown): Pick<DesktopRequestError, 'title' | 'message'> | null {
  const raw = error instanceof Error ? error.message : String(error)
  // [memory_unreachable] 前缀 = 本地网关已应答、但记忆服务上游不可达：如实提示，
  // 不能落进下面的"无法连接 EverRoom Gateway"模板（真机上 MemoryCore fetch failed 误报的根因）。
  if (/^\[memory_unreachable\]/.test(raw)) {
    return {
      title: desktopText('error.memoryUnreachable.title'),
      message: desktopText('error.memoryUnreachable.message')
        .replace('{operation}', networkOperation(channel))
        .replace('{channel}', channel || 'unknown'),
    }
  }
  // 带 [code] 前缀的结构化网关错误说明本地网关已应答，其文本里可能含上游的
  // "fetch failed"，不能据此判定本地网关断连（memory 桥的错误码前缀约定）。
  if (/^\[[a-z][a-z0-9_]*\]/.test(raw)) return null
  // timeout of 10000ms exceeded：gateway 忙碌（ingest 高峰同步写卡事件循环）时
  // loopback axios 客户端（reality bridge / supervisor 健康探活）的响应超时原话，
  // 与 ECONNRESET 同属可自愈的瞬断——issue #181。
  if (!/fetch failed|failed to fetch|network error|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout of 10000ms exceeded/i.test(raw)) return null
  return {
    title: desktopText('error.network.title'),
    message: desktopText('error.network.message')
      .replace('{operation}', networkOperation(channel))
      .replace('{channel}', channel || 'unknown'),
  }
}

function requestError(channel: string, error: unknown): DesktopRequestError {
  const network = networkErrorDetail(channel, error)
  if (network) return { channel, severity: 'error', ...network }
  const message = errorMessage(error)
  if (isRateLimitMessage(message)) {
    return { channel, severity: 'notice', title: desktopText('error.rateLimited.title'), message }
  }
  if (isQuotaMessage(message)) {
    return { channel, severity: 'error', title: desktopText('error.quota.title'), message }
  }
  return { channel, severity: 'error', message }
}

function reportRequestError(detail: DesktopRequestError): void {
  ipcRenderer.send('app:request-error', detail)
  if (requestErrorListeners.size === 0) {
    pendingRequestError = detail
    pendingRequestErrorAt = Date.now()
  } else for (const listener of requestErrorListeners) listener(detail)
}

function rateLimitNotice(value: unknown): DesktopRequestError | null {
  if (!value || typeof value !== 'object') return null
  const result = value as { __everroomRateLimited?: unknown; message?: unknown }
  if (result.__everroomRateLimited !== true || typeof result.message !== 'string') return null
  return {
    channel: '',
    severity: 'notice',
    title: desktopText('error.rateLimited.title'),
    message: desktopText('error.rateLimited.message'),
  }
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return invokeWithRecovery<T>(channel, args, 0)
}

/** 网关重启窗口期各桥接层经 getConnection() 抛出的"尚未就绪"——同样可自愈。 */
function isGatewayNotReady(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error)
  return /尚未就绪|not ready/i.test(raw)
}

/**
 * 网关瞬断（进程崩溃/重启）自愈：网络类失败或"尚未就绪"先让主进程拉起/恢复
 * gateway 连接（in-flight 去重，风暴时只触发一次恢复），成功后重试原请求一次；
 * 仍失败才走原有错误弹窗——把"永久弹窗等用户手动重启"变成"短暂等待后自愈"
 * （issue #179）。
 */
async function invokeWithRecovery<T>(channel: string, args: unknown[], attempt: number): Promise<T> {
  try {
    const result = await ipcRenderer.invoke(channel, ...args) as T
    const notice = rateLimitNotice(result)
    if (!notice) return result
    notice.channel = channel
    reportRequestError(notice)
    throw new Error(notice.message)
  } catch (error) {
    if (error instanceof Error && isRateLimitMessage(error.message)) throw error
    if (attempt === 0 && (networkErrorDetail(channel, error) || isGatewayNotReady(error))) {
      try {
        const recovered = await ipcRenderer.invoke('gateway:recover') as { ok: boolean } | undefined
        if (recovered?.ok) return await invokeWithRecovery<T>(channel, args, 1)
      } catch {
        // 恢复通道自身失败：走原始错误路径。
      }
    }
    const detail = requestError(channel, error)
    // 用户主动取消 OIDC 登录是预期结局而非故障：不进全局错误上报，
    // 原样抛回调用方由登录页静默收场（renderer 按 message 哨兵识别）。
    if (detail.message !== OIDC_LOGIN_CANCELLED_MESSAGE) reportRequestError(detail)
    throw new Error(detail.message)
  }
}

async function invokeQuietly<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    const result = await ipcRenderer.invoke(channel, ...args) as T
    // 补全通道的预期失败以哨兵 payload 跨 IPC（避免 Electron 对 reject 打 ERROR 级
    // console 噪音），这里还原成普通 Error——渲染端分类/重试逻辑不变。
    if (isCursorCompletionAgentErrorPayload(result)) {
      throw new Error(result.__cursorCompletionAgentError)
    }
    const notice = rateLimitNotice(result)
    if (!notice) return result
    throw new Error(notice.message)
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

/** 待确认项的确认和驳回：失败只是这次没做成，不弹全局错误。 */
async function invokeFaDataSilently<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    const result = await ipcRenderer.invoke(channel, ...args)
    if (isFaDataFailure(result)) throw new Error(faDataFailureMessage(result.__faDataError))
    return result as T
  } catch (error) {
    throw new Error(errorMessage(error), { cause: error })
  }
}

/**
 * FA 数据通道：网关拦下的读写带着代码和出错的列回来，由界面在出事的地方显示，不走全局的错误上报。
 */
async function invokeFaData<T>(channel: string, ...args: unknown[]): Promise<T> {
  let result: unknown
  try {
    result = await ipcRenderer.invoke(channel, ...args)
  } catch (error) {
    const message = errorMessage(error)
    // 应用还没重启时，主进程里没有这条通道。
    throw new Error(/No handler registered/u.test(message) ? FA_DATA_CHANNEL_UNAVAILABLE : message, { cause: error })
  }
  if (isFaDataFailure(result)) throw new Error(faDataFailureMessage(result.__faDataError))
  return result as T
}

/**
 * FA 会议通道：简报、会议条目的确认和驳回、按链接导入。网关没办成的事带着说明回来，在出事的地方显示。
 * 主进程和预加载层还是旧版本时（应用还没重启），如实说通道不可用。
 */
async function invokeFaMeeting<T>(channel: string, ...args: unknown[]): Promise<T> {
  let result: unknown
  try {
    result = await ipcRenderer.invoke(channel, ...args)
  } catch (error) {
    const message = errorMessage(error)
    throw new Error(/No handler registered/u.test(message) ? FA_MEETING_CHANNEL_UNAVAILABLE : message, { cause: error })
  }
  if (isFaMeetingFailure(result)) throw new Error(faMeetingFailureMessage(result.__faMeetingError), { cause: result })
  return result as T
}

const api: NxcoreDesktopApi = {
  platform: process.platform,
  app: {
    clearUserData: () => ipcRenderer.invoke('app:clear-user-data'),
  },
  updater: {
    getStatus: () => ipcRenderer.invoke('update:get-status'),
    checkNow: () => ipcRenderer.invoke('update:check-now'),
    onProgress: (listener) => {
      ipcRenderer.on('update:progress', (_event, progress) => listener(progress))
      return () => ipcRenderer.removeAllListeners('update:progress')
    },
    onDownloaded: (listener) => {
      ipcRenderer.on('update:downloaded', (_event, info) => listener(info))
      return () => ipcRenderer.removeAllListeners('update:downloaded')
    },
    onError: (listener) => {
      ipcRenderer.on('update:error', (_event, payload) => listener(payload))
      return () => ipcRenderer.removeAllListeners('update:error')
    },
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    getState: () => ipcRenderer.invoke('window:get-state'),
    onMaximizedChange: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, maximized: boolean) => listener(maximized)
      ipcRenderer.on('window:maximized-changed', handler)
      return () => ipcRenderer.removeListener('window:maximized-changed', handler)
    },
  },
  office: {
    setActiveInstance: (id) => ipcRenderer.invoke('office:instance:set-active', id),
    closeInstance: (id) => ipcRenderer.invoke('office:instance:close', id),
    setWorkspaceBounds: (bounds) => ipcRenderer.send('office:workspace-bounds', bounds),
    setChromeHidden: (id, hidden) => ipcRenderer.send('office:chrome-hidden', id, hidden),
    showFloatBack: (rect) => ipcRenderer.send('office:float-back-show', rect),
    hideFloatBack: () => ipcRenderer.send('office:float-back-hide'),
    closeFloatBack: () => ipcRenderer.send('office:float-back-close'),
    /** 悬浮按钮条上的极简开关：切换当前预览实例编辑器操作栏的显隐。 */
    floatBackToggleChrome: () => ipcRenderer.send('office:float-back-toggle-chrome'),
    onFloatBackClose: (listener) => {
      const handler = () => listener()
      ipcRenderer.on('office:float-back-close', handler)
      return () => ipcRenderer.removeListener('office:float-back-close', handler)
    },
    /** Agent 生成 Office 文件的进度/完成事件（完成带 fileId 用于自动打开预览）。 */
    onAgentFile: (listener: (event: OfficeAgentFileEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: OfficeAgentFileEvent) => listener(payload)
      ipcRenderer.on('office:agent-file', handler)
      return () => ipcRenderer.removeListener('office:agent-file', handler)
    },
    /** 批注队列快照：渲染层（队列事实）→ 主进程 → 对应文件的编辑器视图（文档内锚点）。 */
    syncAskQueue: (input: { fileId: string; items: Array<{
      id: string
      instruction: string
      excerpt?: string
      /** 各格式自己的定位字段（Word 块索引 / Excel 区域 / PPT 元素 / PDF 页面 quads）。 */
      anchor?: OfficeAskAnchor
    }> }) => ipcRenderer.send('office:ask-queue-sync', input),
    /** 文档内批注面板动作（全部发送 / 移除 / 改写一条）→ 渲染层队列事实。 */
    onAskQueueAction: (listener: (event: OfficeAskQueueActionEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: OfficeAskQueueActionEvent) => listener(payload)
      ipcRenderer.on('office:ask-queue-action', handler)
      return () => ipcRenderer.removeListener('office:ask-queue-action', handler)
    },
    /** slides/Word/Excel/PDF「AI 修改」弹层转发事件（切到对应 Room 并自动发送注入消息）。 */
    onAgentAsk: (listener: (event: OfficeAgentAskEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: OfficeAgentAskEvent) => listener(payload)
      ipcRenderer.on('office:agent-ask', handler)
      return () => ipcRenderer.removeListener('office:agent-ask', handler)
    },
    /** Agent 改写后实例被重开：重新挂一次视口，把新原生视图的矩形上报给主进程。 */
    onInstanceReloaded: (listener: (event: { id: string; kind: OfficePreviewKind }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: { id: string; kind: OfficePreviewKind }) => listener(payload)
      ipcRenderer.on('office:instance-reloaded', handler)
      return () => ipcRenderer.removeListener('office:instance-reloaded', handler)
    },
    /**
     * 主进程主动打开的预览实例（排版面板 👁 预览模版原文件等）：
     * 实例已在主进程建好，渲染端只需开顶栏标签并激活——不接这条事件，
     * 原生视图会一直隐藏，用户看到的就是「点了预览没反应」。
     */
    onPreviewRequest: (listener: (request: OfficePreviewRequest) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: OfficePreviewRequest) => listener(payload)
      ipcRenderer.on(OFFICE_PREVIEW_REQUEST_CHANNEL, handler)
      return () => ipcRenderer.removeListener(OFFICE_PREVIEW_REQUEST_CHANNEL, handler)
    },
  },
  locale: {
    system: ipcRenderer.sendSync('app:get-system-locale-sync') as string,
    getSystem: () => ipcRenderer.invoke('app:get-system-locale'),
    set: (locale) => {
      if (!isDesktopLocale(locale)) return
      currentLocale = locale
      ipcRenderer.send('app:set-locale', locale)
    },
  },
  clipboard: {
    writeText: (text) => invokeQuietly('system-clipboard:write-text', text),
  },
  errors: {
    onRequestError: (listener) => {
      requestErrorListeners.add(listener)
      if (pendingRequestError) {
        if (Date.now() - pendingRequestErrorAt <= PENDING_REQUEST_ERROR_TTL_MS) listener(pendingRequestError)
        pendingRequestError = null
      }
      return () => requestErrorListeners.delete(listener)
    },
    report: reportRequestError,
  },
  diagnostics: {
    log: (input) => ipcRenderer.send('app:diagnostic-log', input),
  },
  gateway: {
    status: () => ipcRenderer.invoke('gateway:status'),
  },
  migrations: {
    discover: () => invokeQuietly('migrations:discover'),
    chooseOpenClaw: () => invoke('migrations:choose-openclaw'),
    importOpenClaw: (id) => invoke('migrations:import-openclaw', id),
    localAgentSources: (provider) => invokeQuietly('migrations:local-agent-sources', provider),
    chooseLocalAgentDirectory: (provider) => invoke('migrations:choose-local-agent-directory', provider),
    importLocalAgentMigration: (provider, id) => invoke('migrations:import-local-agent-migration', provider, id),
    importNotionZip: () => invoke('migrations:import-notion-zip'),
    importCherry: (id?: string) => invoke('migrations:import-cherry', id),
    setCherrySync: (sourceId: string, active: boolean) => invoke('migrations:set-cherry-sync', sourceId, active),
    exportCherry: (sourceId: string) => invoke<string | null>('migrations:export-cherry', sourceId),
    sources: () => invokeQuietly('migrations:sources'),
    runs: (sourceId) => invokeQuietly('migrations:runs', sourceId),
    cancel: (runId) => invoke('migrations:cancel', runId),
    retry: (runId) => invoke('migrations:retry', runId),
    reimport: (sourceId) => invoke('migrations:reimport', sourceId),
    clear: (sourceId) => invoke('migrations:clear', sourceId),
    conversations: (query) => invokeQuietly('migrations:conversations', query),
    preview: (id) => invokeQuietly('migrations:preview', id),
    onProgress: (listener) => {
      const handle = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
      ipcRenderer.on('migrations:progress', handle)
      return () => ipcRenderer.removeListener('migrations:progress', handle)
    },
  },
  browserExtension: {
    status: () => invokeQuietly<BrowserExtensionStatus>('browser-extension:status'),
    install: () => invoke<BrowserExtensionStatus>('browser-extension:install'),
    openDirectory: () => invoke('browser-extension:open-directory'),
    openBrowserPage: () => invoke('browser-extension:open-browser-page'),
    createPairing: () => invoke<BrowserExtensionStatus>('browser-extension:create-pairing'),
    revoke: () => invoke<BrowserExtensionStatus>('browser-extension:revoke'),
    onStatus: (listener: (status: BrowserExtensionStatus) => void) => {
      const handleStatus = (_event: Electron.IpcRendererEvent, status: BrowserExtensionStatus) => listener(status)
      ipcRenderer.on('browser-extension:status', handleStatus)
      return () => ipcRenderer.removeListener('browser-extension:status', handleStatus)
    },
    onMessage: (listener: (message: BrowserExtensionMessage) => void) => {
      const handleMessage = (_event: Electron.IpcRendererEvent, message: BrowserExtensionMessage) => listener(message)
      ipcRenderer.on('browser-extension:message', handleMessage)
      return () => ipcRenderer.removeListener('browser-extension:message', handleMessage)
    },
  },
  nangoConnector: {
    runtimeStatus: () => invokeQuietly('nango-connector:runtime-status'),
    status: () => invoke('nango-connector:status'),
    providers: () => invoke('nango-connector:providers'),
    oauthConfigs: () => invokeQuietly<string[] | null>('nango-connector:oauth-configs'),
    startAuthorization: (provider) => invoke('nango-connector:start-authorization', provider),
    authorizationStatus: (id) => invoke('nango-connector:authorization-status', id),
    remoteAccount: (provider) => invoke('nango-connector:remote-account', provider),
    registerConnection: (input) => invoke('nango-connector:register-connection', input),
    createWebcalSubscription: (url) => invoke('nango-connector:create-webcal-subscription', url),
    disableConnection: (id) => invoke('nango-connector:disable-connection', id),
    enableConnection: (id) => invoke('nango-connector:enable-connection', id),
    purgeConnection: (id) => invoke('nango-connector:purge-connection', id),
    triggerSync: (id, mode) => invoke('nango-connector:trigger-sync', id, mode),
    cancelRun: (id) => invoke('nango-connector:cancel-run', id),
    scopes: (connectionId) => invoke('nango-connector:list-scopes', connectionId),
    runs: (connectionId) => invoke('nango-connector:list-runs', connectionId),
    mail: (query) => invoke('nango-connector:list-mail', query),
    documents: (connectionId) => invoke('nango-connector:list-documents', connectionId),
    document: (connectionId, documentId) => invoke('nango-connector:read-document', connectionId, documentId),
    records: (connectionId, type) => invoke('nango-connector:list-records', connectionId, type),
    recordTotals: (connectionId) => invoke('nango-connector:record-totals', connectionId),
  },
  cliConnector: {
    // 通道名与主进程 OPEN_CONNECTOR_CHANNELS 对齐（open-connector:*）。
    openConsole: () => invokeQuietly('open-connector:open-console'),
    /** 发起 provider OAuth（由 SaaS 代发起），返回授权页 URL 并由主进程打开。 */
    startAuthorization: (service: string) => invokeQuietly('open-connector:start-authorization', service),
  },
  agentAuth: {
    status: () => invokeQuietly('agent-auth:status'),
    start: (input) => invoke('agent-auth:start', input),
    resume: (challengeId) => invokeQuietly('agent-auth:resume', challengeId),
    cancel: (challengeId) => invokeQuietly('agent-auth:cancel', challengeId),
    disconnect: (provider: 'feishu' | 'tencent-meeting') => invoke('agent-auth:disconnect', provider),
    onEvent: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof listener>[0]) => {
        listener(frame)
      }
      ipcRenderer.on('agent-auth:event', handleEvent)
      return () => ipcRenderer.removeListener('agent-auth:event', handleEvent)
    },
  },
  externalDocuments: {
    importSearch: (provider, query) => invoke('external-documents:import-search', provider, query),
    importList: (provider, connectionName, cachedOnly, mode) => invoke('external-documents:import-list', provider, connectionName, cachedOnly, mode),
    importListOlder: (provider, connectionName, before) => invoke('external-documents:import-list-older', provider, connectionName, before),
    importExistingInRoom: (provider, roomId, remoteDocumentIds) => invoke('external-documents:import-existing-in-room', provider, roomId, remoteDocumentIds),
    importBatch: (input) => invoke('external-documents:import-batch', input),
    importBatchStatus: (batchId) => invokeQuietly('external-documents:import-batch-status', batchId),
    activeImportBatch: (provider, connectionName) => invokeQuietly('external-documents:active-import-batch', provider, connectionName),
    cancelImportBatch: (batchId) => invoke('external-documents:cancel-import-batch', batchId),
    importPreview: (provider, remoteDocumentId) => invoke('external-documents:import-preview', provider, remoteDocumentId),
    importCommit: (input) => invoke('external-documents:import-commit', input),
    importRun: (runId) => invokeQuietly('external-documents:import-run', runId),
    cancelImportRun: (runId) => invoke('external-documents:cancel-import-run', runId),
    importHistory: (roomId, documentId) => invokeQuietly('external-documents:import-history', roomId, documentId),
    checkExternalUpdate: (roomId, documentId) => invoke('external-documents:check-external-update', roomId, documentId),
    applyCandidate: (roomImportId) => invoke('external-documents:apply-candidate', roomImportId),
    createExport: (input) => invoke('external-documents:create-export', input),
    getExport: (exportId) => invokeQuietly('external-documents:get-export', exportId),
    confirmExport: (exportId) => invoke('external-documents:confirm-export', exportId),
    retryExport: (exportId) => invoke('external-documents:retry-export', exportId),
    cancelExport: (exportId) => invoke('external-documents:cancel-export', exportId),
    listExports: (documentId) => invokeQuietly('external-documents:list-exports', documentId),
    importDiff: (roomImportId) => invoke('external-documents:import-diff', roomImportId),
    importStructuredDiff: (roomImportId) => invoke('external-documents:import-structured-diff', roomImportId),
    searchExportTargets: (provider, query) => invoke('external-documents:search-export-targets', provider, query),
  },
  mcp: {
    listServers: () => invoke('mcp:servers:list'),
    saveServers: (servers) => invoke('mcp:servers:save', servers),
  },
  externalCalls: {
    listPolicies: (query) => invokeQuietly('external-calls:policies:list', query),
    savePolicy: (input) => invoke('external-calls:policies:save', input),
    deletePolicy: (id) => invoke('external-calls:policies:delete', id),
    listUsage: (query) => invokeQuietly('external-calls:usage:list', query),
    listAudits: (query) => invokeQuietly('external-calls:audits:list', query),
  },
  screenCapture: {
    captureCurrentWindow: () => invoke('screen-capture:capture-current-window'),
    start: (intervalMs: number) => invoke('screen-capture:start', intervalMs),
    updateInterval: (intervalMs: number) => invoke('screen-capture:update-interval', intervalMs),
    stop: () => invoke('screen-capture:stop'),
    status: () => invoke('screen-capture:status'),
    appInfo: () => invoke('screen-capture:app-info'),
    openPermissionSettings: () => invoke('screen-capture:open-permission-settings'),
    startAppDrag: () => ipcRenderer.send('screen-capture:start-app-drag'),
    relaunchApp: () => invoke('screen-capture:relaunch-app'),
    perceptionSettings: () => invoke('perception:settings'),
    updateOnlineVlm: (enabled, configVersion) => invoke('perception:update-online-vlm', enabled, configVersion),
    listPerceptionNodes: (query) => invokeQuietly('perception:nodes', query),
    getPerceptionNode: (id) => invokeQuietly('perception:node', id),
    retryPerceptionNode: (id) => invoke('perception:retry', id),
    deletePerceptionNode: (id, deleteAssets) => invoke('perception:delete', id, deleteAssets),
  },
  screenMemory: {
    status: () => invoke('screen-memory:status'),
    settings: () => invoke('screen-memory:settings'),
    updateSettings: (patch) => invoke('screen-memory:update-settings', patch),
    search: (query) => invokeQuietly('screen-memory:search', query),
    listIntervals: (query) => invokeQuietly('screen-memory:intervals', query),
    getInterval: (id) => invokeQuietly('screen-memory:interval', id),
    stats: () => invokeQuietly('screen-memory:stats'),
    correctInterval: (input) => invoke('screen-memory:correct', input),
    storage: () => invokeQuietly('screen-memory:storage'),
    frontmost: () => invoke('screen-memory:frontmost'),
    registerMaterial: (intervalId) => invoke('screen-memory:register-material', intervalId),
    backfillEstimate: (input) => invoke('screen-memory:backfill-estimate', input),
    backfillRun: (input) => invoke('screen-memory:backfill-run', input),
  },
  diary: {
    settings: () => invoke('diary:settings'),
    updateSettings: (input) => invoke('diary:update-settings', input),
    generate: (date) => invoke('diary:generate', date),
    run: (id) => invoke('diary:run', id),
    activeRun: () => invokeQuietly('diary:active-run'),
    days: (start, end) => invoke('diary:days', start, end),
    day: (date) => invoke('diary:day', date),
  },
  writingStyle: {
    profile: () => invoke('writing-style:get'),
    settings: () => invoke('writing-style:get-settings'),
    updateSettings: (input) => invoke('writing-style:update-settings', input),
    userContent: () => invoke('writing-style:get-user-content'),
    replaceUserContent: (content) => invoke('writing-style:replace-user-content', content),
    regenerateUserContent: () => invoke('writing-style:regenerate-user-content'),
    recompute: () => invoke('writing-style:recompute'),
    backfill: () => invoke('writing-style:backfill'),
    corpus: () => invoke('writing-style:list-corpus'),
    setExclusion: (documentId, excluded) => invoke('writing-style:set-exclusion', documentId, excluded),
    insights: () => invoke('writing-style:list-insights'),
    snoozeInsight: (insightId) => invoke('writing-style:snooze-insight', insightId),
    confirmInsight: (insightId) => invoke('writing-style:confirm-insight', insightId),
    reportCompletionFeedback: (input) => invoke('writing-style:completion-feedback', input),
  },
  agentSchedules: {
    list: () => invoke('agent-scheduler:list'),
    create: (input) => invoke('agent-scheduler:create', input),
    update: (id, input) => invoke('agent-scheduler:update', id, input),
    remove: (id) => invoke('agent-scheduler:remove', id),
    runNow: (id) => invoke('agent-scheduler:run-now', id),
  },
  agentAccess: {
    listConnections: () => invokeQuietly<{ connections: AgentConnectionDto[] }>('agent-access:list-connections'),
    createConnection: (input: AgentAccessCreateInput) =>
      invoke<{ connection: AgentConnectionDto; token: string }>('agent-access:create-connection', input),
    updateConnection: (id: string, input: AgentAccessUpdateInput) =>
      invoke<{ connection: AgentConnectionDto }>('agent-access:update-connection', id, input),
    revokeConnection: (id: string) => invoke<{ connection: AgentConnectionDto }>('agent-access:revoke-connection', id),
    rotateToken: (id: string) => invoke<{ connection: AgentConnectionDto; token: string }>('agent-access:rotate-token', id),
    submissions: (id: string) =>
      invokeQuietly<{ submissions: Array<Record<string, unknown>> }>('agent-access:submissions', id),
    events: (id: string) =>
      invokeQuietly<{ events: Array<Record<string, unknown>> }>('agent-access:events', id),
    selftest: (id: string) => invoke<AgentAccessSelftestDto>('agent-access:selftest', id),
    exampleQuery: (id: string, query?: string) =>
      invoke<AgentAccessExampleQueryDto>('agent-access:example-query', id, query),
    install: (connectionId: string, target: string, token: string) =>
      invoke<{ outcome: AgentAccessInstallOutcomeDto; plan: { url: string; notes: string[] } }>(
        'agent-access:install',
        connectionId,
        target,
        token,
      ),
    uninstall: (target: string) => invoke<AgentAccessUninstallOutcomeDto>('agent-access:uninstall', target),
    settingsGet: () => invoke<AgentAccessSettingsDto>('agent-access:settings-get'),
    setFixedPort: (port: number | null) =>
      invoke<{ fixedPort: number | null; needsRestart: boolean }>('agent-access:settings-set-fixed-port', port),
    restartGateway: () => invoke<{ baseUrl: string }>('agent-access:restart-gateway'),
    skillsBundleStatus: () =>
      invokeQuietly<import('../shared/agent-access').AgentAccessSkillsBundleStatusDto>('agent-access:skills-bundle-status'),
    exportSkillsBundle: () =>
      invoke<import('../shared/agent-access').AgentAccessSkillsBundleStatusDto>('agent-access:skills-bundle-export'),
    openSkillsBundleFolder: () =>
      invoke<import('../shared/agent-access').AgentAccessOpenSkillsBundleOutcomeDto>('agent-access:skills-bundle-open-folder'),
    downloadSkillsBundle: () =>
      invoke<import('../shared/agent-access').AgentAccessDownloadSkillsBundleOutcomeDto>('agent-access:skills-bundle-download'),
  },
  slides: {
    /** 配图过目卡轮询：后台逐张生成期间按草稿文档拉最新会话快照。 */
    pageImagesStatus: (documentId: string) =>
      invokeQuietly<SlidesPageImagesStatus | null>('slides:page-images-status', documentId),
  },
  cloudDrive: {
    status: () => invoke<CloudDriveStatusDto>('cloud-drive:status'),
    saveConfig: (input: { baseUrl: string; token: string }) =>
      invoke<CloudDriveStatusDto>('cloud-drive:config:save', input),
    list: (path?: string) => invoke<{ path: string; entries: CloudDriveEntryDto[] }>('cloud-drive:list', path),
    suggest: (dealId: string) => invoke<{ suggestions: CloudDriveSuggestionDto[] }>('cloud-drive:suggest', dealId),
    getMount: (dealId: string) => invoke<CloudDriveMountDto | null>('cloud-drive:mount:get', dealId),
    setMount: (dealId: string, drivePath: string) =>
      invoke<CloudDriveMountDto>('cloud-drive:mount:set', dealId, drivePath),
    removeMount: (dealId: string) => invoke<void>('cloud-drive:mount:remove', dealId),
    upload: (dealId: string, localPaths: string[], subPath?: string) =>
      invoke<CloudDriveUploadResultDto[]>('cloud-drive:files:upload', dealId, localPaths, subPath),
    openLocalMirror: async (dealId: string) => {
      const path = await invoke<string | null>('cloud-drive:local-dir', dealId)
      if (!path) return { opened: false, path: null, error: '当前项目按云端模式访问，没有本机目录。' }
      return invoke<{ opened: boolean; path: string | null; error?: string }>('cloud-drive:open-local', path)
    },
    detectLocalNutstore: () =>
      invoke<LocalNutstoreDetectionDto>('cloud-drive:nutstore:detect'),
    setLocalNutstoreRoot: (rootPath: string | null) =>
      invoke<CloudDriveStatusDto>('cloud-drive:nutstore:set-root', rootPath),
    pickLocalNutstoreRoot: () =>
      invoke<{ selected: string | null; status: CloudDriveStatusDto | null }>('cloud-drive:nutstore:pick-root'),
    installNutstore: () =>
      invoke<NutstoreInstallResultDto>('cloud-drive:nutstore:install'),
    launchNutstore: () =>
      invoke<{ ok: boolean; error?: string }>('cloud-drive:nutstore:launch'),
  },
  faWorkbench: {
    sidebar: (timezone?: string) => invoke<FaSidebarView>('fa-workbench:sidebar', timezone),
    today: (timezone?: string) => invoke<FaTodayView>('fa-workbench:today', timezone),
    project: (roomId: string, timezone?: string) =>
      invoke<FaProjectWorkbenchView>('fa-workbench:project', roomId, timezone),
    timeline: (roomId: string, timezone?: string) =>
      invoke<{ items: FaTimelineEntry[] }>('fa-workbench:timeline', roomId, timezone),
    materials: (roomId: string) =>
      invoke<{ items: FaMaterialItem[] }>('fa-workbench:materials', roomId),
    institution: (roomId: string, timezone?: string) =>
      invoke<FaInstitutionProfileView>('fa-workbench:institution', roomId, timezone),
    summary: (roomId: string) =>
      invoke<{ summary: FaProjectSummaryView | null }>('fa-workbench:summary', roomId),
    match: (roomId: string, input?: { round?: string; tracks?: string[] }) =>
      invoke<{ match: FaProjectMatchView | null }>('fa-workbench:match', roomId, input),
  },
  faData: {
    list: <K extends FaResourceName>(resource: K, query?: FaListQuery) =>
      invokeFaData<FaPage<FaRow<K>>>('fa-data:list', resource, query),
    get: <K extends FaResourceName>(resource: K, id: string) =>
      invokeFaData<FaRow<K>>('fa-data:get', resource, id),
    create: <K extends FaResourceName>(resource: K, fields: FaFields<K>, evidence?: unknown) =>
      invokeFaData<FaRow<K>>('fa-data:create', resource, fields, evidence),
    update: <K extends FaResourceName>(resource: K, id: string, fields: FaFields<K>, evidence?: unknown) =>
      invokeFaData<FaRow<K>>('fa-data:update', resource, id, fields, evidence),
    remove: (resource: FaResourceName, id: string) =>
      invokeFaData<{ id: string }>('fa-data:remove', resource, id),
    save: (requests: FaSaveRequest[]) =>
      invokeFaData<FaSaveResult>('fa-data:save', requests),
    confirmWithEdits: (itemId: string, edits: Record<string, unknown>) =>
      invokeFaData<{ id: string }>('fa-data:confirm-with-edits', itemId, edits),
    confirmInbox: (itemId: string, reject?: boolean) =>
      invokeFaDataSilently<{ id: string }>('fa-data:confirm', itemId, reject),
    registerRoom: (input: { id: string; title: string }) =>
      invokeFaData<{ id: string; title: string; created: number }>('fa-data:register-room', input),
    moveOnBoard: (dealId: string, move: import('../shared/fa-data').FaBoardMove) =>
      invokeFaData<import('../shared/fa-data').FaDeal>('fa-data:move-on-board', dealId, move),
    pickImportBackup: () =>
      invokeFaData<FaImportPreview | null>('fa-data:import-preview'),
    runImport: (path: string) =>
      invokeFaData<FaImportResult>('fa-data:import-run', path),
    lastImport: () =>
      invokeFaDataSilently<FaImportSummary | null>('fa-data:import-last'),
  },
  faSync: {
    status: () => invoke<import('../shared/fa-sync').FaSyncStatus>('fa-sync:status'),
    run: () => invoke<{ pushed: number; failed: number; pulled: number }>('fa-sync:run'),
    onLibraryChanged: (listener: () => void) => {
      ipcRenderer.on('fa:library-changed', listener)
      return () => { ipcRenderer.removeListener('fa:library-changed', listener) }
    },
    materializeDocument: (documentId: string, roomId?: string) =>
      invokeFaData<{ fileId: string; cached: boolean }>('fa-sync:materialize-document', documentId, roomId),
    materializeLogo: (objectKey: string) =>
      invokeFaData<{ fileId: string; cached: boolean } | null>('fa-sync:materialize-logo', objectKey),
    replaceDealLogo: (dealId: string, localFileId: string) =>
      invokeFaData<{ objectKey: string }>('fa-sync:replace-deal-logo', dealId, localFileId),
    importLogos: () => invoke<import('../shared/fa-sync').FaLogoImportSummary>('fa-sync:import-logos'),
    ownership: (options?: { quiet?: boolean }) => options?.quiet
      ? invokeQuietly<import('../shared/sources').FaDataOwnership>('fa-sync:ownership')
      : invoke<import('../shared/sources').FaDataOwnership>('fa-sync:ownership'),
    ownershipAfterSync: (options?: { quiet?: boolean }) => options?.quiet
      ? invokeQuietly<import('../shared/sources').FaDataOwnership>('fa-sync:ownership-after-sync')
      : invoke<import('../shared/sources').FaDataOwnership>('fa-sync:ownership-after-sync'),
    claimOwnership: (userId: string) => invoke<import('../shared/sources').FaDataOwnership>('fa-sync:claim-ownership', userId),
    onOwnershipChanged: (listener: (ownership: import('../shared/sources').FaDataOwnership) => void) => {
      const handle = (_event: Electron.IpcRendererEvent, ownership: import('../shared/sources').FaDataOwnership) => listener(ownership)
      ipcRenderer.on('fa-sync:ownership-changed', handle)
      return () => ipcRenderer.removeListener('fa-sync:ownership-changed', handle)
    },
  },
  faTeam: {
    members: () => invoke<import('../shared/fa-team').FaTeamMember[]>('fa-team:members'),
    invite: (input: import('../shared/fa-team').FaTeamInviteInput) => invoke<import('../shared/fa-team').FaTeamMember>('fa-team:invite', input),
    updateProfile: (userId: string, patch: import('../shared/fa-team').FaTeamProfilePatch) => invoke<import('../shared/fa-team').FaTeamMember>('fa-team:update-profile', userId, patch),
    changeRole: (userId: string, role: import('../shared/fa-team').FaTeamRole) => invoke<import('../shared/fa-team').FaTeamMember>('fa-team:change-role', userId, role),
    offboard: (userId: string, input: import('../shared/fa-team').FaTeamOffboardInput) => invoke<import('../shared/fa-team').FaTeamMember>('fa-team:offboard', userId, input),
    reactivate: (userId: string) => invoke<import('../shared/fa-team').FaTeamMember>('fa-team:reactivate', userId),
  },
  faMeeting: {
    brief: (eventId: string) => invokeFaMeeting('fa-meeting:brief', eventId),
    refreshBrief: (eventId: string) => invokeFaMeeting('fa-meeting:brief-refresh', eventId),
    refreshBriefReport: (eventId: string) => invokeFaMeeting('fa-meeting:brief-report-refresh', eventId),
    exportBrief: (eventId: string, options: { pdf: boolean }) => invokeFaMeeting('fa-meeting:brief-export', eventId, options),
    inboxItem: (itemId: string) => invokeFaMeeting('fa-meeting:inbox-item', itemId),
    confirmInbox: (itemId: string, input?: { selection?: FaMeetingConfirmInput; link?: FaMeetingLinkInput }) =>
      invokeFaMeeting<{ id: string; status: string }>('fa-meeting:confirm', itemId, input),
    rejectInbox: (itemId: string) => invokeFaMeeting<{ id: string; status: string }>('fa-meeting:reject', itemId),
    importMeeting: (input: { text: string; dealId?: string | null }) => invokeFaMeeting('fa-meeting:import', input),
    projectMeetings: (dealId: string) => invokeFaMeeting('fa-meeting:project-meetings', dealId),
    status: () => invokeFaMeeting('fa-meeting:status'),
  } satisfies FaMeetingApi,
  contextRooms: {
    list: () => invokeQuietly('context-rooms:list'),
    create: (input: CreateContextRoomInput) => invokeQuietly('context-rooms:create', input),
    syncSnapshot: (input: SaveContextRoomSnapshotInput) =>
      invokeQuietly('context-rooms:sync-snapshot', input),
    checkDuplicates: (input: RoomDuplicateCheckInput) => invokeQuietly('context-rooms:check-duplicates', input),
    listDuplicateCandidates: (status?: RoomDuplicateCandidateStatus) =>
      invokeQuietly('context-rooms:list-duplicate-candidates', status),
    updateDuplicateCandidate: (id: string, status: 'related' | 'distinct') =>
      invokeQuietly('context-rooms:update-duplicate-candidate', id, status),
    previewMerge: (sourceAId: string, sourceBId: string) =>
      invokeQuietly('context-rooms:preview-merge', sourceAId, sourceBId),
    startMerge: (input: { sourceAId: string; sourceBId: string; title: string; kind?: string; previewHash: string; idempotencyKey: string; wait?: boolean }) =>
      invokeQuietly('context-rooms:start-merge', input),
    suggestMergeNames: (input: { sourceAId: string; sourceBId: string; responseLanguage?: string }) =>
      invokeQuietly('context-rooms:suggest-merge-names', input),
    checkRoomDuplicates: (roomId: string) => invokeQuietly('context-rooms:check-room-duplicates', roomId),
    getMergeOperation: (id: string) => invokeQuietly('context-rooms:get-merge-operation', id),
    retryMerge: (id: string) => invokeQuietly('context-rooms:retry-merge', id),
    cancelMerge: (id: string) => invokeQuietly('context-rooms:cancel-merge', id),
    dispatchSelectionRewrite: (input: RoomAgentSelectionRewriteInput) =>
      invokeQuietly('context-rooms:dispatch-selection-rewrite', input),
    getSubagentInvocation: (invocationId: string) =>
      invokeQuietly('context-rooms:get-subagent-invocation', invocationId),
    cancelSubagentInvocation: (invocationId: string) =>
      invokeQuietly('context-rooms:cancel-subagent-invocation', invocationId),
    listRunSubagentInvocations: (rootRunId: string) =>
      invokeQuietly('context-rooms:list-run-subagent-invocations', rootRunId),
    listSubagentInvocationEvents: (invocationId: string, afterSeq = 0) =>
      invokeQuietly('context-rooms:list-subagent-invocation-events', invocationId, afterSeq),
    refreshBrief: (roomId: string) => invokeQuietly('context-rooms:refresh-brief', roomId),
    promoteMemoryItem: (roomId: string, itemId: string) =>
      invokeQuietly('context-rooms:promote-memory-item', roomId, itemId),
    overview: (roomId: string) => invokeQuietly('context-rooms:overview', roomId),
    refreshOverview: (roomId: string) => invokeQuietly('context-rooms:refresh-overview', roomId),
    listMails: (roomId: string) => invokeQuietly('context-rooms:list-mails', roomId),
    readMail: (roomId: string, sourceId: string) => invokeQuietly('context-rooms:read-mail', roomId, sourceId),
    roomEntities: (roomId: string) => invokeQuietly('context-rooms:room-entities', roomId),
    completeLocalAction: (roomId: string, actionId: string, completed?: boolean) =>
      invokeQuietly('context-rooms:complete-local-action', roomId, actionId, completed),
  },
  account: {
    status: (options) => options?.quiet ? invokeQuietly('account:status', false) : invoke('account:status', true),
    devices: (options) => options?.quiet ? invokeQuietly('account:devices') : invoke('account:devices'),
    login: (input) => invoke('account:login', input),
    changePassword: (input) => invoke('account:change-password', input),
    validateInvitationCode: (invitationCode) => invokeQuietly('account:invitation-code-validate', invitationCode),
    redeemInvitationCode: (invitationCode) => invokeQuietly('account:invitation-code-redeem', invitationCode),
    loginWithOidc: (provider, invitationCode) => invoke('account:oidc-login', { provider, invitationCode }),
    cancelOidcLogin: () => invoke('account:oidc-cancel'),
    logout: () => invoke('account:logout'),
    keyringStatus: (options) => options?.quiet ? invokeQuietly('account:keyring-status') : invoke('account:keyring-status'),
    createPairingSession: () => invoke('account:create-pairing-session'),
    getPairingSession: (id, options) => options?.quiet ? invokeQuietly('account:get-pairing-session', id) : invoke('account:get-pairing-session', id),
    approvePairingSession: (id) => invoke('account:approve-pairing-session', id),
    // 扫码登录：renderer 不传 token，只传可选 session id；桌面交换凭证不离开主进程。
    createQrLoginSession: () => invoke('account:qr-login-create'),
    getQrLoginStatus: (sessionId?: string) => invokeQuietly('account:qr-login-status', sessionId),
    exchangeQrLoginSession: (sessionId?: string) => invoke('account:qr-login-exchange', sessionId),
    cancelQrLoginSession: (sessionId?: string) => invoke('account:qr-login-cancel', sessionId),
    replaceDeviceAdmission: (input: { admissionToken: string; replaceDeviceId: string }) => invoke('account:device-admission-replace', input),
    dismissDeviceAdmission: () => invoke('account:device-admission-dismiss'),
    onAdmissionRequired: (listener: (status: CloudAccountStatus) => void) => {
      const handle = (_event: Electron.IpcRendererEvent, status: CloudAccountStatus) => listener(status)
      ipcRenderer.on('account:admission-required', handle)
      return () => ipcRenderer.removeListener('account:admission-required', handle)
    },
  },
  aiRelay: {
    status: () => invokeQuietly('ai-relay:status'),
    verdict: () => invokeQuietly('ai-relay:verdict'),
    onEvent: (listener: (event: { type: AiRelayKeeperEventType }) => void) => {
      const handle = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const eventType = value && typeof value === 'object' ? (value as { type?: unknown }).type : null
        if (eventType !== 'quota-exhausted' && eventType !== 'session-activated') return
        listener({ type: eventType })
      }
      for (const channel of ['ai-relay:quota-exhausted', 'ai-relay:session-activated']) {
        ipcRenderer.on(channel, handle)
      }
      return () => {
        for (const channel of ['ai-relay:quota-exhausted', 'ai-relay:session-activated']) {
          ipcRenderer.removeListener(channel, handle)
        }
      }
    },
  },
  notifications: {
    preferences: () => invokeQuietly('notifications:preferences'),
    updatePreferences: (input) => invoke('notifications:update-preferences', input),
    cloudSessions: (deviceId) => invokeQuietly('notifications:cloud-sessions', deviceId),
    cloudMessages: (deviceId, sessionId, before) => invokeQuietly('notifications:cloud-messages', deviceId, sessionId, before),
    onOpenTarget: (listener) => {
      const handle = (_event: Electron.IpcRendererEvent, target: Parameters<typeof listener>[0]) => listener(target)
      ipcRenderer.on('notifications:open-target', handle)
      ipcRenderer.send('notifications:renderer-ready')
      return () => ipcRenderer.removeListener('notifications:open-target', handle)
    },
  },
  runtimeConfig: {
    get: () => invoke('runtime-config:get'),
    saveUser: (input: unknown) => invoke('runtime-config:save-user', input),
    clearUser: () => invoke('runtime-config:clear-user'),
    relayReady: () => invoke('runtime-config:relay-ready'),
    selectSource: (source: 'user' | 'default') => invoke('runtime-config:select-source', source),
    test: () => invoke('runtime-config:test'),
  },
  asr: {
    requestMicrophoneAccess: () => invoke('asr:request-microphone-access'),
    getMicrophoneAccessStatus: () => invoke('asr:get-microphone-access-status'),
    openMicrophoneSettings: () => invoke('asr:open-microphone-settings'),
    openSystemAudioSettings: () => invoke('asr:open-system-audio-settings'),
    beginRecording: (mimeType) => invoke('asr:begin-recording', mimeType),
    appendRecording: (id, chunk) => invoke('asr:append-recording', id, chunk),
    uploadRecordingSegment: (id, index, chunk, durationMs, meta) => invoke('asr:upload-recording-segment', id, index, chunk, durationMs, meta),
    onSegmentTranscription: (listener) => {
      const handle = (_event: Electron.IpcRendererEvent, value: unknown) => {
        if (!value || typeof value !== 'object') return
        const candidate = value as { recordingId?: unknown; index?: unknown; result?: unknown }
        if (typeof candidate.recordingId !== 'string' || typeof candidate.index !== 'number' || !candidate.result) return
        listener(candidate as { recordingId: string; index: number; result: AsrResult })
      }
      ipcRenderer.on('asr:segment-transcribed', handle)
      return () => ipcRenderer.removeListener('asr:segment-transcribed', handle)
    },
    finishRecording: (id) => invoke('asr:finish-recording', id),
    cancelRecording: (id) => invoke('asr:cancel-recording', id),
    createJob: (input) => invoke('asr:create-job', input),
    getJob: (id) => invoke('asr:get-job', id),
    renameSpeaker: (jobId, speakerId, name) => invoke('asr:rename-speaker', jobId, speakerId, name),
  },
  privateAudio: {
    list: (cursor?: number) => invoke('private-audio:list', cursor ?? 0),
    download: (assetId: string, outputPath: string) => invoke('private-audio:download', assetId, outputPath),
    read: (assetId: string) => invoke('private-audio:read', assetId),
  },
  transcriptions: {
    syncPrivate: (options) => options?.quiet ? invokeQuietly('transcription:sync-private') : invoke('transcription:sync-private'),
    onSyncCompleted: (listener) => {
      const handle = (_event: Electron.IpcRendererEvent, value: unknown) => {
        if (!value || typeof value !== 'object' || typeof (value as { completedAt?: unknown }).completedAt !== 'string') return
        listener(value as { completedAt: string })
      }
      ipcRenderer.on('transcription:sync-completed', handle)
      return () => ipcRenderer.removeListener('transcription:sync-completed', handle)
    },
    listPrivate: () => invoke('transcription:list-private'),
    listTags: () => invoke('transcription:list-tags'),
    replaceSummaryTags: (summaryRecordId, tags) => invoke('transcription:replace-summary-tags', summaryRecordId, tags),
    renameTag: (tagId, label) => invoke('transcription:rename-tag', tagId, label),
    mergeTag: (targetTagId, sourceTagId) => invoke('transcription:merge-tag', targetTagId, sourceTagId),
  },
  search: {
    invoke: (request: SearchRequestDto): Promise<SearchPageDto> => invoke('search:invoke', request),
    status: (): Promise<SearchScopeDto> => invoke('search:status'),
    prioritize: (itemType: SearchItemType, refId: string): Promise<{ ok: boolean }> =>
      invoke('search:prioritize', itemType, refId),
    messageContext: (messageId: string, before?: number, after?: number): Promise<SearchMessageContextDto> =>
      invoke('search:message-context', messageId, before, after),
  },
  memory: {
    overview: () => invoke('memory:overview'),
    startOnboarding: (input: MemoryOnboardingInput) => invoke('memory:onboarding:start', input),
    /** 引导结束通知（fire-and-forget）：解除主进程云端同步延迟。 */
    onboardingFinished: () => { ipcRenderer.send('memory:onboarding-finished') },
    listAtomic: (options: MemoryAtomicListOptions) => invoke('memory:list-atomic', options),
    listRoomMemories: (roomId: string): Promise<MemoryRoomMemoriesPageDto> =>
      invoke('memory:list-room-memories', roomId),
    searchAtomic: (query: string, limit?: number) => invoke('memory:search-atomic', query, limit),
    updateAtomic: (id: string, content: string, background?: string) =>
      invoke('memory:update-atomic', id, content, background),
    deleteAtomic: (ids: string[]) => invoke('memory:delete-atomic', ids),
    /** 指派/清除原子记忆的 Room 归属（roomId=null 清除）；snapshot 为绑定时的记忆快照。 */
    setAtomicRoom: (
      id: string,
      roomId: string | null,
      snapshot?: { content: string; type: string; memoryUpdatedAt: string },
    ) => invoke('memory:set-atomic-room', id, roomId, snapshot),
    listScenarios: (pathPrefix?: string) => invoke('memory:list-scenarios', pathPrefix),
    readScenario: (path: string) => invoke('memory:read-scenario', path),
    readCore: () => invoke('memory:read-core'),
    writeCore: (content: string) => invoke('memory:write-core', content),
    listConversations: (options: MemoryConversationListOptions) =>
      invoke('memory:list-conversations', options),
    searchConversations: (query: string, limit?: number, sessionId?: string) =>
      invoke('memory:search-conversations', query, limit, sessionId),
    deleteConversations: (target: { sessionIds?: string[]; messageIds?: string[] }) =>
      invoke('memory:delete-conversations', target),
    importMarkdown: (input: { title: string; markdown: string; filename?: string }) =>
      invoke('memory:import-markdown', input),
    pickMarkdownFiles: () => invoke('memory:pick-markdown-files'),
    listDocuments: (limit?: number, offset?: number) =>
      invoke('memory:documents:list', limit, offset),
    getDocument: (id: string) => invoke('memory:documents:get', id),
    deleteDocument: (id: string) => invoke('memory:documents:delete', id),
    atomicProvenance: (id: string) => invoke('memory:atomic-provenance', id),
    captureDocumentRewrite: (input: MemoryDocumentRewriteInput) =>
      invoke('memory:capture-document-rewrite', input),
  },
  reality: {
    // 列表由 RealityPage 常驻轮询（每 15s，且页面隐藏时也在跑）：走静默通道，
    // 失败由页面内联展示，不得触发全局错误弹窗（issue #181）。
    listEvents: (filters) => invokeQuietly('reality:list-events', filters),
    getEvent: (id) => invoke('reality:get-event', id),
    createEvent: (input) => invoke('reality:create-event', input),
    finishCapture: (id, input) => invoke('reality:finish-capture', id, input),
    updateTranscript: (id, input) => invoke('reality:update-transcript', id, input),
    addMarker: (id, input) => invoke('reality:add-marker', id, input),
    setImportant: (id, important) => invoke('reality:set-important', id, important),
    confirm: (id) => invoke('reality:confirm', id),
    discard: (id) => invoke('reality:discard', id),
    fail: (id, error) => invoke('reality:fail', id, error),
    readAudio: (id) => invoke('reality:read-audio', id),
    exportTranscript: (input) => invoke('reality:export-transcript', input),
    subscribe: () => invoke('reality:subscribe'),
    unsubscribe: () => invoke('reality:unsubscribe'),
    onEvent: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof listener>[0]) => {
        listener(frame)
      }
      ipcRenderer.on('reality:event', handleEvent)
      return () => ipcRenderer.removeListener('reality:event', handleEvent)
    },
  },
  agent: {
    discoverLocalAgents: () => invokeQuietly('agent:discover-local-agents'),
    checkLocalAgentAdapters: (agentIds: string[]) => invokeQuietly('agent:check-local-agent-adapters', agentIds),
    installLocalAgentAdapter: (agentId: string) => invoke('agent:install-local-agent-adapter', agentId),
    importLocalAgentHistory: (agentId: string) => invoke('agent:import-local-agent-history', agentId),
    bindLocalAgentWorkspace: (agentId: string, sessionId: string) => invoke('agent:bind-local-agent-workspace', agentId, sessionId),
    getStatus: () => invokeQuietly('agent:get-status'),
    getUsage: (range) => invoke('agent:get-usage', range),
    listSessions: (pageLabel, roomId) => invoke('agent:list-sessions', pageLabel, roomId),
    createSession: (input) => invoke('agent:create-session', input),
    createSessionLink: (input) => invoke('agent:create-session-link', input),
    listSessionLinks: (sessionId) => invoke('agent:list-session-links', sessionId),
    markSessionLinkReturned: (linkId) => invoke('agent:mark-session-link-returned', linkId),
    updateSession: (sessionId, input) => invoke('agent:update-session', sessionId, input),
    generateSessionTitle: (input) => invoke('agent:generate-session-title', input),
    // 建议是后台锦上添花：网关刚起、SaaS 登录后的模型配置还没到，这里会短暂不可用，
    // 调用方自己会重试。失败不进全局错误 toast，否则一启动就弹"请求未完成"。
    suggestConversationPrompt: (input) => invokeQuietly('agent:suggest-conversation-prompt', input),
    suggestStarterPrompts: (input) => invokeQuietly('agent:suggest-starter-prompts', input),
    deleteSession: (sessionId) => invoke('agent:delete-session', sessionId),
    getSession: (sessionId) => invoke('agent:get-session', sessionId),
    getEvents: (sessionId, runId, afterSeq) =>
      invoke('agent:get-events', sessionId, runId, afterSeq),
    getLocalAgentDispatch: (sessionId, taskId) =>
      invoke('agent:get-local-agent-dispatch', sessionId, taskId),
    startRun: (sessionId, input) => invoke('agent:start-run', sessionId, input),
    submitPendingIntent: (intentId, input) =>
      invokeQuietly('agent:submit-pending-intent', intentId, input),
    cancelRun: (runId) => invoke('agent:cancel-run', runId),
    resolveApproval: (approvalId, decision, feedback) => invoke('agent:resolve-approval', approvalId, decision, feedback),
    getPermissionMode: (sessionId) => invoke('agent:get-permission-mode', sessionId),
    setPermissionMode: (sessionId, mode) => invoke('agent:set-permission-mode', sessionId, mode),
    subscribe: (sessionId) => invoke('agent:subscribe', sessionId),
    unsubscribe: (sessionId) => invoke('agent:unsubscribe', sessionId),
    onEvent: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof listener>[0]) => {
        listener(frame)
      }
      ipcRenderer.on('agent:event', handleEvent)
      return () => ipcRenderer.removeListener('agent:event', handleEvent)
    },
  },
  cursorCompletionAgent: {
    createSession: (input) => invokeQuietly('cursor-completion-agent:create-session', input),
    deleteSession: (sessionId) =>
      invokeQuietly('cursor-completion-agent:delete-session', sessionId),
    getEvents: (sessionId, runId, afterSeq) =>
      invokeQuietly('cursor-completion-agent:get-events', sessionId, runId, afterSeq),
    startRun: (sessionId, input) =>
      invokeQuietly('cursor-completion-agent:start-run', sessionId, input),
    cancelRun: (runId) => invokeQuietly('cursor-completion-agent:cancel-run', runId),
    subscribe: (sessionId) => invokeQuietly('cursor-completion-agent:subscribe', sessionId),
    unsubscribe: () => invokeQuietly('cursor-completion-agent:unsubscribe'),
    onEvent: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof listener>[0]) => {
        listener(frame)
      }
      ipcRenderer.on('cursor-completion-agent:event', handleEvent)
      return () => ipcRenderer.removeListener('cursor-completion-agent:event', handleEvent)
    },
  },
  documents: {
    list: (roomId) => invoke('documents:list', roomId),
    listTrash: (roomId) => invoke('documents:list-trash', roomId),
    get: (documentId) => invoke('documents:get', documentId),
    listBlocks: (documentId) => invoke('documents:list-blocks', documentId),
    listBlockBacklinks: (documentId, blockId) => invoke('documents:list-block-backlinks', documentId, blockId),
    listVersions: (documentId, options) => invoke('documents:list-versions', documentId, options),
    getVersionSnapshot: (documentId, version) => invoke('documents:get-version-snapshot', documentId, version),
    getDiff: (documentId, fromVersion, toVersion) => invoke('documents:get-diff', documentId, fromVersion, toVersion),
    versionChangeSummary: (documentId, version) => invoke('documents:version-change-summary', documentId, version),
    listDocumentComments: (documentId) => invoke('documents:list-document-comments', documentId),
    createDocumentComment: (documentId, input) => invoke('documents:create-document-comment', documentId, input),
    resolveDocumentComment: (documentId, commentId, resolved) => invoke('documents:resolve-document-comment', documentId, commentId, resolved),
    deleteDocumentComment: (documentId, commentId) => invoke('documents:delete-document-comment', documentId, commentId),
    getOverview: (documentId) => invoke('documents:get-overview', documentId),
    generateOverview: (documentId) => invoke('documents:generate-overview', documentId),
    getSectionPreview: (documentId, input) => invoke('documents:get-section-preview', documentId, input),
    restoreVersion: (documentId, version, baseVersion) =>
      invoke('documents:restore-version', documentId, version, baseVersion),
    resolveBlockReferences: (input) => invoke('documents:resolve-block-references', input),
    listOperations: (filters) => invokeQuietly('documents:list-operations', filters),
    startOperation: (input) => invokeQuietly('documents:start-operation', input),
    getOperation: (operationId, context) => invokeQuietly('documents:get-operation', operationId, context),
    executeOperationCommand: (operationId, input) =>
      invokeQuietly('documents:execute-operation-command', operationId, input),
    storeImage: (documentId, input) => invoke('documents:store-image', documentId, input),
    import: (input) => invoke('documents:import', input),
    save: (documentId, input) => invoke('documents:save', documentId, input),
    delete: (documentId) => invoke('documents:delete', documentId),
    move: (documentId, fromRoomId, roomId) => invoke('documents:move', documentId, fromRoomId, roomId),
    moveMany: (documentIds, fromRoomId, roomId) => invoke('documents:move-many', documentIds, fromRoomId, roomId),
    restore: (documentId) => invoke('documents:restore', documentId),
    deletePermanently: (documentId) => invoke('documents:delete-permanently', documentId),
    emptyTrash: (roomId) => invoke('documents:empty-trash', roomId),
    exportPdf: (input) => invoke('documents:export-pdf', input),
    subscribe: (roomId) => invoke('documents:subscribe', roomId),
    unsubscribe: (roomId) => invoke('documents:unsubscribe', roomId),
    onEvent: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, frame: Parameters<typeof listener>[0]) => {
        listener(frame)
      }
      ipcRenderer.on('documents:event', handleEvent)
      return () => ipcRenderer.removeListener('documents:event', handleEvent)
    },
    onOperationChanged: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, operationId: string) => {
        listener(operationId)
      }
      ipcRenderer.on('documents:operation-changed', handleEvent)
      return () => ipcRenderer.removeListener('documents:operation-changed', handleEvent)
    },
    onReady: (listener) => {
      const handleEvent = (_event: Electron.IpcRendererEvent, roomId: string) => {
        listener(roomId)
      }
      ipcRenderer.on('documents:ready', handleEvent)
      return () => ipcRenderer.removeListener('documents:ready', handleEvent)
    },
  },
  sources: {
    list: () => invoke('sources:list'),
    listFiles: (id) => invoke('sources:list-files', id),
    listEvidence: (id, fileId) => invoke('sources:list-evidence', id, fileId),
    previewFile: (id, fileId) => invoke('sources:preview-file', id, fileId),
    searchEvidence: (query, id) => invoke('sources:search-evidence', query, id),
    onChanged: (listener) => {
      const handleChanged = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]) => {
        listener(payload)
      }
      ipcRenderer.on('sources:changed', handleChanged)
      return () => ipcRenderer.removeListener('sources:changed', handleChanged)
    },
    showFile: (id, fileId) => invoke('sources:show-file', id, fileId),
    addLocalFolder: () => invoke('sources:add-local-folder'),
    listDefaultLocalFolders: () => invoke('sources:list-default-local-folders'),
    connectDefaultLocalFolders: (folders) => invoke('sources:connect-default-local-folders', folders),
    addGitHub: (input) => invoke('sources:add-github', input),
    addGoogleDocs: (input) => invoke('sources:add-google-docs', input),
    addNotion: (input) => invoke('sources:add-notion', input),
    sync: (id) => invoke('sources:sync', id),
    setPaused: (id, paused) => invoke('sources:set-paused', id, paused),
    disconnect: (id, deleteLocalData) =>
      invoke('sources:disconnect', id, deleteLocalData),
  },
  obsidian: {
    discover: () => invoke('obsidian:discover'),
    pickCandidate: () => invoke('obsidian:pick-candidate'),
    importCandidate: (candidateId, target) => invoke('obsidian:import-candidate', candidateId, target),
    list: () => invoke('obsidian:list'),
    tree: (vaultId) => invoke('obsidian:tree', vaultId),
    readNote: (vaultId, resourceId) => invoke('obsidian:read-note', vaultId, resourceId),
    saveNote: (vaultId, resourceId, markdown, expectedSourceHash) =>
      invoke('obsidian:save-note', vaultId, resourceId, markdown, expectedSourceHash),
    createNote: (vaultId, relativePath, markdown) =>
      invoke('obsidian:create-note', vaultId, relativePath, markdown),
    moveNote: (vaultId, resourceId, relativePath, expectedSourceHash) =>
      invoke('obsidian:move-note', vaultId, resourceId, relativePath, expectedSourceHash),
    trashNote: (vaultId, resourceId, expectedSourceHash) =>
      invoke('obsidian:trash-note', vaultId, resourceId, expectedSourceHash),
    addAttachment: (vaultId, noteRelativePath) =>
      invoke('obsidian:add-attachment', vaultId, noteRelativePath),
    rescan: (vaultId) => invoke('obsidian:rescan', vaultId),
    disconnect: (vaultId) => invoke('obsidian:disconnect', vaultId),
    onChanged: (listener) => {
      const handleChanged = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]) => listener(payload)
      ipcRenderer.on('obsidian:changed', handleChanged)
      return () => ipcRenderer.removeListener('obsidian:changed', handleChanged)
    },
    onDiscoveryChanged: (listener) => {
      const handleChanged = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof listener>[0]) => listener(payload)
      ipcRenderer.on('obsidian:discovery-changed', handleChanged)
      return () => ipcRenderer.removeListener('obsidian:discovery-changed', handleChanged)
    },
  },
  knowledge: {
    listRooms: (origin) => invoke('knowledge:rooms:list', origin),
    getRoomContext: (roomId) => invoke('knowledge:rooms:context', roomId),
    upsertRoom: (input) => invoke('knowledge:rooms:upsert', input),
    deleteRoom: (roomId) => invoke('knowledge:rooms:delete', roomId),
    getRoomGraph: (visibility) => invoke('knowledge:room-graph:get', visibility),
    getRoomRelations: (roomId, visibility) => invoke('knowledge:room-relations:list', roomId, visibility),
    getRoomRelationEvidence: (relationId, offset, limit) =>
      invoke('knowledge:room-relations:evidence', relationId, offset, limit),
    createRoomRelation: (input) => invoke('knowledge:room-relations:create', input),
    updateRoomRelation: (relationId, input) => invoke('knowledge:room-relations:update', relationId, input),
    removeManualRoomRelation: (relationId) => invoke('knowledge:room-relations:remove-manual', relationId),
    listWikiPages: (roomId) => invoke('knowledge:wiki:pages', roomId),
    retryWikiBuild: (roomId) => invoke('knowledge:wiki:rebuild', roomId),
    readWikiPage: (roomId, ref) => invoke('knowledge:wiki:page-read', roomId, ref),
    listWikis: () => invoke('knowledge:wikis:list'),
    getWikiGraph: (roomId) => invoke('knowledge:wiki:graph', roomId),
  listEntities: (status: KnowledgeEntityStatus) => invoke('knowledge:entities:list', status),
    getEntity: (entityId: string) => invoke('knowledge:entities:get', entityId),
  promoteEntity: (entityId: string, options?: { forceNew?: boolean }) => invoke('knowledge:entities:promote', entityId, options),
    promoteEntities: (entityIds: string[]) => invoke('knowledge:entities:promote-batch', entityIds),
    suppressEntity: (entityId: string) => invoke('knowledge:entities:suppress', entityId),
    suppressEntities: (entityIds: string[]) => invoke('knowledge:entities:suppress-batch', entityIds),
    restoreSuppressedEntity: (entityId: string) => invoke('knowledge:entities:restore', entityId),
    mergeEntity: (fromId: string, targetId: string) => invoke('knowledge:entities:merge', fromId, targetId),
    listUnmatched: () => invoke('knowledge:unmatched:list'),
    retryUnmatched: (decisionIds?: string[]) => invoke('knowledge:unmatched:retry', decisionIds),
    ignoreUnmatched: (decisionIds: string[]) => invoke('knowledge:unmatched:ignore', decisionIds),
    listRules: (): Promise<{ items: import('../shared/knowledge').KnowledgeRuleDto[] }> =>
      invoke('knowledge:rules:list'),
    deleteRule: (ruleId: string) => invoke('knowledge:rules:delete', ruleId),
    attachDoc: (sourceKind: string, sourceId: string, input: KnowledgeAttachInput) =>
      invoke('knowledge:docs:attach', sourceKind, sourceId, input),
    listRecentDecisions: (limit) => invoke('knowledge:decisions:list', limit),
    routeStatus: (sourceIds) => invoke('knowledge:route:status', sourceIds),
    proposeRooms: (input: { description: string; fileEntryIds: string[] }) =>
      invoke('knowledge:rooms:propose', input),
    emergence: (roomId: string, request: import('../shared/knowledge').EmergenceRequest) =>
      invoke('knowledge:rooms:emergence', roomId, request),
    getRouteMindmap: (roomId: string, query: { documentId: string; requestVersion: number }) =>
      invoke('knowledge:rooms:route-mindmap', roomId, query),
    routeMindmapAction: (roomId: string, input: import('../shared/knowledge').RouteMindmapActionInput) =>
      invoke('knowledge:rooms:route-mindmap-action', roomId, input),
    revertDecision: (decisionId) => invoke('knowledge:route:revert', decisionId),
    getPreferences: (): Promise<import('../shared/knowledge').KnowledgePreferencesDto> =>
      invoke('knowledge:preferences:get'),
    updatePreferenceContent: (content: string): Promise<import('../shared/knowledge').KnowledgePreferencesDto> =>
      invoke('knowledge:preferences:user-content', content),
    updatePreferenceSettings: (input: { learningEnabled?: boolean; injectionEnabled?: boolean }): Promise<import('../shared/knowledge').KnowledgePreferencesDto> =>
      invoke('knowledge:preferences:settings', input),
    refreshPreferences: (): Promise<import('../shared/knowledge').KnowledgePreferencesDto> =>
      invoke('knowledge:preferences:refresh'),
    listRoomFiles: (roomId: string) => invoke('knowledge:files:list', roomId),
    readFileMarkdown: (fileId: string) => invoke('knowledge:files:markdown', fileId),
    revealFile: (fileId: string) => invoke('knowledge:files:reveal', fileId),
    openFile: (fileId: string) => invoke('knowledge:files:open', fileId),
  },
  files: {
    list: (limit?: number, offset?: number) => invoke('files:list', limit, offset),
    catalogEntry: (fileId: string) => invoke('files:catalog-entry', fileId),
    listClipCaptures: (input) => invoke('files:clipper-captures:list', input),
    setClipCaptureFavorite: (captureId, favorite) => invoke('files:clipper-captures:favorite', captureId, favorite),
    getClipCaptureDetail: (captureId: string) => invoke('files:clipper-captures:detail', captureId),
    get: (fileId: string) => invoke('files:get', fileId),
    readMarkdown: (fileId: string, options?: { waitMs?: number; pollMs?: number }) =>
      invoke('files:read-markdown', fileId, options),
    readDataUrl: (fileId: string) => invokeQuietly('files:read-data-url', fileId),
    getClipCapture: (fileId: string) => invoke('files:clipper-capture:get', fileId),
    rename: (fileId: string, displayName: string) => invoke('files:rename', fileId, displayName),
    pinClusterTitle: (clusterId: string, sharedTitle: string) =>
      invoke('files:pin-cluster-title', clusterId, sharedTitle),
    delete: (fileId: string) => invoke('files:delete', fileId),
    reveal: (fileId: string) => invoke('files:reveal', fileId),
    exportReveal: (fileId: string, originalName: string) =>
      invoke('files:export-reveal', fileId, originalName),
    openOriginal: (
      fileId: string,
      originalName?: string,
      contentHash?: string,
      options?: { editable?: boolean; roomId?: string; external?: boolean },
    ) =>
      invoke('files:open-original', fileId, originalName, contentHash, options),
    pickAndImport: (options?: { pipelines?: IngestPipelines; roomId?: string; extensions?: string[] }) =>
      invoke('files:pick-and-import', options),
    /** 仅选择：返回文件/文件夹路径，不导入（创建 Room 弹窗暂存用）。 */
    pickPaths: () => invoke<string[]>('files:pick-paths'),
    /** 提交后的一次性导入：把暂存路径交给统一导入链路。 */
    importPaths: (paths: string[], options?: { pipelines?: IngestPipelines; roomId?: string }) =>
      invoke('files:import-paths-once', paths, options),
    importDropped: (files: File[], options?: { pipelines?: IngestPipelines; roomId?: string }) => {
      const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
      return invoke('files:import-paths-once', paths, options)
    },
    importArtifacts: (files: File[], roomId: string) => {
      const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
      return invoke('files:import-artifacts', paths, roomId)
    },
    importAgentAttachments: (files: File[]) => {
      const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
      return invoke('files:import-agent-attachments', paths)
    },
    onImportProgress: (listener) => {
      const handleProgress = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => listener(progress)
      ipcRenderer.on('files:import-progress', handleProgress)
      return () => ipcRenderer.removeListener('files:import-progress', handleProgress)
    },
    cancelImport: (batchId?: string) => invoke('files:cancel-import', batchId),
    listHighRiskReviews: () => invoke('files:high-risk-reviews:list'),
    resolveHighRiskReview: (id: string, accepted: boolean) =>
      invoke('files:high-risk-reviews:resolve', id, accepted),
    onHighRiskReviewsChanged: (listener) => {
      const handleChanged = () => listener()
      ipcRenderer.on('files:high-risk-reviews:changed', handleChanged)
      return () => ipcRenderer.removeListener('files:high-risk-reviews:changed', handleChanged)
    },
  },
  thesisFormat: {
    listCards: (roomId: string): Promise<Array<{
      id: string
      sourceName: string
      sourceFileEntryId: string | null
      updatedAt: string
      card: Record<string, unknown>
    }>> => invoke('thesis-format:cards:list', roomId),
    setFromLibrary: (roomId: string, fileEntryId: string) =>
      invoke('thesis-format:parse:library', roomId, fileEntryId),
    pickAndSet: (roomId: string, options?: { wordOnly?: boolean }): Promise<{ canceled: boolean; cardId: string; sourceName: string; factGaps?: string[] }> =>
      invoke('thesis-format:parse:pick', roomId, options),
    /** 工作台拖拽上传：直接把字节交给网关解析成格式卡（不落盘、不进文件库）。 */
    parseUpload: (roomId: string, name: string, bytes: ArrayBuffer) =>
      invoke('thesis-format:parse:upload', roomId, name, bytes),
    /** 彻底删除模版：模版文件 + 格式卡（先删文件含 Room 成员引用级联，再删卡）。 */
    deleteTemplate: (roomId: string, cardId: string) =>
      invoke('thesis-format:template:delete', roomId, cardId),
    reformat: (
      roomId: string,
      fileEntryId: string,
      cardId?: string,
      options?: {
        keepLogo?: boolean
        keepHeaderFooter?: boolean
        headingMapping?: { chapter?: number; section?: number; subsection?: number }
      },
    ) => invoke('thesis-format:reformat', roomId, fileEntryId, cardId, options),
    /** 任务化排版：立即返回 jobId，用 reformatStatus 轮询阶段进度。 */
    reformatStart: (
      roomId: string,
      fileEntryId: string,
      cardId?: string,
      options?: {
        keepLogo?: boolean
        keepHeaderFooter?: boolean
        headingMapping?: { chapter?: number; section?: number; subsection?: number }
      },
    ) => invoke('thesis-format:reformat:start', roomId, fileEntryId, cardId, options),
    reformatStatus: (jobId: string) => invoke('thesis-format:reformat:status', jobId),
    /** 导出 PDF（LibreOffice）；本机未安装时返回 { unavailable: true }。 */
    exportPdf: (roomId: string, fileEntryId: string) =>
      invoke('thesis-format:export:pdf', fileEntryId),
    removeCard: (roomId: string, cardId: string) =>
      invoke('thesis-format:cards:remove', roomId, cardId),
    onCardChanged: (listener: () => void) => {
      const handler = () => listener()
      ipcRenderer.on('thesis-format:card-changed', handler)
      return () => ipcRenderer.removeListener('thesis-format:card-changed', handler)
    },
  },
  ingest: {
    listEvents: (query: {
      limit?: number
      offset?: number
      sourceKind?: string
      sourceId?: string
    }) => invoke('ingest:events:list', query),
    getFilterRules: () => invoke('ingest:filter-rules:get'),
    updateFilterPreference: (content: string) =>
      invoke('ingest:filter-rules:update-preference', content),
    reinstateEvent: (eventId: string) => invoke('ingest:events:reinstate', eventId),
    deleteEvent: (eventId: string) => invoke('ingest:events:delete', eventId),
    getEventContent: (eventId: string) => invoke('ingest:events:content', eventId),
    getPause: () => invoke('ingest:pause:get'),
    setPause: (paused: boolean) => invoke('ingest:pause:set', paused),
  },
}

contextBridge.exposeInMainWorld('nxcore', api)
