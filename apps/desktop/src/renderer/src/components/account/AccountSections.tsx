/**
 * 账号区里的小组件：每一项只负责自己那一块，账号区只摆顺序。
 * 团队一组：团队名、我的角色、在职人数、席位、套餐；管理员多一个「管理团队」，在应用里管，不跳管理端。
 */
import { useEffect, type ReactNode } from 'react'
import { Building2, ChevronRight, LoaderCircle, LogOut, RefreshCw, ShieldAlert, Smartphone, Users, WalletCards } from 'lucide-react'

import type { CloudAccountStatus, CloudDevice, AiGatewayStatus } from '../../../../shared/sources'
import type { FaTeamRole } from '../../../../shared/fa-team'
import { useLocale } from '@/i18n/LocaleContext'
import { ChangePasswordPanel } from '../settings/ChangePasswordPanel'
import './AccountPanel.css'

type Team = NonNullable<CloudAccountStatus['team']>

/** 一处数据：名字 + 值，可选一条注。 */
function Stat(props: { label: string; value: string; hint?: string; tone?: 'warn' | 'bad' }) {
  return (
    <div className="account-stat" data-tone={props.tone}>
      <span>{props.label}</span>
      <strong>{props.value}</strong>
      {props.hint ? <small>{props.hint}</small> : null}
    </div>
  )
}

const roleLabel = (role: FaTeamRole, t: (key: string) => string): string =>
  role === 'super_admin' ? t('surface:settings.teamRoleSuperAdmin') : role === 'admin' ? t('surface:settings.teamRoleAdmin') : t('surface:settings.teamRoleUser')

/** 套餐状态：已过期、今天到期、30 天内到期、正常。两端同一口径：按整天算。 */
export function planStateOf(planEnd: string | null): 'none' | 'ok' | 'soon' | 'today' | 'expired' {
  if (!planEnd) return 'none'
  const end = new Date(planEnd).getTime()
  if (!Number.isFinite(end)) return 'none'
  const startOf = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate())
  const days = Math.round((startOf(new Date(end)) - startOf(new Date())) / 86_400_000)
  if (days < 0) return 'expired'
  if (days === 0) return 'today'
  if (days < 30) return 'soon'
  return 'ok'
}

/** 账号区顶上一行：头像、名字、身份、退出。 */
export function AccountIdentity(props: {
  name: string
  detail: string | null
  busy: boolean
  onRefresh: () => void
  onLogout: () => void
}) {
  const { t } = useLocale()
  return (
    <div className="account-identity">
      <span className="account-avatar" aria-hidden="true">{props.name.slice(0, 1).toUpperCase()}</span>
      <div className="account-who">
        <strong>{props.name}</strong>
        {props.detail ? <span>{props.detail}</span> : null}
      </div>
      <button type="button" className="account-icon-button" aria-label={t('surface:settings.refreshAccountAndQuota')} title={t('surface:settings.refreshAccountAndQuota')} disabled={props.busy} onClick={props.onRefresh}>
        <RefreshCw aria-hidden="true" />
      </button>
      <button type="button" className="account-secondary" disabled={props.busy} onClick={props.onLogout}>
        <LogOut aria-hidden="true" />
        {t('surface:settings.signOut')}
      </button>
    </div>
  )
}

/** 团队一条：团队名、角色、人数、席位、套餐。管理员和超管多一个「管理团队」。 */
export function AccountTeamRow(props: {
  team: Team
  onManage: () => void
}) {
  const { t } = useLocale()
  const state = planStateOf(props.team.planEnd)
  const canManage = props.team.role !== 'user'
  const seats = props.team.seatLimit === null ? t('surface:settings.teamSeatsUnlimited') : t('surface:settings.teamSeats', { used: String(props.team.activeCount), limit: String(props.team.seatLimit) })
  const plan = props.team.planName
    ? `${props.team.planName}${state === 'none' ? '' : ` · ${new Date(props.team.planEnd ?? '').toLocaleDateString()}`}`
    : t('surface:settings.teamPlanUnlimited')

  return (
    <section className="account-row account-row-team" aria-label={t('surface:settings.teamTitle')}>
      <span className="account-row-icon"><Building2 aria-hidden="true" /></span>
      <div className="account-row-body">
        <div className="account-row-headline">
          <strong>{props.team.name}</strong>
          <span>{roleLabel(props.team.role, t)}</span>
        </div>
        <div className="account-row-meta">
          <span>{t('surface:settings.teamActiveMembers', { count: props.team.activeCount })}</span>
          <span>{seats}</span>
          <span data-plan-state={state}>{plan}</span>
        </div>
        {state === 'expired' ? <small className="account-warn">{t('surface:settings.teamPlanExpired')}</small> : null}
        {state === 'today' ? <small className="account-warn">{t('surface:settings.teamPlanToday')}</small> : null}
        {state === 'soon' ? <small className="account-warn">{t('surface:settings.teamPlanExpiringSoon')}</small> : null}
      </div>
      {canManage ? (
        <button type="button" className="account-secondary account-team-manage" onClick={props.onManage}>
          <Users aria-hidden="true" />
          {t('surface:settings.teamManage')}
          <ChevronRight aria-hidden="true" />
        </button>
      ) : null}
    </section>
  )
}

