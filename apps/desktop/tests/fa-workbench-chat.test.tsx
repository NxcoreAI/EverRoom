import { useEffect } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import type { ReactElement } from 'react'
import type { AgentEvent, AgentSession, AgentSessionSnapshot } from '@nxcore/agent-contract'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FaPresence, FaSidebarProject } from '../src/shared/fa-workbench'
import { FaWorkbenchFrame } from '../src/renderer/src/fa-workbench/FaWorkbenchFrame'
import { FaGeneralChat } from '../src/renderer/src/fa-workbench/chat/FaGeneralChat'
import { FaProjectChat } from '../src/renderer/src/fa-workbench/chat/FaProjectChat'
import { resetFaChatOpenForTests, toggleFaChatPanel, useFaChatOpen } from '../src/renderer/src/fa-workbench/chat/chatPanel'
import { resetHandOffs } from '../src/renderer/src/fa-workbench/chat/handoff'
import { mentionInProjectChat, resetProjectMentions } from '../src/renderer/src/fa-workbench/chat/mentions'
import {
  mergeOutputs,
  outputHref,
  outputsMarkdown,
  outputsOfTools,
  parseOutputHref,
  type FaChatOutput,
} from '../src/renderer/src/fa-workbench/chat/outputs'
import {
  findPendingProjectRequest, onlyProjectMentioned, resetDismissedRequests,
} from '../src/renderer/src/fa-workbench/chat/pickers'
import { projectLine } from '../src/renderer/src/fa-workbench/chat/runContext'
import { resetStarterPromptsForTests } from '../src/renderer/src/fa-workbench/chat/starterPrompts'
import { translate } from '../src/renderer/src/i18n/LocaleContext'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: [], deletedRooms: [] },
    setState: vi.fn(),
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))

const ROOM = 'room-xingxi'
const SESSION = 'session-new'
const t = (message: string, values?: Record<string, string | number>) => translate('zh-CN', message, values)
/** 事件发生在用户发出消息之后，所以取比当下稍晚一点的时间。 */
const NOW = () => new Date(Date.now() + 5_000).toISOString()
const AT = '2026-11-27T03:00:00.000Z'

const sessionOf = (id: string, roomId: string | null = ROOM, pageLabel = 'FA 项目'): AgentSession => ({
  id, roomId, pageLabel, runtimeId: 'pi', activeAgentId: 'main', title: null, status: 'idle', createdAt: AT, updatedAt: AT,
})

const event = (runId: string, seq: number, type: AgentEvent['type'], payload: unknown = {}): AgentEvent => ({
  id: `event-${String(seq)}`, sessionId: SESSION, runId, seq, type, occurredAt: NOW(), payload,
})

/** 一条假的助手通道：记下每一次调用，事件由测试按需推给界面。 */
function setup(options: { sessions?: AgentSession[]; snapshot?: AgentSessionSnapshot; events?: AgentEvent[]; starters?: string[] | Error } = {}) {
  let listener: ((frame: unknown) => void) | null = null
  let sessions = options.sessions ?? []
  let runs = 0
  const starters = options.starters ?? []
  const agent = {
    suggestStarterPrompts: vi.fn(async () => {
      if (starters instanceof Error) throw starters
      return { prompts: starters }
    }),
    listSessions: vi.fn(async () => sessions),
    createSession: vi.fn(async (input: { pageLabel: string; roomId?: string | null }) => {
      const created = sessionOf(SESSION, input.roomId ?? null, input.pageLabel)
      sessions = [created, ...sessions]
      return created
    }),
    getSession: vi.fn(async () => options.snapshot ?? {
      session: sessionOf(SESSION), participants: [], activeRun: null, messages: [], lastEventSeq: 0,
    }),
    getEvents: vi.fn(async () => options.events ?? []),
    listSessionLinks: vi.fn(async () => []),
    getPermissionMode: vi.fn(async () => { throw new Error('unsupported') }),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    onEvent: vi.fn((next: (frame: unknown) => void) => {
      listener = next
      return () => { listener = null }
    }),
    // 每次运行的编号顺次往后排：run-1、run-2……
    startRun: vi.fn(async (sessionId: string, input: { prompt: string }) => {
      runs += 1
      return {
        id: `run-${String(runs)}`, sessionId, status: 'running' as const, prompt: input.prompt, lastEventSeq: 0,
        error: null, startedAt: null, completedAt: null, createdAt: NOW(),
      }
    }),
    cancelRun: vi.fn(async () => undefined),
    resolveApproval: vi.fn(async () => undefined),
    setPermissionMode: vi.fn(async () => ({ mode: 'full_access' as const, applied: true })),
    generateSessionTitle: vi.fn(async () => ({ title: '' })),
  }
  const windowStub = {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    dispatchEvent: vi.fn(() => true),
    // 项目对话挂载时要监听“文件里选中的内容发给助手”的页面事件；这里没有外壳，不接。
    addEventListener: vi.fn(() => undefined),
    removeEventListener: vi.fn(() => undefined),
    nxcore: {
      agent,
      office: { onAgentFile: vi.fn(() => () => undefined) },
      documents: { get: vi.fn() },
    },
  }
  vi.stubGlobal('window', windowStub)
  const emit = (...events: AgentEvent[]) => act(async () => {
    for (const item of events) {
      listener?.({ type: 'event', event: item })
    }
    // 逻辑层把一拍内的事件合并后统一应用，等它一拍。
    await new Promise((resolve) => setTimeout(resolve, 130))
  })
  return { agent, windowStub, emit }
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
const renderers: TestRenderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => act(() => { renderer.unmount() }))
  resetHandOffs()
  resetProjectMentions()
  resetDismissedRequests()
  resetFaChatOpenForTests()
  resetStarterPromptsForTests()
  vi.unstubAllGlobals()
})

/** 把一个对话区渲染出来，给出看文字、点按钮、打字、回车用的句柄。 */
async function show(element: ReactElement) {
  let renderer!: TestRenderer
  await act(async () => { renderer = TestRenderer.create(element) })
  renderers.push(renderer)
  await settle()
  await settle()
  const root = () => renderer.root
  const text = () => {
    const collect = (node: TestRenderer.ReactTestInstance): string[] => node.children.flatMap((child) => (
      typeof child === 'string' ? [child] : collect(child)))
    return collect(root()).join('')
  }
  const button = (label: string) => root().findAll((node) => node.type === 'button' && node.props['aria-label'] === label)[0]
  const buttonNamed = (label: string) => root().findAll((node) => node.type === 'button' && node.children.includes(label))[0]
  const link = (label: string) => root().findAll((node) => node.type === 'a' && node.children.includes(label))[0]
  const type = async (value: string) => {
    await act(async () => { root().findByType('textarea').props.onChange({ currentTarget: { value } }) })
  }
  const pressEnter = async () => {
    await act(async () => {
      root().findByType('textarea').props.onKeyDown({
        key: 'Enter', shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: vi.fn(),
      })
    })
    await settle()
  }
  const click = async (node: TestRenderer.ReactTestInstance | undefined) => {
    await act(async () => { node!.props.onClick() })
    await settle()
  }
  return { root, text, button, buttonNamed, link, type, pressEnter, click }
}

