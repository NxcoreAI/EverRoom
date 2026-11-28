import { useSyncExternalStore } from 'react'
import type { AgentActiveDocumentContext } from '@nxcore/agent-contract'

/**
 * 一句要交给某个项目的话。总助手收到只跟一个项目有关的话，或者用户在“交给哪个项目”里点了以后，
 * 把话放在这里，再打开那个项目；项目的对话区一挂载就从这里取走、发出去。
 */
export interface FaHandOff {
  id: string
  roomId: string
  prompt: string
  activeDocument?: AgentActiveDocumentContext
  /** 气泡里显示的那句话。不给就显示 prompt；文件里的批注带着文件名和位置，气泡里只留用户原话。 */
  displayPrompt?: string
}

/** 总助手对话里留的一笔“转给了谁”。只放在内存里，应用重启后没有。 */
export interface FaHandOffNote {
  id: string
  roomId: string
  /** 转过去的那句话。助手问过“哪个项目”的时候，这句话已经在对话里了，这里不再重复。 */
  prompt: string | null
  /** 转交的时间，用来和对话里的消息按先后排在一起。 */
  at: string
}

let pending: FaHandOff[] = []
let notes: FaHandOffNote[] = []
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const pendingSnapshot = (): FaHandOff[] => pending
const notesSnapshot = (): FaHandOffNote[] => notes

/** 等着交给这个项目的那句话；没有就返回 null。 */
export function useProjectHandOff(roomId: string): FaHandOff | null {
  const current = useSyncExternalStore(subscribe, pendingSnapshot)
  return current.find((item) => item.roomId === roomId) ?? null
}

export function useHandOffNotes(): FaHandOffNote[] {
  return useSyncExternalStore(subscribe, notesSnapshot)
}

export function handOffToProject(
  input: Omit<FaHandOff, 'id'>,
  options: { notePrompt?: string | null } = {},
): FaHandOff {
  const request: FaHandOff = { id: crypto.randomUUID(), ...input }
  pending = [...pending, request]
  if (options.notePrompt !== undefined) {
    const note: FaHandOffNote = { id: request.id, roomId: request.roomId, prompt: options.notePrompt, at: new Date().toISOString() }
    notes = [...notes, note]
  }
  emit()
  return request
}

export function clearProjectHandOff(id: string): void {
  if (!pending.some((item) => item.id === id)) return
  pending = pending.filter((item) => item.id !== id)
  emit()
}

/** 清空等着转交的话和转交记录。测试之间用。 */
export function resetHandOffs(): void {
  pending = []
  notes = []
  emit()
}
