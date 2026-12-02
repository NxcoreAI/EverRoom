/**
 * 搜索的检索层：匹配怎么打分、索引里有哪些记录、一次查询怎么分组、全文检索的结果怎么并进来、最近打开和定位请求。
 * 数据用验证页的假数据（原型 demo 的十三个虚构项目）。文字取自 faWorkbench.json 和 search.json（中文），断言里写中文。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FaInboxItemView } from '../src/shared/fa-workbench'
import type { FaLibraryRows } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { optionsOf } from '../src/renderer/src/fa-workbench/content/FaLibrary'
import { listProjects } from '../src/renderer/src/fa-workbench/content/FaProjectList'
import { eventsOf } from '../src/renderer/src/fa-workbench/content/general/calendarModel'
import { itemState } from '../src/renderer/src/fa-workbench/content/model'
import { translate, type Translate } from '../src/renderer/src/i18n/LocaleContext'
import { FA_GENERAL_CHAT_PAGE_LABEL } from '../src/renderer/src/fa-workbench/chat/useFaGeneralChat'
import type { SearchHitDto } from '../src/shared/search'
import { at } from '../src/renderer/src/mock-fa-data'
import { mockFaData } from '../src/renderer/src/mock-fa-data'
import '../src/renderer/src/components/search/search-i18n'
import { contentGroups, contentTypesFor } from '../src/renderer/src/fa-workbench/search/content'
import { buildFaSearchIndex, type FaSearchIndex } from '../src/renderer/src/fa-workbench/search/index'
import { FA_SEARCH_WEIGHT as W, hasSearchableChar, searchDocs, termsOf, windowAround } from '../src/renderer/src/fa-workbench/search/match'
import { queryFa, mergeHits, recentDocs } from '../src/renderer/src/fa-workbench/search/query'
import { faRecents, touchFaRecent } from '../src/renderer/src/fa-workbench/search/recent'
import { onFaReveal, requestFaReveal, resetFaReveal } from '../src/renderer/src/fa-workbench/search/reveal'
import { docKey, type FaSearchDoc, type FaSearchHit } from '../src/renderer/src/fa-workbench/search/types'

const RESOURCES = [
  'deals', 'deal_progress', 'deal_tracklog', 'deal_call_reports', 'deal_closings', 'deal_todos', 'calendar_events',
  'deal_documents', 'watermark_logs', 'deal_roadshow_summaries', 'investment_firms', 'investor_contacts', 'investment_events',
  'investment_event_rounds', 'custom_options', 'track_categories', 'profiles', 'deal_state_changes', 'activity_log',
] as const

const t: Translate = (message, values) => translate('zh-CN', message, values)
/** 今天早上八点：十点那场会还没开。 */
const NOW = new Date(at(0, 8)).getTime()

async function loadRows(): Promise<FaLibraryRows> {
  const api = mockFaData()
  const entries = await Promise.all(RESOURCES.map(async (resource) => [resource, (await api.list(resource)).items] as const))
  return Object.fromEntries(entries) as FaLibraryRows
}

function build(rows: FaLibraryRows, inbox: FaInboxItemView[] = [], now: number = NOW): FaSearchIndex {
  return buildFaSearchIndex({ rows, projects: listProjects(rows, optionsOf(rows), new Map(), t), inbox, t, locale: 'zh-CN', now })
}
const keysOfDocs = (docs: ReadonlyArray<FaSearchDoc>): string[] => docs.map((doc) => doc.key)

const keysOf = (hits: ReadonlyArray<FaSearchHit>): string[] => hits.map((hit) => hit.doc.key)
const inboxItem = (values: Partial<FaInboxItemView> & Pick<FaInboxItemView, 'id' | 'title' | 'projectRoomId' | 'occurredAt'>): FaInboxItemView => ({
  kind: 'feedback', tier: 'single', status: 'pending', meta: null, projectTitle: '星析科技', institutionRoomId: null, institutionTitle: null,
  personRoomId: null, personName: null, feedback: null, signal: null,
  proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null, resolvedAt: null, ...values,
})

