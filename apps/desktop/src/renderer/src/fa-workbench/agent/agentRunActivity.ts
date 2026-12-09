import type {
  AgentContextUsage,
  AgentEvent,
  SubagentInvocationEvent,
  SubagentInvocationNode,
} from '@nxcore/agent-contract'
import type { Translate } from '../../i18n/LocaleContext'

export type DisplayAgentToolStatus = 'pending' | 'running' | 'completed' | 'error' | 'stopped'

export interface DisplayAgentToolCall {
  id: string
  runId: string
  name: string
  /** 适配器侧人类可读标题（ACP tool_call.title）；作为 subject 的兜底展示。 */
  title?: string
  args: Record<string, unknown>
  partialResult?: unknown
  result?: unknown
  error?: string
  status: DisplayAgentToolStatus
  startedAt: string
  completedAt?: string
}

export interface AgentActivityStep {
  id: string
  sequence: number
  tool: DisplayAgentToolCall
  beforeText: string
  afterText: string
}

export interface AgentRunActivity {
  steps: AgentActivityStep[]
  pendingAnswer: string
  finalAnswer: string
  hasTools: boolean
  completed: boolean
}

/** 时间线上的子代理行：label 即「谁调用了它」的链式名（如 Slides Planner → Slides Builder）。 */
export interface AgentSubagentStep {
  id: string
  label: string
  task: string
  status: DisplayAgentToolStatus
  startedAt: string | null
  completedAt: string | null
  errorMessage: string | null
  /** 子代理自己的上下文用量快照（context.usage；缺省=未知，不渲染圆环）。 */
  contextUsage?: AgentContextUsage | null
  /** 子代理上下文压缩中（圆环呼吸）。 */
  contextCompacting?: boolean
}

export type TimelineRow =
  | { kind: 'tool'; key: string; at: number; step: AgentActivityStep }
  | { kind: 'subagent'; key: string; at: number; subagent: AgentSubagentStep }

export interface ReducedAgentRunEvents {
  tools: DisplayAgentToolCall[]
  reasoning: string
  startedAt?: string
  completedAt?: string
  streamingContent: string
  messageStarted: boolean
  messageCompleted: boolean
  lastSequence: number
}

const terminalToolStatuses = new Set<DisplayAgentToolStatus>(['completed', 'error', 'stopped'])

export function mergeAgentToolEvent(
  tools: DisplayAgentToolCall[],
  event: AgentEvent,
): DisplayAgentToolCall[] {
  const payload = event.payload as {
    toolCallId?: unknown
    name?: unknown
    title?: unknown
    args?: unknown
    partialResult?: unknown
    result?: unknown
    message?: unknown
  }
  if (typeof payload.toolCallId !== 'string') return tools

  const existing = tools.find((tool) => tool.id === payload.toolCallId)
  if (existing && terminalToolStatuses.has(existing.status)) return tools

  const status: DisplayAgentToolStatus = event.type === 'tool.completed'
    ? 'completed'
    : event.type === 'tool.failed'
      ? 'error'
      : event.type === 'tool.requested'
        ? 'pending'
        : 'running'
  const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args)
    ? payload.args as Record<string, unknown>
    : existing?.args ?? {}
  const failureMessage = typeof payload.message === 'string'
    ? payload.message
    : typeof payload.result === 'string' ? payload.result : '工具调用失败。'
  const next: DisplayAgentToolCall = {
    id: payload.toolCallId,
    runId: event.runId,
    name: typeof payload.name === 'string' ? payload.name : existing?.name ?? 'tool',
    title: typeof payload.title === 'string' ? payload.title : existing?.title,
    args,
    partialResult: payload.partialResult !== undefined ? payload.partialResult : existing?.partialResult,
    result: payload.result !== undefined ? payload.result : existing?.result,
    error: event.type === 'tool.failed' ? failureMessage : existing?.error,
    status,
    startedAt: existing?.startedAt ?? event.occurredAt,
    completedAt: terminalToolStatuses.has(status) ? event.occurredAt : existing?.completedAt,
  }

  return existing
    ? tools.map((tool) => tool.id === next.id ? next : tool)
    : [...tools, next]
}

function isToolEvent(event: AgentEvent): boolean {
  return event.type === 'tool.requested'
    || event.type === 'tool.started'
    || event.type === 'tool.updated'
    || event.type === 'tool.completed'
    || event.type === 'tool.failed'
}

function userText(value: unknown, limit = 600): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.startsWith('{') || text.startsWith('[')) return undefined
  return text.slice(0, limit)
}

/** 时间线工具行的图标分类：由显式映射表决定，未知工具才归入 other。 */
export type AgentToolKind =
  | 'search'
  | 'memory'
  | 'file'
  | 'document'
  | 'slides'
  | 'task'
  | 'email'
  | 'calendar'
  | 'image'
  | 'command'
  | 'schema'
  | 'connector'
  | 'action'
  | 'agent'
  | 'analysis'
  | 'other'

interface AgentToolPresentation {
  kind: AgentToolKind
  /** 无翻译函数时的中文兜底（运行中, 已完成）。 */
  zh: [string, string]
  /** i18n key（运行中, 已完成）。 */
  keys: [string, string]
}

