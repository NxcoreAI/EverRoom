import type { AgentEvent, SubagentInvocationEvent, SubagentInvocationNode } from '@nxcore/agent-contract'
import { describe, expect, it } from 'vitest'

import {
  agentToolKind,
  agentToolLabel,
  agentToolResultSummary,
  agentToolStageText,
  agentToolSubject,
  buildTimelineRows,
  createAgentRunActivityAccumulator,
  foldAgentRunActivityEvent,
  reduceAgentContextState,
  reduceAgentRunActivity,
  reduceSubagentInvocationTools,
  snapshotAgentRunActivity,
  subagentChainLabel,
  subagentInvocationStatus,
  type AgentActivityStep,
} from './agentRunActivity'
import { translate } from '../../i18n/LocaleContext'

function event(seq: number, type: AgentEvent['type'], payload: unknown = {}): AgentEvent {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    runId: 'run-1',
    seq,
    type,
    occurredAt: new Date(seq * 1_000).toISOString(),
    payload,
  }
}

describe('Agent run activity', () => {
  it('localizes generated tool status text without translating user-provided subjects', () => {
    const t = (message: string, values?: Record<string, string | number>) => translate('en-US', message, values)
    const tool = {
      id: 'read-1', runId: 'run-1', name: 'read_file', args: { path: '配置.md' },
      status: 'completed' as const, startedAt: new Date().toISOString(),
    }
    expect(agentToolLabel(tool, false, t)).toBe('Read file')
    expect(agentToolLabel(tool, true, t)).toBe('File read')
    expect(agentToolLabel({ ...tool, name: 'custom_tool' }, true, t)).toBe('Used custom tool')
    expect(agentToolResultSummary({ results: [1, 2] }, t)).toBe('2 results')
    expect(agentToolStageText({ ...tool, status: 'stopped' }, t)).toBe('Stopped')
    expect(agentToolSubject(tool)).toBe('配置.md')
  })

  it('labels dispatch tools as delegations instead of file edits (dispatch contains "patch")', () => {
    const t = (message: string, values?: Record<string, string | number>) => translate('en-US', message, values)
    const tool = {
      id: 'dispatch-1', runId: 'run-1', name: 'local_agent_dispatch', args: { task: '审查这个实现' },
      status: 'completed' as const, startedAt: new Date().toISOString(),
    }
    expect(agentToolLabel(tool, false, t)).toBe('Delegate to local Agent')
    expect(agentToolLabel(tool, true, t)).toBe('Delegated to local Agent')
    expect(agentToolLabel({ ...tool, name: 'agent_dispatch' }, true, t)).toBe('Subagent dispatched')
    expect(agentToolSubject(tool)).toBe('审查这个实现')
  })

  it('labels knowledge tools distinctly from web search and file reads', () => {
    const t = (message: string, values?: Record<string, string | number>) => translate('en-US', message, values)
    const tool = {
      id: 'wiki-1', runId: 'run-1', name: 'wiki_search', args: { query: 'OIDC 设备授权' },
      status: 'completed' as const, startedAt: new Date().toISOString(),
    }
    expect(agentToolLabel(tool, false, t)).toBe('Search the knowledge base')
    expect(agentToolLabel(tool, true, t)).toBe('Knowledge base search completed')
    expect(agentToolLabel({ ...tool, name: 'wiki_read' }, false, t)).toBe('Read knowledge base page')
    expect(agentToolLabel({ ...tool, name: 'wiki_read' }, true, t)).toBe('Knowledge base page read')
    expect(agentToolLabel({ ...tool, name: 'conversation_search' }, true, t)).toBe('Past conversations searched')
    expect(agentToolLabel({ ...tool, name: 'web_search' }, true, t)).toBe('Web search completed')
  })

  it('maps connector tools to distinct timeline presentations', () => {
    const tools = [
      { name: 'connector_search', args: { service: 'gmail', query: 'find messages' } },
      { name: 'connector_schema', args: { service: 'notion', name: 'create_page' } },
      { name: 'connector_apps', args: { service: 'github' } },
      { name: 'connector_run', args: { service: 'slack', name: 'send_message' } },
    ].map((tool, index) => ({
      id: `connector-${index}`,
      runId: 'run-1',
      status: 'running' as const,
      startedAt: new Date().toISOString(),
      ...tool,
    }))

    expect(tools.map((tool) => agentToolKind(tool.name))).toEqual(['search', 'schema', 'connector', 'action'])
    expect(tools.map((tool) => agentToolLabel(tool))).toEqual([
      '查找可用操作',
      '查看操作要求',
      '获取连接账户',
      '执行连接操作',
    ])
    expect(tools.map((tool) => agentToolSubject(tool))).toEqual([
      'gmail · find messages',
      'notion · create_page',
      'github',
      'slack · send_message',
    ])
  })

  const mappedToolNames = [
    'connector_apps', 'connector_run', 'connector_schema', 'connector_search',
    'connector_data_search', 'connector_record_get', 'connector_sync_status', 'send_notification',
    'submit_format_mapping', 'tool_search', 'context_room_document_intent', 'context_room_document_list',
    'context_room_document_read', 'context_room_document_delete', 'context_room_document_comment_add', 'context_room_list',
    'context_room_create', 'context_room_patch_begin', 'context_room_patch_commit', 'context_room_patch_hunk',
    'context_room_patch_abort', 'context_room_write_append', 'context_room_write_begin', 'context_room_write_commit',
    'context_room_write_abort', 'context_room_office_create', 'context_room_sheets_create', 'context_room_slides_create',
    'context_room_slides_set_page', 'context_room_slides_read', 'context_room_slides_edit', 'slides_draft',
    'slides_image_prewarm', 'slides_layout_validate', 'context_room_context_get', 'context_room_overview_regenerate',
    'context_room_correction_propose', 'context_room_correction_apply', 'context_room_correction_apply_citation', 'context_room_correction_revoke',
    'context_room_action_delete', 'context_room_task_create', 'context_room_task_complete', 'context_room_task_read',
    'context_room_task_start', 'context_room_task_update', 'context_room_task_clarify', 'context_room_task_attach',
    'context_room_schedule_create', 'room_task_create', 'room_schedule_create', 'room_context_get',
    'room_analysis', 'room_correction_draft', 'content_analysis', 'document_analysis',
    'document_draft', 'document_export', 'document_import_search', 'document_import_preview',
    'document_import_commit', 'document_parse_native', 'document_read_artifact', 'document_read_content',
    'document_analyze_visuals', 'document_validate_artifact', 'route_mindmap_finalize', 'diary_source_read',
    'memory_search', 'screen_memory_search', 'conversation_search', 'wiki_search',
    'wiki_read', 'web_search', 'web_fetch', 'agent_catalog',
    'agent_dispatch', 'local_agent_dispatch', 'lite_assist', 'agent_conversation_query',
    'subagent_submit_result', 'agent_schedule_list', 'agent_schedule_run', 'everroom',
    'everroom_fetch', 'everroom_list_rooms', 'everroom_search', 'everroom_read_file',
    'everroom_get_rules', 'everroom_get_status', 'everroom_register_file', 'everroom_submit',
    'everroom_submit_status', 'project_dossier', 'bp_template_get', 'read_file', 'read', 'write_file',
    'write', 'edit', 'patch', 'apply_patch',
    'glob', 'grep', 'list_dir', 'ls',
    'bash', 'shell', 'command', 'terminal',
    'search', 'think', 'create', 'delete',
    'move', 'tool',
  ] as const

  function toolNamed(name: string, args: Record<string, unknown> = {}) {
    return {
      id: name,
      runId: 'run-1',
      name,
      args,
      status: 'running' as const,
      startedAt: new Date().toISOString(),
    }
  }

  const zh = (message: string, values?: Record<string, string | number>) => translate('zh-CN', message, values)
  const en = (message: string, values?: Record<string, string | number>) => translate('en-US', message, values)

  it('gives every mapped tool a distinct localized running/completed label', () => {
    for (const name of mappedToolNames) {
      const runningZh = agentToolLabel(toolNamed(name), false, zh)
      const completedZh = agentToolLabel(toolNamed(name), true, zh)
      expect(runningZh, name).toBeTruthy()
      expect(runningZh, name).not.toBe(name)
      expect(completedZh, name).not.toBe(name)
      expect(completedZh, name).not.toBe(runningZh)

      const runningEn = agentToolLabel(toolNamed(name), false, en)
      const completedEn = agentToolLabel(toolNamed(name), true, en)
      expect(runningEn, name).toBeTruthy()
      expect(runningEn, name).not.toBe(name)
      expect(completedEn, name).not.toBe(runningEn)
    }
  })

  it('does not misclassify document, image, memory, or search tools by name substring', () => {
    expect(agentToolLabel(toolNamed('document_draft'), false, zh)).toBe('起草文档')
    expect(agentToolLabel(toolNamed('document_analysis'), false, zh)).toBe('分析文档')
    expect(agentToolLabel(toolNamed('document_draft'), false, zh)).not.toBe('读取文件')
    expect(agentToolLabel(toolNamed('document_analysis'), false, zh)).not.toBe('读取文件')
    expect(agentToolLabel(toolNamed('document_import_search'), false, zh)).not.toBe('搜索网页')
    expect(agentToolLabel(toolNamed('slides_image_prewarm'), false, zh)).not.toBe('查看图像')
    expect(agentToolLabel(toolNamed('screen_memory_search'), false, zh)).not.toBe('查询个人记忆')
    expect(agentToolLabel(toolNamed('everroom_search'), false, zh)).not.toBe('搜索网页')
    expect(agentToolLabel(toolNamed('room_schedule_create'), false, zh)).not.toContain('执行')
    expect(agentToolLabel(toolNamed('context_room_task_create'), false, zh)).not.toContain('执行')
  })

  it('falls back to a full sentence for unknown tools instead of guessing a family', () => {
    expect(agentToolLabel(toolNamed('zzz_unknown_tool'), false, zh)).toBe('正在使用 zzz unknown tool')
    expect(agentToolLabel(toolNamed('zzz_unknown_tool'), true, zh)).toBe('使用了 zzz unknown tool')
    expect(agentToolLabel(toolNamed('zzz_document_tool'), false, zh)).toBe('正在使用 zzz document tool')
    expect(agentToolLabel(toolNamed('zzz_unknown_tool'), false, en)).toBe('Using zzz unknown tool')
  })

  it('shows FA data tools as plain Chinese actions with a readable subject', () => {
    expect(agentToolLabel(toolNamed('fa_list'), false, zh)).toBe('查一类记录')
    expect(agentToolLabel(toolNamed('fa_list'), true, zh)).toBe('已查一类记录')
    expect(agentToolSubject(toolNamed('fa_list', { resource: 'deals' }))).toBe('项目')
    expect(agentToolSubject(toolNamed('fa_list', { resource: 'deal_tracklog', search: '红杉' }))).toBe('红杉')
    expect(agentToolLabel(toolNamed('fa_transition_deal'), false, zh)).toBe('改项目状态')
    expect(agentToolSubject(toolNamed('fa_transition_deal', { to: 'Pitch' }))).toBe('Pitch')
    expect(agentToolLabel(toolNamed('fa_investor_match'), false, zh)).toBe('匹配投资人')
    expect(agentToolLabel(toolNamed('cloud_drive_read'), false, zh)).toBe('读云盘文件')
    expect(agentToolSubject(toolNamed('cloud_drive_read', { fileName: '融资材料/BP.pdf' }))).toBe('融资材料/BP.pdf')
  })

  it('prefers the real target argument for mapped tools', () => {
    expect(agentToolSubject(toolNamed('document_draft', { code: 'not-the-target', input: 'not-the-target', title: '季度报告' }))).toBe('季度报告')
    expect(agentToolSubject(toolNamed('document_draft', { instruction: '续写第三章' }))).toBe('续写第三章')
    expect(agentToolSubject(toolNamed('context_room_slides_create', { title: '产品发布' }))).toBe('产品发布')
    expect(agentToolSubject(toolNamed('document_import_search', { query: '季度复盘' }))).toBe('季度复盘')
    expect(agentToolSubject(toolNamed('agent_dispatch', { agentId: 'researcher', task: '调研竞品' }))).toBe('researcher · 调研竞品')
    expect(agentToolSubject(toolNamed('context_room_slides_set_page', { slideIndex: 2 }))).toBe('2')
    expect(agentToolSubject(toolNamed('everroom_read_file', { fileId: 'file-9' }))).toBe('file-9')
    expect(agentToolSubject(toolNamed('screen_memory_search', { query: '报价单' }))).toBe('报价单')
    // 未映射工具仍走原来的通用 key 顺序。
    expect(agentToolSubject(toolNamed('zzz_unknown_tool', { command: 'ls' }))).toBe('ls')
  })

  it('maps tool kinds from the same explicit table and leaves unknown tools as other', () => {
    expect(agentToolKind('document_draft')).toBe('document')
    expect(agentToolKind('document_analysis')).toBe('document')
    expect(agentToolKind('slides_image_prewarm')).toBe('image')
    expect(agentToolKind('screen_memory_search')).toBe('memory')
    expect(agentToolKind('context_room_task_create')).toBe('task')
    expect(agentToolKind('context_room_slides_create')).toBe('slides')
    expect(agentToolKind('everroom_search')).toBe('search')
    expect(agentToolKind('zzz_unknown_tool')).toBe('other')
    expect(agentToolKind('zzz_document_tool')).toBe('other')
    expect(agentToolKind('zzz_image_tool')).toBe('other')
  })

  it('keeps commentary and tools in event order and separates the final answer', () => {
    const activity = reduceAgentRunActivity([
      event(1, 'run.started'),
      event(2, 'message.delta', { delta: '先读取配置。' }),
      event(3, 'tool.started', { toolCallId: 'read-1', name: 'read_file', args: { path: 'app.ts' } }),
      event(4, 'tool.updated', { toolCallId: 'read-1', partialResult: { bytes: 20 } }),
      event(5, 'tool.completed', { toolCallId: 'read-1', result: { bytes: 40 } }),
      event(6, 'message.delta', { delta: '已找到入口，继续检查调用方。' }),
      event(7, 'tool.started', { toolCallId: 'search-1', name: 'search', args: { query: 'start' } }),
      event(8, 'tool.completed', { toolCallId: 'search-1', result: { results: [1, 2] } }),
      event(9, 'message.delta', { delta: '检查完成，调用关系正常。' }),
      event(10, 'message.completed', { content: '先读取配置。已找到入口，继续检查调用方。检查完成，调用关系正常。' }),
      event(11, 'run.completed'),
    ])

    expect(activity.steps).toHaveLength(2)
    expect(activity.steps[0]).toMatchObject({
      beforeText: '先读取配置。',
      afterText: '已找到入口，继续检查调用方。',
      tool: { id: 'read-1', status: 'completed', result: { bytes: 40 } },
    })
    expect(activity.pendingAnswer).toBe('')
    expect(activity.finalAnswer).toBe('检查完成，调用关系正常。')
  })

  it('keeps partial text and the terminal tool state when a run fails', () => {
    const activity = reduceAgentRunActivity([
      event(1, 'message.delta', { delta: '正在读取。' }),
      event(2, 'tool.started', { toolCallId: 'read-1', name: 'read_file', args: {} }),
      event(3, 'run.failed', { message: '读取失败' }),
    ])

    expect(activity.completed).toBe(false)
    expect(activity.pendingAnswer).toBe('')
    expect(activity.finalAnswer).toBe('')
    expect(activity.steps).toMatchObject([{
      beforeText: '正在读取。',
      tool: { id: 'read-1', status: 'error' },
    }])
  })

  it('provides factual stage text when tools finish before the only assistant answer', () => {
    const events = [
      event(1, 'run.started'),
      event(2, 'tool.started', {
        toolCallId: 'read-1', name: 'context_room_document_read', args: { title: '后端技术文档' },
      }),
      event(3, 'tool.completed', {
        toolCallId: 'read-1', name: 'context_room_document_read', result: { title: '后端技术文档' },
      }),
      event(4, 'tool.started', {
        toolCallId: 'patch-1', name: 'context_room_patch_begin', args: { title: '后端技术文档' },
      }),
      event(5, 'tool.completed', {
        toolCallId: 'patch-1', name: 'context_room_patch_begin', result: { summary: '已准备续写内容' },
      }),
      event(6, 'message.delta', { delta: '文档续写已经准备完成。' }),
      event(7, 'message.completed', { content: '文档续写已经准备完成。' }),
    ]
    const streaming = reduceAgentRunActivity(events)

    expect(streaming.steps).toHaveLength(2)
    expect(agentToolStageText(streaming.steps[0]!.tool)).toBe('')
    expect(agentToolStageText(streaming.steps[1]!.tool)).toBe('已准备续写内容。')
    expect(streaming.pendingAnswer).toBe('文档续写已经准备完成。')
    expect(streaming.finalAnswer).toBe('')

    const completed = reduceAgentRunActivity([...events, event(8, 'run.completed')])
    expect(completed.pendingAnswer).toBe('')
    expect(completed.finalAnswer).toBe('文档续写已经准备完成。')
  })

  it('shows distinct stage facts for the document patch tool chain', () => {
    const tools = [
      event(1, 'tool.completed', {
        toolCallId: 'read-1',
        name: 'context_room_document_read',
        result: { structuredContent: { title: '后端技术文档', version: 3, blockCount: 8 } },
      }),
      event(2, 'tool.completed', {
        toolCallId: 'begin-1',
        name: 'context_room_patch_begin',
        args: { summary: '补充部署与排障说明' },
        result: { structuredContent: { state: 'running' } },
      }),
      event(3, 'tool.completed', {
        toolCallId: 'hunk-1',
        name: 'context_room_patch_hunk',
        args: { sequence: 1, operation: 'replace', markdown: '新的部署说明' },
        result: { structuredContent: { acceptedSequence: 1 } },
      }),
      event(4, 'tool.completed', {
        toolCallId: 'commit-1',
        name: 'context_room_patch_commit',
        result: { structuredContent: { message: '修改建议已准备好，需要用户审阅后才会应用。' } },
      }),
    ]
    const activity = reduceAgentRunActivity(tools)

    expect(activity.steps.map((step) => agentToolStageText(step.tool))).toEqual([
      '《后端技术文档》当前有 8 个可编辑内容块，基于版本 3 处理。',
      '修改范围已确定：补充部署与排障说明。',
      '第 1 项为替换内容，建议内容 6 字。',
      '修改建议已准备好，需要用户审阅后才会应用。',
    ])
  })

  it('removes tool status narration while preserving meaningful commentary', () => {
    const activity = reduceAgentRunActivity([
      event(1, 'message.delta', { delta: '开始创建文档：个人知识管理指南。' }),
      event(2, 'tool.started', {
        toolCallId: 'begin-1', name: 'context_room_write_begin', args: { title: '个人知识管理指南' },
      }),
      event(3, 'tool.completed', {
        toolCallId: 'begin-1', name: 'context_room_write_begin', result: { title: '个人知识管理指南' },
      }),
      event(4, 'message.delta', { delta: '接下来写入文档内容。' }),
      event(5, 'tool.started', {
        toolCallId: 'append-1', name: 'context_room_write_append', args: { title: '个人知识管理指南' },
      }),
      event(6, 'tool.completed', {
        toolCallId: 'append-1', name: 'context_room_write_append', result: { title: '个人知识管理指南' },
      }),
      event(7, 'message.delta', { delta: '正文包含信息收集、组织与复盘三个部分。接下来提交新文档。' }),
      event(8, 'tool.started', {
        toolCallId: 'commit-1', name: 'context_room_write_commit', args: { title: '个人知识管理指南' },
      }),
      event(9, 'tool.completed', {
        toolCallId: 'commit-1', name: 'context_room_write_commit', result: { title: '个人知识管理指南' },
      }),
    ])

    expect(activity.steps.map((step) => step.beforeText)).toEqual(['', '', ''])
    expect(activity.steps.map((step) => step.afterText)).toEqual([
      '',
      '正文包含信息收集、组织与复盘三个部分。',
      '',
    ])
    expect(activity.steps.map((step) => agentToolStageText(step.tool))).toEqual(['', '', ''])
  })

  it('replaces copied document content with a short completion message', () => {
    const document = '数据库技术文档介绍数据模型、索引设计、事务隔离、查询优化和备份恢复。'.repeat(18)
    const activity = reduceAgentRunActivity([
      event(1, 'tool.started', {
        toolCallId: 'append-1', name: 'context_room_write_append', args: { text: document },
      }),
      event(2, 'tool.completed', {
        toolCallId: 'append-1', name: 'context_room_write_append', result: { acceptedSequence: 1 },
      }),
      event(3, 'tool.started', {
        toolCallId: 'commit-1', name: 'context_room_write_commit', args: { finalSequence: 1 },
      }),
      event(4, 'tool.completed', {
        toolCallId: 'commit-1',
        name: 'context_room_write_commit',
        result: { details: { navigation: { title: '数据库技术指南' } } },
      }),
      event(5, 'message.delta', { delta: document }),
      event(6, 'run.completed'),
    ])

    expect(activity.finalAnswer).toBe(
      '文档《数据库技术指南》已创建完成，内容已写入对应工作区。你可以在文档中继续查看或编辑。',
    )
  })

  it('preserves a genuine short document summary', () => {
    const summary = '文档已完成，涵盖数据模型、索引设计和事务隔离，并补充了查询优化与备份建议。'
    const activity = reduceAgentRunActivity([
      event(1, 'tool.started', {
        toolCallId: 'append-1', name: 'context_room_write_append', args: { text: '数据库正文。'.repeat(80) },
      }),
      event(2, 'tool.completed', {
        toolCallId: 'append-1', name: 'context_room_write_append', result: { acceptedSequence: 1 },
      }),
      event(3, 'tool.started', {
        toolCallId: 'commit-1', name: 'context_room_write_commit', args: { finalSequence: 1 },
      }),
      event(4, 'tool.completed', {
        toolCallId: 'commit-1',
        name: 'context_room_write_commit',
        result: { details: { navigation: { title: '数据库技术指南' } } },
      }),
      event(5, 'message.delta', { delta: summary }),
      event(6, 'run.completed'),
    ])

    expect(activity.finalAnswer).toBe(summary)
  })

  it('drops the abandoned retry wave when the run restarts its message body (#199)', () => {
    const activity = reduceAgentRunActivity([
      event(1, 'tool.started', { toolCallId: 'read-1', name: 'read_file', args: {} }),
      event(2, 'tool.completed', { toolCallId: 'read-1', name: 'read_file', result: { content: 'ok' } }),
      event(3, 'message.started', { role: 'assistant' }),
      event(4, 'message.delta', { delta: '第一波半截正文' }),
      // pi 自动重试：上一波被运行时丢弃，message.started 重发表示从头生成
      event(5, 'message.started', { role: 'assistant' }),
      event(6, 'message.delta', { delta: '第二波完整正文' }),
      event(7, 'run.completed'),
    ])

    expect(activity.finalAnswer).toBe('第二波完整正文')
    expect(activity.pendingAnswer).toBe('')
  })

  it('reduces context usage and compaction events to session-level state', () => {
    // 空历史：未知用量、未压缩。
    expect(reduceAgentContextState([])).toEqual({ usage: null, compacting: false })

    // 后到者胜：用量取最新快照，压缩态取最新信号（occurredAt 排序，跨 run 亦可）。
    const state = reduceAgentContextState([
      event(1, 'run.started'),
      event(2, 'context.usage', { tokens: 1000, contextWindow: 128000, percent: 0.78 }),
      event(3, 'context.compaction', { active: true, reason: 'threshold' }),
      event(4, 'context.compaction', { active: false, reason: 'threshold' }),
      event(5, 'context.usage', { tokens: 6000, contextWindow: 128000, percent: 4.7 }),
    ])
    expect(state.usage).toEqual({ tokens: 6000, contextWindow: 128000, percent: 4.7 })
    expect(state.compacting).toBe(false)

    // 压缩刚结束、新用量未到：tokens/percent 为 null，仅窗口保留。
    const postCompaction = reduceAgentContextState([
      event(1, 'context.usage', { tokens: 1000, contextWindow: 128000, percent: 0.78 }),
      event(2, 'context.compaction', { active: false, reason: 'overflow' }),
      event(3, 'context.usage', { tokens: null, contextWindow: 128000, percent: null }),
    ])
    expect(postCompaction.usage).toEqual({ tokens: null, contextWindow: 128000, percent: null })

    // 非法窗口（<=0）的快照不采纳，保留上一个合法值。
    const guarded = reduceAgentContextState([
      event(1, 'context.usage', { tokens: 1000, contextWindow: 128000, percent: 0.78 }),
      event(2, 'context.usage', { tokens: 5, contextWindow: 0, percent: 0 }),
    ])
    expect(guarded.usage).toEqual({ tokens: 1000, contextWindow: 128000, percent: 0.78 })

    // 占用构成随快照透传；畸形段（缺 key/tokens）被丢弃，空段不挂字段。
    const segmented = reduceAgentContextState([
      event(1, 'context.usage', {
        tokens: 41000,
        contextWindow: 128000,
        percent: 32,
        segments: [
          { key: 'systemPrompt', tokens: 5200 },
          { key: 'unknown', tokens: 999 },
          { key: 'tools', tokens: 12000 },
        ],
      }),
      event(2, 'context.usage', { tokens: 5000, contextWindow: 128000, percent: 3.9, segments: [] }),
    ])
    expect(segmented.usage).toEqual({
      tokens: 5000,
      contextWindow: 128000,
      percent: 3.9,
    })
  })
})

