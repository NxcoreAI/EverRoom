/**
 * 首页“投资人”页的纯逻辑：机构和人怎么列、怎么搜怎么筛、表单里的字怎么变成要存的那一行。
 * 数据都是接口上的形式（shared/fa-data）。这里只算不画，也不取数，方便测。
 * 摆法和规则照原型 demo 的投资人标签（.claude/fa-demo-src/g-inv.js）和线上版的投资人库。
 */
import type { FaFields, FaInvestmentFirm, FaInvestorContact } from '../../../../../shared/fa-data'
import type { FaLibraryRows, FaOptions } from '../FaLibrary'

export interface FaFirmView {
  key: string
  row: FaInvestmentFirm
  name: string
  en: string
  /** 机构性质，可以有好几个。 */
  kinds: string[]
  stages: string[]
  tracks: string[]
  intro: string
  ic: string
  notes: string
}

export interface FaPersonView {
  key: string
  row: FaInvestorContact
  firm: FaFirmView | null
  name: string
  en: string
  title: string
  /** 投资阶段和偏好赛道：自己没填时跟着所属机构。 */
  stages: string[]
  tracks: string[]
  phone: string
  wechat: string
  email: string
  past: string
  note: string
  education: string
  work: string
  preference: string
}

const list = (value: readonly string[] | null | undefined): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : [])
const text = (value: string | null | undefined): string => (typeof value === 'string' ? value.trim() : '')

const byName = (a: { name: string; key: string }, b: { name: string; key: string }): number =>
  a.name.localeCompare(b.name, 'zh') || (a.key < b.key ? -1 : 1)

export function firmsOf(rows: FaLibraryRows): FaFirmView[] {
  return rows.investment_firms.map((row) => ({
    key: `f:${row.id}`,
    row,
    name: text(row.org_name),
    en: text(row.org_english_name),
    kinds: list(row.fund_type),
    stages: list(row.investment_stages),
    tracks: list(row.preferred_tracks),
    intro: text(row.org_description),
    ic: text(row.ic_mechanism),
    notes: text(row.latest_meeting_notes),
  })).sort(byName)
}

export function peopleOf(rows: FaLibraryRows, firms: readonly FaFirmView[]): FaPersonView[] {
  const firmById = new Map(firms.map((firm) => [firm.row.id, firm]))
  return rows.investor_contacts.map((row) => {
    const firm = row.firm_id ? firmById.get(row.firm_id) ?? null : null
    const ownStages = list(row.investment_stages)
    const ownTracks = list(row.preferred_tracks)
    return {
      key: `p:${row.id}`,
      row,
      firm,
      name: text(row.name),
      en: text(row.english_name),
      title: text(row.title),
      stages: ownStages.length ? ownStages : firm ? firm.stages : [],
      tracks: ownTracks.length ? ownTracks : firm ? firm.tracks : [],
      phone: text(row.phone),
      wechat: text(row.wechat),
      email: text(row.email),
      past: text(row.past_investments),
      note: text(row.latest_meeting_notes),
      education: text(row.education_background),
      work: text(row.work_experience),
      preference: text(row.investment_preference),
    }
  }).sort(byName)
}

export type FaInvList = 'firms' | 'people'

export interface FaInvFilter {
  kind: string
  stage: string
  track: string
}

export const EMPTY_INV_FILTER: FaInvFilter = { kind: '', stage: '', track: '' }

const hit = (q: string, hay: string): boolean => !q || hay.toLowerCase().includes(q.toLowerCase())

/** 三个筛选之间要同时满足；同一组里机构有几个性质，命中任何一个就算。 */
export function filterFirms(firms: readonly FaFirmView[], q: string, f: FaInvFilter): FaFirmView[] {
  const kw = q.trim()
  return firms.filter((firm) =>
    hit(kw, `${firm.name} ${firm.en} ${firm.tracks.join(' ')}`)
    && (!f.kind || firm.kinds.includes(f.kind))
    && (!f.stage || firm.stages.includes(f.stage))
    && (!f.track || firm.tracks.includes(f.track)))
}

export function filterPeople(people: readonly FaPersonView[], q: string, f: FaInvFilter): FaPersonView[] {
  const kw = q.trim()
  return people.filter((person) =>
    hit(kw, [person.name, person.en, person.firm?.name ?? '', person.firm?.en ?? ''].join(' '))
    && (!f.kind || (person.firm?.kinds.includes(f.kind) ?? false))
    && (!f.stage || person.stages.includes(f.stage))
    && (!f.track || person.tracks.includes(f.track)))
}

/** 一组取值怎么排：选项表里的先后在先，选项表里没有的排在后面。 */
export function orderedValues(values: Iterable<string>, preferred: readonly string[] = []): string[] {
  const seen = new Set<string>()
  for (const value of values) if (value) seen.add(value)
  const known = preferred.filter((value) => seen.has(value))
  const rest = [...seen].filter((value) => !preferred.includes(value)).sort((a, b) => a.localeCompare(b, 'zh'))
  return [...known, ...rest]
}

/** 筛选项只列有记录的取值。已经选上的那个即使没有记录了也留着，不然下拉框显示不出来。 */
export function filterOptions(present: Iterable<string>, current: string, preferred: readonly string[] = []): string[] {
  const seen = new Set(present)
  return orderedValues([...seen, current], preferred).filter((value) => value === current || seen.has(value))
}

