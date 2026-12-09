import { useEffect } from 'react'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AgentRun, AgentSession, AgentSessionSnapshot } from '@nxcore/agent-contract'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FaProjectChat } from '../src/renderer/src/fa-workbench/chat/FaProjectChat'
import { resetFaChatOpenForTests, toggleFaChatPanel, useFaChatOpen } from '../src/renderer/src/fa-workbench/chat/chatPanel'
import { resetHandOffs } from '../src/renderer/src/fa-workbench/chat/handoff'
import { addFaNoteDraft, clearFaNoteDraftsForTests, faNoteDraftsNow } from '../src/renderer/src/fa-workbench/chat/noteDrafts'
import { noteExcerpt, noteWords, withNotes, type FaNoteDraft } from '../src/renderer/src/fa-workbench/chat/notes'
import { listenFaOfficeAsk, takeOverOfficeAsk } from '../src/renderer/src/fa-workbench/preview/officeAsk'
import { translate } from '../src/renderer/src/i18n/LocaleContext'

vi.mock('../src/renderer/src/fa-workbench/workspace/ContextRoomStateProvider', () => ({
  useContextRoomState: () => ({
    state: { rooms: [], deletedRooms: [] },
    setState: vi.fn(),
    backendReady: true,
    refreshFromBackend: async () => null,
  }),
}))

const ROOM = 'proj-xingxi'
const OTHER = 'proj-yaotu'
const SESSION = 'session-new'
const AT = '2026-11-28T03:00:00.000Z'
const t = (message: string, values?: Record<string, string | number>) => translate('zh-CN', message, values)

const WORDS = '这段改成更正式的说法'
const MESSAGE = '我在 Word《融资BP.docx》第 3 块（正文「我们公司成立于2020年」）选中了这段内容：这段改成更正式的说法。'
const note = (id: string, words: string, roomId = ROOM, message = `我在 Word《融资BP.docx》里选中了一段：${words}。`): FaNoteDraft => ({
  id, roomId, instruction: words, excerpt: '我们公司成立于2020年', title: '融资BP.docx', message, displayMessage: words,
})
const FIRST = note('n1', WORDS)

const sessionOf = (id: string, roomId: string | null = ROOM, pageLabel = 'FA 项目'): AgentSession => ({
  id, roomId, pageLabel, runtimeId: 'pi', activeAgentId: 'main', title: null, status: 'idle', createdAt: AT, updatedAt: AT,
})

/** 一条假的助手通道：记下每一次调用，不推任何事件。 */
function setup() {
  let sessions: AgentSession[] = []
  let runs = 0
  const agent = {
    listSessions: vi.fn(async () => sessions),
    createSession: vi.fn(async (input: { pageLabel: string; roomId?: string | null }) => {
      const created = sessionOf(SESSION, input.roomId ?? null, input.pageLabel)
      sessions = [created, ...sessions]
      return created
    }),
    getSession: vi.fn(async (): Promise<AgentSessionSnapshot> => ({
      session: sessionOf(SESSION), participants: [], activeRun: null, messages: [], lastEventSeq: 0,
    })),
    getEvents: vi.fn(async () => []),
    listSessionLinks: vi.fn(async () => []),
    getPermissionMode: vi.fn(async () => { throw new Error('unsupported') }),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => undefined),
    startRun: vi.fn(async (sessionId: string, input: { prompt: string }): Promise<AgentRun> => {
      runs += 1
      return {
        id: `run-${String(runs)}`, sessionId, status: 'running', prompt: input.prompt, lastEventSeq: 0,
        error: null, startedAt: null, completedAt: null, createdAt: AT,
      }
    }),
    cancelRun: vi.fn(async () => undefined),
    resolveApproval: vi.fn(async () => undefined),
    generateSessionTitle: vi.fn(async () => ({ title: '' })),
  }
  // 页面事件走一个真的派发器：接手的一方能不能拦住，要靠 preventDefault 真的生效。
  const bus = new EventTarget()
  const windowStub = {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    addEventListener: bus.addEventListener.bind(bus),
    removeEventListener: bus.removeEventListener.bind(bus),
    dispatchEvent: bus.dispatchEvent.bind(bus),
    nxcore: { agent, office: { onAgentFile: vi.fn(() => () => undefined) }, documents: { get: vi.fn() } },
  }
  vi.stubGlobal('window', windowStub as unknown as typeof window)
  return { agent, windowStub }
}

type Renderer = ReturnType<typeof TestRenderer.create>
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
const renderers: Renderer[] = []
afterEach(() => {
  renderers.splice(0).forEach((renderer) => act(() => { renderer.unmount() }))
  resetHandOffs()
  resetFaChatOpenForTests()
  clearFaNoteDraftsForTests()
  vi.unstubAllGlobals()
})

