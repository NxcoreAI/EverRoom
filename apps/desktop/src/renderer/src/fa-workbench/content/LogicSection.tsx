/**
 * 资料页的立项判断卡（2026-12-10 按第三阶段方案 C1 重做）。
 *
 * 场景：立项评估回答“投不投这个项目”。一页判断卡，从上到下给：
 * 1. 上面一句投资逻辑，点“编辑”在行里改；
 * 2. 结论（投 / 观察 / 不投）、三条主要理由、风险点、与竞品对比、决策人和日期；
 * 3. 评估构成（会议、参会人、五项评分、纪要）收进展开层，默认不展示。
 * 没有评估时只给一行说明和“开始评估”，不画空表格。
 *
 * 判断卡的结论、三条理由、风险、决定日期存在评估资源本地就有的备注列里（见网关的 call-report-note），
 * 接口上按单独字段给出（verdict / review_reasons / review_risks / review_decided_at），这里不碰 JSON。
 * 决策人是项目的负责人；与竞品对比是评估里的“竞争 FA”那一项。
 */
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealCallReport } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { personName, useFaLibrary, useFaWrite, optionsOf } from './FaLibrary'
import { faMoney } from '../format'
import { faShortDay } from './model'
import {
  FaButton,
  FaCxError,
  FaFieldRow,
  FaInline,
  FaLink,
  FaPill,
  FaSelect,
} from './atoms'
import { PeopleSelect } from './PeopleSelect'
import { evalText } from './evalText'
import { VERDICTS, VERDICT_LABEL, VERDICT_TONE, reasonsOf, reviewOf, verdictOf, type ReviewCard } from './review'
import { FaStatus } from '../primitives'

const SCORES: ReadonlyArray<{ key: string; na: string; label: string }> = [
  { key: 'score_industry', na: 'score_industry_na', label: 'faWorkbench:eval.industry' },
  { key: 'score_team', na: 'score_team_na', label: 'faWorkbench:eval.team' },
  { key: 'score_competitiveness', na: 'score_competitiveness_na', label: 'faWorkbench:eval.competitiveness' },
  { key: 'score_financials', na: 'score_financials_na', label: 'faWorkbench:eval.financials' },
  { key: 'score_valuation', na: 'score_valuation_na', label: 'faWorkbench:eval.valuation' },
]
const NOTES: ReadonlyArray<{ key: 'business_details' | 'team_background' | 'funding_history_expectation' | 'meeting_notes'; label: string }> = [
  { key: 'business_details', label: 'faWorkbench:eval.noteBusiness' },
  { key: 'team_background', label: 'faWorkbench:eval.noteTeam' },
  { key: 'funding_history_expectation', label: 'faWorkbench:eval.noteFinancials' },
  { key: 'meeting_notes', label: 'faWorkbench:eval.notePlan' },
]
const REASON_COUNT = 3

/** 核心老股东：姓名、持股、这一轮跟不跟。存成一段 JSON。 */
interface Shareholder {
  name: string
  stake: string
  follow: boolean
}

export function shareholdersOf(report: FaDealCallReport | null): Shareholder[] {
  if (!report || !Array.isArray(report.core_shareholders)) return []
  return report.core_shareholders.filter((item): item is Shareholder =>
    Boolean(item) && typeof item === 'object' && typeof (item as Shareholder).name === 'string')
}

/** 一个项目只有一份立项评估。没有就现建一份空的，边填边存。 */
export function useCallReport(dealId: string) {
  const { rows } = useFaLibrary()
  const write = useFaWrite()
  const report = rows?.deal_call_reports.find((row) => row.deal_id === dealId) ?? null
  const save = (fields: Partial<FaDealCallReport>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deal_call_reports', report!.id, fields as never)
    rowsApi.apply('deal_call_reports', saved)
  })
  const create = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.create('deal_call_reports', { deal_id: dealId, ...fields } as never)
    rowsApi.apply('deal_call_reports', saved)
  })
  return { report, save, create, busy: write.busy, error: write.error }
}

function isBlank(value: number | null | undefined): boolean {
  return value === null || value === undefined
}

