/**
 * 进展块的两样：待办、交割合计。
 * 待办照原型 docs/design/fa-project-tabs-redesign.html 的 .todos：顶上一条直接输入，回车就建（默认今天，焦点旁能换今天 / 明天 / 下周一）；
 * 下面按超期、今天、这周、以后分组，一行一条；悬停出现改和删；做完的收在“已完成”里。
 * 新建时网关自动在日程里占一小时。赛道、轮次、金额这些在进展最上面的 hero 里（StatusBlock）。
 */
import { useRef, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealTodo } from '../../../../shared/fa-data'
import { notifyFaTodayChanged } from '../FaWorkbenchContext'
import type { FaListedProject } from './FaProjectList'
import { meKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faDayBucket, faMonthDayTime } from '../format'
import { rowFee } from './DocumentSummaryBand'
import { faDaysBetween, faDay, openTodos } from './model'
import { FaConfirm, FaCxError, FaLink, FaSection } from './atoms'

/** 同事的称呼：名字还没填时，本地当前用户显示成“我”。 */
function useNames(): (id: string | null | undefined) => string {
  const { rows } = useFaLibrary()
  const { t } = useLocale()
  return (id) => personName(rows, id, t)
}

/** 快捷输入能直接选的几个日子。 */
type QuickWhen = 'today' | 'tomorrow' | 'nextWeek'

function dayOfWhen(when: QuickWhen, now = new Date()): string {
  const date = new Date(now)
  if (when === 'tomorrow') date.setDate(date.getDate() + 1)
  if (when === 'nextWeek') date.setDate(date.getDate() + ((1 - date.getDay() + 7) % 7 || 7))
  return faDay(date)
}

/** 一条待办落在哪一组。 */
type Bucket = 'late' | 'today' | 'week' | 'later'

const BUCKET_LABEL: Record<Bucket, string> = {
  late: 'faWorkbench:todo.groupLate',
  today: 'faWorkbench:todo.groupToday',
  week: 'faWorkbench:todo.groupWeek',
  later: 'faWorkbench:todo.groupLater',
}

function bucketOf(deadline: string, now: Date): { bucket: Bucket; late: number } {
  const day = faDay(new Date(deadline))
  const today = faDay(now)
  const late = faDaysBetween(day, today)
  if (late > 0) return { bucket: 'late', late }
  if (day === today) return { bucket: 'today', late: 0 }
  return { bucket: faDaysBetween(today, day) < 7 ? 'week' : 'later', late: 0 }
}

/** 头像：第一个字。 */
function initialOf(name: string): string {
  return name.slice(0, 1)
}

