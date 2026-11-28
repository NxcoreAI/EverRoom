/**
 * 会议界面上的纯计算：这场会的整理到了哪一步、怎么标、一句话怎么说。不取数、不碰窗口。
 */
import type {
  FaMeetingInboxView,
  FaMeetingProjectEntry,
  FaMeetingProvider,
  FaMeetingRecordState,
  FaMeetingSource,
} from '../../../../shared/fa-meeting'
import type { AppLocale } from '@/i18n/LocaleContext'
import type { FaTodayMeeting } from '../../../../shared/fa-workbench'
import { faClock, faMonthDay, faMonthDayTime } from '../format'

/** 一场会在会后的整理到了哪一步。 */
export type FaMeetingMark = 'working' | 'draftPending' | 'confirmed' | 'rejected' | 'failed' | 'noTranscript'

export const FA_MEETING_MARK_LABEL: Record<FaMeetingMark, string> = {
  working: 'faWorkbench:mtg.mark.working',
  draftPending: 'faWorkbench:mtg.mark.draftPending',
  confirmed: 'faWorkbench:mtg.mark.confirmed',
  rejected: 'faWorkbench:mtg.mark.rejected',
  failed: 'faWorkbench:mtg.mark.failed',
  noTranscript: 'faWorkbench:mtg.mark.noTranscript',
}

/** 状态胶囊的语气。待确认的要人看，用 pending；办砸的用 alert；其余不抢眼。 */
export const FA_MEETING_MARK_TONE: Record<FaMeetingMark, string> = {
  working: 'none',
  draftPending: 'pending',
  confirmed: 'live',
  rejected: 'none',
  failed: 'alert',
  noTranscript: 'none',
}

const MARK_OF: Partial<Record<FaMeetingRecordState, FaMeetingMark>> = {
  ready: 'working',
  drafting: 'working',
  drafted: 'draftPending',
  confirmed: 'confirmed',
  rejected: 'rejected',
  failed: 'failed',
  no_transcript: 'noTranscript',
}

/** 这场会有会议记录时它到了哪一步；没有记录是 null。 */
export function meetingMarkOf(meeting: Pick<FaTodayMeeting, 'record'>): FaMeetingMark | null {
  return meeting.record ? recordMarkOf(meeting.record.state) : null
}

/** 一条会议记录到了哪一步。不认识的进度是 null。 */
export const recordMarkOf = (state: string): FaMeetingMark | null => MARK_OF[state as FaMeetingRecordState] ?? null

export const FA_MEETING_PROVIDER_LABEL: Record<FaMeetingProvider, string> = {
  'tencent-meeting': 'faWorkbench:mtg.provider.tencent',
  feishu: 'faWorkbench:mtg.provider.feishu',
}

/** 转写里的第几秒写成 01:05；过一个小时写 1:02:05。 */
export function faMeetingStamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hour = Math.floor(total / 3600)
  const minute = Math.floor((total % 3600) / 60)
  const second = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hour > 0 ? `${String(hour)}:${pad(minute)}:${pad(second)}` : `${pad(minute)}:${pad(second)}`
}

export interface FaMeetingCitedLine {
  i: number
  at: number
  speaker: string
  text: string
}

/** 一条内容引到的原话，按段号排。 */
export function citedLinesOf(sources: readonly FaMeetingSource[], cited: readonly FaMeetingCitedLine[]): FaMeetingCitedLine[] {
  const wanted = new Set(sources.map((source) => source.i))
  return cited.filter((line) => wanted.has(line.i))
}

/** 来源标记上的字：引到几处原话、第一处在转写的第几秒。引不到段落的是 null。 */
export function citeOf(sources: readonly FaMeetingSource[], cited: readonly FaMeetingCitedLine[]): { n: number; at: number } | null {
  const lines = citedLinesOf(sources, cited)
  const first = lines[0]
  return first ? { n: lines.length, at: first.at } : null
}

/** 导入一场会以后怎么跟人说。还在整理的请人去“等你确认”；导入过的如实说。 */
export function importNoticeOf(state: FaMeetingRecordState): string {
  return state === 'ready' || state === 'drafting' ? 'faWorkbench:mtg.imported' : 'faWorkbench:mtg.importedBefore'
}

/** 几场时间对得上的会里先替人挑哪一场：只有一场，或者头一场分数明显高。分不出先后的不猜。 */
export function linkPickOf(candidates: ReadonlyArray<{ eventId: string; score: number }>): string | null {
  const first = candidates[0]
  if (!first) return null
  const second = candidates[1]
  return !second || first.score > second.score ? first.eventId : null
}

