/**
 * 首页的四个标签页（投资人、事件、日历、通讯录）、标签栏和机构页的“返回”。
 * 前半是纯逻辑（怎么列、怎么筛、哪些日程看得到）。后半把页面画出来点一遍：搜、筛、展开、打字后点保存和按回车、
 * 联系方式的打码和点开、超级管理员删机构和投资人（不是超级管理员的没有这个入口）、加和删一轮融资、新建和删一家公司、翻月、改一场会、删一场会、
 * 从机构页回到原来那一页。
 * 测试环境没有 DOM，用的是 react-test-renderer：找不到元素时直接报错。
 */
import TestRenderer, { act } from 'react-test-renderer'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  FaCalendarEvent,
  FaDataApi,
  FaDeal,
  FaDealTodo,
  FaInvestmentFirm,
  FaInvestorContact,
  FaInvestmentEvent,
  FaInvestmentEventRound,
  FaLibraryRows,
  FaProfile,
  FaResourceName,
  FaRow,
} from '../src/shared/fa-data'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { faDataFailureMessage } from '../src/shared/fa-data'
import { at, day } from '../src/renderer/src/mock-fa-data'

// 新建项目的弹窗要读房间状态；这里给一个最小的状态仓。
vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

/**
 * 重新载入这几页用到的模块。这几页的状态放在模块里（切走再切回还在），所以每个用例都重新载入，拿到干净的状态。
 * 路径要写成字面量：带变量的引入在测试里不走解析，找不到文件。类型直接取自各个模块，不另抄一份。
 * 文字取自 faWorkbench.json（中文），所以断言里写的是中文。
 */
async function load() {
  // 内容区那一栏在载入时就碰 window：测试环境先给一个最小的。
  stubWindow()
  vi.resetModules()
  const [library, body, model, calendar, contacts, state, tabs, back, context, investors, calPage, views, page, roster, eventsPage, eventsModel, ownership] = await Promise.all([
    import('../src/renderer/src/fa-workbench/content/FaLibrary'),
    import('../src/renderer/src/fa-workbench/content/general/FaGeneralBody'),
    import('../src/renderer/src/fa-workbench/content/general/investorsModel'),
    import('../src/renderer/src/fa-workbench/content/general/calendarModel'),
    import('../src/renderer/src/fa-workbench/content/general/ContactsPage'),
    import('../src/renderer/src/fa-workbench/content/general/generalState'),
    import('../src/renderer/src/fa-workbench/content/general/FaGeneralTabs'),
    import('../src/renderer/src/fa-workbench/content/general/FaInstitutionBack'),
    import('../src/renderer/src/fa-workbench/FaWorkbenchContext'),
    import('../src/renderer/src/fa-workbench/content/general/InvestorsPage'),
    import('../src/renderer/src/fa-workbench/content/general/CalendarPage'),
    import('../src/renderer/src/fa-workbench/content/general/contactViews'),
    import('../src/renderer/src/fa-workbench/FaWorkbenchPage'),
    import('../src/renderer/src/fa-workbench/FaSidebarNav'),
    import('../src/renderer/src/fa-workbench/content/general/EventsPage'),
    import('../src/renderer/src/fa-workbench/content/general/eventsModel'),
    import('../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'),
  ])
  const merged = {
    ...library, ...body, ...model, ...calendar, ...state, ...tabs, ...views,
    ContactsPage: contacts.ContactsPage, teammatesOf: contacts.teammatesOf,
    FaInstitutionBack: back.FaInstitutionBack, FaWorkbenchProvider: context.FaWorkbenchProvider, useFaWorkbench: context.useFaWorkbench,
    InvestorsPage: investors.InvestorsPage, CalendarPage: calPage.CalendarPage,
    FaWorkbenchPage: page.FaWorkbenchPage, FaSidebarNav: roster.FaSidebarNav, EventsPage: eventsPage.EventsPage, ...eventsModel,
    FaOwnershipProvider: ownership.FaOwnershipProvider,
  }
  // 整份展开的几个模块合在一起时，谁也不能盖住谁
  const spread = [library, body, model, calendar, state, tabs, views, page, roster, eventsModel]
  const names = spread.flatMap((part) => Object.keys(part))
  if (new Set(names).size !== names.length) throw new Error(`几个模块有同名的导出，合在一起会互相盖住：${names.filter((name, index) => names.indexOf(name) !== index).join('、')}`)
  return merged
}
type Mods = Awaited<ReturnType<typeof load>>

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  delete (globalThis as { document?: unknown }).document
})

const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

const workbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  registerProject: async () => undefined,
}

/** 走真的工作台页面时的假接口：名单里一个项目、一家机构。 */
const fullClient: FaWorkbenchClient = {
  ...workbenchClient,
  sidebar: async () => ({
    pendingCount: 0, steps: [],
    projects: [{
      projectRoomId: 'proj-xingxi', title: '星析科技', summary: 'AI 视觉质检', dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null,
      step: { n: 11, name: '会后反馈与跟进', gate: null, enteredAt: at(-38), days: 38 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    }],
    institutions: [{ roomId: 'inst-lanfeng', title: '澜峰资本', status: 'active', periodEnd: 2027, unconfirmed: 0, pendingInbox: 0 }],
  }),
  project: async () => ({
    project: { roomId: 'proj-xingxi', title: '星析科技', summary: null }, deal: null,
    step: { n: 1, name: '', gate: null, enteredAt: at(0), days: 1 }, presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 }, engagements: [], tasks: [],
  }),
  institution: async () => ({
    room: { roomId: 'inst-lanfeng', title: '澜峰资本', summary: '人民币 VC', aliases: [] }, status: 'active', periodEnd: 2027,
    counts: { unconfirmed: 0, pendingInbox: 0 }, funds: [], investments: [], positions: [], inPlay: [], feedbacks: [], signals: [],
  }),
}

/** 画出来。full 是真的工作台外层（机构页的“返回”要从那里拿打开首页的办法）；平时只包数据底座。 */
/**
 * 最小的 window。数据底座挂上来时要先问本机数据归谁：不挂外层时直接答“可以用”，所以测试里不用登录。
 * 记最近打开要写本机：给一个空的存储。
 */
function stubWindow(): void {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    nxcore: { faSync: { ownershipAfterSync: async () => ({ canUse: true, owner: 'local' }), onOwnershipChanged: () => () => {} } },
  })
}

async function mount(m: Mods, data: FaDataApi, node: ReactElement, full = false): Promise<TestRenderer> {
  // 提示要往 window 上发事件，名单会定时刷新：测试环境给一个最小的 window。
  stubWindow()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(full
      ? <m.FaWorkbenchProvider client={workbenchClient} data={data}>{node}</m.FaWorkbenchProvider>
      : <m.FaOwnershipProvider><m.FaLibraryProvider data={data}>{node}</m.FaLibraryProvider></m.FaOwnershipProvider>)
  })
  await flush()
  renderers.push(renderer)
  return renderer
}

type Node = TestRenderer.ReactTestInstance
/** 按页面上的先后顺序取出一个节点下的全部文字。 */
const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const all = (renderer: TestRenderer, type: string): Node[] => renderer.root.findAll((node) => node.type === type)
const hasClass = (node: Node, name: string): boolean => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name)
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => hasClass(node, name))
const buttonOf = (renderer: TestRenderer, label: string): Node | undefined =>
  all(renderer, 'button').find((node) => textOf(node) === label)
