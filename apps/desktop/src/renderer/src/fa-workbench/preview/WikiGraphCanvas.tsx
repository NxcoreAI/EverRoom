import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react'

import type { KnowledgeWikiGraphDto } from '../../../../shared/knowledge'
import {
  PixiForceGraphCanvas,
  scaleForceGraphWorld,
  type PixiForceGraphCanvasHandle,
  type PixiForceGraphCanvasNode,
  type PixiForceGraphEdge,
  useForceGraphLayout,
} from '@/components/graph'
import { useLocale } from '@/i18n/LocaleContext'
import { GraphFitButton } from './GraphFitButton'

/** 详情面板小视口：布局稳定后只居中、不缩小；收敛期间相机逐帧跟随内容。 */
const SETTLE_FIT = { minScale: 1, follow: true }

/** wiki 分桶目录 → 图谱聚类色（与目录树同源分组；未知路径归 other）。 */
export const WIKI_CLUSTER_COLORS = {
  concept: 0x6f8ff8,
  entity: 0x53b489,
  source: 0xe2a54b,
  other: 0xaeb7c4,
} as const

export type WikiCluster = keyof typeof WIKI_CLUSTER_COLORS

/** 图例元数据（WikiPage 图谱叠加层渲染；labelKey 指向目录树同一批 i18n 键）。 */
export const WIKI_CLUSTERS: Array<{ key: WikiCluster; labelKey: string }> = [
  { key: 'concept', labelKey: 'surface:wiki.folderConcepts' },
  { key: 'entity', labelKey: 'surface:wiki.folderEntities' },
  { key: 'source', labelKey: 'surface:wiki.folderSources' },
  { key: 'other', labelKey: 'surface:wiki.folderOther' },
]

/** 页面路径 → 聚类：认第一个命中 KS 分桶目录的路径段。 */
export function wikiClusterOf(path: string): WikiCluster {
  for (const segment of path.split('/')) {
    if (segment === 'concepts') return 'concept'
    if (segment === 'entities') return 'entity'
    if (segment === 'sources') return 'source'
  }
  return 'other'
}

function nodeRadius(node: KnowledgeWikiGraphDto['nodes'][number]) {
  return Math.min(28, 18 + node.inLinks * 2)
}

function initialPositions(count: number, width: number, height: number) {
  const positions = new Float32Array(count * 2)
  const centerX = width / 2
  const centerY = height / 2
  const ring = Math.min(width, height) * 0.31
  for (let index = 0; index < count; index += 1) {
    const angle = index * Math.PI * (3 - Math.sqrt(5))
    const distance = ring * Math.sqrt(index / Math.max(1, count - 1))
    positions[index * 2] = centerX + Math.cos(angle) * distance
    positions[index * 2 + 1] = centerY + Math.sin(angle) * distance
  }
  return positions
}

export interface WikiGraphCanvasHandle {
  fitView(): void
}

interface WikiGraphCanvasProps {
  graph: KnowledgeWikiGraphDto
  selectedPath: string | null
  onSelectPage: (path: string) => void
  /**
   * 是否在画布右上角挂内置的自适应浮层。宿主自己有图谱工具栏时关掉，
   * 改成在工具栏里放一颗，避免和工具栏的按钮叠在一起。
   */
  showFitButton?: boolean
}

/** Wiki 内链图谱：Worker 计算 d3-force，画布只读取 SharedArrayBuffer 坐标。 */
function WikiGraphCanvasComponent({
  graph,
  selectedPath,
  onSelectPage,
  showFitButton = true,
}: WikiGraphCanvasProps, ref: React.ForwardedRef<WikiGraphCanvasHandle>) {
  const { t } = useLocale()
  const canvasRef = useRef<PixiForceGraphCanvasHandle>(null)
  const nodeIndex = useMemo(
    () => new Map(graph.nodes.map((node, index) => [node.id, index])),
    [graph.nodes],
  )
  const pathById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node.path])),
    [graph.nodes],
  )
  const nodes = useMemo<PixiForceGraphCanvasNode[]>(() => graph.nodes.map((node) => ({
    color: WIKI_CLUSTER_COLORS[wikiClusterOf(node.path)],
    id: node.id,
    label: node.title,
    radius: nodeRadius(node),
  })), [graph.nodes])
  const edges = useMemo<PixiForceGraphEdge[]>(() => graph.edges.flatMap((edge) => {
    const source = nodeIndex.get(edge.source)
    const target = nodeIndex.get(edge.target)
    return source === undefined || target === undefined ? [] : [{ source, target }]
  }), [graph.edges, nodeIndex])
  // 布局世界随页面数缩放（每页约 120×120 活动面积，节点半径 18~28）：
  // 页面多时不被塞进固定矩形里互相挤压；面板只是视口。
  const layoutDimensions = useMemo(
    () => scaleForceGraphWorld(graph.nodes.length, { spacing: 120 }),
    [graph.nodes.length],
  )
  const fallbackPositions = useMemo(
    () => initialPositions(nodes.length, layoutDimensions.width, layoutDimensions.height),
    [layoutDimensions, nodes.length],
  )
  const layoutNodes = useMemo(
    () => graph.nodes.map((node) => ({ id: node.id, radius: nodeRadius(node) })),
    [graph.nodes],
  )
  const layoutEdges = useMemo(
    () => graph.edges.flatMap((edge) => (
      nodeIndex.has(edge.source) && nodeIndex.has(edge.target)
        ? [{ source: edge.source, target: edge.target }]
        : []
    )),
    [graph.edges, nodeIndex],
  )
  const layout = useForceGraphLayout({
    nodes: layoutNodes,
    edges: layoutEdges,
    options: layoutDimensions,
    label: 'Wiki force graph',
    canvasRef,
    settleFit: SETTLE_FIT,
  })
  const selectedId = selectedPath
    ? graph.nodes.find((node) => node.path === selectedPath)?.id ?? null
    : null
  useImperativeHandle(ref, () => ({
    fitView() {
      canvasRef.current?.fitView()
    },
  }), [])

  return (
    <div className="context-room-graph-shell context-room-wiki-graph nx-graph-shell">
      <PixiForceGraphCanvas
        ref={canvasRef}
        ariaLabel={t('contextRoom:graphs.wikiCanvas')}
        centerOnMount
        className="context-room-graph-canvas"
        edges={edges}
        maskUntilStable
        nodes={nodes}
        positions={layout.positions ?? fallbackPositions}
        revision={layout.revision}
        selectedId={selectedId}
        onResize={layout.resize}
        onUserGesture={layout.cancelAutoFit}
        onDragNode={layout.drag}
        onReleaseNode={layout.release}
        onSelectNode={(nodeId) => {
          if (!nodeId) return
          const path = pathById.get(nodeId)
          if (path) onSelectPage(path)
        }}
      />
      {showFitButton && graph.nodes.length > 0
        ? <GraphFitButton onFit={() => canvasRef.current?.fitView()} />
        : null}
      <div className="context-room-visually-hidden" aria-label={t('contextRoom:graphs.wikiNodes')}>
        {graph.nodes.map((node) => (
          <button
            type="button"
            key={node.id}
            aria-label={t('contextRoom:graphs.wikiPageNode', { title: node.title, count: node.inLinks })}
            aria-pressed={node.path === selectedPath}
            onClick={() => onSelectPage(node.path)}
          >
            {t('contextRoom:graphs.viewWikiPage', { title: node.title })}
          </button>
        ))}
      </div>
    </div>
  )
}

export const WikiGraphCanvas = forwardRef(WikiGraphCanvasComponent)
