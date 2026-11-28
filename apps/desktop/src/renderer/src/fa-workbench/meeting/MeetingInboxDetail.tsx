/**
 * “等你确认”里会议条目的三种：会后整理的草稿、对不上项目的录制、没有转写的录制。条目的 detail 带着是哪一种。
 * 这个模块加载的时候把“minutes”这一种登记进清单（见 content/inbox-details），要画会议的东西先引它（meeting/register）。
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMeetingInboxView } from '../../../../shared/fa-meeting'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'
import { FaActs, FaButton, FaCxError, FaField, FaSelect } from '../content/atoms'
import { registerInboxDetail, type FaInboxDetailProps } from '../content/inbox-details'
import { eventsOf } from '../content/general/calendarModel'
import { useFaProjectList } from '../content/FaProjectList'
import { useFaLibrary } from '../content/FaLibrary'
import { useFaResource } from '../FaWorkbenchContext'
import { useFaMeeting } from './api'
import { faPeriod, linkDealOf, linkPickOf } from './model'
import { MeetingDraftDetail } from './MeetingDraftDetail'

/** 选“不补日程”时下拉的值。条目和会议的编号不会是空串。 */
const NO_EVENT = ''

/** 一条会议条目的内容。种类取不到时问网关一次；问不到就把原因写出来。 */
export function MeetingInboxDetail(props: FaInboxDetailProps) {
  const kind = props.item.detail?.kind
  if (kind === 'draft') return <MeetingDraftDetail {...props} />
  if (kind === 'link') return <MeetingLinkDetail {...props} />
  if (kind === 'empty') return <MeetingEmptyDetail {...props} />
  return <MeetingUnknownDetail {...props} />
}

/** 标题下面那一行：项目（对不上的、没有转写的写的是平台），后面是机构。 */
const metaOf = (item: FaInboxItemView): ReactNode => [item.meta, item.institutionTitle].filter(Boolean).join(' · ') || null

registerInboxDetail('minutes', { render: MeetingInboxDetail, meta: metaOf })

function MeetingUnknownDetail({ item, busy, settle, onOpenDocument }: FaInboxDetailProps) {
  const { t } = useLocale()
  const meeting = useFaMeeting()
  const load = useCallback(() => meeting.inboxItem(item.id), [meeting, item.id])
  const { data, error } = useFaResource<FaMeetingInboxView>(`fa-meeting-inbox:${item.id}`, load)
  const rest = { item, busy, settle, onOpenDocument }
  if (error) return <FaCxError>{error}</FaCxError>
  if (!data) return <p className="fa-cx-item-meta">{t('faWorkbench:content.loading')}</p>
  if (data.kind === 'draft') return <MeetingDraftDetail {...rest} />
  if (data.kind === 'link') return <MeetingLinkDetail {...rest} />
  return <MeetingEmptyDetail {...rest} />
}

/** 用这一条自己的接口读它的内容：读到以前写“正在读取”，读不到写原因。 */
function useInboxView(itemId: string): { view: FaMeetingInboxView | null; error: string | null } {
  const meeting = useFaMeeting()
  const load = useCallback(() => meeting.inboxItem(itemId), [meeting, itemId])
  const { data, error } = useFaResource<FaMeetingInboxView>(`fa-meeting-inbox:${itemId}`, load)
  return { view: data, error }
}

interface Candidate {
  eventId: string
  dealId: string
  label: string
}

interface FormProps {
  itemId: string
  busy: boolean
  settle: FaInboxDetailProps['settle']
}

/** 对不上项目的录制：选项目、机构、投资人，时间对得上的会可以挑一场。按钮是“归到这个项目”和“忽略”。 */
function MeetingLinkDetail({ item, busy, settle }: FaInboxDetailProps) {
  const { t } = useLocale()
  const { view, error } = useInboxView(item.id)
  if (error) return <FaCxError>{error}</FaCxError>
  if (!view) return <p className="fa-cx-item-meta">{t('faWorkbench:content.loading')}</p>
  return <MeetingLinkForm key={item.id} itemId={item.id} view={view} busy={busy} settle={settle} />
}

