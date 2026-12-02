/**
 * 机构清单里点开的一行：改跟进状态、选联系人、删除；十一个带日期的勾；反馈历史；会议。
 * 勾和日期、跟进状态的前进、排会以后的自动前进，都由网关的规则做；这里只管发请求和重取。
 */
import { Children, isValidElement, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaCalendarEvent, FaDealTracklog, FaFields, FaInvestmentFirm, FaInvestorContact } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import {
  FA_MEETING_KINDS,
  FA_MEETING_TYPE_OPTIONS,
  FA_TICKS,
  advanceFollowStatus,
  faDay,
  faShortDay,
  followOrder,
  nextMeeting,
  tickDateOf,
  tickFields,
  tickIsOn,
  type FaTickKey,
} from './model'
import { faClock } from '../format'
import { FaDash, FaStatus } from '../primitives'
import { DISPOSITIONS, DISPOSITION_LABEL, FOLLOW_TONE, clockOf, dayOf, feedbacksOf, legacyFeedbackOf, meetingTypesOf, snapshotOf, type FeedbackEntry } from './investor-shared'
import {
  FaActs,
  FaButton,
  FaConfirm,
  FaCxError,
  FaCxSub,
  FaField,
  FaInput,
  FaLink,
  FaSelect,
  FaTextarea,
} from './atoms'

/* ── 一行机构 ── */

/**
 * 单选下拉。值不在选项里时（线上库导过来的跟进状态、会议类型还带着原来的叫法）也把它自己列出来，
 * 免得下拉框显示成第一项、和这一行的真实值对不上；选了就写回去，等于保持原样。
 */
function Choices({ value, onChange, children }: { value: string; onChange: (next: string) => void; children: ReactNode }) {
  const [current, setCurrent] = useState(value)
  useEffect(() => { setCurrent(value) }, [value])
  const listed = Children.toArray(children).some((child) => isValidElement<{ value?: string }>(child) && String(child.props.value ?? '') === current)
  return (
    <FaSelect value={current} onChange={(event) => { const next = event.currentTarget.value; setCurrent(next); onChange(next) }}>
      {listed ? null : <option value={current}>{current || '—'}</option>}
      {children}
    </FaSelect>
  )
}

function InvestorRow({
  row, project, readOnly, firm, contacts, firmName, events, meId, open, onToggle, onOpenInstitution,
}: {
  row: FaDealTracklog
  project: FaListedProject
  readOnly: boolean
  firm: FaInvestmentFirm | undefined
  contacts: FaInvestorContact[]
  firmName: string
  events: FaCalendarEvent[]
  meId: string | null
  open: boolean
  onToggle: () => void
  onOpenInstitution: (roomId: string) => void
}) {
  const { t, locale } = useLocale()
  const next = nextMeeting(events, row.firm_id)
  const contact = contacts.find((entry) => entry.id === row.contact_id)
  // 线上的宽表，一家机构能勾好几位投资人。这一行只记得一位时，剩下的名字也写出来，不丢。
  const others = (row.contact_ids ?? [])
    .filter((id) => id !== row.contact_id)
    .map((id) => contacts.find((entry) => entry.id === id)?.name)
    .filter((name): name is string => Boolean(name))
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onToggle()
    }
  }
  const dispositionKey = row.disposition ? DISPOSITION_LABEL[row.disposition] : null
  return (
    <div>
      <div
        className="fa-cx-g fa-cx-inv2 fa-cx-invrow" role="button" tabIndex={0}
        data-fa-tracklog={row.id}
        aria-expanded={open} onClick={onToggle} onKeyDown={onKeyDown}
      >
        <span>
          <span className="fa-cx-c-title">{firmName}</span>
          {row.next_action ? <FaCxSub>{row.next_action}</FaCxSub> : null}
        </span>
        <span>
          <FaStatus tone={FOLLOW_TONE[row.follow_status] ?? 'unknown'}>{row.follow_status}</FaStatus>
          {dispositionKey ? <FaCxSub>{t(dispositionKey)}</FaCxSub> : null}
        </span>
        <span>
          {contact ? contact.name : '—'}
          {others.length ? <FaCxSub>{t('faWorkbench:inv.also', { names: others.join('、') })}</FaCxSub> : null}
          {row.step ? <FaCxSub>{row.step}</FaCxSub> : null}
        </span>
        <span>
          {next ? (
            <>
              <span className="fa-cx-tl-time">{faShortDay(dayOf(next.start_time))}</span> {faClock(next.start_time, locale)}
              <FaCxSub>{next.meeting_name}</FaCxSub>
            </>
          ) : <FaDash />}
        </span>
        <span>{row.owed ? <span className="fa-cx-owe">{row.owed}</span> : <FaDash />}</span>
      </div>
      {open ? (
        <InvestorDetail
          row={row}
          project={project}
          readOnly={readOnly}
          firm={firm}
          contacts={contacts}
          firmName={firmName}
          events={events}
          meId={meId}
          onOpenInstitution={onOpenInstitution}
        />
      ) : null}
    </div>
  )
}