async function mount(roomId = ROOM) {
  const onOpenDocument = vi.fn()
  const view = await show(
    <FaProjectChat roomId={roomId} title="星析科技" onOpenDocument={onOpenDocument} />,
  )
  return { ...view, onOpenDocument }
}

/** 另起一条假的通道，打开首页转过去的那个项目。 */
async function mountProject(roomId = ROOM) {
  const fake = setup()
  return { ...fake, ...(await mount(roomId)) }
}

const GENERAL = 'FA 首页'
const OTHER = 'room-yaotu'
const projectOf = (id: string, title: string, presence: Partial<FaPresence> = {}): FaSidebarProject => ({
  projectRoomId: id, title, summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
  step: { n: 3, name: '尽职调查', gate: null, enteredAt: AT, days: 12 },
  presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0, ...presence },
})
const XINGXI = projectOf(ROOM, '星析科技', { pendingInbox: 2, overdueTasks: 1, owed: 1 })
const YAOTU = projectOf(OTHER, '曜途科技')

/** 首页的对话区。项目默认两个：星析科技（ROOM）和曜途科技。 */
async function mountGeneral(options: { setup?: Parameters<typeof setup>[0]; projects?: FaSidebarProject[] } = {}) {
  const fake = setup(options.setup ?? {})
  const onOpenProject = vi.fn()
  const onOpenDocument = vi.fn()
  const view = await show(
    <FaGeneralChat
      projects={options.projects ?? [XINGXI, YAOTU]}
      onOpenProject={onOpenProject}
      onOpenDocument={onOpenDocument}
    />,
  )
  return { ...fake, ...view, onOpenProject, onOpenDocument }
}

describe('FA 项目对话：认出这一轮生成的东西', () => {
  const tool = (id: string, name: string, result: unknown, status: 'completed' | 'error' | 'running' = 'completed') => ({
    id, runId: 'run-1', name, args: {}, result, status, startedAt: NOW(),
  })
  const doc: FaChatOutput = { key: 'doc:t1', kind: 'document', id: 'doc-1', title: '融资进展' }
  const word: FaChatOutput = { key: 'file:t2', kind: 'file', id: 'file-1', title: '融资进展.docx' }

  it('从工具结果里认出云文档、Word、Excel、PPT 和 PDF；没完成的不算', () => {
    const outputs = outputsOfTools([
      tool('t0', 'context_room_write_commit', { details: { docId: 'doc-x' } }, 'running'),
      tool('t1', 'context_room_write_commit', { details: { docId: 'doc-1', navigation: { title: '融资进展', objectId: 'doc-1' } } }),
      tool('t2', 'context_room_office_create', { details: { fileEntryId: 'file-1', originalName: '融资进展.docx' } }),
      tool('t3', 'context_room_sheets_create', { structuredContent: { fileEntryId: 'file-2', originalName: '预算.xlsx' } }),
      tool('t4', 'context_room_slides_create', { details: { fileEntryId: 'file-3', originalName: '路演.pptx' } }),
      tool('t5', 'word_export_pdf', { details: { fileId: 'file-4', originalName: '融资进展.pdf', sourceFileId: 'file-1' } }),
      tool('t6', 'context_room_document_read', { details: { documentId: 'doc-9' } }),
      tool('t7', 'context_room_office_create', { details: { fileEntryId: 'file-1', originalName: '融资进展.docx' } }),
    ])
    expect(outputs.get('run-1')).toEqual([doc, word,
      { key: 'file:t3', kind: 'file', id: 'file-2', title: '预算.xlsx' },
      { key: 'file:t4', kind: 'file', id: 'file-3', title: '路演.pptx' },
      { key: 'file:t5', kind: 'file', id: 'file-4', title: '融资进展.pdf' },
    ])
  })

  it('结果是一段 JSON 文本时也认得出', () => {
    const outputs = outputsOfTools([
      { ...tool('t1', 'context_room_write_commit', null),
        result: { content: [{ type: 'text', text: JSON.stringify({ docId: 'doc-2', navigation: { title: '周报' } }) }] } },
    ])
    expect(outputs.get('run-1')).toEqual([{ key: 'doc:t1', kind: 'document', id: 'doc-2', title: '周报' }])
  })

  it('链接能原样还原，文件名里有中文和斜杠也行', () => {
    const file: FaChatOutput = { key: 'k', kind: 'file', id: 'file a/1', title: ' BP v2/初稿.pdf ' }
    expect(parseOutputHref(outputHref(file))).toEqual({ key: 'link:file:file a/1', kind: 'file', id: 'file a/1', title: ' BP v2/初稿.pdf ' })
    expect(parseOutputHref(outputHref(doc))).toEqual({ key: 'link:document:doc-1', kind: 'document', id: 'doc-1', title: 'doc-1' })
    expect(parseOutputHref('fa://institution/inst-1')).toBeNull()
    expect(parseOutputHref('https://example.com')).toBeNull()
  })

  it('对话里写成一串链接，名字里的 markdown 符号先转义', () => {
    expect(outputsMarkdown([], t)).toBe('')
    expect(outputsMarkdown([{ ...doc, title: '融资 *进展*' }, word], t))
      .toBe('这次生成了：[融资 \\*进展\\*](<fa://document/doc-1>)、[融资进展.docx](<fa://file/file-1/%E8%9E%8D%E8%B5%84%E8%BF%9B%E5%B1%95.docx>)')
  })

  it('两份清单合并时同一个东西只留一条', () => {
    expect(mergeOutputs([doc], [word, { ...doc, key: 'another' }])).toEqual([doc, word])
  })
})

describe('FA 项目对话：空对话时的开场建议', () => {
  it('空对话时列出后台模型给的几条建议，点一条直接发出去', async () => {
    const fake = setup({ starters: ['整理一份尽调清单', '把上周的会写进进展'] })
    const view = await show(<FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={vi.fn()} />)
    expect(fake.agent.suggestStarterPrompts).toHaveBeenCalledWith(expect.objectContaining({
      pageLabel: 'FA 项目', roomTitle: '星析科技', language: 'zh-CN',
    }))
    expect(view.text()).toContain('整理一份尽调清单')
    expect(view.text()).toContain('把上周的会写进进展')

    await view.click(view.buttonNamed('整理一份尽调清单'))
    expect(fake.agent.startRun).toHaveBeenCalledTimes(1)
    expect(fake.agent.startRun.mock.calls[0]![1].prompt).toContain('整理一份尽调清单')
  })

  it('建议生成失败、或者没有配模型时不显示，输入框照常能用', async () => {
    const fake = setup({ starters: new Error('suggestion_runtime_unavailable') })
    const view = await show(<FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={vi.fn()} />)
    expect(fake.agent.suggestStarterPrompts).toHaveBeenCalled()
    expect(view.root().findAll((node) => node.type === 'button' && node.props.className === 'fa-starter')).toHaveLength(0)
    expect(view.root().findByType('textarea')).toBeDefined()
  })
})

