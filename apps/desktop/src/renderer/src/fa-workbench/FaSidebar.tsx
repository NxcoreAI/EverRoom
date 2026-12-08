import { LayoutGrid, PanelLeft, Plus, Server } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { PageId } from '@/data/navigation'
import { SourceIcon } from './connectedApps'
import { useAccount } from '@/state/AccountContext'
import type { GatewayState, GatewayStatus } from '../../../shared/sources'
import { useLocale } from '@/i18n/LocaleContext'
import { openFaDialog } from './dialogs/store'
import { FaSidebarNav } from './FaSidebarNav'
import { useConnectedAppIcons } from './connectedApps'
import './sidebar.css'

const INITIAL_GATEWAY_STATUS: GatewayStatus = {
  state: 'starting',
  pid: null,
  baseUrl: null,
  version: null,
  message: null,
}

function gatewayStatusLabel(status: GatewayStatus, t: (message: string, values?: Record<string, string | number>) => string): string {
  switch (status.state) {
    case 'ready':
      return status.pid ? t('surface:sidebar.runningPidPid', { pid: status.pid }) : t('surface:sidebar.running')
    case 'starting':
      return t('surface:sidebar.starting')
    case 'error':
      return t('surface:sidebar.connectionError')
    case 'stopped':
      return t('surface:sidebar.notRunning')
  }
}

/** full 是完整的栏；rail 是只留头像和图标的窄栏；hidden 是整栏让开（文稿聚焦阅读时）。 */
export type FaNavMode = 'full' | 'rail' | 'hidden'

