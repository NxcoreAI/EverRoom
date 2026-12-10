/**
 * 内容区的纯逻辑：八种状态、工作项的几种状态、项目表按状态列哪些项、七项数字和跟进状态的先后、披露记录的勾。
 * 只测算的部分，不挂界面。
 */
import { describe, expect, it } from 'vitest'
import type { FaDealProgress, FaDealTracklog } from '../src/shared/fa-data'
import {
  FA_FOLLOW_ORDER,
  advanceFollowStatus,
  executionItems,
  faDaysBetween,
  faShortDay,
  followRank,
  ganttPlan,
  investorStatusOf,
  itemState,
  lifeKind,
  lifeOf,
  nearness,
  preSigningItems,
  shiftDay,
  tickDateOf,
  tickFields,
  tickIsOn,
  weekStart,
  workingItems,
} from '../src/renderer/src/fa-workbench/content/model'

const ITEMS = [
  '项目获取与登记', '初筛与创始人访谈', '评估与内部立项',
  '正式启动', '行业研究', '管理层访谈', 'BP和Teaser', '数据包', '财务模型', '投资人清单梳理', '路演培训',
  '投资人预沟通', '正式路演', 'TS', '三方尽调', 'SPA/SHA', '投资人打款', 'PR', '交割收款',
]

const item = (phase: string, values: Partial<FaDealProgress> = {}): FaDealProgress => ({
  id: `p-${phase}`, deal_id: 'deal', phase, started: false, started_at: null, ended: false, ended_at: null,
  not_applicable: false, created_by: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z',
  updated_by: null, planned_date: null, redo_at: null, redo_reason: null, not_applicable_reason: null, ...values,
})

describe('状态和工作项', () => {
  it('八种状态认得出是哪一种，线上没有的值不算', () => {
    expect(lifeOf('执行中')).toBe('run')
    expect(lifeOf('Lose')).toBe('lose')
    expect(lifeOf('已签约')).toBeNull()
    expect(lifeKind('won')).toBe('ended')
    expect(lifeKind('hold')).toBe('paused')
  })

  it('工作项的五种状态从三个勾和重做日算出来', () => {
    expect(itemState(null)).toBe('todo')
    expect(itemState(item('x'))).toBe('todo')
    expect(itemState(item('x', { started: true }))).toBe('doing')
    expect(itemState(item('x', { started: true, ended: true }))).toBe('done')
    expect(itemState(item('x', { not_applicable: true }))).toBe('na')
    expect(itemState(item('x', { ended: true, redo_at: '2026-10-05' }))).toBe('redo')
  })

  it('项目表按状态列项：签约前三项收不收，十六项列不列，复盘加不加', () => {
    expect(preSigningItems(ITEMS)).toHaveLength(3)
    expect(executionItems(ITEMS)).toHaveLength(16)
    expect(ganttPlan('leads', ITEMS, null)).toMatchObject({ folded: false, items: [], review: false })
    expect(ganttPlan('run', ITEMS, null)).toMatchObject({ folded: true, review: false })
    expect(ganttPlan('won', ITEMS, null)).toMatchObject({ folded: true, review: true })
    expect(ganttPlan('lose', ITEMS, 'Pitch').folded).toBe(false)
    expect(ganttPlan('lose', ITEMS, '执行中').folded).toBe(true)
  })

  it('正在做的工作：进行中和重做的都算，签约前三项收起来了也算', () => {
    const plan = ganttPlan('run', ITEMS, null)
    const progress = [item('初筛与创始人访谈', { started: true }), item('正式启动', { started: true }), item('行业研究', { started: true, ended: true })]
    expect(workingItems(plan, progress)).toEqual(['初筛与创始人访谈', '正式启动'])
  })

  it('近况：等你确认最急，其次超期，再是欠材料，最后平静', () => {
    const plan = ganttPlan('run', ITEMS, null)
    const base = { pendingInbox: 0, progress: [], todos: [], owed: 0 }
    const now = new Date('2026-11-27T10:00:00+08:00')
    expect(nearness('run', plan, { ...base, pendingInbox: 2 }, now).why).toEqual({ reason: 'need', count: 2 })
    const late = nearness('run', plan, { ...base, progress: [item('正式启动', { started: true, planned_date: '2026-11-20' })] }, now)
    expect(late.why).toEqual({ reason: 'itemLate', item: '正式启动', late: 7 })
    expect(nearness('run', plan, { ...base, owed: 1 }, now).why).toEqual({ reason: 'owed', count: 1 })
    expect(nearness('run', plan, base, now).why).toEqual({ reason: 'calm' })
    // 暂停和已结束的不打扰
    expect(nearness('hold', plan, { ...base, pendingInbox: 3 }, now).why).toEqual({ reason: 'calm' })
  })

  it('日期：隔几天、往后数、本周一', () => {
    expect(faDaysBetween('2026-11-20', '2026-11-27')).toBe(7)
    expect(shiftDay('2026-11-30', 1)).toBe('2026-12-01')
    expect(faShortDay('2026-11-27', '2026-11-27')).toBe('11-27')
    expect(faShortDay('2025-12-31', '2026-11-27')).toBe('2025-12-31')
    expect(weekStart(0, new Date('2026-11-27T12:00:00'))).toBe('2026-11-23')
  })
})

