/**
 * 账号区里的团队信息：团队名、我的角色、在职人数、套餐和席位。
 * 数据由主进程随账号状态带下来；读不到时整块不显示。
 * 管理员和超级管理员多一个入口，用系统浏览器打开管理端。
 */
import { ExternalLink, Users } from 'lucide-react'

import type { CloudAccountStatus } from '../../../../shared/sources'
import { useLocale } from '@/i18n/LocaleContext'
import './TeamInfoCard.css'

type Team = NonNullable<CloudAccountStatus['team']>

/** 管理端地址：与 API 同一台服务器，换主机名；本机地址和 IP 地址给空，不显示入口。 */
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/u
function adminUrlOf(apiBaseUrl: string | undefined): string | null {
  if (!apiBaseUrl) return null
  try {
    const url = new URL(apiBaseUrl)
    if (url.protocol !== 'https:' || IPV4.test(url.hostname)) return null
    url.hostname = `admin.${url.hostname.replace(/^api\./u, '')}`
    url.pathname = ''
    url.search = ''
    return url.toString().replace(/\/+$/u, '')
  } catch {
    return null
  }
}

/** 按整天算：今天零点到到期日的天数差，同一天里上午和晚上一致；今天到期算「今天到期」。 */
function planStateOf(planEnd: string | null): 'none' | 'ok' | 'soon' | 'expired' | 'today' {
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

/** 套餐名加到期日；已到期或 30 天内到期时整行给状态，和旁边的小字提醒配套。 */
function planLineOf(team: Team, t: (key: string, values?: Record<string, string | number>) => string): string {
  if (!team.planName) return t('surface:settings.teamPlanUnlimited')
  const state = planStateOf(team.planEnd)
  if (state === 'none') return team.planName
  return `${team.planName} · ${t('surface:settings.teamPlanEnd', { date: new Date(team.planEnd ?? '').toLocaleDateString() })}`
}

export function TeamInfoCard({ team, apiBaseUrl }: { team: Team; apiBaseUrl?: string }) {
  const { t } = useLocale()
  const roleLabel = team.role === 'super_admin' ? t('surface:settings.teamRoleSuperAdmin')
    : team.role === 'admin' ? t('surface:settings.teamRoleAdmin')
      : t('surface:settings.teamRoleUser')
  const seatLabel = team.seatLimit === null
    ? t('surface:settings.teamSeatsUnlimited')
    : t('surface:settings.teamSeats', { used: String(team.activeCount), limit: String(team.seatLimit) })
  const planState = planStateOf(team.planEnd)
  const showManage = team.role !== 'user'
  const adminUrl = showManage ? adminUrlOf(apiBaseUrl) : null

  const planLine = planLineOf(team, t)

  return (
    <div className="team-info-card">
      <span className="team-info-icon"><Users aria-hidden="true" /></span>
      <div className="team-info-body">
        <div className="team-info-headline">
          <strong>{team.name}</strong>
          <span className="team-info-role">{roleLabel}</span>
        </div>
        <div className="team-info-meta">
          <span>{t('surface:settings.teamActiveMembers', { count: team.activeCount })}</span>
          <span>{seatLabel}</span>
          <span data-plan-state={planState}>{planLine}</span>
        </div>
        {planState === 'expired' ? (
          <small className="team-info-warning">{t('surface:settings.teamPlanExpired')}</small>
        ) : planState === 'today' ? (
          <small className="team-info-soon">{t('surface:settings.teamPlanToday')}</small>
        ) : planState === 'soon' ? (
          <small className="team-info-soon">{t('surface:settings.teamPlanExpiringSoon')}</small>
        ) : null}
      </div>
      {adminUrl ? (
        <button
          type="button"
          className="team-info-manage"
          onClick={() => { if (adminUrl) window.open(adminUrl, '_blank') }}
        >
          <ExternalLink aria-hidden="true" />
          {t('surface:settings.teamManage')}
        </button>
      ) : null}
    </div>
  )
}