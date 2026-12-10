/**
 * 项目甘特图（节点 × 状态点选表）的纯逻辑：一行节点的状态、超期天数、合计。
 * 只测算的部分，不挂界面。
 */
import { describe, expect, it } from 'vitest'
import type { FaItemState } from '../src/renderer/src/fa-workbench/content/model'
import {
  PICK_ORDER,
  currentGroup,
  lateOf,
  needsPlan,
  stageGroups,
  stateOf,
  tallyOf,
} from '../src/renderer/src/fa-workbench/content/gantt-status'
import { REVIEW_ITEM, ganttPlan, progressOf } from '../src/renderer/src/fa-workbench/content/model'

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


describe('甘特图的阶段分组', () => {
  // 和 FaLibrary 的兜底清单一致：签约前三项 + 执行阶段十六项
  const ITEMS = ['项目获取与登记', '初筛与创始人访谈', '评估与内部立项',
    '正式启动', '行业研究', '管理层访谈', 'BP和Teaser', '数据包', '财务模型', '投资人清单梳理', '路演培训',
    '投资人预沟通', '正式路演', 'TS', '三方尽调', 'SPA/SHA', '投资人打款', 'PR', '交割收款']
  // 网关返回的十五个环节：分组只用到名称
  const STEPS = ['项目获取与登记', '初筛与创始人访谈', '评估与内部立项', '委托签约与启动', '材料收集与核验', '行业研究与融资定位',
    'BP 与融资材料制作', '投资人筛选与匹配', '定向触达与约见', '路演与会前准备', '会后反馈与跟进', '尽调与问答',
    '条款与谈判准备', '签约交割与收费', '复盘与持续积累'].map((name) => ({ name }))
  const run = ganttPlan('run', ITEMS, null)
  const won = ganttPlan('won', ITEMS, null)

  it('执行中的项目分七段，加签约前和收尾：段名取顺次排下来的环节名', () => {
    const groups = stageGroups(run, STEPS, REVIEW_ITEM)
    expect(groups.map((group) => group.label)).toEqual([
      'faWorkbench:item.preSigning', '委托签约与启动', '行业研究与融资定位', 'BP 与融资材料制作', '投资人筛选与匹配',
      '定向触达与约见', '路演与会前准备', '条款与谈判准备', 'faWorkbench:stage.close',
    ])
    expect(groups.map((group) => group.items.length)).toEqual([3, 1, 2, 3, 1, 2, 1, 3, 3])
    expect(groups.flatMap((group) => group.items)).toEqual(ITEMS)
  })

  it('已交割的项目最后多一段复盘', () => {
    const groups = stageGroups(won, STEPS, REVIEW_ITEM)
    expect(groups[groups.length - 1]).toMatchObject({ kind: 'review', label: 'faWorkbench:item.review', items: [REVIEW_ITEM] })
  })

  it('线索、争取中只列签约前三项：一项一段', () => {
    const groups = stageGroups(ganttPlan('leads', ITEMS, null), STEPS, REVIEW_ITEM)
    expect(groups.map((group) => group.label)).toEqual(ITEMS.slice(0, 3))
  })

  it('工作项和固定的十九项对不上时，执行阶段每几项一段，段名用这一段的第一项', () => {
    const short = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'B4', 'B5']
    const plan = ganttPlan('run', short, null)
    const groups = stageGroups(plan, [], REVIEW_ITEM)
    expect(groups.map((group) => group.label)).toEqual(['faWorkbench:item.preSigning', 'B1', 'B3', 'B5'])
  })

  it('当前阶段：第一个有未完成项的组；没记录的项也算未完成；全做完了是最后一组', () => {
    const groups = stageGroups(run, STEPS, REVIEW_ITEM)
    // 签约前三项全做完、正式启动后也没记录：当前是第二段（委托签约与启动）
    const pre = ITEMS.slice(0, 3).map((phase, index) => row({ id: `p${String(index)}`, phase, ended: true }))
    expect(currentGroup(groups, pre)).toBe('stage:0')
    // 一直到“路演与会前准备”之前都做完了，“路演培训”在做、下一项还排着
    const upTo = ITEMS.slice(0, 11).map((phase, index) => row({ id: `p${String(index)}`, phase, ended: index < 10, started: index <= 10 }))
    expect(currentGroup(groups, upTo)).toBe('stage:7')
    // 全做完：最后一组（收尾）；复盘没确认时算在复盘
    const allDone = ITEMS.map((phase, index) => row({ id: `p${String(index)}`, phase, ended: true }))
    expect(currentGroup(groups, allDone)).toBe('close')
    const wonGroups = stageGroups(won, STEPS, REVIEW_ITEM)
    expect(currentGroup(wonGroups, allDone)).toBe('review')
  })
})
