/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sentry/electron/renderer', () => ({ captureException: vi.fn() }))

// 宿主那两组用例只关心开和关，两个弹窗换成会数自己被画了几次的按钮。
const renders = vi.hoisted(() => ({ parent: 0, settings: 0, connect: 0 }))
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaSettingsDialog', () => ({
  FaSettingsDialog: (props: { open: boolean; onOpenChange: (open: boolean) => void }) => {
    renders.settings += 1
    return <button type="button" id="mock-settings" data-open={String(props.open)} onClick={() => props.onOpenChange(false)}>设置</button>
  },
}))
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaNewProjectDialog', () => ({
  FaNewProjectDialog: () => null,
}))
vi.mock('../src/renderer/src/fa-workbench/dialogs/FaConnectDialog', () => ({
  FaConnectDialog: (props: { open: boolean; onOpenChange: (open: boolean) => void }) => {
    renders.connect += 1
    return <button type="button" id="mock-connect" data-open={String(props.open)} onClick={() => props.onOpenChange(false)}>连接应用</button>
  },
}))

import { FaDialog } from '../src/renderer/src/fa-workbench/dialogs/FaDialog'
import { FaDialogs, openFaDialog } from '../src/renderer/src/fa-workbench/dialogs/FaDialogs'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'

// 这里刻意不 mock @radix-ui/react-dialog：用真的弹窗库验证关闭、Esc 和出错隔离。
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let roots: Root[] = []
let containers: HTMLElement[] = []

async function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  containers.push(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => { root.render(element) })
  return root
}
const rerender = async (root: Root, element: React.ReactElement) => {
  await act(async () => { root.render(element) })
}
// 真实浏览器里的按键事件可以被拦下，构造时要把 cancelable 打开，否则 preventDefault 不起作用。
const pressEscape = async () => {
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
}

afterEach(() => {
  act(() => { roots.forEach((root) => root.unmount()) })
  roots = []
  containers.forEach((container) => container.remove())
  containers = []
  vi.restoreAllMocks()
})

