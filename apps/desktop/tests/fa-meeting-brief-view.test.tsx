/**
 * 会前简报阅读页：参会简报五段、要点、六段正文、对外版，以及导出 Word / PDF。
 * 用 react-test-renderer 画真实组件（测试环境没有 DOM）。假数据是验证页那一套，都是虚构的。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FaMeetingProvider } from '../src/renderer/src/fa-workbench/meeting/api'
import { FaMeetingBriefView } from '../src/renderer/src/fa-workbench/meeting/FaMeetingBriefView'
import { briefSourceAsides, clearBriefSources, useBriefSourceOpen } from '../src/renderer/src/fa-workbench/meeting/briefSources'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'
import { mockFaData } from '../src/renderer/src/mock-fa-data'
import { mockMeetings } from '../src/renderer/src/mock-fa-meeting'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

const at = (daysAgo: number, hour?: number, minute?: number): string => {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  if (hour !== undefined) date.setHours(hour, minute ?? 0, 0, 0)
  return date.toISOString()
}

const client: FaWorkbenchClient = {
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }) as never,
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  registerProject: async () => undefined,
}

type Node = TestRenderer.ReactTestInstance
const textOf = (node: Node): string => node.children.flatMap((child) => (typeof child === 'string' ? [child] : textOf(child as Node))).join('')
const byClass = (node: Node, name: string): Node[] => node.findAll((child) => typeof child.props?.className === 'string' && child.props.className.split(' ').includes(name))
const buttonOf = (node: Node, label: string): Node | undefined => node.findAll((child) => child.type === 'button').find((child) => textOf(child) === label)
const labels = (node: Node): string[] => byClass(node, 'fa-label').map(textOf)
/** 来源卡：它挂在对话栏的插卡位置，走的是 FaChat 那一套；这里直接找它的根节点。 */
const fromCard = (renderer: TestRenderer): Node | undefined => renderer.root.findAll((child) => typeof child.props?.className === 'string' && child.props.className.split(' ').includes('fa-brief-src'))[0]

/** 模拟对话栏的插卡位置：来源卡应该出现在这里（对话栏那边也是把 briefSourceAsides() 接给 FaChat 的 asides）。 */
function AsideHost() {
  const open = useBriefSourceOpen()
  if (!open) return null
  return <>{briefSourceAsides(new Date().toISOString()).map((aside) => <div key={aside.id} data-aside={aside.id}>{aside.node}</div>)}</>
}

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  act(() => { clearBriefSources() })
  vi.unstubAllGlobals()
})

const flush = async (): Promise<void> => {
  for (let round = 0; round < 8; round += 1) await act(async () => { await Promise.resolve() })
}

async function mount(eventId: string) {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout,
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  })
  const meetings = mockMeetings('one', at)
  const data = mockFaData()
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaWorkbenchProvider client={client} data={data} meeting={meetings.api}>
        <FaMeetingProvider meeting={meetings.api}>
          <FaMeetingBriefView eventId={eventId} onBack={() => undefined} />
          <AsideHost />
        </FaMeetingProvider>
      </FaWorkbenchProvider>,
    )
  })
  await flush()
  renderers.push(renderer)
  return { renderer, meetings }
}

describe('会前简报的阅读页', () => {
  it('参会简报在最上面：五段标题、开场一句、要问的问题一问一答', async () => {
    const { renderer } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const heads = labels(page)
    expect(heads.slice(0, 6)).toEqual(['参会简报', '背景', '上次说到哪', '今天的议题', '要问的问题', '分寸'])
    expect(textOf(byClass(page, 'fa-mt-note')[0]!)).toContain('澜峰对企业服务有兴趣')
    const questions = byClass(page, 'fa-mt-q').map(textOf)
    expect(questions).toEqual(['续约口径还有哪些疑问？', '这轮希望什么样的领投？'])
    expect(byClass(page, 'fa-mt-a').map(textOf)[0]).toContain('口径不一致')
  })

  it('导出：点“导出 Word”会叫接口；导完出现“打开 Word / 打开 PDF”', async () => {
    const { renderer, meetings } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const docx = buttonOf(page, '导出 Word')
    expect(docx).toBeDefined()
    expect(buttonOf(page, '打开 Word')).toBeUndefined()
    await act(async () => { docx!.props.onClick() })
    await flush()
    expect(meetings.calls).toContain('export:meet-1:docx')
    expect(buttonOf(page, '打开 Word')).toBeDefined()
    // 再点 PDF。
    await act(async () => { buttonOf(page, '导出 PDF')!.props.onClick() })
    await flush()
    expect(meetings.calls).toContain('export:meet-1:pdf')
    expect(buttonOf(page, '打开 PDF')).toBeDefined()
  })

  it('页面上只有参会简报、对外版、要点三块；六段原始资料不铺开', async () => {
    const { renderer } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const heads = labels(page)
    expect(heads[0]).toBe('参会简报')
    expect(heads).toContain('对外版')
    expect(heads).toContain('要点')
    // 原来的六段（对方是谁、上次谈到哪、这里的其他项目……）不再铺在页面上。
    expect(heads).not.toContain('对方是谁')
    expect(byClass(page, 'fa-mt-prow').length).toBeLessThan(12)
    const shareable = byClass(page, 'fa-mt-shareable')[0]!
    const lines = byClass(shareable, 'fa-mt-prow').map(textOf)
    expect(lines[0]).toBe('这场会的背景')
    expect(lines.some((line) => line.startsWith('#'))).toBe(false)
  })

  it('每句说明的句尾有来源图标；点了在对话栏里出一张来源卡，写凭的哪几条记录', async () => {
    const { renderer } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const icons = byClass(page, 'fa-mt-src')
    expect(icons.length).toBeGreaterThan(4)
    await act(async () => { icons[0]!.props.onClick() })
    await flush()
    // 卡片挂到对话栏的插卡位置（AsideHost）：写的是这一句凭的哪几条记录。
    const card = fromCard(renderer)
    expect(card).toBeDefined()
    expect(textOf(card!)).toContain('来源')
    expect(byClass(card!, 'fa-brief-src-lines').length).toBeGreaterThan(0)
    // 关掉对话栏以后卡片还在：来源卡的开关不跟对话栏的开合走。
    expect(byClass(card!, 'fa-brief-src-close').length).toBe(1)
  })

  it('重写参会简报：点重写会叫重写接口', async () => {
    const { renderer, meetings } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const link = page.findAll((child) => child.type === 'button').find((child) => textOf(child) === '重写简报')
    expect(link).toBeDefined()
    await act(async () => { link!.props.onClick() })
    await flush()
    expect(meetings.calls.some((call) => call.startsWith('rewrite-report:'))).toBe(true)
  })
})