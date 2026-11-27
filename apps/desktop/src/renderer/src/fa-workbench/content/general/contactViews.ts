/**
 * 联系方式的查看记录：今天看过哪几位投资人，记在本机，按天。
 *
 * 线上版的规矩是普通成员每天最多看 3 个不同的人，看一次记一条，记录在管理端查。本地的数据底座里
 * 没有记查看的表，也拿不到角色，所以这里只记不限。等角色表建好、查看改走 SaaS 的接口，上限和记录都由那边判。
 */
const KEY = 'fa:contact-views'

let memory: { day: string; ids: string[] } | null = null

/** 上一次存下来的。不是这一天的、读坏了的，都当成空的。 */
function savedIds(day: string): unknown {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)
    const saved = raw ? JSON.parse(raw) as { day?: string; ids?: unknown } : null
    return saved && saved.day === day ? saved.ids : []
  } catch {
    return []
  }
}

function read(day: string): string[] {
  const ids = savedIds(day)
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

function write(day: string, ids: readonly string[]): void {
  memory = { day, ids: [...ids] }
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(memory))
  } catch {
    // 存不下也不影响看，只是重启应用以后这一天里记的就没了
  }
}

const dayOf = (now: Date): string =>
  `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

/** 今天看过联系方式的投资人。换了一天从头算。 */
export function contactViewsToday(now = new Date()): ReadonlySet<string> {
  const day = dayOf(now)
  if (memory && memory.day === day) return new Set(memory.ids)
  return new Set(read(day))
}

/** 看了一位投资人的联系方式，记一笔。同一天里同一位只记一次。 */
export function recordContactView(contactId: string, now = new Date()): void {
  const day = dayOf(now)
  const ids = memory && memory.day === day ? new Set(memory.ids) : new Set(read(day))
  if (ids.has(contactId)) return
  ids.add(contactId)
  write(day, [...ids])
}
