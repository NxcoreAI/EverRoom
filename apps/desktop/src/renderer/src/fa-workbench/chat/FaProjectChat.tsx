import { useEffect, useRef, useState } from 'react'
import { FaFace } from '../avatar'
import { whoOf } from '../roster'
import { listenFaOfficeAsk } from '../preview/officeAsk'
import { FaChat } from './FaChat'
import { useFaChatOpen } from './chatPanel'
import { clearProjectHandOff, handOffToProject, useProjectHandOff } from './handoff'
import { briefSourceAsides, useBriefSourceOpen } from '../meeting/briefSources'
import { useFaNoteDrafts } from './noteDrafts'
import { useProjectMentions } from './mentions'
import { useFaProjectChat, FA_CHAT_PAGE_LABEL } from './useFaProjectChat'

/**
 * 项目的对话区。每一轮都带着这个项目，所以助手写出的文档和文件归得到项目下面。
 * 首页转过来的一句话，等这个项目的会话接好了再发出去。
 */
export function FaProjectChat({
  roomId,
  title,
  onOpenDocument,
  onOpenInstitution,
}: {
  roomId: string
  title: string
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 对话里的机构名：打开机构页。 */
  onOpenInstitution?: (roomId: string) => void
}) {
  const { session, send } = useFaProjectChat(roomId)
  // 在这个项目的文件里攒下、还没发给助手的批注：外壳记着全部，这里只取本项目的。
  const notes = useFaNoteDrafts(roomId)
  // 资料页点“问 AI”引用进输入框的高亮资料。
  const { items: mentions, focusSeq: mentionFocusSeq } = useProjectMentions(roomId)
  const who = whoOf(roomId, title)
  const handOff = useProjectHandOff(roomId)
  const { setOpen: setChatOpen } = useFaChatOpen()
  // 会前简报的来源卡：点简报里句尾的链接图标，卡片插到这段对话里。
  const briefOpen = useBriefSourceOpen()
  const consumed = useRef<ReadonlySet<string>>(new Set())
  // 会话还在加载时发不出去，会被丢掉；等它接好。发之前先把这句话记成在途，免得重试发成两条。
  const inFlight = useRef<ReadonlySet<string>>(new Set())
  const [retryTick, setRetryTick] = useState(0)
  const retryTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current)
  }, [])
  const ready = session.scopeReady && !session.loading
  useEffect(() => {
    if (!handOff || !ready || consumed.current.has(handOff.id) || inFlight.current.has(handOff.id)) return
    const id = handOff.id
    inFlight.current = new Set(inFlight.current).add(id)
    void send(handOff.prompt, handOff.activeDocument, handOff.displayPrompt).then((sent) => {
      inFlight.current = new Set([...inFlight.current].filter((item) => item !== id))
      // 还没推进去：留在这里，稍后再试一次。刚挂上来的对话第一次常常接不住。
      if (!sent) {
        if (retryTimer.current === null) {
          retryTimer.current = window.setTimeout(() => {
            retryTimer.current = null
            setRetryTick((value) => value + 1)
          }, 400)
        }
        return
      }
      consumed.current = new Set(consumed.current).add(id)
      clearProjectHandOff(id)
    })
  }, [handOff, ready, send, retryTick])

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
      avatar={(live) => <FaFace who={who} mood={live ? 'live' : 'calm'} />}
      session={session}
      send={send}
      roomId={roomId}
      pageLabel={FA_CHAT_PAGE_LABEL}
      roomTitle={title}
      notes={notes}
      mentions={mentions}
      mentionFocusSeq={mentionFocusSeq}
      projects={[]}
      onOpenDocument={(owner, documentId) => { onOpenDocument({ roomId: owner, documentId }) }}
      onOpenInstitution={onOpenInstitution}
      asides={briefOpen ? briefSourceAsides(new Date().toISOString()) : []}
      materials
    />
  )
}
