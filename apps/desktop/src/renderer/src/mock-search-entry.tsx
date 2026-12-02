// 搜索面板的浏览器验证页：真的工作台外层（名单、内容区、对话区）加搜索面板，数据是原型 demo 里的虚构数据。
// 全文检索（文件、文档、对话的内容）在浏览器里没有网关，这里照 /v1/search 的形状给一小份假数据。
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'

import type {
  FaInboxItemView,
  FaInstitutionProfileView,
  FaMaterialItem,
  FaSidebarView,
  FaTodayView,
} from '../../shared/fa-workbench'
import type { SearchHitDto, SearchMessageContextDto, SearchPageDto, SearchRequestDto } from '../../shared/search'
import type { FaWorkbenchClient } from './fa-workbench/api'
import type { PageId } from './data/navigation'
import { ContextRoomStateProvider } from './components/context-room/ContextRoomStateProvider'
import { LocaleProvider } from './i18n/LocaleContext'
import { AccountProvider } from './state/AccountContext'
import i18n from './i18n/i18next'
import { FaSidebar } from './fa-workbench/FaSidebar'
import { FaDialogs, openFaDialog } from './fa-workbench/dialogs/FaDialogs'
import { withSettingsMocks } from './mock-nxcore-settings'
import { at, mockFaData } from './mock-fa-data'
import { mockMeetings } from './mock-fa-meeting'
import { FaWorkbenchPage } from './fa-workbench/FaWorkbenchPage'
import { FaWorkbenchProvider } from './fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from './fa-workbench/ownership/FaOwnershipContext'
import { SearchPalette } from './fa-workbench/search/FaSearchPalette'
import { takeOverOfficeOpen } from './fa-workbench/preview/officeOpen'
import { FA_CHAT_PAGE_LABEL } from './fa-workbench/chat/useFaProjectChat'
import { FA_GENERAL_CHAT_PAGE_LABEL } from './fa-workbench/chat/useFaGeneralChat'
import zh from './i18n/locales/zh-CN/faWorkbench.json'
import en from './i18n/locales/en-US/faWorkbench.json'
import '@/styles/tokens.css'
import './styles.css'

i18n.addResourceBundle('zh-CN', 'faWorkbench', zh, true, true)
i18n.addResourceBundle('en-US', 'faWorkbench', en, true, true)

window.localStorage.setItem('nxcore:filter-guide:guided', JSON.stringify(['gmail', 'outlook', 'google-calendar', 'google-docs', 'notion', 'feishu', 'tencent-meeting']))

const XINGXI = 'proj-xingxi'
/** 走查脚本看这里：面板让外壳做的每件事都记一笔。 */
const calls: unknown[][] = []
;(window as unknown as { __faSearch: { calls: unknown[][] } }).__faSearch = { calls }

const PRESENCE = { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } as const
const STEP = { n: 11, name: '会后反馈与跟进', gate: null, enteredAt: at(-38), days: 38 }

const inboxItem = (values: Pick<FaInboxItemView, 'id' | 'tier' | 'kind' | 'title' | 'occurredAt' | 'projectRoomId' | 'projectTitle'>): FaInboxItemView => ({
  status: 'pending', meta: null, institutionRoomId: null, institutionTitle: null, personRoomId: null, personName: null,
  feedback: null, signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null, resolvedAt: null, ...values,
})

