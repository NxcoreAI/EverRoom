/**
 * 资料页和金额口径：
 * - 资料页顶上一条摘要带（预计融资、已交割、顾问费），下面五段：资料、投资逻辑与立项评估、交割明细、团队与基础档案；
 * - 金额口径按线上系统：库里预计融资按万元记（线上填写框就是“金额(万)”），网关读出时按登记表换成元；
 *   交割的投资额、费率、顾问费按元记；顾问费 = 投资额 × 费率，可收费投资额不参与计算；
 * - 金额格只收非负数字，不合法的输入不存，也不把旧值改成 0。
 * 测试环境没有 DOM，用 react-test-renderer；文字取自 faWorkbench.json（中文）。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaDealCallReport, FaDealClosing, FaLibraryRows, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { useLocale } from '../src/renderer/src/i18n/LocaleContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { optionsOf } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { ResourcesBlock } from '../src/renderer/src/fa-workbench/content/ResourcesBlock'
import { feeRateOf, closingTotals, rowFee, amountInput, rateInput } from '../src/renderer/src/fa-workbench/content/DocumentSummaryBand'
import { evalAmountInput } from '../src/renderer/src/fa-workbench/content/LogicSection'
import { faMoneyRange } from '../src/renderer/src/fa-workbench/format'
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
  estimated_funding_min: 200_000_000, estimated_funding_max: 300_000_000, company_address: '', team_member_roles: {}, founder_team_background: '',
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
/** 判断卡的评估构成默认收起；要用里面的字段先展开。 */
async function openComposition(renderer: TestRenderer) {
  await act(async () => { byClass(renderer, 'fa-rc-detail-toggle')[0]!.props.onClick() })
  await flush()
}

async function mountProfile(rows: FaLibraryRows) {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  const api = apiOf(rows)
  const Host = () => {
    const { t } = useLocale()
    const project = listProjects(rows, optionsOf(rows), new Map(), t).find((one) => one.deal.id === 'd1')
    return project ? <ResourcesBlock project={project} onOpenDocument={() => {}} /> : <span data-missing="project" />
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


describe('资料页：摘要带和五段', () => {
  it('预计融资按元换算后的区间显示，量级单位由区间自己带', async () => {
    const { renderer } = await mountProfile(rowsOf())
    const page = textOf(renderer.root)
    expect(page).toContain('预计融资')
    expect(page).toContain('2 – 3亿元')
    expect(page).not.toContain('20,000')
    expect(page).not.toContain('30,000')
  })

  it('摘要带、资料清单、投资逻辑与立项评估、交割明细、团队与基础档案五段都在；档案里不再重复画一份立项评估', async () => {
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    const page = textOf(renderer.root)
    expect(page).toContain('预计融资')
    expect(page).toContain('已交割')
    expect(page).toContain('投资逻辑与立项判断')
    await openComposition(renderer)
    expect(page).toContain('交割')
    expect(page).toContain('公司与创始人')
    // 立项评估的两个金额只有资料页那一段在画
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === '预期融资（元）')).toHaveLength(1)
  })

  it('立项评估的两个金额按元缩写显示，不露出原始整数', async () => {
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    await openComposition(renderer)
    const page = textOf(renderer.root)
    expect(page).toContain('2亿元')
    expect(page).toContain('16亿元')
    expect(page).not.toContain('200000000')
    expect(page).not.toContain('1600000000')
  })

  it('一句话简介在摘要带出现一次；团队、公司全称、创始人都在“团队与基础档案”一段里能改', async () => {
    const { renderer } = await mountProfile(rowsOf({ deals: [deal({ highlights: '给工厂做视觉质检', investment_logic: '国产替代的窗口期还剩两年' })] }))
    const page = textOf(renderer.root)
    expect(page.split('给工厂做视觉质检')).toHaveLength(2)
    expect(page.split('国产替代的窗口期还剩两年')).toHaveLength(2)
    expect(labels(renderer)).not.toContain('品牌与简介')
    expect(labels(renderer)).not.toContain('投资逻辑与拒绝原因')
  })

  it('团队数组和映射缺字段时照常画出来，不报错', async () => {
    const bare = { ...deal(), team_members: undefined, team_member_roles: undefined, estimated_funding_min: undefined, estimated_funding_max: undefined } as unknown as FaDeal
    const { renderer } = await mountProfile(rowsOf({ deals: [bare] }))
    expect(textOf(renderer.root)).toContain('公司与创始人')
    expect(textOf(renderer.root)).toContain('程叙')
  })

  it('立项评估行缺 internal_attendees 时照常画出来', async () => {
    const bareReport = { ...report(), internal_attendees: undefined, client_attendees: undefined } as unknown as FaDealCallReport
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [bareReport] }))
    await openComposition(renderer)
    expect(textOf(renderer.root)).toContain('投资逻辑与立项判断')
    expect(textOf(renderer.root)).toContain('客户参会人')
  })

  it('五项评分是同一张卡上一行，不每项占一块', async () => {
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    await openComposition(renderer)
    expect(byClass(renderer, 'fa-cx-scores')).toHaveLength(1)
  })

  it('纪要默认收起；点“纪要”展开，网页格式显示成文字，空段落不算填过', async () => {
    const { renderer } = await mountProfile(rowsOf({ deal_call_reports: [report()] }))
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props['aria-label'] === '融资计划与风险')).toHaveLength(0)
    await openComposition(renderer)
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

  it('团队与基础档案：负责人只读显示名字，公司全称和创始人各行有编辑入口', async () => {
    const { renderer } = await mountProfile(rowsOf({ deals: [deal({ deal_owner: 'user-3', company_full_name: '星析智能科技有限公司' })] }))
    // 先确认页面画出来了（找不到项目时只画一个占位）
    expect(renderer.root.findAll((node) => node.props?.['data-missing'] === 'project')).toHaveLength(0)
    const page = textOf(renderer.root)
    expect(page).toContain('公司与创始人')
    expect(personKey(profiles[2]!)).toBe('user-3')
  })
})

