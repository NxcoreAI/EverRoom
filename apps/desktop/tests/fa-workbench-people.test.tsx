/**
 * 人在各张表里记的是登录账号的编号（user_id），和同事表那一行的编号（id）不是一个。线上版选人的下拉存的就是前者。
 * 2026-11-28 用户指出应用里很多地方把人显示成编号：导入进来的数据按登录账号的编号记人，界面只按同事表的编号找。
 * 这一组查：两种编号都认得出人；认不出时不把编号原样显示；选人时存进去的是登录账号的编号。
 * 测试环境没有 DOM，用的是 react-test-renderer。文字取自 faWorkbench.json（中文），所以断言里写的是中文。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaCalendarEvent, FaDataApi, FaDeal, FaDealCallReport, FaDealTodo, FaLibraryRows, FaProfile, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { useLocale } from '../src/renderer/src/i18n/LocaleContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { isPerson, meKey, optionsOf, personKey, personName } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { ProfileBlock } from '../src/renderer/src/fa-workbench/content/ProfileBlock'
import { eventsOf } from '../src/renderer/src/fa-workbench/content/general/calendarModel'

/* ── 假数据：同事表那一行的编号（prof-）和登录账号的编号（user-）故意写得不一样 ── */

const profile = (id: string, userId: string, name: string, extra: Partial<FaProfile> = {}): FaProfile => ({
  id, user_id: userId, chinese_name: name, english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400), ...extra,
})
const profiles = [
  profile('prof-1', 'user-1', '李展萍'),
  profile('prof-2', 'user-2', '周岚', { title: '副总裁' }),
  profile('prof-3', 'user-3', '陈曦'),
]
const deal = (id: string, extra: Partial<FaDeal> = {}): FaDeal => ({
  id, room_id: `room-${id}`, short_name: id, project_code: null, company_full_name: null, track: [], funding_round: null, funding_amount: null,
  status: '执行中', highlights: null, founder: null, founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-2', internal_source: 'user-2', external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['user-1', 'user-2'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: { 'user-2': '负责人' }, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})
const report = (dealId: string, extra: Partial<FaDealCallReport> = {}): FaDealCallReport => ({
  id: `report-${dealId}`, deal_id: dealId, meeting_date: '2026-11-20', client_attendees: '沈屿', internal_attendees: ['user-2'],
  expected_funding_currency: null, expected_funding_amount: null, expected_valuation_currency: null, expected_valuation_amount: null, competing_fa: '',
  score_industry: null, score_team: null, score_competitiveness: null, score_financials: null, score_valuation: null,
  score_industry_na: false, score_team_na: false, score_competitiveness_na: false, score_financials_na: false, score_valuation_na: false,
  meeting_notes: '', team_background: '', business_details: '', funding_history_expectation: '', other_notes: '', core_shareholders: [],
  created_by: 'user-1', created_at: at(20), updated_at: at(1), updated_by: null, ...extra,
} as FaDealCallReport)
const event = (id: string, dealId: string | null, extra: Partial<FaCalendarEvent> = {}): FaCalendarEvent => ({
  id, deal_id: dealId, is_custom: true, custom_meeting_name: null, meeting_type: '其他', meeting_name: id, start_time: at(0, 9), end_time: at(0, 10),
  location_type: '线上', location_address: null, attendees: ['user-1'], created_by: 'user-1', created_at: at(5), updated_at: at(5),
  firm_id: null, contact_id: null, notes: '', updated_by: null, ...extra,
})
const todo = (id: string, dealId: string, extra: Partial<FaDealTodo> = {}): FaDealTodo => ({
  id, deal_id: dealId, title: id, description: '', deadline: at(0, 18), assignees: ['user-1'], created_by: 'user-1', calendar_event_id: null,
  created_at: at(3), updated_at: at(1), completed: false, completed_at: null, updated_by: null, ...extra,
})

const rowsOf = (deals: FaDeal[], reports: FaDealCallReport[] = []): FaLibraryRows => ({
  profiles, deals, deal_call_reports: reports, deal_todos: [], calendar_events: [], deal_progress: [], deal_tracklog: [], deal_state_changes: [], custom_options: [], track_categories: [],
} as unknown as FaLibraryRows)

/** 一份假接口：数据放在内存里，写入照网关的做法返回整行，并记下调用。 */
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

const workbenchClient: FaWorkbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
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
const labelled = (renderer: TestRenderer, label: string): Node | undefined =>
  renderer.root.findAll((node) => node.type === 'select' || node.type === 'button').find((node) => node.props['aria-label'] === label || textOf(node) === label)
async function choose(renderer: TestRenderer, label: string, value: string): Promise<void> {
  const node = labelled(renderer, label)
  expect(node, `找不到下拉框：${label}`).toBeDefined()
  await act(async () => { node!.props.onChange({ currentTarget: { value } }) })
  await flush()
}
async function press(renderer: TestRenderer, label: string): Promise<void> {
  const node = renderer.root.findAll((node) => node.type === 'button').find((node) => textOf(node) === label)
  expect(node, `找不到按钮：${label}`).toBeDefined()
  await act(async () => { node!.props.onClick({ stopPropagation: vi.fn(), preventDefault: vi.fn() }) })
  await flush()
}

/** 用页面上的翻译函数把几个编号翻成称呼：画在一个小组件里，再把文字读出来。 */
function namesOf(rows: FaLibraryRows | null, ids: Array<string | null | undefined>): string[] {
  const Names = () => {
    const { t } = useLocale()
    return <>{ids.map((id, index) => <span key={index}>{personName(rows, id, t)}</span>)}</>
  }
  const renderer = TestRenderer.create(<Names />)
  const out = renderer.root.findAll((node) => node.type === 'span').map((node) => textOf(node))
  act(() => { renderer.unmount() })
  return out
}

/** 画出一个项目的档案块。名单里的那一项和页面一样算出来（翻译函数也从页面上拿）。 */
async function mountProfile(rows: FaLibraryRows, dealId: string) {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), setTimeout, clearTimeout })
  const api = apiOf(rows)
  const Host = () => {
    const { t } = useLocale()
    const project = listProjects(rows, optionsOf(rows), new Map(), t).find((one) => one.deal.id === dealId)
    return project ? <ProfileBlock project={project} /> : <span data-missing="project" />
  }
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<FaWorkbenchProvider client={workbenchClient} data={api}><Host /></FaWorkbenchProvider>)
  })
  await flush()
  expect(renderer.root.findAll((node) => node.props['data-missing'] === 'project')).toHaveLength(0)
  renderers.push(renderer)
  return { renderer, api }
}

