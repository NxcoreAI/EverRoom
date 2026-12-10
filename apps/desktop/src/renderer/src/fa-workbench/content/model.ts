/**
 * 内容区的纯逻辑：八种状态、工作项的五种状态、项目表怎么排、近况怎么算、身份行那一句怎么写。
 * 数据都是接口上的形式（shared/fa-data）。这里只算不画，也不取数，方便测。
 * 规则和摆法照原型 demo（docs/design/fa-workbench-demo.html）和方案第 4 节。
 */
import type {
  FaDealProgress,
  FaDealStateChange,
  FaDealTodo,
  FaDealTracklog,
  FaFields,
} from '../../../../shared/fa-data'
import type { FaPresence } from '../../../../shared/fa-workbench'

/* ── 八种项目状态 ── */

/** 写法照客户的：英文的小写，中文的照写。 */
export const FA_STATUS = {
  leads: 'Leads',
  pitch: 'Pitch',
  run: '执行中',
  follow: 'Follow',
  hold: 'Hold',
  won: '已交割',
  lose: 'Lose',
  pass: 'Pass',
} as const
export type FaLife = keyof typeof FA_STATUS
export const FA_LIFE_ORDER: readonly FaLife[] = ['leads', 'pitch', 'run', 'follow', 'hold', 'won', 'lose', 'pass']
/** 在推进的、暂停的、已结束的。先排在推进的，再排暂停的，已结束的收在最后。 */
export type FaLifeKind = 'active' | 'paused' | 'ended'
const LIFE_KIND: Record<FaLife, FaLifeKind> = {
  leads: 'active', pitch: 'active', run: 'active', follow: 'active', hold: 'paused', won: 'ended', lose: 'ended', pass: 'ended',
}
const LIFE_RANK: Record<FaLife, number> = { leads: 0, pitch: 1, run: 2, follow: 3, hold: 4, won: 5, lose: 6, pass: 7 }

/** 状态存的是哪种。不是八种之一时返回 null，界面照原样显示。 */
export function lifeOf(status: unknown): FaLife | null {
  return FA_LIFE_ORDER.find((life) => FA_STATUS[life] === status) ?? null
}
export function lifeKind(life: FaLife | null): FaLifeKind {
  return life ? LIFE_KIND[life] : 'active'
}
export const lifeRank = (life: FaLife): number => LIFE_RANK[life]
/** 最早一次转进这种状态是什么时候、为什么。没有记录返回 null。 */
export function lifeChange(changes: readonly FaDealStateChange[], life: FaLife | null): FaDealStateChange | null {
  const to = life ? FA_STATUS[life] : ''
  const hits = changes.filter((change) => change.to_status === to)
  return hits[0] ?? null
}

/* ── 工作项 ── */

export type FaItemState = 'done' | 'doing' | 'todo' | 'na' | 'redo'
export const FA_ITEM_STATE_LABEL: Record<FaItemState, string> = {
  done: 'faWorkbench:item.done',
  doing: 'faWorkbench:item.doing',
  todo: 'faWorkbench:item.todo',
  na: 'faWorkbench:item.na',
  redo: 'faWorkbench:item.redo',
}
/** 样式里状态点的后缀，和 demo 一致。 */
export const FA_ITEM_STATE_MARK: Record<FaItemState, string> = { done: 'd', doing: 'g', todo: 't', na: 'n', redo: 'r' }

/** 一项工作的五种状态，从三个勾和重做日算出来。没有这一行就是未开始。 */
export function itemState(row: Pick<FaDealProgress, 'started' | 'ended' | 'not_applicable' | 'redo_at'> | null | undefined): FaItemState {
  if (!row) return 'todo'
  if (row.redo_at) return 'redo'
  if (row.ended) return 'done'
  if (row.not_applicable) return 'na'
  return row.started ? 'doing' : 'todo'
}

export const REVIEW_ITEM = '复盘'
export const PRE_SIGNING_COUNT = 3

/** 签约前的三项。 */
export const preSigningItems = (items: readonly string[]): string[] => items.slice(0, PRE_SIGNING_COUNT)
/** 客户图的十六项。 */
export const executionItems = (items: readonly string[]): string[] => items.slice(PRE_SIGNING_COUNT)

export interface FaGanttPlan {
  /** 签约前三项收成一行放在最上面。线索、争取中、不接是直接列出来的。 */
  folded: boolean
  pre: string[]
  items: string[]
  review: boolean
}

