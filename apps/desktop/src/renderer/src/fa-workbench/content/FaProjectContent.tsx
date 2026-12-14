/**
 * 项目的内容区：按选中的那一页画。顶部（头像、名称、状态、五页的切换）在外面的 FaProjectRail。
 * 概览 = 助手做完的事：总结、起草、整理、登记文件，按时间倒序；没有助手成果就没有内容。
 * 进展 = 会变的进度：概览带（状态、正在做的工作、关键数字、负责人）、等你确认、待办、项目甘特图、交割合计。
 * 投资人 = 机构清单、分发、按周的安排。
 * 资料 = 静态的资料：档案（身份、创始人、来源、协议、团队、判断、缺失、立项评估、交割明细）、文档和项目文件。
 * 动态 = 时间线，加打开会前简报和会议记录。
 */
import { useEffect, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaInboxItemView, FaProjectWorkbenchView, FaSidebarView } from '../../../../shared/fa-workbench'
import { useFaLibrary } from './FaLibrary'
import { FaMaterialsList } from '../rail/FaMaterialsList'
import { ensureDealRow, useFaProjectList } from './FaProjectList'
import { bundleOf } from './bundle'
import type { FaCallReportLike } from './review'
import { InboxConfirmSection } from './ConfirmBlock'
import { StatusBlock } from './StatusBlock'
import { StageDetail } from './StageDetail'
import { ClosingTotalLine, TodoSection } from './ProgressBits'
import { OverviewFigures, RouteTrack, type InvestorCardTarget } from './ProgressOverview'
import { InsightsBlock } from './InsightsBlock'
import { RecentMeetingsEntry } from './RecentMeetings'
import { ProjectInvestorsList } from './ProjectInvestorsList'
import { useCallReport } from './ProfileBlock'
import { ResourcesBlock } from './ResourcesBlock'
import { ActivityBlock } from './ActivityBlock'
import { WikiBlock } from './WikiBlock'
import { CloudBlock } from './CloudBlock'
import { FaContentSkeleton, FaCxError } from './atoms'
import { FaMeetingBriefView } from '../meeting/FaMeetingBriefView'
import { useBriefOpener } from '../meeting/hooks'

export type FaContentBlock = 'overview' | 'progress' | 'investors' | 'resources' | 'activity' | 'wiki' | 'cloud'
export const FA_CONTENT_BLOCKS: ReadonlyArray<{ id: FaContentBlock; label: string }> = [
  { id: 'overview', label: 'faWorkbench:content.tab.overview' },
  { id: 'progress', label: 'faWorkbench:content.tab.progress' },
  { id: 'investors', label: 'faWorkbench:content.tab.investors' },
  { id: 'resources', label: 'faWorkbench:content.tab.resources' },
  { id: 'activity', label: 'faWorkbench:content.tab.activity' },
  { id: 'wiki', label: 'faWorkbench:content.tab.wiki' },
  { id: 'cloud', label: 'faWorkbench:content.tab.cloud' },
]

/** 身份行里的状态能点：点了滚到内容区里对应的那一段。 */
export type FaContentJump = { target: 'confirm' | 'gantt' | 'todo' | 'owed'; nonce: number }

const JUMP_IDS: Record<FaContentJump['target'], string> = { confirm: 'fa-sec-confirm', gantt: 'fa-sec-route', todo: 'fa-sec-todo', owed: 'fa-sec-investors' }

/** 数字和状态胶囊点了以后要落在哪一页：欠材料在投资人，其余在进展。 */
const JUMP_BLOCK: Record<FaContentJump['target'], FaContentBlock> = { confirm: 'progress', gantt: 'progress', todo: 'progress', owed: 'investors' }

export interface FaProjectContentProps {
  roomId: string
  title: string
  /** 旧的项目详情：概览里的计划那一句还在用。 */
  legacyView: FaProjectWorkbenchView | null
  steps: FaSidebarView['steps']
  pendingItems: FaInboxItemView[]
  block: FaContentBlock
  jump: FaContentJump | null
  /** 投资人清单里点一家机构：打开它的跟进页。 */
  onOpenFollowup: (tracklogId: string) => void
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
  /** 登记过的条目种类（会议的会后整理）带着人做的取舍自己写入时用。 */
  onSettle: (item: FaInboxItemView, work: () => Promise<unknown>) => Promise<boolean>
  confirmBusy: string | null
  confirmError: string | null
  onJumpHandled: () => void
  /** 内容区自己要换一页（去看立项评估、去看交割明细、去看投资人）。 */
  onOpenBlock: (block: FaContentBlock) => void
}

