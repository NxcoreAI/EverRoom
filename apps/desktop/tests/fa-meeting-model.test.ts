/**
 * 会议界面上的纯计算：这场会的整理到了哪一步、怎么标；来源标记上的字；确认时的取舍；对接记录改了哪几项；
 * 对不上项目的录制先替人挑哪一场；导入以后怎么跟人说；日期和时段的说法。
 */
import { describe, expect, it } from 'vitest'
import type { FaMeetingProjectEntry, FaMeetingSource } from '../src/shared/fa-meeting'
import {
  FA_MEETING_MARK_LABEL,
  citeOf,
  citedLinesOf,
  entryOpensDocument,
  faDayLabel,
  faMeetingStamp,
  faPeriod,
  importNoticeOf,
  linkDealOf,
  linkPickOf,
  meetingMarkOf,
  pointSectionsOf,
  recordMarkOf,
  selectionOf,
  tracklogChangesOf,
} from '../src/renderer/src/fa-workbench/meeting/model'

const t = (key: string): string => key.replace('faWorkbench:mtg.', '')
const cited = [
  { i: 1, at: 0, speaker: '周律', text: '一' },
  { i: 2, at: 65, speaker: '王珉', text: '二' },
  { i: 3, at: 130, speaker: '王珉', text: '三' },
  { i: 4, at: 3_725, speaker: '李展萍', text: '四' },
]
const sources: FaMeetingSource[] = [{ i: 3, quote: '三' }, { i: 2, quote: '二' }]

describe('这场会的整理到了哪一步', () => {
  it('记录的每一种进度对应一种标法；没有记录、不认识的进度是空的', () => {
    expect(meetingMarkOf({ record: null })).toBeNull()
    expect(meetingMarkOf({ record: { id: 'r', state: 'drafted', documentId: null, error: null } })).toBe('draftPending')
    expect(Object.fromEntries(['ready', 'drafting', 'drafted', 'confirmed', 'rejected', 'failed', 'no_transcript'].map((state) => [state, recordMarkOf(state)]))).toEqual({
      ready: 'working', drafting: 'working', drafted: 'draftPending', confirmed: 'confirmed', rejected: 'rejected', failed: 'failed', no_transcript: 'noTranscript',
    })
    expect(recordMarkOf('unmatched')).toBeNull()
    expect(recordMarkOf('ignored')).toBeNull()
    expect(recordMarkOf('以后才有的进度')).toBeNull()
    // 每一种标法都有说法。
    expect(Object.keys(FA_MEETING_MARK_LABEL).sort()).toEqual(['confirmed', 'draftPending', 'failed', 'noTranscript', 'rejected', 'working'])
  })

  it('转写里的秒数写成 01:05；过一个小时带小时；负数和小数不乱写', () => {
    expect(faMeetingStamp(0)).toBe('00:00')
    expect(faMeetingStamp(65)).toBe('01:05')
    expect(faMeetingStamp(3_725)).toBe('1:02:05')
    expect(faMeetingStamp(86_399)).toBe('23:59:59')
    expect(faMeetingStamp(-5)).toBe('00:00')
    expect(faMeetingStamp(65.9)).toBe('01:05')
  })
})

describe('来源标记', () => {
  it('引到的原话按段号排，去重；标记上写几处和第一处的秒数', () => {
    expect(citedLinesOf(sources, cited).map((line) => line.i)).toEqual([2, 3])
    expect(citedLinesOf([{ i: 2, quote: 'x' }, { i: 2, quote: 'y' }], cited).map((line) => line.i)).toEqual([2])
    // 引到的段不在转写里：标记是空的，界面上不画。
    expect(citedLinesOf([{ i: 9, quote: 'x' }], cited)).toEqual([])
    expect(citeOf([{ i: 9, quote: 'x' }], cited)).toBeNull()
    expect(citeOf([], cited)).toBeNull()
    expect(citeOf(sources, cited)).toEqual({ n: 2, at: 65 })
    expect(citeOf([{ i: 4, quote: '四' }], cited)).toEqual({ n: 1, at: 3_725 })
  })
})

describe('确认时的取舍', () => {
  it('只写不要的和改过的；全都要时什么都不带', () => {
    expect(selectionOf({ keepTodos: new Set([0, 1]), keepSchedule: true, keepFollowStatus: true, disposition: null }, 2)).toEqual({})
    expect(selectionOf({ keepTodos: new Set([1]), keepSchedule: false, keepFollowStatus: false, disposition: 'watch' }, 3)).toEqual({
      skipTodos: [0, 2], skipSchedule: true, skipFollowStatus: true, disposition: 'watch',
    })
    // 一条待办都没留：全部不要。
    expect(selectionOf({ keepTodos: new Set(), keepSchedule: true, keepFollowStatus: true, disposition: null }, 2)).toEqual({ skipTodos: [0, 1] })
  })
})

