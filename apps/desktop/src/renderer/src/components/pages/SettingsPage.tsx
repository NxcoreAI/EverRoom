import {
  Activity,
  Brain,
  CalendarClock,
  Cloud,
  DatabaseZap,
  LoaderCircle,
  Languages,
  LogOut,
  Laptop,
  Package,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  Smartphone,
  Trash2,
  WalletCards,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

import { useAccount } from '@/state/AccountContext'
import { notifyFaLibraryChanged } from '@/fa-workbench/content/FaLibrary'
import { UpdateSection } from '@/components/settings/UpdateSection'
import {
  loadDocumentCursorCompletionSettings,
  saveDocumentCursorCompletionSettings,
  type DocumentCursorCompletionSettings,
} from '@/state/documentCursorCompletionSettings'
import {
  loadConversationSuggestionSettings,
  saveConversationSuggestionSettings,
  type ConversationSuggestionSettings,
} from '@/state/conversationSuggestionSettings'
import appleLogo from '@/assets/apple-logo.svg'
import googleLogo from '@/assets/google-logo.svg'
import { formatLlmUsd, type AiGatewayStatus, type CloudOidcProvider } from '../../../../shared/sources'
import { DataManagementSettingsSection } from '../settings/DataManagementSettingsSection'
import { DataMigrationSettingsSection } from '../settings/DataMigrationSettingsSection'
import { ExternalSkillsSettingsSection } from '../settings/ExternalSkillsSettingsSection'
import { FaSyncSettingsSection } from '../settings/FaSyncSettingsSection'
import { ChangePasswordPanel } from '../settings/ChangePasswordPanel'
import { AccountAdmission, AccountDevices, AccountFoldRow, AccountIdentity, AccountSecurity, AccountTeamRow, AccountUsage } from '@/components/account/AccountSections'
import { FaTeamDialog } from '@/fa-workbench/dialogs/FaTeamDialog'
import type { AccountKeyringStatus, CloudDevice } from '../../../../shared/sources'
import { PageHeader } from './PageHeader'
import { McpSettingsSection } from '@/components/settings/McpSettingsSection'
import { useLocale, type AppLocale, type Translate } from '@/i18n/LocaleContext'
import { LocalAgentSettingsSection } from '@/components/settings/LocalAgentSettingsSection'
import { UsageAndBudgetSettingsSection } from '@/components/settings/UsageAndBudgetSettingsSection'
import { RuntimeConfigSettingsSection } from '@/components/settings/RuntimeConfigSettingsSection'
import { RedeemCodeField, useRedeemCode } from '@/components/account/RedeemCodeField'
import { QrLoginPanel } from '@/components/account/QrLoginPanel'
import { PasswordLoginPanel } from '@/components/account/PasswordLoginPanel'
import './SettingsPage.css'

type SettingsNavItem = { id: string; label: string; icon: typeof Cloud }

const SETTINGS_NAV: SettingsNavItem[] = [
  { id: 'settings-account', label: 'surface:settings.navigationAccount', icon: Cloud },
  { id: 'settings-models', label: 'surface:settings.navigationModels', icon: Brain },
  { id: 'settings-runtime-config', label: 'surface:settings.navigationRuntimeConfig', icon: ShieldCheck },
  { id: 'settings-token-usage', label: 'surface:settings.usageAndBudgets', icon: Activity },
  { id: 'settings-editor', label: 'surface:settings.documentEditing', icon: Sparkles },
  { id: 'settings-interface', label: 'surface:settings.interfaceLanguage', icon: Languages },
  { id: 'settings-update', label: 'surface:settings.navigationUpdate', icon: RefreshCw },
  { id: 'settings-data-migration', label: 'surface:settings.dataMigrationTitle', icon: DatabaseZap },
  { id: 'settings-fa-sync', label: 'surface:settings.faSyncTitle', icon: RefreshCw },
  { id: 'settings-external-skills', label: 'surface:settings.externalSkillsTitle', icon: Package },
  { id: 'settings-data-management', label: 'surface:settings.dataManagementTitle', icon: Trash2 },
]

type PendingAction = CloudOidcProvider | 'refresh' | 'logout' | 'keyring' | 'sync' | 'admission' | null
type PairingSession = { pairingSessionId: string; pairingToken?: string; status: string; confirmationCode: string; expiresAt: string; origin?: string; targetDeviceId?: string | null; targetDeviceName?: string | null; targetPublicKey?: string | null }

function formatMinutes(seconds: number, locale: AppLocale, t: Translate, rounding: 'down' | 'up' = 'down'): string {
  const minutes = rounding === 'up' ? Math.ceil(seconds / 60) : Math.floor(seconds / 60)
  return t('surface:settings.minutesMinutes', { minutes: minutes.toLocaleString(locale) })
}

function formatPeriodEnd(value: string, locale: AppLocale): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '--'
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function deviceLastSeen(value: string, locale: AppLocale, t: Translate): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return t('surface:settings.lastSeenTimeUnknown')
  return t('surface:settings.lastSeenTime', { time: date.toLocaleString(locale) })
}

