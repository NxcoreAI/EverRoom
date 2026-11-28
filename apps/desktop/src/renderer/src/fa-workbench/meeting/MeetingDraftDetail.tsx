/**
 * 一条“会后整理”展开的内容：纪要、态度、下一步、还欠对方、待办建议、新日程、对接记录改以前和改以后、拿不准的。
 * 每一条后面是来源标记，点了在下面看那几句原话。待办、新日程、跟进状态能去掉，态度能改。
 * 最下面是看原文、驳回、确认。
 */
import { useCallback, useState, type ReactNode } from 'react'
import { Link2 } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingCitedSegment, FaMeetingInboxView, FaMeetingSource } from '../../../../shared/fa-meeting'
import type { FaEngagementDisposition } from '../../../../shared/fa-workbench'
import { FA_DISPOSITION_LABEL } from '../config'
import { FaActs, FaButton, FaCheck, FaCxError, FaCxSub, FaLink, FaSelect } from '../content/atoms'
import type { FaInboxDetailProps } from '../content/inbox-details'
import { faMonthDay, faTimeRange } from '../format'
import { useFaResource } from '../FaWorkbenchContext'
import { useFaMeeting } from './api'
import { citeOf, citedLinesOf, faDayLabel, faMeetingStamp, selectionOf, tracklogChangesOf } from './model'
import './meeting.css'

/** 态度能改成这几种。unknown 是看不出来。 */
const ATTITUDES: ReadonlyArray<string> = ['strong_interest', 'interest', 'watch', 'pass', 'unknown']

type Cited = ReadonlyArray<Pick<FaMeetingCitedSegment, 'i' | 'at' | 'speaker' | 'text'>>

/** 来源标记：引到的第一句原话在转写的第几秒；引了好几处时写“等几处”。 */
function Cite({ sources, cited, open, onToggle }: { sources: readonly FaMeetingSource[]; cited: Cited; open: boolean; onToggle: () => void }) {
  const { t } = useLocale()
  const cite = citeOf(sources, cited)
  if (!cite) return null
  const time = faMeetingStamp(cite.at)
  return (
    <button type="button" className="fa-mt-cite" aria-expanded={open} title={t('faWorkbench:mtg.quote')} onClick={onToggle}>
      <Link2 size={12} strokeWidth={1.8} aria-hidden="true" />
      <span>{cite.n > 1 ? t('faWorkbench:mtg.citeMany', { time, n: cite.n }) : time}</span>
    </button>
  )
}

/** 引到的原话：几点、谁说的、说了什么。 */
function Quote({ lines }: { lines: Cited }) {
  return (
    <div className="fa-mt-quote">
      {lines.map((line) => (
        <div key={line.i} className="fa-mt-tline">
          <span className="fa-mt-tat">{faMeetingStamp(line.at)}</span>
          <span className="fa-mt-twho">{line.speaker}</span>
          <span>{line.text}</span>
        </div>
      ))}
    </div>
  )
}

/** 清单里的一条：一段文字，可以带一行小字、一个勾、一个来源标记。 */
function DraftRow({
  k,
  text,
  sub,
  sources,
  cited,
  quote,
  onQuote,
  check,
  children,
}: {
  k: string
  text: ReactNode
  sub?: ReactNode
  sources: readonly FaMeetingSource[]
  cited: Cited
  /** 现在展开看着原话的是哪一条。 */
  quote: string | null
  onQuote: (k: string | null) => void
  /** 有勾的这一条：checked 是现在留没留。 */
  check?: { checked: boolean; label: string; onToggle: () => void }
  children?: ReactNode
}) {
  const open = quote === k
  return (
    <li className="fa-mt-li">
      <div className="fa-mt-row">
        {check ? <FaCheck className="fa-mt-chk" checked={check.checked} aria-label={check.label} onChange={check.onToggle} /> : null}
        <span className="fa-mt-main">
          {children}
          <span className="fa-mt-text">{text}</span>
          {sub ? <FaCxSub>{sub}</FaCxSub> : null}
        </span>
        <Cite sources={sources} cited={cited} open={open} onToggle={() => { onQuote(open ? null : k) }} />
      </div>
      {open ? <Quote lines={citedLinesOf(sources, cited)} /> : null}
    </li>
  )
}

function DraftSection({ title, trailing, children }: { title: string; trailing?: ReactNode; children: ReactNode }) {
  return (
    <div className="fa-mt-sec">
      <div className="fa-mt-hrow">
        <h4 className="fa-label">{title}</h4>
        {trailing}
      </div>
      {children}
    </div>
  )
}

