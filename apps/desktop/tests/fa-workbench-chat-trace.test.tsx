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

/**
 * 一段子树里的全部文字。renderer.root.findAll 遇到什么都不渲染的片段组件（key 控制重建的那个）会塞一个
 * undefined 进来，跳过它。
 */
const stringsOf = (node: ReactTestInstance | undefined): string[] => {
  if (!node) return []
  return node.children.flatMap((child) => (typeof child === 'string' ? [child] : stringsOf(child)))
}

const project: FaSidebarProject = {
  projectRoomId: ROOM, title: '星析科技', summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
  step: { n: 3, name: '尽职调查', gate: null, enteredAt: AT, days: 12 },
  presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
}

const event = (seq: number, type: AgentEvent['type'], payload: unknown = {}): AgentEvent => ({
  id: `event-${String(seq)}`, sessionId: SESSION, runId: 'run-1', seq, type, occurredAt: now(), payload,
})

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
  const rows = () => renderer.root
    .findAll((node) => node.type === 'div' && node.props.className === 'fa-msg')
    .map((row) => {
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
  return { rows, emit, renderer }
}

describe.each([
  ['首页', () => (
    <FaGeneralChat projects={[project]} onOpenProject={() => undefined} onOpenDocument={() => undefined} />
  )],
  ['项目对话', () => <FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={() => undefined} />],
])('%s：执行轨迹', (_name, element) => {
  /** 组件属性里的原文：收起来的明细不进渲染树，这里把所有字符串属性也拼进来。 */
  const sourceOf = (renderer: Renderer): string => {
    const walk = (node: unknown): string => {
      if (typeof node === 'string') return node
      if (Array.isArray(node)) return node.map(walk).join('|')
      if (node && typeof node === 'object' && 'props' in node) {
        const props = (node as { props?: unknown }).props
        return walk(props) + walk((node as { children?: unknown }).children)
      }
      if (node && typeof node === 'object') return Object.values(node).map(walk).join('|')
      return ''
    }
    return walk(renderer.root)
  }
  it('工具调用和思考留在对话里，跑的时候展开，跑完收起', async () => {
    const { rows, renderer, emit } = await send(element())
    const traceSections = () => renderer.root.findAll((node) => node.type === 'section' && node.props.className === 'fa-trace')
    await emit(
      event(1, 'run.accepted', { prompt: '你好' }),
      event(2, 'run.started'),
      event(3, 'reasoning.delta', { delta: '先看看项目资料。' }),
      event(4, 'message.started', { role: 'assistant' }),
      event(5, 'tool.started', { toolCallId: 't1', name: 'context_room_write_commit', args: {} }),
    )
    // 有没有正文都只有一条轨迹，跑的时候展开，看得到这一步。
    expect(traceSections()).toHaveLength(1)
    expect(sourceOf(renderer)).toContain('正在使用提交新文档')
    expect(sourceOf(renderer)).toContain('提交新文档')

    await emit(event(6, 'tool.completed', {
      toolCallId: 't1', name: 'context_room_write_commit',
      result: { details: { docId: 'doc-1', navigation: { title: '融资进展' } } },
    }), event(7, 'message.delta', { delta: '写好了。' }))
    // 正文来了：轨迹还在原处，仍然展开。
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.text).toContain('写好了。')
    expect(traceSections()).toHaveLength(1)
    expect(sourceOf(renderer)).toContain('已提交新文档')
    expect(sourceOf(renderer)).toContain('正在执行第 1 步')

    await emit(event(8, 'message.completed', { role: 'assistant', content: '写好了。' }), event(9, 'run.completed'))
    // 跑完自动收起：只剩一行汇总，明细收起来。
    expect(sourceOf(renderer)).toContain('执行了 1 步')
    expect(sourceOf(renderer)).not.toContain('提交新文档')
    // 点开还能看到这一行和思考过程。
    await act(async () => { traceSections()[0]!.findByType('button').props.onClick() })
    expect(sourceOf(renderer)).toContain('已提交新文档')
    expect(sourceOf(renderer)).toContain('思考过程')
    expect(sourceOf(renderer)).toContain('先看看项目资料。')
  })

  it('工具失败不把整条轨迹标成失败：跑的时候说正在用哪个工具，跑完只记一笔未成功', async () => {
    const { renderer, emit } = await send(element())
    await emit(
      event(1, 'run.accepted', { prompt: '你好' }),
      event(2, 'run.started'),
      event(3, 'tool.started', { toolCallId: 't1', name: 'context_room_document_list', args: {} }),
    )
    expect(sourceOf(renderer)).toContain('正在使用')
    await emit(
      event(4, 'tool.failed', { toolCallId: 't1', name: 'context_room_document_list', message: '找不到这份资料。' }),
      event(5, 'tool.started', { toolCallId: 't2', name: 'context_room_write_commit', args: {} }),
    )
    // 一步失败以后还在继续：汇总不说“执行失败”，只说正在用哪个工具。
    expect(sourceOf(renderer)).toContain('正在使用')
    expect(sourceOf(renderer)).not.toContain('执行失败')
    await emit(
      event(6, 'tool.completed', { toolCallId: 't2', name: 'context_room_write_commit', result: {} }),
      event(7, 'message.completed', { role: 'assistant', content: '好了。' }),
      event(8, 'run.completed'),
    )
    const source = sourceOf(renderer)
    expect(source).not.toContain('执行失败')
    expect(source).toContain('执行了 2 步，1 步未成功')
  })

  it('助手在工具前后分几段说话：对话正文只显示最后一段，前面几段在轨迹里', async () => {
    const { rows, renderer, emit } = await send(element())
    await emit(
      event(1, 'run.accepted', { prompt: '你好' }),
      event(2, 'run.started'),
      event(3, 'message.started', { role: 'assistant' }),
      event(4, 'message.delta', { delta: '我先查一下。' }),
      event(5, 'message.completed', { role: 'assistant', content: '我先查一下。' }),
      event(6, 'tool.started', { toolCallId: 't1', name: 'context_room_document_list', args: {} }),
      event(7, 'tool.completed', { toolCallId: 't1', name: 'context_room_document_list', result: {} }),
      event(8, 'message.started', { role: 'assistant' }),
      event(9, 'message.delta', { delta: '查到了。' }),
      event(10, 'message.completed', { role: 'assistant', content: '查到了。' }),
      event(11, 'run.completed'),
    )
    expect(rows()).toHaveLength(1)
    expect(rows()[0]!.text).toContain('查到了。')
    expect(rows()[0]!.text).not.toContain('我先查一下。')
    const source = sourceOf(renderer)
    expect(source).toContain('我先查一下。')
    expect(source).toContain('执行了 1 步')
  })

})