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
 * 这里只有返回、文件名和宿主，打开失败时如实显示原因。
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
  const hostRef = useRef<HTMLDivElement>(null)
  // 桌面通道在应用启动后就固定了：预览服务在不在，挂载时看一次就够。
  const [bridgeMissing] = useState(() => !window.nxcore?.files || !window.nxcore?.office)
  // 失败原因跟着出问题的那个文件存：换一个文件，上一次的原因自然不显示。
  const [failure, setFailure] = useState<{ fileId: string; item: Failure } | null>(null)
  const shownFailure: Failure | { code: 'bridge' } | null = bridgeMissing
    ? { code: 'bridge' }
    : failure?.fileId === fileId ? failure.item : null

  useEffect(() => {
    // 清单让位给预览以后，焦点跟着走到返回按钮上。
    backRef.current?.focus()
  }, [])

  useEffect(() => {
    const host = hostRef.current
    const files = window.nxcore?.files
    if (bridgeMissing || !files || !host) return
    let disposed = false
    let registered = false
    let attachment: OfficeViewportAttachment | null = null
    /* 本地没有这份原件（地址不是本地文件库的条目）、又知道是哪条记录时，先从云端取回原件。 */
    const resolveLocal = async (): Promise<string> => {
      if (!documentId || /^file-[0-9a-f-]{12,}$/u.test(fileId)) return fileId
      const entry = await files.get(fileId).catch(() => null)
      if (entry) return fileId
      const sync = window.nxcore?.faSync
      if (!sync?.materializeDocument) return fileId
      const local = await sync.materializeDocument(documentId, roomId)
      return local.fileId
    }
    void resolveLocal()
      .then((local) => {
        if (disposed) return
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
  }, [fileId, originalName, roomId, documentId, bridgeMissing])

  const failureText = (item: NonNullable<typeof shownFailure>): string => {
    if (item.code === 'bridge') return t('faWorkbench:preview.unavailable')
    if (item.code === 'external') return t('faWorkbench:preview.fellBack')
    return item.message ? t('faWorkbench:preview.failed', { message: item.message }) : t('faWorkbench:preview.failedPlain')
  }

  const openWithSystemApp = () => {
    // 只传编号：主进程直接用系统应用打开，不走内置预览。
    window.nxcore?.files?.openOriginal(fileId).catch((error: unknown) => {
      setFailure({ fileId, item: { code: 'error', message: error instanceof Error ? error.message : String(error) } })
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    onBack()
  }

  return (
    <section className="fa-preview" aria-label={originalName}>
      <div className="fa-preview-bar" onKeyDown={onKeyDown}>
        <button
          ref={backRef}
          type="button"
          className="fa-icon-btn"
          aria-label={t('faWorkbench:preview.back')}
          onClick={onBack}
        >
          <ArrowLeft strokeWidth={1.8} aria-hidden="true" />
        </button>
        <span className="fa-preview-name" title={originalName}>{originalName}</span>
      </div>
      {shownFailure ? (
        <div className="fa-preview-failed" role="alert">
          <p>{failureText(shownFailure)}</p>
          {shownFailure.code !== 'bridge' ? (
            <button type="button" className="fa-preview-btn" onClick={openWithSystemApp}>
              {t('faWorkbench:preview.openWithSystemApp')}
            </button>
          ) : null}
        </div>
      ) : null}
      {/* 宿主一直挂着：失败时只是藏起来，引用不丢。 */}
      <div
        ref={hostRef}
        className="fa-preview-host"
        data-office-file-id={fileId}
        hidden={shownFailure !== null}
      />
    </section>
  )
}
