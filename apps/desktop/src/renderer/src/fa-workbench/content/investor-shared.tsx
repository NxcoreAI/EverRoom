/**
 * 投资人块共用的几样东西：跟进状态的颜色、态度、反馈条目、称呼日期这类小工具。
 * 明细、面板、按周安排几个文件都从这里取，免得各写一份。
 */
import type { FaCalendarEvent, FaDealTracklog, FaInvestmentFirm } from '../../../../shared/fa-data'
import { faClock } from '../format'
import { faDay, tickDateOf, tickIsOn } from './model'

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

/* ── 一家机构在一个项目里的推进进度 ── */

/** 交接环节本身的状态：还没开始、正在这里、做完了、这一环不走。 */
export type StageState = 'done' | 'current' | 'todo' | 'skip'

export interface StageStep {
  /** 这一条进度条上的一段；提前打勾会一下补满这一段。 */
  keys: readonly string[]
  state: StageState
  /** 这一段的日期：开始日，不是结束日。打了勾的环节用打勾的日期。 */
  date: string | null
}

/** 环节的先后：和跟进状态一致，从刚接触走到交割。 */
export const STAGE_KEYS = [
  { key: 'nda_sent', label: 'faWorkbench:tick.nda' },
  { key: 'teaser_sent', label: 'faWorkbench:tick.teaser' },
  { key: 'bp_sent', label: 'faWorkbench:tick.bp' },
  { key: 'fm_sent', label: 'faWorkbench:tick.fm' },
  { key: 'dp_sent', label: 'faWorkbench:tick.dp' },
  { key: 'dd_materials_sent', label: 'faWorkbench:tick.dd' },
  { key: 'ts_issued', label: 'faWorkbench:tick.tsIssued' },
  { key: 'ts_signed', label: 'faWorkbench:tick.tsSigned' },
  { key: 'spa_sha_issued', label: 'faWorkbench:tick.spaIssued' },
  { key: 'spa_sha_signed', label: 'faWorkbench:tick.spaSigned' },
  { key: 'payment_sent', label: 'faWorkbench:tick.pay' },
] as const

/**
 * 十一个环节各在哪一步。勾是按文件披露记的，TS 和 SPA 各分“机构发出”和“完成签署”两步，共十一项。
 * 还没打勾时看跟进状态落在哪：Hold、Pass、已推荐这类没有对应环节的，按上一次到了哪一段算。
 */
const STAGE_OF_STATUS: ReadonlyArray<readonly [readonly string[], string]> = [
  [['已交割'], 'payment_sent'],
  [['三方尽调中'], 'dd_materials_sent'],
  [['持续跟进中'], 'bp_sent'],
  [['已路演', '待路演'], 'teaser_sent'],
  [['已推荐', '待推荐'], 'nda_sent'],
]

const STAGE_INDEX = new Map<string, number>(STAGE_KEYS.map((stage, index) => [stage.key, index]))

/**
 * 时间线：每个环节在什么时候开始。一轮推进里先谈保密再发材料（线上版的惯例），
 * 所以匿名概要之前补一段保密协议，十一个环节排成这条线。
 */
const STAGE_TIMELINE: readonly string[] = STAGE_KEYS.map((stage) => stage.key)
/** 一段进度条对应一个环节：提前打了后面的勾，前面的环节一并算做完，并画一条线。 */
const STAGE_SEGMENTS: ReadonlyArray<readonly string[]> = STAGE_TIMELINE.map((key) => [key])

function stageIndexOf(key: string): number {
  return STAGE_INDEX.get(key) ?? -1
}

/** 现在走到第几个环节（0–10）。先看碰到的第一个没打勾的勾；都打了就是最后一个。 */
function currentStageIndex(row: FaDealTracklog): number {
  const firstOpen = STAGE_TIMELINE.findIndex((key) => !tickIsOn(row, key as never))
  if (firstOpen < 0) return STAGE_TIMELINE.length - 1
  const byStatus = STAGE_OF_STATUS.find(([statuses]) => statuses.includes(row.follow_status))?.[1] ?? ''
  const statusAt = stageIndexOf(byStatus)
  // 跟进状态已经往前走了（规则会自动前进），以状态为准；否则就是下一个还没打的勾。
  if (statusAt > firstOpen && byStatus) return Math.min(statusAt, STAGE_TIMELINE.length - 1)
  return firstOpen
}

/** 推进进度：十一个环节，每个给状态和日期。已交割的机构整条走完。 */
export function followProgress(row: FaDealTracklog): { steps: StageStep[]; current: number } {
  const closed = row.follow_status === '已交割'
  const landed = closed ? STAGE_SEGMENTS.length - 1 : currentStageIndex(row)
  const doneUntil = STAGE_TIMELINE.reduce((top, key, index) => (tickIsOn(row, key as never) && index > top ? index : top), -1)
  const steps = STAGE_SEGMENTS.map((keys) => {
    const head = keys[0]!
    const covered = keys.some((key) => stageIndexOf(key) <= doneUntil)
    const before = keys.every((key) => stageIndexOf(key) < landed)
    const on = !closed && keys.some((key) => stageIndexOf(key) === landed)
    const state: StageState = closed || covered || before ? 'done' : on ? 'current' : 'todo'
    const dateKey = keys.find((key) => tickIsOn(row, key as never)) ?? head
    const date = tickIsOn(row, dateKey as never) ? tickDateOf(row, dateKey as never) : null
    return { keys, state, date: state === 'done' || state === 'current' ? date : null }
  })
  return { steps, current: landed }
}

/** 这一段的日期按天写；时刻统一按天显示。 */
const dayLabel = (iso: string | null): string => (iso ? faDay(new Date(iso)) : '')

export { DISPOSITION_LABEL, DISPOSITIONS, FOLLOW_TONE, STAGE_TIMELINE, clockOf, dayLabel, dayOf, feedbacksOf, firmNameOf, legacyFeedbackOf, meetingTypesOf, snapshotOf, weekdayOf }
export type { FeedbackEntry }
