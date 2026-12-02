/**
 * 设置页「云端同步」：云端 FA 的同步状态和“立即同步”。
 * 登录了云端账号才会同步；云端为准，本地被覆盖的修改记在项目的动态里。
 */
import { useEffect, useState } from 'react'
import { LoaderCircle, RefreshCw } from 'lucide-react'

import { useLocale } from '@/i18n/LocaleContext'
import { notifyFaLibraryChanged } from '@/fa-workbench/content/FaLibrary'
import type { FaLogoImportSummary, FaSyncStatus } from '../../../../shared/fa-sync'
import type { FaDataOwnership } from '../../../../shared/sources'

export function FaSyncSettingsSection(): React.JSX.Element | null {
  const { t } = useLocale()
  const api = window.nxcore?.faSync
  const [status, setStatus] = useState<FaSyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [logosBusy, setLogosBusy] = useState(false)
  const [logos, setLogos] = useState<FaLogoImportSummary | null>(null)
  // 本机数据归哪个账号：数据是别的账号的，这里说清楚，并提供删本机数据的入口（数据管理区块）。
  const [ownership, setOwnership] = useState<FaDataOwnership | null>(null)

  const refresh = async (): Promise<void> => {
    if (!api) return
    try {
      setStatus(await api.status())
      setError(null)
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  useEffect(() => {
    void refresh()
    void api?.ownership({ quiet: true }).then(setOwnership).catch(() => undefined)
    const timer = setInterval(() => void refresh(), 30_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 没连云端、数据也不是别的账号的：这个区块不画。
  if (!api || (!status?.connected && ownership?.state !== 'other')) return null

  const run = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.run()
      setError(null)
      await refresh()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const importLogos = async (): Promise<void> => {
    setLogosBusy(true)
    try {
      setLogos(await api.importLogos())
      setError(null)
      // 头像补到本地以后，工作台按房间编号取到的是新的一行。
      notifyFaLibraryChanged()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setLogosBusy(false)
    }
  }

  const errored = status?.resources.filter((row) => row.error) ?? []
  return (
    <section id="settings-fa-sync" className="reality-settings-section settings-anchor-section" aria-labelledby="fa-sync-settings-title">
      <header>
        <span className="data-migration-icon"><RefreshCw aria-hidden="true" /></span>
        <div>
          <h2 id="fa-sync-settings-title">{t('surface:settings.faSyncTitle')}</h2>
          <p>{t('surface:settings.faSyncDescription')}</p>
        </div>
      </header>

      {ownership?.state === 'other' ? (
        <div className="reality-setting-row">
          <div>
            <strong>{t('surface:settings.faOwnershipOther')}</strong>
            <small>{t('surface:settings.faOwnershipOtherHint')}</small>
          </div>
        </div>
      ) : null}

      {status?.connected ? (
      <>
      <div className="reality-setting-row">
        <div>
          <strong>
            {status?.lastFullSyncAt
              ? t('surface:settings.faSyncLast', { at: new Date(status.lastFullSyncAt).toLocaleString() })
              : t('surface:settings.faSyncNever')}
          </strong>
          {status && (status.pending > 0 || status.failed > 0) ? (
            <small>{t('surface:settings.faSyncPending', { pending: status.pending, failed: status.failed })}</small>
          ) : null}
        </div>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void run()}>
          {busy ? <LoaderCircle className="spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
          {t('surface:settings.faSyncRun')}
        </button>
      </div>

      <div className="reality-setting-row">
        <div>
          <strong>{t('surface:settings.faLogosTitle')}</strong>
          {logos ? (
            <small>{t('surface:settings.faLogosDone', { imported: logos.imported, missing: logos.missing, failed: logos.failed })}</small>
          ) : null}
        </div>
        <button type="button" className="secondary-button" disabled={logosBusy} onClick={() => void importLogos()}>
          {logosBusy ? <LoaderCircle className="spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
          {t('surface:settings.faLogosRun')}
        </button>
      </div>

      {errored.length ? (
        <div className="reality-setting-row">
          <small className="settings-danger-error" role="alert">
            {errored.map((row) => `${row.resource}：${row.error ?? ''}`).join('；')}
          </small>
        </div>
      ) : null}
      </>
      ) : null}

      {error ? (
        <div className="reality-setting-row">
          <small className="settings-danger-error" role="alert">{error}</small>
        </div>
      ) : null}
    </section>
  )
}