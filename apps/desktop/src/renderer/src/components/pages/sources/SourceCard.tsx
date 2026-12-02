import { AlertTriangle, ArrowLeftRight, LogOut, Pause, Play, RefreshCw, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'

import type { DataSourceSummary } from '../../../../../shared/sources'
import type { ConnectorConnection, SyncRun, SyncScope } from '@nxcore/connector-contract'
import type { ObsidianVaultBinding, ObsidianVaultCandidate } from '../../../../../shared/obsidian'
import { formatBytes, formatDate } from './sourceFormatters'
import { GLYPH_KINDS, SourceIcon, glyphTone, type SourceGlyphTone, type SourceIconKind } from './SourceIcon'
import {
  CONNECTION_STATUS_TONES,
  localCardTone,
  providerIconKind,
  providerLabel,
  SOURCE_STATUS_TONES,
  type StateTone,
} from './sourceKinds'
import { useLocale, type Translate } from '@/i18n/LocaleContext'

type CardProps = { busy: boolean; onOpen: () => void }

/** 状态 pill（色点 + 文案）。 */
function StatePill({ tone, label }: { tone: StateTone; label: string }) {
  return (
    <span className="src-state" data-tone={tone}>
      <i className="dot" aria-hidden="true" />
      {label}
    </span>
  )
}

/** 卡片骨架：头（logo/名称/状态）+ 内容 + 底部时间。 */
function CardShell({
  tone,
  logo,
  logoTone,
  name,
  subtitle,
  state,
  children,
  time,
  actions,
  busy,
  onOpen,
}: CardProps & {
  tone: 'ok' | 'syncing' | 'paused' | 'attention'
  logo: ReactNode
  /** glyph 类 logo 的语义色调（品牌 logo 不传）。 */
  logoTone?: SourceGlyphTone
  name: string
  subtitle: string
  state: ReactNode
  children?: ReactNode
  time?: ReactNode
  actions?: ReactNode
}) {
  return (
    <article className="src-card" data-tone={tone} role="button" tabIndex={0} aria-haspopup="dialog"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() }
      }}
    >
      <header className="src-card-head">
        <span className="src-card-logo" data-tone={logoTone}>{logo}</span>
        <div className="src-card-title">
          <h3>{name}</h3>
          <small title={subtitle}>{subtitle}</small>
        </div>
        {state}
      </header>
      {children}
      <footer className="src-card-foot">
        <span className="src-card-time">{time}</span>
      </footer>
      {actions ? <span className="src-card-actions" onClick={(event) => event.stopPropagation()}>{actions}</span> : null}
    </article>
  )
}

/** 统计三连：数字 + 单位（单位是数据标签,非功能说明）。 */
function Stats({ items }: { items: Array<{ value: string; label: string }> }) {
  return (
    <div className="src-card-stats">
      {items.map((item) => (
        <div key={item.label}><b>{item.value}</b><small>{item.label}</small></div>
      ))}
    </div>
  )
}

