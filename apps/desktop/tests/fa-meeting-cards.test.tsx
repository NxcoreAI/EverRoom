/**
 * A1「概览下一步转待办」和 A3「会议记录提权」的界面行为：
 * 概览的下一步旁边能当场建成待办；确认后的会议在最上面，卡片给标题、日期、参会人、待办数；
 * 动态页把会议记录提到最上面；进展页「等你确认」旁边有「最近会议」入口。
 * 用的是 react-test-renderer（测试环境没有 DOM）。数据都假造，文字取自 faWorkbench.json（中文）。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaMeetingApi, FaMeetingProjectEntry } from '../src/shared/fa-meeting'
import type { FaInboxItemView, FaProjectSummaryView, FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

// 测试环境没有完整的服务器渲染：会议卡的状态胶囊要读 i18n 的当前语言，给它一个语言和一份最小的 window / document。
import i18n from '../src/renderer/src/i18n/i18next'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { LocaleProvider } from '../src/renderer/src/i18n/LocaleContext'

const ROOM = 'proj-xingxi'
const DEAL = 'deal-xingxi'

const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: DEAL, room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: '北京星析科技有限公司', track: ['企业服务'], funding_round: 'B轮', funding_amount: '2 亿',
  status: '执行中', highlights: null, founder: '程叙', founder_contact: null, created_by: 'p-lizp', created_at: at(60), updated_at: at(1),
  deal_owner: 'p-lizp', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['p-lizp'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: 1e8, estimated_funding_max: 2e8, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '做工业视觉检测。', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})

const profile = { id: 'p-lizp', user_id: 'p-lizp', chinese_name: '李展萍', english_name: 'Z.', title: '副总裁', joined_at: null, in_directory: true, created_at: at(400), updated_at: at(400) }

const summary = (extra: Partial<FaProjectSummaryView> = {}): FaProjectSummaryView => ({
  overview: '做工业视觉检测，客户是锂电和光伏产线。',
  status: '在跟澜峰资本等几家机构，还没有拿到 TS。',
  nextSteps: ['补齐数据室清单，发给澜峰资本', '要约一次管理层访谈'],
  note: '',
  generatedAt: at(0, 8),
  stale: false,
  ...extra,
})

/** 一场确认过的会：产生两条待办，摘要齐全。 */
const confirmedEntry = (extra: Partial<FaMeetingProjectEntry> = {}): FaMeetingProjectEntry => ({
  kind: 'record',
  id: 'rec-1',
  title: '澜峰资本 · 二次会议',
  at: at(1, 10),
  provider: 'tencent-meeting',
  state: 'confirmed',
  documentId: 'doc-rec-1',
  eventId: 'meet-1',
  inboxItemId: null,
  inboxStatus: 'confirmed',
  error: null,
  minutes: ['对方对企业服务方向有兴趣', '对方要求说明去年毛利率口径'],
  participants: ['王珉', '周律', '李岸', '顾言', '孙牧'],
  todoCount: 2,
  todoIds: ['todo-a', 'todo-b'],
  summary: {
    minutes: ['对方对企业服务方向有兴趣', '对方要求说明去年毛利率口径'],
    nextSteps: ['我方发送数据包（2026-12-04 前）'],
    owed: ['数据包', '毛利率口径说明'],
    disposition: 'interest',
    reason: '方向匹配',
  },
  ...extra,
})

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles: [profile], deals: [deal()], deal_progress: [], deal_tracklog: [], deal_todos: [
    { id: 'todo-a', deal_id: DEAL, title: '发数据包给澜峰资本', description: '', deadline: at(2), assignees: ['p-lizp'], created_by: null, calendar_event_id: null, created_at: at(-1), updated_at: at(-1), completed: false, completed_at: null, updated_by: null },
    { id: 'todo-b', deal_id: DEAL, title: '补一份毛利率口径说明', description: '', deadline: at(3), assignees: ['p-lizp'], created_by: null, calendar_event_id: null, created_at: at(-1), updated_at: at(-1), completed: false, completed_at: null, updated_by: null },
  ], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], deal_insights: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
} as unknown as FaLibraryRows)

function apiOf(rows: FaLibraryRows, created: FaRow[] = []): FaDataApi {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(),
    create: vi.fn(async (resource: FaResourceName, fields: Record<string, unknown>) => {
      const row = { id: `${resource}-new`, created_at: at(0), updated_at: at(0), ...fields } as unknown as FaRow
      created.push(row)
      ;(rows[resource] as FaRow[]).unshift(row)
      return row
    }),
    update: vi.fn(), remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  }
}

const sidebar: FaSidebarView = { pendingCount: 0, steps: [], projects: [], institutions: [] } as unknown as FaSidebarView

function clientOf(result: FaProjectSummaryView | null): FaWorkbenchClient {
  return {
    sidebar: async () => sidebar,
    today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }) as unknown as FaTodayView,
    project: async () => { throw new Error('not used') },
    timeline: async () => ({ items: [] as FaTimelineEntry[] }),
    materials: async () => ({ items: [] }),
    institution: async () => { throw new Error('not used') },
    summary: async () => ({ summary: result }),
    match: async () => ({ match: null }),
    registerProject: async () => undefined,
  }
}

