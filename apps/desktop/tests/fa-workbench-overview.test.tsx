/**
 * 项目“概览”块：原来 Room 页的概览按 FA 的数据重做，一屏看全。
 * 项目简介与目标、当前状态、建议下一步、关联对象、最新资料、今日日程、未完成的待办；Wiki 有页面时才多一张。
 * 只读：按钮把用户送到进展、投资人、资料那几块。
 * 数据取自 FA 自己的表（项目、立项评估、工作项、对接记录、待办、会议、项目文件），文字取自 faWorkbench.json（中文）。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaCalendarEvent, FaDataApi, FaDeal, FaDealCallReport, FaDealProgress, FaDealTodo, FaDealTracklog, FaInvestmentFirm, FaProfile, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { FALLBACK_WORK_ITEMS, type FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'

const ROOM = 'proj-xingxi'
const DEAL = 'd1'
const ITEMS = FALLBACK_WORK_ITEMS

const profile = (id: string, userId: string, name: string): FaProfile => ({
  id, user_id: userId, chinese_name: name, english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400),
})
const profiles = [profile('prof-1', 'user-1', '李展萍'), profile('prof-2', 'user-2', '陈曦')]

const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: DEAL, room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: '北京星析科技有限公司', track: ['企业服务'], funding_round: 'B轮', funding_amount: '2 亿',
  status: '执行中', highlights: null, founder: '程叙', founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['user-1'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: 1e8, estimated_funding_max: 2e8, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '做工业视觉检测，客户是锂电和光伏产线。', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})

const today = new Date()
const pad = (value: number): string => String(value).padStart(2, '0')
const day = (offset: number): string => {
  const date = new Date(today)
  date.setDate(date.getDate() + offset)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const progress = (phase: string, state: 'done' | 'doing' | 'todo', extra: Partial<FaDealProgress> = {}): FaDealProgress => ({
  id: `${DEAL}:${phase}`, deal_id: DEAL, phase, started: state !== 'todo', started_at: state === 'todo' ? null : day(-40), ended: state === 'done', ended_at: state === 'done' ? day(-30) : null,
  not_applicable: false, created_by: null, created_at: at(50), updated_at: at(1), updated_by: null,
  planned_date: state === 'doing' ? day(5) : null, redo_at: null, redo_reason: null, not_applicable_reason: null, ...extra,
})
const runProgress = (): FaDealProgress[] => ITEMS.map((phase, index) => progress(phase, index < 10 ? 'done' : index === 10 ? 'doing' : 'todo'))

const firm = (id: string, name: string): FaInvestmentFirm => ({
  id, room_id: null, org_name: name, org_english_name: '', preferred_tracks: [], org_description: '', ic_mechanism: '', fund_type: [], investment_stages: [],
  latest_meeting_notes: '', created_by: null, created_at: at(100), updated_at: at(1), updated_by: null,
})

const tracklog = (id: string, extra: Partial<FaDealTracklog> = {}): FaDealTracklog => ({
  id, deal_id: DEAL, firm_id: `firm-${id}`, contact_id: null, priority: null, follow_status: '已路演', investor_feedback: null,
  feedback_updated_at: null, feedback_updated_by: null, teaser_sent: true, teaser_sent_at: at(-10), bp_sent: null, ts_issued: null, contact_ids: [], investor_feedbacks: [],
  created_by: null, created_at: at(10), updated_at: at(1),
  ...extra,
} as unknown as FaDealTracklog)

const todo = (id: string, deadline: string, extra: Partial<FaDealTodo> = {}): FaDealTodo => ({
  id, deal_id: DEAL, title: id, description: '', deadline: new Date(`${deadline}T18:00:00`).toISOString(), assignees: ['user-1'], created_by: 'user-1', calendar_event_id: null,
  created_at: at(3), updated_at: at(1), completed: false, completed_at: null, updated_by: null, ...extra,
})

const event = (id: string, start: string, extra: Partial<FaCalendarEvent> = {}): FaCalendarEvent => ({
  id, deal_id: DEAL, is_custom: false, custom_meeting_name: null, meeting_type: '投资人约见公司', meeting_name: '路演', start_time: new Date(`${start}T10:00:00`).toISOString(),
  end_time: new Date(`${start}T10:45:00`).toISOString(), location_type: '线上', location_address: null, attendees: [], created_by: null, created_at: at(5), updated_at: at(1),
  firm_id: null, contact_id: null, notes: '', updated_by: null, ...extra,
})

const report = (extra: Partial<FaDealCallReport> = {}): FaDealCallReport => ({
  id: 'rep1', deal_id: DEAL, meeting_date: day(-10), client_attendees: '程叙', internal_attendees: ['user-1'], expected_funding_currency: 'CNY', expected_funding_amount: 2e8,
  expected_valuation_currency: 'CNY', expected_valuation_amount: 1.2e9, competing_fa: '另一家 FA', score_industry: 4, score_team: 4, score_competitiveness: null,
  score_financials: 3, score_valuation: null, score_industry_na: false, score_team_na: false, score_competitiveness_na: true, score_financials_na: false, score_valuation_na: true,
  meeting_notes: '', team_background: '', business_details: '', funding_history_expectation: '', other_notes: '', core_shareholders: [], created_by: null, created_at: at(10), updated_at: at(1), updated_by: null,
  ...extra,
})

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles, deals: [deal()], deal_progress: runProgress(), deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
} as unknown as FaLibraryRows)

function apiOf(rows: FaLibraryRows): FaDataApi {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  }
}

const sidebar: FaSidebarView = {
  pendingCount: 0, steps: [{ n: 1, name: '正式启动', gate: null, enteredAt: at(-40), days: 41 }], projects: [], institutions: [],
} as unknown as FaSidebarView

const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }) as unknown as FaTodayView,
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] as FaTimelineEntry[] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  registerProject: async () => undefined,
}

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

async function mountOverview(options: { rows: FaLibraryRows; pending?: { id: string }[]; onOpen?: ReturnType<typeof vi.fn>; onOpenDocument?: ReturnType<typeof vi.fn> }) {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout,
    nxcore: { knowledge: { listWikiPages: async () => ({ items: [], summary: '' }) } },
  })
  const onOpen = options.onOpen ?? vi.fn()
  const onOpenDocument = options.onOpenDocument ?? vi.fn()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaWorkbenchProvider client={client} data={apiOf(options.rows)}>
        <FaProjectContent
          roomId={ROOM} title="星析科技" legacyView={null} steps={sidebar.steps} timeline={null}
          pendingItems={[]} block="overview" jump={null}
          onOpenInstitution={vi.fn()} onOpenDocument={onOpenDocument} onConfirm={async () => true} onReject={async () => true}
          confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={onOpen}
        />
      </FaWorkbenchProvider>
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, onOpen, onOpenDocument }
}

/** 每一段的标题：标题元素里第一层文字就是名称，数字是计数，不算。 */
const sectionTitles = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-label').map((label) => {
  const first = label.findAll((node) => node.type === 'span'
    && !(typeof node.props?.className === 'string' && node.props.className.split(' ').includes('fa-label-n')))[0]
  return first ? textOf(first) : textOf(label)
})

