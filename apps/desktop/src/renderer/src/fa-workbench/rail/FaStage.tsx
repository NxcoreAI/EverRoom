/**
 * 一摞页的外壳：一级页在底下，二级、三级页从右边滑上来压在上面。
 *
 * 三层同时画：底下的页让开一点，新的一层从右边进来，退出去的一层滑回右边、240ms 后拿掉。
 * 每次一摞变了都重新排一遍：
 * - 新出现的一层先按「进来」的起点画一帧，下一帧放到原位（整块横向滑入）。
 * - 不在新一摞里的层改成「退出去」，滑完再拿掉（退出滑回）。
 * - 剩下的层里，最上面那一层在原位，底下各层让开。
 * 测试环境没有 window.matchMedia，按「不做动画」处理，状态当场换好。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { prefersReducedMotion, FA_SLIDE_MS } from '../content/control/overlay'

export interface FaStageEntry {
  key: string
  node: ReactNode
}

type Phase = 'below' | 'entering' | 'above' | 'leaving' | 'gone'

export interface FaStageItem extends FaStageEntry {
  phase: Phase
  /** 退出去的方向：横版往右滑回，窄窗往下滑走。 */
  exit: 'left' | 'up'
}

const keysOf = (stack: readonly FaStageEntry[]): string => stack.map((entry) => entry.key).join('|')

const exitDirection = (): 'left' | 'up' => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'left'
  return window.matchMedia('(max-width: 600px)').matches ? 'up' : 'left'
}

/**
 * 管一摞页的进出。传进来的 stack 是「现在真正在的位置」；这里记着画出来的东西，包括还在滑走的层。
 */
export function useStage(stack: FaStageEntry[]): FaStageItem[] {
  // 一摞清空（关掉工作台那一页）时元素直接卸载，不做退出的动画。
  const wanted = stack
  const wantedKeys = keysOf(stack)
  const [items, setItems] = useState<FaStageItem[]>(() => wanted.map((entry) => ({ ...entry, phase: 'above', exit: 'left' })))
  const timers = useRef<number[]>([])
  // 上一次对齐时那一摞的 key：第一次对齐不算「进来」，没有退出的动画。
  const prevKeys = useRef<string | null>(null)

  useEffect(() => {
    const first = prevKeys.current === null
    if (wantedKeys === prevKeys.current) return
    prevKeys.current = wantedKeys
    for (const timer of timers.current) window.clearTimeout(timer)
    timers.current = []

    const reduced = prefersReducedMotion()
    const exit = exitDirection()
    const keep = new Set(wanted.map((entry) => entry.key))

    setItems((previous) => {
      const fresh = first ? [] : wanted.filter((entry) => !previous.some((item) => item.key === entry.key))
      const lastKey = wanted[wanted.length - 1]?.key
      const next: FaStageItem[] = wanted.map((entry) => ({
        ...entry,
        phase: entry.key === lastKey && fresh.some((one) => one.key === entry.key) && !reduced ? 'entering' : 'above',
        exit,
      }))
      for (const item of previous) {
        if (keep.has(item.key)) continue
        next.push({ ...item, phase: reduced ? 'gone' : 'leaving', exit })
      }
      if (reduced) {
        return next.filter((item) => !(item.phase === 'gone' && !keep.has(item.key)))
      }
      if (fresh.length && !reduced) {
        timers.current.push(window.setTimeout(() => {
          setItems((current) => current.map((item) => (item.phase === 'entering' ? { ...item, phase: 'above' } : item)))
        }, 16))
      }
      timers.current.push(window.setTimeout(() => {
        setItems((current) => {
          const kept = current.filter((item) => item.phase !== 'leaving')
          return kept.map((item, index) => ({ ...item, phase: index === kept.length - 1 ? 'above' : 'gone' }))
        })
      }, FA_SLIDE_MS + 40))
      return next
    })
  }, [wantedKeys]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    for (const timer of timers.current) window.clearTimeout(timer)
  }, [])

  return items
}

/** 一层的类名：进、出、让开。top 是还在的一摞里最上面那一层。
 *  above（已经压在上面）和 enter（正在进来）都盖在下面各层之上：换成整页不透明地滑进来，
 *  滑进来的那一层压着旧页走，屏幕上不会同时出现两份半透明的字。 */
export function stageClass(item: FaStageItem, top: boolean): string {
  const exitClass = item.exit === 'up' ? ' fa-st-exit-up' : ''
  return [
    'fa-st-level',
    item.key === 'general' ? 'fa-st-general' : '',
    item.phase === 'entering' ? 'fa-st-enter' : '',
    item.phase === 'above' ? 'fa-st-above' : '',
    item.phase === 'leaving' ? `fa-st-leave${exitClass}` : '',
    item.phase === 'below' && !top ? `fa-st-below${exitClass}` : '',
    item.phase === 'gone' ? 'fa-st-gone' : '',
  ].filter(Boolean).join(' ')
}

/** 每一层里滚的那一栏：滚动位置按 key 记。 */
const scrolls = new Map<string, number>()

export function scrollKey(el: HTMLElement | null, key: string): void {
  if (!el) return
  const box = el.querySelector<HTMLElement>('[data-stage-scroll]')
  if (box) scrolls.set(key, box.scrollTop)
}

/** 接管一层的滚动位置：挂在滚动的那个元素上，切走时记，回来时由舞台接上。 */
export function useStageScroll(key: string): RefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = ref.current
    const box = (el?.querySelector?.('[data-stage-scroll], .fa-cx-cbody') ?? el) as HTMLElement | null
    if (!box) return undefined
    box.scrollTop = scrolls.get(key) ?? 0
    const onScroll = (): void => { scrolls.set(key, box.scrollTop) }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scrolls.set(key, box.scrollTop)
      box.removeEventListener('scroll', onScroll)
    }
  }, [key])
  return ref as RefObject<HTMLElement | null>
}

/** 挂上来第一帧就把上一次的滚动位置接上（测试环境没有 DOM 时用它兜底）。 */
export function useRestoreScroll(key: string): (el: HTMLElement | null) => void {
  const done = useRef(false)
  return useCallback((el: HTMLElement | null) => {
    if (!el || done.current) return
    done.current = true
    const box = el.querySelector<HTMLElement>('[data-stage-scroll], .fa-cx-cbody')
    const saved = scrolls.get(key)
    if (box && saved !== undefined) box.scrollTop = saved
  }, [key])
}