/**
 * 项目表按状态列不同的项：
 * 线索、争取中、不接列签约前三项；执行中、等进展、暂停列十六项，签约前三项收成一行；已交割同执行中，另加复盘；
 * 丢失丢在哪个阶段，就列那个阶段的项。
 */
export function ganttPlan(life: FaLife | null, items: readonly string[], lostFrom: string | null): FaGanttPlan {
  const pre = preSigningItems(items)
  const all = executionItems(items)
  if (life === 'won') return { folded: true, pre, items: all, review: true }
  if (life === 'run' || life === 'follow' || life === 'hold') return { folded: true, pre, items: all, review: false }
  if (life === 'lose' && lostFrom && ['执行中', 'Follow', 'Hold', '已交割'].includes(lostFrom)) {
    return { folded: true, pre, items: all, review: false }
  }
  return { folded: false, pre, items: [], review: false }
}

/**
 * 一项工作的记录。先按名字直接对；对不上时按“名字结尾”对：从线上库导进来的第三项叫“某某管理层访谈”，
 * 产品里统一叫“管理层访谈”（见网关 work-items.ts）。对不上会让这一项在表里永远是未开始，记录还看不见。
 * 结尾那一段不拿“工作”这种词，免得“回写工作”误配到别的项。
 */
export function progressOf(progress: readonly FaDealProgress[], phase: string): FaDealProgress | undefined {
  const exact = progress.find((row) => row.phase === phase)
  if (exact) return exact
  if (phase.length < 4) return undefined
  return progress.find((row) => row.phase.endsWith(phase))
}

/** 正在做的工作：在进行中和重做中的那些，照项目表的顺序。 */
export function workingItems(plan: FaGanttPlan, progress: readonly FaDealProgress[]): string[] {
  // 签约前三项不管收没收起来，都在做进度里算。
  const names = [...plan.pre, ...plan.items]
  return names.filter((phase) => ['doing', 'redo'].includes(itemState(progressOf(progress, phase))))
}

/** 立项通过就是“评估与内部立项”记了完成；这一天就是立项的日子。 */
export function approvedOn(items: readonly string[], progress: readonly FaDealProgress[]): string | null {
  const row = progressOf(progress, items[PRE_SIGNING_COUNT - 1] ?? '')
  return row && row.ended ? row.ended_at ?? null : null
}

/* ── 日期 ── */

/** 本地的某一天，YYYY-MM-DD。 */
export function faDay(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const DAY_MS = 86_400_000

function dayNumber(day: string): number {
  const parts = day.split('-').map(Number) as [number, number, number]
  return Date.UTC(parts[0] ?? 1970, (parts[1] ?? 1) - 1, parts[2] ?? 1)
}

/** 从 dayA 到 dayB 隔了几天。 */
export function faDaysBetween(dayA: string, dayB: string): number {
  return Math.round((dayNumber(dayB) - dayNumber(dayA)) / DAY_MS)
}

/** 往后数 count 天（往前数就给负的）。 */
export function shiftDay(day: string, count: number): string {
  const date = new Date(`${day}T12:00:00`)
  date.setDate(date.getDate() + count)
  return faDay(date)
}

/** 本周一是哪天。一周从周一算起；offset 是往前后数几周。 */
export function weekStart(offset: number, now = new Date()): string {
  return shiftDay(faDay(now), -((now.getDay() + 6) % 7) + offset * 7)
}

/** 月日：11-25。不是今年的带年份：2025-12-31。 */
export function faShortDay(day: string | null | undefined, today = faDay(new Date())): string {
  if (!day) return ''
  return day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day
}

/** 一个时刻是在今天、已过，还是还没到。 */
export function faWhen(iso: string | null | undefined, now = new Date()): 'past' | 'today' | 'future' | 'none' {
  if (!iso) return 'none'
  const day = faDay(new Date(iso))
  const today = faDay(now)
  if (day < today) return 'past'
  if (day > today) return 'future'
  return new Date(iso).getTime() < now.getTime() ? 'past' : 'today'
}

/* ── 近况 ── */

export interface FaSignals {
  /** 等这个人确认的待确认项。 */
  pendingInbox: number
  progress: readonly FaDealProgress[]
  todos: readonly FaDealTodo[]
  /** 还欠对方材料的机构数。 */
  owed: number
}

/** 为什么要提醒：等你确认 > 工作超期 > 待办超期或欠材料 > 3 天内有待办到期 > 平静。 */
export type FaPresenceWhy =
  | { reason: 'need'; count: number }
  | { reason: 'itemLate'; item: string; late: number }
  | { reason: 'taskLate'; count: number }
  | { reason: 'owed'; count: number }
  | { reason: 'soon'; count: number }
  | { reason: 'calm' }

export interface FaNearness extends FaPresence {
  why: FaPresenceWhy
}

/** 进行中或重做中的工作过了计划完成日。暂停和已结束的项目不算。 */
export function lateItems(plan: FaGanttPlan, progress: readonly FaDealProgress[], today: string): Array<{ item: string; late: number }> {
  return workingItems(plan, progress)
    .map((item) => ({ item, row: progressOf(progress, item) }))
    .filter((entry): entry is { item: string; row: FaDealProgress } => Boolean(entry.row))
    .map(({ item, row }) => ({ item, late: row.planned_date ? faDaysBetween(row.planned_date, today) : 0 }))
    .filter((entry) => entry.late > 0)
}

export function openTodos(todos: readonly FaDealTodo[]): FaDealTodo[] {
  return todos.filter((todo) => !todo.completed).sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)))
}

