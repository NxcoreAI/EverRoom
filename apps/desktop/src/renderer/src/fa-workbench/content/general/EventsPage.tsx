/**
 * 总助手“事件”页：投资事件库，市场上别的公司融了哪一轮。一行一个公司，点开看这家公司的各轮融资。
 * 数据是数据底座的 investment_events（一家公司一条）和 investment_event_rounds（一轮一条）；新增、修改、删除写回同一份底座。
 * 删公司时网关会连带删它的融资记录。
 * 摆法、交互、每种状态的样子照原型 demo 的事件标签（.claude/fa-demo-src/g-events.js）和线上版的投资事件库。
 *
 * 和原型不一样的一处：删除对所有人显示。线上版只有管理员能删；本地拿不到角色，现在也只有当前用户一个人。
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInvestmentEvent, FaInvestmentEventRound, FaInvestorRef } from '../../../../../shared/fa-data'
import { optionsOf, useFaLibrary, useFaWrite, type FaLibraryRows } from '../FaLibrary'
import { FaDash } from '../../primitives'
import { FaButton, FaCxError, FaField, FaInput, FaLink, FaPill, FaSelect, FaTextarea } from '../atoms'
import { FaGeneralBody } from './FaGeneralBody'
import {
  companiesOf,
  companyDraftOf,
  companyHit,
  companyFields,
  emptyCompanyDraft,
  emptyRoundDraft,
  faOptions,
  firmRoomOf,
  isMonth,
  personRoomOf,
  roundDraftOf,
  roundFields,
  roundOptions,
  sameShortName,
  searchCompanies,
  subTracks,
  toggleFa,
  type FaCompanyDraft,
  type FaCompanyView,
  type FaRoundDraft,
} from './eventsModel'
import { ChipPick, GTags, PICK_FILTER_AFTER, PickFilter, formKeys, nextFrame } from './formBits'
import { setFaGeneralBack } from './generalState'
import { filterOptions, firmsOf, peopleOf, topTracks } from './investorsModel'
import { createStore, useStore } from './store'
import { useFocusSignal } from './useFocusSignal'
import { onFaReveal } from '../../search/reveal'

/** 开着的表单：新建公司、改公司、给某一家加一轮、改某一轮。 */
type FaEventForm = { kind: 'new' } | { kind: 'company'; id: string } | { kind: 'round'; company: string; round: string | null }
/** 开着的删除确认：删公司、删某一轮。 */
type FaEventDelete = { kind: 'company'; id: string } | { kind: 'round'; company: string; round: string }

interface FaEventState {
  q: string
  /** 展开着的公司。可以同时展开几家。 */
  open: string[]
  form: FaEventForm | null
  del: FaEventDelete | null
  /** 表单里填了一半的内容。切标签、搜索、点别的行都不丢。 */
  draft: FaCompanyDraft | FaRoundDraft | null
  /** 每开一次表单加一。表单看到它变了，就把焦点放回第一个输入框。 */
  focus: number
}

// 状态放在模块里：切到别的标签页这一页会卸载，回来时搜过的字、展开的行、填了一半的表单还在。
const evStore = createStore<FaEventState>({ q: '', open: [], form: null, del: null, draft: null, focus: 0 })

const companyKey = (id: string): string => `e:${id}`
const formCompany = (form: FaEventForm | null): string | null => (form?.kind === 'company' ? form.id : form?.kind === 'round' ? form.company : null)
const deleteCompany = (del: FaEventDelete | null): string | null => (del ? (del.kind === 'company' ? del.id : del.company) : null)

/** 一句话加“删除”“取消”。 */
function Confirm({ text, onCancel, onDelete, marks }: { text: ReactNode; onCancel: () => void; onDelete: () => void; marks: Record<string, string> }) {
  const { t } = useLocale()
  return (
    <span className="fa-cx-confirm-del" role="alert">
      {text}
      <FaLink {...marks} data-act="del-cancel" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaLink>
      <FaLink danger onClick={onDelete}>{t('faWorkbench:content.delete')}</FaLink>
    </span>
  )
}