export function TodoSection({ project }: { project: FaListedProject }) {
  const { t, locale } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const nameOf = useNames()
  const [quick, setQuick] = useState('')
  const [when, setWhen] = useState<QuickWhen>('today')
  const [editing, setEditing] = useState<string | null>(null)
  const [showExpired, setShowExpired] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const quickRef = useRef<HTMLInputElement>(null)
  const me = meKey(rows)
  const todos = project.todos
  const open = openTodos(todos)
  const done = todos.filter((todo) => todo.completed)
  const now = new Date()
  const expired = open.filter((todo) => bucketOf(todo.deadline, now).bucket === 'late')
  const active = open.filter((todo) => bucketOf(todo.deadline, now).bucket !== 'late')

  const add = () => {
    const title = quick.trim()
    if (!title) return
    void write.run(async (data, rowsApi) => {
      const saved = await data.create('deal_todos', {
        deal_id: project.dealId,
        title,
        deadline: new Date(`${dayOfWhen(when, now)}T14:00:00`).toISOString(),
        assignees: me ? [me] : [],
      })
      rowsApi.apply('deal_todos', saved)
      reload()
      notifyFaTodayChanged()
    })
    setQuick('')
    quickRef.current?.focus()
  }

  const rename = (todo: FaDealTodo, title: string) => {
    const next = title.trim()
    setEditing(null)
    if (!next || next === todo.title) return
    void write.run(async (data, rowsApi) => {
      rowsApi.apply('deal_todos', await data.update('deal_todos', todo.id, { title: next }))
      reload()
    })
  }

  const toggle = (todo: FaDealTodo) => {
    void write.run(async (data, rowsApi) => {
      const saved = await data.update('deal_todos', todo.id, { completed: !todo.completed })
      rowsApi.apply('deal_todos', saved)
      reload()
      notifyFaTodayChanged()
    })
  }

  const row = (todo: FaDealTodo) => {
    const { bucket, late } = bucketOf(todo.deadline, now)
    const whenText = todo.completed
      ? ''
      : bucket === 'late' ? t('faWorkbench:todo.overdue', { n: Math.max(1, late) })
        : faDayBucket(todo.deadline) === 'today' ? t('faWorkbench:todo.dueToday')
          : bucket === 'week' ? faMonthDayTime(todo.deadline, locale, now)
            : faMonthDayTime(todo.deadline, locale, now)
    const who = nameOf(todo.assignees[0])
    return (
      <div
        key={todo.id}
        className={`fa-pt-td${bucket === 'late' && !todo.completed ? ' fa-pt-is-late' : ''}${todo.completed ? ' fa-pt-is-done' : ''}`}
        data-fa-todo={todo.id}
        tabIndex={-1}
        onDoubleClick={() => { setEditing(todo.id) }}
      >
        <button
          type="button"
          className={`fa-pt-ck${todo.completed ? ' fa-pt-is-on' : ''}`}
          aria-label={todo.completed ? t('faWorkbench:todo.reopen') : t('faWorkbench:todo.done')}
          aria-pressed={todo.completed}
          onClick={() => { toggle(todo) }}
        >
          <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
        </button>
        {editing === todo.id ? (
          <input
            className="fa-pt-td-edit"
            autoFocus
            defaultValue={todo.title}
            aria-label={t('faWorkbench:todo.titleField')}
            onBlur={(event) => { rename(todo, event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); rename(todo, event.currentTarget.value) }
              if (event.key === 'Escape') setEditing(null)
            }}
          />
        ) : (
          <span className="fa-pt-tt">{todo.title}</span>
        )}
        <span className={`fa-pt-due fa-pt-is-${bucket === 'late' ? 'late' : bucket === 'today' ? 'today' : 'soon'}`}>{whenText}</span>
        {who ? <span className="fa-pt-av" title={who}>{initialOf(who)}</span> : <span />}
        <span className="fa-pt-rowacts">
          <button type="button" className="fa-pt-iconbtn" aria-label={t('faWorkbench:todo.edit')} onClick={() => { setEditing(todo.id) }}>改</button>
          {deleting === todo.id ? (
            <FaConfirm text={t('faWorkbench:todo.deleteConfirm')} onOk={() => {
              void write.run(async (data, rowsApi) => { await data.remove('deal_todos', todo.id); rowsApi.drop('deal_todos', todo.id); reload(); notifyFaTodayChanged() })
              setDeleting(null)
            }} onCancel={() => { setDeleting(null) }} />
          ) : (
            <button type="button" className="fa-pt-iconbtn fa-pt-is-danger" aria-label={t('faWorkbench:content.delete')} onClick={() => { setDeleting(todo.id) }}>删</button>
          )}
        </span>
      </div>
    )
  }

  const groups: Array<{ key: Bucket; items: FaDealTodo[] }> = (['today', 'week', 'later'] as const)
    .map((key) => ({ key, items: active.filter((todo) => bucketOf(todo.deadline, now).bucket === key) }))
    .filter((group) => group.items.length)

  return (
    <FaSection title={t('faWorkbench:todo.title')} count={active.length}>
      <div className="fa-pt-todos">
        <div className="fa-pt-qa">
          <input
            ref={quickRef}
            value={quick}
            placeholder={t('faWorkbench:todo.quickPlaceholder')}
            aria-label={t('faWorkbench:todo.new')}
            onChange={(event) => { setQuick(event.currentTarget.value) }}
            onKeyDown={(event) => { if (event.key === 'Enter') add() }}
          />
          <span className="fa-pt-when" role="radiogroup" aria-label={t('faWorkbench:todo.deadline')}>
            {(['today', 'tomorrow', 'nextWeek'] as const).map((key) => (
              <button key={key} type="button" role="radio" aria-checked={when === key} className={when === key ? 'fa-pt-is-on' : undefined} onClick={() => { setWhen(key); quickRef.current?.focus() }}>
                {t(key === 'today' ? 'faWorkbench:todo.whenToday' : key === 'tomorrow' ? 'faWorkbench:todo.whenTomorrow' : 'faWorkbench:todo.whenNextWeek')}
              </button>
            ))}
          </span>
        </div>
        {groups.length ? groups.map((group) => (
          <div key={group.key}>
            <div className={`fa-pt-tg fa-pt-is-${group.key}`}><i aria-hidden="true" />{t(BUCKET_LABEL[group.key])}</div>
            {group.items.map(row)}
          </div>
        )) : (
          <div className="fa-pt-empty">
            <b>{t('faWorkbench:todo.emptyTitle')}</b>
            {t('faWorkbench:todo.emptyHint')}
          </div>
        )}
        {showExpired && expired.length > 0 ? <div className="fa-pt-tg fa-pt-is-late"><i aria-hidden="true" />{t(BUCKET_LABEL.late)}</div> : null}
        {showExpired ? expired.map(row) : null}
        {showDone && done.length > 0 ? <div className="fa-pt-tg"><i aria-hidden="true" />{t('faWorkbench:todo.groupDone')}</div> : null}
        {showDone ? done.map(row) : null}
        <div className="fa-pt-todo-foot">
          <span>
            {expired.length > 0 ? <FaLink onClick={() => { setShowExpired(!showExpired) }}>{showExpired ? t('faWorkbench:todo.hideExpired') : t('faWorkbench:todo.showExpired', { n: expired.length })}</FaLink> : null}
            {expired.length > 0 && done.length > 0 ? ' · ' : null}
            {done.length > 0 ? <FaLink onClick={() => { setShowDone(!showDone) }}>{showDone ? t('faWorkbench:todo.hideDone') : t('faWorkbench:todo.showDone', { n: done.length })}</FaLink> : null}
          </span>
          <span className="fa-pt-faint">{t('faWorkbench:todo.footNote')}</span>
        </div>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaSection>
  )
}

