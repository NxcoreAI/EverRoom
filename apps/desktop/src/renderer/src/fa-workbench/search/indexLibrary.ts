/**
 * 索引里剩下的五类：事件库（公司、融资记录）、日程、待办、资料（项目文件、分发记录）、同事。
 * 文件、文档、对话的内容不在这里，见 content.ts。
 */
import type { FaDealDocument, FaInvestmentEvent, FaInvestmentEventRound } from '../../../../shared/fa-data'
import { faDay, faDaysBetween, lifeOf } from '../content/model'
import { faMonthDay, faMonthDayTime, faTimeRange } from '../format'
import { field, joinedField, FA_SEARCH_WEIGHT as W } from './match'
import { DOC_TYPE_LABEL, extOf, join, time, type FaIndexContext, type FaSearchDraft } from './indexShared'

/* ── 事件库 ── */

// 同一家公司录过两条的合成一行，和事件页一样：简称相同就是同一家，第一条是最近建的那条。
function eventDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t } = ctx
  const roundsOfEvent = new Map<string, FaInvestmentEventRound[]>()
  for (const round of rows.investment_event_rounds) {
    const list = roundsOfEvent.get(round.event_id)
    if (list) list.push(round)
    else roundsOfEvent.set(round.event_id, [round])
  }
  const companies = new Map<string, { row: FaInvestmentEvent; rounds: FaInvestmentEventRound[] }>()
  for (const row of rows.investment_events) {
    const name = row.short_name.trim()
    const own = roundsOfEvent.get(row.id) ?? []
    const group = name ? companies.get(name) : undefined
    if (group) group.rounds.push(...own)
    else companies.set(name || row.id, { row, rounds: [...own] })
  }

  const out: FaSearchDraft[] = []
  for (const { row, rounds } of companies.values()) {
    const key = `e:${row.id}`
    const name = row.short_name || row.company_full_name || '—'
    out.push({
      kind: 'company', id: row.id,
      title: name,
      sub: join([
        row.short_name ? row.company_full_name : '',
        row.primary_track,
        row.secondary_track,
        rounds.length ? t('faWorkbench:g.ev.count', { n: rounds.length }) : '',
      ]),
      avatar: { type: 'gram', name },
      target: { kind: 'general', tab: 'events', reveal: { kind: 'event', id: key }, anchor: `[data-key="${key}"]` },
      at: time(row.updated_at),
      fields: [
        field(W.name, row.short_name),
        field(W.alt, row.company_full_name),
        field(W.label, row.primary_track),
        field(W.label, row.secondary_track),
        field(W.text, row.description, { snippet: true }),
      ],
    })
    for (const round of rounds) {
      out.push({
        kind: 'round', id: round.id,
        title: round.funding_round || t('search:kind.round'),
        sub: join([
          name,
          round.funding_date,
          ...round.investor_firms.map((ref) => ref.name),
          ...round.investor_contacts.map((ref) => ref.name),
          round.funding_amount,
          round.valuation,
        ]),
        note: t('search:kind.round'),
        avatar: { type: 'icon', icon: 'round' },
        target: { kind: 'general', tab: 'events', reveal: { kind: 'event', id: key }, anchor: `[data-key="${key}"]` },
        at: time(round.created_at),
        fields: [
          field(W.name, round.funding_round),
          field(W.label, t('search:kind.round')),
          field(W.related, row.short_name),
          field(W.related, row.company_full_name),
          joinedField(W.related, round.investor_firms.map((ref) => ref.name)),
          joinedField(W.related, round.investor_contacts.map((ref) => ref.name)),
          joinedField(W.label, round.fa_info),
          field(W.fact, round.funding_amount),
          field(W.fact, round.valuation),
          field(W.fact, round.funding_date),
        ],
      })
    }
  }
  return out
}

/* ── 日程 ── */

/** 日历页列的那场点了去日历的那一天；不列的（挂在别的项目上、项目已结束）点了去那个项目的投资人那一块。 */
function meetingDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { t, locale, today, nowDate } = ctx
  const out: FaSearchDraft[] = []
  for (const { view: event, inCalendar } of ctx.meetings) {
    const firm = event.row.firm_id ? ctx.firmById.get(event.row.firm_id) : undefined
    const contact = event.row.contact_id ? ctx.contactById.get(event.row.contact_id) : undefined
    const days = faDaysBetween(today, event.date)
    const project = ctx.projectOf(event.dealId)
    const target: FaSearchDraft['target'] | null = inCalendar
      ? {
        kind: 'general', tab: 'calendar',
        reveal: { kind: 'meeting', id: event.id, hint: { date: event.date } },
        anchor: `[data-cal-row="${event.id}"]`,
      }
      // 线索阶段的项目还没有“投资人”那一块，它的会去进展。
      : project
        ? { kind: 'project', roomId: project.roomId, block: lifeOf(project.deal.status) === 'leads' ? 'progress' : 'investors' }
        : null
    // 日历页不列、又没有项目可去的，哪里都看不到它，不收。
    if (!target) continue
    out.push({
      kind: 'meeting', id: event.id,
      title: event.title,
      sub: join([
        faTimeRange(event.row.start_time, event.row.end_time, locale),
        event.type,
        event.projectTitle && !event.title.includes(event.projectTitle) ? event.projectTitle : '',
        event.address,
      ]),
      note: days === 0
        ? t('faWorkbench:day.today')
        : days === 1 ? t('search:day.tomorrow') : days === -1 ? t('faWorkbench:day.yesterday') : faMonthDay(event.row.start_time, nowDate),
      avatar: { type: 'icon', icon: 'meeting' },
      target,
      at: event.startMs,
      end: event.endMs,
      fields: [
        field(W.name, event.title),
        field(W.related, event.projectTitle),
        field(W.related, firm?.org_name),
        field(W.related, contact?.name),
        joinedField(W.related, event.attendees.map(ctx.nameOf)),
        field(W.label, event.type),
        field(W.label, event.place),
        field(W.fact, event.date),
        field(W.fact, event.address),
        field(W.text, event.row.notes, { snippet: true }),
      ],
    })
  }
  return out
}

