/**
 * 总助手“投资人”页：投资机构、投资人两个页内清单，能搜能筛，点一行展开，能新增、修改，超级管理员能删除。
 * 数据是数据底座里的 investment_firms、investor_contacts；写入走同一份底座，别处立刻跟着变。
 * 摆法、交互、每种状态的样子照原型 demo 的投资人标签（.claude/fa-demo-src/g-inv.js）和线上版的投资人库。
 *
 * 删除只给管理员以上（导过备份的本地库，或者连着云端团队的角色是 admin / super_admin）。能不能删看数据底座里的 actor（faCanDelete），
 * 不看同事表的排序。不是超级管理员就没有这个入口，也不留位置。别处指着它的编号怎么处理在网关里；确认那一句说了会一起删掉什么。
 *
 * 没做的一样，等数据底座补上再接：
 * - 每人每天最多看 3 个投资人的联系方式。判上限要角色，查看记录在 SaaS。现在只打码、点了才显示，看了谁记在本机。
 */
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInvestmentFirm, FaInvestorContact } from '../../../../../shared/fa-data'
import { faCanDelete, optionsOf, useFaLibrary, useFaWrite, type FaLibraryRows } from '../FaLibrary'
import { FaDash } from '../../primitives'
import { FaButton, FaCxError, FaField, FaInput, FaLink, FaPill, FaSelect, FaTextarea } from '../atoms'
import { recordContactView } from './contactViews'
import { useFocusSignal } from './useFocusSignal'
import { onFaReveal } from '../../search/reveal'
import { FaGeneralBody } from './FaGeneralBody'
import { setFaGeneralBack } from './generalState'
import {
  EMPTY_INV_FILTER,
  FA_PERSON_TITLES,
  duplicateNames,
  emptyFirmDraft,
  emptyPersonDraft,
  filterFirms,
  filterOptions,
  filterPeople,
  firmDraftOf,
  firmFields,
  firmOptionLists,
  firmsOf,
  hasContact,
  maskContact,
  peopleOf,
  personDraftOf,
  personFields,
  topTracks,
  type FaFirmDraft,
  type FaFirmView,
  type FaInvFilter,
  type FaInvList,
  type FaPersonDraft,
  type FaPersonView,
} from './investorsModel'
import { createStore, useStore } from './store'
import { ChipPick, Confirm, GTags, formKeys, nextFrame, stickActs } from './formBits'

interface FaInvState {
  list: FaInvList
  q: Record<FaInvList, string>
  flt: Record<FaInvList, FaInvFilter>
  /** 展开的那一条。一次只展开一条。 */
  open: string
  /** 新增的表单开着。 */
  adding: boolean
  /** 正在改的那一条。 */
  editing: string
  /** 正在确认删除的那一条。展开块第一行的操作换成了一句确认。 */
  del: string
  /** 从机构的展开块点“添加投资人”：这家机构的编号，带进表单。 */
  prefill: string
  /** 这一回里点过“显示联系方式”的人。 */
  shown: string[]
}

// 状态放在模块里：切到别的标签页这一页会卸载，回来时搜过的字、展开的行还在。
const invStore = createStore<FaInvState>({
  list: 'firms',
  q: { firms: '', people: '' },
  flt: { firms: EMPTY_INV_FILTER, people: EMPTY_INV_FILTER },
  open: '',
  adding: false,
  editing: '',
  del: '',
  prefill: '',
  shown: [],
})

/** 删除入口：只有超级管理员才有（null 就是没有，也不留位置）。 */
interface FaRemove {
  /** 确认框里的那一句：说了会一起删掉什么。开着确认时才取。 */
  readonly text: ReactNode
  /** 网关拦下时说的话；没拦下是 null。 */
  readonly error: string | null
  onAsk: () => void
  onCancel: () => void
  onConfirm: () => void
}

/** 展开块的第一行：左边是段名，右边是这条记录的操作。确认删除时操作换成一句确认；网关拦下的话显示在这一行下面。 */
function InvTop({ marks, remove, confirming, children }: { marks: Record<string, string>; remove: FaRemove | null; confirming: boolean; children: ReactNode }) {
  const { t } = useLocale()
  return (
    <>
      <div className="fa-g-inv-top">
        <span className="fa-g-inv-h">{t('faWorkbench:g.inv.contact')}</span>
        <span className="fa-g-inv-ops">
          {confirming && remove
            ? <Confirm text={remove.text} marks={marks} onCancel={remove.onCancel} onDelete={remove.onConfirm} />
            : (
              <>
                {children}
                {remove ? <FaLink danger {...marks} data-act="inv-del" onClick={remove.onAsk}>{t('faWorkbench:content.delete')}</FaLink> : null}
              </>
            )}
        </span>
      </div>
      {confirming && remove?.error ? <FaCxError>{remove.error}</FaCxError> : null}
    </>
  )
}

