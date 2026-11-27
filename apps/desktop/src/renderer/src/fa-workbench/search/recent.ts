/**
 * 最近打开：搜索面板没有输入时列在最前面，当快捷切换用。记在本机，新的在前。
 * 记号有三种：project:<房间编号>、institution:<房间编号>、doc:<记录的 key>。前两种是工作台里打开项目和机构页时记的。
 */
const KEY = 'everroom:fa:recent:v1'
const LIMIT = 30

function read(): string[] {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string').slice(0, LIMIT) : []
  } catch {
    return []
  }
}

function write(marks: string[]): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(KEY, JSON.stringify(marks))
  } catch {
    // 记不住就只在这一次打开面板时有用。
  }
}

export function faRecents(): string[] {
  return read()
}

/** 打开了一条：记到最前面。同一条原来记过的先去掉。 */
export function touchFaRecent(mark: string): void {
  write([mark, ...read().filter((item) => item !== mark)].slice(0, LIMIT))
}