/** 本地来源卡（识别文件夹/GitHub 等本地数据源）。 */
export function LocalSourceCard({
  source,
  busy,
  onOpen,
  onSync,
  onTogglePaused,
  onClear,
}: CardProps & {
  source: DataSourceSummary
  onSync: () => void
  onTogglePaused: () => void
  onClear: () => void
}) {
  const { locale, t } = useLocale()
  const busyAction = busy || source.status === 'syncing'
  const resumable = source.status === 'paused' || source.status === 'disconnected' || source.status === 'error'
  const syncable = source.status === 'connected'
  return (
    <CardShell
      tone={localCardTone(source.status)}
      logo={<SourceIcon kind={source.kind as SourceIconKind} className={GLYPH_KINDS.has(source.kind as SourceIconKind) ? 'glyph' : ''} />}
      logoTone={GLYPH_KINDS.has(source.kind as SourceIconKind) ? glyphTone(source.kind as SourceIconKind) : undefined}
      name={source.name}
      subtitle={source.rootPath}
      state={<StatePill tone={SOURCE_STATUS_TONES[source.status]} label={t(`surface:sourceTable.${source.status === 'connected' ? 'synced' : source.status === 'syncing' ? 'syncing' : source.status === 'paused' ? 'paused' : source.status === 'disconnected' ? 'disconnected' : 'syncFailed'}`)} />}
      time={source.lastSyncedAt ? t('surface:sourceCard.syncedAtTime', { time: formatDate(source.lastSyncedAt, locale, t) }) : t('surface:sourceFormatters.notSyncedYet')}
      busy={busy}
      onOpen={onOpen}
      actions={
        <>
          {syncable ? <button type="button" className="src-mini-btn" aria-label={t('surface:sourceCard.syncNow')} title={t('surface:sourceCard.syncNow')} disabled={busyAction} onClick={onSync}><RefreshCw aria-hidden="true" strokeWidth={2} /></button> : null}
          <button type="button" className="src-mini-btn" aria-label={t(resumable ? 'surface:sourceTable.resumeSync' : 'surface:sourceTable.pauseSync')} title={t(resumable ? 'surface:sourceTable.resumeSync' : 'surface:sourceTable.pauseSync')} disabled={busy} onClick={onTogglePaused}>
            {resumable ? <Play aria-hidden="true" strokeWidth={2} /> : <Pause aria-hidden="true" strokeWidth={2} />}
          </button>
          <button type="button" className="src-mini-btn danger" aria-label={t('surface:sourceTable.clearDataName', { name: source.name })} title={t('surface:sourceTable.clearDataKeepFolder')} disabled={busy} onClick={onClear}>
            <Trash2 aria-hidden="true" strokeWidth={2} />
          </button>
        </>
      }
    >
      <Stats items={[
        { value: source.fileCount.toLocaleString(), label: t('surface:sourceTable.files') },
        { value: formatBytes(source.totalBytes), label: t('surface:sourceTable.size') },
        { value: source.versionCount.toLocaleString(), label: t('surface:sourceCard.versions') },
      ]} />
    </CardShell>
  )
}

/** Obsidian 聚合卡（全部 vault + 待导入候选）。 */
export function ObsidianSourceCard({
  vaults,
  candidates,
  busy,
  onOpen,
  onRescan,
}: CardProps & {
  vaults: ObsidianVaultBinding[]
  candidates: ObsidianVaultCandidate[]
  onRescan: () => void
}) {
  const { locale, t } = useLocale()
  const pending = candidates.filter((candidate) => !candidate.mountedVaultId)
  const projectCount = vaults.length + pending.length
  const fileCount = [...vaults, ...pending].reduce((total, item) => total + item.noteCount + item.attachmentCount, 0)
  const noteCount = [...vaults, ...pending].reduce((total, item) => total + item.noteCount, 0)
  const partlyOffline = vaults.some((vault) => vault.status !== 'connected')
  const tone = partlyOffline ? 'attention' : pending.length > 0 ? 'paused' : 'ok'
  const updatedAt = vaults.reduce<string | null>((latest, vault) => !latest || vault.updatedAt > latest ? vault.updatedAt : latest, null)
  return (
    <CardShell
      tone={tone}
      logo={<SourceIcon kind="obsidian-vault" />}
      name="Obsidian"
      subtitle={pending.length > 0
        ? t('surface:sources.obsidianProjectsWithPending', { watched: vaults.length, pending: pending.length })
        : t('surface:sources.obsidianWatchedProjects', { count: vaults.length })}
      state={<StatePill tone={partlyOffline ? 'danger' : pending.length > 0 ? 'paused' : 'ok'} label={t(partlyOffline ? 'surface:sources.partlyOffline' : pending.length > 0 ? 'surface:sources.pendingImport' : 'surface:sourceTable.synced')} />}
      time={updatedAt ? t('surface:sourceCard.syncedAtTime', { time: formatDate(updatedAt, locale, t) }) : undefined}
      busy={busy}
      onOpen={onOpen}
      actions={
        <button type="button" className="src-mini-btn" aria-label={t('surface:sources.rescanObsidian')} title={t('surface:sources.rescanObsidian')} disabled={busy} onClick={onRescan}>
          <RefreshCw aria-hidden="true" strokeWidth={2} />
        </button>
      }
    >
      <Stats items={[
        { value: fileCount.toLocaleString(), label: t('surface:sourceTable.files') },
        { value: noteCount.toLocaleString(), label: t('surface:sourceCard.notes') },
        { value: projectCount.toLocaleString(), label: t('surface:sourceCard.projects') },
      ]} />
      {pending.length > 0 ? <span className="src-card-chip">{t('surface:sourceCard.pendingProjects', { count: pending.length })}</span> : null}
    </CardShell>
  )
}

