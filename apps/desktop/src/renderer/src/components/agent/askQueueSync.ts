interface AskQueueDraft {
  id: string
  fileId?: string
  instruction?: string
  excerpt?: string
  anchor?: Record<string, unknown>
  message: string
  displayMessage?: string
}

export interface AskQueueItem {
  id: string
  instruction: string
  excerpt?: string
  anchor?: Record<string, unknown>
}

/**
 * 这次要下发给各个文件的批注清单。上次还有批注、这次没有的文件给一份空清单：
 * 编辑器只照清单画下划线，不发空清单，发走或移掉的那条就一直画在文档里。
 */
export function askQueueSyncPlan(drafts: readonly AskQueueDraft[], previous: ReadonlySet<string>): Map<string, AskQueueItem[]> {
  const byFile = new Map<string, AskQueueItem[]>()
  for (const draft of drafts) {
    if (!draft.fileId) continue
    const list = byFile.get(draft.fileId) ?? []
    list.push({
      id: draft.id,
      instruction: draft.instruction ?? draft.displayMessage ?? draft.message,
      ...(draft.excerpt ? { excerpt: draft.excerpt } : {}),
      ...(draft.anchor ? { anchor: draft.anchor } : {}),
    })
    byFile.set(draft.fileId, list)
  }
  for (const fileId of previous) if (!byFile.has(fileId)) byFile.set(fileId, [])
  return byFile
}

/** 下发以后还有批注的文件，下一次要记住。 */
export function askQueueFilesLeft(plan: ReadonlyMap<string, AskQueueItem[]>): ReadonlySet<string> {
  return new Set([...plan].filter(([, items]) => items.length > 0).map(([fileId]) => fileId))
}
