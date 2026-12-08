// 临时入口：纯浏览器里挂 FA 工作台页，助手通道是假的，按消息里的关键词演一段固定的流程。
// 用来走查对话区：发送、流式回复、停止、授权、选文档、选项目、转交、生成的东西怎么打开。
// 地址带 ?frame=1 时只挂页面骨架和首页的对话（中间的内容区是一块替身），内容区在改的时候也能验证对话区。
import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useSyncExternalStore, type ReactNode } from 'react'
import type { AgentEvent, AgentMessage, AgentRun, AgentSession, AgentSessionSnapshot } from '@nxcore/agent-contract'
import type { FaSidebarView, FaTodayView } from '../../shared/fa-workbench'
import { ContextRoomStateProvider } from './components/context-room/ContextRoomStateProvider'
import i18n from './i18n/i18next'
import { LocaleProvider } from './i18n/LocaleContext'
import { FaWorkbenchFrame } from './fa-workbench/FaWorkbenchFrame'
import { FaGeneralChat } from './fa-workbench/chat/FaGeneralChat'
import type { FaNoteDraft } from './fa-workbench/chat/notes'
import { FaWorkbenchProvider, useFaWorkbench } from './fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from './fa-workbench/ownership/FaOwnershipContext'
import type { FaWorkbenchClient } from './fa-workbench/api'
import zh from './i18n/locales/zh-CN/faWorkbench.json'
import en from './i18n/locales/en-US/faWorkbench.json'
import '@/styles/tokens.css'
import './styles.css'
// 整页本来会带进工作台自己的样式；只挂骨架时要自己带。
import './fa-workbench/styles.css'

i18n.addResourceBundle('zh-CN', 'faWorkbench', zh, true, true)
i18n.addResourceBundle('en-US', 'faWorkbench', en, true, true)

const XINGXI = 'proj-xingxi'
const YAOTU = 'proj-yaotu'
const AT = new Date().toISOString()

// ---------- 假的助手通道 ----------
type Store = { messages: AgentMessage[]; events: AgentEvent[] }
const sessions = new Map<string, AgentSession>()
const stores = new Map<string, Store>()
const timers = new Set<ReturnType<typeof setTimeout>>()
const later = (ms: number, task: () => void) => {
  const timer = setTimeout(() => { timers.delete(timer); task() }, ms)
  timers.add(timer)
}
const clearTimers = () => {
  for (const timer of timers) clearTimeout(timer)
  timers.clear()
}
let listener: ((frame: unknown) => void) | null = null
let fileListener: ((payload: unknown) => void) | null = null
let pendingApproval: { sessionId: string; runId: string; approvalId: string } | null = null
const calls = {
  startRun: [] as unknown[],
  createSession: [] as unknown[],
  cancelRun: [] as unknown[],
  resolveApproval: [] as unknown[],
  opened: [] as unknown[],
  officeOpen: [] as unknown[],
  materialsChanged: 0,
}
// 攒着的批注：真应用里由外壳记着，再同步给文件里的编辑器。验证页没有外壳，从 window.__faMock.notes 加。
let draftList: FaNoteDraft[] = []
const draftListeners = new Set<() => void>()
const emitDrafts = () => { draftListeners.forEach((listener) => listener()) }
;(window as unknown as { __faMock: unknown }).__faMock = {
  calls,
  notes: {
    list: () => draftList,
    add: (note: Omit<FaNoteDraft, 'id'>) => {
      draftList = [...draftList, { ...note, id: `note-${String(draftList.length + 1)}` }]
      emitDrafts()
    },
  },
}

