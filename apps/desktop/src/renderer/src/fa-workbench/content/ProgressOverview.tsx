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
import { faDay, openTodos, investorStatusOf } from './model'
import { FaCxError, FaInline } from './atoms'

/** 投资状态卡片上点哪一处：看全部机构、看有回复的那几家（给出最近一家的对接记录）、看等谁那一家。 */
export type InvestorCardTarget = { kind: 'list' } | { kind: 'replied'; tracklogId: string | null } | { kind: 'waiting'; tracklogId: string }

const shortDay = (iso: string | null | undefined): string => (iso ? faDay(new Date(iso)).slice(5) : '')

export type OverviewTarget = 'confirm' | 'todo'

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

/** 列几个名字；多了只列前几个，总数看上面那个数。窄窗口里截断时也读得通。 */
function nameList(names: readonly string[], max = 3): string {
  return names.slice(0, max).join('、')
}

/**
 * 投资状态卡片：已接触几家、哪几家有回复、下一步等谁，直接写在上面，不再只给一个总数。
 * 三个数字点了去投资人页：已接触去机构清单，有回复去那几家里最近的一家，等谁去那一家的跟进页。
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

export function OverviewFigures({
  project, pending, onOpen, onOpenInvestor,
}: {
  project: FaListedProject
  /** 等你确认的事。 */
  pending: readonly FaInboxItemView[]
  onOpen: (to: OverviewTarget) => void
  /** 投资状态卡片上的数字：去投资人页的对应位置。 */
  onOpenInvestor?: (to: InvestorCardTarget) => void
}) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const { save, error } = useDealSave(project.dealId)
  const deal = project.deal
  const options = optionsOf(rows)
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
      {/* 投资状态：一张小卡，已接触、有回复、等谁直接写在上面；数字点了去投资人页对应位置。
          线索阶段还没有投资人那一页，这一格只写一句说明 */}
      {project.life === 'leads'
        ? <Stat label={t('faWorkbench:ov.investors')} value="0" note={t('faWorkbench:ov.noInvestorsYet')} />
        : <InvestorCard project={project} onOpen={(to) => { onOpenInvestor?.(to) }} />}
      {/* 没有数据的数字不摆：等你确认、未完成的待办都没有的时候，这两格不画（2026-12-01 用户定的） */}
      <div className="fa-cx-ov-stats">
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
  const track = (Array.isArray(deal.track) ? deal.track : []).join('、')
  // 负责人、创始人没有就不画；赛道那一格一直留着，点一下就能填（空白的新项目也能写赛道）。
  // 三样都空的时候这一行只剩一格空的赛道，这是需要的入口，不算杂物。
  return (
    <>
      <div className="fa-cx-ov-facts">
          {who ? <Fact label={t('faWorkbench:summary.owner')}>{who}</Fact> : null}
          {deal.founder ? <Fact label={t('faWorkbench:summary.founder')}>{deal.founder}</Fact> : null}
          {(
            <Fact label={t('faWorkbench:summary.track')}>
              <FaInline
                label={t('faWorkbench:summary.track')}
                value={track}
                onSave={(value) => save({ track: value ? value.split(/[、,，]/u).map((item) => item.trim()).filter(Boolean) : [] })}
              />
            </Fact>
          )}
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