/** 名单一栏：没收起时顶部是圆按钮，底部是账号和“连接应用”；收成窄栏后，按钮都排在底部。 */
export function FaSidebar({
  activePage,
  onNavigate,
  navMode = 'full',
  onToggleNav,
  onOpenSearch,
  onOpenSettings,
  onOpenConnect,
}: {
  activePage: PageId
  onNavigate: (page: PageId) => void
  navMode?: FaNavMode
  onToggleNav?: () => void
  onOpenSearch?: () => void
  /** 左下角的头像：打开设置弹窗。 */
  onOpenSettings?: () => void
  /** 底部的“连接应用”：打开连接应用弹窗。 */
  onOpenConnect?: () => void
}) {
  const { t } = useLocale()
  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatus>(INITIAL_GATEWAY_STATUS)
  const [runtimeConfigStatus, setRuntimeConfigStatus] = useState<'checking' | 'testing' | 'degraded' | null>(null)
  const gatewayStateRef = useRef<GatewayState>(INITIAL_GATEWAY_STATUS.state)
  const { account } = useAccount()
  const appIcons = useConnectedAppIcons()
  const collapsed = navMode !== 'full'

  useEffect(() => {
    let disposed = false

    const applyStatus = (status: GatewayStatus) => {
      gatewayStateRef.current = status.state
      setGatewayStatus(status)
    }

    const refreshGatewayStatus = async () => {
      if (!window.nxcore) {
        if (!disposed) {
          applyStatus({
            state: 'stopped',
            pid: null,
            baseUrl: null,
            version: null,
            message: t('surface:sidebar.gatewayIsOnlyAvailableInTheEverroomDesktop'),
          })
        }
        return
      }
      try {
        const status = await window.nxcore.gateway.status()
        if (!disposed) applyStatus(status)
      } catch (error) {
        if (!disposed) {
          applyStatus({
            state: 'error',
            pid: null,
            baseUrl: null,
            version: null,
            message: error instanceof Error ? error.message : t('surface:sidebar.unableToReadGatewayStatus'),
          })
        }
      }
    }

    void refreshGatewayStatus()
    // 启动中更密集地轮询(1s),让转圈尽快切换到就绪状态;就绪后降频(3s)。
    let timeout = 0
    const scheduleNext = () => {
      timeout = window.setTimeout(() => {
        void refreshGatewayStatus().finally(() => { if (!disposed) scheduleNext() })
      }, gatewayStateRef.current === 'ready' ? 3_000 : 1_000)
    }
    scheduleNext()
    return () => {
      disposed = true
      window.clearTimeout(timeout)
    }
  }, [t])

  useEffect(() => {
    const onRuntimeConfigStatus = (event: Event) => {
      const status = (event as CustomEvent<string>).detail
      setRuntimeConfigStatus(status === 'checking' || status === 'testing' || status === 'degraded' ? status : null)
    }
    window.addEventListener('everroom-runtime-config-status', onRuntimeConfigStatus)
    return () => window.removeEventListener('everroom-runtime-config-status', onRuntimeConfigStatus)
  }, [])

  // 名字优先：只按邮箱显示时，登录人看到的是邮箱，认不出“我”。邮箱和手机号是名字缺失时的兜底。
  // 资料没读齐时显示账号编号，不拿通用文案冒充名字（那会让人以为账号换了）。
  const accountName = account?.authenticated
    ? account.user?.name || account.user?.email || account.user?.phone
      || (account.user?.id ? t('surface:settings.userFallback', { id: account.user.id.slice(0, 8) }) : t('surface:sidebar.everroomUser'))
    : account === null ? t('surface:sidebar.checking') : t('surface:sidebar.localUser')
  const settingsLabel = t('surface:navigation.settings')
  const connectLabel = t('faWorkbench:connect.title')
  const meButton = (
    <button type="button" className="fa-side-me" title={settingsLabel} aria-label={settingsLabel} onClick={() => { if (onOpenSettings) onOpenSettings(); else onNavigate('settings') }}>
      <span aria-hidden="true">{accountName.slice(0, 1).toUpperCase()}</span>
    </button>
  )
  const connectButton = (
    <button type="button" className="fa-side-connect" title={connectLabel} aria-label={connectLabel} onClick={() => { if (onOpenConnect) onOpenConnect(); else onNavigate('sources') }}>
      {collapsed ? (
        <LayoutGrid strokeWidth={1.8} aria-hidden="true" />
      ) : (
        <>
          <span className="fa-side-connect-text">{connectLabel}</span>
          {appIcons.length ? (
            <span className="fa-side-picons" aria-hidden="true">
              {appIcons.map((kind, index) => <SourceIcon key={`${kind}-${String(index)}`} kind={kind} />)}
            </span>
          ) : null}
        </>
      )}
    </button>
  )

  return (
    <aside className="sidebar fa-sidebar" data-collapsed={collapsed}>
      <FaSidebarNav
        activePage={activePage}
        onNavigate={onNavigate}
        collapsed={collapsed}
        onToggleNav={onToggleNav}
        onOpenSearch={onOpenSearch}
      />
      {/* Gateway 正常运行时保持安静，只在启动/异常/停止时提示。 */}
      {gatewayStatus.state !== 'ready' || runtimeConfigStatus ? (
      <div
        className="gateway-status"
        data-state={gatewayStatus.state}
        role="status"
        aria-live="polite"
        title={gatewayStatus.message ?? gatewayStatus.baseUrl ?? 'Everroom Gateway'}
      >
        <Server aria-hidden="true" />
        <span>
          <strong>Gateway</strong>
          <small>{runtimeConfigStatus === 'checking'
            ? t('surface:sidebar.runtimeConfigChecking')
            : runtimeConfigStatus === 'testing'
              ? t('surface:sidebar.runtimeConfigTesting')
              : runtimeConfigStatus === 'degraded'
                ? t('surface:sidebar.runtimeConfigDegraded')
                : gatewayStatusLabel(gatewayStatus, t)}</small>
        </span>
        <i className="gateway-status-dot" aria-hidden="true" />
      </div>
      ) : null}
      <div className="fa-side-foot">
        {collapsed ? (
          <>
            {onToggleNav ? (
              <button type="button" className="fa-side-icon" title={t('faWorkbench:side.expand')} aria-label={t('faWorkbench:side.expand')} onClick={onToggleNav}>
                <PanelLeft strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : null}
            <button type="button" className="fa-side-icon" title={t('faWorkbench:action.newProject')} aria-label={t('faWorkbench:action.newProject')} onClick={() => { openFaDialog('new-project') }}>
              <Plus strokeWidth={1.8} aria-hidden="true" />
            </button>
            {connectButton}
            {meButton}
          </>
        ) : (
          <>
            {meButton}
            {connectButton}
          </>
        )}
      </div>
    </aside>
  )
}