const push = (sessionId: string, runId: string, type: AgentEvent['type'], payload: unknown = {}) => {
  const store = stores.get(sessionId)!
  const seq = store.events.length + 1
  const event: AgentEvent = { id: `e${String(seq)}`, sessionId, runId, seq, type, occurredAt: new Date().toISOString(), payload }
  store.events.push(event)
  listener?.({ type: 'event', event })
}
const assistantText = (sessionId: string, runId: string, chunks: string[], gap: number, done: () => void) => {
  push(sessionId, runId, 'message.started')
  chunks.forEach((chunk, index) => {
    later(gap * (index + 1), () => { push(sessionId, runId, 'message.delta', { delta: chunk }) })
  })
  later(gap * (chunks.length + 1) + 80, () => {
    const content = chunks.join('')
    stores.get(sessionId)!.messages.push({
      id: `a-${runId}`, sessionId, runId, role: 'assistant', authorAgentId: 'main', content, createdAt: new Date().toISOString(),
    })
    push(sessionId, runId, 'message.completed', { content, role: 'assistant' })
    done()
  })
}
const finish = (sessionId: string, runId: string) => {
  const session = sessions.get(sessionId)
  if (session) sessions.set(sessionId, { ...session, status: 'idle', updatedAt: new Date().toISOString() })
  push(sessionId, runId, 'run.completed')
}
const startScript = (sessionId: string, runId: string, prompt: string, picked: boolean, shown = prompt) => {
  push(sessionId, runId, 'run.started')
  if (sessions.get(sessionId)?.pageLabel === 'FA 首页') {
    // 首页的几段：要写东西但没说哪个项目、问“哪个”、其余照常回答。
    if (shown.includes('写')) {
      later(250, () => {
        push(sessionId, runId, 'tool.requested', { toolCallId: `t-intent-${runId}`, name: 'context_room_document_intent', args: {} })
        push(sessionId, runId, 'tool.started', { toolCallId: `t-intent-${runId}`, name: 'context_room_document_intent', args: {} })
        push(sessionId, runId, 'tool.completed', {
          toolCallId: `t-intent-${runId}`, name: 'context_room_document_intent', args: {},
          result: { clarificationRequired: true, originalPrompt: shown, topic: shown.replace(/^写一?[份篇个]?\s*/u, '') },
        })
        finish(sessionId, runId)
      })
      return
    }
    if (shown.includes('哪个')) {
      later(250, () => {
        push(sessionId, runId, 'tool.started', { toolCallId: `t-rooms-${runId}`, name: 'context_room_list', args: {} })
        push(sessionId, runId, 'tool.completed', {
          toolCallId: `t-rooms-${runId}`, name: 'context_room_list', args: {},
          result: { details: { selectionRequired: true, rooms: sidebar.projects.map(({ projectRoomId, title }) => ({ id: projectRoomId, title })) } },
        })
        finish(sessionId, runId)
      })
      return
    }
    later(200, () => { push(sessionId, runId, 'message.started') })
    later(400, () => assistantText(sessionId, runId, [
      '今天有 **2 项**等你确认：', '\n\n', '- 星析科技：和启明创投的会后反馈\n', '- 曜途科技：尽调问题清单\n\n', '14:00 还有曜途科技的路演。',
    ], 220, () => finish(sessionId, runId)))
    return
  }
  if (prompt.includes('长')) {
    push(sessionId, runId, 'message.started')
    for (let index = 1; index <= 40; index += 1) {
      later(450 * index, () => { push(sessionId, runId, 'message.delta', { delta: `第 ${String(index)} 段还在写，这一段要再核对一遍数字。\n\n` }) })
    }
    later(450 * 41 + 80, () => finish(sessionId, runId))
    return
  }
  if (prompt.includes('命令')) {
    later(200, () => {
      const approvalId = `ap-${runId}`
      pendingApproval = { sessionId, runId, approvalId }
      push(sessionId, runId, 'approval.requested', { approvalId, toolName: 'bash', command: 'ls -la ~/项目资料', cwd: '/tmp' })
    })
    return
  }
  if (prompt.includes('改') && !picked) {
    later(250, () => {
      push(sessionId, runId, 'tool.started', { toolCallId: `t-list-${runId}`, name: 'context_room_document_list', args: {} })
      push(sessionId, runId, 'tool.completed', {
        toolCallId: `t-list-${runId}`, name: 'context_room_document_list',
        result: { details: { selectionRequired: true, documents: [
          { documentId: 'doc-progress', roomId: XINGXI, title: '融资进展', version: 3, status: 'active' },
          { documentId: 'doc-weekly', roomId: XINGXI, title: '本周周报', version: 1, status: 'active' },
        ] } },
      })
      finish(sessionId, runId)
    })
    return
  }
  later(200, () => { push(sessionId, runId, 'message.started') })
  if (prompt.includes('文档')) {
    later(500, () => { push(sessionId, runId, 'tool.started', { toolCallId: 't-doc', name: 'context_room_write_begin', args: { title: '融资进展 *初稿*' } }) })
    later(900, () => { push(sessionId, runId, 'tool.started', { toolCallId: 't-commit', name: 'context_room_write_commit', args: {} }) })
    later(1300, () => {
      push(sessionId, runId, 'tool.completed', {
        toolCallId: 't-commit', name: 'context_room_write_commit',
        result: { details: { docId: 'doc-new', navigation: { title: '融资进展 *初稿*', objectId: 'doc-new' } } },
      })
    })
    later(1500, () => assistantText(sessionId, runId, ['融资进展写好了，', '一共三节：', '**当前环节**、**投资人接触**、**下一步**。'], 160, () => finish(sessionId, runId)))
    return
  }
  if (prompt.includes('Word') || prompt.includes('word')) {
    later(500, () => { push(sessionId, runId, 'tool.started', { toolCallId: 't-word', name: 'context_room_office_create', args: { title: '融资进展' } }) })
    later(1200, () => {
      push(sessionId, runId, 'tool.completed', {
        toolCallId: 't-word', name: 'context_room_office_create',
        result: { details: { fileEntryId: 'file-word', originalName: '融资进展.docx', format: 'docx' } },
      })
      fileListener?.({ type: 'done', title: '融资进展', format: 'docx', fileId: 'file-word', originalName: '融资进展.docx', roomId: XINGXI })
    })
    later(1400, () => assistantText(sessionId, runId, ['Word 版生成好了。'], 160, () => finish(sessionId, runId)))
    return
  }
  later(400, () => assistantText(sessionId, runId, [
    '这个项目现在在**会后反馈与跟进**。', '\n\n', '- 澜峰资本的反馈等你确认\n', '- 启林创投的电话反馈等你确认\n\n', '需要我把这些写成一份文档吗？',
  ], 220, () => finish(sessionId, runId)))
}