/** 时间线工具名的显式展示映射：只有这里列出的名字才使用专用文案与图标。 */
const AGENT_TOOL_PRESENTATIONS: Record<string, AgentToolPresentation> = {
  // 连接器与通用操作
  connector_apps: { kind: 'connector', zh: ['获取连接账户', '已获取连接账户'], keys: ['surface:agentExecutionTimeline.getConnectedAccounts', 'surface:agentExecutionTimeline.connectedAccountsRetrieved'] },
  connector_run: { kind: 'action', zh: ['执行连接操作', '已执行连接操作'], keys: ['surface:agentExecutionTimeline.runConnectorAction', 'surface:agentExecutionTimeline.connectorActionExecuted'] },
  connector_schema: { kind: 'schema', zh: ['查看操作要求', '已查看操作要求'], keys: ['surface:agentExecutionTimeline.viewOperationRequirements', 'surface:agentExecutionTimeline.operationRequirementsViewed'] },
  connector_search: { kind: 'search', zh: ['查找可用操作', '已查找可用操作'], keys: ['surface:agentExecutionTimeline.searchAvailableOperations', 'surface:agentExecutionTimeline.availableOperationsFound'] },
  connector_data_search: { kind: 'search', zh: ['搜索连接数据', '已搜索连接数据'], keys: ['surface:agentExecutionTimeline.searchConnectorData', 'surface:agentExecutionTimeline.connectorDataSearched'] },
  connector_record_get: { kind: 'action', zh: ['读取连接记录', '已读取连接记录'], keys: ['surface:agentExecutionTimeline.readConnectorRecord', 'surface:agentExecutionTimeline.connectorRecordRead'] },
  connector_sync_status: { kind: 'action', zh: ['查看连接同步状态', '已查看连接同步状态'], keys: ['surface:agentExecutionTimeline.viewConnectorSyncStatus', 'surface:agentExecutionTimeline.connectorSyncStatusViewed'] },
  send_notification: { kind: 'action', zh: ['发送通知', '已发送通知'], keys: ['surface:agentExecutionTimeline.sendNotification', 'surface:agentExecutionTimeline.notificationSent'] },
  submit_format_mapping: { kind: 'connector', zh: ['提交格式映射', '已提交格式映射'], keys: ['surface:agentExecutionTimeline.submitFormatMapping', 'surface:agentExecutionTimeline.formatMappingSubmitted'] },
  tool_search: { kind: 'action', zh: ['选择所需工具', '已选择所需工具'], keys: ['surface:agentExecutionTimeline.selectRequiredTool', 'surface:agentExecutionTimeline.requiredToolSelected'] },
  // Room 与文档
  context_room_document_intent: { kind: 'document', zh: ['准备创建选项', '已准备创建选项'], keys: ['surface:agentExecutionTimeline.prepareCreationOptions', 'surface:agentExecutionTimeline.creationOptionsPrepared'] },
  context_room_document_list: { kind: 'document', zh: ['获取文档列表', '已获取文档列表'], keys: ['surface:agentExecutionTimeline.getDocumentList', 'surface:agentExecutionTimeline.documentListRetrieved'] },
  context_room_document_read: { kind: 'document', zh: ['读取文档', '已读取文档'], keys: ['surface:agentExecutionTimeline.readDocument', 'surface:agentExecutionTimeline.documentRead'] },
  context_room_document_delete: { kind: 'document', zh: ['删除文档', '已删除文档'], keys: ['surface:agentExecutionTimeline.deleteDocument', 'surface:agentExecutionTimeline.documentDeleted'] },
  context_room_document_comment_add: { kind: 'document', zh: ['添加文档评论', '已添加文档评论'], keys: ['surface:agentExecutionTimeline.addDocumentComment', 'surface:agentExecutionTimeline.documentCommentAdded'] },
  context_room_list: { kind: 'document', zh: ['获取 Room 列表', '已获取 Room 列表'], keys: ['surface:agentExecutionTimeline.getRoomList', 'surface:agentExecutionTimeline.roomListRetrieved'] },
  context_room_create: { kind: 'action', zh: ['创建 Room', '已创建 Room'], keys: ['surface:agentExecutionTimeline.createRoom', 'surface:agentExecutionTimeline.roomCreated'] },
  context_room_patch_begin: { kind: 'document', zh: ['准备文档修改', '已准备文档修改'], keys: ['surface:agentExecutionTimeline.prepareDocumentChanges', 'surface:agentExecutionTimeline.documentChangesPrepared'] },
  context_room_patch_commit: { kind: 'document', zh: ['提交文档修改', '已提交文档修改'], keys: ['surface:agentExecutionTimeline.commitDocumentChanges', 'surface:agentExecutionTimeline.documentChangesCommitted'] },
  context_room_patch_hunk: { kind: 'document', zh: ['生成文档修改', '已生成文档修改'], keys: ['surface:agentExecutionTimeline.generateDocumentChanges', 'surface:agentExecutionTimeline.documentChangesGenerated'] },
  context_room_patch_abort: { kind: 'document', zh: ['取消文档修改', '已取消文档修改'], keys: ['surface:agentExecutionTimeline.abortDocumentChanges', 'surface:agentExecutionTimeline.documentChangesAborted'] },
  context_room_write_append: { kind: 'document', zh: ['写入文档内容', '已写入文档内容'], keys: ['surface:agentExecutionTimeline.writeDocumentContent', 'surface:agentExecutionTimeline.documentContentWritten'] },
  context_room_write_begin: { kind: 'document', zh: ['开始创建文档', '已开始创建文档'], keys: ['surface:agentExecutionTimeline.startDocumentCreation', 'surface:agentExecutionTimeline.documentCreationStarted'] },
  context_room_write_commit: { kind: 'document', zh: ['提交新文档', '已提交新文档'], keys: ['surface:agentExecutionTimeline.commitNewDocument', 'surface:agentExecutionTimeline.newDocumentCommitted'] },
  context_room_write_abort: { kind: 'document', zh: ['取消创建文档', '已取消创建文档'], keys: ['surface:agentExecutionTimeline.abortDocumentCreation', 'surface:agentExecutionTimeline.documentCreationAborted'] },
  // Office 与幻灯片
  context_room_office_create: { kind: 'document', zh: ['创建 Word 文档', '已创建 Word 文档'], keys: ['surface:agentExecutionTimeline.createWordDocument', 'surface:agentExecutionTimeline.wordDocumentCreated'] },
  context_room_sheets_create: { kind: 'document', zh: ['创建电子表格', '已创建电子表格'], keys: ['surface:agentExecutionTimeline.createSpreadsheet', 'surface:agentExecutionTimeline.spreadsheetCreated'] },
  context_room_slides_create: { kind: 'slides', zh: ['创建演示文稿', '已创建演示文稿'], keys: ['surface:agentExecutionTimeline.createPresentation', 'surface:agentExecutionTimeline.presentationCreated'] },
  context_room_slides_set_page: { kind: 'slides', zh: ['生成幻灯片页面', '已生成幻灯片页面'], keys: ['surface:agentExecutionTimeline.generateSlidePage', 'surface:agentExecutionTimeline.slidePageGenerated'] },
  context_room_slides_read: { kind: 'slides', zh: ['读取幻灯片', '已读取幻灯片'], keys: ['surface:agentExecutionTimeline.readPresentation', 'surface:agentExecutionTimeline.presentationRead'] },
  context_room_slides_edit: { kind: 'slides', zh: ['编辑幻灯片', '已编辑幻灯片'], keys: ['surface:agentExecutionTimeline.editPresentation', 'surface:agentExecutionTimeline.presentationEdited'] },
  slides_draft: { kind: 'slides', zh: ['制作演示文稿', '已制作演示文稿'], keys: ['surface:agentExecutionTimeline.createDeck', 'surface:agentExecutionTimeline.deckCreated'] },
  slides_image_prewarm: { kind: 'image', zh: ['准备幻灯片配图', '已准备幻灯片配图'], keys: ['surface:agentExecutionTimeline.prewarmSlideImages', 'surface:agentExecutionTimeline.slideImagesPrewarmed'] },
  slides_layout_validate: { kind: 'slides', zh: ['校验幻灯片版式', '已校验幻灯片版式'], keys: ['surface:agentExecutionTimeline.validateSlideLayout', 'surface:agentExecutionTimeline.slideLayoutValidated'] },
  // Room 分析、纠正与待办
  context_room_context_get: { kind: 'analysis', zh: ['获取 Room 上下文', '已获取 Room 上下文'], keys: ['surface:agentExecutionTimeline.getRoomContext', 'surface:agentExecutionTimeline.roomContextRetrieved'] },
  context_room_overview_regenerate: { kind: 'analysis', zh: ['重新生成 Room 概览', '已重新生成 Room 概览'], keys: ['surface:agentExecutionTimeline.regenerateRoomOverview', 'surface:agentExecutionTimeline.roomOverviewRegenerated'] },
  context_room_correction_propose: { kind: 'analysis', zh: ['提交 Room 纠正建议', '已提交 Room 纠正建议'], keys: ['surface:agentExecutionTimeline.proposeRoomCorrection', 'surface:agentExecutionTimeline.roomCorrectionProposed'] },
  context_room_correction_apply: { kind: 'action', zh: ['应用 Room 纠正', '已应用 Room 纠正'], keys: ['surface:agentExecutionTimeline.applyRoomCorrection', 'surface:agentExecutionTimeline.roomCorrectionApplied'] },
  context_room_correction_apply_citation: { kind: 'action', zh: ['应用 Room 纠正引用', '已应用 Room 纠正引用'], keys: ['surface:agentExecutionTimeline.applyRoomCorrectionCitation', 'surface:agentExecutionTimeline.roomCorrectionCitationApplied'] },
  context_room_correction_revoke: { kind: 'action', zh: ['撤销 Room 纠正', '已撤销 Room 纠正'], keys: ['surface:agentExecutionTimeline.revokeRoomCorrection', 'surface:agentExecutionTimeline.roomCorrectionRevoked'] },
  context_room_action_delete: { kind: 'action', zh: ['删除 Room 条目', '已删除 Room 条目'], keys: ['surface:agentExecutionTimeline.deleteRoomAction', 'surface:agentExecutionTimeline.roomActionDeleted'] },
  context_room_task_create: { kind: 'task', zh: ['创建 Room 待办', '已创建 Room 待办'], keys: ['surface:agentExecutionTimeline.createRoomTask', 'surface:agentExecutionTimeline.roomTaskCreated'] },
  context_room_task_complete: { kind: 'task', zh: ['更新 Room 待办状态', '已更新 Room 待办状态'], keys: ['surface:agentExecutionTimeline.updateRoomTaskStatus', 'surface:agentExecutionTimeline.roomTaskStatusUpdated'] },
  context_room_task_read: { kind: 'task', zh: ['读取 Room 待办', '已读取 Room 待办'], keys: ['surface:agentExecutionTimeline.readRoomTask', 'surface:agentExecutionTimeline.roomTaskRead'] },
  context_room_task_start: { kind: 'task', zh: ['开始 Room 待办', '已开始 Room 待办'], keys: ['surface:agentExecutionTimeline.startRoomTask', 'surface:agentExecutionTimeline.roomTaskStarted'] },
  context_room_task_update: { kind: 'task', zh: ['更新 Room 待办', '已更新 Room 待办'], keys: ['surface:agentExecutionTimeline.updateRoomTask', 'surface:agentExecutionTimeline.roomTaskUpdated'] },
  context_room_task_clarify: { kind: 'task', zh: ['澄清 Room 待办', '已澄清 Room 待办'], keys: ['surface:agentExecutionTimeline.clarifyRoomTask', 'surface:agentExecutionTimeline.roomTaskClarified'] },
  context_room_task_attach: { kind: 'task', zh: ['附加 Room 待办材料', '已附加 Room 待办材料'], keys: ['surface:agentExecutionTimeline.attachRoomTaskMaterial', 'surface:agentExecutionTimeline.roomTaskMaterialAttached'] },
  context_room_schedule_create: { kind: 'calendar', zh: ['创建 Room 日程', '已创建 Room 日程'], keys: ['surface:agentExecutionTimeline.createRoomSchedule', 'surface:agentExecutionTimeline.roomScheduleCreated'] },
  room_task_create: { kind: 'task', zh: ['创建 Room 待办', '已创建 Room 待办'], keys: ['surface:agentExecutionTimeline.createRoomTask', 'surface:agentExecutionTimeline.roomTaskCreated'] },
  room_schedule_create: { kind: 'calendar', zh: ['创建 Room 日程', '已创建 Room 日程'], keys: ['surface:agentExecutionTimeline.createRoomSchedule', 'surface:agentExecutionTimeline.roomScheduleCreated'] },
  room_context_get: { kind: 'analysis', zh: ['读取 Room 资料', '已读取 Room 资料'], keys: ['surface:agentExecutionTimeline.readRoomContext', 'surface:agentExecutionTimeline.roomContextRead'] },
  room_analysis: { kind: 'analysis', zh: ['分析 Room 资料', '已分析 Room 资料'], keys: ['surface:agentExecutionTimeline.analyzeRoomMaterials', 'surface:agentExecutionTimeline.roomMaterialsAnalyzed'] },
  room_correction_draft: { kind: 'analysis', zh: ['起草 Room 纠正', '已起草 Room 纠正'], keys: ['surface:agentExecutionTimeline.draftRoomCorrection', 'surface:agentExecutionTimeline.roomCorrectionDrafted'] },
  // 文档分析与导入导出
  content_analysis: { kind: 'analysis', zh: ['分析内容', '已分析内容'], keys: ['surface:agentExecutionTimeline.analyzeContent', 'surface:agentExecutionTimeline.contentAnalyzed'] },
  document_analysis: { kind: 'document', zh: ['分析文档', '已分析文档'], keys: ['surface:agentExecutionTimeline.analyzeDocument', 'surface:agentExecutionTimeline.documentAnalyzed'] },
  document_draft: { kind: 'document', zh: ['起草文档', '已起草文档'], keys: ['surface:agentExecutionTimeline.draftDocument', 'surface:agentExecutionTimeline.documentDrafted'] },
  document_export: { kind: 'document', zh: ['导出文档', '已导出文档'], keys: ['surface:agentExecutionTimeline.exportDocument', 'surface:agentExecutionTimeline.documentExported'] },
  document_import_search: { kind: 'search', zh: ['搜索可导入文档', '已搜索可导入文档'], keys: ['surface:agentExecutionTimeline.searchImportableDocuments', 'surface:agentExecutionTimeline.importableDocumentsSearched'] },
  document_import_preview: { kind: 'document', zh: ['预览导入文档', '已预览导入文档'], keys: ['surface:agentExecutionTimeline.previewImportedDocument', 'surface:agentExecutionTimeline.importedDocumentPreviewed'] },
  document_import_commit: { kind: 'document', zh: ['导入文档到 Room', '已导入文档到 Room'], keys: ['surface:agentExecutionTimeline.importDocumentToRoom', 'surface:agentExecutionTimeline.documentImportedToRoom'] },
  document_parse_native: { kind: 'document', zh: ['解析原生文档', '已解析原生文档'], keys: ['surface:agentExecutionTimeline.parseNativeDocument', 'surface:agentExecutionTimeline.nativeDocumentParsed'] },
  document_read_artifact: { kind: 'document', zh: ['读取文档产物', '已读取文档产物'], keys: ['surface:agentExecutionTimeline.readDocumentArtifact', 'surface:agentExecutionTimeline.documentArtifactRead'] },
  document_read_content: { kind: 'document', zh: ['读取文档内容', '已读取文档内容'], keys: ['surface:agentExecutionTimeline.readDocumentContent', 'surface:agentExecutionTimeline.documentContentRead'] },
  document_analyze_visuals: { kind: 'document', zh: ['分析文档视觉内容', '已分析文档视觉内容'], keys: ['surface:agentExecutionTimeline.analyzeDocumentVisuals', 'surface:agentExecutionTimeline.documentVisualsAnalyzed'] },
  document_validate_artifact: { kind: 'document', zh: ['校验文档产物', '已校验文档产物'], keys: ['surface:agentExecutionTimeline.validateDocumentArtifact', 'surface:agentExecutionTimeline.documentArtifactValidated'] },
  route_mindmap_finalize: { kind: 'analysis', zh: ['确定写作路线', '已确定写作路线'], keys: ['surface:agentExecutionTimeline.finalizeWritingRoute', 'surface:agentExecutionTimeline.writingRouteFinalized'] },
  diary_source_read: { kind: 'document', zh: ['读取日记来源', '已读取日记来源'], keys: ['surface:agentExecutionTimeline.readDiarySource', 'surface:agentExecutionTimeline.diarySourceRead'] },
  // 知识库、记忆与联网
  memory_search: { kind: 'memory', zh: ['查询个人记忆', '已查询个人记忆'], keys: ['surface:agentExecutionTimeline.queryMemory', 'surface:agentExecutionTimeline.memoryQueried'] },
  screen_memory_search: { kind: 'memory', zh: ['检索屏幕记忆', '已检索屏幕记忆'], keys: ['surface:agentExecutionTimeline.searchScreenMemory', 'surface:agentExecutionTimeline.screenMemorySearched'] },
  conversation_search: { kind: 'search', zh: ['检索历史对话', '已检索历史对话'], keys: ['surface:agentExecutionTimeline.searchConversations', 'surface:agentExecutionTimeline.conversationsSearched'] },
  wiki_search: { kind: 'search', zh: ['搜索知识库', '已搜索知识库'], keys: ['surface:agentExecutionTimeline.searchWiki', 'surface:agentExecutionTimeline.wikiSearched'] },
  wiki_read: { kind: 'document', zh: ['读取知识库页面', '已读取知识库页面'], keys: ['surface:agentExecutionTimeline.readWikiPage', 'surface:agentExecutionTimeline.wikiPageRead'] },
  web_search: { kind: 'search', zh: ['搜索网页', '已搜索网页'], keys: ['surface:agentExecutionTimeline.searchWeb', 'surface:agentExecutionTimeline.webSearched'] },
  web_fetch: { kind: 'search', zh: ['获取网页', '已获取网页'], keys: ['surface:agentExecutionTimeline.fetchWeb', 'surface:agentExecutionTimeline.fetchedWeb'] },
  // 子 Agent 与调度
  agent_catalog: { kind: 'agent', zh: ['查看可用子 Agent', '已查看可用子 Agent'], keys: ['surface:agentExecutionTimeline.listSubagents', 'surface:agentExecutionTimeline.subagentsListed'] },
  agent_dispatch: { kind: 'agent', zh: ['调度子 Agent', '已调度子 Agent'], keys: ['surface:agentExecutionTimeline.dispatchSubagent', 'surface:agentExecutionTimeline.subagentDispatched'] },
  local_agent_dispatch: { kind: 'agent', zh: ['委派本机 Agent', '已委派本机 Agent'], keys: ['surface:agentExecutionTimeline.dispatchLocalAgent', 'surface:agentExecutionTimeline.localAgentDispatched'] },
  lite_assist: { kind: 'agent', zh: ['委派轻量模型', '已委派轻量模型'], keys: ['surface:agentExecutionTimeline.delegateLiteModel', 'surface:agentExecutionTimeline.liteModelDelegated'] },
  agent_conversation_query: { kind: 'agent', zh: ['查询引用的 Agent 会话', '已查询引用的 Agent 会话'], keys: ['surface:agentExecutionTimeline.queryAgentConversation', 'surface:agentExecutionTimeline.agentConversationQueried'] },
  subagent_submit_result: { kind: 'agent', zh: ['提交子 Agent 结果', '已提交子 Agent 结果'], keys: ['surface:agentExecutionTimeline.submitSubagentResult', 'surface:agentExecutionTimeline.subagentResultSubmitted'] },
  agent_schedule_list: { kind: 'calendar', zh: ['查看定时任务', '已查看定时任务'], keys: ['surface:agentExecutionTimeline.listAgentSchedules', 'surface:agentExecutionTimeline.agentSchedulesListed'] },
  agent_schedule_run: { kind: 'calendar', zh: ['运行定时任务', '已运行定时任务'], keys: ['surface:agentExecutionTimeline.runAgentSchedule', 'surface:agentExecutionTimeline.agentScheduleRun'] },
  // 谦恒资本访问
  everroom: { kind: 'action', zh: ['访问 谦恒资本', '已访问 谦恒资本'], keys: ['surface:agentExecutionTimeline.accessEverRoom', 'surface:agentExecutionTimeline.everRoomAccessed'] },
  everroom_fetch: { kind: 'document', zh: ['读取 谦恒资本 内容', '已读取 谦恒资本 内容'], keys: ['surface:agentExecutionTimeline.fetchEverRoomContent', 'surface:agentExecutionTimeline.everRoomContentFetched'] },
  everroom_list_rooms: { kind: 'action', zh: ['获取 谦恒资本 Room 列表', '已获取 谦恒资本 Room 列表'], keys: ['surface:agentExecutionTimeline.listEverRoomRooms', 'surface:agentExecutionTimeline.everRoomRoomsListed'] },
  everroom_search: { kind: 'search', zh: ['搜索 谦恒资本', '已搜索 谦恒资本'], keys: ['surface:agentExecutionTimeline.searchEverRoom', 'surface:agentExecutionTimeline.everRoomSearched'] },
  everroom_read_file: { kind: 'file', zh: ['读取 谦恒资本 文件', '已读取 谦恒资本 文件'], keys: ['surface:agentExecutionTimeline.readEverRoomFile', 'surface:agentExecutionTimeline.everRoomFileRead'] },
  everroom_get_rules: { kind: 'action', zh: ['查看 谦恒资本 规则', '已查看 谦恒资本 规则'], keys: ['surface:agentExecutionTimeline.viewEverRoomRules', 'surface:agentExecutionTimeline.everRoomRulesViewed'] },
  everroom_get_status: { kind: 'action', zh: ['查看 谦恒资本 状态', '已查看 谦恒资本 状态'], keys: ['surface:agentExecutionTimeline.viewEverRoomStatus', 'surface:agentExecutionTimeline.everRoomStatusViewed'] },
  everroom_register_file: { kind: 'action', zh: ['登记 谦恒资本 文件', '已登记 谦恒资本 文件'], keys: ['surface:agentExecutionTimeline.registerEverRoomFile', 'surface:agentExecutionTimeline.everRoomFileRegistered'] },
  everroom_submit: { kind: 'action', zh: ['提交到 谦恒资本', '已提交到 谦恒资本'], keys: ['surface:agentExecutionTimeline.submitToEverRoom', 'surface:agentExecutionTimeline.submittedToEverRoom'] },
  everroom_submit_status: { kind: 'action', zh: ['查看 谦恒资本 提交状态', '已查看 谦恒资本 提交状态'], keys: ['surface:agentExecutionTimeline.viewEverRoomSubmissionStatus', 'surface:agentExecutionTimeline.everRoomSubmissionStatusViewed'] },
  // 谦恒资本数据（fa-data-mcp）：对话区最常出现的工具，名称要和工具自己的 title 一致
  fa_guide: { kind: 'analysis', zh: ['读操作指南', '已读操作指南'], keys: ['surface:agentExecutionTimeline.faReadGuide', 'surface:agentExecutionTimeline.faReadGuideDone'] },
  fa_schema: { kind: 'schema', zh: ['查字段说明', '已查字段说明'], keys: ['surface:agentExecutionTimeline.faCheckSchema', 'surface:agentExecutionTimeline.faCheckSchemaDone'] },
  fa_list: { kind: 'search', zh: ['查一类记录', '已查一类记录'], keys: ['surface:agentExecutionTimeline.faListRecords', 'surface:agentExecutionTimeline.faListRecordsDone'] },
  fa_get: { kind: 'search', zh: ['查一条记录', '已查一条记录'], keys: ['surface:agentExecutionTimeline.faGetRecord', 'surface:agentExecutionTimeline.faGetRecordDone'] },
  fa_create: { kind: 'action', zh: ['新增记录', '已新增记录'], keys: ['surface:agentExecutionTimeline.faCreateRecord', 'surface:agentExecutionTimeline.faCreateRecordDone'] },
  fa_update: { kind: 'action', zh: ['修改记录', '已修改记录'], keys: ['surface:agentExecutionTimeline.faUpdateRecord', 'surface:agentExecutionTimeline.faUpdateRecordDone'] },
  fa_delete: { kind: 'action', zh: ['删除记录', '已删除记录'], keys: ['surface:agentExecutionTimeline.faDeleteRecord', 'surface:agentExecutionTimeline.faDeleteRecordDone'] },
  fa_batch: { kind: 'action', zh: ['批量新增或修改记录', '已批量新增或修改记录'], keys: ['surface:agentExecutionTimeline.faBatchWrite', 'surface:agentExecutionTimeline.faBatchWriteDone'] },
  fa_project_create: { kind: 'action', zh: ['新建项目', '已新建项目'], keys: ['surface:agentExecutionTimeline.faCreateProject', 'surface:agentExecutionTimeline.faCreateProjectDone'] },
  fa_project_summary: { kind: 'analysis', zh: ['写一条成果到项目概览', '已写一条成果到项目概览'], keys: ['surface:agentExecutionTimeline.faWriteSummary', 'surface:agentExecutionTimeline.faWriteSummaryDone'] },
  fa_transition_deal: { kind: 'action', zh: ['改项目状态', '已改项目状态'], keys: ['surface:agentExecutionTimeline.faChangeStatus', 'surface:agentExecutionTimeline.faChangeStatusDone'] },
  fa_set_work_item: { kind: 'task', zh: ['记工作项进度', '已记工作项进度'], keys: ['surface:agentExecutionTimeline.faSetWorkItem', 'surface:agentExecutionTimeline.faSetWorkItemDone'] },
  fa_set_disclosure: { kind: 'task', zh: ['打勾或取消勾', '已打勾或取消勾'], keys: ['surface:agentExecutionTimeline.faSetDisclosure', 'surface:agentExecutionTimeline.faSetDisclosureDone'] },
  fa_record_feedback: { kind: 'action', zh: ['记投资人反馈', '已记投资人反馈'], keys: ['surface:agentExecutionTimeline.faRecordFeedback', 'surface:agentExecutionTimeline.faRecordFeedbackDone'] },
  fa_inbox_list: { kind: 'task', zh: ['看待确认项', '已看待确认项'], keys: ['surface:agentExecutionTimeline.faListInbox', 'surface:agentExecutionTimeline.faListInboxDone'] },
  fa_inbox_decide: { kind: 'task', zh: ['处理待确认项', '已处理待确认项'], keys: ['surface:agentExecutionTimeline.faDecideInbox', 'surface:agentExecutionTimeline.faDecideInboxDone'] },
  fa_investor_match: { kind: 'analysis', zh: ['匹配投资人', '已匹配投资人'], keys: ['surface:agentExecutionTimeline.faMatchInvestors', 'surface:agentExecutionTimeline.faMatchInvestorsDone'] },
  fa_meeting_brief: { kind: 'document', zh: ['读会前简报', '已读会前简报'], keys: ['surface:agentExecutionTimeline.faReadMeetingBrief', 'surface:agentExecutionTimeline.faReadMeetingBriefDone'] },
  fa_meeting_brief_export: { kind: 'document', zh: ['导出会前简报', '已导出会前简报'], keys: ['surface:agentExecutionTimeline.faExportMeetingBrief', 'surface:agentExecutionTimeline.faExportMeetingBriefDone'] },
  fa_document_add: { kind: 'file', zh: ['登记项目文件', '已登记项目文件'], keys: ['surface:agentExecutionTimeline.faAddDocument', 'surface:agentExecutionTimeline.faAddDocumentDone'] },
  fa_distribute: { kind: 'file', zh: ['分发文件', '已分发文件'], keys: ['surface:agentExecutionTimeline.faDistributeFiles', 'surface:agentExecutionTimeline.faDistributeFilesDone'] },
  fa_export_tracklog: { kind: 'file', zh: ['导出对接清单', '已导出对接清单'], keys: ['surface:agentExecutionTimeline.faExportTracklog', 'surface:agentExecutionTimeline.faExportTracklogDone'] },
  fa_import_preview: { kind: 'file', zh: ['查看备份内容', '已查看备份内容'], keys: ['surface:agentExecutionTimeline.faPreviewImport', 'surface:agentExecutionTimeline.faPreviewImportDone'] },
  fa_import_run: { kind: 'file', zh: ['导入备份', '已导入备份'], keys: ['surface:agentExecutionTimeline.faImportBackup', 'surface:agentExecutionTimeline.faImportBackupDone'] },
  // 云盘
  cloud_drive_status: { kind: 'connector', zh: ['看云盘连接状态', '已看云盘连接状态'], keys: ['surface:agentExecutionTimeline.cloudDriveStatus', 'surface:agentExecutionTimeline.cloudDriveStatusDone'] },
  cloud_drive_list: { kind: 'file', zh: ['列云盘目录', '已列云盘目录'], keys: ['surface:agentExecutionTimeline.cloudDriveList', 'surface:agentExecutionTimeline.cloudDriveListDone'] },
  cloud_drive_mount_info: { kind: 'file', zh: ['看项目云盘挂载', '已看项目云盘挂载'], keys: ['surface:agentExecutionTimeline.cloudDriveMountInfo', 'surface:agentExecutionTimeline.cloudDriveMountInfoDone'] },
  cloud_drive_read: { kind: 'file', zh: ['读云盘文件', '已读云盘文件'], keys: ['surface:agentExecutionTimeline.cloudDriveRead', 'surface:agentExecutionTimeline.cloudDriveReadDone'] },
  cloud_drive_write: { kind: 'file', zh: ['写云盘文件', '已写云盘文件'], keys: ['surface:agentExecutionTimeline.cloudDriveWrite', 'surface:agentExecutionTimeline.cloudDriveWriteDone'] },
  cloud_drive_images: { kind: 'image', zh: ['列云盘图片', '已列云盘图片'], keys: ['surface:agentExecutionTimeline.cloudDriveImages', 'surface:agentExecutionTimeline.cloudDriveImagesDone'] },
  cloud_drive_material: { kind: 'image', zh: ['云盘图片存为配图素材', '已把云盘图片存为配图素材'], keys: ['surface:agentExecutionTimeline.cloudDriveMaterial', 'surface:agentExecutionTimeline.cloudDriveMaterialDone'] },
  project_dossier: { kind: 'analysis', zh: ['盘点项目资料', '已盘点项目资料'], keys: ['surface:agentExecutionTimeline.projectDossier', 'surface:agentExecutionTimeline.projectDossierDone'] },
  bp_template_get: { kind: 'document', zh: ['读取 BP 赛道模板', '已读取 BP 赛道模板'], keys: ['surface:agentExecutionTimeline.bpTemplateGet', 'surface:agentExecutionTimeline.bpTemplateGetDone'] },
  // Office 活文档
  word_agent_read: { kind: 'document', zh: ['读 Word 文档结构', '已读 Word 文档结构'], keys: ['surface:agentExecutionTimeline.wordAgentRead', 'surface:agentExecutionTimeline.wordAgentReadDone'] },
  sheets_agent_read: { kind: 'document', zh: ['读 Excel 工作簿', '已读 Excel 工作簿'], keys: ['surface:agentExecutionTimeline.sheetsAgentRead', 'surface:agentExecutionTimeline.sheetsAgentReadDone'] },
  pdf_agent_read: { kind: 'document', zh: ['读 PDF 文档', '已读 PDF 文档'], keys: ['surface:agentExecutionTimeline.pdfAgentRead', 'surface:agentExecutionTimeline.pdfAgentReadDone'] },
  // 本地文件与命令
  read_file: { kind: 'file', zh: ['读取文件', '已读取文件'], keys: ['surface:agentExecutionTimeline.readFile', 'surface:agentExecutionTimeline.fileRead'] },
  read: { kind: 'file', zh: ['读取文件', '已读取文件'], keys: ['surface:agentExecutionTimeline.readFile', 'surface:agentExecutionTimeline.fileRead'] },
  write_file: { kind: 'file', zh: ['修改文件', '已修改文件'], keys: ['surface:agentExecutionTimeline.modifyFile', 'surface:agentExecutionTimeline.fileModified'] },
  write: { kind: 'file', zh: ['修改文件', '已修改文件'], keys: ['surface:agentExecutionTimeline.modifyFile', 'surface:agentExecutionTimeline.fileModified'] },
  edit: { kind: 'file', zh: ['修改文件', '已修改文件'], keys: ['surface:agentExecutionTimeline.modifyFile', 'surface:agentExecutionTimeline.fileModified'] },
  patch: { kind: 'file', zh: ['修改文件', '已修改文件'], keys: ['surface:agentExecutionTimeline.modifyFile', 'surface:agentExecutionTimeline.fileModified'] },
  apply_patch: { kind: 'file', zh: ['修改文件', '已修改文件'], keys: ['surface:agentExecutionTimeline.modifyFile', 'surface:agentExecutionTimeline.fileModified'] },
  glob: { kind: 'search', zh: ['查找文件', '已查找文件'], keys: ['surface:agentExecutionTimeline.findFiles', 'surface:agentExecutionTimeline.filesFound'] },
  grep: { kind: 'search', zh: ['搜索文件内容', '已搜索文件内容'], keys: ['surface:agentExecutionTimeline.searchFileContents', 'surface:agentExecutionTimeline.fileContentsSearched'] },
  list_dir: { kind: 'file', zh: ['浏览目录', '已浏览目录'], keys: ['surface:agentExecutionTimeline.browseDirectory', 'surface:agentExecutionTimeline.directoryBrowsed'] },
  ls: { kind: 'file', zh: ['浏览目录', '已浏览目录'], keys: ['surface:agentExecutionTimeline.browseDirectory', 'surface:agentExecutionTimeline.directoryBrowsed'] },
  bash: { kind: 'command', zh: ['运行命令', '已运行命令'], keys: ['surface:agentExecutionTimeline.runCommand', 'surface:agentExecutionTimeline.commandRun'] },
  shell: { kind: 'command', zh: ['运行命令', '已运行命令'], keys: ['surface:agentExecutionTimeline.runCommand', 'surface:agentExecutionTimeline.commandRun'] },
  command: { kind: 'command', zh: ['运行命令', '已运行命令'], keys: ['surface:agentExecutionTimeline.runCommand', 'surface:agentExecutionTimeline.commandRun'] },
  terminal: { kind: 'command', zh: ['运行命令', '已运行命令'], keys: ['surface:agentExecutionTimeline.runCommand', 'surface:agentExecutionTimeline.commandRun'] },
  // ACP 语义工具
  search: { kind: 'search', zh: ['搜索', '已搜索'], keys: ['surface:agentExecutionTimeline.searchGeneric', 'surface:agentExecutionTimeline.searchedGeneric'] },
  think: { kind: 'analysis', zh: ['思考', '已思考'], keys: ['surface:agentExecutionTimeline.thinking', 'surface:agentExecutionTimeline.thought'] },
  create: { kind: 'action', zh: ['创建', '已创建'], keys: ['surface:agentExecutionTimeline.createItem', 'surface:agentExecutionTimeline.createdItem'] },
  delete: { kind: 'action', zh: ['删除', '已删除'], keys: ['surface:agentExecutionTimeline.deleteItem', 'surface:agentExecutionTimeline.deletedItem'] },
  move: { kind: 'action', zh: ['移动', '已移动'], keys: ['surface:agentExecutionTimeline.moveItem', 'surface:agentExecutionTimeline.movedItem'] },
  tool: { kind: 'action', zh: ['调用工具', '已调用工具'], keys: ['surface:agentExecutionTimeline.callTool', 'surface:agentExecutionTimeline.toolCalled'] },
}

