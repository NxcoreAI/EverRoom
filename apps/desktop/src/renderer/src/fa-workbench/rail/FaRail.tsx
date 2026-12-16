/**
 * 内容区顶上的那条：左边是头像、名称、状态，右边是五块的切换。
 * 项目的状态能点：等你确认的跳到“等你确认”，有超期的跳到待办，欠材料的跳到投资人。
 * 线索阶段还没有对外推，没有“投资人”这一块。
 */
import type { ReactNode } from 'react'
import type {
  FaInboxItemView,
  FaPresence,
  FaProjectWorkbenchView,
  FaSidebarProject,
  FaSidebarView,
  FaTodayView,
} from '../../../../shared/fa-workbench'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { FaContentArea } from '../content/FaContentArea'
import { useFaLibrary } from '../content/FaLibrary'
import { useFaInboxSettle, useFaWorkbench } from '../FaWorkbenchContext'
import { FaGeneralTabIcon, FaGeneralTabPage } from '../content/general/FaGeneralTabs'
import { FaReturnLink } from '../content/general/FaReturnLink'
import { FA_GENERAL_TABS, useFaGeneralTab } from '../content/general/generalState'
import { FA_CONTENT_BLOCKS, type FaContentBlock, type FaContentJump } from '../content/FaProjectContent'

// 跳转的目标段落在哪一页：等你确认、工作项、待办在进展；欠材料在投资人。
const JUMP_BLOCK: Record<FaContentJump['target'], FaContentBlock> = { confirm: 'progress', gantt: 'progress', todo: 'progress', owed: 'investors' }
const JUMP_IDS: Record<FaContentJump['target'], string> = { confirm: 'fa-sec-confirm', gantt: 'fa-sec-route', todo: 'fa-sec-todo', owed: 'fa-sec-investors' }
import { useFaProjectList, type FaListedProject } from '../content/FaProjectList'
import { useLocale } from '@/i18n/LocaleContext'
import { FaFace, FaGeneralFace } from '../avatar'
import {
  FA_PRESENCE_LABEL,
} from '../config'
import { whoOf } from '../roster'
import { FaStatus } from '../primitives'
import { FaOfficePreview } from '../preview/FaOfficePreview'
import { useFaOfficePreview } from '../preview/useFaOfficePreview'
import { useFaChatOpen } from '../chat/chatPanel'

/** 内容往下滚过一段以后头顶收窄：头像变小、说明收起（原型里的 .compact）。滚的是外面那一栏（fa-cx-cbody）。 */
function useCompactHead(railRef: RefObject<HTMLElement | null>, contentKey: string): boolean {
  const [compact, setCompact] = useState(false)
  // 这一栏的内容有骨架屏和正文两种：数据到了骨架换掉，滚动盒是整个换一个新的。每次重挂的时候重新找它、重新挂监听。
  const [body, setBody] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const rail = railRef.current
    if (!rail) return undefined
    const find = (): void => { setBody(rail.querySelector<HTMLElement>('.fa-cx-cbody')) }
    find()
    const observer = new MutationObserver(find)
    observer.observe(rail, { childList: true, subtree: true })
    return () => { observer.disconnect() }
  }, [railRef, contentKey])
  useEffect(() => {
    if (!body) return undefined
    const onScroll = (): void => { setCompact(body.scrollTop > 48) }
    // 换了页面，新内容从顶上开始，收窄也跟着复位。
    setCompact(body.scrollTop > 48)
    body.addEventListener('scroll', onScroll, { passive: true })
    return () => { body.removeEventListener('scroll', onScroll) }
  }, [body, contentKey])
  return compact
}

const PRESENCE_TONE: Record<FaPresence['mood'], string> = {
  need: 'pending',
  alert: 'alert',
  live: 'live',
  calm: 'none',
}

