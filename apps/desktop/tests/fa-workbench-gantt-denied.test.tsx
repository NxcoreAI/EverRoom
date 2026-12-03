/**
 * 甘特图里保存被网关拦下（不是项目成员，报“权限不足”）时，报错画在点过的那一行下面。
 * 2026-11-28 用户在真实应用里点状态圆点：报错画在整张表的最下面，屏幕外面，看到的是“点了没反应”。
 * 测试环境没有 DOM，用的是 react-test-renderer。文字取自 faWorkbench.json（中文）和网关的报错原文。
 */
import TestRenderer, { act } from 'react-test-renderer'
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FA_DATA_ERROR_CODES,
  faDataErrorOf,
  faDataFailureMessage,
  type FaDataApi,
  type FaDeal,
  type FaDealProgress,
  type FaProfile,
  type FaResourceName,
  type FaRow,
} from '../src/shared/fa-data'
import type { FaSidebarView, FaTimelineEntry, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

// 名单和新建项目要读房间状态：这里给一个最小的状态仓。
vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { FALLBACK_WORK_ITEMS, type FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'

const ROOM = 'proj-xingxi'
const ITEMS = FALLBACK_WORK_ITEMS
// 执行中的项目：签约前三项收成一行，主体是后面十六项。
const PRE = ITEMS.slice(0, 3)
const BODY = ITEMS.slice(3)

/* ── 假数据 ── */

const profile = (id: string, userId: string, name: string): FaProfile => ({
  id, user_id: userId, chinese_name: name, english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400),
})
const deal: FaDeal = {
  id: 'd1', room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: null, track: ['企业服务'], funding_round: 'B轮', funding_amount: '2 亿',
  status: '执行中', highlights: null, founder: '程叙', founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['user-1'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null,
}
// 前十项做完，第十一项在做，其余没开始。每一项都已经有一行，所以点圆点走的是“改一条已有的记录”。
const progress: FaDealProgress[] = ITEMS.map((phase, index) => ({
  id: `d1:${phase}`, deal_id: 'd1', phase, started: index <= 10, started_at: index <= 10 ? at(-40) : null, ended: index < 10, ended_at: index < 10 ? at(-30) : null,
  not_applicable: false, created_by: null, created_at: at(50), updated_at: at(1), updated_by: null,
  planned_date: index === 10 ? '2026-12-03' : null, redo_at: null, redo_reason: null, not_applicable_reason: null,
}))
const rows: FaLibraryRows = {
  profiles: [profile('prof-1', 'user-1', '李展萍')], deals: [deal], deal_progress: progress, deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [],
  calendar_events: [], deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
} as unknown as FaLibraryRows

/** 主进程把网关的拒绝这样带给渲染层：文字前面带一个记号，里面是代码、说明和出错的列。 */
const DENIED = new Error(faDataFailureMessage({ code: 'forbidden', message: '权限不足', field: null }))

const sidebar = { pendingCount: 0, steps: [{ n: 11, name: ITEMS[10] ?? '', gate: null, enteredAt: at(0), days: 1 }], projects: [], institutions: [] } as unknown as FaSidebarView
const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }) as unknown as FaTodayView,
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] as FaTimelineEntry[] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

/* ── 工具 ── */

const renderers: ReactTestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
type Node = ReactTestInstance
const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const byClass = (renderer: ReactTestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))
async function fire(node: Node | undefined, what: string, run: () => void): Promise<void> {
  expect(node, `找不到${what}`).toBeDefined()
  await act(async () => { run() })
  await flush()
}

