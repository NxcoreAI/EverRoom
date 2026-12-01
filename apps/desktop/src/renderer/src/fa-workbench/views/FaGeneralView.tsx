import type { FaSidebarView, FaTodayView } from '../../../../shared/fa-workbench'
import { useLocale } from '@/i18n/LocaleContext'
import { generalBrief } from '../brief'
import { FaGeneralChat } from '../chat/FaGeneralChat'

/** 总助手的对话区：前面是今天的简报，后面是可以发消息的对话。环节清单在中间的内容区。 */
export function FaGeneralView({
  projects,
  today,
  todayError,
  onOpenProject,
  onOpenDocument,
  onOpenInstitution,
}: {
  projects: FaSidebarView['projects']
  today: FaTodayView | null
  todayError: string | null
  onOpenProject: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 简报里投资人那一段的机构名：打开机构页。 */
  onOpenInstitution?: (roomId: string) => void
}) {
  const { t, locale } = useLocale()
  const brief = today ? generalBrief(today, t, locale) : []
  return (
    <FaGeneralChat
      projects={projects}
      brief={brief}
      loadError={todayError}
      onOpenProject={onOpenProject}
      onOpenDocument={onOpenDocument}
      onOpenInstitution={onOpenInstitution}
    />
  )
}