const clickNode = async (node: Node | undefined, what = '这个元素'): Promise<void> => {
  expect(node, `找不到${what}`).toBeDefined()
  await act(async () => { node!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
  await flush()
}
const click = (renderer: TestRenderer, label: string) => clickNode(buttonOf(renderer, label), `按钮：${label}`)
/** 只有图标的按钮（月历翻月的两个箭头）按 aria-label 找。 */
const clickLabelled = (renderer: TestRenderer, label: string) =>
  clickNode(all(renderer, 'button').find((node) => node.props['aria-label'] === label), `按钮：${label}`)
/** 在第 index 个输入框里打字。 */
async function type(renderer: TestRenderer, index: number, value: string): Promise<void> {
  const node = all(renderer, 'input')[index]
  expect(node, `找不到第 ${String(index)} 个输入框`).toBeDefined()
  await act(async () => { node!.props.onChange({ currentTarget: { value } }) })
}
/** 在第 index 个下拉框里选。 */
async function choose(renderer: TestRenderer, index: number, value: string): Promise<void> {
  const node = all(renderer, 'select')[index]
  expect(node, `找不到第 ${String(index)} 个下拉框`).toBeDefined()
  await act(async () => { node!.props.onChange({ currentTarget: { value } }) })
  await flush()
}
/** 在某个元素上按一个键。tag 是按在哪种元素上。 */
async function press(node: Node | undefined, key: string, tag = 'INPUT', what = key): Promise<void> {
  expect(node, `找不到按 ${what} 的地方`).toBeDefined()
  await act(async () => { node!.props.onKeyDown({ key, target: { tagName: tag }, nativeEvent: {}, preventDefault: vi.fn() }) })
  await flush()
}
/** 一张表单里的输入框、下拉框。页面上还有搜索框和三个筛选框，不能在整页里按下标找。 */
const inForm = (renderer: TestRenderer, cls: string, tag: string): Node[] => {
  const form = byClass(renderer, cls)[0]
  expect(form, `找不到打开的表单：${cls}`).toBeDefined()
  return form!.findAll((node) => node.type === tag && node.parent?.type !== 'select')
}
const typeIn = async (renderer: TestRenderer, cls: string, index: number, value: string): Promise<void> => {
  const node = inForm(renderer, cls, 'input')[index]
  expect(node, `表单里找不到第 ${String(index)} 个输入框`).toBeDefined()
  await act(async () => { node!.props.onChange({ currentTarget: { value } }) })
}
const chooseIn = async (renderer: TestRenderer, cls: string, index: number, value: string): Promise<void> => {
  const node = inForm(renderer, cls, 'select')[index]
  expect(node, `表单里找不到第 ${String(index)} 个下拉框`).toBeDefined()
  await act(async () => { node!.props.onChange({ currentTarget: { value } }) })
  await flush()
}
const rowOf = (renderer: TestRenderer, key: string): Node | undefined => byClass(renderer, 'fa-g-row').find((node) => node.props['data-key'] === key)
/** 确认框里的两个按钮：取消在左，删除在右。 */
const confirmLinks = (renderer: TestRenderer): Node[] => byClass(renderer, 'fa-cx-confirm-del')[0]!.findAll((node) => node.type === 'button')
const rowKeys = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-g-row').map((node) => String(node.props['data-key']))
const keysOf = (renderer: TestRenderer, type: string, cls: string): string[] =>
  byClass(renderer, cls).map((node) => String(node.props[type] ?? ''))
const openRows = (renderer: TestRenderer): Node[] => byClass(renderer, 'fa-g-row').filter((node) => node.props['aria-expanded'] === true)

/* ── 假数据 ── */

const firm = (id: string, name: string, extra: Partial<FaInvestmentFirm> = {}): FaInvestmentFirm => ({
  id, room_id: null, org_name: name, org_english_name: '', preferred_tracks: [], org_description: '', ic_mechanism: '',
  fund_type: [], investment_stages: [], latest_meeting_notes: '', created_by: null, created_at: at(400), updated_at: at(1), updated_by: null, ...extra,
})
const person = (id: string, firmId: string | null, name: string, extra: Partial<FaInvestorContact> = {}): FaInvestorContact => ({
  id, room_id: null, firm_id: firmId, name, english_name: '', preferred_tracks: [], investment_stages: [], email: '', wechat: '', phone: '',
  title: '投资总监', past_investments: '', latest_meeting_notes: '', education_background: '', work_experience: '', investment_preference: '',
  created_by: null, created_at: at(300), updated_at: at(1), updated_by: null, ...extra,
})
const event = (id: string, start: string, end: string, extra: Partial<FaCalendarEvent> = {}): FaCalendarEvent => ({
  id, deal_id: null, is_custom: true, custom_meeting_name: null, meeting_type: '其他', meeting_name: '', start_time: start, end_time: end,
  location_type: '线上', location_address: null, attendees: ['p-me'], created_by: 'p-me', created_at: at(5), updated_at: at(5),
  firm_id: null, contact_id: null, notes: '', updated_by: null, ...extra,
})
const todo = (id: string, dealId: string, extra: Partial<FaDealTodo> = {}): FaDealTodo => ({
  id, deal_id: dealId, title: '补材料', description: '', deadline: at(0, 18), assignees: ['p-me'], created_by: 'p-me', calendar_event_id: null,
  created_at: at(3), updated_at: at(1), completed: false, completed_at: null, updated_by: null, ...extra,
})
const dealOf = (id: string, extra: Partial<FaDeal> = {}): FaDeal => ({
  id, room_id: `room-${id}`, short_name: id, project_code: null, company_full_name: null, track: [], funding_round: null, funding_amount: null,
  status: '执行中', highlights: null, founder: null, founder_contact: null, created_by: 'p-me', created_at: at(60), updated_at: at(1),
  deal_owner: 'p-me', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['p-me'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})
const profile = (id: string, name: string, extra: Partial<FaProfile> = {}): FaProfile => ({
  id, user_id: id, chinese_name: name, english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400), ...extra,
})

const profiles = [
  profile('p-me', '李展萍', { english_name: 'Zhanping Li', title: '副总裁', joined_at: '2023-04-10' }),
  profile('p-zhoul', '周岚', { english_name: 'Lan Zhou', title: '副总裁', joined_at: '2022-11-01' }),
]
const options = [
  { id: 'o1', category: 'fund_type', label: '人民币', sort_order: 0, created_at: at(400) },
  { id: 'o2', category: 'fund_type', label: '美元', sort_order: 1, created_at: at(400) },
  { id: 'o3', category: 'investment_stage', label: '早期', sort_order: 0, created_at: at(400) },
  { id: 'o4', category: 'investment_stage', label: '成长期', sort_order: 1, created_at: at(400) },
  { id: 'o5', category: 'meeting_type', label: '本机构约见投资人', sort_order: 0, created_at: at(400) },
  { id: 'o6', category: 'meeting_type', label: '管理层访谈', sort_order: 1, created_at: at(400) },
  { id: 'o7', category: 'meeting_type', label: '其他', sort_order: 2, created_at: at(400) },
  { id: 'o8', category: 'location_type', label: '线上', sort_order: 0, created_at: at(400) },
  { id: 'o9', category: 'location_type', label: '线下', sort_order: 1, created_at: at(400) },
]
const tracks = [
  { id: 't1', name: '企业服务', parent_id: null, sort_order: 0, created_at: at(400) },
  { id: 't2', name: '新能源', parent_id: null, sort_order: 1, created_at: at(400) },
  { id: 't3', name: 'SaaS', parent_id: 't1', sort_order: 0, created_at: at(400) },
]
const firms = [
  firm('firm-lanfeng', '澜峰资本', { org_english_name: 'Lanfeng Capital', fund_type: ['人民币'], investment_stages: ['成长期'], preferred_tracks: ['企业服务'], room_id: 'inst-lanfeng', ic_mechanism: '投委会每月两次' }),
  firm('firm-fengrui', '峰瑞远帆', { org_english_name: 'Fengrui Yuanfan', fund_type: ['人民币', '美元'], investment_stages: ['早期', '成长期'], preferred_tracks: ['企业服务', '新能源'] }),
  firm('firm-hengyao', '恒曜资本', { fund_type: ['美元'], investment_stages: ['早期'], preferred_tracks: [] }),
]
const people = [
  person('c-wang', 'firm-lanfeng', '王珉', { title: '合伙人', phone: '138 0000 1012', email: 'wang@lanfeng.example' }),
  person('c-chen', 'firm-fengrui', '陈砚秋', { title: '合伙人', wechat: 'chenyq', preferred_tracks: ['SaaS'] }),
  person('c-free', null, '温荇', { title: '' }),
]
const invRows = { profiles, investment_firms: firms, investor_contacts: people, custom_options: options, track_categories: tracks } as unknown as FaLibraryRows

/** 本地当前用户和他的角色（数据底座里的 actor）：导过备份的库、或连云端团队的管理员以上才能删。 */
const superAdmin = [{ id: 'p-me', name: '李展萍', super_admin: true, role: 'super_admin' as const, can_delete: true }]
const notAdmin = [{ id: 'p-me', name: '李展萍', super_admin: false, role: 'user' as const, can_delete: false }]
/** 澜峰资本在两个项目里有对接记录（带着机构页），峰瑞远帆在一个项目里有；恒曜资本没有。 */
const withTracklogs = {
  ...invRows, actor: superAdmin,
  deal_tracklog: [
    { id: 'log-1', deal_id: 'd-1', firm_id: 'firm-lanfeng', contact_id: 'c-wang', contact_ids: ['c-wang'] },
    { id: 'log-2', deal_id: 'd-2', firm_id: 'firm-lanfeng', contact_id: null, contact_ids: [] },
    { id: 'log-3', deal_id: 'd-1', firm_id: 'firm-fengrui', contact_id: 'c-chen', contact_ids: ['c-chen'] },
  ],
} as unknown as FaLibraryRows

const company = (id: string, name: string, extra: Partial<FaInvestmentEvent> = {}): FaInvestmentEvent => ({
  id, deal_id: null, short_name: name, company_full_name: '', primary_track: '', secondary_track: '', description: '',
  created_by: 'p-me', created_at: at(5), updated_at: at(5), updated_by: null, ...extra,
})
const round = (id: string, eventId: string, extra: Partial<FaInvestmentEventRound> = {}): FaInvestmentEventRound => ({
  id, event_id: eventId, funding_date: '', funding_round: '', investor_firms: [], investor_contacts: [], firm_ids: [], contact_ids: [],
  funding_amount: '', valuation: '', fa_info: [], created_by: 'p-me', created_at: at(5), updated_at: at(5), updated_by: null, ...extra,
})
const companies = [
  company('ev-yanshan', '砚山数据', { company_full_name: '砚山数据科技（杭州）有限公司', primary_track: '企业服务', secondary_track: 'SaaS', description: '面向零售连锁的门店经营分析平台。' }),
  company('ev-muye', '木野食研', { primary_track: '消费' }),
]
const rounds = [
  round('r-1', 'ev-yanshan', {
    funding_date: '2026-09', funding_round: 'B轮', investor_firms: [{ id: 'firm-lanfeng', name: '澜峰资本' }], investor_contacts: [{ id: 'c-wang', name: '王珉' }],
    firm_ids: ['firm-lanfeng'], contact_ids: ['c-wang'], funding_amount: '1.2 亿人民币', valuation: '10 亿人民币', fa_info: ['本机构'],
  }),
  round('r-2', 'ev-yanshan', { funding_date: '2025-03', funding_round: 'A+', funding_amount: '6,000 万人民币' }),
  // 没填时间、轮次，机构是手填的
  round('r-3', 'ev-yanshan', { investor_firms: [{ id: null, name: '手填的一家' }] }),
  round('r-orphan', 'ev-gone', { funding_date: '2026-01' }),
]
const evRows = {
  ...invRows, investment_events: companies, investment_event_rounds: rounds,
  custom_options: [...options, { id: 'o10', category: 'competing_fa', label: '柏屿合创', sort_order: 0, created_at: at(400) }],
} as unknown as FaLibraryRows

const TODAY = day(0)
const mine = dealOf('d-mine', { short_name: '星析科技' })
const theirs = dealOf('d-theirs', { short_name: '别人的项目', created_by: 'p-zhoul', deal_owner: 'p-zhoul', team_members: ['p-zhoul'] })
const calRows = {
  profiles,
  deals: [mine, theirs],
  deal_todos: [todo('t-open', 'd-mine', { calendar_event_id: 'e-todo', title: '补前五大客户续约合同' })],
  calendar_events: [
    event('e-personal', at(0, 9), at(0, 10), { meeting_name: '和创始人过材料' }),
    event('e-later', at(0, 20), at(0, 21), { meeting_name: '晚上复盘' }),
    event('e-proj', at(0, 14), at(0, 15), { deal_id: 'd-mine', is_custom: false, meeting_name: '投委会前沟通', meeting_type: '管理层访谈', location_type: '线下', location_address: '星析 · 上海办公室', attendees: ['p-me', 'p-zhoul'], firm_id: 'firm-lanfeng' }),
    event('e-todo', at(-1, 17), at(-1, 18), { deal_id: 'd-mine', meeting_type: '内部会议', meeting_name: 'DDL-星析科技-补前五大客户续约合同' }),
  ],
  custom_options: options, track_categories: tracks, investment_firms: firms, investor_contacts: people,
} as unknown as FaLibraryRows

interface Spies { create: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }

/** 一份假接口：数据放在内存里（抄一份，不动假数据本身），写入照网关的做法返回整行并真的记下，重取时看得到。 */
function apiOf(rows: Partial<FaLibraryRows>): FaDataApi & Spies {
  const store = Object.fromEntries(Object.entries(rows).map(([resource, list]) => [resource, [...(list as unknown[])]])) as Partial<FaLibraryRows>
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (store[resource] ?? []) as FaRow<K>[]
  const create = vi.fn(async <K extends FaResourceName>(resource: K, fields: object) => {
    const row = { id: `new-${String(resource)}`, created_at: at(0), updated_at: at(0), ...fields } as unknown as FaRow<K>
    of(resource).unshift(row)
    return row
  })
  const indexOf = <K extends FaResourceName>(resource: K, id: string): number => {
    const index = of(resource).findIndex((item) => item.id === id)
    if (index < 0) throw new Error('record_not_found')
    return index
  }
  const update = vi.fn(async <K extends FaResourceName>(resource: K, id: string, fields: object) => {
    const row = { ...of(resource)[indexOf(resource, id)], ...fields } as unknown as FaRow<K>
    of(resource).splice(indexOf(resource, id), 1, row)
    return row
  })
  // 删一家公司时它的融资记录跟着删，照网关的规则
  const remove = vi.fn(async (resource: FaResourceName, id: string) => {
    indexOf(resource, id)
    if (resource === 'investment_events') of('investment_event_rounds').splice(0, Infinity, ...of('investment_event_rounds').filter((row) => row.event_id !== id))
    of(resource).splice(indexOf(resource, id), 1)
    return { id }
  })
  return {
    list: vi.fn(async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 })),
    get: vi.fn(), create, update, remove, save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
  }
}

/* ── 纯逻辑 ── */

describe('首页标签页：投资人页的算法', () => {
  it('机构和投资人按名称排；投资人的阶段和赛道自己没填时跟着所属机构；没挂机构的不带', async () => {
    const m = await load()
    const firmViews = m.firmsOf(invRows)
    // 按名称的拼音排：峰、恒、澜；陈、王、温
    expect(firmViews.map((one) => one.name)).toEqual(['峰瑞远帆', '恒曜资本', '澜峰资本'])
    const views = m.peopleOf(invRows, firmViews)
    expect(views.map((one) => one.name)).toEqual(['陈砚秋', '王珉', '温荇'])
    const chen = views.find((one) => one.name === '陈砚秋')!
    expect(chen.stages).toEqual(['早期', '成长期'])
    expect(chen.tracks).toEqual(['SaaS'])
    const wen = views.find((one) => one.name === '温荇')!
    expect(wen.firm).toBeNull()
    expect(wen.stages).toEqual([])
  })

  it('搜索匹配名称、英文名和赛道；三个筛选要同时满足，机构有几个性质时命中任何一个就算', async () => {
    const m = await load()
    const firmViews = m.firmsOf(invRows)
    const views = m.peopleOf(invRows, firmViews)
    const none = { kind: '', stage: '', track: '' }
    expect(m.filterFirms(firmViews, ' CAPITAL ', none).map((one) => one.name)).toEqual(['澜峰资本'])
    expect(m.filterFirms(firmViews, ' AN', none).map((one) => one.name)).toEqual(['峰瑞远帆', '澜峰资本'])
    expect(m.filterFirms(firmViews, '', { kind: '美元', stage: '成长期', track: '' }).map((one) => one.name)).toEqual(['峰瑞远帆'])
    expect(m.filterFirms(firmViews, '', { kind: '美元', stage: '早期', track: '新能源' }).map((one) => one.name)).toEqual(['峰瑞远帆'])
    expect(m.filterFirms(firmViews, '', { kind: '美元', stage: '早期', track: '先进制造' })).toEqual([])
    expect(m.filterPeople(views, '澜峰', none).map((one) => one.name)).toEqual(['王珉'])
    // 机构性质取所属机构的；机构有两个性质，命中任何一个就算
    expect(m.filterPeople(views, '', { kind: '人民币', stage: '', track: '' }).map((one) => one.name)).toEqual(['陈砚秋', '王珉'])
    expect(m.filterPeople(views, '', { kind: '', stage: '早期', track: '' }).map((one) => one.name)).toEqual(['陈砚秋'])
    // 哪家机构都没有的性质，一个人也对不上；没挂机构的投资人更对不上
    expect(m.filterPeople(views, '', { kind: 'CVC', stage: '', track: '' })).toEqual([])
    expect(m.filterFirms(firmViews, '', { kind: 'CVC', stage: '', track: '' })).toEqual([])
    expect(m.filterPeople(views, '', { kind: '', stage: '', track: 'SaaS' }).map((one) => one.name)).toEqual(['陈砚秋'])
  })

  it('筛选项只列有记录的取值，选项表的先后在先；已经选上的留着；空的取值不算一个选项', async () => {
    const m = await load()
    expect(m.filterOptions(['', '早期', '', '美元基金', '成长期'], '', ['成长期', '早期'])).toEqual(['成长期', '早期', '美元基金'])
    expect(m.filterOptions(['早期'], '早期', ['成长期', '早期'])).toEqual(['早期'])
    expect(m.filterOptions([], '并购', ['成长期', '早期'])).toEqual(['并购'])
    expect(m.topTracks(invRows)).toEqual(['企业服务', '新能源'])
  })

  it('一级赛道：父级不是表里任何一行的就是一级。线上库给一级的父级记的是“N”，不是空', async () => {
    const m = await load()
    expect(m.topTracks(invRows)).toEqual(['企业服务', '新能源'])
    const legacy = {
      ...invRows,
      track_categories: [
        { id: 'root-1', name: '先进制造', parent_id: 'N', sort_order: 0, created_at: at(400) },
        { id: 'root-2', name: '消费', parent_id: 'N', sort_order: 0, created_at: at(400) },
        { id: 'leaf-1', name: '机器人', parent_id: 'root-1', sort_order: 0, created_at: at(400) },
        { id: 'leaf-2', name: '半导体', parent_id: 'root-1', sort_order: 0, created_at: at(400) },
      ],
    } as unknown as FaLibraryRows
    expect(m.topTracks(legacy)).toEqual(['先进制造', '消费'])
    expect(m.subTracks(legacy.track_categories, '先进制造')).toEqual(['机器人', '半导体'])
    expect(m.subTracks(legacy.track_categories, '消费')).toEqual([])
  })

  it('查重提示：名字里包含已有名字的就提醒；空值不算；改自己那一条时不算重名', async () => {
    const m = await load()
    const all = [{ key: 'a', name: '澜峰资本', en: 'Lanfeng' }, { key: 'b', name: '峰瑞远帆', en: 'Fengrui' }]
    expect(m.duplicateNames(all, '澜峰', '', null)).toEqual(['澜峰资本'])
    expect(m.duplicateNames(all, '', 'fengrui', null)).toEqual(['峰瑞远帆'])
    expect(m.duplicateNames(all, '澜峰资本', '', 'a')).toEqual([])
    expect(m.duplicateNames(all, '  ', '  ', null)).toEqual([])
  })

  it('联系方式打码留首尾，不超过三个字整体是星号；表单的字变成要存的那一行', async () => {
    const m = await load()
    expect(m.maskContact('138 0000 1012')).toBe('1***2')
    expect(m.maskContact('陈砚秋')).toBe('***')
    expect(m.firmFields({ ...m.emptyFirmDraft(), name: ' 松屿资本 ', en: 'Songyu', kinds: ['人民币'], stages: ['早期'] }))
      .toMatchObject({ org_name: '松屿资本', org_english_name: 'Songyu', fund_type: ['人民币'], investment_stages: ['早期'], preferred_tracks: [] })
    expect(m.personFields({ ...m.emptyPersonDraft('合伙人'), name: '沈聿', firm: 'firm-fengrui', phone: ' 186 ' }))
      .toMatchObject({ name: '沈聿', firm_id: 'firm-fengrui', phone: '186', title: '合伙人' })
    expect(m.personFields({ ...m.emptyPersonDraft('合伙人'), firm: '' }).firm_id).toBeNull()
  })
})

