/**
 * 进展块剩下的三样：汇总行、待办、交割合计。
 * 汇总行里的赛道、轮次、金额点开就改；待办可以新建、改、删、勾完成，新建时网关自动在日程里占一小时。
 */
import { useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealTodo } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faDayBucket, faMonthDayTime } from '../format'
import { openTodos } from './model'
import { FaDash } from '../primitives'
import { FaActs, FaButton, FaConfirm, FaCxError, FaField, FaInline, FaInput, FaItem, FaLink, FaSection } from './atoms'

/** 同事的称呼：名字还没填时，本地当前用户显示成“我”。 */
function useNames(): (id: string | null | undefined) => string {
  const { rows } = useFaLibrary()
  const { t } = useLocale()
  return (id) => personName(rows, id, t)
}

export function SummaryLine({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const nameOf = useNames()
  const deal = project.deal
  const options = optionsOf(rows)
  const ts = project.tracklog.filter((row) => row.ts_issued_at).length

  const save = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields)
    rowsApi.apply('deals', saved)
    reload()
  })

  const cell = (label: string, children: ReactNode) => (
    <span className="fa-cx-sum"><span className="fa-cx-sum-k">{label}</span><span className="fa-cx-sum-v">{children}</span></span>
  )

  return (
    <div>
      <div className="fa-cx-summary-line">
        {cell(t('faWorkbench:summary.track'), (
          <FaInline label={t('faWorkbench:summary.track')} value={deal.track.join('、')} onSave={(value) => save({ track: value ? value.split(/[、,，]/).map((item) => item.trim()).filter(Boolean) : [] })} />
        ))}
        {cell(t('faWorkbench:summary.round'), (
          <FaInline
            label={t('faWorkbench:summary.round')}
            value={deal.funding_round ?? ''}
            kind="select"
            options={options.funding_round ?? []}
            onSave={(value) => save({ funding_round: value || null })}
          />
        ))}
        {cell(t('faWorkbench:summary.amount'), (
          <FaInline label={t('faWorkbench:summary.amount')} value={deal.funding_amount ?? ''} onSave={(value) => save({ funding_amount: value || null })} />
        ))}
        {cell(t('faWorkbench:summary.blurb'), deal.highlights ?? <FaDash />)}
        {cell(t('faWorkbench:summary.founder'), deal.founder ?? <FaDash />)}
        {cell(t('faWorkbench:summary.owner'), nameOf(deal.deal_owner) || <FaDash />)}
        {cell(t('faWorkbench:summary.inPlay'), project.tracklog.length ? t('faWorkbench:summary.inPlayValue', { n: project.tracklog.length }) : <FaDash />)}
        {cell(t('faWorkbench:summary.ts'), ts ? t('faWorkbench:summary.tsValue', { n: ts }) : <FaDash />)}
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </div>
  )
}

