/**
 * 会前简报的阅读页：占满内容区，最上面一个返回。正文是从新表现算的五段，一行一条；
 * 开头的“要点”由助手写，标着“助手整理”，每条注明出自哪几段。要点还在写时隔一会儿再看一次，写不出来能重写。
 * 再往下是“参会简报”（背景、上次说到哪、今天的议题、要问的问题、分寸）和“对外版”，
 * 两份都能导出成 Word / PDF 进文件库，导出的文件能直接打开。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaBriefSection, FaMeetingBrief, FaMeetingBriefExports, FaMeetingReportBlock } from '../../../../shared/fa-meeting'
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

/** 参会简报还没写出来时那一句。 */
const REPORT_NOTE: Record<Exclude<FaMeetingBrief['report']['state'], 'ready'>, string> = {
  pending: 'faWorkbench:mtg.reportPending',
  failed: 'faWorkbench:mtg.reportFailed',
  none: 'faWorkbench:mtg.reportNone',
}

/** 要点还在写的时候，隔这么久再看一次。 */
const POINTS_POLL_MS = 15_000

/** 一段怎么画。段落看 text，清单看 items，问答每一问一行、答在下面。 */
function ReportBlock({ block }: { block: FaMeetingReportBlock }) {
  if (block.kind === 'paragraph') return <p className="fa-mt-ptext">{block.text}</p>
  if (block.kind === 'qa') {
    return (
      <div>
        {(block.questions ?? []).map((question, index) => (
          <div key={index} className="fa-mt-qa">
            <p className="fa-mt-q">{question}</p>
            <p className="fa-mt-a">{block.items[index] ?? ''}</p>
          </div>
        ))}
      </div>
    )
  }
  return <ul className="fa-mt-list">{block.items.map((item, index) => <li key={index}>{item}</li>)}</ul>
}

/** 文件库里的导出件：内置预览打得开就原位开，其余交给系统应用。 */
function openExport(fileId: string, originalName: string): void {
  window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId, originalName } }))
}

