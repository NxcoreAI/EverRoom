import { useEffect, useRef, type ReactNode } from 'react'
import { FaFace } from '../avatar'
import { faAvatarOf } from '../config'
import { listenFaOfficeAsk } from '../preview/officeAsk'
import { FaChat } from './FaChat'
import { useFaChatOpen } from './chatPanel'
import { clearProjectHandOff, handOffToProject, useProjectHandOff } from './handoff'
import type { FaChatNote } from './notes'
import { useFaProjectChat } from './useFaProjectChat'

/**
 * 项目的对话区。每一轮都带着这个项目，所以助手写出的文档和文件归得到项目下面。
 * 总助手转过来的一句话，等这个项目的会话接好了再发出去。
 */
export function FaProjectChat({
  roomId,
  title,
  brief,
  notes,
  onRemoveNote,
  onOpenDocument,
  onOpenInstitution,
}: {
  roomId: string
  title: string
  /** 按数据写出来的几条消息。 */
  brief: ReactNode
  /** 在这个项目的文件里攒下、还没发给助手的批注。 */
  notes?: readonly FaChatNote[]
  onRemoveNote?: (id: string) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 对话和简报里的机构名：打开机构页。 */
  onOpenInstitution?: (roomId: string) => void
}) {
  const { session, send } = useFaProjectChat(roomId)
  const face = faAvatarOf(roomId)
  const handOff = useProjectHandOff(roomId)
  const { setOpen: setChatOpen } = useFaChatOpen()
  const consumed = useRef<ReadonlySet<string>>(new Set())
  // 会话还在加载时发不出去，会被丢掉；等它接好。
  const ready = session.scopeReady && !session.loading
  useEffect(() => {
    if (!handOff || !ready || consumed.current.has(handOff.id)) return
    consumed.current = new Set(consumed.current).add(handOff.id)
    clearProjectHandOff(handOff.id)
    void send(handOff.prompt, handOff.activeDocument, handOff.displayPrompt)
  }, [handOff, ready, send])

  // 在这个项目的文件里选中一段、要发给助手：话交给这段对话，对话区收着的时候把它放出来。
  // 攒着以后一起发的那种，批注由外壳记进待发送清单，这里只管把自己放出来。
  useEffect(() => listenFaOfficeAsk((ask) => {
    if (ask.roomId !== roomId) return false
    if (ask.mode !== 'queue') {
      handOffToProject({
        roomId, prompt: ask.message, ...(ask.displayMessage ? { displayPrompt: ask.displayMessage } : {}),
      })
    }
    setChatOpen(true)
    return true
  }), [roomId, setChatOpen])

  return (
    <FaChat
      title={title}
      avatar={(live) => <FaFace shape={face.shape} tone={face.tone} mood={live ? 'live' : 'calm'} />}
      brief={brief}
      session={session}
      send={send}
      roomId={roomId}
      notes={notes}
      onRemoveNote={onRemoveNote}
      projects={[]}
      onOpenDocument={(owner, documentId) => { onOpenDocument({ roomId: owner, documentId }) }}
      onOpenInstitution={onOpenInstitution}
    />
  )
}