/** 云服务卡（mail/calendar/docs 连接器连接）。 */
export function CloudSourceCard({
  connection,
  scopes,
  runs,
  totals,
  docs,
  busy,
  onOpen,
  onSync,
  onToggleEnabled,
  onPurge,
  onReplaceAccount,
}: CardProps & {
  connection: ConnectorConnection
  scopes: SyncScope[]
  runs: SyncRun[]
  /** 连接已同步记录总数（mail/calendar）；缺省隐藏对应统计。 */
  totals?: { mail: number; calendar: number }
  /** docs 类连接（飞书/Notion）导入侧汇总：documents=列举缓存可见数，imported=已落 Room。 */
  docs?: { documents: number; imported: number; listed: boolean }
  onSync: () => void
  onToggleEnabled: () => void
  onPurge: () => void
  /** 重新授权同一 provider（单槽位:新账号顶替现有连接）；缺省不显示。 */
  onReplaceAccount?: () => void
}) {
  const { locale, t } = useLocale()
  const logoKind = providerIconKind(connection.provider)
  const logoIsGlyph = GLYPH_KINDS.has(logoKind)
  const active = connection.status === 'active'
  const mailbox = connection.provider === 'gmail' || connection.provider === 'outlook'
  const calendarScopes = connection.provider === 'google-calendar'
  const docsProvider = connection.provider === 'feishu' || connection.provider === 'notion'
  const lastRun = runs.length ? runs.reduce((latest, run) => (run.startedAt > latest.startedAt ? run : latest)) : null
  const running = scopes.some((scope) => scope.state === 'running')
    || runs.some((run) => run.status === 'running' || run.status === 'queued')
  // 增量同步依赖全量落下的游标：初始（全量）同步完成前不可用。
  const initialSyncDone = scopes.length > 0 && scopes.every((scope) => scope.state === 'disabled' || scope.sourceCursor)
  const tone = connection.status === 'error' ? 'attention' : running ? 'syncing' : active ? 'ok' : 'paused'
  const stateLabel = running
    ? t('surface:sourceTable.syncing')
    : t(`surface:connector.${connection.status === 'active' ? 'active' : connection.status === 'disabled' ? 'statusDisabled' : 'reauthorizationRequired'}`)
  return (
    <CardShell
      tone={tone}
      logo={<SourceIcon kind={logoKind} className={logoIsGlyph ? 'glyph' : ''} />}
      logoTone={logoIsGlyph ? glyphTone(logoKind) : undefined}
      name={providerLabel(connection.provider)}
      subtitle={connection.connectionName}
      state={<StatePill tone={running ? 'run' : CONNECTION_STATUS_TONES[connection.status]} label={stateLabel} />}
      time={lastRun?.finishedAt || lastRun?.startedAt ? t('surface:sourceCard.syncedAtTime', { time: formatDate(lastRun.finishedAt ?? lastRun.startedAt, locale, t) }) : t('surface:connector.notSyncedYet')}
      busy={busy}
      onOpen={onOpen}
      actions={
        <>
          {onReplaceAccount ? <button type="button" className="src-mini-btn" aria-label={t('surface:sources.replaceAccount')} title={t('surface:sources.replaceAccount')} disabled={busy} onClick={onReplaceAccount}><ArrowLeftRight aria-hidden="true" strokeWidth={2} /></button> : null}
          {active && !docsProvider ? <button type="button" className="src-mini-btn" aria-label={t('surface:connector.incrementalSync')} title={t('surface:connector.incrementalSync')} disabled={busy || running || !initialSyncDone} onClick={onSync}><RefreshCw aria-hidden="true" strokeWidth={2} /></button> : null}
          <button type="button" className="src-mini-btn" aria-label={t(active ? 'surface:connector.disableConnection' : 'surface:sourceCard.enableConnection')} title={t(active ? 'surface:connector.disableConnection' : 'surface:sourceCard.enableConnection')} disabled={busy} onClick={onToggleEnabled}>
            {active ? <Pause aria-hidden="true" strokeWidth={2} /> : <Play aria-hidden="true" strokeWidth={2} />}
          </button>
          <button type="button" className="src-mini-btn danger" aria-label={t('surface:connector.clearLocalData')} title={t('surface:connector.clearLocalData')} disabled={busy} onClick={onPurge}>
            <Trash2 aria-hidden="true" strokeWidth={2} />
          </button>
        </>
      }
    >
      {connection.status === 'error' && connection.updatedAt ? (
        <div className="src-card-error"><AlertTriangle aria-hidden="true" strokeWidth={1.8} />{t('surface:connector.reauthorizationRequired')}</div>
      ) : null}
      <Stats items={docsProvider
        // docs 类连接（飞书/Notion）：统计走导入侧——列举缓存的可见文档数与已导入数；
        // 从未列举过时给"未列举"占位，引导打开抽屉拉一次列表。
        ? (docs
            ? (docs.listed
                ? [
                    { value: docs.documents.toLocaleString(), label: t('surface:sourceCard.documentsStat') },
                    { value: docs.imported.toLocaleString(), label: t('surface:sourceCard.importedStat') },
                  ]
                : [{ value: '—', label: t('surface:sourceCard.documentsStat') }, { value: '0', label: t('surface:sourceCard.importedStat') }])
            : [{ value: '…', label: t('surface:sourceCard.documentsStat') }, { value: '…', label: t('surface:sourceCard.importedStat') }])
        : [
          ...(calendarScopes ? [
            ...(totals ? [{ value: totals.calendar.toLocaleString(), label: t('surface:connector.calendar') }] : []),
            { value: scopes.length.toLocaleString(), label: t('surface:connector.calendars') },
          ] : [
            ...(mailbox && totals ? [{ value: totals.mail.toLocaleString(), label: t('surface:sourceCard.syncedItems') }] : []),
            ...(!mailbox && lastRun ? [{ value: `${lastRun.processed.toLocaleString()}${lastRun.failed ? ` / ${lastRun.failed}` : ''}`, label: t('surface:sourceCard.lastSynced') }] : []),
          ]),
        ]} />
    </CardShell>
  )
}

