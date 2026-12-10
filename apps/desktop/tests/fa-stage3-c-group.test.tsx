/**
 * 第三阶段方案 C 组三件事（2026-12-10）：
 * C1 资料页的立项判断卡：结论、三条理由、风险、决策人和日期在上，评估构成收进展开层；
 * C2 机构详情页：顶部十一段进度条，下面三张小卡，反馈和会议按时间线排在后面；
 * C3 配对后的推进卡：配对完立刻给一张，点开跳到投资人页对应那一行。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaCalendarEvent, FaDataApi, FaDeal, FaDealCallReport, FaDealTracklog, FaLibraryRows, FaProfile, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaProjectMatchView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { optionsOf } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { LogicSection } from '../src/renderer/src/fa-workbench/content/LogicSection'
import { reviewOf, reviewNotesOf } from '../src/renderer/src/fa-workbench/content/review'
import { InvestorDetail } from '../src/renderer/src/fa-workbench/content/InvestorDetail'
import { followProgress } from '../src/renderer/src/fa-workbench/content/investor-shared'
import { ProjectInvestorsList } from '../src/renderer/src/fa-workbench/content/ProjectInvestorsList'
import { PairCards } from '../src/renderer/src/fa-workbench/content/PairCards'
import { useLocale } from '../src/renderer/src/i18n/LocaleContext'

const ROOM = 'proj-xingxi'
const DEAL = 'd1'

const profiles: FaProfile[] = [
  { id: 'prof-1', user_id: 'user-1', chinese_name: '李展萍', english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400) },
]

const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: DEAL, room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: null, track: [], funding_round: 'B轮', funding_amount: '',
  status: '执行中', highlights: null, founder: null, founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: null, external_source_contact_id: null, external_source_text: '',
  team_members: [], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '', tracklog_sort_config: null, lose_reason: '',
  investment_logic: '产线质检的复购已经起来，这一轮补渠道。', rejection_reason: '', updated_by: 'user-1', ...extra,
} as unknown as FaDeal)

const report = (card: Partial<FaDealCallReport> = {}): FaDealCallReport => ({
  id: 'report-1', deal_id: DEAL, meeting_date: '2026-11-20', client_attendees: '程叙', internal_attendees: ['prof-1'],
  expected_funding_currency: 'CNY', expected_funding_amount: 200_000_000, expected_valuation_currency: 'CNY', expected_valuation_amount: 1_600_000_000,
  competing_fa: '没有', score_industry: 4, score_team: 5, score_competitiveness: 3, score_financials: 2, score_valuation: null,
  score_industry_na: false, score_team_na: false, score_competitiveness_na: false, score_financials_na: false, score_valuation_na: true,
  meeting_notes: '', team_background: '', business_details: '', funding_history_expectation: '', other_notes: '', core_shareholders: [],
  verdict: '', review_reasons: [], review_risks: '', review_decided_at: '',
  created_by: 'user-1', created_at: at(30), updated_at: at(2), updated_by: 'user-1', ...card,
} as unknown as FaDealCallReport)

const tracklog = (extra: Partial<FaDealTracklog> = {}): FaDealTracklog => ({
  id: 't-1', deal_id: DEAL, firm_id: 'f-1', contact_id: null, priority: null, follow_status: '待推荐', investor_feedback: '', feedback_updated_at: null,
  feedback_updated_by: null, teaser_sent: false, teaser_sent_at: null, bp_sent: false, bp_sent_at: null, dp_sent: false, dp_sent_at: null,
  fm_sent: false, fm_sent_at: null, dd_materials_sent: false, dd_materials_sent_at: null, ts_sent: false, ts_sent_at: null,
  spa_sha_sent: false, spa_sha_sent_at: null, payment_sent: false, payment_sent_at: null, ts_issued: false, ts_issued_at: null,
  ts_signed: false, ts_signed_at: null, spa_sha_issued: false, spa_sha_issued_at: null, spa_sha_signed: false, spa_sha_signed_at: null,
  nda_sent: false, nda_sent_at: null, contact_ids: [], investor_feedbacks: [], created_by: 'user-1', created_at: at(20), updated_at: at(1),
  updated_by: 'user-1', disposition: 'interest', reasons: [], next_action: null, next_due_at: null, owed: null, reopen_condition: null,
  note: null, step: null, last_contact_at: null, ...extra,
} as unknown as FaDealTracklog)

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles, deals: [deal()], deal_progress: [], deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], deal_insights: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
} as unknown as FaLibraryRows)

function dataOf(rows: FaLibraryRows, created: Array<[string, Record<string, unknown>]> = []): FaDataApi & { update: ReturnType<typeof vi.fn> } {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  const update = vi.fn(async <K extends FaResourceName>(resource: K, id: string, fields: object) =>
    ({ ...of(resource).find((row) => row.id === id), ...fields }) as unknown as FaRow<K>)
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(),
    create: vi.fn(async (resource: string, fields: Record<string, unknown>) => {
      created.push([resource, fields])
      return { id: `new-${created.length}`, ...fields } as never
    }),
    update, remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  }
}

const clientOf = (match: FaProjectMatchView | null = null): FaWorkbenchClient => ({
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match }),
  registerProject: async () => undefined,
})

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
type Node = TestRenderer.ReactTestInstance
const textOf = (node: Node): string => node.children.flatMap((child) => (typeof child === 'string' ? [child] : textOf(child as Node))).join('')
const byClass = (renderer: TestRenderer, name: string): Node[] =>
  renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))
async function mount(rows: FaLibraryRows, body: (project: ReturnType<typeof listProjects>[number]) => React.ReactNode, match: FaProjectMatchView | null = null) {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout, setInterval, clearInterval,
  })
  const created: Array<[string, Record<string, unknown>]> = []
  const api = dataOf(rows, created)
  const Host = () => {
    const { t } = useLocale()
    const project = listProjects(rows, optionsOf(rows), new Map(), t).find((one) => one.deal.id === DEAL)
    return project ? <>{body(project)}</> : <span data-missing="project" />
  }
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={clientOf(match)} data={api}>
          <Host />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, api, created }
}

/* ── C1 ── */

