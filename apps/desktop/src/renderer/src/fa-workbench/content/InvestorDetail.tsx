/**
 * 一家机构在一个项目里的跟进页：跟进状态、十一个带日期的勾、反馈历史、会议、下一步和待交付事项。
 * 从项目「投资人」块的清单点一家机构进来，或者从条目行（投资人页）点「跟进」进来。
 * 勾和日期、跟进状态的前进、排会以后的自动前进，都由网关的规则做；这里只管发请求和重取。
 *
 * 页面骨架是二级页：对象头在标题栏，内容在一个会滚动的栏里。身份行、任务条、滚动位置都在外层的 rail/FollowupRail。
 */
import { Children, isValidElement, useEffect, useState, type ReactNode } from 'react'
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
  tickDateOf,
  tickFields,
  tickIsOn,
  type FaTickKey,
} from './model'
import { Check } from 'lucide-react'
import { faClock } from '../format'
import { FaDash, FaStatus } from '../primitives'
import { DISPOSITIONS, DISPOSITION_LABEL, FOLLOW_TONE, clockOf, dayLabel, dayOf, feedbacksOf, followProgress, legacyFeedbackOf, meetingTypesOf, snapshotOf, type FeedbackEntry, type StageState } from './investor-shared'
import { prefersReducedMotion } from './control/overlay'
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
export function Choices({ value, onChange, children, disabled = false }: { value: string; onChange: (next: string) => void; children: ReactNode; disabled?: boolean }) {
  const [current, setCurrent] = useState(value)
  useEffect(() => { setCurrent(value) }, [value])
  const listed = Children.toArray(children).some((child) => isValidElement<{ value?: string }>(child) && String(child.props.value ?? '') === current)
  return (
    <FaSelect value={current} disabled={disabled} onChange={(event) => { const next = event.currentTarget.value; setCurrent(next); onChange(next) }}>
      {listed ? null : <option value={current}>{current || '—'}</option>}
      {children}
    </FaSelect>
  )
}

/**
 * 一家机构的跟进：跟进状态、投资人、进度勾、反馈历史、会议。
 * 在项目的内容区里画（没有对象头）；跟进页的外壳把对象头画在上面。
 */
