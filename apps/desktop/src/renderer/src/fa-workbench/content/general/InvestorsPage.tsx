/**
 * 首页「投资人」页：投资机构、投资人两个页内清单，能搜能筛。
 * 点一家机构进机构档案，点一位投资人进投资人档案（联系方式默认打码，点「显示」才展开）。
 * 新增、修改、删除都在档案页的抽屉里；这里只做列表和筛选。
 * 数据是数据底座里的 investment_firms、investor_contacts；写入走同一份底座，别处立刻跟着变。
 */
import { useMemo, useState } from 'react'
import { faInitials } from '../../roster'
import { Plus } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import { optionsOf, useFaLibrary, type FaLibraryRows } from '../FaLibrary'
import { onFaReveal } from '../../search/reveal'
import { FaButton, FaInput, FaLink, FaPill, FaSelect } from '../atoms'
import { FaGeneralBody } from './FaGeneralBody'
import {
  EMPTY_INV_FILTER,
  emptyFirmDraft,
  emptyPersonDraft,
  FA_PERSON_TITLES,
  filterFirms,
  filterOptions,
  filterPeople,
  firmsOf,
  firmOptionLists,
  peopleOf,
  topTracks,
  type FaFirmView,
  type FaInvFilter,
  type FaInvList,
} from './investorsModel'
import { createStore, useStore } from './store'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { FaDrawer } from '../control/overlay'
import { FirmForm, PersonForm } from './investorForms'

interface FaInvState {
  list: FaInvList
  q: Record<FaInvList, string>
  flt: Record<FaInvList, FaInvFilter>
  /** 这一页里点过「显示联系方式」的人。 */
  shown: string[]
}

// 状态放在模块里：切到别的标签页这一页会卸载，回来时搜过的字、筛选还在。
const invStore = createStore<FaInvState>({
  list: 'firms',
  q: { firms: '', people: '' },
  flt: { firms: EMPTY_INV_FILTER, people: EMPTY_INV_FILTER },
  shown: [],
})

const hasFilter = (filter: FaInvFilter): boolean => Boolean(filter.kind || filter.stage || filter.track)

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: readonly string[]; onChange: (next: string) => void }) {
  return (
    <FaSelect
      className={`fa-g-sel fa-g-inv-sel${value ? ' fa-g-is-on' : ''}`}
      value={value}
      aria-label={value ? `${label}：${value}` : label}
      onChange={(event) => { onChange(event.currentTarget.value) }}
    >
      <option value="">{label}</option>
      {options.map((option) => <option key={option} value={option}>{option}</option>)}
    </FaSelect>
  )
}

function GTags({ values, line = false, kind = false }: { values: readonly string[]; line?: boolean; kind?: boolean }) {
  return <>{values.map((value) => <span key={value} className={kind ? 'fa-g-tag fa-g-inv-kind' : line ? 'fa-g-tag fa-g-is-line' : 'fa-g-tag'}>{value}</span>)}</>
}

