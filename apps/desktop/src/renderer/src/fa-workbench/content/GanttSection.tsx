/**
 * 项目甘特图：节点 × 状态的点选表。
 * 一行一个工作节点：名字下面是超期天数和备注，右边是计划完成日，再右边五个状态圆点，当前状态是实心。
 * 点别的圆点直接改状态；改成重做或不适用要先填一句原因，填在行下面。点计划日能原地改日期。
 * 签约前三项收成一行放在最上面，点开逐项列出。已交割多一项“复盘”，确认后算完成。
 */
import { useEffect, useRef, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealProgress } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import {
  FA_ITEM_STATE_LABEL,
  FA_ITEM_STATE_MARK,
  faDay,
  faShortDay,
  progressOf,
  REVIEW_ITEM,
  type FaItemState,
} from './model'
import { PICK_ORDER, lateOf, needsPlan, stateOf, tallyOf } from './gantt-status'
import { FaButton, FaCxError, FaInput, FaSection } from './atoms'

interface NodeRow {
  phase: string
  label: string
  state: FaItemState
  row: FaDealProgress | undefined
  late: number
  isReview: boolean
}

export function GanttSection({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const [openPre, setOpenPre] = useState(false)
  const [asking, setAsking] = useState<{ phase: string; mode: 'redo' | 'na' } | null>(null)
  const [planEditing, setPlanEditing] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  /** 最近一次保存没成的那一行。报错画在这一行下面：表有十几行，画在表尾等于没画。 */
  const [failed, setFailed] = useState<string | null>(null)
  const failedNote = useRef<HTMLDivElement>(null)
  const plan = project.plan
  const progress = project.progress
  const today = faDay(new Date())
  const canEdit = project.life !== 'lose' && project.life !== 'pass'
  const all = [...(plan.folded ? plan.pre : []), ...plan.items, ...(plan.review ? [REVIEW_ITEM] : [])]
  const tally = t('faWorkbench:item.count', { n: all.length, tally: tallyOf(all, progress, (state) => t(FA_ITEM_STATE_LABEL[state])) })
  const body = plan.folded ? plan.items : plan.pre
  // 这一帧画出来的行。没存成的那一行被收起来了（签约前那一组）时，报错退到表尾。
  const shown = new Set([...body, ...(plan.folded && openPre ? plan.pre : []), ...(plan.review ? [REVIEW_ITEM] : [])])
  const atTail = write.error !== null && !(failed !== null && shown.has(failed))

  // 点的是贴着窗口下沿的那一行，或者报错刚从行下面挪到表尾时，报错会落在窗口外，滚进来一点。
  useEffect(() => {
    if (write.error) failedNote.current?.scrollIntoView({ block: 'nearest' })
  }, [write.error, atTail])

  const rowOf = (phase: string, isReview: boolean): NodeRow => {
    const row = progressOf(progress, phase)
    const state = stateOf(row, isReview)
    return { phase, label: isReview ? t('faWorkbench:item.review') : phase, state, row, late: lateOf(state, row, today), isReview }
  }

  /** 写改动的统一入口：写成功就刷新整个工作台。没写成的，记住是哪一步工作，报错画在它那一行下面。 */
  const save = async (phase: string, row: FaDealProgress | undefined, fields: Record<string, unknown>) => {
    setFailed(phase)
    const ok = await write.run(async (data, rowsApi) => {
      const saved = row
        ? await data.update('deal_progress', row.id, fields)
        : await data.create('deal_progress', { deal_id: project.dealId, phase, ...fields })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) {
      setFailed(null)
      setAsking(null)
      setPlanEditing(null)
      setReason('')
      reload()
    }
  }

  const clearRedo = { redo_at: null, redo_reason: null }

  /** 点一个状态圆点：重做和不适用要先填原因，别的当场改。 */
  const pick = (node: NodeRow, next: FaItemState) => {
    if (!canEdit || node.isReview || next === node.state) return
    if (next === 'redo' || next === 'na') {
      setAsking({ phase: node.phase, mode: next })
      setReason('')
      return
    }
    const fields: Record<string, unknown> =
      next === 'done' ? { started: true, ended: true, not_applicable: false, not_applicable_reason: null, ...clearRedo }
        : next === 'doing' ? { started: true, ended: false, ended_at: null, not_applicable: false, not_applicable_reason: null, ...clearRedo }
          : { started: false, started_at: null, ended: false, ended_at: null, not_applicable: false, not_applicable_reason: null, ...clearRedo }
    void save(node.phase, node.row, fields)
  }

  const submitReason = (node: NodeRow) => {
    const note = reason.trim()
    if (!note || asking?.phase !== node.phase) return
    void save(node.phase, node.row, asking.mode === 'redo'
      ? { started: true, redo_at: today, redo_reason: note, ended: false, ended_at: null }
      : { not_applicable: true, not_applicable_reason: note })
  }

  /** 确认复盘：把“复盘”这一项记完成。 */
  const confirmReview = async () => {
    const row = progressOf(progress, REVIEW_ITEM)
    if (!row) return
    setFailed(REVIEW_ITEM)
    const ok = await write.run(async (data, rowsApi) => {
      const saved = await data.update('deal_progress', row.id, { ended: true })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) reload()
  }

  /** 行下面那条：填原因，或者改计划完成日。两样不会同时开。 */
  const underRow = (node: NodeRow) => {
    if (asking?.phase === node.phase) {
      return (
        <div className="fa-gantt-more" key={`${node.phase}:why`}>
          <span>{t(asking.mode === 'redo' ? 'faWorkbench:item.redoReason' : 'faWorkbench:item.naReason')}</span>
          <FaInput
            aria-label={t(asking.mode === 'redo' ? 'faWorkbench:item.redoReason' : 'faWorkbench:item.naReason')}
            value={reason}
            onChange={(event) => { setReason(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submitReason(node)
              if (event.key === 'Escape') { setAsking(null); setReason('') }
            }}
          />
          <FaButton size="sm" variant="primary" disabled={!reason.trim() || write.busy} onClick={() => { submitReason(node) }}>
            {t('faWorkbench:content.save')}
          </FaButton>
          <button type="button" className="fa-gantt-quiet" onClick={() => { setAsking(null); setReason('') }}>{t('faWorkbench:content.cancel')}</button>
        </div>
      )
    }
    if (planEditing === node.phase) {
      return (
        <div className="fa-gantt-more" key={`${node.phase}:plan`}>
          <span>{t('faWorkbench:item.planned')}</span>
          <FaInput
            type="date"
            aria-label={`${node.label} · ${t('faWorkbench:item.planned')}`}
            defaultValue={node.row?.planned_date ?? ''}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Escape') setPlanEditing(null)
              if (event.key === 'Enter') void save(node.phase, node.row, { planned_date: event.currentTarget.value || null })
            }}
          />
          <FaButton
            size="sm"
            disabled={write.busy}
            onClick={(event) => {
              const input = event.currentTarget.parentElement?.querySelector('input')
              void save(node.phase, node.row, { planned_date: input?.value || null })
            }}
          >
            {t('faWorkbench:content.save')}
          </FaButton>
          <button type="button" className="fa-gantt-quiet" onClick={() => { setPlanEditing(null) }}>{t('faWorkbench:content.cancel')}</button>
        </div>
      )
    }
    return null
  }

  /** 一行节点：名字和小字、计划日、五个状态圆点。 */
  const row = (node: NodeRow) => {
    const sub: string[] = []
    if (node.late > 0) sub.push(t('faWorkbench:item.late', { n: node.late }))
    if (node.row?.redo_reason) sub.push(node.row.redo_reason)
    if (node.row?.not_applicable_reason) sub.push(node.row.not_applicable_reason)
    const planned = node.row?.planned_date
    const canPlan = canEdit && !node.isReview && needsPlan(node.state)
    return (
      <div className="fa-gantt-block" key={node.phase}>
        <div className="fa-gantt-row" data-phase={node.phase}>
          <span className="fa-gantt-nm">
            <span className="fa-gantt-t">{node.label}</span>
            {sub.length ? <span className={`fa-gantt-sub${node.late > 0 ? ' fa-gantt-is-late' : ''}`}>{sub.join(' · ')}</span> : null}
          </span>
          {canPlan ? (
            <button type="button" className={`fa-gantt-plan${node.late > 0 ? ' fa-gantt-is-late' : ''}`} onClick={() => { setPlanEditing(node.phase); setAsking(null) }}>
              {planned ? faShortDay(planned) : t('faWorkbench:item.setPlan')}
            </button>
          ) : (
            <span className="fa-gantt-plan fa-gantt-plan-static">{planned ? faShortDay(planned) : '—'}</span>
          )}
          {PICK_ORDER.map((state) => (
            <span className={`fa-gantt-pick fa-cx-is-${FA_ITEM_STATE_MARK[state]}`} key={state}>
              <button
                type="button"
                aria-pressed={node.state === state}
                aria-label={t('faWorkbench:item.setTo', { item: node.label, state: t(FA_ITEM_STATE_LABEL[state]) })}
                title={t(FA_ITEM_STATE_LABEL[state])}
                disabled={!canEdit || node.isReview || write.busy}
                onClick={() => { pick(node, state) }}
              ><i /></button>
            </span>
          ))}
        </div>
        {underRow(node)}
        {write.error && failed === node.phase ? (
          <div className="fa-gantt-fail" ref={failedNote}><FaCxError>{write.error.message}</FaCxError></div>
        ) : null}
      </div>
    )
  }

  const reviewRow = plan.review ? rowOf(REVIEW_ITEM, true) : null
  return (
    <FaSection title={t('faWorkbench:item.title')} trailing={<span className="fa-cx-item-meta">{tally}</span>}>
      <div className="fa-gantt" data-can-edit={canEdit}>
        <div className="fa-gantt-head" aria-hidden="true">
          <span>{t('faWorkbench:item.workItem')}</span>
          <span className="fa-gantt-head-plan">{t('faWorkbench:item.plannedShort')}</span>
          {PICK_ORDER.map((state) => (
            <span className="fa-gantt-head-pick" key={state}>{t(FA_ITEM_STATE_LABEL[state])}</span>
          ))}
        </div>
        {plan.folded && plan.pre.length ? (
          openPre ? (
            <>
              <div className="fa-gantt-group">{t('faWorkbench:item.preSigningGroup')}</div>
              {plan.pre.map((phase) => row(rowOf(phase, false)))}
              <button type="button" className="fa-gantt-fold" onClick={() => { setOpenPre(false) }}>
                <span aria-hidden="true">▾</span>{t('faWorkbench:item.foldPre')}
              </button>
            </>
          ) : (
            <button type="button" className="fa-gantt-fold" aria-expanded="false" onClick={() => { setOpenPre(true) }}>
              <span aria-hidden="true">▸</span>{t('faWorkbench:item.preSigning')}
              <span className="fa-gantt-fold-n">{tallyOf(plan.pre, progress, (state) => t(FA_ITEM_STATE_LABEL[state]))}</span>
            </button>
          )
        ) : null}
        {body.map((phase) => row(rowOf(phase, false)))}
        {reviewRow ? (
          <>
            {row(reviewRow)}
            {reviewRow.state !== 'done' && reviewRow.row ? (
              <div className="fa-gantt-more">
                <FaButton size="sm" variant="primary" disabled={write.busy} onClick={() => { void confirmReview() }}>
                  {t('faWorkbench:status.confirmReview')}
                </FaButton>
              </div>
            ) : null}
          </>
        ) : null}
        {write.error && atTail ? (
          <div className="fa-gantt-fail fa-gantt-fail-tail" ref={failedNote}><FaCxError>{write.error.message}</FaCxError></div>
        ) : null}
      </div>
    </FaSection>
  )
}