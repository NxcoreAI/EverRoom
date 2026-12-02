import { Search } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { CONNECT_DIALOG_TITLE_ID, type ConnectGroupFilter } from './connectFilter'

const GROUP_LABEL = {
  all: 'faWorkbench:connect.groupAll',
  local: 'surface:connectSourceMenu.groupLocal',
  cloud: 'surface:connectSourceMenu.groupCloud',
  import: 'surface:connectSourceMenu.groupImport',
} as const

/** “连接应用”弹窗的头部：标题、已连接数、搜索和分类。状态由数据源页持有。 */
export function ConnectDialogBar({
  connected,
  attention,
  query,
  group,
  onQueryChange,
  onGroupChange,
}: {
  connected: number
  /** 状态异常、需要人看一眼的个数；为 0 时不显示。 */
  attention: number
  query: string
  group: ConnectGroupFilter
  onQueryChange: (query: string) => void
  onGroupChange: (group: ConnectGroupFilter) => void
}) {
  const { t } = useLocale()
  return (
    <header className="fa-connect-bar">
      <div className="fa-connect-title">
        <h1 id={CONNECT_DIALOG_TITLE_ID}>{t('faWorkbench:connect.title')}</h1>
        <p className="fa-connect-count">
          <span>{t('faWorkbench:connect.connectedCount', { n: connected })}</span>
          {attention > 0 ? (
            <span className="fa-connect-attention">{t('surface:sources.countNeedsAttention', { count: attention })}</span>
          ) : null}
        </p>
      </div>
      <label className="fa-connect-search">
        <Search strokeWidth={1.8} aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder={t('faWorkbench:connect.searchPlaceholder')}
          aria-label={t('faWorkbench:connect.searchPlaceholder')}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </label>
      <div className="fa-connect-groups" role="radiogroup" aria-label={t('faWorkbench:connect.groupLabel')}>
        {(Object.keys(GROUP_LABEL) as ConnectGroupFilter[]).map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={group === id}
            className="fa-connect-chip"
            onClick={() => onGroupChange(id)}
          >
            {t(GROUP_LABEL[id])}
          </button>
        ))}
      </div>
    </header>
  )
}
