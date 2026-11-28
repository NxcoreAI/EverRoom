/**
 * 项目甘特图（节点 × 状态点选表）的纯逻辑：一行节点的状态、超期天数、合计、计划日能不能改。
 * 只算不画；界面在 GanttSection。规则和 model.ts 里的一致，这里只按表的摆法再收一层。
 */
import type { FaDealProgress } from '../../../../shared/fa-data'
import { faDaysBetween, itemState, progressOf, type FaItemState } from './model'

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
