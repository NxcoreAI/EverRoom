/**
 * 概览页：最上面一条“上次打开以后，助手做了几件事”，下面是助手做完的事，按天分组。
 * 一天一组，组里的卡片两列排；最上面一条是整宽的大卡（会前简报这类当场要看的）。
 * 卡片的内容：种类、时间、标题、一句说明、去向（打开文档、去确认、去待办）。
 * 画法照原型 docs/design/fa-project-tabs-redesign.html 的 .lead / .day / .feed / .fc。
 *
 * 总结由后台 fa-summary Agent 写，打开页面时补写；成果由助手做完事以后自己写。
 * 每一步由后台在写完总结后自己建成待办；这里只显示这一步的待办已经在了，不再给按钮。
 * 没有总结也没有成果时，这一页写一句说明，并从对话区留一个入口。
 */
import { useCallback, useEffect } from 'react'
import { CalendarDays, FileText, Flag, FolderOpen, Mic, Sparkles } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealInsight } from '../../../../shared/fa-data'
import type { FaMeetingProjectEntry } from '../../../../shared/fa-meeting'
import type { FaProjectSummaryView } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { useFaMeetingEntries, useFaResource, useFaWorkbench } from '../FaWorkbenchContext'
import { useFaChatOpen } from '../chat/chatPanel'
import { faDayBucket, faMonthDay, faMonthDayTime, faClock } from '../format'
import { FaSection } from './atoms'
import { MeetingCard } from './MeetingCards'
import { openTodos } from './model'

const KIND_LABEL: Record<FaDealInsight['kind'], string> = {
  summary: 'faWorkbench:insight.kind.summary',
  eval: 'faWorkbench:insight.kind.eval',
  document: 'faWorkbench:insight.kind.document',
  file: 'faWorkbench:insight.kind.file',
  task: 'faWorkbench:insight.kind.task',
  meeting: 'faWorkbench:insight.kind.meeting',
}

const KIND_ICON: Record<FaDealInsight['kind'], typeof Mic> = {
  summary: Sparkles,
  eval: Flag,
  document: FileText,
  file: FolderOpen,
  task: CalendarDays,
  meeting: Mic,
}

/** 会前简报那一行的 session_id 里带着会议编号（网关写的，见 brief-report.ts），点开去看那一份简报。 */
function briefEventOf(item: FaDealInsight): string | null {
  return item.kind === 'meeting' && item.session_id?.startsWith('fa-meeting-brief:')
    ? item.session_id.slice('fa-meeting-brief:'.length)
    : null
}

/** 总结过时的时候，打开着多久看一次。 */
const STALE_POLL_MS = 8_000

/** 一天一组：今天、昨天、更早（更早的写日期）。 */
type Bucket = 'today' | 'yesterday' | 'earlier'

const BUCKET_LABEL: Record<Bucket, string> = {
  today: 'faWorkbench:act.today',
  yesterday: 'faWorkbench:act.yesterday',
  earlier: 'faWorkbench:act.earlier',
}

