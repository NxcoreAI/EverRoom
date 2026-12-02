/** 立项评估的只读形状：状态块要判断填完没有。 */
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