/* ── 工作项的状态变化 ── */

/** 把记录上的叫法换回产品里的叫法：“某某管理层访谈”对到“管理层访谈”。清单里找不到的原样返回。 */
export const canonicalPhase = (items: readonly string[], phase: string): string =>
  items.find((item) => item === phase || (item.length >= 4 && phase.endsWith(item))) ?? phase

/** 一项工作现在是什么状态、上一次变化是什么时候。 */
export interface FaItemMove {
  phase: string
  next: FaItemState
  at: string
}

/**
 * 工作项的状态变化，新的在前。同名（含“某某管理层访谈”这种导进来的叫法）的几行只留最新的一笔。
 * 一行只有一个改动时间，所以只收“改动的日子晚于打勾的日子”的那些：这一天里改的只可能是状态。
 * 分不清的不硬凑。
 */
export function itemMoves(progress: readonly FaDealProgress[], items: readonly string[]): FaItemMove[] {
  const moves = new Map<string, FaItemMove>()
  for (const row of progress) {
    if (!(row.started || row.ended || row.not_applicable || row.redo_at)) continue
    if (!row.updated_at) continue
    const marks = [row.started_at, row.ended_at, row.redo_at].filter((value): value is string => Boolean(value)).sort()
    const latestMark = marks[marks.length - 1]
    if (latestMark && row.updated_at.slice(0, 10) <= latestMark.slice(0, 10)) continue
    const phase = canonicalPhase(items, row.phase)
    const move: FaItemMove = { phase, next: itemState(row), at: row.updated_at }
    const seen = moves.get(phase)
    if (!seen || seen.at < move.at) moves.set(phase, move)
  }
  return [...moves.values()].sort((a, b) => b.at.localeCompare(a.at))
}

/** 头像的眼睛和角标跟着它走。暂停和已结束的项目不打扰。 */
export function nearness(life: FaLife | null, plan: FaGanttPlan, signals: FaSignals, now = new Date()): FaNearness {
  const base: FaPresence = {
    mood: 'calm', rank: 3, pendingInbox: signals.pendingInbox, overdueTasks: 0, owed: signals.owed, soonTasks: 0,
  }
  if (lifeKind(life) !== 'active') return { ...base, why: { reason: 'calm' } }
  const open = openTodos(signals.todos)
  // 超期按天算：今天到期的还在今天，过完今天才算超期
  const late = open.filter((todo) => faDay(new Date(todo.deadline)) < faDay(now))
  const soon = open.filter((todo) => !late.includes(todo) && faDay(new Date(todo.deadline)) < faDay(new Date(now.getTime() + 3 * DAY_MS)))
  const presence: FaPresence = {
    ...base,
    overdueTasks: late.length,
    soonTasks: soon.length,
  }
  if (signals.pendingInbox > 0) return { ...presence, mood: 'need', rank: 0, why: { reason: 'need', count: signals.pendingInbox } }
  const slow = lateItems(plan, signals.progress, faDay(now))[0]
  if (slow) return { ...presence, mood: 'alert', rank: 1, why: { reason: 'itemLate', ...slow } }
  if (late.length > 0) return { ...presence, mood: 'alert', rank: 1, why: { reason: 'taskLate', count: late.length } }
  if (signals.owed > 0) return { ...presence, mood: 'alert', rank: 1, why: { reason: 'owed', count: signals.owed } }
  if (soon.length > 0) return { ...presence, mood: 'live', rank: 2, why: { reason: 'soon', count: soon.length } }
  return { ...presence, why: { reason: 'calm' } }
}

const KIND_RANK: Record<FaLifeKind, number> = { active: 0, paused: 1, ended: 2 }

