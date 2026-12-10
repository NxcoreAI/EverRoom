/**
 * 项目甘特图（节点 × 状态点选表）的纯逻辑：一行节点的状态、超期天数、合计、计划日能不能改、
 * 按阶段分组和默认展开哪一组。
 * 只算不画；界面在 GanttSection。规则和 model.ts 里的一致，这里只按表的摆法再收一层。
 */
import type { FaDealProgress } from '../../../../shared/fa-data'
import { faDaysBetween, itemState, progressOf, type FaGanttPlan, type FaItemState } from './model'

/** 五个状态的先后：和表头一致，未开始、进行中、重做中、已完成、不适用。 */
export const PICK_ORDER: readonly FaItemState[] = ['todo', 'doing', 'redo', 'done', 'na']

/** 一行节点的状态：普通项照三个勾算；复盘没确认时算进行中，确认后算完成。 */
export function stateOf(row: FaDealProgress | undefined, isReview: boolean): FaItemState {
  if (!isReview) return itemState(row)
  if (row?.ended) return 'done'
  return row ? 'doing' : 'todo'
}

/** 过了计划完成日几天，没到计划日是 0。只有进行中和重做中会超期。 */
export function lateOf(state: FaItemState, row: FaDealProgress | undefined, today: string): number {
  const planned = row?.planned_date
  return (state === 'doing' || state === 'redo') && planned ? Math.max(0, faDaysBetween(planned, today)) : 0
}

/** 计划完成日只在未开始、进行中、重做中这三种状态下能改。 */
export const needsPlan = (state: FaItemState): boolean => state === 'doing' || state === 'redo' || state === 'todo'

/** 几项工作的合计：已完成几项、进行中几项……按五个圆点的先后写，没有的不写。
 *  一行记录都没有的项不算“未开始”，单独说“没记录几项”：导入的数据只带一部分工作，
 *  把没记录说成没开始，就等于替项目编了一句没发生过的话。 */
export function tallyOf(phases: readonly string[], progress: readonly FaDealProgress[], label: (state: FaItemState) => string): { parts: string; unrecorded: number } {
  const counts = new Map<FaItemState, number>()
  const untold = new Set<string>()
  for (const phase of phases) {
    const row = progressOf(progress, phase)
    if (!row) { untold.add(phase); continue }
    const state = itemState(row)
    counts.set(state, (counts.get(state) ?? 0) + 1)
  }
  const unrecorded = untold.size
  const parts = PICK_ORDER
    .filter((state) => (counts.get(state) ?? 0) > 0)
    .map((state) => `${label(state)} ${String(counts.get(state))}`)
    .join(' · ')
  return { parts, unrecorded }
}

/* ── 阶段分组 ── */

/**
 * 执行阶段的段落：照客户十五个环节的先后，每段有几个工作项、段名取第几个环节。
 * 线上系统里十六列写死、机构改不了（见 docs/design/fa-live-system-project-operations.zh-CN.md），
 * 所以位置可以按固定的十九项写死；工作项数和固定值对不上时退回按四项一段。
 */
const STAGE_SIZES = [1, 2, 3, 1, 2, 1, 3] as const
const STAGE_STEPS = [4, 6, 7, 8, 9, 10, 13] as const
/** 最后的三项（投资人打款、PR、交割收款）归“收尾”。 */
const CLOSE_SIZE = 3
const EXECUTION_TOTAL = STAGE_SIZES.reduce((sum, size) => sum + size, 0) + CLOSE_SIZE

export type FaGanttGroupKind = 'pre' | 'stage' | 'close' | 'review'

/** 一组工作项：签约前、执行阶段的某一段、收尾，或者复盘。 */
export interface FaGanttGroup {
  key: string
  kind: FaGanttGroupKind
  /** 这一段叫什么；`faWorkbench:stage.noName` 和 `item.review` 是词条，界面按它翻译。 */
  label: string
  /** 这一组的项，照流程先后。 */
  items: string[]
}

/**
 * 把这一屏列出来的工作项分成几段。签约前三项一组；执行阶段按客户十五个环节的顺序分段，
 * 段名取该环节的名称（接口给的）；最后三项归“收尾”；复盘单独一组。
 * 工作项和环节对不上时（选项表改过、数量不是固定的十九项），执行阶段每四项一段，段名用这一段的第一项；
 * 线索、争取中、不接只列签约前三项，一项一段。
 */
export function stageGroups(
  plan: Pick<FaGanttPlan, 'folded' | 'pre' | 'items' | 'review'>,
  steps: readonly { name: string }[],
  reviewItem: string,
): FaGanttGroup[] {
  const groups: FaGanttGroup[] = []
  const stageName = (step: number): string => steps[step - 1]?.name || 'faWorkbench:stage.noName'

  if (!plan.folded) {
    plan.pre.forEach((item, index) => {
      groups.push({ key: `stage:${String(index)}`, kind: 'stage', label: item || 'faWorkbench:stage.noName', items: [item] })
    })
    return groups
  }

  if (plan.pre.length) groups.push({ key: 'pre', kind: 'pre', label: 'faWorkbench:item.preSigning', items: [...plan.pre] })
  const items = plan.items
  if (items.length === EXECUTION_TOTAL) {
    let start = 0
    STAGE_SIZES.forEach((size, index) => {
      groups.push({ key: `stage:${String(start)}`, kind: 'stage', label: stageName(STAGE_STEPS[index] ?? 1), items: items.slice(start, start + size) })
      start += size
    })
    groups.push({ key: 'close', kind: 'close', label: 'faWorkbench:stage.close', items: items.slice(start) })
  } else {
    const size = Math.max(1, Math.ceil(items.length / 4))
    for (let start = 0; start < items.length; start += size) {
      const chunk = items.slice(start, start + size)
      groups.push({ key: `stage:${String(start)}`, kind: 'stage', label: chunk[0] ?? 'faWorkbench:stage.noName', items: chunk })
    }
  }
  if (plan.review) groups.push({ key: 'review', kind: 'review', label: 'faWorkbench:item.review', items: [reviewItem] })
  return groups
}

/**
 * 当前所处的阶段：按流程先后，第一个有“未完成”的项的组。
 * 一组里没记录的项算未完成（没做完就是没做完，不替项目猜）；都做完了就往后找。
 * 全做完了就是最后一组。没有组时返回空串。
 */
export function currentGroup(groups: readonly FaGanttGroup[], progress: readonly FaDealProgress[]): string {
  const open = (group: FaGanttGroup): boolean =>
    group.items.some((phase) => !['done', 'na'].includes(itemState(progressOf(progress, phase))))
  return (groups.find(open) ?? groups[groups.length - 1])?.key ?? ''
}
