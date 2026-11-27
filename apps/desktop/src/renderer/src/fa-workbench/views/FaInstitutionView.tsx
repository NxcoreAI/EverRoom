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
import { FaInstitutionBack } from '../content/general/FaInstitutionBack'
import {
  FaDash,
  FaEmpty,
  FaGrid,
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

/** 档案里的一张分栏表。没有记录时只给一句话。 */
function Section({
  layout,
  title,
  count,
  head,
  rows,
}: {
  layout: FaGridLayout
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
        ? <FaGrid layout={layout} head={head} rows={rows} />
        : <FaEmpty>{t('faWorkbench:empty.records')}</FaEmpty>}
    </section>
  )
}

/** 机构档案：在谈项目、基金、投资、任职、反馈历史、信号。第二段只读，确认一栏只显示状态。 */
export function FaInstitutionView({
  roomId,
  onOpenProject,
}: {
  roomId: string
  onOpenProject: (roomId: string) => void
}) {
  const { t, locale } = useLocale()
  const { data, error } = useFaInstitution(roomId)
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
      <Section
        layout="pos"
        title={t('faWorkbench:institution.positions')}
        count={data.positions.length}
        head={[
          t('faWorkbench:position.person'),
          t('faWorkbench:position.title'),
          t('faWorkbench:position.decision'),
          t('faWorkbench:position.sectors'),
          t('faWorkbench:confirm.label'),
        ]}
        rows={data.positions.map((position) => [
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
