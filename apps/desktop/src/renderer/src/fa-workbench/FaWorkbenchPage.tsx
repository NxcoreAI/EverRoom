/**
 * FA 工作台的主区：首页、某个项目，还有压在它们上面的二级页（项目里的机构跟进、机构档案、投资人档案）。
 *
 * 一摞页从底下的那一页开始：首页或某个项目。二级、三级页从右边滑上来压在它上面；
 * 右侧的对话区在每一摞里各有一份：首页那一摞是首页的对话，项目那一摞是项目的对话，
 * 二级页压上来时它那一摞照旧在右边（和原型一致：跟进页、档案页右边是同项目的对话）。
 *
 * 只有最上面那一层在屏幕里：底下那一层先按「让开」的样子画一帧，滑完就藏起来（display:none），
 * 不再盖住上面那一层的抽屉。退回去时底下那一层先从原位滑回来，再回到上面。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaChatScope, RailToggle, useFaChatOpenOfScope } from './chat/chatPanel'
import { useFaGeneralTab } from './content/general/generalState'
import { useFaProject, useFaToday, useFaWorkbench } from './FaWorkbenchContext'
import { clearFaBlockRequest, faBlockOf, faRememberBlock, useFaBlockRequest } from './content/blockRequest'
import type { FaContentBlock } from './content/FaProjectContent'
import { FaOwnershipGate } from './ownership/FaOwnershipGate'
import { useFaOwnership } from './ownership/FaOwnershipContext'
import { FaGeneralRail, FaProjectRail } from './rail/FaRail'
import { useStage, stageClass, useStageScroll, type FaStageItem } from './rail/FaStage'
import { FaFollowupPage } from './rail/FaFollowupPage'
import { FirmArchivePage, PersonArchivePage } from './content/general/FaArchives'
import { EventArchivePage } from './content/general/FaEventArchive'
import { useFaProjectList } from './content/FaProjectList'
import { FaGeneralView } from './views/FaGeneralView'
import { FaProjectView } from './views/FaProjectView'
import type { FaNoteDraft } from './chat/notes'
import './styles.css'
import './content/content-extra.css'
import './content/document.css'
import './stage.css'

type OpenDocument = (target: { roomId: string; documentId: string }) => void

/** 外壳记着的待发送批注：用户在文件的选中内容上写下的话，等下一次发消息时带给助手。 */
interface NoteDrafts {
  noteDrafts?: readonly FaNoteDraft[]
  onRemoveNoteDraft?: (id: string) => void
}

/** 窗口窄到 980 像素以下时，对话区先收起：这一摞只留一条窄边放展开按钮。 */
const NARROW = '(max-width: 980px)'

function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const query = window.matchMedia(NARROW)
    const update = (event: MediaQueryListEvent | MediaQueryList): void => { setNarrow(event.matches) }
    update(query)
    query.addEventListener('change', update)
    return () => { query.removeEventListener('change', update) }
  }, [])
  return narrow
}

/** 右侧的对话区：这一摞是项目的就跟项目的对话，是首页的就跟首页的对话。 */
function RailColumn({ roomId, onOpenProject, onOpenDocument, onOpenInstitution, noteDrafts, onRemoveNoteDraft }: {
  roomId: string | null
  onOpenProject: (roomId: string) => void
  onOpenDocument: OpenDocument
  onOpenInstitution: (roomId: string) => void
} & NoteDrafts) {
  const { sidebar } = useFaWorkbench()
  if (roomId) {
    const listed = sidebar?.projects.find((item) => item.projectRoomId === roomId)
    return listed ? (
      <FaProjectView
        listed={listed}
        project={null}
        projectError={null}
        notes={noteDrafts?.filter((note) => note.roomId === roomId)}
        onRemoveNote={onRemoveNoteDraft}
        onOpenInstitution={onOpenInstitution}
        onOpenDocument={onOpenDocument}
      />
    ) : null
  }
  if (!sidebar) return null
  return (
    <FaGeneralView
      projects={sidebar.projects}
      onOpenProject={onOpenProject}
      onOpenDocument={onOpenDocument}
      onOpenInstitution={onOpenInstitution}
    />
  )
}