describe('FA 项目对话：发消息、停止、授权、选文档', () => {
  it('新项目没有对话时只有输入框；回车后每一轮都带着这个项目', async () => {
    const { agent, emit } = setup()
    const view = await mount()
    expect(agent.listSessions).toHaveBeenCalledWith('FA 项目', ROOM)
    expect(view.button('发送').props.disabled).toBe(true)

    await view.type('把进展写成一份文档')
    await view.pressEnter()
    expect(agent.createSession).toHaveBeenCalledTimes(1)
    expect(agent.createSession.mock.calls[0]![0]).toMatchObject({ pageLabel: 'FA 项目', roomId: ROOM })
    expect(agent.startRun).toHaveBeenCalledTimes(1)
    expect(agent.startRun.mock.calls[0]![1]).toMatchObject({
      prompt: '把进展写成一份文档',
      context: { pageLabel: 'FA 项目', rooms: [], selectedRoomId: ROOM },
    })
    expect(view.text()).toContain('把进展写成一份文档')
    // 运行中：头像眨眼，按钮变成停止，回车不再发。
    expect(view.button('发送')).toBeUndefined()
    expect(view.button('停止')).toBeDefined()
    expect(view.root().findAll((node) => node.type === 'span' && node.props.className === 'fa-typing')).toHaveLength(1)

    await emit(
      event('run-1', 1, 'run.started'),
      event('run-1', 2, 'message.started'),
      event('run-1', 3, 'message.delta', { delta: '**融资进展**已经写好。' }),
    )
    expect(view.text()).toContain('融资进展已经写好。')
    expect(view.root().findAll((node) => node.type === 'strong' && node.children.includes('融资进展'))).toHaveLength(1)
    expect(view.root().findAll((node) => node.type === 'span' && node.props['data-mood'] === 'live').length).toBeGreaterThan(0)

    await view.type('这时候发不出去')
    await view.pressEnter()
    expect(agent.startRun).toHaveBeenCalledTimes(1)
    expect(view.text()).not.toContain('这时候发不出去')

    await act(async () => { view.button('停止').props.onClick() })
    expect(agent.cancelRun).toHaveBeenCalledWith('run-1')
  })

  it('写完的文档和生成的文件列在回复下面，点了各走各的打开方式，资料清单跟着刷新', async () => {
    const { windowStub, emit } = setup()
    const view = await mount()
    await view.type('写一份文档，再生成一份 Word')
    await view.pressEnter()
    await emit(
      event('run-1', 1, 'run.started'),
      event('run-1', 2, 'tool.started', { toolCallId: 't1', name: 'context_room_write_commit', args: {} }),
      event('run-1', 3, 'tool.completed', {
        toolCallId: 't1', name: 'context_room_write_commit',
        result: { details: { docId: 'doc-1', navigation: { title: '融资进展', objectId: 'doc-1' } } },
      }),
      event('run-1', 4, 'tool.started', { toolCallId: 't2', name: 'context_room_office_create', args: {} }),
      event('run-1', 5, 'tool.completed', {
        toolCallId: 't2', name: 'context_room_office_create',
        result: { details: { fileEntryId: 'file-1', originalName: '融资进展.docx' } },
      }),
      event('run-1', 6, 'message.started'),
      event('run-1', 7, 'message.delta', { delta: '两份都好了。' }),
      event('run-1', 8, 'run.completed'),
    )
    expect(view.text()).toContain('这次生成了：融资进展、融资进展.docx')
    expect(windowStub.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'fa:materials-changed', detail: { roomId: ROOM } }))

    await act(async () => { view.link('融资进展').props.onClick({ currentTarget: { getAttribute: () => 'fa://document/doc-1' }, preventDefault: vi.fn() }) })
    expect(view.onOpenDocument).toHaveBeenCalledWith({ roomId: ROOM, documentId: 'doc-1' })
    await act(async () => { view.link('融资进展.docx').props.onClick({ currentTarget: { getAttribute: () => view.link('融资进展.docx').props.href }, preventDefault: vi.fn() }) })
    expect(windowStub.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'nxcore:office:open', detail: { fileId: 'file-1', originalName: '融资进展.docx' },
    }))
    // 运行结束后停止按钮换回发送。
    expect(view.button('停止')).toBeUndefined()
    expect(view.button('发送')).toBeDefined()
  })

  it('主进程通知的文件（PPT 走子代理时工具结果里没有）也列出来', async () => {
    const { agent, windowStub } = setup()
    const view = await mount()
    expect(windowStub.nxcore.office.onAgentFile).toHaveBeenCalledTimes(1)
    const notify = windowStub.nxcore.office.onAgentFile.mock.calls[0]![0] as (payload: unknown) => void
    await view.type('做一份路演 PPT')
    await view.pressEnter()
    await act(async () => {
      notify({ type: 'done', title: '路演', format: 'pptx', fileId: 'file-p', originalName: '路演.pptx', roomId: ROOM })
    })
    expect(view.text()).toContain('路演.pptx')
    // 别的项目的文件不进来。
    await act(async () => {
      notify({ type: 'done', title: '别人的', format: 'docx', fileId: 'file-o', originalName: '别人的.docx', roomId: 'room-other' })
    })
    expect(view.text()).not.toContain('别人的.docx')
    expect(agent.cancelRun).not.toHaveBeenCalled()
  })

  it('助手要执行命令时出现允许和拒绝', async () => {
    const { agent, emit } = setup()
    const view = await mount()
    await view.type('整理一下资料')
    await view.pressEnter()
    await emit(event('run-1', 1, 'approval.requested', { approvalId: 'ap-1', toolName: 'bash', command: 'ls -la' }))
    expect(view.text()).toContain('助手想执行一条命令')
    expect(view.text()).toContain('ls -la')
    await act(async () => {
      view.root().findAll((node) => node.type === 'button' && node.children.includes('允许'))[0]!.props.onClick()
    })
    // 点一次就放行这个会话里后续的命令，不再一条条问。
    expect(agent.resolveApproval).toHaveBeenCalledWith('ap-1', 'approved_session', undefined)
  })

  it('点全部允许时切到 full_access 并放行当前全部待审批项', async () => {
    const { agent, emit } = setup()
    const view = await mount()
    await view.type('整理一下资料')
    await view.pressEnter()
    await emit(event('run-1', 1, 'approval.requested', { approvalId: 'ap-1', toolName: 'bash', command: 'ls -la' }))
    await view.click(view.buttonNamed('全部允许'))
    expect(agent.setPermissionMode).toHaveBeenCalledWith('session-new', 'full_access')
    expect(agent.resolveApproval).toHaveBeenCalledWith('ap-1', 'approved_session', undefined)
  })

  it('重启后重开对话，已中断那一轮留下的审批卡片不再出现，也不会画回来', async () => {
    const messages: AgentSessionSnapshot['messages'] = [
      { id: 'm1', sessionId: 'session-old', runId: 'run-old', role: 'user', content: '看看工作区', createdAt: AT },
    ]
    setup({
      sessions: [sessionOf('session-old')],
      snapshot: { session: sessionOf('session-old'), participants: [], activeRun: null, messages, lastEventSeq: 3 },
      events: [
        { ...event('run-old', 1, 'approval.requested', { approvalId: 'ap-old', toolName: 'bash', command: 'ls -la' }), sessionId: 'session-old' },
        { ...event('run-old', 2, 'run.interrupted', { reason: 'gateway-restarted' }), sessionId: 'session-old' },
      ],
    })
    const view = await mount()
    expect(view.text()).not.toContain('助手想执行一条命令')
  })

  it('网关认不出审批编号时收起卡片，并说明命令没有执行', async () => {
    const { agent, emit } = setup()
    agent.resolveApproval.mockRejectedValueOnce(new Error('Approval request not found'))
    const view = await mount()
    await view.type('整理一下资料')
    await view.pressEnter()
    await emit(event('run-1', 1, 'approval.requested', { approvalId: 'ap-1', toolName: 'bash', command: 'ls -la' }))
    expect(view.text()).toContain('助手想执行一条命令')
    await view.click(view.buttonNamed('允许'))
    expect(view.text()).not.toContain('助手想执行一条命令')
    expect(view.text()).toContain('这条命令审批已失效')
  })

  it('停下以后和连接断了以后各说一句', async () => {
    const { emit } = setup()
    const view = await mount()
    await view.type('第一问')
    await view.pressEnter()
    await emit(event('run-1', 1, 'message.started'), event('run-1', 2, 'run.cancelled'))
    expect(view.text()).toContain('已停止。')
  })

  it('被停下的那一轮，重新打开项目时也要说一句已停止', async () => {
    const messages: AgentSessionSnapshot['messages'] = [
      { id: 'm1', sessionId: 'session-old', runId: 'run-old', role: 'user', content: '写一段很长的话', createdAt: AT },
    ]
    setup({
      sessions: [sessionOf('session-old')],
      snapshot: { session: sessionOf('session-old'), participants: [], activeRun: null, messages, lastEventSeq: 4 },
      events: [
        { ...event('run-old', 1, 'run.started'), sessionId: 'session-old' },
        { ...event('run-old', 2, 'message.started'), sessionId: 'session-old' },
        { ...event('run-old', 3, 'message.delta', { delta: '写了一半' }), sessionId: 'session-old' },
        { ...event('run-old', 4, 'run.cancelled'), sessionId: 'session-old' },
      ],
    })
    const view = await mount()
    expect(view.text()).toContain('写一段很长的话')
    expect(view.text()).toContain('已停止。')
  })
})