function InvestorsList({ rows }: { rows: FaLibraryRows }) {
  const { t } = useLocale()
  const state = useStore(invStore)
  const { openInstitution, openPerson } = useFaWorkbench()
  const { reload } = useFaLibrary()
  const [adding, setAdding] = useState<FaInvList | null>(null)
  const firms = useMemo(() => firmsOf(rows), [rows])
  const people = useMemo(() => peopleOf(rows, firms), [rows, firms])
  const trackOptions = useMemo(() => topTracks(rows), [rows])
  const { kinds: kindOptions, stages: stageOptions } = firmOptionLists(optionsOf(rows))
  const list = state.list
  const q = state.q[list]
  const filter = state.flt[list]
  const firmRows = useMemo(() => filterFirms(firms, state.q.firms, state.flt.firms), [firms, state.q.firms, state.flt.firms])
  const personRows = useMemo(() => filterPeople(people, state.q.people, state.flt.people), [people, state.q.people, state.flt.people])
  const shownRows = list === 'firms' ? firmRows : personRows
  const filtered = hasFilter(filter)
  const present = list === 'firms'
    ? { kind: firms.flatMap((firm) => firm.kinds), stage: firms.flatMap((firm) => firm.stages), track: firms.flatMap((firm) => firm.tracks) }
    : { kind: people.flatMap((person) => person.firm?.kinds ?? []), stage: people.flatMap((person) => person.stages), track: people.flatMap((person) => person.tracks) }
  const pick = (next: Partial<FaInvFilter>): void => { invStore.set((current) => ({ flt: { ...current.flt, [list]: { ...current.flt[list], ...next } } })) }
  const switchList = (to: FaInvList): void => { invStore.set({ list: to }) }
  const none = q.trim() || filtered
    ? t(list === 'firms' ? 'faWorkbench:g.inv.emptyFiltered.firms' : 'faWorkbench:g.inv.emptyFiltered.people')
    : t(list === 'firms' ? 'faWorkbench:g.inv.empty.firms' : 'faWorkbench:g.inv.empty.people')

  /** 点一家机构：有房间就打开它的档案页；没有就先在库里补齐这一行（档案页会显示新建好的这条）。 */
  const openFirm = (firm: FaFirmView): void => {
    // 线上库导进来的机构都有房间；本地新建的还没有，按记录编号打开。
    openInstitution(firm.row.room_id ?? `firm:${firm.row.id}`)
  }
  const saved = (_kind: FaInvList): void => {
    setAdding(null)
    reload()
    showToast({ title: t('faWorkbench:common.saved') })
  }
  const personCount = useMemo(() => {
    const counts = new Map<string, number>()
    for (const person of people) if (person.firm) counts.set(person.firm.row.id, (counts.get(person.firm.row.id) ?? 0) + 1)
    return counts
  }, [people])
  const firmNames = firms.map((firm) => ({ key: firm.key, name: firm.name, en: firm.en }))
  const personNames = people.map((person) => ({ key: person.key, name: person.name, en: person.en }))

  return (
    <>
      <div className="fa-g-tool fa-g-inv-tool">
        <FaPill on={list === 'firms'} onClick={() => { switchList('firms') }}>{t('faWorkbench:g.inv.firms')}</FaPill>
        <FaPill on={list === 'people'} onClick={() => { switchList('people') }}>{t('faWorkbench:g.inv.people')}</FaPill>
        <FaInput
          className="fa-g-search"
          type="search"
          placeholder={t('faWorkbench:g.common.search')}
          aria-label={t('faWorkbench:g.common.search')}
          autoComplete="off"
          value={q}
          onChange={(event) => { invStore.set((current) => ({ q: { ...current.q, [list]: event.currentTarget.value } })) }}
        />
        <span className="fa-g-spacer" />
        <FaButton variant="primary" size="sm" icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />} data-inv-add onClick={() => { setAdding(list) }}>
          {t('faWorkbench:g.common.add')}
        </FaButton>
      </div>
      <div className="fa-g-filters">
        <FilterSelect label={t('faWorkbench:g.inv.kind')} value={filter.kind} options={filterOptions(present.kind, filter.kind, kindOptions)} onChange={(next) => { pick({ kind: next }) }} />
        <FilterSelect label={t('faWorkbench:g.inv.stage')} value={filter.stage} options={filterOptions(present.stage, filter.stage, stageOptions)} onChange={(next) => { pick({ stage: next }) }} />
        <FilterSelect label={t('faWorkbench:g.inv.track')} value={filter.track} options={filterOptions(present.track, filter.track, trackOptions)} onChange={(next) => { pick({ track: next }) }} />
        {filtered ? <FaLink className="fa-g-inv-clear" onClick={() => { invStore.set((current) => ({ flt: { ...current.flt, [list]: EMPTY_INV_FILTER } })) }}>{t('faWorkbench:g.common.clearFilter')}</FaLink> : null}
        <span className="fa-g-inv-n">{t(list === 'firms' ? 'faWorkbench:g.inv.count.firms' : 'faWorkbench:g.inv.count.people', { n: shownRows.length })}</span>
      </div>
      <div className="fa-g-inv-list">
        <div className="fa-sheet fa-g-list">
          {shownRows.length === 0 ? <p className="fa-empty">{none}</p> : null}
          {list === 'firms' ? firmRows.map((firm) => (
            <button
              key={firm.key}
              type="button"
              className="fa-g-row"
              data-key={firm.key}
              data-initials={faInitials(firm.name)}
              onClick={() => { openFirm(firm) }}
            >
              <span className="fa-g-row-main">
                <span className="fa-g-row-title">{firm.name}</span>
                {firm.en ? <span className="fa-g-row-sub">{firm.en}</span> : null}
                <span className="fa-g-row-tags">
                  <GTags values={firm.kinds} kind /><GTags values={firm.stages} line /><GTags values={firm.tracks} />
                </span>
              </span>
              <span className="fa-g-row-side">
                {t('faWorkbench:g.inv.count.people', { n: personCount.get(firm.row.id) ?? 0 })}
                <span className="fa-g-inv-chev" aria-hidden="true">›</span>
              </span>
            </button>
          )) : personRows.map((person) => (
            <button
              key={person.key}
              type="button"
              className="fa-g-row"
              data-key={person.key}
              data-kind="people"
              data-initials={faInitials(person.name)}
              onClick={() => { openPerson(person.row.id) }}
            >
              <span className="fa-g-row-main">
                <span className="fa-g-row-title">{person.name}</span>
                <span className="fa-g-row-sub">{[person.en, person.firm?.name ?? '', person.title].filter(Boolean).join(' · ')}</span>
                <span className="fa-g-row-tags">
                  {person.firm ? <GTags values={person.firm.kinds} kind /> : null}
                  <GTags values={person.stages} line />
                  <GTags values={person.tracks} />
                </span>
              </span>
              <span className="fa-g-row-side">
                <span className="fa-g-inv-chev" aria-hidden="true">›</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <FaDrawer
        open={adding === 'firms'}
        title={t('faWorkbench:g.inv.newFirm')}
        onClose={() => { setAdding(null) }}
      >
        <FirmForm
          existing={null}
          initial={emptyFirmDraft()}
          names={firmNames}
          kindOptions={kindOptions}
          stageOptions={stageOptions}
          trackOptions={trackOptions}
          onCancel={() => { setAdding(null) }}
          onSaved={() => { saved('firms') }}
        />
      </FaDrawer>
      <FaDrawer
        open={adding === 'people'}
        title={t('faWorkbench:g.inv.newPerson')}
        onClose={() => { setAdding(null) }}
      >
        <PersonForm
          existing={null}
          initial={emptyPersonDraft(FA_PERSON_TITLES[2] ?? '')}
          firms={firms}
          names={personNames}
          stageOptions={stageOptions}
          trackOptions={trackOptions}
          onCancel={() => { setAdding(null) }}
          onSaved={() => { saved('people') }}
        />
      </FaDrawer>
    </>
  )
}

export function InvestorsPage() {
  return <FaGeneralBody tab="investors">{(rows) => <InvestorsList rows={rows} />}</FaGeneralBody>
}

// 搜索结果点了某一家机构或某一位投资人：换到那一页清单，清掉搜索和筛选。
onFaReveal('investor', (request) => {
  const list: FaInvList = request.id.startsWith('p:') ? 'people' : 'firms'
  invStore.set((current) => ({
    list,
    q: { ...current.q, [list]: '' },
    flt: { ...current.flt, [list]: EMPTY_INV_FILTER },
  }))
})