afterEach(() => {
  resetFaReveal()
  vi.unstubAllGlobals()
})

describe('匹配', () => {
  const doc = (title: string, fields: FaSearchDoc['fields'], extra: Partial<FaSearchDoc> = {}): FaSearchDoc => ({
    key: `deal:${title}`, kind: 'deal', category: 'project', id: title, title, sub: '', note: '', alert: false, avatar: { type: 'general' },
    target: { kind: 'project', roomId: title }, rank: 0, at: null, fields, hay: fields.map((item) => item.text).join('\n'), ...extra,
  })
  const f = (w: number, text: string, extra: Partial<FaSearchDoc['fields'][number]> = {}) => ({ w, text: text.toLowerCase(), ...extra })

  it('输入按空白拆成词，转成小写；只有标点或空白时没有能搜的字', () => {
    expect(termsOf('  澜峰 Capital ')).toEqual(['澜峰', 'capital'])
    expect(termsOf('   ')).toEqual([])
    expect(hasSearchableChar('澜峰')).toBe(true)
    expect(hasSearchableChar('A1')).toBe(true)
    expect(hasSearchableChar(' … ')).toBe(false)
    expect(hasSearchableChar('')).toBe(false)
  })

  it('每个词都要对上才命中', () => {
    const a = doc('星析科技', [f(W.name, '星析科技')])
    const b = doc('星析对接', [f(W.name, '星析科技 · 澜峰资本')])
    const found = searchDocs([a, b], termsOf('星析 澜峰'), 10, '星析 澜峰')
    expect(keysOf(found.hits)).toEqual([b.key])
    expect(found.total).toBe(1)
  })

  it('名字里对上的排在相关实体的名字、名目、长文字前面；名字和整个输入一模一样的最前', () => {
    const inName = doc('澜峰资本', [f(W.name, '澜峰资本')])
    const inAlt = doc('甲', [f(W.name, '甲'), f(W.alt, '澜峰资本')])
    const inRelated = doc('乙', [f(W.name, '乙'), f(W.related, '澜峰资本')])
    const inLabel = doc('丙', [f(W.name, '丙'), f(W.label, '澜峰资本')])
    const inText = doc('丁', [f(W.name, '丁'), f(W.text, '上次和澜峰资本聊过', { snippet: true })])
    const found = searchDocs([inText, inLabel, inRelated, inAlt, inName], termsOf('澜峰资本'), 10, '澜峰资本')
    expect(keysOf(found.hits)).toEqual([inName.key, inAlt.key, inRelated.key, inLabel.key, inText.key])
    // 同一个字段里，字段开头对上的比在中间对上的分高。
    const inside = doc('戊', [f(W.name, '一家澜峰资本的公司')])
    expect(keysOf(searchDocs([inside, inName], termsOf('澜峰'), 10).hits)[0]).toBe(inName.key)
  })

  it('同分按记录自己的先后', () => {
    const first = doc('甲', [f(W.name, '甲公司')], { rank: 3 })
    const second = doc('乙', [f(W.name, '乙公司')], { rank: 1 })
    expect(keysOf(searchDocs([first, second], termsOf('公司'), 10).hits)).toEqual([second.key, first.key])
  })

  it('只在长文字里对上时给那一段前后；别的字段也对上了就不给', () => {
    const onlyText = doc('某项目', [f(W.name, '某项目'), f(W.text, '创始人做过八年产线自动化，老股东青楝资本愿意跟投。', { snippet: true })])
    const [hit] = searchDocs([onlyText], termsOf('跟投'), 10).hits
    expect(hit?.snippet).toContain('老股东青楝资本愿意跟投')
    const alsoName = doc('跟投基金', [f(W.name, '跟投基金'), f(W.text, '老股东愿意跟投', { snippet: true })])
    expect(searchDocs([alsoName], termsOf('跟投'), 10).hits[0]?.snippet).toBeNull()
  })

  it('联系方式搜得到，但不拿来当摘要', () => {
    const person = doc('王珉', [f(W.name, '王珉'), f(W.hidden, '13800001234', { hidden: true }), f(W.text, '看过项目', { snippet: true })], { kind: 'person', category: 'investor' })
    const [hit] = searchDocs([person], termsOf('1380000'), 10).hits
    expect(hit?.doc.key).toBe(person.key)
    expect(hit?.snippet).toBeNull()
    expect(hit?.doc.sub).toBe('')
  })

  it('摘要取对上的那个字前后，太长的两头加省略号', () => {
    const long = `甲${'乙'.repeat(80)}澜峰资本${'丙'.repeat(80)}`
    const window = windowAround(long, '澜峰资本')
    expect(window.startsWith('…')).toBe(true)
    expect(window.endsWith('…')).toBe(true)
    expect(window).toContain('澜峰资本')
    expect(windowAround('一'.repeat(30), '跟投', 5)).toBe(`${'一'.repeat(10)}…`)
  })
})

