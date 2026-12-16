import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import type { AgentNotificationTarget } from '../../shared/notifications'

import { AppErrorToast } from '@/components/AppErrorToast'
import { AppToast } from '@/components/AppToast'
import { RemoteAgentNotificationView } from '@/components/RemoteAgentNotificationView'
import { useFaOwnership } from '@/fa-workbench/ownership/FaOwnershipContext'
import { FaSidebar } from '@/fa-workbench/FaSidebar'
import { FaDialogs } from '@/fa-workbench/dialogs/FaDialogs'
import { openFaDialog } from '@/fa-workbench/dialogs/store'
import { FaWorkbenchPage } from '@/fa-workbench/FaWorkbenchPage'
import { FaWorkbenchProvider } from '@/fa-workbench/FaWorkbenchContext'
import { OnboardingFlowChrome, type OnboardingFlowStage } from '@/fa-workbench/home/OnboardingFlowChrome'
import { RuntimeConfigGate } from '@/fa-workbench/home/RuntimeConfigGate'
import { OpenDocumentView } from '@/fa-workbench/preview/OpenDocumentView'
import { openLibraryFile } from '@/fa-workbench/preview/libraryFile'
import { takeOverOfficeAsk } from '@/fa-workbench/preview/officeAsk'
import { SearchPalette } from '@/fa-workbench/search/FaSearchPalette'
import { showToast } from '@/state/toast'

const NAV_WIDTH_STORAGE_KEY = 'nxcore-ce:fa-nav-width:v1'
const NAV_WIDTH_DEFAULT = 232
const NAV_WIDTH_MIN = 200
const NAV_WIDTH_MAX = 340

function readStoredNavWidth(): number {
  try {
    const stored = Number(localStorage.getItem(NAV_WIDTH_STORAGE_KEY))
    if (!Number.isFinite(stored) || stored < NAV_WIDTH_MIN) return NAV_WIDTH_DEFAULT
    return Math.min(stored, NAV_WIDTH_MAX)
  } catch {
    return NAV_WIDTH_DEFAULT
  }
}

function detectMacDesktop(): boolean {
  const isElectron = Boolean(window.nxcore) || navigator.userAgent.includes('Electron')
  const isMac =
    window.nxcore?.platform === 'darwin' ||
    navigator.platform.startsWith('Mac') ||
    navigator.userAgent.includes('Macintosh')
  return isElectron && isMac
}

function logOnboarding(event: string, details: Record<string, unknown> = {}) {
  console.info(`[onboarding] ${event}`, details)
}

interface DocumentViewTarget {
  roomId: string
  documentId: string
}

/**
 * 应用外壳。Perago 只有工作台这一页：左边名单、中间内容区、右边对话区由 FaWorkbenchPage 自己排。
 * 设置、连接应用是弹窗；文件在内容区原位预览；文档阅读页铺满主区。
 *
 * 旧版的顶栏页面标签、整页的文稿库/文件库/记忆/Wiki/日记/办公室/定时任务/Agent 连接、
 * 全部 Room 页和右侧常驻对话栏都已删除，不再有任何入口。
 */