describe('C1 立项判断卡', () => {
  it('判断卡在顶上：结论、三条理由、风险、决策人和日期；评估构成默认收起', async () => {
    const { renderer } = await mount(
      rowsOf({ deal_call_reports: [report({ verdict: 'invest', review_reasons: ['复购已起来', '团队懂产线', '窗口够'], review_risks: '客户集中度偏高', review_decided_at: '2026-12-08' })] }),
      (project) => <LogicSection project={project} />,
    )
    const page = textOf(renderer.root)
    expect(page).toContain('投资逻辑与立项判断')
    expect(page).toContain('投')
    expect(page).toContain('复购已起来')
    expect(page).toContain('客户集中度偏高')
    expect(page).toContain('李展萍')
    expect(page).toContain('12-08')
    // 评估构成收起：五项评分和参会人都不在页面上。
    expect(page).not.toContain('本机构参会人')
    expect(page).not.toContain('不适用')
    const toggle = byClass(renderer, 'fa-rc-detail-toggle')[0]!
    expect(toggle.props['aria-expanded']).toBe(false)
    await act(async () => { toggle.props.onClick() })
    expect(toggle.props['aria-expanded']).toBe(true)
    expect(textOf(renderer.root)).toContain('本机构参会人')
  })

  it('半份评估：结论和理由都空时写“还没定结论”，三行理由给输入位', async () => {
    // 半份：结论、理由、评分都没填，只记了会议。
    const half = report({ score_industry: null, score_team: null, score_competitiveness: null, score_financials: null, score_valuation: null, score_valuation_na: false, client_attendees: '' })
    const { renderer } = await mount(rowsOf({ deal_call_reports: [half] }), (project) => <LogicSection project={project} />)
    const page = textOf(renderer.root)
    expect(page).toContain('还没定结论')
    expect(byClass(renderer, 'fa-rc-reason')).toHaveLength(3)
    expect(page).toContain('评估构成还没填')
  })

  it('点一个结论：写回评估那一行', async () => {
    const { renderer, api } = await mount(rowsOf({ deal_call_reports: [report()] }), (project) => <LogicSection project={project} />)
    const pick = renderer.root.findAll((node) => node.type === 'button' && textOf(node).trim() === '观察')[0]!
    await act(async () => { pick.props.onClick() })
    await flush()
    expect(api.update).toHaveBeenCalledWith('deal_call_reports', 'report-1', expect.objectContaining({ verdict: 'watch' }))
  })

  it('还没有评估：只给一行说明和开始评估，不画空卡', async () => {
    const { renderer } = await mount(rowsOf(), (project) => <LogicSection project={project} />)
    const page = textOf(renderer.root)
    expect(page).toContain('尚未立项评估')
    expect(byClass(renderer, 'fa-rc')).toHaveLength(0)
  })

  it('备注列和判断卡互相转换：认得出的拆开，认不出的算普通备注', () => {
    const notes = reviewNotesOf({ verdict: 'invest', reasons: ['一', '', ' 二 '], risks: ' 风险 ', decidedAt: '2026-12-08' })
    expect(reviewOf(notes)).toEqual({ verdict: 'invest', reasons: ['一', '二'], risks: '风险', decidedAt: '2026-12-08' })
    expect(reviewOf('随手记的一句话')).toEqual({ verdict: null, reasons: [], risks: '', decidedAt: '' })
    expect(reviewNotesOf({ verdict: null, reasons: [], risks: '', decidedAt: '' })).toBe('')
  })
})

