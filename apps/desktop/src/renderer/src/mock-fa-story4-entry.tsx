// 走查专用验证页：完整工作台（mock-fa-workbench 的数据和外壳）+ 项目的对话。
// 对话里的假助手通道照 mock-fa-chat-entry 演。助手写完以后把“成果”写进 deal_insights，
// 并触发数据底座重取，用来验证故事 4 的第 3 步（成果出现在概览页的“助手成果”）。
// 只在浏览器验证服务上用，不进产品代码。
import { createRoot } from 'react-dom/client'
import type { AgentEvent, AgentMessage, AgentRun, AgentSession, AgentSessionSnapshot } from '@nxcore/agent-contract'
import type { FaSidebarView } from '../../shared/fa-workbench'
import { ContextRoomStateProvider } from './components/context-room/ContextRoomStateProvider'
import { AccountProvider } from './state/AccountContext'
import { LocaleProvider } from './i18n/LocaleContext'
import i18n from './i18n/i18next'
import { withSettingsMocks } from './mock-nxcore-settings'
import { mockFaData, mockSummary } from './mock-fa-data'
import { FaSidebar } from './fa-workbench/FaSidebar'
import { FaDialogs, openFaDialog } from './fa-workbench/dialogs/FaDialogs'
import { FaWorkbenchPage } from './fa-workbench/FaWorkbenchPage'
import { FaWorkbenchProvider } from './fa-workbench/FaWorkbenchContext'
import type { FaWorkbenchClient } from './fa-workbench/api'
import { notifyFaLibraryChanged } from './fa-workbench/content/FaLibrary'
import { FaOwnershipProvider } from './fa-workbench/ownership/FaOwnershipContext'
import zh from './i18n/locales/zh-CN/faWorkbench.json'
import en from './i18n/locales/en-US/faWorkbench.json'
import '@/styles/tokens.css'
import './styles.css'

i18n.addResourceBundle('zh-CN', 'faWorkbench', zh, true, true)
i18n.addResourceBundle('en-US', 'faWorkbench', en, true, true)
window.localStorage.setItem('nxcore:filter-guide:guided', JSON.stringify(['gmail', 'outlook', 'google-calendar', 'google-docs', 'notion', 'feishu', 'tencent-meeting']))

const DAY = 86_400_000
const at = (daysAgo: number, hour = 9, minute = 0) =>
  new Date(Date.now() - daysAgo * DAY - hour * 3_600_000 - minute * 60_000).toISOString()

// ---------- 假助手通道（照 mock-fa-chat-entry） ----------
type Store = { messages: AgentMessage[]; events: AgentEvent[] }
const sessions = new Map<string, AgentSession>()
const stores = new Map<string, Store>()
const timers = new Set<ReturnType<typeof setTimeout>>()
const later = (ms: number, task: () => void) => { const timer = setTimeout(() => { timers.delete(timer); task() }, ms); timers.add(timer) }
let listener: ((frame: unknown) => void) | null = null
const calls = { startRun: [] as unknown[], createSession: [] as unknown[], opened: [] as unknown[] }

const push = (sessionId: string, runId: string, type: AgentEvent['type'], payload: unknown = {}) => {
  const store = stores.get(sessionId)!
  const event: AgentEvent = { id: `e${String(store.events.length + 1)}`, sessionId, runId, seq: store.events.length + 1, type, occurredAt: new Date().toISOString(), payload }
  store.events.push(event)
  listener?.({ type: 'event', event })
}
const assistantText = (sessionId: string, runId: string, chunks: string[], gap: number, done: () => void) => {
  push(sessionId, runId, 'message.started')
  chunks.forEach((chunk, index) => { later(gap * (index + 1), () => { push(sessionId, runId, 'message.delta', { delta: chunk }) }) })
  later(gap * (chunks.length + 1) + 80, () => {
    const content = chunks.join('')
    stores.get(sessionId)!.messages.push({ id: `a-${runId}`, sessionId, runId, role: 'assistant', authorAgentId: 'main', content, createdAt: new Date().toISOString() })
    push(sessionId, runId, 'message.completed', { content, role: 'assistant' })
    done()
  })
}
const finish = (sessionId: string, runId: string) => {
  const session = sessions.get(sessionId)
  if (session) sessions.set(sessionId, { ...session, status: 'idle', updatedAt: new Date().toISOString() })
  push(sessionId, runId, 'run.completed')
}