interface CompanyFormProps {
  /** 改的那一家；新建是 null。 */
  existing: FaInvestmentEvent | null
  names: readonly FaInvestmentEvent[]
  primaries: readonly string[]
  tracks: FaLibraryRows['track_categories']
  onCancel: () => void
  onSaved: (row: FaInvestmentEvent) => void
}

function CompanyForm({ existing, names, primaries, tracks, onCancel, onSaved }: CompanyFormProps) {
  const { t } = useLocale()
  const store = useStore(evStore)
  const draft = store.draft as FaCompanyDraft
  const [bad, setBad] = useState(false)
  const write = useFaWrite()
  const [nameRef, focusName] = useFocusSignal<HTMLInputElement>()
  const patch = (next: Partial<FaCompanyDraft>): void => { evStore.set((current) => ({ draft: { ...current.draft, ...next } as FaCompanyDraft })) }
  // 打开表单，焦点落在第一个输入框。表单已经开着又点了一次打开它的按钮，焦点也回到这里
  useEffect(() => { nextFrame(() => { nameRef.current?.focus() }) }, [nameRef, store.focus])
  const save = async (): Promise<void> => {
    const same = sameShortName(names, draft.name, existing?.id ?? null)
    if (!draft.name.trim() || same) {
      if (!same) setBad(true)
      showToast({ variant: 'error', title: same ? t('faWorkbench:g.ev.dupName') : t('faWorkbench:g.ev.needName') })
      focusName()
      return
    }
    let saved: FaInvestmentEvent | null = null
    const ok = await write.run(async (data, { apply }) => {
      saved = existing
        ? await data.update('investment_events', existing.id, companyFields(draft))
        : await data.create('investment_events', companyFields(draft))
      apply('investment_events', saved)
    })
    if (ok && saved) onSaved(saved)
  }
  // 换了一级赛道，二级的选项跟着换，原来选的二级清掉
  const secondaries = subTracks(tracks, draft.t1)
  return (
    <div className="fa-cx-gform fa-g-ev-form" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      <div className="fa-cx-tf-grid">
        <FaField label={t('faWorkbench:g.ev.name')}>
          <FaInput
            ref={nameRef}
            name="short_name"
            className={bad ? 'fa-cx-is-bad' : undefined}
            value={draft.name}
            autoComplete="off"
            onChange={(event) => { patch({ name: event.currentTarget.value }); setBad(false) }}
          />
          {bad ? <span className="fa-g-inv-err">{t('faWorkbench:g.ev.needName')}</span> : null}
        </FaField>
        <FaField label={t('faWorkbench:g.ev.full')}>
          <FaInput name="company_full_name" value={draft.full} autoComplete="off" onChange={(event) => { patch({ full: event.currentTarget.value }) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.ev.t1')}>
          <FaSelect name="primary_track" value={draft.t1} onChange={(event) => { patch({ t1: event.currentTarget.value, t2: '' }) }}>
            <option value="">{t('faWorkbench:g.ev.t1Pick')}</option>
            {filterOptions(primaries, draft.t1, primaries).map((name) => <option key={name} value={name}>{name}</option>)}
          </FaSelect>
        </FaField>
        <FaField label={t('faWorkbench:g.ev.t2')}>
          <FaSelect name="secondary_track" value={draft.t2} disabled={!draft.t1} onChange={(event) => { patch({ t2: event.currentTarget.value }) }}>
            <option value="">{t(draft.t1 ? 'faWorkbench:g.ev.t2Pick' : 'faWorkbench:g.ev.t2First')}</option>
            {filterOptions(secondaries, draft.t2, secondaries).map((name) => <option key={name} value={name}>{name}</option>)}
          </FaSelect>
        </FaField>
      </div>
      <FaField label={t('faWorkbench:g.ev.desc')}>
        <FaTextarea name="description" rows={3} value={draft.desc} onChange={(event) => { patch({ desc: event.currentTarget.value }) }} />
      </FaField>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      <div className="fa-cx-acts">
        <FaButton variant="ghost" size="sm" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" size="sm" onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaButton>
      </div>
    </div>
  )
}

interface PickOption { id: string; name: string; note: string }

/** 库里的机构和投资人，点一下选中，再点一下取消。记录里有、库里没有的（手填的）只列出来，好取消。 */
function RefPick({ label, filterLabel, options, value, onToggle }: {
  label: ReactNode
  filterLabel: string
  options: readonly PickOption[]
  value: readonly FaInvestorRef[]
  onToggle: (next: FaInvestorRef[]) => void
}) {
  const [q, setQ] = useState('')
  const known = new Set(options.map((option) => option.id))
  const extra = value.filter((ref) => !ref.id || !known.has(ref.id))
  const picked = new Set(value.map((ref) => ref.id))
  // 筛选只管没选中的，选中的一直在
  const kw = q.trim().toLowerCase()
  const shown = kw ? options.filter((option) => picked.has(option.id) || `${option.name} ${option.note}`.toLowerCase().includes(kw)) : options
  return (
    <div className="fa-g-inv-pick">
      <span>{label}</span>
      <span className="fa-g-inv-chips">
        {options.length > PICK_FILTER_AFTER ? <PickFilter label={filterLabel} value={q} onChange={setQ} /> : null}
        {extra.map((ref) => (
          <FaPill key={`extra:${ref.name}`} on onClick={() => { onToggle(value.filter((one) => one !== ref)) }}>{ref.name}</FaPill>
        ))}
        {shown.map((option) => {
          const on = picked.has(option.id)
          return (
            <FaPill key={option.id} on={on} onClick={() => { onToggle(on ? value.filter((ref) => ref.id !== option.id) : [...value, { id: option.id, name: option.name }]) }}>
              {option.note ? `${option.name} · ${option.note}` : option.name}
            </FaPill>
          )
        })}
      </span>
    </div>
  )
}

interface RoundFormProps {
  company: FaCompanyView
  /** 改的那一轮；新加是 null。 */
  existing: FaInvestmentEventRound | null
  firms: readonly PickOption[]
  people: readonly PickOption[]
  faList: readonly string[]
  onCancel: () => void
  onSaved: (roundId: string) => void
}

function RoundForm({ company, existing, firms, people, faList, onCancel, onSaved }: RoundFormProps) {
  const { t } = useLocale()
  const store = useStore(evStore)
  const draft = store.draft as FaRoundDraft
  const write = useFaWrite()
  const [dateRef, focusDate] = useFocusSignal<HTMLInputElement>()
  const patch = (next: Partial<FaRoundDraft>): void => { evStore.set((current) => ({ draft: { ...current.draft, ...next } as FaRoundDraft })) }
  // 打开表单，焦点落在第一个输入框。表单已经开着又点了一次打开它的按钮，焦点也回到这里
  useEffect(() => { nextFrame(() => { dateRef.current?.focus() }) }, [dateRef, store.focus])
  const save = async (): Promise<void> => {
    if (draft.date.trim() && !isMonth(draft.date.trim())) {
      showToast({ variant: 'error', title: t('faWorkbench:g.ev.needDate') })
      focusDate()
      return
    }
    let savedId = ''
    const ok = await write.run(async (data, { apply }) => {
      const row = existing
        ? await data.update('investment_event_rounds', existing.id, roundFields(draft, company.row.id))
        : await data.create('investment_event_rounds', roundFields(draft, company.row.id))
      savedId = row.id
      apply('investment_event_rounds', row)
    })
    if (ok) onSaved(savedId)
  }
  // 点一下 FA：和原来比，多出来或少掉了哪一个
  const pickFa = (next: readonly string[]): void => {
    const changed = [...next.filter((item) => !draft.fa.includes(item)), ...draft.fa.filter((item) => !next.includes(item))][0]
    if (changed) patch({ fa: toggleFa(draft.fa, changed) })
  }
  return (
    <div className="fa-cx-gform fa-g-ev-form" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      <div className="fa-cx-tf-grid">
        <FaField label={t('faWorkbench:g.ev.date')}>
          <FaInput ref={dateRef} name="funding_date" type="month" value={draft.date} onChange={(event) => { patch({ date: event.currentTarget.value }) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.ev.round')}>
          <FaSelect name="funding_round" value={draft.round} onChange={(event) => { patch({ round: event.currentTarget.value }) }}>
            <option value="">{t('faWorkbench:g.ev.roundPick')}</option>
            {roundOptions(draft.round).map((name) => <option key={name} value={name}>{name}</option>)}
          </FaSelect>
        </FaField>
        <FaField label={t('faWorkbench:g.ev.amount')}>
          <FaInput name="funding_amount" value={draft.amount} autoComplete="off" onChange={(event) => { patch({ amount: event.currentTarget.value }) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.ev.valuation')}>
          <FaInput name="valuation" value={draft.value} autoComplete="off" onChange={(event) => { patch({ value: event.currentTarget.value }) }} />
        </FaField>
      </div>
      <RefPick label={t('faWorkbench:g.ev.firms')} filterLabel={t('faWorkbench:g.ev.filter')} options={firms} value={draft.firms} onToggle={(next) => { patch({ firms: next }) }} />
      <RefPick label={t('faWorkbench:g.ev.people')} filterLabel={t('faWorkbench:g.ev.filter')} options={people} value={draft.people} onToggle={(next) => { patch({ people: next }) }} />
      <ChipPick label={t('faWorkbench:g.ev.fa')} filterLabel={t('faWorkbench:g.ev.filter')} options={faList} value={draft.fa} onChange={pickFa} />
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      <div className="fa-cx-acts">
        <FaButton variant="ghost" size="sm" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" size="sm" onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaButton>
      </div>
    </div>
  )
}

/** 投资机构、投资人两行里的标签：库里有、并且连着机构页的能点，点了去那家机构的页面；其余的只是文字。 */
function WhoTags({ refs, roomOf, onOpen }: { refs: readonly FaInvestorRef[]; roomOf: (ref: FaInvestorRef) => string | null; onOpen: (roomId: string) => void }) {
  if (refs.length === 0) return <FaDash />
  return (
    <>
      {refs.map((ref, index) => {
        const roomId = roomOf(ref)
        return roomId
          ? <button key={`${ref.id ?? 'x'}-${String(index)}`} type="button" className="fa-g-tag fa-g-is-firm" onClick={() => { onOpen(roomId) }}>{ref.name}</button>
          : <span key={`${ref.id ?? 'x'}-${String(index)}`} className="fa-g-tag">{ref.name}</span>
      })}
    </>
  )
}

interface RoundActions {
  onEdit: () => void
  onAskDelete: () => void
  onCancelDelete: () => void
  onDelete: () => void
}

function RoundBlock({ company, round, index, confirming, rows, onOpenInstitution, actions }: {
  company: FaCompanyView
  round: FaInvestmentEventRound
  index: number
  confirming: boolean
  rows: FaLibraryRows
  onOpenInstitution: (roomId: string) => void
  actions: RoundActions
}) {
  const { t } = useLocale()
  const marks = { 'data-key': company.key, 'data-round': round.id }
  const num = (name: string, value: ReactNode) => (
    <span className="fa-g-ev-num"><span className="fa-g-ev-k">{name}</span><span className="fa-g-ev-v">{value}</span></span>
  )
  return (
    <div className="fa-g-ev-round" data-ev-round={index}>
      <div className="fa-g-ev-round-head">
        <span className="fa-g-ev-time">{round.funding_date || '—'}</span>
        {round.funding_round ? <span className="fa-g-tag fa-g-ev-round-tag">{round.funding_round}</span> : null}
        <span className="fa-g-ev-acts">
          {confirming
            ? <Confirm text={t('faWorkbench:g.ev.deleteConfirm')} marks={marks} onCancel={actions.onCancelDelete} onDelete={actions.onDelete} />
            : (
              <>
                <FaLink {...marks} data-act="round-edit" onClick={actions.onEdit}>{t('faWorkbench:g.common.edit')}</FaLink>
                <FaLink danger {...marks} data-act="round-del" onClick={actions.onAskDelete}>{t('faWorkbench:content.delete')}</FaLink>
              </>
            )}
        </span>
      </div>
      <div className="fa-g-ev-row"><span className="fa-g-ev-k">{t('faWorkbench:g.ev.firms')}</span><span className="fa-g-ev-v fa-g-ev-tags"><WhoTags refs={round.investor_firms} roomOf={(ref) => firmRoomOf(rows, ref)} onOpen={onOpenInstitution} /></span></div>
      <div className="fa-g-ev-row"><span className="fa-g-ev-k">{t('faWorkbench:g.ev.people')}</span><span className="fa-g-ev-v fa-g-ev-tags"><WhoTags refs={round.investor_contacts} roomOf={(ref) => personRoomOf(rows, ref)} onOpen={onOpenInstitution} /></span></div>
      <div className="fa-g-ev-nums">
        {num(t('faWorkbench:g.ev.amountShort'), round.funding_amount || <FaDash />)}
        {num(t('faWorkbench:g.ev.valuation'), round.valuation || <FaDash />)}
        {num(t('faWorkbench:g.ev.fa'), round.fa_info.length ? <span className="fa-g-ev-tags"><GTags values={round.fa_info} line /></span> : <FaDash />)}
      </div>
    </div>
  )
}

function EventsList({ rows, onOpenInstitution }: { rows: FaLibraryRows; onOpenInstitution: (roomId: string) => void }) {
  const { t } = useLocale()
  const state = useStore(evStore)
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const toolRef = useRef<HTMLDivElement>(null)
  // 会滚动的那一层是工具行的上一层，放焦点、回到顶上都用它
  const bodyOf = (): HTMLElement | null => toolRef.current?.parentElement ?? null

  const companies = useMemo(() => companiesOf(rows.investment_events, rows.investment_event_rounds), [rows])
  const shown = useMemo(() => searchCompanies(companies, state.q), [companies, state.q])
  const primaries = useMemo(() => topTracks(rows), [rows])
  const firms = useMemo(() => firmsOf(rows), [rows])
  const people = useMemo(() => peopleOf(rows, firms), [rows, firms])
  const faList = useMemo(() => faOptions(optionsOf(rows)), [rows])
  // 两位投资人重名时，标签后面带上所属机构
  const firmOptions = useMemo<PickOption[]>(() => firms.map((firm) => ({ id: firm.row.id, name: firm.name, note: '' })), [firms])
  const peopleOptions = useMemo<PickOption[]>(() => {
    const counts = new Map<string, number>()
    for (const person of people) counts.set(person.name, (counts.get(person.name) ?? 0) + 1)
    return people.map((person) => ({ id: person.row.id, name: person.name, note: (counts.get(person.name) ?? 0) > 1 ? (person.firm?.name ?? '') : '' }))
  }, [people])

  /** 重画以后把焦点放回某个按钮，并把它滚到看得见的地方。 */
  const focusLater = (selector: string): void => {
    nextFrame(() => {
      const node = bodyOf()?.querySelector<HTMLElement>(selector)
      node?.scrollIntoView?.({ block: 'nearest' })
      node?.focus({ preventScroll: true })
    })
  }
  const isOpen = (key: string): boolean => state.open.includes(key)
  const toggleRow = (key: string): void => {
    if (!isOpen(key)) {
      evStore.set((current) => ({ open: [...current.open, key] }))
      return
    }
    // 收起时这一行里的表单和删除确认一起收掉
    evStore.set((current) => ({
      open: current.open.filter((one) => one !== key),
      ...(formCompany(current.form) === key ? { form: null, draft: null } : {}),
      ...(deleteCompany(current.del) === key ? { del: null } : {}),
    }))
  }
  /** 开一张表单。同一张已经开着（又点了一次“新增”）：不重开，填了一半的字留着。 */
  const openForm = (form: FaEventForm, draft: () => FaCompanyDraft | FaRoundDraft): void => {
    const current = state.form
    const same = current !== null && current.kind === form.kind && formCompany(current) === formCompany(form)
      && (form.kind !== 'round' || (current.kind === 'round' && current.round === form.round))
    evStore.set({ form: same ? state.form : form, draft: same ? state.draft : draft(), del: null, focus: state.focus + 1 })
  }
  const closeForm = (backTo: string): void => {
    evStore.set({ form: null, draft: null })
    focusLater(backTo)
  }
  const openInstitution = (roomId: string): void => {
    setFaGeneralBack(roomId, 'events')
    onOpenInstitution(roomId)
  }

  const companyOf = (id: string): FaCompanyView | null => companies.find((one) => one.rows.some((row) => row.id === id)) ?? null
  const editButton = (company: FaCompanyView): string => `[data-act="company-edit"][data-key="${company.key}"]`
  const roundButton = (company: FaCompanyView, roundId: string): string => `[data-act="round-edit"][data-key="${company.key}"][data-round="${roundId}"]`

  const savedCompany = (row: FaInvestmentEvent): void => {
    const key = companyKey(row.id)
    const editing = state.form?.kind === 'company'
    const company = companyOf(row.id)
    evStore.set((current) => ({
      form: null,
      draft: null,
      q: '',
      open: current.open.includes(key) ? current.open : [...current.open, key],
    }))
    showToast({ title: t(editing ? 'faWorkbench:common.saved' : 'faWorkbench:g.ev.created') })
    if (editing && company) {
      // 改完以后这一行可能不再匹配搜索词，从清单里消失：焦点放回搜索框
      focusLater(companyHit(row, state.q) ? editButton(company) : '.fa-g-search')
      return
    }
    // 新建的排在最前面：回到清单顶上，让人看见它
    const body = bodyOf()
    if (body) body.scrollTop = 0
    focusLater(`[data-key="${key}"]`)
  }
  const removeCompany = async (company: FaCompanyView): Promise<void> => {
    // 这家公司在事件库里有几条记录就删几条，融资记录由网关连带删
    const ok = await write.run(async (data, { drop }) => {
      await Promise.all(company.rows.map(async (row) => {
        await data.remove('investment_events', row.id)
        drop('investment_events', row.id)
      }))
    })
    if (!ok) return
    evStore.set((current) => ({ del: null, form: null, draft: null, open: current.open.filter((one) => one !== company.key) }))
    // 融资记录是网关连带删的：整份重取一次
    reload()
    showToast({ title: t('faWorkbench:g.ev.deleted') })
    focusLater('[data-ev-add]')
  }
  const savedRound = (company: FaCompanyView, roundId: string): void => {
    evStore.set({ form: null, draft: null })
    showToast({ title: t(state.form?.kind === 'round' && state.form.round ? 'faWorkbench:common.saved' : 'faWorkbench:g.ev.roundAdded') })
    focusLater(roundButton(company, roundId))
  }
  const removeRound = async (company: FaCompanyView, roundId: string): Promise<void> => {
    const ok = await write.run(async (data, { drop }) => {
      await data.remove('investment_event_rounds', roundId)
      drop('investment_event_rounds', roundId)
    })
    if (!ok) return
    evStore.set({ del: null })
    showToast({ title: t('faWorkbench:g.ev.deleted') })
    // 焦点落到原来位置的那一轮；删的是最后一轮时落到“加融资记录”
    const at = company.rounds.findIndex((round) => round.id === roundId)
    const next = company.rounds[at + 1]
    focusLater(next ? roundButton(company, next.id) : `[data-act="round-add"][data-key="${company.key}"]`)
  }

  const none = state.q.trim() ? t('faWorkbench:g.ev.emptyFiltered') : t('faWorkbench:g.ev.empty')
  return (
    <>
      <div ref={toolRef} className="fa-g-tool fa-g-ev-tool">
        <FaInput
          className="fa-g-search"
          type="search"
          placeholder={t('faWorkbench:g.common.search')}
          aria-label={t('faWorkbench:g.ev.searchLabel')}
          autoComplete="off"
          value={state.q}
          onChange={(event) => { evStore.set({ q: event.currentTarget.value }) }}
        />
        <span className="fa-g-spacer" />
        <FaButton
          variant="primary"
          size="sm"
          icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />}
          data-ev-add
          onClick={() => { openForm({ kind: 'new' }, emptyCompanyDraft) }}
        >
          {t('faWorkbench:g.common.add')}
        </FaButton>
      </div>
      <div className="fa-g-ev-list">
        <div className="fa-sheet fa-g-list">
          {state.form?.kind === 'new'
            ? (
              <div className="fa-g-ev-newform">
                <CompanyForm
                  existing={null}
                  names={rows.investment_events}
                  primaries={primaries}
                  tracks={rows.track_categories}
                  onCancel={() => { closeForm('[data-ev-add]') }}
                  onSaved={savedCompany}
                />
              </div>
            )
            : null}
          {shown.length === 0 ? <p className="fa-empty">{none}</p> : null}
          {shown.map((company) => {
            const open = isOpen(company.key)
            const formHere = formCompany(state.form) === company.row.id
            const deleteHere = deleteCompany(state.del) === company.row.id
            return (
              <Fragment key={company.key}>
                <button
                  type="button"
                  className={`fa-g-row${open ? ' fa-g-is-open' : ''}`}
                  aria-expanded={open}
                  data-key={company.key}
                  onClick={() => { toggleRow(company.key) }}
                >
                  <span className="fa-g-row-main">
                    <span className="fa-g-row-title">
                      {company.row.short_name}
                      {company.rows.length > 1 ? <span className="fa-g-ev-merged">{t('faWorkbench:g.ev.merged', { n: company.rows.length })}</span> : null}
                    </span>
                    {company.row.company_full_name ? <span className="fa-g-row-sub">{company.row.company_full_name}</span> : null}
                    {company.row.primary_track || company.row.secondary_track
                      ? (
                        <span className="fa-g-row-tags">
                          {company.row.primary_track ? <GTags values={[company.row.primary_track]} /> : null}
                          {company.row.secondary_track ? <GTags values={[company.row.secondary_track]} line /> : null}
                        </span>
                      )
                      : null}
                  </span>
                  <span className="fa-g-row-side">{t('faWorkbench:g.ev.count', { n: company.rounds.length })}</span>
                </button>
                {open && formHere && state.form?.kind === 'company'
                  ? (
                    <div className="fa-g-detail">
                      <CompanyForm
                        key={company.key}
                        existing={company.row}
                        names={rows.investment_events}
                        primaries={primaries}
                        tracks={rows.track_categories}
                        onCancel={() => { closeForm(editButton(company)) }}
                        onSaved={savedCompany}
                      />
                    </div>
                  )
                  : null}
                {open && !(formHere && state.form?.kind === 'company')
                  ? (
                    <div className="fa-g-detail fa-g-ev-detail">
                      <div className="fa-g-ev-top">
                        {company.row.description ? <span className="fa-g-ev-desc">{company.row.description}</span> : null}
                        <span className="fa-g-ev-acts">
                          {deleteHere && state.del?.kind === 'company'
                            ? (
                              <Confirm
                                text={t(company.rounds.length ? 'faWorkbench:g.ev.delCompanyRounds' : 'faWorkbench:g.ev.deleteConfirm', { n: company.rounds.length })}
                                marks={{ 'data-key': company.key }}
                                onCancel={() => { evStore.set({ del: null }); focusLater(`[data-act="company-del"][data-key="${company.key}"]`) }}
                                onDelete={() => { void removeCompany(company) }}
                              />
                            )
                            : (
                              <>
                                <FaButton size="sm" data-key={company.key} data-act="company-edit" onClick={() => { openForm({ kind: 'company', id: company.row.id }, () => companyDraftOf(company.row)) }}>
                                  {t('faWorkbench:g.common.edit')}
                                </FaButton>
                                <FaButton size="sm" icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />} data-key={company.key} data-act="round-add" onClick={() => { openForm({ kind: 'round', company: company.row.id, round: null }, emptyRoundDraft) }}>
                                  {t('faWorkbench:g.ev.addRound')}
                                </FaButton>
                                <FaLink danger data-key={company.key} data-act="company-del" onClick={() => { evStore.set({ del: { kind: 'company', id: company.row.id } }); focusLater(`[data-act="del-cancel"][data-key="${company.key}"]`) }}>
                                  {t('faWorkbench:content.delete')}
                                </FaLink>
                              </>
                            )}
                        </span>
                      </div>
                      <div className="fa-g-ev-rounds">
                        {state.form?.kind === 'round' && state.form.company === company.row.id && state.form.round === null
                          ? <RoundForm key={`${company.key}:new`} company={company} existing={null} firms={firmOptions} people={peopleOptions} faList={faList} onCancel={() => { closeForm(`[data-act="round-add"][data-key="${company.key}"]`) }} onSaved={(roundId) => { savedRound(company, roundId) }} />
                          : null}
                        {company.rounds.length === 0 && !(state.form?.kind === 'round' && state.form.company === company.row.id)
                          ? <span className="fa-cx-dash">{t('faWorkbench:g.ev.noRounds')}</span>
                          : null}
                        {company.rounds.map((round, index) => {
                          const editing = state.form?.kind === 'round' && state.form.company === company.row.id && state.form.round === round.id
                          if (editing) {
                            return (
                              <RoundForm
                                key={`${company.key}:${round.id}`}
                                company={company}
                                existing={round}
                                firms={firmOptions}
                                people={peopleOptions}
                                faList={faList}
                                onCancel={() => { closeForm(roundButton(company, round.id)) }}
                                onSaved={(roundId) => { savedRound(company, roundId) }}
                              />
                            )
                          }
                          const confirming = state.del?.kind === 'round' && state.del.company === company.row.id && state.del.round === round.id
                          return (
                            <RoundBlock
                              key={round.id}
                              company={company}
                              round={round}
                              index={index}
                              confirming={confirming}
                              rows={rows}
                              onOpenInstitution={openInstitution}
                              actions={{
                                onEdit: () => { openForm({ kind: 'round', company: company.row.id, round: round.id }, () => roundDraftOf(round)) },
                                onAskDelete: () => {
                                  evStore.set({ del: { kind: 'round', company: company.row.id, round: round.id } })
                                  focusLater(`[data-act="del-cancel"][data-key="${company.key}"][data-round="${round.id}"]`)
                                },
                                onCancelDelete: () => { evStore.set({ del: null }); focusLater(`[data-act="round-del"][data-key="${company.key}"][data-round="${round.id}"]`) },
                                onDelete: () => { void removeRound(company, round.id) },
                              }}
                            />
                          )
                        })}
                      </div>
                    </div>
                  )
                  : null}
              </Fragment>
            )
          })}
        </div>
      </div>
    </>
  )
}

export function EventsPage({ onOpenInstitution }: { onOpenInstitution: (roomId: string) => void }) {
  return <FaGeneralBody>{(rows) => <EventsList rows={rows} onOpenInstitution={onOpenInstitution} />}</FaGeneralBody>
}

// 搜索结果点了某一家公司：清掉这一页的搜索词，把那一行展开。
onFaReveal('event', (request) => {
  evStore.set((current) => ({ q: '', open: current.open.includes(request.id) ? current.open : [...current.open, request.id] }))
})
