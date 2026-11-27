/**
 * 总助手“事件”页的算法：哪些公司列出来、各轮融资怎么排、搜索、表单里填的字怎么变成要存的那一行。
 * 数据是数据底座的 investment_events（一家公司一条）和 investment_event_rounds（一轮一条）。
 */
import type { FaFields, FaInvestmentEvent, FaInvestmentEventRound, FaInvestorRef, FaTrackCategory } from '../../../../../shared/fa-data'
import type { FaLibraryRows, FaOptions } from '../FaLibrary'

/** 融资轮次，照线上版页面下拉的十六项。线上版也写死在页面里，不从选项表取。 */
export const FA_EVENT_ROUNDS: readonly string[] = [
  '种子轮', '天使轮', '天使+', '天使++', 'Pre-A', 'A轮', 'A+', 'B轮', 'B+', 'C轮', 'C+', 'D轮', 'E轮', '并购轮', 'Pre-IPO', '战略融资',
]
/** FA 里固定的三项：没有 FA、本机构、其他 FA。本机构就是用这套系统的那一家。 */
export const FA_NONE = '无FA'
export const FA_OURS = '本机构'
export const FA_OTHER = '其他FA'

export interface FaCompanyView {
  /** 这家公司在事件库里的记录。多数只有一条；同一家录过两次的有两条，线上版也合成一行。第一条是最近建的那条，页面上显示的是它的内容。 */
  rows: FaInvestmentEvent[]
  /** 第一条记录。 */
  row: FaInvestmentEvent
  key: string
  /** 各条记录的融资合在一起，按时间从新到旧；没填时间的排在最后。同一天的照录入的先后。 */
  rounds: FaInvestmentEventRound[]
}

const byDate = (a: FaInvestmentEventRound, b: FaInvestmentEventRound): number => (b.funding_date || '').localeCompare(a.funding_date || '')

/** 一家公司一条，带着它的各轮融资。找不到公司的融资记录不列。清单的先后照取回来的：新的在前。 */
export function companiesOf(
  events: readonly FaInvestmentEvent[] = [],
  rounds: readonly FaInvestmentEventRound[] = [],
): FaCompanyView[] {
  const of = new Map<string, FaInvestmentEventRound[]>()
  for (const round of rounds) {
    const list = of.get(round.event_id)
    if (list) list.push(round)
    else of.set(round.event_id, [round])
  }
  // 简称相同的就是同一家公司，合成一行（和线上版一样）。没写简称的各算各的。
  const groups = new Map<string, FaCompanyView>()
  for (const row of events) {
    const name = row.short_name.trim()
    const own = of.get(row.id) ?? []
    const group = name ? groups.get(name) : undefined
    if (group) {
      group.rows.push(row)
      group.rounds.push(...own)
    } else {
      groups.set(name || row.id, { rows: [row], row, key: `e:${row.id}`, rounds: [...own] })
    }
  }
  for (const group of groups.values()) group.rounds.sort(byDate)
  return [...groups.values()]
}

/** 搜索匹配简称、全称、一级赛道，不分大小写。 */
export const companyHit = (row: FaInvestmentEvent, q: string): boolean => {
  const kw = q.trim().toLowerCase()
  return !kw || [row.short_name, row.company_full_name, row.primary_track].some((value) => value.toLowerCase().includes(kw))
}

export const searchCompanies = (list: readonly FaCompanyView[], q: string): FaCompanyView[] => {
  const kw = q.trim()
  return kw ? list.filter(({ row }) => companyHit(row, kw)) : [...list]
}

/** 简称和已有的某一家一样。改自己那一条时不算。 */
export function sameShortName(events: readonly FaInvestmentEvent[], name: string, selfId: string | null): FaInvestmentEvent | null {
  const typed = name.trim()
  if (!typed) return null
  return events.find((row) => row.id !== selfId && row.short_name.trim() === typed) ?? null
}

/** 某个一级赛道下面的二级赛道，照赛道表的先后。 */
export function subTracks(tracks: readonly FaTrackCategory[], primary: string): string[] {
  const parent = tracks.find((track) => track.name === primary)
  if (!parent) return []
  return tracks.filter((track) => track.parent_id === parent.id).sort((a, b) => a.sort_order - b.sort_order).map((track) => track.name)
}

