import { ArrowRight, BrainCircuit, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { AgentSessionLink } from '@nxcore/agent-contract'
import type { MemoryAtomicItemDto } from '../../shared/memory'
import { type OfficePreviewTab } from '../../shared/sources'

import { AgentPanel } from '@/components/AgentPanel'
import { SearchPalette } from '@/fa-workbench/search/FaSearchPalette'
import { useFaOwnership } from '@/fa-workbench/ownership/FaOwnershipContext'
import type { SearchHitDto } from '../../shared/search'
import {
  isAgentPageId,
  resolveAgentSessionLinkRoute,
  type AgentNavigationRequest,
  type AgentSessionRouteRequest,
} from '@/components/agent/agentNavigation'
import { AppErrorToast } from '@/components/AppErrorToast'
import { AppToast } from '@/components/AppToast'
import { RemoteAgentNotificationView } from '@/components/RemoteAgentNotificationView'
import { HighRiskImportReview } from '@/components/HighRiskImportReview'
import { PageCanvas } from '@/components/PageCanvas'
import { FaSidebar } from '@/fa-workbench/FaSidebar'
import { FaDialogs, openFaDialog } from '@/fa-workbench/dialogs/FaDialogs'
import { FaWorkbenchProvider } from '@/fa-workbench/FaWorkbenchContext'
import { takeOverOfficeOpen } from '@/fa-workbench/preview/officeOpen'
import { takeOverOfficeAsk } from '@/fa-workbench/preview/officeAsk'
import { askQueueFilesLeft, askQueueSyncPlan } from '@/components/agent/askQueueSync'
import { TopBar } from '@/components/TopBar'
import { MemoryOnboardingGate } from '@/components/onboarding/MemoryOnboardingGate'
import { RoomOnboardingGate } from '@/components/onboarding/RoomOnboardingGate'
import { FolderSettingsOnboarding } from '@/components/onboarding/FolderSettingsOnboarding'
import { MicrophonePermissionOnboarding } from '@/components/onboarding/MicrophonePermissionOnboarding'
import { ScreenRecordingPermissionOnboarding } from '@/components/onboarding/ScreenRecordingPermissionOnboarding'
import { AgentMigrationOnboarding } from '@/components/onboarding/AgentMigrationOnboarding'
import { OnboardingFlowChrome, type OnboardingFlowStage } from '@/components/onboarding/OnboardingFlowChrome'
import { RuntimeConfigGate } from '@/components/onboarding/RuntimeConfigGate'
import {
  readFullOnboardingCompleted,
  writeFullOnboardingCompleted,
} from '@/components/onboarding/fullOnboardingState'
import type { ThemeId } from '@/components/ThemeSwitcher'
import type { ContextRoomWorkspaceTab } from '@/components/context-room/contextRoomTabs'
import { useContextRoomState } from '@/components/context-room/ContextRoomStateProvider'
import { pageLabels, type PageId } from '@/data/navigation'
import {
  ROOM_OVERVIEW_CITATION_ADD_EVENT,
  ROOM_OVERVIEW_CITATION_UPDATE_EVENT,
  clearRoomOverviewCitation,
  type RoomOverviewCitation,
} from '@/components/context-room/roomOverviewCitation'
import { logDocumentFocusDiagnostic, onDocumentBlockNavigation } from '@/components/context-room/ported/components/detail-editor/documentBlockNavigation'
import { requestRoomOfficeFocus, useEmbeddedOffice } from '@/components/context-room/ported/embeddedOffice'
import { attachOfficeViewport } from '@/components/context-room/ported/officeViewport'
import { onDocumentOperationNavigation } from '@/components/context-room/operations/documentOperationNavigation'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import { workspaceTabSwipeTarget } from '@/workspaceTabSwipe'
import './App.css'
import type { AgentNotificationTarget } from '../../shared/notifications'

const THEME_STORAGE_KEY = 'nxcore-ce:appearance:v1'
const TAB_SWIPE_THRESHOLD = 72
const themeIds = new Set<ThemeId>(['soft', 'mono', 'crimson', 'nxcore'])

/** 本地文件库的条目编号是 file- 开头；旧系统迁来的文件地址是存储路径，不是编号。 */
const LOCAL_FILE_ID = /^file-[0-9a-f-]{12,}$/u

/**
 * 打开文件前先把原件准备好：本地文件库里没有这条编号、又知道是哪个项目文件记录时，
 * 先让网关按记录去云端取回原件（存进本地文件库），再打开本地这一份。
 * 取不回来时如实报错，让用户知道原件在云端没补，而不是打开一个空的预览。
 */
async function withCloudOriginal(request: { fileId: string; originalName: string; documentId?: string }): Promise<{ fileId: string; originalName: string }> {
  if (LOCAL_FILE_ID.test(request.fileId) || !request.documentId) return { fileId: request.fileId, originalName: request.originalName }
  const files = window.nxcore?.files
  if (files) {
    const entry = await files.get(request.fileId).catch(() => null)
    if (entry) return { fileId: request.fileId, originalName: request.originalName }
  }
  const sync = window.nxcore?.faSync
  if (!sync?.materializeDocument) return { fileId: request.fileId, originalName: request.originalName }
  try {
    const local = await sync.materializeDocument(request.documentId)
    return { fileId: local.fileId, originalName: request.originalName }
  } catch (error) {
    showToast({
      title: '打不开这份文件',
      message: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

function logOnboarding(event: string, details: Record<string, unknown> = {}) {
  console.info(`[onboarding] ${event}`, details)
}

function logContextRoomTabsDiagnostic(
  event: string,
  detail: Record<string, unknown> = {},
  level: 'info' | 'warn' = 'info',
): void {
  try {
    window.nxcore?.diagnostics?.log({
      module: 'context-room-tabs',
      level,
      event: { ...detail, event, time: new Date().toISOString() },
    })
  } catch {
    // 诊断失败不影响标签同步本身。
  }
}

function detectMacDesktop(): boolean {
  const isElectron = Boolean(window.nxcore) || navigator.userAgent.includes('Electron')
  const isMac =
    window.nxcore?.platform === 'darwin' ||
    navigator.platform.startsWith('Mac') ||
    navigator.userAgent.includes('Macintosh')

  return isElectron && isMac
}

function readStoredTheme(): ThemeId {
  try {
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY)
    return storedTheme && themeIds.has(storedTheme as ThemeId) ? (storedTheme as ThemeId) : 'nxcore'
  } catch {
    return 'nxcore'
  }
}

const AGENT_WIDTH_STORAGE_KEY = 'nxcore-ce:agent-width:v1'
const AGENT_WIDTH_DEFAULT = 360
const AGENT_WIDTH_MIN = 280

function readStoredAgentWidth(): number {
  try {
    const stored = Number(localStorage.getItem(AGENT_WIDTH_STORAGE_KEY))
    return Number.isFinite(stored) && stored >= AGENT_WIDTH_MIN ? stored : AGENT_WIDTH_DEFAULT
  } catch {
    return AGENT_WIDTH_DEFAULT
  }
}

function readInitialPage(): PageId {
  return 'home'
}

export function App() {
  const { t } = useLocale()
  const { state: contextRoomState, backendReady: contextRoomBackendReady } = useContextRoomState()
  const isMacDesktop = detectMacDesktop()
  const [activePage, setActivePage] = useState<PageId>(readInitialPage)
  // 页面事件的处理函数里要读当前页面，又不想让监听随页面切换反复重挂。
  const activePageRef = useRef(activePage)
  activePageRef.current = activePage
  const [contextRoomTabs, setContextRoomTabs] = useState<ContextRoomWorkspaceTab[]>([])
  const [activeContextRoomId, setActiveContextRoomId] = useState<string | null>(null)
  const [officeTabs, setOfficeTabs] = useState<OfficePreviewTab[]>([])
  const [activeOfficeInstanceId, setActiveOfficeInstanceId] = useState<string | null>(null)
  const [agentWidth, setAgentWidth] = useState(readStoredAgentWidth)
  const [agentResizing, setAgentResizing] = useState(false)
  const [agentFocusRequest, setAgentFocusRequest] = useState(0)
  const [agentRoomCitations, setAgentRoomCitations] = useState<RoomOverviewCitation[]>([])
  const [agentNavigationRequest, setAgentNavigationRequest] = useState<AgentNavigationRequest | null>(null)
  const [agentSessionRouteRequest, setAgentSessionRouteRequest] = useState<AgentSessionRouteRequest | null>(null)
  // displayMessage：给用户看的人话；message 仍是交给 Agent 的完整指令（不渲染成用户气泡）。
  const [agentAskRequest, setAgentAskRequest] = useState<{
    key: string
    roomId: string
    message: string
    displayMessage?: string
    /** 批注消息的结构化卡片（气泡渲染用；普通转发消息无）。 */
    noteCards?: Array<{ excerpt: string; note: string; title?: string }>
  } | null>(null)
  /** Office「AI 修改」待发送批注队列（选区浮层攒批）：NoteQueueChip 展示/编辑/移除。 */
  const [agentNoteDrafts, setAgentNoteDrafts] = useState<Array<{
    id: string
    roomId: string
    fileId?: string
    title?: string
    instruction?: string
    excerpt?: string
    anchor?: Record<string, unknown>
    message: string
    displayMessage?: string
  }>>([])
  const agentAskDraftsNonceRef = useRef(0)
  const [agentAskDraftsNonce, setAgentAskDraftsNonce] = useState(0)
  const requestAgentAskDraftsSend = useCallback(() => {
    agentAskDraftsNonceRef.current += 1
    setAgentAskDraftsNonce(agentAskDraftsNonceRef.current)
  }, [])
  const removeAgentNoteDraft = useCallback((id: string) => {
    setAgentNoteDrafts((drafts) => drafts.filter((draft) => draft.id !== id))
  }, [])
  const updateAgentNoteDraft = useCallback((id: string, instruction: string) => {
    setAgentNoteDrafts((drafts) => drafts.map((draft) => (draft.id === id ? { ...draft, instruction } : draft)))
  }, [])

  const [searchOpen, setSearchOpen] = useState(false)
  const [agentPrefillRequest, setAgentPrefillRequest] = useState<{
    key: string
    text: string
    attachment?: { fileId: string; fileName: string } | null
  } | null>(null)
  const [remoteNotificationTarget, setRemoteNotificationTarget] = useState<AgentNotificationTarget | null>(null)
  const [agentDocumentFocus, setAgentDocumentFocus] = useState<{
    roomId: string
    documentId: string
    blockId?: string | null
    requestId: number
  } | null>(null)
  const documentFocusRequestIdRef = useRef(0)
  const roomOfficeFocusRequestIdRef = useRef(0)
  const embeddedOffice = useEmbeddedOffice()
  const agentNavigationTimerRef = useRef<number | null>(null)
  const workspaceMainRef = useRef<HTMLElement>(null)
  const tabSwipeRef = useRef({ distance: 0, lastAt: 0, lockedUntil: 0 })
  const [navCollapsed, setNavCollapsed] = useState(false)
  const [agentOpen, setAgentOpen] = useState(() => !window.matchMedia('(max-width: 1200px)').matches)
  const [contextRoomDetailFocused, setContextRoomDetailFocused] = useState(false)
  const [contextRoomNavRevealed, setContextRoomNavRevealed] = useState(false)
  const [contextRoomHomeRequest, setContextRoomHomeRequest] = useState(0)
  const [suppressRoomOnboarding, setSuppressRoomOnboarding] = useState(false)
  const [fullOnboardingStage, setFullOnboardingStage] = useState<OnboardingFlowStage>('idle')
  const [completedOnboardingStages, setCompletedOnboardingStages] = useState<Set<'folder' | 'microphone' | 'screen' | 'memory' | 'agents' | 'room'>>(() => new Set())
  const [folderOnboardingOpen, setFolderOnboardingOpen] = useState(false)
  const [suppressAutomaticOnboarding, setSuppressAutomaticOnboarding] = useState(true)
  const [memoryReady, setMemoryReady] = useState(false)
  const [memoryFocusId, setMemoryFocusId] = useState<string | null>(null)
  const [agentFileFocus, setAgentFileFocus] = useState<{ fileId: string; requestId: number } | null>(null)
  const agentFileFocusRequestIdRef = useRef(0)
  const [generatedMemoryNotice, setGeneratedMemoryNotice] = useState<MemoryAtomicItemDto | null>(null)
  const manualMemoryOnboardingRef = useRef(false)
  const fullOnboardingCompletedRef = useRef(readFullOnboardingCompleted())
  const fullOnboardingStageRef = useRef<OnboardingFlowStage>('idle')
  const onboardingCheckRequestRef = useRef(0)
  const openRoomOnboardingRef = useRef<(() => void) | null>(null)
  const openMemoryOnboardingRef = useRef<(() => void) | null>(null)
  const [theme] = useState<ThemeId>(readStoredTheme)

  const isContextRoomFocused = activePage === 'rooms' && contextRoomDetailFocused
  const activeWorkspaceRoomId = activePage === 'rooms' ? activeContextRoomId : null
  const activeWorkspaceOfficeId = activePage === 'office-document' ? activeOfficeInstanceId : null
  const effectiveNavCollapsed = isContextRoomFocused ? !contextRoomNavRevealed : navCollapsed
  // 名单一栏：用户收起时留一条窄栏；文稿聚焦阅读时整栏让开。
  const faNavMode = isContextRoomFocused && !contextRoomNavRevealed ? 'hidden' : navCollapsed ? 'rail' : 'full'
  const availableContextRooms = useMemo(() => (
    contextRoomState.rooms.map(({ id, title, kind }) => ({ id, title, kind }))
  ), [contextRoomState.rooms])

  // Office 预览实例激活仲裁：顶栏标签页 / Room 内嵌宿主 / 工作台内容区的原位预览
  // 同一时刻只激活一个实例，离开对应页面时全部隐藏（标签与实例本体保留）。
  const focusedOfficeInstanceId = activePage === 'office-document' ? activeOfficeInstanceId
    : activePage === 'rooms' || activePage === 'home' ? embeddedOffice?.instanceId ?? null
    : null

  // 工作台页面：mac 桌面端且没有打开 Office 文档时不出顶栏，侧栏的品牌行负责拖动窗口。
  // 全局 Agent 面板只在工作台之外出现，工作台用自己的对话区。
  const isWorkbench = activePage === 'home'
  // 本机数据被锁住（没登录或换了账号）：内容区只显示工作台（锁屏说明），不显示文档库、文件库这些
  // 数据页面，也不出全局操作入口（新建项目、搜索新项目、换文件）。
  const { ownership: faOwnership } = useFaOwnership()
  const faLocked = faOwnership !== null && !faOwnership.canUse
  const topbarHidden = isMacDesktop && isWorkbench && officeTabs.length === 0
  const agentVisible = agentOpen && !isWorkbench && !faLocked

  useEffect(() => {
    const office = window.nxcore?.office
    if (!office) return
    void office.setActiveInstance(focusedOfficeInstanceId).catch((error) => {
      console.error('Failed to update the Office view visibility.', error)
    })
  }, [focusedOfficeInstanceId])

  // office-document 顶栏页：矩形上报与弹层遮挡显隐交给共享视口模块
  //（Room 内嵌宿主 EmbeddedOfficePreview 挂同一模块；侧栏开合等布局变化
  // 由模块内 ResizeObserver 跟随，不随 agentOpen 重挂）。
  useEffect(() => {
    if (activePage !== 'office-document' || !focusedOfficeInstanceId) return
    const workspace = workspaceMainRef.current
    if (!workspace) return
    const attachment = attachOfficeViewport(workspace)
    return () => attachment.detach()
  }, [activePage, focusedOfficeInstanceId])

  useEffect(() => {
    logOnboarding('state', {
      stage: fullOnboardingStage,
      stageRef: fullOnboardingStageRef.current,
      folderOpen: folderOnboardingOpen,
      activePage,
      suppressRoomOnboarding,
    })
  }, [activePage, folderOnboardingOpen, fullOnboardingStage, suppressRoomOnboarding])

  const markOnboardingStageCompleted = useCallback((stage: 'folder' | 'microphone' | 'screen' | 'memory' | 'agents' | 'room') => {
    setCompletedOnboardingStages((current) => {
      if (current.has(stage)) return current
      return new Set([...current, stage])
    })
  }, [])

  useEffect(() => {
    const addCitation = (event: Event) => {
      const citation = (event as CustomEvent<RoomOverviewCitation>).detail
      if (activePage !== 'rooms' || !citation?.text || citation.roomId !== activeContextRoomId) return
      setAgentRoomCitations((current) => [...current.filter((item) => item.id !== citation.id), citation])
      setAgentOpen(true)
      setAgentFocusRequest((request) => request + 1)
    }
    window.addEventListener(ROOM_OVERVIEW_CITATION_ADD_EVENT, addCitation as EventListener)
    return () => window.removeEventListener(ROOM_OVERVIEW_CITATION_ADD_EVENT, addCitation as EventListener)
  }, [activeContextRoomId, activePage])

  useEffect(() => {
    const updateCitation = (event: Event) => {
      const citation = (event as CustomEvent<RoomOverviewCitation>).detail
      if (!citation?.id) return
      setAgentRoomCitations((current) => current.map((item) => (item.id === citation.id ? citation : item)))
    }
    window.addEventListener(ROOM_OVERVIEW_CITATION_UPDATE_EVENT, updateCitation as EventListener)
    return () => window.removeEventListener(ROOM_OVERVIEW_CITATION_UPDATE_EVENT, updateCitation as EventListener)
  }, [])

  useEffect(() => {
    if (!agentRoomCitations.length || (activePage === 'rooms'
      && agentRoomCitations.every((citation) => citation.roomId === activeContextRoomId))) return
    agentRoomCitations.forEach((citation) => clearRoomOverviewCitation(citation.id))
    setAgentRoomCitations([])
  }, [activeContextRoomId, activePage, agentRoomCitations])

  const completeAutomaticOnboarding = useCallback(() => {
    writeFullOnboardingCompleted()
    fullOnboardingCompletedRef.current = true
    // 让在途的启动探测失效：其晚到的 'advance' 决策会把刚完成的用户拽回引导页。
    onboardingCheckRequestRef.current += 1
    fullOnboardingStageRef.current = 'idle'
    setFullOnboardingStage('idle')
    setFolderOnboardingOpen(false)
    setSuppressAutomaticOnboarding(true)
    setSuppressRoomOnboarding(false)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // Theme persistence is optional when storage is unavailable.
    }
  }, [theme])

  useEffect(() => {
    try {
      localStorage.setItem(AGENT_WIDTH_STORAGE_KEY, String(agentWidth))
    } catch {
      // Width persistence is optional when storage is unavailable.
    }
  }, [agentWidth])

  // 对话区宽度：主区至少留 760px；窄屏（≤900px）面板为覆盖层，不提供拖拽。
  const applyAgentWidth = useCallback((raw: number) => {
    const max = Math.max(400, window.innerWidth - 760)
    setAgentWidth(Math.round(Math.max(AGENT_WIDTH_MIN, Math.min(max, raw))))
  }, [])
  const startAgentResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (window.matchMedia('(max-width: 1200px)').matches) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setAgentResizing(true)
    const move = (moveEvent: PointerEvent) => applyAgentWidth(window.innerWidth - moveEvent.clientX)
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setAgentResizing(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const resizeAgentByKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    applyAgentWidth(agentWidth + (event.key === 'ArrowLeft' ? 16 : -16))
  }

  useEffect(() => () => {
    if (agentNavigationTimerRef.current !== null) window.clearTimeout(agentNavigationTimerRef.current)
  }, [])

  // 窄窗不再隐藏左侧栏；改为自动折叠右侧 AI 面板（用户可随时手动展开）。
  // 断点与 CSS/初始态一致取 1200px（此前 900px 低于主窗 minWidth，监听永不触发）。
  useEffect(() => {
    const compactWindow = window.matchMedia('(max-width: 1200px)')
    const collapseAgent = (event: MediaQueryListEvent | MediaQueryList) => {
      if (event.matches) setAgentOpen(false)
    }
    collapseAgent(compactWindow)
    compactWindow.addEventListener('change', collapseAgent)
    return () => compactWindow.removeEventListener('change', collapseAgent)
  }, [])

  // 窗口窄到 980 像素以下时，左侧栏自动收成图标栏（用户仍可手动展开）；回到宽窗口就照用户自己的选择。
  // 只收不展开：用户手动收起的状态不受窗口宽度影响。
  useEffect(() => {
    const narrowWindow = window.matchMedia('(max-width: 980px)')
    const collapseNav = (event: MediaQueryListEvent | MediaQueryList) => {
      if (event.matches) setNavCollapsed(true)
    }
    collapseNav(narrowWindow)
    narrowWindow.addEventListener('change', collapseNav)
    return () => narrowWindow.removeEventListener('change', collapseNav)
  }, [])

  // 跨页导航事件（非页面树组件用，如连接器引导跳记忆页；照 MEMORY_TAB_EVENT 约定）
  useEffect(() => {
    const open = (event: Event) => {
      const page = (event as CustomEvent<{ page: PageId }>).detail?.page
      if (page) navigate(page)
    }
    window.addEventListener('nxcore:app:navigate', open as EventListener)
    return () => window.removeEventListener('nxcore:app:navigate', open as EventListener)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const navigate = (page: PageId) => {
    if (agentNavigationTimerRef.current !== null) {
      window.clearTimeout(agentNavigationTimerRef.current)
      agentNavigationTimerRef.current = null
    }
    if (page === 'rooms' && activePage === 'rooms' && contextRoomDetailFocused) {
      setContextRoomHomeRequest((request) => request + 1)
    }
    if (page === 'rooms') setActiveContextRoomId(null)
    if (page === 'settings' || page === 'sources') {
      // 设置和数据源是弹窗。开关放在 FaDialogs 自己那里，这里不改状态，界面其余部分不重画。
      openFaDialog(page === 'settings' ? 'settings' : 'connect')
      return
    }
    // 数据被账号锁住：只有工作台（锁屏说明）和 Office 文档（本机的独立文件）能进，
    // 文档库、文件库这些数据页面一步也不离开工作台。
    if (faLocked && page !== 'home' && page !== 'office-document') {
      setActivePage('home')
      return
    }
    setActivePage(page)
  }

  const openContextRoomTab = useCallback((room: ContextRoomWorkspaceTab) => {
    if (manualMemoryOnboardingRef.current) return
    setContextRoomTabs((current) => (
      current.some((tab) => tab.id === room.id)
        ? current.map((tab) => tab.id === room.id ? room : tab)
        : [...current, room]
    ))
    setActivePage('rooms')
    setActiveContextRoomId(room.id)
  }, [])

  // 重启后回放历史导航只把 Room 标签页恢复显示，不切换页面、不激活 Room。
  const restoreContextRoomTab = useCallback((target: AgentNavigationRequest['target']) => {
    const room = availableContextRooms.find((item) => item.id === target.roomId)
    if (!room) return
    setContextRoomTabs((current) => (
      current.some((tab) => tab.id === room.id)
        ? current.map((tab) => tab.id === room.id ? room : tab)
        : [...current, room]
    ))
  }, [availableContextRooms])

  // 统一搜索面板：⌘K/Ctrl+K 全局开关。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const open = (event: Event) => {
      const room = (event as CustomEvent<ContextRoomWorkspaceTab>).detail
      if (room?.id && room.title) openContextRoomTab(room)
    }
    window.addEventListener('nxcore:room:open', open as EventListener)
    return () => window.removeEventListener('nxcore:room:open', open as EventListener)
  }, [openContextRoomTab])

  useEffect(() => {
    if (activePage !== 'settings') {
      manualMemoryOnboardingRef.current = false
      setSuppressRoomOnboarding(false)
    }
  }, [activePage])

  // FA 版只保留"配置模型"一道闸门：不再探测数据并自动启动首次引导。
  // 下面的引导状态和面板保留在代码里，入口都已关闭（设置页不再提供重新引导）。

  useEffect(() => {
    if (fullOnboardingStage !== 'room') return
    setActivePage('settings')
    let attempts = 0
    let timer: number | null = null
    const openWhenReady = () => {
      const openRoomOnboarding = openRoomOnboardingRef.current
      if (openRoomOnboarding) {
        openRoomOnboarding()
        return
      }
      if (attempts >= 10) return
      attempts += 1
      timer = window.setTimeout(openWhenReady, 0)
    }
    openWhenReady()
    return () => {
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [fullOnboardingStage])

  const switchOnboardingStage = useCallback((stage: OnboardingFlowStage) => {
    logOnboarding('stage-change-request', {
      from: fullOnboardingStageRef.current,
      to: stage,
      activePage,
    })
    if (stage === 'idle') return
    fullOnboardingStageRef.current = stage
    setFullOnboardingStage(stage)
    setFolderOnboardingOpen(stage === 'folder' || stage === 'ready')
    setActivePage('settings')
    if (stage === 'memory') {
      setSuppressRoomOnboarding(true)
      openRoomOnboardingRef.current = null
      openMemoryOnboardingRef.current?.()
    } else if (stage === 'room') {
      setSuppressRoomOnboarding(false)
    } else {
      setSuppressRoomOnboarding(false)
    }
  }, [])

  useEffect(() => {
    // While the flow chrome sits on folder/ready it hides the main app shell,
    // so the folder panel must be open. Restore it if a racing check (e.g. the
    // runtime-config-ready recheck) closed the panel but left the stage set —
    // otherwise the first-run user lands on an empty, unoperable shell.
    if (fullOnboardingStage !== 'folder' && fullOnboardingStage !== 'ready') return
    setActivePage('settings')
    setFolderOnboardingOpen(true)
  }, [fullOnboardingStage])

  const openDocumentTarget = useCallback((target: {
    roomId: string
    documentId: string
    blockId?: string | null
  }) => {
    if (manualMemoryOnboardingRef.current) return
    const room = availableContextRooms.find((item) => item.id === target.roomId)
    logDocumentFocusDiagnostic({ at: 'app-request', ...target, hasRoomTab: Boolean(room) })
    if (room) openContextRoomTab(room)
    else {
      setActivePage('rooms')
      setActiveContextRoomId(target.roomId)
    }
    setAgentDocumentFocus({
      roomId: target.roomId,
      documentId: target.documentId,
      blockId: target.blockId ?? null,
      requestId: ++documentFocusRequestIdRef.current,
    })
  }, [availableContextRooms, openContextRoomTab])

  useEffect(() => onDocumentBlockNavigation(openDocumentTarget), [openDocumentTarget])
  useEffect(() => onDocumentOperationNavigation(openDocumentTarget), [openDocumentTarget])

  // 首页「最近访问」Room 行点击：直达该 Room 内部（详情页），而非停在 Context Room 列表。
  const openContextRoomById = useCallback((roomId: string) => {
    if (manualMemoryOnboardingRef.current) return
    const room = contextRoomState.rooms.find((item) => item.id === roomId)
    if (room) openContextRoomTab({ id: room.id, title: room.title })
    else {
      // 目标 Room 快照缺失：先落到 rooms 页并用 activeRoomId 标记目标，
      // PortedContextRoom 挂载时会从 knowledge 后端补合并并直进详情（自愈）。
      setActivePage('rooms')
      setActiveContextRoomId(roomId)
    }
  }, [contextRoomState.rooms, openContextRoomTab])

  const activateContextRoomTab = useCallback((roomId: string) => {
    setActivePage('rooms')
    setActiveContextRoomId(roomId)
  }, [])

  const closeContextRoomTab = useCallback((roomId: string) => {
    const closingIndex = contextRoomTabs.findIndex((tab) => tab.id === roomId)
    if (closingIndex < 0) return
    const nextTabs = contextRoomTabs.filter((tab) => tab.id !== roomId)
    setContextRoomTabs(nextTabs)
    if (activeContextRoomId === roomId) {
      setActiveContextRoomId(nextTabs[closingIndex]?.id ?? nextTabs[closingIndex - 1]?.id ?? null)
    }
  }, [activeContextRoomId, contextRoomTabs])

  // 文件页打开 Office 预览 → 顶栏新标签（同文件复用标签），焦点切到该预览。
  const openOfficeTab = useCallback((tab: OfficePreviewTab) => {
    setOfficeTabs((current) => (
      current.some((item) => item.id === tab.id)
        ? current.map((item) => item.id === tab.id ? tab : item)
        : [...current, tab]
    ))
    setActiveOfficeInstanceId(tab.id)
    setActivePage('office-document')
  }, [])

  const activateOfficeTab = useCallback((instanceId: string) => {
    setActiveOfficeInstanceId(instanceId)
    setActivePage('office-document')
  }, [])

  const closeOfficeTab = useCallback((instanceId: string) => {
    void window.nxcore?.office.closeInstance(instanceId)
      .then((closed) => {
        // false = 可编辑实例在脏关闭守卫里被取消：标签与实例都保留。
        if (closed === false) return
        const closingIndex = officeTabs.findIndex((tab) => tab.id === instanceId)
        if (closingIndex < 0) return
        const nextTabs = officeTabs.filter((tab) => tab.id !== instanceId)
        setOfficeTabs(nextTabs)
        if (activeOfficeInstanceId !== instanceId) return
        const neighbor = nextTabs[closingIndex] ?? nextTabs[closingIndex - 1] ?? null
        if (neighbor) {
          setActiveOfficeInstanceId(neighbor.id)
          return
        }
        setActiveOfficeInstanceId(null)
        setActivePage('files')
      })
      .catch((error) => {
        console.error('Failed to close the Office preview.', error)
      })
  }, [activeOfficeInstanceId, officeTabs])

  // Context Room 等非文件页入口的 Office 文件打开请求：走 files:open-original，
  // 内嵌预览 → 顶栏新标签；其余格式由主进程直接用系统默认应用打开。
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ fileId: string; originalName: string; documentId?: string }>).detail
      const files = window.nxcore?.files
      if (!detail?.fileId || !files) return
      // 工作台页面：项目的内容区原位预览；没有内容区接手时（首页、机构页）照旧开顶栏标签。
      if (takeOverOfficeOpen(activePageRef.current, detail)) return
      /* 旧系统迁来的项目文件记着云端的存储路径，不是本地文件编号：先从云端取回原件再打开。 */
      void withCloudOriginal(detail)
        .then((original) => files.openOriginal(original.fileId, original.originalName))
        .then((result) => {
          if (result?.openedWith === 'office') {
            openOfficeTab({ id: result.instanceId, title: result.title, kind: result.kind })
          }
        })
        .catch((error) => {
          console.error('Failed to open the Office preview.', error)
        })
    }
    window.addEventListener('nxcore:office:open', open as EventListener)
    return () => window.removeEventListener('nxcore:office:open', open as EventListener)
  }, [openOfficeTab])

  // 主进程主动打开的预览（排版面板 👁 预览模版原文件等）：实例已在主进程建好，
  // 这里只补「开标签 + 激活」。不接这条事件，原生视图会一直隐藏 —— 用户点预览
  // 完全没反应；矩形上报仍由 office-document 页的视口模块照常接管。
  useEffect(() => {
    const office = window.nxcore?.office
    if (!office?.onPreviewRequest) return
    return office.onPreviewRequest((request) => {
      if (!request?.instanceId) return
      openOfficeTab({ id: request.instanceId, title: request.title, kind: request.kind })
    })
  }, [openOfficeTab])

  // Agent 生成 Word（office 桥）：阶段进度提示；完成后刷新 Room 清单并导航
  // 进所属 Room、右区原位打开产物（PortedDetail 消费 focus 请求）。
  useEffect(() => {
    const office = window.nxcore?.office
    if (!office?.onAgentFile) return
    return office.onAgentFile((payload) => {
      if (payload.type === 'edited') {
        // 人手编辑回填落库（版本链 +1）：静默刷新清单，不弹提示、不抢焦点。
        window.dispatchEvent(new CustomEvent('everroom:knowledge-changed'))
        return
      }
      if (payload.type === 'open-edit') {
        // 桌面端 Agent 编辑未打开的产物：以可编辑方式打开 + 顶栏出标签（编辑实时可见）。
        const files = window.nxcore?.files
        if (!payload.fileId || !payload.originalName || !files) return
        void files.openOriginal(payload.fileId, payload.originalName, undefined, { editable: true })
          .then((result) => {
            if (result?.openedWith === 'office') {
              openOfficeTab({ id: result.instanceId, title: result.title, kind: result.kind })
            }
          })
          .catch((error) => {
            console.error('Failed to open the Office preview for agent edit.', error)
          })
        return
      }
      const kind = t(`surface:agentOffice.kind.${payload.format ?? 'docx'}`)
      if (payload.type === 'phase') {
        const phaseKey = payload.phase === 'rendering'
          ? 'surface:agentOffice.generating.rendering'
          : payload.phase === 'saved'
            ? 'surface:agentOffice.generating.saved'
            : 'surface:agentOffice.generating.importing'
        showToast({ title: t('surface:agentOffice.generating.title', { kind }), message: t(phaseKey, { title: payload.title }) })
        return
      }
      if (payload.type === 'error') {
        // 工具/生成失败只在对话流里就地展示（执行时间线 + PPT 进度卡），
        // 不再弹遮挡式提示框，避免盖住用户正在看的内容。
        return
      }
      // 完成提示：只有全部页落定才会收到 done（生成期 done 已由桌面端 deferDone 推迟），
      // 部分完成时如实给出页数，不把「1 页骨架」说成「已生成」。
      if (payload.partial) {
        showToast({
          title: t('surface:agentOffice.done.partialTitle', { kind }),
          message: t('surface:agentOffice.done.partialMessage', {
            title: payload.title,
            applied: payload.appliedPages ?? 0,
            total: payload.totalPages ?? 0,
          }),
        })
      } else {
        showToast({ title: t('surface:agentOffice.done.title', { kind }), message: t('surface:agentOffice.done.message', { title: payload.title }) })
      }
      // Room 资料页/产物库清单监听此 DOM 事件刷新（见 useRoomKnowledgeFiles）。
      window.dispatchEvent(new CustomEvent('everroom:knowledge-changed'))
      if (payload.fileId && payload.originalName && payload.roomId) {
        // 工作台页面留在原地：文件交给“打开文件”的统一入口，由项目的内容区原位预览。
        if (activePageRef.current === 'home') {
          window.dispatchEvent(new CustomEvent('nxcore:office:open', {
            detail: { fileId: payload.fileId, originalName: payload.originalName },
          }))
        } else {
          const room = availableContextRooms.find((item) => item.id === payload.roomId)
          if (room) openContextRoomTab(room)
          else activateContextRoomTab(payload.roomId)
          requestRoomOfficeFocus({
            roomId: payload.roomId,
            fileId: payload.fileId,
            originalName: payload.originalName,
            requestId: ++roomOfficeFocusRequestIdRef.current,
          })
        }
      }
    })
  }, [activateContextRoomTab, availableContextRooms, openContextRoomTab, openOfficeTab, t])

  // slides「AI 修改」弹层转发（office 桥）：切到元素所属 Room，把组装好的
  // 修改指令自动发给 Agent（AgentPanel 按 roomId 匹配后消费，自动发送）。
  useEffect(() => {
    const office = window.nxcore?.office
    if (!office?.onAgentAsk) return
    return office.onAgentAsk((payload) => {
      // 工作台页面上，这件事交给文件所属项目的对话区：留在项目里，不切到旧房间页，也不开全局对话栏。
      // 攒着以后一起发的批注，对话区接手后只是把自己放出来，批注还是记在这里的待发送清单里。
      const kept = takeOverOfficeAsk(activePageRef.current, payload)
      if (!kept) {
        const room = availableContextRooms.find((item) => item.id === payload.roomId)
        if (room) openContextRoomTab(room)
        else activateContextRoomTab(payload.roomId)
        setAgentOpen(true)
      }
      // 'queue' = 攒成批注（选区浮层提交）：先收进待发送清单（NoteQueueChip
      // 展示），用户一次全发；缺省 = 立即发送。
      if (payload.mode === 'queue') {
        setAgentNoteDrafts((drafts) => [
          ...drafts,
          {
            id: `ask-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            roomId: payload.roomId,
            fileId: payload.fileId ?? undefined,
            title: payload.title ?? undefined,
            instruction: payload.instruction ?? undefined,
            excerpt: payload.excerpt ?? undefined,
            anchor: payload.anchor as Record<string, unknown> | undefined,
            message: payload.message,
            displayMessage: payload.displayMessage ?? undefined,
          },
        ])
        return
      }
      if (kept) return
      setAgentAskRequest({
        key: `agent-ask-${Date.now()}`,
        roomId: payload.roomId,
        message: payload.message,
        ...(payload.displayMessage ? { displayMessage: payload.displayMessage } : {}),
      })
    })
  }, [activateContextRoomTab, availableContextRooms, openContextRoomTab])

  // 批注队列事实只有渲染层：把当前队列按 fileId 分组下发给主进程，转发进
  // 对应文件的编辑器视图（文档内锚点/面板据此渲染；空数组 = 清空锚点）。
  /** 上一次下发时还有批注的文件。批注发完或移光以后给它们补发一次空清单，文档里的下划线才会去掉。 */
  const askQueueFilesRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const office = window.nxcore?.office
    if (!office?.syncAskQueue) return
    const plan = askQueueSyncPlan(agentNoteDrafts, askQueueFilesRef.current)
    askQueueFilesRef.current = askQueueFilesLeft(plan)
    for (const [fileId, items] of plan) office.syncAskQueue({ fileId, items })
  }, [agentNoteDrafts])

  // 编辑器内批注面板动作（全部发送 / 移除 / 改写）→ 更新渲染层队列事实。
  useEffect(() => {
    const office = window.nxcore?.office
    if (!office?.onAskQueueAction) return
    return office.onAskQueueAction((event) => {
      if (event.action.kind === 'send-all') {
        requestAgentAskDraftsSend()
        return
      }
      if (event.action.kind === 'remove') {
        removeAgentNoteDraft(event.action.draftId)
        return
      }
      if (event.action.kind === 'update') {
        updateAgentNoteDraft(event.action.draftId, event.action.instruction)
      }
    })
  }, [removeAgentNoteDraft, updateAgentNoteDraft, requestAgentAskDraftsSend])

  // 产物库「新建 Office」：经 Room 会话派发生成请求（自动展开对应 Room 会话）。
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ roomId?: string; message?: string; displayMessage?: string }>).detail
      if (!detail?.roomId || !detail.message) return
      const room = availableContextRooms.find((item) => item.id === detail.roomId)
      if (room) openContextRoomTab(room)
      else activateContextRoomTab(detail.roomId)
      setAgentOpen(true)
      setAgentAskRequest({
        key: `artifact-create-${Date.now()}`,
        roomId: detail.roomId,
        message: detail.message,
        ...(detail.displayMessage ? { displayMessage: detail.displayMessage } : {}),
      })
    }
    window.addEventListener('everroom:room-agent-ask', open)
    return () => window.removeEventListener('everroom:room-agent-ask', open)
  }, [activateContextRoomTab, availableContextRooms, openContextRoomTab])

  const syncContextRoomTabs = useCallback((rooms: ContextRoomWorkspaceTab[]) => {
    // 全空投影是网关启动/快照刷新窗口的瞬时态，不是真实清空——本地删除 Room
    // 会把它挪进 deletedRooms（届时投影为空但删除记录在场）。保留现有标签与
    // 活跃 Room，等非空快照再同步；否则重启后首次进 Room 会被瞬时空态弹回首页。
    if (rooms.length === 0 && contextRoomState.deletedRooms.length === 0) {
      logContextRoomTabsDiagnostic('sync.ignored_empty_projection', {
        deletedRoomCount: contextRoomState.deletedRooms.length,
      })
      return
    }
    const roomById = new Map(rooms.map((room) => [room.id, room]))
    setContextRoomTabs((current) => current.flatMap((tab) => {
      const room = roomById.get(tab.id)
      return room ? [room] : []
    }))
    setActiveContextRoomId((current) => {
      if (current && !roomById.has(current)) {
        logContextRoomTabsDiagnostic('sync.active_room_missing', {
          activeRoomId: current,
          projectedRoomCount: rooms.length,
        }, 'warn')
      }
      return current && roomById.has(current) ? current : null
    })
  }, [contextRoomState.deletedRooms.length])

  const showContextRoomHome = useCallback(() => {
    setActiveContextRoomId(null)
  }, [])

  const handleContextRoomDetailFocusChange = useCallback((focused: boolean) => {
    setContextRoomDetailFocused(focused)
    if (!focused) setContextRoomNavRevealed(false)
  }, [])

  useEffect(() => {
    const workspace = workspaceMainRef.current
    if (!workspace) return
    let resetTimer: number | null = null

    const roomIds = contextRoomTabs.map((tab) => tab.id)
    const canNestedElementScroll = (target: EventTarget | null, direction: -1 | 1) => {
      if (!(target instanceof Element)) return false
      if (target.closest('input, textarea, select, [contenteditable="true"], canvas, [role="slider"]')) return true

      let element: Element | null = target
      while (element && element !== workspace) {
        const style = window.getComputedStyle(element)
        if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && element.scrollWidth > element.clientWidth + 1) {
          const maxScrollLeft = element.scrollWidth - element.clientWidth
          if ((direction > 0 && element.scrollLeft < maxScrollLeft) || (direction < 0 && element.scrollLeft > 0)) {
            return true
          }
        }
        element = element.parentElement
      }
      return false
    }

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) < 6 || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
      const direction = event.deltaX > 0 ? 1 : -1
      if (canNestedElementScroll(event.target, direction)) return

      event.preventDefault()
      const now = performance.now()
      const swipe = tabSwipeRef.current
      if (now - swipe.lastAt > 180) swipe.distance = 0
      swipe.lastAt = now
      if (now < swipe.lockedUntil) return
      swipe.distance += event.deltaX

      if (resetTimer !== null) window.clearTimeout(resetTimer)
      resetTimer = window.setTimeout(() => { swipe.distance = 0 }, 180)
      if (Math.abs(swipe.distance) < TAB_SWIPE_THRESHOLD) return

      const target = workspaceTabSwipeTarget(roomIds, activeWorkspaceRoomId, direction)
      swipe.distance = 0
      swipe.lockedUntil = now + 520
      if (target === undefined) return
      if (target === null) showContextRoomHome()
      else activateContextRoomTab(target)
    }

    workspace.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      if (resetTimer !== null) window.clearTimeout(resetTimer)
      workspace.removeEventListener('wheel', handleWheel)
    }
  }, [activateContextRoomTab, activeWorkspaceRoomId, contextRoomTabs, showContextRoomHome])

  const focusAgent = () => {
    setAgentOpen(true)
    setAgentFocusRequest((request) => request + 1)
  }

  /** 消息区点击 @ 的文件：跳到文件页并聚焦该文件。 */
  const openAgentMentionFile = (fileId: string) => {
    if (manualMemoryOnboardingRef.current) return
    if (agentNavigationTimerRef.current !== null) {
      window.clearTimeout(agentNavigationTimerRef.current)
      agentNavigationTimerRef.current = null
    }
    setAgentFileFocus({ fileId, requestId: ++agentFileFocusRequestIdRef.current })
    navigate('files')
  }

  // ---- 搜索面板动作 ----
  const openSearchRoom = (roomId: string, title: string) => {
    window.dispatchEvent(new CustomEvent('nxcore:room:open', { detail: { id: roomId, title } }))
  }

  const openSearchSession = (hit: SearchHitDto) => {
    setAgentOpen(true)
    const page = hit.pageId && isAgentPageId(hit.pageId) ? hit.pageId : 'home'
    if (hit.roomIds[0]) {
      const room = availableContextRooms.find((item) => item.id === hit.roomIds[0])
      if (room) openSearchRoom(room.id, room.title)
    }
    setAgentSessionRouteRequest({
      key: `search:${hit.id}:${Date.now()}`,
      pageId: page,
      roomId: hit.roomIds[0] ?? null,
      sessionId: hit.sessionId ?? hit.refId,
    })
  }

  const navigateFromAgent = (request: AgentNavigationRequest) => {
    setAgentNavigationRequest(request)
    setAgentSessionRouteRequest(null)
    setAgentOpen(true)
    if (agentNavigationTimerRef.current !== null) window.clearTimeout(agentNavigationTimerRef.current)
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180
    agentNavigationTimerRef.current = window.setTimeout(() => {
      agentNavigationTimerRef.current = null
      if (manualMemoryOnboardingRef.current) return
      const { target } = request
      if (target.pageId === 'rooms' && target.roomId) {
        const room = availableContextRooms.find((item) => item.id === target.roomId)
        if (room) openContextRoomTab(room)
        else if (target.objectType === 'room') {
          openContextRoomTab({ id: target.roomId, title: target.title })
        }
        else {
          setActivePage('rooms')
          setActiveContextRoomId(target.roomId)
        }
        setAgentDocumentFocus(target.objectType === 'document' && target.objectId
          ? {
              roomId: target.roomId,
              documentId: target.objectId,
              blockId: target.blockId ?? null,
              requestId: ++documentFocusRequestIdRef.current,
            }
          : null)
        return
      }
      setAgentDocumentFocus(null)
      navigate(target.pageId)
    }, delay)
  }

  const openAgentSessionLink = (link: AgentSessionLink, destination: 'source' | 'target') => {
    if (manualMemoryOnboardingRef.current) return
    const route = resolveAgentSessionLinkRoute(link, destination)
    if (!route) return
    if (agentNavigationTimerRef.current !== null) {
      window.clearTimeout(agentNavigationTimerRef.current)
      agentNavigationTimerRef.current = null
    }
    setAgentNavigationRequest(null)
    setAgentSessionRouteRequest(route)
    setAgentDocumentFocus(route.pageId === 'rooms' && route.roomId && route.documentId
      ? {
          roomId: route.roomId,
          documentId: route.documentId,
          blockId: route.blockId ?? null,
          requestId: ++documentFocusRequestIdRef.current,
        }
      : null)
    if (route.pageId === 'rooms' && route.roomId) {
      const room = availableContextRooms.find((item) => item.id === route.roomId)
      if (room) openContextRoomTab(room)
      else {
        setActivePage('rooms')
        setActiveContextRoomId(route.roomId)
      }
      return
    }
    navigate(route.pageId)
  }

  useEffect(() => window.nxcore?.notifications.onOpenTarget((target) => {
    void window.nxcore?.account.status({ quiet: true }).then((account) => {
      if (account.device?.id !== target.sourceDeviceId) {
        setRemoteNotificationTarget(target)
        return
      }
      setRemoteNotificationTarget(null)
      setAgentOpen(true)
      setAgentSessionRouteRequest({
        key: `notification:${target.notificationId}`,
        pageId: target.roomId ? 'rooms' : 'home',
        roomId: target.roomId,
        sessionId: target.sessionId,
        runId: target.runId,
      })
      if (target.roomId) {
        setActivePage('rooms')
        setActiveContextRoomId(target.roomId)
      } else {
        setActivePage('home')
        setActiveContextRoomId(null)
      }
    }).catch(() => setRemoteNotificationTarget(target))
  }), [])

  return (
    // 启动 gate（最外层）：未配置 AI runtime config 时先登录/手动配置，
    // 连通测试通过才进入后续 onboarding 与应用。
    <RuntimeConfigGate>
    <OnboardingFlowChrome stage={fullOnboardingStage} completedStages={completedOnboardingStages} onStageChange={switchOnboardingStage}>
    <MemoryOnboardingGate activeStage={fullOnboardingStage} suppressOnboarding={suppressAutomaticOnboarding} onMemoryGenerated={setGeneratedMemoryNotice} onFinished={() => {
      logOnboarding('memory-finished', {
        stage: fullOnboardingStageRef.current,
        destination: 'room',
      })
      setMemoryReady(true)
      markOnboardingStageCompleted('memory')
      if (fullOnboardingStageRef.current !== 'memory') return
      manualMemoryOnboardingRef.current = false
      fullOnboardingStageRef.current = 'agents'
      setFullOnboardingStage('agents')
      setFolderOnboardingOpen(false)
      setSuppressRoomOnboarding(false)
      setActivePage('settings')
    }} onExistingData={completeAutomaticOnboarding} onNavigateStage={switchOnboardingStage}>
      {({ openMemoryOnboarding }) => {
      openMemoryOnboardingRef.current = openMemoryOnboarding
      return (
      <RoomOnboardingGate
        activeStage={fullOnboardingStage}
        suppressOnboarding={suppressRoomOnboarding || suppressAutomaticOnboarding}
        onExistingData={completeAutomaticOnboarding}
        onNavigateStage={switchOnboardingStage}
        memoryReady={memoryReady}
        onFinished={() => {
          logOnboarding('room-finished', {
            stage: fullOnboardingStageRef.current,
            destination: 'ready',
          })
          // 'room' = manual full-onboarding restart from Settings; 'idle' =
          // natural first run, where the gates open themselves and the stage
          // machine is never advanced. Both paths must reach folder consent,
          // including the existing-room path so permissions can be confirmed.
          if (fullOnboardingStageRef.current !== 'room' && fullOnboardingStageRef.current !== 'idle') return
          markOnboardingStageCompleted('room')
          fullOnboardingStageRef.current = 'ready'
          setFullOnboardingStage('ready')
          setFolderOnboardingOpen(true)
        }}
      >
      {({ openRoomOnboarding }) => {
        openRoomOnboardingRef.current = openRoomOnboarding
        return (
      <>
      <FaWorkbenchProvider activePage={activePage} onNavigate={navigate}>
      <div
      className="app-shell"
      data-shell="fa"
      data-fa-bare={String(topbarHidden)}
      data-agent-open={String(agentVisible)}
      data-agent-resizing={String(agentResizing)}
      data-context-room-focused={String(isContextRoomFocused)}
      data-mac-desktop={String(isMacDesktop)}
      data-nav-collapsed={String(effectiveNavCollapsed)}
      data-fa-nav={faNavMode}
      style={{ '--agent-width': `${String(agentWidth)}px` } as CSSProperties}
    >
      {topbarHidden ? null : (
      <TopBar
        showAgentToggle={!isWorkbench}
        contextRoomTabs={contextRoomTabs}
        activeContextRoomId={activeWorkspaceRoomId}
        officeTabs={officeTabs}
        activeOfficeId={activeWorkspaceOfficeId}
        agentOpen={agentOpen}
        onActivateWorkbench={() => {
          if (activePage === 'rooms' && activeContextRoomId) showContextRoomHome()
          // 预览无「主页」可回：点工作区标签时退回文件页（预览入口），标签保留。
          if (activePage === 'office-document') setActivePage('files')
        }}
        onActivateContextRoom={activateContextRoomTab}
        onCloseContextRoom={closeContextRoomTab}
        onActivateOfficeTab={activateOfficeTab}
        onCloseOfficeTab={closeOfficeTab}
        onToggleAgent={() => setAgentOpen((open) => !open)}
        onOpenSearch={() => setSearchOpen(true)}
      />
      )}
      <FaSidebar
        activePage={activePage}
        onNavigate={navigate}
        navMode={faNavMode}
        onToggleNav={() => setNavCollapsed((value) => !value)}
        onOpenSearch={() => setSearchOpen(true)}
      />
      <main ref={workspaceMainRef} className="workspace-main">
        <PageCanvas
          page={activePage}
          activeContextRoomId={activeContextRoomId}
          agentDocumentFocus={agentDocumentFocus}
          memoryFocusId={memoryFocusId}
          agentFileFocus={agentFileFocus}
          contextRoomHomeRequest={contextRoomHomeRequest}
          onContextRoomDetailFocusChange={handleContextRoomDetailFocusChange}
          onContextRoomOpenTab={openContextRoomTab}
          onContextRoomRoomsChange={syncContextRoomTabs}
          onContextRoomShowHome={showContextRoomHome}
          onNavigate={navigate}
          onFocusAgent={focusAgent}
          onOpenDocument={openDocumentTarget}
          onOpenRoom={openContextRoomById}
          onOpenOfficePreview={openOfficeTab}
          noteDrafts={agentNoteDrafts}
          onRemoveNoteDraft={removeAgentNoteDraft}
        />
      </main>
      {agentVisible ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('surface:agentPanel.resizeWidth')}
          className="agent-panel-divider"
          onPointerDown={startAgentResize}
          onKeyDown={resizeAgentByKey}
          onFocus={() => setAgentResizing(true)}
          onBlur={() => setAgentResizing(false)}
        />
      ) : null}
      {agentVisible ? (
        <AgentPanel
          pageId={activePage}
          pageLabel={t(pageLabels[activePage])}
          roomId={activePage === 'rooms' ? activeContextRoomId : null}
          rooms={availableContextRooms}
          roomBackendReady={contextRoomBackendReady}
          navigationRequest={agentNavigationRequest}
          sessionRouteRequest={agentSessionRouteRequest}
          askRequest={agentAskRequest}
          noteDrafts={agentNoteDrafts}
          onRemoveNoteDraft={removeAgentNoteDraft}
          onUpdateNoteDraft={updateAgentNoteDraft}
          noteDraftsSendNonce={agentAskDraftsNonce}
          prefillRequest={agentPrefillRequest}
          onPrefillConsumed={() => setAgentPrefillRequest(null)}
          onAskConsumed={(key) => setAgentAskRequest((current) => current?.key === key ? null : current)}
          onNavigate={navigateFromAgent}
          onNavigatePage={navigate}
          onRestoreRoomTab={restoreContextRoomTab}
          onNavigationConsumed={(key) => setAgentNavigationRequest((current) => current?.key === key ? null : current)}
          onOpenSessionLink={openAgentSessionLink}
          onOpenDocument={openDocumentTarget}
          onSessionRouteConsumed={(key) => setAgentSessionRouteRequest((current) => current?.key === key ? null : current)}
          onOpenMentionFile={openAgentMentionFile}
          focusRequest={agentFocusRequest}
          roomCitations={agentRoomCitations}
          onRemoveRoomCitation={(citationId) => {
            clearRoomOverviewCitation(citationId)
            setAgentRoomCitations((current) => current.filter((citation) => citation.id !== citationId))
          }}
          onClearRoomCitations={() => {
            agentRoomCitations.forEach((citation) => clearRoomOverviewCitation(citation.id))
            setAgentRoomCitations([])
          }}
        />
      ) : null}
      <FaDialogs />
      <SearchPalette
        open={searchOpen && !faLocked}
        onClose={() => setSearchOpen(false)}
        onNavigate={navigate}
        onOpenDocument={openDocumentTarget}
        onOpenSession={openSearchSession}
        onOpenFile={openAgentMentionFile}
      />
      <HighRiskImportReview />
      <AppToast />
      <AppErrorToast />
      {remoteNotificationTarget ? (
        <RemoteAgentNotificationView target={remoteNotificationTarget} onClose={() => setRemoteNotificationTarget(null)} />
      ) : null}
      {generatedMemoryNotice ? (
        <section className="memory-generated-dialog" role="dialog" aria-modal="true" aria-labelledby="memory-generated-dialog-title">
          <div className="memory-generated-dialog-mark" aria-hidden="true"><BrainCircuit /></div>
          <button
            type="button"
            className="memory-generated-dialog-close"
            title={t('memory:onboarding.dismissNotification')}
            aria-label={t('memory:onboarding.dismissNotification')}
            onClick={() => setGeneratedMemoryNotice(null)}
          ><X aria-hidden="true" /></button>
          <span className="memory-generated-dialog-eyebrow">{t('memory:onboarding.memorySetup')}</span>
          <h2 id="memory-generated-dialog-title">{t('memory:onboarding.backgroundMemoryReadyTitle')}</h2>
          <p>{t('memory:onboarding.backgroundMemoryReadyBody')}</p>
          <blockquote>{generatedMemoryNotice.content}</blockquote>
          <button
            type="button"
            className="memory-generated-dialog-action"
            onClick={() => {
              setMemoryFocusId(generatedMemoryNotice.id)
              setGeneratedMemoryNotice(null)
              navigate('memory')
            }}
          >{t('memory:onboarding.viewMemory')}<ArrowRight aria-hidden="true" /></button>
        </section>
      ) : null}
      </div>
      </FaWorkbenchProvider>
      <FolderSettingsOnboarding
        open={folderOnboardingOpen}
        memoryReady={memoryReady}
        showReady={fullOnboardingStage === 'ready'}
        onNavigateStage={switchOnboardingStage}
        onClose={() => {
          setFolderOnboardingOpen(false)
          const currentStage = fullOnboardingStageRef.current
          const isFinalReady = fullOnboardingStage === 'ready' || currentStage === 'ready'
          logOnboarding('folder-close', {
            stage: fullOnboardingStage,
            stageRef: currentStage,
            isFinalReady,
            destination: isFinalReady ? 'home' : 'memory',
          })
          if (!isFinalReady && currentStage === 'folder') {
            markOnboardingStageCompleted('folder')
            fullOnboardingStageRef.current = 'microphone'
            setFullOnboardingStage('microphone')
            setSuppressRoomOnboarding(true)
          } else {
            markOnboardingStageCompleted('folder')
            writeFullOnboardingCompleted()
            fullOnboardingCompletedRef.current = true
            // 让在途的启动探测失效：其晚到的 'advance' 决策会把刚完成的用户拽回引导页。
            onboardingCheckRequestRef.current += 1
            fullOnboardingStageRef.current = 'idle'
            setFullOnboardingStage('idle')
            setSuppressAutomaticOnboarding(true)
            manualMemoryOnboardingRef.current = false
            setSuppressRoomOnboarding(false)
            setActivePage('home')
          }
        }}
      />
      {fullOnboardingStage === 'microphone' ? (
        <MicrophonePermissionOnboarding
          onNavigateStage={switchOnboardingStage}
          onFinished={() => {
            logOnboarding('microphone-finished', { stage: fullOnboardingStageRef.current })
            markOnboardingStageCompleted('microphone')
            if (fullOnboardingStageRef.current !== 'microphone') return
            fullOnboardingStageRef.current = 'screen'
            setFullOnboardingStage('screen')
            setSuppressRoomOnboarding(true)
          }}
        />
      ) : null}
      {fullOnboardingStage === 'screen' ? (
        <ScreenRecordingPermissionOnboarding
          onNavigateStage={switchOnboardingStage}
          onFinished={() => {
            logOnboarding('screen-finished', { stage: fullOnboardingStageRef.current })
            markOnboardingStageCompleted('screen')
            if (fullOnboardingStageRef.current !== 'screen') return
            fullOnboardingStageRef.current = 'memory'
            setFullOnboardingStage('memory')
            setSuppressRoomOnboarding(true)
            openMemoryOnboardingRef.current?.()
          }}
        />
      ) : null}
      {fullOnboardingStage === 'agents' ? (
        <AgentMigrationOnboarding
          onNavigateStage={switchOnboardingStage}
          onFinished={() => {
            logOnboarding('agents-finished', { stage: fullOnboardingStageRef.current })
            markOnboardingStageCompleted('agents')
            if (fullOnboardingStageRef.current !== 'agents') return
            fullOnboardingStageRef.current = 'room'
            setFullOnboardingStage('room')
            setSuppressRoomOnboarding(false)
          }}
        />
      ) : null}
      </>
      )
      }}
      </RoomOnboardingGate>
      )}}
    </MemoryOnboardingGate>
    </OnboardingFlowChrome>
    </RuntimeConfigGate>
  )
}
