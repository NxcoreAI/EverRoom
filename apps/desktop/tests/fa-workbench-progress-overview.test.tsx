/**
 * 项目“进展”最上面的概览带：状态和正在做的工作、改状态的按钮、四个关键数字、负责人、创始人、赛道和计划。
 * 进展从上到下：概览带（含投资状态卡片）、等你确认、待办、项目甘特图、交割合计。
 * 2026-11-28 用户说进展页“视觉中心不对、核心数据展示有问题”。原来页面一开头是等你确认的清单和一张几乎空着的状态卡，
 * 轮次、负责人这些在页面最下面的一行小字里。现在最上面是一条概览带，照原型 demo 的 overviewBand。
 * 测试环境没有 DOM，用的是 react-test-renderer。文字取自 faWorkbench.json（中文），所以断言里写的是中文。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  FaDataApi,
  FaDeal,
  FaDealProgress,
  FaDealTodo,
  FaDealTracklog,
  FaProfile,
  FaResourceName,
  FaRow,
} from '../src/shared/fa-data'
import type { FaInboxItemView, FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

// 名单和新建项目要读房间状态：这里给一个最小的状态仓。
vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { FALLBACK_WORK_ITEMS, type FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'

const ROOM = 'proj-xingxi'
const rendererDir = fileURLToPath(new URL('../src/renderer/src/', import.meta.url))

/* ── 假数据 ── */

const profile = (id: string, userId: string, name: string): FaProfile => ({
  id, user_id: userId, chinese_name: name, english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400),
})
const profiles = [profile('prof-1', 'user-1', '李展萍'), profile('prof-2', 'user-2', '陈曦')]

const deal = (id: string, status: string, extra: Partial<FaDeal> = {}): FaDeal => ({
  id, room_id: ROOM, short_name: id, project_code: null, company_full_name: null, track: ['企业服务', '产业 AI'], funding_round: 'B轮', funding_amount: '2 亿',
  status, highlights: null, founder: '程叙', founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['user-1', 'user-2'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})

const today = new Date()
const pad = (value: number): string => String(value).padStart(2, '0')
const day = (offset: number): string => {
  const date = new Date(today)
  date.setDate(date.getDate() + offset)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const progress = (dealId: string, phase: string, state: 'done' | 'doing' | 'todo', extra: Partial<FaDealProgress> = {}): FaDealProgress => ({
  id: `${dealId}:${phase}`, deal_id: dealId, phase, started: state !== 'todo', started_at: state === 'todo' ? null : day(-40), ended: state === 'done', ended_at: state === 'done' ? day(-30) : null,
  not_applicable: false, created_by: null, created_at: at(50), updated_at: at(1), updated_by: null,
  planned_date: state === 'doing' ? day(5) : null, redo_at: null, redo_reason: null, not_applicable_reason: null, ...extra,
})
// 执行中的项目：前十项做完了，第十一项（兜底清单里是“路演培训”）今天启动，其余没开始
const RUN_ITEMS = FALLBACK_WORK_ITEMS
const runProgress = (dealId: string): FaDealProgress[] => RUN_ITEMS.map((phase, index) => progress(
  dealId, phase, index < 10 ? 'done' : index === 10 ? 'doing' : 'todo', index === 10 ? { started_at: day(0) } : {},
))
// 线索：第一项在做
const leadProgress = (dealId: string): FaDealProgress[] => RUN_ITEMS.slice(0, 3).map((phase, index) => progress(dealId, phase, index === 0 ? 'doing' : 'todo', { started_at: day(-2) }))

const tracklog = (id: string, dealId: string, extra: Record<string, unknown> = {}): FaDealTracklog => ({
  id, deal_id: dealId, firm_id: `firm-${id}`, contact_id: null, priority: null, follow_status: '持续跟进中', investor_feedback: null,
  feedback_updated_at: null, feedback_updated_by: null, teaser_sent: true, teaser_sent_at: at(-10), owed: null, contact_ids: [], investor_feedbacks: [],
  created_by: null, created_at: at(10), updated_at: at(1), updated_by: null, disposition: 'interest', reasons: [], next_action: null, next_due_at: null,
  reopen_condition: null, note: null, step: null, last_contact_at: null, ...extra,
} as unknown as FaDealTracklog)

const todo = (id: string, dealId: string, deadline: string, done = false): FaDealTodo => ({
  id, deal_id: dealId, title: id, description: '', deadline: new Date(`${deadline}T18:00:00`).toISOString(), assignees: ['user-1'], created_by: 'user-1', calendar_event_id: null,
  created_at: at(3), updated_at: at(1), completed: done, completed_at: done ? at(1) : null, updated_by: null,
})

const rowsOf = (deals: FaDeal[], progressOfDeals: FaDealProgress[], todos: FaDealTodo[], tracklogs: FaDealTracklog[], firms: Array<{ id: string; org_name: string }> = []): FaLibraryRows => ({
  profiles, deals, deal_progress: progressOfDeals, deal_tracklog: tracklogs, deal_todos: todos, deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: firms, investor_contacts: [], custom_options: [], track_categories: [],
} as unknown as FaLibraryRows)

function apiOf(rows: FaLibraryRows): FaDataApi & { update: ReturnType<typeof vi.fn> } {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  const update = vi.fn(async <K extends FaResourceName>(resource: K, id: string, fields: object) =>
    ({ ...of(resource).find((row) => row.id === id), ...fields }) as unknown as FaRow<K>)
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(), update, remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  }
}

const emptyItem = (id: string, tier: 'single' | 'batch'): FaInboxItemView => ({
  id, kind: 'feedback', tier, status: 'pending', title: `澜峰资本 · 反馈 ${id}`, meta: '星析科技', occurredAt: at(0), resolvedAt: null,
  projectRoomId: ROOM, projectTitle: '星析科技', institutionRoomId: 'inst-lanfeng', institutionTitle: '澜峰资本', personRoomId: null, personName: null,
  feedback: { id: `fb-${id}`, meetingAt: at(0), disposition: 'strong_interest', passReasons: [], reopenConditions: null, projectUpdates: '对方要数据室清单', personSignals: null, institutionSignals: null },
  signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null,
})

const sidebar: FaSidebarView = {
  pendingCount: 2, steps: [
    { n: 1, name: '正式启动', gate: null, enteredAt: at(-40), days: 41 },
    { n: 11, name: RUN_ITEMS[10] ?? '', gate: '路演材料定稿', enteredAt: at(0), days: 1 },
  ],
  projects: [], institutions: [],
} as unknown as FaSidebarView

const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }) as unknown as FaTodayView,
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] as FaTimelineEntry[] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  registerProject: async () => undefined,
}

