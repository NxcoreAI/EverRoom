import type { FaProjectWorkbenchView, FaSidebarView } from '../../../../shared/fa-workbench'
import { FaProjectChat } from '../chat/FaProjectChat'
import type { FaChatNote } from '../chat/notes'

/** 项目的对话区：只有用户和助手的对话，可以发消息。进展、待确认在中间的内容区。 */
export function FaProjectView({
  listed,
  project,
  projectError: _projectError,
  notes,
  onRemoveNote,
  onOpenInstitution,
  onOpenDocument,
}: {
  listed: FaSidebarView['projects'][number]
  project: FaProjectWorkbenchView | null
  projectError: string | null
  /** 在这个项目的文件里攒下、还没发给助手的批注。 */
  notes?: readonly FaChatNote[]
  onRemoveNote?: (id: string) => void
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  return (
    <FaProjectChat
      roomId={listed.projectRoomId}
      title={project?.project.title ?? listed.title}
      notes={notes}
      onRemoveNote={onRemoveNote}
      onOpenDocument={onOpenDocument}
      onOpenInstitution={onOpenInstitution}
    />
  )
}