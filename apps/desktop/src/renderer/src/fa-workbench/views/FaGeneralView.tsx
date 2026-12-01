import type { FaSidebarView } from '../../../../shared/fa-workbench'
import { FaGeneralChat } from '../chat/FaGeneralChat'

/** 总助手的对话区：只有用户和助手的对话，可以发消息。环节清单在中间的内容区。 */
export function FaGeneralView({
  projects,
  onOpenProject,
  onOpenDocument,
  onOpenInstitution,
}: {
  projects: FaSidebarView['projects']
  onOpenProject: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 对话里出现的机构名：打开机构页。 */
  onOpenInstitution?: (roomId: string) => void
}) {
  return (
    <FaGeneralChat
      projects={projects}
      onOpenProject={onOpenProject}
      onOpenDocument={onOpenDocument}
      onOpenInstitution={onOpenInstitution}
    />
  )
}