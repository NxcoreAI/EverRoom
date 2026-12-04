import type { AgentActiveDocumentContext } from '@nxcore/agent-contract'
import type { FaSidebarView } from '../../../../shared/fa-workbench'
import { useLocale } from '@/i18n/LocaleContext'
import { FaGeneralFace } from '../avatar'
import { faLinkHref, faLinkTarget, faMd } from '../brief'
import { FaMarkdown } from '../thread'
import { FaChat, type FaChatAside } from './FaChat'
import { briefSourceAsides, useBriefSourceOpen } from '../meeting/briefSources'
import { projectLine } from './runContext'
import { handOffToProject, useHandOffNotes } from './handoff'
import { onlyProjectMentioned } from './pickers'
import { useFaGeneralChat, FA_GENERAL_CHAT_PAGE_LABEL } from './useFaGeneralChat'

interface HandOffTarget {
  roomId: string
  prompt: string
  activeDocument?: AgentActiveDocumentContext
}

/** 转交记录里最多写这么多个字，更长的原话后面用省略号。 */
const HANDOFF_NOTE_LIMIT = 120

/**
 * 首页的对话区。它知道全部项目，可以跨项目回答。
 * 写进某个项目的事由那个项目的助手做：这句话只提到一个项目，就转交过去并打开那个项目；
 * 助手没听清是哪个项目时，列出来让用户点，点了同样转交。
 */
export function FaGeneralChat({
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
  const { t } = useLocale()
  const { session, send } = useFaGeneralChat(projects)
  const list = projects.map(({ projectRoomId, title }) => ({ id: projectRoomId, title }))
  const notes = useHandOffNotes()
  // 会前简报的来源卡：点简报里句尾的链接图标，卡片插到这段对话里。
  const briefOpen = useBriefSourceOpen()

  const projectLink = (roomId: string) => {
    const title = list.find((project) => project.id === roomId)?.title ?? roomId
    return `[${faMd(title)}](<${faLinkHref('project', roomId)}>)`
  }
  const openProjectLink = (href: string) => {
    const target = faLinkTarget(href)
    if (target?.kind === 'project') onOpenProject(target.roomId)
  }
  const asides: FaChatAside[] = notes.map((note) => ({
    id: note.id,
    at: note.at,
    node: (
      <div className="fa-chat-handoff">
        <FaMarkdown
          markdown={note.prompt
            ? t('faWorkbench:chat.handoffNote', {
              project: projectLink(note.roomId),
              prompt: faMd(note.prompt.length > HANDOFF_NOTE_LIMIT ? `${note.prompt.slice(0, HANDOFF_NOTE_LIMIT)}…` : note.prompt),
            })
            : t('faWorkbench:chat.handoffDone', { project: projectLink(note.roomId) })}
          onLink={openProjectLink}
        />
      </div>
    ),
  }))
  // 会前简报的来源卡：插在交接卡后面，自己的那一张，不动别人的。
  asides.push(...(briefOpen ? briefSourceAsides(new Date().toISOString()) : []))

  const handOff = (target: HandOffTarget) => {
    handOffToProject(target, { notePrompt: null })
    onOpenProject(target.roomId)
  }

  const sendToAssistant = async (
    prompt: string,
    activeDocument?: AgentActiveDocumentContext,
    display?: string,
  ): Promise<string | null> => {
    // 只跟一个项目有关的事，交给那个项目的对话，并打开它。只打了项目名的话，就只是打开它。
    const only = onlyProjectMentioned(prompt, list)
    if (only) {
      const bare = prompt.replace(/\s+/gu, '') === only.title.replace(/\s+/gu, '')
      if (!bare) handOffToProject({ roomId: only.id, prompt }, { notePrompt: prompt })
      onOpenProject(only.id)
      return null
    }
    // 跨项目的事、或者没提到项目的事，首页自己答。原话后面跟上项目现状，它才答得上。
    return send(prompt, t('faWorkbench:chat.contextLead', {
      projects: projects.map((project) => projectLine(project, t)).join('\n'),
    }), activeDocument, display)
  }

  return (
    <FaChat
      title={t('faWorkbench:general.name')}
      avatar={() => <FaGeneralFace size="sm" />}
      session={session}
      send={sendToAssistant}
      roomId={null}
      pageLabel={FA_GENERAL_CHAT_PAGE_LABEL}
      roomTitle={null}
      projects={list}
      onOpenDocument={(roomId, documentId) => { onOpenDocument({ roomId, documentId }) }}
      onHandOff={handOff}
      onOpenProject={onOpenProject}
      onOpenInstitution={onOpenInstitution}
      asides={asides}
    />
  )
}