describe('首页标签页：日历的算法', () => {
  it('看得到的日程：不挂项目的、挂在我参与的项目上的；不是成员的项目、已放弃或丢失的项目、找不到项目的都不列', async () => {
    const m = await load()
    const rows = {
      profiles,
      deals: [mine, dealOf('d-lost', { status: 'Lose' }), dealOf('d-pass', { status: 'Pass' }), theirs],
      deal_todos: [],
      calendar_events: [
        event('e-personal', at(0, 9), at(0, 10), { meeting_name: '个人日程' }),
        event('e-mine', at(0, 11), at(0, 12), { deal_id: 'd-mine', meeting_name: '我的项目的会' }),
        event('e-theirs', at(0, 13), at(0, 14), { deal_id: 'd-theirs', meeting_name: '别人的项目的会' }),
        event('e-lost', at(0, 15), at(0, 16), { deal_id: 'd-lost', meeting_name: '丢失的项目的会' }),
        event('e-pass', at(0, 16), at(0, 17), { deal_id: 'd-pass', meeting_name: '已放弃的项目的会' }),
        event('e-orphan', at(0, 17), at(0, 18), { deal_id: 'no-such-deal', meeting_name: '找不到项目的会' }),
      ],
    } as unknown as FaLibraryRows
    const views = m.eventsOf(rows)
    expect(views.map((one) => one.title)).toEqual(['个人日程', '我的项目的会'])
    expect(views[1]).toMatchObject({ projectTitle: '星析科技', dealId: 'd-mine', todoId: null })
  })

  it('待办占的那一小时跟着待办走：没做完、是我的才列；做完的、别人的不列', async () => {
    const m = await load()
    const rows = {
      profiles,
      deals: [mine, theirs],
      deal_todos: [
        todo('t-open', 'd-mine', { calendar_event_id: 'e-todo-open' }),
        todo('t-done', 'd-mine', { calendar_event_id: 'e-todo-done', completed: true }),
        todo('t-other', 'd-mine', { calendar_event_id: 'e-todo-other', assignees: ['p-zhoul'] }),
        todo('t-theirs', 'd-theirs', { calendar_event_id: 'e-todo-theirs', assignees: ['p-zhoul'] }),
      ],
      calendar_events: ['open', 'done', 'other', 'theirs'].map((name, index) =>
        event(`e-todo-${name}`, at(index + 1, 17), at(index + 1, 18), { deal_id: name === 'theirs' ? 'd-theirs' : 'd-mine', meeting_type: '内部会议' })),
    } as unknown as FaLibraryRows
    // 挂在我参与的项目上的待办都列，不限于我是负责人的
    expect(m.eventsOf(rows).map((one) => one.todoId)).toEqual(['t-other', 't-open'])
  })

  it('月历从周一起排；翻月跨年不乱；星期几、当月头尾、前后几天都对', async () => {
    const m = await load()
    // 2026 年 11 月 1 日是周日：前面补六天，一共六周
    expect(m.monthGrid('2026-11').slice(0, 3).map((one) => one.date)).toEqual(['2026-10-26', '2026-10-27', '2026-10-28'])
    expect(m.monthGrid('2026-11').at(-1)!.date).toBe('2026-12-06')
    expect(m.monthGrid('2026-11').filter((one) => one.inMonth)).toHaveLength(30)
    expect(m.monthGrid('2026-11')).toHaveLength(42)
    expect(m.monthGrid('2026-12')).toHaveLength(35)
    expect(m.monthGrid('2026-12').at(-1)!.date).toBe('2027-01-03')
    expect(m.monthGrid('2027-02')).toHaveLength(28)
    expect(m.monthGrid('2026-08')).toHaveLength(42)
    expect(m.shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(m.shiftMonth('2027-01', -13)).toBe('2025-12')
    expect(m.weekdayOf('2026-11-25')).toBe('三')
    expect(m.weekdayOf('2026-11-29')).toBe('日')
    expect(m.shiftDate('2026-11-30', 1)).toBe('2026-12-01')
    expect(m.monthBounds('2026-11')).toEqual(['2026-11-01', '2026-11-30'])
  })

  it('怎么排看内容列有多宽：够宽左右排，窄一点写第一场的时间，再窄只放点', async () => {
    const m = await load()
    expect(m.calModeOf(760, 28)).toBe('mini')
    expect(m.calModeOf(706, 28)).toBe('mini')
    expect(m.calModeOf(705, 28)).toBe('chip')
    expect(m.calModeOf(560, 22)).toBe('chip')
    expect(m.calModeOf(520, 22)).toBe('chip')
    expect(m.calModeOf(519, 22)).toBe('dot')
    expect(m.calModeOf(300, 22)).toBe('dot')
  })

  it('表单：哪一格没填好；开始改了结束跟着挪、时长不变；新建的日程不挂项目，改的时候不动项目', async () => {
    const m = await load()
    const draft = { ...m.emptyEventDraft(TODAY, 'p-me'), title: '过材料' }
    expect(m.eventProblem(draft)).toBeNull()
    expect(m.eventProblem({ ...draft, title: ' ' })).toBe('title')
    expect(m.eventProblem({ ...draft, date: '2026-13-01' })).toBe('date')
    expect(m.eventProblem({ ...draft, date: '2026-02-30' })).toBe('date')
    expect(m.eventProblem({ ...draft, date: '' })).toBe('date')
    expect(m.eventProblem({ ...draft, start: '', end: '' })).toBe('time')
    expect(m.eventProblem({ ...draft, start: '11:00', end: '10:00' })).toBe('order')
    expect(m.eventProblem({ ...draft, start: '10:00', end: '10:00' })).toBe('order')
    expect(m.movedEnd('10:00', '11:30', '10:45')).toBe('12:15')
    expect(m.movedEnd('10:00', '23:30', '10:45')).toBe('')
    expect(m.movedEnd('', '11:00', '10:45')).toBe('')
    expect(m.movedEnd('10:00', '', '10:45')).toBe('')
    const created = m.eventFields(draft, null)
    expect(created).toMatchObject({ deal_id: null, is_custom: true, custom_meeting_name: '过材料', meeting_name: '过材料', meeting_type: '其他', location_type: '线下', attendees: ['p-me'] })
    expect(new Date(created.start_time as string).getHours()).toBe(9)
    const previous = event('e1', at(0, 9), at(0, 10), { is_custom: false, deal_id: 'd-mine', meeting_name: '原来的名字' })
    const updated = m.eventFields({ ...draft, title: '改过的会' }, previous)
    expect(updated).not.toHaveProperty('deal_id')
    expect(updated).not.toHaveProperty('is_custom')
    expect(updated).not.toHaveProperty('custom_meeting_name')
    expect(updated.meeting_name).toBe('改过的会')
  })

  it('选中今天时写出这一场是已经开完、正在开还是没开；别的日子不写', async () => {
    const m = await load()
    const now = new Date(`${TODAY}T14:30:00`)
    const clock = (hour: number) => new Date(`${TODAY}T${String(hour).padStart(2, '0')}:00:00`).getTime()
    const one = (start: number, end: number) => ({ date: TODAY, startMs: clock(start), endMs: clock(end) })
    expect(m.eventState(one(9, 10), now, TODAY)).toBe('ended')
    expect(m.eventState(one(14, 15), now, TODAY)).toBe('ongoing')
    expect(m.eventState(one(20, 21), now, TODAY)).toBe('upcoming')
    expect(m.eventState(one(14, 15), now, '2020-01-01')).toBe('')
  })

  it('待办的日程：截止时间只认整点，最早一点；截止时间就是那一场的结束', async () => {
    const m = await load()
    expect(m.TODO_DUE_HOURS).toHaveLength(23)
    expect(m.TODO_DUE_HOURS[0]).toBe('01:00')
    expect(m.TODO_DUE_HOURS.at(-1)).toBe('23:00')
    expect(new Date(m.todoDeadline({ date: '2026-11-26', due: '18:00' }).toString()).getHours()).toBe(18)
  })
})

describe('首页标签页：通讯录的顺序、联系方式的查看记录、标签页的状态', () => {
  it('自己最前，其余按入职先后，没填入职日期的在后面', async () => {
    const m = await load()
    const list = [profile('p-c', '陈曦', { joined_at: '2025-03-17' }), profile('p-me', '李展萍'), profile('p-a', '吴恺'), profile('p-b', '周岚', { joined_at: '2022-11-01' })]
    expect(m.teammatesOf(list, 'p-me').map((one) => one.chinese_name)).toEqual(['李展萍', '周岚', '陈曦', '吴恺'])
  })

  it('看了谁的联系方式记在本机，同一位只记一次', async () => {
    const m = await load()
    expect(m.contactViewsToday().size).toBe(0)
    m.recordContactView('c-wang')
    m.recordContactView('c-wang')
    m.recordContactView('c-chen')
    expect([...m.contactViewsToday()]).toEqual(['c-wang', 'c-chen'])
  })

  it('来处只给那一家机构取一次，取过就清掉', async () => {
    const m = await load()
    m.setFaGeneralBack('inst-1', 'investors')
    expect(m.takeFaGeneralBack('inst-2')).toBeNull()
    expect(m.takeFaGeneralBack('inst-1')).toBe('investors')
    m.clearFaGeneralBack()
    expect(m.takeFaGeneralBack('inst-1')).toBeNull()
  })
})

/* ── 画出来点一遍 ── */

describe('首页“投资人”页', () => {
  const LANFENG = 'f:firm-lanfeng'
  const FIRM_FORM = 'fa-g-inv-form'

  it('列出机构；点一行展开，看到联系人和打码的联系方式；点“显示联系方式”才出全文；“机构页”记下来处再跳走', async () => {
    const m = await load()
    const data = apiOf(invRows)
    const onOpen = vi.fn()
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={onOpen} />)
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual(['f:firm-fengrui', 'f:firm-hengyao', LANFENG])
    expect(textOf(renderer.root)).toContain('3 家')
    expect(all(renderer, 'button').some((node) => textOf(node) === '删除')).toBe(false)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    let detail = byClass(renderer, 'fa-g-detail')[0]
    expect(textOf(detail)).toContain('王珉')
    expect(textOf(detail)).toContain('合伙人')
    expect(textOf(detail)).toContain('1***2')
    expect(textOf(detail)).toContain('w***e')
    expect(textOf(detail)).not.toContain('138 0000 1012')
    expect(textOf(detail)).toContain('投委会每月两次')
    await click(renderer, '显示联系方式')
    detail = byClass(renderer, 'fa-g-detail')[0]
    expect(textOf(detail)).toContain('138 0000 1012')
    expect(textOf(detail)).toContain('wang@lanfeng.example')
    expect(m.contactViewsToday().has('c-wang')).toBe(true)
    expect(buttonOf(renderer, '显示联系方式')).toBeUndefined()
    // 再点一行收起来
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    expect(byClass(renderer, 'fa-g-detail')).toHaveLength(0)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    await click(renderer, '机构页')
    expect(onOpen).toHaveBeenCalledWith('inst-lanfeng')
    expect(m.takeFaGeneralBack('inst-lanfeng')).toBe('investors')
  })

  it('搜索只换清单和条数，不分大小写；三个筛选叠加；筛选框里不会多出空的选项；清除筛选回到搜索的结果', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(invRows), <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await type(renderer, 0, 'AN')
    await flush()
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual(['f:firm-fengrui', LANFENG])
    expect(textOf(renderer.root)).toContain('2 家')
    await choose(renderer, 0, '美元')
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual(['f:firm-fengrui'])
    const kinds = all(renderer, 'select')[0]!
    expect(kinds.findAllByType('option').map(textOf)).toEqual(['机构性质', '人民币', '美元'])
    expect(kinds.props.className).toContain('fa-g-is-on')
    await choose(renderer, 1, '成长期')
    await choose(renderer, 2, '新能源')
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual(['f:firm-fengrui'])
    // 搜到一家都没有时，已经选上的筛选项还留在下拉框里，人知道自己选了什么
    await type(renderer, 0, '澜')
    await flush()
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual([])
    expect(textOf(renderer.root)).toContain('没有匹配的投资机构')
    expect(all(renderer, 'select')[0]!.props.value).toBe('美元')
    expect(all(renderer, 'select')[0]!.findAllByType('option').map(textOf)).toEqual(['机构性质', '人民币', '美元'])
    await click(renderer, '清除筛选')
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual([LANFENG])
    expect(textOf(renderer.root)).not.toContain('清除筛选')
    // 一条都没有的空和搜不到的空，说的话不一样
    await click(renderer, '投资人')
    expect(textOf(renderer.root)).toContain('3 人')
    await type(renderer, 0, '不存在的人')
    await flush()
    expect(textOf(renderer.root)).toContain('没有匹配的投资人')
  })

  it('新增机构：名称空着不能存；打完字用鼠标点“保存”，一下就存上，新的一条展开着；同名不能重复建', async () => {
    const m = await load()
    const data = apiOf(invRows)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await click(renderer, '新增')
    expect(textOf(renderer.root)).toContain('新增投资机构')
    expect(buttonOf(renderer, '新增')).toBeUndefined()
    await click(renderer, '保存')
    expect(data.create).not.toHaveBeenCalled()
    expect(textOf(renderer.root)).toContain('机构名称不能为空')
    // 打字和点保存之间表单不重画，这一下点击不会被吃掉
    await typeIn(renderer, FIRM_FORM, 0, '松屿资本')
    expect(textOf(renderer.root)).not.toContain('机构名称不能为空')
    await click(renderer, '保存')
    expect(data.create).toHaveBeenCalledTimes(1)
    expect(data.create.mock.calls[0]).toEqual(['investment_firms', expect.objectContaining({ org_name: '松屿资本', fund_type: [], investment_stages: [] })])
    expect(openRows(renderer).map((node) => node.props['data-key'])).toEqual(['f:new-investment_firms'])
    expect(textOf(renderer.root)).toContain('4 家')
    expect(byClass(renderer, FIRM_FORM)).toHaveLength(0)
    // 同名：输入框下面边打边提醒，保存时拦住
    await click(renderer, '新增')
    await typeIn(renderer, FIRM_FORM, 0, '澜峰资本')
    expect(textOf(renderer.root)).toContain('以下机构已存在，请确认是否重复：澜峰资本')
    await click(renderer, '保存')
    expect(data.create).toHaveBeenCalledTimes(1)
    expect(textOf(renderer.root)).not.toContain('机构名称不能为空')
    // 取消：表单收掉，回到“新增”
    await click(renderer, '取消')
    expect(byClass(renderer, FIRM_FORM)).toHaveLength(0)
    expect(buttonOf(renderer, '新增')).toBeDefined()
  })

  it('新增投资人：选了机构，投资阶段和偏好赛道跟着带进来；输入框里按回车存上；联系方式默认打码', async () => {
    const m = await load()
    const data = apiOf(invRows)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await click(renderer, '投资人')
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toEqual(['p:c-chen', 'p:c-wang', 'p:c-free'])
    expect(textOf(renderer.root)).toContain('3 人')
    await click(renderer, '新增')
    expect(textOf(renderer.root)).toContain('新增投资人')
    expect(inForm(renderer, FIRM_FORM, 'select')[0]!.props.value).toBe('')
    await chooseIn(renderer, FIRM_FORM, 0, 'firm-fengrui')
    const pressed = () => all(renderer, 'button').filter((node) => node.props['aria-pressed'] === true).map(textOf)
    expect(pressed()).toEqual(expect.arrayContaining(['早期', '成长期', '企业服务', '新能源']))
    await typeIn(renderer, FIRM_FORM, 0, '沈聿')
    await typeIn(renderer, FIRM_FORM, 2, '186 0000 0201')
    // 键是按在姓名输入框上的，处理在表单上
    await press(byClass(renderer, FIRM_FORM)[0], 'Enter', 'INPUT', '表单')
    expect(data.create).toHaveBeenCalledTimes(1)
    expect(data.create.mock.calls[0]).toEqual(['investor_contacts', expect.objectContaining({
      name: '沈聿', firm_id: 'firm-fengrui', phone: '186 0000 0201', investment_stages: ['早期', '成长期'], preferred_tracks: ['企业服务', '新能源'],
    })])
    expect(openRows(renderer).map((node) => node.props['data-key'])).toEqual(['p:new-investor_contacts'])
    expect(textOf(byClass(renderer, 'fa-g-detail')[0])).toContain('1***1')
    expect(textOf(renderer.root)).not.toContain('186 0000 0201')
    await click(renderer, '显示联系方式')
    expect(textOf(byClass(renderer, 'fa-g-detail')[0])).toContain('186 0000 0201')
  })

  it('改机构：按 Esc 放弃；改了英文名点“保存”存下。没挂机构、没有联系方式的投资人各有一句说明', async () => {
    const m = await load()
    const data = apiOf(invRows)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    await click(renderer, '编辑')
    expect(inForm(renderer, FIRM_FORM, 'input').map((node) => node.props.value)).toEqual(['澜峰资本', 'Lanfeng Capital'])
    await typeIn(renderer, FIRM_FORM, 1, 'Lanfeng updated')
    await press(byClass(renderer, FIRM_FORM)[0], 'Escape', 'DIV', '表单')
    expect(data.update).not.toHaveBeenCalled()
    expect(byClass(renderer, FIRM_FORM)).toHaveLength(0)
    expect(textOf(rowOf(renderer, LANFENG)!)).toContain('Lanfeng Capital')
    await click(renderer, '编辑')
    await typeIn(renderer, FIRM_FORM, 1, 'Lanfeng updated')
    await click(renderer, '保存')
    expect(data.update).toHaveBeenCalledTimes(1)
    expect(data.update.mock.calls[0]).toEqual(['investment_firms', 'firm-lanfeng', expect.objectContaining({ org_english_name: 'Lanfeng updated', org_name: '澜峰资本', fund_type: ['人民币'] })])
    expect(textOf(rowOf(renderer, LANFENG)!)).toContain('Lanfeng updated')
    // 投资人一栏：没挂机构的、没有联系方式的
    await click(renderer, '投资人')
    await clickNode(rowOf(renderer, 'p:c-free'), '温荇这一行')
    const detail = textOf(byClass(renderer, 'fa-g-detail')[0])
    expect(detail).toContain('未关联')
    expect(detail).toContain('还没有联系方式')
    expect(buttonOf(renderer, '显示联系方式')).toBeUndefined()
    // 从投资人的展开块点所属机构：去机构那一栏并展开它
    await clickNode(rowOf(renderer, 'p:c-chen'), '陈砚秋这一行')
    await click(renderer, '峰瑞远帆')
    expect(keysOf(renderer, 'data-key', 'fa-g-row')).toContain('f:firm-fengrui')
    expect(openRows(renderer).map((node) => node.props['data-key'])).toEqual(['f:firm-fengrui'])
    expect(textOf(byClass(renderer, 'fa-g-detail')[0])).toContain('陈砚秋')
  })

  it('机构的展开块里点“添加投资人”：切到投资人一栏，机构已经带进表单；存完停在新的一条上', async () => {
    const m = await load()
    const data = apiOf(invRows)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    await click(renderer, '添加投资人')
    expect(textOf(renderer.root)).toContain('新增投资人')
    expect(inForm(renderer, FIRM_FORM, 'select')[0]!.props.value).toBe('firm-lanfeng')
    await typeIn(renderer, FIRM_FORM, 0, '许棠')
    await click(renderer, '保存')
    expect(data.create.mock.calls[0]).toEqual(['investor_contacts', expect.objectContaining({ name: '许棠', firm_id: 'firm-lanfeng', investment_stages: ['成长期'], preferred_tracks: ['企业服务'] })])
    expect(openRows(renderer).map((node) => node.props['data-key'])).toEqual(['p:new-investor_contacts'])
    expect(textOf(renderer.root)).toContain('4 人')
    // 回到机构一栏，这家机构名下多了一位
    await click(renderer, '投资机构')
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    const names = byClass(renderer, 'fa-g-inv-person').map((node) => textOf(node))
    expect(names.some((name) => name.includes('王珉'))).toBe(true)
    expect(names.some((name) => name.includes('许棠'))).toBe(true)
  })

  it('存不下的时候把网关的话显示出来，表单不收', async () => {
    const m = await load()
    const data = apiOf(invRows)
    data.create.mockImplementationOnce(async () => { throw new Error('FA 数据通道不可用，重启应用后生效') })
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await click(renderer, '新增')
    await typeIn(renderer, FIRM_FORM, 0, '松屿资本')
    await click(renderer, '保存')
    expect(textOf(renderer.root)).toContain('FA 数据通道不可用，重启应用后生效')
    expect(inForm(renderer, FIRM_FORM, 'input')[0]!.props.value).toBe('松屿资本')
  })

  it('超级管理员：展开块里有“删除”；点一下换成一句确认，说了会一起删掉机构页和几个项目里的对接记录；取消就收回', async () => {
    const m = await load()
    const data = apiOf(withTracklogs)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    // 删除排在操作的最右边，样子和事件页的一样：红字链接。
    const del = () => buttonOf(renderer, '删除')
    expect(del()).toBeDefined()
    expect(hasClass(del()!, 'fa-cx-is-danger')).toBe(true)
    expect(del()!.props['data-act']).toBe('inv-del')

    await click(renderer, '删除')
    expect(textOf(renderer.root)).toContain('会一起删掉它的机构页和它在 2 个项目里的对接记录，删除以后不能恢复')
    // 问着的时候，这一条的编辑和机构页换成了一句确认。
    expect(buttonOf(renderer, '编辑')).toBeUndefined()
    expect(buttonOf(renderer, '机构页')).toBeUndefined()
    expect(confirmLinks(renderer).map(textOf)).toEqual(['取消', '删除'])
    expect(data.remove).not.toHaveBeenCalled()

    await clickNode(confirmLinks(renderer)[0], '确认框里的“取消”')
    expect(byClass(renderer, 'fa-cx-confirm-del')).toEqual([])
    expect(buttonOf(renderer, '编辑')).toBeDefined()
    expect(buttonOf(renderer, '机构页')).toBeDefined()
    expect(data.remove).not.toHaveBeenCalled()
  })

  it('超级管理员：确认才删。这一行从清单里消失，别处连带改的也重取了；提示“已删除”', async () => {
    const m = await load()
    const data = apiOf(withTracklogs)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    await click(renderer, '删除')
    const loaded = vi.mocked(data.list).mock.calls.length

    await clickNode(confirmLinks(renderer)[1], '确认框里的“删除”')
    expect(data.remove).toHaveBeenCalledTimes(1)
    expect(data.remove).toHaveBeenCalledWith('investment_firms', 'firm-lanfeng')
    expect(rowKeys(renderer)).toEqual(['f:firm-fengrui', 'f:firm-hengyao'])
    expect(textOf(renderer.root)).not.toContain('删除以后不能恢复')
    // 对接记录、机构下的人是网关连带改的：整份重取一次。
    expect(vi.mocked(data.list).mock.calls.length).toBeGreaterThan(loaded)
    expect(vi.mocked(window.dispatchEvent).mock.calls.at(-1)?.[0]).toMatchObject({ type: 'everroom:toast', detail: { title: '已删除' } })
  })

  it('确认那一句按实际情况说：没带房间的不说机构页，没有对接记录的不说对接记录；投资人只说不能恢复', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(withTracklogs), <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'f:firm-fengrui'), '峰瑞远帆这一行')
    await click(renderer, '删除')
    expect(textOf(renderer.root)).toContain('会一起删掉它在 1 个项目里的对接记录，删除以后不能恢复')
    expect(textOf(renderer.root)).not.toContain('机构页')

    await clickNode(rowOf(renderer, 'f:firm-hengyao'), '恒曜资本这一行')
    await click(renderer, '删除')
    expect(textOf(renderer.root)).not.toContain('会一起删掉')
    expect(textOf(renderer.root)).toContain('删除以后不能恢复')

    await click(renderer, '投资人')
    await clickNode(rowOf(renderer, 'p:c-wang'), '王珉这一行')
    expect(buttonOf(renderer, '删除')).toBeDefined()
    await click(renderer, '删除')
    expect(textOf(renderer.root)).toContain('删除以后不能恢复')
    expect(textOf(renderer.root)).not.toContain('会一起删掉')
  })

  it('不是超级管理员：机构和投资人的展开块里都没有“删除”，也不留位置', async () => {
    // 两种都试：网关说了不是超级管理员；数据底座里还没有这一行（本地当前用户没建好）。
    for (const actor of [notAdmin, []]) {
      const m = await load()
      const data = apiOf({ ...invRows, actor } as unknown as FaLibraryRows)
      const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
      await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
      expect(buttonOf(renderer, '编辑')).toBeDefined()
      expect(buttonOf(renderer, '机构页')).toBeDefined()
      expect(buttonOf(renderer, '删除')).toBeUndefined()
      expect(textOf(renderer.root)).not.toContain('删除')
      await click(renderer, '投资人')
      await clickNode(rowOf(renderer, 'p:c-wang'), '王珉这一行')
      expect(buttonOf(renderer, '删除')).toBeUndefined()
      expect(textOf(renderer.root)).not.toContain('删除')
      await act(async () => { renderer.unmount() })
    }
  })

  it('网关拦下时（有交割记录记着这家机构）：把网关的话显示在确认那一句的下面，确认还开着，没有删', async () => {
    const m = await load()
    const data = apiOf(withTracklogs)
    const blocked = '有 1 条交割记录记着这家机构，先删掉那些交割记录'
    data.remove.mockImplementationOnce(async () => { throw new Error(faDataFailureMessage({ code: 'rule_blocked', message: blocked, field: 'deal_closings' })) })
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    await click(renderer, '删除')

    await clickNode(confirmLinks(renderer)[1], '确认框里的“删除”')
    expect(textOf(renderer.root)).toContain(blocked)
    expect(byClass(renderer, 'fa-cx-err')[0]!.props.role).toBe('alert')
    // 记录还在，确认还开着：看了原因可以取消。
    expect(rowKeys(renderer)).toContain(LANFENG)
    expect(confirmLinks(renderer).map(textOf)).toEqual(['取消', '删除'])
    expect(vi.mocked(window.dispatchEvent).mock.calls.some(([event]) => (event as { type?: string }).type === 'everroom:toast')).toBe(false)
    await clickNode(confirmLinks(renderer)[0], '确认框里的“取消”')
    expect(textOf(renderer.root)).not.toContain(blocked)
    expect(buttonOf(renderer, '编辑')).toBeDefined()
  })

  it('确认开着的时候点别的行、换到另一栏：确认跟着收掉，没有删', async () => {
    const m = await load()
    const data = apiOf(withTracklogs)
    const renderer = await mount(m, data, <m.InvestorsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    await click(renderer, '删除')

    await clickNode(rowOf(renderer, 'f:firm-fengrui'), '峰瑞远帆这一行')
    expect(byClass(renderer, 'fa-cx-confirm-del')).toEqual([])
    // 再点开澜峰资本，不会还停在确认上。
    await clickNode(rowOf(renderer, 'f:firm-fengrui'), '峰瑞远帆这一行')
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    expect(buttonOf(renderer, '删除')).toBeDefined()
    expect(byClass(renderer, 'fa-cx-confirm-del')).toEqual([])

    await click(renderer, '删除')
    await click(renderer, '投资人')
    expect(byClass(renderer, 'fa-cx-confirm-del')).toEqual([])
    await click(renderer, '投资机构')
    expect(byClass(renderer, 'fa-cx-confirm-del')).toEqual([])
    await clickNode(rowOf(renderer, LANFENG), '澜峰资本这一行')
    expect(buttonOf(renderer, '编辑')).toBeDefined()
    expect(data.remove).not.toHaveBeenCalled()
  })
})

