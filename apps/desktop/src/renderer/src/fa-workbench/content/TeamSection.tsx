/**
 * 资料页的“团队与基础档案”（2026-12-14 改版）：
 * 统一为一张双栏白卡，彻底消除原先三层不同边框盒子堆叠的问题：
 * - 左栏：项目团队与来源（负责人胶囊、团队成员胶囊、内部引荐、项目简称）；
 * - 右栏：公司与创始人（公司全称、创始人、创始人电话、办公地址）。
 * 点“编辑”展开轻量编辑条管理负责人与团队成员，其余字段全部行内直改。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaProfile } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { isPerson, personKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { useFaWorkbench } from '../FaWorkbenchContext'
import {
  FaButton,
  FaCxError,
  FaInline,
  FaLink,
  FaSelect,
} from './atoms'
import { PeopleSelect } from './PeopleSelect'

export function TeamSection({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const write = useFaWrite()
  const { renameProject } = useFaWorkbench()
  const [editing, setEditing] = useState(false)
  const deal = project.deal
  const teamMembers = Array.isArray(deal.team_members) ? deal.team_members : []
  const teamRoles = deal.team_member_roles && typeof deal.team_member_roles === 'object' ? deal.team_member_roles : {}
  const source = isPerson(deal.internal_source) ? deal.internal_source : ''
  const owner = isPerson(deal.deal_owner) ? deal.deal_owner : ''
  const team = teamMembers.filter(isPerson)
  const [draftOwner, setDraftOwner] = useState(owner)
  const [draftTeam, setDraftTeam] = useState(team.join('、'))

  const saveDeal = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields as never)
    rowsApi.apply('deals', saved)
  })

  const openEdit = () => {
    setDraftOwner(owner)
    setDraftTeam(team.join('、'))
    setEditing(true)
  }
  const saveEdit = () => {
    const parts = draftTeam.split(/[、,，\s·]+/u).filter(Boolean)
    const ids = parts.map((part) => {
      const profile = rows?.profiles.find((one) => personName(rows, personKey(one), t) === part)
      return profile ? personKey(profile) : part
    })
    const roles = Object.fromEntries(ids.map((id) => [id, teamRoles[id] ?? t('faWorkbench:prof.member')]))
    void saveDeal({ deal_owner: draftOwner || null, team_members: ids, team_member_roles: roles })
    setEditing(false)
  }

  const openPeople = (rows?.profiles ?? []).filter((profile: FaProfile) => profile.in_directory !== false)
  const ownerLabel = personName(rows, owner, t)
  const sourceLabel = personName(rows, source, t)

  return (
    <section className="fa-cx fa-doc-sec" aria-label={t('faWorkbench:res.teamTitle')}>
      <div className="fa-doc-head">
        <h2 className="fa-doc-title">{t('faWorkbench:res.teamTitle')}</h2>
        {editing ? null : <button type="button" className="fa-doc-textlink" onClick={openEdit}>{t('faWorkbench:res.edit')}</button>}
      </div>

      <div className="fa-doc-archive">
        <div className="fa-doc-archive-col">
          <div className="fa-doc-archive-k">{t('faWorkbench:res.teamSource')}</div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.owner')}</span>
            <span className="fa-doc-archive-nv">
              {ownerLabel ? (
                <span className="fa-doc-pchip is-lead">
                  <span className="fa-doc-pava" aria-hidden="true">{ownerLabel.slice(0, 1)}</span>
                  <span>{ownerLabel}</span>
                </span>
              ) : '—'}
            </span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:res.teamMembers', { n: team.length })}</span>
            <span className="fa-doc-archive-nv">
              {team.length ? (
                <span className="fa-doc-chips">
                  {team.map((id) => {
                    const name = personName(rows, id, t)
                    return (
                      <span key={id} className="fa-doc-pchip">
                        <span className="fa-doc-pava" aria-hidden="true">{name.slice(0, 1)}</span>
                        <span>{name}</span>
                      </span>
                    )
                  })}
                </span>
              ) : '—'}
            </span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.internal')}</span>
            <span className="fa-doc-archive-nv">{sourceLabel || '—'}</span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.shortName')}</span>
            <span className="fa-doc-archive-nv">
              <FaInline
                label={t('faWorkbench:prof.shortName')}
                value={deal.short_name}
                onSave={async (value) => {
                  if (!value || value === deal.short_name) return
                  const ok = await saveDeal({ short_name: value })
                  if (ok) await renameProject(deal.room_id, value)
                }}
              />
            </span>
          </div>
        </div>

        <div className="fa-doc-archive-col">
          <div className="fa-doc-archive-k">{t('faWorkbench:res.companyFounder')}</div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.fullName')}</span>
            <span className="fa-doc-archive-nv">
              <FaInline label={t('faWorkbench:prof.fullName')} value={deal.company_full_name ?? ''} onSave={(value) => { void saveDeal({ company_full_name: value || null }) }} />
            </span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.founder')}</span>
            <span className="fa-doc-archive-nv">
              <FaInline label={t('faWorkbench:prof.founderName')} value={deal.founder ?? ''} onSave={(value) => { void saveDeal({ founder: value || null }) }} />
            </span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.founderPhone')}</span>
            <span className="fa-doc-archive-nv num-tabular">
              <FaInline label={t('faWorkbench:prof.founderPhone')} value={deal.founder_contact ?? ''} onSave={(value) => { void saveDeal({ founder_contact: value || null }) }} />
            </span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.address')}</span>
            <span className="fa-doc-archive-nv">
              <FaInline label={t('faWorkbench:prof.address')} value={deal.company_address} onSave={(value) => { void saveDeal({ company_address: value }) }} />
            </span>
          </div>
        </div>
      </div>

      {editing ? (
        <div className="fa-doc-team-edit">
          <div className="fa-doc-team-edit-row">
            <label className="fa-doc-team-edit-cell">
              <span>{t('faWorkbench:prof.owner')}</span>
              <FaSelect aria-label={t('faWorkbench:prof.owner')} value={draftOwner} onChange={(event) => { setDraftOwner(event.currentTarget.value) }}>
                <option value="">—</option>
                {openPeople.map((profile) => <option key={profile.id} value={personKey(profile)}>{personName(rows, personKey(profile), t)}</option>)}
              </FaSelect>
            </label>
            <label className="fa-doc-team-edit-cell">
              <span>{t('faWorkbench:res.teamMembersInput')}</span>
              <input className="fa-cx-inp" value={draftTeam} onChange={(event) => { setDraftTeam(event.currentTarget.value) }} />
            </label>
          </div>
          <div className="fa-doc-team-edit-acts">
            <button type="button" className="fa-doc-textlink" onClick={() => { setEditing(false) }}>{t('faWorkbench:content.cancel')}</button>
            <FaButton size="sm" variant="primary" onClick={saveEdit}>{t('faWorkbench:res.saveChanges')}</FaButton>
          </div>
        </div>
      ) : null}

      {editing ? (
        <div className="fa-doc-team-members">
          {team.map((member) => (
            <span key={member} className="fa-doc-member">
              <span>{personName(rows, member, t)}</span>
              <FaLink danger onClick={() => {
                void saveDeal({
                  team_members: teamMembers.filter((id) => id !== member),
                  team_member_roles: Object.fromEntries(Object.entries(teamRoles).filter(([id]) => id !== member)),
                })
              }}>{t('faWorkbench:content.delete')}</FaLink>
            </span>
          ))}
          {(() => {
            const taken = [owner, ...team]
            const rest = openPeople.filter((profile) => !taken.includes(personKey(profile)))
            return rest.length ? (
              <PeopleSelect
                rows={rows}
                value=""
                label={t('faWorkbench:prof.addMember')}
                exclude={taken}
                onPick={(id) => { void saveDeal({ team_members: [...team, id], team_member_roles: { ...teamRoles, [id]: t('faWorkbench:prof.member') } }) }}
              />
            ) : null
          })()}
        </div>
      ) : null}

      {write.error ? <div className="fa-doc-body"><FaCxError>{write.error.message}</FaCxError></div> : null}
    </section>
  )
}
