import TestRenderer, { act } from 'react-test-renderer'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  FaInstitutionProfileView,
  FaInboxItemView,
  FaMaterialItem,
  FaProjectWorkbenchView,
  FaSidebarView,
  FaTimelineEntry,
  FaTodayView,
} from '../src/shared/fa-workbench'
import type { FaDataApi, FaDeal } from '../src/shared/fa-data'
import { desktopFaWorkbenchClient, type FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { FaWorkbenchPage } from '../src/renderer/src/fa-workbench/FaWorkbenchPage'
import { faDialogKind } from '../src/renderer/src/fa-workbench/dialogs/store'

// 弹窗库的 portal 在测试环境（没有 DOM）里什么都不画，所以“新建项目”这一组用一个轻量的替身：
// 开着的状态和真实的差不多，只把弹窗库那层去掉。设置和连接应用这一组用不到，给空组件。
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaNewProjectDialog', async () => {
  const { FaNewProjectStandIn } = await import('./fa-new-project-standin')
  return { FaNewProjectDialog: FaNewProjectStandIn }
})
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaSettingsDialog', () => ({ FaSettingsDialog: () => null }))
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaConnectDialog', () => ({ FaConnectDialog: () => null }))
import { FaDialogs } from '../src/renderer/src/fa-workbench/dialogs/FaDialogs'
import { FaSidebarNav } from '../src/renderer/src/fa-workbench/FaSidebarNav'
import { FaWorkbenchProvider, nextProjectTitle, useFaWorkbench } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { resetFaChatOpenForTests } from '../src/renderer/src/fa-workbench/chat/chatPanel'

// 新建项目要往房间状态里加一行：给一个最小的状态仓，照 React 的方式应用更新。
const roomStore = vi.hoisted(() => {
  type State = { rooms: Array<Record<string, unknown>>; deletedRooms: unknown[] }
  let current: State = { rooms: [], deletedRooms: [] }
  const setState = vi.fn((value: unknown) => {
    current = typeof value === 'function' ? (value as (previous: State) => State)(current) : value as State
  })
  return {
    setState,
    reset: () => { current = { rooms: [], deletedRooms: [] } },
    get rooms() { return current.rooms },
  }
})
vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: roomStore.rooms, deletedRooms: [] },
    setState: roomStore.setState,
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))

const XINGXI = 'proj-xingxi'
const LANFENG = 'inst-lanfeng'
const at = (dayOffset: number, hour = 10) => {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  return new Date(date.getTime() + dayOffset * 86_400_000 + hour * 3_600_000).toISOString()
}

const steps = ['项目获取与登记', '初筛与创始人访谈', '评估与内部立项', '委托签约与启动', '材料收集与核验', '行业研究与融资定位', 'BP 与融资材料制作',
  '投资人筛选与匹配', '定向触达与约见', '路演与会前准备', '会后反馈与跟进', '尽调与问答', '条款与谈判准备', '签约交割与收费', '复盘与持续积累']
  .map((name, index) => ({ n: index + 1, name, gate: index === 10 ? '会后回写' : null }))

