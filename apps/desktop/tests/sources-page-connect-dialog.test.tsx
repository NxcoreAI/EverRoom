// @vitest-environment happy-dom
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

// react-test-renderer 无法把 portal 挂到真实 DOM 容器——透传为普通子树
vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPortal: (children: React.ReactNode) => children,
}))

import { SourcesPage } from '../src/renderer/src/components/pages/SourcesPage'
import type { DataSourceSummary } from '../src/shared/sources'
import type { IngestEventDto } from '../src/shared/ingest'

const local = (id: string, name: string): DataSourceSummary => ({
  id, kind: 'local-folder', name, rootPath: `/Users/lin/${name}`, status: 'connected',
  fileCount: 3, versionCount: 5, totalBytes: 1024, lastSyncedAt: null, lastError: null, createdAt: '2026-11-01T00:00:00.000Z',
} as DataSourceSummary)

const EVENTS: IngestEventDto[] = Array.from({ length: 8 }, (_, index) => ({
  id: `evt-${String(index)}`, sourceKind: 'file', title: `进入记录 ${String(index)}`, filterStatus: 'passed',
  createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
} as IngestEventDto))

/** “连接应用”弹窗所需的 window.nxcore 最小实现：两个本地文件夹、一个 Gmail 连接。 */
function mockWindow() {
  // 预置“已引导”标记：否则已有的 Gmail 连接会触发首次引导弹窗，盖住弹窗。
  localStorage.setItem('nxcore:filter-guide:guided', JSON.stringify(['gmail', 'outlook', 'google-calendar', 'google-docs', 'notion', 'ics-calendar']))
  Object.assign(globalThis.window, {
    nxcore: {
      sources: {
        list: vi.fn(async () => [local('s1', '产品笔记'), local('s2', '尽调资料')]),
        onChanged: vi.fn(() => () => {}),
        listFiles: vi.fn(async () => []),
      },
      nangoConnector: {
        status: vi.fn(async () => ({
          enabled: true,
          connections: [{ id: 'c1', provider: 'gmail', service: 'gmail', connectionName: 'work@gmail.com', status: 'active', updatedAt: '2026-11-01T10:00:00.000Z' }],
          scopes: [],
          runs: [],
        })),
      },
      ingest: { listEvents: vi.fn(async (query: { limit: number }) => ({ items: EVENTS.slice(0, query.limit), total: EVENTS.length })) },
      migrations: { discover: vi.fn(async () => []), importNotionZip: vi.fn(async () => null) },
      obsidian: {
        list: vi.fn(async () => []),
        discover: vi.fn(async () => []),
        onChanged: vi.fn(() => () => {}),
        onDiscoveryChanged: vi.fn(() => () => {}),
      },
    },
  })
}

async function mount(element: React.ReactElement): Promise<TestRenderer.ReactTestRenderer> {
  let renderer: TestRenderer.ReactTestRenderer | null = null
  await act(async () => {
    renderer = TestRenderer.create(element)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return renderer!
}

const stringsOf = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) =>
  typeof child === 'string' ? [child] : stringsOf(child))
const textOf = (node: TestRenderer.ReactTestInstance): string => stringsOf(node).join('')

const connectRows = (renderer: TestRenderer.ReactTestRenderer): string[] => renderer.root
  .findAll((node) => node.type === 'button' && node.props.className === 'src-connect-row')
  .map((row) => textOf(row))
const connectedCards = (renderer: TestRenderer.ReactTestRenderer): string[] => renderer.root
  .findAll((node) => node.type === 'article' && node.props.className === 'src-card')
  .map((card) => textOf(card.findByType('h3')))
const chip = (renderer: TestRenderer.ReactTestRenderer, label: string) => renderer.root
  .findAll((node) => node.type === 'button' && node.props.className === 'fa-connect-chip')
  .find((node) => textOf(node) === label)!
const search = (renderer: TestRenderer.ReactTestRenderer) => renderer.root
  .findAll((node) => node.type === 'input')
  .find((node) => node.props.type === 'search')!
const type = async (renderer: TestRenderer.ReactTestRenderer, value: string) => {
  await act(async () => { search(renderer).props.onChange({ target: { value } }) })
}