/** 已交割的项目在进展最下面一行交割合计。明细在档案里改。 */
export function ClosingTotalLine({ project, onOpenProfile }: { project: FaListedProject; onOpenProfile: () => void }) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const closings = rows?.deal_closings.filter((row) => row.deal_id === project.dealId) ?? []
  if (closings.length === 0) return null
  const sum = (key: 'investment_amount') => closings.reduce((total, row) => total + Number(row[key] ?? 0), 0)
  // 顾问费按投资额 × 费率算（和档案、摘要带共用一处），不读存下来的那一列：交割行改了费率，这里立刻跟上。
  const fee = closings.reduce((total, row) => total + rowFee(row.investment_amount, row.fee_rate, project.deal.fa_fee_rate), 0)
  return (
    <FaSection title={t('faWorkbench:closing.title')}>
      <div className="fa-sheet">
        <div className="fa-cx-total-row">
          <span>{t('faWorkbench:closing.total')}</span>
          <span>{Number((sum('investment_amount') / 10000).toFixed(2)).toLocaleString(locale, { maximumFractionDigits: 2 })}{t('faWorkbench:money.commonUnit')} · {closings.length} {t('faWorkbench:closing.count')} · {t('faWorkbench:closing.fee')} {Number((fee / 10000).toFixed(2)).toLocaleString(locale, { maximumFractionDigits: 2 })}{t('faWorkbench:money.commonUnit')}</span>
          <FaLink onClick={onOpenProfile}>{t('faWorkbench:closing.detail')}</FaLink>
        </div>
      </div>
    </FaSection>
  )
}