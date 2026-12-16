import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentEventFrame, RoomDocument } from '@nxcore/agent-contract'

import { showToast } from '@/state/toast'
import { tiptapToMarkdown } from './tiptapMarkdown'

/**
 * 文件库里那些不是本地文件库编号的条目（旧系统迁来的记录、消息里 @ 到的路径）：
 * 交给系统应用按本地文件库编号打开；打不开就如实提示，不当成功。
 */
export function openLibraryFile(fileId: string, originalName?: string): void {
  void window.nxcore?.files?.openOriginal(fileId, originalName, undefined, { external: true }).catch((error: unknown) => {
    showToast({
      title: '打不开这份文件',
      message: error instanceof Error ? error.message : String(error),
    })
  })
}

/** 阅读页取一篇文档的内容：一次取回标题和正文，换了文档就重取。 */
export function useDocumentSnapshot(roomId: string, documentId: string): {
  document: RoomDocument | null
  markdown: string
  error: string | null
  loading: boolean
} {
  const [document, setDocument] = useState<RoomDocument | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const requestRef = useRef(0)

  const load = useCallback(() => {
    const documents = window.nxcore?.documents
    if (!documents) {
      setError('文档阅读页只在桌面应用里可用。')
      setLoading(false)
      return
    }
    const request = ++requestRef.current
    setLoading(true)
    setError(null)
    void documents.get(documentId).then(
      (doc) => {
        if (requestRef.current !== request) return
        if (!doc || doc.roomId !== roomId) {
          setDocument(null)
          setError('这篇文档已经不在这个项目里了。')
        } else {
          setDocument(doc)
        }
        setLoading(false)
      },
      (reason: unknown) => {
        if (requestRef.current !== request) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      },
    )
  }, [documentId, roomId])

  useEffect(() => {
    setDocument(null)
    load()
    return () => { requestRef.current += 1 }
  }, [load])

  // 文档被助手改动过（改了文、版本变了）：重新取一次，阅读页跟着变。
  useEffect(() => {
    const subscribe = window.nxcore?.documents?.subscribe
    const off = window.nxcore?.documents?.onEvent
    if (!subscribe || !off) return undefined
    void subscribe(roomId)
    const unsubscribe = off((frame: DocumentEventFrame) => {
      const event = frame?.event
      if (!event || event.documentId !== documentId) return
      if (event.type === 'document.changed' || event.type === 'document.deleted') load()
    })
    return () => {
      unsubscribe?.()
      void window.nxcore?.documents?.unsubscribe(roomId)
    }
  }, [documentId, roomId, load])

  return { document, markdown: document ? tiptapToMarkdown(document.contentJson) : '', error, loading }
}