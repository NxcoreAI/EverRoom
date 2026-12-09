import { useEffect, useRef } from 'react'
import { ArrowLeft, LoaderCircle } from 'lucide-react'

import { useLocale } from '@/i18n/LocaleContext'
import { MarkdownBody } from './MarkdownBody'
import { useDocumentSnapshot } from './libraryFile'
import './reader.css'

/**
 * 文档阅读页：工作台里的云文档（资料清单、对话产物、搜索结果）在这里铺满主区打开。
 * 上面一条返回，回车和 Esc 都能回工作台；正文只读，改动由助手做。
 */
export function OpenDocumentView({ roomId, documentId, onBack }: {
  roomId: string
  documentId: string
  onBack: () => void
}) {
  const { t } = useLocale()
  const { document, markdown, error, loading } = useDocumentSnapshot(roomId, documentId)
  const backRef = useRef<HTMLButtonElement>(null)
  const title = document?.title ?? ''

  useEffect(() => { backRef.current?.focus() }, [])

  return (
    <div className="fa-reader">
      <div className="fa-mt-reader">
        <button ref={backRef} type="button" className="fa-mt-back" onClick={onBack}>
          <ArrowLeft size={15} strokeWidth={1.9} aria-hidden="true" />
          <span>{t('faWorkbench:mtg.back')}</span>
        </button>
      </div>
      {loading ? (
        <p className="fa-reader-note" role="status">
          <LoaderCircle className="is-spinning" size={15} strokeWidth={1.8} aria-hidden="true" />
          {t('surface:wiki.loading')}
        </p>
      ) : error ? (
        <p className="fa-reader-note" role="alert">{error}</p>
      ) : document ? (
        <>
          <h1 className="fa-reader-title">{title}</h1>
          <article className="fa-reader-body">
            {markdown.trim()
              ? <MarkdownBody markdown={markdown} />
              : <p className="fa-empty">{t('surface:wiki.noSelection')}</p>}
          </article>
        </>
      ) : null}
    </div>
  )
}