export function InsightsBlock({
  project,
  items,
  onOpenDocument,
  onOpenBrief,
  onOpenTodo,
  onGoConfirm,
}: {
  project: FaListedProject
  items: readonly FaDealInsight[]
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 会前简报那一条：打开那一份简报的阅读页。 */
  onOpenBrief: (eventId: string) => void
  /** 点会议卡里产生的待办：跳进展页的那一条。 */
  onOpenTodo: (todoId: string) => void
  /** 去确认：切到进展页的“等你确认”。 */
  onGoConfirm: () => void
}) {
  const { t, locale } = useLocale()
  const { client } = useFaWorkbench()
  const { setOpen } = useFaChatOpen()
  const { data: meetingData } = useFaMeetingEntries(project.dealId)
  // 取数函数要记住：每次渲染都换一个新函数，useFaResource 会不停地重取。
  const load = useCallback(() => client.summary(project.roomId).then((data) => data.summary), [client, project.roomId])
  const { data: summary, refresh } = useFaResource<FaProjectSummaryView | null>(`fa-summary:${project.roomId}`, load)

  // 还没写好、资料变过、待办刚补建或刚有变动：打开着定期看一眼，后台写完就换过来。
  const waiting = summary ? summary.stale || summary.todoMissing || Boolean(summary.notice) : true
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(refresh, STALE_POLL_MS)
    return () => { clearInterval(timer) }
  }, [waiting, refresh])

  // 会议草稿确认过、产生了待办的那些会：最新的那一场放在最上面当大卡。
  const confirmed = (meetingData?.items ?? [])
    .filter((entry) => entry.kind === 'record' && (entry.state === 'confirmed' || entry.minutes?.length) && entry.todoCount > 0)
    .sort((left, right) => (right.at ?? '').localeCompare(left.at ?? ''))
  const headline = confirmed[0] ?? null

  const hasSummary = Boolean(summary && (summary.overview || summary.status))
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

  // 卡片按天分组，新的在前。每组标题后面写这一天是几月几日、星期几（原型“今天 12月13日 周日”）。
  const groups: Array<{ key: Bucket; day: string | null; items: FaDealInsight[] }> = []
  const sorted = [...items].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const weekday = (iso: string): string => {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date)
  }
  for (const item of sorted) {
    const key = faDayBucket(item.created_at)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(item)
    else groups.push({ key, day: key === 'earlier' ? faMonthDay(item.created_at) : [faMonthDay(item.created_at), weekday(item.created_at)].filter(Boolean).join(' '), items: [item] })
  }

  const todos = project.todos ?? []
  const pendingTodos = todos.filter((todo) => !todo.completed).length
  const now = new Date()
  const dueNow = openTodos(todos).filter((todo) => new Date(todo.deadline).getTime() <= now.getTime()).length
  const doneCount = items.length + confirmed.length
  const staleNote = summary?.stale ? t('faWorkbench:insight.summaryStale') : null

  return (
    <>
      {doneCount > 0 ? (
        <section className="fa-pt-lead" aria-label={t('faWorkbench:insight.title')}>
          <span className="fa-pt-lead-spark" aria-hidden="true"><Sparkles size={17} strokeWidth={1.8} /></span>
          <div className="fa-pt-lead-text">
            <h3>{t('faWorkbench:insight.leadTitle', { n: doneCount })}</h3>
            <p>{[
              dueNow > 0 ? t('faWorkbench:insight.leadDue', { n: dueNow }) : (pendingTodos > 0 ? t('faWorkbench:insight.leadOpen', { n: pendingTodos }) : ''),
            ].filter(Boolean).join(' · ') || t('faWorkbench:insight.leadQuiet')}</p>
          </div>
          <div className="fa-pt-lead-acts">
            <button type="button" className="fa-pt-btn fa-pt-btn-sm fa-pt-btn-primary" onClick={onGoConfirm}>{t('faWorkbench:insight.goConfirm')}</button>
            <button type="button" className="fa-pt-btn fa-pt-btn-sm" onClick={() => { if (headline?.todoIds[0]) onOpenTodo(headline.todoIds[0]) }}>{t('faWorkbench:insight.toProgress')}</button>
          </div>
        </section>
      ) : null}

      {hasSummary && summary ? (
        <section className="fa-pt-brief" aria-label={t('faWorkbench:insight.summaryTitle')}>
          <header className="fa-pt-brief-h">
            <span className="fa-pt-brief-k"><Sparkles size={13} strokeWidth={1.9} aria-hidden="true" />{t('faWorkbench:insight.summaryTitle')}</span>
            {summary.generatedAt ? <span className="fa-pt-brief-time">{t('faWorkbench:insight.summaryAt', { date: faMonthDayTime(summary.generatedAt, locale) })}</span> : null}
          </header>
          <div className="fa-pt-brief-b" data-stale={summary.stale ? 'true' : undefined}>
            {summary.overview ? <p className="fa-pt-brief-p">{summary.overview}</p> : null}
            {summary.status ? <p className="fa-pt-brief-p fa-pt-brief-sub">{summary.status}</p> : null}
            {/* 下一步不画在这张卡上：助手已经把它们建成待办（在“进展”里），写完总结的提示词也带着这些待办的去向。 */}
            {summary.notice ? <p className="fa-pt-brief-note">{summary.notice}</p> : null}
            {staleNote ? <p className="fa-pt-brief-note">{staleNote}</p> : null}
          </div>
        </section>
      ) : summary?.note || waiting ? (
        <section className="fa-pt-brief fa-pt-brief-quiet" aria-label={t('faWorkbench:insight.summaryTitle')}>
          <header className="fa-pt-brief-h">
            <span className="fa-pt-brief-k"><Sparkles size={13} strokeWidth={1.9} aria-hidden="true" />{t('faWorkbench:insight.summaryTitle')}</span>
          </header>
          <p className="fa-pt-brief-p">{summary?.note ? summary.note : t('faWorkbench:insight.summaryLoading')}</p>
        </section>
      ) : null}

      {groups.length === 0 && confirmed.length === 0 ? (
        <div className="fa-sheet">
          <div className="fa-cx-item">
            <div className="fa-cx-ins-empty">
              <p className="fa-empty">{t('faWorkbench:insight.empty')}</p>
              <button type="button" className="fa-btn" onClick={() => { setOpen(true) }}>{t('faWorkbench:insight.toChat')}</button>
            </div>
          </div>
        </div>
      ) : null}

      {groups.map((group) => (
        <div key={group.key} className="fa-pt-day">
          <h5>{t(BUCKET_LABEL[group.key])}{group.day ? <small>{group.day}</small> : null}</h5>
          <div className="fa-pt-feed">
            {group.items.map((item, index) => {
              const Icon = KIND_ICON[item.kind]
              const tone = item.kind === 'document' || item.kind === 'summary' ? 'fa-pt-is-p' : item.kind === 'file' || item.kind === 'task' ? 'fa-pt-is-a' : ''
              // 今天最新的那一条占整宽，配会前简报一样的问答栏
              const feat = group.key === 'today' && index === 0 && Boolean(briefEventOf(item))
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`fa-pt-fc${feat ? ' fa-pt-fc-feat' : ''}`}
                  onClick={() => { open(item) }}
                >
                  <span className="fa-pt-fc-k">
                    <span className={`fa-pt-fc-kt ${tone}`} aria-hidden="true"><Icon size={13} strokeWidth={1.8} /></span>
                    <span className="fa-pt-fc-kind">{t(KIND_LABEL[item.kind])}</span>
                    <time>{faClock(item.created_at, locale)}</time>
                  </span>
                  <b>{item.title}</b>
                  {item.body ? <p>{item.body}</p> : null}
                  <span className="fa-pt-fc-go">{briefEventOf(item) ? t('faWorkbench:insight.openBrief') : item.document_id ? t('faWorkbench:insight.openDoc') : t('faWorkbench:insight.toChat')} ›</span>
                  {feat && headline ? (
                    <span className="fa-pt-fc-qs">
                      <b>{t('faWorkbench:insight.linkedMeeting')}</b>
                      <span>{headline.title}</span>
                      {headline.todoCount > 0 ? (
                        <span className="fa-pt-fc-qrow">
                          <span>{t('faWorkbench:mtg.card.todoCount', { n: headline.todoCount })}</span>
                          <button type="button" className="fa-pt-quiet" onClick={(event) => { event.stopPropagation(); onGoConfirm() }}>{t('faWorkbench:insight.goConfirm')} ›</button>
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>
      ))}

      {confirmed.length ? (
        <FaSection title={t('faWorkbench:mtg.card.section')} count={confirmed.length}>
          <div className="fa-mcards">
            {confirmed.map((entry: FaMeetingProjectEntry) => (
              <MeetingCard
                key={entry.id}
                entry={entry}
                onOpenDocument={(target) => { onOpenDocument({ roomId: project.roomId, documentId: target.documentId }) }}
                onOpenTodo={onOpenTodo}
              />
            ))}
          </div>
        </FaSection>
      ) : null}
    </>
  )
}