const sessionOf = (id: string, roomId: string | null, pageLabel: string): AgentSession => ({
  id, roomId, pageLabel, runtimeId: 'pi', activeAgentId: 'main', title: null, status: 'idle', createdAt: AT, updatedAt: AT,
})
const snapshotOf = (id: string): AgentSessionSnapshot => ({
  session: sessions.get(id) ?? sessionOf(id, null, 'FA 项目'),
  participants: [],
  activeRun: null,
  messages: stores.get(id)?.messages ?? [],
  lastEventSeq: stores.get(id)?.events.length ?? 0,
})

const agent = {
  async listSessions(pageLabel?: string, roomId?: string | null) {
    calls.createSession.push(['list', pageLabel, roomId])
    return [...sessions.values()].filter((session) => (!pageLabel || session.pageLabel === pageLabel) && session.roomId === roomId)
  },
  async createSession(input: { pageLabel: string; roomId?: string | null }) {
    calls.createSession.push([input])
    const session = sessionOf(`session-${String(sessions.size + 1)}`, input.roomId ?? null, input.pageLabel)
    sessions.set(session.id, session)
    stores.set(session.id, { messages: [], events: [] })
    return session
  },
  async getSession(id: string) { return snapshotOf(id) },
  async getEvents(id: string, runId?: string, afterSeq = 0) {
    return (stores.get(id)?.events ?? []).filter((event) => (!runId || event.runId === runId) && event.seq > afterSeq)
  },
  async listSessionLinks() { return [] },
  async getPermissionMode(id: string) { return { sessionId: id, mode: 'default', available: ['default', 'acceptEdits'], applied: true } },
  async subscribe(id: string) { later(30, () => { listener?.({ type: 'ready', sessionId: id, lastEventSeq: stores.get(id)?.events.length ?? 0 }) }) },
  async unsubscribe(_id?: string) { /* 同一时刻只订阅一个会话 */ },
  onEvent(next: (frame: unknown) => void) {
    listener = next
    return () => { if (listener === next) listener = null }
  },
  async startRun(sessionId: string, input: { prompt: string; displayPrompt?: string; context?: { activeDocument?: unknown } }) {
    calls.startRun.push([sessionId, input])
    const runId = `run-${String(calls.startRun.length)}`
    const store = stores.get(sessionId)!
    store.messages.push({ id: `m-${runId}`, sessionId, runId, role: 'user', content: input.displayPrompt ?? input.prompt, createdAt: new Date().toISOString() })
    const run: AgentRun = { id: runId, sessionId, status: 'running', prompt: input.prompt, lastEventSeq: 0, error: null, startedAt: null, completedAt: null, createdAt: new Date().toISOString() }
    sessions.set(sessionId, { ...sessions.get(sessionId)!, status: 'running' })
    later(60, () => { startScript(sessionId, runId, input.prompt, input.context?.activeDocument !== undefined, input.displayPrompt ?? input.prompt) })
    return run
  },
  async cancelRun(runId: string) {
    calls.cancelRun.push([runId])
    clearTimers()
    for (const [sessionId, store] of stores) {
      if (store.events.some((event) => event.runId === runId)) {
        push(sessionId, runId, 'run.cancelled')
        sessions.set(sessionId, { ...sessions.get(sessionId)!, status: 'idle' })
      }
    }
  },
  async resolveApproval(approvalId: string, decision: string) {
    calls.resolveApproval.push([approvalId, decision])
    if (!pendingApproval) return { approvalId, decision }
    const { sessionId, runId } = pendingApproval
    pendingApproval = null
    push(sessionId, runId, 'approval.resolved', { approvalId, decision })
    if (decision === 'approved') {
      later(200, () => assistantText(sessionId, runId, ['命令执行完了，一共 12 个文件。'], 160, () => finish(sessionId, runId)))
    } else {
      later(200, () => finish(sessionId, runId))
    }
    return { approvalId, decision }
  },
  async generateSessionTitle() { return { title: '' } },
}

