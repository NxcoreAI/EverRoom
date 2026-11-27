import { useMemo } from 'react'
import type { AgentActiveDocumentContext } from '@nxcore/agent-contract'
import type { FaSidebarView } from '../../../../shared/fa-workbench'
import { useContextRoomState } from '@/components/context-room/ContextRoomStateProvider'
import { SCOPED_CONVERSATION_PAGE_LABEL_PREFIX, type AgentSessionScope } from '@/components/agent/agentSessionScope'
import { useAgentSession } from '@/components/agent/useAgentSession'
import { roomReferenceOf } from './useFaProjectChat'

/** FA 总助手对话在网关里的页面名。全局面板的会话叫“Agent”，两边互不列出。 */
export const FA_GENERAL_CHAT_PAGE_LABEL = `${SCOPED_CONVERSATION_PAGE_LABEL_PREFIX}总助手`

/**
 * 总助手的一段对话：工作台里只有这一段，不归属任何一个项目。
 * 每一轮都带着全部项目，助手知道有哪些项目；哪一轮都不固定在某个项目上。
 */
export function useFaGeneralChat(projects: FaSidebarView['projects']) {
  const { state } = useContextRoomState()
  const rooms = useMemo(() => projects.map((project) => {
    const room = state.rooms.find((item) => item.id === project.projectRoomId)
    return room ? roomReferenceOf(room) : { id: project.projectRoomId, title: project.title }
  }), [projects, state.rooms])
  // 每一轮都带着当天的工作台数据，这些数据第二天就过期了，所以这段对话不写记忆。
  const scope = useMemo<AgentSessionScope>(
    () => ({ key: 'fa-general', session: { pageLabel: FA_GENERAL_CHAT_PAGE_LABEL, roomId: null }, captureMemory: false }),
    [],
  )
  const session = useAgentSession(FA_GENERAL_CHAT_PAGE_LABEL, null, rooms, scope)
  /**
   * runtimePrompt 是真正交给助手的（原话后面跟着工作台的数据），displayText 是用户看得见的那句话，
   * 存进会话、显示成气泡用的也是它。
   */
  const send = (
    displayText: string,
    runtimePrompt: string,
    activeDocument?: AgentActiveDocumentContext,
  ) => session.sendPrompt(
    runtimePrompt, undefined, undefined, activeDocument,
    undefined, undefined, undefined, undefined, undefined, undefined, displayText,
  )
  return { session, send }
}
