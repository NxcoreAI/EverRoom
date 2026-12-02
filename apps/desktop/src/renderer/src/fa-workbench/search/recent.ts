/**
 * 最近打开：搜索面板没有输入时列在最前面，当快捷切换用；侧栏“近期项目”也按它排，最近打开的排第一。
 * 记在本机，新的在前。记号有三种：project:<房间编号>、institution:<房间编号>、doc:<记录的 key>。前两种是工作台里打开项目和机构页时记的。
 */
import { useSyncExternalStore } from 'react'

const KEY = 'everroom:fa:recent:v1'
const LIMIT = 30

const listeners = new Set<() => void>()

function read(): string[] {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string').slice(0, LIMIT) : []
  } catch {
    return []
  }
}

let snapshot: readonly string[] = read()

function write(marks: string[]): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(KEY, JSON.stringify(marks))
  } catch {
    // 记不住就只在这一次打开面板时有用。
  }
  snapshot = read()
  for (const listener of listeners) listener()
}

export function faRecents(): string[] {
  return read()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== KEY) return
    snapshot = read()
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** 打开了一条：记到最前面。同一条原来记过的先去掉。 */
export function touchFaRecent(mark: string): void {
  write([mark, ...read().filter((item) => item !== mark)].slice(0, LIMIT))
}

/** 最近打开的项目编号，新的在前。别的标签里打开的也跟上。 */
export function useFaRecentProjects(): readonly string[] {
  const marks = useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
  return marks.filter((mark) => mark.startsWith('project:')).map((mark) => mark.slice('project:'.length))
}