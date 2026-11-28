/**
 * 总助手顶上的项目分布圆饼：每段多少、段怎么排、占比怎么写、颜色和状态的对应。
 * 测试环境没有 DOM，这里先测纯函数，再用 react-test-renderer 把组件画出来，确认段数、颜色和悬停说明。
 */
import TestRenderer, { act } from 'react-test-renderer'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { distributionPaths, FA_LIFE_FILL, FaDistributionDonut, shareText } from '../src/renderer/src/fa-workbench/content/DistributionDonut'

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
})

const render = (element: ReactElement): TestRenderer => {
  let renderer: TestRenderer | undefined
  act(() => { renderer = TestRenderer.create(element) })
  if (!renderer) throw new Error('没有画出来')
  renderers.push(renderer)
  return renderer
}

describe('圆饼的段', () => {
  it('按 Leads → Pass 的顺序排，个数为 0 的状态不画', () => {
    const { paths, total } = distributionPaths({ leads: 2, run: 3, pass: 5 })
    expect(total).toBe(10)
    expect(paths.map((path) => path.life)).toEqual(['leads', 'run', 'pass'])
    for (const path of paths) expect(path.d.startsWith('M ')).toBe(true)
  })

  it('只有一种状态时画满一整圈，不留缝', () => {
    const { paths, total } = distributionPaths({ follow: 4 })
    expect(total).toBe(4)
    expect(paths).toHaveLength(1)
    // 整圈：起点在顶部，终点回到顶部
    expect(paths[0]!.d).toContain('M 84.00 2.00')
    expect(paths[0]!.d.endsWith('Z')).toBe(true)
    expect(paths[0]!.d).toContain('A 82 82 0 1 1 84.00 2.00')
  })

  it('没有项目时一段都不画', () => {
    const { paths, total } = distributionPaths({})
    expect(total).toBe(0)
    expect(paths).toEqual([])
  })

  it('段的个数加起来等于总数', () => {
    const counts = { leads: 7, pitch: 3, run: 12, follow: 22, hold: 9, won: 3, lose: 4, pass: 9 }
    const { paths, total } = distributionPaths(counts)
    expect(total).toBe(69)
    expect(paths).toHaveLength(8)
  })
})

describe('占比文案', () => {
  it('整数不带小数点，其余保留一位', () => {
    expect(shareText(22, 69)).toBe('31.9%')
    expect(shareText(69, 69)).toBe('100%')
    expect(shareText(3, 69)).toBe('4.3%')
    expect(shareText(0, 0)).toBe('0%')
  })
})

describe('颜色和状态的对应', () => {
  it('八种状态各有自己的颜色', () => {
    expect(Object.keys(FA_LIFE_FILL).sort()).toEqual(['follow', 'hold', 'leads', 'lose', 'pass', 'pitch', 'run', 'won'].sort())
    expect(new Set(Object.values(FA_LIFE_FILL)).size).toBe(8)
  })
})

describe('画出来的样子', () => {
  const counts = { leads: 7, pitch: 3, run: 12, follow: 22, hold: 9, won: 3, lose: 4, pass: 9 }
  const pending = { leads: 1, follow: 2 }
  const examples = { follow: ['甲项目', '乙项目', '丙项目'] }
  const text = (node: TestRenderer.ReactTestInstance): string =>
    node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('')

  it('每段一个 path，颜色对得上；标题写名字，数字区写总数和要处理的个数', () => {
    const renderer = render(<FaDistributionDonut counts={counts} pending={pending} examples={examples} title="项目分布" />)
    const paths = renderer.root.findAll((node) => node.type === 'path')
    expect(paths).toHaveLength(8)
    expect(paths.map((path) => path.props.fill)).toEqual(Object.values(FA_LIFE_FILL))
    const label = renderer.root.findAll((node) => node.type === 'h2')
    expect(label).toHaveLength(1)
    expect(text(label[0]!)).toBe('项目分布')
    const all = text(renderer.root)
    expect(all).toContain('69')
    expect(all).toContain('个项目')
    expect(all).toContain('一共 3 个要你处理')
    // 不指的时候列出颜色说明，状态名和个数成对
    expect(all).toContain('Follow')
    expect(all).toContain('22')
    expect(renderer.root.findAll((node) => node.type === 'ul').length).toBe(1)
  })

  it('指到一段，换成这一段的名字、个数、要处理的个数和几个项目名', () => {
    const renderer = render(<FaDistributionDonut counts={counts} pending={pending} examples={examples} title="项目分布" />)
    const follow = renderer.root.findAll((node) => node.type === 'path').find((node) => node.props.fill === FA_LIFE_FILL.follow)
    if (!follow) throw new Error('没有 Follow 这一段')
    act(() => { follow.props.onMouseEnter() })
    const all = text(renderer.root)
    expect(all).toContain('22')
    expect(all).toContain('Follow')
    expect(all).toContain('其中 2 个要你处理')
    expect(all).toContain('甲项目、乙项目、丙项目')
  })

  it('个数为 0 的状态不画段', () => {
    const renderer = render(<FaDistributionDonut counts={{ leads: 2, won: 1 }} pending={{}} examples={{}} title="项目分布" />)
    const paths = renderer.root.findAll((node) => node.type === 'path')
    expect(paths).toHaveLength(2)
    expect(paths.map((path) => path.props.fill)).toEqual([FA_LIFE_FILL.leads, FA_LIFE_FILL.won])
  })
})