describe('FA 项目对话：接着上次的对话', () => {
  it('打开项目时只列这个项目的会话，并把上次的对话和生成的文档都显示出来', async () => {
    const messages: AgentSessionSnapshot['messages'] = [
      { id: 'm1', sessionId: 'session-old', runId: 'run-old', role: 'user', content: '写一份周报', createdAt: AT },
      { id: 'm2', sessionId: 'session-old', runId: 'run-old', role: 'assistant', authorAgentId: 'main', content: '周报写好了。', createdAt: AT },
    ]
    const { agent } = setup({
      sessions: [sessionOf('session-old')],
      snapshot: { session: sessionOf('session-old'), participants: [], activeRun: null, messages, lastEventSeq: 3 },
      events: [
        { ...event('run-old', 1, 'tool.started', { toolCallId: 't1', name: 'context_room_write_commit', args: {} }), sessionId: 'session-old' },
        { ...event('run-old', 2, 'tool.completed', {
          toolCallId: 't1', name: 'context_room_write_commit', result: { details: { docId: 'doc-9', navigation: { title: '周报' } } },
        }), sessionId: 'session-old' },
        { ...event('run-old', 3, 'run.completed'), sessionId: 'session-old' },
      ],
    })
    const view = await mount()
    expect(agent.listSessions).toHaveBeenCalledWith('FA 项目', ROOM)
    expect(agent.getSession).toHaveBeenCalledWith('session-old')
    expect(view.text()).toContain('写一份周报')
    expect(view.text()).toContain('周报写好了。')
    expect(view.text()).toContain('周报')
    expect(view.link('周报')).toBeDefined()
  })

  it('助手没听清改哪一篇时，列出文档让用户点；点了带着那篇文档重新问', async () => {
    const { agent, emit } = setup()
    const view = await mount()
    await view.type('把那份文档改短一点')
    await view.pressEnter()
    await emit(
      event('run-1', 1, 'tool.started', { toolCallId: 't1', name: 'context_room_document_list', args: {} }),
      event('run-1', 2, 'tool.completed', {
        toolCallId: 't1', name: 'context_room_document_list',
        result: { details: { selectionRequired: true, documents: [{ documentId: 'doc-a', roomId: ROOM, title: '融资进展' }] } },
      }),
      event('run-1', 3, 'run.completed'),
    )
    expect(view.text()).toContain('要改哪一篇文档？')
    expect(view.text()).toContain('融资进展')
    vi.mocked(window.nxcore.documents.get).mockResolvedValue({
      id: 'doc-a', roomId: ROOM, title: '融资进展', contentJson: { type: 'doc' }, contentSchemaVersion: 1, version: 2,
      status: 'active', origin: 'native', activeTransactionId: null, createdAt: AT, updatedAt: AT,
    })
    await act(async () => {
      view.root().findAll((node) => node.type === 'button' && node.children.includes('融资进展'))[0]!.props.onClick()
    })
    await settle()
    expect(agent.startRun).toHaveBeenCalledTimes(2)
    expect(agent.startRun.mock.calls[1]![1]).toMatchObject({
      prompt: '把那份文档改短一点',
      context: { selectedRoomId: ROOM, activeDocument: { roomId: ROOM, documentId: 'doc-a', title: '融资进展', version: 2 } },
    })
    expect(view.text()).not.toContain('要改哪一篇文档？')
  })

  it('出错时在对话里说明原因，原话回到输入框，能直接再发', async () => {
    const { agent } = setup()
    agent.startRun.mockRejectedValueOnce(new Error('模型没有配置'))
    const view = await mount()
    await view.type('你好')
    await view.pressEnter()
    expect(view.text()).toContain('模型没有配置')
    expect(view.root().findByType('textarea').props.value).toBe('你好')
  })

  it('失败那一轮在对话里说清楚，重开项目还在', async () => {
    const messages: AgentSessionSnapshot['messages'] = [
      { id: 'm1', sessionId: 'session-old', runId: 'run-old', role: 'user', content: '总结一下这个项目', createdAt: AT },
    ]
    setup({
      sessions: [sessionOf('session-old')],
      snapshot: { session: sessionOf('session-old'), participants: [], activeRun: null, messages, lastEventSeq: 3 },
      events: [
        { ...event('run-old', 1, 'run.started'), sessionId: 'session-old' },
        { ...event('run-old', 2, 'message.started'), sessionId: 'session-old' },
        { ...event('run-old', 3, 'run.failed', { message: 'runtime_config_not_ready' }), sessionId: 'session-old' },
      ],
    })
    const view = await mount()
    expect(view.text()).toContain('总结一下这个项目')
    expect(view.text()).toContain('这一轮失败了：模型服务还没有配置。到设置里配置模型后重试。')
  })

  it('助手正在回复时回车，给一句提示，草稿不丢', async () => {
    const { emit } = setup()
    const view = await mount()
    await view.type('第一问')
    await view.pressEnter()
    await emit(event('run-1', 1, 'run.started'))
    await view.type('第二问')
    await view.pressEnter()
    expect(view.text()).toContain('助手正在回复，等这一轮说完再发。')
    expect(view.root().findByType('textarea').props.value).toBe('第二问')
  })
})