describe('索引', () => {
  it('工作台里展示的每一种数据都有一条记录', async () => {
    const rows = await loadRows()
    const inbox = [inboxItem({ id: 's1', title: '屹峰投资 · 电话反馈', projectRoomId: 'proj-xingxi', occurredAt: at(1, 16) })]
    const index = build(rows, inbox)
    const count = (kind: string): number => [...index.byKey.values()].filter((doc) => doc.kind === kind).length
    expect(count('deal')).toBe(rows.deals.length)
    // 工作项只收动过的：没动过的那一行不收；项目不在名单里的也不收。
    const projects = listProjects(rows, optionsOf(rows), new Map(), t)
    const touched = rows.deal_progress.filter((row) => itemState(row) !== 'todo' && projects.some((project) => project.dealId === row.deal_id))
    expect(touched.length).toBeLessThan(rows.deal_progress.length)
    expect(count('progress')).toBe(touched.length)
    expect(count('report')).toBe(rows.deal_call_reports.length)
    expect(count('closing')).toBe(rows.deal_closings.length)
    expect(count('summary')).toBe(rows.deal_roadshow_summaries.length)
    expect(count('inbox')).toBe(1)
    expect(count('firm')).toBe(rows.investment_firms.length)
    expect(count('person')).toBe(rows.investor_contacts.length)
    expect(count('tracklog')).toBe(rows.deal_tracklog.length)
    // 同一家公司录过两条的合成一行；融资记录一条一条都在。
    expect(count('company')).toBe(new Set(rows.investment_events.map((row) => row.short_name.trim())).size)
    expect(count('round')).toBe(rows.investment_event_rounds.length)
    // 日程全收；日历页列出来的那几场点了去日历，别的去项目页的投资人那一块。
    expect(count('meeting')).toBe(rows.calendar_events.length)
    expect(index.docs.schedule.filter((doc) => doc.target.kind === 'general')).toHaveLength(eventsOf(rows).length)
    expect(count('todo')).toBe(rows.deal_todos.length)
    expect(count('deal-doc')).toBe(rows.deal_documents.length)
    expect(count('watermark')).toBe(rows.watermark_logs.length)
    expect(count('profile')).toBe(rows.profiles.filter((row) => row.in_directory !== false).length)
  })

  it('每条记录的编号唯一，类目对得上，点了有去处', async () => {
    const index = build(await loadRows())
    expect(index.byKey.size).toBe(Object.values(index.docs).reduce((sum, list) => sum + list.length, 0))
    for (const doc of index.byKey.values()) {
      expect(doc.key, doc.key).toBe(docKey(doc.kind, doc.id))
      expect(doc.hay.length, doc.key).toBeGreaterThan(0)
      expect(doc.title, doc.key).not.toBe('')
      expect(doc.target.kind, doc.key).toBeTruthy()
    }
  })

  it('按名字搜得到每一种：项目、机构、投资人、公司、日程、待办、项目文件、同事', async () => {
    const index = build(await loadRows())
    const find = (query: string, category: string): string[] => {
      const result = queryFa({ index, text: query, tab: category, recents: [] })
      return result.groups.flatMap((group) => group.hits.map((hit) => hit.doc.key))
    }
    expect(find('星析科技', 'project')).toContain('deal:deal-xingxi')
    expect(find('程叙', 'project')).toContain('deal:deal-xingxi')
    expect(find('FA-2026-101', 'project')).toContain('deal:deal-xingxi')
    expect(find('星析智能科技', 'project')).toContain('deal:deal-xingxi')
    expect(find('产业 AI', 'project')).toContain('deal:deal-xingxi')
    expect(find('给工厂做视觉质检', 'project')).toContain('deal:deal-xingxi')
    expect(find('澜峰资本', 'investor')).toContain('firm:firm-lanfeng')
    expect(find('王珉', 'investor')).toContain('person:contacts-wang')
    expect(find('合伙人', 'investor')).toContain('person:contacts-wang')
    expect(find('待路演', 'investor').some((key) => key.startsWith('tracklog:'))).toBe(true)
    expect(find('砚山数据', 'event')).toContain('company:ie-yanshan')
    expect(find('Pre-A', 'event').filter((key) => key.startsWith('round:')).length).toBeGreaterThan(1)
    expect(find('路演小结', 'project').some((key) => key.startsWith('summary:'))).toBe(true)
    expect(find('立项评估', 'project').some((key) => key.startsWith('report:'))).toBe(true)
    expect(find('交割', 'project').some((key) => key.startsWith('closing:'))).toBe(true)
    expect(find('续约材料', 'schedule')).toContain('meeting:event-meet1')
    expect(find('本机构约见投资人', 'schedule')).toContain('meeting:event-meet1')
    expect(find('线上', 'schedule')).toContain('meeting:event-meet1')
    expect(find('尽调问题清单', 'todo')).toContain('todo:todo-t6')
    expect(find('匿名概要', 'material')).toContain('deal-doc:doc-teaser')
    expect(find('分发', 'material').some((key) => key.startsWith('watermark:'))).toBe(true)
    expect(find('王珉', 'material')).toContain('watermark:wm-1')
    expect(find('周岚', 'team')).toContain('profile:p-zhoul')
    expect(find('分析师', 'team')).toContain('profile:p-wuk')
  })

  it('一个词同时是项目和机构的名字时，两个词一起输就只剩对接记录和相关的会', async () => {
    const index = build(await loadRows())
    const result = queryFa({ index, text: '见山 青楝', tab: 'all', recents: [] })
    const kinds = new Set(result.groups.flatMap((group) => group.hits.map((hit) => hit.doc.kind)))
    expect(kinds.has('tracklog')).toBe(true)
    expect(result.groups.every((group) => group.hits.every((hit) => hit.doc.fields.some((item) => item.text.includes('见山'))))).toBe(true)
  })

  it('项目文件的记录记着文件库里的编号；项目记着房间编号', async () => {
    const index = build(await loadRows())
    expect(index.byFile.get('file-teaser')?.key).toBe('deal-doc:doc-teaser')
    expect(index.byRoom.get('proj-xingxi')?.key).toBe('deal:deal-xingxi')
    // 假数据里的机构都没有房间。
    expect(index.byInstitutionRoom.size).toBe(0)
  })

  it('机构的房间编号能查到那一家（从机构页回来时记“最近打开”用）', async () => {
    const rows = await loadRows()
    rows.investment_firms[0]!.room_id = 'inst-lanfeng'
    const index = build(rows)
    expect(index.byInstitutionRoom.get('inst-lanfeng')?.key).toBe('firm:firm-lanfeng')
  })

  it('没有输入时的建议：没开完的日程从近到远，快到期的待办超期的在前、做完的不列', async () => {
    const rows = await loadRows()
    const index = build(rows)
    const meetings = eventsOf(rows).filter((event) => event.endMs >= NOW).sort((a, b) => a.startMs - b.startMs)
    // 日历页列出来的都在；按开始时间从近到远。
    expect(keysOfDocs(index.upcoming)).toEqual(expect.arrayContaining(meetings.map((event) => `meeting:${event.id}`)))
    expect(keysOfDocs(index.upcoming)).toEqual([...keysOfDocs(index.upcoming)].sort((a, b) => {
      const at = (key: string): number => index.byKey.get(key)?.at ?? 0
      return at(a) - at(b)
    }))
    expect(keysOfDocs(index.upcoming)).toHaveLength(meetings.length)
    // 过了十点四十五分：早上那场开完了，不再算即将开始。
    const later = build(rows, [], new Date(at(0, 11)).getTime())
    expect(keysOfDocs(later.upcoming)).not.toContain('meeting:event-meet1')
    expect(keysOfDocs(later.upcoming)[0]).toBe('meeting:event-meet4')
    const due = rows.deal_todos
      .filter((row) => !row.completed && Date.parse(row.deadline) < NOW + 3 * 86_400_000)
      .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline))
    expect(due.length).toBeGreaterThan(1)
    expect(keysOfDocs(index.due)).toEqual(due.map((row) => `todo:${row.id}`))
    expect(keysOfDocs(index.due)).not.toContain('todo:todo-t1')
  })

  it('联系方式是隐藏字段：搜得到人，下一行里没有它', async () => {
    const rows = await loadRows()
    rows.investor_contacts[0]!.phone = '13900008888'
    rows.investor_contacts[0]!.email = 'wangmin@example.com'
    const index = build(rows)
    const byPhone = queryFa({ index, text: '13900008888', tab: 'investor', recents: [] })
    expect(keysOf(byPhone.groups[0]?.hits ?? [])).toEqual(['person:contacts-wang'])
    const byMail = queryFa({ index, text: 'wangmin', tab: 'investor', recents: [] })
    expect(keysOf(byMail.groups[0]?.hits ?? [])).toEqual(['person:contacts-wang'])
    for (const hit of [...(byPhone.groups[0]?.hits ?? []), ...(byMail.groups[0]?.hits ?? [])]) {
      expect(hit.doc.sub).not.toMatch(/13900008888|example\.com/)
      expect(hit.snippet).toBeNull()
      expect(hit.doc.fields.find((item) => item.hidden)?.raw).toBeUndefined()
    }
  })
})

