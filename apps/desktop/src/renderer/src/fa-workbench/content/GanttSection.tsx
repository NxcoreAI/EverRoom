/**
 * 项目甘特图：一行一项工作，五种状态、启动和结束日期、计划完成日。
 * 签约前三项在执行中以后收成一行放在最上面；已交割另加“复盘”。点开一行能改状态和计划完成日。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealProgress } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import {
  FA_ITEM_STATE_LABEL,
  FA_ITEM_STATE_MARK,
  faDay,
  faDaysBetween,
  faShortDay,
  itemState,
  progressOf,
  REVIEW_ITEM,
  type FaItemState,
} from './model'
import { FaActs, FaButton, FaCxError, FaInput, FaLink, FaReasons, FaSection } from './atoms'

const ITEMS_ORDER: readonly FaItemState[] = ['done', 'doing', 'redo', 'todo', 'na']

/** 几项工作的合计：已完成几项、进行中几项…… */
function tallyOf(phases: readonly string[], progress: readonly FaDealProgress[], labels: (state: FaItemState) => string): string {
  return ITEMS_ORDER
    .map((state) => ({ state, count: phases.filter((phase) => itemState(progressOf(progress, phase)) === state).length }))
    .filter((entry) => entry.count > 0)
    .map((entry) => `${labels(entry.state)} ${String(entry.count)}`)
    .join(' · ')
}

/** 一项工作的行：状态点、名称、日期、状态。进行中和重做中的带计划完成日，过了日子算超期。 */
function ItemRow({ phase, row, state, late, onOpen }: {
  phase: string
  row: FaDealProgress | undefined
  state: FaItemState
  late: number
  onOpen: () => void
}) {
  const { t } = useLocale()
  const sub: string[] = []
  if ((state === 'doing' || state === 'redo') && row?.planned_date) sub.push(t('faWorkbench:item.plan', { date: faShortDay(row.planned_date) }))
  if (row?.redo_reason) sub.push(row.redo_reason)
  if (row?.not_applicable_reason) sub.push(row.not_applicable_reason)
  const start = faShortDay(row?.started_at ?? null)
  const date = state === 'todo' || state === 'na' ? '—'
    : state === 'doing' || state === 'redo' ? (start ? t('faWorkbench:item.since', { date: start }) : '—')
    : `${start} → ${faShortDay(row?.ended_at ?? null)}`
  return (
    <button type="button" className={`fa-cx-srow fa-cx-is-${FA_ITEM_STATE_MARK[state]}${late > 0 ? ' fa-cx-is-late' : ''}`} onClick={onOpen} aria-expanded="false" aria-label={phase}>
      <span className="fa-cx-smark" aria-hidden="true" />
      <span className="fa-cx-sbody">
        <span className="fa-cx-sname">{phase}</span>
        {sub.length ? <span className="fa-cx-s-sub">{sub.join(' · ')}</span> : null}
      </span>
      <span className="fa-cx-sright">
        <span className="fa-cx-sdate">{date}</span>
        <span className="fa-cx-sstate">
          {t(FA_ITEM_STATE_LABEL[state])}
          {late > 0 ? ` · ${t('faWorkbench:item.late', { n: late })}` : ''}
        </span>
      </span>
    </button>
  )
}

type Mode = 'none' | 'redo' | 'na'