/** 立项评估里的金额显示成元（接口上都是元；旧库的单位由网关按登记表换算好）。档案块也用这一个。 */
export function moneyOf(value: number | null, locale: Parameters<typeof faMoney>[2], t: Parameters<typeof faMoney>[3]): string {
  return faMoney(value, '元', locale, t) ?? ''
}

/** 立项评估里金额一格的输入：按元填，只收非负数字；空就是没填（null）；不是数、负数时返回 undefined，表示不收。 */
export function evalAmountInput(raw: string): number | null | undefined {
  const text = raw.replace(/[,，\s]/gu, '')
  if (!text) return null
  if (!/^\d+$|^\d+\.\d+$/u.test(text)) return undefined
  return Number(text)
}

/** 评估里判断卡那一组字段，写接口时只送这几列。 */
export type CardFields = Pick<FaDealCallReport, 'verdict' | 'review_reasons' | 'review_risks' | 'review_decided_at'>

/** 从评估那一行读出判断卡。 */
export function cardOf(report: FaDealCallReport | null): ReviewCard {
  if (!report) return reviewOf('')
  return {
    verdict: verdictOf(report.verdict),
    reasons: Array.isArray(report.review_reasons) ? report.review_reasons : [],
    risks: report.review_risks ?? '',
    decidedAt: report.review_decided_at ?? '',
  }
}

/** 判断卡改了一样，写哪几列。草稿里重复的理由在这里去掉，最多三条。 */
export function cardFieldsOf(card: ReviewCard): CardFields {
  return {
    verdict: card.verdict ?? '',
    review_reasons: reasonsOf(card),
    review_risks: card.risks,
    review_decided_at: card.decidedAt,
  }
}

/**
 * 投资逻辑与立项判断卡。evaluating 打开时不再提示“尚未完成”，直接看评估的构成。
 */
export function LogicSection({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const write = useFaWrite()
  const { rows } = useFaLibrary()
  const { report, create, error } = useCallReport(project.dealId)
  const deal = project.deal
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const card = cardOf(report)
  // 还没定结论、也没有理由时，判断卡显示成“等你判断”的样子，点一下从第一条理由写起。
  const owner = deal.deal_owner ? personName(rows, deal.deal_owner, t) : ''
  const saveDeal = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields as never)
    rowsApi.apply('deals', saved)
  })

  const startEdit = () => {
    setDraft(deal.investment_logic ?? '')
    setEditing(true)
  }
  const saveEdit = () => {
    void saveDeal({ investment_logic: draft.trim() || null })
    setEditing(false)
  }

  /** 判断卡上的改动：有评估就改，没有就先建。 */
  const saveCard = (next: ReviewCard) => {
    const fields = cardFieldsOf(next)
    if (report) {
      void write.run(async (data, rowsApi) => {
        rowsApi.apply('deal_call_reports', await data.update('deal_call_reports', report.id, fields as never))
      })
    } else {
      void create(fields as Record<string, unknown>)
    }
  }

  return (
    <section className="fa-cx fa-doc-sec" aria-label={t('faWorkbench:review.title')}>
      <div className="fa-doc-head">
        <h2 className="fa-doc-title">{t('faWorkbench:review.title')}</h2>
        {editing ? null : <button type="button" className="fa-doc-textlink" onClick={startEdit}>{t('faWorkbench:res.edit')}</button>}
      </div>
      <div className="fa-doc-body">
        {editing ? (
          <div className="fa-doc-logic-edit">
            <textarea
              className="fa-doc-textarea"
              aria-label={t('faWorkbench:prof.thesis')}
              rows={4}
              value={draft}
              onChange={(event) => { setDraft(event.currentTarget.value) }}
            />
            <div className="fa-doc-logic-acts">
              <button type="button" className="fa-doc-textlink" onClick={() => { setEditing(false) }}>{t('faWorkbench:content.cancel')}</button>
              <button type="button" className="fa-doc-btn fa-doc-btn-primary" onClick={saveEdit}>{t('faWorkbench:content.save')}</button>
            </div>
          </div>
        ) : (
          <p className={deal.investment_logic ? 'fa-doc-logic' : 'fa-doc-logic fa-doc-logic-empty'}>
            {deal.investment_logic || t('faWorkbench:res.logicEmpty')}
          </p>
        )}

        {report ? (
          <EvalDetail
            project={project}
            report={report}
            card={card}
            owner={owner}
            onCard={saveCard}
          />
        ) : (
          <div className="fa-doc-eval-line">
            <span className="fa-doc-eval-dot" aria-hidden="true" />
            <span className="fa-doc-eval-text">{t('faWorkbench:res.evalPending')}</span>
            <button type="button" className="fa-doc-textlink fa-doc-textlink-accent" onClick={() => { void create({}) }}>{t('faWorkbench:res.evalStart')}</button>
          </div>
        )}
        {error ? <FaCxError>{error.message}</FaCxError> : null}
        {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      </div>
    </section>
  )
}