/** 表单里能选的轮次。记录里的轮次不在十六项里（线上版导入时不校验）时也列进来，免得一保存就丢了。 */
export const roundOptions = (current: string): readonly string[] =>
  (current && !FA_EVENT_ROUNDS.includes(current) ? [...FA_EVENT_ROUNDS, current] : FA_EVENT_ROUNDS)

/** 表单里能选的 FA：固定三项，本机构和其他 FA 之间是选项表里的竞争 FA。 */
export const faOptions = (options: FaOptions | null): string[] => [FA_NONE, FA_OURS, ...(options?.competing_fa ?? []), FA_OTHER]

/** “无FA”和别的 FA 不能同时选。已经选着的再点一下是取消。 */
export function toggleFa(list: readonly string[], pick: string): string[] {
  if (pick === FA_NONE) return list.includes(FA_NONE) ? [] : [FA_NONE]
  const rest = list.filter((item) => item !== FA_NONE)
  return rest.includes(pick) ? rest.filter((item) => item !== pick) : [...rest, pick]
}

/** 融资月份，YYYY-MM。 */
export const isMonth = (value: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/u.test(value)

export interface FaCompanyDraft {
  name: string
  full: string
  t1: string
  t2: string
  desc: string
}

export interface FaRoundDraft {
  date: string
  round: string
  firms: FaInvestorRef[]
  people: FaInvestorRef[]
  amount: string
  value: string
  fa: string[]
}

export const emptyCompanyDraft = (): FaCompanyDraft => ({ name: '', full: '', t1: '', t2: '', desc: '' })

export const emptyRoundDraft = (): FaRoundDraft => ({ date: '', round: '', firms: [], people: [], amount: '', value: '', fa: [] })

export const companyDraftOf = (row: FaInvestmentEvent): FaCompanyDraft => ({
  name: row.short_name, full: row.company_full_name, t1: row.primary_track, t2: row.secondary_track, desc: row.description,
})

export const roundDraftOf = (row: FaInvestmentEventRound): FaRoundDraft => ({
  date: row.funding_date, round: row.funding_round,
  firms: row.investor_firms.map(({ id, name }) => ({ id, name })), people: row.investor_contacts.map(({ id, name }) => ({ id, name })),
  amount: row.funding_amount, value: row.valuation, fa: [...row.fa_info],
})

export const companyFields = (draft: FaCompanyDraft): FaFields<'investment_events'> => ({
  short_name: draft.name.trim(),
  company_full_name: draft.full.trim(),
  primary_track: draft.t1,
  secondary_track: draft.t2,
  description: draft.desc.trim(),
})

/** 库里那一家（那位）的编号也单独存一份，按机构、按人找融资记录时用。 */
export const roundFields = (draft: FaRoundDraft, eventId: string): FaFields<'investment_event_rounds'> => ({
  event_id: eventId,
  funding_date: draft.date.trim(),
  funding_round: draft.round,
  investor_firms: draft.firms.map(({ id, name }) => ({ id: id ?? null, name })),
  investor_contacts: draft.people.map(({ id, name }) => ({ id: id ?? null, name })),
  firm_ids: draft.firms.flatMap(({ id }) => (id ? [id] : [])),
  contact_ids: draft.people.flatMap(({ id }) => (id ? [id] : [])),
  funding_amount: draft.amount.trim(),
  valuation: draft.value.trim(),
  fa_info: [...draft.fa],
})

/** 库里的机构：按编号找，手填的没有编号就按名字找。 */
const firmOf = (rows: FaLibraryRows, ref: FaInvestorRef) =>
  rows.investment_firms.find((firm) => (ref.id ? firm.id === ref.id : firm.org_name === ref.name)) ?? null

/** 这一家机构的页面；库里没有这一家、或者它没有页面时是 null。 */
export function firmRoomOf(rows: FaLibraryRows, ref: FaInvestorRef): string | null {
  return firmOf(rows, ref)?.room_id ?? null
}

/** 这位投资人所属机构的页面。线上版的投资人标签点了去联系人详情，这里没有那一页，去他所属的机构。 */
export function personRoomOf(rows: FaLibraryRows, ref: FaInvestorRef): string | null {
  const firmId = ref.id ? (rows.investor_contacts.find((person) => person.id === ref.id)?.firm_id ?? null) : null
  return firmId ? (rows.investment_firms.find((firm) => firm.id === firmId)?.room_id ?? null) : null
}
