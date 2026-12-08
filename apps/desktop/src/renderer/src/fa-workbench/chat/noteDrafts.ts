import { useSyncExternalStore } from 'react'

/**
 * 攒下来、还没发给助手的批注（在文件的选中内容上写的那句话）。
 * 外壳记着全部；每一段对话只取属于自己项目的那些，发出去以后从外壳那里删掉。
 * 只放在内存里，应用重启后没有了。
 */
type Listener = () => void

let drafts: Array<Record<string, unknown> & { id: string; roomId: string }> = []
const listeners = new Set<Listener>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function snapshot(): typeof drafts {
  return drafts
}

export function addFaNoteDraft(draft: Record<string, unknown> & { id: string; roomId: string }): void {
  drafts = [...drafts, draft]
  emit()
}

export function removeFaNoteDraft(id: string): void {
  const next = drafts.filter((draft) => draft.id !== id)
  if (next.length === drafts.length) return
  drafts = next
  emit()
}

export function updateFaNoteDraft(id: string, instruction: string): void {
  drafts = drafts.map((draft) => (draft.id === id ? { ...draft, instruction } : draft))
  emit()
}

export function faNoteDraftsNow(): typeof drafts {
  return drafts
}

/** 属于某个项目、等着发出去的批注（没有项目的一律不给）。 */
export function useFaNoteDrafts(roomId: string | null): typeof drafts {
  const all = useSyncExternalStore(subscribe, snapshot)
  return roomId ? all.filter((draft) => draft.roomId === roomId) : []
}

/** 外壳里的「全部发送」：让各段对话把自己的批注随下一句话发出去。 */
let sendRequested = 0
const sendListeners = new Set<Listener>()

export function requestFaNoteDraftsSend(): void {
  sendRequested += 1
  sendListeners.forEach((listener) => listener())
}

export function useFaNoteDraftsSendRequest(): number {
  return useSyncExternalStore(
    (listener) => { sendListeners.add(listener); return () => { sendListeners.delete(listener) } },
    () => sendRequested,
  )
}
/** 清空全部批注。测试之间用。 */
export function clearFaNoteDraftsForTests(): void {
  drafts = []
  emit()
}
