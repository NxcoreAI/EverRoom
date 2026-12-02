/**
 * 档案块：按对象分组，值直接在行里改，改完即存。状态在进展里改；赛道、轮次在概览带上改。
 *
 * 摆法（2026-11-28 改）：
 * - 同一件事只在一处写。预计融资读项目的两个数（立项评估里的数只是一处来源），金额按元记、显示成万和亿，
 *   不再直接露出 150000000 这样的原数；一句话简介只留一份（档案里这份就是概览上显示的那份）。
 * - 没填的地方在“还缺什么”里说清楚，不摆一列短横。立项评估的构成（评分 70、纪要、本机构参会人）搬进这一张卡。
 * - 立项评估的分项分数、纪要在档案里直接改；纪要存的是线上导进来的网页格式，显示时去掉标签，空段不算填过。
 */
import { useState } from 'react'
import { useLocale, type Translate } from '@/i18n/LocaleContext'
import type { FaDealCallReport, FaDealClosing, FaProfile } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import type { FaLibraryRows } from './FaLibrary'
import { isPerson, optionsOf, personKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faMoney } from '../format'
import { useFaWorkbench } from '../FaWorkbenchContext'
import { FaFace } from '../avatar'
import { faLogoUrl } from '../roster'
import {
  FaActs,
  FaButton,
  FaConfirm,
  FaCxError,
  FaCxSub,
  FaFieldRow,
  FaDash,
  FaInline,
  FaItem,
  FaLink,
  FaPill,
  FaSection,
  FaSelect,
} from './atoms'
import { evalText } from './evalText'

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

/** 核心老股东：姓名、持股、这一轮跟不跟。存成一段 JSON。 */
interface Shareholder {
  name: string
  stake: string
  follow: boolean
}

function shareholdersOf(report: FaDealCallReport | null): Shareholder[] {
  if (!report || !Array.isArray(report.core_shareholders)) return []
  return report.core_shareholders.filter((item): item is Shareholder =>
    Boolean(item) && typeof item === 'object' && typeof (item as Shareholder).name === 'string')
}

/** 档案块用得到的一条立项评估。一个项目只有一份；没有就现建一份空的，边填边存。 */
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

/**
 * 选人的下拉。现在记着的这个人不在名单里时也列出来，免得下拉框显示成空的，一看像没填。
 * 选到“—”不算选中一个人：能清空的地方（负责人、内部来源）由 onClear 处理，加人的地方什么都不做。
 */
function PeopleSelect({ rows, value, label, exclude, onPick, onClear }: {
  rows: FaLibraryRows | null
  value: string
  label: string
  exclude: readonly string[]
  onPick: (id: string) => void
  onClear?: () => void
}) {
  const { t } = useLocale()
  // 离职的人不进下拉框；已经选中的人靠上面那条“名单外的值”也留得住。
  const people = (rows?.profiles ?? []).filter((profile) => profile.in_directory !== false && !exclude.includes(personKey(profile)))
  const known = people.some((profile) => personKey(profile) === value)
  const values = ['', ...(value && !known ? [value] : []), ...people.map(personKey)]
  return (
    <FaSelect
      aria-label={label}
      value={value}
      onChange={(event) => {
        const id = event.currentTarget.value
        // 设成了名单里没有的值时，下拉框会回到“—”：当作没选
        if (!values.includes(id)) return
        if (id) onPick(id)
        else onClear?.()
      }}
    >
      <option value="">—</option>
      {value && !known ? <option value={value}>{personName(rows, value, t)}</option> : null}
      {people.map((profile) => <option key={profile.id} value={personKey(profile)}>{personName(rows, personKey(profile), t)}</option>)}
    </FaSelect>
  )
}

/** 金额：按元记的数，显示成万、亿。没填就是空的。 */
/** 空值：null 可能不止 null，新补的行字段也可能是 undefined，显示成空而不是字面 undefined。 */
function isBlank(value: number | null | undefined): boolean {
  return value === null || value === undefined
}

function moneyOf(value: number | null, locale: Parameters<typeof faMoney>[2], t: Parameters<typeof faMoney>[3]): string {
  return faMoney(value, '元', locale, t) ?? ''
}

