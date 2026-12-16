import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useLocale, translate } from '@/i18n/LocaleContext'
import type { PageId } from './page'
import { useContextRoomState } from '@/fa-workbench/workspace/ContextRoomStateProvider'
import { createEmptyContextRoom } from '@/fa-workbench/workspace/contextRoomFactory'
import type {
  FaInboxItemView,
  FaMaterialItem,
  FaProjectWorkbenchView,
  FaSidebarView,
  FaTodayView,
} from '../../../shared/fa-workbench'
import type { FaDataApi } from '../../../shared/fa-data'
import type { FaMeetingApi, FaMeetingProjectEntry } from '../../../shared/fa-meeting'
import { desktopFaWorkbenchClient, type FaWorkbenchClient } from './api'
import { useFaOwnership } from './ownership/FaOwnershipContext'
import { FaMeetingProvider, faMeetingErrorText, useFaMeeting } from './meeting/api'
import { desktopFaDataClient, FaLibraryProvider, notifyFaLibraryChanged, useFaLibrary } from './content/FaLibrary'
import { touchFaRecent } from './search/recent'
import { faErrorText } from './format'
import { clearFaReturn, rememberEntry, rememberFromTab, type FaNavTarget } from './content/general/generalState'

export type FaView =
  | { kind: 'general' }
  | { kind: 'project'; roomId: string; followup?: string }
  | { kind: 'institution'; roomId: string }
  | { kind: 'person'; personId: string }
  | { kind: 'event'; eventId: string }

/** 左侧栏现在跟哪一块：一级页和项目里的跟进跟项目，档案页跟投资人，事件档案跟事件。 */
export type FaNavSection = { kind: 'project'; roomId: string } | { kind: 'investors' } | { kind: 'events' }

/**
 * 左侧栏现在跟哪一块。项目里的跟进页属于项目分区；首页的机构和投资人档案属于投资人分区，
 * 事件档案属于事件分区；从项目里打开一家机构的档案，左侧栏切到投资人，返回时跟着视图换回项目。
 */
export function faNavTargetOf(view: FaView): FaNavSection | null {
  if (view.kind === 'project') return { kind: 'project', roomId: view.roomId }
  if (view.kind === 'institution' || view.kind === 'person') return { kind: 'investors' }
  if (view.kind === 'event') return { kind: 'events' }
  return null
}

/** 视图里压着的那一层，和来处记录用同一个形状。 */
const navTargetOfView = (view: FaView): FaNavTarget | null => {
  if (view.kind === 'project') return { kind: 'project', roomId: view.roomId, ...(view.followup ? { followup: view.followup } : {}) }
  if (view.kind === 'institution') return { kind: 'institution', roomId: view.roomId }
  if (view.kind === 'person') return { kind: 'person', personId: view.personId }
  if (view.kind === 'event') return { kind: 'event', eventId: view.eventId }
  return null
}

/** 名单每 30 秒刷新一次：状态、角标和排序跟着数据走。 */
const SIDEBAR_REFRESH_MS = 30_000
/** “今天”也是 30 秒一次：会后的整理从“整理中”变成“待确认”、会前简报的要点写好，都靠它跟上。 */
const TODAY_REFRESH_MS = 30_000

