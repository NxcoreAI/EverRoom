/**
 * 进展页的阶段轨道：四个阶段、每段的进度格、正在做的几项、下一个计划节点。
 * 只算不画；界面在 ProgressOverview（轨道、焦点条、悬停提示）和 StageDetail（点开一格的明细）。
 * 分段沿用 gantt-status 的 stageGroups：签约前三项一组、执行阶段按客户十五个环节分段、最后三项收尾；
 * 那些段收成四段：签约前、准备、路演（预沟通 / 正式路演 / 条款清单）、交割（尽调以后）。
 */
import type { FaDealProgress } from '../../../../shared/fa-data'
import { faDaysBetween, itemState, progressOf, type FaGanttPlan, type FaItemState } from './model'
import { currentGroup, stageGroups, type FaGanttGroup } from './gantt-status'

export type FaRouteKey = 'pre' | 'prepare' | 'roadshow' | 'close'

export interface FaRouteStage {
  key: FaRouteKey
  label: string
  /** 这一段里的工作项，照流程先后。 */
  items: string[]
  /** 每项的状态，和 items 一一对应。 */
  states: FaItemState[]
  done: number
  /** 几项要重做。 */
  redo: number
  /** 这一段里有正在做的项。 */
  current: boolean
  /** 几项都做完了。 */
  allDone: boolean
  /** 做完了几项 / 一共几项；一项都没有时是 0/0。 */
  ratio: string
}

export const ROUTE_LABELS: Record<FaRouteKey, string> = {
  pre: 'faWorkbench:route.pre',
  prepare: 'faWorkbench:route.prepare',
  roadshow: 'faWorkbench:route.roadshow',
  close: 'faWorkbench:route.close',
}

/** 一组工作项归到哪一段：收尾、签约前、条款清单和尽调以后归交割，预沟通和路演归路演，其余归准备。 */
function keyOf(group: FaGanttGroup): FaRouteKey {
  if (group.kind === 'close' || group.kind === 'review') return 'close'
  if (group.kind === 'pre') return 'pre'
  if (group.items.some((item) => item === 'TS' || item === '三方尽调')) return 'close'
  if (group.items.some((item) => item === '投资人预沟通' || item === '正式路演')) return 'roadshow'
  return 'prepare'
}

const ROUTE_ORDER: readonly FaRouteKey[] = ['pre', 'prepare', 'roadshow', 'close']

/**
 * 这一屏列出来的工作项按四段收拢。线索、争取中只列签约前三项，收成一段；一项都没有的段不画。
 * 为空的段也保留在同名段里：几组合起来以后分段固定，轨道的宽度不随数据跳动。
 */
export function routeStages(plan: Pick<FaGanttPlan, 'folded' | 'pre' | 'items' | 'review'>, progress: readonly FaDealProgress[]): FaRouteStage[] {
  const groups = stageGroups(plan, [], 'faWorkbench:item.review')
  const pooled = new Map<FaRouteKey, string[]>(ROUTE_ORDER.map((key) => [key, []]))
  for (const group of groups) {
    const bucket = pooled.get(keyOf(group))
    if (!bucket) continue
    for (const item of group.items) if (!bucket.includes(item)) bucket.push(item)
  }
  const stages: FaRouteStage[] = []
  for (const key of ROUTE_ORDER) {
    const items = pooled.get(key) ?? []
    if (items.length === 0) continue
    const states = items.map((item) => itemState(progressOf(progress, item)))
    const done = states.filter((state) => state === 'done' || state === 'na').length
    stages.push({
      key,
      label: ROUTE_LABELS[key],
      items,
      states,
      done,
      redo: states.filter((state) => state === 'redo').length,
      current: states.some((state) => state === 'doing'),
      allDone: done === items.length,
      ratio: `${String(done)}/${String(items.length)}`,
    })
  }
  return stages
}

/** 正在做的和要重做的项，照项目表的顺序。 */
export function focusItems(plan: Pick<FaGanttPlan, 'folded' | 'pre' | 'items'>, progress: readonly FaDealProgress[]): Array<{ phase: string; state: 'doing' | 'redo' }> {
  const names = [...plan.pre, ...plan.items]
  const out: Array<{ phase: string; state: 'doing' | 'redo' }> = []
  for (const phase of names) {
    const state = itemState(progressOf(progress, phase))
    if (state === 'doing') out.push({ phase, state })
  }
  for (const phase of names) {
    const state = itemState(progressOf(progress, phase))
    if (state === 'redo') out.push({ phase, state })
  }
  return out
}

/**
 * 下一个节点：计划完成日在今天以后的项里最早的那一个。没有就返回 null。
 * 计划日过了的不算“下一个”，那是超期，在焦点条和明细里说。
 */
export function nextMilestone(plan: Pick<FaGanttPlan, 'folded' | 'pre' | 'items'>, progress: readonly FaDealProgress[], today: string): { phase: string; planned: string; days: number } | null {
  const names = [...plan.pre, ...plan.items]
  let best: { phase: string; planned: string; days: number } | null = null
  for (const phase of names) {
    const row = progressOf(progress, phase)
    if (!row?.planned_date || ['done', 'na'].includes(itemState(row))) continue
    const days = faDaysBetween(today, row.planned_date)
    if (days < 0) continue
    if (!best || row.planned_date < best.planned) best = { phase, planned: row.planned_date, days }
  }
  return best
}

/** 这一项现在在哪一段：按当前阶段（第一个有未完成项的组）算。 */
export function currentStageOf(stages: readonly FaRouteStage[], progress: readonly FaDealProgress[], plan: Pick<FaGanttPlan, 'folded' | 'pre' | 'items' | 'review'>): FaRouteKey | null {
  const groups = stageGroups(plan, [], 'faWorkbench:item.review')
  const key = currentGroup(groups, progress)
  const group = groups.find((entry) => entry.key === key)
  if (!group) return stages[0]?.key ?? null
  const stage = keyOf(group)
  return stages.some((entry) => entry.key === stage) ? stage : stages[0]?.key ?? null
}

/**
 * 轨道的份额：一段有几项就占几份（签约前 3、准备 8、路演 3、交割 5），和原型里的 3fr 8fr 3fr 5fr 一致。
 */
export function routeFlex(stage: Pick<FaRouteStage, 'items'>): number {
  return Math.max(1, stage.items.length)
}