type AgentToolSubjectSpec =
  | { keys: readonly string[] }
  | { pair: readonly [readonly string[], readonly string[]] }

/** 按工具名区分的参数优先级：映射里没有的工具才走通用 key 顺序。 */
const AGENT_TOOL_SUBJECTS: Record<string, AgentToolSubjectSpec> = {
  send_notification: { keys: ['title'] },
  submit_format_mapping: { keys: ['service', 'recordKind'] },
  tool_search: { keys: ['query', 'name', 'tool'] },
  context_room_document_list: { keys: ['title'] },
  context_room_document_read: { keys: ['title', 'documentId'] },
  context_room_document_delete: { keys: ['title', 'documentId'] },
  context_room_document_comment_add: { keys: ['title', 'documentId'] },
  context_room_create: { keys: ['title', 'topic'] },
  context_room_patch_begin: { keys: ['summary', 'title', 'documentId'] },
  context_room_patch_commit: { keys: ['title', 'documentId'] },
  context_room_patch_hunk: { keys: ['title', 'documentId'] },
  context_room_patch_abort: { keys: ['title', 'documentId'] },
  context_room_write_append: { keys: ['title', 'documentId'] },
  context_room_write_begin: { keys: ['title', 'documentId'] },
  context_room_write_commit: { keys: ['title', 'documentId'] },
  context_room_write_abort: { keys: ['title', 'documentId'] },
  context_room_office_create: { keys: ['title', 'fileName'] },
  context_room_sheets_create: { keys: ['title', 'name'] },
  context_room_slides_create: { keys: ['title', 'topic'] },
  context_room_slides_set_page: { keys: ['title', 'page', 'pageNumber', 'slideIndex'] },
  context_room_slides_read: { keys: ['title', 'fileId'] },
  context_room_slides_edit: { keys: ['title', 'fileId'] },
  slides_image_prewarm: { keys: ['title', 'page', 'pageNumber', 'pageIndex'] },
  slides_layout_validate: { keys: ['title', 'page', 'pageIndex'] },
  context_room_context_get: { keys: ['roomId'] },
  context_room_correction_propose: { keys: ['title', 'correctionId'] },
  context_room_correction_apply: { keys: ['title', 'correctionId'] },
  context_room_correction_apply_citation: { keys: ['title', 'correctionId'] },
  context_room_correction_revoke: { keys: ['title', 'correctionId'] },
  context_room_action_delete: { keys: ['title', 'actionId'] },
  context_room_task_create: { keys: ['title', 'taskId'] },
  context_room_task_complete: { keys: ['title', 'taskId', 'actionId'] },
  context_room_task_read: { keys: ['title', 'taskId', 'actionId'] },
  context_room_task_start: { keys: ['title', 'taskId', 'actionId'] },
  context_room_task_update: { keys: ['title', 'taskId', 'actionId'] },
  context_room_task_clarify: { keys: ['title', 'taskId', 'actionId'] },
  context_room_task_attach: { keys: ['title', 'taskId', 'actionId'] },
  context_room_schedule_create: { keys: ['title', 'startedAt'] },
  room_task_create: { keys: ['title', 'taskId'] },
  room_schedule_create: { keys: ['title', 'startedAt'] },
  room_context_get: { keys: ['roomId'] },
  room_analysis: { keys: ['focus', 'roomId'] },
  room_correction_draft: { keys: ['instruction', 'title'] },
  content_analysis: { pair: [['sourceLabel'], ['task']] },
  document_analysis: { keys: ['question', 'fileEntryId', 'title'] },
  document_draft: { keys: ['title', 'topic', 'instruction'] },
  document_export: { keys: ['title', 'documentId'] },
  document_import_search: { keys: ['query', 'keyword'] },
  document_import_preview: { keys: ['remoteDocumentId', 'title', 'runId'] },
  document_import_commit: { keys: ['runId', 'roomId', 'title'] },
  document_parse_native: { keys: ['path', 'fileVersionId', 'artifactId', 'documentId', 'title'] },
  document_read_artifact: { keys: ['path', 'artifactId', 'fileVersionId', 'title'] },
  document_read_content: { keys: ['path', 'fileVersionId', 'artifactId', 'documentId', 'title'] },
  document_analyze_visuals: { keys: ['fileVersionId', 'artifactId', 'title'] },
  document_validate_artifact: { keys: ['fileVersionId', 'artifactId', 'title'] },
  route_mindmap_finalize: { keys: ['title', 'documentId'] },
  diary_source_read: { keys: ['sourceId', 'title'] },
  memory_search: { keys: ['query'] },
  screen_memory_search: { keys: ['query'] },
  conversation_search: { keys: ['query'] },
  wiki_search: { keys: ['query'] },
  wiki_read: { keys: ['title', 'path'] },
  web_search: { keys: ['query'] },
  web_fetch: { keys: ['url'] },
  agent_dispatch: { pair: [['agentDefinitionId', 'agentId', 'agent', 'agentName'], ['task', 'assignment', 'query']] },
  local_agent_dispatch: { keys: ['task', 'assignment', 'query'] },
  lite_assist: { keys: ['task', 'query'] },
  agent_conversation_query: { keys: ['query'] },
  agent_schedule_run: { keys: ['id', 'name', 'title'] },
  everroom_fetch: { keys: ['uri', 'path', 'url'] },
  everroom_search: { keys: ['query'] },
  everroom_read_file: { keys: ['path', 'filePath', 'file_path', 'fileId'] },
  everroom_register_file: { keys: ['filename', 'title'] },
  everroom_submit: { keys: ['submissionId', 'title'] },
  everroom_submit_status: { keys: ['submissionId', 'title'] },
  // FA 数据工具：目标取“查什么、改成什么”，不把表名和 uuid 当主体
  fa_guide: { keys: ['topic'] },
  fa_schema: { keys: ['resourceLabel'] },
  fa_list: { keys: ['search', 'resourceLabel'] },
  fa_get: { keys: ['resourceLabel'] },
  fa_create: { keys: ['resourceLabel'] },
  fa_update: { keys: ['resourceLabel'] },
  fa_delete: { keys: ['resourceLabel'] },
  fa_project_create: { keys: ['title'] },
  fa_project_summary: { keys: ['title'] },
  fa_transition_deal: { keys: ['to', 'reason'] },
  fa_set_work_item: { keys: ['phase'] },
  fa_record_feedback: { keys: ['text'] },
  fa_document_add: { keys: ['name', 'path'] },
  fa_import_preview: { keys: ['path'] },
  fa_import_run: { keys: ['path'] },
  cloud_drive_list: { keys: ['path'] },
  cloud_drive_read: { keys: ['fileName'] },
  cloud_drive_write: { keys: ['fileName'] },
  cloud_drive_images: { keys: ['path'] },
  cloud_drive_material: { keys: ['fileName'] },
  bp_template_get: { keys: ['trackId'] },
  read_file: { keys: ['path', 'filePath', 'file_path'] },
  read: { keys: ['path', 'filePath', 'file_path'] },
  write_file: { keys: ['path', 'filePath', 'file_path'] },
  write: { keys: ['path', 'filePath', 'file_path'] },
  edit: { keys: ['path', 'filePath', 'file_path'] },
  patch: { keys: ['path', 'filePath', 'file_path'] },
  apply_patch: { keys: ['path', 'filePath', 'file_path'] },
  glob: { keys: ['pattern', 'path'] },
  grep: { keys: ['pattern', 'path'] },
  list_dir: { keys: ['path'] },
  ls: { keys: ['path'] },
  bash: { keys: ['command', 'cmd', 'script'] },
  shell: { keys: ['command', 'cmd', 'script'] },
  command: { keys: ['command', 'cmd', 'script'] },
  terminal: { keys: ['command', 'cmd', 'script'] },
  search: { keys: ['query'] },
  create: { keys: ['path', 'filePath', 'file_path', 'title', 'name'] },
  delete: { keys: ['path', 'filePath', 'file_path', 'title', 'name'] },
  move: { keys: ['path', 'filePath', 'file_path', 'title', 'name'] },
}

