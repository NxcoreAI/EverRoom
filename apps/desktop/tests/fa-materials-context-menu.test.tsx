/**
 * 资料“文档和文件”里文件行的右键菜单：只有文件行带菜单，菜单里是“在访达中显示”；
 * 选中后按原文件名把文件复制到“下载/EverRoom/”再定位。文档和网页不带这个菜单。
 *
 * 测试环境没有 DOM，右键菜单库的弹层要它；这组用例把弹层换成直接渲染菜单内容的替身，
 * 右键、键盘菜单键这些打开方式由库自己负责。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

// 工作台的外层要读房间状态；这组用例只验右键菜单，给一个空状态仓。
vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: [], deletedRooms: [] },
    setState: () => {},
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))
vi.mock('@radix-ui/react-context-menu', async () => {
  const React = await import('react')
  const passthrough = ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children)
  return {
    Root: passthrough,
    Trigger: passthrough,
    Portal: passthrough,
    Content: ({ className, children }: { className?: string; children: React.ReactNode }) => React.createElement('div', { className }, children),
    Item: ({ onSelect, children }: { onSelect?: () => void; children: React.ReactNode }) =>
      React.createElement('button', { type: 'button', role: 'menuitem', onClick: onSelect }, children),
  }
})

import type { FaMaterialItem } from '../src/shared/fa-workbench'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { FaMaterialsList } from '../src/renderer/src/fa-workbench/rail/FaMaterialsList'
import { FaMaterialMenuContent } from '../src/renderer/src/fa-workbench/rail/FaMaterialMenu'

const at = new Date().toISOString()
const ITEMS: FaMaterialItem[] = [
  { kind: 'doc', id: 'doc-bp', title: 'BP v3.2', at, detail: 'import' },
  { kind: 'file', id: 'file-model', title: '财务模型.xlsx', at, detail: 'XLSX' },
  { kind: 'web', id: 'web-1', title: '澜峰资本官网', at, detail: null },
]

const exportReveal = vi.fn(async () => {})
const renderers: TestRenderer[] = []

afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  delete (globalThis as { window?: unknown }).window
  exportReveal.mockClear()
})

/** 测试环境没有 DOM：给一个最小 window，只有给渲染层用的东西。 */
function setup(platform = 'darwin'): void {
  const target = Object.assign(Object.create(null), {
    nxcore: { platform, files: { exportReveal } },
    navigator: { languages: ['zh-CN'], language: 'zh-CN' },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  })
  ;(globalThis as { window?: unknown }).window = target
}

const flush = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }) }
const hasClass = (node: TestRenderer.ReactTestInstance, name: string): boolean =>
  typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name)
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child as TestRenderer.ReactTestInstance))).join('')

async function mount(platform?: string): Promise<TestRenderer> {
  setup(platform)
  const client = { sidebar: async () => ({ projects: [] }), materials: async () => ({ items: ITEMS }) } as never
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaWorkbenchProvider client={client}>
        <FaMaterialsList roomId="room-1" filter="all" onFilterChange={() => {}} onOpenDocument={() => {}} />
      </FaWorkbenchProvider>,
    )
  })
  await flush()
  renderers.push(renderer)
  return renderer
}

describe('资料文件行的右键菜单', () => {
  it('菜单里只有“在访达中显示”，选中后按原文件名复制一份再定位', async () => {
    const renderer = await mount()
    const menus = renderer.root.findAll((node) => node.type === 'div' && hasClass(node, 'fa-menu'))
    expect(menus).toHaveLength(1)
    const items = menus[0]!.findAll((node) => node.type === 'button' && node.props.role === 'menuitem')
    expect(items.map(textOf)).toEqual(['在访达中显示'])
    await act(async () => { items[0]!.props.onClick?.() })
    await flush()
    expect(exportReveal).toHaveBeenCalledWith('file-model', '财务模型.xlsx')
  })

  it('文档和网页没有这个菜单：清单里只有一份菜单，属于文件行', async () => {
    const renderer = await mount()
    const rows = renderer.root.findAll((node) => node.type === 'button' && node.props['data-fa-material'])
    expect(rows).toHaveLength(2)
    // 文件行外只能出现一个菜单。
    expect(renderer.root.findAllByType(FaMaterialMenuContent)).toHaveLength(1)
    expect(rows.some((row) => row.props['data-fa-material'] === 'file-model')).toBe(true)
  })

  it('窗口系统是 Windows 时，菜单写成“在文件夹中打开”', async () => {
    const renderer = await mount('win32')
    const items = renderer.root.findAll((node) => node.type === 'button' && node.props.role === 'menuitem')
    expect(items.map(textOf)).toEqual(['在文件夹中打开'])
  })

  it('文件通道不可用时，行下面的提示写明原因', async () => {
    const renderer = await mount()
    ;(globalThis as unknown as { window: { nxcore: { files: unknown } } }).window.nxcore.files = {}
    const item = renderer.root.findAll((node) => node.type === 'button' && node.props.role === 'menuitem')[0]!
    await act(async () => { item.props.onClick?.() })
    await flush()
    const notice = renderer.root.findAll((node) => node.type === 'p' && node.props.role === 'status')
    expect(notice.map(textOf).join('')).toContain('重启应用')
  })
})