const data = mockFaData()
const actor = 'p-lizp'
/** 助手写完，写一条成果进 deal_insights；界面按这个项目的数据重取。 */
const recordInsight = async (dealId: string, fields: { kind: string; title: string; body: string; document_id?: string | null; session_id: string }) => {
  await data.create('deal_insights', { deal_id: dealId, document_id: null, actor_id: actor, ...fields } as never)
  notifyFaLibraryChanged()
}

const startScript = (sessionId: string, runId: string, roomId: string | null, prompt: string) => {
  push(sessionId, runId, 'run.started')
  if (prompt.includes('长')) {
    push(sessionId, runId, 'message.started')
    for (let index = 1; index <= 40; index += 1) later(450 * index, () => { push(sessionId, runId, 'message.delta', { delta: `第 ${String(index)} 段还在写，这一段要再核对一遍数字。\n\n` }) })
    later(450 * 41 + 80, () => finish(sessionId, runId))
    return
  }
  later(200, () => { push(sessionId, runId, 'message.started') })
  if (prompt.includes('简报')) {
    later(500, () => { push(sessionId, runId, 'tool.started', { toolCallId: 't-brief', name: 'context_room_write_commit', args: { title: '会前简报 · 二次会议' } }) })
    later(1100, () => {
      push(sessionId, runId, 'tool.completed', { toolCallId: 't-brief', name: 'context_room_write_commit', result: { details: { docId: 'doc-brief-1', navigation: { title: '会前简报 · 二次会议', objectId: 'doc-brief-1' } } } })
      if (roomId) {
        void data.list('deals').then((page) => {
          const deal = page.items.find((row) => row.room_id === roomId)
          if (deal) void recordInsight(deal.id, { kind: 'meeting', title: '会前简报 · 二次会议', body: '按项目资料起草，含公司概况、本轮要点、上会问题三节。', document_id: 'doc-brief-1', session_id: 'fa-meeting-brief:meet-1' })
        })
      }
    })
    later(1500, () => assistantText(sessionId, runId, ['简报写好了，', '一共三节：', '**公司概况**、**本轮要点**、**上会问题**。'], 160, () => finish(sessionId, runId)))
    return
  }
  if (prompt.includes('文档')) {
    later(500, () => { push(sessionId, runId, 'tool.started', { toolCallId: 't-doc', name: 'context_room_write_begin', args: { title: '本轮进展' } }) })
    later(900, () => { push(sessionId, runId, 'tool.started', { toolCallId: 't-commit', name: 'context_room_write_commit', args: {} }) })
    later(1300, () => {
      push(sessionId, runId, 'tool.completed', { toolCallId: 't-commit', name: 'context_room_write_commit', result: { details: { docId: 'doc-new', navigation: { title: '本轮进展', objectId: 'doc-new' } } } })
      if (roomId) {
        void data.list('deals').then((page) => {
          const deal = page.items.find((row) => row.room_id === roomId)
          if (deal) void recordInsight(deal.id, { kind: 'document', title: '起草了本轮进展', body: '把最近的进展整理成一段，给合伙人看。', document_id: 'doc-new', session_id: 's-doc' })
        })
      }
    })
    later(1500, () => assistantText(sessionId, runId, ['写好了，', '一共三节：', '**当前环节**、**投资人接触**、**下一步**。'], 160, () => finish(sessionId, runId)))
    return
  }
  later(400, () => assistantText(sessionId, runId, ['这个项目现在在**会后反馈与跟进**。', '\n\n', '- 澜峰资本的反馈等你确认\n', '- 启林创投的电话反馈等你确认\n\n', '需要我把这些写成一份文档吗？'], 220, () => finish(sessionId, runId)))
}