export function agentToolKind(name: string): AgentToolKind {
  const presentation = AGENT_TOOL_PRESENTATIONS[name.toLowerCase()]
  // 映射表之外一律 other：不再用 document/read/image 之类的词根猜图标。
  return presentation ? presentation.kind : 'other'
}

export function agentToolLabel(tool: DisplayAgentToolCall, completed = tool.status === 'completed', t?: Translate): string {
  const name = tool.name.toLowerCase()
  const presentation = AGENT_TOOL_PRESENTATIONS[name]
  if (presentation) {
    return t ? t(presentation.keys[completed ? 1 : 0]) : presentation.zh[completed ? 1 : 0]
  }
  // 安全家族兜底：只保留 photo/image/calendar/memory/email/bash 这类无歧义词根。
  // document/read/write/search/web 会误伤 document_draft、screen_memory_search、
  // everroom_search 这类业务工具，因此不再按这些词根猜语义。
  if (/photo|image/.test(name)) return t ? t(completed ? 'surface:agentExecutionTimeline.imageViewed' : 'surface:agentExecutionTimeline.viewImage') : completed ? '已查看图像' : '查看图像'
  if (/calendar/.test(name)) {
    if (/create|add/.test(name)) return t ? t(completed ? 'surface:agentExecutionTimeline.calendarEventCreated' : 'surface:agentExecutionTimeline.createCalendarEvent') : completed ? '已创建日程' : '创建日程'
    return t ? t(completed ? 'surface:agentExecutionTimeline.calendarQueried' : 'surface:agentExecutionTimeline.queryCalendar') : completed ? '已查询日历' : '查询日历'
  }
  if (/scheduler/.test(name)) return t ? t(completed ? 'surface:agentExecutionTimeline.scheduledTaskHandled' : 'surface:agentExecutionTimeline.handleScheduledTask') : completed ? '已处理定时任务' : '处理定时任务'
  if (/memory/.test(name)) return t ? t(completed ? 'surface:agentExecutionTimeline.memoryQueried' : 'surface:agentExecutionTimeline.queryMemory') : completed ? '已查询个人记忆' : '查询个人记忆'
  if (/email|mail/.test(name)) {
    if (/sync/.test(name)) return t ? t(completed ? 'surface:agentExecutionTimeline.emailSynced' : 'surface:agentExecutionTimeline.syncEmail') : completed ? '已同步邮件' : '同步邮件'
    return t ? t(completed ? 'surface:agentExecutionTimeline.emailQueried' : 'surface:agentExecutionTimeline.queryEmail') : completed ? '已查询邮件' : '查询邮件'
  }
  if (/bash|command|terminal|shell/.test(name)) return t ? t(completed ? 'surface:agentExecutionTimeline.commandRun' : 'surface:agentExecutionTimeline.runCommand') : completed ? '已运行命令' : '运行命令'
  const fallback = tool.name.replace(/[_-]+/g, ' ').trim()
  if (!fallback) return t ? t(completed ? 'surface:agentExecutionTimeline.toolCalled' : 'surface:agentExecutionTimeline.callTool') : completed ? '已调用工具' : '调用工具'
  // 没有映射的工具也写成一句完整的话：裸工具名（如“fa list”）出现在对话里人会看不懂
  return t ? t(completed ? 'surface:agentExecutionTimeline.usedToolName' : 'surface:agentExecutionTimeline.usingToolName', { name: fallback }) : `${completed ? '使用了 ' : '正在使用 '}${fallback}`
}