/** 一行理由的文字输入：回车保存，Esc 取消。 */
function ReasonLine({ index, value, label, onSave }: {
  index: number
  value: string
  label: string
  onSave: (next: string) => void
}) {
  return (
    <li className="fa-rc-reason">
      <span className="fa-rc-reason-n num-tabular" aria-hidden="true">{index + 1}</span>
      <FaInline label={label} value={value} onSave={(next) => { onSave(next) }} />
    </li>
  )
}

/**
 * 判断卡本体。上半是结论和四条判断依据；下半默认收起评估构成。
 */
function EvalDetail({ project, report, card, owner, onCard }: {
  project: FaListedProject
  report: FaDealCallReport
  card: ReviewCard
  owner: string
  onCard: (next: ReviewCard) => void
}) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const { save } = useCallReport(project.dealId)
  const options = optionsOf(rows)
  const [detailOpen, setDetailOpen] = useState(false)
  const [scoring, setScoring] = useState<null | 'industry' | 'team' | 'competitiveness' | 'financials' | 'valuation' | 'notes'>(null)
  const [adding, setAdding] = useState<{ name: string; stake: string } | null>(null)
  const scored = SCORES.filter((score) => report[score.key as keyof FaDealCallReport] !== null || report[score.na as keyof FaDealCallReport])
  const total = scored.reduce((sum, score) => {
    const value = report[score.key as keyof FaDealCallReport]
    return sum + (typeof value === 'number' ? value : 0)
  }, 0)
  const percent = scored.length ? Math.round((total / (scored.length * 5)) * 100) : 0
  const shareholders = shareholdersOf(report)
  const attendees: string[] = Array.isArray(report.internal_attendees) ? report.internal_attendees : []
  const reasons = reasonsOf(card)
  const decidedOn = card.verdict ? (card.decidedAt || report.updated_at.slice(0, 10)) : ''

  const saveOrCreate = (fields: Record<string, unknown>) => {
    void save(fields as Partial<FaDealCallReport>)
  }
  const patch = (fields: Partial<ReviewCard>) => onCard({ ...card, ...fields })
  // 金额格不收的输入：记下是哪一格、停在那格不再存，避免把旧值改写成 0。
  const [badFields, setBadFields] = useState<ReadonlySet<string>>(new Set())
  const saveEvalAmount = (key: 'expected_funding_amount' | 'expected_valuation_amount', raw: string): boolean => {
    const value = evalAmountInput(raw)
    if (value === undefined) {
      setBadFields((current) => new Set(current).add(key))
      return false
    }
    setBadFields((current) => {
      if (!current.has(key)) return current
      const next = new Set(current)
      next.delete(key)
      return next
    })
    saveOrCreate({ [key]: value })
    return true
  }

  const rivals = (report.competing_fa || '').trim()

  return (
    <div className="fa-rc">
      <div className="fa-rc-verdict">
        <span className="fa-rc-verdict-k">{t('faWorkbench:review.verdict')}</span>
        <span className="fa-rc-verdict-picks" role="group" aria-label={t('faWorkbench:review.verdict')}>
          {VERDICTS.map((verdict) => (
            <FaPill
              key={verdict}
              className={`fa-rc-pick fa-rc-pick-${verdict}`}
              on={card.verdict === verdict}
              onClick={() => { patch({ verdict: card.verdict === verdict ? null : verdict, decidedAt: card.verdict === verdict ? '' : card.decidedAt || new Date().toISOString().slice(0, 10) }) }}
            >
              {t(VERDICT_LABEL[verdict])}
            </FaPill>
          ))}
        </span>
        {card.verdict ? (
          <FaStatus tone={VERDICT_TONE[card.verdict]}>{t(VERDICT_LABEL[card.verdict])}</FaStatus>
        ) : <span className="fa-rc-muted">{t('faWorkbench:review.undecided')}</span>}
        <div className="fa-rc-facts">
          <div className="fa-rc-fact">
            <span className="fa-rc-fact-k">{t('faWorkbench:review.decidedBy')}</span>
            <b>{owner || <span className="fa-rc-muted">{t('faWorkbench:review.noOwner')}</span>}</b>
            <span className="fa-rc-fact-sub">
              {decidedOn ? t('faWorkbench:review.decidedOn', { date: faShortDay(decidedOn) }) : t('faWorkbench:review.notDecided')}
            </span>
          </div>
          <div className="fa-rc-fact">
            <span className="fa-rc-fact-k">{t('faWorkbench:eval.competing')}</span>
            <b>{rivals || <span className="fa-rc-muted">{t('faWorkbench:review.noRival')}</span>}</b>
          </div>
        </div>
      </div>

      <div className="fa-rc-grid">
        <div className="fa-rc-block">
          <div className="fa-rc-block-head">
            <span className="fa-rc-block-k">{t('faWorkbench:review.reasons')}</span>
            <span className="fa-rc-muted num-tabular">{reasons.length} / {REASON_COUNT}</span>
          </div>
          <ol className="fa-rc-reasons">
            {Array.from({ length: REASON_COUNT }, (_, index) => (
              <ReasonLine
                key={index}
                index={index}
                value={reasons[index] ?? ''}
                label={t('faWorkbench:review.reasonN', { n: index + 1 })}
                onSave={(next) => {
                  const grown = reasons.slice(0, REASON_COUNT)
                  grown[index] = next
                  onCard({ ...card, reasons: reasonsOf({ ...card, reasons: grown }) })
                }}
              />
            ))}
          </ol>
        </div>

        <div className="fa-rc-block">
          <div className="fa-rc-block-head">
            <span className="fa-rc-block-k">{t('faWorkbench:review.risks')}</span>
          </div>
          <div className="fa-rc-risks-box">
            <p className="fa-rc-risks">
              <FaInline
                label={t('faWorkbench:review.risks')}
                value={card.risks}
                display={card.risks.trim() ? undefined : <span className="fa-rc-muted">{t('faWorkbench:review.noRisks')}</span>}
                kind="textarea"
                onSave={(next) => { patch({ risks: next }) }}
              />
            </p>
          </div>
          <div className="fa-rc-decided">
            <span className="fa-rc-block-k">{t('faWorkbench:review.decidedAt')}</span>
            <FaInline
              label={t('faWorkbench:review.decidedAt')}
              value={card.decidedAt}
              display={card.decidedAt ? faShortDay(card.decidedAt) : <span className="fa-rc-muted">{t('faWorkbench:review.pickDate')}</span>}
              kind="date"
              onSave={(next) => { patch({ decidedAt: next }) }}
            />
          </div>
        </div>
      </div>

      {/* 评估构成：会议、参会人、五项评分、纪要。默认收起。 */}
      <div className="fa-rc-detail">
        <button
          type="button"
          className="fa-rc-detail-toggle"
          aria-expanded={detailOpen}
          onClick={() => { setDetailOpen((open) => !open) }}
        >
          {detailOpen ? <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" /> : <ChevronRight size={14} strokeWidth={1.8} aria-hidden="true" />}
          <span>{t('faWorkbench:review.composition')}</span>
          {scored.length ? <span className="fa-rc-detail-score num-tabular">{t('faWorkbench:review.scoreLabel', { n: percent })}</span> : null}
          <span className="fa-rc-detail-sub">{t('faWorkbench:review.compositionCount', { n: scored.length, total: SCORES.length })}</span>
          {scored.length ? (
            <span className="fa-rc-mini-bars" aria-hidden="true">
              {SCORES.map((score) => {
                const value = report[score.key as keyof FaDealCallReport] as number | null
                const pct = typeof value === 'number' ? Math.min(100, Math.max(0, value * 20)) : 0
                return (
                  <span key={score.key} className="fa-rc-smb">
                    <span>{t(score.label)}</span>
                    <span className="fa-rc-smb-track"><i style={{ width: `${pct}%` }} /></span>
                  </span>
                )
              })}
            </span>
          ) : null}
        </button>
        {detailOpen ? (
          <div className="fa-rc-detail-body">
            <div className="fa-sheet fa-cx-fgroup">
              <FaFieldRow name={t('faWorkbench:eval.when')}>
                <FaInline label={t('faWorkbench:eval.when')} value={report.meeting_date} kind="date" onSave={(value) => { saveOrCreate({ meeting_date: value }) }} />
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.theirs')}>
                <FaInline label={t('faWorkbench:eval.theirs')} value={report.client_attendees} onSave={(value) => { saveOrCreate({ client_attendees: value }) }} />
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.ask')}>
                <FaInline
                  label={t('faWorkbench:eval.ask')}
                  value={isBlank(report.expected_funding_amount) ? '' : String(report.expected_funding_amount)}
                  display={moneyOf(report.expected_funding_amount, locale, t) || undefined}
                  kind="number"
                  invalid={badFields.has('expected_funding_amount')}
                  onSave={(value) => saveEvalAmount('expected_funding_amount', value)}
                />
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.val')}>
                <FaInline
                  label={t('faWorkbench:eval.val')}
                  value={isBlank(report.expected_valuation_amount) ? '' : String(report.expected_valuation_amount)}
                  display={moneyOf(report.expected_valuation_amount, locale, t) || undefined}
                  kind="number"
                  invalid={badFields.has('expected_valuation_amount')}
                  onSave={(value) => saveEvalAmount('expected_valuation_amount', value)}
                />
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.competing')}>
                <FaSelect
                  aria-label={t('faWorkbench:eval.competing')}
                  value={report.competing_fa}
                  onChange={(event) => { saveOrCreate({ competing_fa: event.currentTarget.value }) }}
                >
                  <option value="">—</option>
                  <option value="没有">{t('faWorkbench:eval.competingNone')}</option>
                  {report.competing_fa && report.competing_fa !== '没有' && !(options.competing_fa ?? []).includes(report.competing_fa)
                    ? <option value={report.competing_fa}>{report.competing_fa}</option>
                    : null}
                  {(options.competing_fa ?? []).map((name) => <option key={name} value={name}>{name}</option>)}
                </FaSelect>
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.ours')}>
                <span className="fa-cx-ed-fb">
                  <span className="fa-cx-ef-text">{attendees.length ? attendees.map((id) => personName(rows, id, t)).join(t('faWorkbench:eval.attendeesSeparator')) : <span className="fa-cx-ov-muted">{t('faWorkbench:eval.oursMissing')}</span>}</span>
                  {attendees.length ? (
                    <span className="fa-cx-ef-acts">
                      {attendees.map((id) => (
                        <FaLink key={id} danger onClick={() => { saveOrCreate({ internal_attendees: attendees.filter((one) => one !== id) }) }}>
                          {t('faWorkbench:eval.oursRemove', { name: personName(rows, id, t) })}
                        </FaLink>
                      ))}
                    </span>
                  ) : null}
                </span>
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.oursAdd')}>
                <PeopleSelect rows={rows} value="" label={t('faWorkbench:eval.oursAdd')} exclude={attendees} onPick={(id) => { if (!attendees.includes(id)) saveOrCreate({ internal_attendees: [...attendees, id] }) }} />
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:eval.holders')}>
                <span className="fa-cx-ed-fbs">
                  {shareholders.length ? shareholders.map((holder, index) => (
                    <span key={`${holder.name}-${String(index)}`} className="fa-cx-ed-fb">
                      <span className="fa-cx-ef-text">{holder.name}{holder.stake ? ` · ${holder.stake}` : ''}{holder.follow ? ` · ${t('faWorkbench:eval.holderFollow')}` : ''}</span>
                      <span className="fa-cx-ef-acts">
                        <FaLink danger onClick={() => { saveOrCreate({ core_shareholders: shareholders.filter((_, at) => at !== index) as unknown[] }) }}>{t('faWorkbench:content.delete')}</FaLink>
                      </span>
                    </span>
                  )) : <span className="fa-cx-ov-muted">{t('faWorkbench:eval.holderNone')}</span>}
                  {adding ? (
                    <span className="fa-cx-fb-form">
                      <input className="fa-cx-inp" aria-label={t('faWorkbench:eval.holderName')} placeholder={t('faWorkbench:eval.holderName')} value={adding.name} onChange={(event) => { setAdding({ ...adding, name: event.currentTarget.value }) }} />
                      <input className="fa-cx-inp" aria-label={t('faWorkbench:eval.holderStake')} placeholder={t('faWorkbench:eval.holderStake')} value={adding.stake} onChange={(event) => { setAdding({ ...adding, stake: event.currentTarget.value }) }} />
                      <FaButton
                        size="sm" variant="primary" disabled={!adding.name.trim()}
                        onClick={() => {
                          saveOrCreate({ core_shareholders: [...shareholders, { name: adding.name.trim(), stake: adding.stake.trim(), follow: false }] as unknown[] })
                          setAdding(null)
                        }}
                      >
                        {t('faWorkbench:content.save')}
                      </FaButton>
                      <FaLink onClick={() => { setAdding(null) }}>{t('faWorkbench:content.cancel')}</FaLink>
                    </span>
                  ) : <FaLink onClick={() => { setAdding({ name: '', stake: '' }) }}>{t('faWorkbench:eval.holderAdd')}</FaLink>}
                </span>
              </FaFieldRow>

              {/* 五项评分：平时只画分数。点一个分数，它后面展开 1–5 的胶囊，直接选；选完收回去 */}
              <div className="fa-cx-scores">
                {SCORES.map((score) => {
                  const value = report[score.key as keyof FaDealCallReport] as number | null
                  const na = Boolean(report[score.na as keyof FaDealCallReport])
                  const editing = scoring === (score.key.replace('score_', '') as NonNullable<typeof scoring>)
                  const pick = (next: string) => {
                    saveOrCreate({
                      [score.key]: next === t('faWorkbench:eval.notApplicable') || !next ? null : Number(next),
                      [score.na]: next === t('faWorkbench:eval.notApplicable'),
                    } as never)
                    setScoring(null)
                  }
                  return (
                    <span key={score.key} className="fa-cx-score">
                      <span className="fa-cx-score-k">{t(score.label)}</span>
                      <button
                        type="button"
                        className="fa-cx-fval"
                        title={t('faWorkbench:content.clickToEdit')}
                        aria-label={t(score.label)}
                        onClick={() => { setScoring(score.key.replace('score_', '') as NonNullable<typeof scoring>) }}
                      >
                        {na ? t('faWorkbench:eval.notApplicable') : value === null ? <span className="fa-cx-ov-muted">—</span> : value}
                      </button>
                      {editing ? (
                        <span className="fa-cx-score-pick" role="group" aria-label={t(score.label)}>
                          <FaPill on={na} onClick={() => { pick(t('faWorkbench:eval.notApplicable')) }}>{t('faWorkbench:eval.notApplicable')}</FaPill>
                          {['1', '2', '3', '4', '5'].map((n) => (
                            <FaPill key={n} on={!na && String(value) === n} onClick={() => { pick(n) }}>{n}</FaPill>
                          ))}
                        </span>
                      ) : null}
                    </span>
                  )
                })}
                <FaLink onClick={() => { setScoring(scoring === 'notes' ? null : 'notes') }}>{t('faWorkbench:eval.notesToggle')}</FaLink>
              </div>

              {/* 四项纪要 */}
              {scoring === 'notes' ? NOTES.map((note) => (
                <FaFieldRow key={note.key} name={t(note.label)} long>
                  <FaInline
                    label={t(note.label)}
                    value={report[note.key]}
                    display={evalText(report[note.key]) || undefined}
                    kind="textarea"
                    onSave={(value) => { saveOrCreate({ [note.key]: value } as never) }}
                  />
                </FaFieldRow>
              )) : null}
            </div>
            {badFields.size ? <FaCxError>{t('faWorkbench:eval.invalidAmount')}</FaCxError> : null}
          </div>
        ) : null}
        {!scored.length ? (
          <p className="fa-rc-note">
            <span aria-hidden="true">·</span>
            {t('faWorkbench:review.compositionEmpty')}
          </p>
        ) : null}
      </div>
    </div>
  )
}