/**
 * 总助手概览上的“资料整理”：哪些项目列、怎么排、缺字段的一份不崩。
 * 数据是构造的最小一份，形状照 FaMaterialsSummary。
 */
import { describe, expect, it } from 'vitest'
import type { FaMaterialsSummary } from '../src/shared/fa-materials'
import { overviewRows } from '../src/renderer/src/fa-workbench/content/general/MaterialsOverview'

function summary(roomId: string, over: Partial<FaMaterialsSummary> = {}): FaMaterialsSummary {
  return {
    roomId,
    state: 'ready',
    lastRun: { id: 'run-1', status: 'done', trigger: 'auto', stats: { files: 1, parsed: 1, reused: 0, failed: 0, evidences: 2, conflicts: 0, unlabeled: 0 }, error: null, finishedAt: '2026-11-27T10:00:00.000Z' },
    counts: { files: 1, evidences: 2, conflicts: 0, decisions: 0, gaps: 0, web: 0 },
    items: [],
    conflicts: [],
    gaps: [],
    web: [],
    ...over,
  }
}

describe('总助手概览的资料整理', () => {
  it('只列整理过的，按要处理的多少排', () => {
    const rows = overviewRows([
      ['r-a', summary('r-a', { conflicts: [{ id: 'c1', status: 'open' } as FaMaterialsSummary['conflicts'][number]] })],
      ['r-b', summary('r-b', {
        conflicts: [
          { id: 'c2', status: 'open', inboxItemId: 'i-2' } as FaMaterialsSummary['conflicts'][number],
          { id: 'c3', status: 'open' } as FaMaterialsSummary['conflicts'][number],
          { id: 'c4', status: 'resolved' } as FaMaterialsSummary['conflicts'][number],
        ],
        gaps: [{ key: 'g1' } as FaMaterialsSummary['gaps'][number]],
      })],
      ['r-c', summary('r-c', { state: 'never' })],
      ['r-d', summary('r-d', { state: 'failed' })],
    ], (roomId) => `项目 ${roomId}`)
    expect(rows.map((row) => row.roomId)).toEqual(['r-b', 'r-a'])
    expect(rows[0]).toMatchObject({ title: '项目 r-b', openConflicts: 2, openGaps: 1, firstInboxId: 'i-2' })
    expect(rows[1]).toMatchObject({ openConflicts: 1, openGaps: 0, firstInboxId: null })
  })

  it('回来的一份缺字段时不崩，几个数当零', () => {
    const bare = { roomId: 'r-x', state: 'ready' } as unknown as FaMaterialsSummary
    const rows = overviewRows([['r-x', bare]], (roomId) => roomId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ openConflicts: 0, openGaps: 0, firstInboxId: null })
  })
})