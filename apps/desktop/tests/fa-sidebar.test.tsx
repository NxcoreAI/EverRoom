import { useEffect } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FaSidebarView } from '../src/shared/fa-workbench'
import { FaSidebar } from '../src/renderer/src/fa-workbench/FaSidebar'
import { closeFaDialog, faDialogKind } from '../src/renderer/src/fa-workbench/dialogs/store'
import { FaSidebarNav } from '../src/renderer/src/fa-workbench/FaSidebarNav'
import { FaWorkbenchProvider, useFaWorkbench, type FaWorkbenchClient } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'

// 新建项目要往房间状态里加一行：给一个最小的状态仓，照 React 的方式应用更新。
const roomStore = vi.hoisted(() => {
  const setState = vi.fn()
  return { setState, rooms: [] as Array<Record<string, unknown>> }
})
vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: roomStore.rooms, deletedRooms: [] },
    setState: roomStore.setState,
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))
vi.mock('../src/renderer/src/state/AccountContext', () => ({
  useAccount: () => ({ account: { authenticated: true, user: { id: 'u1', email: 'lin@example.com', name: '林一' } } }),
}))

const at = (dayOffset: number) => new Date(Date.now() + dayOffset * 86_400_000).toISOString()
const sidebar: FaSidebarView = {
  pendingCount: 1,
  steps: [],
  projects: [{
    projectRoomId: 'proj-xingxi', title: '星析科技', summary: null, dealId: null, dealType: null, round: null, fundingRound: '天使轮', askAmount: null, askCurrency: null,
    step: { n: 11, name: '会后反馈与跟进', gate: null, enteredAt: at(-38), days: 38 },
    presence: { mood: 'need', rank: 0, pendingInbox: 1, overdueTasks: 0, owed: 0, soonTasks: 0 },
  }],
  institutions: [],
}
const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => { throw new Error('not mounted') },
  project: async () => { throw new Error('not mounted') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not mounted') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}

const renderers: TestRenderer[] = []
const unmount = (renderer: TestRenderer) => {
  const index = renderers.indexOf(renderer)
  if (index >= 0) renderers.splice(index, 1)
  act(() => { renderer.unmount() })
}
afterEach(() => {
  renderers.splice(0).forEach(unmount)
  vi.unstubAllGlobals()
})
// 名单会定时刷新，网关状态要监听窗口事件：测试环境没有 window，给一个最小的。
beforeEach(() => {
  vi.stubGlobal('window', {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    setInterval: vi.fn(() => 0),
    clearInterval: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  })
})

const stringsOf = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) =>
  typeof child === 'string' ? [child] : stringsOf(child))
const textOf = (node: TestRenderer.ReactTestInstance): string => stringsOf(node).join('')
const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }

async function mount(element: React.ReactElement) {
  const renderer = TestRenderer.create(element)
  renderers.push(renderer)
  await flush()
  return renderer
}

