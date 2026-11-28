/**
 * 会前简报的阅读页：占满内容区，最上面一个返回。正文是从新表现算的五段，一行一条；
 * 开头的“要点”由助手写，标着“助手整理”，每条注明出自哪几段。要点还在写时隔一会儿再看一次，写不出来能重写。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaBriefSection, FaMeetingBrief } from '../../../../shared/fa-meeting'
import { FaCxError, FaLink } from '../content/atoms'
import { useFaResource } from '../FaWorkbenchContext'
import { faMeetingErrorText, useFaMeeting } from './api'
import { faPeriod, pointSectionsOf } from './model'
import './meeting.css'

const SECTION_LABEL: Record<FaBriefSection['key'], string> = {
  firm: 'faWorkbench:mtg.sec.firm',
  history: 'faWorkbench:mtg.sec.history',
  others: 'faWorkbench:mtg.sec.others',
  project: 'faWorkbench:mtg.sec.project',
  owed: 'faWorkbench:mtg.sec.owed',
}

/** 要点还没写出来时那一句。 */
const POINTS_NOTE: Record<Exclude<FaMeetingBrief['points']['state'], 'ready'>, string> = {
  pending: 'faWorkbench:mtg.pointsPending',
  failed: 'faWorkbench:mtg.pointsFailed',
  none: 'faWorkbench:mtg.pointsNone',
}

/** 要点还在写的时候，隔这么久再看一次。 */
const POINTS_POLL_MS = 15_000

export function FaMeetingBriefView({ eventId, onBack }: { eventId: string; onBack: () => void }) {
  const { t, locale } = useLocale()
  const meeting = useFaMeeting()
  const load = useCallback(() => meeting.brief(eventId), [meeting, eventId])
  const { data, error, refresh } = useFaResource<FaMeetingBrief>(`fa-meeting-brief:${eventId}`, load)
  const [rewriting, setRewriting] = useState(false)
  const [writeError, setWriteError] = useState<string | null>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const waiting = data?.points.state === 'pending'

  // 阅读页顶替了清单以后，焦点跟着走到返回上。
  useEffect(() => { backRef.current?.focus() }, [])

  useEffect(() => {
    if (!waiting) return
    let cancelled = false
    let timer = 0
    const schedule = (): void => {
      timer = window.setTimeout(() => {
        if (cancelled) return
        refresh()
        schedule()
      }, POINTS_POLL_MS)
    }
    schedule()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [waiting, refresh])

  const rewrite = async (): Promise<void> => {
    setRewriting(true)
    setWriteError(null)
    try {
      await meeting.refreshBrief(eventId)
      refresh()
    } catch (caught: unknown) {
      setWriteError(faMeetingErrorText(caught))
    } finally {
      setRewriting(false)
    }
  }

  const contact = data ? [data.contact?.name, data.contact?.title].filter(Boolean).join('，') : ''
  const points = data?.points
  const listed = points && (points.state !== 'ready' || points.items.length > 0)

  return (
    <div className="fa-cx fa-cx-cbody fa-mt-brief" data-brief={eventId}>
      <div className="fa-mt-reader">
        <button ref={backRef} type="button" className="fa-mt-back" onClick={onBack}>
          <ArrowLeft size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>{t('faWorkbench:mtg.back')}</span>
        </button>
      </div>
      {error ? <FaCxError>{t('faWorkbench:mtg.briefFailed', { message: error })}</FaCxError> : null}
      {data ? (
        <>
          <h2 className="fa-mt-title">{data.meeting.title}</h2>
          <p className="fa-mt-meta">
            {[
              faPeriod(data.meeting.startTime, data.meeting.endTime, locale),
              data.meeting.place,
              data.project?.title,
              data.firm?.title,
              contact,
            ].filter(Boolean).join(' · ')}
          </p>
          {data.meeting.attendees.length ? (
            <p className="fa-mt-meta">{t('faWorkbench:mtg.attendees')}：{data.meeting.attendees.join('、')}</p>
          ) : null}

          {points && listed ? (
            <section className="fa-mt-psec">
              <div className="fa-mt-pointh">
                <h3 className="fa-label">{t('faWorkbench:mtg.points')}</h3>
                {points.state === 'ready' ? <span className="fa-tag">{t('faWorkbench:mtg.byAssistant')}</span> : null}
                <FaLink disabled={rewriting} onClick={() => { void rewrite() }}>{t('faWorkbench:mtg.rewrite')}</FaLink>
              </div>
              {points.state === 'ready' ? (
                <ul className="fa-mt-list">
                  {points.items.map((point, index) => {
                    const from = pointSectionsOf(point.sources, data.sections).map((key) => t(SECTION_LABEL[key as FaBriefSection['key']]))
                    return (
                      <li key={index}>
                        {point.text}
                        {from.length ? <span className="fa-mt-psub">{t('faWorkbench:mtg.pointFrom', { names: from.join('、') })}</span> : null}
                      </li>
                    )
                  })}
                </ul>
              ) : <p className="fa-mt-ptext">{t(POINTS_NOTE[points.state])}</p>}
              {writeError ? <FaCxError>{writeError}</FaCxError> : null}
            </section>
          ) : null}

          {data.sections.map((section) => (
            <section key={section.key} className="fa-mt-psec">
              <h3 className="fa-label">{t(SECTION_LABEL[section.key])}</h3>
              <div>
                {section.lines.map((line, index) => <p key={index} className="fa-mt-prow">{line.text}</p>)}
              </div>
            </section>
          ))}
        </>
      ) : error ? null : <p className="fa-empty">{t('faWorkbench:content.loading')}</p>}
    </div>
  )
}