export function ProfileBlock({ project }: { project: FaListedProject }) {
  const { t, locale } = useLocale()
  const { rows, apply } = useFaLibrary()
  const write = useFaWrite()
  const { renameProject } = useFaWorkbench()
  const deal = project.deal
  const options = optionsOf(rows)
  const externalSources = ['投资人', '创始人', '其他']
  // 新项目补行时网关只写一部分列，数组和映射字段可能是 null 或缺失：按空值读，别让这一段把整页带崩。
  const teamMembers = Array.isArray(deal.team_members) ? deal.team_members : []
  const teamRoles = deal.team_member_roles && typeof deal.team_member_roles === 'object' ? deal.team_member_roles : {}
  // 负责人、内部来源、团队：线上库没填的人记成一位字符 N，在这里当作没填
  const source = isPerson(deal.internal_source) ? deal.internal_source : ''
  const owner = isPerson(deal.deal_owner) ? deal.deal_owner : ''
  const team = teamMembers.filter(isPerson)

  const saveDeal = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields as never)
    rowsApi.apply('deals', saved)
  })

  /* 换头像：选一张图存进本地文件库，再推到云端；项目的头像路径改成云端值，所有客户端共用。 */
  const [logoBusy, setLogoBusy] = useState(false)
  const [logoError, setLogoError] = useState<string | null>(null)
  const changeLogo = async (): Promise<void> => {
    const files = window.nxcore?.files
    const sync = window.nxcore?.faSync
    if (!files || !sync?.replaceDealLogo) {
      setLogoError(t('faWorkbench:content.unavailable'))
      return
    }
    setLogoError(null)
    setLogoBusy(true)
    try {
      const outcome = await files.pickAndImport({ roomId: project.roomId, extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] })
      const picked = outcome.find((item) => item.fileId)
      if (!picked?.fileId) {
        const skipped = outcome.find((item) => item.error ?? item.skippedReason)
        if (skipped) setLogoError(skipped.error ?? String(skipped.skippedReason))
        return
      }
      const result = await sync.replaceDealLogo(deal.id, picked.fileId)
      /* 云端已改好：界面上马上用云端路径，不用等下一轮同步。 */
      apply('deals', { ...deal, logo_url: result.objectKey })
    } catch (error) {
      setLogoError(error instanceof Error ? error.message : String(error))
    } finally {
      setLogoBusy(false)
    }
  }

  const missing = missingOf(project, rows, t)

  return (
    <>
      <FaSection title={t('faWorkbench:prof.identity')}>
        <div className="fa-sheet fa-cx-fgroup">
          <FaFieldRow name={t('faWorkbench:prof.shortName')}>
            <FaInline
              label={t('faWorkbench:prof.shortName')}
              value={deal.short_name}
              onSave={async (value) => {
                if (!value || value === deal.short_name) return
                const ok = await saveDeal({ short_name: value })
                if (ok) await renameProject(deal.room_id, value)
              }}
            />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.code')}>
            <FaInline label={t('faWorkbench:prof.code')} value={deal.project_code ?? ''} onSave={(value) => saveDeal({ project_code: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.fullName')}>
            <FaInline label={t('faWorkbench:prof.fullName')} value={deal.company_full_name ?? ''} onSave={(value) => saveDeal({ company_full_name: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.address')}>
            <FaInline label={t('faWorkbench:prof.address')} value={deal.company_address} onSave={(value) => saveDeal({ company_address: value })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.logo')}>
            <span className="fa-cx-is-logo">
              {/* 头像存云端，所有客户端共用；点它换一张。没有时是名字的缩写。 */}
              <button
                type="button"
                className="fa-cx-logo-btn"
                title={t('faWorkbench:prof.logoChange')}
                aria-label={t('faWorkbench:prof.logoChange')}
                disabled={logoBusy}
                onClick={() => { void changeLogo() }}
              >
                <FaFace who={{ roomId: deal.room_id, name: deal.short_name, logo: faLogoUrl(deal.logo_url) }} mood="calm" />
              </button>
              {logoBusy ? <FaCxSub>{t('faWorkbench:prof.logoSaving')}</FaCxSub> : null}
            </span>
          </FaFieldRow>
        </div>
      </FaSection>

      <FaSection title={t('faWorkbench:prof.founder')}>
        <div className="fa-sheet fa-cx-fgroup">
          <FaFieldRow name={t('faWorkbench:prof.founderName')}>
            <FaInline label={t('faWorkbench:prof.founderName')} value={deal.founder ?? ''} onSave={(value) => saveDeal({ founder: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.founderPhone')}>
            <FaInline label={t('faWorkbench:prof.founderPhone')} value={deal.founder_contact ?? ''} onSave={(value) => saveDeal({ founder_contact: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.round')}>
            <FaInline
              label={t('faWorkbench:prof.round')}
              value={deal.funding_round ?? ''}
              kind="select"
              options={['', ...(options.funding_round ?? [])]}
              onSave={(value) => saveDeal({ funding_round: value || null })}
            />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.fundingAmount')}>
            <FaInline label={t('faWorkbench:prof.fundingAmount')} value={deal.funding_amount ?? ''} onSave={(value) => saveDeal({ funding_amount: value || null })} />
          </FaFieldRow>
        </div>
      </FaSection>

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
              onSave={(value) => saveDeal({ external_source_type: value })}
            />
          </FaFieldRow>
        </div>
      </FaSection>

      <FaSection title={t('faWorkbench:prof.agreement')}>
        <div className="fa-sheet fa-cx-fgroup">
          <FaFieldRow name={t('faWorkbench:prof.startDate')}>
            <FaInline label={t('faWorkbench:prof.startDate')} value={deal.launch_date ?? ''} kind="date" onSave={(value) => saveDeal({ launch_date: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.signDate')}>
            <FaInline label={t('faWorkbench:prof.signDate')} value={deal.fa_signing_date ?? ''} kind="date" onSave={(value) => saveDeal({ fa_signing_date: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.expiry')}>
            <FaInline label={t('faWorkbench:prof.expiry')} value={deal.fa_expiry_date ?? ''} kind="date" onSave={(value) => saveDeal({ fa_expiry_date: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.exclusive')}>
            <FaInline
              label={t('faWorkbench:prof.exclusive')}
              value={deal.is_exclusive ? t('faWorkbench:prof.yes') : t('faWorkbench:prof.no')}
              kind="select"
              options={[t('faWorkbench:prof.yes'), t('faWorkbench:prof.no')]}
              onSave={(value) => saveDeal({ is_exclusive: value === t('faWorkbench:prof.yes') })}
            />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.feeRate')}>
            <FaInline label={t('faWorkbench:prof.feeRate')} value={deal.fa_fee_rate} onSave={(value) => saveDeal({ fa_fee_rate: value })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.ask')}>
            <span className="fa-cx-ov-ask">
              <FaInline
                label={t('faWorkbench:prof.askFrom')}
                value={isBlank(deal.estimated_funding_min) ? '' : String(deal.estimated_funding_min)}
                display={moneyOf(deal.estimated_funding_min, locale, t) || undefined}
                kind="number"
                onSave={(value) => saveDeal({ estimated_funding_min: value ? Number(value) : null })}
              />
              <span className="fa-cx-ov-muted">–</span>
              <FaInline
                label={t('faWorkbench:prof.askTo')}
                value={isBlank(deal.estimated_funding_max) ? '' : String(deal.estimated_funding_max)}
                display={moneyOf(deal.estimated_funding_max, locale, t) || undefined}
                kind="number"
                onSave={(value) => saveDeal({ estimated_funding_max: value ? Number(value) : null })}
              />
            </span>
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
            const open = (rows?.profiles ?? []).filter((profile: FaProfile) => !taken.includes(personKey(profile)))
            return open.length ? (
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

      <FaSection title={t('faWorkbench:prof.logic')}>
        <div className="fa-sheet fa-cx-fgroup">
          <FaFieldRow name={t('faWorkbench:prof.blurb')} long>
            <FaInline label={t('faWorkbench:prof.blurb')} value={deal.highlights ?? ''} kind="textarea" onSave={(value) => saveDeal({ highlights: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.thesis')} long>
            <FaInline label={t('faWorkbench:prof.thesis')} value={deal.investment_logic ?? ''} kind="textarea" onSave={(value) => saveDeal({ investment_logic: value || null })} />
          </FaFieldRow>
          <FaFieldRow name={t('faWorkbench:prof.rejection')} long>
            <FaInline label={t('faWorkbench:prof.rejection')} value={deal.rejection_reason ?? ''} kind="textarea" onSave={(value) => saveDeal({ rejection_reason: value || null })} />
          </FaFieldRow>
        </div>
      </FaSection>

      {missing.length ? (
        <FaSection title={t('faWorkbench:prof.missing')}>
          <div className="fa-sheet fa-cx-fgroup">
            <div className="fa-cx-ov-missing">
              {missing.map((line) => (
                <span key={line} className="fa-cx-ov-missing-item">{line}</span>
              ))}
            </div>
          </div>
        </FaSection>
      ) : null}

      <EvalSection project={project} options={options} />
      {project.life === 'won' ? <ClosingSection project={project} /> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </>
  )
}

/**
 * 还缺什么：按档案里的分组写清楚，不摆一列短横。
 * 只写有下判断价值的几样：签没签协议、协议还剩几天、负责人在不在、评估做没做完、联系方式。
 */
function missingOf(project: FaListedProject, rows: FaLibraryRows | null, t: Translate): string[] {
  // 已经结束的项目（丢掉、Pass）不再催它签协议、定负责人
  if (project.kind === 'ended') return []
  const deal = project.deal
  const out: string[] = []
  const report = rows?.deal_call_reports.find((row) => row.deal_id === project.dealId) ?? null
  const scored = report ? SCORES.filter((score) => report[score.key as keyof FaDealCallReport] !== null || report[score.na as keyof FaDealCallReport]).length : 0
  if (!deal.fa_signing_date) out.push(t('faWorkbench:prof.missingAgreement'))
  else if (deal.fa_expiry_date) {
    const left = Math.round((new Date(`${deal.fa_expiry_date}T00:00:00`).getTime() - Date.now()) / 86_400_000)
    if (left < 0) out.push(t('faWorkbench:prof.missingExpired', { n: -left }))
    else if (left <= 60) out.push(t('faWorkbench:prof.missingExpiring', { n: left }))
  }
  if (!isPerson(deal.deal_owner)) out.push(t('faWorkbench:prof.missingOwner'))
  if (!deal.founder_contact?.trim()) out.push(t('faWorkbench:prof.missingPhone'))
  if (!report) out.push(t('faWorkbench:prof.missingEval'))
  else if (scored < SCORES.length) out.push(t('faWorkbench:prof.missingScores', { n: SCORES.length - scored }))
  return out
}

/** 立项评估：一个项目一份，填完才能从 Leads 往下走。会议信息、核心老股东、五项评分、四段纪要。 */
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

  if (!report) {
    return (
      <FaSection className="fa-srch-at-eval" title={t('faWorkbench:eval.title')}>
        <div className="fa-sheet">
          <FaItem>
            <FaCxSub>{t('faWorkbench:eval.empty')}</FaCxSub>
            <FaActs section><FaButton size="sm" onClick={() => { void create({}) }}>{t('faWorkbench:eval.create')}</FaButton></FaActs>
          </FaItem>
        </div>
      </FaSection>
    )
  }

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
            onSave={(value) => { saveOrCreate({ expected_funding_amount: value ? Number(value) : null }) }}
          />
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:eval.val')}>
          <FaInline
            label={t('faWorkbench:eval.val')}
            value={isBlank(report.expected_valuation_amount) ? '' : String(report.expected_valuation_amount)}
            display={moneyOf(report.expected_valuation_amount, locale, t) || undefined}
            kind="number"
            onSave={(value) => { saveOrCreate({ expected_valuation_amount: value ? Number(value) : null }) }}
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
                  <FaLink key={id} danger onClick={() => { void saveOrCreate({ internal_attendees: attendees.filter((one) => one !== id) }) }}>
                    {t('faWorkbench:eval.oursRemove', { name: personName(rows, id, t) })}
                  </FaLink>
                ))}
              </span>
            ) : null}
          </span>
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:eval.oursAdd')}>
          <PeopleSelect rows={rows} value="" label={t('faWorkbench:eval.oursAdd')} exclude={attendees} onPick={(id) => { if (!attendees.includes(id)) void saveOrCreate({ internal_attendees: [...attendees, id] }) }} />
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:eval.holders')}>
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
      {error ? <FaCxError>{error.message}</FaCxError> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaSection>
  )
}

/** 交割明细：一行一家机构，记投资额、可收费投资额、费率。顾问费自动算，底下有合计。底下一行挑一家还没记的机构加进来。 */
function ClosingSection({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const [deleting, setDeleting] = useState<string | null>(null)
  const closings = rows?.deal_closings.filter((row) => row.deal_id === project.dealId) ?? []
  const firmOf = (id: string) => rows?.investment_firms.find((firm) => firm.id === id)?.org_name ?? '—'
  const sum = (key: 'investment_amount' | 'chargeable_amount' | 'fa_fee') => closings.reduce((total, row) => total + Number(row[key] ?? 0), 0)
  const open = project.tracklog.filter((row) => !closings.some((closing) => closing.firm_id === row.firm_id))

  const save = (row: FaDealClosing, fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deal_closings', row.id, fields as never)
    rowsApi.apply('deal_closings', saved)
  })

  const add = (firmId: string) => {
    void write.run(async (data, rowsApi) => {
      const saved = await data.create('deal_closings', {
        deal_id: project.dealId, firm_id: firmId, investor_type: '新股东',
        investment_amount: 0, chargeable_amount: 0, fee_rate: 0,
      } as never)
      rowsApi.apply('deal_closings', saved)
      reload()
    })
  }

  return (
    <FaSection className="fa-srch-at-closing" title={t('faWorkbench:closing.title')} count={closings.length}>
      <div className="fa-sheet fa-cx-closing">
        <div className="fa-cx-g fa-cx-head fa-cx-cl" aria-hidden="true">
          <span>{t('faWorkbench:closing.investor')}</span><span>{t('faWorkbench:closing.type')}</span><span>{t('faWorkbench:closing.amount')}</span>
          <span>{t('faWorkbench:closing.billable')}</span><span>{t('faWorkbench:closing.rate')}</span><span>{t('faWorkbench:closing.fee')}</span><span />
        </div>
        {closings.map((row) => (
          <div key={row.id} className="fa-cx-g fa-cx-cl">
            <span className="fa-cx-c-title">{firmOf(row.firm_id)}</span>
            <span>{row.investor_type}</span>
            <span><FaInline label={t('faWorkbench:closing.amount')} value={String(row.investment_amount)} kind="number" onSave={(value) => save(row, { investment_amount: Number(value) || 0 })} /></span>
            <span><FaInline label={t('faWorkbench:closing.billable')} value={String(row.chargeable_amount)} kind="number" onSave={(value) => save(row, { chargeable_amount: Number(value) || 0 })} /></span>
            <span><FaInline label={t('faWorkbench:closing.rate')} value={String(row.fee_rate)} kind="number" onSave={(value) => save(row, { fee_rate: Number(value) || 0 })} /></span>
            <span>{row.fa_fee.toLocaleString()}</span>
            <span>
              {deleting === row.id ? (
                <FaConfirm
                  text={t('faWorkbench:closing.deleteConfirm')}
                  onOk={() => {
                    void write.run(async (data, rowsApi) => { await data.remove('deal_closings', row.id); rowsApi.drop('deal_closings', row.id); reload() })
                    setDeleting(null)
                  }}
                  onCancel={() => { setDeleting(null) }}
                />
              ) : <FaLink danger onClick={() => { setDeleting(row.id) }}>{t('faWorkbench:content.delete')}</FaLink>}
            </span>
          </div>
        ))}
        <div className="fa-cx-g fa-cx-cl fa-cx-total-row">
          <span>{t('faWorkbench:closing.total')}</span><span /><span>{sum('investment_amount').toLocaleString()}</span>
          <span>{sum('chargeable_amount').toLocaleString()}</span><span /><span>{sum('fa_fee').toLocaleString()}</span>
          <span>
            {open.length ? (
              <select
                className="fa-cx-inp" aria-label={t('faWorkbench:closing.add')} value=""
                onChange={(event) => { if (event.currentTarget.value) add(event.currentTarget.value) }}
              >
                <option value="">{t('faWorkbench:closing.add')}</option>
                {open.map((row) => (
                  <option key={row.id} value={row.firm_id}>{firmOf(row.firm_id)}</option>
                ))}
              </select>
            ) : null}
          </span>
        </div>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaSection>
  )
}