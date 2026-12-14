/**
 * 点开轨道上的一格：这一项的明细和能做的操作。
 * 上面是名字和状态，中间是日期、几天、谁负责、超期和重做的原因，下面是标记完成 / 要重做 / 改计划日。
 * 状态怎么改和甘特图一节共用一套规则（GanttSection 的 save / pick），这里只把入口换成“点开一格”。
 * 画法照原型 docs/design/fa-project-tabs-redesign.html 的 .item-detail。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealProgress } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { isPerson, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { FA_ITEM_STATE_LABEL, faDay, faDaysBetween, faShortDay, progressOf, REVIEW_ITEM, type FaItemState } from './model'

/** 表里记的是带时区的时刻，日期取本地的这一天。 */
const dayOf = (iso: string | null | undefined): string => (iso ? faDay(new Date(iso)) : '')
import { faMonthDay } from '../format'
import { stateOf } from './gantt-status'
import { FaButton, FaCxError, FaInput } from './atoms'

const STATE_TONE: Record<FaItemState, string> = { done: 'done', doing: 'live', redo: 'redo', todo: 'todo', na: 'na' }

export function StageDetail({
  project,
  phase,
  onClose,
}: {
  project: FaListedProject
  phase: string
  onClose: () => void
}) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const today = faDay(new Date())
  const isReview = phase === REVIEW_ITEM
  const row = progressOf(project.progress, phase) as FaDealProgress | undefined
  const state = stateOf(row, isReview)
  const canEdit = project.life !== 'lose' && project.life !== 'pass' && !isReview
  const [asking, setAsking] = useState<'redo' | 'na' | 'plan' | null>(null)
  const [reason, setReason] = useState('')
  const [plan, setPlan] = useState(row?.planned_date ?? '')

  /** 写改动：成功以后重取；失败的原因留在这一块里。 */
  const save = async (fields: Record<string, unknown>) => {
    const ok = await write.run(async (data, rowsApi) => {
      const saved = row
        ? await data.update('deal_progress', row.id, fields)
        : await data.create('deal_progress', { deal_id: project.dealId, phase, ...fields })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) {
      setAsking(null)
      setReason('')
      reload()
    }
  }

  const clearRedo = { redo_at: null, redo_reason: null }
  const markDone = () => void save({ started: true, started_at: row?.started_at ?? today, ended: true, ended_at: today, not_applicable: false, not_applicable_reason: null, ...clearRedo })
  const markRedo = () => void save({ started: true, started_at: row?.started_at ?? today, redo_at: today, redo_reason: reason.trim(), ...(state === 'done' ? {} : { ended: false, ended_at: null }) })
  const markNa = () => void save({ not_applicable: true, not_applicable_reason: reason.trim() })
  const markDoing = () => void save({ started: true, started_at: row?.started_at ?? today, ended: false, ended_at: null, not_applicable: false, not_applicable_reason: null, ...clearRedo })

  // 这一项现在是什么情况，一句话
  let meta: string
  if (state === 'done' && row?.ended_at) meta = t('faWorkbench:stageDetail.doneMeta', { start: faShortDay(dayOf(row.started_at)), end: faShortDay(dayOf(row.ended_at)), n: row.started_at ? faDaysBetween(dayOf(row.started_at), dayOf(row.ended_at)) + 1 : 1 })
  else if (state === 'doing') meta = t('faWorkbench:stageDetail.doingMeta', { start: faShortDay(dayOf(row?.started_at) || today), n: row?.started_at ? faDaysBetween(dayOf(row.started_at), today) + 1 : 1 })
  else if (state === 'redo' && row?.redo_at) meta = t('faWorkbench:stageDetail.redoMeta', { date: faShortDay(dayOf(row.redo_at)), why: row.redo_reason ?? '' })
  else if (state === 'na') meta = row?.not_applicable_reason ?? t('faWorkbench:item.na')
  else meta = row?.planned_date ? t('faWorkbench:stageDetail.todoMeta', { date: faMonthDay(row.planned_date) }) : t('faWorkbench:stageDetail.todoMetaNone')

  const late = (state === 'doing' || state === 'redo') && row?.planned_date ? faDaysBetween(row.planned_date, today) : 0
  const people = [...new Set([project.deal.deal_owner, ...(project.deal.team_members ?? [])].filter(isPerson))].slice(0, 3).map((id) => personName(rows, id, t))

  return (
    <section className="fa-pt-detail" aria-label={phase} data-phase={phase}>
      <div className="fa-pt-detail-top">
        <div className="fa-pt-detail-title">
          <h4>{isReview ? t('faWorkbench:item.review') : phase}</h4>
          <span className={`fa-pt-st fa-pt-st-${STATE_TONE[state]}`}>{t(FA_ITEM_STATE_LABEL[state])}</span>
        </div>
        <button type="button" className="fa-pt-iconbtn" aria-label={t('faWorkbench:stageDetail.close')} onClick={onClose}>×</button>
      </div>
      <p className="fa-pt-detail-meta">
        {meta}
        {late > 0 ? <b className="fa-pt-is-late"> · {t('faWorkbench:item.late', { n: late })}</b> : null}
        {people.length ? <span> · {t('faWorkbench:stageDetail.owner')} {people.join('、')}</span> : null}
      </p>
      {canEdit ? (
        <div className="fa-pt-detail-acts">
          {state === 'done' ? (
            <FaButton size="sm" onClick={() => { setAsking('redo'); setReason('') }}>{t('faWorkbench:item.undo')}</FaButton>
          ) : state === 'todo' ? (
            <FaButton size="sm" onClick={markDoing} disabled={write.busy}>{t('faWorkbench:item.markStart')}</FaButton>
          ) : null}
          {state === 'doing' || state === 'redo' ? (
            <FaButton size="sm" variant="primary" onClick={markDone} disabled={write.busy}>{t('faWorkbench:item.markDone')}</FaButton>
          ) : null}
          {asking === null && (state === 'doing' || state === 'done') ? (
            <FaButton size="sm" variant="ghost" onClick={() => { setAsking('redo'); setReason('') }}>{t('faWorkbench:item.redo')}</FaButton>
          ) : null}
          {asking === null && state !== 'na' ? (
            <FaButton size="sm" variant="ghost" onClick={() => { setAsking('na'); setReason('') }}>{t('faWorkbench:item.markNa')}</FaButton>
          ) : null}
          {asking === null ? (
            <FaButton size="sm" variant="ghost" onClick={() => { setPlan(row?.planned_date ?? ''); setAsking('plan') }}>{t('faWorkbench:item.planned')}</FaButton>
          ) : null}
        </div>
      ) : null}
      {asking === 'redo' || asking === 'na' ? (
        <div className="fa-pt-detail-form">
          <FaInput
            aria-label={t(asking === 'redo' ? 'faWorkbench:item.redoReason' : 'faWorkbench:item.naReason')}
            placeholder={t(asking === 'redo' ? 'faWorkbench:item.redoReason' : 'faWorkbench:item.naReason')}
            value={reason}
            autoFocus
            onChange={(event) => { setReason(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && reason.trim()) (asking === 'redo' ? markRedo : markNa)()
              if (event.key === 'Escape') setAsking(null)
            }}
          />
          <FaButton size="sm" disabled={!reason.trim() || write.busy} onClick={() => { (asking === 'redo' ? markRedo : markNa)() }}>{t('faWorkbench:content.save')}</FaButton>
          <button type="button" className="fa-pt-quiet" onClick={() => { setAsking(null) }}>{t('faWorkbench:content.cancel')}</button>
        </div>
      ) : null}
      {asking === 'plan' ? (
        <div className="fa-pt-detail-form">
          <FaInput type="date" aria-label={t('faWorkbench:item.planned')} value={plan} onChange={(event) => { setPlan(event.currentTarget.value) }} />
          <FaButton size="sm" disabled={write.busy} onClick={() => { void save({ planned_date: plan || null }) }}>{t('faWorkbench:content.save')}</FaButton>
          <button type="button" className="fa-pt-quiet" onClick={() => { setAsking(null) }}>{t('faWorkbench:content.cancel')}</button>
        </div>
      ) : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </section>
  )
}