interface FaWorkbenchContextValue {
  client: FaWorkbenchClient
  view: FaView
  /** 应用外壳的换页函数：从应用的别的页进来时，「返回」用它换回去。 */
  openGeneral: () => void
  openProject: (roomId: string) => void
  /** 在某个项目里打开一家机构的跟进页：压在这一页上面，返回回到项目的原页。 */
  openFollowup: (roomId: string, tracklogId: string) => void
  openInstitution: (roomId: string) => void
  openPerson: (personId: string) => void
  /** 打开一家公司的投资事件档案（二级页）：返回回到事件那一页。 */
  openEvent: (eventId: string) => void
  /** 是不是还能往上退一级。二级页的「返回」和 Esc 用它决定有没有入口。 */
  canGoBack: boolean
  /** 现在压着几层：一级页是 1。切换动画按它判断是进一层还是退一层。 */
  depth: number
  /** 最底下那一级（这一摞从哪一页开始的）：它决定右边那一栏底下垫着谁。 */
  root: FaView
  /** 右边对话区跟着谁：这一摞里最下面的那个项目；没有项目就是首页的对话。 */
  chatRoomId: string | null
  /** 二级页的「返回」和 Esc：回到上一级；已经在一级页就没处可退。 */
  goBack: () => void
  sidebar: FaSidebarView | null
  sidebarError: string | null
  refreshSidebar: () => void
  /** 点一下就建好一个项目并打开；返回新项目的编号，失败返回 null。 */
  createProject: (title?: string) => Promise<string | null>
  /** 给刚建好的项目起名。名字为空或没变就保留原来的名字。 */
  renameProject: (roomId: string, title: string) => Promise<void>
  /** 正在起名的项目编号：名单里这一行显示成输入框。 */
  /** 新建或改名失败的原因。 */
  actionError: string | null
  /** 确认或驳回一条待确认项。写回由网关做（旧表和新表一起写），这里让名单和内容区的数据跟着重取。 */
  confirmInbox: (item: FaInboxItemView, reject?: boolean) => Promise<boolean>
  /**
   * 登记过的条目种类（会议的会后整理）带着人做的取舍自己写入：写入由 work 做，抛错就是没做成。
   * 做成了让名单和内容区的数据重取。没做成返回那一句原因，给调用的地方显示。
   */
  settleInbox: (work: () => Promise<unknown>) => Promise<{ ok: boolean; error: string | null }>
  /** “今天”是第几版：处理了一条待确认项、或者到了下一次定时就加一。挂着它的地方跟着重取。 */
  todayVersion: number
}

const FaWorkbenchContext = createContext<FaWorkbenchContextValue | null>(null)

/** 默认名"新项目"；已经有同名的，就在后面加序号。 */
export function nextProjectTitle(taken: Iterable<string>, base: string): string {
  const used = new Set([...taken].map((title) => title.trim().toLowerCase()))
  if (!used.has(base.toLowerCase())) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${String(n)}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

interface Resource<T> {
  key: string | null
  data: T | null
  error: string | null
}

/** 按键加载一份数据；键变化时重新取，旧数据在新数据到达前不显示。version 变化也重取，这时旧数据先留着。 */
export function useFaResource<T>(key: string | null, load: (() => Promise<T>) | null, version?: string) {
  const [resource, setResource] = useState<Resource<T> | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (!key || !load) return
    let cancelled = false
    void load().then(
      (data) => { if (!cancelled) setResource({ key, data, error: null }) },
      (error: unknown) => { if (!cancelled) setResource({ key, data: null, error: faErrorText(error) }) },
    )
    return () => { cancelled = true }
  }, [key, load, nonce, version])

  const refresh = useCallback(() => { setNonce((value) => value + 1) }, [])
  const current = resource?.key === key ? resource : null
  return { data: current?.data ?? null, error: current?.error ?? null, loading: key !== null && current === null, refresh }
}

/**
 * 工作台的最外层：旧读接口的客户端，加上内容区的数据底座（新表）。名单、内容区、对话区共用这一份数据。
 * 三样都可以由测试和验证页注入；不给就从桌面通道取，主进程和预加载层还是旧版本时如实报不可用。
 */
const todayListeners = new Set<() => void>()

/** 待办在别处完成、删除或变更时，让首页“今天”视图立刻重取，不等下一次轮询。 */
export function notifyFaTodayChanged(): void {
  for (const listener of todayListeners) listener()
}

export function FaWorkbenchProvider({
  client: injectedClient,
  data: injectedData,
  meeting: injectedMeeting,
  activePage,
  children,
}: {
  client?: FaWorkbenchClient
  data?: FaDataApi
  /** 会议前后自动化的取数入口；不给就从桌面通道取。 */
  meeting?: FaMeetingApi
  children: ReactNode
  /** 文档阅读页盖在工作台上面时是哪一页；工作台自己在前面时不给。 */
  activePage?: PageId
}) {
  const [client] = useState<FaWorkbenchClient>(() => injectedClient ?? desktopFaWorkbenchClient())
  const [data] = useState<FaDataApi>(() => injectedData ?? desktopFaDataClient())
  return (
    <FaLibraryProvider data={data}>
      <FaMeetingProvider meeting={injectedMeeting}>
        <FaWorkbenchStateProvider client={client} activePage={activePage}>{children}</FaWorkbenchStateProvider>
      </FaMeetingProvider>
    </FaLibraryProvider>
  )
}

