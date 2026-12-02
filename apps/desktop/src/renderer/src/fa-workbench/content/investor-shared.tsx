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

const LEGACY_LINE = /^\s*(\d{6})\s*[：:]\s*(.+)$/u

/**
 * 旧的单段反馈字段 investor_feedback 拆回一条条：一行是“250115：…”，认六位日期；
 * 认不出的行归到上一条；一条日期都认不出时，照线上版整段算一条。只读，用来补还没有条目化的历史。
 */
function legacyFeedbackOf(row: FaDealTracklog): FeedbackEntry[] {
  const raw = typeof row.investor_feedback === 'string' ? row.investor_feedback.trim() : ''
  if (!raw) return []
  const out: FeedbackEntry[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const match = LEGACY_LINE.exec(line)
    if (match) out.push({ date: `20${match[1]!.slice(0, 2)}-${match[1]!.slice(2, 4)}-${match[1]!.slice(4, 6)}`, text: match[2]!.trim() })
    else if (out.length) out[out.length - 1]!.text += `\n${line.trim()}`
    else out.push({ date: '', text: line.trim() })
  }
  return out
}

/** 开会要选的会议类型：选项表里没有中性的那三种时补上（少了就选不到，自动打勾那一条不触发）。 */
const MEETING_DEFAULTS: readonly string[] = ['投资人约见公司', '本机构约见投资人', '管理层访谈']
const meetingTypesOf = (listed: readonly string[]): string[] => [...listed, ...MEETING_DEFAULTS.filter((type) => !listed.includes(type))]

export { DISPOSITION_LABEL, DISPOSITIONS, FOLLOW_TONE, clockOf, dayOf, feedbacksOf, firmNameOf, legacyFeedbackOf, meetingTypesOf, snapshotOf, weekdayOf }
export type { FeedbackEntry }
