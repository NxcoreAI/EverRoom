/**
 * 首页“日历”页：一张月历，加选中日的日程。
 * 日程来自数据底座的 calendar_events：不挂项目的；挂在我参与的项目上的会议；待办在截止前自动占的那一小时（编号是待办的）。
 * 改和删写回同一份底座。待办的那一场改的是待办的截止时间，日程由网关跟着改。
 * 摆法、交互、每种状态的样子照原型 demo 的日历标签（.claude/fa-demo-src/g-cal.js）和线上版的日历。
 */
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronUp, Plus } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaLibraryRows } from '../FaLibrary'
import { meKey, optionsOf, personKey, personName, useFaLibrary, useFaWrite } from '../FaLibrary'
import { FA_MEETING_TYPE_OPTIONS, faDay } from '../model'
import { FaButton, FaCxError, FaField, FaInput, FaLink, FaPill, FaSelect } from '../atoms'
import { FaGeneralBody } from './FaGeneralBody'
import {
  TODO_DUE_HOURS,
  calModeOf,
  emptyEventDraft,
  eventDraftOf,
  eventFields,
  eventProblem,
  eventState,
  eventsOf,
  eventsOn,
  isPlainDay,
  monthBounds,
  monthGrid,
  monthOf,
  movedEnd,
  shiftDate,
  shiftMonth,
  todoDeadline,
  todoDraftOf,
  type FaCalMode,
  type FaEventDraft,
  type FaEventProblem,
  type FaEventView,
  type FaTodoDraft,
} from './calendarModel'
import { createStore, useStore } from './store'
import { formKeys, nextFrame } from './formBits'
import { useFocusSignal } from './useFocusSignal'
import { onFaReveal } from '../../search/reveal'

/** 选项表里“地点”的两个值。 */
const ONLINE = '线上'

interface FaCalState {
  /** 月历显示的月，YYYY-MM。 */
  view: string
  /** 选中日。 */
  sel: string
  /** 打开的表单：日程的编号，新建是 new。 */
  form: string
  /** 等确认删除的日程。 */
  del: string
  /** 上一次动这一页是哪一天。换了一天，选中日回到今天。 */
  day: string
}

// 状态放在模块里：切到别的标签页这一页会卸载，回来时还停在原来选的那一天。
const firstDay = faDay(new Date())
const calStore = createStore<FaCalState>({ view: monthOf(firstDay), sel: firstDay, form: '', del: '', day: firstDay })

const CAL_KEYS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
const WEEK_KEYS: readonly string[] = ['faWorkbench:g.cal.week.1', 'faWorkbench:g.cal.week.2', 'faWorkbench:g.cal.week.3', 'faWorkbench:g.cal.week.4', 'faWorkbench:g.cal.week.5', 'faWorkbench:g.cal.week.6', 'faWorkbench:g.cal.week.7']
const STATE_KEYS: Readonly<Record<'ended' | 'ongoing' | 'upcoming', string>> = {
  ended: 'faWorkbench:meeting.ended',
  ongoing: 'faWorkbench:meeting.ongoing',
  upcoming: 'faWorkbench:meeting.upcoming',
}
const PROBLEM_KEYS: Readonly<Record<FaEventProblem, string>> = {
  title: 'faWorkbench:g.cal.needTitle',
  date: 'faWorkbench:g.cal.needDate',
  time: 'faWorkbench:g.cal.needTime',
  order: 'faWorkbench:g.cal.needOrder',
}

const kindOf = (event: FaEventView): 'online' | 'offline' => (event.place === ONLINE ? 'online' : 'offline')

interface EventFormProps {
  /** 改的那一场；新建是 null。新建的没有删除。 */
  event: FaEventView | null
  date: string
  types: readonly string[]
  places: readonly string[]
  rows: FaLibraryRows
  /** 正在等确认删除。 */
  confirming: boolean
  onCancel: () => void
  onSaved: (id: string, date: string) => void
  onAskDelete?: () => void
  onCancelDelete?: () => void
  onDeleted?: () => void
}

