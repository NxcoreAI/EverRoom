/**
 * 进展块的两样：待办、交割合计。
 * 待办可以新建、改、删、勾完成，新建时网关自动在日程里占一小时。
 * 赛道、轮次、金额这些原来在一条汇总行里，现在在进展最上面的概览带里（ProgressOverview）。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealTodo } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { meKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faDayBucket, faMonthDayTime } from '../format'
import { rowFee } from './DocumentSummaryBand'
import { openTodos } from './model'
import { FaActs, FaButton, FaConfirm, FaCxError, FaField, FaInput, FaItem, FaLink, FaSection } from './atoms'

/** 同事的称呼：名字还没填时，本地当前用户显示成“我”。 */
function useNames(): (id: string | null | undefined) => string {
  const { rows } = useFaLibrary()
  const { t } = useLocale()
  return (id) => personName(rows, id, t)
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
  const me = meKey(rows)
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
    // 到期看哪一天，不看到期那一刻：今天 14:00 的待办，三点看还是“今天到期”，过完今天才算超期
    const dueDay = faDayBucket(todo.deadline)
    const late = !todo.completed && dueDay === 'earlier'
    const dueToday = !todo.completed && dueDay === 'today'
    const when = todo.completed ? '' : late
      ? ` · ${t('faWorkbench:todo.overdue', { n: Math.max(1, Math.ceil((now.getTime() - new Date(todo.deadline).getTime()) / 86_400_000)) })}`
      : dueToday ? ` · ${t('faWorkbench:todo.dueToday')}` : ''
    return (
      // 会议卡上点一条待办会滚到这里、把焦点给它。
      <div key={todo.id} className={`fa-cx-trow2${late ? ' fa-cx-is-late' : ''}${todo.completed ? ' fa-cx-is-done' : ''}`} data-fa-todo={todo.id} tabIndex={-1}>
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
