/**
 * 会前简报阅读页：参会简报五段、要点，以及导出 Word / PDF。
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
  summary: async () => { throw new Error('not used') },
  match: async () => ({ match: null }),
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
  const events: unknown[] = []
  vi.stubGlobal('window', {
    dispatchEvent: (event: Event) => { events.push(event); return true },
    addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout,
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
  return { renderer, meetings, events }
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

  it('页面上只有参会简报和要点两块；给创始人的对外版和六段原始资料都不铺开', async () => {
    const { renderer } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const heads = labels(page)
    expect(heads[0]).toBe('参会简报')
    expect(heads).toContain('要点')
    expect(heads).not.toContain('对外版')
    expect(heads).not.toContain('给创始人')
    expect(byClass(page, 'fa-mt-shareable').length).toBe(0)
    // 原来的六段（对方是谁、上次谈到哪、这里的其他项目……）不再铺在页面上。
    expect(heads).not.toContain('对方是谁')
    expect(byClass(page, 'fa-mt-prow').length).toBe(0)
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

  it('来源卡和助手的一条回复一样：有头像、正文，最后一行小字写它是怎么看来的', async () => {
    const { renderer } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    // 背景那一段引了项目文件：它的来源卡里有涉及文件的那一条。
    const block = byClass(page, 'fa-mt-rblock').find((node) => textOf(node).startsWith('背景'))!
    const sourceIcon = byClass(block, 'fa-mt-src')[0]!
    await act(async () => { sourceIcon.props.onClick() })
    await flush()
    const card = fromCard(renderer)!
    // 回复的样子：和 FaChat 里助手那条一样的骨架（fa-msg 左边头像、右边正文）。
    expect(byClass(card, 'fa-msg').length).toBe(1)
    expect(byClass(card, 'fa-msg-body').length).toBe(1)
    expect(byClass(card, 'fa-gface').length).toBe(1)
    expect(byClass(card, 'fa-brief-src-note').length).toBe(1)
    // 涉及文件的那一行能点。
    expect(byClass(card, 'fa-brief-src-file').length).toBeGreaterThan(0)
  })

  it('点来源卡里涉及文件的那一行：发一个打开文件的请求，带上记录编号', async () => {
    const { renderer, events } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    await act(async () => { byClass(page, 'fa-mt-src')[0]!.props.onClick() })
    await flush()
    // 找一张带文件的卡：挨个点图标，直到来源卡里出现能点的文件。
    let files = byClass(fromCard(renderer)!, 'fa-brief-src-file')
    for (let index = 1; files.length === 0 && index < byClass(page, 'fa-mt-src').length; index += 1) {
      await act(async () => { byClass(page, 'fa-mt-src')[index]!.props.onClick() })
      await flush()
      files = byClass(fromCard(renderer)!, 'fa-brief-src-file')
    }
    expect(files.length).toBeGreaterThan(0)
    await act(async () => { files[0]!.props.onClick() })
    const opened = events.filter((event) => (event as Event).type === 'nxcore:office:open') as CustomEvent<Record<string, unknown>>[]
    expect(opened.length).toBe(1)
    expect(opened[0]!.detail).toMatchObject({ originalName: expect.stringContaining('.pdf'), documentId: 'doc-bp' })
  })

  it('重写参会简报：按钮写明重写的是哪一份，点了叫重写接口', async () => {
    const { renderer, meetings } = await mount('meet-1')
    const page = byClass(renderer.root, 'fa-mt-brief')[0]!
    const regenerate = buttonOf(page, '重新生成参会简报')
    expect(regenerate).toBeDefined()
    await act(async () => { regenerate!.props.onClick() })
    await flush()
    expect(meetings.calls.some((call) => call.startsWith('rewrite-report:'))).toBe(true)
  })
})