describe('FA 名单一栏', () => {
  it('底部是账号和“连接应用”；点账号和胶囊各开一个弹窗；没有录音、设置、导入资料的行', async () => {
    const onOpenSettings = vi.fn()
    const onOpenConnect = vi.fn()
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client}>
          <FaSidebar activePage="home" onNavigate={vi.fn()} onOpenSettings={onOpenSettings} onOpenConnect={onOpenConnect} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    const navText = textOf(renderer.root.findByType('nav'))
    // 首页的六个标签竖排在名单上面，原“首页”那一行不再有。
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-side-tab').map((node) => textOf(node)))
      .toEqual(['概览', '项目', '投资人', '事件', '日历', '通讯录'])
    expect(navText).not.toContain('首页')
    for (const gone of ['录音', '设置', '导入资料']) expect(navText).not.toContain(gone)

    const me = renderer.root.findAll((node) => node.type === 'button').find((node) => node.props.className === 'fa-side-me')
    // 头像上只有账号的首字母；名字、套餐这些在设置弹窗里。
    expect(textOf(me!)).toBe('林')
    expect(me!.props['aria-label']).toBe('设置')
    await act(async () => { me!.props.onClick() })
    expect(onOpenSettings).toHaveBeenCalledTimes(1)

    const connect = renderer.root.findAll((node) => node.type === 'button').find((node) => node.props.className === 'fa-side-connect')
    expect(textOf(connect!)).toBe('连接应用')
    await act(async () => { connect!.props.onClick() })
    expect(onOpenConnect).toHaveBeenCalledTimes(1)
  })

  it('胶囊上带已连接应用的图标，最多三个', async () => {
    vi.stubGlobal('window', {
      setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
      clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
      setInterval: vi.fn(() => 0),
      clearInterval: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      nxcore: {
        sources: { list: async () => [{ id: 's1', kind: 'local-folder', name: '产品笔记' }] },
        nangoConnector: { status: async () => ({ connections: [{ id: 'c1', provider: 'gmail' }, { id: 'c2', provider: 'outlook' }] }) },
        obsidian: { list: async () => [] },
        agentAuth: {
          status: async () => ({ feishu: { userAuthorized: true }, tencentMeeting: { userAuthorized: false } }),
          onEvent: () => () => {},
        },
      },
    })
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client}>
          <FaSidebar activePage="home" onNavigate={vi.fn()} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    await flush()
    const icons = renderer.root.findAll((node) => node.props.className === 'fa-side-picons')[0]
    // 顺序：已授权的飞书，然后是本机文件夹和云端连接。
    expect(icons.children.filter((child) => typeof child !== 'string')).toHaveLength(3)
  })

  it('没收起时顶部的收起和搜索按钮调用传进来的处理函数；收起后顶部不放按钮，项目行只剩头像', async () => {
    const onToggleNav = vi.fn()
    const onOpenSearch = vi.fn()
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} collapsed onToggleNav={onToggleNav} onOpenSearch={onOpenSearch} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    // 窄栏的按钮都在底部（见 FaSidebar）。名单这一块顶部不放按钮，只多一条分隔线。
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-side-btn')).toHaveLength(0)
    expect(renderer.root.findAll((node) => node.props.className === 'fa-side-rule')).toHaveLength(1)
    // 窄栏里的标签只剩图标：读屏靠 aria-label，鼠标悬停靠 title 知道是哪一个。
    const tabs = renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-side-tab')
    expect(tabs.map((node) => node.props['aria-label'])).toEqual(['概览', '项目', '投资人', '事件', '日历', '通讯录'])
    expect(tabs.map(textOf)).toEqual(['', '', '', '', '', ''])

    unmount(renderer)
    const expanded = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} onToggleNav={onToggleNav} onOpenSearch={onOpenSearch} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    const top = expanded.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-side-btn')
    expect(top.map((node) => node.props['aria-label'])).toEqual(['收起侧栏', '搜索', '新建项目'])
    await act(async () => { top[0]!.props.onClick() })
    expect(onToggleNav).toHaveBeenCalledTimes(1)
    await act(async () => { top[1]!.props.onClick() })
    expect(onOpenSearch).toHaveBeenCalledTimes(1)
    // 没收起时没有分隔线；标签显示文字，不另加 aria-label。
    expect(expanded.root.findAll((node) => node.props.className === 'fa-side-rule')).toHaveLength(0)
    // 名称下面写真实融资轮次，不写环节。
    const subs = expanded.root.findAll((node) => node.props.className === 'fa-row-sub')
    expect(subs.map(textOf)).toEqual(['天使轮'])
    const expandedTabs = expanded.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-side-tab')
    expect(expandedTabs.map((node) => node.props['aria-label'])).toEqual([undefined, undefined, undefined, undefined, undefined, undefined])
  })

  it('收成窄栏后，底部从上到下是展开、新建项目、连接应用、账号头像；加号打开新建项目弹窗', async () => {
    const onOpenSettings = vi.fn()
    const onOpenConnect = vi.fn()
    const onToggleNav = vi.fn()
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client}>
          <FaSidebar activePage="home" onNavigate={vi.fn()} navMode="rail" onToggleNav={onToggleNav} onOpenSettings={onOpenSettings} onOpenConnect={onOpenConnect} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    const buttons = renderer.root.findByProps({ className: 'fa-side-foot' }).findAll((node) => node.type === 'button')
    expect(buttons.map((node) => node.props['aria-label'])).toEqual(['展开侧栏', '新建项目', '连接应用', '设置'])
    await act(async () => { buttons[0]!.props.onClick() })
    expect(onToggleNav).toHaveBeenCalledTimes(1)
    // 加号打开“新建项目”弹窗（弹窗本身在这一组用例之外，由工作台页面那一组测）。
    await act(async () => { buttons[1]!.props.onClick() })
    expect(faDialogKind()).toBe('new-project')
    closeFaDialog()
    await act(async () => { buttons[2]!.props.onClick() })
    await act(async () => { buttons[3]!.props.onClick() })
    expect(onOpenConnect).toHaveBeenCalledTimes(1)
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    // 窄栏里的“连接应用”只有一个图标，没有文字。
    expect(textOf(buttons[2]!)).toBe('')
  })

  it('没收尾处理函数时不画收起和搜索按钮，加号照旧在', async () => {
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={client}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-side-btn').map((node) => node.props['aria-label']))
      .toEqual(['新建项目'])
  })
})

