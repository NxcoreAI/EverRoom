import { useEffect, useState } from 'react'
import { Check, ClipboardCopy, FolderOpen, KeyRound, LoaderCircle, Package, RefreshCw } from 'lucide-react'

import { useLocale } from '@/i18n/LocaleContext'
import type { AgentAccessSkillsBundleStatusDto } from '../../../../shared/agent-access'

const ALL_EXTERNAL_CAPABILITIES = [
  'read_metadata',
  'search',
  'read_documents',
  'read_conversations',
  'read_files',
  'read_rules',
  'read_memory',
  'read_profile',
  'read_knowledge',
  'read_cloud_drive',
  'write_cloud_drive',
  'read_timeline',
  'read_fa_data',
  'write_fa_data',
  'write_session',
  'write_candidates',
  'register_files',
]

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '--'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} B`
}

export function ExternalSkillsSettingsSection(): React.JSX.Element {
  const { t, locale } = useLocale()
  const agentAccess = window.nxcore?.agentAccess
  const [status, setStatus] = useState<AgentAccessSkillsBundleStatusDto | null>(null)
  const [busy, setBusy] = useState<'load' | 'open' | 'rebuild' | 'token' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mintedToken, setMintedToken] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!agentAccess?.skillsBundleStatus) return
    let cancelled = false
    setBusy('load')
    void agentAccess.skillsBundleStatus()
      .then((next) => {
        if (!cancelled) {
          setStatus(next)
          setError(null)
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (!cancelled) setBusy(null)
      })
    return () => { cancelled = true }
  }, [agentAccess])

  const openFolder = async (): Promise<void> => {
    if (!agentAccess?.openSkillsBundleFolder) return
    setBusy('open')
    setError(null)
    try {
      const outcome = await agentAccess.openSkillsBundleFolder()
      setStatus(outcome.status)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const rebuild = async (): Promise<void> => {
    if (!agentAccess?.exportSkillsBundle) return
    setBusy('rebuild')
    setError(null)
    try {
      setStatus(await agentAccess.exportSkillsBundle())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const mintFullAccessToken = async (): Promise<void> => {
    if (!agentAccess?.createConnection) return
    setBusy('token')
    setError(null)
    try {
      const created = await agentAccess.createConnection({
        name: `External Skills (${new Date().toLocaleDateString(locale)})`,
        tool: 'generic',
        scopes: {
          roomIds: 'all',
          capabilities: ALL_EXTERNAL_CAPABILITIES,
          writebackRoomId: null,
        },
      })
      setMintedToken(created.token)
      setCopied(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const copyToken = async (): Promise<void> => {
    if (!mintedToken) return
    try {
      if (window.nxcore?.clipboard) {
        await window.nxcore.clipboard.writeText(mintedToken)
      } else {
        await navigator.clipboard.writeText(mintedToken)
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard error does not block displaying the token.
    }
  }

  const updatedLabel = status?.updatedAt && !Number.isNaN(new Date(status.updatedAt).getTime())
    ? `${formatBytes(status.sizeBytes)} · ${new Date(status.updatedAt).toLocaleString(locale)}`
    : t('surface:settings.externalSkillsNotGenerated')

  return (
    <section id="settings-external-skills" className="reality-settings-section settings-anchor-section" aria-labelledby="external-skills-settings-title">
      <header>
        <span className="data-migration-icon"><Package aria-hidden="true" /></span>
        <div>
          <h2 id="external-skills-settings-title">{t('surface:settings.externalSkillsTitle')}</h2>
          <p>{t('surface:settings.externalSkillsDescription')}</p>
        </div>
      </header>

      <div className="reality-setting-row">
        <div>
          <strong>{status?.fileName ?? t('surface:settings.externalSkillsArchiveLabel')}</strong>
          <small>{updatedLabel}</small>
          {status?.zipPath ? <small><code>{status.zipPath}</code></small> : null}
          {status?.gatewayUrl ? <small>MCP: <code>{status.gatewayUrl}</code></small> : null}
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="primary-button"
            disabled={busy !== null || !agentAccess?.openSkillsBundleFolder}
            onClick={() => void openFolder()}
          >
            {busy === 'open' ? <LoaderCircle className="spin" aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}
            {t('surface:settings.externalSkillsOpenFolder')}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null || !agentAccess?.exportSkillsBundle}
            onClick={() => void rebuild()}
          >
            {busy === 'rebuild' ? <LoaderCircle className="spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            {t('surface:settings.externalSkillsRebuild')}
          </button>
        </div>
      </div>

      {status?.skillDirs?.length ? (
        <div className="reality-setting-row">
          <div>
            <strong>{t('surface:settings.externalSkillsIncludedSkills')}</strong>
            <small>{status.skillDirs.join(' · ')}</small>
          </div>
        </div>
      ) : null}

      <div className="reality-setting-row">
        <div>
          <strong>{t('surface:settings.externalSkillsMintToken')}</strong>
          <small>{t('surface:settings.externalSkillsMintTokenHint')}</small>
          {mintedToken ? (
            <small>
              {t('surface:settings.externalSkillsTokenCreated')}: <code>{mintedToken}</code>
            </small>
          ) : null}
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {mintedToken ? (
            <button type="button" className="secondary-button" onClick={() => void copyToken()}>
              {copied ? <Check aria-hidden="true" /> : <ClipboardCopy aria-hidden="true" />}
              {copied ? t('surface:settings.externalSkillsCopied') : t('surface:settings.externalSkillsCopy')}
            </button>
          ) : null}
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null || !agentAccess?.createConnection}
            onClick={() => void mintFullAccessToken()}
          >
            {busy === 'token' ? <LoaderCircle className="spin" aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
            {t('surface:settings.externalSkillsMintToken')}
          </button>
        </div>
      </div>

      <div className="reality-setting-row">
        <div>
          <small>{t('surface:settings.externalSkillsUsageHint')}</small>
        </div>
      </div>

      {error ? <p className="settings-danger-error" role="alert">{error}</p> : null}
    </section>
  )
}