/** 点开一项以后能做的事：记启动、记完成、改回未开始、重做（填原因）、不适用（填原因）、改计划完成日。 */
function ItemEditor({ project, phase, row, onDone }: { project: FaListedProject; phase: string; row: FaDealProgress | undefined; onDone: () => void }) {
  const { t } = useLocale()
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const [planned, setPlanned] = useState(row?.planned_date ?? '')
  const [reason, setReason] = useState('')
  const [mode, setMode] = useState<Mode>('none')
  const today = faDay(new Date())
  const state = itemState(row)

  const save = async (fields: Record<string, unknown>) => {
    const ok = await write.run(async (data, rowsApi) => {
      const saved = row
        ? await data.update('deal_progress', row.id, fields)
        : await data.create('deal_progress', { deal_id: project.dealId, phase, ...fields })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) {
      reload()
      onDone()
    }
  }

  return (
    <div className="fa-cx-item-editor">
      <FaActs>
        {state === 'todo' || state === 'na' ? <FaButton size="sm" onClick={() => { void save({ started: true, not_applicable: false, not_applicable_reason: null }) }}>{t('faWorkbench:item.markStart')}</FaButton> : null}
        {state !== 'done' && state !== 'na' ? <FaButton size="sm" variant="primary" onClick={() => { void save({ ended: true }) }}>{t('faWorkbench:item.markDone')}</FaButton> : null}
        {state === 'doing' || state === 'redo' ? <FaLink onClick={() => { setMode('redo') }}>{t('faWorkbench:item.redo')}</FaLink> : null}
        {state !== 'na' ? <FaLink onClick={() => { setMode('na') }}>{t('faWorkbench:item.markNa')}</FaLink> : null}
        {(state !== 'todo' || row) ? (
          <FaLink onClick={() => { void save({ started: false, started_at: null, ended: false, ended_at: null, not_applicable: false, not_applicable_reason: null, redo_at: null, redo_reason: null }) }}>
            {t('faWorkbench:item.undo')}
          </FaLink>
        ) : null}
      </FaActs>
      {mode !== 'none' ? (
        <FaReasons label={mode === 'redo' ? t('faWorkbench:item.redoReason') : t('faWorkbench:item.naReason')}>
          <FaInput
            aria-label={mode === 'redo' ? t('faWorkbench:item.redoReason') : t('faWorkbench:item.naReason')}
            value={reason}
            onChange={(event) => { setReason(event.currentTarget.value) }}
          />
          <FaButton
            size="sm"
            variant="primary"
            disabled={!reason.trim() || write.busy}
            onClick={() => {
              void save(mode === 'redo'
                ? { started: true, redo_at: today, redo_reason: reason.trim(), ended: false, ended_at: null }
                : { not_applicable: true, not_applicable_reason: reason.trim() })
            }}
          >
            {t('faWorkbench:content.save')}
          </FaButton>
          <FaLink onClick={() => { setMode('none'); setReason('') }}>{t('faWorkbench:content.cancel')}</FaLink>
        </FaReasons>
      ) : null}
      <FaReasons label={t('faWorkbench:item.planned')}>
        <FaInput type="date" aria-label={t('faWorkbench:item.planned')} value={planned} onChange={(event) => { setPlanned(event.currentTarget.value) }} />
        <FaButton size="sm" disabled={planned === (row?.planned_date ?? '') || write.busy} onClick={() => { void save({ planned_date: planned || null }) }}>
          {t('faWorkbench:content.save')}
        </FaButton>
      </FaReasons>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </div>
  )
}

export function GanttSection({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const [openPhase, setOpenPhase] = useState<string | null>(null)
  const [preOpen, setPreOpen] = useState(false)
  const plan = project.plan
  const progress = project.progress
  const today = faDay(new Date())
  const all = [...(plan.folded ? plan.pre : []), ...plan.items, ...(plan.review ? [REVIEW_ITEM] : [])]
  const tally = t('faWorkbench:item.count', { n: all.length, tally: tallyOf(all, progress, (state) => t(FA_ITEM_STATE_LABEL[state])) })

  const lateOf = (phase: string, state: FaItemState): number => {
    const planned = progressOf(progress, phase)?.planned_date
    return (state === 'doing' || state === 'redo') && planned ? faDaysBetween(planned, today) : 0
  }
  const row = (phase: string) => {
    const isReview = phase === REVIEW_ITEM
    const state: FaItemState = isReview
      ? (progressOf(progress, REVIEW_ITEM)?.ended ? 'done' : progressOf(progress, REVIEW_ITEM) ? 'doing' : 'todo')
      : itemState(progressOf(progress, phase))
    const open = openPhase === phase
    return (
      <div key={phase}>
        <ItemRow
          phase={isReview ? t('faWorkbench:item.review') : phase}
          row={progressOf(progress, phase)}
          state={state}
          late={lateOf(phase, state)}
          onOpen={() => { setOpenPhase(open ? null : phase) }}
        />
        {open ? (
          isReview
            ? (state === 'doing' ? (
              <div className="fa-cx-item-editor">
                <FaActs>
                  <FaButton size="sm" variant="primary" onClick={() => { void confirmReview() }}>{t('faWorkbench:status.confirmReview')}</FaButton>
                </FaActs>
              </div>
            ) : null)
            : <ItemEditor project={project} phase={phase} row={progressOf(progress, phase)} onDone={() => { setOpenPhase(null) }} />
        ) : null}
      </div>
    )
  }

  const confirmReview = async () => {
    const item = progressOf(progress, REVIEW_ITEM)
    if (!item) return
    const ok = await write.run(async (data, rowsApi) => {
      const saved = await data.update('deal_progress', item.id, { ended: true })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) {
      reload()
      setOpenPhase(null)
    }
  }

  const listed = plan.folded ? plan.items : plan.pre
  return (
    <FaSection title={t('faWorkbench:item.title')} trailing={<span className="fa-cx-item-meta">{tally}</span>}>
      <div className="fa-sheet">
        <div className="fa-cx-item">
          <div className="fa-cx-srow fa-cx-is-head" aria-hidden="true">
            <span />
            <span className="fa-cx-sbody">{t('faWorkbench:item.workItem')}</span>
            <span className="fa-cx-sright"><span className="fa-cx-sdate">{t('faWorkbench:item.startEnd')}</span><span className="fa-cx-sstate">{t('faWorkbench:item.state')}</span></span>
          </div>
          <div className="fa-cx-steps">
            {plan.folded && plan.pre.length ? (
              preOpen ? (
                <>
                  <div className="fa-cx-sgroup">{t('faWorkbench:item.preSigningGroup')}</div>
                  {plan.pre.map(row)}
                  <button type="button" className="fa-cx-link fa-cx-steps-more" onClick={() => { setPreOpen(false) }}>{t('faWorkbench:item.foldPre')}</button>
                </>
              ) : (
                <button type="button" className="fa-cx-sgroup fa-cx-is-fold" aria-expanded="false" onClick={() => { setPreOpen(true) }}>
                  {t('faWorkbench:item.preSigningGroup')}
                  <span>{tallyOf(plan.pre, progress, (state) => t(FA_ITEM_STATE_LABEL[state]))}</span>
                </button>
              )
            ) : null}
            {plan.folded ? <div className="fa-cx-sgroup fa-cx-is-now">{project.status}</div> : null}
            {listed.map(row)}
            {plan.review ? row(REVIEW_ITEM) : null}
          </div>
          {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
        </div>
      </div>
    </FaSection>
  )
}
