import { ArrowUp, Square, X } from 'lucide-react'
import {
  Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode,
} from 'react'
import type { AgentActiveDocumentContext } from '@nxcore/agent-contract'
import {
  buildAgentDocumentSelectionRunRequest,
  findPendingAgentDocumentSelection,
  type AgentDocumentSelectionItem,
  type PendingAgentDocumentSelection,
} from '@/fa-workbench/agent/agentDocumentSelection'
import type { useAgentSession } from '@/fa-workbench/agent/useAgentSession'
import { useLocale } from '@/i18n/LocaleContext'
import { faLinkTarget } from '../brief'
import { FA_MATERIALS_CHANGED_EVENT } from '../rail/FaMaterialsList'
import { FaMarkdown, FaMessage, FaThread } from '../thread'
import { FaTrace } from './FaTrace'
import { noteExcerpt, noteWords, withNotes, type FaChatNote } from './notes'
import { removeFaNoteDraft } from './noteDrafts'
import { removeProjectMention, withMentions, type FaChatMention } from './mentions'
import { MATERIAL_PROMPT_IDS, materialLabel, materialPrompt, type MaterialPromptId } from './materialPrompts'
import { friendlyRunError } from './runError'
import {
  dismissedRequests, findPendingProjectRequest, rememberDismissal, type FaChatProject, type FaProjectRequest,
} from './pickers'
import { useFaChatOpen } from './chatPanel'
import { useStarterPrompts } from './starterPrompts'
import {
  mergeOutputs,
  outputsMarkdown,
  outputsOfTools,
  parseOutputHref,
  type FaChatOutput,
} from './outputs'
import './chat.css'

/** 对话里的一条旁白：不是谁说的话，是界面自己记的一笔。 */
export interface FaChatAside {
  id: string
  at: string
  node: ReactNode
}

/** 助手在打字：三个点轮流亮。 */
function FaTyping() {
  const { t } = useLocale()
  return (
    <span className="fa-typing" role="status" aria-label={t('faWorkbench:chat.thinking')}>
      <i /><i /><i />
    </span>
  )
}

/** 助手没听清要改哪一篇文档时，列出候选的文档让用户点。 */
function FaDocumentPick({
  documents,
  onSelect,
  onCancel,
}: {
  documents: AgentDocumentSelectionItem[]
  onSelect: (document: AgentDocumentSelectionItem) => void
  onCancel: () => void
}) {
  const { t } = useLocale()
  return (
    <div className="fa-pick" role="group" aria-label={t('faWorkbench:chat.pickDocument')}>
      <div className="fa-pick-label">{t('faWorkbench:chat.pickDocument')}</div>
      {documents.map((document) => (
        <button
          key={document.documentId}
          type="button"
          className="fa-pick-item"
          onClick={() => { onSelect(document) }}
        >
          {document.title}
        </button>
      ))}
      <button type="button" className="fa-btn" onClick={onCancel}>{t('faWorkbench:chat.pickCancel')}</button>
    </div>
  )
}

/** 首页没听清是哪个项目时，列出项目让用户点。点了就把原话交给那个项目。 */
function FaProjectPick({
  request,
  onPick,
  onCancel,
}: {
  request: FaProjectRequest
  onPick: (project: FaChatProject) => void
  onCancel: () => void
}) {
  const { t } = useLocale()
  const label = request.topic
    ? t('faWorkbench:chat.pickProjectTopic', { topic: request.topic })
    : t('faWorkbench:chat.pickProject')
  return (
    <div className="fa-pick" role="group" aria-label={label}>
      <div className="fa-pick-label">{label}</div>
      {request.projects.length ? request.projects.map((project) => (
        <button
          key={project.id}
          type="button"
          className="fa-pick-item"
          onClick={() => { onPick(project) }}
        >
          {project.title}
        </button>
      )) : <p className="fa-chat-note">{t('faWorkbench:chat.noProjects')}</p>}
      <button type="button" className="fa-btn" onClick={onCancel}>{t('faWorkbench:chat.pickCancel')}</button>
    </div>
  )
}

const COMPOSER_BASE_PADDING_TOP = 6
const MENTION_LINE_HEIGHT = 20

