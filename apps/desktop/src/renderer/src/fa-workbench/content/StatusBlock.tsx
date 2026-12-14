/**
 * 进展最上面的 hero：状态、正在做哪一项、拟融资多少，该由人决定的放按钮。
 * 轨道、关键数字和投资情况作为 children 画在下面（ProgressOverview）。
 *
 * 结构照原型 docs/design/fa-project-tabs-redesign.html 的 .hero：
 * 第一行是状态圆点、状态名、正在做的工作和天数、关口；第二行是轮次和拟融资，右边是改状态的按钮；
 * 轨道区由 children 画，和标题之间一条细线分开。
 * 原型没定的两条转换（转已交割、执行中与等进展互转）界面不放按钮，接口里允许。
 * 不接、标为丢失、暂停都是一下点完：点完状态直接变，不弹表单也不要求先填原因。
 * 原因、竞争 FA、暂停说明都是可选记录，事后在档案里补；需要佐证和开会的判断不该塞进这一步。
 * Lose 可以撤回：改回去不是 Lose 以前的那一种（以前是 Pitch 就回 Pitch，是执行中就回执行中）。
 */
import { type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, useFaLibrary, useFaWrite, workItemsOf } from './FaLibrary'
import { approvedOn, faDay, faDaysBetween, itemState, progressOf, REVIEW_ITEM, workingItems } from './model'
import { faMonthDay } from '../format'
import { evalComplete, type FaCallReportLike } from './review'
import { OverviewFacts } from './ProgressOverview'
import { FaActs, FaButton, FaCxError } from './atoms'