const UUID = '6f1c2b3a-9d4e-4a7b-8c1f-0123456789ab'

describe('认人：两种编号都认，认不出不显示编号', () => {
  it('按同事表的编号和按登录账号的编号都找得到人；没登记的一串编号写“未登记的同事”，手写的名字照原样写', () => {
    const rows = { profiles } as unknown as FaLibraryRows
    expect(namesOf(rows, ['user-2', 'prof-2', UUID, UUID.toUpperCase(), '王铭转介', '', null])).toEqual(['周岚', '周岚', '未登记的同事', '未登记的同事', '王铭转介', '', ''])
    expect(namesOf(null, [UUID])).toEqual(['未登记的同事'])
    // 线上库没填的人记成一位字符 N（真实库里 34 个项目的负责人是这样）：当成没填
    expect(namesOf(rows, ['N'])).toEqual([''])
    expect([isPerson('N'), isPerson(''), isPerson(null), isPerson(undefined), isPerson('user-2'), isPerson(UUID)]).toEqual([false, false, false, false, true, true])
  })

  it('没填姓名的同事：本机的当前用户写“我”，别人写职级；选人时存的是登录账号的编号', () => {
    const rows = {
      profiles: [profile('prof-1', 'user-1', ''), profile('prof-2', 'user-2', '', { title: '分析师' }), profile('prof-3', 'user-3', '')],
    } as unknown as FaLibraryRows
    expect(namesOf(rows, ['user-1', 'user-2', 'user-3'])).toEqual(['我', '分析师', '团队成员'])
    expect(personKey(rows.profiles[1])).toBe('user-2')
    expect(meKey(rows)).toBe('user-1')
    expect(meKey(null)).toBeNull()
  })
})

describe('日历：判断“是不是我的项目”时，两种编号都比', () => {
  it('团队里记的是登录账号的编号、或者记的是同事表的编号，都算我参与的；别人一个人占着的项目不算', () => {
    const rows = {
      profiles,
      deals: [
        deal('d-by-user', { team_members: ['user-1'] }),
        deal('d-by-row', { team_members: ['prof-1'], deal_owner: 'user-3' }),
        deal('d-theirs', { team_members: ['user-2'], deal_owner: 'user-2', created_by: 'user-2' }),
      ],
      deal_todos: [
        todo('t-mine', 'd-theirs', { calendar_event_id: 'e-todo-mine' }),
        todo('t-theirs', 'd-theirs', { calendar_event_id: 'e-todo-theirs', assignees: ['user-2'] }),
      ],
      calendar_events: [
        event('e-by-user', 'd-by-user'),
        event('e-by-row', 'd-by-row'),
        event('e-theirs', 'd-theirs'),
        event('e-mine', null),
        event('e-todo-mine', 'd-theirs', { meeting_type: '内部会议' }),
        event('e-todo-theirs', 'd-theirs', { meeting_type: '内部会议' }),
      ],
    } as unknown as FaLibraryRows
    const seen = eventsOf(rows).map((one) => one.id).sort()
    expect(seen).toEqual(['e-by-row', 'e-by-user', 'e-mine', 'e-todo-mine'])
  })
})

