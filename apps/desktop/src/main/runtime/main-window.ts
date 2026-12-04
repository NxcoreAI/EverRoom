import type { BrowserWindow } from 'electron'

/**
 * 主窗口的单一登记处。应用里除了主窗口，还有预览的悬浮返回按钮这类小窗；
 * BrowserWindow.getAllWindows()[0] 不保证拿到主窗口，需要主窗口的地方都从这里取。
 */
let primary: BrowserWindow | null = null

export function setPrimaryWindow(window: BrowserWindow | null): void {
  primary = window
}

export function getPrimaryWindow(): BrowserWindow | null {
  return primary && !primary.isDestroyed() ? primary : null
}