const joined = (parts: ReadonlyArray<string | false | null | undefined>): string => parts.filter(Boolean).join(' · ')

export function MeetingDraftDetail({ item, busy, settle, onOpenDocument }: FaInboxDetailProps) {
  const { t, locale } = useLocale()
  const meeting = useFaMeeting()
  const load = useCallback(() => meeting.inboxItem(item.id), [meeting, item.id])
  const { data, error } = useFaResource<FaMeetingInboxView>(`fa-meeting-inbox:${item.id}`, load)
  const [skipTodos, setSkipTodos] = useState<ReadonlySet<number>>(() => new Set())
  const [keepSchedule, setKeepSchedule] = useState(true)
  const [keepFollowStatus, setKeepFollowStatus] = useState(true)
  /** 人改过的态度；没改是空串。 */
  const [disposition, setDisposition] = useState('')
  const [quote, setQuote] = useState<string | null>(null)

  if (error) return <FaCxError>{error}</FaCxError>
  const draft = data?.draft ?? null
  const cited = data?.cited ?? []
  const record = data?.record ?? null
  const documentId = record?.documentId ?? null
  const dealRoomId = record?.dealRoomId ?? null
  if (!draft || !record || !data) return <p className="fa-cx-item-meta">{t('faWorkbench:content.loading')}</p>

  const toggleTodo = (index: number): void => {
    setSkipTodos((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  const attitude = draft.attitude
  const chosen = disposition === '' ? attitude?.disposition ?? 'unknown' : disposition
  // 人改了态度：对接记录“改以后”的那一栏跟着改。
  const current = data.tracklog
  const preview = current && disposition !== ''
    ? { ...current, after: { ...current.after, disposition: disposition === 'unknown' ? null : t(FA_DISPOSITION_LABEL[disposition as FaEngagementDisposition]) } }
    : current
  const changes = preview ? tracklogChangesOf(preview, t) : []
  const followChanges = preview !== null && preview.before.followStatus !== preview.after.followStatus

  const confirm = (): Promise<boolean> => settle(async () => {
    const keepTodos = new Set(draft.todos.map((_, index) => index).filter((index) => !skipTodos.has(index)))
    await meeting.confirmInbox(item.id, {
      selection: selectionOf({ keepTodos, keepSchedule, keepFollowStatus, disposition: disposition || null }, draft.todos.length),
    })
  })
  const reject = (): Promise<boolean> => settle(async () => { await meeting.rejectInbox(item.id) })
  const theirs = (owner: 'us' | 'them'): string => t(owner === 'us' ? 'faWorkbench:mtg.ours' : 'faWorkbench:mtg.theirs')

  return (
    <div className="fa-mt-body">
      {draft.truncated ? <p className="fa-mt-note">{t('faWorkbench:mtg.truncated')}</p> : null}

      {draft.minutes.length ? (
        <DraftSection title={t('faWorkbench:mtg.minutes')}>
          <ul className="fa-mt-lists">
            {draft.minutes.map((point, index) => (
              <DraftRow key={index} k={`m${String(index)}`} text={point.text} sources={point.sources} cited={cited} quote={quote} onQuote={setQuote} />
            ))}
          </ul>
        </DraftSection>
      ) : null}

      {attitude ? (
        <DraftSection title={t('faWorkbench:mtg.disposition')}>
          <ul className="fa-mt-lists">
            <DraftRow k="a" text={attitude.reason} sources={attitude.sources} cited={cited} quote={quote} onQuote={setQuote}>
              <FaSelect className="fa-mt-select" aria-label={t('faWorkbench:mtg.disposition')} value={chosen} onChange={(event) => { setDisposition(event.currentTarget.value) }}>
                {ATTITUDES.map((value) => <option key={value} value={value}>{t(FA_DISPOSITION_LABEL[value as FaEngagementDisposition])}</option>)}
              </FaSelect>
            </DraftRow>
          </ul>
        </DraftSection>
      ) : null}

      {draft.nextSteps.length ? (
        <DraftSection title={t('faWorkbench:mtg.nextSteps')}>
          <ul className="fa-mt-lists">
            {draft.nextSteps.map((step, index) => (
              <DraftRow
                key={index}
                k={`n${String(index)}`}
                text={step.text}
                sub={joined([step.due ? t('faWorkbench:mtg.due', { date: faDayLabel(step.due) }) : '', theirs(step.owner)])}
                sources={step.sources}
                cited={cited}
                quote={quote}
                onQuote={setQuote}
              />
            ))}
          </ul>
        </DraftSection>
      ) : null}

      {draft.owed.length ? (
        <DraftSection title={t('faWorkbench:mtg.owed')}>
          <ul className="fa-mt-lists">
            {draft.owed.map((owed, index) => (
              <DraftRow
                key={index}
                k={`o${String(index)}`}
                text={owed.what}
                sub={theirs(owed.owner)}
                sources={owed.sources}
                cited={cited}
                quote={quote}
                onQuote={setQuote}
              />
            ))}
          </ul>
        </DraftSection>
      ) : null}

      {draft.todos.length ? (
        <DraftSection title={t('faWorkbench:mtg.todos')}>
          <ul className="fa-mt-lists">
            {draft.todos.map((todo, index) => (
              <DraftRow
                key={index}
                k={`t${String(index)}`}
                text={todo.title}
                sub={joined([
                  todo.deadline ? t('faWorkbench:mtg.deadline', { date: faDayLabel(todo.deadline) }) : '',
                  todo.deadlineDefault ? t('faWorkbench:mtg.deadlineDefault') : '',
                  todo.description,
                ])}
                sources={todo.sources}
                cited={cited}
                quote={quote}
                onQuote={setQuote}
                check={{ checked: !skipTodos.has(index), label: t('faWorkbench:mtg.keepTodo', { title: todo.title }), onToggle: () => { toggleTodo(index) } }}
              />
            ))}
          </ul>
        </DraftSection>
      ) : null}

      {draft.schedule ? (
        <DraftSection title={t('faWorkbench:mtg.schedule')}>
          <ul className="fa-mt-lists">
            <DraftRow
              k="s"
              text={draft.schedule.title}
              sub={joined([
                t('faWorkbench:mtg.when', { day: faMonthDay(draft.schedule.startTime), time: faTimeRange(draft.schedule.startTime, draft.schedule.endTime, locale) }),
                draft.schedule.locationType,
                draft.schedule.locationAddress,
              ])}
              sources={draft.schedule.sources}
              cited={cited}
              quote={quote}
              onQuote={setQuote}
              check={{ checked: keepSchedule, label: t('faWorkbench:mtg.keepSchedule'), onToggle: () => { setKeepSchedule(!keepSchedule) } }}
            />
          </ul>
        </DraftSection>
      ) : null}

      {changes.length ? (
        <DraftSection
          title={t('faWorkbench:mtg.tracklog')}
          trailing={followChanges ? (
            <label className="fa-mt-pick">
              <FaCheck checked={keepFollowStatus} onChange={(event) => { setKeepFollowStatus(event.currentTarget.checked) }} />
              {t('faWorkbench:mtg.keepFollowStatus')}
            </label>
          ) : undefined}
        >
          <dl className="fa-mt-kv">
            {changes.map((row) => (
              <div key={row.label} className="fa-mt-krow">
                <dt>{row.label}</dt>
                <dd>
                  {row.before === null
                    ? <span className="fa-mt-new">{t('faWorkbench:mtg.newRecord')}</span>
                    : <><span className="fa-cx-was">{row.before}</span><span className="fa-cx-arrow">→</span></>}
                  {row.after}
                </dd>
              </div>
            ))}
          </dl>
        </DraftSection>
      ) : null}

      {draft.uncertain.length ? (
        <DraftSection title={t('faWorkbench:mtg.uncertain')}>
          <ul className="fa-mt-lists">
            {draft.uncertain.map((one, index) => (
              <DraftRow key={index} k={`u${String(index)}`} text={one.text} sub={one.reason} sources={[]} cited={cited} quote={quote} onQuote={setQuote} />
            ))}
          </ul>
        </DraftSection>
      ) : null}

      <FaActs section>
        {documentId && dealRoomId ? (
          <FaLink onClick={() => { onOpenDocument({ roomId: dealRoomId, documentId }) }}>{t('faWorkbench:mtg.viewSource')}</FaLink>
        ) : null}
        <FaButton size="sm" variant="primary" disabled={busy} onClick={() => { void confirm() }}>{t('faWorkbench:confirm.confirm')}</FaButton>
        <FaButton size="sm" variant="ghost" disabled={busy} onClick={() => { void reject() }}>{t('faWorkbench:confirm.reject')}</FaButton>
      </FaActs>
    </div>
  )
}