describe('首页“日历”页', () => {
  const rowsOf = (renderer: TestRenderer): Node[] => byClass(renderer, 'fa-g-cal-row')
  const dayButton = (renderer: TestRenderer, date: string): Node | undefined => byClass(renderer, 'fa-g-cal-day').find((node) => node.props['data-date'] === date)
  const clickDay = async (renderer: TestRenderer, date: string) => clickNode(dayButton(renderer, date), `${date} 那一天`)

  it('打开是今天：今天的日程按开始时间排；一场一行，带类型、地点、地址和参会人；关联项目是单独的按钮', async () => {
    const m = await load()
    const onOpenProject = vi.fn()
    const renderer = await mount(m, apiOf(calRows), <m.CalendarPage onOpenProject={onOpenProject} />)
    expect(dayButton(renderer, TODAY)!.props['aria-pressed']).toBe(true)
    expect(byClass(renderer, 'fa-g-cal-day').length).toBeGreaterThanOrEqual(28)
    expect(byClass(renderer, 'fa-g-cal-day').filter((node) => node.props.tabIndex === 0)).toHaveLength(1)
    expect(rowsOf(renderer).map((node) => node.props['data-cal-row'])).toEqual(['e-personal', 'e-proj', 'e-later'])
    const texts = rowsOf(renderer).map(textOf)
    expect(texts[0]).toContain('09:00–10:00')
    expect(texts[0]).toContain('和创始人过材料')
    expect(texts[0]).toContain('李展萍')
    expect(texts[1]).toContain('投委会前沟通')
    expect(texts[1]).toContain('管理层访谈')
    expect(texts[1]).toContain('线下')
    expect(texts[1]).toContain('星析 · 上海办公室')
    expect(texts[1]).toContain('李展萍、周岚')
    expect(texts[2]).toContain('20:00–21:00')
    expect(textOf(renderer.root)).toContain('3 场')
    // 点关联项目的标签：进项目页，不打开这一场的表单
    const tag = byClass(renderer, 'fa-g-cal-proj')[0]
    expect(textOf(tag)).toBe('星析科技')
    await clickNode(tag, '关联项目的标签')
    expect(onOpenProject).toHaveBeenCalledWith('room-d-mine')
    expect(byClass(renderer, 'fa-g-cal-form')).toHaveLength(0)
  })

  it('选别的日子和翻月；没有日程的日子有一句话；翻走了才出现“回到今天”；方向键在月历里走', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(calRows), <m.CalendarPage onOpenProject={vi.fn()} />)
    expect(buttonOf(renderer, '回到今天')).toBeUndefined()
    // 明天有待办占的那一小时
    await clickDay(renderer, day(-1))
    expect(rowsOf(renderer).map((node) => node.props['data-cal-row'])).toEqual(['e-todo'])
    expect(rowsOf(renderer)[0]!.props.className).toContain('fa-g-is-todo')
    expect(textOf(rowsOf(renderer)[0])).toContain('待办关联')
    expect(textOf(rowsOf(renderer)[0])).toContain('17:00–18:00')
    // 后天没有日程
    await clickDay(renderer, day(-2))
    expect(rowsOf(renderer)).toHaveLength(0)
    expect(textOf(renderer.root)).toContain('这天还没有日程')
    expect(textOf(renderer.root)).toContain('回到今天')
    await click(renderer, '回到今天')
    expect(dayButton(renderer, TODAY)!.props['aria-pressed']).toBe(true)
    expect(rowsOf(renderer)).toHaveLength(3)
    // 方向键：往下走一周
    await press(dayButton(renderer, TODAY), 'ArrowDown', 'BUTTON', '今天这一格')
    expect(dayButton(renderer, day(-7))!.props['aria-pressed']).toBe(true)
    await press(dayButton(renderer, day(-7)), 'ArrowUp', 'BUTTON')
    expect(dayButton(renderer, TODAY)!.props['aria-pressed']).toBe(true)
    const before = textOf(byClass(renderer, 'fa-g-cal-mhead')[0]!)
    await clickLabelled(renderer, '下一月')
    expect(textOf(byClass(renderer, 'fa-g-cal-mhead')[0]!)).not.toBe(before)
    expect(buttonOf(renderer, '回到今天')).toBeDefined()
    await click(renderer, '回到今天')
    expect(textOf(byClass(renderer, 'fa-g-cal-mhead')[0]!)).toBe(before)
  })

  it('改一场会：点一行打开表单，改名称后点“保存”存下；名称空着不能存，表单不收；删除先问一句', async () => {
    const m = await load()
    const data = apiOf(calRows)
    const renderer = await mount(m, data, <m.CalendarPage onOpenProject={vi.fn()} />)
    await clickNode(rowsOf(renderer)[0], '第一场')
    const CAL_FORM = 'fa-g-cal-form'
    expect(inForm(renderer, CAL_FORM, 'input').map((node) => node.props.value)).toEqual(['和创始人过材料', TODAY, '09:00', '10:00', ''])
    await typeIn(renderer, CAL_FORM, 0, '')
    await click(renderer, '保存')
    expect(data.update).not.toHaveBeenCalled()
    expect(byClass(renderer, 'fa-g-cal-form')).toHaveLength(1)
    await typeIn(renderer, CAL_FORM, 0, '和创始人过一遍材料')
    await click(renderer, '保存')
    expect(data.update).toHaveBeenCalledTimes(1)
    expect(data.update.mock.calls[0]![0]).toBe('calendar_events')
    expect(data.update.mock.calls[0]![1]).toBe('e-personal')
    expect(data.update.mock.calls[0]![2]).toMatchObject({ meeting_name: '和创始人过一遍材料', custom_meeting_name: '和创始人过一遍材料' })
    expect(data.update.mock.calls[0]![2]).not.toHaveProperty('deal_id')
    expect(byClass(renderer, 'fa-g-cal-form')).toHaveLength(0)
    expect(textOf(rowsOf(renderer)[0])).toContain('和创始人过一遍材料')
    // 删除：点一下先问，取消就收回；再点，确认后才删
    await clickNode(rowsOf(renderer)[0], '第一场')
    await click(renderer, '删除')
    expect(textOf(renderer.root)).toContain('删除以后不能恢复')
    expect(data.remove).not.toHaveBeenCalled()
    await click(renderer, '取消')
    expect(textOf(renderer.root)).not.toContain('删除以后不能恢复')
    expect(byClass(renderer, 'fa-g-cal-form')).toHaveLength(1)
    await click(renderer, '删除')
    await click(renderer, '删除')
    expect(data.remove).toHaveBeenCalledTimes(1)
    expect(data.remove.mock.calls[0]).toEqual(['calendar_events', 'e-personal'])
    expect(rowsOf(renderer).map((node) => node.props['data-cal-row'])).toEqual(['e-proj', 'e-later'])
  })

  it('添加日程：开始改了结束跟着挪；新的一场不挂项目；存完回到那一场', async () => {
    const m = await load()
    const data = apiOf(calRows)
    const renderer = await mount(m, data, <m.CalendarPage onOpenProject={vi.fn()} />)
    await click(renderer, '添加日程')
    const CAL_FORM = 'fa-g-cal-form'
    expect(inForm(renderer, CAL_FORM, 'input').map((node) => node.props.value)).toEqual(['', TODAY, '09:00', '10:00', ''])
    await typeIn(renderer, CAL_FORM, 2, '11:30')
    expect(inForm(renderer, CAL_FORM, 'input')[3]!.props.value).toBe('12:30')
    await typeIn(renderer, CAL_FORM, 0, '新增的会')
    await click(renderer, '线下')
    await click(renderer, '周岚')
    await click(renderer, '保存')
    expect(data.create).toHaveBeenCalledTimes(1)
    expect(data.create.mock.calls[0]).toEqual(['calendar_events', expect.objectContaining({
      deal_id: null, is_custom: true, custom_meeting_name: '新增的会', meeting_name: '新增的会', location_type: '线下', attendees: expect.arrayContaining(['p-me', 'p-zhoul']),
    })])
    expect(new Date(data.create.mock.calls[0]![1].start_time as string).getHours()).toBe(11)
    expect(rowsOf(renderer).map((node) => node.props['data-cal-row'])).toEqual(['e-personal', 'new-calendar_events', 'e-proj', 'e-later'])
  })

  it('待办占的那一小时：改的是待办的截止时间，没有删除', async () => {
    const m = await load()
    const data = apiOf(calRows)
    const renderer = await mount(m, data, <m.CalendarPage onOpenProject={vi.fn()} />)
    await clickDay(renderer, day(-1))
    await clickNode(rowsOf(renderer)[0], '待办的那一场')
    expect(buttonOf(renderer, '删除')).toBeUndefined()
    const CAL_FORM = 'fa-g-cal-form'
    expect(inForm(renderer, CAL_FORM, 'input').map((node) => node.props.value)).toEqual([day(-1)])
    expect(inForm(renderer, CAL_FORM, 'select')[0]!.props.value).toBe('18:00')
    await chooseIn(renderer, CAL_FORM, 0, '20:00')
    await click(renderer, '保存')
    expect(data.update).toHaveBeenCalledTimes(1)
    expect(data.update.mock.calls[0]![0]).toBe('deal_todos')
    expect(data.update.mock.calls[0]![1]).toBe('t-open')
    expect(data.update.mock.calls[0]![2]).toEqual({ deadline: expect.any(String) })
    expect(new Date(data.update.mock.calls[0]![2].deadline as string).getHours()).toBe(20)
  })
})

