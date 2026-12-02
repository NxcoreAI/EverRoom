/**
 * wiki 区块：项目房间的知识库页面。
 * 左目录、右正文，右上角在原位切换图谱；取数和渲染沿用全域 Wiki 页（listWikiPages / readWikiPage / getWikiGraph），
 * 这里只换成本项目的房间，并按 FA 样式排版。全域的 WikiPage 只在独立页面时加载自己的样式，这里另外挂 fa-wiki-* 的一套。
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2, RefreshCw, Search, X } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { KnowledgeWikiGraphDto, KnowledgeWikiPageDto } from '../../../../shared/knowledge'
// 图谱画布的依赖链里有 pixi（会直接读 window）：只在切到图谱时加载，
// 不让它跟着项目页的模块图在其它环境里被提前求值。
const WikiGraphCanvas = lazy(async () => {
  const mod = await import('@/components/context-room/ported/components/WikiGraphCanvas')
  return { default: mod.WikiGraphCanvas }
})
type WikiGraphCanvasHandle = import('@/components/context-room/ported/components/WikiGraphCanvas').WikiGraphCanvasHandle
import { MarkdownBody, resolveWikiLinkTarget, stripFrontmatter } from '@/components/context-room/ported/components/detail-panels/MarkdownBody'
import { WIKI_TREE_CARET_SLOT, WikiTree } from '@/components/context-room/ported/components/detail-panels/WikiTree'
import './wiki-block.css'

type WikiView = 'pages' | 'graph'

/** 图谱默认只画被引最高的前 N 个节点，免得小窗里一团毛线。 */
const GRAPH_CORE_COUNT = 30

