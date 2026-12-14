import { useSyncExternalStore } from 'react'

/**
 * 资料页点“问 AI”后，引用到项目对话输入框里的高亮资料项。
 * 只进输入框等待用户补充问题，绝不直接发送消息。
 */
export interface FaChatMention {
  id: string
  roomId: string
  /** 输入框中展示的高亮资料名称。 */
  label: string
  /** 底层文件编号（本地文件库条目号），发送时随正文一并带给助手。 */
  fileId?: string
}

interface MentionState {
  items: FaChatMention[]
  /** 每次点“问 AI”递增，通知对应项目的输入框立即聚焦。 */
  focusSeq: number
  lastRoomId: string | null
}

let state: MentionState = { items: [], focusSeq: 0, lastRoomId: null }
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const snapshot = (): MentionState => state

/** 把一份资料引用到指定项目的输入框中（同名同编号不重复添加），并触发聚焦。 */
export function mentionInProjectChat(input: Omit<FaChatMention, 'id'>): FaChatMention {
  const existing = state.items.find(
    (item) => item.roomId === input.roomId && item.label === input.label && item.fileId === input.fileId,
  )
  const entry: FaChatMention = existing ?? { id: crypto.randomUUID(), ...input }
  state = {
    items: existing ? state.items : [...state.items, entry],
    focusSeq: state.focusSeq + 1,
    lastRoomId: input.roomId,
  }
  emit()
  return entry
}

export function removeProjectMention(id: string): void {
  if (!state.items.some((item) => item.id === id)) return
  state = { ...state, items: state.items.filter((item) => item.id !== id) }
  emit()
}

export function clearProjectMentions(roomId: string): void {
  if (!state.items.some((item) => item.roomId === roomId)) return
  state = { ...state, items: state.items.filter((item) => item.roomId !== roomId) }
  emit()
}

export function useProjectMentions(roomId: string): { items: FaChatMention[]; focusSeq: number } {
  const current = useSyncExternalStore(subscribe, snapshot)
  return {
    items: current.items.filter((item) => item.roomId === roomId),
    focusSeq: current.lastRoomId === roomId ? current.focusSeq : 0,
  }
}

/** 把高亮引用与用户输入拼成发给助手的 prompt 和气泡里展示的 display。 */
export function withMentions(
  userPrompt: string,
  mentions: readonly FaChatMention[],
): { prompt: string; display?: string } {
  const clean = userPrompt.trim()
  if (!mentions.length) return { prompt: clean }
  const displayPrefix = mentions.map((item) => `「${item.label}」`).join(' ')
  const promptPrefix = mentions
    .map((item) => (item.fileId ? `《${item.label}》（文件编号：${item.fileId}）` : `《${item.label}》`))
    .join('、')
  const display = clean ? `${displayPrefix} ${clean}` : displayPrefix
  const prompt = clean ? `关于${promptPrefix}：${clean}` : `关于${promptPrefix}`
  return { prompt, display }
}

/** 清空引用状态。测试之间用。 */
export function resetProjectMentions(): void {
  state = { items: [], focusSeq: 0, lastRoomId: null }
  emit()
}
