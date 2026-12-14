/**
 * 进展 hero 下面的三样：工作项路线（四段的轨道、在办焦点条、有数据时的关键数字），和负责人、创始人、赛道。
 * 轨道替代了原来单独一节的甘特图：一段一项，点一下看那一项的明细（StageDetail），左右键在项之间走。
 * 画法照原型 docs/design/fa-project-tabs-redesign.html 的 .route / .facts。
 * 关键数字不再单独摆“等你确认”“待办”两格：那一侧就在同一屏的等你确认和待办两张卡上；
 * 投资情况（在接触了几家、下一步等谁）还在，点了去投资人页的对应位置。
 */
import type { KeyboardEvent, ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { isPerson, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faDay, faDaysBetween, faShortDay, investorStatusOf, openTodos } from './model'
import { focusItems, nextMilestone, routeStages } from './route'
import { FaCxError, FaInline } from './atoms'

/** 投资情况上点哪一处：看全部机构、看有回复的那几家（给出最近一家的对接记录）、看等谁那一家。 */
export type InvestorCardTarget = { kind: 'list' } | { kind: 'replied'; tracklogId: string | null } | { kind: 'waiting'; tracklogId: string }

const shortDay = (iso: string | null | undefined): string => (iso ? faDay(new Date(iso)).slice(5) : '')

/** 列几个名字；多了只列前几个，总数看上面那个数。窄窗口里截断时也读得通。 */
function nameList(names: readonly string[], max = 3): string {
  return names.slice(0, max).join('、')
}

/** 存项目表的几个字段（赛道）。 */
function useDealSave(dealId: string) {
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const save = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', dealId, fields)
    rowsApi.apply('deals', saved)
    reload()
  })
  return { save, error: write.error }
}

/**
 * 投资情况：已接触几家、哪几家有回复、下一步等谁，直接写在上面。
 * 三个数字点了去投资人页：已接触去机构清单，有回复去那几家里最近的一家，等谁去那一家机构的跟进页。
 */
function InvestorCard({ project, onOpen }: { project: FaListedProject; onOpen: (to: InvestorCardTarget) => void }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const firms = rows?.investment_firms ?? []
  const status = investorStatusOf(project.tracklog, (firmId) => firms.find((firm) => firm.id === firmId)?.org_name ?? t('faWorkbench:inv.unknownFirm'))
  if (project.life === 'leads') return null
  const repliedNames = status.replied.map((entry) => entry.name)
  const waiting = status.waiting
  return (
    <div className="fa-cx-inv-card">
      <button type="button" className="fa-cx-inv-cell" title={t('faWorkbench:ov.go')} onClick={() => { onOpen({ kind: 'list' }) }}>
        <span className="fa-cx-inv-k">{t('faWorkbench:invCard.contacted')}</span>
        <b>{status.contacted}</b>
        <span className="fa-cx-inv-n">{status.contacted ? t('faWorkbench:invCard.contactedUnit') : t('faWorkbench:ov.noInvestorsYet')}</span>
      </button>
      {status.replied.length ? (
        <button type="button" className="fa-cx-inv-cell" title={t('faWorkbench:ov.go')} onClick={() => { onOpen({ kind: 'replied', tracklogId: status.replied[0]?.tracklogId ?? null }) }}>
          <span className="fa-cx-inv-k">{t('faWorkbench:invCard.replied')}</span>
          <b>{status.replied.length}</b>
          <span className="fa-cx-inv-n fa-cx-inv-names" title={repliedNames.join('、')}>{nameList(repliedNames)}</span>
        </button>
      ) : (
        <span className="fa-cx-inv-cell">
          <span className="fa-cx-inv-k">{t('faWorkbench:invCard.replied')}</span>
          <b>0</b>
          <span className="fa-cx-inv-n">{t('faWorkbench:invCard.noReply')}</span>
        </span>
      )}
      {waiting ? (
        <button type="button" className="fa-cx-inv-cell fa-cx-inv-wide" title={t('faWorkbench:ov.go')} onClick={() => { onOpen({ kind: 'waiting', tracklogId: waiting.tracklogId }) }}>
          <span className="fa-cx-inv-k">{t('faWorkbench:invCard.waiting')}</span>
          <b className="fa-cx-inv-name">{waiting.name}</b>
          <span className="fa-cx-inv-n">{waiting.action}{waiting.dueAt ? ` · ${shortDay(waiting.dueAt)}` : ''}{status.waitingCount > 1 ? ` · ${t('faWorkbench:invCard.moreWaiting', { n: status.waitingCount - 1 })}` : ''}</span>
        </button>
      ) : (
        <span className="fa-cx-inv-cell fa-cx-inv-wide">
          <span className="fa-cx-inv-k">{t('faWorkbench:invCard.waiting')}</span>
          <span className="fa-cx-inv-n">{t('faWorkbench:invCard.nobody')}</span>
        </span>
      )}
    </div>
  )
}