function FaWorkbenchStateProvider({ client, activePage, children }: { client: FaWorkbenchClient; activePage?: PageId; children: ReactNode }) {
  // 数据被锁住时不取名单：接口会全都拒绝，而且锁屏页不需要任何数据。
  const { ownership } = useFaOwnership()
  const locked = ownership !== null && !ownership.canUse
  // 视图是一摞：一级页在底下，二级、三级页往上压。返回就弹一层，换项目、回首页就整摞换掉。
  const [stack, setStack] = useState<FaView[]>([{ kind: 'general' }])
  const view: FaView = stack[stack.length - 1] ?? { kind: 'general' }
  const canGoBack = stack.length > 1

  // 打开的应用别的页（文件、资料、记忆……）：工作台让在它下面。
  // 设置和数据源是弹窗，工作台还在；别的地方的独立页（包含从弹出的设置里再点进去的页）都算打开走了。
  const awayPage = activePage !== undefined && activePage !== 'home' ? activePage : null
  // 首页内容区是不是挂着：首页这一摞在最前面，没有被二级页或项目的层盖住，也没有被应用的别的页盖住。
  // 用 layout 效果记：打开二级页时同一帧里先记下，打开函数才读得到。
  const homeLaidOutNow = stack.length === 1 && awayPage === null
  const laidOutRef = useRef(homeLaidOutNow)
  const awayRef = useRef(awayPage)
  useLayoutEffect(() => { laidOutRef.current = homeLaidOutNow }, [homeLaidOutNow])
  awayRef.current = awayPage
  const stackRef = useRef(stack)
  stackRef.current = stack
  /** 打开二级页时的来处：首页挂着就是首页那一页；不挂着（从项目页或应用的别的页进来）就是下面那一层。 */
  const entryPlace = () => ({
    homeLaidOut: laidOutRef.current,
    root: navTargetOfView(stackRef.current[0] ?? { kind: 'general' }),
    away: awayRef.current,
  })
  // 退回上一级：来处换成下面那一层（首页那一页、项目，或者没有别的层时保持原样）。
  const goBack = useCallback(() => {
    if (stack.length <= 1) return
    const below = navTargetOfView(stack[stack.length - 2]!)
    setStack((current) => current.slice(0, -1))
    if (!below) {
      // 回到最底下那一层：来处用完了，不再挂着「返回」。
      clearFaReturn()
    } else if (below.kind === 'project') {
      // 回到项目页：它上面的来处就是首页那一页（标签一直停在那一页）。
      rememberEntry(null, { homeLaidOut: true, root: below })
    }
    // 回到机构、投资人、事件这一层：来处不变。
  }, [stack])
  const [sidebar, setSidebar] = useState<{ data: FaSidebarView | null; error: string | null }>({
    data: null,
    error: null,
  })
  const [nonce, setNonce] = useState(0)
  const refreshSidebar = useCallback(() => { setNonce((value) => value + 1) }, [])
  const [namingProjectId, setNamingProjectId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  // “今天”是第几版：处理了一条待确认项、待办变动，或者到了下一次定时，就加一，挂着它的地方重取。
  const [todayVersion, setTodayVersion] = useState(0)
  useEffect(() => {
    const bump = () => { setTodayVersion((value) => value + 1) }
    todayListeners.add(bump)
    return () => { todayListeners.delete(bump) }
  }, [])
  const { locale } = useLocale()
  const { state: roomState, setState: setRoomState } = useContextRoomState()

  // 和名单一样用递归的 setTimeout：上一次到点以后才排下一次，卸载时清掉就行。
  useEffect(() => {
    let cancelled = false
    let timer = 0
    const schedule = (): void => {
      timer = window.setTimeout(() => {
        if (cancelled) return
        setTodayVersion((value) => value + 1)
        schedule()
      }, TODAY_REFRESH_MS)
    }
    schedule()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])

  // 锁住时正在看的项目收起来：回到工作台首页的锁屏，换回账号以后从名单重新开始。
  useEffect(() => {
    if (!locked) return
    setSidebar({ data: null, error: null })
    setStack((current) => (current[current.length - 1]?.kind === 'general' ? current : [{ kind: 'general' }]))
  }, [locked])

  useEffect(() => {
    if (locked) return
    let cancelled = false
    let timer = 0
    const run = () => {
      void client.sidebar().then(
        (data) => { if (!cancelled) setSidebar({ data, error: null }) },
        (error: unknown) => { if (!cancelled) setSidebar({ data: null, error: faErrorText(error) }) },
      ).finally(() => {
        if (!cancelled) timer = window.setTimeout(run, SIDEBAR_REFRESH_MS)
      })
    }
    run()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [client, nonce, locked])

  const openGeneral = useCallback(() => { clearFaReturn(); setStack([{ kind: 'general' }]) }, [])
  // 打开过项目、进过机构页记一笔：搜索面板没有输入时，最上面列“最近打开”。
  // 从列表点进项目：来处记成首页现在停的那一页，回来还是那一页。
  const openProject = useCallback((roomId: string) => {
    touchFaRecent(`project:${roomId}`)
    if (laidOutRef.current) rememberFromTab()
    setStack([{ kind: 'general' }, { kind: 'project', roomId }])
  }, [])
  /**
   * 打开一家机构的档案。已经在这家机构上就原地不动；已经在别的机构上就换掉这一层；
   * 其余情况压一层——返回就回到来的那一页（项目里的跟进、首页的某标签、活动页）。
   * 来处由二级页自己记（见 FaWorkbenchPage 的 FaEntryRecord）。
   */
  const openFollowup = useCallback((roomId: string, tracklogId: string) => {
    const target: FaNavTarget = { kind: 'project', roomId, followup: tracklogId }
    rememberEntry(target, entryPlace(), 'layer')
    setStack((current) => {
      const top = current[current.length - 1]
      if (top?.kind === 'project' && top.roomId === roomId && top.followup === tracklogId) return current
      // 跟进页压在项目页上面：底下先有那个项目的普通一层（从首页的投资人条目进来时补上），
      // 返回时回到项目页，再返回才回首页。
      const hasProject = current.some((entry) => entry.kind === 'project' && entry.roomId === roomId)
      const base = hasProject ? current : [...current, { kind: 'project', roomId } as FaView]
      return [...base, { kind: 'project', roomId, followup: tracklogId }]
    })
  }, [])
  const openInstitution = useCallback((roomId: string) => {
    touchFaRecent(`institution:${roomId}`)
    rememberEntry({ kind: 'institution', roomId }, entryPlace(), 'investors')
    setStack((current) => {
      const top = current[current.length - 1]
      if (top?.kind === 'institution' && top.roomId === roomId) return current
      if (top?.kind === 'institution') return [...current.slice(0, -1), { kind: 'institution', roomId }]
      return [...current, { kind: 'institution', roomId }]
    })
  }, [])
  const openPerson = useCallback((personId: string) => {
    rememberEntry({ kind: 'person', personId }, entryPlace(), 'investors')
    setStack((current) => {
      const top = current[current.length - 1]
      if (top?.kind === 'person' && top.personId === personId) return current
      return [...current, { kind: 'person', personId }]
    })
  }, [])
  /** 打开一家公司的投资事件档案。已经在这家上就原地不动，其余情况压一层。来处同样由二级页记。 */
  const openEvent = useCallback((eventId: string) => {
    rememberEntry({ kind: 'event', eventId }, entryPlace())
    setStack((current) => {
      const top = current[current.length - 1]
      if (top?.kind === 'event' && top.eventId === eventId) return current
      return [...current, { kind: 'event', eventId }]
    })
  }, [])

  // 新建项目照挂载本地目录的做法：界面生成编号、类别定为"项目"，房间状态提供方把它同步到
  // 后端；再到知识库登记一行，工作台的项目名单读的是知识库这一行。
  // 不走通用的"新建 Room"接口：那个接口默认建成"主题"，还会派子 Agent 来整理。
  const createProject = useCallback(async (requestedTitle?: string): Promise<string | null> => {
    setActionError(null)
    const id = `room-${crypto.randomUUID()}`
    const base = translate(locale, 'faWorkbench:project.newTitle')
    const taken = [
      ...(sidebar.data?.projects.map((project) => project.title) ?? []),
      ...roomState.rooms.filter((room) => room.kind === '项目').map((room) => room.title),
    ]
    // 弹窗里填的名字优先；没填就用默认名（避开名单里已有的名字）。
    const title = (requestedTitle ?? '').trim().slice(0, 120) || nextProjectTitle(taken, base)
    setRoomState((current) => ({
      ...current,
      rooms: [createEmptyContextRoom({ id, title, kind: '项目', background: '', goal: '', briefStatus: '进行中' }), ...current.rooms],
    }))
    try {
      await client.registerProject({ id, title })
    } catch (error: unknown) {
      // 没登记上就把刚加的房间撤掉，不留一个名单里看不见的项目。
      setRoomState((current) => ({ ...current, rooms: current.rooms.filter((room) => room.id !== id) }))
      setActionError(translate(locale, 'faWorkbench:project.createFailed', { message: faErrorText(error) }))
      return null
    }
    // 新表那一行是登记时在网关补上的：让数据底座重取，内容区马上能看到这个项目。
    notifyFaLibraryChanged()
    refreshSidebar()
    setNamingProjectId(id)
    // 新项目自己就是这一摞的底：以前记的来处不算数。
    clearFaReturn()
    setStack([{ kind: 'general' }, { kind: 'project', roomId: id }])
    return id
  }, [client, locale, refreshSidebar, roomState.rooms, setRoomState, sidebar.data?.projects])

  const renameProject = useCallback(async (roomId: string, title: string) => {
    const next = title.trim().slice(0, 120)
    if (!next) return
    const current = roomState.rooms.find((room) => room.id === roomId)
    // 刚建好的项目可能还没进这次渲染读到的房间状态，照样按新名字登记。
    if (current && current.title === next) return
    setRoomState((currentRooms) => ({
      ...currentRooms,
      rooms: currentRooms.rooms.map((room) => (room.id === roomId ? { ...room, title: next } : room)),
    }))
    try {
      await client.registerProject({ id: roomId, title: next })
    } catch (error: unknown) {
      setActionError(translate(locale, 'faWorkbench:project.renameFailed', { message: faErrorText(error) }))
    }
    notifyFaLibraryChanged()
    refreshSidebar()
  }, [client, locale, refreshSidebar, roomState.rooms, setRoomState])


  const cancelNaming = useCallback(() => { setNamingProjectId(null) }, [])

  // 确认和驳回：写回由网关做，这里让数据重取一次，待确认的数字和内容区跟着变。
  const { data, reload } = useFaLibrary()
  const meeting = useFaMeeting()
  const afterInboxChange = useCallback(() => {
    reload()
    // 确认一场会写进了待办：概览和进展页的会议卡跟着重取。
    bumpMeetingEntries()
    refreshSidebar()
    setTodayVersion((value) => value + 1)
  }, [reload, refreshSidebar])
  const confirmInbox = useCallback(async (item: FaInboxItemView, reject = false): Promise<boolean> => {
    try {
      // 会议的条目走会议自己的接口。不带取舍，草稿里的都要；要取舍的从它展开的内容里确认。
      if (item.kind === 'minutes') {
        if (reject) await meeting.rejectInbox(item.id)
        else await meeting.confirmInbox(item.id)
      } else {
        await data.confirmInbox(item.id, reject)
      }
      afterInboxChange()
      return true
    } catch (error: unknown) {
      setActionError(item.kind === 'minutes' ? faMeetingErrorText(error) : faErrorText(error))
      return false
    }
  }, [data, meeting, afterInboxChange])
  const settleInbox = useCallback(async (work: () => Promise<unknown>): Promise<{ ok: boolean; error: string | null }> => {
    try {
      await work()
      afterInboxChange()
      return { ok: true, error: null }
    } catch (error: unknown) {
      // 原因交回给调用的地方，在出事的那一块显示；这里不重复一遍。
      return { ok: false, error: faMeetingErrorText(error) }
    }
  }, [afterInboxChange])

  // 右边那一栏跟着这一摞里最下面的那个项目；没有项目就是首页。
  const chatProject = [...stack].reverse().find((entry): entry is { kind: 'project'; roomId: string; followup?: string } => entry.kind === 'project')
  const value = useMemo<FaWorkbenchContextValue>(() => ({
    client,
    view,
    openGeneral,
    openProject,
    openInstitution,
    openFollowup,
    openPerson,
    openEvent,
    canGoBack,
    depth: stack.length,
    root: stack[0] ?? { kind: 'general' },
    chatRoomId: chatProject?.roomId ?? null,
    goBack,
    sidebar: sidebar.data,
    sidebarError: sidebar.error,
    refreshSidebar,
    createProject,
    renameProject,
    actionError,
    confirmInbox,
    settleInbox,
    todayVersion,
  }), [
    actionError, cancelNaming, canGoBack, client, confirmInbox, createProject, goBack, namingProjectId, openEvent, openGeneral,
    openFollowup, openInstitution, openPerson, openProject, refreshSidebar, renameProject, settleInbox, sidebar, todayVersion, view,
  ])

  return <FaWorkbenchContext.Provider value={value}>{children}</FaWorkbenchContext.Provider>
}

export function useFaWorkbench(): FaWorkbenchContextValue {
  const value = useContext(FaWorkbenchContext)
  if (!value) throw new Error('useFaWorkbench must be used inside FaWorkbenchProvider')
  return value
}

/** 登记过的条目种类自己写入时的忙碌和出错。没做成的原因留在“等你确认”那一块，离出事的地方最近。 */
export function useFaInboxSettle(): {
  busy: string | null
  error: string | null
  settle: (item: FaInboxItemView, work: () => Promise<unknown>) => Promise<boolean>
} {
  const { settleInbox } = useFaWorkbench()
  const { t } = useLocale()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const settle = useCallback(async (item: FaInboxItemView, work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(item.id)
    setError(null)
    const outcome = await settleInbox(work)
    if (outcome.error) setError(t('faWorkbench:content.writeFailed', { message: outcome.error }))
    setBusy(null)
    return outcome.ok
  }, [settleInbox, t])
  return { busy, error, settle }
}

/** 会议条目在别处变了（刚确认了一场会、写进了待办）：让挂着会议条目的地方重取一次。 */
const meetingEntryListeners = new Set<() => void>()

export function bumpMeetingEntries(): void {
  for (const listener of meetingEntryListeners) listener()
}

/** 项目里的会议条目（会议记录和会前简报）。确认以后待办数会变，所以确认以后跟着重取。 */
export function useFaMeetingEntries(dealId: string): { data: { items: FaMeetingProjectEntry[] } | null } {
  const meeting = useFaMeeting()
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const listener = (): void => { setVersion((value) => value + 1) }
    meetingEntryListeners.add(listener)
    return () => { meetingEntryListeners.delete(listener) }
  }, [])
  const load = useCallback(() => meeting.projectMeetings(dealId), [meeting, dealId])
  return useFaResource<{ items: FaMeetingProjectEntry[] }>(`fa-meeting-entries:${dealId}`, load, String(version))
}

export function useFaToday() {
  const { client, todayVersion } = useFaWorkbench()
  const load = useCallback(() => client.today(), [client])
  return useFaResource<FaTodayView>('today', load, String(todayVersion))
}

export function useFaProject(roomId: string) {
  const { client, sidebar } = useFaWorkbench()
  // 名单里的名字变了（比如刚起完名）就重新取，主区跟着换成新名字。
  const listedTitle = sidebar?.projects.find((project) => project.projectRoomId === roomId)?.title
  const loadProject = useCallback(() => client.project(roomId), [client, roomId])
  const project = useFaResource<FaProjectWorkbenchView>(`project:${roomId}`, loadProject, listedTitle)
  return {
    data: project.data,
    error: project.error,
  }
}

export function useFaMaterials(roomId: string) {
  const { client } = useFaWorkbench()
  const load = useCallback(() => client.materials(roomId), [client, roomId])
  return useFaResource<{ items: FaMaterialItem[] }>(`materials:${roomId}`, load)
}