/** 第几次 startRun 收到的入参。假的通道只按 prompt 声明了类型，其余字段这里取。 */
function runInput(agent: ReturnType<typeof setup>['agent'], call = 0): {
  prompt: string
  displayPrompt?: string
  captureMemory?: boolean
  context: { pageLabel?: string; selectedRoomId?: string; rooms: Array<{ id: string }>; activeDocument?: { roomId: string; documentId: string } }
} {
  return agent.startRun.mock.calls[call]![1] as ReturnType<typeof runInput>
}

const intentTool = (result: unknown, completedAt = '2026-11-27T03:00:02.000Z') => ({
  id: 't1', runId: 'run-1', name: 'context_room_document_intent', args: {}, result, status: 'completed', startedAt: AT, completedAt,
})

describe('FA 项目对话：材料快捷按钮', () => {
  const LABELS = ['写 BP', '写 Teaser', '出会前简报', '项目一页纸', '投资亮点', '新闻稿', '问答清单', '投委会材料']
  const materialButtons = (view: Awaited<ReturnType<typeof show>>) => view.root()
    .findAll((node) => node.type === 'button' && node.props.className === 'fa-material')

  it('输入框上方挂八个固定按钮；点一个等于发一条预置意图，每一轮都带着这个项目', async () => {
    const { agent } = setup()
    const view = await mount()
    expect(materialButtons(view).map((node) => node.children.join(''))).toEqual(LABELS)
    // 都是原生按钮，没被移出 Tab 顺序。
    for (const button of materialButtons(view)) {
      expect(button.props.disabled).toBe(false)
      expect(button.props.tabIndex).toBeUndefined()
    }
    await view.click(materialButtons(view)[0])
    expect(agent.startRun).toHaveBeenCalledTimes(1)
    const input = agent.startRun.mock.calls[0]![1] as { prompt: string; context: { selectedRoomId: string } }
    expect(input.prompt).toContain('融资 BP')
    expect(input.context.selectedRoomId).toBe(ROOM)
    expect(view.text()).toContain('融资 BP')
  })

  it('八个按钮各发各的意图，都和按钮名字对得上', async () => {
    const expected = [
      ['写 BP', '融资 BP'],
      ['写 Teaser', 'Teaser'],
      ['出会前简报', '会前简报'],
      ['项目一页纸', '项目一页纸'],
      ['投资亮点', '投资亮点'],
      ['新闻稿', '新闻稿'],
      ['问答清单', '问答应答清单'],
      ['投委会材料', '投委会材料'],
    ]
    for (const [label, keyword] of expected) {
      const { agent } = setup()
      const view = await show(<FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={vi.fn()} />)
      const button = materialButtons(view).find((node) => node.children.join('') === label)
      await view.click(button)
      expect(agent.startRun).toHaveBeenCalledTimes(1)
      expect(agent.startRun.mock.calls[0]![1].prompt).toContain(keyword!)
      act(() => { renderers.pop()!.unmount() })
    }
  })

  it('这一轮还在回复时再点，不给发，提示等这一轮说完', async () => {
    const { agent } = setup()
    const view = await mount()
    await view.click(materialButtons(view)[0])
    expect(agent.startRun).toHaveBeenCalledTimes(1)
    await view.click(materialButtons(view)[1])
    expect(agent.startRun).toHaveBeenCalledTimes(1)
    expect(view.text()).toContain(t('faWorkbench:chat.busyHint'))
  })

  it('首页对话不挂材料按钮', async () => {
    const view = await mountGeneral()
    expect(materialButtons(view)).toHaveLength(0)
  })
})