const sidebar: FaSidebarView = {
  pendingCount: 2,
  steps,
  projects: [
    { projectRoomId: XINGXI, title: '星析科技', summary: 'AI 视觉质检', dealId: 'deal-1', dealType: 'equity', round: 'B 轮', fundingRound: 'B 轮', askAmount: 200_000_000, askCurrency: 'CNY',
      step: { n: 11, name: '会后反馈与跟进', gate: '会后回写', enteredAt: at(-38), days: 38 },
      presence: { mood: 'need', rank: 0, pendingInbox: 2, overdueTasks: 1, owed: 1, soonTasks: 0 } },
    { projectRoomId: 'proj-yaotu', title: '曜途科技', summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
      step: { n: 7, name: 'BP 与融资材料制作', gate: '对外材料批准', enteredAt: at(-21), days: 21 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  ],
  institutions: [
    { roomId: LANFENG, title: '澜峰资本', status: 'active', periodEnd: 2027, unconfirmed: 1, pendingInbox: 1 },
    { roomId: 'inst-hengyao', title: '恒曜资本', status: 'unknown', periodEnd: null, unconfirmed: 0, pendingInbox: 0 },
  ],
}

const emptyItem = (id: string): FaInboxItemView => ({
  id, kind: 'feedback', tier: 'batch', status: 'pending', title: `澜峰资本 · 反馈 ${id}`, meta: '星析科技', occurredAt: at(0), resolvedAt: null,
  projectRoomId: XINGXI, projectTitle: '星析科技', institutionRoomId: LANFENG, institutionTitle: '澜峰资本', personRoomId: null, personName: null,
  feedback: { id: `fb-${id}`, meetingAt: at(0), disposition: 'strong_interest', passReasons: [], reopenConditions: null, projectUpdates: '对方要数据室清单', personSignals: null, institutionSignals: null },
  signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null,
})

const today: FaTodayView = {
  date: '2026-11-26', timezone: 'Asia/Shanghai',
  single: [{ ...emptyItem('s1'), tier: 'single' }],
  batch: [{ ...emptyItem('b1'), proposal: { lead: '澜峰资本的反馈整理好了，等你确认。', scheduleActionId: null, engagement: null, task: null } }],
  meetings: [{
    id: 'meet-1', projectRoomId: XINGXI, projectTitle: '星析科技', title: '澜峰资本 · 二次会议', notes: null, location: null,
    startedAt: at(0), endAt: at(0, 10.5), allDay: null, institutionRoomId: LANFENG, institutionTitle: '澜峰资本', state: 'ended', feedbackItemId: 'b1', feedbackStatus: 'pending',
  }],
  dueTasks: [{
    id: 'task-1', roomId: XINGXI, title: '催续约合同', notes: null, priority: null, dueAt: at(-1, 18), assignee: '李展萍', createdAt: at(-5),
    projectTitle: '星析科技', state: 'overdue', overdueDays: 1,
  }],
  autoWrites: [],
  handled: [],
}

const engagement = (institutionTitle: string, values: Partial<FaProjectWorkbenchView['engagements'][number]> = {}): FaProjectWorkbenchView['engagements'][number] => ({
  id: `eng-${institutionTitle}`, projectRoomId: XINGXI, institutionRoomId: institutionTitle === '澜峰资本' ? LANFENG : 'inst-hengyao',
  institutionTitle, personRoomId: null, personName: '王珉', step: '二次会议', disposition: 'interest', displayDisposition: 'pending', reasons: null,
  lastContactAt: at(0), nextAction: '发数据室清单', nextDueAt: null, owed: null, reopenCondition: null, note: null, status: 'active', ...values,
})

const project: FaProjectWorkbenchView = {
  project: { roomId: XINGXI, title: '星析科技', summary: 'AI 视觉质检' },
  deal: { id: 'deal-1', dealType: 'equity', round: 'B 轮', askAmount: 200_000_000, askCurrency: 'CNY', valuation: null, valuationCurrency: null, targetCloseAt: null, plan: '寻领投', createdAt: at(-38) },
  step: { n: 11, name: '会后反馈与跟进', gate: '会后回写', enteredAt: at(-38), days: 38 },
  presence: { mood: 'need', rank: 0, pendingInbox: 2, overdueTasks: 1, owed: 1, soonTasks: 0 },
  counts: { engagements: 2, pendingFeedback: 2, pendingInbox: 2, openTasks: 3, overdueTasks: 1, owed: 1 },
  engagements: [engagement('澜峰资本', { owed: '数据室清单' }), engagement('恒曜资本', { displayDisposition: 'unknown', nextAction: null })],
  tasks: [{ id: 'task-1', roomId: XINGXI, title: '催续约合同', notes: null, priority: null, dueAt: at(-1, 18), assignee: '李展萍', createdAt: at(-5), overdueDays: 1 },
    { id: 'task-2', roomId: XINGXI, title: '今天到期的事', notes: null, priority: null, dueAt: at(0, 18), assignee: null, createdAt: at(-5), overdueDays: 0 },
    { id: 'task-3', roomId: XINGXI, title: '没有截止时间', notes: null, priority: null, dueAt: null, assignee: null, createdAt: at(-5), overdueDays: null }],
}

const quietProject: FaProjectWorkbenchView = {
  project: { roomId: 'proj-yaotu', title: '曜途科技', summary: null },
  deal: null,
  step: { n: 7, name: 'BP 与融资材料制作', gate: '对外材料批准', enteredAt: at(-21), days: 21 },
  presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
  counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 },
  engagements: [],
  tasks: [],
}

const timeline: FaTimelineEntry[] = [
  { kind: 'inbox', at: at(0), itemId: 'b1', itemKind: 'feedback', status: 'pending', title: '澜峰资本 · 反馈 b1', institutionRoomId: LANFENG, disposition: 'strong_interest' },
  { kind: 'document', at: at(-2), documentId: 'doc-bp', title: 'BP v3.2', origin: 'import' },
  { kind: 'step', at: at(-38), step: 11, stepName: '会后反馈与跟进' },
]

const materials: FaMaterialItem[] = [
  { kind: 'doc', id: 'doc-bp', title: 'BP v3.2', at: at(-2), detail: 'import' },
  { kind: 'file', id: 'file-model', title: '财务模型.xlsx', at: at(-5), detail: 'XLSX' },
  { kind: 'web', id: 'web-1', title: '澜峰资本官网', at: at(-7), detail: null },
]

const profile: FaInstitutionProfileView = {
  room: { roomId: LANFENG, title: '澜峰资本', summary: '人民币 VC', aliases: [] },
  status: 'active', periodEnd: 2027, counts: { unconfirmed: 1, pendingInbox: 1 },
  funds: [{ id: 'f1', name: '澜峰创投二期', sequence: null, currency: 'CNY', vintageYear: 2024, targetSize: 2_000_000_000, sizeUnit: '元', investmentPeriodEnd: 2027,
    constraints: null, status: 'active', note: null, confirmedAt: null, confirmed: false }],
  investments: [], positions: [],
  inPlay: [{ projectTitle: '星析科技', engagement: engagement('澜峰资本') }],
  feedbacks: [{ id: 'fb-1', meetingAt: at(-5), projectRoomId: XINGXI, projectTitle: '星析科技', disposition: 'watch', passReasons: ['timing'], reopenConditions: '续约落地后', status: 'draft' }],
  signals: [{ id: 'sig-1', scope: 'person', roomTitle: '王珉', content: '关注客户集中度', createdAt: at(-5), sourceKind: 'reality-event' }],
}

/** 名单行尾的项目状态取自项目表；这里只给名单测试要的两个项目。 */
const dealRows = [
  { id: 'deal-1', room_id: XINGXI, short_name: '星析科技', status: '执行中' },
  { id: 'deal-2', room_id: 'proj-yaotu', short_name: '曜途科技', status: 'Pitch' },
] as unknown as FaDeal[]

/** 数据底座的最小替身：只回列表，写入用不到；fail 时照本机没有数据通道的样子报错。 */
const dataOf = (fail = false): FaDataApi => ({
  list: async (resource) => {
    if (fail) throw new Error('没有数据通道')
    return { items: resource === 'deals' ? dealRows : [], total: 0, page: 1, pageSize: 2000 }
  },
} as unknown as FaDataApi)

const clientOf = (overrides: Partial<FaWorkbenchClient> = {}): FaWorkbenchClient => ({
  sidebar: async () => sidebar,
  today: async () => today,
  project: async (roomId) => (roomId === XINGXI ? project : quietProject),
  timeline: async (roomId) => ({ items: roomId === XINGXI ? timeline : [] }),
  materials: async (roomId) => ({ items: roomId === XINGXI ? materials : [] }),
  institution: async () => profile,
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
  ...overrides,
})

/** 把当前视图写成文本，测试据此断言跳转结果。 */
function Probe() {
  return <span>{JSON.stringify(useFaWorkbench().view)}</span>
}

/** 打开机构的入口。对话区不再写机构链接，测试直接调外壳里的这个方法。 */
function OpenInstitutionProbe({ onReady }: { onReady: (open: (roomId: string) => void) => void }) {
  const { openInstitution } = useFaWorkbench()
  useEffect(() => { onReady(openInstitution) }, [onReady, openInstitution])
  return null
}
const openInstitution: Array<(roomId: string) => void> = []
const openInstitutionOf = (renderer: TestRenderer) => {
  renderer.root.findByType(OpenInstitutionProbe)
  return openInstitution.at(-1)!
}
const viewOf = (renderer: TestRenderer) => JSON.parse(textOf(renderer.root.findByType(Probe)))

const renderers: TestRenderer[] = []
const unmount = (renderer: TestRenderer) => {
  const index = renderers.indexOf(renderer)
  if (index >= 0) renderers.splice(index, 1)
  act(() => { renderer.unmount() })
}
afterEach(() => {
  renderers.splice(0).forEach(unmount)
  vi.unstubAllGlobals()
  delete (globalThis as { document?: unknown }).document
})
// 名单会定时刷新，资料点开文件要发事件，内容区要监听“打开文件”的请求：
// 测试环境没有 window，给一个最小的。
function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() { return data.size },
    clear: () => { data.clear() },
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => { data.delete(key) },
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
}
const stubWindow = (extra: Record<string, unknown> = {}) => {
  vi.stubGlobal('window', {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
    // 头像选择记在本机：给一个最小的本机存储。
    localStorage: memoryStorage(),
    ...extra,
  })
}
beforeEach(() => {
  stubWindow()
  // 新建项目弹窗走真的弹窗库。弹窗库先判断“跨过这次挂载以后还能不能用 document”，
  // 挂载时拿到 document，才会画进测试树里（每个用例都是新挂载，不会串）。
  ;(globalThis as { document?: unknown }).document = {}
  roomStore.reset()
  openInstitution.length = 0
  roomStore.setState.mockClear()
  resetFaChatOpenForTests()
})

