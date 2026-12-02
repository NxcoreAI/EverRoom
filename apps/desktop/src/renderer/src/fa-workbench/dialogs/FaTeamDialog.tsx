/**
 * 团队管理窗口：管理员在应用里管本团队的成员，不跳管理端。
 * 一个 SaaS 对应多个团队，这里只能看到和操作登录人所在的团队。
 *
 * 权限按云端返回的角色走：普通成员看不到这个入口；管理员能邀请普通成员、改档案；
 * 超级管理员还能改角色、办理离职和恢复。规则由服务端再判一次，这里只是不给不该点的按钮。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { LoaderCircle, Plus, RefreshCw, Search, UserCheck, UserMinus } from 'lucide-react'

import type { FaTeamMember, FaTeamRole } from '../../../../shared/fa-team'
import { useLocale } from '@/i18n/LocaleContext'
import { FaDialog } from './FaDialog'
import './FaTeamDialog.css'

const ROLE_ORDER: FaTeamRole[] = ['super_admin', 'admin', 'user']

type Tab = 'active' | 'offboarded'

export function FaTeamDialog({ open, onOpenChange, role, selfUserId }: { open: boolean; onOpenChange: (open: boolean) => void; role: FaTeamRole; selfUserId?: string | null }) {
  const { t } = useLocale()
  const api = window.nxcore?.faTeam
  const [members, setMembers] = useState<FaTeamMember[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('active')
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [offboardTarget, setOffboardTarget] = useState<FaTeamMember | null>(null)

  const canManageRoles = role === 'super_admin'
  const canInvite = role === 'admin' || role === 'super_admin'

  const load = useCallback(async () => {
    if (!api) return
    setLoading(true)
    try {
      setMembers(await api.members())
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    if (open && members === null) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (members ?? [])
      .filter((member) => (tab === 'active' ? member.offboardedAt === null : member.offboardedAt !== null))
      .filter((member) => !q || [member.chineseName, member.englishName, member.email ?? '', member.title].some((value) => value.toLowerCase().includes(q)))
      .sort((a, b) => ROLE_ORDER.indexOf(a.role ?? 'user') - ROLE_ORDER.indexOf(b.role ?? 'user'))
  }, [members, query, tab])

  const applyMember = (next: FaTeamMember): void => {
    setMembers((current) => current?.map((member) => (member.userId === next.userId ? next : member)) ?? [next])
  }

  const run = async (userId: string, step: () => Promise<FaTeamMember>) => {
    setBusyId(userId)
    setError(null)
    try {
      applyMember(await step())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyId(null)
    }
  }

  if (!api) return null

  return (
    <FaDialog open={open} onOpenChange={onOpenChange} className="fa-dlg-team" title={t('faWorkbench:team.title')}>
      <div className="fa-team">
        <header className="fa-team-head">
          <div>
            <h2>{t('faWorkbench:team.title')}</h2>
            <span className="fa-team-count">
              {members ? t('faWorkbench:team.count', { active: members.filter((m) => m.offboardedAt === null).length, total: members.length }) : ''}
            </span>
          </div>
          <div className="fa-team-head-actions">
            <button type="button" className="fa-team-icon-button" aria-label={t('faWorkbench:team.refresh')} title={t('faWorkbench:team.refresh')} disabled={loading} onClick={() => void load()}>
              <RefreshCw className={loading ? 'spin' : undefined} aria-hidden="true" />
            </button>
            {canInvite ? (
              <button type="button" className="fa-team-primary" onClick={() => setInviteOpen(true)}>
                <Plus aria-hidden="true" />
                {t('faWorkbench:team.invite')}
              </button>
            ) : null}
          </div>
        </header>

        <div className="fa-team-toolbar">
          <div className="fa-team-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'active'} data-active={tab === 'active'} onClick={() => setTab('active')}>
              {t('faWorkbench:team.tabActive')}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'offboarded'} data-active={tab === 'offboarded'} onClick={() => setTab('offboarded')}>
              {t('faWorkbench:team.tabOffboarded')}
            </button>
          </div>
          <label className="fa-team-search">
            <Search aria-hidden="true" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('faWorkbench:team.search')} aria-label={t('faWorkbench:team.search')} />
          </label>
        </div>

        {error ? <p className="fa-team-error" role="alert">{error}</p> : null}

        {inviteOpen && canInvite ? (
          <InviteForm
            canAssignRole={canManageRoles}
            onCancel={() => setInviteOpen(false)}
            onSubmit={async (input) => {
              const created = await api.invite(input)
              setMembers((current) => [...(current ?? []), created])
              setInviteOpen(false)
            }}
          />
        ) : null}

        {members === null && loading ? (
          <p className="fa-team-empty"><LoaderCircle className="spin" aria-hidden="true" />{t('faWorkbench:team.loading')}</p>
        ) : visible.length === 0 ? (
          <p className="fa-team-empty">{t(tab === 'active' ? 'faWorkbench:team.emptyActive' : 'faWorkbench:team.emptyOffboarded')}</p>
        ) : (
          <ul className="fa-team-list">
            {visible.map((member) => (
              <li key={member.userId} className="fa-team-row" data-self={String(member.userId === selfUserId)}>
                <span className="fa-team-avatar" aria-hidden="true">{(member.chineseName || member.englishName || member.email || '?').slice(0, 1).toUpperCase()}</span>
                <div className="fa-team-identity">
                  <strong>{displayName(member)}</strong>
                  <span>{[member.email, member.title].filter(Boolean).join(' · ')}</span>
                </div>

                {tab === 'active' ? (
                  <div className="fa-team-controls">
                    {canManageRoles && member.userId !== selfUserId ? (
                      <select
                        aria-label={t('faWorkbench:team.roleOf', { name: displayName(member) })}
                        value={member.role ?? 'user'}
                        disabled={busyId === member.userId}
                        onChange={(event) => void run(member.userId, () => api.changeRole(member.userId, event.target.value as 'admin' | 'user'))}
                      >
                        <option value="user">{t('faWorkbench:team.roleUser')}</option>
                        <option value="admin">{t('faWorkbench:team.roleAdmin')}</option>
                      </select>
                    ) : (
                      <span className="fa-team-role">{t(roleLabelKey(member.role))}</span>
                    )}
                    {member.mustChangePassword ? <span className="fa-team-badge">{t('faWorkbench:team.initialPassword')}</span> : null}
                    {canManageRoles && member.userId !== selfUserId ? (
                      <button type="button" className="fa-team-icon-button" aria-label={t('faWorkbench:team.offboardOf', { name: displayName(member) })} title={t('faWorkbench:team.offboard')} disabled={busyId === member.userId} onClick={() => setOffboardTarget(member)}>
                        <UserMinus aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="fa-team-controls">
                    <span className="fa-team-meta">{member.offboardedAt ? t('faWorkbench:team.offboardedAt', { date: member.offboardedAt.slice(0, 10) }) : ''}</span>
                    {canManageRoles ? (
                      <button type="button" className="fa-team-secondary" disabled={busyId === member.userId} onClick={() => void run(member.userId, () => api.reactivate(member.userId))}>
                        <UserCheck aria-hidden="true" />
                        {t('faWorkbench:team.reactivate')}
                      </button>
                    ) : null}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {offboardTarget ? (
          <OffboardForm
            member={offboardTarget}
            onCancel={() => setOffboardTarget(null)}
            onSubmit={async (input) => {
              applyMember(await api.offboard(offboardTarget.userId, input))
              setOffboardTarget(null)
            }}
          />
        ) : null}
      </div>
    </FaDialog>
  )
}

const displayName = (member: FaTeamMember): string => member.chineseName || member.englishName || member.email || member.userId

const roleLabelKey = (role: FaTeamRole | null): string =>
  role === 'super_admin' ? 'faWorkbench:team.roleSuperAdmin' : role === 'admin' ? 'faWorkbench:team.roleAdmin' : 'faWorkbench:team.roleUser'

/** 邀请：直接建好账号，初始密码由管理员设好并交给本人。 */
function InviteForm(props: {
  canAssignRole: boolean
  onCancel: () => void
  onSubmit: (input: { email: string; password: string; chineseName?: string; englishName?: string; title?: string; role?: FaTeamRole }) => Promise<void>
}) {
  const { t } = useLocale()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [chineseName, setChineseName] = useState('')
  const [englishName, setEnglishName] = useState('')
  const [title, setTitle] = useState('')
  const [role, setRole] = useState<FaTeamRole>('user')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    if (!email.trim() || password.length < 8) {
      setError(t('faWorkbench:team.inviteRequired'))
      return
    }
    setPending(true)
    setError(null)
    try {
      await props.onSubmit({
        email: email.trim(), password,
        chineseName: chineseName.trim() || undefined,
        englishName: englishName.trim() || undefined,
        title: title.trim() || undefined,
        role,
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <form className="fa-team-form" onSubmit={(event) => { event.preventDefault(); void submit() }} aria-label={t('faWorkbench:team.invite')}>
      <div className="fa-team-form-grid">
        <label><span>{t('faWorkbench:team.fieldEmail')}</span><input type="email" value={email} autoComplete="off" onChange={(event) => setEmail(event.target.value)} disabled={pending} /></label>
        <label><span>{t('faWorkbench:team.fieldInitialPassword')}</span><input type="text" value={password} autoComplete="new-password" onChange={(event) => setPassword(event.target.value)} disabled={pending} /></label>
        <label><span>{t('faWorkbench:team.fieldChineseName')}</span><input value={chineseName} onChange={(event) => setChineseName(event.target.value)} disabled={pending} /></label>
        <label><span>{t('faWorkbench:team.fieldEnglishName')}</span><input value={englishName} onChange={(event) => setEnglishName(event.target.value)} disabled={pending} /></label>
        <label><span>{t('faWorkbench:team.fieldTitle')}</span><input value={title} onChange={(event) => setTitle(event.target.value)} disabled={pending} /></label>
        {props.canAssignRole ? (
          <label><span>{t('faWorkbench:team.fieldRole')}</span>
            <select value={role} onChange={(event) => setRole(event.target.value as FaTeamRole)} disabled={pending}>
              <option value="user">{t('faWorkbench:team.roleUser')}</option>
              <option value="admin">{t('faWorkbench:team.roleAdmin')}</option>
            </select>
          </label>
        ) : null}
      </div>
      {error ? <p className="fa-team-error" role="alert">{error}</p> : null}
      <div className="fa-team-form-actions">
        <button type="button" className="fa-team-secondary" onClick={props.onCancel} disabled={pending}>{t('surface:agentChat.cancel')}</button>
        <button type="submit" className="fa-team-primary" disabled={pending}>
          {pending ? <LoaderCircle className="spin" aria-hidden="true" /> : null}
          {t('faWorkbench:team.inviteSubmit')}
        </button>
      </div>
    </form>
  )
}

const REHIRE_OPTIONS = ['可以录用', '2年内不得录用', '5年内不得录用', '永不录用'] as const

/** 标记离职：写原因，定是否可以再次录用。 */
function OffboardForm(props: { member: FaTeamMember; onCancel: () => void; onSubmit: (input: { reason?: string; rehireEligibility?: string }) => Promise<void> }) {
  const { t } = useLocale()
  const [reason, setReason] = useState('')
  const [rehire, setRehire] = useState<string>(REHIRE_OPTIONS[0])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className="fa-team-form"
      aria-label={t('faWorkbench:team.offboard')}
      onSubmit={async (event) => {
        event.preventDefault()
        setPending(true)
        setError(null)
        try {
          await props.onSubmit({ reason: reason.trim() || undefined, rehireEligibility: rehire })
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setPending(false)
        }
      }}
    >
      <p className="fa-team-form-title">{t('faWorkbench:team.offboardOf', { name: displayName(props.member) })}</p>
      <div className="fa-team-form-grid">
        <label><span>{t('faWorkbench:team.fieldOffboardReason')}</span><input value={reason} onChange={(event) => setReason(event.target.value)} disabled={pending} /></label>
        <label><span>{t('faWorkbench:team.fieldRehire')}</span>
          <select value={rehire} onChange={(event) => setRehire(event.target.value)} disabled={pending}>
            {REHIRE_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
      </div>
      {error ? <p className="fa-team-error" role="alert">{error}</p> : null}
      <div className="fa-team-form-actions">
        <button type="button" className="fa-team-secondary" onClick={props.onCancel} disabled={pending}>{t('surface:agentChat.cancel')}</button>
        <button type="submit" className="fa-team-danger" disabled={pending}>
          {pending ? <LoaderCircle className="spin" aria-hidden="true" /> : null}
          {t('faWorkbench:team.offboard')}
        </button>
      </div>
    </form>
  )
}