const sessionOf = (id: string, roomId: string | null, pageLabel: string): AgentSession => ({ id, roomId, pageLabel, runtimeId: 'pi', activeAgentId: 'main', title: null, status: 'idle', createdAt: at(0), updatedAt: at(0) })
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
  async startRun(sessionId: string, input: { prompt: string; displayPrompt?: string }) {
    calls.startRun.push([sessionId, input])
    const runId = `run-${String(calls.startRun.length)}`
    const store = stores.get(sessionId)!
    store.messages.push({ id: `m-${runId}`, sessionId, runId, role: 'user', content: input.displayPrompt ?? input.prompt, createdAt: new Date().toISOString() })
    const session = sessions.get(sessionId)!
    const run: AgentRun = { id: runId, sessionId, status: 'running', prompt: input.prompt, lastEventSeq: 0, error: null, startedAt: null, completedAt: null, createdAt: new Date().toISOString() }
    sessions.set(sessionId, { ...session, status: 'running' })
    later(60, () => { startScript(sessionId, runId, session.roomId, input.prompt) })
    return run
  },
  async cancelRun() { /* 走查不用停止 */ },
  async resolveApproval() { return { approvalId: '', decision: 'denied' } },
  async generateSessionTitle() { return { title: '' } },
}

// ---------- 工作台数据和外壳 ----------
const client: FaWorkbenchClient = {
  sidebar: async () => {
    const deals = (await data.list('deals')).items
    const view: FaSidebarView = {
      pendingCount: 0,
      steps: Array.from({ length: 15 }, (_, index) => ({ n: index + 1, name: `环节 ${String(index + 1)}`, gate: null })),
      projects: deals.map((row) => ({
        projectRoomId: row.room_id, title: row.short_name, summary: row.highlights, dealId: row.id, dealType: "equity", round: row.funding_round, fundingRound: row.funding_round,
        askAmount: null, askCurrency: null, step: { n: 9, name: '定向触达与约见', gate: null, enteredAt: at(6), days: 6 },
        presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
      })),
      institutions: [],
    }
    return view
  },
  today: async () => ({ date: new Date().toISOString().slice(0, 10), timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async (roomId) => {
    const row = (await data.list('deals')).items.find((deal) => deal.room_id === roomId)
    return {
      project: { roomId, title: row?.short_name ?? roomId, summary: null },
      deal: null,
      step: { n: 9, name: '定向触达与约见', gate: null, enteredAt: at(6), days: 6 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
      counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 },
      engagements: [], tasks: [],
    }
  },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('验证页没有机构档案') },
  summary: async (roomId) => ({ summary: mockSummary(roomId) }),
  match: async () => ({ match: null }),
  registerProject: async ({ id, title }) => {
    const existing = (await data.list('deals')).items.find((row) => row.room_id === id)
    if (!existing) await data.create('deals', { room_id: id, short_name: title, status: 'Leads' } as never)
    return { id, title, kind: '项目' }
  },
}

function Shell() {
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
      data-fa-nav="full"
    >
      <FaSidebar
        activePage="home"
        onNavigate={(page) => { if (page === 'settings') openFaDialog('settings'); else if (page === 'sources') openFaDialog('connect') }}
        navMode="full"
        onToggleNav={() => undefined}
        onOpenSearch={() => undefined}
      />
      <main className="workspace-main">
        <div className="workspace-page-transition" data-page="home">
          <FaWorkbenchPage onOpenDocument={(target) => { calls.opened.push(target) }} onOpenSettings={() => undefined} />
        </div>
      </main>
      <FaDialogs />
    </div>
  )
}

Object.assign(window, { __faMock: { calls, data } })
const nx = withSettingsMocks((window.nxcore ?? {}) as unknown as Record<string, unknown>, 'pro', true) as unknown as Record<string, unknown>
window.nxcore = { ...nx, platform: 'darwin', agent, locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: () => undefined } } as unknown as typeof window.nxcore

createRoot(document.getElementById('mock-root')!).render(
  <LocaleProvider>
    <AccountProvider>
      <ContextRoomStateProvider>
        <FaOwnershipProvider>
          <FaWorkbenchProvider client={client} data={data}>
            <Shell />
          </FaWorkbenchProvider>
        </FaOwnershipProvider>
      </ContextRoomStateProvider>
    </AccountProvider>
  </LocaleProvider>,
)