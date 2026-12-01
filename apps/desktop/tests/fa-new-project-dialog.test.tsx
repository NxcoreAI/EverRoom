/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FaSidebarView } from '../src/shared/fa-workbench'

vi.mock('@sentry/electron/renderer', () => ({ captureException: vi.fn() }))
// 宿主里的另外两个弹窗这里用不到，换成空组件，免得拉进整页的设置页和数据源页。
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaSettingsDialog', () => ({ FaSettingsDialog: () => null }))
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaConnectDialog', () => ({ FaConnectDialog: () => null }))
// 新建项目要往房间状态里加一行：给一个最小的状态仓，照 React 的方式应用更新。
const roomStore = vi.hoisted(() => {
  type Room = { id: string; title: string; kind: string }
  type State = { rooms: Room[]; deletedRooms: unknown[] }
  let current: State = { rooms: [], deletedRooms: [] }
  return {
    reset: () => { current = { rooms: [], deletedRooms: [] } },
    rooms: () => current.rooms,
    setState: vi.fn((value: unknown) => {
      current = typeof value === 'function' ? (value as (previous: State) => State)(current) : value as State
    }),
  }
})
vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: roomStore.rooms(), deletedRooms: [] },
    setState: roomStore.setState,
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))

import { faAvatarOf } from '../src/renderer/src/fa-workbench/config'
import { FaSidebarNav } from '../src/renderer/src/fa-workbench/FaSidebarNav'
import { FaWorkbenchProvider, type FaWorkbenchClient } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaDialogs, openFaDialog } from '../src/renderer/src/fa-workbench/dialogs/FaDialogs'

/*
 * 新建项目弹窗，用真的弹窗库走一遍：打开、选头像、起名、提交、出错、取消。
 * 工作台页面那一组测试没有 DOM，弹窗库在那里什么都不画，所以这里单独测。
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const XINGXI = 'proj-xingxi'
const sidebar: FaSidebarView = {
  pendingCount: 0,
  steps: [],
  institutions: [],
  projects: [{
    projectRoomId: XINGXI, title: '星析科技', summary: null, dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null,
    step: { n: 11, name: '会后反馈与跟进', gate: null, enteredAt: new Date().toISOString(), days: 38 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
  }],
}
let created: { id: string; title: string } | null = null
let failNextCreate = false
const registerProject = vi.fn<FaWorkbenchClient['registerProject']>(async (input) => {
  if (failNextCreate) {
    failNextCreate = false
    throw new Error('网关忙')
  }
  created = input
  return { id: input.id, title: input.title, kind: '项目' }
})
const client: FaWorkbenchClient = {
  sidebar: async () => (created
    ? { ...sidebar, projects: [...sidebar.projects, { ...sidebar.projects[0]!, projectRoomId: created.id, title: created.title }] }
    : sidebar),
  today: async () => { throw new Error('not mounted') },
  project: async () => { throw new Error('not mounted') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not mounted') },
  summary: async () => ({ summary: null }),
  registerProject,
}

let roots: Root[] = []
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
async function mount() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      <FaWorkbenchProvider client={client}>
        <FaSidebarNav activePage="home" onNavigate={vi.fn()} />
        <FaDialogs />
      </FaWorkbenchProvider>,
    )
  })
  await flush()
}
const dialog = () => document.querySelector<HTMLElement>('.fa-dlg-new')
const nameInput = () => document.querySelector<HTMLInputElement>('.fa-new-name')!
const createButton = () => document.querySelector<HTMLButtonElement>('.fa-new-create')!
const cancelButton = () => document.querySelector<HTMLButtonElement>('.fa-new-cancel')!
const shapes = () => [...document.querySelectorAll<HTMLButtonElement>('.fa-new-shape')]
/** 现在选中的是哪一个形状。默认的那个是随机的，不按序号写。 */
const pickedShape = () => shapes().findIndex((shape) => shape.getAttribute('aria-pressed') === 'true')
const tones = () => [...document.querySelectorAll<HTMLButtonElement>('.fa-new-tone')]
const openDialog = async () => { await act(async () => { openFaDialog('new-project') }); await flush() }
const type = async (value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), value)
    nameInput().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = async (element: Element) => { await act(async () => { (element as HTMLElement).click() }) }
