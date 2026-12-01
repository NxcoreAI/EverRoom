/**
 * 会前简报的阅读页：占满内容区，最上面一个返回。
 * 从上到下只有三块：参会简报（背景、上次说到哪、今天的议题、要问的问题、分寸）、对外版、助手整理的要点。
 * 每句说明的句尾有一个链接图标：点了在右侧对话栏里出这一句的来源卡，写它凭借了哪几条记录。
 * 原始的资料不再在页面上铺开，要看就去来源卡里看。
 * 参会简报和对外版能导出成 Word / PDF 进文件库，导出的文件能直接打开。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Link2 } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingBrief, FaMeetingBriefExports, FaMeetingReportBlock } from '../../../../shared/fa-meeting'
import { FaCxError, FaLink } from '../content/atoms'
import { useFaResource } from '../FaWorkbenchContext'
import { faMeetingErrorText, useFaMeeting } from './api'
import { faPeriod, pointSectionsOf } from './model'
import { reportSources, showBriefSources, sourcesOfBlock, type FaBriefSource } from './briefSources'
import './meeting.css'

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

/** 句尾的来源图标。点它在对话栏里出这一句的来源卡。 */
function SourceIcon({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="fa-mt-src" aria-label={label} title={label} onClick={onClick}>
      <Link2 size={13} strokeWidth={1.8} aria-hidden="true" />
    </button>
  )
}

interface ViewProps {
  brief: FaMeetingBrief
  /** 打开这一句的来源卡。 */
  openSources: (sources: FaBriefSource[]) => void
}

/** 一句说明：正文后面跟一个来源图标。没有依据的不画图标。 */
function Claim({ text, sources, openSources, brief, block }: { text: string; sources: string[]; openSources: ViewProps['openSources']; brief: FaMeetingBrief; block: string }) {
  const { t } = useLocale()
  return (
    <span className="fa-mt-claim">
      {text}
      {sources.length > 0 ? (
        <SourceIcon
          label={t('faWorkbench:mtg.sourcesOpen')}
          onClick={() => { openSources([sourcesOfBlock(brief, block, text, sources)]) }}
        />
      ) : null}
    </span>
  )
}

/** 一段怎么画。段落看 text，清单看 claims，问答每一问一行、答在下面。 */
function ReportBlock({ block, brief, openSources }: { block: FaMeetingReportBlock } & ViewProps) {
  if (block.kind === 'paragraph') {
    return (
      <p className="fa-mt-ptext">
        <Claim text={block.text ?? ''} sources={block.claims[0]?.sources ?? []} openSources={openSources} brief={brief} block={block.title} />
      </p>
    )
  }
  if (block.kind === 'qa') {
    return (
      <div>
        {(block.questions ?? []).map((question, index) => {
          const claim = block.claims[index]
          return (
            <div key={index} className="fa-mt-qa">
              <p className="fa-mt-q">
                {question}
                {claim && claim.sources.length > 0 ? (
                  <SourceIcon
                    label={`${question} 的来源`}
                    onClick={() => { openSources([sourcesOfBlock(brief, block.title, `${question}${claim.text}`, claim.sources)]) }}
                  />
                ) : null}
              </p>
              <p className="fa-mt-a">{claim?.text ?? ''}</p>
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <ul className="fa-mt-list">
      {block.claims.map((claim, index) => (
        <li key={index}>
          <Claim text={claim.text} sources={claim.sources} openSources={openSources} brief={brief} block={block.title} />
        </li>
      ))}
    </ul>
  )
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
  const report = data?.report
  const reportBody = report?.state === 'ready' ? report.report : null
  const canExport = Boolean(reportBody && reportBody.blocks.length > 0)
  const openSources = useCallback((sources: FaBriefSource[]) => {
    if (!data) return
    showBriefSources(data.eventId, data.meeting.title, sources)
  }, [data])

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
                {reportBody.opening ? (
                  <blockquote className="fa-mt-note">
                    <p>
                      <Claim text={reportBody.opening} sources={reportBody.openingSources} openSources={openSources} brief={data} block="开场" />
                    </p>
                  </blockquote>
                ) : null}
                {reportBody.blocks.map((block, index) => (
                  <div key={index} className="fa-mt-rblock">
                    <h4 className="fa-label">{block.title}</h4>
                    <ReportBlock block={block} brief={data} openSources={openSources} />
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

          {points && points.items.length > 0 ? (
            <section className="fa-mt-psec">
              <div className="fa-mt-pointh">
                <h3 className="fa-label">{t('faWorkbench:mtg.points')}</h3>
                <span className="fa-tag">{t('faWorkbench:mtg.byAssistant')}</span>
                <FaLink disabled={busy !== null} onClick={() => { void rewrite() }}>{t('faWorkbench:mtg.rewrite')}</FaLink>
              </div>
              <ul className="fa-mt-list">
                {points.items.map((point, index) => (
                  <li key={index}>
                    <Claim text={point.text} sources={point.sources} openSources={openSources} brief={data} block={t('faWorkbench:mtg.points')} />
                  </li>
                ))}
              </ul>
            </section>
          ) : points && points.state !== 'ready' ? (
            <section className="fa-mt-psec">
              <div className="fa-mt-pointh">
                <h3 className="fa-label">{t('faWorkbench:mtg.points')}</h3>
                <FaLink disabled={busy !== null} onClick={() => { void rewrite() }}>{t('faWorkbench:mtg.rewrite')}</FaLink>
              </div>
              <p className="fa-mt-ptext">{t(POINTS_NOTE[points.state])}</p>
            </section>
          ) : null}

          {writeError ? <FaCxError>{writeError}</FaCxError> : null}
        </>
      ) : error ? null : <p className="fa-empty">{t('faWorkbench:content.loading')}</p>}
    </div>
  )
}