export function FaMeetingBriefView({ eventId, onBack }: { eventId: string; onBack: () => void }) {
  const { t, locale } = useLocale()
  const meeting = useFaMeeting()
  const load = useCallback(() => meeting.brief(eventId), [meeting, eventId])
  const { data, error, refresh } = useFaResource<FaMeetingBrief>(`fa-meeting-brief:${eventId}`, load)
  const [busy, setBusy] = useState<'points' | 'report' | 'export' | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [exports, setExports] = useState<FaMeetingBriefExports | null>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const waiting = data?.points.state === 'pending'
  const reportWaiting = data?.report.state === 'pending'
  const shown = exports ?? data?.exports ?? { docx: null, pdf: null }

  // 阅读页顶替了清单以后，焦点跟着走到返回上。
  useEffect(() => { backRef.current?.focus() }, [])

  useEffect(() => {
    if (!waiting && !reportWaiting) return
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
  }, [waiting, reportWaiting, refresh])

  const rewrite = async (): Promise<void> => {
    setBusy('points')
    setWriteError(null)
    try {
      await meeting.refreshBrief(eventId)
      refresh()
    } catch (caught: unknown) {
      setWriteError(faMeetingErrorText(caught))
    } finally {
      setBusy(null)
    }
  }

  const rewriteReport = async (): Promise<void> => {
    setBusy('report')
    setWriteError(null)
    try {
      await meeting.refreshBriefReport(eventId)
      refresh()
    } catch (caught: unknown) {
      setWriteError(faMeetingErrorText(caught))
    } finally {
      setBusy(null)
    }
  }

  const exportBrief = async (pdf: boolean): Promise<void> => {
    setBusy('export')
    setWriteError(null)
    try {
      const next = await meeting.exportBrief(eventId, { pdf })
      setExports(next)
    } catch (caught: unknown) {
      setWriteError(faMeetingErrorText(caught))
    } finally {
      setBusy(null)
    }
  }

  const contact = data ? [data.contact?.name, data.contact?.title].filter(Boolean).join('，') : ''
  const points = data?.points
  const listed = points && (points.state !== 'ready' || points.items.length > 0)
  const report = data?.report
  const reportBody = report?.state === 'ready' ? report.report : null
  const canExport = Boolean(reportBody && reportBody.blocks.length > 0)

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

          {/* 参会简报：给去开会的人看，也是能导出、转给创始人那一份。 */}
          <section className="fa-mt-psec">
            <div className="fa-mt-pointh">
              <h3 className="fa-label">{t('faWorkbench:mtg.report')}</h3>
              {reportBody ? <span className="fa-tag">{t('faWorkbench:mtg.byAssistant')}</span> : null}
              {reportBody ? <FaLink disabled={busy !== null} onClick={() => { void rewriteReport() }}>{t('faWorkbench:mtg.rewriteReport')}</FaLink> : null}
            </div>
            {reportBody ? (
              <>
                {reportBody.opening ? <blockquote className="fa-mt-note"><p>{reportBody.opening}</p></blockquote> : null}
                {reportBody.blocks.map((block, index) => (
                  <div key={index} className="fa-mt-rblock">
                    <h4 className="fa-label">{block.title}</h4>
                    <ReportBlock block={block} />
                  </div>
                ))}
                <div className="fa-mt-exports">
                  <button className="fa-btn" type="button" disabled={!canExport || busy !== null} onClick={() => { void exportBrief(false) }}>
                    {busy === 'export' ? t('faWorkbench:mtg.exporting') : t('faWorkbench:mtg.exportDocx')}
                  </button>
                  <button className="fa-btn" type="button" disabled={!canExport || busy !== null} onClick={() => { void exportBrief(true) }}>
                    {busy === 'export' ? t('faWorkbench:mtg.exporting') : t('faWorkbench:mtg.exportPdf')}
                  </button>
                  {shown.docx ? <FaLink onClick={() => openExport(shown.docx!.fileId, shown.docx!.originalName)}>{t('faWorkbench:mtg.openDocx')}</FaLink> : null}
                  {shown.pdf ? <FaLink onClick={() => openExport(shown.pdf!.fileId, shown.pdf!.originalName)}>{t('faWorkbench:mtg.openPdf')}</FaLink> : null}
                </div>
              </>
            ) : report ? (
              <p className="fa-mt-ptext">{t(REPORT_NOTE[report.state as keyof typeof REPORT_NOTE])}
                {report.error ? `（${report.error}）` : ''}
              </p>
            ) : null}
          </section>

          {points && listed ? (
            <section className="fa-mt-psec">
              <div className="fa-mt-pointh">
                <h3 className="fa-label">{t('faWorkbench:mtg.points')}</h3>
                {points.state === 'ready' ? <span className="fa-tag">{t('faWorkbench:mtg.byAssistant')}</span> : null}
                <FaLink disabled={busy !== null} onClick={() => { void rewrite() }}>{t('faWorkbench:mtg.rewrite')}</FaLink>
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

          {/* 对外版：创始人和对方都能看的版本。 */}
          {report?.shareable ? (
            <section className="fa-mt-psec">
              <div className="fa-mt-pointh">
                <h3 className="fa-label">{t('faWorkbench:mtg.shareable')}</h3>
                <span className="fa-tag">{t('faWorkbench:mtg.shareableFor')}</span>
              </div>
              <div className="fa-mt-shareable">{report.shareable.split('\n').map((line, index) => (
                line.trim() ? <p key={index} className="fa-mt-prow">{line.replace(/^#+\s*/u, '')}</p> : null
              ))}</div>
            </section>
          ) : null}

          {writeError ? <FaCxError>{writeError}</FaCxError> : null}
        </>
      ) : error ? null : <p className="fa-empty">{t('faWorkbench:content.loading')}</p>}
    </div>
  )
}