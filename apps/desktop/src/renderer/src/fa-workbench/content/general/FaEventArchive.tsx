/**
 * 事件档案页：一家公司的投资事件（简介、各轮融资）。首页「事件」页点一行进这里，返回回到清单。
 * 对象头写「事件档案」；左侧栏跟「事件」那一页。
 * 编辑公司、加一轮、改一轮、删除都走右侧抽屉，和机构档案、投资人档案一个做法。
 */
import { useState, type RefObject } from 'react'
import { Plus } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInvestmentEvent, FaInvestmentEventRound, FaInvestorRef } from '../../../../../shared/fa-data'
import { optionsOf, useFaLibrary, useFaWrite, type FaLibraryRows } from '../FaLibrary'
import { FaDash } from '../../primitives'
import { FaButton, FaCxError, FaKv, FaLink } from '../atoms'
import { FaGram } from '../../avatar'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { FaDrawer, FaObjectHeader } from '../control/overlay'
import { FirmForm, PersonForm } from './investorForms'
import {
  FA_PERSON_TITLES,
  emptyPersonDraft,
  firmsOf,
  peopleOf,
  topTracks,
} from './investorsModel'
import {
  companiesOf,
  companyDraftOf,
  companyFields,
  emptyRoundDraft,
  faOptions,
  isMonth,
  roundDraftOf,
  roundFields,
  roundOptions,
  sameShortName,
  subTracks,
  toggleFa,
  type FaCompanyDraft,
  type FaCompanyView,
  type FaRoundDraft,
} from './eventsModel'
import { ChipPick, GTags, PICK_FILTER_AFTER, PickFilter, formKeys } from './formBits'
import { DrawerFormFooter } from './investorForms'
import { useFocusSignal } from './useFocusSignal'

interface PickOption { id: string; name: string; note: string }

/** 库里的机构和投资人，点一下选中，再点一下取消。记录里有、库里没有的（手填的）只列出来，好取消。 */
function RefPick({ label, filterLabel, options, value, onToggle }: {
  label: string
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
          <button key={`extra:${ref.name}`} type="button" className="fa-cx-pill" aria-pressed onClick={() => { onToggle(value.filter((one) => one !== ref)) }}>{ref.name}</button>
        ))}
        {shown.map((option) => {
          const on = picked.has(option.id)
          return (
            <button
              key={option.id}
              type="button"
              className="fa-cx-pill"
              aria-pressed={on}
              onClick={() => { onToggle(on ? value.filter((ref) => ref.id !== option.id) : [...value, { id: option.id, name: option.name }]) }}
            >
              {option.note ? `${option.name} · ${option.note}` : option.name}
            </button>
          )
        })}
      </span>
    </div>
  )
}

