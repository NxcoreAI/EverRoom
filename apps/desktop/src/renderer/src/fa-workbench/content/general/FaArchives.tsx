/**
 * 机构档案页：匹配条件、在谈项目、投资人（联系人）、机构说明。
 * 对象头写「机构档案」；在项目里进来时另写一句「在 xxx 的跟进」所属的项目。
 * 投资人一行点进去看投资人档案（第三级）。编辑、删除走右侧抽屉。超级管理员才有删除。
 */
import { useState, type RefObject } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import { faCanDelete, optionsOf, useFaLibrary, useFaWrite } from '../FaLibrary'
import { FaDash, FaStatus } from '../../primitives'
import { FaButton, FaCxError, FaCxSub, FaKv, FaLink } from '../atoms'
import { FaObjectHeader } from '../control/overlay'
import { FaDrawer } from '../control/overlay'
import { FaGram } from '../../avatar'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { FA_FOLLOWING_AFTER_ROADSHOW } from '../model'
import { firmArchiveOf, firmInPlay, membersOf } from './archiveModel'
import { firmDraftOf, firmsOf, topTracks, FA_PERSON_TITLES, peopleOf, maskContact } from './investorsModel'
import { FirmForm, PersonForm } from './investorForms'
import { firmOptionLists, emptyPersonDraft, personDraftOf } from './investorsModel'