describe('对接记录改了哪几项', () => {
  const change = {
    exists: true,
    before: { followStatus: '已路演', disposition: null, nextAction: '补一页续约口径说明', nextDueAt: '2026-12-01', owed: '续约口径说明', ticks: [{ label: '匿名概要', date: '2026-11-10' }] },
    after: { followStatus: '持续跟进中', disposition: '有兴趣', nextAction: '我方发送数据包', nextDueAt: '2026-12-04', owed: '续约口径说明', ticks: [{ label: '匿名概要', date: '2026-11-10' }, { label: 'BP', date: '2026-11-27' }] },
  }
  it('只列改了的：名目、改以前、改以后；下一步带上期限，发过的材料带上日期', () => {
    expect(tracklogChangesOf(change, t)).toEqual([
      { label: 'followStatus', before: '已路演', after: '持续跟进中' },
      { label: 'disposition', before: '—', after: '有兴趣' },
      { label: 'nextAction', before: '补一页续约口径说明 · 12-01', after: '我方发送数据包 · 12-04' },
      { label: 'ticks', before: '匿名概要 11-10', after: '匿名概要 11-10、BP 11-27' },
    ])
  })
  it('还没有对接记录时每一项的“改以前”都是空的；界面上写“新建”', () => {
    const fresh = { ...change, exists: false, before: { ...change.before, followStatus: null, nextAction: null, nextDueAt: null, owed: null, ticks: [] } }
    const rows = tracklogChangesOf(fresh, t)
    expect(rows.every((row) => row.before === null)).toBe(true)
    expect(rows.map((row) => row.label)).toEqual(['followStatus', 'disposition', 'nextAction', 'owed', 'ticks'])
  })
  it('人把态度改回“看不出来”：态度那一项不列', () => {
    const rows = tracklogChangesOf({ ...change, after: { ...change.after, disposition: null } }, t)
    expect(rows.some((row) => row.label === 'disposition')).toBe(false)
  })
})

describe('对不上项目的录制：先替人挑什么', () => {
  it('只有一场候选，或者头一场分数明显高，才先挑上；分不出先后的不猜', () => {
    expect(linkPickOf([])).toBeNull()
    expect(linkPickOf([{ eventId: 'a', score: 0 }])).toBe('a')
    expect(linkPickOf([{ eventId: 'a', score: 3 }, { eventId: 'b', score: 1 }])).toBe('a')
    expect(linkPickOf([{ eventId: 'a', score: 2 }, { eventId: 'b', score: 2 }])).toBeNull()
    // 候选是按分数从高到低给的；头一场不比第二场高就不先挑。
    expect(linkPickOf([{ eventId: 'a', score: 1 }, { eventId: 'b', score: 2 }])).toBeNull()
  })
  it('候选都在同一个项目里，项目先选上；跨项目的、一场都没有的不选', () => {
    expect(linkDealOf([])).toBeNull()
    expect(linkDealOf([{ dealId: 'd1' }, { dealId: 'd1' }])).toBe('d1')
    expect(linkDealOf([{ dealId: 'd1' }, { dealId: 'd2' }])).toBeNull()
  })
})

describe('导入以后怎么跟人说、要点出自哪一段', () => {
  it('还在整理的请人去“等你确认”；别的是导入过了', () => {
    expect(importNoticeOf('ready')).toBe('faWorkbench:mtg.imported')
    expect(importNoticeOf('drafting')).toBe('faWorkbench:mtg.imported')
    for (const state of ['drafted', 'confirmed', 'rejected', 'failed', 'no_transcript', 'unmatched', 'ignored'] as const) {
      expect(importNoticeOf(state), state).toBe('faWorkbench:mtg.importedBefore')
    }
  })
  it('要点引到的记录落在哪几段，就写哪几段；引错的编号不算', () => {
    const sections = [
      { key: 'firm', lines: [{ text: 'a', source: 'firm:1' }] },
      { key: 'history', lines: [{ text: 'b' }, { text: 'c', source: 'tracklog:9' }] },
      { key: 'owed', lines: [{ text: 'd', source: 'todo:2' }] },
    ]
    expect(pointSectionsOf(['tracklog:9', 'firm:1', 'firm:1'], sections)).toEqual(['firm', 'history'])
    expect(pointSectionsOf(['nope:1'], sections)).toEqual([])
  })
})

describe('“动态”里的会议记录能不能点开', () => {
  const entry = (values: Partial<FaMeetingProjectEntry>): FaMeetingProjectEntry => ({
    kind: 'record', id: 'r', title: 't', at: null, provider: 'feishu', state: 'drafted', documentId: null, eventId: null, inboxItemId: null,
    inboxStatus: null, error: null, minutes: null, ...values,
  })
  it('简报都能点；会议记录要等原文写出来', () => {
    expect(entryOpensDocument(entry({ kind: 'brief' }))).toBe(true)
    expect(entryOpensDocument(entry({ documentId: 'doc-1' }))).toBe(true)
    expect(entryOpensDocument(entry({ documentId: null }))).toBe(false)
  })
})

describe('日期和时段的说法', () => {
  // 给一个固定的“现在”，写断言的人在哪一年跑都是同一个结果。
  const now = new Date(2026, 10, 28, 12, 0, 0)
  it('本来就是“年-月-日”的文字直接取月日，不绕时区；不是今年的带年份', () => {
    expect(faDayLabel('2026-12-04', now)).toBe('12-04')
    expect(faDayLabel('2025-12-04', now)).toBe('2025-12-04')
    // 带时刻的照常格式化。
    expect(faDayLabel('2026-12-04T10:00:00.000Z', now)).toBe('12-04')
    expect(faDayLabel('', now)).toBe('')
  })
  it('同一天只写一次日期；跨天把结束那一天写上；没有结束时间只写开始', () => {
    const start = new Date(2026, 10, 28, 16, 0).toISOString()
    const sameDay = new Date(2026, 10, 28, 16, 30).toISOString()
    const nextDay = new Date(2026, 10, 29, 9, 0).toISOString()
    expect(faPeriod(start, sameDay, 'zh-CN')).toBe('11-28 16:00–16:30')
    expect(faPeriod(start, nextDay, 'zh-CN')).toBe('11-28 16:00–11-29 09:00')
    expect(faPeriod(start, null, 'zh-CN')).toBe('11-28 16:00')
    expect(faPeriod(null, null, 'zh-CN')).toBe('')
  })
})
