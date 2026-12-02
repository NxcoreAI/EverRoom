/**
 * 匹配的算法：一条记录的字段怎么和输入的词比、得多少分、摘要取哪一段。只算不画，也不取数。
 *
 * 输入按空白拆成几个词，每个词都要在记录的某个字段里找到（全都要对上）。
 * 一个词的得分看它在哪个字段里找到：名字里的分最高，别的实体的名字其次，再是状态、类型这类名目，
 * 备注这类长文字最低；在字段开头比在中间高；字段越短、词占的比例越大越高。
 */
import type { FaSearchDoc, FaSearchField, FaSearchHit } from './types'

export const FA_SEARCH_WEIGHT = {
  /** 自己的名字。 */
  name: 100,
  /** 全称、英文名、编号。 */
  alt: 80,
  /** 相关实体的名字：项目、机构、投资人、同事。 */
  related: 60,
  /** 状态、类型、赛道、职级这类名目。 */
  label: 40,
  /** 联系方式：能搜到，不显示。 */
  hidden: 30,
  /** 金额、日期。 */
  fact: 25,
  /** 备注、反馈、说明这类长文字。 */
  text: 15,
} as const

/** 名目及以上的字段命中了，下一行照常显示；只在长文字里命中，下一行换成那一段前后。 */
const STRONG = FA_SEARCH_WEIGHT.label
const STARTS = 1
const INSIDE = 0.8
const EXACT_TITLE = 3

/** 半角的英文数字、汉字和中文标点：这些字本来就是一个写法，不用再归一。 */
const PLAIN = /^[\u0020-\u007e\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]+$/

/** 转成小写。带重音的拉丁字母先归一成一种写法（索引和输入都经过这里）。 */
export function norm(value: unknown): string {
  if (typeof value !== 'string') return ''
  return PLAIN.test(value) ? value.toLowerCase() : value.normalize('NFC').toLowerCase()
}

export function termsOf(text: string): string[] {
  return norm(text).trim().split(/\s+/).filter(Boolean)
}

/** 输入里有没有能拿来搜的字（字母、数字、汉字）。只有标点或空白时不算。 */
export function hasSearchableChar(text: string): boolean {
  return /[\p{Script=Han}\p{L}\p{N}]/u.test(text)
}

/** 一个字段。没有内容的返回 null，调用方用 filter(Boolean) 收起来。raw 是原文（保留大小写），只在取摘要的字段上有。 */
export function field(w: number, value: unknown, extra: { snippet?: boolean; hidden?: boolean } = {}): FaSearchField | null {
  if (typeof value !== 'string') return null
  const text = norm(value)
  if (!text) return null
  return { w, text, ...(extra.snippet && !extra.hidden ? { snippet: true, raw: value } : {}), ...(extra.hidden ? { hidden: true } : {}) }
}

/** 几个值合成一个字段，一行一个；空的不算。 */
export function joinedField(w: number, values: ReadonlyArray<unknown>, extra: { snippet?: boolean; hidden?: boolean } = {}): FaSearchField | null {
  const text = values.map(norm).filter(Boolean).join('\n')
  if (!text) return null
  return { w, text, ...extra }
}

export function haystackOf(fields: ReadonlyArray<FaSearchField>): string {
  return fields.map((item) => item.text).join('\n')
}

/** 这个位置是不是一行（一个字段，或者合成字段里的一行）的开头。 */
function atLineStart(text: string, at: number): boolean {
  return at === 0 || text[at - 1] === '\n'
}

function matchFields(fields: ReadonlyArray<FaSearchField>, terms: ReadonlyArray<string>, hay: string): { score: number; snippet: string | null } | null {
  let score = 0
  let strong = false
  let snippetField: FaSearchField | null = null
  let snippetTerm = ''
  for (const term of terms) {
    // 这条记录里根本没有这个词：整条不要。
    if (!hay.includes(term)) return null
    let best = 0
    let bestField: FaSearchField | null = null
    for (const item of fields) {
      const at = item.text.indexOf(term)
      if (at < 0) continue
      const value = item.w * (atLineStart(item.text, at) ? STARTS : INSIDE) * (1 + Math.min(1, term.length / Math.max(item.text.length, term.length)))
      if (value > best) {
        best = value
        bestField = item
      }
    }
    if (!bestField) return null
    score += best
    if (bestField.w >= STRONG) strong = true
    // 几个词都只在长文字里时，摘要看第一个词的位置。
    else if (bestField.snippet && !snippetField) {
      snippetField = bestField
      snippetTerm = term
    }
  }
  if (strong || !snippetField) return { score, snippet: null }
  return { score, snippet: windowAround(snippetField.raw ?? snippetField.text, snippetTerm) }
}

/** 取 term 前后一段。找不到时给开头一段。 */
export function windowAround(text: string, term: string, radius = 42): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return ''
  const lower = flat.normalize('NFC').toLowerCase()
  const at = lower.indexOf(norm(term))
  // 大小写转换改变了长度时对不上位置，只给开头。
  if (at < 0 || lower.length !== flat.length) return flat.length > radius * 2 ? `${flat.slice(0, radius * 2)}…` : flat
  const start = Math.max(0, at - radius)
  const end = Math.min(flat.length, at + term.length + radius)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

/**
 * 在一堆记录里搜。每个词都要对上；按得分排，同分按记录自己的先后（rank）。
 * 名字和整个输入一模一样的排最前。limit 是最多留几条；total 是没截断以前一共多少条。
 */
export function searchDocs(
  docs: ReadonlyArray<FaSearchDoc>,
  terms: ReadonlyArray<string>,
  limit: number,
  query = '',
): { hits: FaSearchHit[]; total: number } {
  if (terms.length === 0) return { hits: [], total: 0 }
  const exact = norm(query)
  const matched: FaSearchHit[] = []
  for (const doc of docs) {
    const found = matchFields(doc.fields, terms, doc.hay)
    if (!found) continue
    matched.push({ doc, score: exact && norm(doc.title) === exact ? found.score * EXACT_TITLE : found.score, snippet: found.snippet })
  }
  matched.sort((a, b) => b.score - a.score || a.doc.rank - b.doc.rank)
  return { hits: matched.slice(0, limit), total: matched.length }
}

/** 把一条记录当成命中：全文检索的结果、最近打开、即将开始这些不是匹配出来的。 */
export function hitOf(doc: FaSearchDoc, score: number, snippet: string | null = null): FaSearchHit {
  return { doc, score, snippet }
}
