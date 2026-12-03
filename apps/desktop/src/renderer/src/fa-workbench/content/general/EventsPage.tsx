/**
 * 首页「事件」页：投资事件库，市场上别的公司融了哪一轮。
 * 点一行进这家公司的事件档案（二级页），各轮融资、编辑都在那一页里；这一页只做清单和搜索。
 * 数据是数据底座的 investment_events（一家公司一条）和 investment_event_rounds（一轮一条）。
 *
 * 和原型 demo 的事件标签（.claude/fa-demo-src/g-events.js）相比，清单不再原地展开；
 * 新增公司和各轮融资的表单在档案页的抽屉里。
 */
import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInvestmentEvent } from '../../../../../shared/fa-data'
import { useFaLibrary, useFaWrite, type FaLibraryRows } from '../FaLibrary'
import { FaButton, FaInput } from '../atoms'
import { FaGeneralBody } from './FaGeneralBody'
import {
  companiesOf,
  emptyCompanyDraft,
  sameShortName,
  searchCompanies,
  subTracks,
  type FaCompanyDraft,
} from './eventsModel'
import { topTracks } from './investorsModel'
import { createStore, useStore } from './store'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { FaDrawer } from '../control/overlay'
import { useFaReveal, requestFaReveal } from '../../search/reveal'
import { useFocusSignal } from './useFocusSignal'
import { formKeys } from './formBits'
import { DrawerFormFooter } from './investorForms'

interface FaEventState {
  q: string
}

// 状态放在模块里：切到别的标签页这一页会卸载，回来时搜过的字还在。
const evStore = createStore<FaEventState>({ q: '' })

const GTags = ({ values, line = false }: { values: readonly string[]; line?: boolean }) => (
  <>{values.map((value) => <span key={value} className={line ? 'fa-g-tag fa-g-is-line' : 'fa-g-tag'}>{value}</span>)}</>
)

/** 新建公司的表单：简称、全称、一级和二级赛道、简介。 */
function NewCompanyForm({ rows, primaries, onCancel, onSaved }: {
  rows: FaLibraryRows
  primaries: readonly string[]
  onCancel: () => void
  onSaved: (row: FaInvestmentEvent) => void
}) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaCompanyDraft>(emptyCompanyDraft)
  const [bad, setBad] = useState(false)
  const write = useFaWrite()
  const [nameRef, focusName] = useFocusSignal<HTMLInputElement>()
  const patch = (next: Partial<FaCompanyDraft>): void => { setDraft((current) => ({ ...current, ...next })) }
  const save = async (): Promise<void> => {
    const same = sameShortName(rows.investment_events, draft.name, null)
    if (!draft.name.trim() || same) {
      if (!same) setBad(true)
      showToast({ variant: 'error', title: same ? t('faWorkbench:g.ev.dupName') : t('faWorkbench:g.ev.needName') })
      focusName()
      return
    }
    let saved: FaInvestmentEvent | null = null
    const ok = await write.run(async (data, { apply }) => {
      saved = await data.create('investment_events', {
        short_name: draft.name.trim(),
        company_full_name: draft.full.trim(),
        primary_track: draft.t1,
        secondary_track: draft.t2,
        description: draft.desc.trim(),
      })
      apply('investment_events', saved)
    })
    if (ok && saved) onSaved(saved)
  }
  const secondaries = subTracks(rows.track_categories, draft.t1)
  return (
    <div className="fa-cx-gform fa-g-ev-form" data-form="company" onKeyDown={formKeys(() => { void save() }, onCancel)}>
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
        existing={false}
        error={write.error?.message ?? null}
        busy={write.busy}
        onCancel={onCancel}
        onSave={() => { void save() }}
        canDelete={null}
      />
    </div>
  )
}

function EventsList({ rows }: { rows: FaLibraryRows }) {
  const { t } = useLocale()
  const state = useStore(evStore)
  const { reload } = useFaLibrary()
  const { openEvent } = useFaWorkbench()
  const [adding, setAdding] = useState(false)
  const companies = useMemo(() => companiesOf(rows.investment_events, rows.investment_event_rounds), [rows])
  const shown = useMemo(() => searchCompanies(companies, state.q), [companies, state.q])
  const primaries = useMemo(() => topTracks(rows), [rows])
  // 搜索结果点了某一家公司：清掉搜索，打开它的事件档案。
  useFaReveal('event', (request) => {
    evStore.set({ q: '' })
    const company = companies.find((entry) => entry.key === request.id)
    if (company) openEvent(company.key)
    else requestFaReveal(request)
  })

  return (
    <>
      <div className="fa-g-tool fa-g-ev-tool">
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
          onClick={() => { setAdding(true) }}
        >
          {t('faWorkbench:g.common.add')}
        </FaButton>
      </div>
      <div className="fa-g-ev-list">
        <div className="fa-sheet fa-g-list">
          {shown.length === 0 ? <p className="fa-empty">{state.q.trim() ? t('faWorkbench:g.ev.emptyFiltered') : t('faWorkbench:g.ev.empty')}</p> : null}
          {shown.map((company) => (
            <button
              key={company.key}
              type="button"
              className="fa-g-row"
              data-key={company.key}
              onClick={() => { openEvent(company.key) }}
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
          ))}
        </div>
      </div>

      <FaDrawer open={adding} title={t('faWorkbench:g.common.add')} onClose={() => { setAdding(false) }}>
        <NewCompanyForm
          rows={rows}
          primaries={primaries}
          onCancel={() => { setAdding(false) }}
          onSaved={() => {
            setAdding(false)
            reload()
            showToast({ title: t('faWorkbench:g.ev.created') })
          }}
        />
      </FaDrawer>
    </>
  )
}

export function EventsPage() {
  return <FaGeneralBody tab="events">{(rows) => <EventsList rows={rows} />}</FaGeneralBody>
}