describe('ACP channel tool events', () => {
  it('keeps the adapter title across merges and surfaces it as subject fallback', () => {
    const started = event(1, 'tool.started', {
      toolCallId: 'tc-1', name: 'shell', title: 'Bash(git status)', args: { command: 'git status' },
    })
    const completed = event(2, 'tool.completed', {
      toolCallId: 'tc-1', result: { stdout: 'clean' },
    })
    const activity = reduceAgentRunActivity([started, completed])
    expect(activity.hasTools).toBe(true)
    const tool = activity.steps[0]!.tool
    expect(tool.title).toBe('Bash(git status)')
    expect(tool.status).toBe('completed')
    // args.command 优先于 title 作 subject；command 全文走 agentToolCommand。
    expect(agentToolSubject(tool)).toBe('git status')
  })

  it('derives subjects from file_path and falls back to the adapter title', () => {
    expect(agentToolSubject({
      id: 'e', runId: 'r', name: 'edit', args: { file_path: '/w/src/app.ts' },
      status: 'running', startedAt: 'x',
    })).toBe('/w/src/app.ts')
    expect(agentToolSubject({
      id: 'g', runId: 'r', name: 'think', args: {}, title: 'Considering next steps',
      status: 'running', startedAt: 'x',
    })).toBe('Considering next steps')
  })

  it('labels and summarizes ACP kind-derived names', () => {
    const t = (message: string, values?: Record<string, string | number>) => translate('zh-CN', message, values)
    expect(agentToolLabel({ id: 'a', runId: 'r', name: 'web_fetch', args: {}, status: 'completed', startedAt: 'x' }, true, t)).toBe('已获取网页')
    expect(agentToolLabel({ id: 'b', runId: 'r', name: 'search', args: {}, status: 'running', startedAt: 'x' }, false, t)).toBe('搜索')
    expect(agentToolLabel({ id: 'c', runId: 'r', name: 'shell', args: {}, status: 'running', startedAt: 'x' }, false, t)).toBe('运行命令')
  })
})

