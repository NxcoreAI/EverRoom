/**
 * 内容区的顶层：取全量数据，画总助手或某个项目。
 * 数据底座挂在工作台的最外层（FaWorkbenchProvider），这里不再自己包一层，免得同一份数据取两遍。
 */
import type { FaInboxItemView, FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry, FaTodayView } from '../../../../shared/fa-workbench'
import { FaGeneralContent } from './FaGeneralContent'
import { FaProjectContent, type FaContentBlock, type FaContentJump } from './FaProjectContent'
import { useFaLibrary } from './FaLibrary'
import { FaCxError } from './atoms'
import { useLocale } from '@/i18n/LocaleContext'

export interface FaContentAreaProps {
  view: { kind: 'general' } | { kind: 'project'; roomId: string; title: string }
  today: FaTodayView | null
  timeline: FaTimelineEntry[] | null
  /** 项目原来的详情（动态那一段的上半部分还在用）。 */
  legacyView?: FaProjectWorkbenchView | null
  steps?: FaSidebarView['steps']
  block: FaContentBlock
  onBlockChange: (block: FaContentBlock) => void
  /** 身份行里的状态点了以后要滚到的那一段。 */
  jump?: FaContentJump | null
  onJumpHandled?: () => void
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onOpenProject: (roomId: string) => void
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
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
      <FaProjectContent
        roomId={view.roomId}
        title={view.title}
        legacyView={props.legacyView ?? null}
        steps={props.steps ?? []}
        timeline={props.timeline}
        pendingItems={pendingItems.filter((item) => item.projectRoomId === view.roomId)}
        block={props.block}
        jump={props.jump ?? null}
        onOpenInstitution={props.onOpenInstitution}
        onOpenDocument={props.onOpenDocument}
        onConfirm={props.onConfirm}
        onReject={props.onReject}
        confirmBusy={props.confirmBusy}
        confirmError={props.confirmError}
        onJumpHandled={props.onJumpHandled ?? (() => {})}
        onOpenBlock={props.onBlockChange}
      />
    )
  }
  return (
    <FaGeneralContent
      pendingByRoom={pendingByRoom}
      pendingItems={pendingItems}
      today={props.today}
      onOpenProject={props.onOpenProject}
      onConfirm={props.onConfirm}
      onReject={props.onReject}
      confirmBusy={props.confirmBusy}
      confirmError={props.confirmError}
    />
  )
}