// ---------- 工作台数据（两个虚构项目） ----------
const steps = ['项目获取与登记', '初筛与创始人访谈', '评估与内部立项', '委托签约与启动', '材料收集与核验', '行业研究与融资定位', 'BP 与融资材料制作',
  '投资人筛选与匹配', '定向触达与约见', '路演与会前准备', '会后反馈与跟进', '尽调与问答', '条款与谈判准备', '签约交割与收费', '复盘与持续积累']
  .map((name, index) => ({ n: index + 1, name, gate: index === 10 ? '会后回写' : null }))
const project = (
  projectRoomId: string, title: string, n: number, name: string, days: number,
  presence: Partial<FaSidebarView['projects'][number]['presence']> = {},
): FaSidebarView['projects'][number] => ({
  projectRoomId, title, summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
  step: { n, name, gate: null, enteredAt: AT, days },
  presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0, ...presence },
})
const sidebar: FaSidebarView = {
  pendingCount: 2,
  steps,
  projects: [
    project(XINGXI, '星析科技', 11, '会后反馈与跟进', 38, { mood: 'need', rank: 0, pendingInbox: 1, overdueTasks: 1, owed: 1 }),
    project(YAOTU, '曜途科技', 7, 'BP 与融资材料制作', 21, { mood: 'need', rank: 0, pendingInbox: 1 }),
  ],
  institutions: [],
}
const inboxItem = (id: string, projectRoomId: string, projectTitle: string, title: string, meta: string): FaTodayView['single'][number] => ({
  id, kind: 'feedback', tier: 'single', status: 'pending', title, meta, occurredAt: AT, resolvedAt: null,
  projectRoomId, projectTitle, institutionRoomId: null, institutionTitle: '启明创投', personRoomId: null, personName: '王合伙人',
  feedback: null, signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null,
})
const today: FaTodayView = {
  date: '2026-11-27', timezone: 'Asia/Shanghai',
  single: [inboxItem('inbox-1', XINGXI, '星析科技', '和启明创投的会后反馈', '会议录音'), inboxItem('inbox-2', YAOTU, '曜途科技', '曜途的尽调问题清单', '邮件')],
  batch: [],
  meetings: [{
    id: 'meet-1', dealId: 'deal-yaotu', projectRoomId: YAOTU, projectTitle: '曜途科技', title: '曜途科技路演', notes: null, location: null,
    startedAt: '2026-11-27T06:00:00.000Z', endAt: '2026-11-27T07:00:00.000Z', allDay: false, meetingType: '路演',
    institutionRoomId: null, institutionTitle: '源码资本', firmId: null, contactId: null, contactTitle: null, attendeeNames: [],
    state: 'upcoming', feedbackItemId: null, feedbackStatus: null, record: null, briefReady: false,
  }],
  dueTasks: [{
    id: 'task-1', roomId: XINGXI, title: '回复邮件：条款清单', notes: null, priority: null, dueAt: '2026-11-27T10:00:00.000Z',
    assignee: '我', createdAt: AT, projectTitle: '星析科技', state: 'today', overdueDays: 0,
  }],
  autoWrites: [], handled: [],
}
const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => today,
  project: async (roomId) => ({
    project: { roomId, title: sidebar.projects.find((item) => item.projectRoomId === roomId)?.title ?? roomId, summary: null },
    deal: null,
    step: sidebar.projects.find((item) => item.projectRoomId === roomId)!.step,
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 },
    engagements: [],
    tasks: [],
  }),
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('验证页没有机构档案') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

