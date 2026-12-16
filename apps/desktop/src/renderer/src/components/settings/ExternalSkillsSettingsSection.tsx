import { useEffect, useState } from 'react'
import {
  Activity,
  Check,
  ClipboardCopy,
  Download,
  FolderOpen,
  KeyRound,
  LoaderCircle,
  Package,
  RefreshCw,
} from 'lucide-react'

import { useLocale } from '@/i18n/LocaleContext'
import type {
  AgentAccessSelftestDto,
  AgentAccessSkillsBundleStatusDto,
} from '../../../../shared/agent-access'
import './ExternalSkillsSettingsSection.css'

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

const SKILL_DESCRIPTIONS: Record<string, { zh: string; en: string }> = {
  'everroom-context': { zh: '总入口、路由与 CLI 兜底脚本', en: 'Hub router & bundled CLI script' },
  'everroom-profile-memory': { zh: '用户画像、写作风格与分层记忆', en: 'Profile, writing style & memory' },
  'everroom-knowledge-room': { zh: 'Room 概览、Wiki 与关系图谱', en: 'Room overview, Wiki & graph' },
  'everroom-cloud-drive': { zh: '项目挂载云盘读写与配图素材', en: 'Cloud drive read/write & images' },
  'everroom-timeline-reality': { zh: '日记、录音转写与屏幕记忆', en: 'Diary, transcripts & screen memory' },
  'everroom-fa-domain': { zh: 'FA 项目、机构、投资人与待办', en: 'FA projects, firms, investors & todos' },
  'everroom-writeback': { zh: '幂等回写、文件登记与候选提交', en: 'Idempotent writeback & file register' },
}