const threadOf = (anchor: HTMLElement | null): HTMLElement | null => (
  anchor?.closest<HTMLElement>('.fa-thread') ?? null
)

/**
 * 工作台的对话：用户和助手的对话，最下面是输入框。空对话时消息区正中浮着几条开场建议。
 * 项目的对话固定属于一个项目，每一轮都带着它；首页不固定属于哪个项目，
 * 遇到只跟一个项目有关的事就转交给那个项目（onHandOff）。
 */
export function FaChat({
  title,
  avatar,
  session,
  send,
  roomId,
  pageLabel,
  roomTitle,
  projects,
  onOpenDocument,
  notes,
  mentions,
  mentionFocusSeq = 0,
  onHandOff,
  onOpenProject,
  onOpenInstitution,
  asides,
  materials = false,
}: {
  title: string
  /** 助手的头像。live 为真表示这一轮还在跑。 */
  avatar: (live: boolean) => ReactNode
  session: ReturnType<typeof useAgentSession>
  /** display 是用户看得见的那句话（气泡、会话标题用它），缺省＝prompt。 */
  send: (prompt: string, activeDocument?: AgentActiveDocumentContext, display?: string) => Promise<string | null>
  /** 这段对话固定属于的项目；首页没有。 */
  roomId: string | null
  /** 空对话时生成开场建议用的页面名（首页或项目）。 */
  pageLabel: string
  /** 空对话时生成开场建议用的项目名；首页没有。 */
  roomTitle: string | null
  /** 攒着还没发给助手的批注：在文件里选中一段写下的话。发下一条消息时一并带过去。 */
  notes?: readonly FaChatNote[]
  /** 资料页点“问 AI”引用进输入框的高亮资料；等用户自己打完问题再发。 */
  mentions?: readonly FaChatMention[]
  /** 每次点“问 AI”递增，通知输入框立即聚焦并把光标停在引用之后。 */
  mentionFocusSeq?: number
  /** 工作台里的项目。 */
  projects: FaChatProject[]
  onOpenDocument: (roomId: string, documentId: string) => void
  /** 首页用：把一句话交给某个项目的对话，由那边接着做。 */
  onHandOff?: (target: { roomId: string; prompt: string; activeDocument?: AgentActiveDocumentContext }) => void
  onOpenProject?: (roomId: string) => void
  /** 对话里出现的机构名（首页和项目的投资人那一段）：打开机构页。 */
  onOpenInstitution?: (roomId: string) => void
  /** 插在对话里的旁白（首页的转交记录），按时间和消息排在一起。 */
  asides?: FaChatAside[]
  /** 输入框上方挂一排固定的材料按钮。只在项目对话打开：首页没有固定的项目。 */
  materials?: boolean
}) {
  const { t, locale } = useLocale()
  const {
    messages, activeRunId, toolCallsByRun, activityByRun, reasoningByRun, pendingApprovals, resolvingApprovalIds,
    cancelledRunIds, interruptedRunIds, failedRunErrors, error, loading, resolveApproval, setSessionPermissionMode, stop, sessions,
  } = session
  const allowAllApprovals = useCallback(() => {
    void (async () => {
      await setSessionPermissionMode?.('full_access').catch(() => undefined)
      for (const item of pendingApprovals) {
        await resolveApproval(item.approvalId, 'approved_session').catch(() => undefined)
      }
    })()
  }, [pendingApprovals, resolveApproval, setSessionPermissionMode])
  const busy = Boolean(activeRunId)
  // 空对话时浮在消息区正中的开场建议：后台模型按最近的会话记录生成，点了直接发出去。
  // 转交记录也算对话内容，有它在就不提开场建议。
  const startable = !busy && !loading && messages.length === 0 && (asides?.length ?? 0) === 0
  const starterPrompts = useStarterPrompts({
    pageLabel,
    roomTitle,
    locale,
    enabled: startable,
    sessions,
  })

  /** 主进程通知的生成文件，记下当时是哪一轮。PPT 走子代理时工具结果里没有文件。 */
  const [noticed, setNoticed] = useState<Array<{ runId: string | null; output: FaChatOutput }>>([])
  /** 点过或取消过的“请选择”。模块里也留着一份：转交给项目要离开对话区，回来时问过的不再问。 */
  const [dismissedSelections, setDismissedSelections] = useState<ReadonlySet<string>>(dismissedRequests)
  const [pickError, setPickError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionsRef = useRef<HTMLSpanElement>(null)
  const caretAnchorRef = useRef<HTMLSpanElement>(null)
  const [mentionIndent, setMentionIndent] = useState({ left: 0, top: 0 })
  const endRef = useRef<HTMLDivElement>(null)
  /** 用户停在最下面时，新内容来了就跟着滚；往上翻了就不打扰。 */
  const stickToBottom = useRef(true)
  const activeRunIdRef = useRef<string | null>(null)
  const lastRunIdRef = useRef<string | null>(null)
  const lastRunId = messages[messages.length - 1]?.runId ?? null
  useEffect(() => { activeRunIdRef.current = activeRunId }, [activeRunId])
  useEffect(() => { if (lastRunId) lastRunIdRef.current = lastRunId }, [lastRunId])

  const tools = useMemo(() => Object.values(toolCallsByRun).flat(), [toolCallsByRun])
  /**
   * 这一轮想过的内容。调用工具以后运行时从零写下一段正文，会清掉正在流式的思考；
   * 轨迹记的是发生过的事，清掉的那段也要留着。
   */
  const reasoningSeen = useRef<Record<string, string>>({})
  for (const [runId, text] of Object.entries(reasoningByRun)) {
    if (text.trim()) reasoningSeen.current[runId] = text
  }
  const reasoningFor = (runId: string) => reasoningByRun[runId] ?? reasoningSeen.current[runId]
  // 助手这一轮做了哪些事：工具、工具前后说的话、想的过程。每一轮在对话里只有一条：
  // 还没出字时占在末尾，出了字以后排在这一轮正文的下面。同一轮换位置时换一个 key，收起和展开的状态跟着重来，
  // 这一轮结束时也换一次，跑完的轨迹从展开换成收起。
  const traceAt = (runId: string, active: boolean, slot: 'end' | 'answer' | 'done') => (
    <FaTrace
      key={`trace:${runId}:${slot}`}
      activity={activityByRun[runId]}
      reasoning={reasoningFor(runId)}
      active={active}
    />
  )
  /** 每一轮的最后一条消息，以及哪些轮有助手的话。被停下的那一轮可能只有用户的话。 */
  const runEnds = useMemo(() => {
    const last = new Map<string, string>()
    const answered = new Set<string>()
    for (const message of messages) {
      last.set(message.runId, message.id)
      if (message.role === 'assistant') answered.add(message.runId)
    }
    return { last, answered }
  }, [messages])
  /** 消息和旁白按时间排成一条流。同一时刻的保持原来的先后：消息在前，旁白在后。 */
  const flow = useMemo(() => {
    const time = (value: string) => {
      const parsed = Date.parse(value)
      return Number.isFinite(parsed) ? parsed : 0
    }
    return [
      ...messages.map((message) => ({ key: message.id, at: time(message.createdAt), message, aside: null as FaChatAside | null })),
      ...(asides ?? []).map((aside) => ({ key: aside.id, at: time(aside.at), message: null, aside })),
    ].sort((left, right) => left.at - right.at)
  }, [asides, messages])
  const toolOutputs = useMemo(() => outputsOfTools(tools), [tools])
  const outputsFor = useCallback((runId: string): FaChatOutput[] => mergeOutputs(
    toolOutputs.get(runId) ?? [],
    noticed.filter((item) => item.runId === runId).map((item) => item.output),
  ), [noticed, toolOutputs])
  const orphans = useMemo(() => mergeOutputs(
    ...noticed
      .filter((item) => !messages.some((message) => message.runId === item.runId))
      .map((item) => [item.output]),
  ), [messages, noticed])

  useEffect(() => {
    const office = window.nxcore?.office
    if (!office?.onAgentFile) return
    return office.onAgentFile((payload) => {
      // 项目的对话只认自己项目的文件；首页的对话哪个项目的都认。
      if (roomId !== null && payload.roomId !== roomId) return
      if (payload.type === 'done' && payload.fileId) {
        const output: FaChatOutput = {
          key: `notice:${payload.fileId}`,
          kind: 'file',
          id: payload.fileId,
          title: payload.originalName ?? payload.title,
          ...(payload.roomId ? { roomId: payload.roomId } : {}),
        }
        setNoticed((current) => [...current, { runId: activeRunIdRef.current ?? lastRunIdRef.current, output }])
      }
      if (payload.type === 'done' || payload.type === 'edited') {
        const owner = payload.roomId ?? roomId
        if (owner) window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId: owner } }))
      }
    })
  }, [roomId])

  // 助手写完文档或文件，那些项目的资料清单跟着刷新。
  const written = useMemo(() => [...toolOutputs.values()].flat().map((item) => `${item.kind}:${item.id}`).join('|'), [toolOutputs])
  useEffect(() => {
    if (!written) return
    const owners = new Set<string>()
    if (roomId) owners.add(roomId)
    for (const list of toolOutputs.values()) for (const item of list) if (item.roomId) owners.add(item.roomId)
    owners.forEach((owner) => window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId: owner } })))
  }, [roomId, toolOutputs, written])

  useEffect(() => {
    const thread = threadOf(endRef.current)
    if (!thread) return
    const onScroll = () => {
      stickToBottom.current = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80
    }
    thread.addEventListener('scroll', onScroll, { passive: true })
    return () => { thread.removeEventListener('scroll', onScroll) }
  }, [])

  // 新冒出一个工具调用时滚到最下面一次。不做连续贴底：内容再长也不跟着走，
