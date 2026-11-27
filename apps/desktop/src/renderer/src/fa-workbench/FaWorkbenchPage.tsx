import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaWorkbenchFrame } from './FaWorkbenchFrame'
import { useFaProject, useFaToday, useFaWorkbench } from './FaWorkbenchContext'
import type { FaContentBlock } from './content/FaProjectContent'
import { FaGeneralRail, FaProjectRail } from './rail/FaRail'
import { FaGeneralView } from './views/FaGeneralView'
import { FaInstitutionView } from './views/FaInstitutionView'
import { FaProjectView } from './views/FaProjectView'
import './styles.css'
import './content/content-extra.css'

type OpenDocument = (target: { roomId: string; documentId: string }) => void

function GeneralWorkbench({
  onOpenProject,
  onOpenDocument,
}: {
  onOpenProject: (roomId: string) => void
  onOpenDocument: OpenDocument
}) {
  const { t } = useLocale()
  const { sidebar, sidebarError, confirmInbox, openInstitution } = useFaWorkbench()
  const { data: today, error: todayError } = useFaToday()
  return (
    <FaWorkbenchFrame
      layout="chat"
      content={sidebar ? <FaGeneralRail sidebar={sidebar} onOpenProject={onOpenProject} onOpenInstitution={openInstitution} today={today} confirmInbox={confirmInbox} /> : null}
    >
      {sidebar ? (
        <FaGeneralView
          projects={sidebar.projects}
          today={today}
          todayError={todayError}
          onOpenProject={onOpenProject}
          onOpenDocument={onOpenDocument}
        />
      ) : sidebarError ? (
        <div className="fa-col"><p className="fa-error">{t('faWorkbench:loadFailed', { message: sidebarError })}</p></div>
      ) : null}
    </FaWorkbenchFrame>
  )
}

function ProjectWorkbench({
  roomId,
  onOpenInstitution,
  onOpenDocument,
}: {
  roomId: string
  onOpenInstitution: (roomId: string) => void
  onOpenDocument: OpenDocument
}) {
  const { sidebar, openProject, confirmInbox } = useFaWorkbench()
  const { data: today } = useFaToday()
  const { data: project, error, timeline } = useFaProject(roomId)
  const [block, setBlock] = useState<FaContentBlock>(() => MEMORY.get(roomId))
  const change = (next: FaContentBlock): void => {
    MEMORY.set(roomId, next)
    setBlock(next)
  }
  const listed = sidebar?.projects.find((item) => item.projectRoomId === roomId) ?? null
  return (
    <FaWorkbenchFrame
      layout="chat"
      content={sidebar && listed ? (
        <FaProjectRail
          project={listed}
          view={project}
          timeline={timeline}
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
          today={today}
          onOpenInstitution={onOpenInstitution}
          onOpenDocument={onOpenDocument}
        />
      ) : null}
    </FaWorkbenchFrame>
  )
}

/** 每个项目记着自己上次看的那一块；头一回打开是“进展”。 */
export function blockMemory() {
  const memory = new Map<string, FaContentBlock>()
  return {
    get: (roomId: string): FaContentBlock => memory.get(roomId) ?? 'progress',
    set: (roomId: string, block: FaContentBlock): void => { memory.set(roomId, block) },
  }
}

const MEMORY = blockMemory()

/** FA 工作台的主区：总助手、某个项目或某家机构。 */
export function FaWorkbenchPage({ onOpenDocument }: { onOpenDocument: OpenDocument }) {
  const { view, openProject, openInstitution } = useFaWorkbench()
  if (view.kind === 'project') {
    return (
      <ProjectWorkbench
        key={`project:${view.roomId}`}
        roomId={view.roomId}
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