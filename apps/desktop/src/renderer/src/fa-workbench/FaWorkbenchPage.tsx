import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaWorkbenchFrame } from './FaWorkbenchFrame'
import { useFaProject, useFaToday, useFaWorkbench } from './FaWorkbenchContext'
import { clearFaBlockRequest, faBlockOf, faRememberBlock, useFaBlockRequest } from './content/blockRequest'
import type { FaContentBlock } from './content/FaProjectContent'
import { FaGeneralRail, FaProjectRail } from './rail/FaRail'
import { FaChatCollapse } from './chat/chatPanel'
import { FaGeneralView } from './views/FaGeneralView'
import { FaInstitutionView } from './views/FaInstitutionView'
import { FaProjectView } from './views/FaProjectView'
import type { FaNoteDraft } from './chat/notes'
import './styles.css'
import './content/content-extra.css'

type OpenDocument = (target: { roomId: string; documentId: string }) => void

/** 外壳记着的待发送批注：用户在文件的选中内容上写下的话，等下一次发消息时带给助手。 */
interface NoteDrafts {
  noteDrafts?: readonly FaNoteDraft[]
  onRemoveNoteDraft?: (id: string) => void
}

function GeneralWorkbench({
  onOpenProject,
  onOpenDocument,
}: {
  onOpenProject: (roomId: string) => void
  onOpenDocument: OpenDocument
}) {
  const { t } = useLocale()
  const { sidebar, sidebarError, confirmInbox, openInstitution } = useFaWorkbench()
  const { data: today } = useFaToday()
  // 名单还没读出来、或者读不出来的时候，内容区也得有个右上角：收放按钮在那里。收起以后按钮在窗口右上角（框架里那个）。
  const standalone = sidebar ? null : (
    <div className="fa-rail">
      <header className="fa-who fa-who-alone">
        <div className="fa-who-text"><div className="fa-who-name">{t('faWorkbench:general.name')}</div></div>
        <div className="fa-who-tools"><FaChatCollapse /></div>
      </header>
    </div>
  )
  return (
    <FaWorkbenchFrame
      layout="chat"
      chat
      content={sidebar ? <FaGeneralRail sidebar={sidebar} onOpenProject={onOpenProject} onOpenInstitution={openInstitution} onOpenDocument={onOpenDocument} today={today} confirmInbox={confirmInbox} /> : standalone}
    >
      {sidebar ? (
        <FaGeneralView
          projects={sidebar.projects}
          onOpenProject={onOpenProject}
          onOpenDocument={onOpenDocument}
          onOpenInstitution={openInstitution}
        />
      ) : sidebarError ? (
        <div className="fa-col"><p className="fa-error">{t('faWorkbench:loadFailed', { message: sidebarError })}</p></div>
      ) : null}
    </FaWorkbenchFrame>
  )
}

function ProjectWorkbench({
  roomId,
  noteDrafts,
  onRemoveNoteDraft,
  onOpenInstitution,
  onOpenDocument,
}: NoteDrafts & {
  roomId: string
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: OpenDocument
}) {
  const { sidebar, openProject, confirmInbox } = useFaWorkbench()
  const { data: today } = useFaToday()
  const { data: project, error } = useFaProject(roomId)
  const requested = useFaBlockRequest()
  const [ownBlock, setOwnBlock] = useState<FaContentBlock>(() => faBlockOf(roomId))
  // 别的地方（搜索）要把这个项目打开到某一块时它说了算；在这个项目里换一块，就不再听它的。
  const block = requested?.roomId === roomId ? requested.block : ownBlock
  const change = (next: FaContentBlock): void => {
    faRememberBlock(roomId, next)
    if (requested?.roomId === roomId) clearFaBlockRequest()
    setOwnBlock(next)
  }
  const listed = sidebar?.projects.find((item) => item.projectRoomId === roomId) ?? null
  return (
    <FaWorkbenchFrame
      layout="chat"
      chat
      content={sidebar && listed ? (
        <FaProjectRail
          project={listed}
          view={project}
          block={block}
          onBlockChange={change}
          onOpenDocument={onOpenDocument}
          onOpenInstitution={onOpenInstitution}
          onOpenProject={openProject}
          today={today}
          confirmInbox={confirmInbox}
        />
      ) : null}
    >
      {listed ? (
        <FaProjectView
          listed={listed}
          project={project}
          projectError={error}
          notes={noteDrafts?.filter((note) => note.roomId === roomId)}
          onRemoveNote={onRemoveNoteDraft}
          onOpenInstitution={onOpenInstitution}
          onOpenDocument={onOpenDocument}
        />
      ) : null}
    </FaWorkbenchFrame>
  )
}

/** FA 工作台的主区：总助手、某个项目或某家机构。 */
export function FaWorkbenchPage({ onOpenDocument, ...noteDrafts }: { onOpenDocument: OpenDocument } & NoteDrafts) {
  const { view, openProject, openInstitution } = useFaWorkbench()
  if (view.kind === 'project') {
    return (
      <ProjectWorkbench
        key={`project:${view.roomId}`}
        roomId={view.roomId}
        {...noteDrafts}
        onOpenInstitution={openInstitution}
        onOpenDocument={onOpenDocument}
      />
    )
  }
  if (view.kind === 'institution') {
    return (
      <FaWorkbenchFrame key={`institution:${view.roomId}`} layout="page" content={null}>
        <FaInstitutionView roomId={view.roomId} onOpenProject={openProject} />
      </FaWorkbenchFrame>
    )
  }
  return <GeneralWorkbench key="general" onOpenProject={openProject} onOpenDocument={onOpenDocument} />
}