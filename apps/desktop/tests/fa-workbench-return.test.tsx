/** @vitest-environment happy-dom */
/**
 * 返回回到来的那一页：首页的投资人、事件、看板、日历点进二级页或项目，返回落在原来那一页；
 * 滚动位置跟着回来。上一版是一离开首页就拨回概览，这个文件把这件事钉住。
 *
 * 页面用真的工作台组件画在 happy-dom 里，数据来自一份小的数据底座。
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaLibraryRows, FaRow, FaResourceName } from '../src/shared/fa-data'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

const { FaOwnershipProvider } = await import('../src/renderer/src/fa-workbench/ownership/FaOwnershipContext')
const { FaWorkbenchProvider } = await import('../src/renderer/src/fa-workbench/FaWorkbenchContext')
const { FaSidebarNav } = await import('../src/renderer/src/fa-workbench/FaSidebarNav')
const { FaWorkbenchPage } = await import('../src/renderer/src/fa-workbench/FaWorkbenchPage')
const stateModule = await import('../src/renderer/src/fa-workbench/content/general/generalState')
const { offerFaOfficeOpen } = await import('../src/renderer/src/fa-workbench/preview/officeOpen')

/* ── 假数据 ── */

const firm = (id: string, name: string, roomId: string | null): FaRow<'investment_firms'> => ({
  id, room_id: roomId, org_name: name, org_english_name: '', preferred_tracks: [], org_description: '', ic_mechanism: '',
  fund_type: ['人民币'], investment_stages: ['成长期'], latest_meeting_notes: '', created_by: null, created_at: at(400), updated_at: at(1), updated_by: null,
})
const person = (id: string, firmId: string | null, name: string): FaRow<'investor_contacts'> => ({
  id, room_id: null, firm_id: firmId, name, english_name: '', preferred_tracks: [], investment_stages: [], email: '', wechat: '', phone: '',
  title: '投资总监', past_investments: '', latest_meeting_notes: '', education_background: '', work_experience: '', investment_preference: '',
  created_by: null, created_at: at(300), updated_at: at(1), updated_by: null,
})
const company = (id: string, name: string): FaRow<'investment_events'> => ({
  id, deal_id: null, short_name: name, company_full_name: '', primary_track: '', secondary_track: '', description: '',
  created_by: 'p-me', created_at: at(5), updated_at: at(5), updated_by: null,
})
const deal = (): FaRow<'deals'> => ({
  id: 'd-xingxi', room_id: 'proj-xingxi', short_name: '星析科技', project_code: null, company_full_name: null, track: [], funding_round: null,
  funding_amount: null, status: '执行中', highlights: null, founder: null, founder_contact: null, created_by: 'p-me', created_at: at(60), updated_at: at(1),
  deal_owner: 'p-me', internal_source: null, external_source_type: '其他', external_source_contact_id: null, external_source_text: '',
  team_members: ['p-me'], logo_url: '', fa_signing_date: null, fa_expiry_date: null, is_exclusive: null, fa_fee_rate: '',
  estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {}, founder_team_background: '',
  funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: null,
} as unknown as FaRow<'deals'>)

const rows: Partial<FaLibraryRows> = {
  deals: [deal()],
  profiles: [{ id: 'p-me', user_id: 'p-me', chinese_name: '李展萍', english_name: '', title: '', joined_at: null, created_at: at(400), updated_at: at(400) }],
  investment_firms: [firm('firm-lanfeng', '澜峰资本', 'inst-lanfeng')],
  investor_contacts: [person('c-wang', 'firm-lanfeng', '王珉')],
  investment_events: [company('ev-yanshan', '砚山数据')],
  investment_event_rounds: [],
  custom_options: [],
  track_categories: [],
} as unknown as Partial<FaLibraryRows>