/** 名单的先后：在推进的、暂停的、已结束的；同一类里要人处理的排前面；再按八种状态的先后。 */
export function compareLife(a: { life: FaLife | null; rank: number }, b: { life: FaLife | null; rank: number }): number {
  return KIND_RANK[lifeKind(a.life)] - KIND_RANK[lifeKind(b.life)]
    || a.rank - b.rank
    || (a.life ? LIFE_RANK[a.life] : 99) - (b.life ? LIFE_RANK[b.life] : 99)
}

/* ── 对接记录 ── */

/** 十一个带日期的勾，照线上版。键是表里的列名前缀。 */
export const FA_TICKS = [
  { key: 'teaser_sent', label: 'faWorkbench:tick.teaser' },
  { key: 'nda_sent', label: 'faWorkbench:tick.nda' },
  { key: 'bp_sent', label: 'faWorkbench:tick.bp' },
  { key: 'dp_sent', label: 'faWorkbench:tick.dp' },
  { key: 'fm_sent', label: 'faWorkbench:tick.fm' },
  { key: 'dd_materials_sent', label: 'faWorkbench:tick.dd' },
  { key: 'ts_issued', label: 'faWorkbench:tick.tsIssued' },
  { key: 'ts_signed', label: 'faWorkbench:tick.tsSigned' },
  { key: 'spa_sha_issued', label: 'faWorkbench:tick.spaIssued' },
  { key: 'spa_sha_signed', label: 'faWorkbench:tick.spaSigned' },
  { key: 'payment_sent', label: 'faWorkbench:tick.pay' },
] as const
export type FaTickKey = (typeof FA_TICKS)[number]['key']

/** 一个勾的日期（带时区的时刻）；没打勾时是 null。日期列的名字是勾的键后面加 _at。 */
export function tickDateOf(row: FaDealTracklog, key: FaTickKey): string | null {
  const value = row[`${key}_at`]
  return typeof value === 'string' ? value : null
}
export const tickIsOn = (row: FaDealTracklog, key: FaTickKey): boolean => row[key] === true || tickDateOf(row, key) !== null
/** 打一个勾（day 是 YYYY-MM-DD，记在当天中午）或取消一个勾，要写的列。 */
export function tickFields(key: FaTickKey, day: string | null): FaFields<'deal_tracklog'> {
  return { [key]: day !== null, [`${key}_at`]: day === null ? null : new Date(`${day}T12:00:00`).toISOString() }
}

/* ── 投资状态卡片 ── */

/** 一家机构有没有回过话：条目化的反馈，或者导进来的旧单段反馈。 */
export function hasReply(row: Pick<FaDealTracklog, 'investor_feedbacks' | 'investor_feedback'>): boolean {
  if (Array.isArray(row.investor_feedbacks) && row.investor_feedbacks.length > 0) return true
  return typeof row.investor_feedback === 'string' && row.investor_feedback.trim() !== ''
}

/** 一家机构算不算接触过：发出过材料，或者跟进状态已经走过“待推荐”。 */
export const isContacted = (row: Pick<FaDealTracklog, 'follow_status' | 'teaser_sent'>): boolean =>
  row.follow_status !== '待推荐' || row.teaser_sent === true

export interface FaInvestorStatus {
  /** 已接触的机构数（按机构去重）。 */
  contacted: number
  /** 有回复的机构，最近联系过的在前。 */
  replied: Array<{ tracklogId: string; name: string }>
  /** 下一步在等谁：最近该有动静、还没被拒的一家。 */
  waiting: { tracklogId: string; name: string; action: string; dueAt: string | null } | null
  /** 带着下一步、还没被拒的机构一共几家。 */
  waitingCount: number
}

/**
 * 进展页“投资状态”卡片要的三个数：已接触几家、哪几家有回复、下一步等谁。
 * 都从项目自己的对接记录算，不另存。被拒（Pass）的不算在等谁里；同名的几行按机构去重。
 */
