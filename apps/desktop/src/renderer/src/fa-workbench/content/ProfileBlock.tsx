/**
 * 档案块：资料页后面的“其余基础档案”。状态在进展里改；轮次、拟融资在概览带上改。
 *
 * 摆法（2026-12-04 改）：
 * - 资料页最上面是摘要带（一句话简介、预计融资、已交割、顾问费），中间是项目资料、
 *   投资逻辑与立项评估、交割明细、团队与基础档案；这里只留那几段没装下的：
 *   协议里的其余几项、外部来源、投资逻辑以外的判断（拒绝原因）、立项评估（做了才画）。
 * - 同一件事只在一处写：一句话简介在摘要带，投资逻辑在“投资逻辑与立项评估”一段，
 *   负责人、团队、公司全称、创始人、地址在“团队与基础档案”一段，这里不再重复。
 * - 立项评估的分项分数、纪要在档案里直接改；纪要存的是线上导进来的网页格式，显示时去掉标签，空段不算填过。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealCallReport } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { isPerson, optionsOf, personKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import {
  FaActs,
  FaButton,
  FaCxError,
  FaCxSub,
  FaDash,
  FaFieldRow,
  FaInline,
  FaItem,
  FaLink,
  FaPill,
  FaSection,
  FaSelect,
} from './atoms'
import { PeopleSelect } from './PeopleSelect'
import { evalText } from './evalText'
import { shareholdersOf, useCallReport, moneyOf, evalAmountInput } from './LogicSection'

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

export { useCallReport }

/** 空值：null 可能不止 null，新补的行字段也可能是 undefined，显示成空而不是字面 undefined。 */
function isBlank(value: number | null | undefined): boolean {
  return value === null || value === undefined
}

export function ProfileBlock({ project, scope = 'legacy' }: { project: FaListedProject; scope?: 'legacy' | 'resources' }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const write = useFaWrite()
  const deal = project.deal
  const options = optionsOf(rows)
  const externalSources = ['投资人', '创始人', '其他']
  const resources = scope === 'resources'
  const teamMembers = Array.isArray(deal.team_members) ? deal.team_members : []
  const teamRoles = deal.team_member_roles && typeof deal.team_member_roles === 'object' ? deal.team_member_roles : {}
  const source = isPerson(deal.internal_source) ? deal.internal_source : ''
  const owner = isPerson(deal.deal_owner) ? deal.deal_owner : ''
  const team = teamMembers.filter(isPerson)

  const saveDeal = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields as never)
    rowsApi.apply('deals', saved)
  })

  return (
    <>
      {/* 负责人、团队、内部引荐在资料页的“团队与基础档案”一段。单独画档案块时（测试、别处复用）这里补上，免得改不了。 */}
      {resources ? null : (
        <>
          <FaSection title={t('faWorkbench:prof.source')}>
            <div className="fa-sheet fa-cx-fgroup">
              <FaFieldRow name={t('faWorkbench:prof.internal')}>
                <PeopleSelect rows={rows} value={source} label={t('faWorkbench:prof.internal')} exclude={[]} onPick={(id) => { void saveDeal({ internal_source: id }) }} onClear={() => { void saveDeal({ internal_source: null }) }} />
              </FaFieldRow>
              <FaFieldRow name={t('faWorkbench:prof.external')}>
                <FaInline
                  label={t('faWorkbench:prof.external')}
                  value={deal.external_source_type}
                  kind="select"
                  options={['', ...externalSources]}
                  onSave={(value) => { void saveDeal({ external_source_type: value }) }}
                />
              </FaFieldRow>
            </div>
          </FaSection>
          <FaSection title={t('faWorkbench:prof.team')} count={(owner ? 1 : 0) + team.length}>
            <div className="fa-sheet fa-cx-fgroup">
              <FaFieldRow name={t('faWorkbench:prof.owner')}>
                <PeopleSelect rows={rows} value={owner} label={t('faWorkbench:prof.owner')} exclude={[]} onPick={(id) => { void saveDeal({ deal_owner: id }) }} onClear={() => { void saveDeal({ deal_owner: null }) }} />
              </FaFieldRow>
              {team.map((member) => (
                <FaFieldRow key={member} name={teamRoles[member] ?? t('faWorkbench:prof.member')}>
                  <span className="fa-cx-ed-fb">
                    <span className="fa-cx-ef-text">{personName(rows, member, t)}</span>
                    <span className="fa-cx-ef-acts">
                      <FaLink danger onClick={() => { void saveDeal({ team_members: teamMembers.filter((id) => id !== member), team_member_roles: Object.fromEntries(Object.entries(teamRoles).filter(([id]) => id !== member)) }) }}>{t('faWorkbench:content.delete')}</FaLink>
                    </span>
                  </span>
                </FaFieldRow>
              ))}
              {(() => {
                const taken = [owner, ...team]
                const rest = (rows?.profiles ?? []).filter((profile) => profile.in_directory !== false && !taken.includes(personKey(profile)))
                return rest.length ? (
                  <FaFieldRow name={t('faWorkbench:prof.addMember')}>
                    <PeopleSelect
                      rows={rows}
                      value=""
                      label={t('faWorkbench:prof.addMember')}
                      exclude={taken}
                      onPick={(id) => { void saveDeal({ team_members: [...team, id], team_member_roles: { ...teamRoles, [id]: t('faWorkbench:prof.member') } }) }}
                    />
                  </FaFieldRow>
                ) : null
              })()}
            </div>
          </FaSection>
        </>
      )}

      {/* 其余几项在资料页的摘要带和四段里都有自己的位置：轮次、拟融资在概览带上。这里只留协议里没搬走的。 */}
      <FaSection title={t('faWorkbench:prof.agreement')} className={resources ? 'fa-srch-at-agreement' : undefined}>
        <div className="fa-sheet fa-cx-fgroup">
          <FaFieldRow name={t('faWorkbench:prof.startDate')}>
            <FaInline label={t('faWorkbench:prof.startDate')} value={deal.launch_date ?? ''} kind="date" onSave={(value) => { void saveDeal({ launch_date: value || null }) }} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.exclusive')}>
            <FaInline
              label={t('faWorkbench:prof.exclusive')}
              value={deal.is_exclusive ? t('faWorkbench:prof.yes') : t('faWorkbench:prof.no')}
              kind="select"
              options={[t('faWorkbench:prof.yes'), t('faWorkbench:prof.no')]}
              onSave={(value) => { void saveDeal({ is_exclusive: value === t('faWorkbench:prof.yes') }) }}
            />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.feeRate')}>
            <FaInline label={t('faWorkbench:prof.feeRate')} value={deal.fa_fee_rate} onSave={(value) => { void saveDeal({ fa_fee_rate: value }) }} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.external')}>
            <FaInline
              label={t('faWorkbench:prof.external')}
              value={deal.external_source_type}
              kind="select"
              options={['', ...externalSources]}
              onSave={(value) => { void saveDeal({ external_source_type: value }) }}
            />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.rejection')} long>
            <FaInline label={t('faWorkbench:prof.rejection')} value={deal.rejection_reason ?? ''} kind="textarea" onSave={(value) => { void saveDeal({ rejection_reason: value || null }) }} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.tracklogNote')} long>
            <FaInline label={t('faWorkbench:prof.tracklogNote')} value={deal.lose_reason ?? ''} kind="textarea" onSave={(value) => { void saveDeal({ lose_reason: value }) }} />
          </FaFieldRow>
        </div>
      </FaSection>

      {resources ? null : <EvalSection project={project} options={options} />}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </>
  )
}

