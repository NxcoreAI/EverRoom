import { join } from 'node:path'

import { BrowserWindow, ipcMain } from 'electron'

/**
 * 资料页文件预览左上角的悬浮按钮条：返回 + 极简切换。
 *
 * 内嵌 Office 预览是主进程的 WebContentsView，永远画在网页之上；网页里画的按钮会被它
 * 盖住。所以这些按钮单独住一个小窗：内容区上报「按钮条该在哪」，这里把顶到主窗口
 * 的同一个位置上显示出来。返回发回 close，主窗口里的预览据此收起。
 *
 * 极简切换：编辑器收起操作栏后，常规入口跟着操作栏一起消失（编辑器自己只在极简态
 * 留恢复条），这个钮负责把它切回来、再切回去。显隐状态的事实在编辑器渲染层，
 * 这里只发「切换」，不记状态。
 *
 * 窗口透明、无边框、不可聚焦（点它不抢走编辑器的输入焦点）；挪位置用 setBounds，
 * 不用改窗口大小（改大小会重排页面、闪一下）。
 */

/** 按钮条：返回钮 + 极简切换钮，中间隔 6 像素；比按钮大一圈，给圆角阴影留位置。 */
const FLOAT_WINDOW_WIDTH = 32 + 6 + 32 + 2 * 6
const FLOAT_WINDOW_HEIGHT = 32 + 2 * 6
const BUTTON_INSET = 6

interface FloatRect {
  x: number
  y: number
  width: number
  height: number
}

function normalize(input: unknown): FloatRect | null {
  if (!input || typeof input !== 'object') return null
  const { x, y, width, height } = input as Partial<FloatRect>
  if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return { x: x!, y: y!, width: width!, height: height! }
}

export class OfficeFloatBack {
  private window: BrowserWindow | null = null
  private visible = false
  private disposed = false
  private readonly onClose: () => void
  private readonly onToggleChrome: () => void

  constructor(
    private readonly main: BrowserWindow,
    onClose: () => void,
    onToggleChrome: () => void,
  ) {
    this.onClose = onClose
    this.onToggleChrome = onToggleChrome
    ipcMain.on('office:float-back-show', this.handleShow)
    ipcMain.on('office:float-back-hide', this.handleHide)
    ipcMain.on('office:float-back-close', this.handleClose)
    ipcMain.on('office:float-back-toggle-chrome', this.handleToggleChrome)
    const onMove = (): void => this.reposition()
    main.on('move', onMove)
    main.on('resize', onMove)
    // 主窗口最小化、隐藏（Cmd+H）时按钮一起收；回来时按原来的状态再摆好。
    main.on('minimize', this.handleMainHidden)
    main.on('hide', this.handleMainHidden)
    main.on('restore', this.handleMainShown)
    main.on('show', this.handleMainShown)
    this.onMainMoved = onMove
  }

  private readonly onMainMoved: () => void

  /** 目标矩形 = 预览左上角按钮条的左上角（相对主窗口内容区，CSS 像素）。 */
  private rect: FloatRect | null = null

  private readonly handleShow = (event: Electron.IpcMainEvent, input: unknown): void => {
    if (this.disposed || event.sender !== this.main.webContents) return
    const rect = normalize(input)
    if (!rect) return
    this.rect = rect
    this.show()
  }

  private readonly handleHide = (event: Electron.IpcMainEvent): void => {
    if (this.disposed || event.sender !== this.main.webContents) return
    this.hide()
  }

  /**
   * 按钮窗里点了返回：先把这个按钮窗藏起来再告诉主窗口收预览。
   * 藏这一下不能交给主窗口那边做——那边下一步是卸掉预览，卸载时会先关掉这个窗，
   * 窗口跟着就没了，再发的消息没人收。
   */
  private readonly handleClose = (event: Electron.IpcMainEvent): void => {
    if (this.disposed || !this.window || event.sender !== this.window.webContents) return
    this.hide()
    this.onClose()
  }

  /**
   * 按钮条上按了「极简切换」：让注册表给当前预览实例发一条切换。
   * 显隐状态的事实在编辑器渲染层，切过去是什么样由它自己决定。
   */
  private readonly handleToggleChrome = (event: Electron.IpcMainEvent): void => {
    if (this.disposed || !this.window || event.sender !== this.window.webContents) return
    this.onToggleChrome()
  }

  private show(): void {
    const window = this.ensureWindow()
    if (!window) return
    this.visible = true
    if (this.main.isMinimized() || !this.main.isVisible()) return
    this.reposition()
    window.showInactive()
  }

  /** 主窗口最小化/隐藏：按钮先收起来，但记住它本来该在。 */
  private readonly handleMainHidden = (): void => {
    if (this.window && !this.window.isDestroyed()) this.window.hide()
  }

  /** 主窗口回来：本来该显示的按钮重新摆好。 */
  private readonly handleMainShown = (): void => {
    if (this.visible) this.show()
  }

  private hide(): void {
    this.visible = false
    if (this.window && !this.window.isDestroyed()) this.window.hide()
  }

  private reposition(): void {
    const rect = this.rect
    const window = this.window
    if (!this.visible || !rect || !window || window.isDestroyed() || this.main.isDestroyed()) return
    const content = this.main.getContentBounds()
    window.setBounds({
      x: Math.round(content.x + rect.x - BUTTON_INSET),
      y: Math.round(content.y + rect.y - BUTTON_INSET),
      width: FLOAT_WINDOW_WIDTH,
      height: FLOAT_WINDOW_HEIGHT,
    })
  }

  private ensureWindow(): BrowserWindow | null {
    if (this.window && !this.window.isDestroyed()) return this.window
    if (this.main.isDestroyed()) return null
    const window = new BrowserWindow({
      width: FLOAT_WINDOW_WIDTH,
      height: FLOAT_WINDOW_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      // 不抢焦点：点按钮时编辑器的光标位置不动。
      focusable: false,
      parent: this.main,
      title: 'EverRoom',
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    // 子窗口本来就画在父窗口的原生视图之上，不需要常驻置顶——常驻会让切到别的应用时按钮也留在最前面。
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (process.env.ELECTRON_RENDERER_URL) {
      void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/office-float-back.html`)
    } else {
      void window.loadFile(join(__dirname, '../renderer/office-float-back.html'))
    }
    window.on('closed', () => { if (this.window === window) this.window = null })
    this.window = window
    return window
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    ipcMain.removeListener('office:float-back-show', this.handleShow)
    ipcMain.removeListener('office:float-back-hide', this.handleHide)
    ipcMain.removeListener('office:float-back-close', this.handleClose)
    ipcMain.removeListener('office:float-back-toggle-chrome', this.handleToggleChrome)
    if (!this.main.isDestroyed()) {
      this.main.removeListener('move', this.onMainMoved)
      this.main.removeListener('resize', this.onMainMoved)
      this.main.removeListener('minimize', this.handleMainHidden)
      this.main.removeListener('hide', this.handleMainHidden)
      this.main.removeListener('restore', this.handleMainShown)
      this.main.removeListener('show', this.handleMainShown)
    }
    if (this.window && !this.window.isDestroyed()) this.window.close()
    this.window = null
  }
}