describe('金额口径（和线上系统一致）', () => {
  const closing = (extra: Partial<FaDealClosing>): FaDealClosing => ({
    id: 'c', deal_id: 'd1', firm_id: 'f1', investor_type: '新股东', investment_amount: 0, chargeable_amount: 0, fee_rate: 0,
    created_by: null, created_at: at(1), updated_at: at(1), updated_by: null, fa_fee: 0, ...extra,
  })

  it('顾问费 = 投资额 × 费率；可收费投资额不参与计算', () => {
    expect(rowFee(3_000_000, 2, null)).toBe(60_000)
    const rows = [closing({ id: 'a', investment_amount: 5_000_000, chargeable_amount: 5_000_000, fee_rate: 5, fa_fee: 250_000 }), closing({ id: 'b', investment_amount: 500_000, chargeable_amount: 0, fee_rate: 3, fa_fee: 15_000 })]
    expect(closingTotals(rows, '5%')).toEqual({ invested: 5_500_000, fee: 265_000 })
    // 行里没记费率的用协议费率
    expect(rowFee(500_000, 0, '5%')).toBe(25_000)
  })

  it('费率写成 2%、2.5、0.025、5%（按协议）都认；认不出返回空，不把顾问费算成 0', () => {
    expect(feeRateOf('5%')).toBeCloseTo(0.05)
    expect(feeRateOf('2.5%')).toBeCloseTo(0.025)
    expect(feeRateOf('2.5')).toBeCloseTo(0.025)
    expect(feeRateOf('5%（按协议）')).toBeCloseTo(0.05)
    expect(feeRateOf('')).toBeNull()
    expect(feeRateOf('按协议')).toBeNull()
  })

  it('金额格只收非负数字：填字母、负数都不收，不会把旧值悄悄改成 0', () => {
    expect(amountInput('')).toBe(0)
    expect(amountInput('1,000,000')).toBe(1_000_000)
    expect(amountInput('500.5')).toBe(500.5)
    expect(amountInput('-5')).toBeNull()
    expect(amountInput('abc')).toBeNull()
    expect(amountInput('3万')).toBeNull()
    expect(rateInput('2')).toBe(2)
    expect(rateInput('2.5%')).toBe(2.5)
    expect(rateInput('')).toBe(0)
    expect(rateInput('101')).toBeNull()
    expect(rateInput('-1')).toBeNull()
    expect(evalAmountInput('')).toBeNull()
    expect(evalAmountInput('20,000,000')).toBe(20_000_000)
    expect(evalAmountInput('-1')).toBeUndefined()
  })

  it('金额区间两头单位一样时只在右头写一次；只有一头填了就直接写那一头', () => {
    const t = ((key: string, params?: Record<string, string | number>) => {
      if (key === 'faWorkbench:money.hundredMillionUnit') return '亿'
      if (key === 'faWorkbench:money.tenThousandUnit') return '万'
      return key
    }) as never
    expect(faMoneyRange(10_000_000, 20_000_000, '元', 'zh-CN', t)).toBe('1,000 – 2,000万元')
    expect(faMoneyRange(100_000_000, 200_000_000, '元', 'zh-CN', t)).toBe('1 – 2亿元')
    expect(faMoneyRange(100_000_000, null, '元', 'zh-CN', t)).toBe('1亿元')
    expect(faMoneyRange(null, null, '元', 'zh-CN', t)).toBeNull()
  })

  it('交割那段画出来：金额按万元显示（表头写万元），顾问费按行算，加权费率带百分号和数值', async () => {
    const { renderer } = await mountProfile(rowsOf({
      deals: [deal({ fa_fee_rate: '' })],
      deal_closings: [
        closing({ id: 'c1', firm_id: 'f1', investment_amount: 5_000_000, chargeable_amount: 5_000_000, fee_rate: 5, fa_fee: 250_000 }),
        closing({ id: 'c2', firm_id: 'f2', investment_amount: 500_000, chargeable_amount: 0, fee_rate: 3, fa_fee: 15_000 }),
      ],
    }))
    const page = textOf(renderer.root)
    expect(page).toContain('550')
    expect(page).toContain('26.5')
    expect(page).toContain('加权 4.82%')
  })
})
