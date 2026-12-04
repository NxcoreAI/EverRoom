/**
 * 索引里“项目”这一类：项目本身，和挂在项目上的五样——工作项、立项评估、交割、路演小结、待确认项。
 * 列在项目的内容区里、但只是记账用的（状态变更、操作记录）不单独成条：它们都在项目的“动态”那一块里，跟着项目走。
 */
import { FA_ITEM_STATE_LABEL, faDaysBetween, faShortDay, itemState } from '../content/model'
import { faMonthDayTime } from '../format'
import { FA_INBOX_KIND_LABEL } from '../config'
import { field, joinedField, FA_SEARCH_WEIGHT as W } from './match'
import { join, time, type FaIndexContext, type FaSearchDraft } from './indexShared'

/** 工作项：只收动过的（启动过、做完、不适用、重做）。没动过的每一项在每个项目里都有，列出来全是“未开始”。 */
function progressDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t, today } = ctx
  const out: FaSearchDraft[] = []
  for (const row of rows.deal_progress) {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) continue
    const state = itemState(row)
    if (state === 'todo') continue
    const late = (state === 'doing' || state === 'redo') && row.planned_date ? Math.max(0, faDaysBetween(row.planned_date, today)) : 0
    out.push({
      kind: 'progress', id: row.id,
      title: row.phase,
      sub: join([
        listed.title,
        t(FA_ITEM_STATE_LABEL[state]),
        row.planned_date ? t('faWorkbench:item.plan', { date: faShortDay(row.planned_date) }) : '',
        late > 0 ? t('faWorkbench:item.late', { n: late }) : '',
      ]),
      note: t('search:kind.progress'),
      alert: late > 0,
      avatar: { type: 'face', roomId: listed.roomId, name: listed.title },
      target: { kind: 'project', roomId: listed.roomId, block: 'progress', anchor: '#fa-sec-gantt' },
      at: time(row.updated_at),
      fields: [
        field(W.name, row.phase),
        field(W.related, listed.title),
        field(W.label, t(FA_ITEM_STATE_LABEL[state])),
        field(W.label, t('search:kind.progress')),
        field(W.fact, row.planned_date),
        field(W.fact, row.started_at),
        field(W.fact, row.ended_at),
      ],
    })
  }
  return out
}

/** 立项评估：一个项目一份。 */
function reportDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t } = ctx
  const title = t('faWorkbench:eval.title')
  return rows.deal_call_reports.flatMap((row): FaSearchDraft[] => {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) return []
    return [{
      kind: 'report', id: row.id,
      title,
      sub: join([listed.title, row.meeting_date]),
      avatar: { type: 'face', roomId: listed.roomId, name: listed.title },
      target: { kind: 'project', roomId: listed.roomId, block: 'resources', anchor: '.fa-srch-at-eval' },
      at: time(row.updated_at),
      fields: [
        field(W.name, title),
        field(W.related, listed.title),
        field(W.related, row.client_attendees),
        joinedField(W.related, row.internal_attendees.map(ctx.nameOf)),
        field(W.label, row.competing_fa),
        field(W.text, row.meeting_notes, { snippet: true }),
        field(W.text, row.team_background, { snippet: true }),
        field(W.text, row.business_details, { snippet: true }),
        field(W.text, row.funding_history_expectation, { snippet: true }),
        field(W.text, row.other_notes, { snippet: true }),
      ],
    }]
  })
}

/** 交割：一行一家机构。 */
function closingDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t, locale } = ctx
  const title = t('faWorkbench:closing.title')
  return rows.deal_closings.flatMap((row): FaSearchDraft[] => {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) return []
    return [{
      kind: 'closing', id: row.id,
      title: join([title, ctx.firmName(row.firm_id)]),
      sub: join([
        listed.title,
        row.investor_type,
        `${t('faWorkbench:closing.amount')} ${Number((row.investment_amount / 10000).toFixed(2)).toLocaleString(locale, { maximumFractionDigits: 2 })}`,
      ]),
      avatar: { type: 'face', roomId: listed.roomId, name: listed.title },
      target: { kind: 'project', roomId: listed.roomId, block: 'resources', anchor: '.fa-srch-at-closing' },
      at: time(row.updated_at),
      fields: [
        field(W.name, title),
        field(W.related, listed.title),
        field(W.related, ctx.firmName(row.firm_id)),
        field(W.label, row.investor_type),
        field(W.fact, String(row.investment_amount)),
      ],
    }]
  })
}

