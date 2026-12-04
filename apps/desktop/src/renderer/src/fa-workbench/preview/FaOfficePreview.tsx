import { ArrowLeft } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { releaseEmbeddedOffice, setEmbeddedOffice } from '@/components/context-room/ported/embeddedOffice'
import { attachOfficeViewport, type OfficeViewportAttachment } from '@/components/context-room/ported/officeViewport'
import './preview.css'

type Failure =
  | { code: 'external' }
  | { code: 'error'; message: string }

/** 这三种格式用可编辑的方式打开，保存走现成的版本链；其余格式只读。 */
const EDITABLE = /\.(docx|pptx|xlsx)$/i

/**
 * 内容区里的原位预览。真正的文档是主进程的 WebContentsView，叠在宿主 div 上；
 * 这里只有悬浮的返回按钮和宿主，打开失败时如实显示原因。
 * 预览默认走极简模式：编辑器自己的操作栏（Ribbon、状态栏等）收起来，只留正文。
 */
export function FaOfficePreview({
  fileId,
  originalName,
  roomId,
  documentId,
  onBack,
}: {
  /** 本地文件库的编号；没有（旧系统迁来的记录只有云端路径）时先按 documentId 从云端取。 */
  fileId: string
  originalName: string
  roomId: string
  /** 项目文件记录的编号：本地文件库里没有原件时，按它去云端取。 */
  documentId?: string
  onBack: () => void
}) {
  const { t } = useLocale()
  const backRef = useRef<HTMLButtonElement>(null)
  const sectionRef = useRef<HTMLElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  // 桌面通道在应用启动后就固定了：挂载时看一次。文件交给预览、Office 视口管矩形，两个都要有。
  // （给不给预览窗口发消息由主进程按窗口身份校验，这里只负责有通道可用。）
  const [bridge] = useState(() => (window.nxcore?.files && window.nxcore?.office ? window.nxcore : null))
  const bridgeMissing = bridge === null
  // 失败原因跟着出问题的那个文件存：换一个文件，上一次的原因自然不显示。
  const [failure, setFailure] = useState<{ fileId: string; item: Failure } | null>(null)
  // 原生预览真的显示出来以后，左上角的返回交给主进程的小窗画（它盖在原生视图之上）；
  // 收起来时晚一步才当没开：小窗的展开和隐藏交给 React，预览被关掉时它得先跟着收。
  const [floating, setFloating] = useState(false)
  const [floatingShowing, setFloatingShowing] = useState(false)
  const shownFailure: Failure | { code: 'bridge' } | null = bridgeMissing
    ? { code: 'bridge' }
    : failure?.fileId === fileId ? failure.item : null

  useEffect(() => {
    // 清单让位给预览以后，焦点跟着走到预览上：Esc 能直接收回清单。
    // 返回按钮在原生预览出来以后搬进主进程的小窗，网页里的按钮这时看不见，不当焦点目标。
    if (backRef.current) backRef.current.focus()
    else sectionRef.current?.focus()
  }, [])

  useEffect(() => {
    const host = hostRef.current
    const files = bridge?.files
    const office = bridge?.office
    if (!bridge || !files || !office || !host) return
    let disposed = false
    let registered = false
    let attachment: OfficeViewportAttachment | null = null
    /* 本地没有这份原件（地址不是本地文件库的条目）、又知道是哪条记录时，先从云端取回原件。 */
    const resolveLocal = async (): Promise<string> => {
      if (!documentId || /^file-[0-9a-f-]{12,}$/u.test(fileId)) return fileId
      const entry = await files.get(fileId).catch(() => null)
      if (entry) return fileId
      const sync = bridge?.faSync
      if (!sync?.materializeDocument) return fileId
      const local = await sync.materializeDocument(documentId, roomId)
      return local.fileId
    }
    void resolveLocal()
      .then((local) => {
        if (disposed) return null
        // 极简模式：发出打开请求之前先把实例切到只留正文的样子。
        // 新开的实例会带着这个状态建视图；复用已经开着的实例也当场切过去。
        office.setChromeHidden?.(local, true)
        return files.openOriginal(
          local,
          originalName,
          undefined,
          EDITABLE.test(originalName) ? { editable: true, roomId } : undefined,
        )
      })
      .then((result) => {
        if (disposed || !result) return
        // 内置预览打不开时，主进程已经把原件交给系统应用：如实说明，不冒充预览成功。
        if (result?.openedWith !== 'office') {
          setFailure({ fileId, item: { code: 'external' } })
          return
        }
        registered = true
        setEmbeddedOffice({ roomId, fileId, instanceId: result.instanceId })
        setFloating(true)
        attachment = attachOfficeViewport(host)
      })
      .catch((error: unknown) => {
        if (disposed) return
        setFailure({ fileId, item: { code: 'error', message: error instanceof Error ? error.message : String(error) } })
      })
    return () => {
      disposed = true
      // 先上报零尺寸当帧隐藏原生视图，再让出激活权：外壳那边的仲裁慢一步到达。
      attachment?.detach()
      if (registered) releaseEmbeddedOffice(fileId)
    }
  }, [fileId, originalName, roomId, documentId, bridge])

  // 原生视图显示出来以后，把返回按钮摆到它的左上角：原生视图画在网页之上，
  // 网页里画的按钮看不见，所以按钮是一个单独的小窗，按宿主的位置对齐；右下角留 12 像素，跟着内容区走。
  // 触发条件就是显隐本身；关掉时要等这一帧过去再收起，所以单独记一份。
  useEffect(() => {
    if (floating) {
      setFloatingShowing(true) // eslint-disable-line react-hooks/set-state-in-effect -- 跟的是显隐本身
      return undefined
    }
    const timer = setTimeout(() => { setFloatingShowing(false) }, 0)
    return () => { clearTimeout(timer) }
  }, [floating])

  useEffect(() => {
    const host = hostRef.current
    const office = bridge?.office
    if (!floatingShowing || shownFailure !== null || !office?.showFloatBack || !host) return
    const place = (): void => {
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      office.showFloatBack({ x: rect.left + 12, y: rect.top + 12, width: 32, height: 32 })
    }
    place()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null
    observer?.observe(host)
    window.addEventListener('resize', place)
    // 祖先滚动只会移动矩形、不改尺寸：捕获阶段一并重报。
    window.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      office.hideFloatBack?.()
    }
  }, [floatingShowing, shownFailure, bridge])

  // 悬浮按钮窗里按了返回：和点网页里的返回一样，收起预览。
  useEffect(() => {
    if (!floatingShowing) return undefined
    return bridge?.office?.onFloatBackClose?.(() => { onBack() })
  }, [floatingShowing, bridge, onBack])

  const failureText = (item: NonNullable<typeof shownFailure>): string => {
    if (item.code === 'bridge') return t('faWorkbench:preview.unavailable')
    if (item.code === 'external') return t('faWorkbench:preview.fellBack')
    return item.message ? t('faWorkbench:preview.failed', { message: item.message }) : t('faWorkbench:preview.failedPlain')
  }

  const openWithSystemApp = () => {
    // 只传编号：主进程直接用系统应用打开，不走内置预览。
    bridge?.files?.openOriginal(fileId).catch((error: unknown) => {
      setFailure({ fileId, item: { code: 'error', message: error instanceof Error ? error.message : String(error) } })
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    onBack()
  }

  /* 悬浮的返回按钮：原生视图画在网页之上，它要盖在预览顶上，就不能被别的元素挡住。 */
  const backButton = (className: string) => (
    <button
      ref={backRef}
      type="button"
      className={className}
      aria-label={t('faWorkbench:preview.back')}
      title={t('faWorkbench:preview.back')}
      onClick={onBack}
    >
      <ArrowLeft strokeWidth={1.8} aria-hidden="true" />
    </button>
  )

  return (
    <section ref={sectionRef} className="fa-preview" aria-label={originalName} tabIndex={-1} onKeyDown={onKeyDown}>
      {shownFailure ? (
        <>
          <div className="fa-preview-bar">
            {backButton('fa-icon-btn')}
            <span className="fa-preview-name" title={originalName}>{originalName}</span>
          </div>
          <div className="fa-preview-failed" role="alert">
            <p>{failureText(shownFailure)}</p>
            {shownFailure.code !== 'bridge' ? (
              <button type="button" className="fa-preview-btn" onClick={openWithSystemApp}>
                {t('faWorkbench:preview.openWithSystemApp')}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      {/* 宿主一直挂着：失败时只是藏起来，引用不丢。原生预览出来以后，按钮交给主进程的小窗画。 */}
      <div
        ref={hostRef}
        className="fa-preview-host"
        data-office-file-id={fileId}
        hidden={shownFailure !== null}
      >
        {shownFailure || floating ? null : backButton('fa-preview-back')}
      </div>
    </section>
  )
}
