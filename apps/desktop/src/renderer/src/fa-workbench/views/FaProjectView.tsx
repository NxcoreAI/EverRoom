import type { FaProjectWorkbenchView, FaSidebarView, FaTodayView } from '../../../../shared/fa-workbench'
import { useLocale } from '@/i18n/LocaleContext'
import { FaFace } from '../avatar'
import { faLinkTarget, projectBrief } from '../brief'
import { faAvatarOf } from '../config'
import { FaProjectChat } from '../chat/FaProjectChat'
import type { FaChatNote } from '../chat/notes'
import { FaMarkdown, FaMessage } from '../thread'

/** 项目的对话区。前面是按数据写出来的进展、待确认、接触、待办，后面是可以发消息的对话。 */
export function FaProjectView({
  listed,
  project,
  projectError,
  today,
  notes,
  onRemoveNote,
  onOpenInstitution,
  onOpenDocument,
}: {
  listed: FaSidebarView['projects'][number]
  project: FaProjectWorkbenchView | null
  projectError: string | null
  today: FaTodayView | null
  /** 在这个项目的文件里攒下、还没发给助手的批注。 */
  notes?: readonly FaChatNote[]
  onRemoveNote?: (id: string) => void
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t, locale } = useLocale()
  const face = faAvatarOf(listed.projectRoomId)
  const pending = today
    ? [...today.batch, ...today.single].filter((item) => item.projectRoomId === listed.projectRoomId)
    : []
  const messages = project ? projectBrief(project, pending, t, locale) : []
  const onLink = (href: string) => {
    const target = faLinkTarget(href)
    if (target?.kind === 'institution') onOpenInstitution(target.roomId)
  }
  return (
    <FaProjectChat
      roomId={listed.projectRoomId}
      title={project?.project.title ?? listed.title}
      notes={notes}
      onRemoveNote={onRemoveNote}
      onOpenDocument={onOpenDocument}
      onOpenInstitution={onOpenInstitution}
      brief={(
        <>
          {projectError ? <p className="fa-error">{t('faWorkbench:loadFailed', { message: projectError })}</p> : null}
          {messages.map((markdown, index) => (
            <FaMessage key={index} avatar={<FaFace shape={face.shape} tone={face.tone} mood="calm" />}>
              <FaMarkdown markdown={markdown} onLink={onLink} />
            </FaMessage>
          ))}
        </>
      )}
    />
  )
}