describe('FA 首页对话', () => {
  it('有自己的一段对话：会话归在“FA 首页”名下，不归属项目；每一轮都带着全部项目', async () => {
    const view = await mountGeneral()
    expect(view.agent.listSessions).toHaveBeenCalledWith(GENERAL, null)
    await view.type('今天有什么要处理的？')
    await view.pressEnter()
    expect(view.agent.createSession).toHaveBeenCalledWith(expect.objectContaining({ pageLabel: GENERAL, roomId: null }))
    expect(view.agent.startRun).toHaveBeenCalledTimes(1)
    const input = runInput(view.agent)
    expect(input.captureMemory).toBe(false)
    expect(input.context).toMatchObject({ pageLabel: GENERAL })
    // 首页不固定在哪个项目上。
    expect(input.context).not.toHaveProperty('selectedRoomId')
    expect(input.context.rooms.map((room) => room.id)).toEqual([ROOM, OTHER])
    // 气泡里只有用户自己那句；没有原话时（只转批注）气泡就是批注那句。
    expect(view.text()).toBe('今天有什么要处理的？')
    expect(input.displayPrompt).toBe('今天有什么要处理的？')
    expect(input.prompt).toMatch(/^今天有什么要处理的？\n\n/)
    expect(input.prompt).toContain(t('faWorkbench:chat.contextLead', {
      projects: [
        '- 星析科技：环节 3 · 尽职调查 · 第 12 天；等你确认 2 项，1 项任务超期，待向对方交付 1 项材料',
        '- 曜途科技：环节 3 · 尽职调查 · 第 12 天；暂无需要你处理的事项',
      ].join('\n'),
    }))
  })

  it('每一轮都把项目现状带给助手，原话紧挨着项目清单、不会被清单顶掉', async () => {
    const view = await mountGeneral()
    await view.type('今天有什么要处理的？')
    await view.pressEnter()
    await view.emit(event('run-1', 1, 'run.started'), event('run-1', 2, 'run.completed'))
    await view.type('那启明创投呢？')
    await view.pressEnter()
    expect(view.agent.startRun).toHaveBeenCalledTimes(2)
    const prompt = runInput(view.agent, 1).prompt
    // 原话在前、项目清单整段跟在后（发送那一层会在原话前面加工作区包装）。
    expect(prompt.startsWith('那启明创投呢？\n\n')).toBe(true)
    expect(prompt).toContain(t('faWorkbench:chat.contextLead', {
      projects: [
        projectLine(XINGXI, t),
        projectLine(YAOTU, t),
      ].join('\n'),
    }))
    expect(runInput(view.agent, 0).prompt.startsWith('今天有什么要处理的？\n\n')).toBe(true)
  })


  it('原话里只提到一个项目时，不发给首页：转给那个项目的对话并打开它，这里留一句已转给谁', async () => {
    const view = await mountGeneral()
    await view.type('把星析科技的尽调清单更新一下')
    await view.pressEnter()
    expect(view.agent.startRun).not.toHaveBeenCalled()
    expect(view.onOpenProject).toHaveBeenCalledWith(ROOM)
    expect(view.text()).toContain('已转给「星析科技」：把星析科技的尽调清单更新一下')
    expect(view.root().findByType('textarea').props.value).toBe('')

    // 打开那个项目：项目的对话区一接上会话，就把这句话发出去，并且只发一次。
    const project = await mountProject()
    expect(project.agent.startRun).toHaveBeenCalledTimes(1)
    expect(project.agent.startRun.mock.calls[0]![1]).toMatchObject({
      prompt: '把星析科技的尽调清单更新一下', context: { selectedRoomId: ROOM },
    })
    expect(project.text()).toContain('把星析科技的尽调清单更新一下')
    act(() => { renderers.pop()!.unmount() })
    const reopened = await mountProject()
    expect(reopened.agent.startRun).not.toHaveBeenCalled()
  })

  it('提到两个项目时要跨项目比较，还是首页自己答；只打了项目名时只是打开它', async () => {
    const view = await mountGeneral()
    await view.type('星析科技和曜途科技哪个推进得快？')
    await view.pressEnter()
    expect(view.agent.startRun).toHaveBeenCalledTimes(1)
    expect(view.onOpenProject).not.toHaveBeenCalled()
    expect(view.text()).not.toContain('已转给')
    await view.emit(event('run-1', 1, 'run.started'), event('run-1', 2, 'run.completed'))
    await view.type('曜途科技')
    await view.pressEnter()
    expect(view.agent.startRun).toHaveBeenCalledTimes(1)
    expect(view.onOpenProject).toHaveBeenCalledWith(OTHER)
    expect(view.text()).not.toContain('已转给')
  })

  it('助手没听清是哪个项目时，把项目列出来让用户点；点了就转过去，取消就收起', async () => {
    const view = await mountGeneral()
    await view.type('写一份尽调清单')
    await view.pressEnter()
    await view.emit(
      event('run-1', 1, 'tool.started', { toolCallId: 't1', name: 'context_room_list', args: {} }),
      event('run-1', 2, 'tool.completed', {
        toolCallId: 't1', name: 'context_room_list',
        result: { details: { selectionRequired: true, rooms: [{ id: OTHER, title: '曜途科技' }] } },
      }),
      event('run-1', 3, 'run.completed'),
    )
    expect(view.text()).toContain('交给哪个项目？')
    expect(view.buttonNamed('星析科技')).toBeUndefined()
    expect(view.buttonNamed('曜途科技')).toBeDefined()
    await view.click(view.buttonNamed('取消'))
    expect(view.text()).not.toContain('交给哪个项目？')
    expect(view.onOpenProject).not.toHaveBeenCalled()

    await view.type('再写一份')
    await view.pressEnter()
    await view.emit(
      event('run-2', 1, 'tool.completed', {
        toolCallId: 't2', name: 'context_room_list',
        result: { details: { selectionRequired: true, rooms: [{ id: ROOM, title: '星析科技' }, { id: OTHER, title: '曜途科技' }] } },
      }),
      event('run-2', 2, 'run.completed'),
    )
    expect(view.text()).toContain('交给哪个项目？')
    await view.click(view.buttonNamed('曜途科技'))
    // 首页只跑过问“哪个项目”的那两轮；转交不发起新的运行。
    expect(view.agent.startRun).toHaveBeenCalledTimes(2)
    expect(view.onOpenProject).toHaveBeenCalledWith(OTHER)
    expect(view.text()).toContain('已转给「曜途科技」，在它的对话里继续。')
    expect(view.text()).not.toContain('交给哪个项目？')

    const project = await mountProject(OTHER)
    expect(project.agent.startRun.mock.calls[0]![1]).toMatchObject({ prompt: '再写一份', context: { selectedRoomId: OTHER } })
  })

  it('在“交给哪个项目”里点过或取消过以后，离开首页再回来，不再问一遍', async () => {
    const session = sessionOf(SESSION, null, GENERAL)
    const asked = {
      sessions: [session],
      snapshot: {
        session, participants: [], activeRun: null, lastEventSeq: 3,
        messages: [{ id: 'm1', sessionId: SESSION, runId: 'run-1', role: 'user' as const, content: '写一份尽调清单', createdAt: AT }],
      },
      events: [
        event('run-1', 1, 'tool.started', { toolCallId: 't1', name: 'context_room_list', args: {} }),
        event('run-1', 2, 'tool.completed', {
          toolCallId: 't1', name: 'context_room_list', result: { details: { selectionRequired: true, rooms: [{ id: OTHER, title: '曜途科技' }] } },
        }),
        event('run-1', 3, 'run.completed'),
      ],
    }
    const first = await mountGeneral({ setup: asked })
    expect(first.text()).toContain('交给哪个项目？')
    await first.click(first.buttonNamed('取消'))
    expect(first.text()).not.toContain('交给哪个项目？')
    act(() => { renderers.pop()!.unmount() })
    const afterCancel = await mountGeneral({ setup: asked })
    expect(afterCancel.text()).toContain('写一份尽调清单')
    expect(afterCancel.text()).not.toContain('交给哪个项目？')
    act(() => { renderers.pop()!.unmount() })

    resetDismissedRequests()
    const second = await mountGeneral({ setup: asked })
    expect(second.text()).toContain('交给哪个项目？')
    await second.click(second.buttonNamed('曜途科技'))
    expect(second.onOpenProject).toHaveBeenCalledWith(OTHER)
    act(() => { renderers.pop()!.unmount() })
    const afterPick = await mountGeneral({ setup: asked })
    expect(afterPick.text()).toContain('写一份尽调清单')
    expect(afterPick.text()).not.toContain('交给哪个项目？')
  })

  it('网关直接判定要写文档时，问法带上主题；转过去的是用户看得见的那句，不是带着背景数据的整段', async () => {
    const view = await mountGeneral()
    await view.type('写一份尽调清单')
    await view.pressEnter()
    await view.emit(
      event('run-1', 1, 'tool.completed', {
        toolCallId: 't1', name: 'context_room_document_intent',
        result: { details: { clarificationRequired: true, topic: '尽调清单', originalPrompt: '下面是这个工作台现在的数据……写一份尽调清单' } },
      }),
      event('run-1', 2, 'run.completed'),
    )
    expect(view.text()).toContain('要写一篇关于「尽调清单」的文档，交给哪个项目？')
    await view.click(view.buttonNamed('星析科技'))
    expect(view.onOpenProject).toHaveBeenCalledWith(ROOM)
    const project = await mountProject()
    expect(project.agent.startRun.mock.calls[0]![1]).toMatchObject({ prompt: '写一份尽调清单' })
  })

  it('工作台里一个项目都没有时，如实说还没有项目', async () => {
    const view = await mountGeneral({ projects: [] })
    await view.type('写一份尽调清单')
    await view.pressEnter()
    await view.emit(
      event('run-1', 1, 'tool.completed', {
        toolCallId: 't1', name: 'context_room_list', result: { details: { selectionRequired: true, rooms: [] } },
      }),
      event('run-1', 2, 'run.completed'),
    )
    expect(view.text()).toContain('还没有项目。')
  })

  it('助手让选文档时，带着选中的文档转给文档所属的项目', async () => {
    const view = await mountGeneral()
    await view.type('把那份纪要改短一点')
    await view.pressEnter()
    await view.emit(
      event('run-1', 1, 'tool.completed', {
        toolCallId: 't1', name: 'context_room_document_list',
        result: { details: { selectionRequired: true, documents: [{ documentId: 'doc-a', roomId: OTHER, title: '星析纪要' }] } },
      }),
      event('run-1', 2, 'run.completed'),
    )
    expect(view.text()).toContain('要改哪一篇文档？')
    vi.mocked(window.nxcore.documents.get).mockResolvedValue({
      id: 'doc-a', roomId: OTHER, title: '星析纪要', contentJson: { type: 'doc' }, contentSchemaVersion: 1, version: 3,
      status: 'active', origin: 'native', activeTransactionId: null, createdAt: AT, updatedAt: AT,
    })
    await view.click(view.buttonNamed('星析纪要'))
    expect(view.onOpenProject).toHaveBeenCalledWith(OTHER)
    const project = await mountProject(OTHER)
    expect(project.agent.startRun.mock.calls[0]![1]).toMatchObject({
      prompt: '把那份纪要改短一点', context: { selectedRoomId: OTHER, activeDocument: { roomId: OTHER, documentId: 'doc-a', version: 3 } },
    })
  })

  it('转交记录里的项目名能点；回复里别的项目的文档，在它所属的项目里打开', async () => {
    const view = await mountGeneral()
    await view.type('星析科技的纪要整理一下')
    await view.pressEnter()
    await act(async () => {
      view.link('星析科技').props.onClick({ currentTarget: { getAttribute: () => view.link('星析科技').props.href }, preventDefault: vi.fn() })
    })
    expect(view.onOpenProject).toHaveBeenLastCalledWith(ROOM)

    await view.type('今天都聊了什么？')
    await view.pressEnter()
    await view.emit(
      event('run-1', 1, 'message.started'),
      event('run-1', 2, 'message.delta', { delta: '和曜途见了一面，纪要在[这里](<fa://document/room-yaotu/doc-1>)。' }),
    )
    await act(async () => {
      view.link('这里').props.onClick({ currentTarget: { getAttribute: () => 'fa://document/room-yaotu/doc-1' }, preventDefault: vi.fn() })
    })
    expect(view.onOpenDocument).toHaveBeenCalledWith({ roomId: OTHER, documentId: 'doc-1' })
  })
})

