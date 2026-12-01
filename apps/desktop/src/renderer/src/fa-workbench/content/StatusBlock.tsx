/**
 * 进展最上面的概览带：现在是什么状态、正在做哪一项，该由人决定的放按钮。
 * 带里还有四个关键数字和负责人、创始人、赛道（ProgressOverview），作为 children 画在按钮下面。
 * 按钮和原型 demo 一致。原型没定的两条转换（转已交割、执行中与等进展互转）界面不放按钮，接口里允许。
 * 点“不接”“标为丢失”“暂停”先展开原因，选齐了才让确认；原因就在这一带里填。
 */
import { useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, useFaLibrary, useFaWrite, workItemsOf } from './FaLibrary'
import { approvedOn, faDay, faDaysBetween, itemState, progressOf, REVIEW_ITEM, workingItems } from './model'
import { faMonthDay } from '../format'
import { evalComplete, type FaCallReportLike } from './review'
import { FaActs, FaButton, FaCxError, FaInput, FaPill, FaReasons, FaTextarea } from './atoms'

type Picker = 'pass' | 'lose' | 'pause' | null

const pickerNode = (picker: Picker, pass: ReactNode, lose: ReactNode, pause: ReactNode): ReactNode =>
  picker === 'pass' ? pass : picker === 'lose' ? lose : picker === 'pause' ? pause : null

/** 清单里“其他”那一条的标签。选了它才能写一句说明。 */
const OTHER = '其他'