export function App() {
  const [navCollapsed, setNavCollapsed] = useState(false)
  const [navWidth] = useState(readStoredNavWidth)
  const [documentView, setDocumentView] = useState<DocumentViewTarget | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [remoteNotificationTarget, setRemoteNotificationTarget] = useState<AgentNotificationTarget | null>(null)
  const isMacDesktop = detectMacDesktop()
  // 阅读页开着时，“打开文件”这类请求不再交给项目内容区。
  const activePageRef = useRef<'home' | 'office-document'>('home')
  activePageRef.current = documentView ? 'office-document' : 'home'
  const { ownership } = useFaOwnership()
  const faLocked = ownership !== null && !ownership.canUse
  const lockedRef = useRef(faLocked)
  lockedRef.current = faLocked

  // 引导流程的状态（首次使用的各道闸门）。日常使用都停在 idle。
  const [fullOnboardingStage, setFullOnboardingStage] = useState<OnboardingFlowStage>('idle')
  const [completedOnboardingStages, setCompletedOnboardingStages] = useState<Set<'folder' | 'microphone' | 'screen' | 'memory' | 'agents' | 'room'>>(() => new Set())

  useEffect(() => {
    document.documentElement.dataset.theme = 'nxcore'
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(NAV_WIDTH_STORAGE_KEY, String(navWidth))
    } catch {
      // 宽度记不住不影响使用。
    }
  }, [navWidth])

  // 名单一栏：用户收起时留一条窄栏，只留图标。
  const faNavMode = navCollapsed ? 'rail' : 'full'

  // 设置和连接应用是弹窗；其余页面已经删除，统一的“换页”就是回到工作台。
  const navigate = useCallback(() => {
    setDocumentView(null)
  }, [])

  const openSettings = useCallback(() => {
    if (!lockedRef.current) openFaDialog('settings')
  }, [])
  const openConnect = useCallback(() => {
    if (!lockedRef.current) openFaDialog('connect')
  }, [])

  // ⌘K / Ctrl+K：打开工作台搜索。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 阅读页开着时按 Esc 回到工作台（阅读页里更上层的抽屉先吃掉 Esc）。
  useEffect(() => {
    if (!documentView) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setDocumentView(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [documentView])

  const openDocument = useCallback((target: DocumentViewTarget) => {
    setSearchOpen(false)
    setDocumentView({ roomId: target.roomId, documentId: target.documentId })
  }, [])

  // 文件打开：默认直接使用系统默认的文件预览器/应用打开。
  // 若是只有云端记录的项目文件（非本地 file-...），先物化到本地文件库再打开。
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ fileId: string; originalName: string; documentId?: string; roomId?: string }>).detail
      if (!detail?.fileId) return
      const run = async (): Promise<void> => {
        const files = window.nxcore?.files
        if (!files) return
        let localFileId = detail.fileId
        if (detail.documentId && !/^file-[0-9a-f-]{12,}$/u.test(localFileId)) {
          const entry = await files.get(localFileId).catch(() => null)
          if (!entry && detail.roomId && window.nxcore?.faSync?.materializeDocument) {
            const local = await window.nxcore.faSync.materializeDocument(detail.documentId, detail.roomId)
            localFileId = local.fileId
          }
        }
        await files.openOriginal(localFileId, detail.originalName, undefined, { external: true })
      }
      void run().catch((error: unknown) => {
        console.error('Failed to open the file with the system app.', error)
        showToast({
          title: '打不开这份文件',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    }
    window.addEventListener('nxcore:office:open', open as EventListener)
    return () => window.removeEventListener('nxcore:office:open', open as EventListener)
  }, [])

  useEffect(() => {
    const subscribe = window.nxcore?.office?.onAgentAsk
    if (!subscribe) return undefined
    return subscribe((payload) => {
      takeOverOfficeAsk(activePageRef.current, payload)
    })
  }, [])

  // 本机通知点的目标：别的设备发来的在这里只说明；本机的回到对应项目的对话。
  useEffect(() => window.nxcore?.notifications.onOpenTarget((target) => {
    void window.nxcore?.account.status({ quiet: true }).then((account) => {
      if (account.device?.id !== target.sourceDeviceId) {
        setRemoteNotificationTarget(target)
        return
      }
      setRemoteNotificationTarget(null)
      if (target.roomId) window.dispatchEvent(new CustomEvent('fa:session:open', { detail: target }))
    }).catch(() => setRemoteNotificationTarget(target))
  }), [])

  // ---- 引导的状态机（照原样保留；日常使用不会启动） ----
  const switchOnboardingStage = useCallback((stage: OnboardingFlowStage) => {
    logOnboarding('stage-change-request', { from: fullOnboardingStage, to: stage })
    if (stage === 'idle') return
    setFullOnboardingStage(stage)
  }, [fullOnboardingStage])

  return (
    // 启动闸门（最外层）：没配好 AI runtime 时先登录或手动配置，通过才进入工作台。
    <RuntimeConfigGate>
      <OnboardingFlowChrome stage={fullOnboardingStage} completedStages={completedOnboardingStages} onStageChange={switchOnboardingStage}>
        <FaWorkbenchProvider activePage={documentView ? 'office-document' : 'home'}>
          <div
            className="app-shell"
            data-shell="fa"
            data-fa-bare="true"
            data-fa-nav={faNavMode}
            data-nav-collapsed={String(navCollapsed)}
            data-mac-desktop={String(isMacDesktop)}
            data-document-open={String(documentView !== null)}
            style={{ '--fa-nav-width': `${String(navWidth)}px` } as CSSProperties}
          >
            <FaSidebar
              activePage={documentView ? 'office-document' : 'home'}
              onNavigate={navigate}
              navMode={faNavMode}
              onToggleNav={() => setNavCollapsed((value) => !value)}
              onOpenSearch={() => setSearchOpen(true)}
              onOpenSettings={openSettings}
              onOpenConnect={openConnect}
            />
            <main className="workspace-main">
              {documentView ? (
                <OpenDocumentView
                  roomId={documentView.roomId}
                  documentId={documentView.documentId}
                  onBack={() => setDocumentView(null)}
                />
              ) : (
                <FaWorkbenchPage onOpenDocument={openDocument} onOpenSettings={openSettings} />
              )}
            </main>
            <FaDialogs />
            <SearchPalette
              open={searchOpen && !faLocked}
              onClose={() => setSearchOpen(false)}
              onOpenDocument={openDocument}
              onOpenFile={openLibraryFile}
            />
            <AppToast />
            <AppErrorToast />
            {remoteNotificationTarget ? (
              <RemoteAgentNotificationView target={remoteNotificationTarget} onClose={() => setRemoteNotificationTarget(null)} />
            ) : null}
          </div>
        </FaWorkbenchProvider>
      </OnboardingFlowChrome>
    </RuntimeConfigGate>
  )
}