describe('对话区收起', () => {
  it('没记过的页默认收起；点展开记下“开了”，再点收起记下“收了”', async () => {
    const { windowStub } = setup()
    const store = new Map<string, string>()
    Object.assign(windowStub, {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    })
    const view = await show(<ProjectSurface />)
    expect(view.button('展开对话')).toBeDefined()
    await view.click(view.button('展开对话'))
    // 按页记（v3）：存的是“页面记号 → 开合”的映射。
    expect(store.get('everroom:fa:chat-open:v3')).toBe('{"general:overview":"open"}')
    // 收起以后按钮还在同一个地方，只是换成了收起。
    expect(view.button('收起对话')).toBeDefined()

    const onState = vi.fn()
    function Probe() {
      const state = useFaChatOpen()
      useEffect(() => { onState(state) }, [state])
      return null
    }
    await show(<Probe />)
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ open: true }))
    await act(async () => { (onState.mock.lastCall![0] as ReturnType<typeof useFaChatOpen>).setOpen(false) })
    expect(store.get('everroom:fa:chat-open:v3')).toBe('{"general:overview":"closed"}')
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ open: false }))
  })

  it('首页的身份行里也有收放按钮', async () => {
    setup()
    const view = await show(<GeneralSurface />)
    expect(view.button('展开对话')).toBeDefined()
    await view.click(view.button('展开对话'))
    expect(view.button('收起对话')).toBeDefined()
  })
})

/** 一个项目的整页：内容区用替身，收放按钮在窗口右上角，由框架画。这里只测收放，不测项目数据。 */
function ProjectSurface() {
  return (
    <FaWorkbenchFrame layout="chat" chat content={<div className="fa-rail"><p>内容区</p></div>}>
      <FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={vi.fn()} />
    </FaWorkbenchFrame>
  )
}

/** 首页的整页。 */
function GeneralSurface() {
  return (
    <FaWorkbenchFrame layout="chat" chat content={<div className="fa-rail"><p>内容区</p></div>}>
      <FaGeneralChat projects={[XINGXI, YAOTU]} onOpenProject={vi.fn()} onOpenDocument={vi.fn()} />
    </FaWorkbenchFrame>
  )
}