/** 一级页：首页。内容区是首页那一栏，右边是首页的对话。 */
function HomeLayer({ onOpenProject, onOpenDocument, onOpenInstitution, ...noteDrafts }: {
  onOpenProject: (roomId: string) => void
  onOpenDocument: OpenDocument
  onOpenInstitution: (roomId: string) => void
} & NoteDrafts) {
  const { t } = useLocale()
  const { sidebar, sidebarError, confirmInbox } = useFaWorkbench()
  const { data: today } = useFaToday()
  return (
    <div className="fa-overlay">
      <main className="fa-main" data-layout="chat">
        {sidebarError
          ? <div className="fa-rail"><p className="fa-error">{t('faWorkbench:loadFailed', { message: sidebarError })}</p></div>
          : sidebar ? (
            <FaGeneralRail
              sidebar={sidebar}
              onOpenProject={onOpenProject}
              onOpenInstitution={onOpenInstitution}
              onOpenDocument={onOpenDocument}
              today={today}
              confirmInbox={confirmInbox}
            />
          ) : null}
      </main>
      <div className="fa-main fa-main-chat" data-layout="chat">
        <RailColumn roomId={null} onOpenProject={onOpenProject} onOpenDocument={onOpenDocument} onOpenInstitution={onOpenInstitution} {...noteDrafts} />
      </div>
    </div>
  )
}

/** 一级页：一个项目。内容区是项目那一栏，右边是项目自己的对话。 */
function ProjectLayer({ roomId, onOpenFollowup, onOpenDocument, onOpenInstitution, ...noteDrafts }: {
  roomId: string
  onOpenFollowup: (roomId: string, tracklogId: string) => void
  onOpenDocument: OpenDocument
  onOpenInstitution: (roomId: string) => void
} & NoteDrafts) {
  const { sidebar, openProject, confirmInbox } = useFaWorkbench()
  const { data: today } = useFaToday()
  const { data: project } = useFaProject(roomId)
  const requested = useFaBlockRequest()
  const [ownBlock, setOwnBlock] = useState<FaContentBlock>(() => faBlockOf(roomId))
  const block = requested?.roomId === roomId ? requested.block : ownBlock
  const change = (next: FaContentBlock): void => {
    faRememberBlock(roomId, next)
    if (requested?.roomId === roomId) clearFaBlockRequest()
    setOwnBlock(next)
  }
  const listed = sidebar?.projects.find((item) => item.projectRoomId === roomId) ?? null
  return (
    <div className="fa-overlay">
      <main className="fa-main" data-layout="chat">
        {sidebar && listed ? (
          <FaProjectRail
            project={listed}
            view={project}
            block={block}
            onBlockChange={change}
            onOpenFollowup={(tracklogId) => { onOpenFollowup(roomId, tracklogId) }}
            onOpenDocument={onOpenDocument}
            onOpenInstitution={onOpenInstitution}
            onOpenProject={openProject}
            today={today}
            confirmInbox={confirmInbox}
          />
        ) : null}
      </main>
      <div className="fa-main fa-main-chat" data-layout="chat">
        <RailColumn roomId={roomId} onOpenProject={openProject} onOpenDocument={onOpenDocument} onOpenInstitution={onOpenInstitution} {...noteDrafts} />
      </div>
    </div>
  )
}

/** 二级页那一摞：左边是这一页，右边同项目的对话（首页那一摞就是首页的对话）。 */
function OverlayPage({ page, roomId, onOpenProject, onOpenDocument, onOpenInstitution }: {
  page: ReactNode
  roomId: string | null
  onOpenProject: (roomId: string) => void
  onOpenDocument: OpenDocument
  onOpenInstitution: (roomId: string) => void
}) {
  return (
    <div className="fa-overlay">
      <main className="fa-main" data-layout="chat">{page}</main>
      <div className="fa-main fa-main-chat" data-layout="chat">
        <RailColumn roomId={roomId} onOpenProject={onOpenProject} onOpenDocument={onOpenDocument} onOpenInstitution={onOpenInstitution} />
      </div>
    </div>
  )
}

/**
 * 工作台的主区。一摞页的最下面是首页或某个项目；二级、三级页从右边滑上来。
 * Esc 退一级：抽屉自己先吃掉；已经在一级页就不动。
 */
