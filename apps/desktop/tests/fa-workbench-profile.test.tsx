/**
 * 档案块（2026-11-28 改）：同一件事只写一处、缺什么写清楚、评分点开就能选、网页格式的纪要显示成文字。
 * 测试环境没有 DOM，用 react-test-renderer；文字取自 faWorkbench.json（中文）。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaDealCallReport, FaLibraryRows, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { useLocale } from '../src/renderer/src/i18n/LocaleContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { optionsOf } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { ProfileBlock } from '../src/renderer/src/fa-workbench/content/ProfileBlock'
import { evalText } from '../src/renderer/src/fa-workbench/content/evalText'
import { personKey } from '../src/renderer/src/fa-workbench/content/FaLibrary'

const profiles = [
  { id: 'prof-1', user_id: 'user-1', chinese_name: '李展萍', english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400) },
  { id: 'prof-2', user_id: 'user-2', chinese_name: '周岚', english_name: '', title: '副总裁', joined_at: null, created_at: at(400), updated_at: at(400) },
  { id: 'prof-3', user_id: 'user-3', chinese_name: '陈曦', english_name: '', title: '经理', joined_at: null, in_directory: false, created_at: at(400), updated_at: at(400) },
]

const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: 'd1', room_id: 'room-d1', short_name: '星析科技', project_code: null, company_full_name: null, track: [], funding_round: 'B轮', funding_amount: null,
  status: '执行中', highlights: null, founder: '程叙', founder_contact: '13800000000', created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: [], logo_url: '', fa_signing_date: '2026-10-01', fa_expiry_date: null, is_exclusive: true, fa_fee_rate: '2%',
  estimated_funding_min: 150_000_000, estimated_funding_max: 200_000_000, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})

const report = (extra: Partial<FaDealCallReport> = {}): FaDealCallReport => ({
  id: 'rep1', deal_id: 'd1', meeting_date: '2026-10-19', client_attendees: '程叙', internal_attendees: ['user-1'], expected_funding_currency: 'CNY',
  expected_funding_amount: 2e8, expected_valuation_currency: 'CNY', expected_valuation_amount: 1.6e9, competing_fa: '',
  score_industry: 4, score_team: 5, score_competitiveness: 3, score_financials: 2, score_valuation: null,
  score_industry_na: false, score_team_na: false, score_competitiveness_na: false, score_financials_na: false, score_valuation_na: true,
  meeting_notes: '<p>创始人 82 年的，团队年纪偏大。</p><p></p>', team_background: '', business_details: '', funding_history_expectation: '', other_notes: '',
  core_shareholders: [], created_by: null, created_at: at(10), updated_at: at(3), updated_by: null, ...extra,
})

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles, deals: [deal()], deal_progress: [], deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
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

const client: FaWorkbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
type Node = TestRenderer.ReactTestInstance
const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))

async function mountProfile(rows: FaLibraryRows) {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  const api = apiOf(rows)
  const Host = () => {
    const { t } = useLocale()
    const project = listProjects(rows, optionsOf(rows), new Map(), t).find((one) => one.deal.id === 'd1')
    return project ? <ProfileBlock project={project} /> : <span data-missing="project" />
  }
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<FaOwnershipProvider><FaWorkbenchProvider client={client} data={api}><Host /></FaWorkbenchProvider></FaOwnershipProvider>)
  })
  await flush()
  renderers.push(renderer)
  return { renderer, api }
}

const labels = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-cx-fk').map((node) => textOf(node))


describe('新项目补行的空字段（网关只写一部分列，读回来可能是 null 或 undefined）', () => {
  it('团队数组和映射缺字段时照常画出来，不报错', async () => {
    const bare = { ...deal(), team_members: undefined, team_member_roles: undefined, estimated_funding_min: undefined, estimated_funding_max: undefined } as unknown as FaDeal
    const { renderer } = await mountProfile(rowsOf({ deals: [bare] }))
    expect(labels(renderer)).toContain('公司全称')
    expect(textOf(renderer.root)).toContain('程叙')
  })

  it('立项评估行缺 internal_attendees 时照常画出来', async () => {
    const bareReport = { ...report(), internal_attendees: undefined, client_attendees: undefined } as unknown as FaDealCallReport
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [bareReport] }))
    expect(textOf(renderer.root)).toContain('立项评估')
  })
})

describe('档案块：一处只写一次、缺什么写清楚', () => {
  it('预计融资读项目上的两个数，显示成亿，不露出 150000000 这样的原数', async () => {
    const { renderer } = await mountProfile(rowsOf())
    const page = textOf(renderer.root)
    expect(page).toContain('1.5 亿元')
    expect(page).toContain('2 亿元')
    expect(page).not.toContain('150000000')
    expect(page).not.toContain('200000000')
  })

  it('一句话简介只在“投资逻辑与拒绝原因”一段出现，没有第二处“品牌与简介”', async () => {
    const { renderer } = await mountProfile(rowsOf({ deals: [deal({ highlights: '给工厂做视觉质检' })] }))
    expect(labels(renderer)).not.toContain('品牌与简介')
    expect(labels(renderer).filter((label) => label === '一句话简介')).toHaveLength(1)
  })

  it('五项评分是同一张卡上一行，不每项占一块', async () => {
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    expect(byClass(renderer, 'fa-cx-scores')).toHaveLength(1)
    expect(byClass(renderer, 'fa-cx-score')).toHaveLength(5)
  })

  it('点一个分数，它后面展开 1–5 和不适用；选一个就存上', async () => {
    const { renderer, api } = await mountProfile(rowsOf({ deal_call_reports: [report({ score_competitiveness: null })] }))
    const scoreButton = renderer.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === '竞争力')
    expect(scoreButton).toHaveLength(1)
    await act(async () => { scoreButton[0]!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
    await flush()
    const pills = renderer.root.findAll((node) => node.type === 'button' && typeof node.props?.className === 'string' && node.props.className.includes('fa-cx-pill'))
    expect(pills.map((node) => textOf(node))).toEqual(['不适用', '1', '2', '3', '4', '5'])
    const five = pills.find((node) => textOf(node) === '5')!
    await act(async () => { five.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
    await flush()
    expect(api.update).toHaveBeenCalledWith('deal_call_reports', 'rep1', expect.objectContaining({ score_competitiveness: 5 }))
    // 选完收回去
    expect(renderer.root.findAll((node) => node.type === 'button' && typeof node.props?.className === 'string' && node.props.className.includes('fa-cx-pill'))).toHaveLength(0)
  })

  it('纪要默认收起；点“纪要”展开，网页格式显示成文字，空段落不算填过', async () => {
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === '融资计划与风险')).toHaveLength(0)
    const toggle = renderer.root.findAll((node) => node.type === 'button' && textOf(node) === '纪要')
    expect(toggle).toHaveLength(1)
    await act(async () => { toggle[0]!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
    await flush()
    const notes = renderer.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === '融资计划与风险')
    expect(notes).toHaveLength(1)
    expect(textOf(notes[0]!)).toContain('创始人 82 年的')
    expect(textOf(notes[0]!)).not.toContain('<p>')
    expect(evalText('<p></p>')).toBe('')
  })

  it('还缺什么：没签协议、负责人没定、手机号没填，一条一条写清楚；都有的时候不出现这一段', async () => {
    const { renderer } = await mountProfile(rowsOf({ deals: [deal({ fa_signing_date: null, deal_owner: null, founder_contact: null })] , deal_call_reports: [report()] }))
    const missing = byClass(renderer, 'fa-cx-ov-missing')[0]
    expect(missing).toBeDefined()
    const text = textOf(missing!)
    expect(text).toContain('还没签协议')
    expect(text).toContain('负责人没定')
    expect(text).toContain('创始人的手机号没填')

    const full = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    expect(byClass(full.renderer, 'fa-cx-ov-missing')).toHaveLength(0)
  })

  it('已经结束的项目不再催签约和负责人', async () => {
    const { renderer } = await mountProfile(rowsOf({
      deals: [deal({ status: 'Pass', fa_signing_date: null, deal_owner: null })],
      deal_state_changes: [{ id: 'sc-1', deal_id: 'd1', from_status: '执行中', to_status: 'Pass', reason: null, actor_id: 'user-1', created_at: at(2) } as never],
    }))
    expect(byClass(renderer, 'fa-cx-ov-missing')).toHaveLength(0)
  })

  it('离职的人（in_directory 为 false）不进人员下拉框；已经选中的人照样显示、不出现在选项里', async () => {
    const { renderer } = await mountProfile(rowsOf({ deals: [deal({ deal_owner: 'user-3' })] }))
    const owner = renderer.root.findAll((node) => node.type === 'select' && node.props['aria-label'] === '负责人')
    expect(owner).toHaveLength(1)
    const optionNodes = owner[0]!.findAll((node) => node.type === 'option')
    const options = optionNodes.map((node) => textOf(node))
    // 留着的只有“当时选中的那一个”那一条（值等于陈曦），名单里不再有第二处
    const quit = optionNodes.filter((node) => textOf(node) === '陈曦')
    expect(quit).toHaveLength(1)
    expect(quit[0]!.props.value).toBe('user-3')
    expect(options.filter((text) => text === '陈曦')).toHaveLength(1)
    expect(options).toContain('李展萍')
    // 已选中的人靠“名单外的值”那条留着，页面上照常写出名字
    expect(textOf(renderer.root)).toContain('陈曦')
    expect(personKey(profiles[2]!)).toBe('user-3')
  })
})