function apiOf(): FaDataApi {
  const store = Object.fromEntries(Object.entries(rows).map(([resource, list]) => [resource, [...(list as unknown[])]])) as Record<string, unknown[]>
  const of = (resource: FaResourceName): unknown[] => store[resource] ?? []
  return {
    list: async <K extends FaResourceName>(resource: K) => ({ items: of(resource) as FaRow<K>[], total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
  } as unknown as FaDataApi
}

const client: FaWorkbenchClient = {
  sidebar: async () => ({
    pendingCount: 0, steps: [],
    projects: [{
      projectRoomId: 'proj-xingxi', title: '星析科技', summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null,
      step: { n: 1, name: '接触', gate: null, enteredAt: at(0), days: 1 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    }],
    institutions: [{ roomId: 'inst-lanfeng', title: '澜峰资本', status: 'active', periodEnd: null, unconfirmed: 0, pendingInbox: 0 }],
  }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => ({
    project: { roomId: 'proj-xingxi', title: '星析科技', summary: null }, deal: null,
    step: { n: 1, name: '接触', gate: null, enteredAt: at(0), days: 1 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 }, engagements: [], tasks: [],
  }),
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => {
    throw new Error('not used')
  },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

/* ── 画出来 ── */

let root: Root | null = null
const onNavigate = vi.fn()

// 本机数据的归属：没有外层时直接答「可以用」，测试里不用登录。
;(window as unknown as { nxcore: unknown }).nxcore = {
  faSync: { ownershipAfterSync: async () => ({ canUse: true, owner: 'local' }), onOwnershipChanged: () => () => {} },
  // 预览会把文件交给桌面通道打开；这里只关心预览上的返回，通道给个成功但不建视图的桩。
  files: { openOriginal: async (_fileId: string, name?: string) => (name ? { openedWith: 'office', instanceId: 'inst-1', kind: 'pdf', title: name } : undefined) },
  office: {
    setWorkspaceBounds: () => undefined,
    setChromeHidden: () => undefined,
    showFloatBack: () => undefined,
    hideFloatBack: () => undefined,
    onFloatBackClose: (listener: () => void) => {
      const handler = (): void => { listener() }
      window.addEventListener('office:float-back-close', handler)
      return () => { window.removeEventListener('office:float-back-close', handler) }
    },
  },
}

async function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      createElement(
        FaOwnershipProvider,
        null,
        createElement(
          FaWorkbenchProvider,
          { client, data: apiOf() },
          createElement(FaSidebarNav, { activePage: 'home', onNavigate }),
          createElement(FaWorkbenchPage, { onOpenDocument: vi.fn(), onOpenSettings: vi.fn() }),
        ),
      ),
    )
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return host
}

const byText = (host: HTMLElement, selector: string, text: string): HTMLElement => {
  const node = [...host.querySelectorAll<HTMLElement>(selector)].find((item) => (item.textContent ?? '').includes(text))
  if (!node) throw new Error(`找不到：${selector}「${text}」`)
  return node
}

const click = async (node: HTMLElement) => {
  await act(async () => { node.click() })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

const sideTab = (host: HTMLElement, label: string) => byText(host, 'button[role="tab"]', label)

beforeEach(() => {
  act(() => { stateModule.setFaGeneralTab('overview'); stateModule.clearFaReturn() })
})

afterEach(() => {
  if (root) act(() => { root!.unmount() })
  root = null
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('返回回到来的那一页', () => {
  it('投资人页点机构：档案上的返回写「返回到投资人」；点它回到投资人页，滚动位置也回来', async () => {
    const host = await mount()
    await click(sideTab(host, '投资人'))
    // 清单滚下去一些，回来要停在原处
    const list = host.querySelector<HTMLElement>('.fa-g-body')!
    list.scrollTop = 640
    await act(async () => { list.dispatchEvent(new Event('scroll')) })
    await click(byText(host, '.fa-g-row', '澜峰资本'))

    // 进了机构档案：页首的返回写着来处
    const back = host.querySelector<HTMLButtonElement>('.fa-obj-back')!
    expect(back.textContent).toContain('返回到投资人')

    await click(back)
    expect(stateModule.faGeneralTabNow()).toBe('investors')
    // 投资人那一行还在，滚动位置接上
    expect([...host.querySelectorAll('.fa-g-row')].some((row) => (row.textContent ?? '').includes('澜峰资本'))).toBe(true)
    expect(host.querySelector<HTMLElement>('.fa-g-body')!.scrollTop).toBe(640)
  })

  it('事件页点公司：返回落到事件页，不是概览', async () => {
    const host = await mount()
    await click(sideTab(host, '事件'))
    await click(byText(host, '.fa-g-row', '砚山数据'))
    expect(stateModule.faGeneralTabNow()).toBe('events')
    const back = host.querySelector<HTMLButtonElement>('.fa-obj-back')!
    expect(back.textContent).toContain('返回到事件')
    await click(back)
    expect(stateModule.faGeneralTabNow()).toBe('events')
    expect([...host.querySelectorAll('.fa-g-row')].some((row) => (row.textContent ?? '').includes('砚山数据'))).toBe(true)
  })

  it('看板点卡片进项目：Esc 退回看板，不是概览', async () => {
    const host = await mount()
    await click(sideTab(host, '项目'))
    await click(byText(host, '.fa-board-card', '星析科技'))
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(stateModule.faGeneralTabNow()).toBe('projects')
    expect(host.querySelector('.fa-board')).not.toBeNull()
  })

  it('看板点卡片进项目：点一级页顶上的「返回投资人」回到投资人页，不是概览', async () => {
    const host = await mount()
    await click(sideTab(host, '项目'))
    await click(byText(host, '.fa-board-card', '星析科技'))
    // 项目那一摞的顶上：来处是看板
    const link = host.querySelector<HTMLButtonElement>('.fa-return-link')!
    expect(link.textContent).toContain('返回到项目')
    await click(link)
    expect(stateModule.faGeneralTabNow()).toBe('projects')
    expect(host.querySelector('.fa-board')).not.toBeNull()
  })

  it('从别处打开项目（文件的原位预览）：预览上的返回回到项目页，再点顶上的「返回到投资人」回到投资人页', async () => {
    const host = await mount()
    await click(sideTab(host, '投资人'))
    await click(byText(host, '.fa-row', '星析科技'))
    await act(async () => { offerFaOfficeOpen({ fileId: 'f-1', originalName: '计划书.pdf' }) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    // 悬浮返回按钮在主进程的小窗里；这里替它按一下（和按钮窗发回的消息同一条路）。
    await act(async () => { window.dispatchEvent(new CustomEvent('office:float-back-close')) })
    // 预览收了，回到项目页；项目页顶上写来处
    expect(host.querySelector('.fa-preview')).toBeNull()
    const link = host.querySelector<HTMLButtonElement>('.fa-return-link')!
    expect(link.textContent).toContain('返回到投资人')
    await click(link)
    expect(stateModule.faGeneralTabNow()).toBe('investors')
    expect(host.querySelector('.fa-g-body')).not.toBeNull()
    expect(host.querySelector('.fa-return-link')).toBeNull()
  })

  it('从侧栏近期项目开项目：顶上有「返回投资人」，侧栏也有返回；Esc 回到投资人页', async () => {
    const host = await mount()
    await click(sideTab(host, '投资人'))
    // 侧栏的项目行
    await click(byText(host, '.fa-row', '星析科技'))
    expect(host.querySelector('.fa-return-link')?.textContent).toContain('返回到投资人')
    const sideBack = host.querySelector<HTMLButtonElement>('button[aria-label="返回"]')
    expect(sideBack).not.toBeNull()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(stateModule.faGeneralTabNow()).toBe('investors')
    expect(host.querySelector('.fa-g-body')).not.toBeNull()
  })

  it('在首页里换标签不弹回概览：从投资人换到日历，再换到事件', async () => {
    const host = await mount()
    await click(sideTab(host, '投资人'))
    expect(stateModule.faGeneralTabNow()).toBe('investors')
    await click(sideTab(host, '日历'))
    expect(stateModule.faGeneralTabNow()).toBe('calendar')
    await click(sideTab(host, '事件'))
    expect(stateModule.faGeneralTabNow()).toBe('events')
  })
})