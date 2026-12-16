/**
 * 会议卡：一场会议记录（含转写和纪要）用一张卡讲清楚。
 * 卡片给标题、日期、参会人、状态和产生的待办数；点开是这场会记下的东西（纪要、下一步、待交付事项）。
 * 两处用它：概览最上面列最近确认过的会，动态页最上面列会议记录。
 *
 * 会议条目由会议模块给（见 shared/fa-meeting 的 FaMeetingProjectEntry）。这里只画，不取数。
 */
import { useState } from 'react'
import { ChevronDown, Mic } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingProjectEntry } from '../../../../shared/fa-meeting'
import { FA_DISPOSITION_LABEL } from '../config'
import { faMonthDay } from '../format'
import { recordMarkOf, FA_MEETING_MARK_LABEL, FA_MEETING_MARK_TONE } from '../meeting/model'
import { FaStatus } from '../primitives'
import { useFaLibrary } from './FaLibrary'
import { faDay } from './model'

/** 卡片上最多列几个参会人，多出来的写“等 N 人”。 */
const PARTICIPANT_LIMIT = 4

/** 这条会议条目能不能画成卡：会议记录，而且已经有原文或纪要（整理好、待确认、已确认、已驳回）。 */
export function isMeetingCardEntry(entry: FaMeetingProjectEntry): boolean {
  return entry.kind === 'record' && ['drafted', 'confirmed', 'rejected'].includes(entry.state)
}

/** 一张会议的卡片。展开以后是这场会记下的东西。 */
export function MeetingCard({
  entry,
  defaultOpen = false,
  onOpenDocument,
  onOpenTodo,
}: {
  entry: FaMeetingProjectEntry
  defaultOpen?: boolean
  /** 点“看记录原文”：打开这场会的会议记录文档。没有文档时不显示这个入口。 */
  onOpenDocument: (target: { documentId: string }) => void
  /** 点产生的待办：跳到进展页的那一条。 */
  onOpenTodo: (todoId: string) => void
}) {
  const { t } = useLocale()
  const [open, setOpen] = useState(defaultOpen)
  const mark = recordMarkOf(entry.state)
  const summary = entry.summary
  const minutes = summary?.minutes ?? entry.minutes ?? []
  const participants = entry.participants
  const shown = participants.slice(0, PARTICIPANT_LIMIT)
  const disposition = summary?.disposition
    ? t(FA_DISPOSITION_LABEL[summary.disposition as keyof typeof FA_DISPOSITION_LABEL] ?? 'faWorkbench:disposition.unknown')
    : null

  return (
    <div className="fa-mcard" data-fa-meeting-card={entry.id} data-open={open ? 'true' : undefined}>
      <button
        type="button"
        className="fa-mcard-top"
        aria-expanded={open}
        onClick={() => { setOpen(!open) }}
      >
        <span className="fa-mcard-ico" aria-hidden="true"><Mic size={15} strokeWidth={1.8} /></span>
        <span className="fa-mcard-text">
          <span className="fa-mcard-title">{entry.title}</span>
          <span className="fa-mcard-meta">
            <span>{faMonthDay(entry.at)}</span>
            {shown.length ? (
              <span className="fa-mcard-people">
                {shown.join('、')}
                {participants.length > shown.length ? t('faWorkbench:mtg.card.peopleMore', { n: participants.length - shown.length }) : ''}
              </span>
            ) : null}
            {mark ? <FaStatus tone={FA_MEETING_MARK_TONE[mark]}>{t(FA_MEETING_MARK_LABEL[mark])}</FaStatus> : null}
            {entry.todoCount > 0 ? <span className="fa-mcard-todos">{t('faWorkbench:mtg.card.todoCount', { n: entry.todoCount })}</span> : null}
          </span>
        </span>
        <span className="fa-mcard-ico fa-mcard-chev" aria-hidden="true"><ChevronDown size={16} strokeWidth={1.8} /></span>
      </button>
      {open ? (
        <div className="fa-mcard-body">
          {disposition ? (
            <div className="fa-mcard-row">
              <span className="fa-mcard-k">{t('faWorkbench:mtg.disposition')}</span>
              <span className="fa-mcard-v">{[disposition, summary?.reason].filter(Boolean).join('：')}</span>
            </div>
          ) : null}
          {minutes.length ? (
            <div className="fa-mcard-row">
              <span className="fa-mcard-k">{t('faWorkbench:mtg.minutes')}</span>
              <span className="fa-mcard-v">
                {minutes.map((line) => <span key={line} className="fa-mcard-line">{line}</span>)}
              </span>
            </div>
          ) : null}
          {summary?.nextSteps.length ? (
            <div className="fa-mcard-row">
              <span className="fa-mcard-k">{t('faWorkbench:mtg.nextSteps')}</span>
              <span className="fa-mcard-v">
                {summary.nextSteps.map((line) => <span key={line} className="fa-mcard-line">{line}</span>)}
              </span>
            </div>
          ) : null}
          {summary?.owed.length ? (
            <div className="fa-mcard-row">
              <span className="fa-mcard-k">{t('faWorkbench:mtg.owed')}</span>
              <span className="fa-mcard-v">
                {summary.owed.map((line) => <span key={line} className="fa-mcard-line">{line}</span>)}
              </span>
            </div>
          ) : null}
          {entry.todoIds.length ? <MeetingTodoLinks ids={entry.todoIds} onOpenTodo={onOpenTodo} /> : null}
          {entry.documentId ? (
            <div className="fa-cx-acts">
              <button type="button" className="fa-cx-link" onClick={() => { onOpenDocument({ documentId: entry.documentId! }) }}>
                {t('faWorkbench:mtg.card.openRecord')}
              </button>
            </div>
          ) : null}
          {!disposition && !minutes.length && !summary?.nextSteps.length && !entry.todoIds.length && !entry.documentId ? (
            <p className="fa-mcard-note">{t('faWorkbench:mtg.card.noSummary')}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 这场会产生的待办：一条一行，点一下跳到进展页的那一条。 */
function MeetingTodoLinks({ ids, onOpenTodo }: { ids: string[]; onOpenTodo: (todoId: string) => void }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const today = faDay(new Date())
  const todos = ids
    .map((id) => rows?.deal_todos.find((row) => row.id === id))
    .filter((row): row is NonNullable<typeof row> => row !== undefined && !row.completed && faDay(new Date(row.deadline)) >= today)
  if (todos.length === 0) return null
  return (
    <div className="fa-mcard-row">
      <span className="fa-mcard-k">{t('faWorkbench:todo.title')}</span>
      <span className="fa-mcard-v">
        {todos.map((todo) => (
          <button
            key={todo.id}
            type="button"
            className="fa-mcard-todo"
            data-done={todo.completed ? 'true' : undefined}
            onClick={() => { onOpenTodo(todo.id) }}
          >
            {todo.title}
          </button>
        ))}
      </span>
    </div>
  )
}