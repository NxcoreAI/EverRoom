import { findNearestGraphEdge, findNearestGraphNode } from './pixiForceGraphHitTesting'
import { createPixiForceGraphLabelManager } from './pixiForceGraphLabels'
import { createPixiForceGraphEdgeLabelManager } from './pixiForceGraphEdgeLabels'
import type {
  PixiForceGraphDependencies,
  PixiForceGraphRenderer,
  PixiForceGraphRendererOptions,
  PixiPointerEvent,
  PixiRenderer,
  PixiSprite,
  PixiTexture,
} from './pixiForceGraphTypes'
/** 复位补间的运行态（scale 与中心按弹簧曲线线性插值）。 */
interface FitTween {
  startedAt: number
  durationMs: number
  ease: (progress: number) => number
  fromScale: number
  fromCenterX: number
  fromCenterY: number
  toScale: number
  toCenterX: number
  toCenterY: number
}


export type * from './pixiForceGraphTypes'

function positiveDimension(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function createSolidCircleTexture(
  dependencies: PixiForceGraphDependencies,
  renderer: PixiRenderer,
  radius: number,
  color: number | string,
  resolution: number,
): PixiTexture {
  const graphics = new dependencies.Graphics()
  graphics.beginFill(color)
  graphics.drawCircle(radius, radius, radius)
  graphics.endFill()
  const texture = renderer.generateTexture(graphics, { resolution })
  graphics.destroy()
  return texture
}

/** 内置默认图标词表（target/book/user/flag/message/zap）；未知名返回 null（不画图标）。 */
export function createDefaultNodeIconTexture(
  icon: string,
  dependencies: PixiForceGraphDependencies,
  renderer: PixiRenderer,
  resolution: number,
): PixiTexture | null {
  const known = icon === 'target' || icon === 'book' || icon === 'user'
    || icon === 'flag' || icon === 'message' || icon === 'zap'
  if (!known) return null
  const graphics = new dependencies.Graphics()
  graphics.lineStyle(2.2, 0xffffff, 1)
  if (icon === 'target') {
    graphics.drawCircle(12, 12, 9)
    graphics.drawCircle(12, 12, 5.25)
    graphics.drawCircle(12, 12, 1.5)
  } else if (icon === 'book') {
    graphics.drawPolygon([2.5, 4, 8.5, 4, 12, 7, 15.5, 4, 21.5, 4, 21.5, 20, 15, 20, 12, 22, 9, 20, 2.5, 20])
    graphics.moveTo(12, 7)
    graphics.lineTo(12, 22)
  } else if (icon === 'user') {
    graphics.drawCircle(12, 7.5, 4.5)
    graphics.moveTo(4, 22)
    graphics.lineTo(5.5, 17)
    graphics.lineTo(9, 14.5)
    graphics.lineTo(15, 14.5)
    graphics.lineTo(18.5, 17)
    graphics.lineTo(20, 22)
  } else if (icon === 'flag') {
    graphics.moveTo(5, 22)
    graphics.lineTo(5, 3)
    graphics.drawPolygon([5, 4, 11, 3, 15, 5, 21, 4, 21, 14, 15, 15, 11, 13, 5, 14])
  } else if (icon === 'message') {
    graphics.drawPolygon([3, 4, 21, 4, 21, 17, 10, 17, 5, 21, 5, 17, 3, 17])
  } else {
    graphics.drawPolygon([13, 2, 4, 13, 11, 13, 10, 22, 20, 10, 13, 10])
  }
  const texture = renderer.generateTexture(graphics, { resolution })
  graphics.destroy()
  return texture
}

function setSpritePosition(sprite: PixiSprite, x: number, y: number): void {
  sprite.x = Number.isFinite(x) ? x : 0
  sprite.y = Number.isFinite(y) ? y : 0
}

/**
 * PIXI renderer for a force-layout graph. Layout ownership stays outside this
 * class: the shared Float32Array is read directly by the shared ticker.
 */
export function createPixiForceGraphRenderer(
  options: PixiForceGraphRendererOptions,
): PixiForceGraphRenderer {
  const {
    dependencies,
    edges,
    host,
    nodes,
    positions,
  } = options
  const nodeRadius = positiveDimension(options.nodeRadius ?? 18, 18)
  const textureRadius = nodes.reduce(
    (largest, node) => Math.max(largest, positiveDimension(node.radius ?? nodeRadius, nodeRadius)),
    nodeRadius,
  )
  // —— 场与锚点（可选能力；无 field/anchor 节点时零开销）——
  const fieldIndexes = nodes.reduce<number[]>((list, node, index) => {
    if (node.field) list.push(index)
    return list
  }, [])
  const indexById = new Map(nodes.map((node, index) => [node.id ?? String(index), index]))
  interface AnchorEntry { index: number; parentIndex: number; dx: number; dy: number; maxDistance: number }
  const anchors: AnchorEntry[] = []
  const anchorSlotByNodeIndex = new Map<number, number>()
  const anchorOffsetStore = new Float32Array(nodes.length * 2)
  const workerIndexByNodeIndex = new Int32Array(nodes.length).fill(-1)
  let workerRank = 0
  nodes.forEach((node, index) => {
    const anchorSpec = node.anchor
    if (anchorSpec && options.layoutPositions && indexById.has(anchorSpec.parentId)) {
      const slot = anchors.length
      anchorSlotByNodeIndex.set(index, slot)
      anchors.push({
        index,
        parentIndex: indexById.get(anchorSpec.parentId)!,
        dx: anchorSpec.dx,
        dy: anchorSpec.dy,
        maxDistance: anchorSpec.maxDistance && anchorSpec.maxDistance > 0
          ? anchorSpec.maxDistance
          : Number.POSITIVE_INFINITY,
      })
      anchorOffsetStore[slot * 2] = anchorSpec.dx
      anchorOffsetStore[slot * 2 + 1] = anchorSpec.dy
      return
    }
    if (options.layoutPositions) workerIndexByNodeIndex[index] = workerRank
    workerRank += 1
  })
  // 锚点偏移被拖拽改写时递增；×2 叠加保持 Worker revision 的奇偶语义
  // （奇数 = Worker 正在写坐标，渲染层据此跳帧）。
  let anchorEpoch = 0
  const effectiveRevision = () => (options.revision?.() ?? 0) + anchorEpoch * 2
  /** 布局（非锚点）坐标映射进全量表槽位，锚点槽位解析为 父节点位置 + 偏移。 */
  const syncAnchorPositions = () => {
    const layout = options.layoutPositions
    if (!layout) return
    for (let index = 0; index < nodes.length; index += 1) {
      const workerIndex = workerIndexByNodeIndex[index]
      if (workerIndex >= 0) {
        positions[index * 2] = layout[workerIndex * 2] ?? 0
        positions[index * 2 + 1] = layout[workerIndex * 2 + 1] ?? 0
      }
    }
    for (let slot = 0; slot < anchors.length; slot += 1) {
      const anchor = anchors[slot]!
      const parentX = positions[anchor.parentIndex * 2] ?? 0
      const parentY = positions[anchor.parentIndex * 2 + 1] ?? 0
      positions[anchor.index * 2] = parentX + anchorOffsetStore[slot * 2]
      positions[anchor.index * 2 + 1] = parentY + anchorOffsetStore[slot * 2 + 1]
    }
  }
  const hostWidth = host.clientWidth
  const hostHeight = host.clientHeight
  const width = positiveDimension(hostWidth, 640)
  const height = positiveDimension(hostHeight, 420)
  const renderResolution = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
  const app = new dependencies.Application({
    antialias: true,
    autoDensity: true,
    autoStart: true,
    backgroundAlpha: 0,
    height,
    // WebGPU 探测在部分环境（headless Chrome --disable-gpu、旧显卡驱动）会抛错
    // 导致 autoDetectRenderer 整体失败；显式锁定 WebGL 管线，失败再由调用方兜底。
    preference: 'webgl',
    resolution: renderResolution,
    sharedTicker: true,
    width,
  })
  const view = app.canvas ?? app.view
  if (view !== undefined) host.appendChild(view)

  const viewport = new dependencies.Viewport({
    screenWidth: width,
    screenHeight: height,
    worldWidth: width,
    worldHeight: height,
    events: app.renderer.events,
  })
  app.stage.addChild(viewport)

  const fieldGraphics = new dependencies.Graphics()
  const edgeGraphics = new dependencies.Graphics()
  const particleContainer = new dependencies.ParticleContainer(
    Math.max(1, nodes.length),
    { position: true, tint: true },
    16384,
    true,
  )
  // 场垫底、边其次、节点与标签在上。
  viewport.addChild(fieldGraphics)
  viewport.addChild(edgeGraphics)
  viewport.addChild(particleContainer)
  const iconKinds = [...new Set(nodes.flatMap((node) => node.icon ? [node.icon] : []))]
  const iconParticleContainerByKind = new Map(iconKinds.map((icon) => {
    const container = new dependencies.ParticleContainer(
      Math.max(1, nodes.filter((node) => node.icon === icon).length),
      { position: true, alpha: true, scale: true },
      16384,
      true,
    )
    viewport.addChild(container)
    return [icon, container] as const
  }))
  const iconParticleContainers = [...iconParticleContainerByKind.values()]
  const labelManager = createPixiForceGraphLabelManager({
    baseResolution: renderResolution,
    dependencies,
    maxLabels: Math.max(1, Math.floor(options.maxVisibleLabels ?? 250)),
    nodes,
    positions,
    scaleThreshold: positiveDimension(options.labelScaleThreshold ?? 0.75, 0.75),
    viewport,
  })
  const edgeLabelManager = createPixiForceGraphEdgeLabelManager({
    baseResolution: renderResolution,
    dependencies,
    edges,
    maxLabels: Math.max(1, Math.floor(options.maxVisibleEdgeLabels ?? 180)),
    positions,
    scaleThreshold: positiveDimension(options.edgeLabelScaleThreshold ?? 0.85, 0.85),
    viewport,
  })
  viewport.addChild(labelManager.layer)
  viewport.addChild(edgeLabelManager.layer)

  // One generated texture is shared by every node sprite. Per-node radii use
  // sprite scale so texture generation remains constant regardless of graph size.
  const texture = createSolidCircleTexture(
    dependencies,
    app.renderer,
    textureRadius,
    0xffffff,
    Math.min(4, renderResolution * 2),
  )
  const normalColors = nodes.map((node) => node.color ?? options.nodeColor ?? 0x3d6ff6)
  const selectedColor = options.selectedColor ?? 0x244dcc
  let selectedIndex = options.selectedIndex !== null
    && options.selectedIndex !== undefined
    && nodes[options.selectedIndex]
    ? options.selectedIndex
    : null
  let selectedEdgeId = options.selectedEdgeId ?? null
  const sprites = nodes.map((node, index) => {
    const sprite = new dependencies.Sprite(texture)
    sprite.anchor?.set(0.5)
    sprite.tint = index === selectedIndex ? selectedColor : normalColors[index]
    const radius = positiveDimension(node.radius ?? nodeRadius, nodeRadius)
    sprite.scale?.set(radius / textureRadius)
    setSpritePosition(sprite, positions[index * 2] ?? 0, positions[index * 2 + 1] ?? 0)
    particleContainer.addChild(sprite)
    return sprite
  })
  const createIconTexture = options.createIconTexture ?? createDefaultNodeIconTexture
  const iconTextures = new Map<string, PixiTexture | null>()
  const iconSprites = nodes.map((node, index) => {
    if (!node.icon) return null
    // 负缓存：工厂对未知名返回 null 只问一次，避免每个节点重复调用工厂。
    if (!iconTextures.has(node.icon)) {
      iconTextures.set(
        node.icon,
        createIconTexture(node.icon, dependencies, app.renderer, Math.min(4, renderResolution * 2)),
      )
    }
    const iconTexture = iconTextures.get(node.icon)
    if (!iconTexture) return null
    const sprite = new dependencies.Sprite(iconTexture)
    sprite.anchor?.set(0.5)
    const radius = positiveDimension(node.radius ?? nodeRadius, nodeRadius)
    sprite.scale?.set(Math.min(1, radius / 30) * 0.78)
    setSpritePosition(sprite, positions[index * 2] ?? 0, positions[index * 2 + 1] ?? 0)
    iconParticleContainerByKind.get(node.icon)?.addChild(sprite)
    return sprite
  })

  const edgeColor = options.edgeColor ?? 0xb9c0ca
  const highlightEdgeColor = options.highlightEdgeColor ?? 0x3d6ff6
  const edgeWidth = positiveDimension(options.edgeWidth ?? 1.2, 1.2)
  const edgeAlpha = Number.isFinite(options.edgeAlpha) ? options.edgeAlpha! : 0.8
  let hoveredIndex: number | null = null
  let dragIndex: number | null = null
  let dragStart: { x: number; y: number } | null = null
  let dragMoved = false
  let lastSelectedAt = 0
  let lastSelectedIndex: number | null = null
  let destroyed = false
  let screenWidth = width
  let screenHeight = height
  // centerOnMount 的两个待补状态（赋值见下方 centerOnMount 块；drawFrame
  // 会被同步调用一次，声明必须先于该调用，故放在这里）。
  let centerOnLayoutPending = false
  let centerOnFirstTickPending = false
  const nodeAlphaTargets = new Float32Array(sprites.length)
  nodeAlphaTargets.fill(1)
  // 场的当前透明度（向 base × 节点聚焦系数插值）：悬停聚焦时无关场随之虚化。
  const fieldCurrentAlpha = new Float32Array(nodes.length)
  nodes.forEach((node, index) => {
    fieldCurrentAlpha[index] = node.field
      ? (Number.isFinite(node.field.alpha) ? node.field.alpha! : 0.12)
      : 0
  })
  /** 悬停节点的关联集（自身 + 连线邻居）：节点透明度与标签聚焦共用。 */
  const relatedIndexesFor = (index: number): ReadonlySet<number> => {
    const related = new Set<number>([index])
    for (const edge of edges) {
      if (edge.source === index) related.add(edge.target)
      else if (edge.target === index) related.add(edge.source)
    }
    return related
  }
  const focusAlpha = 0.16
  const alphaLerp = 0.22

  // 帧脏检查：共享坐标（revision）、悬停/选中边、视口变换（平移/缩放/屏幕尺寸）
  // 或透明度动画任一变化才重画精灵与边。布局稳定且无交互的空闲帧整段跳过
  // （分屏多图谱同屏时不再每帧全量重画边）；Pixi 自身的舞台渲染不受影响，
  // tint 等直接改动属性的路径照常显示。哨兵初值保证创建后的第一帧必画。
  let lastDrawnRevision: number | null = null
  let lastDrawnHoveredIndex: number | null | undefined = undefined
  let lastDrawnSelectedEdgeId: string | null | undefined = undefined
  let lastViewportX = Number.NaN
  let lastViewportY = Number.NaN
  let lastViewportScale = Number.NaN
  let lastScreenWidth = Number.NaN
  let lastScreenHeight = Number.NaN
  let alphaAnimating = false

  const drawEdge = (edge: (typeof edges)[number], arrow = edge.directed) => {
    const sourceX = positions[edge.source * 2]
    const sourceY = positions[edge.source * 2 + 1]
    const targetX = positions[edge.target * 2]
    const targetY = positions[edge.target * 2 + 1]
    if (![sourceX, sourceY, targetX, targetY].every(Number.isFinite)) return
    edgeGraphics.moveTo(sourceX!, sourceY!)
    edgeGraphics.lineTo(targetX!, targetY!)
    if (arrow) {
      const angle = Math.atan2(targetY! - sourceY!, targetX! - sourceX!)
      const targetRadius = positiveDimension(nodes[edge.target]?.radius ?? nodeRadius, nodeRadius)
      const tipX = targetX! - Math.cos(angle) * (targetRadius + 2)
      const tipY = targetY! - Math.sin(angle) * (targetRadius + 2)
      const size = 7 / Math.max(0.65, viewport.scale?.x ?? 1)
      edgeGraphics.beginFill(edge.color ?? edgeColor)
      edgeGraphics.drawPolygon([
        tipX, tipY,
        tipX - Math.cos(angle - Math.PI / 5) * size, tipY - Math.sin(angle - Math.PI / 5) * size,
        tipX - Math.cos(angle + Math.PI / 5) * size, tipY - Math.sin(angle + Math.PI / 5) * size,
      ])
      edgeGraphics.endFill()
    }
  }

  const setHoveredIndex = (nextIndex: number | null) => {
    const normalized = nextIndex !== null && sprites[nextIndex] ? nextIndex : null
    if (destroyed || normalized === hoveredIndex) return
    hoveredIndex = normalized
    if (hoveredIndex === null) {
      nodeAlphaTargets.fill(1)
      viewport.cursor = 'grab'
    } else {
      nodeAlphaTargets.fill(focusAlpha)
      nodeAlphaTargets[hoveredIndex] = 1
      for (const edge of edges) {
        if (edge.source === hoveredIndex || edge.target === hoveredIndex) {
          if (sprites[edge.source]) nodeAlphaTargets[edge.source] = 1
          if (sprites[edge.target]) nodeAlphaTargets[edge.target] = 1
        }
      }
      viewport.cursor = 'pointer'
    }
    particleContainer.update?.()
    options.onNodeHover?.(hoveredIndex)
  }

  const worldPoint = (event: PixiPointerEvent) => (
    viewport.toWorld?.(event.global.x, event.global.y) ?? event.global
  )
  const hitTest = (x: number, y: number) => findNearestGraphNode({
    nodes,
    positions,
    revision: effectiveRevision,
    scale: viewport.scale?.x ?? 1,
    x,
    y,
  })
  const onPointerMove = (event: PixiPointerEvent) => {
    const point = worldPoint(event)
    if (dragIndex !== null) {
      if (dragStart && Math.hypot(point.x - dragStart.x, point.y - dragStart.y) > 3) dragMoved = true
      if (dragMoved) {
        // 锚点节点：只改偏移并钳制在 maxDistance（场）内，不进 Worker 模拟。
        const anchorSlot = anchorSlotByNodeIndex.get(dragIndex)
        if (anchorSlot !== undefined) {
          const anchor = anchors[anchorSlot]!
          const parentX = positions[anchor.parentIndex * 2] ?? 0
          const parentY = positions[anchor.parentIndex * 2 + 1] ?? 0
          let dx = point.x - parentX
          let dy = point.y - parentY
          const length = Math.hypot(dx, dy)
          if (anchor.maxDistance !== Number.POSITIVE_INFINITY && length > anchor.maxDistance) {
            const clampScale = anchor.maxDistance / (length || 1)
            dx *= clampScale
            dy *= clampScale
          }
          anchorOffsetStore[anchorSlot * 2] = dx
          anchorOffsetStore[anchorSlot * 2 + 1] = dy
          anchorEpoch += 1
          return
        }
        options.onNodeDrag?.(dragIndex, point.x, point.y)
      }
      return
    }
    const hit = hitTest(point.x, point.y)
    if (hit !== undefined) setHoveredIndex(hit)
  }
  const onPointerDown = (event: PixiPointerEvent) => {
    if (event.button !== undefined && event.button !== 0) return
    const point = worldPoint(event)
    const hit = hitTest(point.x, point.y)
    if (hit === undefined) return
    if (hit === null) {
      const edgeIndex = findNearestGraphEdge({
        edges,
        positions,
        revision: effectiveRevision,
        scale: viewport.scale?.x ?? 1,
        x: point.x,
        y: point.y,
      })
      if (edgeIndex !== null && edgeIndex !== undefined) {
        const edgeId = edges[edgeIndex]?.id
        if (edgeId) {
          selectedEdgeId = edgeId
          options.onEdgeSelect?.(edgeId)
          event.stopImmediatePropagation?.()
        }
      }
      return
    }
    dragIndex = hit
    dragStart = point
    dragMoved = false
    viewport.plugins?.pause('drag')
    event.stopImmediatePropagation?.()
    setHoveredIndex(hit)
    viewport.cursor = 'grabbing'
  }
  const releaseDrag = () => {
    if (dragIndex === null) return
    const releasedIndex = dragIndex
    dragIndex = null
    dragStart = null
    viewport.plugins?.resume('drag')
    viewport.cursor = hoveredIndex === null ? 'grab' : 'pointer'
    if (dragMoved && !anchorSlotByNodeIndex.has(releasedIndex)) options.onNodeRelease?.(releasedIndex)
    if (!dragMoved) {
      const selectedAt = Date.now()
      options.onNodeSelect?.(releasedIndex)
      if (releasedIndex === lastSelectedIndex && selectedAt - lastSelectedAt <= 350) {
        options.onNodeOpen?.(releasedIndex)
        lastSelectedAt = 0
        lastSelectedIndex = null
      } else {
        lastSelectedAt = selectedAt
        lastSelectedIndex = releasedIndex
      }
    }
    dragMoved = false
  }
  const onPointerLeave = () => {
    releaseDrag()
    setHoveredIndex(null)
  }
  viewport.on?.('pointerdown', onPointerDown)
  viewport.on?.('pointermove', onPointerMove)
  viewport.on?.('pointerup', releaseDrag)
  viewport.on?.('pointerupoutside', releaseDrag)
  viewport.on?.('pointercancel', releaseDrag)
  viewport.on?.('pointerleave', onPointerLeave)
  // Claim node presses before the drag plugin handles subsequent movement.
  viewport.drag().wheel().pinch()

  /**
   * 复位补间：由共享 ticker 逐帧驱动，按「scale 与中心线性插值 × 弹簧曲线」推进。
   *
   * 不用 pixi-viewport 的 Animate 插件是有原因的：它按 `ease(elapsed, 0, 1, duration)`
   * （Penner 签名）调用、并且以「世界宽度」为插值量，曲线和"一大一小交替"的手感都会被改写。
   * 这里自己插值，与预览页（scratch/spring-fit-demo.html）的数学完全一致。
   */
  const FIT_SPRING_DAMPING = 0.38
  const FIT_SPRING_OMEGA = 10
  /** 欠阻尼二阶阶跃响应（初速度 0）：1 − e^(−ζωt)(cos(ω_d t) + ζω/ω_d·sin(ω_d t)) */
  function createFitEase(durationMs: number) {
    const dampingRatio = FIT_SPRING_DAMPING
    const omega = FIT_SPRING_OMEGA
    const dampedOmega = omega * Math.sqrt(1 - dampingRatio ** 2)
    const shape = (time: number) => {
      const decay = Math.exp(-dampingRatio * omega * time)
      return 1 - decay * (
        Math.cos(dampedOmega * time)
        + ((dampingRatio * omega) / dampedOmega) * Math.sin(dampedOmega * time)
      )
    }
    const seconds = Math.max(0.001, durationMs / 1000)
    const settled = shape(seconds) || 1
    return (progress: number) => {
      if (progress <= 0) return 0
      if (progress >= 1) return 1
      return shape(progress * seconds) / settled
    }
  }

  let fitTween: FitTween | null = null
  const nowMs = () => dependencies.now?.() ?? (
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  )

  function stepFitTween() {
    if (!fitTween) return
    const elapsed = nowMs() - fitTween.startedAt
    const progress = fitTween.durationMs <= 0 ? 1 : Math.min(1, elapsed / fitTween.durationMs)
    const value = fitTween.ease(progress)
    const scale = fitTween.fromScale + (fitTween.toScale - fitTween.fromScale) * value
    const centerX = fitTween.fromCenterX + (fitTween.toCenterX - fitTween.fromCenterX) * value
    const centerY = fitTween.fromCenterY + (fitTween.toCenterY - fitTween.fromCenterY) * value
    viewport.setZoom?.(Math.max(0.02, scale), false)
    viewport.moveCenter?.(centerX, centerY)
    if (progress >= 1) fitTween = null
  }

  function cancelFitAnimation() {
    const wasPlaying = fitTween !== null
    fitTween = null
    return wasPlaying
  }

  const drawFrame = () => {
    if (destroyed) return
    // 补间推进放在最前面：它改了视口 x/y/scale，下面的脏检查就会重绘这一帧。
    stepFitTween()
    if (anchors.length > 0) syncAnchorPositions()
    const startRevision = effectiveRevision()
    if ((startRevision & 1) === 1) return
    if (!alphaAnimating
      && lastDrawnRevision === startRevision
      && lastDrawnHoveredIndex === hoveredIndex
      && lastDrawnSelectedEdgeId === selectedEdgeId
      && lastViewportX === (viewport.x ?? 0)
      && lastViewportY === (viewport.y ?? 0)
      && lastViewportScale === (viewport.scale?.x ?? 1)
      && lastScreenWidth === screenWidth
      && lastScreenHeight === screenHeight) {
      return
    }
    lastDrawnRevision = startRevision
    lastDrawnHoveredIndex = hoveredIndex
    lastDrawnSelectedEdgeId = selectedEdgeId
    lastViewportX = viewport.x ?? 0
    lastViewportY = viewport.y ?? 0
    lastViewportScale = viewport.scale?.x ?? 1
    lastScreenWidth = screenWidth
    lastScreenHeight = screenHeight
    // Worker 首帧坐标就绪后再补初始居中（见下方 centerOnMount 说明）。
    // 居中用的是当时的 screenWidth/screenHeight，连「宿主未布局」的欠账一起还清。
    if (centerOnFirstTickPending && startRevision > 0) {
      centerOnFirstTickPending = false
      centerOnLayoutPending = false
      centerOnContent()
    }
    let animating = false
    for (let index = 0; index < sprites.length; index += 1) {
      setSpritePosition(sprites[index]!, positions[index * 2] ?? 0, positions[index * 2 + 1] ?? 0)
      const sprite = sprites[index]!
      const targetAlpha = nodeAlphaTargets[index] ?? 1
      const currentAlpha = sprite.alpha ?? 1
      if (Math.abs(targetAlpha - currentAlpha) >= 0.01) animating = true
      const nextAlpha = currentAlpha + (targetAlpha - currentAlpha) * alphaLerp
      sprite.alpha = Math.abs(targetAlpha - nextAlpha) < 0.01 ? targetAlpha : nextAlpha
      const iconSprite = iconSprites[index]
      if (iconSprite) {
        setSpritePosition(iconSprite, positions[index * 2] ?? 0, positions[index * 2 + 1] ?? 0)
        iconSprite.alpha = sprite.alpha
      }
      if (fieldIndexes.length > 0 && nodes[index]?.field) {
        const base = Number.isFinite(nodes[index]!.field!.alpha) ? nodes[index]!.field!.alpha! : 0.12
        const targetFieldAlpha = base * (nodeAlphaTargets[index] ?? 1)
        const currentFieldAlpha = fieldCurrentAlpha[index] ?? 0
        if (Math.abs(targetFieldAlpha - currentFieldAlpha) >= 0.004) animating = true
        fieldCurrentAlpha[index] = Math.abs(targetFieldAlpha - currentFieldAlpha) < 0.004
          ? targetFieldAlpha
          : currentFieldAlpha + (targetFieldAlpha - currentFieldAlpha) * alphaLerp
      }
    }
    alphaAnimating = animating
    // 背景场：垫在连线与节点之下（层级在 viewport.addChild 时已定）。
    fieldGraphics.clear()
    for (const index of fieldIndexes) {
      const field = nodes[index]!.field!
      const x = positions[index * 2]
      const y = positions[index * 2 + 1]
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      const alpha = fieldCurrentAlpha[index] ?? 0.12
      if (alpha <= 0.004) continue
      fieldGraphics.lineStyle(1, field.color ?? 0x408cf0, Math.min(0.5, alpha * 3))
      fieldGraphics.beginFill(field.color ?? 0x408cf0, alpha)
      fieldGraphics.drawCircle(x!, y!, field.radius)
      fieldGraphics.endFill()
    }
    edgeGraphics.clear()
    for (const edge of edges) {
      const selected = Boolean(edge.id && edge.id === selectedEdgeId)
      edgeGraphics.lineStyle(
        selected ? Math.max(edgeWidth * 2.2, edge.width ?? 0) : edge.width ?? edgeWidth,
        selected ? edge.color ?? highlightEdgeColor : edge.color ?? edgeColor,
        selected ? 1 : (hoveredIndex === null ? edge.alpha ?? edgeAlpha : 0.08),
      )
      drawEdge(edge)
    }
    if (hoveredIndex !== null) {
      for (const edge of edges) {
        if (edge.source === hoveredIndex || edge.target === hoveredIndex) {
          edgeGraphics.lineStyle(edgeWidth * 1.7, edge.color ?? highlightEdgeColor, 1)
          drawEdge(edge)
        }
      }
    }
    labelManager.update(hoveredIndex, hoveredIndex !== null ? relatedIndexesFor(hoveredIndex) : null)
    edgeLabelManager.update(hoveredIndex, selectedEdgeId)
    const endRevision = effectiveRevision()
    if (startRevision !== endRevision || (endRevision & 1) === 1) return
    // A concurrent Worker tick may invalidate this read. Keep the most recent
    // frame on screen and retry instead of flashing the whole graph invisible.
    particleContainer.renderable = true
    for (const iconContainer of iconParticleContainers) iconContainer.renderable = true
    edgeGraphics.renderable = true
    fieldGraphics.renderable = true
    labelManager.layer.renderable = true
  }
  dependencies.Ticker.shared.add(drawFrame)
  drawFrame()

  /**
   * 两套包围盒，各司其职：
   * - `bounds`：节点半径 + 底边 24px 标签预留 —— 只用于算缩放（标签不能被裁）；
   * - `center`：只用节点半径的几何中心 —— 用于居中。
   * 只居中的话必须用后者：标签预留只加在底边，用它求中心会让整块内容固定上偏 12px。
   */
  const contentMetrics = () => {
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    let coreMinX = Number.POSITIVE_INFINITY
    let coreMinY = Number.POSITIVE_INFINITY
    let coreMaxX = Number.NEGATIVE_INFINITY
    let coreMaxY = Number.NEGATIVE_INFINITY
    nodes.forEach((node, index) => {
      const x = positions[index * 2]
      const y = positions[index * 2 + 1]
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      const radius = Math.max(
        positiveDimension(node.radius ?? nodeRadius, nodeRadius),
        node.field ? node.field.radius : 0,
      )
      minX = Math.min(minX, x! - radius)
      minY = Math.min(minY, y! - radius)
      maxX = Math.max(maxX, x! + radius)
      maxY = Math.max(maxY, y! + radius + 24)
      coreMinX = Math.min(coreMinX, x! - radius)
      coreMinY = Math.min(coreMinY, y! - radius)
      coreMaxX = Math.max(coreMaxX, x! + radius)
      coreMaxY = Math.max(coreMaxY, y! + radius)
    })
    if (!Number.isFinite(minX)) return null
    return {
      bounds: { minX, minY, maxX, maxY },
      center: { x: (coreMinX + coreMaxX) / 2, y: (coreMinY + coreMaxY) / 2 },
    }
  }

  const contentCenter = () => contentMetrics()?.center ?? null

  const centerOnContent = () => {
    const center = contentCenter()
    if (!center) return
    viewport.moveCenter?.(center.x, center.y)
  }

  // 面板只决定视口：世界大于面板时初始视野对准内容中心、保持原始缩放，
  // 用户通过视口平移（drag 插件）浏览画布其余部分，而不是把世界压进面板。
  // 两个时机陷阱，都不能在创建瞬间同步居中：
  // 1. 渲染器可能在 Worker 首次 publish 前创建（共享坐标缓冲全 0），按全 0
  //    坐标居中会把视野钉在世界原点（左上角）——推迟到首帧有效坐标再居中；
  // 2. 宿主尚未布局（隐藏 tab / 入场动画容器）时构造尺寸是 640×420 兜底值，
  //    按它居中会偏——记录待补状态，等第一次拿到真实尺寸再居中一次
  //    （之后的面板调整不再抢用户的平移）。
  if (options.centerOnMount) {
    // 仅当坐标来自 Worker 活缓冲（有 revision 提供方）且尚未发布过（0）时推迟；
    // 静态坐标数组（无 revision）本身有效，直接居中。
    const revision = options.revision ? options.revision() : null
    if (revision === 0) {
      centerOnFirstTickPending = true
    } else {
      centerOnContent()
    }
    centerOnLayoutPending = !(hostWidth > 0 && hostHeight > 0)
  }

  /** 自适应目标：缩放取带标签预留的包围盒，居中取节点几何中心；与 fitView 共用。 */
  const fitTarget = (minScale = 0.2) => {
    if (destroyed || nodes.length === 0) return null
    const metrics = contentMetrics()
    if (!metrics) return null
    const { bounds, center } = metrics
    const boundsWidth = Math.max(1, bounds.maxX - bounds.minX)
    const boundsHeight = Math.max(1, bounds.maxY - bounds.minY)
    const scale = Math.min(4, Math.max(minScale, Math.min(
      Math.max(1, screenWidth - 48) / boundsWidth,
      Math.max(1, screenHeight - 48) / boundsHeight,
    )))
    // 退化兜底：多个节点全部叠在同一点（布局失败/坐标未就绪）时不放大，
    // 否则镜头会把这叠节点放大成满屏重叠大饼；退化为只居中（缩放 ≤1）。
    // 单节点保持原有放大行为（就该看清这唯一的节点）。
    const degenerate = nodes.length > 1
      && boundsWidth < textureRadius * 4
      && boundsHeight < textureRadius * 4 + 24
    return {
      scale: degenerate ? Math.min(scale, 1) : scale,
      centerX: center.x,
      centerY: center.y,
    }
  }

  const fitView = (minScale = 0.2) => {
    const target = fitTarget(minScale)
    if (!target) return
    viewport.setZoom?.(target.scale, false)
    viewport.moveCenter?.(target.centerX, target.centerY)
  }

  /**
   * 带补间的自适应：从当前视野弹回内容（默认 1s，慢弹簧：放大→缩小交替衰减后落定）。
   * 用户中途拖拽/缩放时调用 cancelFitAnimation() 立刻交还控制权。
   */
  const animateFitView = ({ minScale = 0.2, durationMs = 1000 }: {
    minScale?: number
    durationMs?: number
  } = {}) => {
    const target = fitTarget(minScale)
    if (!target) return
    if (durationMs <= 0 || destroyed) {
      cancelFitAnimation()
      viewport.setZoom?.(target.scale, false)
      viewport.moveCenter?.(target.centerX, target.centerY)
      return
    }
    fitTween = {
      startedAt: nowMs(),
      durationMs,
      ease: createFitEase(durationMs),
      fromScale: viewport.scale?.x ?? target.scale,
      fromCenterX: viewport.center?.x ?? target.centerX,
      fromCenterY: viewport.center?.y ?? target.centerY,
      toScale: target.scale,
      toCenterX: target.centerX,
      toCenterY: target.centerY,
    }
    // 立刻推进一帧，避免"点了没反应"的第一帧空档
    stepFitTween()
  }

  return {
    app,
    edgeGraphics,
    labelLayer: labelManager.layer,
    particleContainer,
    iconParticleContainers,
    viewport,
    sprites,
    activeLabelCount: () => labelManager.activeCount(),
    createdLabelCount: () => labelManager.createdCount(),
    fitView,
    animateFitView,
    cancelFitAnimation,
    hitTest,
    resize(nextWidth, nextHeight) {
      if (destroyed) return
      const safeWidth = positiveDimension(nextWidth, width)
      const safeHeight = positiveDimension(nextHeight, height)
      screenWidth = safeWidth
      screenHeight = safeHeight
      app.renderer.resize?.(safeWidth, safeHeight)
      viewport.resize?.(safeWidth, safeHeight, safeWidth, safeHeight)
      if (centerOnLayoutPending && !centerOnFirstTickPending && (safeWidth !== width || safeHeight !== height)) {
        centerOnLayoutPending = false
        centerOnContent()
      }
      // renderer.resize 会重新分配画布后备存储（内容被清空），常规重绘挂在
      // 下一轮 ticker（rAF）。主线程被长任务压住时（如拖分栏引发整树重渲染），
      // 「清空」与「重绘」会落在两次合成提交里，呈现出空白帧（高频闪烁）。
      // 这里同步补一帧渲染，让清空与重绘始终同帧提交。
      app.render?.()
    },
    setSelectedIndex(nextIndex) {
      if (destroyed || nextIndex === selectedIndex) return
      if (selectedIndex !== null && sprites[selectedIndex]) {
        sprites[selectedIndex]!.tint = normalColors[selectedIndex]
      }
      selectedIndex = nextIndex !== null && sprites[nextIndex] ? nextIndex : null
      if (selectedIndex !== null) sprites[selectedIndex]!.tint = selectedColor
      particleContainer.update?.()
    },
    setSelectedEdgeId(nextId) {
      selectedEdgeId = nextId
    },
    setHoveredIndex,
    destroy() {
      if (destroyed) return
      destroyed = true
      dependencies.Ticker.shared.remove(drawFrame)
      dragMoved = true
      releaseDrag()
      viewport.off?.('pointerdown', onPointerDown)
      viewport.off?.('pointermove', onPointerMove)
      viewport.off?.('pointerup', releaseDrag)
      viewport.off?.('pointerupoutside', releaseDrag)
      viewport.off?.('pointercancel', releaseDrag)
      viewport.off?.('pointerleave', onPointerLeave)
      for (const sprite of sprites) {
        particleContainer.removeChild?.(sprite)
        sprite.destroy()
      }
      for (let index = 0; index < iconSprites.length; index += 1) {
        const sprite = iconSprites[index]
        if (!sprite) continue
        const icon = nodes[index]?.icon
        if (icon) iconParticleContainerByKind.get(icon)?.removeChild?.(sprite)
        sprite.destroy()
      }
      viewport.removeChild?.(fieldGraphics)
      viewport.removeChild?.(edgeGraphics)
      viewport.removeChild?.(particleContainer)
      for (const iconContainer of iconParticleContainers) viewport.removeChild?.(iconContainer)
      viewport.removeChild?.(labelManager.layer)
      viewport.removeChild?.(edgeLabelManager.layer)
      particleContainer.destroy({ children: false })
      for (const iconContainer of iconParticleContainers) iconContainer.destroy({ children: false })
      edgeGraphics.destroy()
      fieldGraphics.destroy()
      labelManager.destroy()
      edgeLabelManager.destroy()
      app.stage.removeChild?.(viewport)
      viewport.destroy({ children: false })
      texture.destroy(true)
      for (const iconTexture of iconTextures.values()) iconTexture?.destroy(true)
      app.destroy(true, { children: true })
    },
  }
}
