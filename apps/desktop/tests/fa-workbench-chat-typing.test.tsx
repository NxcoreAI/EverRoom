import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AgentEvent, AgentRun, AgentSession, AgentSessionSnapshot } from '@nxcore/agent-contract'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FaSidebarProject } from '../src/shared/fa-workbench'
import { resetFaChatOpenForTests } from '../src/renderer/src/fa-workbench/chat/chatPanel'
import { FaGeneralChat } from '../src/renderer/src/fa-workbench/chat/FaGeneralChat'
import { FaProjectChat } from '../src/renderer/src/fa-workbench/chat/FaProjectChat'
import { resetHandOffs } from '../src/renderer/src/fa-workbench/chat/handoff'
import { resetDismissedRequests } from '../src/renderer/src/fa-workbench/chat/pickers'

vi.mock('../src/renderer/src/components/context-room/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: [], deletedRooms: [] },
    setState: vi.fn(),
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))

const ROOM = 'proj-xingxi'
const SESSION = 'session-1'
const AT = '2026-11-28T08:30:28.000Z'
const now = () => new Date().toISOString()

/** 一条假的助手通道：只记调用、不推事件，事件由测试按真实网关的顺序发。 */
function setup() {
  let sessions: AgentSession[] = []
  const agent = {
    listSessions: vi.fn(async () => sessions),
    createSession: vi.fn(async (input: { pageLabel: string; roomId?: string | null }) => {
      const created: AgentSession = {
        id: SESSION, roomId: input.roomId ?? null, pageLabel: input.pageLabel, runtimeId: 'pi', activeAgentId: 'main',
        title: null, status: 'idle', createdAt: AT, updatedAt: AT,
      }
      sessions = [created]
      return created
    }),
    getSession: vi.fn(async (): Promise<AgentSessionSnapshot> => ({
      session: sessions[0]!, participants: [], activeRun: null, messages: [], lastEventSeq: 0,
    })),
    getEvents: vi.fn(async () => []),
    listSessionLinks: vi.fn(async () => []),
    getPermissionMode: vi.fn(async () => { throw new Error('unsupported') }),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
    startRun: vi.fn(async (sessionId: string, input: { prompt: string }): Promise<AgentRun> => ({
      id: 'run-1', sessionId, status: 'running', prompt: input.prompt, lastEventSeq: 0,
      error: null, startedAt: null, completedAt: null, createdAt: now(),
    })),
    cancelRun: vi.fn(async () => undefined),
    resolveApproval: vi.fn(async () => undefined),
    generateSessionTitle: vi.fn(async () => ({ title: '' })),
  }
  vi.stubGlobal('window', {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    addEventListener: vi.fn(() => undefined),
    removeEventListener: vi.fn(() => undefined),
    dispatchEvent: vi.fn(() => true),
    nxcore: { agent, office: { onAgentFile: vi.fn(() => () => undefined) }, documents: { get: vi.fn() } },
  } as unknown as typeof window)
  return { agent }
}

type Renderer = ReturnType<typeof TestRenderer.create>
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 140)) })
const renderers: Renderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => act(() => { renderer.unmount() }))
  resetHandOffs()
  resetDismissedRequests()
  resetFaChatOpenForTests()
  vi.unstubAllGlobals()
})

const stringsOf = (node: ReactTestInstance): string[] => node.children.flatMap((child) => (
  typeof child === 'string' ? [child] : stringsOf(child)))

const project: FaSidebarProject = {
  projectRoomId: ROOM, title: '星析科技', summary: null, dealId: null, dealType: null, round: null, askAmount: null, askCurrency: null,
  step: { n: 3, name: '尽职调查', gate: null, enteredAt: AT, days: 12 },
  presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
}

const event = (seq: number, type: AgentEvent['type'], payload: unknown = {}): AgentEvent => ({
  id: `event-${String(seq)}`, sessionId: SESSION, runId: 'run-1', seq, type, occurredAt: now(), payload,
})

