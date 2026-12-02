/**
 * 一次查询：输入的字、选的标签页、最近打开的、全文检索的结果，合成要列出来的几组。
 * 没有输入时列的是建议（最近打开、即将开始的日程、快到期的待办），不是搜出来的。
 */
import { hitOf, searchDocs, termsOf } from './match'
import type { FaSearchIndex } from './index'
import type { FaSearchCategory, FaSearchDoc, FaSearchGroup, FaSearchHit, FaSearchTab } from './types'

/** 选“全部”时每一类最多列几条；选了某一类时最多列多少条。 */
export const FA_SEARCH_GROUP_LIMIT = 4
export const FA_SEARCH_TAB_LIMIT = 200
/** 没有输入时，“最近打开”“即将开始”“快到期”各列几条。 */
export const FA_SEARCH_SUGGEST_LIMIT = 4

export type FaSearchSuggest = 'recent' | 'upcoming'

export interface FaSearchQueryInput {
  index: FaSearchIndex
  text: string
  tab: FaSearchTab
  /** 最近打开的记号，新的在前。见 recent.ts。 */
  recents: ReadonlyArray<string>
  /** 全文检索转过来的结果（资料、对话）。还没搜到时不给。 */
  content?: Partial<Record<'material' | 'chat', ReadonlyArray<FaSearchHit>>>
}

export interface FaSearchQueryResult {
  groups: Array<FaSearchGroup & { suggest?: FaSearchSuggest }>
  /** 每一类各命中多少条。选了某一类时别的类也数，没有命中的标签页好变淡。 */
  counts: Record<FaSearchCategory, number>
  /** 选了某一类而这一类没有命中时，别的类里一共有多少条。 */
  elsewhere: number
  /** 现在列的是建议。 */
  suggested: boolean
}

function emptyCounts(): Record<FaSearchCategory, number> {
  return { project: 0, investor: 0, event: 0, schedule: 0, team: 0, todo: 0, material: 0, chat: 0 }
}

/** 最近打开的记号换成记录。已经不在库里的不列。 */
export function recentDocs(index: FaSearchIndex, recents: ReadonlyArray<string>): FaSearchHit[] {
  const out: FaSearchHit[] = []
  const seen = new Set<string>()
  for (const mark of recents) {
    const doc = docOfMark(index, mark)
    if (!doc || seen.has(doc.key)) continue
    seen.add(doc.key)
    out.push(hitOf(doc, 0))
  }
  return out
}

function docOfMark(index: FaSearchIndex, mark: string): FaSearchDoc | null {
  const at = mark.indexOf(':')
  if (at < 0) return null
  const kind = mark.slice(0, at)
  const id = mark.slice(at + 1)
  if (kind === 'project') return index.byRoom.get(id) ?? null
  if (kind === 'institution') return index.byInstitutionRoom.get(id) ?? null
  if (kind === 'doc') return index.byKey.get(id) ?? null
  return null
}

function suggest(input: FaSearchQueryInput): FaSearchQueryResult {
  const { index, tab } = input
  const groups: FaSearchQueryResult['groups'] = []
  const recent = recentDocs(index, input.recents)
  if (tab === 'all') {
    if (recent.length) groups.push({ category: 'project', suggest: 'recent', hits: recent.slice(0, FA_SEARCH_SUGGEST_LIMIT), total: recent.length })
    if (index.upcoming.length) {
      groups.push({ category: 'schedule', suggest: 'upcoming', hits: index.upcoming.map((doc) => hitOf(doc, 0)), total: index.upcoming.length })
    }
    if (index.due.length) groups.push({ category: 'todo', hits: index.due.map((doc) => hitOf(doc, 0)), total: index.due.length })
  } else {
    // 选了某一类：这一类里最近打开的在前；日程和待办两类再接上即将开始、快到期的。
    const mine = recent.filter((hit) => hit.doc.category === tab)
    const extra = tab === 'schedule' ? index.upcoming : tab === 'todo' ? index.due : []
    const hits = [...mine, ...extra.map((doc) => hitOf(doc, 0)).filter((hit) => !mine.some((own) => own.doc.key === hit.doc.key))]
    if (hits.length) groups.push({ category: tab, suggest: mine.length ? 'recent' : undefined, hits: hits.slice(0, FA_SEARCH_SUGGEST_LIMIT * 2), total: hits.length })
  }
  return { groups, counts: emptyCounts(), elsewhere: 0, suggested: true }
}

/** 两批命中并在一起：同一条记录只留一条，留分高的那个；分高的那个没有摘要而另一个有，就把摘要带过来。 */
export function mergeHits(first: ReadonlyArray<FaSearchHit>, second: ReadonlyArray<FaSearchHit>): FaSearchHit[] {
  const byKey = new Map<string, FaSearchHit>()
  for (const hit of [...first, ...second]) {
    const kept = byKey.get(hit.doc.key)
    if (!kept) {
      byKey.set(hit.doc.key, hit)
      continue
    }
    byKey.set(hit.doc.key, hit.score > kept.score
      ? { ...hit, snippet: hit.snippet ?? kept.snippet }
      : { ...kept, snippet: kept.snippet ?? hit.snippet })
  }
  return [...byKey.values()].sort((a, b) => b.score - a.score || a.doc.rank - b.doc.rank)
}

export function queryFa(input: FaSearchQueryInput): FaSearchQueryResult {
  const { index, text, tab } = input
  if (!text.trim()) return suggest(input)
  const terms = termsOf(text)
  const limit = tab === 'all' ? FA_SEARCH_GROUP_LIMIT : FA_SEARCH_TAB_LIMIT
  const counts = emptyCounts()
  const groups: FaSearchQueryResult['groups'] = []
  for (const category of ['project', 'investor', 'event', 'schedule', 'team', 'todo', 'material', 'chat'] as const) {
    const fromContent = category === 'material' || category === 'chat' ? input.content?.[category] : undefined
    let hits: FaSearchHit[]
    let total: number
    if (category === 'material') {
      const structured = searchDocs(index.docs.material, terms, limit, text)
      // 两批并了以后同一条只算一次；结构化那批被截掉的那几条也计入总数。
      const merged = mergeHits(structured.hits, fromContent ?? [])
      hits = merged.slice(0, limit)
      total = merged.length + (structured.total - structured.hits.length)
    } else if (category === 'chat') {
      hits = fromContent ? [...fromContent] : []
      total = hits.length
    } else {
      const found = searchDocs(index.docs[category], terms, limit, text)
      hits = found.hits
      total = found.total
    }
    counts[category] = total
    if (total > 0 && (tab === 'all' || tab === category)) groups.push({ category, hits: hits.slice(0, limit), total })
  }
  const elsewhere = tab === 'all' ? 0 : (Object.keys(counts) as FaSearchCategory[]).reduce((sum, category) => sum + (category === tab ? 0 : counts[category]), 0)
  return { groups, counts, elsewhere, suggested: false }
}