/**
 * 一级赛道，照表的先后。父级不是表里任何一行的就是一级：线上库给一级的父级记的是“N”，不是空。
 * 赛道表一行都没有时，退回用机构和投资人记录里出现过的偏好赛道。
 */
export const topTracks = (rows: FaLibraryRows): string[] => {
  const tracks = rows.track_categories
  if (tracks.length === 0) {
    const seen = new Set<string>()
    for (const firm of rows.investment_firms) for (const track of firm.preferred_tracks ?? []) if (track) seen.add(track)
    for (const person of rows.investor_contacts) for (const track of person.preferred_tracks ?? []) if (track) seen.add(track)
    return [...seen].sort((a, b) => a.localeCompare(b, 'zh'))
  }
  const ids = new Set(tracks.map((track) => track.id))
  return tracks.filter((track) => !track.parent_id || !ids.has(track.parent_id)).sort((a, b) => a.sort_order - b.sort_order).map((track) => track.name)
}

/** 新建时的查重提示：名字里包含已有名字的、英文名里包含已有英文名的，只提醒，不拦保存。最多列五个。改自己那一条时不算重名。 */
export function duplicateNames(
  all: ReadonlyArray<{ key: string; name: string; en: string }>,
  name: string,
  en: string,
  selfKey: string | null,
): string[] {
  const typed = name.trim()
  const typedEn = en.trim().toLowerCase()
  if (!typed && !typedEn) return []
  return all
    .filter((item) => item.key !== selfKey
      && ((typed && item.name.includes(typed)) || (typedEn && item.en.toLowerCase().includes(typedEn))))
    .slice(0, 5)
    .map((item) => item.name)
}

/** 联系方式打码：留首尾各一个字，中间三个星号。不超过三个字时整体是三个星号。 */
export function maskContact(value: string): string {
  const chars = Array.from(value.trim())
  if (chars.length <= 3) return '***'
  return `${chars[0]}***${chars[chars.length - 1]}`
}

export const hasContact = (person: Pick<FaPersonView, 'phone' | 'wechat' | 'email'>): boolean =>
  Boolean(person.phone || person.wechat || person.email)

/** 职级。线上版写死在前端的十二项，顺序照职级从高到低。 */
export const FA_PERSON_TITLES: readonly string[] = [
  '创始合伙人', '管理合伙人', '合伙人', '董事总经理', '执行董事', '董事', '投资总监', '副总裁', '高级投资经理', '投资经理', '高级分析师', '分析师',
]

export interface FaFirmDraft {
  name: string
  en: string
  kinds: string[]
  stages: string[]
  tracks: string[]
  intro: string
  ic: string
  notes: string
}

export interface FaPersonDraft {
  name: string
  en: string
  firm: string
  title: string
  stages: string[]
  tracks: string[]
  phone: string
  wechat: string
  email: string
  past: string
  note: string
  education: string
  work: string
  preference: string
}

export const emptyFirmDraft = (): FaFirmDraft => ({ name: '', en: '', kinds: [], stages: [], tracks: [], intro: '', ic: '', notes: '' })

export const emptyPersonDraft = (title: string): FaPersonDraft => ({
  name: '', en: '', firm: '', title, stages: [], tracks: [], phone: '', wechat: '', email: '', past: '', note: '', education: '', work: '', preference: '',
})

export function firmDraftOf(firm: FaFirmView): FaFirmDraft {
  return { name: firm.name, en: firm.en, kinds: [...firm.kinds], stages: [...firm.stages], tracks: [...firm.tracks], intro: firm.intro, ic: firm.ic, notes: firm.notes }
}

export function personDraftOf(person: FaPersonView, defaultTitle: string): FaPersonDraft {
  return {
    name: person.name, en: person.en, firm: person.firm?.row.id ?? '', title: person.title || defaultTitle,
    stages: [...person.stages], tracks: [...person.tracks], phone: person.phone, wechat: person.wechat, email: person.email,
    past: person.past, note: person.note, education: person.education, work: person.work, preference: person.preference,
  }
}

export const firmFields = (draft: FaFirmDraft): FaFields<'investment_firms'> => ({
  org_name: draft.name.trim(),
  org_english_name: draft.en.trim(),
  fund_type: [...draft.kinds],
  investment_stages: [...draft.stages],
  preferred_tracks: [...draft.tracks],
  org_description: draft.intro.trim(),
  ic_mechanism: draft.ic.trim(),
  latest_meeting_notes: draft.notes.trim(),
})

/** 改的时候也带上所属机构：应用里没有“跳槽、离职”这一步，选错了机构要能在这里改回来。 */
export const personFields = (draft: FaPersonDraft): FaFields<'investor_contacts'> => ({
  firm_id: draft.firm || null,
  name: draft.name.trim(),
  english_name: draft.en.trim(),
  title: draft.title,
  investment_stages: [...draft.stages],
  preferred_tracks: [...draft.tracks],
  phone: draft.phone.trim(),
  wechat: draft.wechat.trim(),
  email: draft.email.trim(),
  past_investments: draft.past.trim(),
  latest_meeting_notes: draft.note.trim(),
  education_background: draft.education.trim(),
  work_experience: draft.work.trim(),
  investment_preference: draft.preference.trim(),
})

/** 表单里能选的机构性质、投资阶段，照选项表。 */
export const firmOptionLists = (options: FaOptions): { kinds: string[]; stages: string[] } => ({
  kinds: options.fund_type ?? [],
  stages: options.investment_stage ?? [],
})