const hasFilter = (filter: FaInvFilter): boolean => Boolean(filter.kind || filter.stage || filter.track)

/** 详细信息里的一行：名目在左，内容在右。 */
function KvRow({ name, long = false, children }: { name: ReactNode; long?: boolean; children: ReactNode }) {
  return <div className={`fa-g-inv-kv${long ? ' fa-g-is-long' : ''}`}><span>{name}</span><div>{children}</div></div>
}

function contactPairs(person: FaPersonView, t: (key: string) => string): Array<[string, string]> {
  return ([['faWorkbench:g.inv.phone', person.phone], ['faWorkbench:g.inv.wechat', person.wechat], ['faWorkbench:g.inv.email', person.email]] as const)
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => [t(key), value])
}

/** 联系方式：默认打码，点了才显示全文。 */
function ContactLine({ person, shown, onShow }: { person: FaPersonView; shown: boolean; onShow: () => void }) {
  const { t } = useLocale()
  if (!hasContact(person)) return <div className="fa-g-inv-none">{t('faWorkbench:g.inv.noContact')}</div>
  return (
    <div className="fa-g-inv-c">
      {contactPairs(person, t).map(([label, value]) => (
        <span key={label} className="fa-g-inv-pair">
          <span>{label}</span>
          <span>{shown ? value : <span className="fa-g-inv-mask">{maskContact(value)}</span>}</span>
        </span>
      ))}
      {shown ? null : <FaButton variant="primary" size="sm" onClick={onShow}>{t('faWorkbench:g.common.show')}</FaButton>}
    </div>
  )
}

interface FirmDetailProps {
  firm: FaFirmView
  people: readonly FaPersonView[]
  shown: readonly string[]
  onEdit: () => void
  onOpenInstitution: () => void
  onAddPerson: () => void
  onGotoPerson: (person: FaPersonView) => void
  onShow: (person: FaPersonView) => void
  /** 超级管理员才有；这一条的删除确认开着时是 confirming。 */
  remove: FaRemove | null
  confirming: boolean
}

function FirmDetail({ firm, people, shown, remove, confirming, onEdit, onOpenInstitution, onAddPerson, onGotoPerson, onShow }: FirmDetailProps) {
  const { t } = useLocale()
  const members = people.filter((person) => person.firm?.key === firm.key)
  return (
    <div className="fa-g-detail fa-g-inv-detail">
      <InvTop marks={{ 'data-key': firm.key }} remove={remove} confirming={confirming}>
        <FaButton size="sm" onClick={onEdit}>{t('faWorkbench:g.common.edit')}</FaButton>
        {firm.row.room_id ? (
          <FaLink onClick={onOpenInstitution}>
            {t('faWorkbench:g.inv.firmPage')}
            <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
          </FaLink>
        ) : null}
      </InvTop>
      {members.length
        ? members.map((person) => (
          <div key={person.key} className="fa-g-inv-person">
            <div className="fa-g-inv-pline">
              <button type="button" className="fa-cx-link fa-g-inv-pname" onClick={() => { onGotoPerson(person) }}>{person.name}</button>
              {person.title ? <span className="fa-g-inv-ptitle">{person.title}</span> : null}
            </div>
            <ContactLine person={person} shown={shown.includes(person.key)} onShow={() => { onShow(person) }} />
          </div>
        ))
        : <div className="fa-g-inv-none">{t('faWorkbench:g.inv.noContacts')}</div>}
      <button type="button" className="fa-cx-link fa-g-inv-add" onClick={onAddPerson}>
        <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
        {t('faWorkbench:g.inv.addPerson')}
      </button>
      <div className="fa-g-inv-sec">
        <div className="fa-g-inv-h">{t('faWorkbench:g.common.details')}</div>
        <KvRow name={t('faWorkbench:g.inv.ic')} long>{firm.ic || <FaDash />}</KvRow>
        <KvRow name={t('faWorkbench:g.inv.intro')} long>{firm.intro || <FaDash />}</KvRow>
        <KvRow name={t('faWorkbench:g.inv.notes')} long>{firm.notes || <FaDash />}</KvRow>
      </div>
    </div>
  )
}

interface PersonDetailProps {
  person: FaPersonView
  shown: boolean
  onEdit: () => void
  onShow: () => void
  onGotoFirm: (firm: FaFirmView) => void
  onOpenInstitution: (firm: FaFirmView) => void
  /** 超级管理员才有；这一条的删除确认开着时是 confirming。 */
  remove: FaRemove | null
  confirming: boolean
}