// 数据底座 mock：一份项目、一张业务表都是空的；只为了让项目内容区（云盘页）能渲染。
const mockDeal = { id: 'deal-xingxi', room_id: XINGXI, short_name: '星析科技', status: 'Leads', funding_round: 'Pitch', created_at: AT, updated_at: AT, board_rank: null, deal_owner: 'u1', team_members: ['u1'], highlights: null }
const mockTables: Record<string, unknown[]> = {
  deals: [mockDeal], profiles: [{ id: 'u1', user_id: 'u1', chinese_name: '刘安麒' }],
  actor: [{ id: 'u1', name: '刘安麒', super_admin: true, role: 'super_admin', can_delete: true }],
  custom_options: [], track_categories: [],
  deal_progress: [], deal_tracklog: [], deal_call_reports: [], deal_closings: [], deal_todos: [],
  calendar_events: [], deal_documents: [], watermark_logs: [], deal_roadshow_summaries: [],
  investment_firms: [], investor_contacts: [], investment_events: [], investment_event_rounds: [],
  deal_state_changes: [], activity_log: [], deal_insights: [],
}
const faDataMock = {
  list: async (resource: string) => ({ items: mockTables[resource] ?? [], total: (mockTables[resource] ?? []).length, page: 1, pageSize: 2000 }),
  get: async () => null, create: async () => { throw new Error('mock') }, update: async () => { throw new Error('mock') },
  remove: async () => { throw new Error('mock') }, save: async () => { throw new Error('mock') },
  confirmInbox: async () => false, confirmWithEdits: async () => false, registerRoom: async () => undefined,
  moveOnBoard: async () => undefined, pickImportBackup: async () => null,
  runImport: async () => { throw new Error('mock') }, lastImport: async () => null,
} as never

// 云盘 mock：一棵固定的目录树，挂载点放在 1. Live Deal。
let cloudMounted: string | null = '/谦恒资本/1. Live Deal'
const cloudTree: Record<string, Array<{ name: string; isDir: boolean; size: number; modified: string | null }>> = {
  '/': [{ name: '谦恒资本', isDir: true, size: 0, modified: '2026-02-06T15:11:24.000Z' }],
  '/谦恒资本': [
    { name: '0. Library', isDir: true, size: 0, modified: null },
    { name: '1. Live Deal', isDir: true, size: 0, modified: null },
    { name: '2. Pitch 项目', isDir: true, size: 0, modified: null },
  ],
  '/谦恒资本/1. Live Deal': [
    { name: '闪电兔—C轮', isDir: true, size: 0, modified: null },
    { name: '箭元科技', isDir: true, size: 0, modified: null },
    { name: 'BP 汇总.pdf', isDir: false, size: 2411724, modified: '2026-12-01T10:00:00.000Z' },
    { name: '条款清单 v3.docx', isDir: false, size: 182400, modified: '2026-11-28T09:00:00.000Z' },
  ],
  '/谦恒资本/1. Live Deal/闪电兔—C轮': [
    { name: 'TS 2026 C轮.pdf', isDir: false, size: 1024000, modified: '2026-12-02T10:00:00.000Z' },
  ],
}
const cloudDriveMock = {
  status: async () => ({ configured: true, baseUrl: 'https://api.perago.vyitec.com/api/v1', reachable: true, username: 'HZ@hkilin.cn', error: null }),
  saveConfig: async () => ({ configured: true, baseUrl: '', reachable: true, username: '', error: null }),
  list: async (path?: string) => ({ path: path ?? '/', entries: cloudTree[path ?? '/'] ?? [] }),
  suggest: async () => ({ suggestions: [{ drivePath: '/谦恒资本/1. Live Deal/闪电兔—C轮', dirName: '闪电兔—C轮', matchedOn: '闪电兔智能' }] }),
  getMount: async () => cloudMounted ? { dealId: 'deal-xingxi', drivePath: cloudMounted, mountedAt: '2026-12-03T13:00:13.000Z' } : null,
  setMount: async (_id: string, path: string) => { cloudMounted = path; return { dealId: 'deal-xingxi', drivePath: path, mountedAt: new Date().toISOString() } },
  removeMount: async () => { cloudMounted = null },
  upload: async () => [],
}

