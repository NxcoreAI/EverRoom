import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useLocale } from '@/i18n/LocaleContext'

/**
 * 对话区（右边那一栏）的开合。收起来以后内容区排到窗口右边，只留一条细边，细边中间有个按钮把对话区放回来。
 * 记在本机：换到别的页面再回来、或者重启应用，还是上次的样子。
 */
const CHAT_OPEN_KEY = 'everroom:fa:chat-open:v1'

let open = true
let loaded = false
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function load(): void {
  if (loaded) return
  loaded = true
  try {
    open = typeof window === 'undefined' || window.localStorage.getItem(CHAT_OPEN_KEY) !== 'closed'
  } catch {
    // 读不到就按开着。
  }
}

function setPanelOpen(next: boolean): void {
  if (next === open) return
  open = next
  try { window.localStorage.setItem(CHAT_OPEN_KEY, next ? 'open' : 'closed') } catch { /* 记不住就只管这一次 */ }
  emit()
}

const snapshot = (): boolean => open

export function useFaChatOpen(): { open: boolean; setOpen: (next: boolean) => void } {
  const value = useSyncExternalStore(subscribe, snapshot)
  const setOpen = useCallback((next: boolean) => { setPanelOpen(next) }, [])
  return { open: value, setOpen }
}

load()

/** 用户按了收起或展开按钮以后，焦点该落到哪个按钮上。按下去的那个按钮藏起来了，焦点不能跟着丢。 */
let focusAfterToggle: 'reopen' | 'collapse' | null = null

/** 用户按了收起（next 为 false）或展开（next 为 true）按钮。button 是被按的那一个。 */
export function toggleFaChatPanel(next: boolean, button: HTMLElement | null): void {
  focusAfterToggle = typeof document !== 'undefined' && button !== null && document.activeElement === button
    ? (next ? 'collapse' : 'reopen')
    : null
  setPanelOpen(next)
}

/** 取走上面记下的那一个，取过就清掉。 */
export function takeFocusAfterToggle(): 'reopen' | 'collapse' | null {
  const next = focusAfterToggle
  focusAfterToggle = null
  return next
}

/** 回到默认（开着），并且忘掉记着的样子。测试之间用。 */
export function resetFaChatOpenForTests(): void {
  open = true
  loaded = true
  focusAfterToggle = null
  try { window.localStorage.removeItem(CHAT_OPEN_KEY) } catch { /* 没有存储就算了 */ }
  emit()
}

/** 中间栏右上角的收起按钮。它和收起后的展开按钮在同一个角落：收起以后内容区一直排到这里，
 * 按钮留在原处，位置不跳（2026-12-01 用户提的）。摆在身份行的右上角（RailHeader 的 chat 那一块）。 */
export function FaChatCollapse() {
  const { t } = useLocale()
  const label = t('faWorkbench:chat.hide')
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (takeFocusAfterToggle() === 'collapse') buttonRef.current?.focus()
  }, [])
  return (
    <button
      ref={buttonRef}
      type="button"
      className="fa-chat-reopen"
      aria-label={label}
      title={label}
      onClick={() => { toggleFaChatPanel(false, buttonRef.current) }}
    >
      <PanelRightClose aria-hidden="true" strokeWidth={1.8} />
    </button>
  )
}

/** 对话区收起时，那个位置上的展开按钮。在身份行里是同一个角落；内容区读不出来、身份行不在时由框架画在窗口右上角。 */
export function FaChatReopen({ fromRail = false }: { fromRail?: boolean }) {
  const { t } = useLocale()
  const label = t('faWorkbench:chat.show')
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (takeFocusAfterToggle() === 'reopen') buttonRef.current?.focus()
  }, [])
  return (
    <button
      ref={buttonRef}
      type="button"
      className="fa-chat-reopen"
      aria-label={label}
      title={label}
      {...(fromRail ? { 'data-fa-chat-toggle': 'rail' } : {})}
      onClick={() => { toggleFaChatPanel(true, buttonRef.current) }}
    >
      <PanelRightOpen aria-hidden="true" strokeWidth={1.8} />
    </button>
  )
}