/** 路演小结：一周一条，在项目的投资人那一块里。 */
function summaryDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t } = ctx
  const title = t('faWorkbench:inv.summary')
  return rows.deal_roadshow_summaries.flatMap((row): FaSearchDraft[] => {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) return []
    return [{
      kind: 'summary', id: row.id,
      title: join([title, faShortDay(row.week_start)]),
      sub: listed.title,
      avatar: { type: 'face', roomId: listed.roomId, name: listed.title },
      target: { kind: 'project', roomId: listed.roomId, block: 'investors', anchor: '.fa-srch-at-weekly' },
      at: time(row.updated_at),
      fields: [
        field(W.name, title),
        field(W.related, listed.title),
        field(W.fact, row.week_start),
        field(W.text, row.summary, { snippet: true }),
      ],
    }]
  })
}

/** 待确认项：内容区“等你确认”那一段里还没有处理的。 */
function inboxDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { inbox, t, locale, nowDate } = ctx
  return inbox.flatMap((item): FaSearchDraft[] => {
    if (item.status !== 'pending') return []
    return [{
      kind: 'inbox', id: item.id,
      title: item.title,
      sub: join([item.projectTitle, faMonthDayTime(item.occurredAt, locale, nowDate)]),
      note: t('faWorkbench:inboxStatus.pending'),
      avatar: { type: 'face', roomId: item.projectRoomId, name: item.projectTitle },
      target: { kind: 'project', roomId: item.projectRoomId, block: 'progress', anchor: '#fa-sec-confirm' },
      at: time(item.occurredAt),
      fields: [
        field(W.name, item.title),
        field(W.related, item.projectTitle),
        field(W.related, item.institutionTitle),
        field(W.related, item.personName),
        field(W.label, t(FA_INBOX_KIND_LABEL[item.kind])),
        field(W.label, t('faWorkbench:inboxStatus.pending')),
        field(W.text, item.meta, { snippet: true }),
        field(W.text, item.proposal.lead, { snippet: true }),
        field(W.text, item.signal?.text, { snippet: true }),
      ],
    }]
  })
}

export function projectDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const deals = ctx.projects.map((listed): FaSearchDraft => {
    const deal = listed.deal
    return {
      kind: 'deal', id: deal.id,
      title: deal.short_name || deal.company_full_name || listed.title,
      sub: listed.note || deal.status,
      avatar: { type: 'face', roomId: listed.roomId, name: listed.title },
      target: { kind: 'project', roomId: listed.roomId },
      at: time(deal.updated_at),
      fields: [
        field(W.name, deal.short_name),
        field(W.alt, deal.company_full_name),
        field(W.alt, deal.project_code),
        field(W.related, deal.founder),
        joinedField(W.related, [ctx.nameOf(deal.deal_owner), ...deal.team_members.map(ctx.nameOf)]),
        field(W.label, deal.status),
        joinedField(W.label, deal.track),
        field(W.label, deal.funding_round),
        field(W.label, deal.external_source_type),
        field(W.fact, deal.funding_amount),
        field(W.text, deal.highlights, { snippet: true }),
        field(W.text, deal.investment_logic, { snippet: true }),
        field(W.text, deal.lose_reason, { snippet: true }),
        field(W.text, deal.rejection_reason, { snippet: true }),
        field(W.text, deal.founder_team_background, { snippet: true }),
        field(W.text, deal.funding_history, { snippet: true }),
        field(W.text, deal.business_details, { snippet: true }),
        field(W.text, deal.external_source_text, { snippet: true }),
      ],
    }
  })
  return [...deals, ...progressDrafts(ctx), ...reportDrafts(ctx), ...closingDrafts(ctx), ...summaryDrafts(ctx), ...inboxDrafts(ctx)]
}
