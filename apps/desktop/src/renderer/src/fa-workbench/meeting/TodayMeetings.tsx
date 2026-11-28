/**
 * 总助手里的“今天的会”：时间、这场会开完没有、会议名，下面是项目、机构、投资人。
 * 右边是会后的整理到了哪一步、“会前简报”、“打开项目”。“整理待确认”点了跳到“等你确认”的那一条。
 * 飞书会议的自动搜索停着（这个月的额度用完）时，末尾一行说明，带恢复的日期。
 */
import { useCallback } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingStatus } from '../../../../shared/fa-meeting'
import type { FaTodayMeeting } from '../../../../shared/fa-workbench'
import { FaStatus } from '../primitives'
import { FaCxSub, FaLink, FaSection } from '../content/atoms'
import { FA_INBOX_OPEN_EVENT } from '../content/inbox-details'
import { faMonthDay, faTimeRange } from '../format'
import { useFaResource } from '../FaWorkbenchContext'
import { useFaMeeting } from './api'
import { FA_MEETING_MARK_LABEL, FA_MEETING_MARK_TONE, meetingMarkOf } from './model'

export function TodayMeetings({
  meetings,
  onOpenProject,
  onOpenBrief,
}: {
  meetings: FaTodayMeeting[]
  onOpenProject: (roomId: string) => void
  onOpenBrief: (eventId: string) => void
}) {
  const { t, locale } = useLocale()
  const meetingApi = useFaMeeting()
  const loadStatus = useCallback(() => meetingApi.status(), [meetingApi])
  const { data: status } = useFaResource<FaMeetingStatus>('fa-meeting-status', loadStatus)
  const paused = status?.providers?.find((provider) => provider.provider === 'feishu')?.pausedUntil ?? null

  return (
    <FaSection title={t('faWorkbench:general.meetings', { n: meetings.length })}>
      <div className="fa-sheet">
        {meetings.map((meeting) => {
          const mark = meetingMarkOf(meeting)
          const itemId = meeting.feedbackItemId
          return (
            <div key={meeting.id} className="fa-line" data-fa-meeting={meeting.id}>
              <span className="fa-cx-tl-time">
                {faTimeRange(meeting.startedAt, meeting.endAt, locale)}
                <FaCxSub>{t(`faWorkbench:meeting.${meeting.state}`)}</FaCxSub>
              </span>
              <div className="fa-line-text">
                <div className="fa-line-title">{meeting.title}</div>
                <div className="fa-line-sub">{[meeting.projectTitle, meeting.institutionTitle, meeting.contactTitle].filter(Boolean).join(' · ')}</div>
              </div>
              <span className="fa-mt-acts">
                {mark === 'draftPending' && itemId ? (
                  <button
                    type="button"
                    className="fa-cx-st-jump"
                    onClick={() => { window.dispatchEvent(new CustomEvent(FA_INBOX_OPEN_EVENT, { detail: { id: itemId } })) }}
                  >
                    <FaStatus tone="pending">{t(FA_MEETING_MARK_LABEL[mark])}</FaStatus>
                  </button>
                ) : mark ? (
                  <FaStatus tone={FA_MEETING_MARK_TONE[mark]}>{t(FA_MEETING_MARK_LABEL[mark])}</FaStatus>
                ) : null}
                <FaLink data-fa-brief={meeting.id} onClick={() => { onOpenBrief(meeting.id) }}>{t('faWorkbench:mtg.brief')}</FaLink>
                <FaLink onClick={() => { onOpenProject(meeting.projectRoomId) }}>{t('faWorkbench:general.openProject')}</FaLink>
              </span>
            </div>
          )
        })}
      </div>
      {paused ? <p className="fa-mt-paused">{t('faWorkbench:mtg.feishuPaused', { date: faMonthDay(paused) })}</p> : null}
    </FaSection>
  )
}
