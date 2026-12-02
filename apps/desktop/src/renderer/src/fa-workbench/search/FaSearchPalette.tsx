/**
 * 搜索面板：侧栏的搜索按钮、⌘K 打开。工作台里展示的数据都从这里找得到。
 *
 * 上面是输入框，下面一排分类（全部、项目、投资人、事件、日程、通讯录、待办、资料、对话），再下面是结果。
 * 选“全部”时按类分组，每类列前几条，右边能点进那一类；选了某一类只列那一类。
 * 没有输入时列的是最近打开、即将开始的日程、快到期的待办。
 *
 * 结构化的数据在内存里当场匹配，打字即出；文件、文档、对话的内容要问网关，稍后并进“资料”“对话”两类。
 * 键盘：上下键选，回车打开，Esc 关掉。用输入法打字的过程中结果不动，选好了字才换。
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type CompositionEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight, Search, X } from 'lucide-react'
import type { PageId } from '@/data/navigation'
import '@/components/search/search-i18n'
import { useLocale } from '@/i18n/LocaleContext'
import type { SearchHitDto } from '../../../../shared/search'
import type { FaPresenceMood } from '../../../../shared/fa-workbench'
import { useFaLibrary } from '../content/FaLibrary'
import { useFaProjectList } from '../content/FaProjectList'
import { useFaToday } from '../FaWorkbenchContext'
import { useFaSearchClock } from './clock'
import { contentGroups, contentTypesFor, FA_SEARCH_CONTENT_LIMIT, FA_SEARCH_CONTENT_MAX_QUERY } from './content'
import { buildFaSearchIndex, type FaSearchIndex } from './index'
import { hasSearchableChar } from './match'
import { useFaSearchOpen } from './navigate'
import { queryFa, type FaSearchQueryResult } from './query'
import { faRecents } from './recent'
import { FaSearchRow } from './FaSearchRow'
import type { FaSearchCategory, FaSearchHit, FaSearchTab } from './types'
import './search.css'

export interface SearchPaletteProps {
  open: boolean
  onClose: () => void
  onNavigate: (page: PageId) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  onOpenSession: (hit: SearchHitDto) => void
  onOpenFile: (fileId: string) => void
}

type PanelProps = Omit<SearchPaletteProps, 'open'>

const TABS: ReadonlyArray<{ id: FaSearchTab; label: string }> = [
  { id: 'all', label: 'search:cat.all' },
  { id: 'project', label: 'search:cat.project' },
  { id: 'investor', label: 'search:cat.investor' },
  { id: 'event', label: 'search:cat.event' },
  { id: 'schedule', label: 'search:cat.schedule' },
  { id: 'team', label: 'search:cat.team' },
  { id: 'todo', label: 'search:cat.todo' },
  { id: 'material', label: 'search:cat.material' },
  { id: 'chat', label: 'search:cat.chat' },
]
const CATEGORY_LABEL: Record<FaSearchCategory, string> = {
  project: 'search:cat.project', investor: 'search:cat.investor', event: 'search:cat.event', schedule: 'search:cat.schedule',
  team: 'search:cat.team', todo: 'search:cat.todo', material: 'search:cat.material', chat: 'search:cat.chat',
}
const SUGGEST_LABEL = { recent: 'search:group.recent', upcoming: 'search:group.upcoming' } as const

/** 全文检索的结果。key 是“这份结果对应哪一次输入”：和现在要的不一样，就是在搜或者在等。 */
interface ContentState {
  key: string
  material: FaSearchHit[]
  chat: FaSearchHit[]
  /** 网关里还有多少条内容没进全文索引。 */
  pending: number
  failed: boolean
}

const NO_CONTENT: ContentState = { key: '', material: [], chat: [], pending: 0, failed: false }
/** 问网关以前先等一下，连续打字时不每个字都问。 */
const CONTENT_DELAY = 160
/** 索引还在建的时候隔多久再问一次。 */
const CONTENT_RETRY = 3000

/** 打开的时候才把面板挂上来：每次打开都是干净的（字清空、回到“全部”），索引也只在开着的时候建。 */
export function SearchPalette({ open, ...rest }: SearchPaletteProps): ReactNode | null {
  return open ? <FaSearchPanel {...rest} /> : null
}