/** 发一句“你好”，给出发事件、看助手消息画了几行的句柄。 */
async function send(element: React.ReactElement) {
  const fake = setup()
  let renderer!: Renderer
  await act(async () => { renderer = TestRenderer.create(element) })
  renderers.push(renderer)
  await settle()
  const emit = async (...events: AgentEvent[]) => {
    await act(async () => { for (const item of events) fake.agent.onEvent.mock.calls[0]![0]({ type: 'event', event: item }) })
    await settle()
  }
  /** 助手消息的每一行：正文里的文字，和有没有“正在想”。 */
  const rows = () => renderer.root
    .findAll((node) => node.type === 'div' && node.props.className === 'fa-msg')
    .map((row) => {
      // 同一段文字在几层组件里都出现，这里只取一次。
      const body = (row.children[1] as ReactTestInstance).findAll(() => true)
      return {
        text: [...new Set(body.flatMap((node) => stringsOf(node)))].join(''),
        typing: body.some((node) => node.type === 'span' && node.props.className === 'fa-typing'),
      }
    })
  await act(async () => { renderer.root.findByType('textarea').props.onChange({ currentTarget: { value: '你好' } }) })
  await act(async () => {
    renderer.root.findByType('textarea').props.onKeyDown({
      key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: vi.fn(),
    })
  })
  await settle()
  expect(fake.agent.startRun).toHaveBeenCalledTimes(1)
  return { rows, emit }
}

describe.each([
  ['总助手', () => (
    <FaGeneralChat projects={[project]} brief={[]} loadError={null} onOpenProject={() => undefined} onOpenDocument={() => undefined} />
  )],
  ['项目对话', () => <FaProjectChat roomId={ROOM} title="星析科技" brief={null} onOpenDocument={() => undefined} />],
])('%s：一轮回复只画一行', (_name, element) => {
  it('消息开始以后、字来以前，只有一行“正在想”；2026-11-28 模型想了十秒，那十秒里一直是两行', async () => {
    const { rows, emit } = await send(element())
    // 刚发出：还没有助手消息，画“等回复”的占位行。
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ text: '', typing: true })

    // 照真实网关的顺序：运行开始、消息开始，然后是十一段还没有字的增量。
    await emit(event(1, 'run.started'), event(2, 'message.started', { role: 'assistant' }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ text: '', typing: true })
    await emit(...Array.from({ length: 11 }, (_, index) => event(3 + index, 'message.delta', { delta: '' })))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ text: '', typing: true })

    // 字来了：还是那一行，换成正文，不再画“正在想”。
    await emit(event(14, 'message.delta', { delta: '你好！' }), event(15, 'message.delta', { delta: '我是你的助手。' }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toEqual({ text: '你好！我是你的助手。', typing: false })

    // 跑完：一条回复。
    await emit(event(16, 'message.completed', { role: 'assistant', content: '你好！我是你的助手。' }), event(17, 'run.completed'))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toEqual({ text: '你好！我是你的助手。', typing: false })
  })

  it('助手先说一句、调用工具、再接着说：第二段从头来的时候也只画一行', async () => {
    const { rows, emit } = await send(element())
    await emit(
      event(1, 'run.started'),
      event(2, 'message.started', { role: 'assistant' }),
      event(3, 'message.delta', { delta: '我先查一下。' }),
      event(4, 'message.completed', { role: 'assistant', content: '我先查一下。' }),
    )
    expect(rows()).toEqual([{ text: '我先查一下。', typing: false }])
    // 第二段开始：同一条流式消息从头写，在出字以前画“正在想”。
    await emit(event(5, 'message.started', { role: 'assistant' }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ text: '', typing: true })
    await emit(event(6, 'message.delta', { delta: '查到了。' }))
    expect(rows()).toEqual([{ text: '查到了。', typing: false }])
  })
})
