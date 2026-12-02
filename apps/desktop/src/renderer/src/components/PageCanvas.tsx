import { lazy, Suspense } from 'react'
import { FilePenLine } from 'lucide-react'

import type { OfficePreviewTab } from '../../../shared/sources'
import type { PageId } from '@/data/navigation'
import type { ContextRoomWorkspaceTab } from './context-room/contextRoomTabs'
import { ContextRoomHomeSkeleton } from './context-room/ContextRoomHomeSkeleton'
import { DiaryPageSkeleton } from './diary/DiaryPageSkeleton'
import { DocsPage } from './pages/DocsPage'
import { FilesPage } from './pages/FilesPage'
import { FaWorkbenchPage } from '@/fa-workbench/FaWorkbenchPage'
import type { FaNoteDraft } from '@/fa-workbench/chat/notes'
import { InspirationPage } from './pages/InspirationPage'
import { MemoryPage } from './pages/MemoryPage'
import { SettingsPage } from './pages/SettingsPage'
import { SourcesPage } from './pages/SourcesPage'
import { WikiPage } from './pages/WikiPage'
import { AgentStatusPage } from './pages/AgentStatusPage'
import { AgentSchedulesPage } from './pages/AgentSchedulesPage'
import { AgentConnectionsPage } from './pages/AgentConnectionsPage'
import { useLocale } from '@/i18n/LocaleContext'

const ContextRoomPage = lazy(() =>
  import('./context-room/ContextRoomPage').then((module) => ({ default: module.ContextRoomPage })),
)
const DiaryPage = lazy(() =>
  import('./diary/DiaryPage').then((module) => ({ default: module.DiaryPage })),
)
const RealityPage = lazy(() =>
  import('./reality/RealityPage').then((module) => ({ default: module.RealityPage })),
)

export function PageCanvas({
  page,
  activeContextRoomId,
  agentDocumentFocus,
  contextRoomHomeRequest,
  onContextRoomDetailFocusChange,
  onContextRoomOpenTab,
  onContextRoomRoomsChange,
  onContextRoomShowHome,
  onNavigate,
  onFocusAgent,
  onOpenDocument,
  onOpenRoom,
  onOpenOfficePreview,
  memoryFocusId,
  agentFileFocus,
  onStartFullOnboarding,
  noteDrafts,
  onRemoveNoteDraft,
}: {
  page: PageId
  activeContextRoomId: string | null
  agentDocumentFocus: {
    roomId: string
    documentId: string
    blockId?: string | null
    requestId: number
  } | null
  contextRoomHomeRequest: number
  onContextRoomDetailFocusChange: (focused: boolean) => void
  onContextRoomOpenTab: (room: ContextRoomWorkspaceTab) => void
  onContextRoomRoomsChange: (rooms: ContextRoomWorkspaceTab[]) => void
  onContextRoomShowHome: () => void
  onNavigate: (page: PageId) => void
  onFocusAgent: () => void
  onOpenDocument: (target: { roomId: string; documentId: string; blockId?: string | null }) => void
  onOpenRoom: (roomId: string) => void
  onOpenOfficePreview: (tab: OfficePreviewTab) => void
  memoryFocusId?: string | null
  agentFileFocus?: { fileId: string; requestId: number } | null
  onStartFullOnboarding?: () => void
  /** 外壳记着的待发送批注：项目页的对话区发下一条消息时，带上属于这个项目的那些。 */
  noteDrafts?: readonly FaNoteDraft[]
  onRemoveNoteDraft?: (id: string) => void
}) {
  const { t } = useLocale()
  let content = null
  // "首页"这个页面编号在 FA 版放工作台（总助手、项目、机构）。
  if (page === 'home') {
    content = <FaWorkbenchPage onOpenDocument={onOpenDocument} onOpenSettings={() => onNavigate('settings')} noteDrafts={noteDrafts} onRemoveNoteDraft={onRemoveNoteDraft} />
  }
  if (page === 'office') content = <AgentStatusPage />
  if (page === 'office-document') {
    // 页体不承载内容：Office 文档由主进程 WebContentsView 叠在 workspace-main 上显示
    //（App 依 activeOfficeInstanceId 挂载）；PageCanvas 拿不到实例状态，所以只留兜底空态，
    // 不硬编码「正在加载」假装进度。原生视图未就绪时给一条回文稿页重开的出口。
    content = (
      <div className="page">
        <div className="doc-empty">
          <FilePenLine aria-hidden="true" strokeWidth={1.6} />
          <strong>{t('surface:pageCanvas.officePreviewTitle')}</strong>
          <small>{t('surface:pageCanvas.officePreviewHint')}</small>
          <button type="button" className="primary-button" onClick={() => onNavigate('docs')}>
            {t('surface:pageCanvas.reopenFromDocuments')}
          </button>
        </div>
      </div>
    )
  }
  if (page === 'schedules') content = <AgentSchedulesPage />
  if (page === 'agent-connections') content = <AgentConnectionsPage />
  if (page === 'rooms') {
    content = (
      <Suspense fallback={<ContextRoomHomeSkeleton />}>
        <ContextRoomPage
          activeRoomId={activeContextRoomId}
          focusedDocumentId={agentDocumentFocus?.roomId === activeContextRoomId
            ? agentDocumentFocus.documentId
            : null}
          focusedBlockId={agentDocumentFocus?.roomId === activeContextRoomId
            ? agentDocumentFocus.blockId ?? null
            : null}
          documentFocusRequestId={agentDocumentFocus?.roomId === activeContextRoomId
            ? agentDocumentFocus.requestId
            : null}
          homeRequest={contextRoomHomeRequest}
          onDetailFocusChange={onContextRoomDetailFocusChange}
          onOpenRoomTab={onContextRoomOpenTab}
          onRoomsChange={onContextRoomRoomsChange}
          onShowHome={onContextRoomShowHome}
          onFocusAgent={onFocusAgent}
        />
      </Suspense>
    )
  }
  if (page === 'docs') content = <DocsPage onNavigate={onNavigate} onOpenDocument={onOpenDocument} onOpenOfficePreview={onOpenOfficePreview} onOpenRoom={onOpenRoom} />
  if (page === 'sources') content = <SourcesPage />
  if (page === 'files') content = <FilesPage onNavigate={onNavigate} onOpenOfficePreview={onOpenOfficePreview} focusRequest={agentFileFocus} />
  if (page === 'inspiration') content = <InspirationPage />
  if (page === 'memory') content = <MemoryPage focusAtomicId={memoryFocusId} />
  if (page === 'wiki') content = <WikiPage />
  if (page === 'diary') {
    content = (
      <Suspense fallback={<DiaryPageSkeleton />}>
        <DiaryPage
          onNavigate={onNavigate}
          onOpenDocument={onOpenDocument}
          onFocusRealityEvent={(eventId) => window.dispatchEvent(new CustomEvent('nxcore:reality:focus-event', { detail: { eventId } }))}
        />
      </Suspense>
    )
  }
  if (page === 'settings') content = <SettingsPage onStartFullOnboarding={onStartFullOnboarding} />
  return (
    <>
      <div
        className="reality-page-host workspace-page-transition"
        data-page="recording"
        hidden={page !== 'recording'}
      >
        <Suspense fallback={<div className="page"><div className="evidence-viewer-state">{t('surface:pageCanvas.loadingPerception')}</div></div>}>
          <RealityPage onOpenSettings={() => onNavigate('settings')} />
        </Suspense>
      </div>
      {page === 'recording' ? null : (
        <div key={page} className="workspace-page-transition" data-page={page}>
          {content}
        </div>
      )}
    </>
  )
}
