/**
 * 会议前后自动化在渲染层的取数入口：只经预加载层的 faMeeting，不碰主进程。
 * 测试和验证页可以注入一份；不给就从桌面通道取，应用还没重启时如实报不可用。
 */
import { createContext, useContext, useState, type ReactNode } from 'react'
import { FA_MEETING_CHANNEL_UNAVAILABLE, faMeetingErrorOf, type FaMeetingApi } from '../../../../shared/fa-meeting'
import { faErrorText } from '../format'

function unavailableClient(): FaMeetingApi {
  const fail = async (): Promise<never> => { throw new Error(FA_MEETING_CHANNEL_UNAVAILABLE) }
  return {
    brief: fail,
    refreshBrief: fail,
    refreshBriefReport: fail,
    exportBrief: fail,
    inboxItem: fail,
    confirmInbox: fail,
    rejectInbox: fail,
    importMeeting: fail,
    projectMeetings: fail,
    status: fail,
  }
}

/** 网关没办成的那句话。桌面通道把代码和说明包在一段带记号的文字里带回来，这里取回说明。 */
export function faMeetingErrorText(error: unknown): string {
  const failure = faMeetingErrorOf(error)
  return failure ? failure.message : faErrorText(error)
}

export function desktopFaMeetingClient(): FaMeetingApi {
  const api = window.nxcore?.faMeeting
  return api && typeof api.brief === 'function' ? api : unavailableClient()
}

const FaMeetingContext = createContext<FaMeetingApi | null>(null)

export function FaMeetingProvider({ meeting, children }: { meeting?: FaMeetingApi; children: ReactNode }) {
  const [client] = useState<FaMeetingApi>(() => meeting ?? desktopFaMeetingClient())
  return <FaMeetingContext.Provider value={client}>{children}</FaMeetingContext.Provider>
}

export function useFaMeeting(): FaMeetingApi {
  const value = useContext(FaMeetingContext)
  if (!value) throw new Error('useFaMeeting must be used inside FaWorkbenchProvider')
  return value
}