export function FirmArchivePage({ roomId, projectTitle, scrollRef }: { roomId: string; projectTitle: string | null; scrollRef?: RefObject<HTMLDivElement> }) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const { goBack, openPerson, openProject } = useFaWorkbench()
  const write = useFaWrite()
  const canDelete = faCanDelete(rows)
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // 从首页点进来时，机构可能还没有房间（本地新建的）：按记录编号找，找不到再按房间找。
  const firm = rows ? (roomId.startsWith('firm:') ? firmsOf(rows).find((entry) => entry.row.id === roomId.slice(5)) ?? null : firmArchiveOf(rows, roomId)) : null
  const listed = rows ? firmsOf(rows) : []
  const firmView = firm
  const people = firmView && rows ? membersOf(firmView, rows) : []
  const inPlay = firmView && rows ? firmInPlay(rows, firmView.row.id) : []
  const trackOptions = rows ? topTracks(rows) : []
  const { kinds, stages } = firmOptionLists(optionsOf(rows))
  const projectOf = (dealId: string): string =>
    rows?.deals.find((deal) => deal.id === dealId)?.short_name ?? t('faWorkbench:archive.unknownProject')

  const remove = (): void => {
    if (!firm) return
    void write.run(async (data, { drop }) => {
      await data.remove('investment_firms', firm.row.id)
      drop('investment_firms', firm.row.id)
    }).then((ok) => {
      if (!ok) return
      setDeleting(false)
      reload()
      showToast({ title: t('faWorkbench:g.inv.deleted') })
      goBack()
    })
  }

  if (!rows) return <div className="fa-fu-body"><p className="fa-empty">{t('faWorkbench:content.loading')}</p></div>
  if (!firmView) return <div className="fa-fu-body"><p className="fa-empty">{t('faWorkbench:archive.missing')}</p></div>

  return (
    <div className="fa-fu-shell">
      <FaObjectHeader
        level={projectTitle ? 3 : 2}
        onBack={goBack}
        face={<FaGram name={firmView.name} />}
        name={firmView.name}
        meta={(
          <>
            <span className="fa-fu-pill">{t('faWorkbench:archive.firmTag')}</span>
            {firmView.en ? <span className="fa-fu-muted">{firmView.en}</span> : null}
            {firmView.kinds.length ? <span className="fa-fu-pill fa-fu-pill-line">{firmView.kinds.join('、')}</span> : null}
            {projectTitle ? <span className="fa-fu-pill fa-fu-pill-line">{t('faWorkbench:fu.inProject', { name: projectTitle })}</span> : null}
          </>
        )}
        actions={(
          <>
            <FaButton size="sm" onClick={() => { setEditing(true) }}>{t('faWorkbench:obj.edit')}</FaButton>
            {canDelete ? <FaButton size="sm" variant="ghost" onClick={() => { setDeleting(true) }}>{t('faWorkbench:content.delete')}</FaButton> : null}
          </>
        )}
      />

      <div ref={scrollRef} className="fa-fu-body" data-stage-scroll>
        <section className="fa-fu-sec">
          <div className="fa-fu-head"><h3>{t('faWorkbench:institution.match')}</h3></div>
          <div className="fa-fu-sheet">
            <FaKv rows={[
              [t('faWorkbench:g.inv.kind'), firmView.kinds.join('、')],
              [t('faWorkbench:g.inv.stage'), firmView.stages.join('、')],
              [t('faWorkbench:g.inv.track'), firmView.tracks.join('、')],
              [t('faWorkbench:g.inv.ic'), firmView.ic],
            ]} />
          </div>
        </section>

        <section className="fa-fu-sec">
          <div className="fa-fu-head">
            <h3>{t('faWorkbench:institution.inPlay')}</h3>
            <span className="fa-fu-n">{inPlay.length}</span>
          </div>
          <div className="fa-fu-sheet">
            {inPlay.length ? inPlay.map((entry) => (
              <button key={entry.dealId} type="button" className="fa-fu-list fa-fu-listrow fa-fu-cols3" onClick={() => { openProject(rows.deals.find((deal) => deal.id === entry.dealId)?.room_id ?? '') }}>
                <span><span className="fa-fu-c-title">{projectOf(entry.dealId)}</span>{entry.step ? <FaCxSub>{entry.step}</FaCxSub> : null}</span>
                <span><FaStatus tone={FA_FOLLOWING_AFTER_ROADSHOW.includes(entry.status) ? 'live' : 'unknown'}>{entry.status}</FaStatus></span>
                <span className="fa-fu-muted">{entry.next || '—'}</span>
                <span className="fa-fu-chev" aria-hidden="true">›</span>
              </button>
            )) : <p className="fa-empty">{t('faWorkbench:archive.noInPlay')}</p>}
          </div>
        </section>

        <section className="fa-fu-sec">
          <div className="fa-fu-head">
            <h3>{t('faWorkbench:institution.people')}</h3>
            <span className="fa-fu-n">{people.length}</span>
            <span className="fa-cx-spacer" />
            <FaButton size="sm" onClick={() => { setAdding(true) }}>{t('faWorkbench:g.inv.addPerson')}</FaButton>
          </div>
          <div className="fa-fu-sheet">
            {people.length ? people.map((person) => (
              <button key={person.key} type="button" className="fa-fu-list fa-fu-listrow fa-fu-cols3" onClick={() => { openPerson(person.row.id) }}>
                <span><span className="fa-fu-c-title">{person.name}</span>{person.title ? <FaCxSub>{person.title}</FaCxSub> : null}</span>
                <span className="fa-fu-muted">{person.phone ? '•••' : '—'}</span>
                <span className="fa-fu-muted">{person.tracks.join('、') || '—'}</span>
                <span className="fa-fu-chev" aria-hidden="true">›</span>
              </button>
            )) : <p className="fa-empty">{t('faWorkbench:g.inv.noContacts')}</p>}
          </div>
        </section>

        <section className="fa-fu-sec">
          <div className="fa-fu-head"><h3>{t('faWorkbench:g.common.details')}</h3></div>
          <div className="fa-fu-sheet">
            <FaKv rows={[
              [t('faWorkbench:g.inv.intro'), firmView.intro],
              [t('faWorkbench:g.inv.notes'), firmView.notes],
            ]} />
          </div>
        </section>
      </div>

      <FaDrawer
        open={editing}
        title={t('faWorkbench:g.common.edit')}
        subtitle={firmView.name}
        onClose={() => { setEditing(false) }}
      >
        <FirmForm
          existing={firmView.row}
          initial={firmDraftOf(firmView)}
          names={listed.map((entry) => ({ key: entry.key, name: entry.name, en: entry.en }))}
          kindOptions={kinds}
          stageOptions={stages}
          trackOptions={trackOptions}
          onCancel={() => { setEditing(false) }}
          onSaved={() => { setEditing(false); reload(); showToast({ title: t('faWorkbench:common.saved') }) }}
        />
      </FaDrawer>

      <FaDrawer
        open={adding}
        title={t('faWorkbench:g.inv.addPerson')}
        subtitle={firmView.name}
        onClose={() => { setAdding(false) }}
      >
        <PersonForm
          existing={null}
          initial={{ ...emptyPersonDraft(FA_PERSON_TITLES[2] ?? ''), firm: firmView.row.id, stages: [...firmView.stages], tracks: [...firmView.tracks] }}
          firms={listed}
          names={people.map((person) => ({ key: person.key, name: person.name, en: person.en }))}
          stageOptions={stages}
          trackOptions={trackOptions}
          onCancel={() => { setAdding(false) }}
          onSaved={() => { setAdding(false); reload(); showToast({ title: t('faWorkbench:common.saved') }) }}
        />
      </FaDrawer>

      <FaDrawer
        open={deleting}
        title={t('faWorkbench:archive.deleteTitle')}
        subtitle={firmView.name}
        onClose={() => { setDeleting(false) }}
        footer={(
          <div className="fa-drawer-formfoot">
            <p>{t('faWorkbench:g.inv.deleteConfirm')}</p>
            <div className="fa-drawer-formacts">
              <span className="fa-cx-spacer" />
              <button type="button" className="fa-drawer-btn" onClick={() => { setDeleting(false) }}>{t('faWorkbench:content.cancel')}</button>
              <button type="button" className="fa-drawer-btn fa-drawer-btn-danger" disabled={write.busy} onClick={remove}>{t('faWorkbench:content.delete')}</button>
            </div>
          </div>
        )}
      >
        {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      </FaDrawer>
    </div>
  )
}