/** 立项评估：一个项目一份，填完才能从 Leads 往下走。资料页那一段已经给了入口，资料页上的档案不再重复。 */
function EvalSection({ project, options }: { project: FaListedProject; options: Record<string, string[]> }) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const write = useFaWrite()
  const { report, save, create, error } = useCallReport(project.dealId)
  const [scoring, setScoring] = useState<null | 'industry' | 'team' | 'competitiveness' | 'financials' | 'valuation' | 'notes'>(null)
  const [adding, setAdding] = useState<{ name: string; stake: string } | null>(null)
  const scored = report ? SCORES.filter((score) => report[score.key as keyof FaDealCallReport] !== null || report[score.na as keyof FaDealCallReport]) : []
  const total = report ? scored.reduce((sum, score) => {
    const value = report[score.key as keyof FaDealCallReport]
    return sum + (typeof value === 'number' ? value : 0)
  }, 0) : 0
  const percent = scored.length ? Math.round((total / (scored.length * 5)) * 100) : 0
  const shareholders = shareholdersOf(report)
  // 立项评估行可能是网关先建的空行：数组列缺失时按空数组读。
  const attendees: string[] = Array.isArray(report?.internal_attendees) ? report.internal_attendees : []

  const saveOrCreate = (fields: Record<string, unknown>) => {
    if (report) void save(fields as Partial<FaDealCallReport>)
    else void create(fields)
  }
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

  if (!report) return null

  return (
    <FaSection
      className="fa-srch-at-eval"
      title={t('faWorkbench:eval.title')}
      count={scored.length ? percent : undefined}
      trailing={t('faWorkbench:content.updatedLead', { date: report.updated_at.slice(5, 10) })}
    >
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
        <FaFieldRow name={t('faWorkbench:eval.holders')} long>
          <span className="fa-cx-ed-fbs">
            {shareholders.length ? shareholders.map((holder, index) => (
              <span key={`${holder.name}-${String(index)}`} className="fa-cx-ed-fb">
                <span className="fa-cx-ef-text">{holder.name}{holder.stake ? ` · ${holder.stake}` : ''}{holder.follow ? ` · ${t('faWorkbench:eval.holderFollow')}` : ''}</span>
                <span className="fa-cx-ef-acts">
                  <FaLink danger onClick={() => {
                    saveOrCreate({ core_shareholders: shareholders.filter((_, at) => at !== index) as unknown[] })
                  }}>{t('faWorkbench:content.delete')}</FaLink>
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
                  {na ? t('faWorkbench:eval.notApplicable') : value === null ? <FaDash /> : value}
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
      {error ? <FaCxError>{error.message}</FaCxError> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaSection>
  )
}

export { FaActs, FaCxSub, FaItem }