/** 用量：转写时长，配了模型中转时再加一条模型额度。 */
export function AccountUsage(props: {
  subscription: NonNullable<CloudAccountStatus['subscription']>
  relay: AiGatewayStatus | null
  formatMinutes: (seconds: number) => string
  formatUsd: (value: number) => string
}) {
  const { t } = useLocale()
  const s = props.subscription
  const percent = s.quotaSeconds > 0 ? Math.min(100, Math.max(0, ((s.quotaSeconds - s.remainingSeconds) / s.quotaSeconds) * 100)) : 0
  return (
    <section className="account-row account-usage" aria-label={t('surface:settings.currentPlan')}>
      <span className="account-row-icon"><WalletCards aria-hidden="true" /></span>
      <div className="account-row-body">
        <div className="account-row-headline">
          <strong>{t('surface:settings.transcriptionRemaining')}</strong>
          <span>{props.formatMinutes(s.remainingSeconds)}</span>
        </div>
        <div className="account-meter" aria-hidden="true"><i style={{ width: `${String(percent)}%` }} /></div>
        <div className="account-row-meta">
          <span>{t('surface:settings.usedUsedTotalTotal', { used: props.formatMinutes(s.usedSeconds), total: props.formatMinutes(s.quotaSeconds) })}</span>
          {props.relay?.configured && props.relay.llmCredits ? (
            <span>{t('surface:settings.llmRemaining')} {props.formatUsd(props.relay.remainingCredits)}</span>
          ) : null}
        </div>
      </div>
    </section>
  )
}

/** 设备：一行一台，本机标出来。 */
export function AccountDevices(props: { devices: CloudDevice[]; currentId: string | null; lastSeen: (device: CloudDevice) => string }) {
  const { t } = useLocale()
  return (
    <details className="account-fold">
      <summary>
        <span>{t('surface:settings.connectedDevices')}</span>
        <small>{t('surface:settings.countDevicesCanSyncPrivateData', { count: props.devices.length })}</small>
      </summary>
      <div className="account-fold-body">
        {props.devices.length === 0 ? <p className="account-muted">{t('surface:settings.noConnectedDevicesFound')}</p> : null}
        {props.devices.map((device) => (
          <div key={device.id} className="account-device">
            <span aria-hidden="true">{device.platform.toLowerCase().includes('ios') ? <Smartphone /> : <LaptopIcon />}</span>
            <strong>{device.name || device.platform}</strong>
            <small>
              {device.id === props.currentId ? `${t('surface:settings.thisDevice')} · ` : ''}
              {props.lastSeen(device)}
            </small>
          </div>
        ))}
      </div>
    </details>
  )
}

function LaptopIcon() {
  return <span className="account-laptop" aria-hidden="true" />
}

/** 设备准入：额度满了，选一台下线。 */
export function AccountAdmission(props: {
  admission: NonNullable<CloudAccountStatus['admission']>
  busy: boolean
  onReplace: (deviceId: string) => void
}) {
  const { t } = useLocale()
  return (
    <div className="account-admission" role="alert">
      <div className="account-admission-head">
        <ShieldAlert aria-hidden="true" />
        <div>
          <strong>{t('surface:qrLogin.deviceLimitTitle', { maxDevices: props.admission.maxDevices })}</strong>
          <small>{t('surface:qrLogin.deviceLimitDescription')}</small>
        </div>
      </div>
      <div className="account-admission-list">
        {props.admission.devices.map((device) => (
          <button key={device.id} type="button" className="account-admission-device" disabled={props.busy} onClick={() => props.onReplace(device.id)}>
            <span>
              <strong>{device.name}</strong>
              <small>{device.platform}{device.appVersion ? ` · ${device.appVersion}` : ''}</small>
            </span>
            <em>{t('surface:qrLogin.replaceDevice')}</em>
          </button>
        ))}
      </div>
    </div>
  )
}

/** 改密码一行：默认收起。 */
export function AccountSecurity(props: { onChanged: (status: CloudAccountStatus) => void }) {
  const { t } = useLocale()
  return (
    <details className="account-fold">
      <summary>
        <span>{t('surface:settings.accountSecurity')}</span>
      </summary>
      <div className="account-fold-body">
        <ChangePasswordPanel onChanged={props.onChanged} />
      </div>
    </details>
  )
}

export function AccountLoading() {
  const { t } = useLocale()
  return <p className="account-loading"><LoaderCircle className="spin" aria-hidden="true" />{t('surface:settings.checking')}</p>
}

/** 折叠一行：标题和一句数据，点开看里面。 */
export function AccountFoldRow(props: { title: string; hint?: string; children: ReactNode }) {
  return (
    <details className="account-fold">
      <summary>
        <span>{props.title}</span>
        {props.hint ? <small>{props.hint}</small> : null}
      </summary>
      <div className="account-fold-body">{props.children}</div>
    </details>
  )
}

/** 每 30 秒刷新一次设备在线状态，账号区打开才有意义。 */
export function useDevicePoll(enabled: boolean, load: () => Promise<void>): void {
  useEffect(() => {
    if (!enabled) return
    const timer = setInterval(() => { void load() }, 30_000)
    return () => clearInterval(timer)
  }, [enabled, load])
}