describe('首页“通讯录”页、标签栏、机构页的“返回”', () => {
  it('通讯录：一行一个人，自己最前并标“我”，右边是入职日期；这一页只读，没有能点的行', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(invRows), <m.ContactsPage />)
    const rows = byClass(renderer, 'fa-g-contacts-row')
    // 左边头像里的首字母也在这一行的文字里
    expect(rows.map(textOf)).toEqual(['李李展萍 我副总裁 · Zhanping Li2023-04-10 入职', '周周岚副总裁 · Lan Zhou2022-11-01 入职'])
    expect(textOf(renderer.root)).toContain('团队成员2')
    expect(all(renderer, 'button')).toHaveLength(0)
    expect(byClass(renderer, 'fa-g-contacts-open').every((node) => node.type === 'span')).toBe(true)
  })

  it('通讯录：离职的人单独一段，名字旁标“已离职”，不算进团队成员', async () => {
    const m = await load()
    const withGone = [...profiles, profile('p-gone', '钱锋', { english_name: 'Feng Qian', title: '分析师', joined_at: '2021-06-01', in_directory: false })]
    const renderer = await mount(m, apiOf({ ...invRows, profiles: withGone }), <m.ContactsPage />)
    expect(textOf(renderer.root)).toContain('团队成员2')
    expect(textOf(renderer.root)).toContain('已离职1')
    const rows = byClass(renderer, 'fa-g-contacts-row')
    expect(rows.map((row) => row.props['data-offboarded'])).toEqual(['false', 'false', 'true'])
    expect(textOf(rows[2]!)).toContain('钱锋')
    expect(textOf(rows[2]!)).toContain('已离职')
  })

  it('通讯录：一个人都没有时有一句话', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf({ profiles: [] }), <m.ContactsPage />)
    expect(textOf(renderer.root)).toContain('还没有团队成员')
  })

  it('侧栏六个标签：概览、项目、投资人、事件、日历、通讯录；换页后重挂接着上次的页，从机构页回来回到走以前那一页', async () => {
    const m = await load()
    // 标签的先后和编号就是这六个
    expect(m.FA_GENERAL_TABS.map((option) => option.id)).toEqual(['overview', 'projects', 'investors', 'events', 'calendar', 'contacts'])
    const saw: string[] = []
    const Probe = () => { saw.push(m.useFaGeneralTab()); return null }
    const render = () => { act(() => { TestRenderer.create(<Probe />) }) }
    // 新的一天：概览。换到日历，重挂：接着日历
    render()
    act(() => { m.setFaGeneralTab('calendar') })
    render()
    // 从机构页回来：回到走以前那一页
    act(() => { m.returnToFaGeneralTab('investors'); m.enterFaGeneralView() })
    render()
    // 读的时候同一帧里的几次渲染都算：只看每次挂上来第一次读到的值
    const firsts = saw.filter((tab, index) => index === 0 || tab !== saw[index - 1])
    expect(firsts).toEqual(['overview', 'calendar', 'investors'])
  })

  it('侧栏的近期项目：全部列出，不做数量限制', async () => {
    const m = await load()
    ;(globalThis as { document?: unknown }).document = {}
    stubWindow()
    const many = Array.from({ length: 9 }, (_, index) => ({
      projectRoomId: `proj-${String(index)}`, title: `项目${String(index)}`, summary: '', dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null,
      step: { n: 1, name: '', gate: null, enteredAt: at(0), days: 1 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    }))
    const client: FaWorkbenchClient = { ...fullClient, sidebar: async () => ({ pendingCount: 0, steps: [], projects: many, institutions: [] }) }
    let renderer!: TestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <m.FaOwnershipProvider>
          <m.FaWorkbenchProvider client={client} data={apiOf(invRows)}>
            <m.FaSidebarNav activePage="home" onNavigate={vi.fn()} />
          </m.FaWorkbenchProvider>
        </m.FaOwnershipProvider>,
      )
    })
    await flush()
    renderers.push(renderer)
    const names = () => renderer.root.findAll((node) => node.type === 'span' && hasClass(node, 'fa-row-name')).map(textOf)
    expect(names()).toHaveLength(9)
    expect(textOf(byClass(renderer, 'fa-label-n')[0]!)).toBe('9')
  })

  it('机构页的“返回”：来处记着是哪一家机构、哪一页；来处不是这家机构时不带', async () => {
    const m = await load()
    m.setFaGeneralBack('inst-1', 'investors')
    expect(m.takeFaGeneralBack('inst-1')).toBe('investors')
    expect(m.takeFaGeneralBack('inst-9')).toBeNull()
  })

  it('走真的工作台页面：标签竖排在侧栏，打开在概览；点“项目”出看板，点卡片进项目页；投资人页里点“机构页”进了真的机构页，页首的返回回到投资人那一页，那一家还展开着', async () => {
    const m = await load()
    // 名单要读房间状态，会定时刷新；最近打开记在本机
    ;(globalThis as { document?: unknown }).document = {}
    stubWindow()
    let renderer!: TestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <m.FaOwnershipProvider>
          <m.FaWorkbenchProvider client={fullClient} data={apiOf({ ...invRows, deals: [dealOf('d-xingxi', { status: '执行中', room_id: 'proj-xingxi', short_name: '星析科技' })] })}>
            <m.FaSidebarNav activePage="home" onNavigate={vi.fn()} />
            <m.FaWorkbenchPage onOpenDocument={vi.fn()} />
          </m.FaWorkbenchProvider>
        </m.FaOwnershipProvider>,
      )
    })
    await flush()
    await flush()
    renderers.push(renderer)
    const rails = () => renderer.root.findAll((node) => node.type === 'section' && hasClass(node, 'fa-rail'))
    // 标签在侧栏里，不在内容区顶上
    const sideTabs = () => renderer.root.findAll((node) => node.type === 'button' && node.props.role === 'tab' && node.props['data-general-tab'])
    const selected = () => sideTabs().map((node) => node.props['aria-selected'])
    // 内容区顶上的标签栏已经没有了
    const RailsTabs = () => (rails()[0]?.findAll((node) => node.type === 'button' && node.props.role === 'tab') ?? [])
    const boardCards = () => renderer.root.findAll((node) => node.type === 'button' && hasClass(node, 'fa-board-card'))

    // 打开首页：侧栏六个标签，概览选中；内容区顶上没有标签栏
    expect(sideTabs().map(textOf)).toEqual(['概览', '项目', '投资人', '事件', '日历', '通讯录'])
    expect(selected()).toEqual([true, false, false, false, false, false])
    expect(RailsTabs()).toHaveLength(0)
    expect(rowOf(renderer, 'f:firm-lanfeng')).toBeUndefined()

    // 切到“项目”：看板里是名单上的项目，点卡片进项目页
    await clickNode(sideTabs()[1], '侧栏的“项目”标签')
    expect(selected()).toEqual([false, true, false, false, false, false])
    expect(boardCards().map(textOf)).toEqual([expect.stringContaining('星析科技')])
    await clickNode(boardCards()[0], '看板上的项目卡片')
    await flush()
    await flush()
    // 打开项目页：项目名进了顶上的名称
    expect(textOf(byClass(renderer, 'fa-who-name')[0]!)).toBe('星析科技')
    // 进项目页以后侧栏没有选中的标签
    expect(selected()).toEqual([false, false, false, false, false, false])

    // 回到侧栏，切到投资人，展开澜峰资本，点“机构页”
    await clickNode(sideTabs()[2], '侧栏的“投资人”标签')
    await flush()
    expect(selected()).toEqual([false, false, true, false, false, false])
    await clickNode(rowOf(renderer, 'f:firm-lanfeng'), '澜峰资本这一行')
    await click(renderer, '机构页')
    await flush()
    await flush()
    // 真的机构页：没有内容区那一栏了，标题是机构名，页首有返回
    expect(rails()).toHaveLength(0)
    expect(all(renderer, 'h1').map(textOf)).toEqual(['澜峰资本'])
    const back = renderer.root.findAll((node) => node.type === 'button' && hasClass(node, 'fa-g-back-link'))
    expect(back.map(textOf)).toEqual(['投资人'])
    expect(selected()).toEqual([false, false, false, false, false, false])

    // 点返回：回到投资人那一页，澜峰资本还展开着
    await clickNode(back[0], '机构页的“返回”')
    expect(selected()).toEqual([false, false, true, false, false, false])
    expect(rowOf(renderer, 'f:firm-lanfeng')?.props['aria-expanded']).toBe(true)
    expect(textOf(byClass(renderer, 'fa-g-detail')[0]!)).toContain('王珉')
    expect(renderer.root.findAll((node) => hasClass(node, 'fa-g-back-link'))).toHaveLength(0)

    // 已经在首页里，侧栏里再点一次“概览”：回到概览。各页自己的状态还在，切回去还展开着
    await clickNode(sideTabs()[0], '侧栏的“概览”标签')
    expect(selected()).toEqual([true, false, false, false, false, false])
    expect(rowOf(renderer, 'f:firm-lanfeng')).toBeUndefined()
    await clickNode(sideTabs()[4], '侧栏的“日历”标签')
    expect(selected()).toEqual([false, false, false, false, true, false])
    await clickNode(sideTabs()[2], '侧栏的“投资人”标签')
    expect(rowOf(renderer, 'f:firm-lanfeng')?.props['aria-expanded']).toBe(true)
  })
})