/* ── 待办 ── */

function todoDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t, locale, now, today, nowDate } = ctx
  const out: FaSearchDraft[] = []
  for (const row of rows.deal_todos) {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) continue
    const due = time(row.deadline)
    const late = !row.completed && due < now
    const dueToday = faDay(new Date(row.deadline)) === today
    out.push({
      kind: 'todo', id: row.id,
      title: row.title,
      sub: join([
        listed.title,
        `${t('faWorkbench:todo.deadline')} ${faMonthDayTime(row.deadline, locale, nowDate)}`,
        ...row.assignees.map(ctx.nameOf),
      ]),
      // 过了今天的截止时刻但不满一天，不说“超期 0 天”，说“今天”。
      note: row.completed
        ? t('search:todo.done')
        : late ? (dueToday ? t('faWorkbench:todo.dueToday') : t('faWorkbench:todo.overdue', { n: Math.floor((now - due) / 86_400_000) })) : '',
      alert: late,
      done: row.completed,
      avatar: { type: 'icon', icon: 'todo', alert: late },
      target: { kind: 'project', roomId: listed.roomId, block: 'progress', anchor: `[data-fa-todo="${row.id}"]` },
      at: due,
      fields: [
        field(W.name, row.title),
        field(W.related, listed.title),
        joinedField(W.related, row.assignees.map(ctx.nameOf)),
        field(W.fact, faDay(new Date(row.deadline))),
        field(W.text, row.description, { snippet: true }),
      ],
    })
  }
  return out
}

/* ── 资料：项目文件、分发记录 ── */

function dealDocDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t, nowDate } = ctx
  const out: FaSearchDraft[] = []
  for (const row of rows.deal_documents) {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) continue
    const kind = DOC_TYPE_LABEL[row.doc_type] ? t(DOC_TYPE_LABEL[row.doc_type] ?? '') : row.doc_type
    out.push({
      kind: 'deal-doc', id: row.id,
      title: row.file_name,
      sub: join([listed.title, kind, extOf(row.file_name), faMonthDay(row.created_at, nowDate)]),
      note: kind,
      avatar: { type: 'icon', icon: 'file' },
      target: {
        kind: 'project', roomId: listed.roomId, block: 'resources',
        preview: { fileId: row.local_file_id ?? row.file_url, name: row.file_name, documentId: row.id },
      },
      at: time(row.created_at),
      fields: [field(W.name, row.file_name), field(W.related, listed.title), field(W.label, kind)],
    })
  }
  return out
}

/** 分发记录：一份打了水印的项目文件发给了谁。 */
function watermarkDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t, nowDate } = ctx
  const out: FaSearchDraft[] = []
  for (const row of rows.watermark_logs) {
    const file: FaDealDocument | undefined = ctx.dealDocById.get(row.document_id)
    const listed = file ? ctx.projectOf(file.deal_id) : null
    if (!file || !listed) continue
    const contact = row.contact_id ? ctx.contactById.get(row.contact_id) : undefined
    out.push({
      kind: 'watermark', id: row.id,
      title: file.file_name,
      sub: join([listed.title, ctx.firmName(row.firm_id), contact?.name, faMonthDay(row.created_at, nowDate)]),
      note: t('search:kind.watermark'),
      avatar: { type: 'icon', icon: 'send' },
      target: {
        kind: 'project', roomId: listed.roomId, block: 'resources',
        reveal: { kind: 'deal-doc', id: file.id }, anchor: `[data-fa-doc="${file.id}"]`,
      },
      at: time(row.created_at),
      fields: [
        field(W.name, file.file_name),
        field(W.related, listed.title),
        field(W.related, ctx.firmName(row.firm_id)),
        field(W.related, contact?.name),
        field(W.fact, row.created_at.slice(0, 10)),
        field(W.label, t('search:kind.watermark')),
        field(W.text, row.watermark_text, { snippet: true }),
      ],
    })
  }
  return out
}

/* ── 同事 ── */

function profileDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  // 已离职的人不在通讯录里，搜索也找不到；历史记录里的姓名照常显示，不靠这一条。
  return ctx.rows.profiles.filter((row) => row.in_directory !== false).map((row): FaSearchDraft => {
    const name = row.chinese_name || row.english_name || '—'
    return {
      kind: 'profile', id: row.id,
      title: name,
      sub: join([row.chinese_name ? row.english_name : '', row.title]),
      avatar: { type: 'gram', name },
      target: { kind: 'general', tab: 'contacts', anchor: `[data-fa-profile="${row.id}"]` },
      fields: [field(W.name, row.chinese_name), field(W.alt, row.english_name), field(W.label, row.title)],
    }
  })
}

export function libraryDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  return [
    ...eventDrafts(ctx),
    ...meetingDrafts(ctx),
    ...todoDrafts(ctx),
    ...dealDocDrafts(ctx),
    ...watermarkDrafts(ctx),
    ...profileDrafts(ctx),
  ]
}
