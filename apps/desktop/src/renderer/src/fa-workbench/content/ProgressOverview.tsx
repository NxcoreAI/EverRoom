/**
 * 进展最上面的概览带里的两样：四个关键数字，负责人、创始人、赛道和计划。
 * 概览带本身（状态、正在做的工作、改状态的按钮、原因）在 StatusBlock 里；这两样作为 children 画在它里面。
 * 照原型 demo 的 overviewBand（.claude/fa-demo-src/K1.js）。
 * 关键数字有事的时候能点：点了滚到对应的那一段，或者切到投资人那一块。
 */
import { useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { isPerson, optionsOf, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faDay, openTodos } from './model'
import { FaDash } from '../primitives'
import { FaCxError, FaInline } from './atoms'

export type OverviewTarget = 'confirm' | 'investors' | 'todo'

/** 一个关键数字：大的是数，下面是名目，再下面一句补充。能点的滚到对应的那一段。 */
function Figure({ value, label, note, onClick }: { value: ReactNode; label: string; note: ReactNode; onClick?: () => void }) {
  const { t } = useLocale()
  const body = (
    <>
      <b>{value}</b>
      <span>{label}</span>
      <em>{note}</em>
    </>
  )
  return onClick ? (
    <button type="button" className="fa-cx-sev fa-cx-ov-fig" title={t('faWorkbench:ov.go')} onClick={onClick}>{body}</button>
  ) : (
    <div className="fa-cx-sev fa-cx-ov-fig">{body}</div>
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

/** 存项目表的几个字段（轮次、拟融资、赛道）。 */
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

export function OverviewFigures({
  project, pending, onOpen,
}: {
  project: FaListedProject
  /** 等你确认的事。 */
  pending: readonly FaInboxItemView[]
  onOpen: (to: OverviewTarget) => void
}) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const { save, error } = useDealSave(project.dealId)
  const deal = project.deal
  const options = optionsOf(rows)
  const ts = project.tracklog.filter((row) => row.ts_issued_at).length
  const single = pending.filter((item) => item.tier === 'single').length
  const open = openTodos(project.todos)
  const now = new Date()
  const today = faDay(now)
  // 超期：截止在这一天以前的。今天到期的另算
  const dayOf = (todo: { deadline: string }): string => faDay(new Date(todo.deadline))
  const late = open.filter((todo) => dayOf(todo) < today).length
  const dueToday = open.filter((todo) => dayOf(todo) === today).length
  const amount = (
    <>
      {t('faWorkbench:ov.amountPrefix')}{' '}
      <FaInline label={t('faWorkbench:summary.amount')} value={deal.funding_amount ?? ''} onSave={(value) => save({ funding_amount: value || null })} />
    </>
  )
  return (
    <>
      <div className="fa-cx-ov-figs">
        <Figure
          value={<FaInline label={t('faWorkbench:summary.round')} value={deal.funding_round ?? ''} kind="select" options={options.funding_round ?? []} onSave={(value) => save({ funding_round: value || null })} />}
          label={t('faWorkbench:ov.funding')}
          note={deal.funding_amount ? amount : t('faWorkbench:ov.amountPrefix')}
        />
        {project.life === 'leads' ? (
          <Figure value={<FaDash />} label={t('faWorkbench:ov.investors')} note={t('faWorkbench:ov.noInvestorsYet')} />
        ) : (
          <Figure
            value={project.tracklog.length ? t('faWorkbench:summary.inPlayValue', { n: project.tracklog.length }) : <FaDash />}
            label={t('faWorkbench:ov.inPlay')}
            note={ts ? t('faWorkbench:ov.tsValue', { n: ts }) : t('faWorkbench:ov.noTs')}
            onClick={() => { onOpen('investors') }}
          />
        )}
        <Figure
          value={pending.length ? t('faWorkbench:ov.confirmValue', { n: pending.length }) : <FaDash />}
          label={t('faWorkbench:confirm.title')}
          note={pending.length ? t('faWorkbench:ov.confirmSplit', { single, batch: pending.length - single }) : t('faWorkbench:ov.confirmNone')}
          onClick={pending.length ? () => { onOpen('confirm') } : undefined}
        />
        <Figure
          value={open.length ? t('faWorkbench:ov.todoValue', { n: open.length }) : <FaDash />}
          label={t('faWorkbench:ov.openTodos')}
          note={late ? t('faWorkbench:ov.late', { n: late }) : dueToday ? t('faWorkbench:ov.dueToday', { n: dueToday }) : t('faWorkbench:ov.noLate')}
          onClick={open.length ? () => { onOpen('todo') } : undefined}
        />
      </div>
      {error ? <FaCxError>{error.message}</FaCxError> : null}
    </>
  )
}

export function OverviewFacts({ project, plan }: { project: FaListedProject; plan: string | null }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const { save, error } = useDealSave(project.dealId)
  const [planOpen, setPlanOpen] = useState(false)
  const deal = project.deal
  // 负责人在前，团队成员在后，不重复
  const who = [deal.deal_owner, ...(deal.team_members ?? []).filter((id) => id !== deal.deal_owner)].filter(isPerson)
    .map((id) => personName(rows, id, t)).join('、')
  return (
    <>
      <div className="fa-cx-ov-facts">
        <Fact label={t('faWorkbench:summary.owner')}>{who || <FaDash />}</Fact>
        <Fact label={t('faWorkbench:summary.founder')}>{deal.founder || <FaDash />}</Fact>
        <Fact label={t('faWorkbench:summary.track')}>
          <FaInline
            label={t('faWorkbench:summary.track')}
            value={deal.track.join('、')}
            onSave={(value) => save({ track: value ? value.split(/[、,，]/u).map((item) => item.trim()).filter(Boolean) : [] })}
          />
        </Fact>
      </div>
      {/* 计划和对话区写的“计划”是同一段。写得长的（真实库里最长 194 个字）在窄窗口里要占七行，
          会把下面该处理的事挤出第一屏：长的只画两行，点一下展开 */}
      {plan ? (plan.length > LONG_PLAN
        ? (
          <button type="button" className="fa-cx-ov-plan" aria-expanded={planOpen} aria-label={t('faWorkbench:ov.plan')} onClick={() => { setPlanOpen(!planOpen) }}>
            {plan}
          </button>
        )
        : <div className="fa-cx-ov-plan">{plan}</div>) : null}
      {error ? <FaCxError>{error.message}</FaCxError> : null}
    </>
  )
}

/** 计划写到这个长度以上，就可能超出两行（窄窗口一行 27 个字左右）。 */
const LONG_PLAN = 40