describe('首页“事件”页的算法', () => {
  it('一家公司一条，带着它的各轮融资；融资按时间从新到旧，没填时间的在最后；找不到公司的融资不列', async () => {
    const m = await load()
    const list = m.companiesOf(companies, rounds)
    expect(list.map((one) => one.key)).toEqual(['e:ev-yanshan', 'e:ev-muye'])
    expect(list[0]!.rounds.map((one) => one.id)).toEqual(['r-1', 'r-2', 'r-3'])
    expect(list[1]!.rounds).toEqual([])
    // 没给数据时是空清单，不报错
    expect(m.companiesOf()).toEqual([])
  })

  it('简称相同的就是同一家公司，合成一行：各条的融资合在一起；没写简称的各算各的', async () => {
    const m = await load()
    const twice = [
      company('ev-new', '同一家', { description: '后来又录的一次' }),
      company('ev-once', '只有一条'),
      company('ev-old', ' 同一家 ', { company_full_name: '同一家有限公司' }),
      company('ev-no-name', '   '),
      company('ev-no-name-2', ''),
    ]
    const list = m.companiesOf(twice, [
      round('r-new-1', 'ev-new', { funding_date: '2026-05' }),
      round('r-old-1', 'ev-old', { funding_date: '2026-09' }),
      round('r-old-2', 'ev-old'),
      round('r-none', 'ev-no-name'),
    ])
    expect(list.map((one) => one.key)).toEqual(['e:ev-new', 'e:ev-once', 'e:ev-no-name', 'e:ev-no-name-2'])
    // 排头的是最近建的那条，页面上显示它的内容
    expect(list[0]!.row.id).toBe('ev-new')
    expect(list[0]!.rows.map((row) => row.id)).toEqual(['ev-new', 'ev-old'])
    expect(list[0]!.rounds.map((one) => one.id)).toEqual(['r-old-1', 'r-new-1', 'r-old-2'])
    expect(list[1]!.rounds).toEqual([])
    // 搜索看的是排头那条
    expect(m.searchCompanies(list, '有限公司')).toEqual([])
    expect(m.searchCompanies(list, '同一家').map((one) => one.key)).toEqual(['e:ev-new'])
    // 同名也不能再新建
    expect(m.sameShortName(twice, '同一家', null)?.id).toBe('ev-new')
  })

  it('搜索匹配简称、全称、一级赛道，不分大小写', async () => {
    const m = await load()
    const list = m.companiesOf(companies, rounds)
    expect(m.searchCompanies(list, '').map((one) => one.row.short_name)).toEqual(['砚山数据', '木野食研'])
    expect(m.searchCompanies(list, ' 杭州 ').map((one) => one.row.short_name)).toEqual(['砚山数据'])
    expect(m.searchCompanies(list, '消费').map((one) => one.row.short_name)).toEqual(['木野食研'])
    expect(m.searchCompanies(list, '没有这家')).toEqual([])
    // 二级赛道、简介不参与搜索
    expect(m.searchCompanies(list, 'SaaS')).toEqual([])
    expect(m.searchCompanies(list, '零售')).toEqual([])
  })

  it('简称和已有的公司一样就不让建；改自己那一条时不算；前后空格不算', async () => {
    const m = await load()
    expect(m.sameShortName(companies, ' 木野食研 ', null)?.id).toBe('ev-muye')
    expect(m.sameShortName(companies, '木野食研', 'ev-muye')).toBeNull()
    expect(m.sameShortName(companies, '', null)).toBeNull()
    expect(m.sameShortName(companies, '木野食研们', null)).toBeNull()
  })

  it('二级赛道跟着一级赛道来；记录里的轮次不在十六项里时也列进下拉', async () => {
    const m = await load()
    expect(m.subTracks(tracks, '企业服务')).toEqual(['SaaS'])
    expect(m.subTracks(tracks, '新能源')).toEqual([])
    expect(m.subTracks(tracks, '不存在的赛道')).toEqual([])
    expect(m.roundOptions('')).toBe(m.FA_EVENT_ROUNDS)
    expect(m.roundOptions('A轮')).toBe(m.FA_EVENT_ROUNDS)
    expect(m.roundOptions('Pre-B')).toEqual([...m.FA_EVENT_ROUNDS, 'Pre-B'])
    expect(m.FA_EVENT_ROUNDS).toHaveLength(16)
  })

  it('FA 能选的是固定三项加选项表里的竞争 FA；“无FA”和别的不能同时选', async () => {
    const m = await load()
    expect(m.faOptions({ competing_fa: ['柏屿合创'] })).toEqual(['无FA', '本机构', '柏屿合创', '其他FA'])
    expect(m.faOptions(null)).toEqual(['无FA', '本机构', '其他FA'])
    expect(m.toggleFa([], '本机构')).toEqual(['本机构'])
    expect(m.toggleFa(['本机构'], '本机构')).toEqual([])
    // 选了别的，“无FA”就去掉
    expect(m.toggleFa(['无FA'], '其他FA')).toEqual(['其他FA'])
    // 选了“无FA”，只剩它
    expect(m.toggleFa(['本机构', '其他FA'], '无FA')).toEqual(['无FA'])
    expect(m.toggleFa(['无FA'], '无FA')).toEqual([])
  })

  it('融资月份只认年年年年-月月；表单的字变成要存的那一行，手填的机构编号是 null', async () => {
    const m = await load()
    expect([m.isMonth('2026-09'), m.isMonth('2026-13'), m.isMonth('2026-9'), m.isMonth(''), m.isMonth('2026-09-01')]).toEqual([true, false, false, false, false])
    const draft = { ...m.emptyRoundDraft(), date: ' 2026-10 ', round: 'B轮', firms: [{ id: 'firm-lanfeng', name: '澜峰资本' }, { id: null, name: '手填的一家' }], people: [{ id: 'c-wang', name: '王珉' }], amount: ' 1 亿 ', value: '', fa: ['本机构'] }
    expect(m.roundFields(draft, 'ev-yanshan')).toEqual({
      event_id: 'ev-yanshan', funding_date: '2026-10', funding_round: 'B轮',
      investor_firms: [{ id: 'firm-lanfeng', name: '澜峰资本' }, { id: null, name: '手填的一家' }], investor_contacts: [{ id: 'c-wang', name: '王珉' }],
      firm_ids: ['firm-lanfeng'], contact_ids: ['c-wang'], funding_amount: '1 亿', valuation: '', fa_info: ['本机构'],
    })
    expect(m.companyFields({ ...m.emptyCompanyDraft(), name: ' 砚山数据 ', full: ' 砚山数据科技 ', t1: '企业服务', t2: '', desc: ' 一句话 ' })).toEqual({
      short_name: '砚山数据', company_full_name: '砚山数据科技', primary_track: '企业服务', secondary_track: '', description: '一句话',
    })
    // 从记录抄回表单
    expect(m.roundDraftOf(rounds[0]!)).toEqual({ date: '2026-09', round: 'B轮', firms: [{ id: 'firm-lanfeng', name: '澜峰资本' }], people: [{ id: 'c-wang', name: '王珉' }], amount: '1.2 亿人民币', value: '10 亿人民币', fa: ['本机构'] })
  })

  it('标签点了去哪家机构的页面：按编号找，手填的按名字找；投资人去他所属的机构；库里没有或者没有页面时没有去处', async () => {
    const m = await load()
    expect(m.firmRoomOf(evRows, { id: 'firm-lanfeng', name: '随便' })).toBe('inst-lanfeng')
    expect(m.firmRoomOf(evRows, { id: null, name: '澜峰资本' })).toBe('inst-lanfeng')
    expect(m.firmRoomOf(evRows, { id: null, name: '手填的一家' })).toBeNull()
    // 峰瑞远帆没有连机构页
    expect(m.firmRoomOf(evRows, { id: 'firm-fengrui', name: '峰瑞远帆' })).toBeNull()
    expect(m.personRoomOf(evRows, { id: 'c-wang', name: '王珉' })).toBe('inst-lanfeng')
    expect(m.personRoomOf(evRows, { id: 'c-chen', name: '陈砚秋' })).toBeNull()
    expect(m.personRoomOf(evRows, { id: 'c-free', name: '温荇' })).toBeNull()
    expect(m.personRoomOf(evRows, { id: null, name: '王珉' })).toBeNull()
  })
})