/* ── 投资人档案 ── */

export function PersonArchivePage({ personId, scrollRef }: { personId: string; scrollRef?: RefObject<HTMLDivElement> }) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const { goBack, openInstitution } = useFaWorkbench()
  const write = useFaWrite()
  const canDelete = faCanDelete(rows)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())
  const person = rows ? peopleOf(rows, firmsOf(rows)).find((entry) => entry.row.id === (personId.startsWith('p:') ? personId.slice(2) : personId)) ?? null : null
  const firms = rows ? firmsOf(rows) : []
  const trackOptions = rows ? topTracks(rows) : []
  const stages = [...new Set([...(rows?.custom_options ?? []).filter((option) => option.category === 'investment_stage').map((option) => option.label), ...firms.flatMap((firm) => firm.stages)])]

  const remove = (): void => {
    if (!person) return
    void write.run(async (data, { drop }) => {
      await data.remove('investor_contacts', person.row.id)
      drop('investor_contacts', person.row.id)
    }).then((ok) => {
      if (!ok) return
      setDeleting(false)
      reload()
      showToast({ title: t('faWorkbench:g.inv.deleted') })
      goBack()
    })
  }

  if (!rows) return <div className="fa-fu-body"><p className="fa-empty">{t('faWorkbench:content.loading')}</p></div>
  if (!person) return <div className="fa-fu-body"><p className="fa-empty">{t('faWorkbench:archive.missing')}</p></div>

  return (
    <div className="fa-fu-shell">
      <FaObjectHeader
        onBack={goBack}
        face={<FaGram name={person.name} />}
        name={person.name}
        meta={(
          <>
            <span className="fa-fu-pill">{t('faWorkbench:archive.personTag')}</span>
            {person.title ? <span className="fa-fu-muted">{[person.title, person.firm?.name ?? ''].filter(Boolean).join(' · ')}</span> : null}
            {person.stages.length ? <span className="fa-fu-pill fa-fu-pill-line">{person.stages.join('、')}</span> : null}
          </>
        )}
        actions={(
          <>
            <FaButton size="sm" onClick={() => { setEditing(true) }}>{t('faWorkbench:obj.edit')}</FaButton>
            {canDelete ? <FaButton size="sm" variant="ghost" onClick={() => { setDeleting(true) }}>{t('faWorkbench:content.delete')}</FaButton> : null}
          </>
        )}
      />

      <div ref={scrollRef} className="fa-fu-body" data-stage-scroll>
        <section className="fa-fu-sec">
          <div className="fa-fu-head"><h3>{t('faWorkbench:archive.contact')}</h3></div>
          <div className="fa-fu-sheet">
            <FaKv rows={([
              ['phone', t('faWorkbench:g.inv.phone'), person.phone],
              ['wechat', t('faWorkbench:g.inv.wechat'), person.wechat],
              ['email', t('faWorkbench:g.inv.email'), person.email],
            ] as const).map(([key, label, value]) => [
              label,
              value
                ? (
                  <span className="fa-fu-masked">
                    <span className={shown.has(key) ? 'fa-fu-shown' : 'fa-fu-dots'}>{shown.has(key) ? value : maskContacts(value)}</span>
                    {shown.has(key) ? (
                      <FaLink onClick={() => { setShown((current) => new Set([...current].filter((one) => one !== key))) }}>{t('faWorkbench:archive.hide')}</FaLink>
                    ) : (
                      <button type="button" className="fa-fu-show" onClick={() => { setShown((current) => new Set(current).add(key)) }}>{t('faWorkbench:archive.show')}</button>
                    )}
                  </span>
                )
                : <FaDash />,
            ])} />
          </div>
        </section>

        <section className="fa-fu-sec">
          <div className="fa-fu-head"><h3>{t('faWorkbench:archive.info')}</h3></div>
          <div className="fa-fu-sheet">
            <FaKv rows={[
              [t('faWorkbench:g.inv.person.firm'), person.firm ? (
                <button type="button" className="fa-fu-link" onClick={() => { if (person.firm?.row.room_id) openInstitution(person.firm.row.room_id) }}>{person.firm.name}</button>
              ) : <FaDash />],
              [t('faWorkbench:g.inv.stage'), person.stages.join('、')],
              [t('faWorkbench:g.inv.track'), person.tracks.join('、')],
              [t('faWorkbench:g.inv.person.past'), person.past],
              [t('faWorkbench:g.inv.notes'), person.note],
              [t('faWorkbench:g.inv.person.education'), person.education],
              [t('faWorkbench:g.inv.person.work'), person.work],
              [t('faWorkbench:g.inv.person.preference'), person.preference],
            ]} />
          </div>
        </section>
      </div>

      <FaDrawer open={editing} title={t('faWorkbench:g.common.edit')} subtitle={person.name} onClose={() => { setEditing(false) }}>
        <PersonForm
          existing={person.row}
          initial={personDraftOf(person, FA_PERSON_TITLES[2] ?? '')}
          firms={firms}
          names={peopleOf(rows, firms).map((entry) => ({ key: entry.key, name: entry.name, en: entry.en }))}
          stageOptions={stages}
          trackOptions={trackOptions}
          onCancel={() => { setEditing(false) }}
          onSaved={() => { setEditing(false); reload(); showToast({ title: t('faWorkbench:common.saved') }) }}
        />
      </FaDrawer>

      <FaDrawer
        open={deleting}
        title={t('faWorkbench:archive.deleteTitle')}
        subtitle={person.name}
        onClose={() => { setDeleting(false) }}
        footer={(
          <div className="fa-drawer-formfoot">
            <p>{t('faWorkbench:g.inv.deleteConfirm')}</p>
            <div className="fa-drawer-formacts">
              <span className="fa-cx-spacer" />
              <button type="button" className="fa-drawer-btn" onClick={() => { setDeleting(false) }}>{t('faWorkbench:content.cancel')}</button>
              <button type="button" className="fa-drawer-btn fa-drawer-btn-danger" disabled={write.busy} onClick={remove}>{t('faWorkbench:content.delete')}</button>
            </div>
          </div>
        )}
      >
        {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      </FaDrawer>
    </div>
  )
}

const maskContacts = (value: string): string => maskContact(value)