function PersonDetail({ person, shown, remove, confirming, onEdit, onShow, onGotoFirm, onOpenInstitution }: PersonDetailProps) {
  const { t } = useLocale()
  const firm = person.firm
  return (
    <div className="fa-g-detail fa-g-inv-detail">
      <InvTop marks={{ 'data-key': person.key }} remove={remove} confirming={confirming}>
        <FaButton size="sm" onClick={onEdit}>{t('faWorkbench:g.common.edit')}</FaButton>
      </InvTop>
      <ContactLine person={person} shown={shown} onShow={onShow} />
      <div className="fa-g-inv-sec">
        <div className="fa-g-inv-h">{t('faWorkbench:g.common.details')}</div>
        <div className="fa-g-inv-kv">
          <span>{t('faWorkbench:g.inv.person.firm')}</span>
          <div>
            {firm ? (
              <span className="fa-g-inv-firmlinks">
                <button type="button" className="fa-cx-link" onClick={() => { onGotoFirm(firm) }}>
                  {firm.name}
                  <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
                </button>
                {firm.row.room_id ? <FaLink onClick={() => { onOpenInstitution(firm) }}>{t('faWorkbench:g.inv.firmPage')}</FaLink> : null}
              </span>
            ) : <span className="fa-cx-dash">{t('faWorkbench:g.inv.noFirm')}</span>}
          </div>
        </div>
        {person.past ? <KvRow name={t('faWorkbench:g.inv.person.past')} long>{person.past}</KvRow> : null}
        <KvRow name={t('faWorkbench:g.inv.notes')} long>{person.note || <FaDash />}</KvRow>
        {person.education ? <KvRow name={t('faWorkbench:g.inv.person.education')} long>{person.education}</KvRow> : null}
        {person.work ? <KvRow name={t('faWorkbench:g.inv.person.work')} long>{person.work}</KvRow> : null}
        {person.preference ? <KvRow name={t('faWorkbench:g.inv.person.preference')} long>{person.preference}</KvRow> : null}
      </div>
    </div>
  )
}

interface FirmFormProps {
  /** 改的那一条的编号；新增是 null。 */
  existing: FaInvestmentFirm | null
  initial: FaFirmDraft
  names: ReadonlyArray<{ key: string; name: string; en: string }>
  kindOptions: readonly string[]
  stageOptions: readonly string[]
  trackOptions: readonly string[]
  onCancel: () => void
  onSaved: (key: string) => void
}

function FirmForm({ existing, initial, names, kindOptions, stageOptions, trackOptions, onCancel, onSaved }: FirmFormProps) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaFirmDraft>(initial)
  const [bad, setBad] = useState(false)
  const write = useFaWrite()
  const [nameRef, focusName] = useFocusSignal<HTMLInputElement>()
  const selfKey = existing ? `f:${existing.id}` : null
  const dup = existing ? [] : duplicateNames(names, draft.name, draft.en, null)
  const patch = <K extends keyof FaFirmDraft>(key: K, value: FaFirmDraft[K]): void => { setDraft((current) => ({ ...current, [key]: value })) }
  const save = async (): Promise<void> => {
    const name = draft.name.trim()
    const same = names.find((item) => item.key !== selfKey && item.name === name)
    // 和已有记录同名不让建，名字里包含已有名字的只提醒（提示在输入框下面，边打边出）
    if (same || !name) {
      if (!same) setBad(true)
      showToast({ variant: 'error', title: same ? t('faWorkbench:g.inv.sameName', { name: same.name }) : t('faWorkbench:g.inv.firm.needName') })
      focusName()
      return
    }
    let savedKey = selfKey ?? ''
    const ok = await write.run(async (data, { apply }) => {
      const row = existing
        ? await data.update('investment_firms', existing.id, firmFields(draft))
        : await data.create('investment_firms', firmFields(draft))
      savedKey = `f:${row.id}`
      apply('investment_firms', row)
    })
    if (ok) onSaved(savedKey)
  }
  return (
    <div className="fa-cx-gform fa-g-inv-form" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      {existing ? null : <div className="fa-g-inv-ft">{t('faWorkbench:g.inv.newFirm')}</div>}
      <div className="fa-cx-tf-grid fa-g-inv-g2">
        <FaField label={t('faWorkbench:g.inv.firm.name')}>
          <FaInput
            ref={nameRef}
            name="org_name"
            className={bad ? 'fa-cx-is-bad' : undefined}
            value={draft.name}
            autoComplete="off"
            onChange={(event) => { patch('name', event.currentTarget.value); setBad(false) }}
          />
          {bad ? <span className="fa-g-inv-err">{t('faWorkbench:g.inv.firm.needName')}</span> : null}
        </FaField>
        <FaField label={t('faWorkbench:g.inv.firm.en')}>
          <FaInput name="org_english_name" value={draft.en} autoComplete="off" onChange={(event) => { patch('en', event.currentTarget.value) }} />
        </FaField>
      </div>
      {existing ? null : <p className="fa-g-inv-dup">{dup.length ? t('faWorkbench:g.inv.dup.firms', { names: dup.join('、') }) : ''}</p>}
      <ChipPick label={t('faWorkbench:g.inv.kind')} options={kindOptions} value={draft.kinds} onChange={(next) => { patch('kinds', next) }} />
      <ChipPick label={t('faWorkbench:g.inv.stage')} options={stageOptions} value={draft.stages} onChange={(next) => { patch('stages', next) }} />
      <ChipPick label={t('faWorkbench:g.inv.track')} options={trackOptions} value={draft.tracks} onChange={(next) => { patch('tracks', next) }} />
      <FaField label={t('faWorkbench:g.inv.intro')}>
        <FaTextarea name="org_description" rows={2} value={draft.intro} onChange={(event) => { patch('intro', event.currentTarget.value) }} />
      </FaField>
      <FaField label={t('faWorkbench:g.inv.ic')}>
        <FaTextarea name="ic_mechanism" rows={2} value={draft.ic} onChange={(event) => { patch('ic', event.currentTarget.value) }} />
      </FaField>
      <FaField label={t('faWorkbench:g.inv.notes')}>
        <FaTextarea name="latest_meeting_notes" rows={2} value={draft.notes} onChange={(event) => { patch('notes', event.currentTarget.value) }} />
      </FaField>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      <div className="fa-cx-acts fa-g-inv-form-acts">
        <FaButton variant="ghost" size="sm" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" size="sm" onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaButton>
      </div>
    </div>
  )
}

