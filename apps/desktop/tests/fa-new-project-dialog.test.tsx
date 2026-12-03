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

import { FaSidebarNav } from '../src/renderer/src/fa-workbench/FaSidebarNav'
import { FaWorkbenchProvider, type FaWorkbenchClient } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaDialogs, openFaDialog } from '../src/renderer/src/fa-workbench/dialogs/FaDialogs'
import { FaFace } from '../src/renderer/src/fa-workbench/avatar'

/*
 * 新建项目弹窗，用真的弹窗库走一遍：打开、起名、提交、出错、取消。
 * 工作台页面那一组测试没有 DOM，弹窗库在那里什么都不画，所以这里单独测。
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const XINGXI = 'proj-xingxi'
const sidebar: FaSidebarView = {
  pendingCount: 0,
  steps: [],
  institutions: [],
  projects: [{
    projectRoomId: XINGXI, title: '星析科技', summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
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
  match: async () => ({ match: null }),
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
/** 名单里某个项目那一行的头像是什：img 就是 logo，不然是名字的缩写。 */
const rowAvatar = (title: string) => [...document.querySelectorAll<HTMLElement>('.fa-side-scroll .fa-row')]
  .find((row) => row.textContent?.includes(title))
  ?.querySelector<HTMLElement>('.fa-face')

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

describe('项目头像', () => {
  it('有 logo 时显示图片；图片打不开时换成名字的缩写', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(<FaFace who={{ roomId: 'r1', name: '星析科技', logo: 'https://example.com/logo.png' }} mood="calm" />)
    })
    const img = container.querySelector<HTMLImageElement>('.fa-face-img')!
    expect(img.getAttribute('src')).toBe('https://example.com/logo.png')
    expect(container.querySelector('.fa-face-initials')).toBeNull()
    await act(async () => { img.dispatchEvent(new Event('error')) })
    expect(container.querySelector('.fa-face-img')).toBeNull()
    expect(container.querySelector('.fa-face-initials')?.textContent).toBe('星析')
  })

  it('logo 是本地文件库的条目：按文件编号读出内容，换成图片显示', async () => {
    const scopes: string[] = []
    ;(window as unknown as { nxcore?: unknown }).nxcore = {
      files: { readDataUrl: async (fileId: string) => { scopes.push(fileId); return { dataUrl: 'data:image/png;base64,AAA' } } },
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(<FaFace who={{ roomId: 'r3', name: '星识科技', logo: 'file-0123456789ab' }} mood="calm" />)
    })
    await flush()
    expect(scopes).toEqual(['file-0123456789ab'])
    expect(container.querySelector<HTMLImageElement>('.fa-face-img')?.getAttribute('src')).toBe('data:image/png;base64,AAA')
    delete (window as unknown as { nxcore?: unknown }).nxcore
  })

  it('没有 logo 直接是名字的缩写；有状态时画圆点', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(<FaFace who={{ roomId: 'r2', name: 'Pavo 适境创新', logo: null }} mood="need" />)
    })
    expect(container.querySelector('.fa-face-initials')?.textContent).toBe('P适')
    expect(container.querySelector('.fa-face-dot')).not.toBeNull()
  })
})

describe('新建项目弹窗', () => {
  it('打开以后：标题、预填的默认名（有焦点）、起名框；不再选头像', async () => {
    await mount()
    expect(dialog()).toBeNull()
    await openDialog()
    expect(dialog()).not.toBeNull()
    expect(dialog()!.querySelector('h2')!.textContent).toBe('新建项目')
    // 名单里已经有“星析科技”，默认名就是“新项目”。
    expect(nameInput().value).toBe('新项目')
    expect(document.activeElement).toBe(nameInput())
    // 头像由项目的 logo 或名字决定，弹窗里没有形状和颜色可选。
    expect(dialog()!.querySelector('.fa-new-face')).toBeNull()
    expect(dialog()!.querySelectorAll('.fa-new-shape')).toHaveLength(0)
    expect(dialog()!.querySelectorAll('.fa-new-tone')).toHaveLength(0)
    expect(createButton().disabled).toBe(false)
  })

  it('名字清空以后不能提交；改名、提交：建好项目并打开，名单里是输入的名字和名字的缩写', async () => {
    await mount()
    await openDialog()
    await type('   ')
    expect(createButton().disabled).toBe(true)
    await submit()
    expect(registerProject).not.toHaveBeenCalled()

    await type('星析二期')
    expect(createButton().disabled).toBe(false)
    await submit()

    expect(created).not.toBeNull()
    // 弹窗里填的名字直接用来建，不再在名单里弹一次起名框。
    expect(registerProject.mock.calls.map((call) => call[0])).toEqual([
      { id: created!.id, title: '星析二期' },
    ])
    expect(roomStore.rooms()[0]).toMatchObject({ id: created!.id, title: '星析二期', kind: '项目' })
    // 新项目没有 logo，名单里这一行的头像是名字的前两个字；这一行是当前项目。
    const avatar = rowAvatar('星析二期')
    expect(avatar?.querySelector('.fa-face-initials')?.textContent).toBe('星析')
    expect(avatar?.querySelector('img')).toBeNull()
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
    // 再提交一次是好的：头一次是失败的那回，后面是这一次建的那一个。
    await type('星析三期')
    await submit()
    // 失败的那一次名也带进了建；这次弹窗收起时名单里多出上一次那一条，不影响这里的登记。
    expect(registerProject.mock.calls.map((call) => call[0]?.title)).toEqual(['星析二期', '星析三期'])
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

  it('关掉再打开：名字从默认值重新开始', async () => {
    await mount()
    await openDialog()
    await type('星析二期')
    await pressEscape()
    await openDialog()
    expect(nameInput().value).toBe('新项目')
  })
})