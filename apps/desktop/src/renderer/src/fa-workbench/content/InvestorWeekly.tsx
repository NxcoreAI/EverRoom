/**
 * 投资人块最下面的“按周的安排和路演小结”，默认收起。能翻周；每场会能写备注；一周一条小结，别周的也列出来。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaCalendarEvent, FaDealRoadshowSummary, FaInvestmentFirm } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import { faDay, faShortDay, shiftDay, weekStart } from './model'
import { faClock } from '../format'
import { FaActs, FaButton, FaCxError, FaConfirm, FaFold, FaLink, FaSection, FaTextarea } from './atoms'
import { dayOf, firmNameOf, weekdayOf } from './investor-shared'

/* ── 按周的安排和路演小结 ── */

/** 默认收起。能翻周；每场会能写备注；一周一条小结，别周的也列出来。 */
function WeeklySection({
  project, events, firms, readOnly,
}: {
  project: FaListedProject
  events: readonly FaCalendarEvent[]
  firms: readonly FaInvestmentFirm[]
  readOnly: boolean
}) {
  const { t, locale } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const [open, setOpen] = useState(false)
  const [offset, setOffset] = useState(0)
  const [noteFor, setNoteFor] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const summaries = (rows?.deal_roadshow_summaries ?? [])
    .filter((row) => row.deal_id === project.dealId)
    .sort((a, b) => b.week_start.localeCompare(a.week_start))
  const from = weekStart(offset)
  const days = Array.from({ length: 7 }, (_, index) => shiftDay(from, index))
  const current = summaries.find((summary) => summary.week_start === from)
  const other = summaries.filter((summary) => summary.week_start !== from)
  const today = faDay(new Date())

  const title = <FaFold open={open} onToggle={() => { setOpen(!open) }}>{t('faWorkbench:inv.weekly')}</FaFold>
  if (!open) return title

  const saveNote = (event: FaCalendarEvent) => {
    void write.run(async (data, rowsApi) => {
      const saved = await data.update('calendar_events', event.id, { notes: noteDraft })
      rowsApi.apply('calendar_events', saved)
    }).then((ok) => {
      if (!ok) return
      setNoteFor(null)
      reload()
      showToast({ title: t('faWorkbench:common.saved') })
    })
  }

  const saveSummary = (summary: FaDealRoadshowSummary | undefined) => {
    const text = (summaryDraft ?? '').trim()
    if (!text) return
    void write.run(async (data, rowsApi) => {
      const saved = summary
        ? await data.update('deal_roadshow_summaries', summary.id, { summary: text })
        : await data.create('deal_roadshow_summaries', { deal_id: project.dealId, week_start: from, summary: text })
      rowsApi.apply('deal_roadshow_summaries', saved)
    }).then((ok) => {
      if (!ok) return
      setSummaryDraft(null)
      reload()
      showToast({ title: t('faWorkbench:common.saved') })
    })
  }

  const removeSummary = (summary: FaDealRoadshowSummary) => {
    void write.run(async (data, rowsApi) => {
      await data.remove('deal_roadshow_summaries', summary.id)
      rowsApi.drop('deal_roadshow_summaries', summary.id)
    }).then((ok) => {
      if (!ok) return
      setDeleting(null)
      reload()
    })
  }

  const summaryRow = (summary: FaDealRoadshowSummary) => (
    <div key={summary.id} className="fa-cx-ed-fb">
      <span className="fa-cx-tl-time">{faShortDay(summary.week_start)}</span>
      <span className="fa-cx-ef-text">{summary.summary}</span>
      {readOnly ? null : (
        <span className="fa-cx-ef-acts">
          {deleting === summary.id ? (
            <FaConfirm text={t('faWorkbench:inv.summaryDeleteConfirm')} onOk={() => { removeSummary(summary) }} onCancel={() => { setDeleting(null) }} />
          ) : <FaLink danger onClick={() => { setDeleting(summary.id) }}>{t('faWorkbench:content.delete')}</FaLink>}
        </span>
      )}
    </div>
  )

  return (
    <FaSection sub className="fa-srch-at-weekly" title={title}>
      <div className="fa-cx-week-nav">
        <FaButton size="sm" variant="ghost" aria-label={t('faWorkbench:inv.prevWeek')} onClick={() => { setOffset(offset - 1); setSummaryDraft(null) }}>{t('faWorkbench:inv.prevWeek')}</FaButton>
        <b>{faShortDay(from)} – {faShortDay(days[6]!)}</b>
        <FaButton size="sm" variant="ghost" aria-label={t('faWorkbench:inv.nextWeek')} onClick={() => { setOffset(offset + 1); setSummaryDraft(null) }}>{t('faWorkbench:inv.nextWeek')}</FaButton>
        {offset !== 0 ? <FaLink onClick={() => { setOffset(0); setSummaryDraft(null) }}>{t('faWorkbench:inv.thisWeek')}</FaLink> : null}
      </div>
      <div className="fa-cx-week-body">
        {days.map((day) => {
          const dayEvents = events
            .filter((event) => dayOf(event.start_time) === day)
            .sort((a, b) => a.start_time.localeCompare(b.start_time))
          if (dayEvents.length === 0 && day !== today) return null
          return (
            <div key={day} className={`fa-cx-wd${day === today ? ' fa-cx-is-today' : ''}`}>
              <b>{faShortDay(day)} {weekdayOf(day, locale)}</b>
              <span className="fa-cx-wd-items">
              {dayEvents.map((event) => {
                const editing = noteFor === event.id
                const label = (
                  <>
                    {faClock(event.start_time, locale)} {event.firm_id ? firmNameOf(firms, event.firm_id) : event.meeting_name}
                    <span>{event.meeting_type}</span>
                    {event.notes ? <span className="fa-cx-wm-note">{event.notes}</span> : null}
                  </>
                )
                return (
                  <span key={event.id}>
                    {readOnly ? (
                      <span className="fa-cx-wm">{label}</span>
                    ) : (
                      <button
                        type="button" className={`fa-cx-wm${editing ? ' fa-cx-is-open' : ''}`}
                        aria-expanded={editing}
                        onClick={() => {
                          if (editing) { setNoteFor(null); return }
                          setNoteFor(event.id)
                          setNoteDraft(event.notes)
                        }}
                      >
                        {label}
                      </button>
                    )}
                    {editing ? (
                      <>
                        <FaTextarea rows={2} aria-label={t('faWorkbench:inv.meetingNote')} placeholder={t('faWorkbench:inv.meetingNote')} value={noteDraft} onChange={(input) => { setNoteDraft(input.currentTarget.value) }} />
                        <FaActs>
                          <FaButton size="sm" disabled={write.busy} onClick={() => { saveNote(event) }}>{t('faWorkbench:inv.saveNote')}</FaButton>
                        </FaActs>
                      </>
                    ) : null}
                  </span>
                )
              })}
              {dayEvents.length === 0 ? <span className="fa-dash">{t('faWorkbench:inv.noMeeting')}</span> : null}
              </span>
            </div>
          )
        })}
      </div>
      <div className="fa-cx-ed-sec">
        <span className="fa-tag">{t('faWorkbench:inv.summary')}</span>
        <span className="fa-cx-ed-fbs">
          {summaries.length === 0 ? <span className="fa-dash">{t('faWorkbench:inv.summaryEmpty')}</span> : null}
          {current ? summaryRow(current) : null}
          {readOnly ? null : (
            <div className="fa-cx-fb-form">
              <FaTextarea
                rows={2} aria-label={t('faWorkbench:inv.summary')}
                placeholder={current ? '' : t('faWorkbench:inv.summaryPlaceholder')}
                value={summaryDraft ?? current?.summary ?? ''}
                onChange={(input) => { setSummaryDraft(input.currentTarget.value) }}
              />
              <FaButton
                size="sm" variant="primary"
                disabled={!(summaryDraft ?? current?.summary ?? '').trim() || write.busy}
                onClick={() => { saveSummary(current) }}
              >
                {current ? t('faWorkbench:content.save') : t('faWorkbench:inv.summaryAdd')}
              </FaButton>
            </div>
          )}
          {other.map(summaryRow)}
        </span>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaSection>
  )
}

export { WeeklySection }