interface PersonFormProps {
  /** 改的那一条的编号；新增是 null。 */
  existing: FaInvestorContact | null
  initial: FaPersonDraft
  firms: readonly FaFirmView[]
  names: ReadonlyArray<{ key: string; name: string; en: string }>
  stageOptions: readonly string[]
  trackOptions: readonly string[]
  onCancel: () => void
  onSaved: (key: string) => void
}

function PersonForm({ existing, initial, firms, names, stageOptions, trackOptions, onCancel, onSaved }: PersonFormProps) {
  const { t } = useLocale()
  const [draft, setDraft] = useState<FaPersonDraft>(initial)
  const [bad, setBad] = useState(false)
  const write = useFaWrite()
  const [nameRef, focusName] = useFocusSignal<HTMLInputElement>()
  const selfKey = existing ? `p:${existing.id}` : null
  const dup = existing ? [] : duplicateNames(names, draft.name, draft.en, null)
  const patch = <K extends keyof FaPersonDraft>(key: K, value: FaPersonDraft[K]): void => { setDraft((current) => ({ ...current, [key]: value })) }
  // 职级里这一条原来的值不在十二项里时也列进来，免得一保存就丢了
  const titles = draft.title && !FA_PERSON_TITLES.includes(draft.title) ? [...FA_PERSON_TITLES, draft.title] : FA_PERSON_TITLES
  const save = async (): Promise<void> => {
    const name = draft.name.trim()
    const same = names.find((item) => item.key !== selfKey && item.name === name)
    // 和已有记录同名不让建，名字里包含已有名字的只提醒（提示在输入框下面，边打边出）
    if (same || !name) {
      if (!same) setBad(true)
      showToast({ variant: 'error', title: same ? t('faWorkbench:g.inv.sameName', { name: same.name }) : t('faWorkbench:g.inv.person.needName') })
      focusName()
      return
    }
    let savedKey = selfKey ?? ''
    const ok = await write.run(async (data, { apply }) => {
      const row = existing
        ? await data.update('investor_contacts', existing.id, personFields(draft))
        : await data.create('investor_contacts', personFields(draft))
      savedKey = `p:${row.id}`
      apply('investor_contacts', row)
    })
    if (ok) onSaved(savedKey)
  }
  const pickFirm = (firmId: string): void => {
    // 新增时选了机构，把机构的投资阶段和偏好赛道带进表单
    const firm = firms.find((one) => one.row.id === firmId)
    setDraft((current) => ({
      ...current,
      firm: firmId,
      ...(existing ? {} : { stages: firm ? [...firm.stages] : [], tracks: firm ? [...firm.tracks] : [] }),
    }))
  }
  return (
    <div className="fa-cx-gform fa-g-inv-form" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      {existing ? null : <div className="fa-g-inv-ft">{t('faWorkbench:g.inv.newPerson')}</div>}
      <div className={`fa-cx-tf-grid ${existing ? 'fa-g-inv-g4' : 'fa-g-inv-g2'}`}>
        <FaField label={t('faWorkbench:g.inv.person.firm')}>
          <FaSelect name="firm_id" value={draft.firm} onChange={(event) => { pickFirm(event.currentTarget.value) }}>
            <option value="">{t('faWorkbench:g.inv.person.firmNone')}</option>
            {firms.map((firm) => <option key={firm.row.id} value={firm.row.id}>{firm.name}</option>)}
          </FaSelect>
        </FaField>
        <FaField label={t('faWorkbench:g.inv.person.name')}>
          <FaInput
            ref={nameRef}
            name="name"
            className={bad ? 'fa-cx-is-bad' : undefined}
            value={draft.name}
            autoComplete="off"
            onChange={(event) => { patch('name', event.currentTarget.value); setBad(false) }}
          />
          {bad ? <span className="fa-g-inv-err">{t('faWorkbench:g.inv.person.needName')}</span> : null}
        </FaField>
        <FaField label={t('faWorkbench:g.inv.person.en')}>
          <FaInput name="english_name" value={draft.en} autoComplete="off" onChange={(event) => { patch('en', event.currentTarget.value) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.inv.person.title')}>
          <FaSelect name="title" value={draft.title} onChange={(event) => { patch('title', event.currentTarget.value) }}>
            {titles.map((title) => <option key={title} value={title}>{title}</option>)}
          </FaSelect>
        </FaField>
      </div>
      {existing ? null : <p className="fa-g-inv-dup">{dup.length ? t('faWorkbench:g.inv.dup.people', { names: dup.join('、') }) : ''}</p>}
      <ChipPick label={t('faWorkbench:g.inv.stage')} options={stageOptions} value={draft.stages} onChange={(next) => { patch('stages', next) }} />
      <ChipPick label={t('faWorkbench:g.inv.track')} options={trackOptions} value={draft.tracks} onChange={(next) => { patch('tracks', next) }} />
      <div className="fa-cx-tf-grid fa-g-inv-g3">
        <FaField label={t('faWorkbench:g.inv.phone')}>
          <FaInput name="phone" value={draft.phone} autoComplete="off" onChange={(event) => { patch('phone', event.currentTarget.value) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.inv.wechat')}>
          <FaInput name="wechat" value={draft.wechat} autoComplete="off" onChange={(event) => { patch('wechat', event.currentTarget.value) }} />
        </FaField>
        <FaField label={t('faWorkbench:g.inv.email')}>
          <FaInput name="email" value={draft.email} autoComplete="off" onChange={(event) => { patch('email', event.currentTarget.value) }} />
        </FaField>
      </div>
      <FaField label={t('faWorkbench:g.inv.person.past')}>
        <FaTextarea name="past_investments" rows={2} value={draft.past} onChange={(event) => { patch('past', event.currentTarget.value) }} />
      </FaField>
      <FaField label={t('faWorkbench:g.inv.notes')}>
        <FaTextarea name="latest_meeting_notes" rows={2} value={draft.note} onChange={(event) => { patch('note', event.currentTarget.value) }} />
      </FaField>
      {existing ? (
        <>
          <FaField label={t('faWorkbench:g.inv.person.education')}>
            <FaTextarea name="education_background" rows={2} value={draft.education} onChange={(event) => { patch('education', event.currentTarget.value) }} />
          </FaField>
          <FaField label={t('faWorkbench:g.inv.person.work')}>
            <FaTextarea name="work_experience" rows={2} value={draft.work} onChange={(event) => { patch('work', event.currentTarget.value) }} />
          </FaField>
          <FaField label={t('faWorkbench:g.inv.person.preference')}>
            <FaTextarea name="investment_preference" rows={2} value={draft.preference} onChange={(event) => { patch('preference', event.currentTarget.value) }} />
          </FaField>
        </>
      ) : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      <div className="fa-cx-acts fa-g-inv-form-acts">
        <FaButton variant="ghost" size="sm" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaButton>
        <FaButton variant="primary" size="sm" onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaButton>
      </div>
    </div>
  )
}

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

function InvestorsList({ rows, onOpenInstitution }: { rows: FaLibraryRows; onOpenInstitution: (roomId: string) => void }) {
  const { t } = useLocale()
  const state = useStore(invStore)
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  // 导过备份的库里本地当前用户才是超级管理员，才有删除。
  const canDelete = faCanDelete(rows)
  const toolRef = useRef<HTMLDivElement>(null)
  // 会滚动的那一层是工具行的上一层。挂载的副作用里只有从自己的节点往上找才拿得到它
  const bodyOf = (): HTMLElement | null => toolRef.current?.parentElement ?? null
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
  // 筛选项只列有记录的取值；已经选上的那个留着
  const present = list === 'firms'
    ? { kind: firms.flatMap((firm) => firm.kinds), stage: firms.flatMap((firm) => firm.stages), track: firms.flatMap((firm) => firm.tracks) }
    : { kind: people.flatMap((person) => person.firm?.kinds ?? []), stage: people.flatMap((person) => person.stages), track: people.flatMap((person) => person.tracks) }
  const pick = (next: Partial<FaInvFilter>): void => { invStore.set((current) => ({ flt: { ...current.flt, [list]: { ...current.flt[list], ...next } } })) }

  useLayoutEffect(() => { stickActs(bodyOf(), '.fa-g-inv-form') })

  /** 重画以后把焦点放到某个元素上，并把它滚到看得见的地方。 */
  const focusIn = (selector: string): void => {
    nextFrame(() => {
      const node = bodyOf()?.querySelector<HTMLElement>(selector)
      node?.scrollIntoView?.({ block: 'nearest' })
      node?.focus({ preventScroll: true })
    })
  }
  /** 点开靠下的一行：往下让出展开块的头几行。 */
  const makeRoom = (): void => {
    nextFrame(() => {
      const body = bodyOf()
      const row = body?.querySelector<HTMLElement>('[data-key][aria-expanded="true"]')
      if (!body || !row) return
      const need = row.getBoundingClientRect().bottom + 150 - body.getBoundingClientRect().bottom
      if (need > 0) body.scrollTop += Math.min(need, body.scrollHeight - body.clientHeight - body.scrollTop)
    })
  }
  const switchList = (to: FaInvList): void => { invStore.set({ list: to, open: '', adding: false, editing: '', del: '', prefill: '' }) }
  const toggleRow = (key: string): void => {
    const open = state.open === key ? '' : key
    invStore.set({ open, editing: '', del: '', adding: false })
    if (open) makeRoom()
  }
  const startAdd = (): void => {
    invStore.set({ adding: true, editing: '', del: '', open: '', prefill: '' })
    const body = bodyOf()
    if (body) body.scrollTop = 0
  }
  const closeForm = (backToRow: string): void => {
    invStore.set({ adding: false, editing: '', prefill: '' })
    focusIn(backToRow ? `[data-key="${backToRow}"]` : '[data-inv-add]')
  }
  /** 存下来：新的一条展开着，并且清掉这一页的搜索和筛选，保证看得到。 */
  const saved = (key: string): void => {
    invStore.set((current) => ({
      open: key,
      adding: false,
      editing: '',
      del: '',
      prefill: '',
      ...(state.adding ? { q: { ...current.q, [list]: '' }, flt: { ...current.flt, [list]: EMPTY_INV_FILTER } } : {}),
    }))
    showToast({ title: t('faWorkbench:common.saved') })
    focusIn(`[data-key="${key}"]`)
  }
  /** 去另一页的那一行：清掉那一页的搜索和筛选。 */
  const goTo = (to: FaInvList, key: string): void => {
    invStore.set((current) => ({ list: to, open: key, adding: false, editing: '', del: '', prefill: '', q: { ...current.q, [to]: '' }, flt: { ...current.flt, [to]: EMPTY_INV_FILTER } }))
    focusIn(`[data-key="${key}"]`)
  }
  const addPerson = (firm: FaFirmView): void => {
    invStore.set((current) => ({ list: 'people', open: '', adding: true, editing: '', del: '', prefill: firm.row.id, q: { ...current.q, people: '' }, flt: { ...current.flt, people: EMPTY_INV_FILTER } }))
    const body = bodyOf()
    if (body) body.scrollTop = 0
  }
  const openInstitution = (firm: FaFirmView): void => {
    const roomId = firm.row.room_id
    if (!roomId) return
    setFaGeneralBack(roomId, 'investors')
    onOpenInstitution(roomId)
  }
  const show = (person: FaPersonView): void => {
    recordContactView(person.row.id)
    invStore.set((current) => ({ shown: current.shown.includes(person.key) ? current.shown : [...current.shown, person.key] }))
  }
  /** 点“删除”：这一条展开块的第一行换成一句确认，焦点落到“取消”。 */
  const askDelete = (key: string): void => {
    write.clear()
    invStore.set({ del: key, editing: '', adding: false })
    focusIn(`[data-act="del-cancel"][data-key="${key}"]`)
  }
  const cancelDelete = (key: string): void => {
    write.clear()
    invStore.set({ del: '' })
    focusIn(`[data-act="inv-del"][data-key="${key}"]`)
  }
  /** 确认删除。别处指着它的编号由网关连带处理，所以删完整份重取一次。焦点落到挨着的那一行；一行不剩就落到“新增”。 */
  const confirmDelete = async (resource: 'investment_firms' | 'investor_contacts', key: string, id: string): Promise<void> => {
    const at = shownRows.findIndex((row) => row.key === key)
    const next = shownRows[Math.min(shownRows.length - 1, at + 1)]
    const ok = await write.run(async (data, { drop }) => {
      await data.remove(resource, id)
      drop(resource, id)
    })
    if (!ok) return
    invStore.set({ del: '', open: '' })
    reload()
    showToast({ title: t('faWorkbench:g.inv.deleted') })
    focusIn(next && next.key !== key ? `[data-key="${next.key}"]` : '[data-inv-add]')
  }
  /** 删一家机构以前的那一句：带了房间的会一起删掉机构页；有对接记录的说了在几个项目里。 */
  const firmConfirmText = (firm: FaFirmView): string => {
    const deals = new Set(rows.deal_tracklog.filter((log) => log.firm_id === firm.row.id).map((log) => log.deal_id)).size
    if (firm.row.room_id && deals > 0) return t('faWorkbench:g.inv.firm.delPageTracklogs', { n: deals })
    if (firm.row.room_id) return t('faWorkbench:g.inv.firm.delPage')
    if (deals > 0) return t('faWorkbench:g.inv.firm.delTracklogs', { n: deals })
    return t('faWorkbench:g.inv.deleteConfirm')
  }
  /** 超级管理员才有删除入口。这一条的确认开着时，第一行换成确认那一句，网关拦下的话也显示在那里。 */
  const removeOf = (key: string, text: () => string, resource: 'investment_firms' | 'investor_contacts', id: string): FaRemove | null => (canDelete
    ? {
      get text() { return text() },
      error: state.del === key ? write.error?.message ?? null : null,
      onAsk: () => { askDelete(key) },
      onCancel: () => { cancelDelete(key) },
      onConfirm: () => { void confirmDelete(resource, key, id) },
    }
    : null)
  const firmNames = firms.map((firm) => ({ key: firm.key, name: firm.name, en: firm.en }))
  const personNames = people.map((person) => ({ key: person.key, name: person.name, en: person.en }))
  const editingFirm = state.editing.startsWith('f:') ? firms.find((firm) => firm.key === state.editing) ?? null : null
  const editingPerson = state.editing.startsWith('p:') ? people.find((person) => person.key === state.editing) ?? null : null
  const prefillFirm = state.prefill ? firms.find((firm) => firm.row.id === state.prefill) ?? null : null
  const none = q.trim() || filtered
    ? t(list === 'firms' ? 'faWorkbench:g.inv.emptyFiltered.firms' : 'faWorkbench:g.inv.emptyFiltered.people')
    : t(list === 'firms' ? 'faWorkbench:g.inv.empty.firms' : 'faWorkbench:g.inv.empty.people')

  return (
    <>
      <div ref={toolRef} className="fa-g-tool fa-g-inv-tool">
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
        {state.adding ? null : (
          <FaButton variant="primary" size="sm" icon={<Plus size={14} strokeWidth={1.8} aria-hidden="true" />} data-inv-add onClick={startAdd}>
            {t('faWorkbench:g.common.add')}
          </FaButton>
        )}
      </div>
      <div className="fa-g-filters">
        <FilterSelect label={t('faWorkbench:g.inv.kind')} value={filter.kind} options={filterOptions(present.kind, filter.kind, kindOptions)} onChange={(next) => { pick({ kind: next }) }} />
        <FilterSelect label={t('faWorkbench:g.inv.stage')} value={filter.stage} options={filterOptions(present.stage, filter.stage, stageOptions)} onChange={(next) => { pick({ stage: next }) }} />
        <FilterSelect label={t('faWorkbench:g.inv.track')} value={filter.track} options={filterOptions(present.track, filter.track, trackOptions)} onChange={(next) => { pick({ track: next }) }} />
        {filtered ? <FaLink className="fa-g-inv-clear" onClick={() => { invStore.set((current) => ({ flt: { ...current.flt, [list]: EMPTY_INV_FILTER } })) }}>{t('faWorkbench:g.common.clearFilter')}</FaLink> : null}
        <span className="fa-g-inv-n">{t(list === 'firms' ? 'faWorkbench:g.inv.count.firms' : 'faWorkbench:g.inv.count.people', { n: shownRows.length })}</span>
      </div>
      {state.adding
        ? (list === 'firms'
          ? <FirmForm existing={null} initial={emptyFirmDraft()} names={firmNames} kindOptions={kindOptions} stageOptions={stageOptions} trackOptions={trackOptions} onCancel={() => { closeForm('') }} onSaved={saved} />
          : (
            <PersonForm
              existing={null}
              initial={{ ...emptyPersonDraft(FA_PERSON_TITLES[2] ?? ''), firm: prefillFirm?.row.id ?? '', stages: prefillFirm ? [...prefillFirm.stages] : [], tracks: prefillFirm ? [...prefillFirm.tracks] : [] }}
              firms={firms}
              names={personNames}
              stageOptions={stageOptions}
              trackOptions={trackOptions}
              onCancel={() => { closeForm('') }}
              onSaved={saved}
            />
          ))
        : null}
      <div className="fa-g-inv-list">
        <div className="fa-sheet fa-g-list">
          {shownRows.length === 0 ? <p className="fa-empty">{none}</p> : null}
          {list === 'firms' ? firmRows.map((firm) => {
            const open = state.open === firm.key
            return (
              <Fragment key={firm.key}>
                <button type="button" className={`fa-g-row${open ? ' fa-g-is-open' : ''}`} aria-expanded={open} data-key={firm.key} onClick={() => { toggleRow(firm.key) }}>
                  <span className="fa-g-row-main">
                    <span className="fa-g-row-title">{firm.name}</span>
                    {firm.en ? <span className="fa-g-row-sub">{firm.en}</span> : null}
                    <span className="fa-g-row-tags"><GTags values={firm.kinds} line /><GTags values={firm.stages} line /><GTags values={firm.tracks} /></span>
                  </span>
                </button>
                {open
                  ? (editingFirm?.key === firm.key
                    ? (
                      <div className="fa-g-detail">
                        <FirmForm
                          key={firm.key}
                          existing={firm.row}
                          initial={firmDraftOf(firm)}
                          names={firmNames}
                          kindOptions={kindOptions}
                          stageOptions={stageOptions}
                          trackOptions={trackOptions}
                          onCancel={() => { closeForm(firm.key) }}
                          onSaved={saved}
                        />
                      </div>
                    )
                    : (
                      <FirmDetail
                        firm={firm}
                        people={people}
                        shown={state.shown}
                        remove={removeOf(firm.key, () => firmConfirmText(firm), 'investment_firms', firm.row.id)}
                        confirming={state.del === firm.key}
                        onEdit={() => { invStore.set({ editing: firm.key, adding: false, del: '' }) }}
                        onOpenInstitution={() => { openInstitution(firm) }}
                        onAddPerson={() => { addPerson(firm) }}
                        onGotoPerson={(person) => { goTo('people', person.key) }}
                        onShow={show}
                      />
                    ))
                  : null}
              </Fragment>
            )
          }) : personRows.map((person) => {
            const open = state.open === person.key
            // 自己没写偏好赛道时，跟着机构的
            const tracks = person.tracks.length || !person.firm ? person.tracks : person.firm.tracks
            return (
              <Fragment key={person.key}>
                <button type="button" className={`fa-g-row${open ? ' fa-g-is-open' : ''}`} aria-expanded={open} data-key={person.key} onClick={() => { toggleRow(person.key) }}>
                  <span className="fa-g-row-main">
                    <span className="fa-g-row-title">{person.name}</span>
                    <span className="fa-g-row-sub">{[person.en, person.firm?.name ?? '', person.title].filter(Boolean).join(' · ')}</span>
                    <span className="fa-g-row-tags">
                      {person.firm ? <GTags values={person.firm.kinds} line /> : null}
                      <GTags values={person.stages} line />
                      <GTags values={tracks} />
                    </span>
                  </span>
                </button>
                {open
                  ? (editingPerson?.key === person.key
                    ? (
                      <div className="fa-g-detail">
                        <PersonForm
                          key={person.key}
                          existing={person.row}
                          initial={personDraftOf(person, FA_PERSON_TITLES[2] ?? '')}
                          firms={firms}
                          names={personNames}
                          stageOptions={stageOptions}
                          trackOptions={trackOptions}
                          onCancel={() => { closeForm(person.key) }}
                          onSaved={saved}
                        />
                      </div>
                    )
                    : (
                      <PersonDetail
                        person={person}
                        shown={state.shown.includes(person.key)}
                        remove={removeOf(person.key, () => t('faWorkbench:g.inv.deleteConfirm'), 'investor_contacts', person.row.id)}
                        confirming={state.del === person.key}
                        onEdit={() => { invStore.set({ editing: person.key, adding: false, del: '' }) }}
                        onShow={() => { show(person) }}
                        onGotoFirm={(firm) => { goTo('firms', firm.key) }}
                        onOpenInstitution={openInstitution}
                      />
                    ))
                  : null}
              </Fragment>
            )
          })}
        </div>
      </div>
    </>
  )
}

export function InvestorsPage({ onOpenInstitution }: { onOpenInstitution: (roomId: string) => void }) {
  return <FaGeneralBody>{(rows) => <InvestorsList rows={rows} onOpenInstitution={onOpenInstitution} />}</FaGeneralBody>
}

// 搜索结果点了某一家机构或某一位投资人：换到那一页清单，清掉搜索和筛选，把那一行展开。
onFaReveal('investor', (request) => {
  const list = request.id.startsWith('p:') ? 'people' : 'firms'
  invStore.set((current) => ({
    list, open: request.id, adding: false, editing: '', del: '', prefill: '',
    q: { ...current.q, [list]: '' }, flt: { ...current.flt, [list]: EMPTY_INV_FILTER },
  }))
})