/**
 * 工作项路线：上面一句“下一个节点”，下面四段的轨道。
 * 每段一行：段名和做完几项；下面一排格子，一种状态一种画法，有正在做的那一段白底描蓝。
 * 轨道下面是在办的几项：正在做的写第几天，要重做的写“重做”，点一下和点格子一样。
 */
export function RouteTrack({
  project,
  onOpenItem,
  selected,
}: {
  project: FaListedProject
  onOpenItem: (phase: string) => void
  /** 明细里正开着的那一项：格子上画一圈。 */
  selected: string | null
}) {
  const { t } = useLocale()
  const plan = project.plan
  const progress = project.progress
  const stages = routeStages(plan, progress)
  const focus = focusItems(plan, progress)
  const today = faDay(new Date())
  const next = nextMilestone(plan, progress, today)

  // 左右键在一整条轨道上走：格子的先后就是工作项的先后。
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, phase: string) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const all = stages.flatMap((stage) => stage.items)
    const at = all.indexOf(phase)
    const target = all[at + (event.key === 'ArrowRight' ? 1 : -1)]
    const board = event.currentTarget.closest('.fa-pt-route')
    if (!target || !board) return
    ;[...board.querySelectorAll<HTMLButtonElement>('.fa-pt-seg')]
      .find((node) => node.dataset.phase === target)?.focus()
  }

  const stateLabel = (state: string): string => t(state === 'done' ? 'faWorkbench:item.done' : state === 'doing' ? 'faWorkbench:item.doing' : state === 'redo' ? 'faWorkbench:item.redo' : state === 'na' ? 'faWorkbench:item.na' : 'faWorkbench:item.todo')

  return (
    <div className="fa-pt-route" aria-label={t('faWorkbench:route.title')}>
      <div className="fa-pt-route-head">
        {next ? (
          <span>
            {t('faWorkbench:route.next')}
            <b>{next.phase}</b>
            <span className="fa-pt-num"> · {t('faWorkbench:route.planIn', { date: faShortDay(next.planned), n: next.days })}</span>
          </span>
        ) : <span>{t('faWorkbench:route.total', { n: plan.pre.length + plan.items.length })}</span>}
      </div>
      <div className="fa-pt-phases" role="toolbar" aria-label={t('faWorkbench:route.title')}>
        {stages.map((stage) => (
          <div key={stage.key} className={`fa-pt-phase${stage.allDone ? ' fa-pt-is-done' : stage.current ? ' fa-pt-is-cur' : ''}`}>
            <div className="fa-pt-phase-top">
              <span className="fa-pt-phase-title">
                {stage.allDone ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg> : null}
                {t(stage.label)}
              </span>
              <span className={`fa-pt-phase-stat${stage.redo > 0 ? ' fa-pt-is-warn' : ''}`}>
                {stage.redo > 0 ? t('faWorkbench:route.redoN', { n: stage.redo }) : stage.ratio}
              </span>
            </div>
            <div className="fa-pt-segs">
              {stage.items.map((phase, index) => {
                const state = stage.states[index] ?? 'todo'
                const row = progress.find((entry) => entry.phase === phase)
                const late = (state === 'doing' || state === 'redo') && row?.planned_date ? faDaysBetween(row.planned_date, today) : 0
                const note = state === 'done' && row?.ended_at ? t('faWorkbench:route.doneOn', { date: faShortDay(row.ended_at) })
                  : state === 'redo' && row?.redo_at ? t('faWorkbench:route.redoOn', { date: faShortDay(row.redo_at) })
                    : late > 0 ? t('faWorkbench:item.late', { n: late })
                      : state === 'doing' && row?.started_at ? t('faWorkbench:route.dayN', { n: faDaysBetween(row.started_at, today) + 1 })
                        : row?.planned_date ? t('faWorkbench:item.plan', { date: faShortDay(row.planned_date) })
                          : t('faWorkbench:route.noPlan')
                return (
                  <button
                    key={phase}
                    type="button"
                    className={`fa-pt-seg fa-pt-is-${state}${selected === phase ? ' fa-pt-is-sel' : ''}`}
                    data-phase={phase}
                    aria-label={`${phase}，${stateLabel(state)}`}
                    title={`${phase} · ${note}`}
                    onClick={() => { onOpenItem(phase) }}
                    onKeyDown={(event) => { onKey(event, phase) }}
                  />
                )
              })}
            </div>
          </div>
        ))}
      </div>
      {focus.length ? (
        <div className="fa-pt-focus">
          <span className="fa-pt-focus-k">{t('faWorkbench:route.focus')}</span>
          {focus.map((entry) => {
            const row = progress.find((item) => item.phase === entry.phase)
            const late = row?.planned_date ? faDaysBetween(row.planned_date, today) : 0
            return (
              <button
                key={entry.phase}
                type="button"
                className={`fa-pt-fchip fa-pt-is-${entry.state}${selected === entry.phase ? ' fa-pt-is-on' : ''}`}
                data-phase={entry.phase}
                onClick={() => { onOpenItem(entry.phase) }}
              >
                <i aria-hidden="true" />
                {entry.phase}
                <em>
                  {entry.state === 'redo'
                    ? t('faWorkbench:item.redo')
                    : late > 0
                      ? t('faWorkbench:item.late', { n: late })
                      : row?.started_at ? t('faWorkbench:route.dayShort', { n: faDaysBetween(row.started_at, today) + 1 }) : ''}
                </em>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function Stat({ label, value, note }: { label: string; value: ReactNode; note: ReactNode }) {
  return (
    <div className="fa-pt-stat">
      <span className="fa-pt-stat-k">{label}</span>
      <b>{value}</b>
      <span className="fa-pt-stat-n">{note}</span>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="fa-cx-ov-fact">
      <span className="fa-cx-sum-k">{label}</span>
      <span className="fa-cx-sum-v">{children}</span>
    </span>
  )
}

/** 负责人、创始人、赛道、签约日。负责人和创始人没有就不画；赛道那一格一直留着，点一下就能填。 */
export function OverviewFacts({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const { save, error } = useDealSave(project.dealId)
  const deal = project.deal
  const who = [deal.deal_owner, ...(deal.team_members ?? []).filter((id) => id !== deal.deal_owner)].filter(isPerson)
    .map((id) => personName(rows, id, t)).join('、')
  const track = (Array.isArray(deal.track) ? deal.track : []).join('、')
  return (
    <>
      <div className="fa-cx-ov-facts">
        {who ? <Fact label={t('faWorkbench:summary.owner')}>{who}</Fact> : null}
        {deal.founder ? <Fact label={t('faWorkbench:summary.founder')}>{deal.founder}</Fact> : null}
        <Fact label={t('faWorkbench:summary.track')}>
          <FaInline
            label={t('faWorkbench:summary.track')}
            value={track}
            onSave={(value) => save({ track: value ? value.split(/[、,，]/u).map((item) => item.trim()).filter(Boolean) : [] })}
          />
        </Fact>
        {deal.fa_signing_date ? <Fact label={t('faWorkbench:summary.signed')}>{faShortDay(deal.fa_signing_date.slice(0, 10))}</Fact> : null}
      </div>
      {error ? <FaCxError>{error.message}</FaCxError> : null}
    </>
  )
}

/**
 * 轨道下面那一组：投资情况一张卡。等确认、待办的数写在下面两张卡的标题上，这里不重复。
 * 概览带（StatusBlock）把这一组画在轨道后面。
 */
export function OverviewFigures({
  project, onOpenInvestor,
}: {
  project: FaListedProject
  /** 投资情况卡片上的数字：去投资人页的对应位置。 */
  onOpenInvestor?: (to: InvestorCardTarget) => void
}) {
  const { t } = useLocale()
  return (
    <>
      {project.life === 'leads'
        ? <Stat label={t('faWorkbench:ov.investors')} value="0" note={t('faWorkbench:ov.noInvestorsYet')} />
        : <InvestorCard project={project} onOpen={(to) => { onOpenInvestor?.(to) }} />}
    </>
  )
}