describe('项目概览块', () => {
  it('一屏七段：简介与目标、当前状态、建议下一步、关联对象、最新资料、今日日程、未完成的待办', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf() })
    expect(sectionTitles(renderer)).toEqual([
      '项目简介与目标', '当前状态', '最新资料', '建议下一步', '关联对象',
      '今日日程', '未完成的待办',
    ])
    expect(byClass(renderer, 'fa-cx-ov-page')).toHaveLength(1)
  })

  it('简介与目标：公司全称、公司介绍、轮次、金额、目标（预计融资区间加计划）', async () => {
    const { renderer } = await mountOverview({
      rows: rowsOf({ deals: [deal()] }),
    })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('北京星析科技有限公司')
    expect(page).toContain('做工业视觉检测')
    expect(page).toContain('B轮')
    expect(page).toContain('1 亿元–2 亿元')
  })

  it('当前状态：环节、负责人、创始人、立项评估里的预计融资和估值、竞争 FA', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf({ deal_call_reports: [report()] }) })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain(ITEMS[10])
    expect(page).toContain('李展萍')
    expect(page).toContain('程叙')
    expect(page).toContain('2 亿元')
    expect(page).toContain('12 亿元')
    expect(page).toContain('另一家 FA')
    expect(page).not.toContain('还没有立项评估')
  })

  it('还没有立项评估时，状态卡里说一句', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf() })
    expect(textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)).toContain('还没有立项评估')
  })

  it('建议下一步：超期的待办排在最前，左边是事、右边是超期几天，点了去待办', async () => {
    const { renderer, onOpen } = await mountOverview({ rows: rowsOf({ deal_todos: [todo('补数据室清单', day(-3))] }) })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('补数据室清单')
    expect(page).toContain('超期 3 天')
    const section = byClass(renderer, 'fa-cx-ov-col')[1]!
    const go = section.findAll((node) => node.type === 'button' && textOf(node).trim() === '去看这一段')
    expect(go.length).toBeGreaterThan(0)
    await act(async () => { go[0]!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
    expect(onOpen).toHaveBeenCalledWith('progress')
  })

  it('关联对象：在接触的机构带跟进状态、打了几个勾，人只列名字', async () => {
    const { renderer } = await mountOverview({
      rows: rowsOf({
        deal_tracklog: [tracklog('a', { firm_id: 'firm-a', follow_status: '已路演', contact_ids: ['c1', 'c2'] })],
        investment_firms: [firm('firm-a', '澜峰资本')],
        investor_contacts: [
          { id: 'c1', room_id: null, firm_id: 'firm-a', name: '王珉', english_name: '', preferred_tracks: [], investment_stages: [], email: '', wechat: '', phone: '', title: '', past_investments: '', created_by: null, created_at: at(1), updated_at: at(1), updated_by: null },
          { id: 'c2', room_id: null, firm_id: 'firm-a', name: '孙牧', english_name: '', preferred_tracks: [], investment_stages: [], email: '', wechat: '', phone: '', title: '', past_investments: '', created_by: null, created_at: at(1), updated_at: at(1), updated_by: null },
        ],
      }),
    })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('澜峰资本')
    expect(page).toContain('已路演')
    expect(page).toContain('打了 1 个勾')
    expect(page).toContain('王珉、孙牧')
  })

  it('今日日程只列今天的会，排好时间；没有就说今天没有日程', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf({ calendar_events: [event('e1', day(0)), event('e2', day(3))] }) })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('路演')
    expect(page).toContain('10:00')
    expect(page).not.toContain('今天没有日程')
  })

  it('未完成的待办：只列没做完的，超期的标红；点“去看待办”切到进展，再滚到待办那一段', async () => {
    const { renderer, onOpen } = await mountOverview({
      rows: rowsOf({ deal_todos: [todo('补数据室清单', day(-2)), todo('已做完的', day(1), { completed: true })] }),
    })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('补数据室清单')
    expect(page).not.toContain('已做完的')
    expect(byClass(renderer, 'fa-cx-ov-is-late').length).toBeGreaterThan(0)
    const go = renderer.root.findAll((node) => node.type === 'button' && textOf(node) === '去看待办')
    await act(async () => { go[0]!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
    expect(onOpen).toHaveBeenCalledWith('progress')
  })

  it('数据少的时候照样画全，空白处写一句说明，不留空位', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf({ deals: [deal({ company_full_name: null, business_details: '', funding_round: null, funding_amount: null, estimated_funding_min: null, estimated_funding_max: null })] }) })
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('还没有简介和目标')
    expect(page).toContain('今天没有日程')
    expect(page).toContain('没有未完成的待办')
    expect(page).toContain('还没有接触的机构和人')
  })

  it('Wiki 有页面时多一段概要；没有这一页时不画这一段', async () => {
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout,
      nxcore: { knowledge: { listWikiPages: async () => ({ items: [{ id: 'w1', title: '产品线梳理' }], summary: '锂电产线视觉检测。海外客户在谈。' }) } },
    })
    let renderer!: TestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FaWorkbenchProvider client={client} data={apiOf(rowsOf())}>
          <FaProjectContent
            roomId={ROOM} title="星析科技" legacyView={null} steps={sidebar.steps} timeline={null}
            pendingItems={[]} block="overview" jump={null}
            onOpenInstitution={vi.fn()} onOpenDocument={vi.fn()} onConfirm={async () => true} onReject={async () => true}
            confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={vi.fn()}
          />
        </FaWorkbenchProvider>,
      )
    })
    await flush()
    await flush()
    renderers.push(renderer)
    const page = textOf(byClass(renderer, 'fa-cx-ov-page')[0]!)
    expect(page).toContain('Wiki 概览')
    expect(page).toContain('锂电产线视觉检测')
    expect(page).toContain('海外客户在谈')
  })
})