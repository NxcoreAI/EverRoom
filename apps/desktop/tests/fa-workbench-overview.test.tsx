/**
 * 项目“概览”页（2026-12-01 改）：只放助手做完的事。
 * 助手在项目对话里做完一件事，写一行到 fa_ext_deal_insights，这里按时间倒序读出来。
 * 人自己的写入不产生这一行；一条都没有时写清楚这里是放什么的。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry, FaTodayView } from '../src/shared/fa-workbench'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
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

async function mountOverview(options: { rows: FaLibraryRows; onOpenDocument?: ReturnType<typeof vi.fn> }) {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout,
  })
  const onOpenDocument = options.onOpenDocument ?? vi.fn()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaWorkbenchProvider client={client} data={apiOf(options.rows)}>
        <FaProjectContent
          roomId={ROOM} title="星析科技" legacyView={null as unknown as FaProjectWorkbenchView} steps={sidebar.steps}
          pendingItems={[]} block="overview" jump={null}
          onOpenInstitution={vi.fn()} onOpenDocument={onOpenDocument} onConfirm={async () => true} onReject={async () => true}
          confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={vi.fn()}
        />
      </FaWorkbenchProvider>
    )
  })
  await flush()
  await flush()
  renderers.push(renderer)
  return { renderer, onOpenDocument }
}

describe('项目概览页：助手的成果', () => {
  it('一条都没有时写清楚这里是放什么的，并留到对话去的入口', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf() })
    const text = textOf(renderer.root)
    expect(text).toContain('助手成果')
    expect(text).toContain('还没有助手成果')
    expect(renderer.root.findAll((node) => node.type === 'button' && textOf(node).includes('去对话')).length).toBe(1)
  })

  it('有成果时一行一条：类型、标题、正文、日期', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf({ deal_insights: [insight('i1')] as never }) })
    const text = textOf(renderer.root)
    expect(text).toContain('总结')
    expect(text).toContain('本周进展总结')
    expect(text).toContain('两家机构回了反馈，一家要补数据室清单。')
  })

  it('只显示这个项目的成果', async () => {
    const { renderer } = await mountOverview({ rows: rowsOf({ deal_insights: [insight('i1'), insight('i2', { deal_id: 'other', title: '别的项目的成果' })] as never }) })
    const text = textOf(renderer.root)
    expect(text).toContain('本周进展总结')
    expect(text).not.toContain('别的项目的成果')
  })

  it('点一条：有文件时打开那份文件，没有文件时把对话区放出来', async () => {
    const { renderer, onOpenDocument } = await mountOverview({
      rows: rowsOf({ deal_insights: [insight('i1', { document_id: 'doc-1' }), insight('i2', { title: '没文件的成果' })] as never }),
    })
    const rows = byClass(renderer, 'fa-cx-ins')
    expect(rows).toHaveLength(2)
    await act(async () => { rows[0]!.props.onClick() })
    expect(onOpenDocument).toHaveBeenCalledWith({ roomId: ROOM, documentId: 'doc-1' })
    await act(async () => { rows[1]!.props.onClick() })
    expect(onOpenDocument).toHaveBeenCalledTimes(1)
  })
})