describe('项目名单默认只列 5 个', () => {
  const twelve = Array.from({ length: 12 }, (_, index) => ({
    ...sidebar.projects[0]!,
    projectRoomId: `proj-${String(index + 1)}`,
    title: `项目${String(index + 1)}`,
  }))
  const clientOf = (projects: typeof twelve): FaWorkbenchClient => ({ ...client, sidebar: async () => ({ ...sidebar, projects }) })
  const rowNames = (renderer: TestRenderer) => renderer.root
    .findAll((node) => node.props.className === 'fa-row')
    .map((node) => textOf(node.findByProps({ className: 'fa-row-name' })))
  const moreButton = (renderer: TestRenderer) => renderer.root
    .findAll((node) => node.type === 'button' && node.props.className === 'fa-side-more')[0]

  it('先列 5 个；每点一次显示更多多 5 个；收起回到 5 个', async () => {
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={clientOf(twelve)}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    expect(rowNames(renderer)).toEqual(['项目1', '项目2', '项目3', '项目4', '项目5'])
    expect(textOf(moreButton(renderer)!)).toContain('显示更多')
    // 收起按钮还没出现：还停在第一步。
    expect(renderer.root.findAll((node) => node.props.className === 'fa-side-more')).toHaveLength(1)

    await act(async () => { moreButton(renderer)!.props.onClick() })
    expect(rowNames(renderer)).toHaveLength(10)
    await act(async () => { moreButton(renderer)!.props.onClick() })
    expect(rowNames(renderer)).toHaveLength(12)
    // 全部列出来了：只剩“收起”。
    const buttons = renderer.root.findAll((node) => node.props.className === 'fa-side-more')
    expect(buttons).toHaveLength(1)
    expect(textOf(buttons[0]!)).toBe('收起')

    await act(async () => { buttons[0]!.props.onClick() })
    expect(rowNames(renderer)).toHaveLength(5)
  })

  it('项目不超过 5 个时没有显示更多和收起', async () => {
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={clientOf(twelve.slice(0, 5))}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    expect(rowNames(renderer)).toHaveLength(5)
    expect(renderer.root.findAll((node) => node.props.className === 'fa-side-more')).toHaveLength(0)
  })

  it('点开一个项目，那一行浮到第一行；原来第一行往下让一格', async () => {
    // 和真实应用一样：打开项目要经过工作台的状态。这里在名单旁边挂一个组件替用户点。
    let openProjectOf: ((roomId: string) => void) | null = null
    function Opener() {
      const { openProject } = useFaWorkbench()
      useEffect(() => { openProjectOf = openProject })
      return null
    }
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={clientOf(twelve)}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} />
          <Opener />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    expect(rowNames(renderer)).toEqual(['项目1', '项目2', '项目3', '项目4', '项目5'])
    await act(async () => { openProjectOf!('proj-8') })
    await flush()
    // 点开的项目排第一行，其余保持原来的先后；还是只列 5 个。
    expect(rowNames(renderer)).toEqual(['项目8', '项目1', '项目2', '项目3', '项目4'])
    expect(renderer.root.findAll((node) => node.props.className === 'fa-row').map((node) => node.props['data-current']))
      .toEqual(['true', 'false', 'false', 'false', 'false'])

    // 再点另一个：新点的那一个到第一行，上一个回到它原来的位置。
    await act(async () => { openProjectOf!('proj-3') })
    await flush()
    expect(rowNames(renderer)).toEqual(['项目3', '项目1', '项目2', '项目4', '项目5'])
  })

  it('收成窄栏时全部列出，不画显示更多和收起', async () => {
    const renderer = await mount(
      <FaOwnershipProvider>
        <FaWorkbenchProvider client={clientOf(twelve)}>
          <FaSidebarNav activePage="home" onNavigate={vi.fn()} collapsed />
        </FaWorkbenchProvider>
      </FaOwnershipProvider>,
    )
    expect(rowNames(renderer)).toHaveLength(12)
    expect(renderer.root.findAll((node) => node.props.className === 'fa-side-more')).toHaveLength(0)
  })
})