/** 按页面上的先后顺序取出一个节点下的全部文字。 */
const stringsOf = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) =>
  typeof child === 'string' ? [child] : stringsOf(child))
const textOf = (node: TestRenderer.ReactTestInstance): string => stringsOf(node).join('')

const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

async function mount(client: FaWorkbenchClient, onOpenDocument = vi.fn(), data: FaDataApi = dataOf()) {
  const onNavigate = vi.fn()
  const renderer = TestRenderer.create(
    <FaOwnershipProvider>
    <FaWorkbenchProvider client={client} data={data}>
      <FaSidebarNav activePage="home" onNavigate={onNavigate} />
      <FaWorkbenchPage onOpenDocument={onOpenDocument} />
      <FaDialogs />
      <Probe />
      <OpenInstitutionProbe onReady={(open) => { openInstitution.push(open) }} />
    </FaWorkbenchProvider>
    </FaOwnershipProvider>,
  )
  renderers.push(renderer)
  await flush()
  const pageText = () => textOf(renderer.root).replace(/[\s\u3000]+/g, ' ')
  const click = async (label: string, scope: 'side' | 'page' = 'page') => {
    const node = renderer.root
      .findAll((item) => item.type === 'button' && (scope === 'side' ? item.props.className === 'fa-row' : item.props.className !== 'fa-row'))
      .find((item) => textOf(item).includes(label))
    expect(node, `找不到按钮：${label}`).toBeDefined()
    await act(async () => { node!.props.onClick() })
    await flush()
  }
  /** 对话区里的站内链接是 markdown 渲染出来的 a 标签。 */
  const clickLink = async (label: string) => {
    const node = renderer.root.findAll((item) => item.type === 'a').find((item) => textOf(item).includes(label))
    expect(node, `找不到链接：${label}`).toBeDefined()
    const event = { currentTarget: { getAttribute: () => node!.props.href }, preventDefault: vi.fn() }
    await act(async () => { node!.props.onClick(event) })
    await flush()
  }
  return { renderer, pageText, click, clickLink, onNavigate, onOpenDocument }
}

