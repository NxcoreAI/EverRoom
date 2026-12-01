/**
 * 项目“资料”里的资料整理结果（2026-12-01 改）：没有东西的段不画，份数只写有数的几样。
 * 用户说没有相关的数据就不用显示出来。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaMaterialsSummary } from '../src/shared/fa-materials'
import { MaterialsIntelligence } from '../src/renderer/src/fa-workbench/content/MaterialsIntelligence'
import { LocaleProvider } from '../src/renderer/src/i18n/LocaleContext'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

const ROOM = 'proj-xingxi'

/** 一份整理结果：没给的段就是空的。 */
const summaryOf = (parts: Partial<FaMaterialsSummary> = {}): FaMaterialsSummary => ({
  roomId: ROOM,
  state: 'ready',
  lastRun: null,
  counts: { files: 0, evidences: 0, conflicts: 0, decisions: 0, gaps: 0, web: 0 },
  items: [],
  conflicts: [],
  gaps: [],
  web: [],
  ...parts,
})

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const textOf = (node: TestRenderer.ReactTestInstance): string => node.children
  .flatMap((child) => (typeof child === 'string' ? [child] : textOf(child))).join('')
const byClass = (renderer: TestRenderer, name: string): TestRenderer.ReactTestInstance[] =>
  renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))

async function mountMaterials(parts: Partial<FaMaterialsSummary>) {
  vi.stubGlobal('document', { documentElement: { lang: '' }, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => undefined, removeEventListener: () => undefined })
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: { language: 'zh-CN' },
    nxcore: {
      faMaterials: { summary: async () => summaryOf(parts) },
      locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: async () => undefined },
    },
  })
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <LocaleProvider>
        <MaterialsIntelligence roomId={ROOM} onOpenDocument={vi.fn()} />
      </LocaleProvider>,
    )
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  renderers.push(renderer)
  return renderer
}

const titles = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-label').map((node) => {
  // 标题那一格：标题文字 ＋ 计数。计数是单独的一格，这里只看文字那一段。
  const first = node.children[0]
  return typeof first === 'string' ? first : first ? textOf(first as TestRenderer.ReactTestInstance) : ''
})

describe('资料整理：没有数据的段不摆', () => {
  it('整理过但没有数据：只留上面那一段，写着份数；关键数据、对不上、缺口都不画', async () => {
    const renderer = await mountMaterials({})
    expect(titles(renderer)).toEqual(['资料整理'])
    const counts = textOf(byClass(renderer, 'fa-cx-item-meta')[0]!)
    // 只写有数的几样：没有冲突、没有缺口、没有联网核对，就只写份数。
    expect(counts).toBe('0 份资料')
  })

  it('有缺口、没有别的：只有缺口那一段，份数里写缺口，不写冲突和联网核对', async () => {
    const renderer = await mountMaterials({
      gaps: [{ key: 'pitch_deck', title: 'Pitch Deck 还没有', detail: '对外材料里常用的一份' }] as unknown as FaMaterialsSummary['gaps'],
      counts: { files: 2, evidences: 0, conflicts: 0, decisions: 0, gaps: 1, web: 0 },
    })
    expect(titles(renderer)).toEqual(['资料整理', '缺口'])
    const counts = textOf(byClass(renderer, 'fa-cx-item-meta')[0]!)
    expect(counts).toBe('2 份资料 · 缺口 1 个')
  })

  it('有联网核对、没有别的：份数里带上它', async () => {
    const renderer = await mountMaterials({
      web: [{ id: 'w1', itemKey: 'k', itemName: '员工人数', class: 'match', internalValue: '200 人', webValue: '200 人', retrievedAt: '2026-11-30', url: null, siteName: null, title: null }] as unknown as FaMaterialsSummary['web'],
      counts: { files: 1, evidences: 0, conflicts: 0, decisions: 0, gaps: 0, web: 1 },
    })
    expect(titles(renderer)).toEqual(['资料整理', '联网核对'])
    expect(textOf(byClass(renderer, 'fa-cx-item-meta')[0]!)).toBe('1 份资料 · 联网核对 1 条')
  })
})