/** 公司表单（新建、修改）：简称、全称、一级和二级赛道、简介。 */
function CompanyDrawerForm({ existing, names, primaries, tracks, onCancel, onSaved }: {
  existing: FaInvestmentEvent | null
  names: readonly FaInvestmentEvent[]
  primaries: readonly string[]
  tracks: FaLibraryRows['track_categories']
  onCancel: () => void
  onSaved: (row: FaInvestmentEvent) => void
}) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaCompanyDraft>(() => (existing ? companyDraftOf(existing) : { name: '', full: '', t1: '', t2: '', desc: '' }))
  const [bad, setBad] = useState(false)
  const write = useFaWrite()
  const [nameRef, focusName] = useFocusSignal<HTMLInputElement>()
  const patch = (next: Partial<FaCompanyDraft>): void => { setDraft((current) => ({ ...current, ...next })) }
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
      if (saved) apply('investment_events', saved)
    })
    if (ok && saved) onSaved(saved)
  }
  // 换了一级赛道，二级的选项跟着换，原来选的二级清掉
  const secondaries = subTracks(tracks, draft.t1)
  return (
    <div className="fa-cx-gform fa-g-ev-form" data-form="company" onKeyDown={formKeys(() => { void save() }, () => { /* 取消由抽屉处理 */ })}>
      <div className="fa-drawer-fields">
        <div className="fa-cx-tf-grid">
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.name')}</span>
            <input
              ref={nameRef}
              className={bad ? 'fa-cx-inp fa-cx-is-bad' : 'fa-cx-inp'}
              name="short_name"
              value={draft.name}
              autoComplete="off"
              onChange={(event) => { patch({ name: event.currentTarget.value }); setBad(false) }}
            />
            {bad ? <span className="fa-g-inv-err">{t('faWorkbench:g.ev.needName')}</span> : null}
          </label>
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.full')}</span>
            <input className="fa-cx-inp" name="company_full_name" value={draft.full} autoComplete="off" onChange={(event) => { patch({ full: event.currentTarget.value }) }} />
          </label>
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.t1')}</span>
            <select className="fa-cx-inp" name="primary_track" value={draft.t1} onChange={(event) => { patch({ t1: event.currentTarget.value, t2: '' }) }}>
              <option value="">{t('faWorkbench:g.ev.t1Pick')}</option>
              {primaries.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.t2')}</span>
            <select className="fa-cx-inp" name="secondary_track" value={draft.t2} disabled={!draft.t1} onChange={(event) => { patch({ t2: event.currentTarget.value }) }}>
              <option value="">{t(draft.t1 ? 'faWorkbench:g.ev.t2Pick' : 'faWorkbench:g.ev.t2First')}</option>
              {secondaries.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        </div>
        <label className="fa-g-ev-field">
          <span>{t('faWorkbench:g.ev.desc')}</span>
          <textarea className="fa-cx-inp" name="description" rows={3} value={draft.desc} onChange={(event) => { patch({ desc: event.currentTarget.value }) }} />
        </label>
      </div>
        <DrawerFormFooter
          existing={existing !== null}
          error={write.error?.message ?? null}
          busy={write.busy}
          onCancel={onCancel}
          onSave={() => { void save() }}
          canDelete={null}
        />
    </div>
  )
}

/** 一轮融资的表单（新加、修改）：时间、轮次、金额、估值、投资机构、投资人、FA。 */
function RoundDrawerForm({ company, existing, firms, people, faList, onCancel, onSaved }: {
  company: FaCompanyView
  existing: FaInvestmentEventRound | null
  firms: readonly PickOption[]
  people: readonly PickOption[]
  faList: readonly string[]
  onCancel: () => void
  onSaved: (roundId: string) => void
}) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaRoundDraft>(() => (existing ? roundDraftOf(existing) : emptyRoundDraft()))
  const write = useFaWrite()
  const [dateRef, focusDate] = useFocusSignal<HTMLInputElement>()
  const patch = (next: Partial<FaRoundDraft>): void => { setDraft((current) => ({ ...current, ...next })) }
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
    <div className="fa-cx-gform fa-g-ev-form" data-form="round" onKeyDown={formKeys(() => { void save() }, () => { /* 取消由抽屉处理 */ })}>
      <div className="fa-drawer-fields">
        <div className="fa-cx-tf-grid">
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.date')}</span>
            <input ref={dateRef} className="fa-cx-inp" name="funding_date" type="month" value={draft.date} onChange={(event) => { patch({ date: event.currentTarget.value }) }} />
          </label>
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.round')}</span>
            <select className="fa-cx-inp" name="funding_round" value={draft.round} onChange={(event) => { patch({ round: event.currentTarget.value }) }}>
              <option value="">{t('faWorkbench:g.ev.roundPick')}</option>
              {roundOptions(draft.round).map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.amount')}</span>
            <input className="fa-cx-inp" name="funding_amount" value={draft.amount} autoComplete="off" onChange={(event) => { patch({ amount: event.currentTarget.value }) }} />
          </label>
          <label className="fa-g-ev-field">
            <span>{t('faWorkbench:g.ev.valuation')}</span>
            <input className="fa-cx-inp" name="valuation" value={draft.value} autoComplete="off" onChange={(event) => { patch({ value: event.currentTarget.value }) }} />
          </label>
        </div>
        <RefPick label={t('faWorkbench:g.ev.firms')} filterLabel={t('faWorkbench:g.ev.filter')} options={firms} value={draft.firms} onToggle={(next) => { patch({ firms: next }) }} />
        <RefPick label={t('faWorkbench:g.ev.people')} filterLabel={t('faWorkbench:g.ev.filter')} options={people} value={draft.people} onToggle={(next) => { patch({ people: next }) }} />
        <ChipPick label={t('faWorkbench:g.ev.fa')} filterLabel={t('faWorkbench:g.ev.filter')} options={faList} value={draft.fa} onChange={(next) => { pickFa(next) }} />
      </div>
        <DrawerFormFooter
          existing={existing !== null}
          error={write.error?.message ?? null}
          busy={write.busy}
          onCancel={onCancel}
          onSave={() => { void save() }}
          canDelete={null}
        />
    </div>
  )
}

