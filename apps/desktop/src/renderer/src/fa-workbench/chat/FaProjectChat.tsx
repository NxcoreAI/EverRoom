import { useEffect, useRef, type ReactNode } from 'react'
import { FaFace } from '../avatar'
import { faAvatarOf } from '../config'
import { FaChat } from './FaChat'
import { clearProjectHandOff, useProjectHandOff } from './handoff'
import { useFaProjectChat } from './useFaProjectChat'

/**
 * 项目的对话区。每一轮都带着这个项目，所以助手写出的文档和文件归得到项目下面。
 * 总助手转过来的一句话，等这个项目的会话接好了再发出去。
 */
export function FaProjectChat({
  roomId,
  title,
  brief,
  onOpenDocument,
}: {
  roomId: string
  title: string
  /** 按数据写出来的几条消息。 */
  brief: ReactNode
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { session, send } = useFaProjectChat(roomId)
  const face = faAvatarOf(roomId)
  const handOff = useProjectHandOff(roomId)
  const consumed = useRef<ReadonlySet<string>>(new Set())
  // 会话还在加载时发不出去，会被丢掉；等它接好。
  const ready = session.scopeReady && !session.loading
  useEffect(() => {
    if (!handOff || !ready || consumed.current.has(handOff.id)) return
    consumed.current = new Set(consumed.current).add(handOff.id)
    clearProjectHandOff(handOff.id)
    void send(handOff.prompt, handOff.activeDocument)
  }, [handOff, ready, send])

  return (
    <FaChat
      title={title}
      avatar={(live) => <FaFace shape={face.shape} tone={face.tone} mood={live ? 'live' : 'calm'} />}
      brief={brief}
      session={session}
      send={send}
      roomId={roomId}
      projects={[]}
      onOpenDocument={(owner, documentId) => { onOpenDocument({ roomId: owner, documentId }) }}
    />
  )
}
