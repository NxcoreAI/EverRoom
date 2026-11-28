/**
 * 项目“动态”里接在后面的“会议”那一段：出过要点的会前简报、导进来的会议记录，新的在前。
 * 简报点了在内容区里读；会议记录点了看原文（转写和纪要留在项目里的那份文档）。
 * 这个项目一场会都没有时这一段不画。
 */
import { useCallback } from 'react'
import { CalendarDays } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingProjectEntry } from '../../../../shared/fa-meeting'
import type { FaListedProject } from '../content/FaProjectList'
import { FaSection } from '../content/atoms'
import { faClock, faMonthDay } from '../format'
import { useFaResource } from '../FaWorkbenchContext'
import { useFaMeeting } from './api'
import { FA_MEETING_MARK_LABEL, FA_MEETING_PROVIDER_LABEL, entryOpensDocument, recordMarkOf } from './model'

export function MeetingSection({
  project,
  onOpenDocument,
  onOpenBrief,
}: {
  project: FaListedProject
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onOpenBrief: (eventId: string) => void
}) {
  const { t, locale } = useLocale()
  const meetingApi = useFaMeeting()
  const load = useCallback(() => meetingApi.projectMeetings(project.dealId), [meetingApi, project.dealId])
  const { data, error } = useFaResource<{ items: FaMeetingProjectEntry[] }>(`fa-meeting-entries:${project.dealId}`, load)
  const entries = data?.items ?? []

  if (error || entries.length === 0) return null

  const open = (entry: FaMeetingProjectEntry): void => {
    const eventId = entry.eventId
    const documentId = entry.documentId
    if (entry.kind === 'brief' && eventId) onOpenBrief(eventId)
    else if (entry.kind === 'record' && documentId) onOpenDocument({ roomId: project.roomId, documentId })
  }

  return (
    <FaSection title={t('faWorkbench:mtg.activity', { n: entries.length })}>
      <div className="fa-sheet">
        {entries.map((entry) => {
          const mark = entry.kind === 'record' ? recordMarkOf(entry.state) : null
          const inner = (
            <>
              <CalendarDays strokeWidth={1.8} aria-hidden="true" />
              <span className="fa-ri-text">
                <span className="fa-ri-title">{entry.title}</span>
                <span className="fa-ri-sub">
                  {[
                    entry.kind === 'brief' ? t('faWorkbench:mtg.brief') : entry.provider ? t(FA_MEETING_PROVIDER_LABEL[entry.provider]) : '',
                    mark ? t(FA_MEETING_MARK_LABEL[mark]) : '',
                  ].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="fa-mt-ri-time">{[faMonthDay(entry.at), faClock(entry.at, locale)].filter(Boolean).join(' ')}</span>
            </>
          )
          // 简报都能点开；会议记录要等原文写出来（取到转写）才能点开。
          const clickable = entry.kind === 'brief' ? Boolean(entry.eventId) : entryOpensDocument(entry)
          return clickable ? (
            <button
              key={entry.id}
              type="button"
              className="fa-rowitem"
              data-fa-meeting-entry={entry.id}
              data-fa-brief={entry.kind === 'brief' ? entry.eventId : undefined}
              onClick={() => { open(entry) }}
            >
              {inner}
            </button>
          ) : (
            <div key={entry.id} className="fa-rowitem-static" data-fa-meeting-entry={entry.id}>{inner}</div>
          )
        })}
      </div>
    </FaSection>
  )
}
