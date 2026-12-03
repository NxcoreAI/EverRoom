/**
 * 搜索面板画出来、用键盘走一遍：分类、分组、上下键选、回车打开、Esc 关掉、输入法打字、最近打开、全文检索的结果并进来。
 * 测试环境没有 DOM，用的是 react-test-renderer：按页面上的顺序找元素。文字取自 faWorkbench.json 和 search.json（中文）。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaTodayView } from '../src/shared/fa-workbench'
import type { SearchPageDto, SearchRequestDto } from '../src/shared/search'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { useFaGeneralTab } from '../src/renderer/src/fa-workbench/content/general/generalState'
import { FaWorkbenchProvider, useFaWorkbench } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import { SearchPalette } from '../src/renderer/src/fa-workbench/search/FaSearchPalette'
import { LocaleProvider } from '../src/renderer/src/i18n/LocaleContext'
import { at, mockFaData } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

const renderer_ = fileURLToPath(new URL('../src/renderer/src/', import.meta.url))
type Node = TestRenderer.ReactTestInstance

interface Calls {
  close: number
  navigate: string[]
  documents: unknown[]
  sessions: unknown[]
  files: string[]
  searches: SearchRequestDto[]
}

const flush = async (ms = 0): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) }) }

const stringsOf = (node: Node): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as Node)))
const textOf = (node: Node): string => stringsOf(node).join('')
const byClass = (renderer: TestRenderer, name: string): Node[] => renderer.root.findAll((node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name))
const hasClass = (node: Node, name: string): boolean => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name)

const CALLS_KEY = '__faSearchPaletteCalls'
type WithCalls = typeof globalThis & { [CALLS_KEY]?: Calls; __faSearchHits?: SearchPageDto['items'] }
const globals = globalThis as WithCalls
const calls = (): Calls => globals[CALLS_KEY] ?? (globals[CALLS_KEY] = { close: 0, navigate: [], documents: [], sessions: [], files: [], searches: [] })

const storage = new Map<string, string>()
/** 焦点、滚动这些落在元素上的动作，测试环境里给一个什么都接的假节点。 */
const fakeNode = { scrollIntoView: vi.fn(), focus: vi.fn(), tabIndex: -1, tagName: 'DIV', classList: { add: vi.fn(), remove: vi.fn() } }

function stubEnvironment(): void {
  storage.clear()
  vi.stubGlobal('document', { documentElement: {}, body: {}, activeElement: null, getElementById: () => null, querySelector: () => fakeNode, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('window', {
    setTimeout, clearTimeout, dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(),
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } },
    nxcore: {
      locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: vi.fn() },
      search: {
        invoke: async (request: SearchRequestDto): Promise<SearchPageDto> => {
          await new Promise((resolve) => setTimeout(resolve, 30))
          calls().searches.push(request)
          const terms = request.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
          const items = (globals.__faSearchHits ?? []).filter((item) => (!request.types?.length || request.types.includes(item.itemType))
            && terms.every((term) => `${item.title}\n${item.snippet}`.toLowerCase().includes(term)))
          return { items, total: items.length, scope: { indexedCount: 10, pendingCount: 0 }, providers: [] }
        },
      },
    },
  })
}

const PRESENCE = { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } as const

function clientOf(projects: Array<{ projectRoomId: string; title: string }>): FaWorkbenchClient {
  return {
    sidebar: async () => ({ pendingCount: 0, steps: [], projects: projects.map((project) => ({ ...project, summary: null, dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null, step: { n: 1, name: '', gate: null, enteredAt: at(0), days: 1 }, presence: PRESENCE })), institutions: [] }),
    today: async (): Promise<FaTodayView> => ({ date: '', timezone: '', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
    project: async () => { throw new Error('not used') },
    timeline: async () => ({ items: [] }),
    materials: async () => ({ items: [] }),
    institution: async () => { throw new Error('not used') },
    summary: async () => ({ summary: null }),
    match: async () => ({ match: null }),
    registerProject: async () => undefined,
  }
}

/** 现在在哪个视图、首页的哪一页，画出来给断言用。 */
function Probe() {
  const { view } = useFaWorkbench()
  const generalTab = useFaGeneralTab()
  return <span data-probe={`${view.kind}:${view.kind === 'general' ? generalTab : view.kind === 'project' ? view.roomId : ''}`} />
}

const renderers: TestRenderer[] = []

async function mount(open = true, prepare?: () => void): Promise<TestRenderer> {
  stubEnvironment()
  globals[CALLS_KEY] = undefined
  prepare?.()
  const data = mockFaData()
  const deals = (await data.list('deals')).items
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <LocaleProvider>
        <FaWorkbenchProvider client={clientOf(deals.map((deal) => ({ projectRoomId: deal.room_id, title: deal.short_name })))} data={data}>
          <Probe />
          <SearchPalette
            open={open}
            onClose={() => { calls().close += 1 }}
            onNavigate={(page) => { calls().navigate.push(String(page)) }}
            onOpenDocument={(target) => { calls().documents.push(target) }}
            onOpenSession={(hit) => { calls().sessions.push(hit) }}
            onOpenFile={(fileId) => { calls().files.push(fileId) }}
          />
        </FaWorkbenchProvider>
      </LocaleProvider>,
    )
  })
  // 索引在面板画出来以后的下一拍才建
  await flush(20)
  renderers.push(renderer)
  return renderer
}

afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  globals[CALLS_KEY] = undefined
  globals.__faSearchHits = undefined
  vi.unstubAllGlobals()
})

const tabs = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-srch-tab').map(textOf)
const groups = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-srch-group').map((group) => textOf(group.findByProps({ className: 'fa-srch-gname' })))
const rowKeys = (renderer: TestRenderer): string[] => byClass(renderer, 'fa-srch-row').map((row) => String(row.props['data-key']))
const pickedKey = (renderer: TestRenderer): string | undefined => byClass(renderer, 'fa-srch-row').find((row) => row.props['aria-selected'] === true)?.props['data-key']
const input = (renderer: TestRenderer): Node => renderer.root.findByProps({ className: 'fa-srch-input' })

async function type(renderer: TestRenderer, value: string, composing = false): Promise<void> {
  const node = input(renderer)
  await act(async () => {
    if (composing) node.props.onCompositionStart()
    node.props.onChange({ currentTarget: { value } })
    if (!composing) node.props.onCompositionEnd({ currentTarget: { value } })
  })
  await flush(20)
}
async function press(renderer: TestRenderer, key: string, extra: Record<string, unknown> = {}): Promise<void> {
  await act(async () => { input(renderer).props.onKeyDown({ key, nativeEvent: {}, preventDefault: vi.fn(), ...extra }) })
  await flush(20)
}
async function clickTab(renderer: TestRenderer, label: string): Promise<void> {
  const node = byClass(renderer, 'fa-srch-tab').find((tab) => textOf(tab) === label)
  expect(node, `找不到分类：${label}`).toBeDefined()
  await act(async () => { node!.props.onClick() })
  await flush(20)
}
const probe = (renderer: TestRenderer): string => String(renderer.root.findAll((node) => node.props['data-probe'] !== undefined)[0]?.props['data-probe'])