export function StatusBlock({
  project, report, onGenerateEval, steps = [], children,
}: {
  project: FaListedProject
  report: FaCallReportLike | null
  /** 生成评估：先建一份空的评估，再去档案里填。 */
  onGenerateEval: () => void
  /** 全部工作项和各自的关口。关口只在这里有，第几天从工作项的记录里算。 */
  steps?: readonly { name: string; gate: string | null }[]
  /** 画在按钮和关键数字的位置：概览带里的四个关键数字、负责人这些（ProgressOverview）。 */
  children?: ReactNode
}) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const [picker, setPicker] = useState<Picker>(null)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [competing, setCompeting] = useState('')
  const [resume, setResume] = useState('')
  const options = optionsOf(rows)
  const competingOptions = options.competing_fa ?? []
  const passReasons = options.pass_reason ?? []
  const firstLost = options.lose_reason?.[0] ?? '创始人选了别家'
  const life = project.life

  const closePicker = () => {
    setPicker(null)
    setReason('')
    setNote('')
    setCompeting('')
  }

  /**
   * 改状态。暂停的说明走 transition_note（只给规则用，不进表），原因和竞争 FA 是表里的列。
   * 竞争 FA 记在立项评估上，还没有评估就先建一份。规则会动工作项、记状态变更，所以改完重取。
   */
  const change = async (fields: Record<string, unknown>, competingFa?: string) => {
    const ok = await write.run(async (data, rowsApi) => {
      if (competingFa) {
        const existing = rows?.deal_call_reports.find((row) => row.deal_id === project.dealId)
        const savedReport = existing
          ? await data.update('deal_call_reports', existing.id, { competing_fa: competingFa })
          : await data.create('deal_call_reports', { deal_id: project.dealId, competing_fa: competingFa })
        rowsApi.apply('deal_call_reports', savedReport)
      }
      const saved = await data.update('deals', project.dealId, fields)
      rowsApi.apply('deals', saved)
    })
    if (!ok) return false
    closePicker()
    reload()
    return true
  }

  /** 选了“其他”可以写一句说明，存的时候接在原因后面。 */
  const reasonValue = () => (reason === OTHER && note.trim() ? `${OTHER}：${note.trim()}` : reason)

  const noteField = reason === OTHER ? (
    <FaInput aria-label={t('faWorkbench:status.note')} placeholder={t('faWorkbench:status.notePlaceholder')} value={note} onChange={(event) => { setNote(event.currentTarget.value) }} />
  ) : null

  const passPicker = (
    <>
      <FaReasons label={t('faWorkbench:status.reason')}>
        {passReasons.map((item) => <FaPill key={item} on={reason === item} onClick={() => { setReason(item) }}>{item}</FaPill>)}
      </FaReasons>
      {noteField}
      <FaActs>
        <FaButton variant="ghost" onClick={closePicker}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" disabled={!reason || write.busy} onClick={() => { void change({ status: 'Pass', rejection_reason: reasonValue() }) }}>
          {t('faWorkbench:status.confirmPass')}
        </FaButton>
      </FaActs>
    </>
  )

  // 丢失分两种：Pitch 阶段没签成，只有“创始人选了别家”；执行了但没融成，从清单里选。
  const loseReasons = life === 'pitch' ? [firstLost] : (options.lose_reason ?? []).filter((item) => item !== firstLost)
  const losePicker = (
    <>
      <FaReasons label={t('faWorkbench:status.competingFa')}>
        {competingOptions.length === 0 ? <span className="fa-cx-item-meta">{t('faWorkbench:status.noCompetingFa')}</span> : null}
        {competingOptions.map((item) => <FaPill key={item} on={competing === item} onClick={() => { setCompeting(item) }}>{item}</FaPill>)}
      </FaReasons>
      <FaReasons label={t('faWorkbench:status.reason')}>
        {loseReasons.map((item) => <FaPill key={item} on={reason === item} onClick={() => { setReason(item) }}>{item}</FaPill>)}
      </FaReasons>
      {noteField}
      <FaActs>
        <FaButton variant="ghost" onClick={closePicker}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton
          variant="primary"
          disabled={!reason || (competingOptions.length > 0 && !competing) || write.busy}
          onClick={() => { void change({ status: 'Lose', lose_reason: reasonValue() }, competing || undefined) }}
        >
          {t('faWorkbench:status.confirmLose')}
        </FaButton>
      </FaActs>
    </>
  )

  const pausePicker = (
    <>
      <div className="fa-cx-tf">
        <span>{t('faWorkbench:status.pauseWhy')}</span>
        <FaTextarea rows={2} aria-label={t('faWorkbench:status.pauseWhy')} value={note} onChange={(event) => { setNote(event.currentTarget.value) }} />
      </div>
      <div className="fa-cx-tf">
        <span>{t('faWorkbench:status.resumeOn')}</span>
        <FaInput aria-label={t('faWorkbench:status.resumeOn')} placeholder="例如 2027 Q1" value={resume} onChange={(event) => { setResume(event.currentTarget.value) }} />
      </div>
      <FaActs>
        <FaButton variant="ghost" onClick={closePicker}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton
          variant="primary"
          disabled={!note.trim() || write.busy}
          onClick={() => { void change({ status: 'Hold', transition_note: resume.trim() ? `${note.trim()}；预计 ${resume.trim()} 恢复` : note.trim() }) }}
        >
          {t('faWorkbench:status.confirmPause')}
        </FaButton>
      </FaActs>
    </>
  )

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
  if (picker === null) {
    if (life === 'leads') {
      actions.push({ key: 'pass', label: t('faWorkbench:status.pass'), onClick: () => { setPicker('pass') } })
      if (!report) actions.push({ key: 'eval', label: t('faWorkbench:status.generateEval'), onClick: onGenerateEval })
      actions.push({ key: 'pitch', label: t('faWorkbench:status.toPitch'), primary: true, disabled: !ready, onClick: () => { void change({ status: 'Pitch' }) } })
    } else if (life === 'pitch') {
      actions.push({ key: 'lose', label: t('faWorkbench:status.lose'), onClick: () => { setPicker('lose') } })
      actions.push(approved
        ? { key: 'sign', label: t('faWorkbench:status.sign'), primary: true, onClick: () => { void change({ status: '执行中' }) } }
        : { key: 'approve', label: t('faWorkbench:status.approve'), primary: true, disabled: !ready, onClick: () => { void approve() } })
    } else if (life === 'run') {
      actions.push({ key: 'pause', label: t('faWorkbench:status.pause'), onClick: () => { setPicker('pause') } })
      actions.push({ key: 'lose', label: t('faWorkbench:status.lose'), onClick: () => { setPicker('lose') } })
    } else if (life === 'follow') {
      actions.push({ key: 'lose', label: t('faWorkbench:status.lose'), onClick: () => { setPicker('lose') } })
    } else if (life === 'hold') {
      actions.push({ key: 'resume', label: t('faWorkbench:status.resume'), primary: true, onClick: () => { void change({ status: '执行中' }) } })
    } else if (life === 'won' && reviewItem && !reviewItem.ended) {
      actions.push({ key: 'review', label: t('faWorkbench:status.confirmReview'), primary: true, onClick: () => { void confirmReview() } })
    }
  }

  const kindClass = project.kind === 'active' ? 'fa-cx-is-active' : project.kind === 'paused' ? 'fa-cx-is-paused' : 'fa-cx-is-ended'
  // 名单里给这个项目的那一句话是“状态 · 说明”，说明里写了在等谁、暂停于哪一项、立项的日子
  const rest = project.note.split(' · ').slice(1)
  const reviewOpen = life === 'won' && !!reviewItem && !reviewItem.ended
  // 标题是正在做的工作：在做或要重做的那一项，没有就是第一项没做完的。已交割、复盘还没确认时，要做的是复盘
  const work = workingItems(project.plan, project.progress)[0] ?? null
  const step = reviewOpen ? t('faWorkbench:ov.review') : work ?? project.plan.pre.concat(project.plan.items).find((phase) => itemState(progressOf(project.progress, phase)) !== 'done') ?? project.status
  // 标题下面的一句：执行中写这一项做了几天、有没有关口（都从工作项的记录里算，和甘特图是同一份数据）；
  // 其余照名单里那句话的说明，只是说明里要是已经写了标题那一项，就不重复；已结束写日期和原因
  const started = work ? progressOf(project.progress, work)?.started_at : null
  const days = started ? faDaysBetween(started, faDay(new Date())) + 1 : null
  const gate = work ? steps.find((item) => item.name === work)?.gate ?? null : null
  const sub = project.kind === 'ended'
    ? [faMonthDay(project.changedAt), project.reason].filter(Boolean)
    : life === 'run' || life === 'won'
      ? [days ? t('faWorkbench:ov.dayN', { n: days }) : '', gate ? t('faWorkbench:ov.gate', { gate }) : ''].filter(Boolean)
      : rest.filter((part) => part !== step)
  // 不再拼“第几项 / 共几项”：用户 2026-11-28 说这个计数不要留
  const meta = sub.join(' · ')
  const needsEvaluation = picker === null && !ready && (life === 'leads' || (life === 'pitch' && !approved))

  return (
    <section className="fa-sec fa-cx fa-cx-ov-sec">
      <div className="fa-cx-life fa-cx-ov">
        <div className="fa-cx-ov-top">
          <div className="fa-cx-ov-state">
            <span className={`fa-cx-life-name ${kindClass}`}>{project.status}</span>
            <span className="fa-cx-ov-step">{step}</span>
          </div>
          {actions.length ? (
            <div className="fa-cx-ov-acts">
              {actions.map((action) => (action.primary ? (
                <FaButton key={action.key} size="sm" variant="primary" disabled={action.disabled || write.busy} onClick={action.onClick}>
                  {action.label}
                </FaButton>
              ) : (
                // 其余的是跟着状态走的小动作（暂停、标为丢失、不接）：灰字，不和主操作抢
                <button key={action.key} type="button" className="fa-cx-ov-act" disabled={action.disabled || write.busy} onClick={action.onClick}>
                  {action.label}
                </button>
              )))}
            </div>
          ) : null}
        </div>
        <div className="fa-cx-ov-meta">{meta}</div>
        {children}
        {pickerNode(picker, passPicker, losePicker, pausePicker)}
        {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
        {needsEvaluation ? <FaCxError>{t('faWorkbench:status.evalNeeded')}</FaCxError> : null}
      </div>
    </section>
  )
}