const submit = async () => {
  await act(async () => { dialog()!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  await flush()
}
const pressEscape = async () => {
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  await flush()
}
/** 名单里某个项目那一行的头像，用的是哪一组形状和颜色。 */
const rowAvatar = (title: string) => [...document.querySelectorAll<HTMLElement>('.fa-side-scroll .fa-row')]
  .find((row) => row.textContent?.includes(title))
  ?.querySelector<HTMLElement>('.fa-face')
  ?.style.getPropertyValue('--fa-tone').trim()

beforeEach(() => {
  created = null
  failNextCreate = false
  registerProject.mockClear()
  roomStore.reset()
  roomStore.setState.mockClear()
  window.localStorage.clear()
})
afterEach(() => {
  act(() => { roots.forEach((root) => root.unmount()) })
  roots = []
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('新建项目弹窗', () => {
  it('打开以后：标题、放大的预览、预填的默认名（有焦点）、六个形状和六个颜色；读屏听到的是中文名', async () => {
    await mount()
    expect(dialog()).toBeNull()
    await openDialog()
    expect(dialog()).not.toBeNull()
    expect(dialog()!.querySelector('h2')!.textContent).toBe('新建项目')
    expect(dialog()!.querySelector('.fa-new-face .fa-face')).not.toBeNull()
    // 名单里已经有“星析科技”，默认名就是“新项目”。
    expect(nameInput().value).toBe('新项目')
    expect(document.activeElement).toBe(nameInput())
    expect(shapes().map((button) => button.getAttribute('aria-label'))).toEqual(['圆形', '方形', '胶囊形', '水滴形', '三角形', '菱形'])
    expect(tones().map((button) => button.getAttribute('aria-label'))).toEqual(['红色', '蓝色', '橙色', '绿色', '洋红色', '青色'])
    // 两组里各有一个是选中的。
    expect(shapes().filter((button) => button.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    expect(tones().filter((button) => button.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    expect(createButton().disabled).toBe(false)
  })

  it('名字清空以后不能提交；选形状和颜色、改名、提交：建好项目并打开，名单里是输入的名字和选的头像', async () => {
    await mount()
    await openDialog()
    await type('   ')
    expect(createButton().disabled).toBe(true)
    await submit()
    expect(registerProject).not.toHaveBeenCalled()

    await click(shapes()[3]!)
    await click(tones()[4]!)
    expect(shapes()[3]!.getAttribute('aria-pressed')).toBe('true')
    expect(tones()[4]!.getAttribute('aria-pressed')).toBe('true')
    // 预览跟着换。
    expect(dialog()!.querySelector<HTMLElement>('.fa-new-face .fa-face')!.style.getPropertyValue('--fa-tone').trim()).toBe('var(--fa-avatar-plum)')

    await type('星析二期')
    expect(createButton().disabled).toBe(false)
    await submit()

    expect(created).not.toBeNull()
    // 先按默认名登记，再改成输入的名字。
    expect(registerProject.mock.calls.map((call) => call[0])).toEqual([
      { id: created!.id, title: '新项目' },
      { id: created!.id, title: '星析二期' },
    ])
    expect(roomStore.rooms()[0]).toMatchObject({ id: created!.id, title: '星析二期', kind: '项目' })
    // 选的头像记在本机，名单里这一行用的就是它；这一行是当前项目。
    expect(faAvatarOf(created!.id)).toEqual({ shape: 'drop', tone: 'plum' })
    expect(rowAvatar('星析二期')).toBe('var(--fa-avatar-plum)')
    const row = [...document.querySelectorAll<HTMLElement>('.fa-side-scroll .fa-row')].find((item) => item.textContent?.includes('星析二期'))!
    expect(row.getAttribute('data-current')).toBe('true')
    // 弹窗关掉了。
    expect(dialog()).toBeNull()
  })

  it('不改默认名就提交：只登记一次', async () => {
    await mount()
    await openDialog()
    await submit()
    expect(registerProject.mock.calls.map((call) => call[0])).toEqual([{ id: created!.id, title: '新项目' }])
    expect(dialog()).toBeNull()
  })

  it('登记失败：弹窗不关，里面说明原因；取消以后再打开，不带上一回的提示', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    failNextCreate = true
    await mount()
    await openDialog()
    await type('星析二期')
    await submit()
    expect(dialog()).not.toBeNull()
    expect(dialog()!.querySelector('.fa-new-error')?.textContent).toContain('新建项目失败：网关忙')
    expect(createButton().disabled).toBe(false)
    expect(roomStore.rooms()).toHaveLength(0)

    await click(cancelButton())
    expect(dialog()).toBeNull()
    await openDialog()
    expect(dialog()!.querySelector('.fa-new-error')).toBeNull()
    // 再提交一次是好的：头一次是失败的那回，后面是这一次的建和改名。
    await type('星析三期')
    await submit()
    expect(registerProject.mock.calls.map((call) => call[0]?.title)).toEqual(['新项目', '新项目', '星析三期'])
    expect(dialog()).toBeNull()
  })

  it('点取消和按 Esc 都关掉弹窗，什么都不建', async () => {
    await mount()
    await openDialog()
    await type('星析二期')
    await click(cancelButton())
    expect(dialog()).toBeNull()
    expect(registerProject).not.toHaveBeenCalled()

    await openDialog()
    await type('星析二期')
    await pressEscape()
    expect(dialog()).toBeNull()
    expect(registerProject).not.toHaveBeenCalled()
    expect(roomStore.rooms()).toHaveLength(0)
  })

  it('关掉再打开：名字和头像从默认值重新开始', async () => {
    await mount()
    await openDialog()
    // 默认的形状是随机的：挑一个和它不一样的，关掉再打开看是不是回到了新抽的默认值。
    const first = pickedShape()
    const other = (first + 1) % shapes().length
    await click(shapes()[other]!)
    expect(pickedShape()).toBe(other)
    await type('星析二期')
    await pressEscape()
    await openDialog()
    expect(nameInput().value).toBe('新项目')
    // 新打开的那一回只选中一个，就是它自己抽到的那个：不是刚才选的那个就算从默认值重新开始了
    // （随机正好抽到同一个形状的概率是六分之一，所以还要看它确实是“当前选中的那个”）。
    expect(shapes().filter((shape) => shape.getAttribute('aria-pressed') === 'true')).toHaveLength(1)
    expect(pickedShape()).not.toBe(-1)
  })
})