function EventForm({ event, date, types, places, rows, confirming, onCancel, onSaved, onAskDelete, onCancelDelete, onDeleted }: EventFormProps) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaEventDraft>(() => (event ? eventDraftOf(event) : emptyEventDraft(date, meKey(rows))))
  const [startFrom, setStartFrom] = useState(draft.start)
  const [endFrom, setEndFrom] = useState(draft.end)
  const write = useFaWrite()
  const { reload } = useFaLibrary()
  const [titleRef, focusTitle] = useFocusSignal<HTMLInputElement>()
  const patch = <K extends keyof FaEventDraft>(key: K, value: FaEventDraft[K]): void => { setDraft((current) => ({ ...current, [key]: value })) }
  // 这一场原来的类型不在可选的几种里时也列进来，免得一保存就丢了
  const allTypes = draft.type && !types.includes(draft.type) ? [...types, draft.type] : types
  // 参会人：离职的人不再出现在新选的名单里；已经选上的人即使后来离职也留着，同 PeopleSelect 的“名单外的值也留得住”。
  // 排在一场里的会上、但同事表里已经没有的编号，也补成一个胶囊，让人看得见、点得掉。
  const inDirectory = rows.profiles.filter((profile) => profile.in_directory !== false)
  const shown = new Set(inDirectory.map(personKey))
  const kept = draft.attendees.filter((id) => !shown.has(id))
  const attendeeChoices: Array<{ id: string; key: string; name: string }> = [
    ...inDirectory.map((profile) => ({ id: profile.id, key: personKey(profile), name: personName(rows, personKey(profile), t) })),
    ...kept.map((id) => ({ id: `kept:${id}`, key: id, name: personName(rows, id, t) })),
  ]
  const [online = ONLINE, offline = '线下'] = places

  const onStart = (value: string): void => {
    // 开始时间改了，结束时间跟着挪，时长不变
    const moved = movedEnd(startFrom, value, endFrom)
    setDraft((current) => ({ ...current, start: value, end: value && moved ? moved : current.end }))
    if (value) setStartFrom(value)
    if (moved) setEndFrom(moved)
  }
  // 存不下（名称空着、时间填错）时不收表单，人接着在原来的格里改
  const save = async (): Promise<void> => {
    const problem = eventProblem(draft)
    if (problem) {
      showToast({ variant: 'error', title: t(PROBLEM_KEYS[problem]) })
      if (problem === 'title') focusTitle()
      return
    }
    let savedId = event?.id ?? ''
    // 挂了项目又带着机构的会议，网关会带着改对接记录：整份重取一次
    let refollow = false
    const ok = await write.run(async (data, { apply }) => {
      const row = event
        ? await data.update('calendar_events', event.id, eventFields(draft, event.row))
        : await data.create('calendar_events', eventFields(draft, null))
      savedId = row.id
      refollow = Boolean(row.deal_id && row.firm_id)
      apply('calendar_events', row)
    })
    if (!ok) return
    if (refollow) reload()
    showToast({ title: t(event ? 'faWorkbench:g.cal.updated' : 'faWorkbench:g.cal.added') })
    onSaved(savedId, draft.date)
  }
  const remove = async (): Promise<void> => {
    if (!event) return
    const ok = await write.run(async (data, { drop }) => {
      await data.remove('calendar_events', event.id)
      drop('calendar_events', event.id)
    })
    if (ok) onDeleted?.()
  }

  return (
    <div className="fa-cx-gform fa-g-cal-form" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      <div className="fa-cx-tf-grid">
        <FaField label={t('faWorkbench:g.cal.title')} className="fa-g-is-wide">
          <FaInput ref={titleRef} name="title" value={draft.title} placeholder={t('faWorkbench:g.cal.titlePlaceholder')} autoComplete="off" onChange={(e) => { patch('title', e.currentTarget.value) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.cal.type')}>
          <FaSelect name="meeting_type" value={draft.type} onChange={(e) => { patch('type', e.currentTarget.value) }}>
            {allTypes.map((type) => <option key={type} value={type}>{type}</option>)}
          </FaSelect>
        </FaField>
        <FaField label={t('faWorkbench:inv.date')}>
          <FaInput name="date" type="date" value={draft.date} onChange={(e) => { patch('date', e.currentTarget.value) }} />
        </FaField>
        <FaField label={t('faWorkbench:inv.start')}>
          <FaInput name="start_time" type="time" value={draft.start} onChange={(e) => { onStart(e.currentTarget.value) }} />
        </FaField>
        <FaField label={t('faWorkbench:inv.end')}>
          <FaInput name="end_time" type="time" value={draft.end} onChange={(e) => { patch('end', e.currentTarget.value); if (e.currentTarget.value) setEndFrom(e.currentTarget.value) }} />
        </FaField>
      </div>
      <div className="fa-g-cal-pair">
        <span className="fa-g-cal-opt">
          <span className="fa-g-cal-lab">{t('faWorkbench:g.cal.place')}</span>
          <span className="fa-g-cal-pills">
            {[online, offline].map((place) => (
              <FaPill key={place} on={draft.place === place} onClick={() => { patch('place', place) }}>{place}</FaPill>
            ))}
          </span>
        </span>
        <FaField label={t('faWorkbench:inv.address')}>
          <FaInput name="location_address" value={draft.address} autoComplete="off" placeholder={t(draft.place === ONLINE ? 'faWorkbench:g.cal.linkPlaceholder' : 'faWorkbench:g.cal.addressPlaceholder')} onChange={(e) => { patch('address', e.currentTarget.value) }} />
        </FaField>
      </div>
      <div className="fa-g-cal-opt">
        <span className="fa-g-cal-lab">{t('faWorkbench:g.cal.attendees')}</span>
        <span className="fa-g-cal-pills">
          {attendeeChoices.map((choice) => {
            const on = draft.attendees.includes(choice.key)
            return (
              <FaPill key={choice.id} on={on} onClick={() => { patch('attendees', on ? draft.attendees.filter((id) => id !== choice.key) : [...draft.attendees, choice.key]) }}>
                {choice.name}
              </FaPill>
            )
          })}
        </span>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      <div className="fa-cx-acts">
        {confirming
          ? (
            <span className="fa-cx-confirm-del" role="alert">
              {t('faWorkbench:g.cal.deleteConfirm')}
              <FaLink onClick={onCancelDelete}>{t('faWorkbench:content.cancel')}</FaLink>
              <FaLink danger onClick={() => { void remove() }}>{t('faWorkbench:content.delete')}</FaLink>
            </span>
          )
          : (event && onAskDelete ? <FaLink danger onClick={onAskDelete}>{t('faWorkbench:content.delete')}</FaLink> : null)}
        <FaButton variant="ghost" size="sm" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" size="sm" onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaButton>
      </div>
    </div>
  )
}

function TodoForm({ event, onCancel, onSaved }: { event: FaEventView; onCancel: () => void; onSaved: (id: string, date: string) => void }) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaTodoDraft>(() => todoDraftOf(event))
  const write = useFaWrite()
  const { reload } = useFaLibrary()
  const [dateRef, focusDate] = useFocusSignal<HTMLInputElement>()
  const hours = TODO_DUE_HOURS.includes(draft.due) ? TODO_DUE_HOURS : [draft.due, ...TODO_DUE_HOURS]
  const save = async (): Promise<void> => {
    const date = draft.date.trim()
    if (!isPlainDay(date)) {
      showToast({ variant: 'error', title: t('faWorkbench:g.cal.needDate') })
      focusDate()
      return
    }
    // 待办改了截止时间，网关会把它那一场日程跟着改：整份重取一次
    const ok = await write.run(async (data, { apply }) => {
      const row = await data.update('deal_todos', event.todoId ?? '', { deadline: todoDeadline(draft) })
      apply('deal_todos', row)
    })
    if (!ok) return
    reload()
    showToast({ title: t('faWorkbench:g.cal.todoUpdated') })
    onSaved(event.id, date)
  }
  return (
    <div className="fa-cx-gform fa-g-cal-form" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      <div className="fa-cx-tf-grid">
        <FaField label={t('faWorkbench:inv.date')}>
          <FaInput ref={dateRef} name="date" type="date" value={draft.date} onChange={(e) => { setDraft((current) => ({ ...current, date: e.currentTarget.value })) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.cal.due')}>
          <FaSelect name="deadline" value={draft.due} onChange={(e) => { setDraft((current) => ({ ...current, due: e.currentTarget.value })) }}>
            {hours.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
          </FaSelect>
        </FaField>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      <div className="fa-cx-acts">
        <FaButton variant="ghost" size="sm" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" size="sm" onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaButton>
      </div>
    </div>
  )
}

function CalendarBody({ rows, onOpenProject }: { rows: FaLibraryRows; onOpenProject: (roomId: string) => void }) {
  const { t, formatDate } = useLocale()
  const state = useStore(calStore)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const entered = useRef(false)
  const [mode, setMode] = useState<FaCalMode>('dot')
  // 会滚动的那一层是根节点的上一层。在这里才拿得到它：子组件的挂载副作用跑的时候，上一层元素上的引用还没挂上
  const bodyOf = (): HTMLElement | null => rootRef.current?.parentElement ?? null
  const [picked, setPicked] = useState('')
  const events = useMemo(() => eventsOf(rows), [rows])
  const now = new Date()
  const today = faDay(now)
  const days = useMemo(() => monthGrid(state.view), [state.view])
  const dayEvents = useMemo(() => eventsOn(events, state.sel), [events, state.sel])
  const options = optionsOf(rows)
  const types = options.meeting_type?.length ? options.meeting_type : FA_MEETING_TYPE_OPTIONS
  const places = options.location_type?.length ? options.location_type : [ONLINE, '线下']
  const [year, month] = state.view.split('-').map(Number)
  const viewDate = new Date(year ?? 1970, (month ?? 1) - 1, 1)
  const selDate = new Date(Number(state.sel.slice(0, 4)), Number(state.sel.slice(5, 7)) - 1, Number(state.sel.slice(8)))
  const away = state.view !== monthOf(today) || state.sel !== today
  const monthLabel = `${formatDate(viewDate, { month: 'long' })} ${String(year ?? '')}`
  const selLabel = formatDate(selDate, { month: 'long', day: 'numeric', weekday: 'short' })
  // 整个月历只占一个 Tab 焦点，停在选中日；选中日不在这一页时停在当月 1 号
  const stop = days.some((day) => day.date === state.sel) ? state.sel : days.find((day) => day.inMonth)?.date ?? days[0]?.date ?? today
  const projectRoomOf = (event: FaEventView): string | null => rows.deals.find((deal) => deal.id === event.dealId)?.room_id ?? null

  // 开发模式下 React 会把挂载的副作用跑两遍：用 ref 挡住第二遍。
  // 应用一开就是好几天：换了一天，月历和选中日回到今天，开着表单也收掉。
  useLayoutEffect(() => {
    if (entered.current) return
    entered.current = true
    const day = faDay(new Date())
    if (calStore.get().day !== day) calStore.set({ view: monthOf(day), sel: day, form: '', del: '', day })
  }, [])

  // 内容区的宽度变了（窗口拉宽拉窄、名单收起或展开），跨过左右排和上下排的分界时重排。
  // 盯着内容区自己，不监听窗口的 resize：名单收起时窗口没变，内容区却宽了。
  useLayoutEffect(() => {
    const node = bodyOf()
    if (!node) return
    const update = (): void => {
      const pad = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(node).getPropertyValue('--fa-pad')) || 28 : 28
      const next = calModeOf(node.clientWidth, pad)
      setMode((current) => (current === next ? current : next))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [])

  /** 左右排时月历停在上面，日程在另一边自己滚。换了日子或者存完一条，日程回到最上面。上下排时不动。 */
  const toTop = (): void => {
    if (mode !== 'mini') return
    const body = bodyOf()
    if (body) body.scrollTop = 0
    if (listRef.current) listRef.current.scrollTop = 0
  }
  const focusIn = (selector: string): void => {
    nextFrame(() => {
      const node = bodyOf()?.querySelector<HTMLElement>(selector)
      node?.scrollIntoView?.({ block: 'nearest' })
      node?.focus({ preventScroll: true })
    })
  }
  const pick = (date: string, byKeyboard = false): void => {
    const count = eventsOn(events, date).length
    const label = formatDate(new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8))), { month: 'long', day: 'numeric', weekday: 'short' })
    calStore.set({ sel: date, form: '', del: '', view: monthOf(date), day: today })
    setPicked(t('faWorkbench:g.cal.picked', { date: label, count: count ? t('faWorkbench:g.cal.eventsAria', { n: count }) : t('faWorkbench:g.cal.noEventsAria') }))
    if (byKeyboard) focusIn(`[data-date="${date}"]`)
    toTop()
  }
  const dayKeys = (event: KeyboardEvent<HTMLButtonElement>, date: string): void => {
    const step = CAL_KEYS[event.key]
    if (step === undefined && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const bounds = monthBounds(state.view)
    pick(event.key === 'Home' ? bounds[0] : event.key === 'End' ? bounds[1] : shiftDate(date, step ?? 0), true)
  }
  const openForm = (id: string): void => {
    calStore.set({ form: state.form === id ? '' : id, del: '', day: today })
  }
  const closeForm = (id: string): void => {
    calStore.set({ form: '', del: '' })
    focusIn(id === 'new' ? '[data-cal-add]' : `[data-cal-row="${id}"]`)
  }
  const saved = (id: string, date: string): void => {
    calStore.set({ form: '', del: '', sel: date, view: monthOf(date), day: faDay(new Date()) })
    toTop()
    focusIn(id === 'new' ? '[data-cal-add]' : `[data-cal-row="${id}"]`)
  }
  const deleted = (): void => {
    calStore.set({ form: '', del: '', day: faDay(new Date()) })
    showToast({ title: t('faWorkbench:g.cal.deleted') })
    toTop()
    focusIn('[data-cal-add]')
  }
  const startNew = (): void => { calStore.set({ form: 'new', del: '', day: today }) }

  return (
    <div ref={rootRef} className={`fa-g-cal${mode === 'mini' ? ' fa-g-is-split' : ' fa-g-is-stack'} fa-g-is-${mode}`}>
      <section className="fa-g-cal-month">
        <div className="fa-g-cal-mhead">
          <button type="button" className="fa-icon-btn fa-g-turn" aria-label={t('faWorkbench:g.cal.prev')} onClick={() => { calStore.set({ view: shiftMonth(state.view, -1) }) }}>
            <ChevronUp size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <b>{monthLabel}</b>
          <button type="button" className="fa-icon-btn fa-g-turn-r" aria-label={t('faWorkbench:g.cal.next')} onClick={() => { calStore.set({ view: shiftMonth(state.view, 1) }) }}>
            <ChevronUp size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
        <div className="fa-g-cal-wk" aria-hidden="true">
          {WEEK_KEYS.map((key) => <span key={key}>{t(key)}</span>)}
        </div>
        <div className="fa-g-cal-grid" role="group" aria-label={monthLabel}>
          {days.map((day) => {
            const list = eventsOn(events, day.date)
            const isToday = day.date === today
            const sel = day.date === state.sel
            const inView = day.inMonth || String(year) === day.date.slice(0, 4)
            const dayLabel = formatDate(new Date(Number(day.date.slice(0, 4)), Number(day.date.slice(5, 7)) - 1, Number(day.date.slice(8))), inView
              ? { month: 'long', day: 'numeric', weekday: 'short' }
              : { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' })
            return (
              <button
                key={day.date}
                type="button"
                className={`fa-g-cal-day${day.inMonth ? '' : ' fa-g-is-out'}${isToday ? ' fa-g-is-today' : ''}${sel ? ' fa-g-is-sel' : ''}`}
                data-date={day.date}
                tabIndex={day.date === stop ? 0 : -1}
                aria-pressed={sel}
                aria-current={isToday ? 'date' : undefined}
                aria-label={`${dayLabel}，${list.length ? t('faWorkbench:g.cal.eventsAria', { n: list.length }) : t('faWorkbench:g.cal.noEventsAria')}${isToday ? `，${t('faWorkbench:g.cal.todayWord')}` : ''}`}
                title={list.map((event) => `${event.start} ${event.title}`).join('\n')}
                onClick={() => { pick(day.date) }}
                onKeyDown={(event) => { dayKeys(event, day.date) }}
              >
                <span className="fa-g-cal-top">
                  <span className="fa-g-cal-d">{day.dom}</span>
                  {mode === 'chip' && list.length > 1 ? <span className="fa-g-cal-n">+{list.length - 1}</span> : null}
                </span>
                {list.length === 0 ? null
                  : mode === 'chip'
                    ? <span className={`fa-g-cal-chip fa-g-is-${kindOf(list[0]!)}`}>{list[0]!.start}</span>
                    : <span className="fa-g-cal-dots">{list.slice(0, 3).map((event) => <i key={event.id} className={`fa-g-is-${kindOf(event)}`} />)}</span>}
              </button>
            )
          })}
        </div>
        <div className="fa-g-cal-foot">
          <span className="fa-g-cal-legend"><span><i className="fa-g-is-online" />{places[0] ?? ONLINE}</span><span><i className="fa-g-is-offline" />{places[1] ?? '线下'}</span></span>
          {away ? <FaLink onClick={() => { pick(today) }}>{t('faWorkbench:g.cal.backToday')}</FaLink> : null}
        </div>
      </section>
      <section className="fa-g-cal-daybox">
        <div className="fa-g-cal-dhead">
          <span>
            {selLabel}
            {dayEvents.length ? <span className="fa-g-cal-count">{t('faWorkbench:g.cal.count', { n: dayEvents.length })}</span> : null}
          </span>
          <FaButton variant="primary" size="sm" icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />} data-cal-add onClick={startNew}>
            {t('faWorkbench:g.cal.add')}
          </FaButton>
        </div>
        <div className="fa-sheet fa-g-list fa-g-cal-list" ref={listRef}>
          {state.form === 'new'
            ? (
              <div className="fa-g-cal-open">
                <EventForm
                  event={null}
                  date={state.sel}
                  types={types}
                  places={places}
                  rows={rows}
                  confirming={false}
                  onCancel={() => { closeForm('new') }}
                  onSaved={saved}
                />
              </div>
            )
            : null}
          {dayEvents.map((event) => {
            const open = state.form === event.id
            const room = projectRoomOf(event)
            const stateWord = eventState(event, now, state.sel)
            const names = event.attendees.map((id) => personName(rows, id, t)).filter(Boolean)
            const sub = [event.address, names.join('、')].filter(Boolean).join(' · ')
            return (
              <Fragment key={event.id}>
                <div
                  className={`fa-g-cal-row fa-g-is-${kindOf(event)}${event.todoId ? ' fa-g-is-todo' : ''}${open ? ' fa-g-is-open' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-expanded={open}
                  data-cal-row={event.id}
                  onClick={() => { openForm(event.id) }}
                  onKeyDown={(keyEvent) => {
                    if (keyEvent.key === 'Enter' || keyEvent.key === ' ') { keyEvent.preventDefault(); openForm(event.id) }
                  }}
                >
                  <span className="fa-g-cal-time">
                    {event.start}–{event.end}
                    {stateWord ? <i>{t(STATE_KEYS[stateWord])}</i> : null}
                  </span>
                  <span className="fa-g-cal-main">
                    <span className="fa-g-cal-title">
                      {event.todoId ? <Check size={14} strokeWidth={1.8} aria-hidden="true" /> : null}
                      <span>{event.title}</span>
                    </span>
                    <span className="fa-g-cal-info">
                      {room
                        ? <button type="button" className="fa-g-tag fa-g-cal-proj" onClick={(click) => { click.stopPropagation(); onOpenProject(room) }}>{event.projectTitle}</button>
                        : null}
                      {event.todoId ? <span className="fa-g-tag fa-g-is-line">{t('faWorkbench:g.cal.todoTag')}</span> : <span className="fa-g-tag fa-g-cal-type">{event.type}</span>}
                      <span className={`fa-g-tag fa-g-cal-${kindOf(event)}`}>{event.place}</span>
                    </span>
                    {sub ? <span className="fa-g-cal-sub">{sub}</span> : null}
                  </span>
                </div>
                {open
                  ? (
                    <div className="fa-g-cal-open">
                      {event.todoId
                        ? <TodoForm event={event} onCancel={() => { closeForm(event.id) }} onSaved={saved} />
                        : (
                          <EventForm
                            event={event}
                            date={state.sel}
                            types={types}
                            places={places}
                            rows={rows}
                            confirming={state.del === event.id}
                            onCancel={() => { closeForm(event.id) }}
                            onSaved={saved}
                            onAskDelete={() => { calStore.set({ del: event.id }) }}
                            onCancelDelete={() => { calStore.set({ del: '' }) }}
                            onDeleted={deleted}
                          />
                        )}
                    </div>
                  )
                  : null}
              </Fragment>
            )
          })}
          {dayEvents.length === 0 && state.form !== 'new' ? <p className="fa-empty">{t('faWorkbench:g.cal.empty')}</p> : null}
        </div>
      </section>
      <span className="fa-g-sr" role="status" aria-live="polite">{picked}</span>
    </div>
  )
}

export function CalendarPage({ onOpenProject }: { onOpenProject: (roomId: string) => void }) {
  return <FaGeneralBody tab="calendar">{(rows) => <CalendarBody rows={rows} onOpenProject={onOpenProject} />}</FaGeneralBody>
}

// 搜索结果点了某一场：月历翻到那个月、选中那一天，开着表单的收掉。
onFaReveal('meeting', (request) => {
  const date = request.hint?.date
  if (!date) return
  calStore.set({ view: monthOf(date), sel: date, form: '', del: '', day: faDay(new Date()) })
})
