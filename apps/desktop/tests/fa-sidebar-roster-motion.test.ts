/** @vitest-environment happy-dom */
/**
 * 名单补间：点开项目后那一行跳到第一行，其余行让位。这里只测运动本身的规则：
 * 没记过旧位置时不播；行数不变时按纵向差值滑到新位置；行数变了不播；一次变化只播一次。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startFaRosterMotion } from '../src/renderer/src/fa-workbench/motion'

type FakeAnimation = Element['animate']
let animate: ReturnType<typeof vi.fn>

function rect(top: number): DOMRect {
  return { top, left: 0, right: 120, bottom: top + 46, width: 120, height: 46, x: 0, y: top, toJSON: () => ({}) } as DOMRect
}

function mountRoster(rows: Array<{ key: string; top: number }>): HTMLDivElement {
  const container = document.createElement('div')
  for (const row of rows) {
    const node = document.createElement('button')
    node.className = 'fa-row'
    node.dataset.rosterKey = row.key
    node.getBoundingClientRect = () => rect(node.dataset.top ? Number(node.dataset.top) : row.top)
    container.appendChild(node)
  }
  document.body.appendChild(container)
  return container
}

function moveRow(container: HTMLDivElement, key: string, top: number): void {
  const node = container.querySelector<HTMLElement>(`[data-roster-key="${key}"]`)
  if (node) node.dataset.top = String(top)
}

beforeEach(() => {
  animate = vi.fn<FakeAnimation>().mockReturnValue({} as Animation)
  Element.prototype.animate = animate as unknown as FakeAnimation
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('名单补间', () => {
  it('没记过旧位置时不播：第一次画出名单、或者行没重新排过', () => {
    const container = mountRoster([{ key: 'a', top: 10 }, { key: 'b', top: 60 }])
    const motion = startFaRosterMotion(container)
    motion.layout()
    motion.layout()
    expect(animate).not.toHaveBeenCalled()
  })

  it('行数不变时，每一行按旧位置到新位置的差值滑动；没动的行不播', () => {
    const container = mountRoster([{ key: 'a', top: 10 }, { key: 'b', top: 60 }, { key: 'c', top: 110 }])
    const motion = startFaRosterMotion(container)
    // 点开 c：先记旧位置，再换顺序。
    motion.measure()
    moveRow(container, 'c', 10)
    moveRow(container, 'a', 60)
    moveRow(container, 'b', 110)
    motion.layout()
    // 调用顺序跟着 DOM 顺序：a、b 各上移 50；c 从 110 滑到 10，起点下移 100。
    const calls = animate.mock.calls as unknown as Array<[Keyframe[], KeyframeAnimationOptions]>
    expect(calls.map(([frames]) => frames[0]?.transform)).toEqual([
      'translateY(-50px)', 'translateY(-50px)', 'translateY(100px)',
    ])
    for (const [, options] of calls) expect(options.duration).toBe(240)
  })

  it('行数变了（新建或删除项目）不播', () => {
    const container = mountRoster([{ key: 'a', top: 10 }, { key: 'b', top: 60 }])
    const motion = startFaRosterMotion(container)
    motion.measure()
    const added = document.createElement('button')
    added.className = 'fa-row'
    added.dataset.rosterKey = 'c'
    added.getBoundingClientRect = () => rect(110)
    container.appendChild(added)
    motion.layout()
    expect(animate).not.toHaveBeenCalled()
  })

  it('一次变化只记一次旧位置，也只播一次', () => {
    const container = mountRoster([{ key: 'a', top: 10 }, { key: 'b', top: 60 }])
    const motion = startFaRosterMotion(container)
    motion.measure()
    moveRow(container, 'a', 60)
    moveRow(container, 'b', 10)
    // 换过顺序以后再 measure：旧位置仍是换之前的那一份，不会被新顺序覆盖。
    motion.measure()
    motion.layout()
    motion.layout()
    expect(animate).toHaveBeenCalledTimes(2)
    const calls = animate.mock.calls as unknown as Array<[Keyframe[], KeyframeAnimationOptions]>
    expect(calls[0]?.[0][0]?.transform).toBe('translateY(-50px)')
    expect(calls[1]?.[0][0]?.transform).toBe('translateY(50px)')
  })
})