/**
 * CLI 本地授权卡（已连接态）：飞书 lark-cli / 腾讯会议 tmeet 共用。
 * 账号名 + 导入统计 + 更换账号/断开；点开抽屉导入。
 */
export function CliAuthCard({
  icon,
  name,
  userName,
  unnamedLabel,
  stats,
  disconnectLabel,
  busy,
  onOpen,
  onReplaceAccount,
  onDisconnect,
}: {
  icon: SourceIconKind
  name: string
  userName: string | null
  unnamedLabel: string
  /** 导入侧汇总（列举缓存）；缺省不渲染统计。 */
  stats?: Array<{ value: string; label: string }>
  disconnectLabel: string
  busy: boolean
  onOpen: () => void
  onReplaceAccount: () => void
  onDisconnect: () => void
}) {
  const { t } = useLocale()
  return (
    <article
      className="src-card"
      data-tone="ok"
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() }
      }}
    >
      <header className="src-card-head">
        <span className="src-card-logo"><SourceIcon kind={icon} /></span>
        <div className="src-card-title">
          <h3>{name}</h3>
          <small>{userName ?? unnamedLabel}</small>
        </div>
        <StatePill tone="ok" label={t('surface:connector.active')} />
      </header>
      {stats ? <Stats items={stats} /> : null}
      <span className="src-card-actions" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="src-mini-btn" aria-label={t('surface:sources.replaceAccount')} title={t('surface:sources.replaceAccount')} disabled={busy} onClick={onReplaceAccount}><ArrowLeftRight aria-hidden="true" strokeWidth={1.8} /></button>
        <button type="button" className="src-mini-btn danger" aria-label={disconnectLabel} title={disconnectLabel} disabled={busy} onClick={onDisconnect}><LogOut aria-hidden="true" strokeWidth={1.8} /></button>
      </span>
    </article>
  )
}

