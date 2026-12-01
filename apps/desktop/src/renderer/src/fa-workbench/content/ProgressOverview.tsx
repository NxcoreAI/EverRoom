/**
 * 概览带里的两样：怎么摆，和摆出来的样子。
 * 上面是主数：轮次和拟融资做成一句大字，四个数字收成一行灰字（2026-11-28 用户定的“主数版”，原来四个格子
 * 一样大、一样重，四个数里三个是 0 的时候整排都很显眼，重点出不来）。
 * 下面是负责人、创始人、赛道。概览带本身（状态、正在做的工作、改状态的按钮、原因）在 StatusBlock 里，这两样作为 children 画在它里面。
 * 照原型 demo 的 overviewBand（.claude/fa-demo-src/K1.js），改成了主数版。
 */
import { useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { isPerson, optionsOf, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faDay, FA_FOLLOWING_AFTER_ROADSHOW, openTodos, tickIsOn } from './model'
import { FaCxError, FaInline } from './atoms'

export type OverviewTarget = 'confirm' | 'investors' | 'todo'

/** 一行里的一项数字：名目、值、一句补充。 */
function Stat({ label, value, note }: { label: string; value: ReactNode; note: ReactNode }) {
  return (
    <span className="fa-cx-ov-stat">
      <span className="fa-cx-ov-stat-k">{label}</span>
      <b>{value}</b>
      <span className="fa-cx-ov-stat-n">{note}</span>
    </span>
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
  const ts = project.tracklog.filter((row) => tickIsOn(row, 'ts_issued')).length
  // 在接触 = 投资人那一块的“路演后跟进中”：路演以后还在跟的，再加上已经拿到 TS 的（TS 在路演之后才出）
  const inPlay = project.tracklog.filter((row) => FA_FOLLOWING_AFTER_ROADSHOW.includes(row.follow_status) || tickIsOn(row, 'ts_issued')).length
  const single = pending.filter((item) => item.tier === 'single').length
  const open = openTodos(project.todos)
  const completed = project.todos.length - open.length
  const now = new Date()
  const today = faDay(now)
  // 超期：截止在这一天以前的。今天到期的另算
  const dayOf = (todo: { deadline: string }): string => faDay(new Date(todo.deadline))
  const late = open.filter((todo) => dayOf(todo) < today).length
  const dueToday = open.filter((todo) => dayOf(todo) === today).length
  // 待办的补充说这一句：有空着的就点超期、到期，没有就写“没有待办”或“都已完成”，零不再单独摆一遍
  const todoNote = open.length
    ? late ? t('faWorkbench:ov.late', { n: late }) : dueToday ? t('faWorkbench:ov.dueToday', { n: dueToday }) : t('faWorkbench:ov.noLate')
    : completed ? t('faWorkbench:ov.todoAllDone') : t('faWorkbench:ov.todoNone')
  const go = (title: string, onClick: () => void) => ({ title, onClick })
  return (
    <>
      {/* 主数：轮次和拟融资。轮次能改，金额没有的时候写成能点的“金额待填”，重点还是一个数 */}
      <div className="fa-cx-ov-main">
        <span className="fa-cx-ov-round">
          <FaInline label={t('faWorkbench:summary.round')} value={deal.funding_round ?? ''} kind="select" options={options.funding_round ?? []} onSave={(value) => save({ funding_round: value || null })} />
        </span>
        <span className="fa-cx-ov-amount">
          <span className="fa-cx-sum-k">{t('faWorkbench:ov.amountPrefix')}</span>
          <FaInline
            label={t('faWorkbench:summary.amount')}
            value={deal.funding_amount ?? ''}
            display={deal.funding_amount ? undefined : <span className="fa-cx-ov-amount-empty">{t('faWorkbench:ov.amountEmpty')}</span>}
            onSave={(value) => save({ funding_amount: value || null })}
          />
        </span>
      </div>
      {/* 没有数据的数字不摆：等你确认、未完成的待办都没有的时候，这两格不画（2026-12-01 用户定的）。
          投资人那一格例外：那是去机构清单的入口，还没有收到 TS 也留着 */}
      <div className="fa-cx-ov-stats">
        {project.life === 'leads' ? (
          <Stat label={t('faWorkbench:ov.investors')} value="0" note={t('faWorkbench:ov.noInvestorsYet')} />
        ) : (
          // 没东西可看的时候也留着这个数字：投资人那一块在那里，点过去至少能看到“还没有收到 TS”
          <button type="button" className="fa-cx-ov-stat fa-cx-ov-stat-go" {...go(t('faWorkbench:ov.go'), () => { onOpen('investors') })}>
            <span className="fa-cx-ov-stat-k">{t('faWorkbench:ov.inPlay')}</span>
            <b>{inPlay}</b>
            <span className="fa-cx-ov-stat-n">{ts ? t('faWorkbench:ov.tsValue', { n: ts }) : t('faWorkbench:ov.noTs')}</span>
          </button>
        )}
        {pending.length ? (
          <button type="button" className="fa-cx-ov-stat fa-cx-ov-stat-go" {...go(t('faWorkbench:ov.go'), () => { onOpen('confirm') })}>
            <span className="fa-cx-ov-stat-k">{t('faWorkbench:confirm.title')}</span>
            <b>{pending.length}</b>
            <span className="fa-cx-ov-stat-n">{t('faWorkbench:ov.confirmSplit', { single, batch: pending.length - single })}</span>
          </button>
        ) : null}
        {open.length ? (
          <button type="button" className="fa-cx-ov-stat fa-cx-ov-stat-go" {...go(t('faWorkbench:ov.go'), () => { onOpen('todo') })}>
            <span className="fa-cx-ov-stat-k">{t('faWorkbench:ov.openTodos')}</span>
            <b>{open.length}</b>
            <span className="fa-cx-ov-stat-n">{todoNote}</span>
          </button>
        ) : null}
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
  const track = deal.track.join('、')
  // 没有的不摆：负责人、创始人、赛道里空着的那一项不画（2026-12-01 用户定的），三样都没有就不画这一行
  const hasFacts = Boolean(who || deal.founder || track)
  return (
    <>
      {hasFacts ? (
        <div className="fa-cx-ov-facts">
          {who ? <Fact label={t('faWorkbench:summary.owner')}>{who}</Fact> : null}
          {deal.founder ? <Fact label={t('faWorkbench:summary.founder')}>{deal.founder}</Fact> : null}
          {track ? (
            <Fact label={t('faWorkbench:summary.track')}>
              <FaInline
                label={t('faWorkbench:summary.track')}
                value={track}
                onSave={(value) => save({ track: value ? value.split(/[、,，]/u).map((item) => item.trim()).filter(Boolean) : [] })}
              />
            </Fact>
          ) : null}
        </div>
      ) : null}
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
