import { describe, expect, it } from 'vitest'

import { askQueueFilesLeft, askQueueSyncPlan } from '../src/renderer/src/components/agent/askQueueSync'

const draft = (id: string, fileId: string, extra: Record<string, unknown> = {}) => ({
  id, fileId, roomId: 'room-a', message: `我在 Word《${fileId}》里选中了一段：${id}。`, displayMessage: id, ...extra,
})

describe('批注清单下发给编辑器', () => {
  it('按文件分组；改过的批注用改过以后的那句', () => {
    const plan = askQueueSyncPlan([
      draft('n1', 'file-a'),
      draft('n2', 'file-a', { instruction: '删掉这一段', excerpt: '原文', anchor: { fromBlockIndex: 3, toBlockIndex: 3, kind: 'text' } }),
      draft('n3', 'file-b'),
    ], new Set())
    expect([...plan.keys()]).toEqual(['file-a', 'file-b'])
    expect(plan.get('file-a')).toEqual([
      { id: 'n1', instruction: 'n1' },
      { id: 'n2', instruction: '删掉这一段', excerpt: '原文', anchor: { fromBlockIndex: 3, toBlockIndex: 3, kind: 'text' } },
    ])
    expect(plan.get('file-b')).toEqual([{ id: 'n3', instruction: 'n3' }])
  })

  it('一开始没有批注时什么都不发', () => {
    expect([...askQueueSyncPlan([], new Set())]).toEqual([])
  })

  it('一个文件的批注发完或移光以后，给它发一份空清单，文档里的下划线才会去掉', () => {
    const first = askQueueSyncPlan([draft('n1', 'file-a'), draft('n2', 'file-b')], new Set())
    const left = askQueueFilesLeft(first)
    expect([...left]).toEqual(['file-a', 'file-b'])
    // 甲文件的两条都发了，乙文件还剩一条。
    const second = askQueueSyncPlan([draft('n2', 'file-b')], left)
    expect([...second]).toEqual([['file-b', [{ id: 'n2', instruction: 'n2' }]], ['file-a', []]])
    // 空清单发过一次就不再发。
    const third = askQueueSyncPlan([draft('n2', 'file-b')], askQueueFilesLeft(second))
    expect([...third]).toEqual([['file-b', [{ id: 'n2', instruction: 'n2' }]]])
    // 全部发完。
    const last = askQueueSyncPlan([], askQueueFilesLeft(third))
    expect([...last]).toEqual([['file-b', []]])
    expect(askQueueFilesLeft(last).size).toBe(0)
  })
})
