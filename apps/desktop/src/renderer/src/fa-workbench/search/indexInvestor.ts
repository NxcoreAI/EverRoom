/**
 * 索引里“投资人”这一类：机构、投资人（人）、对接记录（一个项目乘一家机构）。
 *
 * 联系方式是 hidden 字段：搜得到，不显示。投资人页里它默认打码，搜索结果的下一行也不放它。
 */
import { field, joinedField, FA_SEARCH_WEIGHT as W } from './match'
import { join, time, type FaIndexContext, type FaSearchDraft } from './indexShared'

export function investorDrafts(ctx: FaIndexContext): FaSearchDraft[] {
  const { rows, t } = ctx
  const out: FaSearchDraft[] = []

  for (const firm of ctx.firms) {
    const name = firm.name || firm.en || '—'
    out.push({
      kind: 'firm', id: firm.row.id,
      title: name,
      sub: join([firm.name ? firm.en : '', ...firm.kinds, ...firm.stages, ...firm.tracks]),
      note: t('search:kind.firm'),
      avatar: { type: 'gram', name },
      target: { kind: 'general', tab: 'investors', reveal: { kind: 'investor', id: firm.key }, anchor: `[data-key="${firm.key}"]` },
      at: time(firm.row.updated_at),
      fields: [
        field(W.name, firm.row.org_name),
        field(W.alt, firm.row.org_english_name),
        joinedField(W.label, [...firm.kinds, ...firm.stages, ...firm.tracks]),
        field(W.text, firm.intro, { snippet: true }),
        field(W.text, firm.ic, { snippet: true }),
        field(W.text, firm.notes, { snippet: true }),
      ],
    })
  }

  for (const person of ctx.people) {
    const name = person.name || person.en || '—'
    out.push({
      kind: 'person', id: person.row.id,
      title: name,
      // 和投资人页清单一行的下一行一样。
      sub: join([person.name ? person.en : '', person.firm?.name, person.title]),
      note: t('search:kind.person'),
      avatar: { type: 'gram', name },
      target: { kind: 'general', tab: 'investors', reveal: { kind: 'investor', id: person.key }, anchor: `[data-key="${person.key}"]` },
      at: time(person.row.updated_at),
      fields: [
        field(W.name, person.row.name),
        field(W.alt, person.row.english_name),
        field(W.related, person.firm?.name),
        field(W.related, person.firm?.en),
        field(W.label, person.title),
        joinedField(W.label, [...person.stages, ...person.tracks]),
        field(W.hidden, person.phone, { hidden: true }),
        field(W.hidden, person.wechat, { hidden: true }),
        field(W.hidden, person.email, { hidden: true }),
        field(W.text, person.past, { snippet: true }),
        field(W.text, person.note, { snippet: true }),
        field(W.text, person.education, { snippet: true }),
        field(W.text, person.work, { snippet: true }),
        field(W.text, person.preference, { snippet: true }),
      ],
    })
  }

  for (const row of rows.deal_tracklog) {
    const listed = ctx.projectOf(row.deal_id)
    if (!listed) continue
    const firm = ctx.firmById.get(row.firm_id)
    const contact = row.contact_id ? ctx.contactById.get(row.contact_id) : undefined
    const name = firm?.org_name || '—'
    out.push({
      kind: 'tracklog', id: row.id,
      title: name,
      sub: join([listed.title, contact?.name, row.follow_status]),
      note: t('search:kind.tracklog'),
      avatar: { type: 'gram', name },
      target: {
        kind: 'project', roomId: listed.roomId, block: 'resources',
        reveal: { kind: 'tracklog', id: row.id }, anchor: `[data-fa-tracklog="${row.id}"]`,
      },
      at: time(row.feedback_updated_at ?? row.updated_at),
      fields: [
        field(W.name, firm?.org_name),
        field(W.alt, firm?.org_english_name),
        field(W.related, listed.title),
        field(W.related, contact?.name),
        field(W.related, contact?.english_name),
        field(W.label, row.follow_status),
        field(W.label, row.disposition),
        field(W.label, t('search:kind.tracklog')),
        field(W.fact, row.next_action),
        field(W.fact, row.owed),
        field(W.text, row.investor_feedback, { snippet: true }),
        field(W.text, row.note, { snippet: true }),
      ],
    })
  }

  return out
}
