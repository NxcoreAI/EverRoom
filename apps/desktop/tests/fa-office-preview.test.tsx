/** @vitest-environment happy-dom */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FaMaterialItem, FaProjectWorkbenchView, FaSidebarView, FaTodayView } from '../src/shared/fa-workbench'
import { getEmbeddedOffice, releaseEmbeddedOffice } from '../src/renderer/src/components/context-room/ported/embeddedOffice'
import { resetFaChatOpenForTests } from '../src/renderer/src/fa-workbench/chat/chatPanel'
import { requestFaBlock } from '../src/renderer/src/fa-workbench/content/blockRequest'
import { FaWorkbenchPage } from '../src/renderer/src/fa-workbench/FaWorkbenchPage'
import { FA_MATERIALS_CHANGED_EVENT } from '../src/renderer/src/fa-workbench/rail/FaMaterialsList'
import { FaWorkbenchProvider, useFaWorkbench, type FaWorkbenchClient } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaOfficePreview } from '../src/renderer/src/fa-workbench/preview/FaOfficePreview'
import { listenFaOfficeOpen, takeOverOfficeOpen } from '../src/renderer/src/fa-workbench/preview/officeOpen'
import { LocaleProvider } from '../src/renderer/src/i18n/LocaleContext'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: [], deletedRooms: [] },
    setState: vi.fn(),
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))

const ROOM = 'proj-xingxi'
const STEP = { n: 1, name: '项目获取与登记', gate: null, enteredAt: new Date(Date.now() - 86_400_000).toISOString(), days: 1 }
const CALM = { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } as const
const at = (dayOffset: number) => new Date(Date.now() + dayOffset * 86_400_000).toISOString()

const sidebar: FaSidebarView = {
  pendingCount: 0,
  steps: [{ n: STEP.n, name: STEP.name, gate: null }],
  projects: [{
    projectRoomId: ROOM, title: '星析科技', summary: null, dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null,
    step: STEP, presence: CALM,
  }],
  institutions: [],
}
const project: FaProjectWorkbenchView = {
  project: { roomId: ROOM, title: '星析科技', summary: null },
  deal: null,
  step: STEP,
  presence: CALM,
  counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 },
  engagements: [],
  tasks: [],
}
const today: FaTodayView = {
  date: '2026-11-27', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [],
}
/** 清单之后新增的文件：收到“文件变了”的事件，重取时才会出现。 */
let laterFiles: FaMaterialItem[] = []
const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => today,
  project: async () => project,
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [
    { kind: 'file', id: 'file-model', title: '财务模型.xlsx', at: at(-2), detail: 'XLSX' },
    { kind: 'file', id: 'file-audit', title: '审计报告.pdf', at: at(-20), detail: 'PDF' },
    ...laterFiles,
  ] }),
  institution: async () => { throw new Error('这里用不到机构档案') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

/** 挂上就打开星析科技，代替在名单里点一下。 */
function OpenProject({ roomId }: { roomId: string }) {
  const { openProject } = useFaWorkbench()
  useEffect(() => { openProject(roomId) }, [openProject, roomId])
  return null
}

type OpenOriginal = (fileId: string, name?: string, hash?: string, options?: { editable?: boolean; roomId?: string }) => Promise<unknown>

/** 内容区的数据通道：这里只测打开和切换，数据给一份最小的（没有项目那一行，内容区会去补建）。 */
function faDataStub() {
  return {
    list: vi.fn(async (resource: string) => ({ items: resource === 'profiles'
      ? [{ id: 'me', user_id: 'me', chinese_name: '我', english_name: '', title: '', joined_at: null, created_at: at(-30), updated_at: at(-30) }]
      : [], total: resource === 'profiles' ? 1 : 0, page: 1, pageSize: 2000 })),
    get: vi.fn(async () => null),
    create: vi.fn(async (_resource: string, fields: Record<string, unknown>) => ({
      id: 'deal-new', room_id: fields.room_id ?? 'room', short_name: fields.short_name ?? '', project_code: null, company_full_name: null, track: [],
      funding_round: null, funding_amount: null, status: 'Leads', highlights: null, founder: null, founder_contact: null,
      created_by: 'me', created_at: at(0), updated_at: at(0), deal_owner: 'me', internal_source: null, external_source_type: '',
      external_source_contact_id: null, external_source_text: '', team_members: ['me'], logo_url: '', fa_signing_date: null, fa_expiry_date: null,
      is_exclusive: null, fa_fee_rate: '', estimated_funding_min: null, estimated_funding_max: null, company_address: '', team_member_roles: {},
      founder_team_background: '', funding_history: '', business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null,
      lose_reason: '', investment_logic: null, rejection_reason: null, updated_by: 'me',
    })),
    update: vi.fn(),
    remove: vi.fn(),
    save: vi.fn(async () => ({ saved: [] })),
    confirmInbox: vi.fn(async () => ({ id: 'x' })),
    registerRoom: vi.fn(async ({ id }: { id: string }) => ({ id, title: '', created: 0 })),
  }
}

/** 最小的桌面通道：文件、预览和内容区的数据三个接口，加上语言环境要读的系统语言。 */
function installBridge(parts: Record<string, unknown>) {
  ;(window as unknown as { nxcore: unknown }).nxcore = {
    locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: vi.fn() },
    faData: faDataStub(),
    ...parts,
  }
}

