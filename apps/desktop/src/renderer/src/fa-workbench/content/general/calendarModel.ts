/**
 * 首页“日历”页的纯逻辑：哪些日程看得到、月历怎么排、表单里的字怎么变成要存的那一行。
 * 数据都是接口上的形式（shared/fa-data）。这里只算不画，也不取数，方便测。
 * 摆法和规则照原型 demo 的日历标签（.claude/fa-demo-src/g-cal.js）和线上版的日历。
 */
import type { FaCalendarEvent, FaDeal, FaDealTodo, FaFields } from '../../../../../shared/fa-data'
import type { FaLibraryRows } from '../FaLibrary'
import { faDay, lifeOf } from '../model'

export interface FaEventView {
  id: string
  row: FaCalendarEvent
  dealId: string | null
  projectTitle: string | null
  /** 待办自动占的那一小时：编号是待办的，改时间改的是待办的截止时间。 */
  todoId: string | null
  title: string
  type: string
  /** 开始那一天的本地日期，YYYY-MM-DD。 */
  date: string
  start: string
  end: string
  startMs: number
  endMs: number
  place: string
  address: string
  /** 参会人，同事的编号。 */
  attendees: string[]
}

const list = (value: readonly string[] | null | undefined): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
const text = (value: string | null | undefined): string => (typeof value === 'string' ? value.trim() : '')
const pad2 = (value: number): string => String(value).padStart(2, '0')

export const clockOf = (date: Date): string => `${pad2(date.getHours())}:${pad2(date.getMinutes())}`

/** 本地某一天的某个钟点，换成带时区的时间。 */
export const isoAt = (day: string, clock: string): string => new Date(`${day}T${clock}:00`).toISOString()

export const minutesOf = (clock: string): number => {
  const [hour, minute] = clock.split(':').map(Number)
  return (hour ?? 0) * 60 + (minute ?? 0)
}

export const clockOfMinutes = (minutes: number): string => `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`

/** 当前用户的两个编号：同事表那一行的编号，和登录账号的编号。各张表里记的不一定是同一个，所以都比。 */
const meIds = (rows: FaLibraryRows): string[] => {
  const first = rows.profiles[0]
  return first ? [first.id, first.user_id].filter(Boolean) : []
}

const isMine = (deal: FaDeal, me: readonly string[]): boolean =>
  me.length > 0 && (list(deal.team_members).some((id) => me.includes(id)) || me.includes(deal.deal_owner ?? '') || me.includes(deal.created_by ?? ''))

/** 已放弃、已丢失的项目不再有日程。 */
const stillOpen = (deal: FaDeal): boolean => {
  const life = lifeOf(deal.status)
  return life !== 'lose' && life !== 'pass'
}

/**
 * 看得到的日程：不挂项目的；挂在我参与的项目上的（团队成员、负责人，或者是我建的）。
 * 待办占的那一小时跟着待办走：待办没做完、而且是我的（负责人，或者挂在我参与的项目上）才列出来。
 */
export function eventsOf(rows: FaLibraryRows, now = new Date()): FaEventView[] {
  const me = meIds(rows)
  const today = faDay(now)
  const deals = new Map(rows.deals.map((deal) => [deal.id, deal]))
  const todoOfEvent = new Map<string, FaDealTodo>()
  for (const todo of rows.deal_todos) if (todo.calendar_event_id) todoOfEvent.set(todo.calendar_event_id, todo)
  const out: FaEventView[] = []
  for (const row of rows.calendar_events) {
    const todo = todoOfEvent.get(row.id) ?? null
    const deal = row.deal_id ? deals.get(row.deal_id) ?? null : null
    // 挂了项目却找不到这个项目：不知道能不能进，先不列。
    if (row.deal_id && !deal) continue
    if (todo) {
      const owner = deal ?? deals.get(todo.deal_id) ?? null
      const expired = faDay(new Date(todo.deadline)) < today
      if (todo.completed || expired || !owner || !stillOpen(owner)) continue
      if (!list(todo.assignees).some((id) => me.includes(id)) && !isMine(owner, me)) continue
    } else if (deal && (!stillOpen(deal) || !isMine(deal, me))) continue
    const start = new Date(row.start_time)
    const end = new Date(row.end_time)
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue
    out.push({
      id: row.id,
      row,
      dealId: deal?.id ?? null,
      projectTitle: deal?.short_name || deal?.company_full_name || null,
      todoId: todo?.id ?? null,
      title: row.is_custom && text(row.custom_meeting_name) ? text(row.custom_meeting_name) : text(row.meeting_name),
      type: text(row.meeting_type),
      date: faDay(start),
      start: clockOf(start),
      end: clockOf(end),
      startMs: start.getTime(),
      endMs: end.getTime(),
      place: text(row.location_type) || '线下',
      address: text(row.location_address),
      attendees: list(row.attendees),
    })
  }
  return out.sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title, 'zh'))
}

