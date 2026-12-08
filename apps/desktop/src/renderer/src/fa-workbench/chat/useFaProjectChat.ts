import { useMemo } from 'react'
import type { AgentActiveDocumentContext, AgentRoomReference } from '@nxcore/agent-contract'
import { useContextRoomState } from '@/components/context-room/ContextRoomStateProvider'
import type { ContextRoomRecord } from '@/components/context-room/ported/types'
import { SCOPED_CONVERSATION_PAGE_LABEL_PREFIX, type AgentSessionScope } from '@/fa-workbench/agent/agentSessionScope'
import { useAgentSession } from '@/fa-workbench/agent/useAgentSession'

/** FA 项目对话在网关里的页面名。全局面板的会话叫“Agent”，两边互不列出。 */
export const FA_CHAT_PAGE_LABEL = `${SCOPED_CONVERSATION_PAGE_LABEL_PREFIX}项目`

export function roomReferenceOf(room: ContextRoomRecord): AgentRoomReference {
  const background = room.brief?.background?.trim()
  const goal = room.brief?.goal?.trim()
  const status = room.brief?.status?.trim()
  return {
    id: room.id,
    title: room.title,
    ...(room.kind ? { kind: room.kind } : {}),
    ...(background ? { background } : {}),
    ...(goal ? { goal } : {}),
    ...(status ? { status } : {}),
  }
}

/**
 * 一个项目的一段对话：会话按项目分开存，只接着这个项目上次的对话；
 * 每一轮都带着这个项目，助手写出的文档和文件才归得到它下面。
 */
export function useFaProjectChat(roomId: string) {
  const { state } = useContextRoomState()
  const room = state.rooms.find((item) => item.id === roomId) ?? null
  const rooms = useMemo(() => (room ? [roomReferenceOf(room)] : []), [room])
  const scope = useMemo<AgentSessionScope>(
    () => ({ key: `fa-project:${roomId}`, session: { pageLabel: FA_CHAT_PAGE_LABEL, roomId } }),
    [roomId],
  )
  const session = useAgentSession(FA_CHAT_PAGE_LABEL, roomId, rooms, scope)
  /** displayText 是用户看得见的那句话，显示成气泡、存进会话用的也是它；不给就和 prompt 一样。 */
  const send = (
    prompt: string,
    activeDocument?: AgentActiveDocumentContext,
    displayText?: string,
  ) => (
    session.sendPrompt(
      prompt, undefined, roomId, activeDocument,
      undefined, undefined, undefined, undefined, undefined, undefined, displayText,
    )
  )
  return { session, send }
}