/** 参数值转摘要文本：映射里的 pageIndex/slideIndex 是数字，也要能作为目标展示。 */
function subjectValue(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return userText(value, 80)
}

/** FA 数据工具的参数里放的是资源名（deals、deal_todos…），显示成用户认得的说法。 */
const FA_RESOURCE_NAMES: Record<string, string> = {
  deals: '项目',
  deal_progress: '工作项',
  deal_tracklog: '对接记录',
  deal_call_reports: '立项评估',
  deal_closings: '交割记录',
  deal_todos: '待办',
  calendar_events: '日程',
  deal_documents: '项目文件',
  watermark_logs: '分发记录',
  deal_roadshow_summaries: '路演小结',
  investment_firms: '机构',
  investor_contacts: '投资人',
  investment_events: '投资事件',
  investment_event_rounds: '融资记录',
  custom_options: '选项',
  track_categories: '赛道分类',
  profiles: '同事',
  deal_state_changes: '状态变更记录',
  activity_log: '动态',
  deal_insights: '助手成果',
}

function firstSubjectValue(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = subjectValue(args[key])
    if (value) return value
  }
  return undefined
}

export function agentToolSubject(tool: DisplayAgentToolCall): string | undefined {
  const name = tool.name.toLowerCase()
  // PPT 的阶段与内容由进度卡承载；时间线不再显示 generate/style/draft 这类内部参数值。
  if (name === 'slides_draft') return undefined
  if (name.startsWith('connector_')) {
    const service = userText(tool.args.service, 40)
    const operation = userText(tool.args.name, 80) ?? userText(tool.args.query, 80)
    if (service && operation) return `${service} · ${operation}`
    if (operation) return operation
    if (service) return service
  }
  const subject = AGENT_TOOL_SUBJECTS[name]
  if (subject) {
    // FA 数据工具的 resource 参数先翻成“项目”“对接记录”这类名字
    const resource = tool.args.resource
    const args = typeof resource === 'string' && FA_RESOURCE_NAMES[resource]
      ? { ...tool.args, resourceLabel: FA_RESOURCE_NAMES[resource] }
      : tool.args
    if ('pair' in subject) {
      const primary = firstSubjectValue(args, subject.pair[0])
      const target = firstSubjectValue(args, subject.pair[1])
      if (primary && target) return `${primary} · ${target}`
      if (primary) return primary
      if (target) return target
    } else {
      const value = firstSubjectValue(args, subject.keys)
      if (value) return value
    }
    // 映射内但该工具没有专用目标参数时，只用适配器标题兜底，不回落到通用 key 顺序。
    return userText(tool.title, 80)
  }
  if (AGENT_TOOL_PRESENTATIONS[name]) return userText(tool.title, 80)
  for (const key of [
    'command', 'cmd', 'script', 'code', 'input', 'task', 'assignment',
    'query', 'search_query', 'keyword', 'prompt', 'path', 'filePath', 'file_path', 'title', 'documentTitle', 'url',
  ]) {
    const value = userText(tool.args[key], 80)
    if (value) return value
  }
  return userText(tool.title, 80)
}