/** 状态胶囊：名目和数字跟着具体的近况走（等你确认几项、哪一项超期、欠几份材料）。 */
function presenceText(presence: FaPresence, listed: FaListedProject | null, t: (key: string, params?: Record<string, string | number>) => string): string {
  const why = listed?.near.why
  switch (why?.reason) {
    case 'need': return t('faWorkbench:presence.need', { n: why.count })
    case 'itemLate': return t('faWorkbench:presence.itemLate', { item: why.item, n: why.late })
    case 'taskLate': return t('faWorkbench:presence.taskLate', { n: why.count })
    case 'owed': return t('faWorkbench:presence.owed', { n: why.count })
    case 'soon': return t('faWorkbench:presence.soon', { n: why.count })
    default: return t(FA_PRESENCE_LABEL[presence.mood], { n: presence.pendingInbox })
  }
}

function PresenceStatus({ presence, listed = null }: { presence: FaPresence; listed?: FaListedProject | null }) {
  const { t } = useLocale()
  return (
    <FaStatus tone={PRESENCE_TONE[presence.mood]}>
      {presenceText(presence, listed, t)}
    </FaStatus>
  )
}

export function RailShell({ children, innerRef }: { children: ReactNode; innerRef?: RefObject<HTMLElement> }) {
  const { t } = useLocale()
  const own = useRef<HTMLElement>(null)
  // 舞台要按 key 接管每一层的滚动位置时，把这一层的引用交给它。
  const railRef = innerRef ?? own
  // 内容区上下撑满、超出就滚动：跳转要把这一栏滚到要处理的那一段，焦点也要跟到那里。
  useEffect(() => {
    const jump = (event: Event): void => {
      const { target, block } = (event as CustomEvent<{ target: string; block: string }>).detail
      window.setTimeout(() => {
        const rail = railRef.current
        if (!rail) return
        const node = rail.querySelector<HTMLElement>(target)
        if (!node) {
          // 那一段就在屏幕里：滚到能看见，再把焦点给它。
          const loose = document.querySelector<HTMLElement>(target)
          if (!loose) return
          loose.scrollIntoView({ block: 'center', behavior: 'smooth' })
          loose.focus({ preventScroll: true })
          return
        }
        // 真正滚动的是包着内容的那一层（fa-cx-cbody），从要跳的那一段往上找第一个能滚的。
        let box: HTMLElement | null = node.parentElement
        while (box && box !== rail && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
        if (box) {
          const top = node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 12
          box.scrollTo({ top, behavior: 'smooth' })
        }
        node.focus({ preventScroll: true })
      }, 40)
      void block
    }
    window.addEventListener('FA_JUMP', jump)
    return () => { window.removeEventListener('FA_JUMP', jump) }
  }, [])
  return (
    <section ref={railRef} className="fa-rail" aria-label={t('faWorkbench:rail.name')}>
      <div className="fa-rail-wrap">{children}</div>
    </section>
  )
}

/**
 * 内容区顶部的身份行：左边是头像和名称，名称后面是状态胶囊和“待办超期”的入口，下面一行是项目的说明。
 * 头和标签栏放在一块吸顶的底板上（.fa-pt-head）；内容往下滚以后收窄：头像变小、说明收起。
 * 标签栏是原型的底线式：几页横排，当前那一页下面一条黑线，不再画成一排胶囊。
 */
function RailHeader({
  avatar,
  name,
  status,
  note,
  alert,
  tabs,
}: {
  avatar: ReactNode
  name: string
  status: ReactNode
  note: ReactNode
  /** 名称后面那个红色的入口（待办超期几项），点了跳过去。 */
  alert?: ReactNode
  tabs?: ReactNode
}) {
  return (
    <header className="fa-who">
      {avatar}
      <div className="fa-who-text">
        <div className="fa-who-name">
          {name}
          {status}
          {alert}
        </div>
        <div className="fa-who-sub">{note}</div>
      </div>
      {tabs ? <div className="fa-tabrow">{tabs}</div> : null}
    </header>
  )
}

/** 首页的内容区：顶上写着现在看的是哪一页；概览是全部项目按环节排开，其余几页跟着侧栏的标签换。 */
export function FaGeneralRail({
  sidebar,
  onOpenProject,
  onOpenInstitution,
  onOpenDocument,
  today,
  confirmInbox,
  innerRef,
}: {
  sidebar: FaSidebarView
  onOpenProject: (roomId: string) => void
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  today: FaTodayView | null
  confirmInbox: (item: FaInboxItemView, reject?: boolean) => Promise<boolean>
  innerRef?: RefObject<HTMLElement>
}) {
  const { t } = useLocale()
  const { rows: libraryRows } = useFaLibrary()
  const tab = useFaGeneralTab()
  const listed = useFaProjectList()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const settling = useFaInboxSettle()
  const overdue = sidebar.projects.reduce((sum, project) => sum + project.presence.overdueTasks, 0)
  // 首页的状态和这一页的“今天到期”清单同一个口径：等你确认的条数，加上今天到期且未完成、未过期的待办。
  // 名单接口的待办读的是旧任务表，和新表的待办对不上，所以待办数从“今天”的数据里取，并用实时数据底座过滤已完成项。
  const liveTodos = libraryRows ? new Map(libraryRows.deal_todos.map((todo) => [todo.id, todo])) : null
  const dueCount = today
    ? (today.dueTasks
        ? today.dueTasks.filter((task) => {
            if (task.state === 'overdue') return false
            if (liveTodos) {
              const live = liveTodos.get(task.id)
              if (!live || live.completed) return false
            }
            return true
          }).length
        : (today.dueCount ?? 0))
    : 0
  const todoCount = sidebar.pendingCount + dueCount
  const todoStatus: 'need' | 'calm' = todoCount > 0 ? 'need' : 'calm'
  const run = async (item: FaInboxItemView, reject: boolean): Promise<boolean> => {
    setBusy(item.id)
    setError(null)
    const ok = await confirmInbox(item, reject)
    if (!ok) setError(t('faWorkbench:content.writeFailed', { message: '' }))
    setBusy(null)
    return ok
  }
  const label = FA_GENERAL_TABS.find((option) => option.id === tab)?.label ?? 'faWorkbench:g.tab.overview'
  return (
    <RailShell innerRef={innerRef}>
      <FaReturnLink />
      <RailHeader
        avatar={tab === 'overview' ? <FaGeneralFace size="lg" /> : <span className="fa-g-tab-face"><FaGeneralTabIcon tab={tab} /></span>}
        name={t(label)}
        status={tab === 'overview' ? (
          <FaStatus tone={todoStatus === 'need' ? 'pending' : 'none'}>
            {t(FA_PRESENCE_LABEL[todoStatus], { n: todoCount })}
          </FaStatus>
        ) : null}
        note={tab === 'overview'
          ? overdue > 0
            ? t('faWorkbench:rail.projectOverdue', { projects: sidebar.projects.length, overdue })
            : t('faWorkbench:general.projectCount', { n: sidebar.projects.length })
          : null}
        tabs={null}
      />
      {tab === 'overview' ? (
        <FaContentArea
          view={{ kind: 'general' }}
          today={today}
          block="progress"
          onBlockChange={() => { /* 首页没有分块 */ }}
          onOpenInstitution={() => { /* 概览里不跳机构 */ }}
          onOpenDocument={onOpenDocument}
          onOpenProject={onOpenProject}
          onConfirm={(item) => run(item, false)}
          onReject={(item) => run(item, true)}
          onSettle={settling.settle}
          confirmBusy={busy ?? settling.busy}
          confirmError={error ?? settling.error}
        />
      ) : (
        <FaGeneralTabPage tab={tab} listed={listed} onOpenProject={onOpenProject} onOpenInstitution={onOpenInstitution} />
      )}
    </RailShell>
  )
}

/** 身份行里的状态点了以后跳到哪：等你确认、待办（待办不在这一块时切到进展）、投资人（欠材料）。 */
interface JumpTarget {
  block: FaContentBlock
  to: FaContentJump['target']
}

export function jumpOf(project: FaListedProject): JumpTarget | null {
  if (project.kind !== 'active') return null
  const why = project.near.why
  if (why.reason === 'need') return { block: JUMP_BLOCK.confirm, to: 'confirm' }
  // 超期的是工作项，那一段在进展的项目甘特图里；待办超期和快到期才去待办。
  if (why.reason === 'itemLate') return { block: JUMP_BLOCK.gantt, to: 'gantt' }
  if (why.reason === 'taskLate') return { block: JUMP_BLOCK.todo, to: 'todo' }
  if (why.reason === 'soon') return { block: JUMP_BLOCK.todo, to: 'todo' }
  // 欠材料：去投资人页，看还欠哪家机构什么。
  if (why.reason === 'owed') return { block: JUMP_BLOCK.owed, to: 'owed' }
  return null
}

/** 项目的内容区：顶部是项目，下面切换五块中的一块。线索没有“投资人”那块。 */
export function FaProjectRail({
  project,
  view,
  block,
  onBlockChange,
  onOpenFollowup,
  onOpenDocument,
  onOpenInstitution,
  onOpenProject,
  today,
  confirmInbox,
  innerRef,
}: {
  /** 名单里的这个项目：项目详情还没到之前，头部先用它的数据。 */
  project: FaSidebarProject
  view: FaProjectWorkbenchView | null
  block: FaContentBlock
  onBlockChange: (block: FaContentBlock) => void
  onOpenFollowup: (tracklogId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onOpenInstitution: (roomId: string) => void
  onOpenProject: (roomId: string) => void
  today: FaTodayView | null
  confirmInbox: (item: FaInboxItemView, reject?: boolean) => Promise<boolean>
  innerRef?: RefObject<HTMLElement>
}) {
  const { t } = useLocale()
  const listed = useFaProjectList()
  // 十五个环节的名称随名单接口来；甘特图按它们分阶段，不能只拿项目当前那一个环节。
  const { sidebar: sidebarView } = useFaWorkbench()
  const current = listed.find((entry) => entry.roomId === project.projectRoomId) ?? null
  // 文件的原位预览：预览打开时，整个内容栏都让给预览（连身份行一起收起），返回才回到那一块。
  const preview = useFaOfficePreview(() => { onBlockChange('resources') })
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const settling = useFaInboxSettle()
  const [jumped, setJumped] = useState<FaContentJump['target'] | null>(null)
  const blocks = FA_CONTENT_BLOCKS
  const railOwnRef = useRef<HTMLElement>(null)
  const compact = useCompactHead(innerRef ?? railOwnRef, block)
  // 预览铺满时标签是收起的；内容区从别处（搜索、跳转）换到另一块，预览就收起，不再拿焦点。
  // （先于下面的对话区收放声明：关预览时它要在对话区恢复之前先把预览关掉。）
  useEffect(() => {
    if (preview.target && block !== 'resources') preview.close(false)
  }, [block, preview])
  // 预览默认走极简模式：预览「打开」的那一下把这一页的对话区收起来，内容栏铺到窗口右边。
  // 预览开着的时候用户要是又展开对话区，就顺着用户：预览铺窄一点，对话区照常显示；
  // 关预览时只恢复「由预览收起的」那一次。
  const { open: chatOpen, setOpen: setChatOpen } = useFaChatOpen()
  // 只记预览打开时是谁把对话区收起的；用户自己收着的不算，关预览时不能替用户打开。
  const collapsedChat = useRef(false)
  const hadPreview = useRef(false)
  useEffect(() => {
    const opening = preview.target !== null && !hadPreview.current
    const closing = preview.target === null && hadPreview.current
    hadPreview.current = preview.target !== null
    if (opening && chatOpen) {
      collapsedChat.current = true
      setChatOpen(false)
    } else if (closing && collapsedChat.current) {
      collapsedChat.current = false
      setChatOpen(true)
    }
  }, [preview.target, chatOpen, setChatOpen])
  const run = async (item: FaInboxItemView, reject: boolean): Promise<boolean> => {
    setBusy(item.id)
    setConfirmError(null)
    const ok = await confirmInbox(item, reject)
    if (!ok) setConfirmError(t('faWorkbench:content.writeFailed', { message: '' }))
    setBusy(null)
    return ok
  }

  const overdue = current ? current.near.overdueTasks : (view?.presence.overdueTasks ?? project.presence.overdueTasks)
  // 状态胶囊和头像跟新的数据走（旧接口的 presence 只在新数据还没有时兜底）。
  const presence: FaPresence = current ? current.near : view?.presence ?? project.presence
  const target = current ? jumpOf(current) : null
  // 跳过去以后，身份行的说明换成那一段的标题；离开这一块就换回来。
  useEffect(() => { setJumped(null) }, [block])
  const jumpedTitle =
    jumped === 'confirm' ? t('faWorkbench:confirm.title')
      : jumped === 'todo' ? t('faWorkbench:todo.title')
        : jumped === 'gantt' ? t('faWorkbench:item.title')
          : jumped === 'owed' ? t('faWorkbench:content.tab.investors')
            : null
  const jumpTo = (): void => {
    if (!target) return
    onBlockChange(target.block)
    // 内容区自己找不到这一段（它挂在外壳的另一个层里），交给外壳整栏滚过去。
    setJumped(target.to)
    window.dispatchEvent(new CustomEvent('FA_JUMP', { detail: { target: `#${JUMP_IDS[target.to]}`, block: target.block } }))
  }
  // 身份行的说明照原型写项目识别行：项目代码 · 全称 · 赛道；没有就落到轮次、旧环节、近况文案。
  const round = current?.deal.funding_round?.trim() ? current.deal.funding_round : null
  const deal = current?.deal
  const idLine = deal
    ? [deal.project_code, deal.company_full_name, (Array.isArray(deal.track) ? deal.track : []).join('、')].filter(Boolean).join(' · ')
    : ''
  const note = jumpedTitle ?? (idLine || round || (view?.step && current?.life !== 'leads' ? t('faWorkbench:step.label', { n: view.step.n, name: view.step.name }) : current?.note ?? ''))

  return (
    <RailShell innerRef={innerRef ?? railOwnRef}>
      {preview.target ? (
        <FaOfficePreview
          fileId={preview.target.fileId}
          originalName={preview.target.originalName}
          roomId={project.projectRoomId}
          /* 项目文件记着云端路径时，本地文件库里找不到原件，按记录编号从云端取。 */
          {...(preview.target.documentId ? { documentId: preview.target.documentId } : {})}
          onBack={preview.close}
        />
      ) : (
        <>
          <FaReturnLink />
          <div className={`fa-pt-head${compact ? ' fa-pt-is-compact' : ''}`}>
            <RailHeader
              avatar={<FaFace who={whoOf(project.projectRoomId, project.title)} mood={presence.mood} large />}
              name={project.title}
              status={target
                ? <button type="button" className="fa-cx-st-jump" title={t('faWorkbench:rail.jump')} onClick={jumpTo}><PresenceStatus presence={presence} listed={current} /></button>
                : <PresenceStatus presence={presence} listed={current} />}
              alert={overdue > 0 ? (
                <button type="button" className="fa-pt-alertlink" onClick={() => { onBlockChange('progress'); window.dispatchEvent(new CustomEvent('FA_JUMP', { detail: { target: '#fa-sec-todo', block: 'progress' } })) }}>
                  {t('faWorkbench:rail.overdueJump', { n: overdue })}
                </button>
              ) : null}
              note={note}
              tabs={(
                <div className="fa-tabrow">
                  <div className="fa-tabs fa-cx-tabs" role="tablist">
                    {blocks.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="tab"
                        aria-selected={block === option.id}
                        className="fa-tab"
                        onClick={() => { onBlockChange(option.id) }}
                      >
                        {t(option.label)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            />
          </div>
          <FaContentArea
            view={{ kind: 'project', roomId: project.projectRoomId, title: project.title }}
            today={today}
            legacyView={view}
            steps={current?.plan ? (sidebarView?.steps ?? (view?.step ? [view.step] : [])) : []}
            block={block}
            onBlockChange={onBlockChange}
            onOpenInstitution={onOpenInstitution}
            onOpenFollowup={onOpenFollowup}
            onOpenDocument={onOpenDocument}
            onOpenProject={onOpenProject}
            onConfirm={(item) => run(item, false)}
            onReject={(item) => run(item, true)}
            onSettle={settling.settle}
            confirmBusy={busy ?? settling.busy}
            confirmError={confirmError ?? settling.error}
          />
        </>
      )}
    </RailShell>
  )
}