export function StatusBlock({
  project, report, onGenerateEval, steps = [], children, onOpenItem,
}: {
  project: FaListedProject
  report: FaCallReportLike | null
  /** 生成评估：先建一份空的评估，再去档案里填。 */
  onGenerateEval: () => void
  /** 全部工作项和各自的关口。关口只在这里有，第几天从工作项的记录里算。 */
  steps?: readonly { name: string; gate: string | null }[]
  /** 轨道、关键数字、投资情况（ProgressOverview）。 */
  children?: ReactNode
  /** 点“正在做”或关口：打开那一项的明细。 */
  onOpenItem?: (phase: string) => void
}) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const options = optionsOf(rows)
  const life = project.life

  /** 一下点完：只写状态。工作项跟着动、状态变更留一条记录，都由网关的规则做；改完重取。 */
  const change = async (status: string) => {
    const ok = await write.run(async (data, rowsApi) => {
      rowsApi.apply('deals', await data.update('deals', project.dealId, { status }))
    })
    if (ok) reload()
  }

  const items = workItemsOf(options)
  const reviewItem = progressOf(project.progress, REVIEW_ITEM)
  const approved = approvedOn(items, project.progress) !== null
  const ready = evalComplete(report)

  /** 立项通过：把“评估与内部立项”这一项记完成。接口会查立项评估填没填完，没填完会拦下。 */
  const approve = async () => {
    const phase = items[2] ?? '评估与内部立项'
    const existing = progressOf(project.progress, phase)
    const ok = await write.run(async (data, rowsApi) => {
      const saved = existing
        ? await data.update('deal_progress', existing.id, { ended: true })
        : await data.create('deal_progress', { deal_id: project.dealId, phase, ended: true })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) reload()
  }

  /** 确认复盘：把“复盘”这一项记完成。 */
  const confirmReview = async () => {
    if (!reviewItem) return
    const ok = await write.run(async (data, rowsApi) => {
      const saved = await data.update('deal_progress', reviewItem.id, { ended: true })
      rowsApi.apply('deal_progress', saved)
    })
    if (ok) reload()
  }

  const actions: Array<{ key: string; label: string; primary?: boolean; disabled?: boolean; onClick: () => void }> = []
  if (life === 'leads') {
    actions.push({ key: 'pass', label: t('faWorkbench:status.pass'), onClick: () => { void change('Pass') } })
    if (!report) actions.push({ key: 'eval', label: t('faWorkbench:status.generateEval'), onClick: onGenerateEval })
    actions.push({ key: 'pitch', label: t('faWorkbench:status.toPitch'), primary: true, disabled: !ready, onClick: () => { void change('Pitch') } })
  } else if (life === 'pitch') {
    actions.push({ key: 'lose', label: t('faWorkbench:status.lose'), onClick: () => { void change('Lose') } })
    actions.push(approved
      ? { key: 'sign', label: t('faWorkbench:status.sign'), primary: true, onClick: () => { void change('执行中') } }
      : { key: 'approve', label: t('faWorkbench:status.approve'), primary: true, disabled: !ready, onClick: () => { void approve() } })
  } else if (life === 'run') {
    actions.push({ key: 'pause', label: t('faWorkbench:status.pause'), onClick: () => { void change('Hold') } })
    actions.push({ key: 'lose', label: t('faWorkbench:status.lose'), onClick: () => { void change('Lose') } })
  } else if (life === 'follow') {
    actions.push({ key: 'lose', label: t('faWorkbench:status.lose'), onClick: () => { void change('Lose') } })
  } else if (life === 'hold') {
    actions.push({ key: 'resume', label: t('faWorkbench:status.resume'), primary: true, onClick: () => { void change('执行中') } })
  } else if (life === 'lose') {
    actions.push({ key: 'revert', label: t('faWorkbench:status.revert'), onClick: () => { void change('执行中') } })
  } else if (life === 'won' && reviewItem && !reviewItem.ended) {
    actions.push({ key: 'review', label: t('faWorkbench:status.confirmReview'), primary: true, onClick: () => { void confirmReview() } })
  }

  // 名单里给这个项目的那一句话是“状态 · 说明”，说明里写了在等谁、暂停于哪一项、立项的日子
  const rest = project.note.split(' · ').slice(1)
  const reviewOpen = life === 'won' && !!reviewItem && !reviewItem.ended
  // 正在做的工作：在做的那一项，没有就是第一项要重做的。已交割、复盘还没确认时，要做的是复盘
  const working = workingItems(project.plan, project.progress)
  const work = working[0] ?? null
  const step = reviewOpen ? t('faWorkbench:ov.review') : work ?? project.plan.pre.concat(project.plan.items).find((phase) => itemState(progressOf(project.progress, phase)) !== 'done') ?? project.status
  const started = work ? progressOf(project.progress, work)?.started_at : null
  const days = started ? faDaysBetween(started, faDay(new Date())) + 1 : null
  const gate = work ? steps.find((item) => item.name === work)?.gate ?? null : null
  // 第一行状态后面那一段：做的是哪一项、第几天；暂停和结束的写名单里那句话的说明
  const now = project.kind === 'ended'
    ? [faMonthDay(project.changedAt), project.reason].filter(Boolean).join(' · ')
    : life === 'run' || life === 'won'
      ? [days ? t('faWorkbench:route.dayN', { n: days }) : '', gate ? t('faWorkbench:route.gate', { gate }) : ''].filter(Boolean).join(' · ')
      : rest.filter((part) => part !== step).join(' · ')
  const needsEvaluation = !ready && (life === 'leads' || (life === 'pitch' && !approved))
  const openWork = () => { if (work && onOpenItem) onOpenItem(work) }

  return (
    <section className="fa-sec fa-cx fa-pt-sec">
      <div className="fa-pt-hero" data-life={project.kind === 'active' ? (life ?? 'run') : project.kind}>
        <div className="fa-pt-hero-top">
          <div className="fa-pt-now">
            <div className="fa-pt-eyebrow">
              <i className="fa-pt-dot" aria-hidden="true" />
              <b>{project.status}</b>
              {work && (life === 'run' || life === 'pitch' || life === 'won') ? (
                <>
                  <span className="fa-pt-sep" aria-hidden="true" />
                  <span>
                    {t('faWorkbench:route.doing')}
                    <button type="button" className="fa-pt-now-item" onClick={openWork}>{work}</button>
                    {days ? <span className="fa-pt-num"> · {t('faWorkbench:route.dayN', { n: days })}</span> : null}
                  </span>
                  {gate ? (
                    <button type="button" className="fa-pt-gate" onClick={openWork}>{t('faWorkbench:route.gate', { gate })}</button>
                  ) : null}
                </>
              ) : now ? <><span className="fa-pt-sep" aria-hidden="true" /><span>{now}</span></> : null}
            </div>
            <div className="fa-pt-main">
              <h3 className="fa-pt-h3">
                {project.deal.funding_round ? <span className="fa-pt-round">{project.deal.funding_round}</span> : null}
                <span>
                  {t('faWorkbench:ov.amountPrefix')}
                  <span className="fa-pt-amt">{project.deal.funding_amount || t('faWorkbench:ov.amountEmpty')}</span>
                </span>
              </h3>
              {/* 负责人、创始人、赛道、签约日：原型里紧贴在拟融资下面一行。 */}
              <OverviewFacts project={project} />
            </div>
          </div>
          {actions.length ? (
            <FaActs>
              {actions.map((action) => (
                <FaButton key={action.key} size="sm" variant={action.primary ? 'primary' : 'default'} disabled={action.disabled || write.busy} onClick={action.onClick}>
                  {action.label}
                </FaButton>
              ))}
            </FaActs>
          ) : null}
        </div>
        {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
        {needsEvaluation ? <FaCxError>{t('faWorkbench:status.evalNeeded')}</FaCxError> : null}
        {children}
      </div>
    </section>
  )
}