function docsStats(docs: { documents: number; imported: number; listed: boolean } | undefined, t: Translate): Array<{ value: string; label: string }> | undefined {
  if (!docs) return undefined
  return docs.listed
    ? [
        { value: docs.documents.toLocaleString(), label: t('surface:sourceCard.documentsStat') },
        { value: docs.imported.toLocaleString(), label: t('surface:sourceCard.importedStat') },
      ]
    : [
        { value: '—', label: t('surface:sourceCard.documentsStat') },
        { value: '0', label: t('surface:sourceCard.importedStat') },
      ]
}

/** 飞书 lark-cli 授权卡（已连接态）。 */
export function FeishuAuthCard({
  userName,
  docs,
  busy,
  onOpen,
  onReplaceAccount,
  onDisconnect,
}: {
  userName: string | null
  /** 导入侧汇总（列举缓存）：documents=可见文档数，imported=已落 Room；缺省不渲染统计。 */
  docs?: { documents: number; imported: number; listed: boolean }
  busy: boolean
  onOpen: () => void
  onReplaceAccount: () => void
  onDisconnect: () => void
}) {
  const { t } = useLocale()
  return (
    <CliAuthCard
      icon="feishu"
      name={t('surface:agentAuthCard.feishu')}
      userName={userName}
      unnamedLabel={t('surface:sources.feishuUnnamedAccount')}
      stats={docsStats(docs, t)}
      disconnectLabel={t('surface:sources.feishuDisconnect')}
      busy={busy}
      onOpen={onOpen}
      onReplaceAccount={onReplaceAccount}
      onDisconnect={onDisconnect}
    />
  )
}

/** 腾讯会议 tmeet 授权卡（已连接态）：统计为可导入录制数 / 已导入数。 */
export function TencentMeetingAuthCard({
  userName,
  docs,
  busy,
  onOpen,
  onReplaceAccount,
  onDisconnect,
}: {
  userName: string | null
  /** 导入侧汇总（列举缓存）：documents=可见录制数，imported=已落 Room；缺省不渲染统计。 */
  docs?: { documents: number; imported: number; listed: boolean }
  busy: boolean
  onOpen: () => void
  onReplaceAccount: () => void
  onDisconnect: () => void
}) {
  const { t } = useLocale()
  return (
    <CliAuthCard
      icon="tencent-meeting"
      name={t('surface:agentAuthCard.tencentMeeting')}
      userName={userName}
      unnamedLabel={t('surface:sources.tencentMeetingUnnamedAccount')}
      stats={docs
        ? (docs.listed
            ? [
                { value: docs.documents.toLocaleString(), label: t('surface:sourceCard.meetingsStat') },
                { value: docs.imported.toLocaleString(), label: t('surface:sourceCard.importedStat') },
              ]
            : [
                { value: '—', label: t('surface:sourceCard.meetingsStat') },
                { value: '0', label: t('surface:sourceCard.importedStat') },
              ])
        : undefined}
      disconnectLabel={t('surface:sources.tencentMeetingDisconnect')}
      busy={busy}
      onOpen={onOpen}
      onReplaceAccount={onReplaceAccount}
      onDisconnect={onDisconnect}
    />
  )
}