// 只有工具步数增加时动一下；用户上翻过就先不打扰。
  const activeSteps = (activeRunId ? activityByRun[activeRunId]?.steps.length : 0) ?? 0
  useEffect(() => {
    if (!activeSteps || !stickToBottom.current) return
    const thread = threadOf(endRef.current)
    if (thread) thread.scrollTop = thread.scrollHeight
  }, [activeSteps])

  const flowKey = [
    messages.length,
    // 流式出字时正文一直在变，只盯着条数会不动
    [...messages].reverse().find((message) => message.role === 'assistant')?.content.length ?? 0,
    activeRunId ?? '',
    pendingApprovals.length,
    noticed.length,
    asides?.length ?? 0,
  ].join(':')
  useEffect(() => {
    if (!stickToBottom.current) return
    const thread = threadOf(endRef.current)
    if (thread) thread.scrollTop = thread.scrollHeight
  }, [flowKey])

  // 对话区收起的那段时间是藏起来的，量不到高度。放回来的时候，原来停在最下面的话滚回最下面；
  // 是用细边上的展开按钮放回来的，焦点交给收起按钮。
  const { open: chatOpen } = useFaChatOpen()
  useLayoutEffect(() => {
    if (!chatOpen) return
    const thread = threadOf(endRef.current)
    if (thread && stickToBottom.current) thread.scrollTop = thread.scrollHeight
  }, [chatOpen])

  const queued = notes ?? []
  const cited = mentions ?? []
  const citedKey = cited.map((item) => `${item.id}:${item.label}`).join('\0')

  const syncMentionScroll = useCallback(() => {
    if (!mentionsRef.current || !textareaRef.current) return
    mentionsRef.current.style.transform = `translateY(-${String(textareaRef.current.scrollTop)}px)`
  }, [])

  // 测量内联蓝色引用末尾的光标落点，让输入框正文（含折行）与引用无缝排在同一段文本流里。
  useLayoutEffect(() => {
    if (!cited.length) {
      setMentionIndent((current) => (current.left === 0 && current.top === 0 ? current : { left: 0, top: 0 }))
      return
    }
    const container = mentionsRef.current
    const anchor = caretAnchorRef.current
    if (!container || !anchor || typeof container.getBoundingClientRect !== 'function') return
    const measure = () => {
      const containerRect = container.getBoundingClientRect()
      const anchorRect = anchor.getBoundingClientRect()
      if (containerRect.width <= 0) return
      const left = Math.max(0, Math.round(anchorRect.left - containerRect.left))
      const rawTop = Math.max(0, anchorRect.top - containerRect.top)
      const lineIndex = Math.max(0, Math.floor((rawTop + MENTION_LINE_HEIGHT * 0.25) / MENTION_LINE_HEIGHT))
      const top = lineIndex * MENTION_LINE_HEIGHT
      setMentionIndent((current) => (current.left === left && current.top === top ? current : { left, top }))
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => { observer.disconnect() }
  }, [citedKey, cited.length, chatOpen])

  useEffect(() => {
    const input = textareaRef.current
    if (!input) return
    input.style.height = '0px'
    input.style.height = `${String(Math.min(input.scrollHeight, 160))}px`
    syncMentionScroll()
  }, [draft, citedKey, mentionIndent.left, mentionIndent.top, syncMentionScroll])

  // 点“问 AI”把资料引用进输入框后：自动聚焦到输入框，把光标停在高亮引用后（自然隔开一个空格），不自动发送。
  useEffect(() => {
    if (!mentionFocusSeq) return
    const input = textareaRef.current
    if (!input) return
    input.focus()
    const end = input.value.length
    input.setSelectionRange(end, end)
  }, [mentionFocusSeq])

  const pendingSelection = busy
    ? null
    : findPendingAgentDocumentSelection(tools, messages, dismissedSelections)
  const pendingProjectRequest = busy || !onHandOff
    ? null
    : findPendingProjectRequest(tools, messages, dismissedSelections, projects)
  const answer = messages.filter((message) => message.role === 'assistant' && message.runId === activeRunId).at(-1)
  // 这一轮还没有助手的正文时才画“等回复”的占位行。正文开始以后那一行自己画“正在想”（字可能要等模型想完才来），
  // 这里再画一行就成了两个回复。执行轨迹单独一条，挂在末尾。
  const awaitingReply = busy && !answer
  // 最后一条还不是助手的话（刚发出，或停在出字以前）：这一轮生成的东西跟着末尾走。
  const tailMessage = messages[messages.length - 1]
  const tailOutputs = tailMessage && tailMessage.role !== 'assistant' ? outputsFor(tailMessage.runId) : []
  const tailRunId = tailMessage?.runId ?? null
  const tailActive = tailRunId === activeRunId
  const activeTrace = activeRunId ? traceAt(activeRunId, true, 'end') : null
  // 正跑的同一轮，末尾已经有显示工具和占位的那一条：等回复那一行不再重复画这些。
  const endHasTrace = awaitingReply && tailActive && Boolean(activeRunId)

  const onLink = (href: string) => {
    const target = faLinkTarget(href)
    if (target) {
      // 项目名、机构名：交给外壳打开。首页那边也要（对话里的项目名、投资人那一块的机构名）。
      if (onOpenProject && target.kind === 'project') {
        onOpenProject(target.roomId)
        return
      }
      if (onOpenInstitution && target.kind === 'institution') {
        onOpenInstitution(target.roomId)
        return
      }
    }
    const output = parseOutputHref(href)
    if (!output) return
    if (output.kind === 'document') {
      const owner = output.roomId ?? roomId
      if (owner) onOpenDocument(owner, output.id)
    } else {
      window.dispatchEvent(new CustomEvent('nxcore:office:open', {
        detail: { fileId: output.id, originalName: output.title },
      }))
    }
  }

  /** 输入框上方那排材料按钮这一轮能不能点：会话在加载时不能发。 */
  const materialsReady = materials && !loading
  const submit = async (
    prompt: string,
    activeDocument?: AgentActiveDocumentContext,
    /** 带不带攒着的批注与引用。带着选中的文档重新问一遍的那次不带。 */
    withQueued = true,
  ) => {
    // 会话还在加载时发不出去，这时不清输入框，免得把话吞了。
    if (loading) return
    const withCited = withQueued ? withMentions(prompt, cited) : { prompt: prompt.trim() }
    // 攒着的批注跟着这句话一起发；没打字时只发批注。
    const round = withNotes(withCited.prompt, withQueued ? queued : [], t)
    const display = withCited.display ?? round.display
    if (!round.prompt.trim()) return
    stickToBottom.current = true
    setDraft('')
    setPickError(null)
    // 发不出去时对话逻辑已经把原因记在 error / failedRunErrors 里；这里把原话放回输入框，
    // 用户改完能直接再发，不用重打。
    const result = await send(
      round.prompt,
      activeDocument,
      // 气泡里是用户看得见的那句原话；只转了批注时是批注那句。
      display,
    ).then((runId) => runId, () => 'failed' as const)
    if (result === 'failed') {
      setDraft((current) => (current.trim() ? current : prompt))
      return
    }
    // 返回 null 是排队（或会话还在起步），还没真正发出：批注和引用留着，发出以后再移除。
    if (withQueued && result !== null) {
      queued.forEach((note) => removeFaNoteDraft(note.id))
      cited.forEach((mention) => removeProjectMention(mention.id))
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Backspace' && cited.length > 0) {
      const target = event.currentTarget
      if (target.selectionStart === 0 && target.selectionEnd === 0) {
        event.preventDefault()
        removeProjectMention(cited[cited.length - 1]!.id)
        return
      }
    }
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    const prompt = draft.trim()
    if (!prompt && queued.length === 0) return
    if (loading) { setPickError(t('faWorkbench:chat.busyHint')); return }
    if (busy) { setPickError(t('faWorkbench:chat.busyHint')); return }
    void submit(prompt)
  }

  // 点材料按钮：等于发一条预置意图的句子。这一轮正忙时发不出去，给一句提示。
  const pickMaterial = async (id: MaterialPromptId) => {
    if (busy) { setPickError(t('faWorkbench:chat.busyHint')); return }
    await submit(materialPrompt(id, t))
  }

  const pickDocument = async (selection: PendingAgentDocumentSelection, document: AgentDocumentSelectionItem) => {
    setDismissedSelections(rememberDismissal(selection.toolId))
    setPickError(null)
    try {
      const documents = window.nxcore?.documents
      if (!documents) throw new Error(t('faWorkbench:chat.pickFailed'))
      const snapshot = await documents.get(document.documentId)
      const request = buildAgentDocumentSelectionRunRequest(selection.originalPrompt, snapshot)
      if (onHandOff) {
        // 首页：改文档是项目的事，带着选中的文档转给文档所在的项目。
        onHandOff({ roomId: document.roomId, prompt: selection.originalPrompt, activeDocument: request.activeDocument })
        return
      }
      await submit(request.prompt, request.activeDocument, false)
    } catch {
      setPickError(t('faWorkbench:chat.pickFailed'))
    }
  }

  return (
    <div className="fa-chat">
      {/* 顶部让出收放按钮的高度：那个按钮由框架压在窗口右上角，和这一条同高。
          消息流和底边的淡出层放在一起，淡出层才能跟着消息流的滚动走。 */}
      <div className="fa-chat-head" aria-hidden="true" />
      <div className="fa-chat-body">
        <FaThread label={title}>
          {flow.map(({ key, message, aside }) => {
            if (aside) return <Fragment key={key}>{aside.node}</Fragment>
            if (!message || message.role === 'system') return null
            if (message.role === 'user') {
              const body = message.displayContent ?? message.content
              // 这一轮被停下或断了，助手一个字都没来得及说（重新打开项目时只有用户的话）：补一句说明。
              const failure = failedRunErrors.get(message.runId)
              const note = cancelledRunIds.has(message.runId)
                ? t('faWorkbench:chat.stopped')
                : interruptedRunIds.has(message.runId)
                  ? t('faWorkbench:chat.interrupted')
                  : failure ? t('faWorkbench:chat.failedRun', { reason: friendlyRunError(failure, t) }) : null
              const silentEnd = runEnds.last.get(message.runId) === message.id && !runEnds.answered.has(message.runId)
              return (
                <Fragment key={key}>
                  {body.trim() ? <div className="fa-msg-user" data-fa-msg={message.id}><div className="fa-bubble">{body}</div></div> : null}
                  {silentEnd && note ? (
                    <FaMessage avatar={avatar(false)}>
                      <p className="fa-chat-note">{note}</p>
                    </FaMessage>
                  ) : null}
                </Fragment>
              )
            }
            const live = message.runId === activeRunId
            const outputs = outputsFor(message.runId)
            // 调过工具的一轮，助手在工具前后分几段说话（“我先查一下。”……“查到了。”），会话里的正文是几段连成一段的。
            // 对话只画最后一段，也就是这一轮的回复；前面几段在轨迹里各自步骤的下面。
            const activity = activityByRun[message.runId]
            const hasSteps = Boolean(activity?.steps.length)
            const reply = hasSteps ? activity!.finalAnswer || activity!.pendingAnswer : message.content
            return (
              <Fragment key={key}>
                <FaMessage avatar={avatar(live)} messageId={message.id}>
                  {reply.trim()
                    ? <FaMarkdown markdown={reply} onLink={onLink} />
                    : live && !hasSteps ? <FaTyping /> : null}
                  {outputs.length ? <FaMarkdown markdown={outputsMarkdown(outputs, t)} onLink={onLink} /> : null}
                  {cancelledRunIds.has(message.runId) ? <p className="fa-chat-note">{t('faWorkbench:chat.stopped')}</p> : null}
                  {interruptedRunIds.has(message.runId) ? <p className="fa-chat-note">{t('faWorkbench:chat.interrupted')}</p> : null}
                  {failedRunErrors.has(message.runId)
                    ? <p className="fa-chat-note">{t('faWorkbench:chat.failedRun', { reason: friendlyRunError(failedRunErrors.get(message.runId) ?? '', t) })}</p>
                    : null}
                </FaMessage>
                {/* 跑完的那一轮：轨迹留在这一轮回复的下面，跟着自己那条回复走。
                    以前统一排在对话最末尾，前面一轮的回复一长，轨迹就被挤到后面几轮底下，看着像别人的。 */}
                {message.runId !== activeRunId ? traceAt(message.runId, false, 'done') : null}
              </Fragment>
            )
          })}
          {orphans.length ? (
            <FaMessage avatar={avatar(false)}>
              <FaMarkdown markdown={outputsMarkdown(orphans, t)} onLink={onLink} />
            </FaMessage>
          ) : null}
          {awaitingReply && endHasTrace ? (
            <FaMessage avatar={avatar(true)}>
              {activeTrace}
              <FaTyping />
              {tailOutputs.length ? <FaMarkdown markdown={outputsMarkdown(tailOutputs, t)} onLink={onLink} /> : null}
            </FaMessage>
          ) : awaitingReply ? (
            <FaMessage avatar={avatar(true)}>
              <FaTyping />
              {tailOutputs.length ? <FaMarkdown markdown={outputsMarkdown(tailOutputs, t)} onLink={onLink} /> : null}
            </FaMessage>
          ) : tailOutputs.length ? (
            <FaMessage avatar={avatar(false)}>
              <FaMarkdown markdown={outputsMarkdown(tailOutputs, t)} onLink={onLink} />
            </FaMessage>
          ) : null}
          {answer && answer.runId === activeRunId ? traceAt(answer.runId, true, 'answer') : null}
          {pendingApprovals.map((approval) => (
            <div key={approval.approvalId} className="fa-approve" role="group" aria-label={t('faWorkbench:chat.approval')}>
              <div className="fa-approve-label">{t('faWorkbench:chat.approval')}</div>
              <code className="fa-approve-cmd">{approval.command}</code>
              <div className="fa-approve-actions">
                <button
                  type="button"
                  className="fa-btn fa-btn-ink"
                  disabled={resolvingApprovalIds.has(approval.approvalId)}
                  onClick={() => { void resolveApproval(approval.approvalId, 'approved_session').catch(() => undefined) }}
                >
                  {t('faWorkbench:chat.allow')}
                </button>
                <button
                  type="button"
                  className="fa-btn"
                  disabled={resolvingApprovalIds.has(approval.approvalId)}
                  onClick={allowAllApprovals}
                >
                  {t('faWorkbench:chat.allowAll')}
                </button>
                <button
                  type="button"
                  className="fa-btn"
                  disabled={resolvingApprovalIds.has(approval.approvalId)}
                  onClick={() => { void resolveApproval(approval.approvalId, 'denied').catch(() => undefined) }}
                >
                  {t('faWorkbench:chat.deny')}
                </button>
              </div>
            </div>
          ))}
          {pendingProjectRequest ? (
            <FaProjectPick
              request={pendingProjectRequest}
              onPick={(project) => {
                setDismissedSelections(rememberDismissal(pendingProjectRequest.toolId))
                onHandOff?.({ roomId: project.id, prompt: pendingProjectRequest.prompt })
              }}
              onCancel={() => {
                setDismissedSelections(rememberDismissal(pendingProjectRequest.toolId))
              }}
            />
          ) : pendingSelection ? (
            <FaDocumentPick
              documents={pendingSelection.documents}
              onSelect={(document) => { void pickDocument(pendingSelection, document) }}
              onCancel={() => {
                setDismissedSelections(rememberDismissal(pendingSelection.toolId))
              }}
            />
          ) : null}
          {pickError ? <p className="fa-error" role="alert">{pickError}</p> : null}
          {error ? <p className="fa-error" role="alert">{friendlyRunError(error, t)}</p> : null}
          <div ref={endRef} className="fa-chat-end" />
        </FaThread>
        <div className="fa-chat-fade" aria-hidden="true" />
        {startable && !draft.trim() && starterPrompts.length ? (
          <div className="fa-starters" role="group" aria-label={t('faWorkbench:chat.starters')}>
            {starterPrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="fa-starter"
                onClick={() => { void submit(prompt) }}
              >
                {prompt}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="fa-composer">
        {materials ? (
          <div className="fa-materials" role="group" aria-label={t('faWorkbench:chat.materialsLabel')}>
            {MATERIAL_PROMPT_IDS.map((id) => (
              <button
                key={id}
                type="button"
                className="fa-material"
                disabled={!materialsReady}
                title={materialLabel(id, t)}
                onClick={() => { void pickMaterial(id) }}
              >
                {materialLabel(id, t)}
              </button>
            ))}
          </div>
        ) : null}
        {queued.length ? (
          <ul className="fa-notes" aria-label={t('faWorkbench:chat.notes')}>
            {queued.map((note) => (
              <li key={note.id} className="fa-note">
                <span className="fa-note-body">
                  {noteExcerpt(note.excerpt) ? <span className="fa-note-excerpt">{noteExcerpt(note.excerpt)}</span> : null}
                  <span className="fa-note-words">{noteWords(note)}</span>
                </span>
                <button
                  type="button"
                  className="fa-note-remove"
                  aria-label={t('faWorkbench:chat.noteRemove')}
                  title={t('faWorkbench:chat.noteRemove')}
                  onClick={() => { removeFaNoteDraft(note.id) }}
                >
                  <X strokeWidth={1.8} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div
          className="fa-composer-field"
          onClick={() => { textareaRef.current?.focus() }}
        >
          {cited.length > 0 ? (
            <span ref={mentionsRef} className="fa-mentions-inline">
              {cited.map((mention, index) => (
                <Fragment key={mention.id}>
                  {index > 0 ? ' ' : null}
                  <span className="fa-mention" data-fa-mention={mention.fileId ?? mention.label}>
                    {mention.label}
                  </span>
                </Fragment>
              ))}
              {' '}
              <span ref={caretAnchorRef} className="fa-mention-caret" aria-hidden="true" />
            </span>
          ) : null}
          <textarea
            ref={textareaRef}
            className="fa-composer-input"
            rows={1}
            value={draft}
            style={cited.length > 0 ? {
              textIndent: `${String(mentionIndent.left)}px`,
              paddingTop: `${String(COMPOSER_BASE_PADDING_TOP + mentionIndent.top)}px`,
            } : undefined}
            aria-label={t('faWorkbench:chat.inputLabel')}
            onChange={(event) => { setDraft(event.currentTarget.value) }}
            onScroll={syncMentionScroll}
            onKeyDown={onKeyDown}
          />
        </div>
        {busy ? (
          <button
            type="button"
            className="fa-send"
            aria-label={t('faWorkbench:chat.stop')}
            title={t('faWorkbench:chat.stop')}
            onClick={() => { void stop() }}
          >
            <Square strokeWidth={2} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="fa-send"
            aria-label={t('faWorkbench:chat.send')}
            title={t('faWorkbench:chat.send')}
            disabled={(!draft.trim() && queued.length === 0) || loading}
            onClick={() => {
              const prompt = draft.trim()
              if ((prompt || queued.length > 0) && !loading) void submit(prompt)
            }}
          >
            <ArrowUp strokeWidth={2.2} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}