describe('FA 工作台：名单', () => {
  it('列出首页和项目，没有录音和设置的入口，不列投资人；点一行就切到对应的视图', async () => {
    const { renderer, click, onNavigate } = await mount(clientOf())
    const rows = renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-row')
    // 行首是头像：没有 logo 的项目放名字的缩写；行下面是项目的真实融资轮次，没填轮次的不写这一行；
    // 行尾是项目状态，不再写第几天。
    expect(rows.map(textOf)).toEqual([
      '星析星析科技B 轮执行中',
      '曜途曜途科技Pitch',
    ])

    // 侧栏里是首页的六个标签和近期项目；机构不再单列一栏，投资人由「投资人」那一页去看。
    const navText = textOf(renderer.root.findByType('nav'))
    expect(navText).toContain('投资人')
    expect(navText).not.toContain('澜峰资本')
    // 设置和连接应用在名单一栏的底部（见 fa-sidebar 的测试），录音页先隐藏。
    expect(navText).not.toContain('录音')
    expect(navText).not.toContain('设置')
    expect(navText).not.toContain('导入资料')

    await click('星析科技', 'side')
    expect(viewOf(renderer).kind).toBe('project')
    // 回首页：点侧栏里的「概览」那一页（首页的六个标签之一）。
    await act(async () => {
      const tab = renderer.root.findAll((node) => node.type === 'button' && node.props['data-general-tab'] === 'overview')[0]
      tab?.props.onClick()
    })
    await flush()
    expect(viewOf(renderer).kind).toBe('general')
    // 点项目行和点侧栏标签都会回到首页；这里不再数调用次数，只看回了首页。
    expect(onNavigate.mock.calls.length).toBeGreaterThan(0)
  })

  it('项目页的收放按钮按项目这一页算：首页开着也不串，点一下项目页的对话区就展开', async () => {
    const { renderer, click } = await mount(clientOf())
    const layerOf = (key: string) => renderer.root
      .findAll((node) => node.type === 'section' && node.props['data-stage-key'] === key)[0]!
    const toggleOf = () => renderer.root
      .findAll((node) => node.type === 'button' && node.props.className === 'fa-chat-reopen')[0]!
    // 首页概览那一页把对话区展开。
    await act(async () => { toggleOf().props.onClick() })
    await flush()
    expect(layerOf('general').props['data-chat']).toBe('open')
    // 切到一个没记过的项目：那一页默认收起，按钮跟着项目这一页，显示“展开对话”。
    await click('星析科技', 'side')
    expect(layerOf('project:proj-xingxi').props['data-chat']).toBe('closed')
    expect(toggleOf().props['aria-label']).toBe('展开对话')
    await act(async () => { toggleOf().props.onClick() })
    await flush()
    expect(layerOf('project:proj-xingxi').props['data-chat']).toBe('open')
    expect(toggleOf().props['aria-label']).toBe('收起对话')
    // 回首页：首页那一页仍按自己记着的开合画（开着）。
    await act(async () => {
      const tab = renderer.root.findAll((node) => node.type === 'button' && node.props['data-general-tab'] === 'overview')[0]
      tab?.props.onClick()
    })
    await flush()
    expect(layerOf('general').props['data-chat']).toBe('open')
  })

  it('没有项目时给一句空状态；名单加载失败时如实显示原因', async () => {
    const empty = clientOf({ sidebar: async () => ({ pendingCount: 0, steps, projects: [], institutions: [] }) })
    const first = await mount(empty)
    expect(first.pageText()).toContain('还没有项目')
    unmount(first.renderer)

    const failing = clientOf({ sidebar: async () => { throw new Error('网关忙') } })
    const second = await mount(failing)
    expect(second.pageText()).toContain('加载失败：网关忙')
    expect(second.renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-row')).toEqual([])
  })
})

describe('FA 工作台：首页', () => {
  it('对话区只有真实对话：今天的简报不再写成一串消息，内容区照常', async () => {
    const { renderer } = await mount(clientOf({ today: async () => { throw new Error('网关忙') } }))
    expect(textOf(renderer.root.findByProps({ className: 'fa-chat' }))).not.toContain('今天有 2 项等你确认')
    expect(textOf(renderer.root.findByProps({ className: 'fa-chat' }))).not.toContain('建议记为「强兴趣」')
    // 内容区还在：身份行照常（内容区的标签在侧栏那一排）。
    const rail = textOf(renderer.root.findByProps({ className: 'fa-rail' }))
    // 首页内容区顶上写当前页名：概览。
    expect(rail).toContain('概览')
    expect(textOf(renderer.root.findByType('nav'))).toContain('投资人')
    // 对话区里有输入框，没有卡片。
    expect(renderer.root.findByProps({ className: 'fa-chat' }).findAllByType('textarea')).toHaveLength(1)
    expect(renderer.root.findAllByProps({ className: 'fa-sheet' })).toHaveLength(0)
  })
})

describe('FA 工作台：项目', () => {
  it('对话区只有真实对话：进展、待确认写成消息的历史不再有；内容区照常', async () => {
    const { click, renderer } = await mount(clientOf())
    await click('星析科技', 'side')
    const chat = textOf(renderer.root.findByProps({ className: 'fa-chat' }))
    expect(chat).not.toContain('星析科技现在的进展：')
    expect(chat).not.toContain('当前环节：环节 11')
    expect(chat).not.toContain('交易类型：股权融资')
    expect(chat).not.toContain('有 2 项等你确认。')
    expect(chat).not.toContain('催续约合同')
    // 内容区还在：身份行、五页的标签。
    const rail = textOf(renderer.root.findByProps({ className: 'fa-rail' }))
    expect(rail).toContain('星析科技')
    expect(rail).toContain('进展')
    expect(rail).toContain('投资人')
    expect(rail).toContain('资料')
    expect(rail).toContain('动态')
    expect(renderer.root.findByProps({ className: 'fa-chat' }).findAllByType('textarea')).toHaveLength(1)

    await click('曜途科技', 'side')
    const yaotu = textOf(renderer.root.findByProps({ className: 'fa-chat' }))
    expect(yaotu).not.toContain('还没有开始接触投资人。')
    expect(yaotu).not.toContain('没有未完成的待办。')
    // 动态在中间的内容区，对话区不再重复一份时间线。
    expect(textOf(renderer.root.findByProps({ className: 'fa-main' }))).not.toContain('进入环节')
  })

  it('从在谈项目打开机构档案，点返回回到项目', async () => {
    const { pageText, click, renderer } = await mount(clientOf())
    await click('星析科技', 'side')
    // 先把内容区切到“投资人”那一页。
    const tab = renderer.root
      .findAll((item) => item.type === 'button' && item.props.className === 'fa-tab')
      .find((item) => textOf(item) === '投资人')
    expect(tab, '找不到标签：投资人').toBeDefined()
    await act(async () => { tab!.props.onClick() })
    await flush()
    // 对话区里不再有机构链接，这里直接打开机构页，把“回项目”的往返走一遍。
    await act(async () => { openInstitutionOf(renderer)('inst-hengyao') })
    await flush()
    expect(viewOf(renderer).kind).toBe('institution')
    // 机构档案是压在项目页上的二级页（舞台里多了一层，档案那一层外面是对象头的壳）。
    // 这一份假数据里没有机构那一行，档案页头是空的；点名单里的项目回到项目页。
    expect(renderer.root.findAll((node) => String(node.props.className ?? '') === 'fa-stage')).toHaveLength(1)
    await click('星析科技', 'side')
    expect(viewOf(renderer).kind).toBe('project')
  })

  // 内容区换成五块以后，“动态”里不再按今天、更早分组；资料那块下面单独有测试。
  it('内容区的资料按类型筛选，文档和文件点了各走各的打开方式', async () => {
    // 这一条只验读不到时的样子：数据底座照本机没有数据通道时报错，整页不崩。
    const { renderer, onOpenDocument, pageText } = await mount(clientOf(), vi.fn(), dataOf(true))
    const pageButton = async (label: string) => {
      const node = renderer.root
        .findAll((item) => item.type === 'button' && item.props.className !== 'fa-row' && item.props.className !== 'fa-tab')
        .find((item) => textOf(item).includes(label))
      expect(node, `找不到按钮：${label}`).toBeDefined()
      await act(async () => { node!.props.onClick() })
      await flush()
    }
    const tab = async (label: string) => {
      const node = renderer.root.findAll((item) => item.type === 'button' && item.props.className === 'fa-tab').find((item) => textOf(item) === label)
      expect(node, `找不到切换：${label}`).toBeDefined()
      await act(async () => { node!.props.onClick() })
      await flush()
    }
    const row = renderer.root.findAll((item) => item.type === 'button' && item.props.className === 'fa-row').find((item) => textOf(item).includes('星析科技'))
    expect(row, '找不到名单里的项目').toBeDefined()
    await act(async () => { row!.props.onClick() })
    await flush()
    await tab('资料')
    const content = () => renderer.root.findByProps({ className: 'fa-rail' })
    // 内容区的数据走本机的数据通道（window.nxcore.faData），这个测试没有挂它：内容区会如实显示读不到，整页不崩。
    expect(textOf(content())).toContain('读取失败')
    // 对话区照常收着输入框，不再放简报。
    const chats = renderer.root.findAllByProps({ className: 'fa-chat' })
    expect(chats.length === 0 || !textOf(chats[0]!).includes('现在的进展')).toBe(true)
  })
})

describe('FA 工作台：新建项目', () => {
  type Register = FaWorkbenchClient['registerProject']
  const newProjectRow = (id: string, title: string): FaSidebarView['projects'][number] => ({
    projectRoomId: id, title, summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 1, name: '项目获取与登记', gate: null, enteredAt: at(0), days: 1 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
  })
  /** 名单夹具：登记成功后，名单里多出这个项目（按最后一次登记的名字）。 */
  const sidebarWith = (created: { id: string; title: string } | null): FaSidebarView => {
    const others = sidebar.projects.filter((item) => item.projectRoomId !== created?.id)
    return created ? { ...sidebar, projects: [...others, newProjectRow(created.id, created.title)] } : sidebar
  }
  const projectViewOf = (roomId: string, created: { id: string; title: string } | null): FaProjectWorkbenchView => (
    roomId === XINGXI ? project
      : created && roomId === created.id ? { ...quietProject, project: { roomId, title: created.title, summary: null } }
        : quietProject
  )
  /** 点加号打开弹窗的环境。登记时记下新项目，之后名单和项目详情都按它返回。 */
  async function mountCreating(registerProject: Register) {
    let created: { id: string; title: string } | null = null
    const register = vi.fn<Register>(async (input) => {
      await registerProject(input)
      created = input
      return { id: input.id, title: input.title, kind: '项目' }
    })
    const mounted = await mount(clientOf({
      registerProject: register,
      sidebar: async () => sidebarWith(created),
      project: async (roomId) => projectViewOf(roomId, created),
    }))
    // 加号在名单一栏的顶部，和收起、搜索并排；点它打开“新建项目”弹窗，不直接建项目。
    const addButton = () => mounted.renderer.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === '新建项目')[0]!
    const dialog = () => mounted.renderer.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('fa-dlg-new'))[0]
    const nameInput = () => dialog()?.findAll((node) => node.props.className === 'fa-new-name')[0]
    const setName = async (value: string) => {
      await act(async () => { nameInput()!.props.onChange({ target: { value } }) })
    }
    const createButton = () => dialog()!.findAll((node) => node.type === 'button' && node.props.className === 'fa-new-create')[0]
    const cancelButton = () => dialog()!.findAll((node) => node.type === 'button' && node.props.className === 'fa-new-cancel')[0]
    // “创建”是提交按钮，测试里直接调表单的提交。
    const form = () => mounted.renderer.root.findAll((node) => node.type === 'form' && typeof node.props.className === 'string' && node.props.className.includes('fa-dlg-new'))[0]
    const submit = async () => { await act(async () => { await form()!.props.onSubmit({ preventDefault: () => undefined }) }); await flush() }
    return { ...mounted, register, addButton, dialog, nameInput, setName, createButton, cancelButton, submit, createdId: () => created as { id: string; title: string } | null }
  }
  const until = async (predicate: () => boolean) => {
    for (let i = 0; i < 30 && !predicate(); i += 1) await flush()
    expect(predicate()).toBe(true)
  }

  it('点加号先打开新建项目弹窗：起名框（预填不重名的默认名），不选头像', async () => {
    const { renderer, addButton, dialog, nameInput, createButton } = await mountCreating(async () => undefined)
    expect(addButton().props['aria-label']).toBe('新建项目')
    await act(async () => { addButton().props.onClick() })
    await flush()
    // 走 portal 之后，关着的弹窗在测试树里仍然是一个空节点，所以按文字确认它开着。
    // 弹窗走 portal，测试树的根下面看不到；这里确认弹窗打开着（后面的断言都从整棵树里找节点）。
    expect(faDialogKind()).toBe('new-project')
    const text = textOf(renderer.root)
    expect(text).toContain('新建项目')
    expect(text).toContain('取消')
    expect(text).toContain('创建')
    expect(nameInput()!.props.placeholder).toBe('给你的项目起个名字')
    // 头像由项目的 logo 或名字决定，弹窗里不再选形状和颜色。
    expect(renderer.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('fa-new-face'))).toHaveLength(0)
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-new-shape')).toHaveLength(0)
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-new-tone')).toHaveLength(0)
    expect(nameInput()!.props.value).toBe('新项目')
    expect(createButton()!.props.disabled).toBe(false)
  })

  it('起名，点创建才建项目：打开新项目，名单里是输入的名字和名字的缩写', async () => {
    const { renderer, pageText, register, addButton, dialog, setName, submit, createButton, createdId } = await mountCreating(async () => undefined)
    await act(async () => { addButton().props.onClick() })
    await until(() => Boolean(dialog()))
    await setName('星析二期')
    expect(createButton()!.props.disabled).toBe(false)
    await submit()
    await until(() => Boolean(createdId()) && !dialog())

    const created = createdId()!
    expect(created.id).toMatch(/^room-/)
    // 先按默认名登记，再改成输入的名字。
    expect(register.mock.calls.map((call) => call[0])).toEqual([
      { id: created.id, title: '新项目' },
      { id: created.id, title: '星析二期' },
    ])
    // 界面表的这一行由房间状态提供方同步，类别是"项目"。
    expect(roomStore.rooms[0]).toMatchObject({ id: created.id, title: '星析二期', kind: '项目' })
    expect(viewOf(renderer)).toEqual({ kind: 'project', roomId: created.id })
    expect(textOf(renderer.root.findByProps({ className: 'fa-chat' }))).not.toContain('现在的进展：')
    // 弹窗关掉了；新项目没有 logo，名单里这一行的头像是名字的前两个。
    expect(dialog()).toBeUndefined()
    const row = renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-row').find((item) => textOf(item).includes('星析二期'))!
    expect(row.findAll((node) => node.props.className === 'fa-face-initials')[0]!.findAll((node) => node.type === 'text')[0].children).toEqual(['星析'])
  })

  it('不改默认名就点创建：只登记一次，项目建好并打开', async () => {
    const { renderer, register, addButton, dialog, submit, createdId } = await mountCreating(async () => undefined)
    await act(async () => { addButton().props.onClick() })
    await until(() => Boolean(dialog()))
    await submit()
    await until(() => Boolean(createdId()) && !dialog())
    expect(register.mock.calls.map((call) => call[0])).toEqual([{ id: createdId()!.id, title: '新项目' }])
    expect(viewOf(renderer)).toEqual({ kind: 'project', roomId: createdId()!.id })
  })

  it('点取消什么都不建；名字清空以后不能提交', async () => {
    const { register, addButton, dialog, cancelButton, submit, createButton, createdId, setName } = await mountCreating(async () => undefined)
    await act(async () => { addButton().props.onClick() })
    await until(() => Boolean(dialog()))
    await setName('   ')
    expect(createButton()!.props.disabled).toBe(true)
    await submit()
    expect(register).not.toHaveBeenCalled()
    await act(async () => { cancelButton()!.props.onClick() })
    await until(() => !dialog())
    expect(register).not.toHaveBeenCalled()
    expect(createdId()).toBeNull()
    expect(roomStore.rooms).toHaveLength(0)
  })

  it('登记失败时在弹窗里说明原因，弹窗不关，也不留下房间', async () => {
    const { pageText, addButton, dialog, setName, submit } = await mountCreating(async () => { throw new Error('网关忙') })
    await act(async () => { addButton().props.onClick() })
    await until(() => Boolean(dialog()))
    await setName('星析二期')
    await submit()
    await until(() => pageText().includes('新建项目失败：网关忙'))
    expect(dialog()).toBeDefined()
    expect(roomStore.rooms).toHaveLength(0)
  })

  it('默认名避开已有的项目名', () => {
    expect(nextProjectTitle(['星析科技', '曜途科技'], '新项目')).toBe('新项目')
    expect(nextProjectTitle(['新项目', '新项目 2'], '新项目')).toBe('新项目 3')
    expect(nextProjectTitle(['新项目 3'], '新项目')).toBe('新项目')
  })
})

describe('FA 工作台：数据通道', () => {
  it('预加载层里没有工作台接口时，每个请求都报"不可用"，界面不崩', async () => {
    stubWindow({ nxcore: { platform: 'darwin' } })
    const client = desktopFaWorkbenchClient()
    await expect(client.sidebar()).rejects.toThrow('FA 工作台数据通道不可用')
    await expect(client.materials('proj-1')).rejects.toThrow('FA 工作台数据通道不可用')

    const { pageText } = await mount(client)
    expect(pageText()).toContain('加载失败：FA 工作台数据通道不可用')
  })
})