describe('数据源页装进“连接应用”弹窗', () => {
  let renderer: TestRenderer.ReactTestRenderer | null = null

  afterEach(() => {
    renderer?.unmount()
    renderer = null
    Reflect.deleteProperty(globalThis.window, 'nxcore')
  })

  it('不出“数据源”页头，改成标题、已连接数、搜索和分类；已连接在前，待连接在后', async () => {
    mockWindow()
    renderer = await mount(<SourcesPage embedded />)

    const root = renderer.root.findByProps({ 'data-zone': 'pending' }).parent!.parent!
    expect(root.props.className).toBe('src-page src-page-embedded')
    expect(renderer.root.findByType('h1').props.children).toBe('连接应用')
    expect(renderer.root.findAllByProps({ className: 'fa-connect-count' }).map(textOf).join('')).toContain('已连接 3 个')
    expect(renderer.root.findAll((node) => node.type === 'button' && node.props.className === 'fa-connect-chip').map(textOf))
      .toEqual(['全部', '本地', '云服务', '本地导入'])

    // 已经连上的 Gmail 不再出现在待连接里。
    expect(connectedCards(renderer)).toEqual(['产品笔记', '尽调资料', 'Gmail'])
    const rows = connectRows(renderer)
    expect(rows.some((row) => row.includes('Gmail'))).toBe(false)
    expect(rows.some((row) => row.includes('Outlook'))).toBe(true)
    // 清单里每个应用右边都带着“连接”。
    expect(rows.every((row) => row.endsWith('连接'))).toBe(true)

    // 三个分区都在。结构里还是原来的顺序，画面上靠样式把已连接排到最前。
    expect(renderer.root.findAll((node) => node.type === 'section' && node.props['data-zone']).map((node) => node.props['data-zone']))
      .toEqual(['pending', 'connected', 'ingest'])
  })

  it('搜索词同时筛已连接和待连接；一类都不剩时不出这一段', async () => {
    mockWindow()
    renderer = await mount(<SourcesPage embedded />)
    await type(renderer, ' goo ')
    expect(connectRows(renderer).length).toBeGreaterThan(0)
    expect(connectRows(renderer).every((row) => row.toLowerCase().includes('goo'))).toBe(true)
    expect(connectedCards(renderer)).toEqual([])
    // 只剩待连接和最近进入两段。
    expect(renderer.root.findAll((node) => node.type === 'section' && node.props['data-zone']).map((node) => node.props['data-zone']))
      .toEqual(['pending', 'ingest'])

    await act(async () => { chip(renderer!, '本地').props.onClick() })
    // 本类里没有名字带 goo 的：给出一句“没有匹配的应用”。
    expect(connectRows(renderer)).toEqual([])
    expect(renderer.root.findByProps({ className: 'fa-connect-empty' }).props.children).toBe('没有匹配的应用')
  })

  it('分类只留本类的已连接和待连接', async () => {
    mockWindow()
    renderer = await mount(<SourcesPage embedded />)
    await act(async () => { chip(renderer!, '云服务').props.onClick() })
    expect(connectedCards(renderer)).toEqual(['Gmail'])
    expect(connectRows(renderer).some((row) => row.includes('GitHub'))).toBe(false)
    expect(connectRows(renderer).some((row) => row.includes('Outlook'))).toBe(true)
  })

  it('最近进入的“查看全部”还在弹窗里，带着返回', async () => {
    mockWindow()
    renderer = await mount(<SourcesPage embedded />)
    await act(async () => { renderer!.root.findByProps({ className: 'src-feed-more' }).props.onClick() })
    const page = renderer.root.findByProps({ 'data-subpage': 'ingest' })
    expect(page.props.className).toBe('src-page src-page-embedded')
    expect(renderer.root.findByProps({ className: 'src-back' })).toBeDefined()
    expect(renderer.root.findAllByProps({ className: 'src-feed-row' })).toHaveLength(EVENTS.length)
  })

  it('不传 embedded 时还是原来的一整页', async () => {
    mockWindow()
    renderer = await mount(<SourcesPage />)
    expect(renderer.root.findByProps({ className: 'page src-page' })).toBeDefined()
    expect(renderer.root.findByType('h1').props.children).toBe('数据源')
    expect(renderer.root.findAllByProps({ className: 'src-connect-row' })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ className: 'fa-connect-chip' })).toHaveLength(0)
    expect(renderer.root.findAllByProps({ className: 'src-connect-tile' }).length).toBeGreaterThan(0)
  })
})
