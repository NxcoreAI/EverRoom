/**
 * 项目内容区的 wiki 标签：数据取该项目的房间，一个状态各画一句；页面正文和双链走同一套渲染。
 * 用 react-test-renderer（测试环境没有 DOM），文字取自 faWorkbench.json（中文）。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

// 图谱画布要 pixi 的 DOM 环境；这组用例只验目录、正文和状态，画布换成空壳。
vi.mock('../src/renderer/src/components/context-room/ported/components/WikiGraphCanvas', () => ({
  WIKI_CLUSTERS: [],
  WikiGraphCanvas: () => null,
}))

vi.mock('../src/renderer/src/i18n/LocaleContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/i18n/LocaleContext')>()
  return {
    ...actual,
    useLocale: () => ({
      t: (message: string, values?: Record<string, string | number>) => actual.translate('zh-CN', message, values),
      locale: 'zh-CN',
    }),
  }
})
import { WikiBlock } from '../src/renderer/src/fa-workbench/content/WikiBlock'
import { FA_CONTENT_BLOCKS } from '../src/renderer/src/fa-workbench/content/FaProjectContent'

const PAGES = [
  { id: 'p1', title: '概览', type: 'page', path: 'wiki/overview.md' },
  { id: 'p2', title: '竞争格局', type: 'page', path: 'wiki/concepts/competition.md' },
]
const BODY: Record<string, string> = {
  'wiki/overview.md': '---\ntitle: 概览\n---\n\n# 星析科技 · 项目概览\n\n竞争见 [[竞争格局]]。',
  'wiki/concepts/competition.md': '# 竞争格局\n\n两家国内同行。',
}

function setNxcore(nxcore: unknown): void {
  vi.stubGlobal('window', Object.assign(Object.create(globalThis.window ?? {}), {
    nxcore,
    navigator: { languages: ['zh-CN'], language: 'zh-CN' },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  }))
}

function stubKnowledge(overrides: Partial<{ status: string; items: typeof PAGES; read: boolean }> = {}) {
  setNxcore({
    knowledge: {
      listWikiPages: async () => ({ status: overrides.status ?? 'ready', items: overrides.items ?? PAGES, pageCount: (overrides.items ?? PAGES).length }),
      readWikiPage: async (_roomId: string, ref: string) => {
        if (overrides.read === false) throw new Error('boom')
        return { ref, markdown: BODY[ref] ?? `# ${ref}` }
      },
      getWikiGraph: async () => ({ nodes: [], edges: [] }),
    },
  })
}

/** 挂上去，等清单和正文两轮异步都落定。 */
async function mount(roomId: string): Promise<TestRenderer.ReactTestRenderer> {
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(<WikiBlock roomId={roomId} />)
  })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  return renderer
}

const textOf = (renderer: TestRenderer.ReactTestRenderer): string =>
  renderer.root.findAll((node) => typeof node.type === 'string').map((node) => node.children.filter((child) => typeof child === 'string').join('')).join(' ')

const headings = (renderer: TestRenderer.ReactTestRenderer): string[] =>
  renderer.root.findAllByType('h3').map((node) => node.children.join(''))

const hasClass = (renderer: TestRenderer.ReactTestRenderer, className: string): boolean =>
  renderer.root.findAll((node) => typeof node.type === 'string' && String(node.props?.className ?? '').split(' ').includes(className)).length > 0

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('项目页的 wiki 标签', () => {
  it('五个原有标签之外还有 wiki 和云盘', () => {
    expect(FA_CONTENT_BLOCKS.map((block) => block.id)).toEqual(['overview', 'progress', 'investors', 'resources', 'activity', 'wiki', 'cloud'])
    expect(FA_CONTENT_BLOCKS.find((block) => block.id === 'wiki')?.label).toBe('faWorkbench:content.tab.wiki')
  })

  it('有 wiki 时：默认落在概览页，左目录列出全部页面', async () => {
    stubKnowledge()
    const renderer = await mount('proj-xingxi')
    expect(headings(renderer)).toContain('星析科技 · 项目概览')
    expect(textOf(renderer)).toContain('竞争格局')
    expect(hasClass(renderer, 'fa-wiki-tree')).toBe(true)
    expect(hasClass(renderer, 'fa-wiki-toggle')).toBe(true)
    renderer.unmount()
  })

  it('双链点了换到同一项目的另一页', async () => {
    stubKnowledge()
    const renderer = await mount('proj-xingxi')
    const link = renderer.root.findAll((node) => node.type === 'a' && String(node.props?.className ?? '').includes('context-room-wikilink'))[0]
    expect(link).toBeTruthy()
    await act(async () => { link!.props.onClick({ preventDefault: () => {} }) })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    expect(headings(renderer)).toContain('竞争格局')
    renderer.unmount()
  })

  it('还没 wiki：一句说明，不画空目录', async () => {
    stubKnowledge({ status: 'none', items: [] })
    const renderer = await mount('proj-chengshi')
    expect(textOf(renderer)).toContain('这个项目还没有 wiki')
    expect(hasClass(renderer, 'fa-wiki-tree')).toBe(false)
    expect(hasClass(renderer, 'fa-wiki-toggle')).toBe(false)
    renderer.unmount()
  })

  it('构建中：说一句正在构建', async () => {
    stubKnowledge({ status: 'processing', items: [] })
    const renderer = await mount('proj-xingxi')
    expect(textOf(renderer)).toContain('正在构建中')
    renderer.unmount()
  })

  it('正文取不到：说读取失败，不停在加载中', async () => {
    stubKnowledge({ read: false })
    const renderer = await mount('proj-xingxi')
    expect(textOf(renderer)).toContain('这一页读取失败')
    renderer.unmount()
  })
})