/**
 * 进展页「等你确认」旁边的“最近会议”入口：点开列本项目最近 3 场会，一场一张卡。
 * 更多在动态页最上面（会议记录那一块）；这里只放最近的几场，不重复一整页。
 */
import { useState } from 'react'
import { CalendarClock, ChevronDown } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingProjectEntry } from '../../../../shared/fa-meeting'
import { useFaMeetingEntries } from '../FaWorkbenchContext'
import { MeetingCard, isMeetingCardEntry } from './MeetingCards'

/** 这里最多列几场。 */
const RECENT_LIMIT = 3

export function RecentMeetingsEntry({
  dealId,
  onOpenDocument,
  onOpenTodo,
}: {
  dealId: string
  onOpenDocument: (target: { documentId: string }) => void
  onOpenTodo: (todoId: string) => void
}) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const { data } = useFaMeetingEntries(dealId)
  const records = (data?.items ?? [])
    .filter(isMeetingCardEntry)
    .sort((left, right) => (right.at ?? '').localeCompare(left.at ?? ''))
  const recent = records.slice(0, RECENT_LIMIT)
  // 一场会都没有时不画这个入口：没有可看的东西。
  if (recent.length === 0) return null

  return (
    <div className="fa-recent" data-open={open ? 'true' : undefined}>
      <button type="button" className="fa-recent-toggle" aria-expanded={open} onClick={() => { setOpen(!open) }}>
        <CalendarClock size={15} strokeWidth={1.8} aria-hidden="true" />
        <span className="fa-recent-label">{t('faWorkbench:mtg.card.recent')}</span>
        <span className="fa-recent-count">{t('faWorkbench:act.count', { n: recent.length })}</span>
        <span className="fa-cx-ico" aria-hidden="true"><ChevronDown size={16} strokeWidth={1.8} /></span>
      </button>
      {open ? (
        <div className="fa-mcards">
          {recent.map((entry: FaMeetingProjectEntry) => (
            <MeetingCard key={entry.id} entry={entry} onOpenDocument={onOpenDocument} onOpenTodo={onOpenTodo} />
          ))}
        </div>
      ) : null}
    </div>
  )
}