/** 点开一行：改跟进状态、选联系人、删除；十一个带日期的勾；反馈历史；会议。 */
function InvestorDetail({
  row, project, readOnly, firm, contacts, firmName, events, meId, onOpenInstitution,
}: {
  row: FaDealTracklog
  project: FaListedProject
  readOnly: boolean
  firm: FaInvestmentFirm | undefined
  contacts: FaInvestorContact[]
  firmName: string
  events: FaCalendarEvent[]
  meId: string | null
  onOpenInstitution: (roomId: string) => void
}) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const write = useFaWrite()
  // 开会时间那一刻（开始或结束）早于它，这场会就算开过了。在事件处理里取一次，渲染不读当前时间。
  const [cutoff, setCutoff] = useState(0)
  const [picking, setPicking] = useState<FaTickKey | null>(null)
  const [tickDay, setTickDay] = useState(faDay(new Date()))
  const [feedback, setFeedback] = useState<{ index: number | null; text: string; disposition: string } | null>(null)
  const [newContact, setNewContact] = useState<{ name: string; title: string; role: string } | null>(null)
  const [meeting, setMeeting] = useState<MeetingDraft | null>(null)
  const [deleting, setDeleting] = useState<'eng' | 'meeting' | null>(null)
  const options = optionsOf(rows)
  const meetings = events.filter((event) => event.firm_id === row.firm_id).sort((a, b) => a.start_time.localeCompare(b.start_time))
  // 开会要选的会议类型：选项表里没有带客户机构名字的那几项时补上中性的叫法，否则这一类在这台机器上根本选不到。
  const meetingTypes = meetingTypesOf(options.meeting_type?.length ? options.meeting_type : FA_MEETING_TYPE_OPTIONS)
  // 反馈条目和旧的那一段字合并成一条时间线。旧字段是条目的快照；只有一条条目都没有的行才读它，免得同一段出现两遍。
  const feedbacks = feedbacksOf(row)
  const legacy = feedbacks.length ? [] : legacyFeedbackOf(row)

  const saveRow = (fields: FaFields<'deal_tracklog'>) => {
    void write.run(async (data, rowsApi) => {
      const saved = await data.update('deal_tracklog', row.id, fields)
      rowsApi.apply('deal_tracklog', saved)
    })
  }

  const setTick = (key: FaTickKey, day: string | null) => {
    const fields: FaFields<'deal_tracklog'> = tickFields(key, day)
    if (day !== null) {
      const next = advanceFollowStatus(row.follow_status, key)
      if (next !== row.follow_status) fields.follow_status = next
    }
    saveRow(fields)
    setPicking(null)
  }

  /** 反馈：加一条、改一条、删一条。旧的那一段字也一起更新，别处还读它。 */
  const saveFeedback = (entries: FeedbackEntry[], disposition?: string) => {
    const latest = entries[entries.length - 1]
    saveRow({
      investor_feedbacks: entries as unknown[],
      investor_feedback: latest ? snapshotOf(entries) : null,
      ...(disposition ? { disposition } : {}),
    })
    setFeedback(null)
  }

  const saveMeeting = () => {
    if (!meeting) return
    void write.run(async (data, rowsApi) => {
      const fields: FaFields<'calendar_events'> = {
        deal_id: project.dealId,
        firm_id: row.firm_id,
        contact_id: meeting.contactId || null,
        meeting_type: meeting.type,
        meeting_name: meeting.title.trim() || `${firmName} · ${meeting.type}`,
        start_time: new Date(`${meeting.day}T${meeting.start}:00`).toISOString(),
        end_time: new Date(`${meeting.day}T${meeting.end}:00`).toISOString(),
        location_type: meeting.place,
        location_address: meeting.place === '线下' ? meeting.address : '',
        attendees: meId ? [meId] : [],
        notes: meeting.note,
      }
      const saved = meeting.id
        ? await data.update('calendar_events', meeting.id, fields)
        : await data.create('calendar_events', fields)
      rowsApi.apply('calendar_events', saved)
    }).then((ok) => {
      if (!ok) return
      setMeeting(null)
      showToast({ title: t('faWorkbench:common.saved') })
    })
  }

  const startMeeting = (event?: FaCalendarEvent) => {
    // new Date() 不带参数时就是现在；在事件处理里取一次，渲染不读当前时间。
    const now = new Date()
    setCutoff(now.getTime())
    setMeeting({
      id: event?.id ?? null,
      title: event?.meeting_name ?? '',
      type: event?.meeting_type ?? FA_MEETING_KINDS[0]!,
      contactId: event?.contact_id ?? row.contact_id ?? '',
      day: event ? dayOf(event.start_time) : faDay(now),
      start: event ? clockOf(event.start_time) : '15:00',
      end: event ? clockOf(event.end_time) : '15:45',
      place: event?.location_type === '线下' ? '线下' : '线上',
      address: event?.location_address ?? '',
      note: event?.notes ?? '',
    })
  }

  return (
    <div className="fa-cx-engdetail">
      {readOnly ? null : (
        <div className="fa-cx-ed-tools">
          <label className="fa-cx-sel">
            {t('faWorkbench:inv.follow')}
            <Choices value={row.follow_status} onChange={(next) => { saveRow({ follow_status: next }) }}>
              {followOrder(options).map((status) => <option key={status} value={status}>{status}</option>)}
            </Choices>
          </label>
          <label className="fa-cx-sel">
            {t('faWorkbench:inv.contact')}
            <FaSelect
              value={row.contact_id ?? ''}
              onChange={(event) => {
                const value = event.currentTarget.value
                if (value === 'new') setNewContact({ name: '', title: '', role: '' })
                else saveRow({ contact_id: value || null })
              }}
            >
              <option value="">—</option>
              {contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name} · {contact.title}</option>)}
              <option value="new">{t('faWorkbench:inv.newContact')}</option>
            </FaSelect>
          </label>
          {firm?.room_id ? <FaLink onClick={() => { onOpenInstitution(firm.room_id!) }}>{t('faWorkbench:inv.firmProfile')}</FaLink> : null}
          {deleting === 'eng' ? (
            <FaConfirm
              text={t('faWorkbench:inv.deleteConfirm')}
              onOk={() => {
                void write.run(async (data, rowsApi) => { await data.remove('deal_tracklog', row.id); rowsApi.drop('deal_tracklog', row.id) })
                setDeleting(null)
              }}
              onCancel={() => { setDeleting(null) }}
            />
          ) : <FaLink danger onClick={() => { setDeleting('eng') }}>{t('faWorkbench:inv.deleteEng')}</FaLink>}
        </div>
      )}

      {newContact ? (
        <div className="fa-cx-fb-form">
          <FaInput aria-label={t('faWorkbench:inv.name')} placeholder={t('faWorkbench:inv.name')} value={newContact.name} onChange={(event) => { setNewContact({ ...newContact, name: event.currentTarget.value }) }} />
          <FaInput aria-label={t('faWorkbench:inv.title')} placeholder={t('faWorkbench:inv.title')} value={newContact.title} onChange={(event) => { setNewContact({ ...newContact, title: event.currentTarget.value }) }} />
          <FaInput aria-label={t('faWorkbench:inv.chain')} placeholder={t('faWorkbench:inv.chain')} value={newContact.role} onChange={(event) => { setNewContact({ ...newContact, role: event.currentTarget.value }) }} />
          <FaButton
            size="sm" variant="primary" disabled={!newContact.name.trim() || write.busy}
            onClick={() => {
              void write.run(async (data, rowsApi) => {
                const created = await data.create('investor_contacts', {
                  firm_id: row.firm_id,
                  name: newContact.name.trim(),
                  title: newContact.title.trim(),
                  investment_preference: newContact.role.trim(),
                })
                rowsApi.apply('investor_contacts', created)
                const saved = await data.update('deal_tracklog', row.id, {
                  contact_id: created.id,
                  contact_ids: [...new Set([...row.contact_ids, created.id])],
                })
                rowsApi.apply('deal_tracklog', saved)
              }).then((ok) => {
                if (!ok) return
                setNewContact(null)
                showToast({ title: t('faWorkbench:common.saved') })
              })
            }}
          >
            {t('faWorkbench:inv.create')}
          </FaButton>
          <FaLink onClick={() => { setNewContact(null) }}>{t('faWorkbench:content.cancel')}</FaLink>
        </div>
      ) : null}

      <div className="fa-cx-ed-sec">
        <span className="fa-tag">{t('faWorkbench:inv.ticks')}</span>
        <span className="fa-cx-ed-ticks">
          {FA_TICKS.map((tick) => {
            const on = tickIsOn(row, tick.key)
            const date = tickDateOf(row, tick.key)
            return (
              <button
                key={tick.key}
                type="button"
                className={`fa-cx-tick${on ? ' fa-cx-is-on' : ''}${readOnly ? ' fa-cx-is-ro' : ''}`}
                disabled={readOnly || write.busy}
                aria-pressed={on}
                onClick={() => {
                  if (on) setTick(tick.key, null)
                  else { setPicking(tick.key); setTickDay(faDay(new Date())) }
                }}
              >
                {t(tick.label)}<em>{on && date ? faShortDay(dayOf(date)) : '—'}</em>
              </button>
            )
          })}
        </span>
        {picking ? (
          <span className="fa-cx-tick-pick">
            {t('faWorkbench:inv.tickDate', { name: t(FA_TICKS.find((tick) => tick.key === picking)?.label ?? '') })}
            <FaInput type="date" aria-label={t('faWorkbench:inv.tickDateName')} value={tickDay} onChange={(event) => { setTickDay(event.currentTarget.value) }} />
            <FaButton size="sm" variant="primary" disabled={!tickDay} onClick={() => { setTick(picking, tickDay) }}>{t('faWorkbench:inv.ok')}</FaButton>
            <FaLink onClick={() => { setPicking(null) }}>{t('faWorkbench:content.cancel')}</FaLink>
          </span>
        ) : null}
      </div>

      <div className="fa-cx-ed-sec">
        <span className="fa-tag">{t('faWorkbench:inv.feedback')}</span>
        <span className="fa-cx-ed-fbs">
          {feedbacks.length === 0 && legacy.length === 0 ? <span className="fa-dash">{t('faWorkbench:inv.noFeedback')}</span> : null}
          {legacy.map((entry, index) => (
            <div key={`legacy-${String(index)}`} className="fa-cx-ed-fb">
              <span className="fa-cx-tl-time">{entry.date ? faShortDay(entry.date) : t('faWorkbench:inv.legacy')}</span>
              <span className="fa-cx-ef-text">{entry.text}</span>
            </div>
          ))}
          {feedbacks.map((entry, index) => (
            <div key={`${entry.date}-${String(index)}`} className="fa-cx-ed-fb">
              <span className="fa-cx-tl-time">{faShortDay(entry.date)}</span>
              <span className="fa-cx-ef-text">{entry.text}</span>
              {readOnly ? null : (
                <span className="fa-cx-ef-acts">
                  <FaLink onClick={() => { setFeedback({ index, text: entry.text, disposition: row.disposition ?? 'interest' }) }}>{t('faWorkbench:todo.edit')}</FaLink>
                  <FaLink danger onClick={() => { saveFeedback(feedbacks.filter((_, at) => at !== index)) }}>{t('faWorkbench:content.delete')}</FaLink>
                </span>
              )}
            </div>
          ))}
          {feedback ? (
            <div className="fa-cx-fb-form">
              <FaTextarea
                rows={2}
                aria-label={t('faWorkbench:inv.feedbackPlaceholder')}
                placeholder={t('faWorkbench:inv.feedbackPlaceholder')}
                value={feedback.text}
                onChange={(event) => { setFeedback({ ...feedback, text: event.currentTarget.value }) }}
              />
              <label className="fa-cx-sel">
                {t('faWorkbench:inv.disposition')}
                <FaSelect value={feedback.disposition} onChange={(event) => { setFeedback({ ...feedback, disposition: event.currentTarget.value }) }}>
                  {DISPOSITIONS.map((item) => <option key={item} value={item}>{t(DISPOSITION_LABEL[item]!)}</option>)}
                </FaSelect>
              </label>
              <FaButton
                size="sm" variant="primary" disabled={!feedback.text.trim() || write.busy}
                onClick={() => {
                  const text = feedback.text.trim()
                  // 旧字段里的历史先并进来再写，免得第一次保存就把它们冲掉。
                  const base = feedbacks.length ? feedbacks : legacy
                  const next = feedback.index === null
                    ? [...base, { date: faDay(new Date()), text, created_by: meId }]
                    : base.map((item, at) => (at === feedback.index ? { ...item, text, updated_by: meId } : item))
                  saveFeedback(next, feedback.disposition)
                }}
              >
                {t('faWorkbench:content.save')}
              </FaButton>
              <FaLink onClick={() => { setFeedback(null) }}>{t('faWorkbench:content.cancel')}</FaLink>
            </div>
          ) : readOnly ? null : (
            <FaLink onClick={() => { setFeedback({ index: null, text: '', disposition: row.disposition ?? 'interest' }) }}>{t('faWorkbench:inv.addFeedback')}</FaLink>
          )}
        </span>
      </div>

      <div className="fa-cx-ed-sec">
        <span className="fa-tag">{t('faWorkbench:inv.meetings')}</span>
        <span className="fa-cx-ed-mtgs">
          {meetings.length === 0 ? <span className="fa-dash">{t('faWorkbench:inv.noMeeting')}</span> : null}
          {meetings.map((event) => (
            <div key={event.id} className={`fa-cx-ed-mtg${new Date(event.end_time).getTime() < cutoff ? ' fa-cx-is-past' : ''}`}>
              <span className="fa-cx-tl-time">{faShortDay(dayOf(event.start_time))} {faClock(event.start_time, locale)}–{faClock(event.end_time, locale)}</span>
              <span className="fa-cx-ef-text">{event.meeting_name}</span>
              {readOnly ? null : (
                <span className="fa-cx-ef-acts">
                  <FaLink onClick={() => { startMeeting(event) }}>{t('faWorkbench:todo.edit')}</FaLink>
                  {deleting === 'meeting' ? (
                    <FaConfirm
                      text={t('faWorkbench:inv.meetingDeleteConfirm')}
                      onOk={() => {
                        void write.run(async (data, rowsApi) => { await data.remove('calendar_events', event.id); rowsApi.drop('calendar_events', event.id) })
                          
                        setDeleting(null)
                      }}
                      onCancel={() => { setDeleting(null) }}
                    />
                  ) : <FaLink danger onClick={() => { setDeleting('meeting') }}>{t('faWorkbench:content.delete')}</FaLink>}
                </span>
              )}
              <FaCxSub>{[event.meeting_type, event.location_type === '线下' ? (event.location_address || '线下') : event.location_type, event.notes].filter(Boolean).join(' · ')}</FaCxSub>
            </div>
          ))}
          {meeting ? (
            <div className="fa-cx-mtg-form">
              <div className="fa-cx-tf-grid">
                <FaField label={t('faWorkbench:inv.mtgTitle')}>
                  <FaInput value={meeting.title} onChange={(event) => { setMeeting({ ...meeting, title: event.currentTarget.value }) }} />
                </FaField>
                <FaField label={t('faWorkbench:inv.mtgType')}>
                  <Choices value={meeting.type} onChange={(next) => { setMeeting({ ...meeting, type: next }) }}>
                    {meetingTypes.map((type) => <option key={type} value={type}>{type}</option>)}
                  </Choices>
                </FaField>
                <FaField label={t('faWorkbench:inv.mtgPerson')}>
                  <FaSelect value={meeting.contactId} onChange={(event) => { setMeeting({ ...meeting, contactId: event.currentTarget.value }) }}>
                    <option value="">—</option>
                    {contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name} · {contact.title}</option>)}
                  </FaSelect>
                </FaField>
                <FaField label={t('faWorkbench:inv.date')}>
                  <FaInput type="date" value={meeting.day} onChange={(event) => { setMeeting({ ...meeting, day: event.currentTarget.value }) }} />
                </FaField>
                <FaField label={t('faWorkbench:inv.start')}>
                  <FaInput type="time" value={meeting.start} onChange={(event) => { setMeeting({ ...meeting, start: event.currentTarget.value }) }} />
                </FaField>
                <FaField label={t('faWorkbench:inv.end')}>
                  <FaInput type="time" value={meeting.end} onChange={(event) => { setMeeting({ ...meeting, end: event.currentTarget.value }) }} />
                </FaField>
                <FaField label={t('faWorkbench:inv.place')}>
                  <Choices value={meeting.place} onChange={(next) => { setMeeting({ ...meeting, place: next }) }}>
                    {(options.location_type?.length ? options.location_type : ['线上', '线下']).map((place) => <option key={place} value={place}>{place}</option>)}
                  </Choices>
                </FaField>
                {meeting.place === '线下' ? (
                  <FaField label={t('faWorkbench:inv.address')}>
                    <FaInput value={meeting.address} onChange={(event) => { setMeeting({ ...meeting, address: event.currentTarget.value }) }} />
                  </FaField>
                ) : null}
                <span className="fa-cx-sel"><span>{t('faWorkbench:inv.attendees')}</span><span className="fa-cx-tag-chip">{personName(rows, meId, t) || '—'}</span></span>
              </div>
              <FaTextarea rows={2} aria-label={t('faWorkbench:inv.note')} placeholder={t('faWorkbench:inv.note')} value={meeting.note} onChange={(event) => { setMeeting({ ...meeting, note: event.currentTarget.value }) }} />
              <FaActs>
                <FaButton size="sm" variant="ghost" onClick={() => { setMeeting(null) }}>{t('faWorkbench:content.cancel')}</FaButton>
                <FaButton size="sm" variant="primary" disabled={!meeting.day || !meeting.start || !meeting.end || write.busy} onClick={saveMeeting}>{t('faWorkbench:content.save')}</FaButton>
              </FaActs>
            </div>
          ) : readOnly ? null : (
            <FaLink onClick={() => { startMeeting() }}>{t('faWorkbench:inv.addMeeting')}</FaLink>
          )}
        </span>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </div>
  )
}

interface MeetingDraft {
  id: string | null
  title: string
  type: string
  contactId: string
  day: string
  start: string
  end: string
  place: string
  address: string
  note: string
}


export { InvestorRow }