export function TodoSection({ project }: { project: FaListedProject }) {
  const { t, locale } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const nameOf = useNames()
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [form, setForm] = useState({ title: '', due: '', time: '14:00' })
  const me = rows?.profiles[0]?.id ?? null
  const todos = project.todos
  const open = openTodos(todos)
  const done = todos.filter((todo) => todo.completed)
  const now = new Date()

  const startEdit = (todo?: FaDealTodo) => {
    if (todo) {
      const at = new Date(todo.deadline)
      const pad = (value: number) => String(value).padStart(2, '0')
      setForm({
        title: todo.title,
        due: `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
        time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
      })
      setEditing(todo.id)
    } else {
      const pad = (value: number) => String(value).padStart(2, '0')
      setForm({ title: '', due: `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, time: '14:00' })
      setEditing('new')
    }
  }

  const save = () => {
    if (!form.title.trim() || !form.due) return
    const deadline = new Date(`${form.due}T${form.time || '14:00'}:00`).toISOString()
    void write.run(async (data, rowsApi) => {
      const fields = { title: form.title.trim(), deadline, assignees: me ? [me] : [] }
      const saved = editing === 'new'
        ? await data.create('deal_todos', { deal_id: project.dealId, ...fields })
        : await data.update('deal_todos', editing ?? '', fields)
      rowsApi.apply('deal_todos', saved)
      reload()
      setEditing(null)
    })
  }

  const toggle = (todo: FaDealTodo) => {
    void write.run(async (data, rowsApi) => {
      const saved = await data.update('deal_todos', todo.id, { completed: !todo.completed })
      rowsApi.apply('deal_todos', saved)
      reload()
    })
  }

  const row = (todo: FaDealTodo) => {
    const due = new Date(todo.deadline)
    const late = !todo.completed && due.getTime() < now.getTime()
    const dueToday = !todo.completed && !late && faDayBucket(todo.deadline) === 'today'
    const when = todo.completed ? '' : late
      ? ` · ${t('faWorkbench:todo.overdue', { n: Math.floor((now.getTime() - due.getTime()) / 86_400_000) })}`
      : dueToday ? ` · ${t('faWorkbench:todo.dueToday')}` : ''
    return (
      <div key={todo.id} className={`fa-cx-trow2${late ? ' fa-cx-is-late' : ''}${todo.completed ? ' fa-cx-is-done' : ''}`} data-fa-todo={todo.id}>
        <button
          type="button"
          className={`fa-cx-tck${todo.completed ? ' fa-cx-is-on' : ''}`}
          aria-label={todo.completed ? t('faWorkbench:todo.reopen') : t('faWorkbench:todo.done')}
          aria-pressed={todo.completed}
          onClick={() => { toggle(todo) }}
        >
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
        </button>
        <span className="fa-cx-tt">{todo.title}</span>
        <span className="fa-cx-to">{nameOf(todo.assignees[0]) || '—'}</span>
        <span className="fa-cx-td">{faMonthDayTime(todo.deadline, locale, now)}{when}</span>
        <span className="fa-cx-t-acts">
          {deleting === todo.id ? (
            <FaConfirm text={t('faWorkbench:todo.deleteConfirm')} onOk={() => {
              void write.run(async (data, rowsApi) => { await data.remove('deal_todos', todo.id); rowsApi.drop('deal_todos', todo.id); reload() })
              setDeleting(null)
            }} onCancel={() => { setDeleting(null) }} />
          ) : (
            <>
              <FaLink onClick={() => { startEdit(todo) }}>{t('faWorkbench:todo.edit')}</FaLink>
              <FaLink danger onClick={() => { setDeleting(todo.id) }}>{t('faWorkbench:content.delete')}</FaLink>
            </>
          )}
        </span>
      </div>
    )
  }

  return (
    <FaSection title={t('faWorkbench:todo.title')} count={open.length}>
      <div className="fa-sheet">
        {open.length ? open.map(row) : <FaItem><p className="fa-empty">{t('faWorkbench:todo.empty')}</p></FaItem>}
        {showDone ? done.map(row) : null}
      </div>
      <FaActs section>
        {editing === null ? <FaButton size="sm" onClick={() => { startEdit() }}>{t('faWorkbench:todo.new')}</FaButton> : null}
        {done.length > 0 ? <FaLink onClick={() => { setShowDone(!showDone) }}>{showDone ? t('faWorkbench:todo.hideDone') : t('faWorkbench:todo.showDone', { n: done.length })}</FaLink> : null}
      </FaActs>
      {editing !== null ? (
        <div className="fa-sheet">
          <FaItem>
            <div className="fa-cx-tf-grid">
              <FaField label={t('faWorkbench:todo.titleField')}>
                <FaInput aria-label={t('faWorkbench:todo.titleField')} value={form.title} onChange={(event) => { setForm({ ...form, title: event.currentTarget.value }) }} />
              </FaField>
              <FaField label={t('faWorkbench:todo.assignee')}>
                <span className="fa-cx-tag-chip">{nameOf(me)}</span>
              </FaField>
              <FaField label={t('faWorkbench:todo.deadline')}>
                <FaInput type="date" aria-label={t('faWorkbench:todo.deadline')} value={form.due} onChange={(event) => { setForm({ ...form, due: event.currentTarget.value }) }} />
              </FaField>
              <FaField label={t('faWorkbench:todo.time')}>
                <FaInput type="time" aria-label={t('faWorkbench:todo.time')} value={form.time} onChange={(event) => { setForm({ ...form, time: event.currentTarget.value }) }} />
              </FaField>
            </div>
            <FaActs>
              <FaButton variant="ghost" onClick={() => { setEditing(null) }}>{t('faWorkbench:content.cancel')}</FaButton>
              <FaButton variant="primary" disabled={!form.title.trim() || !form.due || write.busy} onClick={save}>
                {editing === 'new' ? t('faWorkbench:todo.new') : t('faWorkbench:content.save')}
              </FaButton>
            </FaActs>
            {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
          </FaItem>
        </div>
      ) : null}
      {write.error && editing === null ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaSection>
  )
}

/** 已交割的项目在进展最下面一行交割合计。明细在档案里改。 */
export function ClosingTotalLine({ project, onOpenProfile }: { project: FaListedProject; onOpenProfile: () => void }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const closings = rows?.deal_closings.filter((row) => row.deal_id === project.dealId) ?? []
  if (closings.length === 0) return null
  const sum = (key: 'investment_amount' | 'fa_fee') => closings.reduce((total, row) => total + Number(row[key] ?? 0), 0)
  return (
    <FaSection title={t('faWorkbench:closing.title')}>
      <div className="fa-sheet">
        <div className="fa-cx-total-row">
          <span>{t('faWorkbench:closing.total')}</span>
          <span>{sum('investment_amount').toLocaleString()} · {closings.length} {t('faWorkbench:closing.count')} · {t('faWorkbench:closing.fee')} {sum('fa_fee').toLocaleString()}</span>
          <FaLink onClick={onOpenProfile}>{t('faWorkbench:closing.detail')}</FaLink>
        </div>
      </div>
    </FaSection>
  )
}
