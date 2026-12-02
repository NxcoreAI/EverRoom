/**
 * 新增和修改投资机构、投资人的表单。放在右侧抽屉里，不在清单下面原地长出表单。
 * 字段和校验沿用原来的一页：名称不能空、和已有记录同名不让建（边打边提醒）；回车保存、Esc 取消。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInvestmentFirm, FaInvestorContact } from '../../../../../shared/fa-data'
import { useFaWrite } from '../FaLibrary'
import type { FaFirmView } from './investorsModel'
import { FaCxError, FaField, FaInput, FaSelect, FaTextarea } from '../atoms'
import { useFocusSignal } from './useFocusSignal'
import { ChipPick, formKeys } from './formBits'
import {
  FA_PERSON_TITLES,
  duplicateNames,
  firmFields,
  personFields,
  type FaFirmDraft,
  type FaPersonDraft,
} from './investorsModel'

export function FirmForm({ existing, initial, names, kindOptions, stageOptions, trackOptions, onCancel, onSaved }: {
  existing: FaInvestmentFirm | null
  initial: FaFirmDraft
  names: ReadonlyArray<{ key: string; name: string; en: string }>
  kindOptions: readonly string[]
  stageOptions: readonly string[]
  trackOptions: readonly string[]
  onCancel: () => void
  onSaved: (key: string) => void
}) {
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
    <div className="fa-cx-gform fa-g-inv-form" data-form="firm" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      <div className="fa-drawer-fields">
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
      </div>
      <DrawerFormFooter
        existing={!!existing}
        error={write.error?.message ?? null}
        busy={write.busy}
        onCancel={onCancel}
        onSave={() => { void save() }}
        canDelete={null}
      />
    </div>
  )
}

export function PersonForm({ existing, initial, firms, names, stageOptions, trackOptions, onCancel, onSaved }: {
  existing: FaInvestorContact | null
  initial: FaPersonDraft
  firms: readonly FaFirmView[]
  names: ReadonlyArray<{ key: string; name: string; en: string }>
  stageOptions: readonly string[]
  trackOptions: readonly string[]
  onCancel: () => void
  onSaved: (key: string) => void
}) {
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
    <div className="fa-cx-gform fa-g-inv-form" data-form="person" onKeyDown={formKeys(() => { void save() }, onCancel)}>
      <div className="fa-drawer-fields">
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
      </div>
      <DrawerFormFooter
        existing={!!existing}
        error={write.error?.message ?? null}
        busy={write.busy}
        onCancel={onCancel}
        onSave={() => { void save() }}
        canDelete={null}
      />
    </div>
  )
}

/** 表单底部那一排：删除（只有编辑、且能删时）、取消、保存。错误显示在它上面。 */
export function DrawerFormFooter({ existing, error, busy, onCancel, onSave, onDelete, canDelete }: {
  existing: boolean
  error: string | null
  busy: boolean
  onCancel: () => void
  onSave: () => void
  onDelete?: () => void
  canDelete: boolean | null
}) {
  const { t } = useLocale()
  return (
    <div className="fa-drawer-formfoot">
      {error ? <FaCxError>{error}</FaCxError> : null}
      <div className="fa-drawer-formacts">
        {existing && canDelete && onDelete ? <button type="button" className="fa-drawer-delete" onClick={onDelete}>{t('faWorkbench:content.delete')}</button> : null}
        <span className="fa-cx-spacer" />
        <button type="button" className="fa-drawer-btn" onClick={onCancel}>{t('faWorkbench:content.cancel')}</button>
        <button type="button" className="fa-drawer-btn fa-drawer-btn-primary" disabled={busy} onClick={onSave}>{t('faWorkbench:content.save')}</button>
      </div>
    </div>
  )
}