function installOpenOriginal(openOriginal: OpenOriginal) {
  const open = vi.fn(openOriginal)
  const chrome = vi.fn()
  // 悬浮返回按钮住在一个单独的小窗里：这里记下它收到的位置和按下返回时主窗口该收到的那一下。
  let press: (() => void) | null = null
  const floatBack = {
    show: vi.fn(),
    hide: vi.fn(),
    close: vi.fn(),
    onClose: vi.fn((listener: () => void) => { press = listener; return () => { press = null } }),
  }
  installBridge({
    files: { openOriginal: open },
    office: {
      setWorkspaceBounds: vi.fn(),
      setChromeHidden: chrome,
      showFloatBack: floatBack.show,
      hideFloatBack: floatBack.hide,
      closeFloatBack: floatBack.close,
      onFloatBackClose: floatBack.onClose,
    },
  })
  // happy-dom 里元素的矩形全是零；给一个真的矩形，按钮的位置上报才看得到。
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 100, y: 50, left: 100, top: 50, right: 700, bottom: 450, width: 600, height: 400, toJSON: () => ({}),
  } as DOMRect)
  return { open, chrome, floatBack, pressBack: () => { press?.() } }
}

let container: HTMLDivElement | null = null
let root: Root | null = null

async function mount(element: React.ReactElement): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(element)
    await settle()
  })
  return container
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

