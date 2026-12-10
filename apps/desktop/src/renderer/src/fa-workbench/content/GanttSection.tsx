/**
 * 项目甘特图：节点 × 状态的点选表。
 * 一行一个工作节点：名字下面是超期天数和备注，右边是计划完成日，再右边五个状态圆点，当前状态是实心。
 * 点别的圆点直接改状态；改成重做或不适用要先填一句原因，填在行下面。点计划日能原地改日期。
 * 行按阶段分组：默认只展开当前所处的阶段（第一个有未完成项的组），其余阶段点阶段名展开；
 * 本次会话里手工展开过的阶段保持展开。签约前三项仍收成一行放在最上面（openPre），最后一组是复盘。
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
import { PICK_ORDER, currentGroup, lateOf, needsPlan, stageGroups, stateOf, tallyOf } from './gantt-status'
import { FaButton, FaCxError, FaInput, FaSection } from './atoms'

interface NodeRow {
  phase: string
  label: string
  state: FaItemState
  row: FaDealProgress | undefined
  late: number
  isReview: boolean
}

export function GanttSection({ project, steps = [] }: { project: FaListedProject; steps?: ReadonlyArray<{ name: string; gate: string | null }> }) {
  const { t } = useLocale()
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const [openPre, setOpenPre] = useState(false)
  /** 本次会话里手工开合过的阶段：显式的开合优先于默认（当前那一组默认展开）。 */
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>({})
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
  // 合计按这一屏列出来的项算：收起的那一组没列，不并进来（不然 Pitch 下面写着 0 项）
  const all = [...(plan.folded ? plan.items : plan.pre), ...(plan.review ? [REVIEW_ITEM] : [])]
  // 合计：分状态的几项，加上“没记录”的几项。没记录的不算进未开始
  const tallyOfRows = (phases: readonly string[]): string => {
    const { parts, unrecorded } = tallyOf(phases, progress, (state) => t(FA_ITEM_STATE_LABEL[state]))
    return [parts, unrecorded ? t('faWorkbench:item.unrecorded', { n: unrecorded }) : ''].filter(Boolean).join(' · ')
  }
  const tally = t('faWorkbench:item.count', { n: all.length, tally: tallyOfRows(all) })
  // 行按阶段分组：默认只展开当前所处的阶段；手工展开过的保持展开
  const groups = stageGroups(plan, steps, REVIEW_ITEM)
  const current = currentGroup(groups, progress)
  const isOpen = (group: { key: string; kind: string }): boolean =>
    group.kind === 'pre' ? openPre : overrides[group.key] ?? group.key === current
  const toggle = (group: { key: string; kind: string }): void => {
    if (group.kind === 'pre') { setOpenPre(!openPre); return }
    const open = isOpen(group)
    setOverrides((seen) => ({ ...seen, [group.key]: !open }))
  }
  // 这一帧画出来的行。没存成的那一行被折叠起来时，报错退到表尾。
  const shown = new Set(groups.filter(isOpen).flatMap((group) => group.items))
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
  const reviewRow = plan.review ? rowOf(REVIEW_ITEM, true) : null

  /** 写改动的统一入口：写成功就刷新整个工作台。没写成的，记住是哪一步工作，报错画在它那一行下面。 */
  const save = async (node: NodeRow, fields: Record<string, unknown>) => {
    setFailed(node.phase)
    const ok = await write.run(async (data, rowsApi) => {
      // 记录上是导进来的老叫法（“某某管理层访谈”）时，改的也是那一行，不另起一行
      const saved = node.row
        ? await data.update('deal_progress', node.row.id, fields)
        : await data.create('deal_progress', { deal_id: project.dealId, phase: node.phase, ...fields })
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

  /** 记重做：正在做、已经做完的项改回未开始以后，记成重做，别把做过的事抹掉。 */
  const redoFields = (node: NodeRow, note: string | null): Record<string, unknown> | null =>
    (node.state === 'doing' || node.state === 'done') ? { redo_at: today, redo_reason: note } : null
  /** 点一个状态圆点：重做和不适用要先填原因，别的当场改。改状态的日子当时就记上，动态里能看出哪一天改的。 */
  const pick = (node: NodeRow, next: FaItemState) => {
    if (!canEdit || node.isReview || next === node.state) return
    if (next === 'redo' || next === 'na') {
      setAsking({ phase: node.phase, mode: next })
      setReason('')
      return
    }
    // 正在做、已经做完的项改回未开始：记成重做，要一句为什么（已经做完的把做完的日子留着）
    const back = next === 'todo' ? redoFields(node, null) : null
    if (back) {
      setAsking({ phase: node.phase, mode: 'redo' })
      setReason('')
      return
    }
    const fields: Record<string, unknown> =
      next === 'done' ? { started: true, started_at: node.row?.started_at ?? today, ended: true, ended_at: today, not_applicable: false, not_applicable_reason: null, ...clearRedo }
        : next === 'doing' ? { started: true, started_at: node.row?.started_at ?? today, ended: false, ended_at: null, not_applicable: false, not_applicable_reason: null, ...clearRedo }
          : { started: false, started_at: null, ended: false, ended_at: null, not_applicable: false, not_applicable_reason: null, ...clearRedo }
    void save(node, fields)
  }

  const submitReason = (node: NodeRow) => {
    const note = reason.trim()
    if (!note || asking?.phase !== node.phase) return
    // 重做：没有记录的点重做算刚启动；已经做完的选重做，做完的日子留着，看得出做完过
    const keepEnd = node.state === 'done'
    void save(node, asking.mode === 'redo'
      ? { started: true, started_at: node.row?.started_at ?? today, redo_at: today, redo_reason: note, ...(keepEnd ? {} : { ended: false, ended_at: null }) }
      : { not_applicable: true, not_applicable_reason: note })
  }

  /** 确认复盘：把“复盘”这一项记完成。 */
  const confirmReview = async () => {
    const node = reviewRow
    if (!node) return
    void save(node, { ended: true, ended_at: today })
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
              if (event.key === 'Enter') void save(node, { planned_date: event.currentTarget.value || null })
            }}
          />
          <FaButton
            size="sm"
            disabled={write.busy}
            onClick={(event) => {
              const input = event.currentTarget.parentElement?.querySelector('input')
              void save(node, { planned_date: input?.value || null })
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
    // 带启动日、结束日：做过的项要能看出来哪天动的
    if (node.state === 'done' && node.row?.ended_at) sub.push(t('faWorkbench:item.doneOn', { date: faShortDay(node.row.ended_at) }))
    else if (node.row?.started_at && (node.state === 'doing' || node.state === 'redo')) sub.push(t('faWorkbench:item.since', { date: faShortDay(node.row.started_at) }))
    if (node.row?.redo_reason) sub.push(node.row.redo_reason)
    if (node.row?.not_applicable_reason) sub.push(node.row.not_applicable_reason)
    const planned = node.row?.planned_date
    const canPlan = canEdit && !node.isReview && needsPlan(node.state)
    // 上下键在两行之间走：落在圆点上的时候，跳过整行、跳到相邻的那一行对应的圆点（键盘一行一行看）
    const pickKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      const group = (event.currentTarget as HTMLElement).closest('.fa-gantt')
      if (!group) return
      const buttons = [...group.querySelectorAll<HTMLButtonElement>('.fa-gantt-row .fa-gantt-pick button:not(:disabled)')]
      const here = buttons.indexOf(event.currentTarget)
      const target = buttons[here + (event.key === 'ArrowDown' ? PICK_ORDER.length : -PICK_ORDER.length)]
      if (target) target.focus()
      // 到表尾还往下：焦点交给表后面那个能点的东西，不出表
      else if (event.key === 'ArrowDown') group.querySelector<HTMLElement>('.fa-gantt-more button, .fa-gantt-fold')?.focus()
    }
    return (
      <div className="fa-gantt-block" key={node.phase}>
        <div className="fa-gantt-row" data-phase={node.phase}>
          <span className="fa-gantt-nm">
            <span className="fa-gantt-t">{node.label}</span>
            {node.row ? null : <span className="fa-gantt-sub">{t('faWorkbench:item.noRecord')}</span>}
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
                onKeyDown={pickKey}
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
        {groups.map((group) => {
          if (!isOpen(group)) {
            // 收起的阶段：一行，点了展开。签约前那一组沿用原来的布局，只写做完了的那几项
            const parts = group.kind === 'pre'
              ? tallyOf(group.items, progress, (state) => t(FA_ITEM_STATE_LABEL[state])).parts
              : ''
            return (
              <button
                key={group.key} type="button" className="fa-gantt-fold" data-group={group.key} aria-expanded={false}
                aria-label={t('faWorkbench:stage.expand', { name: t(group.label) })} onClick={() => { toggle(group) }}
              >
                <span aria-hidden="true">▸</span>{t(group.label)}
                {parts ? <span className="fa-gantt-fold-n">{tallyOfRows(group.items)}</span> : null}
              </button>
            )
          }
          return (
            <div className="fa-gantt-group-wrap" key={group.key}>
              <button
                type="button" className="fa-gantt-fold" data-group={group.key} aria-expanded
                aria-label={t('faWorkbench:stage.collapse', { name: t(group.label) })} onClick={() => { toggle(group) }}
              >
                <span aria-hidden="true">▾</span>{t(group.label)}
                <span className="fa-gantt-fold-n">{tallyOfRows(group.items)}</span>
              </button>
              {group.kind === 'review' ? (() => {
                const node = reviewRow
                return node ? (
                  <>
                    {row(node)}
                    {node.state !== 'done' && node.row ? (
                      <div className="fa-gantt-more">
                        <FaButton size="sm" variant="primary" disabled={write.busy} onClick={() => { void confirmReview() }}>
                          {t('faWorkbench:status.confirmReview')}
                        </FaButton>
                      </div>
                    ) : null}
                  </>
                ) : null
              })() : group.items.map((phase) => row(rowOf(phase, false)))}
            </div>
          )
        })}
        {write.error && atTail ? (
          <div className="fa-gantt-fail fa-gantt-fail-tail" ref={failedNote}><FaCxError>{write.error.message}</FaCxError></div>
        ) : null}
      </div>
    </FaSection>
  )
}