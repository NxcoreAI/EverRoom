/**
 * 搜索结果点了以后，怎么把界面带到那一条：把请求交给页面里的某一处，再等那一行画出来，滚到它、高亮一下。
 *
 * 页面里的状态有的放在模块里（投资人页、事件页、日历页的仓），有的在组件里（项目里的机构清单、资料块）。
 * 这里不直接去改它们：每一处自己登记“接到请求怎么办”（onFaReveal，或组件里的 useFaReveal），
 * 搜索只管把请求交出去。那一处还没挂上来（页面刚切过去）时请求先等着，它一登记就交。
 */
import { useEffect } from 'react'
import type { FaSearchReveal } from './types'

type FaRevealHandler = (request: FaSearchReveal) => void

const handlers = new Map<string, Set<FaRevealHandler>>()
/** 还没有人接的请求。同一处只留最新的一条；放得太久（那一处根本不存在）就丢掉。 */
let waiting: Array<{ request: FaSearchReveal; at: number }> = []
const WAIT_LIMIT = 8000

function pruneWaiting(): void {
  const now = Date.now()
  waiting = waiting.filter((item) => now - item.at < WAIT_LIMIT)
}

/** 登记一处怎么响应请求。状态放在模块里的页面在模块加载时调一次。返回的函数用来取消登记。 */
export function onFaReveal(kind: string, handler: FaRevealHandler): () => void {
  let set = handlers.get(kind)
  if (!set) {
    set = new Set()
    handlers.set(kind, set)
  }
  set.add(handler)
  // 登记以前就有等着交给这一处的请求：现在交出去。
  pruneWaiting()
  const due = waiting.filter((item) => item.request.kind === kind)
  waiting = waiting.filter((item) => item.request.kind !== kind)
  for (const item of due) handler(item.request)
  const mine = set
  return () => { mine.delete(handler) }
}

/** 组件里用：挂着的时候响应请求，卸载就不再响应。handler 要是不变的（useCallback），不然每次重画都重新登记一遍。 */
export function useFaReveal(kind: string, handler: FaRevealHandler): void {
  useEffect(() => onFaReveal(kind, handler), [kind, handler])
}

/** 把请求交给某一处。那一处已经登记了就马上交；还没有就等着。 */
export function requestFaReveal(request: FaSearchReveal): void {
  const set = handlers.get(request.kind)
  if (set && set.size > 0) {
    for (const handler of set) handler(request)
    return
  }
  pruneWaiting()
  waiting = [...waiting.filter((item) => item.request.kind !== request.kind), { request, at: Date.now() }]
}

/** 测试之间用：把登记和等着的请求都清掉。 */
export function resetFaReveal(): void {
  handlers.clear()
  waiting = []
}

/** 刚改了要打开哪里：等这一帧画完再开始找。 */
export function afterPaint(step: () => void): void {
  const later = (): void => { window.setTimeout(step, 0) }
  if (typeof window.requestAnimationFrame !== 'function') {
    later()
    return
  }
  window.requestAnimationFrame(() => { window.requestAnimationFrame(later) })
}

const FOCUSABLE = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'])

/** 整块内容的锚点（立项评估、交割、按周的安排这些区块）：只滚过去，不高亮。一整块铺上颜色太重。 */
const SECTION_ANCHOR = /^#fa-sec-|^\.fa-srch-at-/

/**
 * 等选择器对应的那个元素画出来，把它滚到眼前、高亮一下；它自己能获得焦点的话，焦点也跟过去。
 * 整块的锚点只滚过去。数据还在路上时它会晚一点才出来，所以最多等 timeout 这么久。
 */
export function revealNode(selector: string, timeout = 4000): void {
  afterPaint(() => {
    const started = performance.now()
    const tick = (): void => {
      const node = document.querySelector<HTMLElement>(selector)
      if (node) {
        node.scrollIntoView({ block: 'center', inline: 'nearest' })
        if (node.tabIndex >= 0 || FOCUSABLE.has(node.tagName)) node.focus({ preventScroll: true })
        if (SECTION_ANCHOR.test(selector)) return
        node.classList.add('fa-srch-flash')
        window.setTimeout(() => { node.classList.remove('fa-srch-flash') }, 2000)
        return
      }
      if (performance.now() - started < timeout) window.setTimeout(tick, 50)
    }
    tick()
  })
}

/** 等这一帧画完、选择器对应的元素在了，再做一件事（进了项目再把文件交给内容区预览）。 */
export function whenDrawn(selector: string, done: () => void, timeout = 4000): void {
  afterPaint(() => {
    const started = performance.now()
    const tick = (): void => {
      if (document.querySelector(selector)) {
        done()
        return
      }
      if (performance.now() - started < timeout) window.setTimeout(tick, 50)
    }
    tick()
  })
}