export const eventsOn = (events: readonly FaEventView[], day: string): FaEventView[] => events.filter((event) => event.date === day)

/** 选中今天时，这一场是已经开完、正在开，还是没开。别的日子不写。 */
export function eventState(event: FaEventView, now: Date, selected: string): '' | 'ended' | 'ongoing' | 'upcoming' {
  if (event.date !== selected || selected !== faDay(now)) return ''
  const ms = now.getTime()
  return event.endMs <= ms ? 'ended' : event.startMs <= ms ? 'ongoing' : 'upcoming'
}

/* ── 月历 ── */

/** 日期一律写成 2026-11-25 这种本地日期。不用 new Date('2026-11-25')：它按 UTC 零点算，有的时区会差一天。 */
const dateOf = (day: string): Date => {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1)
}

/** 是不是真有这一天。2026-13-01、2026-02-30 都不算。 */
export function isPlainDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const real = dateOf(day)
  return real.getFullYear() === year && real.getMonth() === month - 1 && real.getDate() === date
}

/** 这个月画几周：从含 1 号的那一周周一起，到含月末的那一周周日。 */
export function monthGrid(view: string): Array<{ date: string; dom: number; inMonth: boolean }> {
  const [year, month] = view.split('-').map(Number)
  const first = new Date(year ?? 1970, (month ?? 1) - 1, 1)
  const last = new Date(year ?? 1970, month ?? 1, 0)
  const lead = (first.getDay() + 6) % 7
  const weeks = Math.ceil((lead + last.getDate()) / 7)
  const days: Array<{ date: string; dom: number; inMonth: boolean }> = []
  for (let n = 0; n < weeks * 7; n += 1) {
    const date = new Date(first.getFullYear(), first.getMonth(), 1 - lead + n)
    days.push({ date: faDay(date), dom: date.getDate(), inMonth: date.getMonth() === first.getMonth() })
  }
  return days
}