/** 一轮融资的展示：时间、轮次、投资机构、投资人、金额、估值、FA，右上编辑和删除。 */
function RoundCard({ round, onEdit }: { round: FaInvestmentEventRound; onEdit: () => void }) {
  const { t } = useLocale()
  return (
    <div className="fa-g-ev-round">
      <div className="fa-g-ev-round-head">
        <span className="fa-g-ev-time">{round.funding_date || '—'}</span>
        {round.funding_round ? <span className="fa-g-tag fa-g-ev-round-tag">{round.funding_round}</span> : null}
        <span className="fa-g-ev-acts">
          <FaLink onClick={onEdit}>{t('faWorkbench:g.common.edit')}</FaLink>
        </span>
      </div>
      <div className="fa-g-ev-row">
        <span className="fa-g-ev-k">{t('faWorkbench:g.ev.firms')}</span>
        <span className="fa-g-ev-v fa-g-ev-tags">
          {round.investor_firms.length ? round.investor_firms.map((ref) => <span key={ref.id ?? ref.name} className="fa-g-tag">{ref.name}</span>) : <FaDash />}
        </span>
      </div>
      <div className="fa-g-ev-row">
        <span className="fa-g-ev-k">{t('faWorkbench:g.ev.people')}</span>
        <span className="fa-g-ev-v fa-g-ev-tags">
          {round.investor_contacts.length ? round.investor_contacts.map((ref) => <span key={ref.id ?? ref.name} className="fa-g-tag">{ref.name}</span>) : <FaDash />}
        </span>
      </div>
      <div className="fa-g-ev-nums">
        <span className="fa-g-ev-num"><span className="fa-g-ev-k">{t('faWorkbench:g.ev.amountShort')}</span><span className="fa-g-ev-v">{round.funding_amount || <FaDash />}</span></span>
        <span className="fa-g-ev-num"><span className="fa-g-ev-k">{t('faWorkbench:g.ev.valuation')}</span><span className="fa-g-ev-v">{round.valuation || <FaDash />}</span></span>
        <span className="fa-g-ev-num"><span className="fa-g-ev-k">{t('faWorkbench:g.ev.fa')}</span><span className="fa-g-ev-v">{round.fa_info.length ? <span className="fa-g-ev-tags"><GTags values={round.fa_info} line /></span> : <FaDash />}</span></span>
      </div>
    </div>
  )
}

type DrawerKind = { kind: 'company' } | { kind: 'round'; round: FaInvestmentEventRound | null }