export function agentToolCommand(tool: DisplayAgentToolCall): string | undefined {
  if (!/bash|command|terminal|shell/.test(tool.name.toLowerCase())) return undefined
  for (const key of ['command', 'cmd', 'script', 'code', 'input']) {
    const value = userText(tool.args[key], 12_000)
    if (value) return value
  }
  return undefined
}

export function agentToolResultSummary(result: unknown, t?: Translate): string | undefined {
  if (!result) return undefined
  if (typeof result === 'string') {
    try {
      return agentToolResultSummary(JSON.parse(result), t)
    } catch {
      return result.trim().slice(0, 120) || undefined
    }
  }
  if (typeof result !== 'object' || Array.isArray(result)) return undefined
  const record = result as Record<string, unknown>
  for (const key of ['results', 'items', 'messages', 'events', 'photos']) {
    if (Array.isArray(record[key])) return t
      ? t('surface:agentExecutionTimeline.countResults', { count: record[key].length })
      : `获得 ${record[key].length} 条结果`
  }
  for (const key of ['summary', 'message', 'title', 'documentTitle']) {
    const value = userText(record[key], 120)
    if (value) return value
  }
  for (const key of ['structuredContent', 'details', 'navigation', 'document', 'patch']) {
    const nested = record[key]
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue
    const value = agentToolResultSummary(nested, t)
    if (value) return value
  }
  return undefined
}

function punctuate(text: string): string {
  return /[。！？]$/.test(text) ? text : `${text}。`
}