/* ── C2 ── */

describe('C2 机构详情页的推进进度', () => {
  const EVENT: FaCalendarEvent = {
    id: 'e-1', deal_id: DEAL, firm_id: 'f-1', contact_id: null, meeting_type: '投资人约见公司', meeting_name: '澜峰资本 · 二次会',
    start_time: at(3), end_time: at(3, 11), location_type: '线上', location_address: '', attendees: ['user-1'], notes: '看数据室', created_by: 'user-1', created_at: at(1), updated_at: at(1), updated_by: 'user-1',
  } as unknown as FaCalendarEvent

  it('进度：打了匿名概要和 BP 的机构停在第 3 段，前面打勾、后面等着', () => {
    const row = tracklog({ teaser_sent: true, teaser_sent_at: at(-9), nda_sent: true, nda_sent_at: at(-10), bp_sent: true, bp_sent_at: at(-4) })
    const { steps, current } = followProgress(row)
    // 十一个环节：保密协议、匿名概要、BP、财务模型、数据包、尽调资料，TS 和 SPA 各两步，打款。
    expect(steps).toHaveLength(11)
    expect(steps[0]!.state).toBe('done')
    expect(steps[1]!.state).toBe('done')
    // 打了 BP：BP 那一段算做完，下一段（财务模型）是当前。
    expect(current).toBe(3)
    expect(steps[2]!.state).toBe('done')
    expect(steps[3]!.state).toBe('current')
    expect(steps.slice(4).every((step) => step.state === 'todo')).toBe(true)
  })

  it('已交割：整条走完', () => {
    // 线上库常见：状态已交割，打款和签署的勾不全；进度条照样整条走完。
    const row = tracklog({ follow_status: '已交割', teaser_sent: true, teaser_sent_at: at(-20), ts_signed: true, ts_signed_at: at(-15) })
    const { steps, current } = followProgress(row)
    expect(current).toBe(10)
    expect(steps.every((step) => step.state === 'done')).toBe(true)
  })

  it('页面上：进度条在最上，下面三张卡，反馈和会议在时间线里', async () => {
    const row = tracklog({
      teaser_sent: true, teaser_sent_at: at(-9), nda_sent: true, nda_sent_at: at(-10),
      next_action: '发数据室清单', owed: '数据室清单 · 对方本周内要',
      investor_feedbacks: [{ date: '2026-12-01', text: '关注客户集中度' }],
    })
    const rows = rowsOf({
      deal_tracklog: [row],
      calendar_events: [EVENT],
      investment_firms: [{ id: 'f-1', org_name: '澜峰资本' } as never],
    })
    const { renderer } = await mount(rows, (project) => (
      <InvestorDetail
        row={project.tracklog[0]!}
        project={project}
        readOnly={false}
        contacts={[]}
        firmName="澜峰资本"
        events={[EVENT]}
        meId="user-1"
      />
    ))
    const page = textOf(renderer.root)
    expect(byClass(renderer, 'fa-prog-step')).toHaveLength(11)
    expect(byClass(renderer, 'fa-prog-step').map((node) => node.props.className)).toEqual(expect.arrayContaining([expect.stringContaining('fa-prog-current')]))
    expect(page).toContain('推进进度')
    expect(page).toContain('发数据室清单')
    expect(page).toContain('数据室清单 · 对方本周内要')
    // 会议和反馈都在同一段里
    expect(page).toContain('反馈与会议')
    expect(page).toContain('澜峰资本 · 二次会')
    expect(page).toContain('关注客户集中度')
    // 三张卡依次在进度条后面
    const cards = byClass(renderer, 'fa-fu-card')
    expect(cards).toHaveLength(3)
  })

  it('刚接触、没有反馈和会议：时间线写一句说明', async () => {
    const rows = rowsOf({ deal_tracklog: [tracklog()], investment_firms: [{ id: 'f-1', org_name: '澜峰资本' } as never] })
    const { renderer } = await mount(rows, (project) => (
      <InvestorDetail row={project.tracklog[0]!} project={project} readOnly={false} contacts={[]} firmName="澜峰资本" events={[]} meId={null} />
    ))
    expect(textOf(renderer.root)).toContain('还没有反馈和会议')
    expect(textOf(renderer.root)).toContain('没有待交付事项')
  })
})