function subscriptionStatusLabel(status: string, t: Translate): string {
  const labels: Record<string, string> = {
    active: 'surface:settings.subscriptionActive',
    trialing: 'surface:settings.subscriptionTrialing',
    past_due: 'surface:settings.subscriptionPastDue',
    canceled: 'surface:settings.subscriptionCanceled',
    unpaid: 'surface:settings.subscriptionUnpaid',
    incomplete: 'surface:settings.subscriptionIncomplete',
    incomplete_expired: 'surface:settings.subscriptionExpired',
    paused: 'surface:settings.subscriptionPaused',
  }
  return t(labels[status] ?? status)
}

function formatSyncTime(value: string | null, locale: AppLocale, t: Translate): string {
  if (!value) return t('surface:settings.notSyncedYet')
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return t('surface:settings.syncTimeUnknown')
  return t('surface:settings.lastSyncTime', { time: date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) })
}

export function SettingsPage({ onStartFullOnboarding, lazySections = false }: {
  onStartFullOnboarding?: () => void
  /** 装进弹窗时用：只挂载打开过的分区。第一次打开只画第一节，切到哪一节才画哪一节。 */
  lazySections?: boolean
}) {
  const { locale, preference, setLocale, t } = useLocale()
  const { account, refreshAccount, setAccount } = useAccount()
  const [pending, setPending] = useState<PendingAction>(null)
  const [cursorCompletionSettings, setCursorCompletionSettings] =
    useState<DocumentCursorCompletionSettings>(loadDocumentCursorCompletionSettings)
  const [conversationSuggestionSettings, setConversationSuggestionSettings] =
    useState<ConversationSuggestionSettings>(loadConversationSuggestionSettings)
  const [keyring, setKeyring] = useState<AccountKeyringStatus | null>(null)
  const [syncedCount, setSyncedCount] = useState<number | null>(null)
  const [syncedAudioCount, setSyncedAudioCount] = useState<number | null>(null)
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem('everroom:last-private-sync-at')
    } catch {
      return null
    }
  })
  const [devices, setDevices] = useState<CloudDevice[]>([])
  const [pairing, setPairing] = useState<PairingSession | null>(null)
  const [pairingQr, setPairingQr] = useState<string | null>(null)
  const [pairingError, setPairingError] = useState<string | null>(null)
  const [activeSetting, setActiveSetting] = useState<string>(SETTINGS_NAV[0].id)
  // 打开过的分区。不按需挂载时，一开始全都在。
  const [mountedSections, setMountedSections] = useState<ReadonlySet<string>>(
    () => new Set(lazySections ? [SETTINGS_NAV[0].id] : SETTINGS_NAV.map(({ id }) => id)),
  )
  const sectionOn = (id: string) => !lazySections || mountedSections.has(id)
  const selectSection = (id: string) => {
    setActiveSetting(id)
    setMountedSections((current) => (current.has(id) ? current : new Set(current).add(id)))
  }
  const [aiRelayStatus, setAiRelayStatus] = useState<AiGatewayStatus | null>(null)
  const redeemCode = useRedeemCode()
  const [qrActive, setQrActive] = useState(false)
  const [teamDialogOpen, setTeamDialogOpen] = useState(false)

  useEffect(() => {
    if (!account?.authenticated || !window.nxcore) {
      setKeyring(null)
      setDevices([])
      return
    }
    const desktopApi = window.nxcore
    let cancelled = false
    const check = async () => {
      try {
        const [next, nextDevices] = await Promise.all([
          desktopApi.account.keyringStatus({ quiet: true }),
          desktopApi.account.devices({ quiet: true }),
        ])
        if (cancelled) return
        setKeyring(next)
        setDevices(nextDevices)
      } catch {
        // Keep the last known status during transient network or rate-limit failures.
      } finally {
        setPending((current) => current === 'keyring' ? null : current)
      }
    }
    setPending('keyring')
    void check()
    const timer = window.setInterval(() => void check(), 15_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [account?.authenticated, account?.user?.id])

  // LLM 中转余量：随订阅区拉取一次 + 额度尽事件即时刷新（保持最小 UI，无独立页面）。
  useEffect(() => {
    if (!account?.authenticated || !window.nxcore) {
      setAiRelayStatus(null)
      return
    }
    let cancelled = false
    const refresh = () => {
      void window.nxcore?.aiRelay.status()
        .then((status) => { if (!cancelled) setAiRelayStatus(status) })
        .catch(() => undefined)
    }
    refresh()
    const removeListener = window.nxcore.aiRelay.onEvent((event) => {
      if (event.type === 'quota-exhausted') refresh()
    })
    return () => { cancelled = true; removeListener() }
  }, [account?.authenticated, account?.user?.id])

  useEffect(() => {
    const removeListener = window.nxcore?.transcriptions.onSyncCompleted(({ completedAt }) => {
      setLastSyncAt(completedAt)
      try {
        window.localStorage.setItem('everroom:last-private-sync-at', completedAt)
      } catch {
        // Storage may be unavailable in a restricted renderer context.
      }
    })
    return () => removeListener?.()
  }, [])

  useEffect(() => {
    if (!pairing || !window.nxcore) return
    let cancelled = false
    const poll = async () => {
      if (cancelled) return
      try {
        const next = await window.nxcore!.account.getPairingSession(pairing.pairingSessionId, { quiet: true })
        if (!cancelled) setPairing((current) => current ? { ...current, ...next } : current)
      } catch (error) {
        if (error instanceof Error && error.message.includes('请求过于频繁')) return
        cancelled = true
        setPairingError(t('surface:settings.errorRestartTheSaasServiceThenCreateA', {
          error: error instanceof Error ? error.message : t('surface:settings.failedToLoadThePairingSession'),
        }))
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [pairing?.pairingSessionId, t])

  const createPairing = async () => {
    if (!window.nxcore) return
    setPairingError(null)
    try {
      const session = await window.nxcore.account.createPairingSession()
      const payload = JSON.stringify({ version: 1, origin: session.origin, pairingSessionId: session.pairingSessionId, pairingToken: session.pairingToken })
      const dataUrl = await QRCode.toDataURL(payload, { margin: 1, width: 220, errorCorrectionLevel: 'M' })
      setPairingQr(dataUrl)
      setPairing(session)
    } catch (error) {
      setPairingError(error instanceof Error ? error.message : t('surface:settings.failedToCreateAPairingSession'))
    }
  }

  const resetPairing = () => {
    setPairing(null)
    setPairingQr(null)
    setPairingError(null)
  }

  const approvePairing = async () => {
    if (!window.nxcore || !pairing) return
    setPending('keyring')
    try {
      await window.nxcore.account.approvePairingSession(pairing.pairingSessionId)
      setPairingError(null)
    } catch (error) {
      setPairingError(error instanceof Error ? error.message : t('surface:settings.failedToApproveTheDevice'))
    } finally { setPending(null) }
  }

  const updateCursorCompletionSettings = (patch: Partial<DocumentCursorCompletionSettings>) => {
    setCursorCompletionSettings((current) => {
      const next = { ...current, ...patch }
      saveDocumentCursorCompletionSettings(next)
      return next
    })
  }

  const updateConversationSuggestionSettings = (patch: Partial<ConversationSuggestionSettings>) => {
    setConversationSuggestionSettings((current) => {
      const next = { ...current, ...patch }
      saveConversationSuggestionSettings(next)
      return next
    })
  }

  const loginWithOidc = async (provider: CloudOidcProvider) => {
    if (!window.nxcore) return
    let redeemCodeValue:string|undefined
    try { redeemCodeValue=await redeemCode.prepare() } catch { return }
    setPending(provider)
    try {
      const nextAccount=await window.nxcore.account.loginWithOidc(provider,redeemCodeValue)
      setAccount(nextAccount)
      if(redeemCodeValue&&nextAccount.registration){
        window.alert(t(nextAccount.registration.invitationRejected==='pro_plan_active'?'surface:settings.redeemCodeProActive':'surface:settings.redeemCodeApplied'))
        redeemCode.reset()
      }
      try {
        window.sessionStorage.setItem('everroom:post-login-memory-check', '1')
        window.sessionStorage.setItem('everroom:post-login-room-check', '1')
      } catch {
        // Session storage is optional; mounted gates still receive the event.
      }
      window.dispatchEvent(new CustomEvent('everroom-post-login-onboarding-check'))
    } catch (error) {
      if(redeemCodeValue&&error instanceof Error&&/invitation code/i.test(error.message))redeemCode.markInvalid()
      // The preload request interceptor reports the error globally.
    } finally {
      setPending(null)
    }
  }

  // 已登录直接兑换：一次请求完成核验+升级，无效码/已用码标 invalid，成功后刷新订阅展示
  const redeemNow = async () => {
    if (!window.nxcore) return
    const code = redeemCode.code.trim().toUpperCase()
    if (!code) return
    try {
      const result = await window.nxcore.account.redeemInvitationCode(code)
      if (result.applied) {
        redeemCode.markDone('applied')
        await refreshAccountStatus()
        // 兑换即恢复额度：立即触发一次续签回灌槽位（relayReady 内含
        // renewNow），不等 keeper 的 20min 周期；失败静默，周期兜底。
        void window.nxcore.runtimeConfig?.relayReady().catch(() => undefined)
      } else {
        redeemCode.markDone('already-pro')
      }
    } catch (error) {
      if (error instanceof Error && /invitation code/i.test(error.message)) redeemCode.markInvalid()
      else redeemCode.markError()
    }
  }

  const refreshAccountStatus = async () => {
    if (!window.nxcore) return
    setPending('refresh')
    try {
      await refreshAccount()
    } catch {
      // The preload request interceptor reports the error globally.
    } finally {
      setPending(null)
    }
  }

  const logout = async () => {
    if (!window.nxcore) return
    setPending('logout')
    try {
      setAccount(await window.nxcore.account.logout())
    } catch {
      // The preload request interceptor reports the error globally.
    } finally {
      setPending(null)
    }
  }

  const replaceAdmissionDevice = async (replaceDeviceId: string) => {
    if (!window.nxcore || !account?.admission) return
    setPending('admission')
    try {
      setAccount(await window.nxcore.account.replaceDeviceAdmission({
        admissionToken: account.admission.admissionToken,
        replaceDeviceId,
      }))
    } catch {
      // The preload request interceptor reports the error globally.
    } finally {
      setPending(null)
    }
  }

  const syncPrivate = async () => {
    if (!window.nxcore) return
    setPending('sync')
    try {
      const [result, audio] = await Promise.all([
        window.nxcore.transcriptions.syncPrivate(),
        window.nxcore.privateAudio.list(0),
      ])
      setKeyring(result.status)
      setSyncedCount(result.synced)
      setSyncedAudioCount(audio.assets.filter((asset) => asset.status === 'uploaded').length)
      const syncedAt = new Date().toISOString()
      setLastSyncAt(syncedAt)
      try {
        window.localStorage.setItem('everroom:last-private-sync-at', syncedAt)
      } catch {
        // Storage may be unavailable in a restricted renderer context.
      }
    } catch {
      // The preload request interceptor reports the error globally.
    } finally {
      setPending(null)
    }
  }

  const isBusy = pending !== null
  // 主行是名字（没有名字才用邮箱、手机号）。小字补另一个真实身份，不能拿它顶掉名字：
  // 登录接口只回名字时，以前会把名字和小字一起判成空、显示成通用文案“EverRoom 用户”。
  // 资料一时没读齐（续期只回编号、团队接口失败）时显示账号编号，让人认得出还是同一个人，
  // 不拿“用户”这种通用文案冒充名字。
  const accountName = account?.user?.name
    || account?.user?.email
    || account?.user?.phone
    || (account?.user?.id ? t('surface:settings.userFallback', { id: account.user.id.slice(0, 8) }) : t('surface:settings.everroomUser'))
  // 第二行只放与主行不同的真实身份（邮箱/手机号），没有就不显示。
  const accountDetail = [account?.user?.email, account?.user?.phone]
    .filter((value): value is string => Boolean(value))
    .find(value => value !== accountName) ?? null

  return (
    <div className="page settings-page">
      <PageHeader title={t('surface:settings.settings')} />

      <div className="settings-layout">
        <nav className="settings-navigation" aria-label={t('surface:settings.settingsNavigation')}>
          {SETTINGS_NAV.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className="settings-navigation-item"
              data-active={String(activeSetting === id)}
              aria-current={activeSetting === id ? 'location' : undefined}
              onClick={() => selectSection(id)}
            >
              <span className="settings-navigation-icon"><Icon aria-hidden="true" /></span>
              <span>
                <strong>{t(label)}</strong>
              </span>
            </button>
          ))}
        </nav>

        <main className="settings-content" data-active-setting={activeSetting}>

      {sectionOn('settings-interface') ? (
      <section id="settings-interface" className="reality-settings-section settings-anchor-section" aria-labelledby="interface-language-settings-title">
        <header>
          <span><Languages aria-hidden="true" /></span>
          <div>
            <h2 id="interface-language-settings-title">{t('surface:settings.interfaceLanguage')}</h2>
          </div>
        </header>
        <div className="reality-setting-row">
          <div>
            <strong>{t('surface:settings.interfaceLanguageLabel')}</strong>
          </div>
          <div className="segmented-control" aria-label={t('surface:settings.interfaceLanguageLabel')}>
            <button
              type="button"
              data-active={String(preference === 'system')}
              aria-pressed={preference === 'system'}
              onClick={() => setLocale('system')}
            >
              {t('surface:settings.followSystem')}
            </button>
            <button
              type="button"
              data-active={String(preference === 'zh-CN')}
              aria-pressed={preference === 'zh-CN'}
              onClick={() => setLocale('zh-CN')}
            >
              {t('surface:settings.simplifiedChinese')}
            </button>
            <button
              type="button"
              data-active={String(preference === 'en-US')}
              aria-pressed={preference === 'en-US'}
              onClick={() => setLocale('en-US')}
            >
              English
            </button>
          </div>
        </div>
      </section>
      ) : null}

      {onStartFullOnboarding && sectionOn('settings-onboarding') ? (
        <section id="settings-onboarding" className="reality-settings-section settings-anchor-section" aria-labelledby="onboarding-settings-title">
          <header>
            <span><Sparkles aria-hidden="true" /></span>
            <div>
              <h2 id="onboarding-settings-title">{t('surface:settings.onboardingSetupTitle')}</h2>
            </div>
          </header>
          <div className="reality-setting-row">
            <div>
              <strong>{t('surface:settings.fullOnboardingActionTitle')}</strong>
            </div>
            <button type="button" className="primary-button" onClick={onStartFullOnboarding} disabled={!onStartFullOnboarding}>
              <Sparkles aria-hidden="true" />{t('surface:settings.fullOnboardingAction')}
            </button>
          </div>
        </section>
      ) : null}

      {sectionOn('settings-update') ? (
        <UpdateSection />
      ) : null}

      {sectionOn('settings-data-migration') ? (
        <DataMigrationSettingsSection />
      ) : null}

      {sectionOn('settings-fa-sync') ? (
        <FaSyncSettingsSection />
      ) : null}

      {sectionOn('settings-external-skills') ? (
        <ExternalSkillsSettingsSection />
      ) : null}

      {sectionOn('settings-data-management') ? (
        <DataManagementSettingsSection />
      ) : null}

      {sectionOn('settings-account') ? (
      <section id="settings-account" className="cloud-account-section settings-anchor-section" aria-labelledby="cloud-account-title">
        <header className="cloud-account-header">
          <span className="cloud-account-icon"><Cloud aria-hidden="true" /></span>
          <div>
            <h2 id="cloud-account-title">{t('surface:settings.everroomAccount')}</h2>
          </div>
          <div className="cloud-account-header-actions">
            {account?.authenticated ? (
              <button
                className="cloud-account-refresh"
                type="button"
                disabled={isBusy}
                aria-label={t('surface:settings.refreshAccountAndQuota')}
                title={t('surface:settings.refreshAccountAndQuota')}
                onClick={() => void refreshAccountStatus()}
              >
                <RefreshCw className={pending === 'refresh' ? 'spin' : undefined} aria-hidden="true" />
              </button>
            ) : null}
            <span className="cloud-account-state" data-connected={String(Boolean(account?.authenticated))}>
              <span aria-hidden="true" />
              {t(account === null ? 'surface:settings.checking' : account.authenticated ? 'surface:settings.connected' : 'surface:settings.signedOut')}
            </span>
          </div>
        </header>

        {account?.authenticated ? (
          <div className="cloud-account-connected">
            <AccountIdentity
              name={accountName}
              detail={accountDetail}
              busy={isBusy}
              onRefresh={() => void refreshAccountStatus()}
              onLogout={() => void logout()}
            />

            {account.team ? (
              <AccountTeamRow
                team={account.team}
                onManage={() => { setTeamDialogOpen(true) }}
              />
            ) : null}

            {account.admission ? (
              <AccountAdmission admission={account.admission} busy={isBusy} onReplace={(id) => void replaceAdmissionDevice(id)} />
            ) : null}

            {account.subscription ? (
              <AccountUsage
                subscription={account.subscription}
                relay={aiRelayStatus}
                formatMinutes={(seconds) => formatMinutes(seconds, locale, t, 'up')}
                formatUsd={(value) => formatLlmUsd(value, locale)}
              />
            ) : null}

            {!(account.subscription?.planCode === 'pro' && ['active', 'trialing'].includes(account.subscription.status)) ? (
              <RedeemCodeField
                value={redeemCode.code} state={redeemCode.state} open={redeemCode.open} disabled={isBusy}
                actionLabel={t('surface:settings.redeemCodeRedeem')}
                onChange={redeemCode.change} onToggle={()=>redeemCode.setOpen(value=>!value)}
                onVerify={()=>{void redeemNow()}}
              />
            ) : null}

            <AccountFoldRow title={t('surface:settings.connectedDevices')} hint={t('surface:settings.countDevicesCanSyncPrivateData', { count: devices.length })}>
              <AccountDevices devices={devices} currentId={account.device?.id ?? null} lastSeen={(device) => deviceLastSeen(device.lastSeenAt, locale, t)} />
            </AccountFoldRow>

            <AccountFoldRow title={t('surface:settings.cloudSync')} hint={syncedCount !== null ? t('surface:settings.syncedCountTranscriptsAndFoundAudiocountAudioClips', { count: syncedCount, audioCount: syncedAudioCount ?? 0 }) : undefined}>
              <div className="account-sync-row">
                <button className="account-secondary" type="button" disabled={isBusy} onClick={() => void syncPrivate()}>
                  {pending === 'sync' ? <LoaderCircle className="spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
                  {t('surface:settings.syncDeviceData')}
                </button>
                <small>{formatSyncTime(lastSyncAt, locale, t)}</small>
              </div>
            </AccountFoldRow>

            {account.mustChangePassword === true ? (
              <div className="account-must-change">
                <ChangePasswordPanel required onChanged={(next) => { setAccount(next) }} />
              </div>
            ) : (
              <AccountFoldRow title={t('surface:settings.changePassword')} hint={t('surface:settings.accountSecurityHint')}>
                <ChangePasswordPanel onChanged={(next) => { setAccount(next) }} />
              </AccountFoldRow>
            )}
          </div>
        ) : (
          <div className="cloud-login-content">
            {!qrActive ? (
              <div className="qr-login-methods" key="cloud-methods">
                <RedeemCodeField value={redeemCode.code} state={redeemCode.state} open={redeemCode.open} disabled={isBusy} onChange={redeemCode.change} onToggle={()=>redeemCode.setOpen(value=>!value)} onVerify={()=>{void redeemCode.prepare().catch(()=>{})}}/>
                <div className="social-login-grid" aria-label={t('surface:settings.quickSignIn')}>
                  <button
                    className="social-login-button apple-login"
                    type="button"
                    disabled={isBusy}
                    onClick={() => loginWithOidc('apple')}
                  >
                    <span className="brand-login-icon" aria-hidden="true">
                      {pending === 'apple'
                        ? <LoaderCircle className="spin" />
                        : <img src={appleLogo} alt="" />}
                    </span>
                    {t('surface:settings.signInWithApple')}
                  </button>
                  <button
                    className="social-login-button google-login"
                    type="button"
                    disabled={isBusy}
                    onClick={() => loginWithOidc('google')}
                  >
                    <span className="brand-login-icon" aria-hidden="true">
                      {pending === 'google'
                        ? <LoaderCircle className="spin" />
                        : <img src={googleLogo} alt="" />}
                    </span>
                    {t('surface:settings.signInWithGoogle')}
                  </button>
                  {pending === 'apple' || pending === 'google' ? (
                    <button
                      className="cloud-login-cancel"
                      type="button"
                      onClick={() => { void window.nxcore?.account.cancelOidcLogin() }}
                    >
                      {t('surface:configGate.cancelLogin')}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <PasswordLoginPanel
              onAccountChanged={setAccount}
              onLoginSucceeded={() => { void refreshAccountStatus(); notifyFaLibraryChanged() }}
              entryDisabled={isBusy || qrActive}
            />

            <QrLoginPanel
              account={account}
              onAccountChanged={setAccount}
              onActiveChange={setQrActive}
              entryDisabled={isBusy}
            />
          </div>
        )}
      </section>
      ) : null}

      {account?.authenticated && account.team && account.team.role !== 'user' ? (
        <FaTeamDialog
          open={teamDialogOpen}
          onOpenChange={setTeamDialogOpen}
          role={account.team.role}
          selfUserId={account.user?.id ?? null}
        />
      ) : null}

      {sectionOn('settings-editor') ? (
      <section id="settings-editor" className="reality-settings-section settings-anchor-section" aria-labelledby="document-editing-settings-title">
        <header>
          <span><Sparkles aria-hidden="true" /></span>
          <div>
            <h2 id="document-editing-settings-title">{t('surface:settings.documentEditing')}</h2>
          </div>
        </header>
        <div className="reality-setting-row">
          <div>
            <strong>{t('surface:settings.smartDocumentCompletion')}</strong>
          </div>
          <button
            className="settings-toggle"
            type="button"
            role="switch"
            aria-label={t('surface:settings.smartDocumentCompletion')}
            aria-checked={cursorCompletionSettings.enabled}
            data-active={String(cursorCompletionSettings.enabled)}
            onClick={() => updateCursorCompletionSettings({
              enabled: !cursorCompletionSettings.enabled,
            })}
          >
            <span aria-hidden="true" />
            {t(cursorCompletionSettings.enabled ? 'surface:settings.on' : 'surface:settings.off')}
          </button>
        </div>
        <div className="reality-setting-row">
          <div><strong>{t('surface:settings.paragraphCompletion')}</strong></div>
          <button
            className="settings-toggle"
            type="button"
            role="switch"
            aria-label={t('surface:settings.paragraphCompletion')}
            aria-checked={cursorCompletionSettings.paragraphEnabled}
            data-active={String(cursorCompletionSettings.paragraphEnabled)}
            disabled={!cursorCompletionSettings.enabled}
            onClick={() => updateCursorCompletionSettings({
              paragraphEnabled: !cursorCompletionSettings.paragraphEnabled,
            })}
          >
            <span aria-hidden="true" />
            {t(cursorCompletionSettings.paragraphEnabled ? 'surface:settings.on' : 'surface:settings.off')}
          </button>
        </div>
        <div className="reality-setting-row">
          <div><strong>{t('surface:settings.conversationCompletion')}</strong></div>
          <button
            className="settings-toggle"
            type="button"
            role="switch"
            aria-label={t('surface:settings.conversationCompletion')}
            aria-checked={conversationSuggestionSettings.completionEnabled}
            data-active={String(conversationSuggestionSettings.completionEnabled)}
            onClick={() => updateConversationSuggestionSettings({
              completionEnabled: !conversationSuggestionSettings.completionEnabled,
            })}
          >
            <span aria-hidden="true" />
            {t(conversationSuggestionSettings.completionEnabled ? 'surface:settings.on' : 'surface:settings.off')}
          </button>
        </div>
        <div className="reality-setting-row">
          <div><strong>{t('surface:settings.starterPrompts')}</strong></div>
          <button
            className="settings-toggle"
            type="button"
            role="switch"
            aria-label={t('surface:settings.starterPrompts')}
            aria-checked={conversationSuggestionSettings.starterPromptsEnabled}
            data-active={String(conversationSuggestionSettings.starterPromptsEnabled)}
            onClick={() => updateConversationSuggestionSettings({
              starterPromptsEnabled: !conversationSuggestionSettings.starterPromptsEnabled,
            })}
          >
            <span aria-hidden="true" />
            {t(conversationSuggestionSettings.starterPromptsEnabled ? 'surface:settings.on' : 'surface:settings.off')}
          </button>
        </div>
      </section>
      ) : null}

      {sectionOn('settings-models') ? (
      <div id="settings-models" className="settings-anchor-section settings-models-group">
        <LocalAgentSettingsSection />

        <McpSettingsSection />
      </div>
      ) : null}

      {sectionOn('settings-runtime-config') ? (
        <RuntimeConfigSettingsSection />
      ) : null}

      {sectionOn('settings-token-usage') ? (
      <div id="settings-token-usage" className="settings-anchor-section settings-token-usage-group">
        <UsageAndBudgetSettingsSection />
      </div>
      ) : null}


        </main>
      </div>
    </div>
  )
}
