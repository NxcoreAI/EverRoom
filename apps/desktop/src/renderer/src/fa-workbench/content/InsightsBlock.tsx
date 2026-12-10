/**
 * 概览页：最上面是助手按项目资料写的自动总结（项目是什么、现在到哪一步、接下来做什么），
 * 下面是助手在对话里做完的事。两样都不靠用户先聊天：总结由后台 fa-summary Agent 写，打开页面时补写；
 * 成果由助手做完事以后自己写。
 *
 * 会议草稿确认以后产生待办：这些会放在最上面，一张卡一场会，卡片里列出待办。
 * 自动总结里的每一条下一步旁边都能当场建成待办（负责人和截止日可改），写进 fa_deal_todos 以后，
 * 进展页的待办段和自动建的日程由现有规则跟上。
 *
 * 没有总结也没有成果时，这一页写一句说明，并从对话区留一个入口。
 * 总结过时（资料变了、还没重写）时页面上说一句，打开着每 8 秒看一次，写完就换过来。
 */
import { useCallback, useEffect, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealInsight } from '../../../../shared/fa-data'
import type { FaMeetingProjectEntry } from '../../../../shared/fa-meeting'
import type { FaProjectSummaryView } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { useFaMeetingEntries, useFaResource, useFaWorkbench } from '../FaWorkbenchContext'
import { useFaChatOpen } from '../chat/chatPanel'
import { faMonthDay, faMonthDayTime } from '../format'
import { FaActs, FaButton, FaCxError, FaField, FaInput, FaSection } from './atoms'
import { MeetingCard } from './MeetingCards'
import { meKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'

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

/** 从下一步建待办时，截止日默认给几天以后。 */
const TODO_DUE_DAYS = 3

const pad = (value: number): string => String(value).padStart(2, '0')

/** 默认截止：三天后下午两点。 */
function defaultDue(): { due: string; time: string } {
  const date = new Date()
  date.setDate(date.getDate() + TODO_DUE_DAYS)
  return { due: `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, time: '14:00' }
}

interface StepForm {
  index: number
  title: string
  due: string
  time: string
}

export function InsightsBlock({
  project,
  items,
  onOpenDocument,
  onOpenBrief,
  onOpenTodo,
}: {
  project: FaListedProject
  items: readonly FaDealInsight[]
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 会前简报那一条：打开那一份简报的阅读页。 */
  onOpenBrief: (eventId: string) => void
  /** 点会议卡里产生的待办：跳进展页的那一条。 */
  onOpenTodo: (todoId: string) => void
}) {
  const { t, locale } = useLocale()
  const { client } = useFaWorkbench()
  const { setOpen } = useFaChatOpen()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const { data: meetingData } = useFaMeetingEntries(project.dealId)
  // 取数函数要记住：每次渲染都换一个新函数，useFaResource 会不停地重取。
  const load = useCallback(() => client.summary(project.roomId).then((data) => data.summary), [client, project.roomId])
  const { data: summary, refresh } = useFaResource<FaProjectSummaryView | null>(`fa-summary:${project.roomId}`, load)
  const [form, setForm] = useState<StepForm | null>(null)
  const [created, setCreated] = useState<ReadonlySet<number>>(() => new Set())
  const me = meKey(rows)
  const meName = personName(rows, me, t)

  // 还没写好、或者资料变过：打开着定期看一眼，后台写完就换过来。
  const stale = summary ? summary.stale : true
  useEffect(() => {
    if (!stale) return
    const timer = setInterval(refresh, STALE_POLL_MS)
    return () => { clearInterval(timer) }
  }, [stale, refresh])

  // 会议草稿确认过、产生了待办的那些会：概览最上面一张卡一场，新的在前。
  const confirmed = (meetingData?.items ?? [])
    .filter((entry) => entry.kind === 'record' && (entry.state === 'confirmed' || entry.minutes?.length) && entry.todoCount > 0)
    .sort((left, right) => (right.at ?? '').localeCompare(left.at ?? ''))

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

  // 这一步是不是已经建成待办了：刚建的记在 created 里；同一句话已经在待办表里（换页回来、或者别的会话建过）也算。
  const createdOf = (index: number, step: string): boolean =>
    created.has(index) || Boolean(rows?.deal_todos.some((todo) => todo.deal_id === project.dealId && todo.title.trim() === step.trim()))

  const startForm = (index: number, step: string) => {
    setForm({ index, title: step, ...defaultDue() })
  }

  const save = () => {
    if (!form || !form.title.trim() || !form.due) return
    const deadline = new Date(`${form.due}T${form.time || '14:00'}:00`).toISOString()
    const index = form.index
    void (async () => {
      const ok = await write.run(async (data, rowsApi) => {
        const saved = await data.create('deal_todos', {
          deal_id: project.dealId,
          title: form.title.trim(),
          description: '',
          deadline,
          assignees: me ? [me] : [],
        })
        rowsApi.apply('deal_todos', saved)
        reload()
      })
      if (ok) {
        setCreated((current) => new Set(current).add(index))
        setForm(null)
      }
    })()
  }

  return (
    <>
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
                    {summary.nextSteps.map((step, index) => (
                      <li key={`${String(index)}-${step}`} className="fa-cx-sum-step">
                        <span className="fa-cx-sum-step-text">{step}</span>
                        {createdOf(index, step) ? (
                          <span className="fa-cx-sum-done">{t('faWorkbench:insight.stepCreated')}</span>
                        ) : (
                          <button
                            type="button"
                            className="fa-cx-link fa-cx-sum-add"
                            disabled={write.busy}
                            onClick={() => { startForm(index, step) }}
                          >
                            {t('faWorkbench:insight.stepToTodo')}
                          </button>
                        )}
                        {form?.index === index ? (
                          <div className="fa-cx-sum-form">
                            <FaField label={t('faWorkbench:todo.titleField')}>
                              <FaInput aria-label={t('faWorkbench:todo.titleField')} value={form.title} onChange={(event) => { setForm({ ...form, title: event.currentTarget.value }) }} />
                            </FaField>
                            <FaField label={t('faWorkbench:todo.assignee')}>
                              <span className="fa-cx-tag-chip">{meName}</span>
                            </FaField>
                            <FaField label={t('faWorkbench:todo.deadline')}>
                              <FaInput type="date" aria-label={t('faWorkbench:todo.deadline')} value={form.due} onChange={(event) => { setForm({ ...form, due: event.currentTarget.value }) }} />
                            </FaField>
                            <FaField label={t('faWorkbench:todo.time')}>
                              <FaInput type="time" aria-label={t('faWorkbench:todo.time')} value={form.time} onChange={(event) => { setForm({ ...form, time: event.currentTarget.value }) }} />
                            </FaField>
                            <FaActs>
                              <FaButton size="sm" variant="ghost" onClick={() => { setForm(null) }}>{t('faWorkbench:content.cancel')}</FaButton>
                              <FaButton size="sm" variant="primary" disabled={!form.title.trim() || !form.due || write.busy} onClick={save}>
                                {t('faWorkbench:insight.stepToTodo')}
                              </FaButton>
                            </FaActs>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                ) : null}
                {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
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