function comparableText(text: string): string {
  return text.toLowerCase().replace(/[\s，。；：！？、,.!?;:「」『』“”\"'（）()]/g, '')
}

function resultRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      return resultRecord(JSON.parse(value))
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function committedDocumentTitle(tool: DisplayAgentToolCall): string | null {
  if (tool.name !== 'context_room_write_commit' || tool.status !== 'completed') return null
  const root = resultRecord(tool.result)
  const details = resultRecord(root?.details)
  const structured = resultRecord(root?.structuredContent)
  const navigation = resultRecord(details?.navigation)
    ?? resultRecord(structured?.navigation)
    ?? resultRecord(root?.navigation)
  const title = typeof navigation?.title === 'string' ? navigation.title.trim() : ''
  return title || null
}

function normalizeDocumentText(text: string): string {
  return text
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```\w*/g, ''))
    .replace(/<[^>]+>/g, '')
    .replace(/[#>*_~`\-[\](){}]/g, '')
    .replace(/[\s，。；：！？、,.!?;:「」『』“”\"'（）()]/g, '')
}

function documentSummaryFallback(answer: string, tools: DisplayAgentToolCall[]): string {
  const commit = [...tools].reverse().find((tool) => committedDocumentTitle(tool))
  if (!commit) return answer
  const title = committedDocumentTitle(commit)
  if (!title) return answer
  const documentText = normalizeDocumentText(tools
    .filter((tool) => tool.name === 'context_room_write_append' && tool.status === 'completed')
    .map((tool) => typeof tool.args.text === 'string' ? tool.args.text : '')
    .join('\n'))
  const normalizedAnswer = normalizeDocumentText(answer)
  if (normalizedAnswer.length < 320 || documentText.length < 320) return answer

  const chunks = Array.from(
    { length: Math.floor(normalizedAnswer.length / 40) },
    (_, index) => normalizedAnswer.slice(index * 40, index * 40 + 40),
  )
  const copied = chunks.filter((chunk) => documentText.includes(chunk)).length
  if (!chunks.length || copied / chunks.length < 0.6) return answer
  return `文档《${title}》已创建完成，内容已写入对应工作区。你可以在文档中继续查看或编辑。`
}

function filterActivityText(
  text: string,
  tool: DisplayAgentToolCall,
  nextTool?: DisplayAgentToolCall,
): string {
  const subject = agentToolSubject(tool)
  const labels = [agentToolLabel(tool, false), agentToolLabel(tool, true)]
  const repeated = new Set(labels.flatMap((label) => [
    label,
    `正在${label}`,
    ...(subject ? [`${label}${subject}`, `正在${label}${subject}`] : []),
  ]).map(comparableText))

  if (nextTool) {
    const nextLabel = agentToolLabel(nextTool, false)
    for (const prefix of ['', '接下来', '下一步', '然后']) repeated.add(comparableText(`${prefix}${nextLabel}`))
  }

  return (text.match(/[^。！？!?]+[。！？!?]?/g) ?? [text])
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !repeated.has(comparableText(sentence)))
    .join('')
}

export function agentToolStageText(
  tool: DisplayAgentToolCall,
  t?: Translate,
): string {
  if (tool.status === 'pending' || tool.status === 'running') {
    return ''
  }
  if (tool.status === 'error') {
    const error = tool.error?.slice(0, 120)
    if (t && (!error || error === '工具调用失败' || error === '工具调用失败。')) {
      return t('surface:agentExecutionTimeline.failed')
    }
    return punctuate(error || '工具调用失败')
  }
  if (tool.status === 'stopped') return t ? t('surface:agentExecutionTimeline.stopped') : '操作已停止。'

  const root = resultRecord(tool.result ?? tool.partialResult)
  const structured = resultRecord(root?.structuredContent) ?? resultRecord(root?.details) ?? root
  if (tool.name === 'context_room_document_read') {
    const title = userText(structured?.title, 80)
    const blockCount = structured?.blockCount
    const version = structured?.version
    if (title && typeof blockCount === 'number' && typeof version === 'number') {
      return t
        ? t('surface:agentExecutionTimeline.titleHasCountEditableBlocksAndWillBe', { title, count: blockCount, version })
        : `《${title}》当前有 ${blockCount} 个可编辑内容块，基于版本 ${version} 处理。`
    }
  }
  if (tool.name === 'context_room_patch_begin') {
    const summary = userText(tool.args.summary, 180)
    if (summary) return t
      ? t('surface:agentExecutionTimeline.changeScopeConfirmedSummary', { summary })
      : punctuate(`修改范围已确定：${summary}`)
  }
  if (tool.name === 'context_room_patch_hunk') {
    const sequence = structured?.acceptedSequence ?? tool.args.sequence
    const operation = tool.args.operation
    const markdown = typeof tool.args.markdown === 'string' ? tool.args.markdown.trim() : ''
    const action = operation === 'insert'
      ? (t ? t('surface:agentExecutionTimeline.insertContent') : '新增内容')
      : operation === 'replace'
        ? (t ? t('surface:agentExecutionTimeline.replaceContent') : '替换内容')
        : operation === 'delete'
          ? (t ? t('surface:agentExecutionTimeline.deleteContent') : '删除内容')
          : (t ? t('surface:agentExecutionTimeline.documentChange') : '文档修改')
    if (typeof sequence === 'number') {
      return t
        ? (markdown
          ? t('surface:agentExecutionTimeline.itemSequenceIsActionWithCountCharactersOf', { sequence, action, count: markdown.length })
          : t('surface:agentExecutionTimeline.itemSequenceIsAction', { sequence, action }))
        : markdown
          ? `第 ${sequence} 项为${action}，建议内容 ${markdown.length} 字。`
          : `第 ${sequence} 项为${action}。`
    }
  }

  const result = agentToolResultSummary(tool.result ?? tool.partialResult, t)
  if (!result) return ''
  const comparableResult = comparableText(result)
  const subject = agentToolSubject(tool)
  if (
    comparableResult === comparableText(subject ?? '')
    || comparableResult === comparableText(agentToolLabel(tool, false, t))
    || comparableResult === comparableText(agentToolLabel(tool, true, t))
    || /^(已)?(操作)?(完成|成功)$/.test(comparableResult)
  ) return ''
  return punctuate(result)
}

/**
 * run 活动的增量折叠器：事件按 seq 升序逐个喂入，避免每个事件都全量重放
 * 整个 run 的历史（全量重放是 O(N²)，工具多、流式 delta 多时把渲染线程卡死）。
 * 折叠器自身可变，快照（snapshotAgentRunActivity）输出不可变的展示对象。
 */
export interface AgentRunActivityAccumulator {
  steps: AgentActivityStep[]
  tools: DisplayAgentToolCall[]
  pendingText: string
  completedContent: string
  completed: boolean
  savedAnswer: string
}

export function createAgentRunActivityAccumulator(savedAnswer = ''): AgentRunActivityAccumulator {
  return { steps: [], tools: [], pendingText: '', completedContent: '', completed: false, savedAnswer }
}

/** 折叠单个事件，返回是否有可观察变化（无变化时调用方可跳过重渲染）。 */
export function foldAgentRunActivityEvent(acc: AgentRunActivityAccumulator, event: AgentEvent): boolean {
  if (isToolEvent(event)) {
    const nextTools = mergeAgentToolEvent(acc.tools, event)
    const payload = event.payload as { toolCallId?: unknown }
    if (typeof payload.toolCallId !== 'string') return false
    const tool = nextTools.find((candidate) => candidate.id === payload.toolCallId)
    if (!tool) return false
    const index = acc.steps.findIndex((step) => step.id === tool.id)
    if (index === -1) {
      const text = acc.pendingText.trim()
      if (text && acc.steps.length) {
        const previous = acc.steps[acc.steps.length - 1]!
        previous.afterText = filterActivityText(text, previous.tool, tool)
      }
      acc.steps.push({
        id: tool.id,
        sequence: event.seq,
        tool,
        beforeText: text && !acc.steps.length ? filterActivityText(text, tool) : '',
        afterText: '',
      })
      acc.pendingText = ''
    } else {
      acc.steps[index] = { ...acc.steps[index]!, tool }
    }
    acc.tools = nextTools
    return true
  }

  if (event.type === 'message.started') {
    // pi 自动重试重启消息体（#199）：丢弃上一波半截正文，从零重新累计
    if (!acc.pendingText) return false
    acc.pendingText = ''
    return true
  }

  if (event.type === 'message.delta') {
    const delta = (event.payload as { delta?: unknown }).delta
    if (typeof delta !== 'string' || !delta) return false
    acc.pendingText += delta
    return true
  }

  if (event.type === 'message.completed') {
    const content = (event.payload as { content?: unknown }).content
    if (typeof content !== 'string') return false
    acc.completedContent = content
    return true
  }

  if (
    event.type === 'run.failed'
    || event.type === 'run.cancelled'
    || event.type === 'run.interrupted'
  ) {
    const status: DisplayAgentToolStatus = event.type === 'run.failed' ? 'error' : 'stopped'
    acc.tools = acc.tools.map((tool) => tool.status === 'pending' || tool.status === 'running'
      ? { ...tool, status, completedAt: event.occurredAt }
      : tool)
    for (let index = 0; index < acc.steps.length; index += 1) {
      const tool = acc.tools.find((candidate) => candidate.id === acc.steps[index]!.id)
      if (tool) acc.steps[index] = { ...acc.steps[index]!, tool }
    }
    return true
  }

  if (event.type === 'run.completed') {
    if (acc.completed) return false
    acc.completed = true
    return true
  }

  return false
}

/** 按 seq 升序折叠一批事件（历史回放用；实时事件已在收到时保证升序）。 */
export function foldAgentRunActivityEvents(
  acc: AgentRunActivityAccumulator,
  events: AgentEvent[],
): boolean {
  let changed = false
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (foldAgentRunActivityEvent(acc, event)) changed = true
  }
  return changed
}