async function mount(options: { notes?: FaNoteDraft[] } = {}) {
  const fake = setup()
  options.notes?.forEach((draft) => { addFaNoteDraft(draft) })
  let renderer!: Renderer
  await act(async () => {
    renderer = TestRenderer.create(
      <FaProjectChat
        roomId={ROOM}
        title="星析科技"
        onOpenDocument={vi.fn()}
      />,
    )
  })
  renderers.push(renderer)
  await settle()
  await settle()
  const root = () => renderer.root
  const text = () => {
    const collect = (node: ReactTestInstance): string[] => node.children.flatMap((child) => (
      typeof child === 'string' ? [child] : collect(child)))
    return collect(root()).join('')
  }
  const button = (label: string) => root().findAll((node: ReactTestInstance) => node.type === 'button' && node.props['aria-label'] === label)[0]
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
  return { ...fake, root, text, button, type, pressEnter }
}

/** 第几次 startRun 收到的两句话：交给助手的和给用户看的。 */
const runInput = (agent: ReturnType<typeof setup>['agent'], call = 0) => {
  const input = agent.startRun.mock.calls[call]![1] as { prompt: string; displayPrompt?: string }
  return { prompt: input.prompt, displayPrompt: input.displayPrompt }
}

describe('攒着的批注和输入框里的话合成一轮', () => {
  it('没有批注时原样返回', () => {
    expect(withNotes('你好', [], t)).toEqual({ prompt: '你好', display: '你好' })
    expect(withNotes('', [], t)).toEqual({ prompt: '', display: '' })
  })

  it('一条批注：发给助手的是带文件和位置的那句，后面跟用户的话；气泡里只留用户自己的原话', () => {
    expect(withNotes('', [FIRST], t)).toEqual({ prompt: FIRST.message, display: WORDS })
    expect(withNotes('顺便把标题也改一下', [FIRST], t)).toEqual({
      prompt: `顺便把标题也改一下\n\n${FIRST.message}`,
      display: `顺便把标题也改一下 ${WORDS}`,
    })
  })

  it('在文件里改过的批注用改过以后的那句', () => {
    const edited = { ...FIRST, instruction: '删掉这一段' }
    expect(noteWords(edited)).toBe('删掉这一段')
    expect(withNotes('', [edited], t).display).toBe('删掉这一段')
    // 没有单独记用户原话的，退回到整句。
    expect(noteWords({ id: 'n', message: '只有整句' })).toBe('只有整句')
  })

  it('几条批注：逐条编号发给助手；气泡里用带圈数字列出每个人的原话，句末的句号不重复', () => {
    const second = note('n2', '这里的数字核对一下。')
    expect(withNotes('', [FIRST, second], t)).toEqual({
      prompt: `我在打开的文件的 2 处内容上做了批注，请逐条看原话处理：\n1) ${FIRST.message}\n2) ${second.message}`,
      display: '我对这几处做了批注：① 这段改成更正式的说法 ② 这里的数字核对一下',
    })
    expect(withNotes('都看看', [FIRST, second], t).display).toBe('都看看 我对这几处做了批注：① 这段改成更正式的说法 ② 这里的数字核对一下')
  })

  it('选中的原文压成一行，太长的截短', () => {
    expect(noteExcerpt(undefined)).toBe('')
    expect(noteExcerpt('  我们公司\n成立于\t2020年 ')).toBe('我们公司 成立于 2020年')
    expect(noteExcerpt('字'.repeat(100))).toHaveLength(81)
    expect(noteExcerpt('字'.repeat(100)).endsWith('…')).toBe(true)
  })
})