/** 几场候选会都在同一个项目里时，项目先替人选上。 */
export function linkDealOf(candidateEvents: ReadonlyArray<{ dealId: string }>): string | null {
  const first = candidateEvents[0]
  return first && candidateEvents.every((event) => event.dealId === first.dealId) ? first.dealId : null
}

export interface FaTracklogChangeRow {
  label: string
  /** 改以前。还没有对接记录时是 null。 */
  before: string | null
  after: string
}

/** 对接记录里改了的几项。没变的不列。 */
export function tracklogChangesOf(change: NonNullable<FaMeetingInboxView['tracklog']>, t: (key: string) => string): FaTracklogChangeRow[] {
  const day = (value: string | null): string => (value ? value.slice(5, 10) : '')
  const step = (text: string | null, due: string | null): string | null => (text ? [text, day(due)].filter(Boolean).join(' · ') : null)
  const ticks = (items: ReadonlyArray<{ label: string; date: string | null }>): string | null =>
    items.map((tick) => [tick.label, day(tick.date)].filter(Boolean).join(' ')).join('、') || null
  const candidates: ReadonlyArray<readonly [string, string | null, string | null]> = [
    [t('faWorkbench:mtg.followStatus'), change.before.followStatus, change.after.followStatus],
    [t('faWorkbench:mtg.disposition'), change.before.disposition, change.after.disposition],
    [t('faWorkbench:mtg.nextAction'), step(change.before.nextAction, change.before.nextDueAt), step(change.after.nextAction, change.after.nextDueAt)],
    [t('faWorkbench:mtg.owed'), change.before.owed, change.after.owed],
    [t('faWorkbench:mtg.ticks'), ticks(change.before.ticks), ticks(change.after.ticks)],
  ]
  return candidates.flatMap(([label, before, after]) => (
    after && after !== before ? [{ label, before: change.exists ? before ?? '—' : null, after }] : []
  ))
}

/** 一段时间的说法：同一天是“11-27 16:00–16:30”，跨天把结束那一天也写上。 */
export function faPeriod(startIso: string | null, endIso: string | null, locale: AppLocale): string {
  const start = faMonthDayTime(startIso, locale)
  if (!start || !endIso) return start
  const sameDay = faMonthDay(startIso) === faMonthDay(endIso)
  return `${start}–${sameDay ? faClock(endIso, locale) : faMonthDayTime(endIso, locale)}`
}

/** 日期的说法。截止日这类本来就是“年-月-日”的文字直接取月日，不绕时区；带时刻的照常格式化。 */
export function faDayLabel(value: string, now = new Date()): string {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value)
  return plain ? (plain[1] === String(now.getFullYear()) ? value.slice(5) : value) : faMonthDay(value, now)
}

/** 确认时交给人勾掉的东西，现在留没留。 */
export interface FaDraftPicks {
  keepTodos: ReadonlySet<number>
  keepSchedule: boolean
  keepFollowStatus: boolean
  /** 人改了的态度；没改是 null。 */
  disposition: string | null
}

/** 确认一条会后整理时的取舍：只写不要的和改过的。 */
export function selectionOf(picks: FaDraftPicks, todoCount: number): { skipTodos?: number[]; skipSchedule?: boolean; disposition?: string; skipFollowStatus?: boolean } {
  const skipTodos = Array.from({ length: todoCount }, (_, index) => index).filter((index) => !picks.keepTodos.has(index))
  return {
    ...(skipTodos.length > 0 ? { skipTodos } : {}),
    ...(picks.keepSchedule ? {} : { skipSchedule: true }),
    ...(picks.disposition ? { disposition: picks.disposition } : {}),
    ...(picks.keepFollowStatus ? {} : { skipFollowStatus: true }),
  }
}

/** 要点出自哪几段：它引到的记录落在哪些段里。一段都对不上就不写。 */
export function pointSectionsOf(
  sources: readonly string[],
  sections: ReadonlyArray<{ key: string; lines: ReadonlyArray<{ source?: string }> }>,
): string[] {
  const wanted = new Set(sources)
  return sections
    .filter((section) => section.lines.some((line) => line.source !== undefined && wanted.has(line.source)))
    .map((section) => section.key)
}

/** “动态”里一条会议记录能不能点开原文。 */
export const entryOpensDocument = (entry: FaMeetingProjectEntry): boolean => entry.kind === 'brief' || entry.documentId !== null