async function click(node: Element): Promise<void> {
  await act(async () => {
    node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.setItem('everroom:locale:v1', 'zh-CN')
  laterFiles = []
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
  const current = getEmbeddedOffice()
  if (current) releaseEmbeddedOffice(current.fileId)
  delete (window as unknown as { nxcore?: unknown }).nxcore
  vi.restoreAllMocks()
})

const wrap = (children: React.ReactElement) => <LocaleProvider>{children}</LocaleProvider>

describe('内容区的原位预览：请求交给谁', () => {
  it('只在工作室页面、且是内置预览打得开的文件时交给内容区；有人接手才算数', () => {
    const request = { fileId: 'file-1', originalName: 'BP.docx' }
    expect(takeOverOfficeOpen('files', request)).toBe(false)
    expect(takeOverOfficeOpen('home', { fileId: 'file-1', originalName: '名单.csv' })).toBe(false)
    // 没有内容区挂着（首页、机构页）：不接手，调用方照旧开顶栏标签。
    expect(takeOverOfficeOpen('home', request)).toBe(false)

    const seen: unknown[] = []
    const stop = listenFaOfficeOpen((item) => { seen.push(item) })
    expect(takeOverOfficeOpen('home', request)).toBe(true)
    stop()
    expect(takeOverOfficeOpen('home', request)).toBe(false)
    expect(seen).toEqual([request])
  })

  it('请求里缺文件名时不接手', () => {
    const seen: unknown[] = []
    const stop = listenFaOfficeOpen((item) => { seen.push(item) })
    window.dispatchEvent(new CustomEvent('fa:office:open', { detail: { fileId: 'file-1' }, cancelable: true }))
    stop()
    expect(seen).toEqual([])
  })
})

describe('内容区的原位预览组件', () => {
  it('Word、Excel、PPT 用可编辑方式打开并登记为内嵌实例，焦点落在返回上', async () => {
    const { open, chrome, floatBack } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    const onBack = vi.fn()
    const host = await mount(wrap(<FaOfficePreview fileId="file-model" originalName="财务模型.xlsx" roomId={ROOM} onBack={onBack} />))

    // 默认极简：请求打开之前先把编辑器自己的操作栏收起来。
    expect(chrome).toHaveBeenCalledWith('file-model', true)
    expect(chrome.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0]!)
    expect(open).toHaveBeenCalledWith('file-model', '财务模型.xlsx', undefined, { editable: true, roomId: ROOM })
    expect(getEmbeddedOffice()).toEqual({ roomId: ROOM, fileId: 'file-model', instanceId: 'inst-1' })
    // 铺满时顶上没有横条、文件名不压在预览上；返回按钮交给主进程的小窗，摆在宿主的左上角。
    expect(host.querySelector('.fa-preview-bar')).toBeNull()
    expect(host.querySelector('.fa-preview-name')).toBeNull()
    expect(host.querySelector('.fa-preview-back')).toBeNull()
    expect(floatBack.show).toHaveBeenCalledWith({ x: 112, y: 62, width: 32, height: 32 })
    expect(floatBack.onClose).toHaveBeenCalled()
    // 打开成功：没有失败提示，宿主露出来给原生视图叠上去。
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('.fa-preview-host')?.hasAttribute('hidden')).toBe(false)

    // 卸载（返回、切走）：让出内嵌实例。
    act(() => root!.unmount())
    root = null
    expect(getEmbeddedOffice()).toBeNull()
  })

  it('PDF 只读打开', async () => {
    const { open } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-pdf', kind: 'pdf', title: '审计报告.pdf' }))
    await mount(wrap(<FaOfficePreview fileId="file-audit" originalName="审计报告.pdf" roomId={ROOM} onBack={() => {}} />))
    expect(open).toHaveBeenCalledWith('file-audit', '审计报告.pdf', undefined, undefined)
  })

  it('点返回和按 Esc 都回到清单', async () => {
    const { pressBack } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    const onBack = vi.fn()
    const host = await mount(wrap(<FaOfficePreview fileId="file-model" originalName="财务模型.xlsx" roomId={ROOM} onBack={onBack} />))
    // 悬浮按钮窗里按返回：走同一条回清单的路。
    await act(async () => { pressBack(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    await act(async () => {
      host.querySelector('.fa-preview')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onBack).toHaveBeenCalledTimes(2)
  })

  it('内置预览打不开、主进程已交给系统应用时如实说明，还能再用系统应用打开', async () => {
    const { open } = installOpenOriginal(async (_fileId: string, name?: string) => (name ? { openedWith: 'external' } : undefined))
    const host = await mount(wrap(<FaOfficePreview fileId="file-1" originalName="旧稿.doc" roomId={ROOM} onBack={() => {}} />))
    await settle()

    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('内置预览没有打开它，已经交给系统应用。')
    expect(host.querySelector('.fa-preview-host')?.hasAttribute('hidden')).toBe(true)
    // 只传编号：主进程直接用系统应用打开。
    await click(alert.querySelector('button')!)
    expect(open).toHaveBeenLastCalledWith('file-1')
  })

  it('打开出错时显示原因，并给“用系统应用打开”', async () => {
    const { open } = installOpenOriginal(async (_fileId: string, name?: string) => (name ? Promise.reject(new Error('文件不存在')) : Promise.resolve()))
    const host = await mount(wrap(<FaOfficePreview fileId="file-1" originalName="财务模型.xlsx" roomId={ROOM} onBack={() => {}} />))
    await settle()

    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('打不开这个文件：文件不存在')
    expect(getEmbeddedOffice()).toBeNull()
    await click(alert.querySelector('button')!)
    expect(open).toHaveBeenLastCalledWith('file-1')
  })

  it('桌面通道不可用时说明原因，不给做不到的按钮', async () => {
    installBridge({ office: { setWorkspaceBounds: vi.fn() } })
    const host = await mount(wrap(<FaOfficePreview fileId="file-1" originalName="财务模型.xlsx" roomId={ROOM} onBack={() => {}} />))
    const alert = host.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('预览服务不可用，重启应用后再试。')
    expect(alert.querySelector('button')).toBeNull()
  })
})

describe('项目的内容区：资料里的文件原位打开', () => {
  async function mountWorkbench() {
    return mount(wrap(
      <FaWorkbenchProvider client={client}>
        <OpenProject roomId={ROOM} />
        <FaWorkbenchPage onOpenDocument={vi.fn()} />
      </FaWorkbenchProvider>,
    ))
  }
  /** 最上面那一层（项目页）里的节点：滑走的首页那一层还会在屏幕上停一会儿，查询要避开它。 */
  const topOf = (host: HTMLElement) => host.querySelector<HTMLElement>(`[data-stage-key="project:${ROOM}"]`)!

  it('收到打开请求：切到“资料”，预览顶替清单；返回后清单回来，焦点回到刚才那一行', async () => {
    const { open, floatBack, pressBack } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    const host = await mountWorkbench()
    // 预览铺满时顶上连身份行一起收起，所以标签只在预览关着的时候看。
    const selected = () => [...topOf(host).querySelectorAll('[role="tab"]')].find((node) => node.getAttribute('aria-selected') === 'true')?.textContent
    expect(selected()).toBe('概览')
    expect(host.querySelector('.fa-preview')).toBeNull()

    expect(takeOverOfficeOpen('home', { fileId: 'file-model', originalName: '财务模型.xlsx' })).toBe(true)
    await settle()
    expect(host.querySelector('.fa-preview')).not.toBeNull()
    expect(floatBack.show).toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith('file-model', '财务模型.xlsx', undefined, { editable: true, roomId: ROOM })

    await act(async () => { pressBack(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    await settle()
    expect(host.querySelector('.fa-preview')).toBeNull()
    expect(getEmbeddedOffice()).toBeNull()
    expect(floatBack.hide).toHaveBeenCalled()
    expect(selected()).toBe('资料')
    expect(topOf(host).textContent).toContain('审计报告.pdf')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
    expect(document.activeElement?.textContent).toContain('财务模型.xlsx')
  })

  it('清单里点文件发的是统一的事件；这个事件的内容能被内容区接手', async () => {
    const { open } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    const host = await mountWorkbench()
    await click([...topOf(host).querySelectorAll('[role="tab"]')].find((node) => node.textContent === '资料')!)
    const dispatch = vi.spyOn(window, 'dispatchEvent')

    // 资料清单（上面那一段文档和文件）里的文件点了只发事件；工作台页面上由外壳把这个事件交给内容区（这里直接调同一个函数）。
    window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId: 'file-model', originalName: '财务模型.xlsx' } }))
    const forwarded = dispatch.mock.calls
      .map(([event]) => event as CustomEvent<{ fileId: string; originalName: string }>)
      .find((event) => event.type === 'nxcore:office:open')
    expect(forwarded?.detail).toEqual({ fileId: 'file-model', originalName: '财务模型.xlsx' })

    await act(async () => {
      expect(takeOverOfficeOpen('home', forwarded!.detail)).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(host.querySelector('.fa-preview')).not.toBeNull()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('本项目的文件变了（助手写完、编辑器里改完）就重取清单；别的项目的不重取', async () => {
    installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    const host = await mountWorkbench()
    await click([...topOf(host).querySelectorAll('[role="tab"]')].find((node) => node.textContent === '资料')!)
    expect(topOf(host).textContent).toContain('财务模型.xlsx')

    laterFiles = [{ kind: 'file', id: 'file-new', title: '融资进展.docx', at: at(0), detail: 'DOCX' }]
    await act(async () => {
      window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId: 'proj-other' } }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(topOf(host).querySelectorAll('.fa-rowitem')).toHaveLength(2)

    await act(async () => {
      window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId: ROOM } }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(topOf(host).textContent).toContain('融资进展.docx')
    expect([...topOf(host).querySelectorAll('.fa-rowitem')].some((node) => node.textContent?.includes('融资进展.docx'))).toBe(true)
  })

  it('预览默认极简：预览打开时整个内容栏让给它，顺带收起这一页的对话区；返回时恢复', async () => {
    const { pressBack } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    resetFaChatOpenForTests()
    const host = await mountWorkbench()
    const frame = () => host.querySelector('.fa-wb')
    // 用户先自己把对话区展开：预览打开时应该由预览收起，关掉时再打开。
    await click(host.querySelector('button[aria-label="展开对话"]')!)
    expect(frame()?.getAttribute('data-chat')).toBe('open')

    takeOverOfficeOpen('home', { fileId: 'file-model', originalName: '财务模型.xlsx' })
    await settle()
    // 顶上没有身份行和标签：内容栏整块是预览。
expect(host.querySelector('.fa-preview')).not.toBeNull()
    expect(topOf(host).querySelector('.fa-who')).toBeNull()
    expect(topOf(host).querySelector('[role="tablist"]')).toBeNull()
    expect(frame()?.getAttribute('data-chat')).toBe('closed')

    await act(async () => { pressBack(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    await settle()
    expect(topOf(host).querySelector('.fa-who')).not.toBeNull()
    expect(frame()?.getAttribute('data-chat')).toBe('open')
  })

  it('本来就收起的对话区：预览打开和关闭都不去动它', async () => {
    const { pressBack } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    resetFaChatOpenForTests()
    const host = await mountWorkbench()
    expect(host.querySelector('.fa-wb')?.getAttribute('data-chat')).toBe('closed')

    takeOverOfficeOpen('home', { fileId: 'file-model', originalName: '财务模型.xlsx' })
    await settle()
    await act(async () => { pressBack(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    await settle()
    expect(host.querySelector('.fa-wb')?.getAttribute('data-chat')).toBe('closed')
  })

  it('预览开着时也能展开对话区：不会被预览压回去，关预览时保持用户的样子', async () => {
    const { pressBack } = installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    resetFaChatOpenForTests()
    const host = await mountWorkbench()
    const frame = () => host.querySelector('.fa-wb')
    expect(frame()?.getAttribute('data-chat')).toBe('closed')

    takeOverOfficeOpen('home', { fileId: 'file-model', originalName: '财务模型.xlsx' })
    await settle()
    // 预览打开把对话区收起（内容栏铺满）；用户再点展开，对话区要能留住。
    await click(host.querySelector('button[aria-label="展开对话"]')!)
    expect(frame()?.getAttribute('data-chat')).toBe('open')
    await settle()
    expect(frame()?.getAttribute('data-chat')).toBe('open')
    expect(host.querySelector('.fa-preview')).not.toBeNull()

    await act(async () => { pressBack(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    await settle()
    expect(host.querySelector('.fa-preview')).toBeNull()
    expect(frame()?.getAttribute('data-chat')).toBe('open')
  })

  it('预览开着时切到别的页，预览收起；换到别的页面后不再由内容区接手', async () => {
    installOpenOriginal(async () => ({ openedWith: 'office', instanceId: 'inst-1', kind: 'spreadsheet', title: '财务模型.xlsx' }))
    const host = await mountWorkbench()
    takeOverOfficeOpen('home', { fileId: 'file-model', originalName: '财务模型.xlsx' })
    await settle()
    expect(host.querySelector('.fa-preview')).not.toBeNull()

    // 预览铺满时标签收起，先去别的项目再回来，回来时落在资料那一块：预览已经收起，标签重新露出来。
    await act(async () => { requestFaBlock(ROOM, 'progress') })
    await settle()
    expect(host.querySelector('.fa-preview')).toBeNull()
    expect(getEmbeddedOffice()).toBeNull()
    expect(host.querySelector('.fa-preview')).toBeNull()
    expect(getEmbeddedOffice()).toBeNull()

    expect(takeOverOfficeOpen('settings', { fileId: 'file-audit', originalName: '审计报告.pdf' })).toBe(false)
    await settle()
    expect(host.querySelector('.fa-preview')).toBeNull()
  })
})