/** 资料页里能直接滚到的那一段。立项评估、交割明细的按钮点了以后用。 */
const RESOURCE_SECTIONS = { profile: 'fa-res-agreement' } as const
/** 投资人页的那一段（状态胶囊、概览带上的欠材料跳过来）。 */
const INVESTOR_SECTION = 'fa-sec-investors'

export function FaProjectContent({
  roomId, title, legacyView, steps, pendingItems, block, jump,
  onOpenInstitution, onOpenFollowup, onOpenDocument, onConfirm, onReject, onSettle, confirmBusy, confirmError, onJumpHandled, onOpenBlock,
}: FaProjectContentProps) {
  const { t } = useLocale()
  // 旧接口的计划那一句不再画：原型里 hero 写的是“下一个节点”，计划在那条轨道上。
  void legacyView
  const { data, rows, error, reload } = useFaLibrary()
  const listed = useFaProjectList()
  const project = listed.find((entry) => entry.roomId === roomId)
  const callReport = useCallReport(project?.dealId ?? '')
  // 动态里点开一份会前简报：阅读页顶替内容区，返回再回到来的那一页。
  const brief = useBriefOpener()
  // 轨道上点开的那一格：明细画在轨道下面，再点一下同一个收起。
  const [openedItem, setOpenedItem] = useState<string | null>(null)
  const generateEval = () => {
    void (async () => {
      if (!callReport.report) await callReport.create({})
    })()
  }

  // 只有房间、还没有新表那一行的项目（刚在界面上登记的线索）：尝试补建一次，建好了重取。
  useEffect(() => {
    if (!rows || project) return
    void ensureDealRow(data, roomId, title).then((ok) => { if (ok) reload() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, project, roomId, title])

  // 身份行里的状态点了以后：滚到对应的那一段，键盘焦点跟过去。
  useEffect(() => {
    if (!jump || !project) return
    // 欠材料在投资人页：先换页，等那一段挂上来再滚过去。
    if (jump.target === 'owed' && block !== 'investors') {
      onOpenBlock('investors')
      window.setTimeout(() => {
        const node = document.getElementById(INVESTOR_SECTION)
        node?.scrollIntoView({ block: 'start' })
        node?.focus({ preventScroll: true })
        onJumpHandled()
      }, 60)
      return
    }
    const node = document.getElementById(JUMP_IDS[jump.target])
    if (node) {
      node.scrollIntoView({ block: 'start' })
      node.focus({ preventScroll: true })
    }
    onJumpHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, project])

  if (error) {
    return <div className="fa-cx fa-cx-cbody" data-content-data="unavailable"><FaCxError>{t('faWorkbench:content.loadFailed', { message: error })}</FaCxError></div>
  }
  if (!rows) {
    return (
      <div className="fa-cx fa-cx-cbody" data-content-data="loading">
        <FaContentSkeleton sections={3} />
      </div>
    )
  }
  if (!project) {
    // 数据通道通了、但这一行还没建好（刚打开或刚登记）：wiki 只认房间号，照常能看；资料里的文档和文件也能看、能打开。
    return (
      <div className="fa-cx fa-cx-cbody" data-content-data="pending">
        {block === 'wiki' ? <WikiBlock roomId={roomId} /> : block === 'cloud' ? (
          <p className="fa-empty">{t('faWorkbench:content.loading')}</p>
        ) : (
          <FaMaterialsList roomId={roomId} filter="all" onFilterChange={() => undefined} onOpenDocument={onOpenDocument} />
        )}
      </div>
    )
  }

  if (brief.eventId) return <FaMeetingBriefView eventId={brief.eventId} onBack={brief.back} />

  const bundle = bundleOf(rows, project.dealId)
  const report: FaCallReportLike | null = bundle.report
  const insights = (rows.deal_insights ?? []).filter((row) => row.deal_id === project.dealId)
  // 概览带上的关键数字点了：滚到进展里的那一段，或者切到投资人页。焦点留在数字上，不跟着滚
  const scrollTo = (id: string) => {
    if (typeof document === 'undefined') return
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }
  // 投资人独立成一页，切换过去就行
  const openInvestors = () => { onOpenBlock('investors') }
  /** 投资状态卡片上的数字：有回复去那几家里最近的一家；等谁去那一家的跟进页；已接触去机构清单。 */
  const openInvestorTarget = (to: InvestorCardTarget) => {
    if (to.kind === 'list') { openInvestors(); return }
    if (to.kind === 'waiting') { onOpenFollowup(to.tracklogId); return }
    if (to.tracklogId) onOpenFollowup(to.tracklogId)
    else openInvestors()
  }
  const openProfile = () => { onOpenBlock('resources'); scrollTo(RESOURCE_SECTIONS.profile) }
  const jumpToSection = (to: Exclude<FaContentJump['target'], 'owed'>) => {
    const target = JUMP_BLOCK[to]
    if (target === block) { scrollTo(JUMP_IDS[to]); return }
    onOpenBlock(target)
    window.setTimeout(() => { scrollTo(JUMP_IDS[to]) }, 40)
  }
  // 会议卡上点一条待办：切到进展页，滚到那一条待办并聚焦它。
  // 切页以后要等一会儿进展页才画出来，所以试几次，拿到了就不再试。
  const openTodo = (todoId: string) => {
    let tries = 0
    const focus = (): void => {
      tries += 1
      const node = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>(`[data-fa-todo="${todoId}"]`)
      if (node) {
        node.scrollIntoView({ block: 'center', behavior: tries === 1 ? 'smooth' : 'auto' })
        node.focus({ preventScroll: true })
        if (document.activeElement === node) return
      }
      if (tries < 4 && typeof window !== 'undefined') window.setTimeout(focus, 120)
    }
    if (block !== 'progress') {
      onOpenBlock('progress')
      window.setTimeout(focus, 80)
      return
    }
    focus()
  }
  return (
    <div className="fa-cx fa-cx-cbody" data-block={block}>
      {block === 'overview' ? (
        <InsightsBlock project={project} items={insights} onOpenDocument={onOpenDocument} onOpenBrief={(eventId) => { brief.open(eventId) }} onOpenTodo={openTodo} onGoConfirm={() => { jumpToSection('confirm') }} />
      ) : null}
      {block === 'progress' ? (
        <>
          <StatusBlock project={project} report={report} steps={steps} onGenerateEval={() => { generateEval(); openProfile() }} onOpenItem={(phase) => { setOpenedItem((current) => (current === phase ? null : phase)) }}>
            <div id="fa-sec-route" className="fa-pt-route-wrap" tabIndex={-1}>
              <RouteTrack project={project} selected={openedItem} onOpenItem={(phase) => { setOpenedItem((current) => (current === phase ? null : phase)) }} />
              {openedItem ? <StageDetail project={project} phase={openedItem} onClose={() => { setOpenedItem(null) }} /> : null}
            </div>
            <OverviewFigures project={project} onOpenInvestor={openInvestorTarget} />
          </StatusBlock>
          <div className="fa-pt-duo">
            <div id="fa-sec-confirm" tabIndex={-1}>
              <InboxConfirmSection
                items={pendingItems}
                onOpenDocument={onOpenDocument}
                state={{ busy: confirmBusy, error: confirmError, onConfirm, onReject, settle: onSettle }}
              />
              {/* 「等你确认」旁边：本项目最近 3 场会。 */}
              <RecentMeetingsEntry
                dealId={project.dealId}
                onOpenDocument={(target) => { onOpenDocument({ roomId: project.roomId, documentId: target.documentId }) }}
                onOpenTodo={openTodo}
              />
            </div>
            <div id="fa-sec-todo" tabIndex={-1}><TodoSection project={project} /></div>
          </div>
          {project.life === 'won' ? <ClosingTotalLine project={project} onOpenProfile={openProfile} /> : null}
        </>
      ) : null}
      {block === 'investors' ? (
        <div id={INVESTOR_SECTION} tabIndex={-1}>
          <ProjectInvestorsList
            project={project}
            readOnly={project.life === 'lose' || project.life === 'pass'}
            onOpenFollowup={onOpenFollowup}
          />
        </div>
      ) : null}
      {block === 'resources' ? (
        <ResourcesBlock project={project} onOpenDocument={onOpenDocument} />
      ) : null}
      {block === 'activity' ? (
        <div id="fa-sec-activity" tabIndex={-1}>
          <ActivityBlock
            project={project}
            onOpenMeeting={(entry) => {
              if (entry.kind === 'brief' && entry.eventId) brief.open(entry.eventId)
              else if (entry.kind === 'record' && entry.documentId) onOpenDocument({ roomId: project.roomId, documentId: entry.documentId })
            }}
            onOpenDocument={(target) => { onOpenDocument({ roomId: project.roomId, documentId: target.documentId }) }}
            onOpenTodo={openTodo}
          />
        </div>
      ) : null}
      {block === 'wiki' ? <WikiBlock roomId={roomId} /> : null}
      {block === 'cloud' ? <CloudBlock project={project} /> : null}
    </div>
  )
}