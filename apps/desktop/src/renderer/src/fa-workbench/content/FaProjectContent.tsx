/**
 * 项目的内容区：按选中的那一块画。顶部（头像、名称、状态、五块的切换）在外面的 FaProjectRail。
 * 摆法照原型 demo：进展 = 等你确认、状态块、项目甘特图、时间轴、汇总行、待办、交割合计；
 * 投资人 = 七个数字、机构清单、分发、按周的安排；档案 = 分组的字段、立项评估、交割；资料 = 文档和文件、项目文件；动态 = 时间线加记录。
 */
import { useEffect } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaInboxItemView, FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry } from '../../../../shared/fa-workbench'
import { useFaLibrary } from './FaLibrary'
import { ensureDealRow, useFaProjectList, type FaListedProject } from './FaProjectList'
import { bundleOf } from './bundle'
import type { FaCallReportLike } from './review'
import { InboxConfirmSection } from './ConfirmBlock'
import { StatusBlock } from './StatusBlock'
import { GanttSection } from './GanttSection'
import { TimelineChart } from './TimelineChart'
import { ClosingTotalLine, SummaryLine, TodoSection } from './ProgressBits'
import { InvestorsBlock } from './InvestorsBlock'
import { ProfileBlock } from './ProfileBlock'
import { MaterialsBlock } from './MaterialsBlock'
import { ActivityBlock } from './ActivityBlock'
import { FaCxError } from './atoms'
import { useCallReport } from './ProfileBlock'
import { LegacyActivityList } from './LegacyActivityList'

export type FaContentBlock = 'progress' | 'investors' | 'profile' | 'materials' | 'activity'
export const FA_CONTENT_BLOCKS: ReadonlyArray<{ id: FaContentBlock; label: string }> = [
  { id: 'progress', label: 'faWorkbench:content.tab.progress' },
  { id: 'investors', label: 'faWorkbench:content.tab.investors' },
  { id: 'profile', label: 'faWorkbench:content.tab.profile' },
  { id: 'materials', label: 'faWorkbench:content.tab.materials' },
  { id: 'activity', label: 'faWorkbench:content.tab.activity' },
]

/** 身份行里的状态能点：点了滚到内容区里对应的那一段。 */
export type FaContentJump = { target: 'confirm' | 'gantt' | 'todo'; nonce: number }

const JUMP_IDS: Record<FaContentJump['target'], string> = { confirm: 'fa-sec-confirm', gantt: 'fa-sec-gantt', todo: 'fa-sec-todo' }

export interface FaProjectContentProps {
  roomId: string
  title: string
  /** 旧的项目详情和时间线：动态那一段还在用。 */
  legacyView: FaProjectWorkbenchView | null
  steps: FaSidebarView['steps']
  timeline: FaTimelineEntry[] | null
  pendingItems: FaInboxItemView[]
  block: FaContentBlock
  jump: FaContentJump | null
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
  confirmBusy: string | null
  confirmError: string | null
  onJumpHandled: () => void
  /** 内容区自己要换一块（去看立项评估、去看交割明细）。 */
  onOpenBlock: (block: FaContentBlock) => void
}

export function FaProjectContent({
  roomId, title, legacyView, steps, timeline, pendingItems, block, jump,
  onOpenInstitution, onOpenDocument, onConfirm, onReject, confirmBusy, confirmError, onJumpHandled, onOpenBlock,
}: FaProjectContentProps) {
  const { t } = useLocale()
  const { data, rows, error, reload } = useFaLibrary()
  const listed = useFaProjectList()
  const project = listed.find((entry) => entry.roomId === roomId)
  const callReport = useCallReport(roomId)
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
    return <div className="fa-cx fa-cx-cbody" data-content-data="loading"><p className="fa-empty">{t('faWorkbench:content.loading')}</p></div>
  }
  if (!project) {
    // 数据通道通了、但这一行还没建好（刚打开或刚登记）：资料里的文档和文件还是能看、能打开。
    return (
      <div className="fa-cx fa-cx-cbody" data-content-data="pending">
        <MaterialsBlock project={{ roomId, dealId: '', title, deal: { room_id: roomId } as unknown as FaListedProject['deal'] } as unknown as FaListedProject} onOpenDocument={onOpenDocument} />
      </div>
    )
  }

  const bundle = bundleOf(rows, project.dealId)
  const report: FaCallReportLike | null = bundle.report
  return (
    <div className="fa-cx fa-cx-cbody" data-block={block}>
      {block === 'progress' ? (
        <>
          <div id="fa-sec-confirm" tabIndex={-1}>
            <InboxConfirmSection items={pendingItems} state={{ busy: confirmBusy, error: confirmError, onConfirm, onReject }} />
          </div>
          <section className="fa-sec">
            <div className="fa-sheet"><div className="fa-cx-item">
              <StatusBlock
                project={project}
                report={report}
                onGenerateEval={() => { generateEval(); onOpenBlock('profile') }}
              />
            </div></div>
          </section>
          <div id="fa-sec-gantt" tabIndex={-1}><GanttSection project={project} /></div>
          <TimelineChart project={project} />
          <SummaryLine project={project} />
          <div id="fa-sec-todo" tabIndex={-1}><TodoSection project={project} /></div>
          {project.life === 'won' ? <ClosingTotalLine project={project} onOpenProfile={() => { onOpenBlock('profile') }} /> : null}
        </>
      ) : null}
      {block === 'investors' ? (
        <InvestorsBlock project={project} readOnly={project.life === 'lose' || project.life === 'pass'} onOpenInstitution={onOpenInstitution} />
      ) : null}
      {block === 'profile' ? <ProfileBlock project={project} /> : null}
      {block === 'materials' ? <MaterialsBlock project={project} onOpenDocument={onOpenDocument} /> : null}
      {block === 'activity' ? (
        <>
          <LegacyActivityList view={legacyView} timeline={timeline} steps={steps} />
          <ActivityBlock project={project} />
        </>
      ) : null}
    </div>
  )
}