export function InvestorDetail({
  row, project, readOnly, contacts, firmName, events, meId, onOpenInstitution, onOpenPerson, focus = null, onFocusDone,
}: {
  row: FaDealTracklog
  project: FaListedProject
  readOnly: boolean
  contacts: FaInvestorContact[]
  firmName: string
  events: FaCalendarEvent[]
  meId: string | null
  /** 打开这家机构的档案页。不给时不画这个入口（投资人块的展开里没有档案页）。 */
  onOpenInstitution?: () => void
  /** 点一位投资人：打开他的档案页。 */
  onOpenPerson?: (personId: string) => void
  /** 对象头点了「编辑」：把焦点和视线移到那一处（跟进状态和联系人）。移过去以后调 onFocusDone。 */
  focus?: 'follow' | null
  onFocusDone?: () => void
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
  // 对象头的「编辑」点了：滚到跟进那一块，焦点放到跟进状态上。
  useEffect(() => {
    if (!focus) return
    document.getElementById('fa-fu-follow')?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    document.getElementById('fa-fu-follow')?.querySelector('select')?.focus({ preventScroll: true })
    onFocusDone?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus])
  const options = optionsOf(rows)
  const meetings = events.filter((event) => event.firm_id === row.firm_id).sort((a, b) => a.start_time.localeCompare(b.start_time))
  // 开会要选的会议类型：选项表里没有带客户机构名字的那几项时补上中性的叫法，否则这一类在这台机器上根本选不到。
  const meetingTypes = meetingTypesOf(options.meeting_type?.length ? options.meeting_type : FA_MEETING_TYPE_OPTIONS)
  // 反馈条目和旧的那一段字合并成一条时间线。旧字段是条目的快照；只有一条条目都没有的行才读它，免得同一段出现两遍。
  const feedbacks = feedbacksOf(row)
  const legacy = feedbacks.length ? [] : legacyFeedbackOf(row)
  const contact = contacts.find((entry) => entry.id === row.contact_id)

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

  const next = meetings.find((event) => new Date(event.start_time).getTime() >= (cutoff || Date.now())) ?? null
  const ticksOn = FA_TICKS.filter((tick) => tickIsOn(row, tick.key)).length
  const progress = followProgress(row)

  return (
    <div className="fa-cx fa-fu">
      {readOnly ? (
        <FaCxSub>{t('faWorkbench:inv.readOnly')}</FaCxSub>
      ) : null}

      {/* 推进进度：十一个环节横着排，当前位置高亮，做过的打勾，后面的等着。 */}
      <section className="fa-fu-sec" aria-label={t('faWorkbench:fu.progress')}>
        <div className="fa-fu-head">
          <h3>{t('faWorkbench:fu.progress')}</h3>
          <span className="fa-fu-n">{progress.current + 1} / {progress.steps.length}</span>
        </div>
        {/* 一段对应一个环节：点一下跳到下面那一项，改日期或补打勾。 */}
        <ol className="fa-prog">
          {progress.steps.map((step, index) => {
            const tick = FA_TICKS.find((one) => one.key === step.keys[0])
            const label = step.keys[0] === 'nda_sent' && tick ? t('faWorkbench:fu.stageNda') : t(tick?.label ?? '')
            return (
              <li key={step.keys[0]} className={`fa-prog-step fa-prog-${step.state}`} data-current={step.state === 'current' || undefined}>
                <button
                  type="button"
                  className="fa-prog-btn"
                  aria-label={`${label}${step.state === 'current' ? ` · ${t('faWorkbench:fu.currentStage')}` : ''}`}
                  onClick={() => {
                    document.getElementById('fa-fu-ticks')?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
                    document.querySelector<HTMLElement>(`#fa-fu-ticks .fa-fu-tick:nth-child(${FA_TICKS.findIndex((one) => one.key === step.keys[0]) + 1})`)?.focus({ preventScroll: true })
                  }}
                >
                  <span className="fa-prog-dot" aria-hidden="true">
                    {step.state === 'done' ? <Check size={11} strokeWidth={2.6} /> : <span>{index + 1}</span>}
                  </span>
                  <span className="fa-prog-line" aria-hidden="true" />
                  <span className="fa-prog-label">{label}</span>
                  <span className="fa-prog-date num-tabular">{step.date ? faShortDay(dayLabel(step.date)) : '—'}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </section>

      {/* 三张小卡：跟进状态、下一步、待交付事项。 */}
      <div className="fa-fu-cards">
        <section className="fa-fu-card" id="fa-fu-follow">
          <div className="fa-fu-head"><h3>{t('faWorkbench:fu.followCard')}</h3></div>
          <div className="fa-fu-card-body">
            <label className="fa-cx-sel fa-fu-card-sel">
              <span>{t('faWorkbench:inv.follow')}</span>
              <Choices value={row.follow_status} disabled={readOnly} onChange={(value) => { saveRow({ follow_status: value }) }}>
                {followOrder(options).map((status) => <option key={status} value={status}>{status}</option>)}
              </Choices>
            </label>
            <label className="fa-cx-sel fa-fu-card-sel">
              <span>{t('faWorkbench:inv.contact')}</span>
              <FaSelect
                value={row.contact_id ?? ''}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  if (value === 'new') setNewContact({ name: '', title: '', role: '' })
                  else saveRow({ contact_id: value || null })
                }}
              >
                <option value="">—</option>
                {contacts.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.title}</option>)}
                <option value="new">{t('faWorkbench:inv.newContact')}</option>
              </FaSelect>
            </label>
            <div className="fa-fu-card-acts">
              {contact && onOpenPerson ? (
                <FaLink onClick={() => { onOpenPerson(contact.id) }}>{t('faWorkbench:fu.openPerson')}</FaLink>
              ) : null}
              {onOpenInstitution ? <FaLink onClick={onOpenInstitution}>{t('faWorkbench:inv.firmProfile')}</FaLink> : null}
              {readOnly ? null : (deleting === 'eng' ? (
                <FaConfirm
                  text={t('faWorkbench:inv.deleteConfirm')}
                  onOk={() => {
                    void write.run(async (data, rowsApi) => { await data.remove('deal_tracklog', row.id); rowsApi.drop('deal_tracklog', row.id) })
                    setDeleting(null)
                  }}
                  onCancel={() => { setDeleting(null) }}
                />
              ) : <FaLink danger onClick={() => { setDeleting('eng') }}>{t('faWorkbench:inv.deleteEng')}</FaLink>)}
            </div>
          </div>
        </section>

        <section className="fa-fu-card">
          <div className="fa-fu-head"><h3>{t('faWorkbench:inv.nextAction')}</h3></div>
          <div className="fa-fu-card-body">
            <div className="fa-fu-fact">
              <span>{t('faWorkbench:inv.next')}</span>
              <b>{next ? `${faShortDay(dayOf(next.start_time))} ${faClock(next.start_time, locale)} · ${next.meeting_name}` : '—'}</b>
            </div>
            <div className="fa-fu-fact">
              <span>{t('faWorkbench:fu.nextStep')}</span>
              <b>{row.next_action || '—'}</b>
            </div>
            {row.next_due_at ? (
              <div className="fa-fu-fact">
                <span>{t('faWorkbench:fu.nextDue')}</span>
                <b className={!readOnly && new Date(row.next_due_at).getTime() < (cutoff || Date.now()) ? 'fa-fu-due-late' : undefined}>
                  {faShortDay(dayLabel(row.next_due_at))}
                </b>
              </div>
            ) : null}
          </div>
        </section>

        <section className="fa-fu-card">
          <div className="fa-fu-head"><h3>{t('faWorkbench:inv.owed')}</h3></div>
          <div className="fa-fu-card-body">
            <p className={row.owed ? 'fa-fu-owed' : 'fa-fu-owed fa-fu-owed-empty'}>{row.owed || t('faWorkbench:fu.noOwed')}</p>
          </div>
        </section>
      </div>

      {newContact ? (
        <div className="fa-fu-sheet fa-cx-fb-form">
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

      {/* 十一个勾（披露记录）：进度条下面是逐项的日期，错了可以在这里改。 */}
      <section className="fa-fu-sec" id="fa-fu-ticks">
        <div className="fa-fu-head">
          <h3>{t('faWorkbench:fu.ticksTitle')}</h3>
          <span className="fa-fu-n">{ticksOn} / {FA_TICKS.length}</span>
        </div>
        <div className="fa-fu-sheet">
          <div className="fa-fu-ticks">
            {FA_TICKS.map((tick) => {
              const on = tickIsOn(row, tick.key)
              const date = tickDateOf(row, tick.key)
              return (
                <button
                  key={tick.key}
                  type="button"
                  className={`fa-fu-tick${on ? ' fa-fu-is-on' : ''}`}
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
          </div>
          {picking ? (
            <div className="fa-fu-tick-pick">
              {t('faWorkbench:inv.tickDate', { name: t(FA_TICKS.find((tick) => tick.key === picking)?.label ?? '') })}
              <FaInput type="date" aria-label={t('faWorkbench:inv.tickDateName')} value={tickDay} onChange={(event) => { setTickDay(event.currentTarget.value) }} />
              <FaButton size="sm" variant="primary" disabled={!tickDay} onClick={() => { setTick(picking, tickDay) }}>{t('faWorkbench:inv.ok')}</FaButton>
              <FaLink onClick={() => { setPicking(null) }}>{t('faWorkbench:content.cancel')}</FaLink>
            </div>
          ) : null}
        </div>
      </section>

      {/* 时间线：反馈和会议排在一起，新的在上。 */}
      <section className="fa-fu-sec" id="fa-fu-feedback">
        <div className="fa-fu-head">
          <h3>{t('faWorkbench:fu.timeline')}</h3>
          <span className="fa-fu-n">{feedbacks.length + legacy.length + meetings.length}</span>
          <span className="fa-cx-spacer" />
          {readOnly || feedback ? null : (
            <FaButton size="sm" onClick={() => { setFeedback({ index: null, text: '', disposition: row.disposition ?? 'interest' }) }}>{t('faWorkbench:inv.addFeedback')}</FaButton>
          )}
          {readOnly || meeting ? null : <FaButton size="sm" onClick={() => { startMeeting() }}>{t('faWorkbench:inv.addMeeting')}</FaButton>}
        </div>
        <div className="fa-fu-sheet fa-fu-fbs">
          {feedbacks.length === 0 && legacy.length === 0 && meetings.length === 0 ? <p className="fa-empty">{t('faWorkbench:fu.timelineEmpty')}</p> : null}
          {[...meetings].reverse().map((event) => (
            <div key={event.id} className={`fa-fu-fb${new Date(event.end_time).getTime() < cutoff ? ' fa-fu-is-past' : ''}`}>
              <span className="fa-cx-tl-time">{faShortDay(dayOf(event.start_time))} {faClock(event.start_time, locale)}–{faClock(event.end_time, locale)}</span>
              <span className="fa-fu-fb-text"><b>{event.meeting_name}</b>{event.notes ? <FaCxSub>{event.notes}</FaCxSub> : null}</span>
              <FaCxSub>{[event.meeting_type, event.location_type === '线下' ? (event.location_address || '线下') : event.location_type].filter(Boolean).join(' · ')}</FaCxSub>
              {readOnly ? null : (
                <span className="fa-fu-fb-acts">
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
            </div>
          ))}
          {legacy.map((entry, index) => (
            <div key={`legacy-${String(index)}`} className="fa-fu-fb">
              <span className="fa-cx-tl-time">{entry.date ? faShortDay(entry.date) : t('faWorkbench:inv.legacy')}</span>
              <span className="fa-fu-fb-text">{entry.text}</span>
            </div>
          ))}
          {feedbacks.map((entry, index) => (
            <div key={`${entry.date}-${String(index)}`} className="fa-fu-fb">
              <span className="fa-cx-tl-time">{faShortDay(entry.date)}</span>
              <span className="fa-fu-fb-text">{entry.text}</span>
              {readOnly ? null : (
                <span className="fa-fu-fb-acts">
                  <FaLink onClick={() => { setFeedback({ index, text: entry.text, disposition: row.disposition ?? 'interest' }) }}>{t('faWorkbench:todo.edit')}</FaLink>
                  <FaLink danger onClick={() => { saveFeedback(feedbacks.filter((_, at) => at !== index)) }}>{t('faWorkbench:content.delete')}</FaLink>
                </span>
              )}
            </div>
          ))}
          {feedback ? (
            <div className="fa-cx-fb-form fa-fu-fb-form">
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
                  const grown = feedback.index === null
                    ? [...base, { date: faDay(new Date()), text, created_by: meId }]
                    : base.map((item, at) => (at === feedback.index ? { ...item, text, updated_by: meId } : item))
                  saveFeedback(grown, feedback.disposition)
                }}
              >
                {t('faWorkbench:content.save')}
              </FaButton>
              <FaLink onClick={() => { setFeedback(null) }}>{t('faWorkbench:content.cancel')}</FaLink>
            </div>
          ) : null}
        </div>
      </section>

      {meeting ? (
        <section className="fa-fu-sec" id="fa-fu-meetings">
          <div className="fa-fu-head"><h3>{t('faWorkbench:inv.mtgTitle')}</h3></div>
          <div className="fa-fu-sheet">
            <div className="fa-cx-mtg-form fa-fu-mtg-form">
              <div className="fa-cx-tf-grid">
                <FaField label={t('faWorkbench:inv.mtgTitle')}>
                  <FaInput value={meeting.title} onChange={(event) => { setMeeting({ ...meeting, title: event.currentTarget.value }) }} />
                </FaField>
                <FaField label={t('faWorkbench:inv.mtgType')}>
                  <Choices value={meeting.type} onChange={(value) => { setMeeting({ ...meeting, type: value }) }}>
                    {meetingTypes.map((type) => <option key={type} value={type}>{type}</option>)}
                  </Choices>
                </FaField>
                <FaField label={t('faWorkbench:inv.mtgPerson')}>
                  <FaSelect value={meeting.contactId} onChange={(event) => { setMeeting({ ...meeting, contactId: event.currentTarget.value }) }}>
                    <option value="">—</option>
                    {contacts.map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.title}</option>)}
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
                  <Choices value={meeting.place} onChange={(value) => { setMeeting({ ...meeting, place: value }) }}>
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
          </div>
        </section>
      ) : null}

      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </div>
  )
}

/** 对象头右侧的跟进状态：颜色和清单里的一样。 */
export function FollowStatusChip({ status }: { status: string }) {
  return <FaStatus tone={FOLLOW_TONE[status] ?? 'unknown'}>{status}</FaStatus>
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

/** 一行里没填的格子。 */
export { FaDash }