/**
 * 名单一栏的行重新排序时补一段位移动画：点开一个项目，它记进“最近打开”后跳到第一行，
 * 其余行各往上让一格。直接换顺序会让整列瞬间跳一下；这里把每一行从旧的纵向位置滑到新的位置。
 * 只处理纵向位移：行高、间距都不变，横向不动。
 *
 * 旧位置要在顺序改变之前记下：点一行时“最近打开”马上更新，React 会把新的顺序画出来；
 * 记晚一步，记到的就已经是新顺序了。第一次画出名单时没有旧位置，直接落位，不播。
 */
export interface FaRosterMotion {
  /** 在顺序改变之前调用：记下每一行现在的位置。一次变化只记一次，重复调用忽略。 */
  measure(): void
  /** 在 React 提交 DOM 之后调用：按记下的旧位置把每行滑到新位置。没记过、或者行数变了就不播。 */
  layout(): void
}

const ROW = '.fa-row'
const SHIFT_MS = 240
const SHIFT_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function startFaRosterMotion(container: HTMLElement): FaRosterMotion {
  let before: Map<string, number> | null = null

  const rows = (): Map<string, number> => {
    const tops = new Map<string, number>()
    for (const node of container.querySelectorAll<HTMLElement>(ROW)) {
      const key = node.dataset.rosterKey
      if (key) tops.set(key, node.getBoundingClientRect().top)
    }
    return tops
  }

  const measure = (): void => {
    if (before !== null || !container.isConnected) return
    before = rows()
  }

  const layout = (): void => {
    const previous = before
    before = null
    if (!container.isConnected || !previous) return
    const current = rows()
    // 行数变了（新建、删除项目）不播：此时哪一行盖住哪一行会跟着变，滑过去的画面没有意义。
    if (current.size !== previous.size) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    for (const [key, top] of current) {
      const from = previous.get(key)
      if (from === undefined) continue
      const shift = from - top
      if (Math.abs(shift) < 1) continue
      const node = container.querySelector<HTMLElement>(`${ROW}[data-roster-key="${CSS.escape(key)}"]`)
      if (!node) continue
      node.animate(
        [{ transform: `translateY(${String(shift)}px)` }, { transform: 'none' }],
        { duration: SHIFT_MS, easing: SHIFT_EASING },
      )
    }
  }

  return { measure, layout }
}