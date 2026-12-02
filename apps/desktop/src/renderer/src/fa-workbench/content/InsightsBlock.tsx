/**
 * 概览页：最上面是助手按项目资料写的自动总结（项目是什么、现在到哪一步、接下来做什么），
 * 下面是助手在对话里做完的事。两样都不靠用户先聊天：总结由后台 fa-summary Agent 写，打开页面时补写；
 * 成果由助手做完事以后自己写。
 *
 * 没有总结也没有成果时，这一页写一句说明，并从对话区留一个入口。
 * 总结过时（资料变了、还没重写）时页面上说一句，打开着每 8 秒看一次，写完就换过来。
 */
import { useCallback, useEffect } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealInsight } from '../../../../shared/fa-data'
import type { FaProjectSummaryView } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { useFaResource, useFaWorkbench } from '../FaWorkbenchContext'
import { useFaChatOpen } from '../chat/chatPanel'
import { faMonthDay, faMonthDayTime } from '../format'
import { FaSection } from './atoms'

const KIND_LABEL: Record<FaDealInsight['kind'], string> = {
  summary: 'faWorkbench:insight.kind.summary',
  eval: 'faWorkbench:insight.kind.eval',
  document: 'faWorkbench:insight.kind.document',
  file: 'faWorkbench:insight.kind.file',
  task: 'faWorkbench:insight.kind.task',
  meeting: 'faWorkbench:insight.kind.meeting',
}

/** 会前简报那一行的 session_id 里带着会议编号（网关写的，见 brief-report.ts），点开去看那一份简报。 */
function briefEventOf(item: FaDealInsight): string | null {
  return item.kind === 'meeting' && item.session_id?.startsWith('fa-meeting-brief:')
    ? item.session_id.slice('fa-meeting-brief:'.length)
    : null
}

/** 总结过时的时候，打开着多久看一次。 */
const STALE_POLL_MS = 8_000

export function InsightsBlock({
  project,
  items,
  onOpenDocument,
  onOpenBrief,
}: {
  project: FaListedProject
  items: readonly FaDealInsight[]
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 会前简报那一条：打开那一份简报的阅读页。 */
  onOpenBrief: (eventId: string) => void
}) {
  const { t, locale } = useLocale()
  const { client } = useFaWorkbench()
  const { setOpen } = useFaChatOpen()
  // 取数函数要记住：每次渲染都换一个新函数，useFaResource 会不停地重取。
  const load = useCallback(() => client.summary(project.roomId).then((data) => data.summary), [client, project.roomId])
  const { data: summary, refresh } = useFaResource<FaProjectSummaryView | null>(`fa-summary:${project.roomId}`, load)

  // 还没写好、或者资料变过：打开着定期看一眼，后台写完就换过来。
  const stale = summary ? summary.stale : true
  useEffect(() => {
    if (!stale) return
    const timer = setInterval(refresh, STALE_POLL_MS)
    return () => { clearInterval(timer) }
  }, [stale, refresh])

  const hasSummary = Boolean(summary && (summary.overview || summary.status || summary.nextSteps.length))
  const open = (item: FaDealInsight) => {
    const eventId = briefEventOf(item)
    if (eventId) {
      onOpenBrief(eventId)
      return
    }
    if (item.document_id) {
      onOpenDocument({ roomId: project.roomId, documentId: item.document_id })
      return
    }
    setOpen(true)
  }

  return (
    <>
      <FaSection
        title={t('faWorkbench:insight.summaryTitle')}
        trailing={summary?.generatedAt ? t('faWorkbench:insight.summaryAt', { date: faMonthDayTime(summary.generatedAt, locale) }) : undefined}
      >
        <div className="fa-sheet">
          <div className="fa-cx-item">
            {hasSummary && summary ? (
              <div className="fa-cx-sum" data-stale={summary.stale ? 'true' : undefined}>
                {summary.overview ? <p className="fa-cx-sum-p">{summary.overview}</p> : null}
                {summary.status ? <p className="fa-cx-sum-p">{summary.status}</p> : null}
                {summary.nextSteps.length ? (
                  <ol className="fa-cx-sum-list">
                    {summary.nextSteps.map((step, index) => <li key={`${String(index)}-${step}`}>{step}</li>)}
                  </ol>
                ) : null}
                {summary.stale ? <p className="fa-cx-sum-stale">{t('faWorkbench:insight.summaryStale')}</p> : null}
              </div>
            ) : (
              <div className="fa-cx-ins-empty">
                <p className={summary?.note ? 'fa-empty' : 'fa-cx-sum-wait'}>
                  {summary?.note ? summary.note : t('faWorkbench:insight.summaryLoading')}
                </p>
                <button type="button" className="fa-btn" onClick={() => { setOpen(true) }}>{t('faWorkbench:insight.toChat')}</button>
              </div>
            )}
          </div>
        </div>
      </FaSection>

      <FaSection title={t('faWorkbench:insight.title')} count={items.length || undefined}>
        {items.length ? (
          <div className="fa-sheet">
            {items.map((item) => (
              <div className="fa-cx-item" key={item.id}>
                <button type="button" className="fa-cx-ins" onClick={() => { open(item) }}>
                  <span className="fa-cx-ins-head">
                    <span className="fa-cx-ins-k">{t(KIND_LABEL[item.kind])}</span>
                    <span className="fa-cx-ins-t">{item.title}</span>
                    <span className="fa-cx-ins-at">{faMonthDay(item.created_at)}</span>
                  </span>
                  {item.body ? <span className="fa-cx-ins-body">{item.body}</span> : null}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="fa-sheet">
            <div className="fa-cx-item">
              <div className="fa-cx-ins-empty">
                <p className="fa-empty">{t('faWorkbench:insight.empty')}</p>
                <button type="button" className="fa-btn" onClick={() => { setOpen(true) }}>{t('faWorkbench:insight.toChat')}</button>
              </div>
            </div>
          </div>
        )}
      </FaSection>
    </>
  )
}