describe('工作台框架：对话区收起和展开', () => {
  const frameOf = (view: Awaited<ReturnType<typeof show>>) => view.root()
    .findAll((node) => node.type === 'div' && node.props.className === 'fa-wb')[0]!

  it('收起后那一栏不占位，对话还在；收起和展开是同一个位置上的一个钮', async () => {
    setup()
    const view = await show(<ProjectSurface />)
    // 没记过的页默认收起：一开始按钮是展开。
    expect(frameOf(view).props['data-chat']).toBe('closed')
    expect(view.button('展开对话')).toBeDefined()
    expect(view.button('收起对话')).toBeUndefined()

    await view.click(view.button('展开对话'))
    expect(frameOf(view).props['data-chat']).toBe('open')
    expect(view.button('收起对话')).toBeDefined()
    expect(view.button('展开对话')).toBeUndefined()
    // 对话区只是藏起来：会话还在，助手正在写的回复不会断。
    expect(view.root().findAll((node) => node.type === 'textarea')).toHaveLength(1)

    await view.click(view.button('收起对话'))
    expect(frameOf(view).props['data-chat']).toBe('closed')
    expect(view.button('展开对话')).toBeDefined()
    expect(view.button('收起对话')).toBeUndefined()
  })

  it('换到另一页还记着收起；没有对话区的页面（机构页）照常整页显示', async () => {
    act(() => { toggleFaChatPanel(false, null) })

    setup()
    const again = await show(<ProjectSurface />)
    expect(frameOf(again).props['data-chat']).toBe('closed')
    expect(again.button('展开对话')).toBeDefined()
    act(() => { renderers.pop()!.unmount() })

    setup()
    const page = await show(
      <FaWorkbenchFrame layout="page" content={null}>
        <p>机构页</p>
      </FaWorkbenchFrame>,
    )
    expect(frameOf(page).props['data-chat']).toBe('open')
    expect(page.button('展开对话')).toBeUndefined()
  })

  it('不传 chat 的页（没有对话区可收）不摆这个钮', async () => {
    setup()
    const view = await show(
      <FaWorkbenchFrame layout="chat" content={<p>内容区</p>}>
        <FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={vi.fn()} />
      </FaWorkbenchFrame>,
    )
    expect(view.button('收起对话')).toBeUndefined()
    expect(view.button('展开对话')).toBeUndefined()
  })
})

describe('首页的转交判断', () => {
  const projects = [{ id: 'room-a', title: '星析科技' }, { id: 'room-b', title: '星析' }, { id: 'room-c', title: '曜途科技' }]

  it('只提到一个项目才算；一个名字套着另一个名字时算一个', () => {
    expect(onlyProjectMentioned('把星析科技的清单更新一下', projects)).toEqual(projects[0])
    expect(onlyProjectMentioned('星析和星析科技哪个快', projects)).toEqual(projects[0])
    expect(onlyProjectMentioned('星析科技和曜途科技哪个快', projects)).toBeNull()
    expect(onlyProjectMentioned('今天有什么要处理的', projects)).toBeNull()
    expect(onlyProjectMentioned('写一份尽调清单', [])).toBeNull()
  })

  it('助手最新一次问“哪个项目”才算；用户后来又说了话，或者已经点过、取消过，就不算了', () => {
    const tools = [{
      id: 't1', runId: 'run-1', name: 'context_room_list', status: 'completed', startedAt: AT, completedAt: '2026-11-27T03:00:02.000Z',
      result: { details: { selectionRequired: true, rooms: [{ id: 'room-b', title: '星析' }] } },
    }]
    const messages = [{ runId: 'run-1', role: 'user', content: '写一份尽调清单', createdAt: AT }]
    expect(findPendingProjectRequest(tools, messages, new Set(), projects)).toEqual({
      toolId: 't1', prompt: '写一份尽调清单', topic: null, projects: [projects[1]],
    })
    expect(findPendingProjectRequest(tools, messages, new Set(['t1']), projects)).toBeNull()
    expect(findPendingProjectRequest(tools, [
      ...messages, { runId: 'run-2', role: 'user', content: '算了', createdAt: '2026-11-27T03:00:05.000Z' },
    ], new Set(), projects)).toBeNull()
    // 助手点的候选里没有工作台的项目时，把项目都列出来。
    const outside = [{ ...tools[0]!, result: { details: { selectionRequired: true, rooms: [{ id: 'inst-1', title: '启明创投' }] } } }]
    expect(findPendingProjectRequest(outside, messages, new Set(), projects)?.projects).toEqual(projects)
  })

  it('转过去的是用户看得见的那句话', () => {
    const tools = [intentTool({ details: { clarificationRequired: true, topic: '尽调清单', originalPrompt: '背景数据……写一份尽调清单' } })]
    const messages = [{ runId: 'run-1', role: 'user', content: '写一份尽调清单', createdAt: AT }]
    expect(findPendingProjectRequest(tools, messages, new Set(), projects)).toMatchObject({ prompt: '写一份尽调清单', topic: '尽调清单' })
    // 还没判定要不要用户选项目时不弹（比如只是问了一句）。
    expect(findPendingProjectRequest([intentTool({ details: { clarificationRequired: false } })], messages, new Set(), projects)).toBeNull()
  })
})

describe('带给首页的数据', () => {
  it('项目现状写成一行', () => {
    expect(projectLine(XINGXI, t)).toBe('- 星析科技：环节 3 · 尽职调查 · 第 12 天；等你确认 2 项，1 项任务超期，待向对方交付 1 项材料')
    expect(projectLine(YAOTU, t)).toBe('- 曜途科技：环节 3 · 尽职调查 · 第 12 天；暂无需要你处理的事项')
  })
})

describe('项目对话输入框的内联引用', () => {
  it('引用作为纯蓝内联文本显示（无关闭按钮），光标在后；退格移走，发送后清空', async () => {
    const view = await mountProject()
    act(() => {
      mentionInProjectChat({ roomId: ROOM, label: '锥光创新 BP_VF.pdf', fileId: 'file-bp' })
    })
    await settle()

    const mentionNodes = view.root().findAll((node) => node.props?.['data-fa-mention'] === 'file-bp')
    expect(mentionNodes).toHaveLength(1)
    expect(view.root().findAll((node) => node.props?.className === 'fa-mentions-inline')).toHaveLength(1)
    expect(view.root().findAll((node) => node.props?.className === 'fa-mention-remove')).toHaveLength(0)

    await view.type('用这个风格重写teaser')
    await view.pressEnter()
    expect(view.agent.startRun).toHaveBeenCalledTimes(1)
    const input = view.agent.startRun.mock.calls[0]![1] as { prompt: string; displayPrompt?: string }
    expect(input.prompt).toContain('《锥光创新 BP_VF.pdf》（文件编号：file-bp）')
    expect(input.prompt).toContain('用这个风格重写teaser')
    expect(input.displayPrompt).toBe('「锥光创新 BP_VF.pdf」 用这个风格重写teaser')
    expect(view.root().findAll((node) => node.props?.['data-fa-mention'] === 'file-bp')).toHaveLength(0)

    act(() => {
      mentionInProjectChat({ roomId: ROOM, label: '第二份材料.pdf', fileId: 'file-2' })
    })
    await settle()
    expect(view.root().findAll((node) => node.props?.['data-fa-mention'] === 'file-2')).toHaveLength(1)
    await act(async () => {
      view.root().findByType('textarea').props.onKeyDown({
        key: 'Backspace',
        shiftKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: { selectionStart: 0, selectionEnd: 0 },
        preventDefault: vi.fn(),
      })
    })
    await settle()
    expect(view.root().findAll((node) => node.props?.['data-fa-mention'] === 'file-2')).toHaveLength(0)
  })
})