describe('项目对话里的待发送批注', () => {
  it('攒着的批注列在输入框上面；没打字也能发，发出去后从清单里移走', async () => {
    const view = await mount({ notes: [FIRST] })
    expect(view.text()).toContain('我们公司成立于2020年')
    expect(view.text()).toContain(WORDS)
    // 没有批注时输入框空着，发送是灰的；有批注时可以发。
    expect(view.button('发送').props.disabled).toBe(false)

    await view.pressEnter()
    expect(view.agent.startRun).toHaveBeenCalledTimes(1)
    expect(runInput(view.agent)).toEqual({ prompt: FIRST.message, displayPrompt: WORDS })
    expect(faNoteDraftsNow().map((draft) => draft.id)).not.toContain('n1')
    // 气泡里是用户自己的原话，不是带着文件名和块号的那句。
    expect(view.text()).toContain(WORDS)
    expect(view.text()).not.toContain('我在 Word《')
  })

  it('打了字再发：批注跟在这句话后面一起发', async () => {
    const view = await mount({ notes: [FIRST, note('n2', '这里的数字核对一下。')] })
    await view.type('都看看')
    await view.pressEnter()
    expect(runInput(view.agent).prompt).toBe(`都看看\n\n我在打开的文件的 2 处内容上做了批注，请逐条看原话处理：\n1) ${FIRST.message}\n2) ${note('n2', '这里的数字核对一下。').message}`)
    expect(runInput(view.agent).displayPrompt).toBe('都看看 我对这几处做了批注：① 这段改成更正式的说法 ② 这里的数字核对一下')
    expect(faNoteDraftsNow()).toHaveLength(0)
  })

  it('发不出去时批注留在清单里，原因照旧显示在对话里', async () => {
    const view = await mount({ notes: [FIRST] })
    view.agent.startRun.mockRejectedValueOnce(new Error('模型没有配置'))
    await view.pressEnter()
    expect(faNoteDraftsNow().map((draft) => draft.id)).toEqual(['n1'])
    expect(view.text()).toContain('模型没有配置')
    expect(view.text()).toContain(WORDS)
  })

  it('每条批注右边可以移除', async () => {
    const view = await mount({ notes: [FIRST] })
    await act(async () => { view.button('移除这条批注').props.onClick() })
    expect(faNoteDraftsNow().map((draft) => draft.id)).not.toContain('n1')
  })

  it('没有批注时输入框空着不能发，和原来一样', async () => {
    const view = await mount()
    expect(view.button('发送').props.disabled).toBe(true)
    expect(view.root().findAll((node: ReactTestInstance) => node.type === 'button' && node.props['aria-label'] === '移除这条批注')).toHaveLength(0)
    await view.pressEnter()
    expect(view.agent.startRun).not.toHaveBeenCalled()
  })
})

describe('文件里选中的内容发给助手', () => {
  const ask = (roomId: string, extra: Partial<Parameters<typeof takeOverOfficeAsk>[1]> = {}) => takeOverOfficeAsk('home', {
    roomId, message: MESSAGE, displayMessage: WORDS, ...extra,
  })

  it('立即发送的：交给文件所属项目的对话，气泡里只留用户原话', async () => {
    const view = await mount()
    expect(ask(ROOM)).toBe(true)
    await settle()
    await settle()
    expect(view.agent.startRun).toHaveBeenCalledTimes(1)
    expect(runInput(view.agent)).toEqual({ prompt: MESSAGE, displayPrompt: WORDS })
    expect(view.text()).toContain(WORDS)
    expect(view.text()).not.toContain('我在 Word《')
  })

  it('别的项目的文件、不在工作台页面、内容是空的：都不接手，外壳照旧处理', async () => {
    await mount()
    expect(ask(OTHER)).toBe(false)
    expect(takeOverOfficeAsk('rooms', { roomId: ROOM, message: MESSAGE })).toBe(false)
    expect(takeOverOfficeAsk('home', { roomId: ROOM, message: '' })).toBe(false)
    expect(takeOverOfficeAsk('home', { roomId: '', message: MESSAGE })).toBe(false)
  })

  it('接手的对话区关掉以后不再接手', async () => {
    await mount()
    const stop = listenFaOfficeAsk(() => true)
    expect(ask(OTHER)).toBe(true)
    stop()
    expect(ask(OTHER)).toBe(false)
  })

  it('攒着以后一起发的：对话区不自己发，只把收起的对话区放出来', async () => {
    const view = await mount()
    const store = new Map<string, string>()
    Object.assign(window, {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    })
    await act(async () => { toggleFaChatPanel(false, null) })
    const seen: Array<boolean> = []
    function Probe() {
      const state = useFaChatOpen()
      useEffect(() => { seen.push(state.open) }, [state])
      return null
    }
    await act(async () => { renderers.push(TestRenderer.create(<Probe />)) })
    expect(seen.at(-1)).toBe(false)

    expect(ask(ROOM, { mode: 'queue' })).toBe(true)
    await settle()
    expect(view.agent.startRun).not.toHaveBeenCalled()
    expect(seen.at(-1)).toBe(true)
// 开合按页记（v3 起存的是“页面记号 → 开合”的映射）：直接挂起来的这段对话算首页那一页。
    expect(store.get('everroom:fa:chat-open:v3')).toBe('{"general:overview":"open"}')
  })

  it('会话还在加载时收到的话不丢，接好以后发出去，只发一次', async () => {
    let ready: (() => void) | null = null
    const gate = new Promise<void>((resolve) => { ready = resolve })
    const fake = setup()
    fake.agent.listSessions.mockImplementation(async () => { await gate; return [] })
    let renderer!: Renderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FaProjectChat roomId={ROOM} title="星析科技" onOpenDocument={vi.fn()} />,
      )
    })
    renderers.push(renderer)
    expect(ask(ROOM)).toBe(true)
    await settle()
    expect(fake.agent.startRun).not.toHaveBeenCalled()
    await act(async () => { ready!(); await gate })
    await settle()
    await settle()
    expect(fake.agent.startRun).toHaveBeenCalledTimes(1)
    expect(runInput(fake.agent)).toEqual({ prompt: MESSAGE, displayPrompt: WORDS })
  })
})