export function FaWorkbenchPage({ onOpenDocument, onOpenSettings, ...noteDrafts }: { onOpenDocument: OpenDocument; onOpenSettings: () => void } & NoteDrafts) {
  const { view, chatRoomId, goBack, canGoBack, openInstitution, openPerson, openEvent, openFollowup, openProject } = useFaWorkbench()
  const { ownership } = useFaOwnership()
  const listed = useFaProjectList()
  const narrow = useNarrowWindow()
  const tab = useFaGeneralTab()
  // 二级页上的 Esc 退一级；抽屉里的 Esc 在捕获阶段就收住了，不会到这里。
  useEffect(() => {
    if (!canGoBack) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      goBack()
    }
    const host = typeof document !== 'undefined' && typeof document.addEventListener === 'function' ? document : null
    if (!host) return
    host.addEventListener('keydown', onKeyDown)
    return () => { host.removeEventListener('keydown', onKeyDown) }
  }, [canGoBack, goBack])

  // 这一摞怎么排：底下的那一页，再往上压二级、三级页。
  const entries: Array<{ key: string; node: ReactNode }> = []
  const rootProject = chatRoomId
  if (rootProject) {
    entries.push({
      key: `project:${rootProject}`,
      node: <ProjectLayer roomId={rootProject} onOpenFollowup={openFollowup} onOpenDocument={onOpenDocument} onOpenInstitution={openInstitution} {...noteDrafts} />,
    })
  } else {
    entries.push({
      key: 'general',
      node: <HomeLayer onOpenProject={openProject} onOpenDocument={onOpenDocument} onOpenInstitution={openInstitution} {...noteDrafts} />,
    })
  }
  const overlayProps = { roomId: rootProject, onOpenProject: openProject, onOpenDocument, onOpenInstitution: openInstitution }
  if (view.kind === 'project' && view.followup) {
    entries.push({
      key: `followup:${view.roomId}:${view.followup}`,
      node: (
        <OverlayPage {...overlayProps} page={(
          <FaFollowupPage roomId={view.roomId} tracklogId={view.followup} onOpenInstitution={openInstitution} onOpenPerson={openPerson} />
        )} />
      ),
    })
  }
  if (view.kind === 'institution') {
    entries.push({
      key: `institution:${view.roomId}`,
      node: (
        <OverlayPage {...overlayProps} page={(
          <FirmArchivePage roomId={view.roomId} projectTitle={rootProject && entries.length > 1 ? listed.find((entry) => entry.roomId === rootProject)?.title ?? null : null} />
        )} />
      ),
    })
  }
  if (view.kind === 'person') {
    entries.push({
      key: `person:${view.personId}`,
      node: <OverlayPage {...overlayProps} page={<PersonArchivePage personId={view.personId} />} />,
    })
  }
  if (view.kind === 'event') {
    entries.push({
      key: `event:${view.eventId}`,
      node: <OverlayPage {...overlayProps} page={<EventArchivePage eventId={view.eventId} />} />,
    })
  }
  // 右侧的对话区收放：这一摞里每一层右边都有一份，收起时整块让开、只在最右边留一条放展开按钮。
  // 开合按页记（首页各页签、每个项目、每个二级页各一份），记号就是最上面那层页的名字。
  // 骨架自己按记号取开合（它读不到自己发的 Context），记号再发给下面各层。
  const topEntry = entries[entries.length - 1]!
  const chatScope = topEntry.key === 'general' ? `general:${tab}` : topEntry.key
  const { open: chatOpen } = useFaChatOpenOfScope(chatScope)
  if (ownership && !ownership.canUse) return <FaOwnershipGate ownership={ownership} onOpenSettings={onOpenSettings} />
  return (
    <FaChatScope scope={chatScope}>
      <div className="fa-wb" data-content="true" data-chat={chatOpen && !narrow ? 'open' : 'closed'}>
        <StageView entries={entries} generalTab={tab} narrow={narrow} />
        <div className="fa-chat-toggle"><RailToggle /></div>
      </div>
    </FaChatScope>
  )
}

/** 画这一摞。单独成一个组件，是因为 useStage 记着上一摞和这一摞的差别。
 *  每一层按自己那一页记住的开合来画（data-chat）：换层时滑走的旧层保持原样，
 *  不会忽然按新一页的开关重画一帧（切项目时对话栏一闪的根因）。 */
function StageView({ entries, generalTab, narrow }: { entries: Array<{ key: string; node: ReactNode }>; generalTab: string; narrow: boolean }) {
  const items = useStage(entries)
  const topKey = entries[entries.length - 1]?.key
  return (
    <div className="fa-stage" data-depth={entries.length}>
      {items.map((item) => (
        <StageLayer
          key={item.key}
          item={item}
          top={item.key === topKey}
          scope={item.key === 'general' ? `general:${generalTab}` : item.key}
          narrow={narrow}
        />
      ))}
    </div>
  )
}

/** 一层的壳：滚动位置按 key 记着；被压住的那一层从读屏和 Tab 里让开。 */
function StageLayer({ item, top, scope, narrow }: { item: FaStageItem; top: boolean; scope: string; narrow: boolean }) {
  const scrollRef = useStageScroll(item.key)
  const { open } = useFaChatOpenOfScope(scope)
  return (
    <section
      className={stageClass(item, top)}
      data-stage-key={item.key}
      data-chat={open && !narrow ? 'open' : 'closed'}
      data-phase-gone={item.phase === 'gone' ? 'true' : undefined}
      aria-hidden={top ? undefined : true}
      ref={scrollRef as unknown as React.RefObject<HTMLElement>}
    >
      {item.node}
    </section>
  )
}