describe('一次查询', () => {
  it('选“全部”：按类的先后分组，每类最多四条，每类记着一共多少条', async () => {
    const index = build(await loadRows())
    const result = queryFa({ index, text: '星析', tab: 'all', recents: [] })
    expect(result.suggested).toBe(false)
    expect(result.groups.map((group) => group.category)).toEqual([...new Set(result.groups.map((group) => group.category))])
    for (const group of result.groups) {
      expect(group.hits.length).toBeLessThanOrEqual(4)
      expect(group.total).toBeGreaterThanOrEqual(group.hits.length)
    }
    expect(result.groups[0]?.category).toBe('project')
    expect(result.groups[0]?.hits[0]?.doc.key).toBe('deal:deal-xingxi')
    // 每类的命中数：有的类没有命中也是 0，标签页好变淡。
    expect(Object.keys(result.counts)).toHaveLength(8)
    expect(result.counts.investor).toBe(result.groups.find((group) => group.category === 'investor')?.total ?? 0)
    expect(result.elsewhere).toBe(0)
  })

  it('选了某一类：只列那一类，数出别的类里有多少条', async () => {
    const index = build(await loadRows())
    const result = queryFa({ index, text: '星析', tab: 'schedule', recents: [] })
    expect(result.groups.map((group) => group.category)).toEqual(['schedule'])
    expect(result.elsewhere).toBe(result.counts.project + result.counts.investor + result.counts.todo + result.counts.material)
    const nothing = queryFa({ index, text: '周岚', tab: 'material', recents: [] })
    expect(nothing.groups).toEqual([])
    expect(nothing.elsewhere).toBe(Object.values(nothing.counts).reduce((sum, value) => sum + value, 0))
    expect(nothing.elsewhere).toBeGreaterThan(0)
  })

  it('没有输入时列建议：最近打开、即将开始、待办；选了某一类只列那一类的', async () => {
    const index = build(await loadRows())
    const all = queryFa({ index, text: '  ', tab: 'all', recents: ['doc:firm:firm-lanfeng', 'project:proj-xingxi', 'doc:person:contacts-wang'] })
    expect(all.suggested).toBe(true)
    expect(all.groups.map((group) => group.suggest ?? group.category)).toEqual(['recent', 'upcoming', 'todo'])
    expect(keysOf(all.groups[0]!.hits)).toEqual(['firm:firm-lanfeng', 'deal:deal-xingxi', 'person:contacts-wang'])
    const one = queryFa({ index, text: '', tab: 'investor', recents: ['doc:firm:firm-lanfeng', 'project:proj-xingxi'] })
    expect(keysOf(one.groups[0]?.hits ?? [])).toEqual(['firm:firm-lanfeng'])
    const schedule = queryFa({ index, text: '', tab: 'schedule', recents: [] })
    expect(keysOf(schedule.groups[0]?.hits ?? [])).toEqual(index.upcoming.map((doc) => doc.key))
  })

  it('最近打开里已经不在库里的不列', async () => {
    const index = build(await loadRows())
    expect(keysOf(recentDocs(index, ['doc:firm:gone', 'project:gone', 'nonsense', 'doc:firm:firm-lanfeng', 'doc:firm:firm-lanfeng']))).toEqual(['firm:firm-lanfeng'])
  })

  it('两批命中并在一起：同一条留分高的，摘要带过去', () => {
    const doc: FaSearchDoc = {
      key: 'deal-doc:doc-bp', kind: 'deal-doc', category: 'material', id: 'doc-bp', title: 'BP', sub: '', note: '', alert: false,
      avatar: { type: 'general' }, target: { kind: 'project', roomId: 'r' }, rank: 0, at: null, fields: [], hay: '',
    }
    const merged = mergeHits(
      [{ doc, score: 120, snippet: null }, { doc: { ...doc, key: 'file:x', id: 'x' }, score: 5, snippet: null }],
      [{ doc, score: 12, snippet: '第 8 页写了毛利率' }],
    )
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({ score: 120, snippet: '第 8 页写了毛利率' })
    const kept = mergeHits([{ doc, score: 8, snippet: null }], [{ doc, score: 40, snippet: '一段' }])
    expect(kept[0]).toMatchObject({ score: 40, snippet: '一段' })
  })

  it('全文检索的结果并进“资料”“对话”两类，和结构化的结果一起排', async () => {
    const index = build(await loadRows())
    const file: FaSearchHit = {
      doc: { ...index.byFile.get('file-audit')!, key: 'file:other', id: 'other', title: '审计底稿.xlsx' }, score: 90, snippet: null,
    }
    const chat: FaSearchHit = {
      doc: { ...index.byRoom.get('proj-xingxi')!, key: 'message:m1', id: 'm1', kind: 'message', category: 'chat' }, score: 12, snippet: null,
    }
    const result = queryFa({ index, text: '审计', tab: 'all', recents: [], content: { material: [file], chat: [chat] } })
    // 结构化那批搜到“审计报告”那一份，全文那批带来另一份：一共两份。
    expect(result.counts.material).toBe(2)
    expect(result.counts.chat).toBe(1)
    // 名字里对上的那份项目文件排在只在全文结果里的前面。
    expect(result.groups.find((group) => group.category === 'material')?.hits.map((hit) => hit.doc.key)).toEqual(['deal-doc:doc-audit', 'file:other'])
    expect(result.groups.find((group) => group.category === 'chat')?.hits[0]?.doc.key).toBe('message:m1')
  })
})