type SnippetTab = 'mcp' | 'cli' | 'token'

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '--'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${bytes} B`
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (window.nxcore?.clipboard) {
      await window.nxcore.clipboard.writeText(text)
    } else {
      await navigator.clipboard.writeText(text)
    }
    return true
  } catch {
    return false
  }
}

export function ExternalSkillsSettingsSection(): React.JSX.Element {
  const { t, locale } = useLocale()
  const agentAccess = window.nxcore?.agentAccess
  const [status, setStatus] = useState<AgentAccessSkillsBundleStatusDto | null>(null)
  const [activeConnections, setActiveConnections] = useState<number>(0)
  const [busy, setBusy] = useState<'load' | 'download' | 'open' | 'rebuild' | 'token' | 'selftest' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedPath, setSavedPath] = useState<string | null>(null)
  const [minted, setMinted] = useState<{ id: string; token: string } | null>(null)
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('mcp')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [selftest, setSelftest] = useState<AgentAccessSelftestDto | null>(null)

  useEffect(() => {
    if (!agentAccess?.skillsBundleStatus) return
    let cancelled = false
    setBusy('load')
    void Promise.all([
      agentAccess.skillsBundleStatus(),
      agentAccess.listConnections?.().catch(() => ({ connections: [] })) ?? Promise.resolve({ connections: [] }),
    ])
      .then(([nextStatus, connResult]) => {
        if (cancelled) return
        setStatus(nextStatus)
        setActiveConnections(connResult.connections.filter((item) => item.status === 'active').length)
        setError(null)
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (!cancelled) setBusy(null)
      })
    return () => { cancelled = true }
  }, [agentAccess])

  const flashCopy = async (key: string, value: string): Promise<void> => {
    if (!(await copyToClipboard(value))) return
    setCopiedKey(key)
    window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current))
    }, 1500)
  }

  const downloadBundle = async (): Promise<void> => {
    if (!agentAccess?.downloadSkillsBundle) return
    setBusy('download')
    setError(null)
    try {
      const outcome = await agentAccess.downloadSkillsBundle()
      setStatus(outcome.status)
      if (outcome.saved && outcome.savedPath) setSavedPath(outcome.savedPath)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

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
    setSelftest(null)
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
      setMinted({ id: created.connection.id, token: created.token })
      setActiveConnections((count) => count + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const runSelftest = async (): Promise<void> => {
    if (!minted || !agentAccess?.selftest) return
    setBusy('selftest')
    setError(null)
    try {
      setSelftest(await agentAccess.selftest(minted.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const gatewayUrl = status?.gatewayUrl || 'http://127.0.0.1:8790/v1/mcp/agents'
  const snippetContent = !minted
    ? ''
    : snippetTab === 'token'
      ? minted.token
      : snippetTab === 'cli'
        ? `export EVERROOM_URL="${gatewayUrl}"\nexport EVERROOM_TOKEN="${minted.token}"\nnode ~/.claude/skills/everroom-context/scripts/everroom-call.mjs tools`
        : JSON.stringify(
            {
              mcpServers: {
                everroom: {
                  type: 'http',
                  url: gatewayUrl,
                  headers: { Authorization: `Bearer ${minted.token}` },
                },
              },
            },
            null,
            2,
          )

  const updatedLabel = status?.updatedAt && !Number.isNaN(new Date(status.updatedAt).getTime())
    ? `${formatBytes(status.sizeBytes)} · ${new Date(status.updatedAt).toLocaleString(locale)}`
    : t('surface:settings.externalSkillsNotGenerated')
  const isZh = locale.startsWith('zh')

  return (
    <section id="settings-external-skills" className="reality-settings-section settings-anchor-section" aria-labelledby="external-skills-settings-title">
      <header>
        <span className="data-migration-icon"><Package strokeWidth={1.8} aria-hidden="true" /></span>
        <div>
          <h2 id="external-skills-settings-title">{t('surface:settings.externalSkillsTitle')}</h2>
          <p>{t('surface:settings.externalSkillsDescription')}</p>
        </div>
      </header>

      <div className="reality-setting-row">
        <div>
          <div className="ext-skills-head">
            <strong>{status?.fileName ?? t('surface:settings.externalSkillsArchiveLabel')}</strong>
            <span className="ext-skills-badge" data-tone={status?.exists ? 'ok' : undefined}>
              {status?.exists ? t('surface:settings.externalSkillsReady') : t('surface:settings.externalSkillsPending')}
            </span>
          </div>
          <small>{updatedLabel}</small>
        </div>
        <div className="ext-skills-actions">
          <button
            type="button"
            className="primary-button"
            disabled={busy !== null || !agentAccess?.downloadSkillsBundle}
            onClick={() => void downloadBundle()}
          >
            {busy === 'download' ? <LoaderCircle className="spin" strokeWidth={1.8} aria-hidden="true" /> : <Download strokeWidth={1.8} aria-hidden="true" />}
            {t('surface:settings.externalSkillsDownload')}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null || !agentAccess?.openSkillsBundleFolder}
            onClick={() => void openFolder()}
          >
            {busy === 'open' ? <LoaderCircle className="spin" strokeWidth={1.8} aria-hidden="true" /> : <FolderOpen strokeWidth={1.8} aria-hidden="true" />}
            {t('surface:settings.externalSkillsOpenFolder')}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy !== null || !agentAccess?.exportSkillsBundle}
            onClick={() => void rebuild()}
          >
            {busy === 'rebuild' ? <LoaderCircle className="spin" strokeWidth={1.8} aria-hidden="true" /> : <RefreshCw strokeWidth={1.8} aria-hidden="true" />}
            {t('surface:settings.externalSkillsRebuild')}
          </button>
        </div>
      </div>

      {savedPath ? (
        <p className="ext-skills-saved-note" role="status">
          {t('surface:settings.externalSkillsDownloadedTo', { path: savedPath })}
        </p>
      ) : null}

      {status?.gatewayUrl || status?.zipPath ? (
        <div className="ext-skills-meta-list">
          {status?.gatewayUrl ? (
            <div className="ext-skills-meta-item">
              <span className="ext-skills-meta-label">{t('surface:settings.externalSkillsGatewayLabel')}</span>
              <code className="ext-skills-meta-code" title={status.gatewayUrl}>{status.gatewayUrl}</code>
              <button type="button" className="ext-skills-inline-copy" onClick={() => void flashCopy('url', status.gatewayUrl!)}>
                {copiedKey === 'url' ? <Check strokeWidth={1.8} aria-hidden="true" /> : <ClipboardCopy strokeWidth={1.8} aria-hidden="true" />}
                {copiedKey === 'url' ? t('surface:settings.externalSkillsCopied') : t('surface:settings.externalSkillsCopyAction')}
              </button>
            </div>
          ) : null}
          {status?.zipPath ? (
            <div className="ext-skills-meta-item">
              <span className="ext-skills-meta-label">{t('surface:settings.externalSkillsCachePathLabel')}</span>
              <code className="ext-skills-meta-code" title={status.zipPath}>{status.zipPath}</code>
              <button type="button" className="ext-skills-inline-copy" onClick={() => void flashCopy('path', status.zipPath)}>
                {copiedKey === 'path' ? <Check strokeWidth={1.8} aria-hidden="true" /> : <ClipboardCopy strokeWidth={1.8} aria-hidden="true" />}
                {copiedKey === 'path' ? t('surface:settings.externalSkillsCopied') : t('surface:settings.externalSkillsCopyAction')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {status?.skillDirs?.length ? (
        <div className="ext-skills-block">
          <div className="ext-skills-block-head">
            <strong>{t('surface:settings.externalSkillsIncludedSkills')}</strong>
            <span className="ext-skills-badge">{t('surface:settings.externalSkillsCount', { count: status.skillDirs.length })}</span>
          </div>
          <div className="ext-skills-grid">
            {status.skillDirs.map((dir) => {
              const desc = SKILL_DESCRIPTIONS[dir]
              return (
                <div key={dir} className="ext-skills-chip">
                  <code>{dir}</code>
                  {desc ? <span>{isZh ? desc.zh : desc.en}</span> : null}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      <div className="ext-skills-block">
        <div className="ext-skills-block-head">
          <div>
            <div className="ext-skills-head">
              <strong>{t('surface:settings.externalSkillsMintToken')}</strong>
              {activeConnections > 0 ? (
                <span className="ext-skills-badge">
                  {t('surface:settings.externalSkillsActiveConnections', { count: activeConnections })}
                </span>
              ) : null}
            </div>
            <small>{t('surface:settings.externalSkillsMintTokenHint')}</small>
          </div>
          <div className="ext-skills-actions">
            {minted && agentAccess?.selftest ? (
              <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void runSelftest()}>
                {busy === 'selftest' ? <LoaderCircle className="spin" strokeWidth={1.8} aria-hidden="true" /> : <Activity strokeWidth={1.8} aria-hidden="true" />}
                {t('surface:settings.externalSkillsSelftest')}
              </button>
            ) : null}
            <button
              type="button"
              className="secondary-button"
              disabled={busy !== null || !agentAccess?.createConnection}
              onClick={() => void mintFullAccessToken()}
            >
              {busy === 'token' ? <LoaderCircle className="spin" strokeWidth={1.8} aria-hidden="true" /> : <KeyRound strokeWidth={1.8} aria-hidden="true" />}
              {t('surface:settings.externalSkillsMintToken')}
            </button>
          </div>
        </div>

        {minted ? (
          <div className="ext-skills-snippet">
            <div className="ext-skills-snippet-bar">
              <div className="ext-skills-tabs" role="tablist">
                {(['mcp', 'cli', 'token'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={snippetTab === tab}
                    data-active={String(snippetTab === tab)}
                    onClick={() => setSnippetTab(tab)}
                  >
                    {tab === 'mcp'
                      ? t('surface:settings.externalSkillsTabMcp')
                      : tab === 'cli'
                        ? t('surface:settings.externalSkillsTabCli')
                        : t('surface:settings.externalSkillsTabToken')}
                  </button>
                ))}
              </div>
              <button type="button" className="ext-skills-inline-copy" onClick={() => void flashCopy('snippet', snippetContent)}>
                {copiedKey === 'snippet' ? <Check strokeWidth={1.8} aria-hidden="true" /> : <ClipboardCopy strokeWidth={1.8} aria-hidden="true" />}
                {copiedKey === 'snippet' ? t('surface:settings.externalSkillsCopied') : t('surface:settings.externalSkillsCopy')}
              </button>
            </div>
            <pre className="ext-skills-code">{snippetContent}</pre>
            {selftest ? (
              <div className="ext-skills-selftest">
                {(['list', 'search', 'fetch', 'submit'] as const).map((step) => {
                  const st = selftest.steps[step].status
                  const ok = st === 'ok' || st === 'empty' || st === 'pending_review'
                  return (
                    <span key={step} className="ext-skills-badge" data-tone={ok ? 'ok' : undefined}>
                      {step}: {st}
                    </span>
                  )
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="ext-skills-block">
        <strong>{t('surface:settings.externalSkillsGuideTitle')}</strong>
        <ol className="ext-skills-steps">
          <li>{t('surface:settings.externalSkillsStep1')}</li>
          <li>{t('surface:settings.externalSkillsStep2')}</li>
          <li>{t('surface:settings.externalSkillsStep3')}</li>
        </ol>
      </div>

      {error ? <p className="settings-danger-error" role="alert">{error}</p> : null}
    </section>
  )
}