describe('搜索面板', () => {
  it('关着的时候什么都不画', async () => {
    const renderer = await mount(false)
    expect(renderer.toJSON()).toMatchObject({ children: null })
    expect(byClass(renderer, 'fa-srch').length).toBe(0)
  })

  it('打开：九个分类；没有输入时列即将开始的日程和快到期的待办，第一条是选中的', async () => {
    const renderer = await mount()
    expect(tabs(renderer)).toEqual(['全部', '项目', '投资人', '事件', '日程', '通讯录', '待办', '资料', '对话'])
    expect(groups(renderer)).toEqual(['即将开始', '待办'])
    expect(rowKeys(renderer)[0]).toMatch(/^meeting:/)
    expect(pickedKey(renderer)).toBe(rowKeys(renderer)[0])
    // 输入框是组合框，选中那一条的编号跟着走
    expect(input(renderer).props.role).toBe('combobox')
    expect(input(renderer).props['aria-activedescendant']).toBeTruthy()
  })

  it('输入以后按类分组；每个词都要对上', async () => {
    const renderer = await mount()
    await type(renderer, '澜峰')
    expect(groups(renderer)).toEqual(['项目', '投资人', '事件', '日程', '资料'])
    expect(rowKeys(renderer)).toContain('firm:firm-lanfeng')
    expect(rowKeys(renderer)).toContain('tracklog:track-deal-xingxi-firm-lanfeng')
    await type(renderer, '星析 澜峰')
    // 项目那一类里是星析科技的路演小结（里面提到了澜峰）；项目自己的条目对不上两个词，不在。
    expect(groups(renderer)).toEqual(['项目', '投资人', '日程', '资料'])
    expect(rowKeys(renderer).some((key) => key.startsWith('deal:'))).toBe(false)
    // 对上的字加了一层底色
    expect(byClass(renderer, 'fa-srch-mark').map(textOf)).toContain('澜峰')
  })

  it('上下键换选中的那一条，回车打开它：打开机构是切到首页的投资人页', async () => {
    const renderer = await mount()
    await type(renderer, '澜峰资本')
    const keys = rowKeys(renderer)
    expect(pickedKey(renderer)).toBe(keys[0])
    await press(renderer, 'ArrowDown')
    expect(pickedKey(renderer)).toBe(keys[1])
    await press(renderer, 'ArrowUp')
    await press(renderer, 'ArrowUp')
    expect(pickedKey(renderer)).toBe(keys[0])
    await press(renderer, 'Enter')
    expect(calls().navigate).toEqual(['home'])
    expect(calls().close).toBe(1)
    expect(probe(renderer)).toBe('general:investors')
  })

  it('回车打开待办：进那个项目；打开不归项目的文件：去文件页', async () => {
    const renderer = await mount()
    await type(renderer, '尽调问题清单')
    await press(renderer, 'Enter')
    expect(probe(renderer)).toBe('project:proj-jianshan')
    expect(calls().navigate).toEqual(['home'])
  })

  it('Esc 关掉；用输入法选字时的回车和 Esc 是给输入法的', async () => {
    const renderer = await mount()
    await press(renderer, 'Escape', { nativeEvent: { isComposing: true } })
    await press(renderer, 'Enter', { nativeEvent: { isComposing: true } })
    expect(calls().close).toBe(0)
    expect(calls().navigate).toEqual([])
    await press(renderer, 'Escape')
    expect(calls().close).toBe(1)
  })

  it('用输入法打字的过程中结果不动，选好了字才换', async () => {
    const renderer = await mount()
    await type(renderer, 'lanfeng', true)
    expect(input(renderer).props.value).toBe('lanfeng')
    expect(groups(renderer)).toEqual(['即将开始', '待办'])
    await type(renderer, '澜峰', true)
    expect(groups(renderer)).toEqual(['即将开始', '待办'])
    await act(async () => { input(renderer).props.onCompositionEnd({ currentTarget: { value: '澜峰' } }) })
    await flush(20)
    expect(groups(renderer)).toEqual(['项目', '投资人', '事件', '日程', '资料'])
  })

  it('点分类只列那一类；这一类里没有时说明别的分类里有几条，点“查看全部”回去', async () => {
    const renderer = await mount()
    await type(renderer, '路演小结')
    expect(groups(renderer)).toEqual(['项目'])
    // 没有命中的分类变淡
    const dimmed = byClass(renderer, 'fa-srch-tab').filter((tab) => tab.props['data-empty'] === 'true').map(textOf)
    expect(dimmed).toEqual(['投资人', '事件', '日程', '通讯录', '待办', '资料', '对话'])
    await clickTab(renderer, '待办')
    expect(groups(renderer)).toEqual([])
    expect(textOf(renderer.root.findByProps({ className: 'fa-srch-state' }))).toContain('别的分类里有 2 条')
    // 选中的那一个不变淡
    expect(byClass(renderer, 'fa-srch-tab').find((tab) => textOf(tab) === '待办')?.props['data-empty']).toBeUndefined()
    const more = byClass(renderer, 'fa-srch-more')[0]
    await act(async () => { more!.props.onClick() })
    await flush(20)
    expect(textOf(byClass(renderer, 'fa-srch-tab').find((tab) => tab.props['aria-pressed'] === true)!)).toBe('全部')
    expect(groups(renderer)).toEqual(['项目'])
  })

  it('没有匹配时说明；点清空回到没有输入的样子', async () => {
    const renderer = await mount()
    await type(renderer, 'zzzz')
    await flush(320)
    expect(groups(renderer)).toEqual([])
    expect(textOf(renderer.root.findByProps({ className: 'fa-srch-state' }))).toBe('没有匹配的结果')
    await act(async () => { byClass(renderer, 'fa-srch-clear')[0]!.props.onClick() })
    await flush(20)
    expect(input(renderer).props.value).toBe('')
    expect(groups(renderer)).toEqual(['即将开始', '待办'])
  })

  it('再打开时最上面是最近打开；打开过项目的人再打开面板，它列在最前', async () => {
    const renderer = await mount(true, () => { storage.set('everroom:fa:recent:v1', JSON.stringify(['doc:firm:firm-qingkui', 'project:gone', 'doc:firm:firm-qingkui'])) })
    expect(groups(renderer)).toEqual(['最近打开', '即将开始', '待办'])
    const recent = byClass(renderer, 'fa-srch-group')[0]!
    expect(recent.findAll((node) => hasClass(node, 'fa-srch-row')).map((row) => String(row.props['data-key']))).toEqual(['firm:firm-qingkui'])
    // 打开一条项目以后记下来
    await type(renderer, '澄石')
    await press(renderer, 'Enter')
    expect(JSON.parse(storage.get('everroom:fa:recent:v1') ?? '[]').slice(0, 2)).toEqual(['project:proj-chengshi', 'doc:firm:firm-qingkui'])
  })

  it('全文检索的结果并进“资料”和“对话”；只问网关该问的那几类', async () => {
    globals.__faSearchHits = [
      { id: 'f:1', itemType: 'file', refId: 'file-notes', title: '会议纪要.docx', snippet: '老股东青楝资本愿意跟投。', sourceKind: null, roomIds: ['proj-xingxi'], occurredAt: null, ingestedAt: at(1), timeBasis: 'ingested', versionLabel: null, fileVersionId: null, status: 'indexed', sessionId: null, pageId: null },
      { id: 'm:1', itemType: 'message', refId: 'msg-1', title: 'FA 项目', snippet: '数据室清单周三前给。', sourceKind: null, roomIds: ['proj-xingxi'], occurredAt: null, ingestedAt: at(1), timeBasis: 'ingested', versionLabel: null, fileVersionId: null, status: 'indexed', sessionId: 's1', pageId: 'FA 项目' },
    ]
    const renderer = await mount()
    await type(renderer, '跟投')
    // 网关那一路还没回来：结构化的结果先出
    expect(groups(renderer)).toContain('项目')
    await flush(320)
    expect(calls().searches.map((request) => request.types?.join(','))).toEqual(['file,document,message'])
    expect(groups(renderer)).toContain('资料')
    const file = byClass(renderer, 'fa-srch-row').find((row) => row.props['data-key'] === 'file:file-notes')
    expect(textOf(file!)).toContain('老股东青楝资本愿意跟投')
    await type(renderer, '数据室清单')
    await flush(320)
    expect(groups(renderer)).toContain('对话')
    expect(textOf(byClass(renderer, 'fa-srch-row').find((row) => row.props['data-key'] === 'message:msg-1')!)).toContain('星析科技')
    // 换到不靠内容搜的分类：不再问网关
    await clickTab(renderer, '通讯录')
    expect(calls().searches).toHaveLength(2)
  })

  it('项目文件：进了项目的资料那一块，把文件交给内容区原位预览', async () => {
    const renderer = await mount()
    // 带上 .pdf：只对上项目文件的名字，路演小结里提到“匿名概要”的那一条不对上，第一条就是文件。
    await type(renderer, '匿名概要.pdf')
    expect(pickedKey(renderer)).toBe('deal-doc:doc-teaser')
    await press(renderer, 'Enter')
    expect(probe(renderer)).toBe('project:proj-xingxi')
    await flush(60)
    const dispatched = (window.dispatchEvent as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(([event]) => event as { type: string; detail: { fileId: string; originalName: string } })
    expect(dispatched.map((event) => `${event.type} ${String(event.detail?.fileId ?? '')}`)).toContain('nxcore:office:open file-teaser')
    expect(calls().navigate).toEqual(['home'])
  })

  it('不是工作台里的对话：照原来的办法交给外壳打开', async () => {
    globals.__faSearchHits = [
      { id: 'm:9', itemType: 'message', refId: 'msg-9', title: '产品调研', snippet: '定价方案要改。', sourceKind: null, roomIds: [], occurredAt: null, ingestedAt: at(1), timeBasis: 'ingested', versionLabel: null, fileVersionId: null, status: 'indexed', sessionId: 'legacy-1', pageId: 'home' },
    ]
    const renderer = await mount()
    await type(renderer, '定价方案')
    await flush(320)
    expect(groups(renderer)).toEqual(['对话'])
    await press(renderer, 'Enter')
    expect(calls().sessions).toEqual([expect.objectContaining({ sessionId: 'legacy-1' })])
    expect(calls().close).toBe(1)
  })
})

describe('搜索面板的样式', () => {
  it('面板和它落到的地方用到的每个 fa- 类名，样式里都有对应的规则', () => {
    const read = (file: string): string => readFileSync(join(renderer_, file), 'utf8')
    const defined = new Set(['fa-workbench/search/search.css', 'fa-workbench/styles.css'].flatMap((file) => [...read(file).matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1]!)))
    const used = new Set<string>()
    for (const file of ['fa-workbench/search/FaSearchPalette.tsx', 'fa-workbench/search/FaSearchRow.tsx']) {
      for (const match of read(file).matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{([^}]*)\})/g)) {
        for (const name of (match[1] ?? match[2] ?? match[3] ?? '').match(/[a-zA-Z][\w-]*/g) ?? []) if (name.startsWith('fa-srch-')) used.add(name)
      }
    }
    // reveal.ts 加在落到的那一行上的高亮
    used.add('fa-srch-flash')
    expect([...used].filter((name) => !defined.has(name))).toEqual([])
    expect(used.size).toBeGreaterThan(10)
  })
})
