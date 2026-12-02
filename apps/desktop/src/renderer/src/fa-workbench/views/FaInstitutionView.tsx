import { Check } from 'lucide-react'
import type { ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaGram } from '../avatar'
import {
  FA_DISPOSITION_LABEL,
  FA_FEEDBACK_STATUS_LABEL,
  FA_FUND_STATUS_LABEL,
  FA_INVESTMENT_ROLE_LABEL,
  FA_INSTITUTION_STATUS_LABEL,
  FA_PASS_REASON_LABEL,
} from '../config'
import { faMoney, faMonthDay } from '../format'
import { useFaInstitution } from '../FaWorkbenchContext'
import { useFaLibrary } from '../content/FaLibrary'
import { FaInstitutionBack } from '../content/general/FaInstitutionBack'
import {
  FaDash,
  FaEmpty,
  FaGrid,
  FaGridAt,
  FaLabel,
  FaNameLink,
  FaSheet,
  FaStatus,
  FaTag,
  type FaGridLayout,
} from '../primitives'

function Confirmed({ confirmed }: { confirmed: boolean }) {
  const { t } = useLocale()
  return confirmed
    ? <span className="fa-ok"><Check strokeWidth={1.8} aria-hidden="true" />{t('faWorkbench:confirm.confirmed')}</span>
    : <FaTag need>{t('faWorkbench:confirm.pending')}</FaTag>
}

const dashIfEmpty = (value: string | null | undefined) => value || <FaDash />

/** 机构档案里的一张分栏表。没有记录时只给一句话。 */
function Section({
  layout,
  columns,
  title,
  count,
  head,
  rows,
}: {
  layout?: FaGridLayout
  /** 不套固定排版，按给的三格列宽排。 */
  columns?: { cols: string; min?: string }
  title: string
  count: number
  head: ReactNode[]
  rows: ReactNode[][]
}) {
  const { t } = useLocale()
  return (
    <section className="fa-sec">
      <FaLabel count={count}>{title}</FaLabel>
      {rows.length
        ? (columns ? <FaGridAt {...columns} head={head} rows={rows} /> : <FaGrid layout={layout ?? 'deal'} head={head} rows={rows} />)
        : <FaEmpty>{t('faWorkbench:empty.records')}</FaEmpty>}
    </section>
  )
}