export function WikiBlock({ roomId }: { roomId: string }) {
  const { t } = useLocale()
  const knowledge = window.nxcore?.knowledge
  const [pages, setPages] = useState<KnowledgeWikiPageDto[]>([])
  const [status, setStatus] = useState('loading')
  const [selected, setSelected] = useState<KnowledgeWikiPageDto | null>(null)
  const [markdown, setMarkdown] = useState<string | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [view, setView] = useState<WikiView>('pages')
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [tick, setTick] = useState(0)

  const [graph, setGraph] = useState<KnowledgeWikiGraphDto | null>(null)
  const [graphLoading, setGraphLoading] = useState(false)
  const [graphFailed, setGraphFailed] = useState(false)
  const [graphQuery, setGraphQuery] = useState('')
  const [coreOnly, setCoreOnly] = useState(true)
  const graphCanvasRef = useRef<WikiGraphCanvasHandle | null>(null)

  // 页面清单：挂上、刷新、换项目都重取；刷新时按路径保住原页。
  const selectedPathRef = useRef<string | null>(null)
  useEffect(() => { selectedPathRef.current = selected?.path ?? null }, [selected])
  useEffect(() => {
    setSelected(null)
    setMarkdown(null)
    setGraph(null)
    setGraphFailed(false)
    setPages([])
    setStatus('loading')
    if (!knowledge) { setStatus('error'); return }
    let cancelled = false
    knowledge.listWikiPages(roomId)
      .then((data) => {
        if (cancelled) return
        setStatus(data.status)
        setPages(data.items)
        // 找不回原页就落到概览页：第一屏就是可读内容
        setSelected(data.items.find((page) => page.path === selectedPathRef.current)
          ?? data.items.find((page) => page.path.endsWith('overview.md'))
          ?? null)
      })
      .catch(() => { if (!cancelled) setStatus('error') })
    return () => { cancelled = true }
  }, [knowledge, roomId, tick])

  // 构建期间轮询：页数进度和完成自动切页，不让用户手动刷新
  useEffect(() => {
    if (status !== 'processing' && status !== 'pending') return
    const timer = window.setInterval(() => setTick((value) => value + 1), 4000)
    return () => window.clearInterval(timer)
  }, [status])

  // 正文：选中页或刷新时拉取（选中同一个对象再取一次也要重拉，所以带上 tick 和同路径的刷新序号）
  useEffect(() => {
    setMarkdown(null)
    setReadFailed(false)
    if (!knowledge || !selected) return
    let cancelled = false
    knowledge.readWikiPage(roomId, selected.path)
      .then((data) => { if (!cancelled) setMarkdown(data.markdown) })
      .catch(() => { if (!cancelled) setReadFailed(true) })
    return () => { cancelled = true }
  }, [knowledge, roomId, selected, tick])

  // 图谱懒加载：首次切过去才拉；失败不缓存成空图（一次瞬时故障会被守卫挡住永不重拉）
  useEffect(() => {
    if (view !== 'graph' || graph || graphLoading || graphFailed || pages.length === 0) return
    if (!knowledge) return
    setGraphLoading(true)
    setGraphFailed(false)
    knowledge.getWikiGraph(roomId)
      .then((data) => setGraph(data))
      .catch(() => { setGraph(null); setGraphFailed(true) })
      .finally(() => setGraphLoading(false))
  }, [view, graph, graphLoading, graphFailed, pages.length, knowledge, roomId])

  // 手动刷新：清单、正文、图谱全量重取；至少转 500ms，否则本地太快看不出点过
  const refresh = useCallback(async (): Promise<void> => {
    if (!knowledge || refreshing) return
    setRefreshing(true)
    const startedAt = Date.now()
    setTick((value) => value + 1)
    showToast({ title: t('faWorkbench:wiki.refreshed') })
    await new Promise((resolve) => window.setTimeout(resolve, Math.max(0, 500 - (Date.now() - startedAt))))
    setRefreshing(false)
  }, [knowledge, refreshing, t])

  const pick = (page: KnowledgeWikiPageDto) => { setSelected(page) }

  // 正文 [[双链]] / 相对 md 链接 → 同项目换页（与服务端图谱同一解析规则）
  const openWikiLink = useCallback((target: string) => {
    const page = resolveWikiLinkTarget(target, pages)
    if (page) setSelected(page)
  }, [pages])

  const filteredPages = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return pages.filter((page) =>
      page.title.toLowerCase().includes(needle) || page.path.toLowerCase().includes(needle))
  }, [pages, query])

  // 图谱降噪：默认只画被引 Top N；搜索时在全量里过滤（不受核心限制）
  const searching = graphQuery.trim().length > 0
  const displayGraph = useMemo((): KnowledgeWikiGraphDto | null => {
    if (!graph) return null
    if (!searching && !coreOnly) return graph
    let nodes = graph.nodes
    if (searching) {
      const needle = graphQuery.trim().toLowerCase()
      nodes = nodes.filter((node) =>
        node.title.toLowerCase().includes(needle) || node.path.toLowerCase().includes(needle))
    } else {
      const coreIds = new Set(
        [...nodes]
          .sort((a, b) => b.inLinks - a.inLinks || a.title.localeCompare(b.title))
          .slice(0, GRAPH_CORE_COUNT)
          .map((node) => node.id),
      )
      nodes = nodes.filter((node) => coreIds.has(node.id))
    }
    const ids = new Set(nodes.map((node) => node.id))
    return { nodes, edges: graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) }
  }, [graph, coreOnly, graphQuery, searching])

  // 没有可读内容时（加载中 / 服务不可用 / 还没 wiki / 构建中 / 没有页面），左目录不画，右栏给一句说明。
  const unreadable: string | null =
    !knowledge ? 'faWorkbench:wiki.unavailable'
      : status === 'loading' ? 'faWorkbench:wiki.loading'
        : status === 'error' ? 'faWorkbench:wiki.unavailable'
          : status === 'none' ? 'faWorkbench:wiki.empty'
            : status === 'processing' || status === 'pending' ? 'faWorkbench:wiki.building'
              : pages.length === 0 ? 'faWorkbench:wiki.noPages'
                : null

  // 目录：搜索框 + 树；搜索无匹配时给一句
  const tree = () => (
    <>
      <label className="fa-wiki-search">
        <Search aria-hidden="true" strokeWidth={1.7} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('surface:wiki.treeSearchPlaceholder')}
          aria-label={t('surface:wiki.treeSearchPlaceholder')}
        />
      </label>
      {query.trim() ? (
        filteredPages.length === 0 ? (
          <div className="fa-wiki-no-match">{t('faWorkbench:wiki.noMatches')}</div>
        ) : (
          <ul className="context-room-wiki-tree">
            {filteredPages.map((page) => (
              <li key={page.path}>
                <button
                  type="button"
                  className="context-room-wiki-tree-node"
                  data-selected={page.path === selected?.path || undefined}
                  title={page.description || page.title || page.path}
                  onClick={() => pick(page)}
                >
                  <span aria-hidden="true" style={{ width: WIKI_TREE_CARET_SLOT, flex: '0 0 auto' }} />
                  <span className="context-room-wiki-tree-name">{page.title || page.path}</span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <WikiTree pages={pages} selectedPath={selected?.path ?? null} onSelect={pick} />
      )}
    </>
  )

  return (
    <div className="fa-wiki">
      <div className="fa-wiki-bar">
        <div className="fa-wiki-heading">
          <strong title={selected?.title}>{selected?.title ?? ''}</strong>
          {selected ? <span title={selected.path}>{selected.path}</span> : null}
        </div>
        <span className="fa-wiki-spacer" />
        {unreadable ? null : (
        <>
        <div className="fa-wiki-toggle" role="tablist" aria-label={t('surface:wiki.wikiView')}>
          <button type="button" role="tab" aria-selected={view === 'pages'} onClick={() => setView('pages')}>
            {t('surface:wiki.pages')}
          </button>
          <button type="button" role="tab" aria-selected={view === 'graph'} onClick={() => setView('graph')}>
            {t('surface:wiki.graph')}
          </button>
        </div>
        <button
          type="button"
          className="fa-wiki-icon"
          onClick={() => void refresh()}
          disabled={!knowledge || refreshing}
          title={t('surface:wiki.refresh')}
          aria-label={t('surface:wiki.refresh')}
        >
          <RefreshCw aria-hidden="true" strokeWidth={1.8} className={refreshing ? 'is-spinning' : undefined} />
        </button>
        </>
        )}
      </div>

      {unreadable ? (
        <div className="fa-wiki-empty">{t(unreadable)}</div>
      ) : (
      <div className="fa-wiki-body">
        <aside className="fa-wiki-tree" aria-label={t('surface:wiki.pages')}>
          {tree()}
        </aside>

        <section className="fa-wiki-main">
          {view === 'pages' ? (
            selected ? (
              <article className="fa-wiki-doc">
                {markdown === null
                  ? (readFailed
                    ? <p className="fa-empty">{t('faWorkbench:wiki.readFailed')}</p>
                    : <p className="fa-empty">{t('surface:wiki.loading')}</p>)
                  : <MarkdownBody markdown={stripFrontmatter(markdown)} onWikiLink={openWikiLink} />}
              </article>
            ) : (
              <div className="fa-empty fa-wiki-placeholder">{t('faWorkbench:wiki.noSelection')}</div>
            )
          ) : (
            <div className="fa-wiki-graph">
              {graphLoading ? (
                <div className="fa-empty fa-wiki-placeholder">{t('surface:wiki.buildingGraph')}</div>
              ) : graphFailed ? (
                <div className="fa-empty fa-wiki-placeholder">
                  <span>{t('surface:wiki.failedToLoadGraph')}</span>
                  <button type="button" className="fa-cx-btn fa-cx-btn-sm" onClick={() => setGraphFailed(false)}>
                    {t('surface:wiki.retry')}
                  </button>
                </div>
              ) : graph && graph.nodes.length > 0 ? (
                <>
                  {displayGraph && displayGraph.nodes.length > 0 ? (
                    <Suspense fallback={<div className="fa-empty fa-wiki-placeholder"><span>{t('surface:wiki.loading')}</span></div>}>
                    <WikiGraphCanvas
                      ref={graphCanvasRef}
                      graph={displayGraph}
                      selectedPath={selected?.path ?? null}
                      showFitButton={false}
                      onSelectPage={(path) => {
                        const page = pages.find((candidate) => candidate.path === path)
                        if (page) pick(page)
                      }}
                    />
                    </Suspense>
                  ) : (
                    <div className="fa-wiki-no-match">{t('surface:wiki.graphNoMatches')}</div>
                  )}
                  <div className="fa-wiki-graph-tools">
                    <label className="fa-wiki-search">
                      <Search aria-hidden="true" strokeWidth={1.7} />
                      <input
                        value={graphQuery}
                        onChange={(event) => setGraphQuery(event.target.value)}
                        placeholder={t('surface:wiki.graphSearchPlaceholder')}
                        aria-label={t('surface:wiki.graphSearchPlaceholder')}
                      />
                      {graphQuery ? (
                        <button type="button" aria-label={t('surface:wiki.close')} onClick={() => setGraphQuery('')}>
                          <X aria-hidden="true" strokeWidth={1.8} />
                        </button>
                      ) : null}
                    </label>
                    <button type="button" className="fa-cx-btn fa-cx-btn-sm" onClick={() => setCoreOnly((value) => !value)}>
                      {coreOnly ? t('surface:wiki.graphShowAll') : t('surface:wiki.graphCoreOnly')}
                    </button>
                    <button
                      type="button"
                      className="fa-cx-btn fa-cx-btn-sm"
                      onClick={() => graphCanvasRef.current?.fitView()}
                      title={t('surface:wiki.graphFitHint')}
                    >
                      <Maximize2 aria-hidden="true" strokeWidth={1.8} />
                      {t('surface:wiki.graphFitToCanvas')}
                    </button>
                  </div>
                  <div className="fa-wiki-graph-stats">
                    {t('surface:wiki.countPages', { count: (displayGraph ?? graph).nodes.length })}
                    {' · '}
                    {t('surface:wiki.countInternalLinks', { count: (displayGraph ?? graph).edges.length })}
                  </div>
                </>
              ) : (
                <div className="fa-empty fa-wiki-placeholder">{t('surface:wiki.thereAreNoLinksBetweenPagesYet')}</div>
              )}
            </div>
          )}
        </section>
      </div>
      )}
    </div>
  )
}