const meetingOf = (items: FaMeetingProjectEntry[]): FaMeetingApi => ({
  brief: vi.fn(), refreshBrief: vi.fn(), refreshBriefReport: vi.fn(), exportBrief: vi.fn(), inboxItem: vi.fn(), confirmInbox: vi.fn(),
  rejectInbox: vi.fn(), importMeeting: vi.fn(), projectMeetings: async () => ({ items }), status: vi.fn(),
})

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
type Node = TestRenderer.ReactTestInstance
const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))
const buttonsOf = (node: Node): Node[] => node.findAll((child) => child.type === 'button')
const buttonWith = (node: Node, label: string): Node | undefined => buttonsOf(node).find((child) => textOf(child).includes(label))
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

async function mount(options: {
  rows?: FaLibraryRows
  summary?: FaProjectSummaryView | null
  meetings?: FaMeetingProjectEntry[]
  block?: 'overview' | 'progress' | 'activity'
  onOpenDocument?: ReturnType<typeof vi.fn>
}) {
  vi.stubGlobal('document', { documentElement: {}, body: {}, activeElement: null, getElementById: () => null, querySelector: () => null, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout, setInterval, clearInterval,
    localStorage: { getItem: () => null, setItem: () => undefined },
    navigator: { language: 'zh-CN' },
    nxcore: { locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: vi.fn() } },
  })
  await i18n.changeLanguage('zh-CN')
  const created: FaRow[] = []
  const onOpenDocument = options.onOpenDocument ?? vi.fn()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <LocaleProvider>
        <FaOwnershipProvider>
          <FaWorkbenchProvider client={clientOf(options.summary === undefined ? null : options.summary)} data={apiOf(options.rows ?? rowsOf(), created)} meeting={meetingOf(options.meetings ?? [])}>
            <FaProjectContent
              roomId={ROOM} title="星析科技" legacyView={null as unknown as FaProjectWorkbenchView} steps={[]}
              pendingItems={[] as FaInboxItemView[]} block={options.block ?? 'overview'} jump={null}
              onOpenInstitution={vi.fn()} onOpenDocument={onOpenDocument} onConfirm={async () => true} onReject={async () => true}
              onSettle={async () => true} confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={vi.fn()}
            />
          </FaWorkbenchProvider>
        </FaOwnershipProvider>
      </LocaleProvider>
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, created, onOpenDocument }
}

describe('A1：自动总结的下一步当场建成待办', () => {
  it('每条下一步旁边有「建成待办」，点开能补负责人和截止日', async () => {
    const { renderer } = await mount({ summary: summary() })
    const adds = byClass(renderer, 'fa-cx-sum-add')
    expect(adds).toHaveLength(2)
    await act(async () => { adds[0]!.props.onClick() })
    await flush()
    // 表单里有负责人（当前用户）、截止日、时间。
    const text = textOf(renderer.root)
    expect(text).toContain('李展萍')
    expect(byClass(renderer, 'fa-cx-sum-form')).toHaveLength(1)
  })

  it('点「建成待办」经 fa-data 写一条待办，负责人是当前用户', async () => {
    const { renderer, created } = await mount({ summary: summary() })
    await act(async () => { byClass(renderer, 'fa-cx-sum-add')[0]!.props.onClick() })
    await flush()
    const form = byClass(renderer, 'fa-cx-sum-form')[0]!
    const save = buttonsOf(form).find((button) => textOf(button) === '建成待办')!
    await act(async () => { save.props.onClick() })
    await flush()
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ deal_id: DEAL, title: '补齐数据室清单，发给澜峰资本', assignees: ['p-lizp'] })
    // 建成以后那一条显示「已建成待办」，不再给按钮。
    expect(textOf(renderer.root)).toContain('已建成待办')
    expect(byClass(renderer, 'fa-cx-sum-add')).toHaveLength(1)
  })

  it('没有自动总结时没有「建成待办」', async () => {
    const { renderer } = await mount({ summary: null })
    expect(byClass(renderer, 'fa-cx-sum-add')).toHaveLength(0)
  })
})