function MeetingLinkForm({ itemId, view, busy, settle }: FormProps & { view: FaMeetingInboxView }) {
  const { t, locale } = useLocale()
  const meeting = useFaMeeting()
  const { rows } = useFaLibrary()
  const projects = useFaProjectList()
  const events = useMemo(() => new Map((rows ? eventsOf(rows) : []).map((event) => [event.id, event])), [rows])
  const candidates = useMemo<Candidate[]>(() => view.candidates.flatMap((candidate) => {
    const event = events.get(candidate.eventId)
    const raw = rows?.calendar_events.find((row) => row.id === candidate.eventId)
    if (!event && !raw) return []
    const dealId = event?.dealId ?? raw?.deal_id ?? ''
    const title = event?.title ?? String(raw?.is_custom && raw.custom_meeting_name ? raw.custom_meeting_name : raw?.meeting_name ?? '')
    const when = event
      ? `${event.date.slice(5)} ${event.start}–${event.end}`
      : raw ? faPeriod(new Date(raw.start_time).toISOString(), new Date(raw.end_time).toISOString(), locale) : ''
    const projectTitle = event?.projectTitle ?? projects.find((project) => project.dealId === dealId)?.title ?? ''
    return [{ eventId: candidate.eventId, dealId, label: [when, title, projectTitle].filter(Boolean).join(' · ') }]
  }), [events, locale, projects, rows, view.candidates])
  // 候选都在同一个项目里时项目先替人选上；只有一场候选，或者头一场明显对得上，那一场也先选上。
  const [dealId, setDealId] = useState(() => linkDealOf(candidates) ?? '')
  const [eventId, setEventId] = useState(() => linkPickOf(view.candidates) ?? NO_EVENT)
  const [firmId, setFirmId] = useState('')
  const [contactId, setContactId] = useState('')
  const firms = useMemo(() => [...(rows?.investment_firms ?? [])]
    .sort((left, right) => String(left.org_name).localeCompare(String(right.org_name), 'zh')), [rows])
  // 没选机构时只列挂过对接记录的机构里的人，不然名单太长。
  const linkedFirms = useMemo(
    () => new Set((rows?.deal_tracklog ?? []).map((row) => row.firm_id).filter((id): id is string => Boolean(id))),
    [rows],
  )
  const contacts = useMemo(() => (rows?.investor_contacts ?? [])
    .filter((contact) => (firmId ? contact.firm_id === firmId : linkedFirms.has(String(contact.firm_id))))
    .sort((left, right) => String(left.name).localeCompare(String(right.name), 'zh')), [firmId, linkedFirms, rows])
  const record = view.record
  const facts = [
    [t('faWorkbench:mtg.whenLabel'), faPeriod(record.startTime, record.endTime, locale)],
    [t('faWorkbench:mtg.attendees'), record.participants.join('、')],
    [t('faWorkbench:mtg.why'), [view.reason ?? '', ...view.evidence].filter(Boolean).join('；')],
  ].filter(([, value]) => value)

  const pickEvent = (next: string): void => {
    setEventId(next)
    if (next !== NO_EVENT) setDealId(candidates.find((candidate) => candidate.eventId === next)?.dealId ?? dealId)
  }
  const pickDeal = (next: string): void => {
    setDealId(next)
    // 挑的那场会不在换过去的这个项目里：回到“不补日程”。
    if (eventId !== NO_EVENT && !candidates.some((candidate) => candidate.eventId === eventId && candidate.dealId === next)) setEventId(NO_EVENT)
  }
  const link = (): Promise<boolean> => settle(async () => {
    await meeting.confirmInbox(itemId, {
      link: {
        dealId,
        ...(eventId !== NO_EVENT ? { eventId } : {}),
        ...(firmId ? { firmId } : {}),
        ...(contactId ? { contactId } : {}),
      },
    })
  })
  const ignore = (): Promise<boolean> => settle(async () => { await meeting.rejectInbox(itemId) })

  return (
    <div className="fa-mt-body">
      {facts.map(([label, value]) => <div key={label} className="fa-cx-item-meta">{label}：{value}</div>)}
      <div className="fa-mt-form">
        <FaField label={t('faWorkbench:mtg.project')}>
          <FaSelect value={dealId} onChange={(event) => { pickDeal(event.currentTarget.value) }}>
            <option value="">{t('faWorkbench:mtg.pick')}</option>
            {projects.map((project) => <option key={project.dealId} value={project.dealId}>{project.title}</option>)}
          </FaSelect>
        </FaField>
        {eventId === NO_EVENT ? (
          <>
            <FaField label={t('faWorkbench:mtg.firm')}>
              <FaSelect value={firmId} onChange={(event) => { setFirmId(event.currentTarget.value); setContactId('') }}>
                <option value="">{t('faWorkbench:mtg.unspecified')}</option>
                {firms.map((firm) => <option key={firm.id} value={firm.id}>{String(firm.org_name)}</option>)}
              </FaSelect>
            </FaField>
            <FaField label={t('faWorkbench:mtg.contact')}>
              <FaSelect value={contactId} onChange={(event) => { setContactId(event.currentTarget.value) }}>
                <option value="">{t('faWorkbench:mtg.unspecified')}</option>
                {contacts.map((contact) => (
                  <option key={contact.id} value={contact.id}>{[String(contact.name), String(contact.title ?? '')].filter(Boolean).join('，')}</option>
                ))}
              </FaSelect>
            </FaField>
          </>
        ) : null}
        {candidates.length ? (
          <FaField label={t('faWorkbench:mtg.calendarEvent')}>
            <FaSelect value={eventId} onChange={(event) => { pickEvent(event.currentTarget.value) }}>
              <option value={NO_EVENT}>{t('faWorkbench:mtg.newEvent')}</option>
              {candidates.map((candidate) => <option key={candidate.eventId} value={candidate.eventId}>{candidate.label}</option>)}
            </FaSelect>
          </FaField>
        ) : null}
      </div>
      <FaActs section>
        <FaButton size="sm" variant="primary" disabled={busy || dealId === ''} onClick={() => { void link() }}>{t('faWorkbench:mtg.link')}</FaButton>
        <FaButton size="sm" variant="ghost" disabled={busy} onClick={() => { void ignore() }}>{t('faWorkbench:mtg.ignore')}</FaButton>
      </FaActs>
    </div>
  )
}

/** 没有转写的录制：只说原因，能做的只有忽略。 */
function MeetingEmptyDetail({ item, busy, settle }: FaInboxDetailProps) {
  const { t } = useLocale()
  const meeting = useFaMeeting()
  const { view, error } = useInboxView(item.id)
  const ignore = (): Promise<boolean> => settle(async () => { await meeting.rejectInbox(item.id) })
  return (
    <div className="fa-mt-body">
      {error ? <FaCxError>{error}</FaCxError> : null}
      {view?.reason ? <div className="fa-cx-item-meta">{t('faWorkbench:mtg.why')}：{view.reason}</div> : null}
      <FaActs section>
        <FaButton size="sm" variant="ghost" disabled={busy} onClick={() => { void ignore() }}>{t('faWorkbench:mtg.ignore')}</FaButton>
      </FaActs>
    </div>
  )
}