const today: FaTodayView = {
  date: '', timezone: '',
  single: [inboxItem({ id: 's1', tier: 'single', kind: 'minutes', title: '屹峰投资 · 电话录音', occurredAt: at(1, 16), projectRoomId: XINGXI, projectTitle: '星析科技' })],
  batch: [inboxItem({ id: 'b1', tier: 'batch', kind: 'feedback', title: '澜峰资本 · 二次会议反馈', occurredAt: at(0, 10), projectRoomId: XINGXI, projectTitle: '星析科技' })],
  meetings: [{
    id: 'event-meet1', dealId: 'deal-xingxi', projectRoomId: XINGXI, projectTitle: '星析科技', title: '澜峰资本 · 续约材料过一遍', notes: null, location: null,
    startedAt: at(0, 10), endAt: at(0, 10, 45), allDay: false, meetingType: '投资人约见公司', institutionRoomId: null, institutionTitle: '澜峰资本',
    firmId: null, contactId: null, contactTitle: null, attendeeNames: [], state: 'upcoming', feedbackItemId: null, feedbackStatus: null, record: null, briefReady: false,
  }],
  dueTasks: [], autoWrites: [], handled: [],
}

// 照网关的样子：最近更新的在前。
const materials: FaMaterialItem[] = [
  { kind: 'file', id: 'file-notes', title: '会议纪要 11-20.docx', at: at(0, 8), detail: 'DOCX' },
  { kind: 'doc', id: 'doc-plan', title: '星析科技项目计划', at: at(1), detail: 'native' },
  { kind: 'web', id: 'clip-1', title: '行业报告：储能出海', at: at(2), detail: null },
]

const emptyProfile = (roomId: string): FaInstitutionProfileView => ({
  room: { roomId, title: roomId, summary: null, aliases: [] }, status: 'unknown', periodEnd: null,
  counts: { unconfirmed: 0, pendingInbox: 0 }, funds: [], investments: [], positions: [], inPlay: [], feedbacks: [], signals: [],
})

/** 全文检索的假数据：每条带着能搜到的全部文字。 */
const hit = (values: Pick<SearchHitDto, 'id' | 'itemType' | 'refId' | 'title'> & Partial<SearchHitDto>): SearchHitDto => ({
  snippet: '', sourceKind: null, roomIds: [], occurredAt: null, ingestedAt: at(1), timeBasis: 'ingested', versionLabel: null,
  fileVersionId: null, status: 'indexed', sessionId: null, pageId: null, ...values,
})
const corpus: Array<{ item: SearchHitDto; more: string }> = [
  { item: hit({ id: 'f1', itemType: 'file', refId: 'file-notes', title: '会议纪要 11-20.docx', roomIds: [XINGXI], sourceKind: 'local-directory', snippet: '老股东青楝资本愿意跟投，下一轮再谈估值。' }), more: '' },
  { item: hit({ id: 'f2', itemType: 'file', refId: 'clip-1', title: '行业报告：储能出海', roomIds: [XINGXI], sourceKind: 'web-clipper' }), more: '' },
  // 项目文件的内容里搜到了：应该并到那一条项目文件上。
  { item: hit({ id: 'f3', itemType: 'file', refId: 'file-teaser', title: '星析科技-匿名概要.pdf', roomIds: [XINGXI], snippet: '本轮融资 2 亿，投前 16 亿，老股东跟投。' }), more: '' },
  { item: hit({ id: 'f4', itemType: 'file', refId: 'file-loose', title: '散装的表.xlsx', roomIds: [] }), more: '' },
  { item: hit({ id: 'd1', itemType: 'document', refId: 'doc-plan', title: '星析科技项目计划', roomIds: [XINGXI], versionLabel: 'v2', sourceKind: 'native' }), more: '' },
  { item: hit({ id: 'd2', itemType: 'document', refId: 'doc-loose', title: '不属于任何项目的文档', roomIds: [] }), more: '' },
  { item: hit({ id: 'm1', itemType: 'message', refId: 'msg-1', title: FA_CHAT_PAGE_LABEL, pageId: FA_CHAT_PAGE_LABEL, sessionId: 's1', roomIds: [XINGXI], snippet: '数据室清单周三前给王珉，别再拖了。' }), more: '' },
  { item: hit({ id: 'm2', itemType: 'message', refId: 'msg-g1', title: FA_GENERAL_CHAT_PAGE_LABEL, pageId: FA_GENERAL_CHAT_PAGE_LABEL, sessionId: 'g1', snippet: '今天有一场会，是澜峰资本的。' }), more: '' },
  { item: hit({ id: 'm3', itemType: 'message', refId: 'msg-l1', title: '产品调研', pageId: 'home', sessionId: 'legacy-1', snippet: '定价方案要改，新客首年打七折。' }), more: '' },
]