describe('投资人', () => {
  const row = (values: Partial<FaDealTracklog> = {}): FaDealTracklog => ({
    id: 't', deal_id: 'deal', firm_id: 'firm', contact_id: null, priority: null, follow_status: '待推荐', investor_feedback: null,
    feedback_updated_at: null, feedback_updated_by: null, teaser_sent: null, teaser_sent_at: null, bp_sent: null, bp_sent_at: null,
    dp_sent: null, dp_sent_at: null, fm_sent: null, fm_sent_at: null, dd_materials_sent: null, dd_materials_sent_at: null,
    ts_sent: null, ts_sent_at: null, spa_sha_sent: null, spa_sha_sent_at: null, payment_sent: null, payment_sent_at: null,
    ts_issued: null, ts_issued_at: null, ts_signed: null, ts_signed_at: null, spa_sha_issued: null, spa_sha_issued_at: null,
    spa_sha_signed: null, spa_sha_signed_at: null, nda_sent: null, nda_sent_at: null, contact_ids: [], investor_feedbacks: [],
    created_by: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z', updated_by: null,
    disposition: null, reasons: [], next_action: null, next_due_at: null, owed: null, reopen_condition: null, note: null,
    step: null, last_contact_at: null, ...values,
  })

  it('跟进状态的先后：表里有就照表，没有就用线上的那一套', () => {
    expect(followRank({}, '持续跟进中')).toBeLessThan(followRank({}, '待推荐'))
    const custom = { follow_status: ['待推荐', '已推荐', 'Pass'] }
    expect(followRank(custom, 'Pass')).toBe(2)
    expect(FA_FOLLOW_ORDER[0]).toBe('已交割')
  })

  it('打了一个文件的勾，待推荐变已推荐；别的状态和取消都不动', () => {
    expect(advanceFollowStatus('待推荐', 'teaser_sent')).toBe('已推荐')
    expect(advanceFollowStatus('待推荐', 'ts_issued')).toBe('待推荐')
    expect(advanceFollowStatus('持续跟进中', 'bp_sent')).toBe('持续跟进中')
  })

  it('勾的日期和勾本身：写两份，取消时两个都清掉', () => {
    const on = tickFields('bp_sent', '2026-11-27')
    expect(on.bp_sent).toBe(true)
    expect(String(on.bp_sent_at)).toContain('2026-11-27')
    const off = tickFields('bp_sent', null)
    expect(off).toEqual({ bp_sent: false, bp_sent_at: null })
    expect(tickIsOn(row({ bp_sent_at: '2026-11-27T04:00:00.000Z' }), 'bp_sent')).toBe(true)
    expect(tickIsOn(row({ bp_sent: false }), 'bp_sent')).toBe(false)
    expect(tickDateOf(row({ bp_sent_at: '2026-11-27T04:00:00.000Z' }), 'bp_sent')).toBe('2026-11-27T04:00:00.000Z')
  })
})

