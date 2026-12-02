/**
 * 内容区的顶层：取全量数据，画首页或某个项目。
 * 数据底座挂在工作台的最外层（FaWorkbenchProvider），这里不再自己包一层，免得同一份数据取两遍。
 */
import type { FaInboxItemView, FaProjectWorkbenchView, FaSidebarView, FaTodayView } from '../../../../shared/fa-workbench'
// 会议的条目种类在它自己的模块里登记进“等你确认”；内容区是这些清单都经过的地方，从这里带上它。
import '../meeting/register'
import { FaGeneralContent } from './FaGeneralContent'
import { FaContentBoundary } from './FaContentBoundary'
import { FaProjectContent, type FaContentBlock, type FaContentJump } from './FaProjectContent'
import { useFaLibrary } from './FaLibrary'
import { FaCxError } from './atoms'
import { useLocale } from '@/i18n/LocaleContext'

export interface FaContentAreaProps {
  view: { kind: 'general' } | { kind: 'project'; roomId: string; title: string }
  today: FaTodayView | null
  /** 项目原来的详情（动态那一段的上半部分还在用）。 */
  legacyView?: FaProjectWorkbenchView | null
  steps?: FaSidebarView['steps']
  block: FaContentBlock
  onBlockChange: (block: FaContentBlock) => void
  /** 身份行里的状态点了以后要滚到的那一段。 */
  jump?: FaContentJump | null
  onJumpHandled?: () => void
  onOpenInstitution: (roomId: string) => void
  /** 投资人清单里点一家机构：打开它的跟进页。 */
  onOpenFollowup?: (tracklogId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onOpenProject: (roomId: string) => void
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
  /** 登记过的条目种类（会议的会后整理）带着人做的取舍自己写入时用。 */
  onSettle: (item: FaInboxItemView, work: () => Promise<unknown>) => Promise<boolean>
  confirmBusy: string | null
  confirmError: string | null
}

export function FaContentArea(props: FaContentAreaProps) {
  const { t } = useLocale()
  const { rows, error } = useFaLibrary()
  const pendingItems = props.today ? [...props.today.single, ...props.today.batch] : []
  const pendingByRoom = new Map<string, number>()
  for (const item of pendingItems) pendingByRoom.set(item.projectRoomId, (pendingByRoom.get(item.projectRoomId) ?? 0) + 1)

  if (error) {
    return <div className="fa-cx fa-cx-cbody"><FaCxError>{t('faWorkbench:content.loadFailed', { message: error })}</FaCxError></div>
  }
  if (!rows) {
    return <div className="fa-cx fa-cx-cbody"><p className="fa-empty">{t('faWorkbench:content.loading')}</p></div>
  }
  if (props.view.kind === 'project') {
    const view = props.view
    return (
      <FaContentBoundary key={`${view.roomId}:${props.block}`} label={t('faWorkbench:content.renderFailed')}>
        <FaProjectContent
          roomId={view.roomId}
          title={view.title}
          legacyView={props.legacyView ?? null}
          steps={props.steps ?? []}
          pendingItems={pendingItems.filter((item) => item.projectRoomId === view.roomId)}
          block={props.block}
          jump={props.jump ?? null}
          onOpenInstitution={props.onOpenInstitution}
          onOpenFollowup={props.onOpenFollowup ?? (() => { /* 没有上层时不开 */ })}
          onOpenDocument={props.onOpenDocument}
          onConfirm={props.onConfirm}
          onReject={props.onReject}
          onSettle={props.onSettle}
          confirmBusy={props.confirmBusy}
          confirmError={props.confirmError}
          onJumpHandled={props.onJumpHandled ?? (() => {})}
          onOpenBlock={props.onBlockChange}
        />
      </FaContentBoundary>
    )
  }
  return (
    <FaContentBoundary label={t('faWorkbench:content.renderFailed')}>
      <FaGeneralContent
        pendingByRoom={pendingByRoom}
        pendingItems={pendingItems}
        today={props.today}
        onOpenProject={props.onOpenProject}
        onOpenDocument={props.onOpenDocument}
        onConfirm={props.onConfirm}
        onReject={props.onReject}
        onSettle={props.onSettle}
        confirmBusy={props.confirmBusy}
        confirmError={props.confirmError}
      />
    </FaContentBoundary>
  )
}