describe('工作台弹窗外壳', () => {
  it('打开后内容在弹窗里，带一个关闭按钮；点关闭通知外面', async () => {
    const onOpenChange = vi.fn()
    await mount(<FaDialog open onOpenChange={onOpenChange} title="设置"><p>弹窗里的内容</p></FaDialog>)
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('弹窗里的内容')
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    // 读屏标题是“设置”，只给读屏，页面上不另显示一遍。
    const heading = dialog.querySelector('.fa-sr-only')!
    expect(heading.textContent).toBe('设置')
    const close = dialog.querySelector<HTMLButtonElement>('.fa-dlg-close')!
    expect(close.getAttribute('aria-label')).toBe('关闭')
    await act(async () => { close.click() })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('里面还开着抽屉或确认框时，Esc 和点遮罩只关里层；里层关了以后才轮到弹窗', async () => {
    const onOpenChange = vi.fn()
    const content = (nested: boolean) => (
      <FaDialog open onOpenChange={onOpenChange} title="设置">
        <p>弹窗里的内容</p>
        {nested ? <div className="src-scrim" /> : null}
      </FaDialog>
    )
    const root = await mount(content(true))
    // 鼠标左键按在弹窗外面，要等松开（click）才算一次“点外面”。
    const pressOutside = async () => {
      const overlay = document.querySelector('.fa-dlg-overlay')!
      await act(async () => {
        overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse' }))
        overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
      })
    }
    await pressEscape()
    expect(onOpenChange).not.toHaveBeenCalled()
    await pressOutside()
    expect(onOpenChange).not.toHaveBeenCalled()

    await rerender(root, content(false))
    await pressEscape()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('里层都关了以后，点弹窗外面关弹窗', async () => {
    const onOpenChange = vi.fn()
    await mount(<FaDialog open onOpenChange={onOpenChange} title="设置"><p>弹窗里的内容</p></FaDialog>)
    const overlay = document.querySelector('.fa-dlg-overlay')!
    await act(async () => {
      overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse' }))
    })
    // 只按下、没松开：还不算。
    expect(onOpenChange).not.toHaveBeenCalled()
    await act(async () => { overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })) })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('里层的确认框自己不响应 Esc 时，Esc 替它点一下遮罩；弹窗留着', async () => {
    const onOpenChange = vi.fn()
    const backdropClick = vi.fn()
    const root = await mount(
      <FaDialog open onOpenChange={onOpenChange} title="设置">
        <p>弹窗里的内容</p>
        <div className="data-wipe-confirm-overlay" onClick={backdropClick}><button type="button">确认删除</button></div>
      </FaDialog>,
    )
    await pressEscape()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(backdropClick).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()

    // 里层是挂在窗口上的（不在弹窗的节点里面）也算里层。
    const outside = document.createElement('div')
    outside.className = 'src-scrim'
    document.body.appendChild(outside)
    await pressEscape()
    expect(onOpenChange).not.toHaveBeenCalled()
    outside.remove()
  })

  it('内容自己带可见标题时，弹窗的读屏标题指向它', async () => {
    await mount(
      <FaDialog open onOpenChange={() => {}} labelledBy="my-title"><h1 id="my-title">连接应用</h1></FaDialog>,
    )
    expect(document.querySelector('[role="dialog"]')!.getAttribute('aria-labelledby')).toBe('my-title')
  })

  it('里面的页面出错时，只在弹窗里说明原因，外面的界面照常', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function Crasher(): never { throw new Error('分区坏了') }
    await mount(
      <>
        <p id="outside">弹窗外面的界面</p>
        <FaDialog open onOpenChange={() => {}} title="设置"><Crasher /></FaDialog>
      </>,
    )
    const alert = document.querySelector('[role="dialog"]')!.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('加载失败：分区坏了')
    expect(document.getElementById('outside')!.textContent).toBe('弹窗外面的界面')
  })
})

describe('两个弹窗的宿主', () => {
  const state = () => ['mock-settings', 'mock-connect']
    .map((id) => `${id}=${(document.getElementById(id) as HTMLElement).dataset.open}`).join(' ')

  it('openFaDialog 开哪一个，同一时间只开一个；点关闭以后都不开', async () => {
    await mount(<FaOwnershipProvider><FaDialogs /></FaOwnershipProvider>)
    expect(state()).toBe('mock-settings=false mock-connect=false')
    await act(async () => { openFaDialog('settings') })
    expect(state()).toBe('mock-settings=true mock-connect=false')
    await act(async () => { openFaDialog('connect') })
    expect(state()).toBe('mock-settings=false mock-connect=true')
    await act(async () => { (document.getElementById('mock-connect') as HTMLButtonElement).click() })
    expect(state()).toBe('mock-settings=false mock-connect=false')
  })

  it('开和关不重画外面的组件；外面重画时它也不跟着重画', async () => {
    function Parent({ tick }: { tick: number }) {
      renders.parent += 1
      return <FaOwnershipProvider><span>外面 {tick}</span><FaDialogs /></FaOwnershipProvider>
    }
    renders.parent = 0
    renders.settings = 0
    renders.connect = 0
    const root = await mount(<Parent tick={0} />)
    expect(renders).toEqual({ parent: 1, settings: 1, connect: 1 })

    await act(async () => { openFaDialog('settings') })
    expect(renders.parent).toBe(1)
    expect(renders.settings).toBe(2)

    await rerender(root, <Parent tick={1} />)
    expect(renders.parent).toBe(2)
    expect(renders.settings).toBe(2)

    await act(async () => { (document.getElementById('mock-settings') as HTMLButtonElement).click() })
    expect(renders.parent).toBe(2)
    expect(renders.settings).toBe(3)
  })
})
