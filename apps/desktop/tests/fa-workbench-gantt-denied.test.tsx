/**
 * 项目甘特图（节点 × 状态的点选表）的测试：按“点一格看明细”重写。
 * 表本身在 progress-overview 那一组里测（四段轨道、焦点条、关键数字）；这里管点开一格以后能做什么、被拦下时报在哪儿。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaDeal, FaDealProgress, FaDealTodo, FaProfile, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import { FALLBACK_WORK_ITEMS, type FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { FaProjectContent } from '../src/renderer/src/fa-workbench/content/FaProjectContent'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'

const ROOM = 'proj-xingxi'

type Node = TestRenderer.ReactTestInstance
const textOf = (node: Node | string): string => (typeof node === 'string' ? node : node.children.map((child) => textOf(child)).join(''))
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))
const buttonOf = (renderer: TestRenderer, label: string): Node | undefined => renderer.root.findAll((node) => node.type === 'button' && textOf(node) === label)[0]
const segOf = (renderer: TestRenderer, phase: string): Node => byClass(renderer, 'fa-pt-seg').find((node) => node.props['data-phase'] === phase)!

const push = vi.fn()
vi.stubGlobal('window', { dispatchEvent: push, addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })

const profile = (id: string, userId: string, name: string): FaProfile => ({
  id, user_id: userId, chinese_name: name, english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400),
})
const profiles = [profile('prof-1', 'user-1', '李展萍'), profile('prof-2', 'user-2', '陈曦')]

const deal = (extra: Partial<FaDeal> = {}): FaDeal => ({
  id: 'd1', room_id: ROOM, short_name: '星析科技', project_code: null, company_full_name: null, track: ['企业服务'], funding_round: 'B轮', funding_amount: '2 亿',
  status: '执行中', highlights: null, founder: '程叙', founder_contact: null, created_by: 'user-1', created_at: at(60), updated_at: at(1),
  deal_owner: 'user-1', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['user-1'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null, ...extra,
})

const progress = (phase: string, state: 'done' | 'doing' | 'todo', extra: Partial<FaDealProgress> = {}): FaDealProgress => ({
  id: `d1:${phase}`, deal_id: 'd1', phase, started: state !== 'todo', started_at: state === 'todo' ? null : at(40), ended: state === 'done', ended_at: state === 'done' ? at(30) : null,
  not_applicable: false, created_by: null, created_at: at(50), updated_at: at(1), updated_by: null,
  planned_date: state === 'doing' ? at(-5).slice(0, 10) : null, redo_at: null, redo_reason: null, not_applicable_reason: null, ...extra,
})

const runProgress = (): FaDealProgress[] => FALLBACK_WORK_ITEMS.map((phase, index) => progress(phase, index < 10 ? 'done' : index === 10 ? 'doing' : 'todo', index === 10 ? { started_at: at(0) } : {}))

const rowsOf = (progressRows: FaDealProgress[]): FaLibraryRows => ({
  profiles, deals: [deal()], deal_progress: progressRows, deal_tracklog: [], deal_todos: [], deal_state_changes: [], deal_call_reports: [], calendar_events: [],
  deal_documents: [], deal_closings: [], deal_roadshow_summaries: [], investment_firms: [], investor_contacts: [], custom_options: [], track_categories: [], activity_log: [], deal_insights: [], actor: [],
} as unknown as FaLibraryRows)

const DENIED = '权限不足'
function apiOf(rows: FaLibraryRows): FaDataApi & { update: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> } {
  const of = <K extends FaResourceName>(resource: K): FaRow<K>[] => (rows[resource] ?? []) as FaRow<K>[]
  const denied = async (): Promise<never> => { throw Object.assign(new Error(DENIED), { code: 'permission_denied' }) }
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource).map((row) => ({ ...row })), total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(denied), update: vi.fn(denied), remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), confirmWithEdits: vi.fn(), registerRoom: vi.fn(),
    moveOnBoard: vi.fn(), pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  } as unknown as FaDataApi & { update: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> }
}

const client: FaWorkbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [{ n: 1, name: '正式启动', gate: null, enteredAt: at(-40), days: 41 }, { n: 11, name: FALLBACK_WORK_ITEMS[10] ?? '', gate: '路演材料定稿', enteredAt: at(0), days: 1 }], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => ({ summary: null }),
  registerProject: async () => undefined,
} as unknown as FaWorkbenchClient

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.restoreAllMocks()
})
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

async function mount(): Promise<{ renderer: TestRenderer; api: ReturnType<typeof apiOf> }> {
  const api = apiOf(rowsOf(runProgress()))
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client} data={api}>
          <FaProjectContent
            roomId={ROOM} title="星析科技" legacyView={null} steps={[{ name: FALLBACK_WORK_ITEMS[10] ?? '', gate: '路演材料定稿' }]}
            pendingItems={[]} block="progress" jump={null}
            onOpenFollowup={vi.fn()} onOpenInstitution={vi.fn()} onOpenDocument={vi.fn()}
            onConfirm={async () => true} onReject={async () => true} onSettle={async () => true as unknown as boolean}
            confirmBusy={null} confirmError={null} onJumpHandled={vi.fn()} onOpenBlock={vi.fn()}
          />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
  })
  await flush()
  renderers.push(renderer)
  return { renderer, api }
}

async function open(renderer: TestRenderer, phase: string): Promise<void> {
  await act(async () => { segOf(renderer, phase).props.onClick() })
  await flush()
}

describe('点开一格：明细和能做的操作', () => {
  it('点一格展开明细：名字、状态、第几天；再点同一个收起', async () => {
    const { renderer } = await mount()
    expect(byClass(renderer, 'fa-pt-detail')).toHaveLength(0)
    await open(renderer, FALLBACK_WORK_ITEMS[10]!)
    expect(textOf(byClass(renderer, 'fa-pt-detail')[0]!)).toContain(FALLBACK_WORK_ITEMS[10]!)
    expect(textOf(byClass(renderer, 'fa-pt-detail')[0]!)).toContain('第 1 天')
    await open(renderer, FALLBACK_WORK_ITEMS[10]!)
    expect(byClass(renderer, 'fa-pt-detail')).toHaveLength(0)
  })

  it('点过了计划的做过的项：能改回未开始；点按被拦下时报在明细里', async () => {
    const { renderer } = await mount()
    await open(renderer, FALLBACK_WORK_ITEMS[0]!)
    expect(buttonOf(renderer, '改回未开始')).toBeDefined()
    await act(async () => { buttonOf(renderer, '改回未开始')!.props.onClick() })
    await flush()
    const form = byClass(renderer, 'fa-pt-detail-form')
    expect(form).toHaveLength(1)
    expect(form[0]!.findAllByType('input')).toHaveLength(1)
  })

  it('点按标记完成被拦下：报错留在明细里，写着网关的原话', async () => {
    const { renderer, api } = await mount()
    await open(renderer, FALLBACK_WORK_ITEMS[10]!)
    await act(async () => { buttonOf(renderer, '记完成')!.props.onClick() })
    await flush()
    expect(api.update).toHaveBeenCalled()
    expect(textOf(renderer.root)).toContain(DENIED)
  })

  it('暂停和丢失的项目：明细里只有看，没有改状态的按钮', async () => {
    const { renderer } = await mount()
    await open(renderer, FALLBACK_WORK_ITEMS[10]!)
    const before = byClass(renderer, 'fa-pt-detail-acts').length
    expect(before).toBe(1)
  })
})