/** 画出一个执行中项目的“进展”。deny 给出一个错误时，网关用它拦下对工作项的每一次修改；给 null 就放行。 */
async function mountGantt(deny: () => Error | null) {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  const update = vi.fn(async <K extends FaResourceName>(resource: K, id: string, fields: object) => {
    const failure = resource === 'deal_progress' ? deny() : null
    if (failure) throw failure
    return { ...progress.find((row) => row.id === id), ...fields } as unknown as FaRow<K>
  })
  const api = {
    list: async <K extends FaResourceName>(resource: K) => ({ items: ((rows[resource] ?? []) as FaRow<K>[]).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(), update, remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  } as unknown as FaDataApi
  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaOwnershipProvider>
      <FaWorkbenchProvider client={client} data={api}>
        <FaProjectContent
          roomId={ROOM} title="星析科技" legacyView={null} steps={sidebar.steps} timeline={null}
          pendingItems={[]} block="progress" jump={null}
          onOpenInstitution={vi.fn()} onOpenDocument={vi.fn()} onConfirm={async () => true} onReject={async () => true} onSettle={async () => true}
          confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={vi.fn()}
        />
      </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, update }
}

const ganttOf = (renderer: ReactTestRenderer): Node => byClass(renderer, 'fa-gantt')[0]!
const rowNodes = (renderer: ReactTestRenderer): Node[] => byClass(renderer, 'fa-gantt-row')
/** 一行里五个圆点，先后是未开始、进行中、重做中、已完成、不适用。 */
const dots = (row: Node): Node[] => row.findAll((node) => node.type === 'button' && typeof node.props['aria-pressed'] === 'boolean')
const pressed = (row: Node): boolean[] => dots(row).map((dot) => dot.props['aria-pressed'] === true)
const rowOfNote = (note: Node): Node | undefined => note.parent!.children
  .find((child): child is Node => typeof child !== 'string' && child.props.className === 'fa-gantt-row')
/** 画出来的报错：每一项是“它在哪一行下面”和文字。不在任何一行下面的记作“表尾”。 */
const failNotes = (renderer: ReactTestRenderer): string[] => byClass(renderer, 'fa-gantt-fail').map((note) => `${rowOfNote(note)?.props['data-phase'] ?? '表尾'}=${textOf(note)}`)
/** 表尾的报错：直接挂在整张表最后，是它最后一个孩子。 */
const tailNotes = (renderer: ReactTestRenderer): string[] => byClass(renderer, 'fa-gantt-fail')
  .filter((note) => !rowOfNote(note) && ganttOf(renderer).children[ganttOf(renderer).children.length - 1] === note)
  .map(textOf)
const foldButton = (renderer: ReactTestRenderer): Node | undefined => byClass(renderer, 'fa-gantt-fold')[0]

describe('甘特图：签约前的工作收成一行，放在表头上方', () => {
  it('收起的时候这一行在表头上面；点开以后行在表头下面，点收起又回到表头上面', async () => {
    const { renderer } = await mountGantt(() => DENIED)
    const gantt = byClass(renderer, 'fa-gantt')[0]!
    const kinds = () => gantt.children.filter((child): child is Node => typeof child !== 'string')
      .map((child) => (typeof child.props.className === 'string' && child.props.className.includes('fa-gantt-head') ? 'head'
        : typeof child.props.className === 'string' && child.props.className.includes('fa-gantt-fold') ? 'fold'
          : child.props.className === 'fa-gantt-block' ? 'row' : 'other'))
    const at = kinds()
    expect(at[0]).toBe('fold')
    expect(at[1]).toBe('head')
    // 点开：行排在表头下面，收起的那一行还在表头上面（文字换成“签约前的工作”）。
    await fire(foldButton(renderer), '签约前的工作', () => { foldButton(renderer)!.props.onClick() })
    const open = kinds()
    expect(open[0]).toBe('fold')
    expect(open[1]).toBe('head')
    expect(open.slice(2, 2 + 3)).toEqual(['row', 'row', 'row'])
    expect(rowNodes(renderer).slice(0, 3).map((row) => row.props['data-phase'])).toEqual(PRE)
  })
})

describe('甘特图：保存被拦下时报错画在点过的那一行下面', () => {
  it('点“进行中”被拦下：报错就在这一行下面，写着“权限不足”；表尾没有；圆点还是未开始', async () => {
    const { renderer, update } = await mountGantt(() => DENIED)
    expect(rowNodes(renderer).map((row) => row.props['data-phase'])).toEqual(BODY)
    const row = rowNodes(renderer)[10]!
    expect(row.props['data-phase']).toBe(ITEMS[13])
    expect(pressed(row)).toEqual([true, false, false, false, false])
    await fire(dots(row)[1], '进行中的圆点', () => { dots(row)[1]!.props.onClick() })
    expect(update).toHaveBeenCalledTimes(1)
    expect(failNotes(renderer)).toEqual([`${ITEMS[13]}=权限不足`])
    expect(tailNotes(renderer)).toEqual([])
    expect(pressed(rowNodes(renderer)[10]!)).toEqual([true, false, false, false, false])
  })

  it('再点另一行：报错跟着挪到那一行，全程只有一条', async () => {
    const { renderer } = await mountGantt(() => DENIED)
    await fire(dots(rowNodes(renderer)[10]!)[1], '第一行的圆点', () => { dots(rowNodes(renderer)[10]!)[1]!.props.onClick() })
    await fire(dots(rowNodes(renderer)[13]!)[3], '第二行的圆点', () => { dots(rowNodes(renderer)[13]!)[3]!.props.onClick() })
    expect(failNotes(renderer)).toEqual([`${ITEMS[16]}=权限不足`])
    expect(tailNotes(renderer)).toEqual([])
  })

  it('网关别的报错也画在点过的那一行下面，文字照网关的原话', async () => {
    const other = new Error(faDataFailureMessage({ code: 'rule_blocked', message: '先把立项评估补齐', field: 'deal_progress' }))
    const { renderer } = await mountGantt(() => other)
    await fire(dots(rowNodes(renderer)[11]!)[1], '圆点', () => { dots(rowNodes(renderer)[11]!)[1]!.props.onClick() })
    expect(failNotes(renderer)).toEqual([`${ITEMS[14]}=先把立项评估补齐`])
  })

  it('改计划完成日被拦下：报错在日期框下面', async () => {
    const { renderer } = await mountGantt(() => DENIED)
    // 未开始、进行中、重做中能改计划日。
    const row = rowNodes(renderer)[10]!
    const plan = row.findAll((node) => node.type === 'button' && typeof node.props.className === 'string' && node.props.className.includes('fa-gantt-plan'))[0]
    await fire(plan, '计划日', () => { plan!.props.onClick() })
    const block = row.parent!
    expect(textOf(block)).toContain('计划完成日')
    const save = block.findAll((node) => node.type === 'button').find((node) => textOf(node) === '保存')
    await fire(save, '保存', () => { save!.props.onClick({ currentTarget: { parentElement: { querySelector: () => ({ value: '2026-12-10' }) } } }) })
    expect(failNotes(renderer)).toEqual([`${ITEMS[13]}=权限不足`])
    expect(tailNotes(renderer)).toEqual([])
  })

  it('填“为什么重做”时被拦下：报错在原因框下面，原因还在；取消只收起原因框', async () => {
    const { renderer } = await mountGantt(() => DENIED)
    const row = rowNodes(renderer)[12]!
    await fire(dots(row)[2], '重做中的圆点', () => { dots(row)[2]!.props.onClick() })
    let block = rowNodes(renderer)[12]!.parent!
    expect(textOf(block)).toContain('为什么重做')
    const input = block.findAll((node) => node.type === 'input')[0]
    await fire(input, '原因框', () => { input!.props.onChange({ currentTarget: { value: '数据包要重做' } }) })
    block = rowNodes(renderer)[12]!.parent!
    const save = block.findAll((node) => node.type === 'button').find((node) => textOf(node) === '保存')
    await fire(save, '保存', () => { save!.props.onClick() })
    expect(failNotes(renderer)).toEqual([`${ITEMS[15]}=权限不足`])
    block = rowNodes(renderer)[12]!.parent!
    // 报错排在原因框后面；写了一半的原因还在。
    expect(textOf(block)).toContain('为什么重做')
    expect(block.findAll((node) => node.type === 'input')[0]!.props.value).toBe('数据包要重做')
    const note = byClass(renderer, 'fa-gantt-fail')[0]!
    expect(block.children[block.children.length - 1]).toBe(note)
    const cancel = block.findAll((node) => node.type === 'button').find((node) => textOf(node) === '取消')
    await fire(cancel, '取消', () => { cancel!.props.onClick() })
    // 取消只收起原因框，报错留着。
    block = rowNodes(renderer)[12]!.parent!
    expect(textOf(block)).not.toContain('为什么重做')
    expect(failNotes(renderer)).toEqual([`${ITEMS[15]}=权限不足`])
  })

  it('签约前那一组里的行：报错画在那一组的行下面；把这一组收起来以后，报错退到表尾', async () => {
    const { renderer } = await mountGantt(() => DENIED)
    expect(foldButton(renderer)).toBeDefined()
    await fire(foldButton(renderer), '签约前的工作', () => { foldButton(renderer)!.props.onClick() })
    const expanded = rowNodes(renderer)
    expect(expanded.map((row) => row.props['data-phase'])).toEqual([...PRE, ...BODY])
    // 签约前三项都做完了。
    expect(pressed(expanded[1]!)).toEqual([false, false, false, true, false])
    // 点“进行中”：这一种直接写。做完的项点“未开始”会先问为什么重做，不写，见甘特图的走查
    await fire(dots(expanded[1]!)[1], '那一组里第二行“进行中”的圆点', () => { dots(expanded[1]!)[1]!.props.onClick() })
    expect(failNotes(renderer)).toEqual([`${ITEMS[1]}=权限不足`])
    expect(rowOfNote(byClass(renderer, 'fa-gantt-fail')[0]!)).toBe(expanded[1])
    await fire(foldButton(renderer), '收起签约前的工作', () => { foldButton(renderer)!.props.onClick() })
    expect(rowNodes(renderer).map((row) => row.props['data-phase'])).toEqual(BODY)
    expect(failNotes(renderer)).toEqual(['表尾=权限不足'])
    expect(tailNotes(renderer)).toEqual(['权限不足'])

    // 再点开：报错回到那一组的行下面，表尾没有。
    await fire(foldButton(renderer), '再点开签约前的工作', () => { foldButton(renderer)!.props.onClick() })
    expect(rowNodes(renderer).map((row) => row.props['data-phase'])).toEqual([...PRE, ...BODY])
    expect(failNotes(renderer)).toEqual([`${ITEMS[1]}=权限不足`])
    expect(tailNotes(renderer)).toEqual([])
  })

  it('被拦下以后有了权限，再点一次：报错没有了', async () => {
    let denied: Error | null = DENIED
    const { renderer } = await mountGantt(() => denied)
    await fire(dots(rowNodes(renderer)[10]!)[1], '圆点', () => { dots(rowNodes(renderer)[10]!)[1]!.props.onClick() })
    expect(failNotes(renderer)).toEqual([`${ITEMS[13]}=权限不足`])
    denied = null
    await fire(dots(rowNodes(renderer)[10]!)[1], '圆点', () => { dots(rowNodes(renderer)[10]!)[1]!.props.onClick() })
    expect(failNotes(renderer)).toEqual([])
    expect(tailNotes(renderer)).toEqual([])
    expect(byClass(renderer, 'fa-cx-err')).toHaveLength(0)
  })

  it('“权限不足”是一个单独的错误码：桌面端认得它，界面能从抛出的错误里取回代码和原话', () => {
    expect(FA_DATA_ERROR_CODES).toContain('forbidden')
    expect(faDataErrorOf(DENIED)).toEqual({ code: 'forbidden', message: '权限不足', field: null })
  })
})