/** 输出不可变快照：steps 复制一份，避免折叠器后续变异污染已进入 React 状态的对象。 */
export function snapshotAgentRunActivity(acc: AgentRunActivityAccumulator): AgentRunActivity {
  const steps = acc.steps.map((step) => ({ ...step }))
  const hasTools = steps.length > 0
  if (!hasTools) {
    return {
      steps,
      pendingAnswer: '',
      finalAnswer: (acc.completedContent || acc.savedAnswer).trim(),
      hasTools,
      completed: acc.completed,
    }
  }

  const pendingAnswer = acc.completed ? '' : (acc.pendingText || acc.completedContent || acc.savedAnswer).trim()
  const finalAnswer = acc.completed
    ? documentSummaryFallback((acc.pendingText || acc.completedContent || acc.savedAnswer).trim(), acc.tools)
    : ''

  return {
    steps,
    pendingAnswer,
    finalAnswer,
    hasTools,
    completed: acc.completed,
  }
}

export function reduceAgentRunActivity(
  events: AgentEvent[],
  savedAnswer = '',
): AgentRunActivity {
  const acc = createAgentRunActivityAccumulator(savedAnswer)
  foldAgentRunActivityEvents(acc, events)
  return snapshotAgentRunActivity(acc)
}

export function reduceAgentRunEvents(events: AgentEvent[]): ReducedAgentRunEvents {
  const reduced: ReducedAgentRunEvents = {
    tools: [],
    reasoning: '',
    streamingContent: '',
    messageStarted: false,
    messageCompleted: false,
    lastSequence: 0,
  }
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    reduced.lastSequence = Math.max(reduced.lastSequence, event.seq)
    if (event.type === 'run.accepted' && !reduced.startedAt) reduced.startedAt = event.occurredAt
    if (event.type === 'run.started') reduced.startedAt = event.occurredAt
    if (
      event.type === 'run.completed' ||
      event.type === 'run.cancelled' ||
      event.type === 'run.failed' ||
      event.type === 'run.interrupted'
    ) {
      reduced.completedAt = event.occurredAt
      if (event.type !== 'run.completed') {
        const terminalStatus: DisplayAgentToolStatus = event.type === 'run.failed' ? 'error' : 'stopped'
        reduced.tools = reduced.tools.map((tool) => tool.status === 'pending' || tool.status === 'running'
          ? { ...tool, status: terminalStatus, completedAt: event.occurredAt }
          : tool)
      }
    }
    if (isToolEvent(event)) reduced.tools = mergeAgentToolEvent(reduced.tools, event)
    if (event.type === 'reasoning.delta') {
      const delta = (event.payload as { delta?: unknown }).delta
      if (typeof delta === 'string') reduced.reasoning += delta
    }
    if (event.type === 'message.started') {
      // run 中途再次 message.started = 运行时丢弃上一波半截输出从头重生成
      // （pi 自动重试，#199）：清空累计，防止多波 delta 拼出重复正文。
      // 首个 message.started 不清——a2a/cli 等运行时的 reasoning 可能先于它到达。
      if (reduced.messageStarted) {
        reduced.streamingContent = ''
        reduced.reasoning = ''
      }
      reduced.messageStarted = true
    }
    if (event.type === 'message.delta') {
      const delta = (event.payload as { delta?: unknown }).delta
      if (typeof delta === 'string') reduced.streamingContent += delta
    }
    if (event.type === 'message.completed') {
      const content = (event.payload as { content?: unknown }).content
      if (typeof content === 'string') reduced.streamingContent = content
      reduced.messageCompleted = true
    }
  }
  return reduced
}

export function subagentInvocationStatus(status: SubagentInvocationNode['status']): DisplayAgentToolStatus {
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'timed_out') return 'error'
  if (status === 'cancelled' || status === 'interrupted') return 'stopped'
  if (status === 'running') return 'running'
  return 'pending'
}

/**
 * 子代理展示名：父是本 run 直接挂「名字」；父是另一条调用（子代理调子代理）
 * 沿父链回溯拼成 "Slides Planner → Slides Builder"，箭头指向被调方。
 */
export function subagentChainLabel(
  invocation: SubagentInvocationNode,
  byId: Map<string, SubagentInvocationNode>,
  rootRunId: string,
): string {
  const chain = [invocation.agentName]
  const visited = new Set([invocation.id])
  let cursor = invocation
  while (cursor.parentRunId && cursor.parentRunId !== rootRunId && !visited.has(cursor.parentRunId)) {
    const parent = byId.get(cursor.parentRunId)
    if (!parent) break
    visited.add(parent.id)
    chain.unshift(parent.agentName)
    cursor = parent
  }
  return chain.join(' → ')
}

/**
 * 调度类工具（agent_dispatch / content_analysis / document_analysis）的结果
 * details 里带回它创建的子调用 id；该调用已作为子代理行展示时工具行不再重复。
 */
export function dispatchedInvocationId(tool: DisplayAgentToolCall): string | undefined {
  const record = tool.result ?? tool.partialResult
  if (!record || typeof record !== 'object') return undefined
  const details = (record as { details?: unknown }).details
  if (!details || typeof details !== 'object') return undefined
  const id = (details as { id?: unknown }).id
  return typeof id === 'string' ? id : undefined
}

/** 工具步骤与子代理行按发生时间归并成一条竖直时间线（V8 sort 稳定，同刻保持原序）。 */
export function buildTimelineRows(
  steps: AgentActivityStep[],
  invocations: SubagentInvocationNode[],
  rootRunId: string,
): TimelineRow[] {
  const byId = new Map(invocations.map((invocation) => [invocation.id, invocation]))
  const rows: TimelineRow[] = (byId.size
    ? steps.filter((step) => {
      const invocationId = dispatchedInvocationId(step.tool)
      return !invocationId || !byId.has(invocationId)
    })
    : steps
  ).map((step) => ({
    kind: 'tool' as const,
    key: step.id,
    at: Date.parse(step.tool.startedAt) || 0,
    step,
  }))
  for (const invocation of invocations) {
    rows.push({
      kind: 'subagent',
      key: `subagent-${invocation.id}`,
      at: Date.parse(invocation.startedAt ?? invocation.createdAt) || 0,
      subagent: {
        id: invocation.id,
        label: subagentChainLabel(invocation, byId, rootRunId),
        task: invocation.task,
        status: subagentInvocationStatus(invocation.status),
        startedAt: invocation.startedAt,
        completedAt: invocation.completedAt,
        errorMessage: invocation.errorMessage ?? (invocation.errorCode ? `错误码 ${invocation.errorCode}` : null),
        contextUsage: invocation.contextUsage ?? null,
        contextCompacting: invocation.contextCompacting === true,
      },
    })
  }
  return rows.sort((left, right) => left.at - right.at)
}

/**
 * 一次子代理调用的工具流折叠：过滤 tool.* 事件按 seq 递增喂入
 * mergeAgentToolEvent（runId 适配为 invocationId，仅作行标识用）。
 * 子代理与主 run 同一套运行时事件结构，折叠逻辑与主时间线完全一致。
 */
export function foldSubagentToolEvents(
  tools: DisplayAgentToolCall[],
  invocationId: string,
  events: SubagentInvocationEvent[],
): DisplayAgentToolCall[] {
  let next = tools
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (!isToolEvent({ type: event.type } as AgentEvent)) continue
    next = mergeAgentToolEvent(next, {
      id: event.id,
      sessionId: '',
      runId: invocationId,
      seq: event.seq,
      type: event.type,
      occurredAt: event.occurredAt,
      payload: event.payload,
    })
  }
  return next
}

/** 全量归约：历史回放/测试用。 */
export function reduceSubagentInvocationTools(
  invocationId: string,
  events: SubagentInvocationEvent[],
): DisplayAgentToolCall[] {
  return foldSubagentToolEvents([], invocationId, events)
}

/** 会话级上下文状态：最新用量快照 + 是否处于压缩中（hydrate 重放与实时事件共用）。 */
export interface AgentContextState {
  usage: AgentContextUsage | null
  compacting: boolean
}

/**
 * 折叠 context.usage / context.compaction 事件。事件按 occurredAt 排序后
 * 「后到者胜」：用量取最新快照，压缩态取最新信号。跨 run 的事件序列号
 * 互不相干，故不用 seq 排序。
 */
export function reduceAgentContextState(events: AgentEvent[]): AgentContextState {
  const sorted = [...events].sort((left, right) => left.occurredAt.localeCompare(right.occurredAt))
  const state: AgentContextState = { usage: null, compacting: false }
  for (const event of sorted) {
    if (event.type === 'context.usage') {
      const payload = event.payload as Partial<AgentContextUsage>
      if (typeof payload?.contextWindow === 'number' && payload.contextWindow > 0) {
        const segments = Array.isArray(payload.segments)
          ? payload.segments.filter((segment): segment is NonNullable<AgentContextUsage['segments']>[number] => (
            typeof segment?.key === 'string' && typeof segment?.tokens === 'number'
          ))
          : undefined
        state.usage = {
          tokens: typeof payload.tokens === 'number' ? payload.tokens : null,
          contextWindow: payload.contextWindow,
          percent: typeof payload.percent === 'number' ? payload.percent : null,
          ...(segments?.length ? { segments } : {}),
        }
      }
    } else if (event.type === 'context.compaction') {
      state.compacting = (event.payload as { active?: unknown }).active === true
    }
  }
  return state
}