describe('档案：负责人、内部来源、团队、通话报告的参会人', () => {
  it('负责人是线上库的占位 N（真实库里 34 个项目是这样）：当成没填，下拉框是“—”，页面上不出现 N；选一个人就存上', async () => {
    const rows = rowsOf([deal('d-1', { deal_owner: 'N', internal_source: 'N', team_members: ['user-1'] })])
    const { renderer, api } = await mountProfile(rows, 'd-1')
    const select = (label: string) => renderer.root.findAll((node) => node.type === 'select').find((node) => node.props['aria-label'] === label)!
    expect(select('负责人').props.value).toBe('')
    expect(select('内部是谁带来的').props.value).toBe('')
    expect(select('负责人').findAll((node) => node.type === 'option').some((node) => node.props.value === 'N')).toBe(false)
    expect(textOf(renderer.root)).not.toMatch(/(?<![A-Za-z])N(?![A-Za-z])/u)
    await choose(renderer, '负责人', 'user-3')
    expect(api.update.mock.calls[0]?.slice(1, 3)).toEqual(['d-1', { deal_owner: 'user-3' }])
  })

  it('页面上写的是名字；下拉框里存的是登录账号的编号；负责人不在名单里时也照“未登记的同事”列出来', async () => {
    const rows = rowsOf([deal('d-1'), deal('d-2', { deal_owner: UUID, internal_source: null, team_members: ['user-3'] })])
    const { renderer } = await mountProfile(rows, 'd-2')
    const text = textOf(renderer.root)
    expect(text).toContain('未登记的同事')
    expect(text).toContain('陈曦')
    expect(text).not.toContain(UUID)
    const owner = renderer.root.findAll((node) => node.type === 'select').find((node) => node.props['aria-label'] === '负责人')!
    expect(owner.props.value).toBe(UUID)
    expect(owner.findAll((node) => node.type === 'option').map((node) => node.props.value)).toEqual(['', UUID, 'user-1', 'user-2', 'user-3'])
  })

  it('加一位同事：存进团队的是那个人的登录账号的编号；在下拉框里选到“—”什么都不加', async () => {
    const rows = rowsOf([deal('d-1', { team_members: ['user-1'], team_member_roles: { 'user-1': '团队成员' } })])
    const { renderer, api } = await mountProfile(rows, 'd-1')
    await choose(renderer, '加一位同事', '')
    expect(api.update).not.toHaveBeenCalled()
    await choose(renderer, '加一位同事', 'user-3')
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(api.update.mock.calls[0]?.slice(0, 3)).toEqual(['deals', 'd-1', { team_members: ['user-1', 'user-3'], team_member_roles: { 'user-1': '团队成员', 'user-3': '团队成员' } }])
  })

  it('换负责人、换内部来源：存的也是登录账号的编号；选“—”是清空', async () => {
    const rows = rowsOf([deal('d-1')])
    const { renderer, api } = await mountProfile(rows, 'd-1')
    await choose(renderer, '负责人', 'user-3')
    await choose(renderer, '内部是谁带来的', 'user-1')
    await choose(renderer, '内部是谁带来的', '')
    expect(api.update.mock.calls.map((call) => call.slice(1, 3))).toEqual([['d-1', { deal_owner: 'user-3' }], ['d-1', { internal_source: 'user-1' }], ['d-1', { internal_source: null }]])
  })

  it('通话报告的参会人：写的是名字；加一个人、移除一个人，存的都是登录账号的编号', async () => {
    const rows = rowsOf([deal('d-1')], [report('d-1')])
    const { renderer, api } = await mountProfile(rows, 'd-1')
    expect(textOf(renderer.root)).toContain('周岚')
    await choose(renderer, '加一位参会人', 'user-1')
    expect(api.update.mock.calls[0]?.slice(0, 3)).toEqual(['deal_call_reports', 'report-d-1', { internal_attendees: ['user-2', 'user-1'] }])
    await press(renderer, '移除 周岚')
    expect(api.update.mock.calls[1]?.slice(0, 3)).toEqual(['deal_call_reports', 'report-d-1', { internal_attendees: ['user-1'] }])
  })
})