async function boot(): Promise<void> {
  const data = mockFaData()
  // 走查脚本改假数据用（联系方式是隐藏字段，要往一个人身上先填上电话才搜得到）。
  ;(window as unknown as { __faMock: { data: typeof data } }).__faMock = { data }
  // 地址带 ?contact=1：给王珉填上电话、微信、邮箱，走查“联系方式搜得到、不显示”。
  if (new URLSearchParams(window.location.search).get('contact') === '1') {
    await data.update('investor_contacts', 'contacts-wang', { phone: '13800001111', wechat: 'wangmin_vc', email: 'wangmin@lanfeng.example' })
  }
  // 地址带 ?bare=1：资料整理回来一份缺字段的结果，看总助手概览会不会整页崩掉。
  if (new URLSearchParams(window.location.search).get('bare') === '1') {
    ;(window.nxcore as unknown as Record<string, unknown>).faMaterials = { summary: async (roomId: string) => ({ roomId, state: 'ready' }) }
  }
  const deals = (await data.list('deals')).items
  const sidebar: FaSidebarView = {
    pendingCount: 2, steps: [],
    projects: deals.map((deal) => ({
      projectRoomId: deal.room_id, title: deal.short_name, summary: null, dealId: deal.id, dealType: null, round: deal.funding_round,
      askAmount: null, askCurrency: null, step: STEP, presence: PRESENCE,
    })),
    institutions: [],
  }
  const client: FaWorkbenchClient = {
    sidebar: async () => sidebar,
    today: async () => today,
    project: async (roomId) => ({
      project: { roomId, title: sidebar.projects.find((item) => item.projectRoomId === roomId)?.title ?? roomId, summary: null },
      deal: null, step: STEP, presence: PRESENCE,
      counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 }, engagements: [], tasks: [],
    }),
    timeline: async () => ({ items: [] }),
    materials: async (roomId) => ({ items: roomId === XINGXI ? materials : [] }),
    institution: async (roomId) => emptyProfile(roomId),
    summary: async () => ({ summary: null }),
    registerProject: async ({ id, title }) => {
      if (!sidebar.projects.some((item) => item.projectRoomId === id)) {
        sidebar.projects.push({ projectRoomId: id, title, summary: null, dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null, step: STEP, presence: PRESENCE })
      }
      return { id, title, kind: '项目' }
    },
  }

  const nx = withSettingsMocks((window.nxcore ?? {}) as unknown as Record<string, unknown>, 'pro', true) as unknown as Record<string, unknown>
  // “今天的会”要问会议接口的状态（飞书额度）；这一页没有会议的条目，给一份空档。
  const meetings = mockMeetings('none', at)
  nx.search = {
    invoke: async (request: SearchRequestDto): Promise<SearchPageDto> => {
      await new Promise((resolve) => setTimeout(resolve, 120))
      calls.push(['search', request.query, (request.types ?? []).join(',')])
      const terms = request.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
      const items = corpus
        .filter(({ item, more }) => (!request.types?.length || request.types.includes(item.itemType)) && terms.every((term) => `${item.title}\n${item.snippet}\n${more}`.toLowerCase().includes(term)))
        .map(({ item }) => item)
      return { items, total: items.length, scope: { indexedCount: corpus.length, pendingCount: 0 }, providers: [] }
    },
    status: async () => ({ indexedCount: corpus.length, pendingCount: 0 }),
    prioritize: async () => ({ ok: true }),
    messageContext: async (): Promise<SearchMessageContextDto> => ({ sessionId: '', messages: [] }),
  }
  nx.files = {
    ...((nx.files as Record<string, unknown> | undefined) ?? {}),
    openOriginal: async (fileId: string, name?: string) => {
      calls.push(['openOriginal', fileId, name])
      return { openedWith: 'office', instanceId: `inst-${fileId}`, title: name ?? fileId, kind: 'pdf' }
    },
  }
  nx.office = { ...((nx.office as Record<string, unknown> | undefined) ?? {}), setWorkspaceBounds: async () => undefined, setActiveInstance: async () => undefined }
  window.nxcore = nx as unknown as typeof window.nxcore

  // 和应用外壳一样：工作台页面上，“打开文件”先交给项目的内容区。
  window.addEventListener('nxcore:office:open', (event) => {
    const detail = (event as CustomEvent<{ fileId: string; originalName: string }>).detail
    calls.push(['office:open', detail?.fileId])
    if (takeOverOfficeOpen('home', detail)) calls.push(['office:taken', detail.fileId])
  })

  function Shell() {
    const [navMode, setNavMode] = useState<'full' | 'rail'>('full')
    const [searchOpen, setSearchOpen] = useState(false)
    useEffect(() => {
      toggleSearch = () => { calls.push(['hotkey']); setSearchOpen((current) => !current) }
      return () => { toggleSearch = null }
    }, [])
    const navigate = (page: PageId) => {
      calls.push(['navigate', page])
      if (page === 'settings') openFaDialog('settings')
      else if (page === 'sources') openFaDialog('connect')
    }
    return (
      <div
        className="app-shell"
        data-shell="fa"
        data-fa-bare="true"
        data-agent-open="false"
        data-agent-resizing="false"
        data-context-room-focused="false"
        data-mac-desktop="false"
        data-nav-collapsed={String(navMode !== 'full')}
        data-fa-nav={navMode}
      >
        <FaSidebar
          activePage="home"
          onNavigate={navigate}
          navMode={navMode}
          onToggleNav={() => { setNavMode((current) => (current === 'full' ? 'rail' : 'full')) }}
          onOpenSearch={() => { calls.push(['openSearch']); setSearchOpen(true) }}
        />
        <main className="workspace-main">
          <div className="workspace-page-transition" data-page="home">
            <FaWorkbenchPage onOpenDocument={(target) => { calls.push(['openDocument', target]) }} onOpenSettings={() => undefined} />
          </div>
        </main>
        <FaDialogs />
        <SearchPalette
          open={searchOpen}
          onClose={() => { calls.push(['closeSearch']); setSearchOpen(false) }}
          onNavigate={navigate}
          onOpenDocument={(target) => { calls.push(['openDocument', target]) }}
          onOpenSession={(legacy) => { calls.push(['openSession', legacy.sessionId]) }}
          onOpenFile={(fileId) => { calls.push(['openFile', fileId]) }}
        />
      </div>
    )
  }

  // 改了这个文件时热更新会把它再执行一遍：先把上一份界面卸掉，不然两份叠在一起。
  import.meta.hot?.dispose(() => { root.unmount() })
  const root = createRoot(document.getElementById('mock-root')!)
  root.render(
    <LocaleProvider>
      <AccountProvider>
        <ContextRoomStateProvider>
          <FaOwnershipProvider>
          <FaWorkbenchProvider client={client} data={data} meeting={meetings.api}>
            <Shell />
          </FaWorkbenchProvider>
          </FaOwnershipProvider>
        </ContextRoomStateProvider>
      </AccountProvider>
    </LocaleProvider>,
  )
}

/** 和应用外壳一样，⌘K 开关搜索面板。开关是外壳自己的状态，这里借一个函数按它。 */
let toggleSearch: (() => void) | null = null
window.addEventListener('keydown', (event: KeyboardEvent) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    toggleSearch?.()
  }
})

void boot()
