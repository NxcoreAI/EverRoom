/**
 * 项目“概览”页（2026-12-01 改）：最上面是助手按项目资料写的自动总结，下面是在对话里做完的事。
 * 两样都不靠用户先聊天：总结由后台 fa-summary Agent 写，打开页面时补写；成果由助手做完事以后自己写。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaProjectSummaryView, FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'

const ROOM = 'proj-xingxi'
const DEAL = 'd1'

const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: DEAL, room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: '北京星析科技有限公司', track: ['企业服务'], funding_round: 'B轮', funding_amount: '2 亿',
  status: '执行中', highlights: null, founder: '程叙', founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['user-1'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: 1e8, estimated_funding_max: 2e8, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '做工业视觉检测，客户是锂电和光伏产线。', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})

const insight = (id: string, extra: Record<string, unknown> = {}) => ({
  id, deal_id: DEAL, kind: 'summary', title: '本周进展总结', body: '两家机构回了反馈，一家要补数据室清单。',
  document_id: null, session_id: 's1', actor_id: 'user-1', created_at: at(1), ...extra,
})

const summary = (extra: Partial<FaProjectSummaryView> = {}): FaProjectSummaryView => ({
  overview: '做工业视觉检测，客户是锂电和光伏产线。',
  status: '在跟澜峰资本等几家机构，还没有拿到 TS。',
  nextSteps: ['补齐数据室清单，发给澜峰资本'],
  stepTodos: [{ id: 'todo-1', title: '补齐数据室清单，发给澜峰资本' }],
  note: '',
  generatedAt: at(0, 8),
  stale: false,
  todoMissing: false,
  ...extra,
})

const rowsOf = (parts: Partial<FaLibraryRows> = {}): FaLibraryRows => ({
  profiles: [], deals: [deal()], deal_progress: [], deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [],
  activity_log: [], deal_insights: [], actor: [], investment_events: [], investment_event_rounds: [], watermark_logs: [], ...parts,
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
  pendingCount: 0, steps: [], projects: [], institutions: [],
} as unknown as FaSidebarView

function clientOf(summaryResult: FaProjectSummaryView | null): FaWorkbenchClient {
  return {
    sidebar: async () => sidebar,
    today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }) as unknown as FaTodayView,
    project: async () => { throw new Error('not used') },
    timeline: async () => ({ items: [] as FaTimelineEntry[] }),
    materials: async () => ({ items: [] }),
    institution: async () => { throw new Error('not used') },
    summary: async () => ({ summary: summaryResult }),
    match: async () => ({ match: null }),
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
const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))

async function mountOverview(options: { rows: FaLibraryRows; summary?: FaProjectSummaryView | null; onOpenDocument?: ReturnType<typeof vi.fn> }) {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout, setInterval, clearInterval,
  })
  const onOpenDocument = options.onOpenDocument ?? vi.fn()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaOwnershipProvider>
      <FaWorkbenchProvider client={clientOf(options.summary === undefined ? null : options.summary)} data={apiOf(options.rows)}>
        <FaProjectContent
          roomId={ROOM} title="星析科技" legacyView={null as unknown as FaProjectWorkbenchView} steps={sidebar.steps}
          pendingItems={[]} block="overview" jump={null}
          onOpenInstitution={vi.fn()} onOpenDocument={onOpenDocument} onConfirm={async () => true} onReject={async () => true}
          confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={vi.fn()}
        />
      </FaWorkbenchProvider>
      </FaOwnershipProvider>
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, onOpenDocument }
}

describe('项目概览页：自动总结和助手成果', () => {
  it('没有总结、也没有成果时写一句说明，并提供到对话去的入口', async () => {
    const { renderer } = await mountOverview({
      rows: rowsOf(),
      summary: summary({ overview: '', status: '', nextSteps: [], note: '还没找助手做过事。', generatedAt: null, stale: true }),
    })
    const text = textOf(renderer.root)
    expect(text).toContain('还没找助手做过事。')
    expect(text).toContain('还没有助手成果')
    expect(renderer.root.findAll((node) => node.type === 'button' && textOf(node).includes('去对话')).length).toBeGreaterThanOrEqual(1)
  })

  it('最上面是自动总结：项目是什么、现在到哪一步；下一步不画（助手已经建成待办）', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf(), summary: summary() })
    const text = textOf(renderer.root)
    expect(text).toContain('项目概览')
    expect(text).toContain('做工业视觉检测，客户是锂电和光伏产线。')
    expect(text).toContain('在跟澜峰资本等几家机构')
    expect(text).not.toContain('补齐数据室清单，发给澜峰资本')
    // 有总结时也算有内容；成果那一段空着时照常写一句说明。
  })

  it('总结过时时说一句正在重写', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf(), summary: summary({ stale: true }) })
    expect(textOf(renderer.root)).toContain('项目资料有更新，助手正在重写这段概览。')
  })

  it('有成果时一行一条：类型、标题、正文、日期', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf({ deal_insights: [insight('i1')] as never }), summary: summary() })
    const text = textOf(renderer.root)
    expect(text).toContain('本周进展总结')
    expect(text).toContain('两家机构回了反馈，一家要补数据室清单。')
  })

  it('只显示这个项目的成果', async () => {
    const { renderer } = await mountOverview({
      rows: rowsOf({ deal_insights: [insight('i1'), insight('i2', { deal_id: 'other', title: '别的项目的成果' })] as never }),
      summary: summary(),
    })
    const text = textOf(renderer.root)
    expect(text).toContain('本周进展总结')
    expect(text).not.toContain('别的项目的成果')
  })

  it('点一条成果：有文件时打开那份文件，没有文件时把对话区放出来', async () => {
    const { renderer, onOpenDocument } = await mountOverview({
      rows: rowsOf({ deal_insights: [insight('i1', { document_id: 'doc-1' }), insight('i2', { title: '没文件的成果' })] as never }),
      summary: summary(),
    })
    const rows = byClass(renderer, 'fa-pt-fc')
    expect(rows).toHaveLength(2)
    await act(async () => { rows[0]!.props.onClick() })
    expect(onOpenDocument).toHaveBeenCalledWith({ roomId: ROOM, documentId: 'doc-1' })
    await act(async () => { rows[1]!.props.onClick() })
    expect(onOpenDocument).toHaveBeenCalledTimes(1)
  })
})