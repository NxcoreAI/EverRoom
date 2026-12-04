/**
 * 资料页的“团队与基础档案”：照原型（2026-12-04 用户给的 fa.html）。
 * 左栏是项目团队与来源（负责人、团队成员、内部引荐），右栏是公司与创始人（公司全称、创始人、办公地址），
 * 最上面一行是项目标识（简称、标志、代号）。点“编辑”打开一个轻面板，改负责人和团队成员；其余的值在行里直接改。
 *
 * 原型里分“阅读态 / 编辑态”；这里保留了那个样子：轻面板只管负责人和团队成员两样（原型也只放这两样），
 * 其余字段和以前一样，点开即改。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaProfile } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { isPerson, optionsOf, personKey, personName, useFaLibrary, useFaWrite } from './FaLibrary'
import { faLogoUrl } from '../roster'
import { useFaWorkbench } from '../FaWorkbenchContext'
import { FaFace } from '../avatar'
import {
  FaButton,
  FaCxError,
  FaCxSub,
  FaFieldRow,
  FaInline,
  FaLink,
  FaSelect,
} from './atoms'
import { PeopleSelect } from './PeopleSelect'

export function TeamSection({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const { rows, apply } = useFaLibrary()
  const write = useFaWrite()
  const { renameProject } = useFaWorkbench()
  const [editing, setEditing] = useState(false)
  const deal = project.deal
  const options = optionsOf(rows)
  // 新项目补行时网关只写一部分列，数组和映射字段可能是 null 或缺失：按空值读，别让这一段把整页带崩。
  const teamMembers = Array.isArray(deal.team_members) ? deal.team_members : []
  const teamRoles = deal.team_member_roles && typeof deal.team_member_roles === 'object' ? deal.team_member_roles : {}
  // 负责人、内部来源、团队：线上库没填的人记成一位字符 N，在这里当作没填
  const source = isPerson(deal.internal_source) ? deal.internal_source : ''
  const owner = isPerson(deal.deal_owner) ? deal.deal_owner : ''
  const team = teamMembers.filter(isPerson)
  // 编辑面板里草拟的两样，点“保存更改”才写。
  const [draftOwner, setDraftOwner] = useState(owner)
  const [draftTeam, setDraftTeam] = useState(team.join('、'))

  const saveDeal = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields as never)
    rowsApi.apply('deals', saved)
  })

  /* 换头像：选一张图存进本地文件库，再推到云端；项目的头像路径改成云端值，所有客户端共用。 */
  const [logoBusy, setLogoBusy] = useState(false)
  const [logoError, setLogoError] = useState<string | null>(null)
  const changeLogo = async (): Promise<void> => {
    const files = window.nxcore?.files
    const sync = window.nxcore?.faSync
    if (!files || !sync?.replaceDealLogo) {
      setLogoError(t('faWorkbench:content.unavailable'))
      return
    }
    setLogoError(null)
    setLogoBusy(true)
    try {
      const outcome = await files.pickAndImport({ roomId: project.roomId, extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] })
      const picked = outcome.find((item) => item.fileId)
      if (!picked?.fileId) {
        const skipped = outcome.find((item) => item.error ?? item.skippedReason)
        if (skipped) setLogoError(skipped.error ?? String(skipped.skippedReason))
        return
      }
      const result = await sync.replaceDealLogo(deal.id, picked.fileId)
      /* 云端已改好：界面上马上用云端路径，不用等下一轮同步。 */
      apply('deals', { ...deal, logo_url: result.objectKey })
    } catch (error) {
      setLogoError(error instanceof Error ? error.message : String(error))
    } finally {
      setLogoBusy(false)
    }
  }

  const openEdit = () => {
    setDraftOwner(owner)
    setDraftTeam(team.join('、'))
    setEditing(true)
  }
  const saveEdit = () => {
    const parts = draftTeam.split(/[、,，\s·]+/u).filter(Boolean)
    // 名单里能找到的人存编号，找不到的（手写的名字）原样留着：和以前一样，不偷偷丢掉。
    const ids = parts.map((part) => {
      const profile = rows?.profiles.find((one) => personName(rows, personKey(one), t) === part)
      return profile ? personKey(profile) : part
    })
    const roles = Object.fromEntries(ids.map((id) => [id, teamRoles[id] ?? t('faWorkbench:prof.member')]))
    void saveDeal({ deal_owner: draftOwner || null, team_members: ids, team_member_roles: roles })
    setEditing(false)
  }

  const openPeople = (rows?.profiles ?? []).filter((profile: FaProfile) => profile.in_directory !== false)

  return (
    <section className="fa-cx fa-doc-sec" aria-label={t('faWorkbench:res.teamTitle')}>
      <div className="fa-doc-head">
        <h2 className="fa-doc-title">{t('faWorkbench:res.teamTitle')}</h2>
        {editing ? null : <button type="button" className="fa-doc-textlink" onClick={openEdit}>{t('faWorkbench:res.edit')}</button>}
      </div>

      {/* 项目标识：简称、标志、代号。原型放在页顶的标题下面；这里是同一组数据的编辑入口。 */}
      <div className="fa-sheet fa-cx-fgroup fa-doc-group">
        <FaFieldRow name={t('faWorkbench:prof.code')}>
          <FaInline label={t('faWorkbench:prof.code')} value={deal.project_code ?? ''} onSave={(value) => { void saveDeal({ project_code: value || null }) }} />
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:prof.logo')}>
          <span className="fa-cx-is-logo">
            {/* 头像存云端，所有客户端共用；点它换一张。没有时是名字的缩写。 */}
            <button
              type="button"
              className="fa-cx-logo-btn"
              title={t('faWorkbench:prof.logoChange')}
              aria-label={t('faWorkbench:prof.logoChange')}
              disabled={logoBusy}
              onClick={() => { void changeLogo() }}
            >
              <FaFace who={{ roomId: deal.room_id, name: deal.short_name, logo: faLogoUrl(deal.logo_url) }} mood="calm" />
            </button>
            {logoBusy ? <FaCxSub>{t('faWorkbench:prof.logoSaving')}</FaCxSub> : null}
          </span>
        </FaFieldRow>
      </div>

      <div className="fa-doc-archive">
        <div className="fa-doc-archive-col">
          <div className="fa-doc-archive-k">{t('faWorkbench:res.teamSource')}</div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.owner')}</span>
            <span className="fa-doc-archive-nv">{personName(rows, owner, t) || '—'}</span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:res.teamMembers', { n: team.length })}</span>
            <span className="fa-doc-archive-nv">{team.length ? team.map((id) => personName(rows, id, t)).join(' · ') : '—'}</span>
          </div>
          <div className="fa-doc-archive-row">
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.internal')}</span>
            <span className="fa-doc-archive-nv">{personName(rows, source, t) || '—'}</span>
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
            <span className="fa-doc-archive-nk">{t('faWorkbench:prof.address')}</span>
            <span className="fa-doc-archive-nv">
              <FaInline label={t('faWorkbench:prof.address')} value={deal.company_address} onSave={(value) => { void saveDeal({ company_address: value }) }} />
            </span>
          </div>
        </div>
      </div>
      <div className="fa-doc-archive-extra">
        <FaFieldRow name={t('faWorkbench:prof.shortName')}>
          <FaInline
            label={t('faWorkbench:prof.shortName')}
            value={deal.short_name}
            onSave={async (value) => {
              if (!value || value === deal.short_name) return
              const ok = await saveDeal({ short_name: value })
              if (ok) await renameProject(deal.room_id, value)
            }}
          />
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:prof.founderPhone')}>
          <FaInline label={t('faWorkbench:prof.founderPhone')} value={deal.founder_contact ?? ''} onSave={(value) => { void saveDeal({ founder_contact: value || null }) }} />
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:prof.round')}>
          <FaInline
            label={t('faWorkbench:prof.round')}
            value={deal.funding_round ?? ''}
            kind="select"
            options={['', ...(options.funding_round ?? [])]}
            onSave={(value) => { void saveDeal({ funding_round: value || null }) }}
          />
        </FaFieldRow>
        <FaFieldRow name={t('faWorkbench:prof.fundingAmount')}>
          <FaInline label={t('faWorkbench:prof.fundingAmount')} value={deal.funding_amount ?? ''} onSave={(value) => { void saveDeal({ funding_amount: value || null }) }} />
        </FaFieldRow>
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

      {/* 团队成员逐个移除、加一位同事：编辑面板里改，档案行只显示名字 */}
      {editing ? <div className="fa-doc-team-members">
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
      </div> : null}

      {logoError ? <FaCxError>{logoError}</FaCxError> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </section>
  )
}