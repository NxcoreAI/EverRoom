import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaResourceName, FaRow } from '../src/shared/fa-data'
import type { FaProjectSummaryView } from '../src/shared/fa-workbench'
import { at } from '../src/renderer/src/mock-fa-data'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({ state: { rooms: [], deletedRooms: [] }, setState: vi.fn(), backendReady: true, refreshFromBackend: async () => null }),
}))

import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { InsightsBlock } from '../src/renderer/src/fa-workbench/content/InsightsBlock'
import type { FaListedProject } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { FaWorkbenchProvider } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'
import type { FaWorkbenchClient } from '../src/renderer/src/fa-workbench/api'

const ROOM = 'proj-xingxi'
const project = { roomId: ROOM, dealId: 'd1' } as unknown as FaListedProject
const summary = (extra: Partial<FaProjectSummaryView> = {}): FaProjectSummaryView => ({
  overview: '做工业视觉检测，客户是锂电和光伏产线。', status: '还没有拿到 TS。', nextSteps: ['补齐数据室清单'],
  stepTodos: [{ id: 'todo-1', title: '补齐数据室清单' }],
  note: '', generatedAt: at(0, 8), stale: false, todoMissing: false, ...extra,
})

function apiOf(): FaDataApi {
  return {
    list: async () => ({ items: [] as FaRow<FaResourceName>[], total: 0, page: 1, pageSize: 2000 }),
    get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), save: vi.fn(), confirmInbox: vi.fn(), registerRoom: vi.fn(),
    pickImportBackup: vi.fn(), runImport: vi.fn(), lastImport: vi.fn(),
  }
}
const clientOf = (result: FaProjectSummaryView | null, onSummary?: () => void): FaWorkbenchClient => ({
  sidebar: async () => ({ pendingCount: 0, steps: [], projects: [], institutions: [] }),
  today: async () => ({ date: 'today', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('not used') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('not used') },
  summary: async () => { onSummary?.(); return { summary: result } },
  match: async () => ({ match: null }),
  registerProject: async () => undefined,
}) as unknown as FaWorkbenchClient

const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => { act(() => { renderer.unmount() }) })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const stringsOf = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child as TestRenderer.ReactTestInstance)))
const textOf = (node: TestRenderer.ReactTestInstance): string => stringsOf(node).join('')

async function mount(result: FaProjectSummaryView | null, onSummary?: () => void) {
  vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true), addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout, setInterval, clearInterval })
  let renderer!: TestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaWorkbenchProvider client={clientOf(result, onSummary)} data={apiOf()}>
        <InsightsBlock project={project} items={[]} onOpenDocument={vi.fn()} />
      </FaWorkbenchProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  renderers.push(renderer)
  return renderer
}

describe('概览页的自动总结', () => {
  it('有总结时画项目是什么、现在到哪一步；下一步不画（助手已经建成待办）', async () => {
    const renderer = await mount(summary())
    const text = textOf(renderer.root)
    expect(text).toContain('做工业视觉检测')
    expect(text).toContain('还没有拿到 TS')
    expect(text).not.toContain('补齐数据室清单')
  })

  it('待办刚补建、刚有变动时，空处说一句', async () => {
    const renderer = await mount(summary({ notice: '待办有变动，正在按这份概览补。' }))
    expect(textOf(renderer.root)).toContain('待办有变动，正在按这份概览补。')
  })

  it('过时时说一句正在重写，并定期再看一次', async () => {
    const renderer = await mount(summary({ stale: true }))
    expect(textOf(renderer.root)).toContain('项目资料有更新，助手正在重写这段概览。')
  })

  it('没有总结时写一句说明，给到对话去的入口', async () => {
    const renderer = await mount(summary({ overview: '', status: '', nextSteps: [], note: '还没找助手做过事。', generatedAt: null, stale: true }))
    expect(textOf(renderer.root)).toContain('还没找助手做过事。')
  })
})