import type { ConnectorProviderSummary } from '../../../../../shared/sources'
import { matchesConnectFilter } from './connectFilter'
import { SourceIcon, glyphTone, type SourceIconKind } from './SourceIcon'
import { FALLBACK_CONNECTOR_PROVIDERS } from './useConnectorProviders'
import { useLocale } from '@/i18n/LocaleContext'

/**
 * 兼容导出：provider 注册名已开放（网关 SyncProvider 注册表），不再是闭集字面量。
 */
export type ConnectorProviderId = string

type ConnectItem = {
  key: string
  icon: SourceIconKind
  glyph?: boolean
  label: string
  group: 'local' | 'cloud' | 'import'
  /** cloud 组条目对应的连接 provider——已连接的不再出现在"待连接"里。 */
  provider?: string
  /** 已连接仍保留入口（webcal 按地址建连,可继续添加新订阅）。 */
  alwaysVisible?: boolean
  onSelect: () => void
}

function Grid({ items, busy }: { items: ConnectItem[]; busy: boolean }) {
  return (
    <div className="src-connect-grid">
      {items.map((item) => (
        <button key={item.key} type="button" className="src-connect-tile" disabled={busy} onClick={item.onSelect}>
          <span className="src-connect-tile-icon" data-tone={item.glyph ? glyphTone(item.icon) : undefined}>
            <SourceIcon kind={item.icon} className={item.glyph ? 'glyph' : ''} />
          </span>
          <span className="src-connect-tile-label"><span>{item.label}</span></span>
        </button>
      ))}
    </div>
  )
}

/**
 * 连接入口平铺（替代原右上角下拉菜单）。传 limit 时只渲染前 limit 项,
 * 超出且给了 onViewAll 则追加「查看全部」进二级页；不传 limit 按分组全量展示。
 * 传 list 时改成清单：一行一个应用，右边是“连接”，按 query 和 onlyGroup 筛（“连接应用”弹窗用）。
 */