describe('投资状态', () => {
  const row = (values: Partial<FaDealTracklog> = {}): FaDealTracklog => ({
    id: 't', deal_id: 'deal', firm_id: 'firm', contact_id: null, priority: null, follow_status: '待推荐', investor_feedback: null,
    feedback_updated_at: null, feedback_updated_by: null, teaser_sent: null, teaser_sent_at: null, bp_sent: null, bp_sent_at: null,
    dp_sent: null, dp_sent_at: null, fm_sent: null, fm_sent_at: null, dd_materials_sent: null, dd_materials_sent_at: null,
    ts_sent: null, ts_sent_at: null, spa_sha_sent: null, spa_sha_sent_at: null, payment_sent: null, payment_sent_at: null,
    ts_issued: null, ts_issued_at: null, ts_signed: null, ts_signed_at: null, spa_sha_issued: null, spa_sha_issued_at: null,
    spa_sha_signed: null, spa_sha_signed_at: null, nda_sent: null, nda_sent_at: null, contact_ids: [], investor_feedbacks: [],
    created_by: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z', updated_by: null,
    disposition: null, reasons: [], next_action: null, next_due_at: null, owed: null, reopen_condition: null, note: null,
    step: null, last_contact_at: null, ...values,
  })
  const names = (firmId: string) => ({ 'f-1': '澜峰资本', 'f-2': '青楝资本', 'f-3': '峰瑞远帆' })[firmId] ?? firmId

  it('已接触 = 发出过材料，或跟进状态已经走过“待推荐”；按机构去重', () => {
    const status = investorStatusOf([
      row({ id: 'a', firm_id: 'f-1', follow_status: '待推荐', teaser_sent: false }),
      row({ id: 'b', firm_id: 'f-2', follow_status: '待推荐', teaser_sent: true }),
      row({ id: 'c', firm_id: 'f-3', follow_status: '已推荐' }),
      // 同一家多行只算一家
      row({ id: 'd', firm_id: 'f-2', follow_status: '持续跟进中' }),
    ], names)
    expect(status.contacted).toBe(2)
  })

  it('有回复：条目化的反馈和导进来的旧单段反馈都算；同一家取最近联系的那一行', () => {
    const status = investorStatusOf([
      row({ id: 'a', firm_id: 'f-1', follow_status: '持续跟进中', investor_feedbacks: [{ date: '2026-11-20', text: '有兴趣' }], last_contact_at: '2026-11-20' }),
      row({ id: 'b', firm_id: 'f-2', follow_status: '持续跟进中', investor_feedback: '251125：愿意跟投', last_contact_at: '2026-11-25' }),
      row({ id: 'c', firm_id: 'f-2', follow_status: '持续跟进中', investor_feedback: '251201：补了数据室', last_contact_at: '2026-12-01' }),
      row({ id: 'd', firm_id: 'f-3', follow_status: '已推荐', last_contact_at: '2026-12-02' }),
    ], names)
    expect(status.replied).toEqual([{ tracklogId: 'c', name: '青楝资本' }, { tracklogId: 'a', name: '澜峰资本' }])
  })

  it('下一步等谁：最到期的一家；被拒的不算；没有下一步的不算；同一家只算一家', () => {
    const status = investorStatusOf([
      row({ id: 'a', firm_id: 'f-1', follow_status: '持续跟进中', next_action: '发数据室清单', next_due_at: '2026-12-05T10:00:00' }),
      row({ id: 'b', firm_id: 'f-2', follow_status: '持续跟进中', next_action: '收跟投意向函', next_due_at: '2026-12-03T10:00:00' }),
      row({ id: 'c', firm_id: 'f-3', follow_status: 'Pass', teaser_sent: true, next_action: '明年再看' }),
      row({ id: 'd', firm_id: 'f-2', follow_status: '持续跟进中', next_action: '补材料' }),
    ], names)
    expect(status.waiting).toEqual({ tracklogId: 'b', name: '青楝资本', action: '收跟投意向函', dueAt: '2026-12-03T10:00:00' })
    expect(status.waitingCount).toBe(2)
    // 都没有时返回 null
    expect(investorStatusOf([row({ id: 'x', firm_id: 'f-1' })], names)).toMatchObject({ waiting: null, waitingCount: 0, replied: [] })
  })
})