/** 往前后翻几个月。view 是 YYYY-MM。 */
export function shiftMonth(view: string, count: number): string {
  const [year, month] = view.split('-').map(Number)
  const date = new Date(year ?? 1970, (month ?? 1) - 1 + count, 1)
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}`
}

export const monthOf = (day: string): string => day.slice(0, 7)

/** 星期几：周一是一，周日是日。 */
export const weekdayOf = (day: string): string => '一二三四五六日'[(dateOf(day).getDay() + 6) % 7] ?? ''

/** 从某一天往前或往后数几天。 */
export function shiftDate(day: string, count: number): string {
  const date = dateOf(day)
  date.setDate(date.getDate() + count)
  return faDay(date)
}

/** 当月第一天、最后一天。 */
export function monthBounds(view: string): [string, string] {
  const [year, month] = view.split('-').map(Number)
  const first = new Date(year ?? 1970, (month ?? 1) - 1, 1)
  return [faDay(first), faDay(new Date(year ?? 1970, month ?? 1, 0))]
}

/** 日那一栏写法：11 月 25 日。 */
export const dayLabelOf = (day: string): { month: number; date: number } => {
  const date = dateOf(day)
  return { month: date.getMonth() + 1, date: date.getDate() }
}

/**
 * 这一页怎么排、格子里放什么，看内容列有多宽。
 * 够宽时月历和日程左右排（mini）；不够就上下排，月历宽一点写第一场的开始时间（chip），再窄只放小点（dot）。
 */
export type FaCalMode = 'mini' | 'chip' | 'dot'

export const CAL_SPLIT_WIDTH = 650

export function calModeOf(width: number, pad: number): FaCalMode {
  const col = Math.min(720, Math.max(0, width - 2 * pad))
  if (col >= CAL_SPLIT_WIDTH) return 'mini'
  return (col - 42) / 7 >= 62 ? 'chip' : 'dot'
}

/* ── 表单 ── */

export interface FaEventDraft {
  title: string
  type: string
  date: string
  start: string
  end: string
  place: string
  address: string
  attendees: string[]
}

export const DEFAULT_EVENT_TYPE = '其他'

export const emptyEventDraft = (date: string, attendee: string | null): FaEventDraft => ({
  title: '', type: DEFAULT_EVENT_TYPE, date, start: '09:00', end: '10:00', place: '线下', address: '', attendees: attendee ? [attendee] : [],
})

export const eventDraftOf = (event: FaEventView): FaEventDraft => ({
  title: event.title, type: event.type, date: event.date, start: event.start, end: event.end, place: event.place, address: event.address, attendees: [...event.attendees],
})

export type FaEventProblem = 'title' | 'date' | 'time' | 'order'

/** 存不下时是哪一格没填好。都填好了返回 null。 */
export function eventProblem(draft: FaEventDraft): FaEventProblem | null {
  if (!draft.title.trim()) return 'title'
  if (!isPlainDay(draft.date)) return 'date'
  if (!draft.start || !draft.end) return 'time'
  if (draft.end <= draft.start) return 'order'
  return null
}

/** 新建的是不挂项目的日程。改的时候只送改得到的列，项目、机构、投资人不动。 */
export function eventFields(draft: FaEventDraft, previous: FaCalendarEvent | null): FaFields<'calendar_events'> {
  const title = draft.title.trim()
  const fields: FaFields<'calendar_events'> = {
    meeting_type: draft.type,
    meeting_name: title,
    start_time: isoAt(draft.date, draft.start),
    end_time: isoAt(draft.date, draft.end),
    location_type: draft.place,
    location_address: draft.address.trim(),
    attendees: [...draft.attendees],
  }
  if (previous && previous.is_custom) fields.custom_meeting_name = title
  if (!previous) {
    Object.assign(fields, { deal_id: null, is_custom: true, custom_meeting_name: title, firm_id: null, contact_id: null, notes: '' })
  }
  return fields
}

/**
 * 开始时间改了，结束时间跟着挪，时长不变。
 * 上一次的开始和结束由调用方记着（不靠焦点事件）。新的结束要晚于新的开始、还在这一天里才改，不然返回空串。
 */
export function movedEnd(startFrom: string, startTo: string, endFrom: string): string {
  const from = minutesOf(startFrom)
  const to = minutesOf(startTo)
  const end = minutesOf(endFrom)
  if (!startTo || !endFrom || !startFrom) return ''
  const moved = end + to - from
  return moved > to && moved < 24 * 60 ? clockOfMinutes(moved) : ''
}

/** 待办的日程：截止时间只认整点，最早一点。零点会让占的那一小时跨到前一天。 */
export const TODO_DUE_HOURS: readonly string[] = Array.from({ length: 23 }, (_, hour) => `${pad2(hour + 1)}:00`)

export interface FaTodoDraft {
  date: string
  due: string
}

export const todoDraftOf = (event: FaEventView): FaTodoDraft => ({ date: event.date, due: event.end })

/** 待办占的是截止前一小时，所以截止时间就是日程的结束。 */
export const todoDeadline = (draft: FaTodoDraft): string => isoAt(draft.date, draft.due)
