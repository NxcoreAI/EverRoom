import { MessageCircle } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'

/**
 * 对话区（右边那一栏）的开合。收起来以后内容区排到窗口右边，只留一条细边，细边中间有个按钮把对话区放回来。
 * 每一页记各的（用户 2026-12-03 提的）：首页的每个页签、每个项目、每个二级页都记住自己的样子；没记过的默认收起。
 */
const CHAT_OPEN_KEY = 'everroom:fa:chat-open:v3'

/** 一页一份：页面记号 → 开或收。只记用户动过的页，没动过的按收起。 */
type ChatOpenMap = Record<string, 'open' | 'closed'>

let map: ChatOpenMap = {}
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
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(CHAT_OPEN_KEY) : null
    map = raw ? (JSON.parse(raw) as ChatOpenMap) : {}
  } catch {
    // 读不到就按收起。
    map = {}
  }
}

const openOf = (scope: string): boolean => map[scope] === 'open'

function setPanelOpen(scope: string, next: boolean): void {
  if (openOf(scope) === next) return
  map = { ...map, [scope]: next ? 'open' : 'closed' }
  try { window.localStorage.setItem(CHAT_OPEN_KEY, JSON.stringify(map)) } catch { /* 记不住就只管这一次 */ }
  emit()
}

/** 对话区开合跟着哪一页走。页面骨架用它包住自己那一摞，值就是这一页的记号。 */
const FaChatScopeContext = createContext<string>('general:overview')

/** 现在挂在最上面的是哪一页：搜索、简报这些不经过按钮的展开也记在这一页名下。
 *  页面骨架每画一摞就报一次（见 setFaChatLayers）：最上面那一层、以及底下还在屏幕上的各层。 */
let layerScopes: { top: string; below: string[] } = { top: 'general:overview', below: [] }

export function FaChatScope({ scope, children }: { scope: string; children: ReactNode }) {
  return <FaChatScopeContext.Provider value={scope}>{children}</FaChatScopeContext.Provider>
}

/** 页面骨架每画一摞就报一次：最上面那一层和底下还在屏幕上的各层的记号（从下往上）。 */
export function setFaChatLayers(top: string, below: readonly string[]): void {
  layerScopes = { top, below: [...below] }
}

/** 最上面那一页现在是谁。 */
export function faChatTopScope(): string {
  return layerScopes.top
}

/** 这一幕是不是刚刚换过页：换页那一帧里底下各层还在滑走，搜索、简报要等换好再放对话区。 */
export function faChatSwitching(): boolean {
  return layerScopes.below.length > 0
}

/** 按页面记号取开合：页面骨架自己算得出记号，不等 Context 发。 */
export function useFaChatOpenOfScope(scope: string): { open: boolean; setOpen: (next: boolean) => void } {
  const open = useSyncExternalStore(subscribe, () => openOf(scope))
  const setOpen = useCallback((next: boolean) => { setPanelOpen(scope, next) }, [scope])
  return { open, setOpen }
}

export function useFaChatOpen(): { open: boolean; setOpen: (next: boolean) => void } {
  const scope = useContext(FaChatScopeContext)
  return useFaChatOpenOfScope(scope)
}

load()

/** 用户按了收起或展开按钮以后，焦点该落到哪个按钮上。按下去的那个按钮藏起来了，焦点不能跟着丢。 */
let focusAfterToggle: 'reopen' | 'collapse' | null = null

/** 用户按了收起（next 为 false）或展开（next 为 true）按钮。button 是被按的那一个。 */
export function toggleFaChatPanel(next: boolean, button: HTMLElement | null): void {
  togglePanelOf(faChatTopScope(), next, button)
}

/** 按下某一页的收放按钮：开合记到那一页名下。 */
function togglePanelOf(scope: string, next: boolean, button: HTMLElement | null): void {
  focusAfterToggle = typeof document !== 'undefined' && button !== null && document.activeElement === button
    ? (next ? 'collapse' : 'reopen')
    : null
  setPanelOpen(scope, next)
}

/** 取走上面记下的那一个，取过就清掉。 */
export function takeFocusAfterToggle(): 'reopen' | 'collapse' | null {
  const next = focusAfterToggle
  focusAfterToggle = null
  return next
}

/** 回到默认（收起），并且忘掉记着的样子。测试之间用。 */
export function resetFaChatOpenForTests(): void {
  map = {}
  loaded = true
  focusAfterToggle = null
  try { window.localStorage.removeItem(CHAT_OPEN_KEY) } catch { /* 没有存储就算了 */ }
  emit()
}

/** 窗口右上角的收起按钮。它和收起后的展开按钮是同一个钮、同一个位置：
 * 收起以后内容区一直排到窗口右边，按钮不跳地方（2026-12-01 用户提的）。
 * 传 scope 时按这一页开合；不传按现在最上面那一页（框架文件里一页一份，各传各的）。 */
export function FaChatCollapse({ scope }: { scope?: string }) {
  const { t } = useLocale()
  const top = faChatTopScope()
  const page = scope ?? top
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
      onClick={() => { togglePanelOf(page, false, buttonRef.current) }}
    >
      <MessageCircle aria-hidden="true" strokeWidth={1.8} />
    </button>
  )
}

/** 同一个位置上的展开按钮：收起以后点它把对话区放回来。 */
export function FaChatReopen({ scope }: { scope?: string }) {
  const { t } = useLocale()
  const top = faChatTopScope()
  const page = scope ?? top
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
      onClick={() => { togglePanelOf(page, true, buttonRef.current) }}
    >
      <MessageCircle aria-hidden="true" strokeWidth={1.8} />
    </button>
  )
}

/** 框架里的那一个钮：开着是收起，收了是展开。按传进来的 scope 取这一页的开合。 */
export function RailToggleOfScope({ scope }: { scope: string }) {
  const { open } = useFaChatOpenOfScope(scope)
  return open ? <FaChatCollapse scope={scope} /> : <FaChatReopen scope={scope} />
}

/** 右上角的那一个钮：开着是收起，收了是展开。框架在窗口右上角摆它。 */
export function RailToggle() {
  const { open } = useFaChatOpen()
  return open ? <FaChatCollapse /> : <FaChatReopen />
}
