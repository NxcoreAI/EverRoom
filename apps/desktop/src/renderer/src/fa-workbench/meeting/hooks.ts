/**
 * 会议界面上的两个小钩子：简报阅读页的开和关、后台写出来的会议文档。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { FA_MATERIALS_CHANGED_EVENT } from '../rail/FaMaterialsList'
import { afterPaint } from '../search/reveal'
import { useFaMeeting } from './api'

/** 隔多久看一眼这个项目的会议记录有没有新写出来的文档。 */
const DOCS_POLL_MS = 30_000

/**
 * 简报阅读页的开和关：现在开着哪一场会的。
 * 清单让位给阅读页，再回来时是重新画的：打开简报的那个按钮带着 data-fa-brief（值是会议的编号），
 * 返回以后按它找到那个按钮，把焦点还给它。
 */
export function useBriefOpener(): { eventId: string | null; open: (eventId: string) => void; back: () => void } {
  const [eventId, setEventId] = useState<string | null>(null)
  const openId = useRef<string | null>(null)
  const open = useCallback((id: string) => {
    openId.current = id
    setEventId(id)
  }, [])
  const back = useCallback(() => {
    const id = openId.current
    openId.current = null
    setEventId(null)
    if (!id) return
    // 等清单画回来再找。
    afterPaint(() => {
      const nodes = typeof document.querySelectorAll === 'function' ? document.querySelectorAll<HTMLElement>('[data-fa-brief]') : []
      for (const node of nodes) {
        if (node.getAttribute('data-fa-brief') === id) node.focus()
      }
    })
  }, [])
  return { eventId, open, back }
}

/**
 * 会议的转写和纪要是网关在后台写成项目文档的。“资料”的清单不会自己知道：
 * 隔一会儿看一眼这个项目的会议记录，有文档刚出来就让清单重取一次。交回去的函数是“现在就看一眼”。
 */
export function useFaMeetingDocs(roomId: string, dealId: string): () => void {
  const meeting = useFaMeeting()
  const latest = useRef<string | null>(null)

  const check = useCallback(async (): Promise<void> => {
    try {
      const { items } = await meeting.projectMeetings(dealId)
      const signature = items.map((item) => `${item.id}:${item.documentId ?? ''}`).sort().join('|')
      if (latest.current !== null && latest.current !== signature) {
        window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId } }))
      }
      latest.current = signature
    } catch {
      // 通道还没好，或者网关没起来：这一轮不看，下一轮再说。
    }
  }, [dealId, meeting, roomId])

  useEffect(() => {
    let cancelled = false
    let timer = 0
    const loop = async (): Promise<void> => {
      await check()
      if (cancelled) return
      timer = window.setTimeout(() => { void loop() }, DOCS_POLL_MS)
    }
    void loop()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [check])

  return check
}