export function ConnectGrid({
  busy,
  limit,
  onViewAll,
  list = false,
  query = '',
  onlyGroup,
  onLocalFolder,
  onObsidian,
  onGitHub,
  onGoogleDocs,
  onNotion,
  onOpenClaw,
  onCherry,
  onLocalAgentHistory,
  connectorsEnabled,
  onConnectorProvider,
  providers,
  onWebcalSubscription,
  connectedProviders,
  configuredProviders,
  onFeishuLarkAuth,
  feishuConnected,
  onTencentMeetingAuth,
  tencentMeetingConnected,
}: {
  busy: boolean
  limit?: number
  onViewAll?: () => void
  /** 清单样式：一行一个应用，右边是“连接”。 */
  list?: boolean
  /** 清单样式下按名称筛。 */
  query?: string
  /** 清单样式下只显示这一类；不给就三类都显示。 */
  onlyGroup?: 'local' | 'cloud' | 'import'
  onLocalFolder: () => void
  onObsidian: () => void
  onGitHub: () => void
  onGoogleDocs: () => void
  onNotion: () => void
  onOpenClaw: () => void
  onCherry: () => void
  onLocalAgentHistory: (provider: 'codex' | 'claude') => void
  connectorsEnabled?: boolean
  onConnectorProvider?: (provider: ConnectorProviderId) => void
  /** 网关注册表元数据（缺省回落静态清单）——mail/calendar OAuth 与 webcal 订阅由它驱动。 */
  providers?: ConnectorProviderSummary[]
  onWebcalSubscription?: () => void
  /** 已有连接的 provider 集合：这些条目从"待连接"中隐藏（OAuth 单槽位,换账号从已连接卡片的「更换账号」进）。 */
  connectedProviders?: ReadonlySet<string>
  /** SaaS 已配置 OAuth 的 provider 集合：非 null 时云端组只显示这些；null（未登录/local 模式/拉取失败）回落注册表展示。 */
  configuredProviders?: ReadonlySet<string> | null
  /** 飞书走桌面本地 lark-cli 授权（不依赖 SaaS 配置,企业外部人员可用）；提供即显示固定入口。 */
  onFeishuLarkAuth?: () => void
  feishuConnected?: boolean
  /** 腾讯会议走桌面本地 tmeet 授权；提供即显示固定入口。 */
  onTencentMeetingAuth?: () => void
  tencentMeetingConnected?: boolean
}) {
  const { t } = useLocale()
  const metadata = providers ?? FALLBACK_CONNECTOR_PROVIDERS
  const cloudOAuthItem = (item: ConnectorProviderSummary): ConnectItem => ({
    key: `oauth-${item.provider}`,
    icon: (item.iconKey as SourceIconKind) ?? 'web-page',
    label: item.label,
    group: 'cloud',
    provider: item.provider,
    onSelect: () => onConnectorProvider?.(item.provider),
  })
  // 飞书授权已换轨 lark-cli：注册表/静态清单里的 nango 条目不再渲染,由固定入口承接。
  const oauthPool = metadata.filter((item) => item.authChannel === 'nango-oauth' && !item.comingSoon && item.provider !== 'feishu')
  const webcalFeeds = metadata.filter((item) => item.authChannel === 'webcal-url' && !item.comingSoon)
  const webcalItems: ConnectItem[] = onWebcalSubscription
    ? webcalFeeds.map((item) => ({
        key: `webcal-${item.provider}`,
        icon: 'ics-calendar' as SourceIconKind,
        glyph: true,
        label: t('surface:connectSourceMenu.webcalSubscription'),
        group: 'cloud' as const,
        provider: item.provider,
        alwaysVisible: true,
        onSelect: onWebcalSubscription,
      }))
    : []
  const oauthItems: ConnectItem[] = configuredProviders
    ? // SaaS 已配置名单驱动：全类别 OAuth 源（注册表本身含 google-docs/notion，无需硬编码）。
      oauthPool.filter((item) => configuredProviders.has(item.provider)).map(cloudOAuthItem)
    : // 名单不可用：mail/calendar 注册表项 + 硬编码 docs 两条（原行为）。
      [
          { key: 'google-docs', icon: 'google-docs', label: 'Google Docs', group: 'cloud', provider: 'google-docs', onSelect: () => onConnectorProvider?.('google-docs') },
          { key: 'notion', icon: 'notion', label: 'Notion', group: 'cloud', provider: 'notion', onSelect: () => onConnectorProvider?.('notion') },
          ...oauthPool.filter((item) => item.category === 'mail' || item.category === 'calendar').map(cloudOAuthItem),
        ]
  const feishuItem: ConnectItem | null = onFeishuLarkAuth && !feishuConnected
    ? {
        key: 'feishu-lark-cli',
        icon: 'feishu',
        label: '飞书',
        group: 'cloud',
        provider: 'feishu',
        onSelect: onFeishuLarkAuth,
      }
    : null
  const tencentMeetingItem: ConnectItem | null = onTencentMeetingAuth && !tencentMeetingConnected
    ? {
        key: 'tencent-meeting-tmeet',
        icon: 'tencent-meeting',
        label: t('surface:agentAuthCard.tencentMeeting'),
        group: 'cloud',
        provider: 'tencent-meeting',
        onSelect: onTencentMeetingAuth,
      }
    : null
  const cliItems = [feishuItem, tencentMeetingItem].filter((item): item is ConnectItem => item !== null)
  const cloud: ConnectItem[] = connectorsEnabled && onConnectorProvider
    ? [...cliItems, ...oauthItems, ...webcalItems]
    : [
        ...cliItems,
        { key: 'google-docs', icon: 'google-docs', label: 'Google Docs', group: 'cloud', onSelect: onGoogleDocs },
        { key: 'notion', icon: 'notion', label: 'Notion', group: 'cloud', onSelect: onNotion },
      ]
  const visibleCloud = connectedProviders
    ? cloud.filter((item) => !item.provider || item.alwaysVisible || !connectedProviders.has(item.provider))
    : cloud
  const items: ConnectItem[] = [
    { key: 'local-folder', icon: 'folder-scan', glyph: true, label: t('surface:connectSourceMenu.localFolder'), group: 'local', onSelect: onLocalFolder },
    { key: 'obsidian', icon: 'obsidian-vault', label: 'Obsidian', group: 'local', onSelect: onObsidian },
    { key: 'github', icon: 'github', label: 'GitHub', group: 'local', onSelect: onGitHub },
    ...visibleCloud,
    { key: 'claude', icon: 'claude', label: 'Claude Code', group: 'import', onSelect: () => onLocalAgentHistory('claude') },
    { key: 'codex', icon: 'codex', label: 'Codex', group: 'import', onSelect: () => onLocalAgentHistory('codex') },
    { key: 'openclaw', icon: 'openclaw', label: 'OpenClaw', group: 'import', onSelect: onOpenClaw },
    { key: 'cherry', icon: 'cherry', glyph: true, label: 'Cherry Studio', group: 'import', onSelect: onCherry },
  ]

  if (list) {
    const rows = items.filter((item) => matchesConnectFilter([item.label], item.group, { query, group: onlyGroup ?? 'all' }))
    if (rows.length === 0) return <p className="fa-connect-empty">{t('faWorkbench:connect.noMatch')}</p>
    return (
      <div className="src-connect-list">
        {rows.map((item) => (
          <button key={item.key} type="button" className="src-connect-row" disabled={busy} onClick={item.onSelect}>
            <span className="src-connect-tile-icon src-connect-row-icon" data-tone={item.glyph ? glyphTone(item.icon) : undefined}>
              <SourceIcon kind={item.icon} className={item.glyph ? 'glyph' : ''} />
            </span>
            <span className="src-connect-row-label">{item.label}</span>
            <span className="src-connect-go">{t('faWorkbench:connect.connect')}</span>
          </button>
        ))}
      </div>
    )
  }

  if (limit !== undefined) {
    return (
      <div>
        <Grid items={items.slice(0, limit)} busy={busy} />
        {onViewAll && items.length > limit ? (
          <button type="button" className="src-connect-more" onClick={onViewAll}>
            {t('surface:sources.viewAllCounted', { count: items.length })}
          </button>
        ) : null}
      </div>
    )
  }

  const groups: Array<{ id: ConnectItem['group']; label: string }> = [
    { id: 'local', label: t('surface:connectSourceMenu.groupLocal') },
    { id: 'cloud', label: t('surface:connectSourceMenu.groupCloud') },
    { id: 'import', label: t('surface:connectSourceMenu.groupImport') },
  ]
  return (
    <div className="src-connect-groups">
      {groups.map((group) => (
        <div key={group.id} className="src-connect-group">
          <small>{group.label}</small>
          <Grid items={items.filter((item) => item.group === group.id)} busy={busy} />
        </div>
      ))}
    </div>
  )
}