describe('subagent timeline rows', () => {
  function invocation(overrides: Partial<SubagentInvocationNode> & { id: string }): SubagentInvocationNode {
    return {
      agentDefinitionId: 'researcher',
      agentRevisionId: 'revision-1',
      source: 'primary_agent',
      parentSessionId: 'session-1',
      parentRunId: 'run-1',
      task: '研究任务',
      input: null,
      status: 'completed',
      result: null,
      errorCode: null,
      errorMessage: null,
      createdAt: '2026-09-29T10:00:02.000Z',
      startedAt: '2026-09-29T10:00:02.000Z',
      completedAt: '2026-09-29T10:00:30.000Z',
      agentName: 'Researcher',
      ...overrides,
    }
  }

  it('labels nested invocations with the parent chain and keeps run-level ones plain', () => {
    const byId = new Map([
      ['parent-inv', invocation({ id: 'parent-inv', agentName: 'Document Writer' })],
      ['child-inv', invocation({
        id: 'child-inv',
        agentName: 'Content Analyst',
        parentRunId: 'parent-inv',
      })],
    ])
    expect(subagentChainLabel(byId.get('parent-inv')!, byId, 'run-1')).toBe('Document Writer')
    expect(subagentChainLabel(byId.get('child-inv')!, byId, 'run-1')).toBe('Document Writer → Content Analyst')
    // 链路中断（父调用不在树里）时退回单名
    expect(subagentChainLabel(byId.get('child-inv')!, new Map(), 'run-1')).toBe('Content Analyst')
  })

  it('merges tool steps and subagent invocations into one chronological list', () => {
    const steps: AgentActivityStep[] = [{
      id: 'dispatch-1',
      sequence: 1,
      tool: {
        id: 'dispatch-1', runId: 'run-1', name: 'document_draft', args: {},
        status: 'completed', startedAt: '2026-09-29T10:00:01.000Z',
        completedAt: '2026-09-29T10:01:00.000Z',
      },
      beforeText: '',
      afterText: '',
    }]
    const invocations = [
      invocation({
        id: 'nested-inv',
        agentName: 'Content Analyst',
        parentRunId: 'parent-inv',
        status: 'running',
        createdAt: '2026-09-29T10:00:20.000Z',
        startedAt: '2026-09-29T10:00:21.000Z',
        completedAt: null,
      }),
      invocation({
        id: 'parent-inv',
        agentName: 'Document Writer',
        status: 'running',
        completedAt: null,
        contextUsage: { tokens: 41_200, contextWindow: 128_000, percent: 32.2 },
        contextCompacting: true,
      }),
    ]
    const rows = buildTimelineRows(steps, invocations, 'run-1')
    expect(rows.map((row) => row.key)).toEqual(['dispatch-1', 'subagent-parent-inv', 'subagent-nested-inv'])
    expect(rows[0]!.kind).toBe('tool')
    const parentRow = rows[1]!
    expect(parentRow.kind).toBe('subagent')
    if (parentRow.kind === 'subagent') {
      expect(parentRow.subagent.label).toBe('Document Writer')
      expect(parentRow.subagent.status).toBe('running')
      // 子代理自己的上下文用量/压缩态透传给时间线行（圆环据此渲染）。
      expect(parentRow.subagent.contextUsage).toEqual({ tokens: 41_200, contextWindow: 128_000, percent: 32.2 })
      expect(parentRow.subagent.contextCompacting).toBe(true)
    }
    const nestedRow = rows[2]!
    expect(nestedRow.kind).toBe('subagent')
    if (nestedRow.kind === 'subagent') {
      expect(nestedRow.subagent.label).toBe('Document Writer → Content Analyst')
      expect(nestedRow.subagent.status).toBe('running')
    }
  })
  it('调度类工具行在它的子代理行已展示时去重：只留子代理那一步', () => {
    const dispatchStep = (id: string, invocationId: string | undefined): AgentActivityStep => ({
      id,
      sequence: 1,
      tool: {
        id, runId: 'run-1', name: 'agent_dispatch', args: { agentId: 'researcher', task: '研究任务' },
        status: 'completed', startedAt: '2026-09-29T10:00:01.000Z',
        completedAt: '2026-09-29T10:00:30.000Z',
        ...(invocationId
          ? { result: { content: JSON.stringify({ invocationId }), details: { id: invocationId, agentDefinitionId: 'researcher' } } }
          : {}),
      },
      beforeText: '',
      afterText: '',
    })
    const invocations = [invocation({ id: 'inv-9', agentName: 'Researcher', status: 'running', completedAt: null })]

    // 调用已展示：dispatch 工具行去重，只留子代理行。
    const deduped = buildTimelineRows([dispatchStep('d-1', 'inv-9')], invocations, 'run-1')
    expect(deduped.map((row) => row.kind)).toEqual(['subagent'])
    expect(deduped[0]!.key).toBe('subagent-inv-9')

    // 调用不在展示列表（派发失败没产生调用 / 轮询未到）：工具行保留。
    const kept = buildTimelineRows([dispatchStep('d-1', 'inv-9')], [], 'run-1')
    expect(kept.map((row) => row.kind)).toEqual(['tool'])

    // 结果未回的运行中 dispatch 行照常显示，调用行出现后自然去重。
    const pending = buildTimelineRows([dispatchStep('d-2', undefined)], invocations, 'run-1')
    expect(pending.map((row) => row.kind)).toEqual(['tool', 'subagent'])
  })


  it('maps invocation terminal statuses and surfaces the error message', () => {
    expect(subagentInvocationStatus('accepted')).toBe('pending')
    expect(subagentInvocationStatus('running')).toBe('running')
    expect(subagentInvocationStatus('completed')).toBe('completed')
    expect(subagentInvocationStatus('failed')).toBe('error')
    expect(subagentInvocationStatus('timed_out')).toBe('error')
    expect(subagentInvocationStatus('cancelled')).toBe('stopped')
    expect(subagentInvocationStatus('interrupted')).toBe('stopped')
    const rows = buildTimelineRows([], [invocation({
      id: 'failed-inv',
      status: 'failed',
      errorCode: 'timeout',
      errorMessage: null,
    })], 'run-1')
    expect(rows[0]!.kind).toBe('subagent')
    if (rows[0]!.kind === 'subagent') {
      expect(rows[0]!.subagent.status).toBe('error')
      expect(rows[0]!.subagent.errorMessage).toBe('错误码 timeout')
    }
  })

  it('incremental fold matches the full replay for a mixed tool/stream/failure run', () => {
    const events: AgentEvent[] = [
      event(1, 'run.started'),
      event(2, 'reasoning.delta', { delta: '想想。' }),
      event(3, 'message.delta', { delta: '先看一眼' }),
      event(4, 'tool.started', { toolCallId: 'search-1', name: 'web_search', args: { query: 'EverRoom' } }),
      event(5, 'message.delta', { delta: '，再搜' }),
      event(6, 'tool.completed', { toolCallId: 'search-1', result: { results: [1, 2, 3] } }),
      event(7, 'tool.started', { toolCallId: 'read-1', name: 'read_file', args: { path: 'a.md' } }),
      event(8, 'tool.failed', { toolCallId: 'read-1', message: '不存在' }),
      // pi 自动重试：重启消息体丢弃上一波半截正文
      event(9, 'message.started', { role: 'assistant' }),
      event(10, 'message.delta', { delta: '重写正文' }),
      event(11, 'tool.started', { toolCallId: 'read-2', name: 'read_file', args: { path: 'b.md' } }),
      event(12, 'tool.completed', { toolCallId: 'read-2', result: 'ok' }),
      event(13, 'run.failed', { message: '中断' }),
    ]
    const full = reduceAgentRunActivity(events)

    const acc = createAgentRunActivityAccumulator()
    for (const item of events) foldAgentRunActivityEvent(acc, item)
    const incremental = snapshotAgentRunActivity(acc)

    expect(incremental).toEqual(full)
    expect(incremental.steps.map((step) => step.id)).toEqual(['search-1', 'read-1', 'read-2'])
    expect(incremental.completed).toBe(false)

    // 无观察变化的事件必须返回 false（跳过无谓重渲染）；正文/思考的清空
    // 属于消息流（reduceAgentRunEvents/useAgentSession），不在活动折算范围。
    const settled = createAgentRunActivityAccumulator()
    foldAgentRunActivityEvent(settled, event(1, 'run.started'))
    foldAgentRunActivityEvent(settled, event(2, 'message.started', { role: 'assistant' }))
    expect(foldAgentRunActivityEvent(settled, event(3, 'message.started', { role: 'assistant' }))).toBe(false)
    expect(foldAgentRunActivityEvent(settled, event(4, 'run.completed'))).toBe(true)
    expect(foldAgentRunActivityEvent(settled, event(5, 'run.completed'))).toBe(false)
    expect(foldAgentRunActivityEvent(settled, event(6, 'reasoning.delta', { delta: '忽略' }))).toBe(false)
    expect(foldAgentRunActivityEvent(settled, event(7, 'message.delta', { delta: '' }))).toBe(false)
  })

  it('snapshot copies steps so later fold mutations do not leak into previous snapshots', () => {
    const acc = createAgentRunActivityAccumulator()
    foldAgentRunActivityEvent(acc, event(1, 'tool.started', { toolCallId: 'a-1', name: 'web_search', args: {} }))
    const first = snapshotAgentRunActivity(acc)
    foldAgentRunActivityEvent(acc, event(2, 'message.delta', { delta: '第一段话' }))
    foldAgentRunActivityEvent(acc, event(3, 'tool.started', { toolCallId: 'b-2', name: 'read_file', args: {} }))
    const second = snapshotAgentRunActivity(acc)
    // 新工具到达时会把积压正文写进上一个 step 的 afterText；早先的快照不能被改到。
    expect(first.steps[0]!.afterText).toBe('')
    expect(second.steps[0]!.afterText).not.toBe('')
    expect(acc.steps[0]!.afterText).toBe(second.steps[0]!.afterText)
  })
})

