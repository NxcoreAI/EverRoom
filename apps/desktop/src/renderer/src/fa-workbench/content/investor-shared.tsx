/**
 * 投资人块共用的几样东西：跟进状态的颜色、态度、反馈条目、称呼日期这类小工具。
 * 明细、面板、按周安排几个文件都从这里取，免得各写一份。
 */
import type { FaDealTracklog, FaInvestmentFirm } from '../../../../shared/fa-data'
import { faClock } from '../format'
import { faDay } from './model'

const FOLLOW_TONE: Record<string, string> = {
  已交割: 'strong_interest', 三方尽调中: 'watch', 持续跟进中: 'live', 已路演: 'live', 待路演: 'pending',
  已推荐: 'none', 待推荐: 'none', Hold: 'pending', Pass: 'pass',
}

/** 态度：和旧的接触记录、机构档案用同一套值。 */
const DISPOSITIONS = ['strong_interest', 'interest', 'watch', 'pass'] as const
const DISPOSITION_LABEL: Record<string, string> = {
  strong_interest: 'faWorkbench:disposition.strong_interest',
  interest: 'faWorkbench:disposition.interest',
  watch: 'faWorkbench:disposition.watch',
  pass: 'faWorkbench:disposition.pass',
}

/** 一条反馈。和线上版存的一样：日期、文字、谁记的、谁改的。 */
interface FeedbackEntry {
  date: string
  text: string
  created_by?: string | null
  updated_by?: string | null
}

function feedbacksOf(row: FaDealTracklog): FeedbackEntry[] {
  const raw = row.investor_feedbacks
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is FeedbackEntry =>
    Boolean(item) && typeof item === 'object' && typeof (item as FeedbackEntry).text === 'string')
}

/** 旧的单段反馈字段：照线上版的做法，把每一段拼成“250115：…”。 */
function snapshotOf(entries: FeedbackEntry[]): string {
  return entries.map((entry) => `${entry.date.replaceAll('-', '').slice(2)}：${entry.text}`).join('\n')
}

const weekdayOf = (day: string, locale: string): string =>
  new Date(`${day}T12:00:00`).toLocaleDateString(locale, { weekday: 'short' })

const dayOf = (iso: string | null | undefined): string => (iso ? faDay(new Date(iso)) : '')

/** 表单里用的 24 小时时刻，HH:MM。 */
const clockOf = (iso: string | null | undefined): string => (iso ? faClock(iso, 'en-US') : '')

function firmNameOf(firms: readonly FaInvestmentFirm[], id: string | null | undefined): string {
  return firms.find((firm) => firm.id === id)?.org_name ?? '—'
}
export { DISPOSITION_LABEL, DISPOSITIONS, FOLLOW_TONE, dayOf, clockOf, feedbacksOf, firmNameOf, snapshotOf, weekdayOf }
export type { FeedbackEntry }