describe('A1：确认后的会议在概览最上面', () => {
  it('一张卡一场会：标题、日期、参会人、待办数', async () => {
    const { renderer } = await mount({ summary: summary(), meetings: [confirmedEntry()] })
    const cards = byClass(renderer, 'fa-mcard')
    expect(cards).toHaveLength(1)
    const text = textOf(cards[0]!)
    expect(text).toContain('澜峰资本 · 二次会议')
    expect(text).toContain('王珉、周律、李岸、顾言')
    expect(text).toContain('等 1 人')
    expect(text).toContain('产生待办 2 条')
  })

  it('展开以后是纪要、下一步、待交付事项和产生的待办', async () => {
    const { renderer } = await mount({ summary: summary(), meetings: [confirmedEntry()] })
    await act(async () => { byClass(renderer, 'fa-mcard-top')[0]!.props.onClick() })
    await flush()
    const text = textOf(byClass(renderer, 'fa-mcard-body')[0]!)
    expect(text).toContain('对方要求说明去年毛利率口径')
    expect(text).toContain('我方发送数据包（2026-12-04 前）')
    expect(text).toContain('毛利率口径说明')
    expect(text).toContain('发数据包给澜峰资本')
  })

  it('点产生的待办跳到进展页那一条', async () => {
    const { renderer } = await mount({ summary: summary(), meetings: [confirmedEntry()] })
    await act(async () => { byClass(renderer, 'fa-mcard-top')[0]!.props.onClick() })
    await flush()
    const todo = byClass(renderer, 'fa-mcard-todo')[0]!
    // 测试环境没有 document，只验证点了不报错、目标是那一条待办的编号。
    await act(async () => { todo.props.onClick() })
    expect(textOf(todo)).toBe('发数据包给澜峰资本')
  })

  it('没有产生待办的会不占概览，只在动态里', async () => {
    const pending = confirmedEntry({ id: 'rec-2', state: 'drafted', todoCount: 0, todoIds: [], summary: null })
    const { renderer } = await mount({ summary: summary(), meetings: [pending] })
    expect(byClass(renderer, 'fa-mcard')).toHaveLength(0)
  })
})

describe('A3：动态页最上面是会议记录', () => {
  it('会议记录按时间倒序排在动态最上面', async () => {
    const older = confirmedEntry({ id: 'rec-old', title: '恒曜资本 · 初会', at: at(9, 14) })
    const newer = confirmedEntry({ id: 'rec-new', title: '青楝资本 · 跟投沟通', at: at(2, 16) })
    const { renderer } = await mount({ block: 'activity', meetings: [older, newer] })
    const cards = byClass(renderer, 'fa-mcard')
    expect(cards).toHaveLength(2)
    expect(textOf(cards[0]!)).toContain('青楝资本 · 跟投沟通')
    expect(textOf(cards[1]!)).toContain('恒曜资本 · 初会')
  })

  it('点会议卡上的「看记录原文」打开这场会的文档', async () => {
    const onOpenDocument = vi.fn()
    const { renderer } = await mount({ block: 'activity', meetings: [confirmedEntry()], onOpenDocument })
    await act(async () => { byClass(renderer, 'fa-mcard-top')[0]!.props.onClick() })
    await flush()
    const open = buttonsOf(renderer.root).find((button) => textOf(button) === '看记录原文')!
    await act(async () => { open.props.onClick() })
    expect(onOpenDocument).toHaveBeenCalledWith({ roomId: ROOM, documentId: 'doc-rec-1' })
  })

  it('待确认的会议也在动态里列成卡，标“整理待确认”', async () => {
    const drafted = confirmedEntry({ id: 'rec-draft', state: 'drafted', inboxStatus: 'pending', todoCount: 0, todoIds: [], summary: null, minutes: null })
    const { renderer } = await mount({ block: 'activity', meetings: [drafted] })
    const cards = byClass(renderer, 'fa-mcard')
    expect(cards).toHaveLength(1)
    expect(textOf(cards[0]!)).toContain('整理待确认')
  })

  it('没有会议记录时动态照常画时间线，不画会议卡', async () => {
    const { renderer } = await mount({ block: 'activity', meetings: [] })
    expect(byClass(renderer, 'fa-mcard')).toHaveLength(0)
    expect(textOf(renderer.root)).toContain('共')
  })
})

describe('A3：进展页「等你确认」旁边的最近会议', () => {
  it('列本项目最近 3 场会', async () => {
    const items = [1, 2, 3, 4].map((n) => confirmedEntry({ id: `rec-${String(n)}`, title: `第 ${String(n)} 场会`, at: at(n + 1, 10) }))
    const { renderer } = await mount({ block: 'progress', meetings: items })
    const toggle = byClass(renderer, 'fa-recent-toggle')[0]
    expect(toggle).toBeDefined()
    expect(textOf(toggle!)).toContain('最近会议')
    await act(async () => { toggle!.props.onClick() })
    await flush()
    const cards = byClass(renderer, 'fa-mcard')
    expect(cards).toHaveLength(3)
    expect(textOf(cards[0]!)).toContain('第 1 场会')
    expect(textOf(cards[2]!)).toContain('第 3 场会')
  })

  it('最近会议只列会议记录，不列会前简报', async () => {
    const brief = confirmedEntry({ id: 'ev-9', kind: 'brief', state: 'ready', documentId: null, todoCount: 0, todoIds: [], summary: null, minutes: null })
    const { renderer } = await mount({ block: 'progress', meetings: [brief] })
    expect(byClass(renderer, 'fa-recent-toggle')).toHaveLength(0)
  })

  it('一场会都没有时不画这个入口', async () => {
    const { renderer } = await mount({ block: 'progress', meetings: [] })
    expect(byClass(renderer, 'fa-recent-toggle')).toHaveLength(0)
  })
})