/** 机构档案：匹配条件、在谈项目、基金、投资、投资人和任职、反馈历史、信号。第二段只读，确认一栏只显示状态。 */
export function FaInstitutionView({
  roomId,
  onOpenProject,
}: {
  roomId: string
  onOpenProject: (roomId: string) => void
}) {
  const { t, locale } = useLocale()
  const { data, error } = useFaInstitution(roomId)
  // 这家机构在投资人库里的联系人和机构记录：机构页的往来都通过他们，这里要能翻过去。
  const library = useFaLibrary()
  const firms = library.rows?.investment_firms ?? []
  const contacts = library.rows?.investor_contacts ?? []
  const firm = firms.find((entry) => entry.room_id === roomId)
  const people = firm ? contacts.filter((entry) => entry.firm_id === firm.id) : []
  if (!data) {
    return (
      <div className="fa-col">
        <FaInstitutionBack roomId={roomId} />
        {error ? <p className="fa-error">{t('faWorkbench:loadFailed', { message: error })}</p> : null}
      </div>
    )
  }
  const statusTone = data.status === 'active' ? 'live' : data.status === 'inactive' ? 'pass' : 'unknown'
  const amount = (value: number | null, unit: string | null) =>
    value === null ? <FaDash /> : faMoney(value, unit, locale, t)
  const disposition = (value: keyof typeof FA_DISPOSITION_LABEL) => (
    <FaStatus tone={value}>{t(FA_DISPOSITION_LABEL[value])}</FaStatus>
  )
  return (
    <div className="fa-col">
      <FaInstitutionBack roomId={roomId} />
      <header className="fa-obj">
        <FaGram name={data.room.title} large />
        <div>
          <h1>{data.room.title}</h1>
          <div className="fa-obj-meta">
            <span><FaStatus tone={statusTone}>{t(FA_INSTITUTION_STATUS_LABEL[data.status])}</FaStatus></span>
            {data.periodEnd ? (
              <span>{t('faWorkbench:institution.periodEnd', { year: data.periodEnd })}</span>
            ) : null}
            {data.room.summary ? <span>{data.room.summary}</span> : null}
          </div>
        </div>
      </header>
      {firm ? (
        <section className="fa-sec">
          <FaLabel>{t('faWorkbench:institution.match')}</FaLabel>
          <div className="fa-inst-match">
            {([[t('faWorkbench:g.inv.kind'), firm.fund_type], [t('faWorkbench:g.inv.stage'), firm.investment_stages], [t('faWorkbench:g.inv.track'), firm.preferred_tracks]] as const)
              .filter(([, values]) => values.length > 0)
              .map(([label, values]) => <span key={label}><b>{label}</b> {values.join('、')}</span>)}
            {firm.fund_type.length + firm.investment_stages.length + firm.preferred_tracks.length === 0
              ? <span>{t('faWorkbench:institutionStatus.unknown')}</span>
              : null}
          </div>
          {firm.ic_mechanism ? <p className="fa-c-sub fa-inst-ic">{firm.ic_mechanism}</p> : null}
        </section>
      ) : null}
      <Section
        layout="deal"
        title={t('faWorkbench:institution.inPlay')}
        count={data.inPlay.length}
        head={[
          t('faWorkbench:institution.project'),
          t('faWorkbench:engagement.step'),
          t('faWorkbench:engagement.disposition'),
          t('faWorkbench:engagement.next'),
        ]}
        rows={data.inPlay.map(({ projectTitle, engagement }) => [
          <>
            <FaNameLink onClick={() => { onOpenProject(engagement.projectRoomId) }}>{projectTitle}</FaNameLink>
            {engagement.status === 'out'
              ? <span className="fa-c-sub"><FaTag>{t('faWorkbench:engagement.out')}</FaTag></span>
              : null}
          </>,
          <span className="fa-c-title">{engagement.step || <FaDash />}</span>,
          disposition(engagement.displayDisposition),
          dashIfEmpty(engagement.nextAction),
        ])}
      />
      <Section
        layout="fund"
        title={t('faWorkbench:institution.funds')}
        count={data.funds.length}
        head={[
          t('faWorkbench:fund.name'),
          t('faWorkbench:fund.size'),
          t('faWorkbench:fund.period'),
          t('faWorkbench:fund.status'),
          t('faWorkbench:confirm.label'),
        ]}
        rows={data.funds.map((fund) => [
          <>
            <span className="fa-c-title">{fund.name}</span>
            {fund.note ? <span className="fa-c-sub">{fund.note}</span> : null}
          </>,
          amount(fund.targetSize, fund.sizeUnit ?? fund.currency),
          fund.investmentPeriodEnd !== null
            ? t('faWorkbench:institution.periodEnd', { year: fund.investmentPeriodEnd })
            : <FaDash />,
          t(FA_FUND_STATUS_LABEL[fund.status]),
          <Confirmed confirmed={fund.confirmed} />,
        ])}
      />
      <Section
        layout="inv"
        title={t('faWorkbench:institution.investments')}
        count={data.investments.length}
        head={[
          t('faWorkbench:investment.company'),
          t('faWorkbench:investment.round'),
          t('faWorkbench:investment.date'),
          t('faWorkbench:investment.role'),
          t('faWorkbench:investment.ticket'),
          t('faWorkbench:confirm.label'),
        ]}
        rows={data.investments.map((investment) => [
          <>
            <span className="fa-c-title">{investment.portfolioCompany}</span>
            {investment.note ? <span className="fa-c-sub">{investment.note}</span> : null}
          </>,
          dashIfEmpty(investment.round),
          dashIfEmpty(investment.investedOn),
          t(FA_INVESTMENT_ROLE_LABEL[investment.role]),
          amount(investment.ticketSize, investment.ticketCurrency),
          <Confirmed confirmed={investment.confirmed} />,
        ])}
      />
      {/* 任职（有确认状态）是档案里的记录；投资人库里的联系人是活的人。两样都有时只列联系人，一位都没有时退回任职。 */}
      {data.positions.length === 0 || people.length > 0 ? (
      <Section
        layout={people.length ? undefined : 'pos'}
        columns={people.length ? {
          cols: 'minmax(90px, 1fr) 110px 130px minmax(120px, 1.2fr)',
          min: '560px',
        } : undefined}
        title={people.length ? t('faWorkbench:institution.people') : t('faWorkbench:institution.positions')}
        count={people.length ? people.length : data.positions.length}
        head={people.length
          ? [t('faWorkbench:position.person'), t('faWorkbench:position.title'), t('faWorkbench:g.inv.phone'), t('faWorkbench:institution.inPlay')]
          : [
            t('faWorkbench:position.person'),
            t('faWorkbench:position.title'),
            t('faWorkbench:position.decision'),
            t('faWorkbench:position.sectors'),
            t('faWorkbench:confirm.label'),
          ]}
        rows={people.length
          ? people.map((person) => [
            <span className="fa-c-title">{person.name || <FaDash />}</span>,
            dashIfEmpty(person.title),
            dashIfEmpty(person.phone),
            <span className="fa-c-sub">{data.inPlay.filter(({ engagement }) => (person.room_id ? engagement.personRoomId === person.room_id : engagement.personName === person.name)).map(({ projectTitle }) => projectTitle).join('、') || <FaDash />}</span>,
          ])
          : data.positions.map((position) => [
            <>
              <span className="fa-c-title">{position.personName ?? <FaDash />}</span>
              {position.fromYear || position.toYear
                ? <span className="fa-c-sub">{[position.fromYear, position.toYear].filter(Boolean).join('–')}</span>
                : null}
            </>,
            dashIfEmpty(position.title),
            [position.icMember ? t('faWorkbench:position.icMember') : '', position.canLead ? t('faWorkbench:position.canLead') : '']
              .filter(Boolean).join(' · ') || <FaDash />,
            position.sectors?.length ? position.sectors.join(' / ') : <FaDash />,
            <Confirmed confirmed={position.confirmed} />,
          ])}
      />
      ) : null}
      <Section
        layout="fb"
        title={t('faWorkbench:institution.feedbacks')}
        count={data.feedbacks.length}
        head={[
          t('faWorkbench:feedback.date'),
          t('faWorkbench:institution.project'),
          t('faWorkbench:engagement.disposition'),
          t('faWorkbench:feedback.reasons'),
          t('faWorkbench:feedback.reopen'),
        ]}
        rows={data.feedbacks.map((feedback) => [
          feedback.meetingAt ? faMonthDay(feedback.meetingAt) : <FaDash />,
          <FaNameLink onClick={() => { onOpenProject(feedback.projectRoomId) }}>{feedback.projectTitle}</FaNameLink>,
          <>
            {disposition(feedback.disposition)}
            {feedback.status !== 'confirmed'
              ? (
                <span className="fa-c-sub">
                  <FaTag need>{t(FA_FEEDBACK_STATUS_LABEL[feedback.status as keyof typeof FA_FEEDBACK_STATUS_LABEL] ?? feedback.status)}</FaTag>
                </span>
              )
              : null}
          </>,
          feedback.passReasons.length
            ? feedback.passReasons.map((reason) => t(FA_PASS_REASON_LABEL[reason] ?? reason)).join('、')
            : <FaDash />,
          dashIfEmpty(feedback.reopenConditions),
        ])}
      />
      <section className="fa-sec">
        <FaLabel count={data.signals.length}>{t('faWorkbench:institution.signals')}</FaLabel>
        {data.signals.length ? (
          <FaSheet>
            {data.signals.map((signal) => (
              <div key={signal.id} className="fa-line fa-line-no-time">
                <span className="fa-line-mark">
                  <FaTag>
                    {t(signal.scope === 'person' ? 'faWorkbench:inbox.personSignal' : 'faWorkbench:inbox.institutionSignal')}
                  </FaTag>
                </span>
                <div className="fa-line-text">
                  <div className="fa-line-title fa-line-thin">{signal.content}</div>
                  <div className="fa-line-sub">{[signal.roomTitle, faMonthDay(signal.createdAt)].join(' · ')}</div>
                </div>
              </div>
            ))}
          </FaSheet>
        ) : <FaEmpty>{t('faWorkbench:empty.signals')}</FaEmpty>}
      </section>
    </div>
  )
}