const nxcore = (window.nxcore ?? {}) as Record<string, unknown>
// 应用自带的开发服务上没有验证用的那层 mock，语言和平台在这里补上最小的。
window.nxcore = {
  ...nxcore,
  platform: 'darwin',
  locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: () => undefined },
  agent,
  cloudDrive: cloudDriveMock,
  office: { onAgentFile: (next: (payload: unknown) => void) => { fileListener = next; return () => { fileListener = null } } },
  documents: {
    get: async (id: string) => ({
      id, roomId: XINGXI, title: id === 'doc-progress' ? '融资进展' : '本周周报', contentJson: { type: 'doc' },
      contentSchemaVersion: 1, version: 3, status: 'active', origin: 'native', activeTransactionId: null, createdAt: AT, updatedAt: AT,
    }),
  },
} as unknown as typeof window.nxcore
window.addEventListener('nxcore:office:open', (event) => { calls.officeOpen.push((event as CustomEvent).detail) })
window.addEventListener('fa:materials-changed', () => { calls.materialsChanged += 1 })

// 整页按需加载：它的内容区是别的会话在改的，改到一半时整页模块可能加载不了，骨架那档不受影响。
const FaWorkbenchPage = lazy(() => import('./fa-workbench/FaWorkbenchPage').then((module) => ({ default: module.FaWorkbenchPage })))
const FRAME_ONLY = new URLSearchParams(window.location.search).has('frame')

/** 只挂骨架：中间放一块替身的内容区，右边是真的首页对话。 */
function FrameOnly() {
  return (
    <FaWorkbenchFrame
      layout="chat"
      chat
      content={(
        <div style={{ height: '100%', overflow: 'auto', padding: '40px', background: 'var(--fa-well)' }}>
          <p>内容区（替身）</p>
        </div>
      )}
    >
      <FaGeneralChat
        projects={sidebar.projects}
        onOpenProject={() => undefined}
        onOpenDocument={(target) => { calls.opened.push(target) }}
      />
    </FaWorkbenchFrame>
  )
}

function ProjectSwitch() {
  const { view, openGeneral, openProject } = useFaWorkbench()
  return (
    <nav className="fa-side-nav" aria-label="页面">
      <button type="button" className="fa-row" data-view={String(view.kind === 'general')} onClick={() => { openGeneral() }}>
        <span className="fa-row-text"><span className="fa-row-name">首页</span></span>
      </button>
      {sidebar.projects.map((item) => (
        <button key={item.projectRoomId} type="button" className="fa-row" data-view={String(view.kind === 'project')} onClick={() => { openProject(item.projectRoomId) }}>
          <span className="fa-row-text"><span className="fa-row-name">{item.title}</span></span>
        </button>
      ))}
    </nav>
  )
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div
      className="app-shell"
      data-shell="fa"
      data-fa-bare="true"
      data-agent-open="false"
      data-agent-resizing="false"
      data-context-room-focused="false"
      data-mac-desktop="false"
      data-nav-collapsed="false"
    >
      <aside className="sidebar fa-side">
        <div className="fa-brand"><span className="fa-brand-mark">FA</span><span>工作台</span></div>
        <ProjectSwitch />
      </aside>
      {children}
    </div>
  )
}

/** 整页，加上攒着的批注：项目的对话区把它们列在输入框上面。 */
function Page() {
  const noteDrafts = useSyncExternalStore(
    (listener) => { draftListeners.add(listener); return () => { draftListeners.delete(listener) } },
    () => draftList,
  )
  return (
    <Suspense fallback={null}>
      <FaWorkbenchPage
        onOpenDocument={(target) => { calls.opened.push(target) }}
        onOpenSettings={() => undefined}
        noteDrafts={noteDrafts}
        onRemoveNoteDraft={(id) => { draftList = draftList.filter((note) => note.id !== id); emitDrafts() }}
      />
    </Suspense>
  )
}

createRoot(document.getElementById('mock-root')!).render(
  <LocaleProvider>
    <ContextRoomStateProvider>
      <FaOwnershipProvider>
      <FaWorkbenchProvider client={client} data={faDataMock}>
        <Shell>
          <main className="workspace-main">
            {FRAME_ONLY ? <FrameOnly /> : <Page />}
          </main>
        </Shell>
      </FaWorkbenchProvider>
      </FaOwnershipProvider>
    </ContextRoomStateProvider>
  </LocaleProvider>,
)