describe('subagent invocation tool flow', () => {
  function invocationEvent(seq: number, type: SubagentInvocationEvent['type'], payload: unknown = {}): SubagentInvocationEvent {
    return {
      id: `inv-event-${seq}`,
      invocationId: 'inv-1',
      seq,
      type,
      payload,
      occurredAt: new Date(seq * 1_000).toISOString(),
    }
  }

  it('folds tool events into display calls and skips non-tool events', () => {
    const tools = reduceSubagentInvocationTools('inv-1', [
      invocationEvent(1, 'run.started'),
      invocationEvent(2, 'tool.requested', { toolCallId: 'call-1', name: 'wiki_search', args: { query: 'EverRoom' } }),
      invocationEvent(3, 'tool.started', { toolCallId: 'call-1' }),
      invocationEvent(4, 'tool.completed', { toolCallId: 'call-1', name: 'wiki_search', result: { results: [1, 2, 3] } }),
      invocationEvent(5, 'message.completed', { role: 'assistant', content: '完成。' }),
    ])
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({
      id: 'call-1',
      name: 'wiki_search',
      runId: 'inv-1',
      status: 'completed',
    })
    expect(agentToolResultSummary(tools[0]!.result)).toContain('3')
  })

  it('sorts out-of-order input by seq and surfaces failures', () => {
    const tools = reduceSubagentInvocationTools('inv-1', [
      invocationEvent(3, 'tool.completed', { toolCallId: 'call-1', name: 'wiki_search', result: {} }),
      invocationEvent(2, 'tool.started', { toolCallId: 'call-1' }),
      invocationEvent(1, 'tool.requested', { toolCallId: 'call-1', name: 'wiki_search', args: {} }),
      invocationEvent(4, 'tool.failed', { toolCallId: 'call-2', name: 'context_room_write_commit', message: '写入冲突' }),
    ])
    expect(tools.map((tool) => tool.id)).toEqual(['call-1', 'call-2'])
    expect(tools[0]!.status).toBe('completed')
    expect(tools[1]!.status).toBe('error')
    expect(tools[1]!.error).toBe('写入冲突')
  })
})
