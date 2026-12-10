/** 立项评估的只读形状：状态块要判断填完没有，判断卡要判断决定了没有。 */
export interface FaCallReportLike {
  meeting_date: string
  client_attendees: string
  internal_attendees: string[]
  score_industry: number | null
  score_team: number | null
  score_competitiveness: number | null
  score_financials: number | null
  score_valuation: number | null
  score_industry_na: boolean
  score_team_na: boolean
  score_competitiveness_na: boolean
  score_financials_na: boolean
  score_valuation_na: boolean
  competing_fa: string
}

/** 四样齐了才算填完：会议时间、客户参会人、本机构参会人、五项评分（每项打了分或勾了不适用）。 */
export function evalComplete(report: FaCallReportLike | null): boolean {
  if (!report) return false
  if (!report.meeting_date || !(report.client_attendees ?? '').trim()) return false
  // 网关先建的空行可能缺这几列：按空值算，不抛错。
  if (!Array.isArray(report.internal_attendees) || report.internal_attendees.length === 0) return false
  const scores: Array<[number | null, boolean]> = [
    [report.score_industry, report.score_industry_na],
    [report.score_team, report.score_team_na],
    [report.score_competitiveness, report.score_competitiveness_na],
    [report.score_financials, report.score_financials_na],
    [report.score_valuation, report.score_valuation_na],
  ]
  return scores.every(([score, na]) => score !== null || na)
}

/* ── 判断卡 ── */

/** 立项结论：投、观察、不投。空串是还没定。 */
export const VERDICTS = ['invest', 'watch', 'pass'] as const
export type Verdict = (typeof VERDICTS)[number]
export const VERDICT_LABEL: Record<Verdict, string> = {
  invest: 'faWorkbench:review.invest',
  watch: 'faWorkbench:review.watch',
  pass: 'faWorkbench:review.pass',
}
/** 结论的颜色，和跟进状态用同一套。 */
export const VERDICT_TONE: Record<Verdict, string> = { invest: 'strong_interest', watch: 'watch', pass: 'pass' }
export const verdictOf = (value: string | null | undefined): Verdict | null =>
  VERDICTS.find((verdict) => verdict === value) ?? null

const REASONS_KEY = 'review_reasons'
const RISKS_KEY = 'review_risks'
const DECIDED_AT_KEY = 'review_decided_at'
const MAX_REASONS = 3

/** 判断卡存在本地备注列里的一段 JSON。云端没有这几列，同步时留在这台机器上。 */
export interface ReviewCard {
  verdict: Verdict | null
  /** 主要理由，最多三条。 */
  reasons: string[]
  risks: string
  /** 决定日期，YYYY-MM-DD。 */
  decidedAt: string
}

/** 把备注列拆成判断卡；认不出的内容算普通备注，不丢。 */
export function reviewOf(notes: string | null | undefined): ReviewCard {
  const empty: ReviewCard = { verdict: null, reasons: [], risks: '', decidedAt: '' }
  const raw = (notes ?? '').trim()
  if (!raw) return empty
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
    const record = parsed as Record<string, unknown>
    const reasons = Array.isArray(record[REASONS_KEY])
      ? record[REASONS_KEY].filter((item): item is string => typeof item === 'string').slice(0, MAX_REASONS)
      : []
    return {
      verdict: verdictOf(typeof record.verdict === 'string' ? record.verdict : null),
      reasons,
      risks: typeof record[RISKS_KEY] === 'string' ? record[RISKS_KEY] : '',
      decidedAt: typeof record[DECIDED_AT_KEY] === 'string' ? record[DECIDED_AT_KEY] : '',
    }
  } catch {
    return empty
  }
}

/** 判断卡写回备注列：没有内容时写空串，备注列保持为空。 */
export function reviewNotesOf(card: ReviewCard): string {
  const reasons = card.reasons.map((reason) => reason.trim()).filter(Boolean).slice(0, MAX_REASONS)
  const decidedAt = card.decidedAt.trim()
  if (!card.verdict && reasons.length === 0 && !card.risks.trim() && !decidedAt) return ''
  return JSON.stringify({
    verdict: card.verdict ?? '',
    [REASONS_KEY]: reasons,
    [RISKS_KEY]: card.risks.trim(),
    [DECIDED_AT_KEY]: decidedAt,
  })
}

/** 三条理由摆得下：去空、去掉超过三条的。 */
export function reasonsOf(card: ReviewCard): string[] {
  return card.reasons.map((reason) => reason.trim()).filter(Boolean).slice(0, MAX_REASONS)
}

/** 判断卡定了没有：三种资料里有两样就够答一页判断。 */
export function reviewStarted(card: ReviewCard): boolean {
  return Boolean(card.verdict) || reasonsOf(card).length > 0
}