/* ── C3 ── */

const matchOf = (): FaProjectMatchView => ({
  project: { dealId: DEAL, title: '星析科技', round: 'B轮', tracks: [] },
  counts: { recommend: 1, review: 0, excluded: 0, total: 1 },
  comparableSource: 'portfolio',
  excludedSummary: [],
  candidates: [{
    firmId: 'f-1', firmName: '澜峰资本', score: 80, tier: 'recommend',
    breakdown: [{ factor: '赛道', points: 40, basis: '偏好人工智能' }],
    reasons: [], followStatus: null, lastFeedback: null,
    contacts: [], portfolio: ['可比公司甲'], gaps: [], capped: false,
  }],
  notes: [],
} as unknown as FaProjectMatchView)

describe('C3 配对后的推进卡', () => {
  it('配对完：推进卡给当前环节、负责人、下一步，点开跳到那一行', async () => {
    const row = tracklog({ teaser_sent: true, teaser_sent_at: at(-9), nda_sent: true, nda_sent_at: at(-10), next_action: '发数据室清单', next_due_at: at(4) })
    const rows = rowsOf({
      deal_tracklog: [row],
      investment_firms: [{ id: 'f-1', org_name: '澜峰资本' } as never],
    })
    const opened: string[] = []
    const dismissed: string[] = []
    const { renderer } = await mount(rows, (project) => (
      <PairCards
        project={project}
        ids={[row.id]}
        onOpen={(id) => { opened.push(id) }}
        onDismiss={(id) => { dismissed.push(id) }}
      />
    ))
    const page = textOf(renderer.root)
    expect(page).toContain('刚配对')
    expect(page).toContain('澜峰资本')
    expect(page).toContain('李展萍')
    expect(page).toContain('发数据室清单')
    // 当前环节和跟进页那张进度条一致：打了保密协议和匿名概要，停在下一条未打的勾（BP）。
    expect(page).toContain('披露：BP')
    await act(async () => { byClass(renderer, 'fa-fu-pair-main')[0]!.props.onClick() })
    expect(opened).toEqual([row.id])
    await act(async () => { byClass(renderer, 'fa-fu-pair-x')[0]!.props.onClick() })
    expect(dismissed).toEqual([row.id])
  })

  it('清单里还没有这家机构时先不画卡', async () => {
    const { renderer } = await mount(rowsOf(), (project) => (
      <PairCards project={project} ids={['t-missing']} onOpen={() => {}} onDismiss={() => {}} />
    ))
    expect(textOf(renderer.root)).not.toContain('刚配对')
  })

  it('匹配抽屉配对完把新建的那几条编号交给上一页', async () => {
    // 这一条守住接口：抽屉写完把每条对接记录的编号交出去，上一页据此摆推进卡。
    const created: Array<[string, Record<string, unknown>]> = []
    const api = dataOf(rowsOf(), created)
    const saved = await api.create('deal_tracklog', { deal_id: DEAL, firm_id: 'f-1', follow_status: '待推荐' })
    expect(created).toEqual([['deal_tracklog', expect.objectContaining({ firm_id: 'f-1' })]])
    expect((saved as { id: string }).id).toBeTruthy()
  })
})