describe('首页“事件”页', () => {
  const FORM = 'fa-g-ev-form'
  const rowTexts = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-g-row').map((node) => textOf(node))
  const roundTexts = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-g-ev-round').map(textOf)
  const saveIn = async (renderer: TestRenderer): Promise<void> => {
    await clickNode(inForm(renderer, FORM, 'button').find((node) => textOf(node) === '保存'), '表单里的“保存”')
  }

  it('一条都没有时有一句话', async () => {
    const m = await load()
    const empty = await mount(m, apiOf({ ...invRows, investment_events: [], investment_event_rounds: [] }), <m.EventsPage onOpenInstitution={vi.fn()} />)
    expect(textOf(empty.root)).toContain('还没有投资事件')
  })

  it('一行一个公司：简称、全称、一级和二级赛道、右边几条记录；搜索边输边筛；搜不到有一句话', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(evRows), <m.EventsPage onOpenInstitution={vi.fn()} />)
    expect(rowTexts(renderer)).toEqual(['砚山数据砚山数据科技（杭州）有限公司企业服务SaaS3 条记录', '木野食研消费0 条记录'])
    await type(renderer, 0, '杭州')
    expect(rowTexts(renderer)).toEqual(['砚山数据砚山数据科技（杭州）有限公司企业服务SaaS3 条记录'])
    await type(renderer, 0, '没有这家')
    expect(rowTexts(renderer)).toEqual([])
    expect(textOf(renderer.root)).toContain('没有匹配的公司')
  })

  it('点一行展开：简介和操作在第一行，下面是各轮融资；可以同时展开两家；再点一下收起', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(evRows), <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(3)
    expect(roundTexts(renderer)[0]).toBe('2026-09B轮编辑删除投资机构澜峰资本投资人王珉融资金额1.2 亿人民币估值10 亿人民币FA本机构'.replace('融资金额', '金额'))
    // 没填估值的写“—”
    expect(roundTexts(renderer)[1]).toBe('2025-03A+编辑删除投资机构—投资人—融资金额6,000 万人民币估值—FA—'.replace('融资金额', '金额'))
    // 没填时间和轮次：时间写“—”，没有轮次标签；手填的机构只是文字
    expect(roundTexts(renderer)[2]).toBe('—编辑删除投资机构手填的一家投资人—融资金额—估值—FA—'.replace('融资金额', '金额'))
    expect(textOf(renderer.root)).toContain('面向零售连锁的门店经营分析平台。')
    expect(buttonOf(renderer, '编辑')).toBeDefined()
    expect(buttonOf(renderer, '加融资记录')).toBeDefined()
    expect(buttonOf(renderer, '删除')).toBeDefined()
    // 同时展开第二家：没有融资记录时有一句
    await clickNode(rowOf(renderer, 'e:ev-muye'), '木野食研这一行')
    expect(rowOf(renderer, 'e:ev-yanshan')?.props['aria-expanded']).toBe(true)
    expect(rowOf(renderer, 'e:ev-muye')?.props['aria-expanded']).toBe(true)
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(3)
    expect(textOf(renderer.root)).toContain('还没有融资记录')
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    expect(rowOf(renderer, 'e:ev-yanshan')?.props['aria-expanded']).toBe(false)
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(0)
  })

  it('机构和投资人标签：库里那一家连着机构页的能点，点了记下来处再去；没有页面的不是按钮', async () => {
    const m = await load()
    const onOpen = vi.fn()
    const renderer = await mount(m, apiOf(evRows), <m.EventsPage onOpenInstitution={onOpen} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    await click(renderer, '澜峰资本')
    expect(onOpen).toHaveBeenCalledWith('inst-lanfeng')
    expect(m.takeFaGeneralBack('inst-lanfeng')).toBe('events')
    await click(renderer, '王珉')
    expect(onOpen).toHaveBeenCalledTimes(2)
    expect(m.takeFaGeneralBack('inst-lanfeng')).toBe('events')
    // 手填的机构没有页面：不是按钮
    expect(all(renderer, 'button').some((node) => textOf(node) === '手填的一家')).toBe(false)
  })

  it('加一轮融资：表单开在各轮最前面；机构、投资人、FA 点小标签选；输入框里回车存上，新的按时间排进去，行上的条数跟着变', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    await click(renderer, '加融资记录')
    expect(byClass(renderer, FORM)).toHaveLength(1)
    expect(inForm(renderer, FORM, 'input').map((node) => node.props.name)).toEqual(['funding_date', 'funding_amount', 'valuation'])
    expect(inForm(renderer, FORM, 'select').map((node) => node.props.name)).toEqual(['funding_round'])
    // 库里的机构和投资人各是一个小标签，FA 是四项
    expect(all(renderer, 'button').filter((node) => node.props['aria-pressed'] === false).map(textOf)).toEqual(['峰瑞远帆', '恒曜资本', '澜峰资本', '陈砚秋', '王珉', '温荇', '无FA', '本机构', '柏屿合创', '其他FA'])
    await click(renderer, '澜峰资本')
    await click(renderer, '王珉')
    await click(renderer, '无FA')
    await click(renderer, '其他FA')
    // 选了别的，“无FA”就掉了
    expect(all(renderer, 'button').filter((node) => node.props['aria-pressed'] === true).map(textOf)).toEqual(['澜峰资本', '王珉', '其他FA'])
    await typeIn(renderer, FORM, 0, '2026-10')
    await chooseIn(renderer, FORM, 0, 'C轮')
    await typeIn(renderer, FORM, 1, '2 亿人民币')
    await typeIn(renderer, FORM, 2, '15 亿人民币')
    await press(byClass(renderer, FORM)[0], 'Enter', 'INPUT', '加一轮的表单')
    expect(byClass(renderer, FORM)).toHaveLength(0)
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(4)
    expect(roundTexts(renderer)[0]).toBe('2026-10C轮编辑删除投资机构澜峰资本投资人王珉融资金额2 亿人民币估值15 亿人民币FA其他FA'.replace('融资金额', '金额'))
    expect(textOf(rowOf(renderer, 'e:ev-yanshan')!)).toContain('4 条记录')
    expect(data.create).toHaveBeenCalledWith('investment_event_rounds', {
      event_id: 'ev-yanshan', funding_date: '2026-10', funding_round: 'C轮',
      investor_firms: [{ id: 'firm-lanfeng', name: '澜峰资本' }], investor_contacts: [{ id: 'c-wang', name: '王珉' }],
      firm_ids: ['firm-lanfeng'], contact_ids: ['c-wang'], funding_amount: '2 亿人民币', valuation: '15 亿人民币', fa_info: ['其他FA'],
    })
    // 再点一下选中的小标签是取消
    await click(renderer, '加融资记录')
    await click(renderer, '本机构')
    await click(renderer, '本机构')
    expect(all(renderer, 'button').filter((node) => node.props['aria-pressed'] === true)).toHaveLength(0)
  })

  it('加一轮融资：月份写得不对不能存；网关拦下时把话显示出来，表单不收', async () => {
    const m = await load()
    const data = apiOf(evRows)
    data.create.mockRejectedValueOnce(new Error('网关忙'))
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    await click(renderer, '加融资记录')
    await typeIn(renderer, FORM, 0, '2026-13')
    await saveIn(renderer)
    expect(textOf(renderer.root)).not.toContain('网关忙')
    await typeIn(renderer, FORM, 0, '2026-12')
    await saveIn(renderer)
    expect(textOf(renderer.root)).toContain('网关忙')
    expect(byClass(renderer, FORM)).toHaveLength(1)
    expect(inForm(renderer, FORM, 'input')[0]?.props.value).toBe('2026-12')
  })

  it('改一轮：表单带着原来的内容；按 Esc 放弃；改完用鼠标点保存存下', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    const edit = () => all(renderer, 'button').filter((node) => textOf(node) === '编辑' && node.props['data-round'])
    await clickNode(edit()[1], '第二轮的“编辑”')
    expect(inForm(renderer, FORM, 'input').map((node) => node.props.value)).toEqual(['2025-03', '6,000 万人民币', ''])
    expect(inForm(renderer, FORM, 'select')[0]?.props.value).toBe('A+')
    await typeIn(renderer, FORM, 1, '改错了一下')
    await press(byClass(renderer, FORM)[0], 'Escape', 'INPUT', '改一轮的表单')
    expect(byClass(renderer, FORM)).toHaveLength(0)
    expect(roundTexts(renderer)[1]).toContain('6,000 万人民币')
    await clickNode(edit()[1], '第二轮的“编辑”')
    await typeIn(renderer, FORM, 1, '6,500 万人民币')
    await saveIn(renderer)
    expect(byClass(renderer, FORM)).toHaveLength(0)
    expect(roundTexts(renderer)[1]).toContain('金额6,500 万人民币')
    expect(data.update).toHaveBeenCalledWith('investment_event_rounds', 'r-2', expect.objectContaining({ funding_amount: '6,500 万人民币', funding_round: 'A+', funding_date: '2025-03' }))
  })

  it('手填的机构和投资人在表单里也列出来：能取消，不取消就还在', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    const edit = () => all(renderer, 'button').filter((node) => textOf(node) === '编辑' && node.props['data-round'])
    await clickNode(edit()[2], '第三轮的“编辑”')
    expect(all(renderer, 'button').filter((node) => node.props['aria-pressed'] === true).map(textOf)).toEqual(['手填的一家'])
    // 记录里的轮次不在十六项里时，下拉里有它、选着它
    await chooseIn(renderer, FORM, 0, 'A+')
    await chooseIn(renderer, FORM, 0, 'C轮')
    await click(renderer, '手填的一家')
    await click(renderer, '恒曜资本')
    await saveIn(renderer)
    expect(data.update).toHaveBeenCalledWith('investment_event_rounds', 'r-3', expect.objectContaining({ funding_round: 'C轮', investor_firms: [{ id: 'firm-hengyao', name: '恒曜资本' }], firm_ids: ['firm-hengyao'] }))
  })

  it('删一轮先问一句：取消就收回；确认才删', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    const del = () => all(renderer, 'button').filter((node) => textOf(node) === '删除' && node.props['data-round'])
    await clickNode(del()[0], '第一轮的“删除”')
    expect(textOf(renderer.root)).toContain('删除以后不能恢复')
    expect(textOf(rowOf(renderer, 'e:ev-yanshan')!)).toContain('3 条记录')
    expect(confirmLinks(renderer).map(textOf)).toEqual(['取消', '删除'])
    await clickNode(confirmLinks(renderer)[0], '确认框里的“取消”')
    expect(textOf(renderer.root)).not.toContain('删除以后不能恢复')
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(3)
    expect(data.remove).not.toHaveBeenCalled()
    await clickNode(del()[0], '第一轮的“删除”')
    await clickNode(confirmLinks(renderer)[1], '确认框里的“删除”')
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(2)
    expect(roundTexts(renderer)[0]).toContain('2025-03')
    expect(textOf(rowOf(renderer, 'e:ev-yanshan')!)).toContain('2 条记录')
    expect(data.remove).toHaveBeenCalledWith('investment_event_rounds', 'r-1')
  })

  it('新建公司：表单在清单最上面；简称空着、和已有的重名都不能存；存完排到最前并展开，搜索词清掉', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await type(renderer, 0, '消费')
    expect(rowTexts(renderer)).toEqual(['木野食研消费0 条记录'])
    await click(renderer, '新增')
    // 表单在清单卡片里的最上面
    expect(hasClass(byClass(renderer, 'fa-sheet')[0]!.children[0] as Node, 'fa-g-ev-newform')).toBe(true)
    expect(inForm(renderer, FORM, 'input').map((node) => node.props.name)).toEqual(['short_name', 'company_full_name'])
    expect(inForm(renderer, FORM, 'select').map((node) => node.props.name)).toEqual(['primary_track', 'secondary_track'])
    await saveIn(renderer)
    expect(textOf(renderer.root)).toContain('先写项目简称')
    expect(inForm(renderer, FORM, 'input')[0]?.props.className).toContain('fa-cx-is-bad')
    expect(data.create).not.toHaveBeenCalled()
    await typeIn(renderer, FORM, 0, '木野食研')
    await saveIn(renderer)
    expect(data.create).not.toHaveBeenCalled()
    expect(inForm(renderer, FORM, 'input')[0]?.props.value).toBe('木野食研')
    await typeIn(renderer, FORM, 0, '青芜农业')
    await typeIn(renderer, FORM, 1, '青芜农业科技（上海）有限公司')
    // 没选一级赛道时二级不能选；选了二级再换一级，二级清掉
    expect(inForm(renderer, FORM, 'select')[1]?.props.disabled).toBe(true)
    await chooseIn(renderer, FORM, 0, '企业服务')
    expect(inForm(renderer, FORM, 'select')[1]?.props.disabled).toBe(false)
    await chooseIn(renderer, FORM, 1, 'SaaS')
    await chooseIn(renderer, FORM, 0, '新能源')
    expect(inForm(renderer, FORM, 'select')[1]?.props.value).toBe('')
    await chooseIn(renderer, FORM, 0, '企业服务')
    await chooseIn(renderer, FORM, 1, 'SaaS')
    await saveIn(renderer)
    expect(byClass(renderer, FORM)).toHaveLength(0)
    expect(rowTexts(renderer)[0]).toBe('青芜农业青芜农业科技（上海）有限公司企业服务SaaS0 条记录')
    // 新建时在搜索：搜索词清掉，两家都列出来；新的一家展开着
    expect(rowTexts(renderer)).toHaveLength(3)
    expect(rowOf(renderer, 'e:new-investment_events')?.props['aria-expanded']).toBe(true)
    expect(data.create).toHaveBeenCalledWith('investment_events', { short_name: '青芜农业', company_full_name: '青芜农业科技（上海）有限公司', primary_track: '企业服务', secondary_track: 'SaaS', description: '' })
  })

  it('改公司：换赛道后用鼠标点保存；打完字用鼠标点“取消”不存；表单开着时收起这一行，表单一起收掉', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-muye'), '木野食研这一行')
    await click(renderer, '编辑')
    expect(inForm(renderer, FORM, 'input').map((node) => node.props.value)).toEqual(['木野食研', ''])
    await typeIn(renderer, FORM, 1, '木野食研（上海）食品有限公司')
    await clickNode(inForm(renderer, FORM, 'button').find((node) => textOf(node) === '取消'), '表单里的“取消”')
    expect(byClass(renderer, FORM)).toHaveLength(0)
    expect(rowTexts(renderer)[1]).toBe('木野食研消费0 条记录')
    await click(renderer, '编辑')
    await typeIn(renderer, FORM, 1, '木野食研（上海）食品有限公司')
    await saveIn(renderer)
    expect(rowTexts(renderer)[1]).toBe('木野食研木野食研（上海）食品有限公司消费0 条记录')
    expect(data.update).toHaveBeenCalledWith('investment_events', 'ev-muye', { short_name: '木野食研', company_full_name: '木野食研（上海）食品有限公司', primary_track: '消费', secondary_track: '', description: '' })
    await click(renderer, '编辑')
    expect(byClass(renderer, FORM)).toHaveLength(1)
    await clickNode(rowOf(renderer, 'e:ev-muye'), '木野食研这一行')
    expect(byClass(renderer, FORM)).toHaveLength(0)
  })

  it('表单开着时切走再切回来、搜索、点别的行：填了一半的字都在；取消以后再开是一张空表', async () => {
    const m = await load()
    const renderer = await mount(m, apiOf(evRows), <m.EventsPage onOpenInstitution={vi.fn()} />)
    await click(renderer, '新增')
    await typeIn(renderer, FORM, 1, '还没写完')
    // 搜索
    await type(renderer, 0, '消费')
    expect(inForm(renderer, FORM, 'input')[1]?.props.value).toBe('还没写完')
    // 点别的行
    await clickNode(rowOf(renderer, 'e:ev-muye'), '木野食研这一行')
    expect(inForm(renderer, FORM, 'input')[1]?.props.value).toBe('还没写完')
    // 又点一次“新增”
    await click(renderer, '新增')
    expect(inForm(renderer, FORM, 'input')[1]?.props.value).toBe('还没写完')
    // 切走（这一页卸载）再切回来
    act(() => { renderer.unmount() })
    const again = TestRenderer.create(<m.FaOwnershipProvider><m.FaLibraryProvider data={apiOf(evRows)}><m.EventsPage onOpenInstitution={vi.fn()} /></m.FaLibraryProvider></m.FaOwnershipProvider>)
    renderers.push(again)
    await flush()
    expect(inForm(again, FORM, 'input')[1]?.props.value).toBe('还没写完')
    await press(byClass(again, FORM)[0], 'Escape', 'INPUT', '新建公司的表单')
    expect(byClass(again, FORM)).toHaveLength(0)
    await click(again, '新增')
    expect(inForm(again, FORM, 'input').map((node) => node.props.value)).toEqual(['', ''])
  })

  it('删公司先问一句，说明会一起删几条融资记录；取消不删；确认才删，这一行从清单里消失', async () => {
    const m = await load()
    const data = apiOf(evRows)
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    const del = () => all(renderer, 'button').filter((node) => textOf(node) === '删除' && node.props['data-round'])
    await click(renderer, '删除')
    expect(textOf(renderer.root)).toContain('会一起删掉 3 条融资记录，删除以后不能恢复')
    // 问着的时候，这家公司的编辑、加融资记录和删除换成了一句确认；各轮自己的操作还在
    const companyEdit = () => all(renderer, 'button').find((node) => textOf(node) === '编辑' && !node.props['data-round'])
    expect(companyEdit()).toBeUndefined()
    expect(buttonOf(renderer, '加融资记录')).toBeUndefined()
    expect(del()).toHaveLength(3)
    expect(confirmLinks(renderer).map(textOf)).toEqual(['取消', '删除'])
    await clickNode(confirmLinks(renderer)[0], '确认框里的“取消”')
    expect(companyEdit()).toBeDefined()
    expect(textOf(renderer.root)).not.toContain('删除以后不能恢复')
    expect(data.remove).not.toHaveBeenCalled()
    await click(renderer, '删除')
    await clickNode(confirmLinks(renderer)[1], '确认框里的“删除”')
    expect(rowTexts(renderer)).toEqual(['木野食研消费0 条记录'])
    expect(data.remove).toHaveBeenCalledWith('investment_events', 'ev-yanshan')
    await clickNode(rowOf(renderer, 'e:ev-muye'), '木野食研这一行')
    await click(renderer, '删除')
    // 没有融资记录时不说这一句
    expect(textOf(renderer.root)).not.toContain('会一起删掉')
    expect(textOf(renderer.root)).toContain('删除以后不能恢复')
  })

  it('库里的机构、投资人很多时，表单里多一个筛选框：打着字只留名字对得上的，选中的一直在；筛选框里的回车不是保存', async () => {
    const m = await load()
    const moreFirms = [...firms, ...Array.from({ length: 12 }, (_, index) => firm(`firm-more-${String(index)}`, `添的机构${String(index)}`))]
    const morePeople = [...people, ...Array.from({ length: 12 }, (_, index) => person(`c-more-${String(index)}`, 'firm-lanfeng', `添的投资人${String(index)}`))]
    const data = apiOf({ ...evRows, investment_firms: moreFirms, investor_contacts: morePeople })
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    await click(renderer, '加融资记录')
    const filters = () => inForm(renderer, FORM, 'input').filter((node) => node.props.type === 'search')
    const chips = () => inForm(renderer, FORM, 'button').filter((node) => typeof node.props['aria-pressed'] === 'boolean').map(textOf)
    expect(filters().map((node) => node.props['aria-label'])).toEqual(['打字筛选', '打字筛选'])
    // 十五家机构、十五位投资人、四项 FA
    expect(chips()).toHaveLength(34)
    await click(renderer, '澜峰资本')
    await act(async () => { filters()[0]!.props.onChange({ currentTarget: { value: '添的机构1' } }) })
    // “添的机构1”对上 1、10、11；选中的澜峰资本排在最前
    expect(chips().slice(0, 4)).toEqual(['澜峰资本', '添的机构1', '添的机构10', '添的机构11'])
    expect(chips()).toHaveLength(4 + 15 + 4)
    // 筛选框里的回车：拦下，不往表单上传
    const stop = vi.fn()
    await act(async () => { filters()[0]!.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn(), stopPropagation: stop }) })
    expect(stop).toHaveBeenCalled()
    expect(byClass(renderer, FORM)).toHaveLength(1)
    await click(renderer, '添的机构10')
    await act(async () => { filters()[0]!.props.onChange({ currentTarget: { value: '' } }) })
    expect(chips()).toHaveLength(34)
    const pressed = () => inForm(renderer, FORM, 'button').filter((node) => node.props['aria-pressed'] === true).map(textOf)
    expect(pressed().sort()).toEqual(['添的机构10', '澜峰资本'].sort())
    // 库里只有几家时没有筛选框
    const small = await mount(m, apiOf(evRows), <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(small, 'e:ev-muye'), '木野食研这一行')
    await click(small, '加融资记录')
    expect(inForm(small, FORM, 'input').filter((node) => node.props.type === 'search')).toHaveLength(0)
  })

  it('同一家公司录了两条：名字后面写几条，融资合在一起；删的时候两条都删', async () => {
    const m = await load()
    const data = apiOf({
      ...evRows,
      investment_events: [...companies, company('ev-older', '砚山数据', { description: '早先录的一次', created_at: at(40) })],
      investment_event_rounds: [...rounds, round('r-older', 'ev-older', { funding_date: '2026-08', funding_round: 'A轮' })],
    })
    const renderer = await mount(m, data, <m.EventsPage onOpenInstitution={vi.fn()} />)
    expect(rowTexts(renderer)[0]).toBe('砚山数据(2条)砚山数据科技（杭州）有限公司企业服务SaaS4 条记录')
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    expect(byClass(renderer, 'fa-g-ev-round')).toHaveLength(4)
    expect(roundTexts(renderer)[0]).toContain('2026-09')
    expect(roundTexts(renderer)[1]).toContain('2026-08A轮')
    // 简介是排头那条的
    expect(textOf(renderer.root)).toContain('面向零售连锁的门店经营分析平台。')
    expect(textOf(renderer.root)).not.toContain('早先录的一次')
    await click(renderer, '删除')
    expect(textOf(renderer.root)).toContain('会一起删掉 4 条融资记录，删除以后不能恢复')
    await clickNode(confirmLinks(renderer)[1], '确认框里的“删除”')
    expect(rowTexts(renderer)).toEqual(['木野食研消费0 条记录'])
    expect(data.remove).toHaveBeenCalledWith('investment_events', 'ev-yanshan')
    expect(data.remove).toHaveBeenCalledWith('investment_events', 'ev-older')
  })

  it('竞争 FA 很多时，FA 那一行也有筛选框', async () => {
    const m = await load()
    const manyFa = Array.from({ length: 13 }, (_, index) => ({ id: `fa-${String(index)}`, category: 'competing_fa', label: `FA${String(index)}号`, sort_order: index, created_at: at(400) }))
    const renderer = await mount(m, apiOf({ ...evRows, custom_options: [...options, ...manyFa] }), <m.EventsPage onOpenInstitution={vi.fn()} />)
    await clickNode(rowOf(renderer, 'e:ev-yanshan'), '砚山数据这一行')
    await click(renderer, '加融资记录')
    const filters = () => inForm(renderer, FORM, 'input').filter((node) => node.props.type === 'search')
    // 机构、投资人只有几家，没有筛选框；FA 有 16 项，有
    expect(filters()).toHaveLength(1)
    const faChips = () => inForm(renderer, FORM, 'button').filter((node) => node.props['aria-pressed'] !== undefined && /FA|本机构/.test(textOf(node)))
    expect(faChips()).toHaveLength(16)
    await click(renderer, '本机构')
    await act(async () => { filters()[0]!.props.onChange({ currentTarget: { value: 'FA1' } }) })
    // “FA1”对上 1 号和 10 到 12 号；选中的本机构排在最前
    expect(faChips().map(textOf)).toEqual(['本机构', 'FA1号', 'FA10号', 'FA11号', 'FA12号'])
    const stop = vi.fn()
    await act(async () => { filters()[0]!.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn(), stopPropagation: stop }) })
    expect(stop).toHaveBeenCalled()
    expect(byClass(renderer, FORM)).toHaveLength(1)
  })
})
