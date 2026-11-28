/**
 * 项目甘特图（节点 × 状态点选表）的纯逻辑：一行节点的状态、超期天数、合计。
 * 只测算的部分，不挂界面。
 */
import { describe, expect, it } from 'vitest'
import type { FaItemState } from '../src/renderer/src/fa-workbench/content/model'
import {
  PICK_ORDER,
  lateOf,
  needsPlan,
  stateOf,
  tallyOf,
} from '../src/renderer/src/fa-workbench/content/gantt-status'
import { progressOf } from '../src/renderer/src/fa-workbench/content/model'

const row = (values: Record<string, unknown> = {}) => ({
  id: 'p-1', deal_id: 'deal', phase: '正式启动', started: false, started_at: null, ended: false, ended_at: null,
  not_applicable: false, created_by: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z',
  updated_by: null, planned_date: null, redo_at: null, redo_reason: null, not_applicable_reason: null, ...values,
} as never)

describe('甘特图的节点状态', () => {
  it('复盘没确认时算进行中，确认后算完成，没有这一行就是未开始', () => {
    expect(stateOf(undefined, true)).toBe('todo')
    expect(stateOf(row({ started: true }), true)).toBe('doing')
    expect(stateOf(row({ started: true, ended: true }), true)).toBe('done')
    // 普通项照三个勾算，不看复盘那一条
    expect(stateOf(row({ started: true }), false)).toBe('doing')
    expect(stateOf(row({ not_applicable: true }), false)).toBe('na')
    expect(stateOf(row({ ended: true, redo_at: '2026-10-05' }), false)).toBe('redo')
  })

  it('只有进行中和重做中会超期，已完成的过了日子也不算', () => {
    const today = '2026-11-28'
    expect(lateOf('doing', row({ planned_date: '2026-11-20' }), today)).toBe(8)
    expect(lateOf('redo', row({ planned_date: '2026-11-20' }), today)).toBe(8)
    expect(lateOf('done', row({ planned_date: '2026-11-20', ended: true }), today)).toBe(0)
    expect(lateOf('todo', row({ planned_date: '2026-11-20' }), today)).toBe(0)
    // 还没到计划日不算超期
    expect(lateOf('doing', row({ planned_date: '2026-12-04' }), today)).toBe(0)
    expect(lateOf('doing', row({}), today)).toBe(0)
  })

  it('合计照五个状态的先后写，没有的不写；一行记录都没有的项算“没记录”，不算未开始', () => {
    const progress = [
      row({ phase: 'a', ended: true }),
      row({ phase: 'b', started: true }),
      row({ phase: 'c', ended: true, redo_at: '2026-10-05' }),
    ]
    const label = (state: FaItemState) => ({ todo: '未开始', doing: '进行中', redo: '重做中', done: '已完成', na: '不适用' })[state]
    expect(tallyOf(['a', 'b', 'c', 'd'], progress, label)).toEqual({ parts: '进行中 1 · 重做中 1 · 已完成 1', unrecorded: 1 })
    expect(tallyOf([], [], label)).toEqual({ parts: '', unrecorded: 0 })
  })

  it('记录上是导进来的老叫法（某某管理层访谈）时，对到产品里的“管理层访谈”', () => {
    const progress = [row({ phase: '谦恒管理层访谈', ended: true })]
    const label = (state: FaItemState) => ({ todo: '未开始', doing: '进行中', redo: '重做中', done: '已完成', na: '不适用' })[state]
    expect(tallyOf(['管理层访谈', '行业研究'], progress, label)).toEqual({ parts: '已完成 1', unrecorded: 1 })
    expect(progressOf(progress, '管理层访谈')?.phase).toBe('谦恒管理层访谈')
  })

  it('计划完成日只在未开始、进行中、重做中这三种状态下能改', () => {
    expect(needsPlan('todo')).toBe(true)
    expect(needsPlan('doing')).toBe(true)
    expect(needsPlan('redo')).toBe(true)
    expect(needsPlan('done')).toBe(false)
    expect(needsPlan('na')).toBe(false)
  })

  it('五个圆点的先后固定：未开始、进行中、重做中、已完成、不适用', () => {
    expect(PICK_ORDER).toEqual(['todo', 'doing', 'redo', 'done', 'na'])
  })
})
