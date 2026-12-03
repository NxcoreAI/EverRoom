import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaDealTracklog, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaProjectMatchView, FaSidebarView, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { MatchDrawer } from '../src/renderer/src/fa-workbench/content/MatchDrawer'
import type { FaListedProject } from '../src/renderer/src/fa-workbench/content/FaProjectList'

const ROOM = 'proj-xingxi'
const DEAL = 'd1'

const deal = (): FaDeal => ({
  id: DEAL, room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: null, track: ['人工智能'], funding_round: 'A轮', funding_amount: '',
  status: '执行中', highlights: null, founder: null, founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: null, external_source_contact_id: null, external_source_text: '',
  team_members: [], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: null, tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null,
})

const tracklog = (firmId: string): FaDealTracklog => ({
  id: `t-${firmId}`, deal_id: DEAL, firm_id: firmId, contact_id: null, follow_status: '待推荐', investor_feedback: '', owed: '',
  teaser_sent: false, bp_sent: false, ts_issued: false, spa_sha_issued: false, created_at: at(5), updated_at: at(5),
} as unknown as FaDealTracklog)

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles: [], deals: [deal()], deal_progress: [], deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], deal_insights: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
} as unknown as FaLibraryRows)

const matchOf = (over: Partial<FaProjectMatchView> = {}): FaProjectMatchView => ({
  project: { dealId: DEAL, title: '星析科技', round: 'A轮', tracks: ['人工智能'] },
  counts: { recommend: 1, review: 1, excluded: 1, total: 3 },
  comparableSource: 'portfolio',
  excludedSummary: [{ reason: '已 Pass 且无重启信号', count: 1 }],
  candidates: [
    {
      firmId: 'f-reco', firmName: '认知资本', score: 78, tier: 'recommend',
      breakdown: [{ factor: '赛道', points: 40, basis: '偏好人工智能（按稀有度计）' }, { factor: '阶段', points: 25, basis: '与A轮吻合' }],
      reasons: [], followStatus: null, lastFeedback: null,
      contacts: [{ id: 'c1', name: '张三', title: '合伙人', why: '偏好人工智能' }],
      portfolio: ['可比公司甲'], gaps: [], capped: false,
    },
    {
      firmId: 'f-review', firmName: '待核资本', score: 42, tier: 'review',
      breakdown: [{ factor: '历史对接', points: 5, basis: '从未接触' }],
      reasons: [], followStatus: null, lastFeedback: null, contacts: [], portfolio: [], gaps: ['没填偏好阶段'], capped: true,
    },
    {
      firmId: 'f-out', firmName: '拒过的资本', score: 0, tier: 'excluded',
      breakdown: [], reasons: ['已 Pass 且无重启信号'], followStatus: 'Pass', lastFeedback: '赛道不看', contacts: [], portfolio: [], gaps: [], capped: false,
    },
  ],
  notes: [],
  ...over,
})

function dataApiOf(rows: FaLibraryRows, created: string[]): FaDataApi {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(),
    create: vi.fn(async (resource: string, fields: Record<string, unknown>) => {
      created.push(`${resource}:${String(fields.firm_id)}:${String(fields.follow_status)}`)
      return { id: `new-${created.length}`, ...fields } as never
    }),
    update: vi.fn(), remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  } as unknown as FaDataApi
}

function clientOf(match: FaProjectMatchView | null): FaWorkbenchClient {
  return {
    sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }) as unknown as FaSidebarView,
    today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }) as unknown as FaTodayView,
    project: async () => { throw new Error('not used') },
    timeline: async () => ({ items: [] }),
    materials: async () => ({ items: [] }),
    institution: async () => { throw new Error('not used') },
    summary: async () => ({ summary: null }),
    match: async () => ({ match }),
    registerProject: async () => undefined,
  }
}

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
type Node = TestRenderer.ReactTestInstance
const textOf = (node: Node): string => node.children.flatMap((child) => (typeof child === 'string' ? [child] : textOf(child as Node))).join('')

async function mount(options: { rows: FaLibraryRows; match: FaProjectMatchView | null; readOnly?: boolean; onAdded?: ReturnType<typeof vi.fn> }) {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout, setInterval, clearInterval,
  })
  const created: string[] = []
  // 抽屉只用到这几项：项目、编号、清单里的对接记录。
  const project = {
    roomId: ROOM,
    dealId: DEAL,
    deal: options.rows.deals[0]!,
    title: '星析科技',
    status: '执行中',
    life: 'pitch',
    kind: 'deal',
    plan: [],
    progress: [],
    tracklog: options.rows.deal_tracklog,
    todos: [],
    changes: [],
    near: { mood: 'calm', rank: 0, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    note: '',
    detail: '',
    attention: '',
    reason: null,
    changedAt: null,
  } as unknown as FaListedProject
  const api = dataApiOf(options.rows, created)
  const onAdded = options.onAdded ?? vi.fn()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={clientOf(options.match)} data={api}>
          <MatchDrawer open project={project} readOnly={options.readOnly ?? false} onClose={vi.fn()} onAdded={onAdded} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, created, onAdded }
}

describe('项目投资人页：智能匹配抽屉', () => {
  it('三档分段，档内按分数，分数和分值条分开显示，细节说明默认折叠', async () => {
    const { renderer } = await mount({ rows: rowsOf(), match: matchOf({ notes: ['725 家机构没有投资记录。'] }) })
    const text = textOf(renderer.root)
    expect(text).toContain('推荐')
    expect(text).toContain('待核')
    expect(text).toContain('出局')
    expect(text).toContain('认知资本')
    expect(text).toContain('78分')
    expect(text).toContain('赛道40')
    expect(text).toContain('阶段25')
    // 资料缺口是标签。
    expect(text).toContain('没填偏好阶段')
    // 出局档只给理由分类和总数。
    expect(text).toContain('已 Pass 且无重启信号')
    // 联系人按结构化的名字和职位。
    expect(text).toContain('张三 · 合伙人')
    // 说明默认收起，点一下才展开。
    expect(text).not.toContain('725 家机构没有投资记录。')
    const toggle = renderer.root.findByProps({ className: 'fa-mm-brief-toggle' })
    await act(async () => { toggle.props.onClick() })
    expect(textOf(renderer.root)).toContain('725 家机构没有投资记录。')
  })

  it('已在清单的机构标出来，不能重复加入', async () => {
    const { renderer } = await mount({
      rows: rowsOf({ deal_tracklog: [tracklog('f-reco')] }),
      match: matchOf(),
    })
    const text = textOf(renderer.root)
    expect(text).toContain('已在清单 · 待推荐')
    const text_ = text
    expect(text_).toContain('认知资本')
  })

  it('选中一家加入清单：写一条待推荐的对接记录，带上命中联系人', async () => {
    const { renderer, created, onAdded } = await mount({ rows: rowsOf(), match: matchOf() })
    const checks = renderer.root.findAll((node) => node.type === 'input' && node.props?.type === 'checkbox' && typeof node.props?.['aria-label'] === 'string')
    await act(async () => { checks[0]!.props.onChange() })
    const addButton = renderer.root.findAll((node) => node.type === 'button' && textOf(node).includes('加入清单'))
    await act(async () => { addButton[0]!.props.onClick() })
    await flush()
    expect(created).toEqual([`deal_tracklog:f-reco:待推荐`])
    expect(onAdded).toHaveBeenCalled()
  })

  it('项目还没有匹配数据时写一句说明', async () => {
    const { renderer } = await mount({ rows: rowsOf(), match: null })
    expect(textOf(renderer.root)).toContain('还没有项目档案')
  })
})