function FaSearchPanel({ onClose, onNavigate, onOpenDocument, onOpenSession, onOpenFile }: PanelProps) {
  const { t, locale } = useLocale()
  const { rows, error: rowsError } = useFaLibrary()
  const projects = useFaProjectList()
  const { data: today } = useFaToday()
  const now = useFaSearchClock()
  const baseId = useId()

  const [text, setText] = useState('')
  /** 用来搜的字。用输入法打字的过程中 text 在变，它不变。 */
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<FaSearchTab>('all')
  const [picked, setPicked] = useState<string | null>(null)
  const [recents] = useState((): string[] => faRecents())
  const [content, setContent] = useState<ContentState>(NO_CONTENT)
  const [retry, setRetry] = useState(0)
  const composing = useRef(false)
  const left = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // 关掉以后焦点还给它原来的地方（侧栏的搜索按钮、刚才在用的输入框）。点了结果跳走的不管。
  const opener = useRef<HTMLElement | null>(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null)
  const openHit = useFaSearchOpen({ onNavigate, onOpenDocument, onOpenSession, onOpenFile })

  useEffect(() => {
    inputRef.current?.focus()
    const back = opener.current
    return () => { if (!left.current) back?.focus?.() }
  }, [])

  const [index, setIndex] = useState<FaSearchIndex | null>(null)
  const inbox = useMemo(() => (today ? [...today.single, ...today.batch] : []), [today])
  useEffect(() => {
    if (!rows) return
    // 先把面板画出来，下一拍再建索引：建一次要几十毫秒，放在画的那一帧里，打开面板会晚一拍才看得见。
    const timer = window.setTimeout(() => { setIndex(buildFaSearchIndex({ rows, projects, inbox, t, locale, now })) }, 0)
    return () => { window.clearTimeout(timer) }
  }, [rows, projects, inbox, t, locale, now])
  const moods = useMemo(() => new Map(projects.map((project) => [project.roomId, project.near.mood] as const)), [projects])
  const moodOf = useCallback((roomId: string): FaPresenceMood => moods.get(roomId) ?? 'calm', [moods])

  // 要不要问网关：这次输入有能搜的字，选的标签页里有靠内容搜的类，并且这条通道在。
  const searchable = hasSearchableChar(query)
  const contentApi = typeof window !== 'undefined' && typeof window.nxcore?.search?.invoke === 'function'
  const contentTypes = searchable ? contentTypesFor(tab) : null
  const contentKey = contentTypes && contentApi ? `${contentTypes.join(',')}|${query}` : null
  const contentReady = contentKey === null || content.key === contentKey

  useEffect(() => {
    if (contentKey === null || index === null) return
    let cancelled = false
    const run = (): void => {
      const types = contentTypesFor(tab)
      const api = window.nxcore?.search
      if (!types || !api) return
      // 网关一次最多收 2048 个字。输入得再长，前一段也够全文检索用了。
      api.invoke({ query: query.slice(0, FA_SEARCH_CONTENT_MAX_QUERY), types, limit: FA_SEARCH_CONTENT_LIMIT, offset: 0 }).then(
        (page) => {
          if (cancelled) return
          const groups = contentGroups(page.items, index, query, { t, now })
          setContent({ key: contentKey, ...groups, pending: page.scope.pendingCount, failed: false })
        },
        () => {
          if (!cancelled) setContent((current) => ({ key: contentKey, material: [], chat: [], pending: current.pending, failed: true }))
        },
      )
    }
    const timer = window.setTimeout(run, CONTENT_DELAY)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [contentKey, index, retry, tab, query, t, now])

  // 索引还在建：隔一会儿再问一次，新进索引的内容才搜得到。
  useEffect(() => {
    if (contentKey === null || content.pending === 0) return
    const timer = window.setTimeout(() => { setRetry((value) => value + 1) }, CONTENT_RETRY)
    return () => { window.clearTimeout(timer) }
  }, [contentKey, content.pending, retry])

  const result = useMemo<FaSearchQueryResult | null>(() => (index
    ? queryFa({
      index, text: query, tab, recents,
      content: contentReady ? { material: content.material, chat: content.chat } : undefined,
    })
    : null), [index, query, tab, recents, contentReady, content.material, content.chat])
  const groups = useMemo(() => result?.groups ?? [], [result])
  const rowsInView = useMemo(() => groups.flatMap((group) => group.hits), [groups])
  const rowAt = useMemo(() => new Map(rowsInView.map((hit, at) => [hit.doc.key, at] as const)), [rowsInView])
  // 选中的那一条不在结果里了（字改了、换了分类）就落到第一条。
  const pickedKey = rowAt.has(picked ?? '') ? picked : rowsInView[0]?.doc.key ?? null
  const pickedAt = pickedKey === null ? -1 : rowAt.get(pickedKey) ?? -1

  useEffect(() => {
    if (pickedAt < 0) return
    document.getElementById(`${baseId}-opt-${String(pickedAt)}`)?.scrollIntoView({ block: 'nearest' })
  }, [baseId, pickedAt, rowsInView])

  const open = (hit: FaSearchHit): void => {
    left.current = true
    openHit(hit)
    onClose()
  }

  const onChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.currentTarget.value
    setText(value)
    if (!composing.current) setQuery(value)
  }
  const onCompositionEnd = (event: CompositionEvent<HTMLInputElement>): void => {
    composing.current = false
    setQuery(event.currentTarget.value)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // 用输入法选字时的回车和 Esc 是给输入法的。
    if (event.nativeEvent.isComposing || composing.current) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (rowsInView.length === 0) return
      const next = Math.max(0, Math.min(rowsInView.length - 1, pickedAt + (event.key === 'ArrowDown' ? 1 : -1)))
      setPicked(rowsInView[next]!.doc.key)
      return
    }
    if (event.key === 'Enter') {
      const hit = pickedAt >= 0 ? rowsInView[pickedAt] : undefined
      if (!hit) return
      event.preventDefault()
      open(hit)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }
  // Tab 不跑出面板：输入框和分类按钮之间转圈。
  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return
    const stops = rootRef.current?.querySelectorAll<HTMLElement>('input, button')
    if (!stops || stops.length === 0) return
    const first = stops[0]!
    const last = stops[stops.length - 1]!
    const active = document.activeElement
    if (event.shiftKey && (active === first || !rootRef.current?.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }
  const onBackdrop = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) onClose()
  }
  const clear = (): void => {
    setText('')
    setQuery('')
    inputRef.current?.focus()
  }

  const showEmpty = !result?.suggested && searchable && rowsInView.length === 0 && contentReady && index !== null && !rowsError

  return (
    <div className="fa-srch-overlay" onMouseDown={onBackdrop}>
      <div className="fa-srch" role="dialog" aria-modal="true" aria-label={t('search:palette.name')} ref={rootRef} onKeyDown={onRootKeyDown}>
        <div className="fa-srch-field">
          <Search className="fa-srch-glass" size={18} strokeWidth={1.8} aria-hidden="true" />
          <input
            ref={inputRef}
            className="fa-srch-input"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${baseId}-list`}
            aria-autocomplete="list"
            aria-activedescendant={pickedAt >= 0 ? `${baseId}-opt-${String(pickedAt)}` : undefined}
            aria-label={t('search:palette.name')}
            value={text}
            placeholder={t('search:palette.placeholder')}
            autoComplete="off"
            spellCheck={false}
            onChange={onChange}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={onCompositionEnd}
            onKeyDown={onKeyDown}
          />
          {text ? (
            <button type="button" className="fa-srch-clear" aria-label={t('search:palette.clear')} onClick={clear}>
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="fa-srch-tabs" role="group" aria-label={t('search:palette.categories')}>
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="fa-srch-tab"
              aria-pressed={tab === item.id}
              data-empty={searchable && result && item.id !== 'all' && item.id !== tab && result.counts[item.id] === 0 ? 'true' : undefined}
              // 按下去不让输入框丢焦点：换了分类接着打字，不用再点回输入框。
              onMouseDown={(event) => { event.preventDefault() }}
              onClick={() => { setTab(item.id) }}
            >{t(item.label)}</button>
          ))}
        </div>

        <div className="fa-srch-results">
          {rowsError ? <p className="fa-srch-state">{t('faWorkbench:content.loadFailed', { message: rowsError })}</p> : null}
          {rows === null && !rowsError ? <p className="fa-srch-state">{t('search:state.loading')}</p> : null}
          {index !== null ? (
            <div id={`${baseId}-list`} role="listbox" aria-label={t('search:palette.results')}>
              {groups.map((group) => {
                const label = group.suggest ? SUGGEST_LABEL[group.suggest] : CATEGORY_LABEL[group.category]
                const headerId = `${baseId}-g-${group.suggest ?? group.category}`
                const more = tab === 'all' && !result?.suggested && group.total > group.hits.length
                return (
                  <div key={group.suggest ?? group.category} className="fa-srch-group" role="group" aria-labelledby={headerId}>
                    <div className="fa-srch-ghead" id={headerId}>
                      <span className="fa-srch-gname">{t(label)}</span>
                      {group.suggest ? null : <span className="fa-srch-gcount">{group.total}</span>}
                      {more ? (
                        <button type="button" className="fa-srch-more" onMouseDown={(event) => { event.preventDefault() }} onClick={() => { setTab(group.category) }}>
                          {t('search:group.all')}
                          <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                    {group.hits.map((hit) => (
                      <FaSearchRow
                        key={hit.doc.key}
                        id={`${baseId}-opt-${String(rowAt.get(hit.doc.key) ?? -1)}`}
                        hit={hit}
                        query={query}
                        selected={hit.doc.key === pickedKey}
                        moodOf={moodOf}
                        onOpen={open}
                      />
                    ))}
                  </div>
                )
              })}
            </div>
          ) : null}
          {showEmpty ? (
            <p className="fa-srch-state">
              {result?.elsewhere ? t('search:state.elsewhere', { n: result.elsewhere }) : t('search:state.empty')}
              {result?.elsewhere ? (
                <>
                  {' '}
                  <button type="button" className="fa-srch-more" onMouseDown={(event) => { event.preventDefault() }} onClick={() => { setTab('all') }}>{t('search:group.all')}</button>
                </>
              ) : null}
            </p>
          ) : null}
          {searchable && !contentReady ? <p className="fa-srch-state">{t('search:state.searching')}</p> : null}
          {content.failed ? <p className="fa-srch-state">{t('search:state.contentFailed')}</p> : null}
          {content.pending > 0 ? <p className="fa-srch-state">{t('search:state.indexing', { n: content.pending })}</p> : null}
        </div>
      </div>
    </div>
  )
}