describe('全文检索的结果转成记录', () => {
  const hit = (values: Partial<SearchHitDto> & Pick<SearchHitDto, 'id' | 'itemType' | 'refId' | 'title'>): SearchHitDto => ({
    snippet: '', sourceKind: null, roomIds: [], occurredAt: null, ingestedAt: at(1), timeBasis: 'ingested', versionLabel: null,
    fileVersionId: null, status: 'indexed', sessionId: null, pageId: null, ...values,
  })

  it('哪些标签页要问全文检索', () => {
    expect(contentTypesFor('all')).toEqual(['file', 'document', 'message'])
    expect(contentTypesFor('material')).toEqual(['file', 'document'])
    expect(contentTypesFor('chat')).toEqual(['message'])
    expect(contentTypesFor('project')).toBeNull()
  })

  it('项目里的文件点了进项目的资料里预览；网页剪藏只回到清单里的那一行；不归项目的文件去文件页', async () => {
    const index = build(await loadRows())
    const groups = contentGroups([
      hit({ id: 'f1', itemType: 'file', refId: 'file-notes', title: '会议纪要.docx', roomIds: ['proj-xingxi'], snippet: '下次再聊估值' }),
      hit({ id: 'f2', itemType: 'file', refId: 'clip-1', title: '行业报告', roomIds: ['proj-xingxi'], sourceKind: 'web-clipper' }),
      hit({ id: 'f3', itemType: 'file', refId: 'loose', title: '散装的表.xlsx', roomIds: [] }),
    ], index, '纪要', { t, now: NOW })
    const [inProject, clip, loose] = groups.material
    expect(inProject?.doc.target).toMatchObject({ kind: 'project', roomId: 'proj-xingxi', block: 'resources', preview: { fileId: 'file-notes', name: '会议纪要.docx' } })
    expect(inProject?.doc.sub).toContain('星析科技')
    expect(inProject?.snippet).toBeNull()
    expect(clip?.doc.target).toMatchObject({ kind: 'project', anchor: '[data-fa-material="clip-1"]' })
    expect(clip?.doc.note).toBe('网页')
    expect(loose?.doc.target).toEqual({ kind: 'libraryFile', fileId: 'loose', name: '散装的表.xlsx' })
  })

  it('只在内容里对上时，下一行换成搜到的那一段', async () => {
    const index = build(await loadRows())
    const [onlyContent] = contentGroups([hit({ id: 'f1', itemType: 'file', refId: 'file-notes', title: '会议纪要.docx', roomIds: ['proj-xingxi'], snippet: '老股东青楝资本愿意跟投，下一轮再谈。' })], index, '跟投', { t, now: NOW }).material
    expect(onlyContent?.snippet).toContain('青楝资本愿意跟投')
    expect(onlyContent?.score).toBeLessThan(60)
  })

  it('项目文件的内容里搜到了：并到那一条项目文件上', async () => {
    const index = build(await loadRows())
    const groups = contentGroups([hit({ id: 'f1', itemType: 'file', refId: 'file-teaser', title: '星析科技-匿名概要.pdf', roomIds: ['proj-xingxi'], snippet: '本轮融资 2 亿，投前 16 亿。' })], index, '投前', { t, now: NOW })
    expect(groups.material).toHaveLength(1)
    expect(groups.material[0]?.doc.key).toBe('deal-doc:doc-teaser')
    expect(groups.material[0]?.snippet).toContain('投前 16 亿')
    // 名字里就对上了的不重复加：结构化那一遍会搜到它。
    expect(contentGroups([hit({ id: 'f1', itemType: 'file', refId: 'file-teaser', title: '星析科技-匿名概要.pdf', roomIds: ['proj-xingxi'] })], index, '匿名概要', { t, now: NOW }).material).toHaveLength(0)
  })

  it('文档要带着房间才打得开，没有房间的不列；带房间的点了进阅读页', async () => {
    const index = build(await loadRows())
    const groups = contentGroups([
      hit({ id: 'd1', itemType: 'document', refId: 'doc-1', title: '项目计划', roomIds: ['proj-xingxi'], versionLabel: 'v2' }),
      hit({ id: 'd2', itemType: 'document', refId: 'doc-2', title: '散装的文档', roomIds: [] }),
    ], index, '计划', { t, now: NOW })
    expect(groups.material).toHaveLength(1)
    expect(groups.material[0]?.doc.target).toEqual({ kind: 'document', roomId: 'proj-xingxi', documentId: 'doc-1' })
  })

  it('对话：项目的对话标题写项目名，点了去那个项目的对话区；首页的去首页；别的会话照原来的办法打开', async () => {
    const index = build(await loadRows())
    const groups = contentGroups([
      hit({ id: 'm1', itemType: 'message', refId: 'msg-1', title: 'FA 项目', roomIds: ['proj-xingxi'], snippet: '数据室清单周三前给。' }),
      hit({ id: 'm2', itemType: 'message', refId: 'msg-2', title: '首页的会话', pageId: FA_GENERAL_CHAT_PAGE_LABEL, snippet: '今天有两场会。' }),
      hit({ id: 'm3', itemType: 'message', refId: 'msg-3', title: '产品调研', pageId: 'home', sessionId: 'session-1', snippet: '定价要改。' }),
    ], index, '清单', { t, now: NOW })
    const [project, general, legacy] = groups.chat
    expect(project?.doc.title).toBe('星析科技')
    expect(project?.doc.target).toEqual({ kind: 'message', roomId: 'proj-xingxi', messageId: 'msg-1' })
    expect(project?.doc.sub).toBe('数据室清单周三前给。')
    expect(general?.doc.title).toBe('首页')
    expect(general?.doc.target).toEqual({ kind: 'message', roomId: null, messageId: 'msg-2' })
    expect(legacy?.doc.target).toMatchObject({ kind: 'message', legacy: { sessionId: 'session-1' } })
  })
})