/** 事件档案：简介、各轮融资；编辑公司、加一轮、改一轮、删除都在抽屉里。 */
export function EventArchivePage({ eventId, scrollRef }: { eventId: string; scrollRef?: RefObject<HTMLDivElement> }) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const { goBack, openInstitution } = useFaWorkbench()
  const write = useFaWrite()
  const [drawer, setDrawer] = useState<DrawerKind | null>(null)
  const companies = rows ? companiesOf(rows.investment_events, rows.investment_event_rounds) : []
  const id = eventId.startsWith('e:') ? eventId.slice(2) : eventId
  const company = companies.find((entry) => entry.rows.some((row) => row.id === id)) ?? null

  const firms = rows ? firmsOf(rows) : []
  const people = rows ? peopleOf(rows, firms) : []
  const trackOptions = rows ? topTracks(rows) : []
  const companyNames = rows?.investment_events ?? []
  const faList = faOptions(optionsOf(rows))
  const primaries = trackOptions
  const tracks = rows?.track_categories ?? []

  const firmOptions = firms.map((firm) => ({ id: firm.row.id, name: firm.name, note: '' }))
  const peopleOptions = people.map((person) => ({ id: person.row.id, name: person.name, note: '' }))

  if (!rows) return <div className="fa-fu-body"><p className="fa-empty">{t('faWorkbench:content.loading')}</p></div>
  if (!company) return <div className="fa-fu-body"><p className="fa-empty">{t('faWorkbench:archive.missing')}</p></div>

  return (
    <div className="fa-fu-shell">
      <FaObjectHeader
        onBack={goBack}
        face={<FaGram name={company.row.short_name} />}
        name={company.row.short_name}
        meta={(
          <>
            <span className="fa-fu-pill">{t('faWorkbench:archive.eventTag')}</span>
            {company.row.company_full_name ? <span className="fa-fu-muted">{company.row.company_full_name}</span> : null}
            {company.row.primary_track ? <span className="fa-fu-pill fa-fu-pill-line">{company.row.primary_track}</span> : null}
            {company.row.secondary_track ? <span className="fa-fu-pill fa-fu-pill-line">{company.row.secondary_track}</span> : null}
          </>
        )}
        actions={(
          <>
            <FaButton size="sm" onClick={() => { setDrawer({ kind: 'company' }) }}>{t('faWorkbench:obj.edit')}</FaButton>
          </>
        )}
      />

      <div ref={scrollRef} className="fa-fu-body" data-stage-scroll>
        <section className="fa-fu-sec">
          <div className="fa-fu-head"><h3>{t('faWorkbench:archive.info')}</h3></div>
          <div className="fa-fu-sheet">
            <FaKv rows={[
              [t('faWorkbench:g.ev.desc'), company.row.description],
              [t('faWorkbench:g.ev.t1'), company.row.primary_track],
              [t('faWorkbench:g.ev.t2'), company.row.secondary_track],
            ]} />
          </div>
        </section>

        <section className="fa-fu-sec">
          <div className="fa-fu-head">
            <h3>{t('faWorkbench:g.ev.roundsTitle')}</h3>
            <span className="fa-fu-n">{company.rounds.length}</span>
            <span className="fa-cx-spacer" />
            <FaButton size="sm" icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />} data-act="round-add" onClick={() => { setDrawer({ kind: 'round', round: null }) }}>
              {t('faWorkbench:g.ev.addRound')}
            </FaButton>
          </div>
          <div className="fa-fu-sheet fa-g-ev-rounds">
            {company.rounds.length === 0 ? <p className="fa-empty">{t('faWorkbench:g.ev.noRounds')}</p> : null}
            {company.rounds.map((round) => (
              <RoundCard
                key={round.id}
                round={round}
                onEdit={() => { setDrawer({ kind: 'round', round }) }}
              />
            ))}
          </div>
        </section>
      </div>

      <FaDrawer
        open={drawer?.kind === 'company'}
        title={t('faWorkbench:g.common.edit')}
        subtitle={company.row.short_name}
        onClose={() => { setDrawer(null) }}
      >
        <CompanyDrawerForm
          existing={company.row}
          names={companyNames}
          primaries={primaries}
          tracks={tracks}
          onCancel={() => { setDrawer(null) }}
          onSaved={() => { setDrawer(null); reload(); showToast({ title: t('faWorkbench:common.saved') }) }}
        />
      </FaDrawer>

      <FaDrawer
        open={drawer?.kind === 'round'}
        title={drawer?.kind === 'round' && drawer.round ? t('faWorkbench:g.common.edit') : t('faWorkbench:g.ev.addRound')}
        subtitle={company.row.short_name}
        onClose={() => { setDrawer(null) }}
      >
        {drawer?.kind === 'round' ? (
          <RoundDrawerForm
            company={company}
            existing={drawer.round}
            firms={firmOptions}
            people={peopleOptions}
            faList={faList}
            onCancel={() => { setDrawer(null) }}
            onSaved={() => {
              const adding = drawer.round === null
              setDrawer(null)
              reload()
              showToast({ title: t(adding ? 'faWorkbench:g.ev.roundAdded' : 'faWorkbench:common.saved') })
            }}
          />
        ) : null}
      </FaDrawer>

    </div>
  )
}