/* ── 工具 ── */

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
type Node = TestRenderer.ReactTestInstance
const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))
const buttonOf = (renderer: TestRenderer, label: string): Node | undefined => renderer.root.findAll((node) => node.type === 'button').find((node) => textOf(node) === label)
async function clickNode(node: Node | undefined, what = '这个元素'): Promise<void> {
  expect(node, `找不到${what}`).toBeDefined()
  await act(async () => { node!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
  await flush()
}

/** 画出一个项目的“进展”。 */
async function mountProgress(options: { rows: FaLibraryRows; pending?: FaInboxItemView[]; legacy?: FaProjectWorkbenchView | null }) {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  const api = apiOf(options.rows)
  const onOpenBlock = vi.fn()
  const onOpenFollowup = vi.fn()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaOwnershipProvider>
      <FaWorkbenchProvider client={client} data={api}>
        <FaProjectContent
          roomId={ROOM} title="星析科技" legacyView={options.legacy ?? null} steps={sidebar.steps} timeline={null}
          pendingItems={options.pending ?? []} block="progress" jump={null}
          onOpenInstitution={vi.fn()} onOpenDocument={vi.fn()} onOpenFollowup={onOpenFollowup} onConfirm={async () => true} onReject={async () => true} onSettle={async () => true}
          confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={onOpenBlock}
        />
      </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, api, onOpenBlock, onOpenFollowup }
}

const plan = { deal: { plan: '寻领投；老股东青楝资本拟跟投 5,000 万' } } as unknown as FaProjectWorkbenchView

describe('进展最上面的概览带', () => {
  it('执行中的项目：概览带是第一块，写状态、正在做的工作、第几天和关口、第几项；后面才是等你确认、甘特图、时间轴、待办', async () => {
    const { renderer } = await mountProgress({
      rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [todo('t1', 'd1', day(-2)), todo('t2', 'd1', day(3))], [tracklog('a', 'd1'), tracklog('b', 'd1', { ts_issued: true, ts_issued_at: at(-1) })]),
      legacy: plan,
    })
    const body = renderer.root.find((node) => node.props['data-block'] === 'progress')
    const [bandComponent, ...after] = body.children.filter((child): child is Node => typeof child !== 'string')
    expect(bandComponent.find((node) => node.type === 'section').props.className).toContain('fa-cx-ov-sec')
    expect(textOf(byClass(renderer, 'fa-cx-ov-state')[0]!)).toBe(`执行中${RUN_ITEMS[10]}`)
    expect(textOf(byClass(renderer, 'fa-cx-ov-meta')[0]!)).toBe('第 1 天 · 关口 路演材料定稿')
    expect(byClass(renderer, 'fa-cx-ov-plan').map(textOf)).toEqual(['寻领投；老股东青楝资本拟跟投 5,000 万'])
    // 原来最下面的汇总行没有了；下面几段的先后：等你确认、待办、甘特图（2026-12-10 按方案 A2 调）
    expect(byClass(renderer, 'fa-cx-summary-line')).toHaveLength(0)
    expect(after.slice(0, 2).map((node) => node.props.id)).toEqual(['fa-sec-confirm', 'fa-sec-todo'])
    expect(after.map((node) => node.type)).toEqual(['div', 'div', 'div'])
    expect(after.map((node) => node.props.id)).toEqual(['fa-sec-confirm', 'fa-sec-todo', 'fa-sec-gantt'])
  })

  it('主数版：轮次和拟融资是主数，在接触的投资人、等你确认、待办收成一行', async () => {
    const { renderer } = await mountProgress({
      rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [todo('t1', 'd1', day(-2)), todo('t2', 'd1', day(3)), todo('t3', 'd1', day(3), true)], [tracklog('a', 'd1'), tracklog('b', 'd1', { ts_issued: true, ts_issued_at: at(-1) }), tracklog('c', 'd1')]),
      pending: [emptyItem('s1', 'single'), emptyItem('b1', 'batch'), emptyItem('b2', 'batch')],
    })
    expect(textOf(byClass(renderer, 'fa-cx-ov-main')[0]!)).toBe('B轮拟融资2 亿')
    // 投资状态收成独立一张卡：已接触、有回复、下一步等谁
    expect(byClass(renderer, 'fa-cx-inv-card').map(textOf)).toEqual(['已接触3家机构有回复0还没有回复下一步等没有在等的下一步'])
    expect(byClass(renderer, 'fa-cx-ov-stat').map(textOf)).toEqual([
      '等你确认3逐条 1 · 可批量 2',
      '未完成的待办2超期 1 项',
    ])
    const facts = byClass(renderer, 'fa-cx-ov-fact').map(textOf)
    expect(facts).toEqual(['负责人李展萍、陈曦', '创始人程叙', '赛道企业服务、产业 AI'])
  })

  it('有事的数字能点：点了滚到对应的那一段；投资状态卡片上的三个数各去各的位置', async () => {
    const { renderer } = await mountProgress({
      rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [todo('t1', 'd1', day(3))], [tracklog('a', 'd1')]),
      pending: [emptyItem('s1', 'single')],
    })
    const figures = byClass(renderer, 'fa-cx-ov-stat')
    expect(figures.map((node) => node.type)).toEqual(['button', 'button'])
    // 测试环境里没有页面：给两段各放一个会记下调用的“滚过去”，看是不是滚到了对应的那一段
    const scrolled: string[] = []
    vi.stubGlobal('document', { getElementById: (id: string) => ({ scrollIntoView: () => { scrolled.push(id) } }) })
    await clickNode(figures[0], '“等你确认”')
    await clickNode(figures[1], '“待办”')
    expect(scrolled).toEqual(['fa-sec-confirm', 'fa-sec-todo'])
  })

  it('投资状态卡片：已接触几家、哪几家有回复、下一步等谁；三个数点了各去投资人页的对应位置', async () => {
    const firms = [
      { id: 'firm-a', org_name: '澜峰资本' }, { id: 'firm-b', org_name: '青楝资本' },
      { id: 'firm-c', org_name: '峰瑞远帆' }, { id: 'firm-d', org_name: '恒曜资本' }, { id: 'firm-e', org_name: '启林创投' },
    ]
    const { renderer, onOpenBlock, onOpenFollowup } = await mountProgress({
      rows: rowsOf(
        [deal('d1', '执行中')], runProgress('d1'), [],
        [
          // 已接触、有一条反馈、下一步后天才到期
          tracklog('a', 'd1', { firm_id: 'firm-a', follow_status: '持续跟进中', investor_feedbacks: [{ date: day(-2), text: '有兴趣' }], next_action: '发数据室清单', next_due_at: `${day(2)}T10:00:00`, last_contact_at: day(0) }),
          // 已接触、旧单段反馈也算回复、下一步明天到期：卡上写这一家
          tracklog('b', 'd1', { firm_id: 'firm-b', follow_status: '持续跟进中', investor_feedback: '251125：愿意跟投', next_action: '收跟投意向函', next_due_at: `${day(1)}T10:00:00`, last_contact_at: day(-1) }),
          // 还没发出材料，不算接触过；但已经排了下一步
          tracklog('c', 'd1', { firm_id: 'firm-c', follow_status: '待推荐', teaser_sent: false, next_action: '打电话', last_contact_at: day(-9) }),
          // 被拒的不算在等谁里
          tracklog('d', 'd1', { firm_id: 'firm-d', follow_status: 'Pass', teaser_sent: true, next_action: '明年再看', last_contact_at: day(-5) }),
          // 已推荐但没反馈
          tracklog('e', 'd1', { firm_id: 'firm-e', follow_status: '已推荐', teaser_sent: true, last_contact_at: day(-3) }),
        ],
        firms,
      ),
    })
    expect(byClass(renderer, 'fa-cx-inv-cell').map(textOf)).toEqual([
      '已接触4家机构',
      '有回复2澜峰资本、青楝资本',
      `下一步等青楝资本收跟投意向函 · ${day(1).slice(5)} · 另等待 2 家`,
    ])
    // 三个数都能点：已接触去机构清单；有回复去最近联系的那一家；等谁去最到期的那一家
    await clickNode(byClass(renderer, 'fa-cx-inv-cell')[0], '“已接触”')
    expect(onOpenBlock).toHaveBeenCalledWith('investors')
    await clickNode(byClass(renderer, 'fa-cx-inv-cell')[1], '“有回复”')
    await clickNode(byClass(renderer, 'fa-cx-inv-cell')[2], '“下一步等”')
    expect(onOpenFollowup.mock.calls.map((call) => call[0])).toEqual(['a', 'b'])
  })

  it('没有事的数字不摆：等你确认、未完成的待办都没有的时候不画这两格；投资状态卡片再少也留着（去看那一块）', async () => {
    const { renderer } = await mountProgress({ rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [], []) })
    expect(textOf(byClass(renderer, 'fa-cx-ov-main')[0]!)).toBe('B轮拟融资2 亿')
    expect(byClass(renderer, 'fa-cx-ov-stat')).toHaveLength(0)
    // 还没有对接记录：三个数都是零，各写一句说明；已接触那一格还是去机构清单的入口
    expect(byClass(renderer, 'fa-cx-inv-cell').map(textOf)).toEqual(['已接触0还没有开始接触', '有回复0还没有回复', '下一步等没有在等的下一步'])
    expect(byClass(renderer, 'fa-cx-inv-cell').map((node) => node.type)).toEqual(['button', 'span', 'span'])
  })

  it('线索：没有“投资人”那一块，这一格写“还没有开始接触”，不能点；按钮是不接、生成评估、去争取（灰的）', async () => {
    const { renderer } = await mountProgress({ rows: rowsOf([deal('d1', 'Leads')], leadProgress('d1'), [], []) })
    expect(textOf(byClass(renderer, 'fa-cx-ov-state')[0]!)).toBe('Leads项目获取与登记')
    expect(textOf(byClass(renderer, 'fa-cx-ov-meta')[0]!)).toBe('')
    // 线索没有投资人那一页：投资状态的卡片不画，只写一句说明
    expect(byClass(renderer, 'fa-cx-inv-card')).toHaveLength(0)
    const figures = byClass(renderer, 'fa-cx-ov-stat')
    expect(figures.map(textOf)[0]).toBe('投资人0还没有开始接触')
    expect(figures[0]!.type).toBe('span')
    const buttons = byClass(renderer, 'fa-cx-ov-top')[0]!.findAll((node) => node.type === 'button')
    expect(buttons.map(textOf)).toEqual(['不接', '生成评估', '去争取'])
    expect(buttons[2]!.props.disabled).toBe(true)
  })

  it('改状态的按钮还在：点暂停，要填的那一块就在概览带里展开，别的按钮先收起；取消以后按钮回来', async () => {
    const { renderer } = await mountProgress({ rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [], []) })
    await clickNode(buttonOf(renderer, '暂停'), '按钮：暂停')
    const band = byClass(renderer, 'fa-cx-ov')[0]!
    expect(band.findAll((node) => node.type === 'textarea')).toHaveLength(1)
    expect(byClass(renderer, 'fa-cx-ov-top')[0]!.findAll((node) => node.type === 'button')).toHaveLength(0)
    await clickNode(band.findAll((node) => node.type === 'button').find((node) => textOf(node) === '取消'), '按钮：取消')
    expect(band.findAll((node) => node.type === 'textarea')).toHaveLength(0)
    expect(byClass(renderer, 'fa-cx-ov-top')[0]!.findAll((node) => node.type === 'button').map(textOf)).toEqual(['暂停', '标为丢失'])
  })

  it('计划写得短就是一行字；写得长的（真实库里最长 194 个字）只画两行，是个按钮，点一下展开、再点收起，焦点在它上面', async () => {
    const short = await mountProgress({ rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [], []), legacy: plan })
    expect(byClass(short.renderer, 'fa-cx-ov-plan').map((node) => node.type)).toEqual(['div'])
    const long = '寻领投；老股东青楝资本拟跟投 5,000 万；两家市场化机构在尽调中，等第四季度的投委会；创始人希望年前定下来；材料方面还要补一份更新过的财务模型和客户续约清单。'
    const { renderer } = await mountProgress({ rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [], []), legacy: { deal: { plan: long } } as unknown as FaProjectWorkbenchView })
    const planNode = () => byClass(renderer, 'fa-cx-ov-plan')[0]!
    expect(planNode().type).toBe('button')
    expect(textOf(planNode())).toBe(long)
    expect(planNode().props['aria-expanded']).toBe(false)
    await clickNode(planNode(), '计划')
    expect(planNode().props['aria-expanded']).toBe(true)
    await clickNode(planNode(), '计划')
    expect(planNode().props['aria-expanded']).toBe(false)
    // 没有计划就不画这一行
    const none = await mountProgress({ rows: rowsOf([deal('d1', '执行中')], runProgress('d1'), [], []) })
    expect(byClass(none.renderer, 'fa-cx-ov-plan')).toHaveLength(0)
  })

  it('负责人是线上库的占位 N（真实库里 34 个项目是这样）：概览带里当作没填，这一项不画，后面的照常', async () => {
    const { renderer } = await mountProgress({ rows: rowsOf([deal('d1', '执行中', { deal_owner: 'N', team_members: [] })], runProgress('d1'), [], []) })
    expect(byClass(renderer, 'fa-cx-ov-fact').map(textOf)[0]).toBe('创始人程叙')
  })

  it('负责人、创始人没有就不画；赛道那一格一直留着，空白项目也能点着填', async () => {
    const { renderer } = await mountProgress({ rows: rowsOf([deal('d1', '执行中', { deal_owner: 'N', team_members: [], founder: null, track: [] })], runProgress('d1'), [], []) })
    const facts = byClass(renderer, 'fa-cx-ov-facts')
    expect(facts).toHaveLength(1)
    expect(textOf(facts[0]!)).toContain('赛道')
  })

  it('组件里写死的每个 fa-cx- 类名，内容区的样式文件里都有对应的规则', () => {
    const defined = new Set([...readFileSync(`${rendererDir}fa-workbench/content/content.css`, 'utf8').matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1]!))
    const used = new Set<string>()
    for (const file of ['fa-workbench/content/StatusBlock.tsx', 'fa-workbench/content/ProgressOverview.tsx', 'fa-workbench/content/FaProjectContent.tsx']) {
      const source = readFileSync(rendererDir + file, 'utf8')
      for (const match of source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{([^}]*)\})/g)) {
        for (const name of (match[1] ?? match[2] ?? match[3] ?? '').match(/[a-zA-Z][\w-]*/g) ?? []) {
          if (name.startsWith('fa-cx-')) used.add(name)
        }
      }
    }
    expect([...used].filter((name) => !defined.has(name))).toEqual([])
  })
})