describe('最近打开', () => {
  function storage(): void {
    const data = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => { data.set(key, value) },
      },
    })
  }

  it('新的在前，同一条不重复，最多记三十条', () => {
    storage()
    expect(faRecents()).toEqual([])
    touchFaRecent('project:proj-a')
    touchFaRecent('doc:firm:1')
    touchFaRecent('project:proj-a')
    expect(faRecents()).toEqual(['project:proj-a', 'doc:firm:1'])
    for (let n = 0; n < 40; n += 1) touchFaRecent(`doc:x:${String(n)}`)
    expect(faRecents()).toHaveLength(30)
    expect(faRecents()[0]).toBe('doc:x:39')
    expect(faRecents()[29]).toBe('doc:x:10')
  })

  it('本机存储读不了、写不了，都不报错', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('no') }, setItem: () => { throw new Error('no') } } })
    expect(faRecents()).toEqual([])
    expect(() => { touchFaRecent('project:proj-a') }).not.toThrow()
  })
})

describe('定位请求', () => {
  it('那一处登记了就马上交；还没登记就等着，它一登记就交，同一处只留最新的一条', () => {
    const got: string[] = []
    requestFaReveal({ kind: 'investor', id: 'f:1' })
    requestFaReveal({ kind: 'investor', id: 'f:2' })
    const off = onFaReveal('investor', (request) => { got.push(request.id) })
    expect(got).toEqual(['f:2'])
    requestFaReveal({ kind: 'investor', id: 'f:3' })
    expect(got).toEqual(['f:2', 'f:3'])
    off()
    requestFaReveal({ kind: 'investor', id: 'f:4' })
    expect(got).toEqual(['f:2', 'f:3'])
  })
})