export function investorStatusOf(tracklog: readonly FaDealTracklog[], firmName: (firmId: string) => string): FaInvestorStatus {
  const contacted = new Set<string>()
  const replied = new Map<string, { tracklogId: string; name: string; last: string }>()
  const waiting = new Map<string, { tracklogId: string; name: string; action: string; dueAt: string | null; last: string }>()
  for (const row of tracklog) {
    const name = firmName(row.firm_id)
    if (isContacted(row)) contacted.add(row.firm_id)
    if (hasReply(row)) {
      const last = row.last_contact_at ?? ''
      const seen = replied.get(row.firm_id)
      if (!seen || seen.last < last) replied.set(row.firm_id, { tracklogId: row.id, name, last })
    }
    const action = row.next_action?.trim()
    if (action && row.follow_status !== 'Pass') {
      const last = row.last_contact_at ?? ''
      const seen = waiting.get(row.firm_id)
      if (!seen || (seen.dueAt ?? '9999') > (row.next_due_at ?? '9999') || ((seen.dueAt ?? '9999') === (row.next_due_at ?? '9999') && seen.last < last)) {
        waiting.set(row.firm_id, { tracklogId: row.id, name, action, dueAt: row.next_due_at, last })
      }
    }
  }
  const repliedList = [...replied.values()]
    .sort((a, b) => b.last.localeCompare(a.last) || a.name.localeCompare(b.name, 'zh'))
    .map(({ tracklogId, name }) => ({ tracklogId, name }))
  const waitingList = [...waiting.values()]
    .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || b.last.localeCompare(a.last) || a.name.localeCompare(b.name, 'zh'))
  const first = waitingList[0]
  return {
    contacted: contacted.size,
    replied: repliedList,
    waiting: first ? { tracklogId: first.tracklogId, name: first.name, action: first.action, dueAt: first.dueAt } : null,
    waitingCount: waitingList.length,
  }
}

export type FaOptionsLike = Record<string, readonly string[]>

/** 跟进状态的固定先后，下标越小越靠前。选项表里存的就是这个顺序；表里没有时用线上的那一套。 */
export const FA_FOLLOW_ORDER: readonly string[] = ['已交割', '三方尽调中', '持续跟进中', '已路演', '待路演', '已推荐', '待推荐', 'Hold', 'Pass']
export const followOrder = (options: FaOptionsLike): readonly string[] => options.follow_status?.length ? options.follow_status : FA_FOLLOW_ORDER
export const followRank = (options: FaOptionsLike, status: string): number => {
  const index = followOrder(options).indexOf(status)
  return index < 0 ? followOrder(options).length : index
}

/**
 * 勾了文件发出去了，跟进状态顺手往前走：待推荐变已推荐。照线上版的触发器。
 * 只认带了文件的那几个勾；取消勾不动状态；别的状态不动。
 */
export const FILE_TICKS: ReadonlySet<FaTickKey> = new Set(['teaser_sent', 'nda_sent', 'bp_sent', 'dp_sent', 'fm_sent', 'dd_materials_sent'])
export function advanceFollowStatus(status: string, tick: FaTickKey): string {
  return FILE_TICKS.has(tick) && status === '待推荐' ? '已推荐' : status
}

/** 会议类型的预置。选项表里没有时用它。 */
export const FA_MEETING_TYPE_OPTIONS: readonly string[] = ['本机构约见公司', '投资人约见公司', '本机构约见投资人', '管理层访谈', '其他']
/** 三种投资人的会。写法和网关的规则一样：排了这三种会，对接记录会自动往前走。 */
export const FA_MEETING_TYPES = { roadshow: '投资人约见公司', internal: '本机构约见投资人', visit: '管理层访谈' } as const
export const FA_MEETING_KINDS: readonly string[] = [FA_MEETING_TYPES.roadshow, FA_MEETING_TYPES.internal, FA_MEETING_TYPES.visit]

/** 这周的路演以后还在跟的三种状态。 */
export const FA_FOLLOWING_AFTER_ROADSHOW: readonly string[] = ['已路演', '持续跟进中', '三方尽调中']

/**
 * 一场会算哪一类：路演、本机构的会、管访。线上版的会议类型第一项带着那家客户机构的名字（例如“谦恒约见公司”“谦恒约见投资人”），
 * 本地按中性的叫法预置；线上库导过来的记录还带着原来的名字，两者都认。
 */
export function kindOf(meetingType: string): 'roadshow' | 'internal' | 'visit' | 'other' {
  const type = meetingType.trim()
  if (type === FA_MEETING_TYPES.roadshow || type.endsWith('约见公司')) return 'roadshow'
  if (type === FA_MEETING_TYPES.internal || type.endsWith('约见投资人')) return 'internal'
  if (type === FA_MEETING_TYPES.visit) return 'visit'
  return 'other'
}

export function nextMeeting<T extends { firm_id: string | null; start_time: string }>(events: readonly T[], firmId: string, now = new Date()): T | null {
  return events
    .filter((event) => event.firm_id === firmId && new Date(event.start_time).getTime() >= now.getTime())
    .sort((a, b) => a.start_time.localeCompare(b.start_time))[0] ?? null
}
