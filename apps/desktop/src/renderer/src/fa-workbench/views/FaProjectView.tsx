import type { FaProjectWorkbenchView, FaSidebarView } from '../../../../shared/fa-workbench'
import { FaProjectChat } from '../chat/FaProjectChat'

/** 项目的对话区：只有用户和助手的对话，可以发消息。进展、待确认在中间的内容区。 */
export function FaProjectView({
  listed,
  project,
  projectError: _projectError,
  onOpenInstitution,
  onOpenDocument,
}: {
  listed: FaSidebarView['projects'][number]
  project: FaProjectWorkbenchView | null
  projectError: string | null
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  return (
    <FaProjectChat
      roomId={listed.projectRoomId}
      title={project?.project.title ?? listed.title}
      onOpenDocument={onOpenDocument}
      onOpenInstitution={onOpenInstitution}
    />
  )
}