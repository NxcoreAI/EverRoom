/**
 * 首页“项目”页：全部项目按状态排成看板，横着排：一行一种状态，卡片在行里从左往右。原型见 docs/design/fa-project-board-drag.html。
 *
 * 卡片可以拖：拖起来一张浮起的副本跟着指针走，原地留一个浅色槽位，滑到别的行时那一行微微染色、卡片就近吸附，
 * 放下时有一下轻微的落位回弹。指针贴着看板上下边缘时看板自动竖滚，贴着行左右边缘时这一行自动横滚。
 * 换行就在网关上改状态（规则照旧检查；暂停、不接要先写原因时在这里问一句，标为丢失先选原因），同一行只记排位。
 * 键盘也能拖：Tab 聚焦卡片，空格拿起，方向键换行和换位，回车放下，Esc 取消。
 *
 * 卡片放得下就都写：项目名和第几天、一句话简介、融资轮次、正在做的工作、负责人、要人处理的一件事。
 * 没有的信息不画那一行，卡片高度不变。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { FA_STATUS, FA_LIFE_ORDER, type FaLife, type FaLifeKind } from '../model'
import { FaFace } from '../../avatar'
import { whoOf } from '../../roster'
import type { FaListedProject } from '../FaProjectList'
import { useFaLibrary, useFaWrite, isPerson, personName } from '../FaLibrary'
import { FaButton, FaReasons, FaTextarea } from '../atoms'
import { FaGeneralBody } from './FaGeneralBody'
import './projects-board.css'

/** 状态点的颜色：在推进的绿，暂停的琥珀，已结束的灰；同一个大类里再按状态分深浅。 */
const LIFE_TONE: Record<FaLife, string> = {
  leads: '#8c8cf0',
  pitch: '#4a6fe8',
  run: '#3f9e5f',
  follow: '#c9962b',
  hold: '#d07a3a',
  won: '#1f1f23',
  lose: '#b4342a',
  pass: '#9c9ca6',
}

function kindOf(life: FaLife): FaLifeKind {
  if (life === 'hold') return 'paused'
  if (life === 'won' || life === 'lose' || life === 'pass') return 'ended'
  return 'active'
}

/** 放下以后要跟着一起写原因的三列。 */
const NEEDS_REASON: Partial<Record<FaLife, true>> = { hold: true, lose: true, pass: true }

interface DragState {
  project: FaListedProject
  fromCol: FaLife
  fromIndex: number
  /** 停在哪一列、这一列里的第几位。位置按去掉被拖卡片以后的列表算。 */
  toCol: FaLife
  toIndex: number
  /** 指针按下时在卡片里的位置；键盘拿起时是 -1，表示这次没有浮起的副本。 */
  offsetX: number
  offsetY: number
  width: number
  /** 指针拖时用：指针的落点和平滑后的副本位置，单位是页面坐标。 */
  target: { x: number; y: number }
  ghost: { x: number; y: number; tilt: number }
}

type Order = Record<FaLife, readonly string[]>

export function ProjectsBoard({
  projects,
  onOpenProject,
}: {
  projects: readonly FaListedProject[]
  onOpenProject: (roomId: string) => void
}) {
  const { t } = useLocale()
  const { sidebar } = useFaWorkbench()
  const { reload } = useFaLibrary()
  const write = useFaWrite()
  const stepDays = new Map((sidebar?.projects ?? []).map((project) => [project.projectRoomId, project.step.days]))

  /** 拖动中先按这份顺序排，放下后立刻按新位置排；数据回来以后它和库里的顺序一致，就丢掉。 */
  const [order, setOrder] = useState<Order | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [asking, setAsking] = useState<{ project: FaListedProject; toCol: FaLife; toIndex: number } | null>(null)
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  dragRef.current = drag
  const suppressClick = useRef(false)
  const down = useRef<{ project: FaListedProject; life: FaLife; index: number; x: number; y: number; rect: DOMRect; started: boolean } | null>(null)
  const projectsRef = useRef(projects)
  projectsRef.current = projects

  /** 库里的顺序（按列）。 */
  const freshOrder = (): Order => Object.fromEntries(
    FA_LIFE_ORDER.map((life) => [life, projectsRef.current.filter((project) => project.life === life).map((project) => project.dealId)]),
  ) as unknown as Order

  /** 按本地顺序排好的每一列。 */
  const byLife = new Map<FaLife, FaListedProject[]>(FA_LIFE_ORDER.map((life) => [life, []]))
  for (const project of projects) if (project.life) byLife.get(project.life)!.push(project)
  if (order) {
    for (const life of FA_LIFE_ORDER) {
      const rank = order[life]
      const at = (id: string) => { const index = rank.indexOf(id); return index < 0 ? Number.MAX_SAFE_INTEGER : index }
      byLife.get(life)!.sort((a, b) => at(a.dealId) - at(b.dealId))
    }
  }

  /** 把一张卡片从一列的一个位置挪到另一列的一个位置（顺序按去掉它以后的列表算）。 */
  const place = (from: Order, project: FaListedProject, fromCol: FaLife, toCol: FaLife, toIndex: number): Order => {
    const next: Record<FaLife, string[]> = { ...from } as Record<FaLife, string[]>
    next[fromCol] = next[fromCol].filter((id) => id !== project.dealId)
    const list = [...next[toCol]].filter((id) => id !== project.dealId)
    list.splice(toIndex, 0, project.dealId)
    next[toCol] = list
    return next
  }

  /** 数据回来、和本地顺序一致了就把本地顺序丢掉，以后都按库里的排。 */
  useEffect(() => {
    if (!order) return
    const fresh = freshOrder()
    const same = FA_LIFE_ORDER.every((life) => fresh[life].length === order[life].length && fresh[life].every((id, index) => id === order[life][index]))
    if (same) setOrder(null)
  }, [order, projects])

  /** 网关拦下的写入把原因放在 write.error 里，下一次渲染才拿得到。 */
  useEffect(() => {
    if (!write.busy && write.error) setNotice(t('faWorkbench:board.moveFailed', { message: write.error.message }))
  }, [t, write.busy, write.error])

  /* ── 指针拖：按住要移动一点才算拖；拖动中每一帧把副本往指针那里追，卡片让出放下的位置 ── */

  useEffect(() => {
    if (!drag || drag.offsetX < 0) return
    let frame = 0
    const step = () => {
      const current = dragRef.current
      const board = boardRef.current
      if (!current || current.offsetX < 0 || !board) return
      const br = board.getBoundingClientRect()
      // 指针贴着看板上下边缘：看板自己竖滚。
      const edge = 64
      if (current.target.y < br.top + edge) board.scrollTop -= (1 - Math.max(0, current.target.y - br.top) / edge) * 13
      else if (current.target.y > br.bottom - edge) board.scrollTop += (1 - Math.max(0, br.bottom - current.target.y) / edge) * 13
      // 指针贴着目标行的左右边缘：这一行自己横滚。
      const col = board.querySelector<HTMLElement>(`[data-col="${current.toCol}"]`)
      const body = col?.querySelector<HTMLElement>('.fa-board-cards')
      if (col && body) {
        const cr = body.getBoundingClientRect()
        if (current.target.x < cr.left + 52) body.scrollLeft -= (1 - Math.max(0, current.target.x - cr.left) / 52) * 11
        else if (current.target.x > cr.right - 52) body.scrollLeft += (1 - Math.max(0, cr.right - current.target.x) / 52) * 11
      }
      setDrag((value) => {
        if (!value) return value
        // 副本追指针，带一点滞后；横向速度带出一点转角。
        const wantX = value.target.x - value.offsetX
        const wantY = value.target.y - value.offsetY
        const nx = value.ghost.x + (wantX - value.ghost.x) * 0.42
        const ny = value.ghost.y + (wantY - value.ghost.y) * 0.42
        const tilt = Math.max(-2.6, Math.min(2.6, (nx - value.ghost.x) * 0.28))
        return { ...value, ghost: { x: nx, y: ny, tilt } }
      })
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => { cancelAnimationFrame(frame) }
  }, [drag !== null && drag.offsetX >= 0, drag?.project.dealId])

  /** 指针落在哪一行、哪一位：在卡片中线以左算排在它前面。 */
  const aim = (state: DragState, x: number, y: number): DragState => {
    const board = boardRef.current
    if (!board) return state
    let life: FaLife = state.toCol
    for (const section of board.querySelectorAll<HTMLElement>('.fa-board-col')) {
      const r = section.getBoundingClientRect()
      if (y >= r.top - 8 && y <= r.bottom + 8) { life = section.dataset.col as FaLife; break }
    }
    const section = board.querySelector<HTMLElement>(`[data-col="${life}"]`)
    // 被拖的那一张在列表里画成槽位，不算在卡片里，所以数出来的位置就是“去掉自己以后”的位置。
    // 被拿起来的那一张在列表里只画成一格空位，不算在真实卡片里：位置按去掉它的列表数，拖第几张，空位就落在第几张。
    const cards = section
      ? [...section.querySelectorAll<HTMLElement>('.fa-board-card:not(.fa-board-ghost):not([data-lifted])')]
      : []
    let index = cards.length
    for (let i = 0; i < cards.length; i += 1) {
      const r = cards[i]!.getBoundingClientRect()
      if (x < r.left + r.width / 2) { index = i; break }
    }
    return { ...state, toCol: life, toIndex: index, target: { x, y } }
  }

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const start = down.current
      if (!start) return
      if (!start.started) {
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return
        start.started = true
        setOrder(freshOrder())
        setDrag({
          project: start.project,
          fromCol: start.life,
          fromIndex: start.index,
          toCol: start.life,
          toIndex: start.index,
          offsetX: start.x - start.rect.left,
          offsetY: start.y - start.rect.top,
          width: start.rect.width,
          target: { x: event.clientX, y: event.clientY },
          ghost: { x: start.rect.left, y: start.rect.top, tilt: 0 },
        })
        document.body.classList.add('fa-board-dragging')
      }
      const current = dragRef.current
      if (current && current.offsetX >= 0) setDrag(aim(current, event.clientX, event.clientY))
    }
    const up = () => {
      const start = down.current
      down.current = null
      document.body.classList.remove('fa-board-dragging')
      if (!start?.started) return
      // 松开以后还会跟一下 click：这一下不再当成“打开项目”。
      suppressClick.current = true
      window.setTimeout(() => { suppressClick.current = false }, 0)
      const current = dragRef.current
      if (current && current.offsetX >= 0) void settle(current)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.classList.remove('fa-board-dragging')
    }
    // 事件处理里读的都是 ref 上的最新值，不用跟着每次渲染重建。
  }, [])

  /* ── 放下 ── */

  /** 换列时规则要原因的先问一句，其余直接写；同一列只记排位。 */
  const settle = async (state: DragState) => {
    const { project, fromCol, fromIndex, toCol, toIndex } = state
    setDrag(null)
    focusProject(project.dealId)
    if (fromCol === toCol && fromIndex === toIndex) return
    // 先按新位置排：数据回来以前也看到卡片已经过去了。
    setOrder((current) => place(current ?? freshOrder(), project, fromCol, toCol, toIndex))
    if (fromCol !== toCol && NEEDS_REASON[toCol]) {
      setReason('')
      setAsking({ project, toCol, toIndex })
      return
    }
    await commit(project, toCol, toIndex)
  }

  const commit = async (project: FaListedProject, toCol: FaLife, toIndex: number, why?: string) => {
    setNotice(null)
    const ok = await write.run(async (data, rows) => {
      const saved = await data.moveOnBoard(project.dealId, {
        column: FA_LIFE_ORDER.indexOf(toCol),
        rank: toIndex,
        ...(why?.trim() ? { reason: why.trim() } : {}),
      })
      rows.apply('deals', saved)
    })
    // 排位、状态变更记录、工作项联动都在别的表上，整体重取；本地的顺序和数据一致时自己会丢掉。
    reload()
    if (!ok) setOrder(null)
  }

  const confirmReason = async () => {
    if (!asking) return
    const { project, toCol, toIndex } = asking
    setAsking(null)
    await commit(project, toCol, toIndex, reason)
  }

  const cancelReason = () => {
    setAsking(null)
    setOrder(null)
  }

  /** 键盘拖：空格拿起，方向键换行换位，回车放下，Esc 取消。上下换行，左右换位。 */
  const keyDrag = (event: KeyboardEvent<HTMLElement>) => {
    if (!drag || drag.offsetX >= 0) return
    let handled = true
    const countIn = (life: FaLife) => othersOf(byLife.get(life)!).length
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const index = Math.max(0, Math.min(FA_LIFE_ORDER.length - 1, FA_LIFE_ORDER.indexOf(drag.toCol) + (event.key === 'ArrowUp' ? -1 : 1)))
      const toCol = FA_LIFE_ORDER[index]!
      setDrag({ ...drag, toCol, toIndex: Math.min(drag.toIndex, countIn(toCol)) })
      boardRef.current?.querySelector(`[data-col="${toCol}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const toIndex = Math.max(0, Math.min(countIn(drag.toCol), drag.toIndex + (event.key === 'ArrowLeft' ? -1 : 1)))
      setDrag({ ...drag, toIndex })
    } else if (event.key === 'Enter') {
      void settle(drag)
    } else if (event.key === 'Escape') {
      setDrag(null)
      setOrder(null)
    } else {
      handled = false
    }
    if (handled) event.preventDefault()
  }

  /** 这一列去掉被拖的那一张以后的项目。拖动中的位置都按它算。 */
  const othersOf = (list: readonly FaListedProject[]) => list.filter((project) => project.dealId !== drag?.project.dealId)

  /** 放下以后把焦点还给这张卡（键盘拖结束时它在原地被换成空位，焦点会丢）。 */
  const focusProject = (dealId: string) => {
    window.requestAnimationFrame(() => {
      const card = [...(boardRef.current?.querySelectorAll<HTMLElement>('.fa-board-card') ?? [])].find((element) => element.dataset.dealId === dealId)
      card?.focus({ preventScroll: true })
    })
  }

  return (
    <FaGeneralBody tab="projects">
      {() => (
        <div className="fa-board" ref={boardRef} onKeyDown={keyDrag}>
          {notice ? <p className="fa-board-notice" role="alert">{notice}</p> : null}
          {FA_LIFE_ORDER.map((life) => {
            const list = byLife.get(life)!
            const target = drag?.toCol === life
            const fromHere = drag?.fromCol === life
            const others = othersOf(list)
            const count = list.length + (target && !fromHere ? 1 : 0) - (fromHere && !target ? 1 : 0)
            return (
              <section key={life} className="fa-board-col" data-col={life} data-kind={kindOf(life)} data-target={target ? 'yes' : undefined} aria-label={FA_STATUS[life]}>
                <div className="fa-board-head">
                  <span className="fa-board-head-line">
                    <span className="fa-board-dot" style={{ background: LIFE_TONE[life] }} aria-hidden="true" />
                    <span className="fa-board-name">{FA_STATUS[life]}</span>
                  </span>
                  <span className="fa-board-n">{count}</span>
                </div>
                <div className="fa-board-cards">
                  {(() => {
                    // 拖动中按当前落点排出预览：被拿起那一格就插在第 toIndex 位，卡片实际让开，落点看得见。
                    // 被拿起的那一张不卸载（键盘焦点不丢），只是画成一格浅色空位。
                    const liftedProject = drag ? list.find((project) => project.dealId === drag.project.dealId) ?? null : null
                    const rows = others.map((project) => ({ project, lifted: false }))
                    if (liftedProject) rows.splice(Math.min(drag!.toIndex, rows.length), 0, { project: liftedProject, lifted: true })
                    return rows
                  })().map(({ project, lifted }) => {
                    return (
                      <div key={project.roomId} className="fa-board-slot">
                        <ProjectCard
                          project={project}
                          days={stepDays.get(project.roomId) ?? null}
                          lifted={lifted}
                          onOpen={() => { if (!suppressClick.current) onOpenProject(project.roomId) }}
                          onDown={(event) => {
                            if (drag || (event.pointerType === 'mouse' && event.button !== 0)) return
                            down.current = { project, life, index: others.indexOf(project), x: event.clientX, y: event.clientY, rect: event.currentTarget.getBoundingClientRect(), started: false }
                          }}
                          onKey={(event) => {
                            if (event.key === ' ' && !drag) {
                              event.preventDefault()
                              setOrder(freshOrder())
                              setDrag({ project, fromCol: life, fromIndex: others.indexOf(project), toCol: life, toIndex: others.indexOf(project), offsetX: -1, offsetY: -1, width: 0, target: { x: 0, y: 0 }, ghost: { x: 0, y: 0, tilt: 0 } })
                            }
                          }}
                        />
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
          {drag && drag.offsetX >= 0 ? <Ghost drag={drag} days={stepDays.get(drag.project.roomId) ?? null} /> : null}
          <p className="fa-g-sr" aria-live="polite">
            {drag ? t('faWorkbench:board.held', { name: drag.project.title, col: FA_STATUS[drag.toCol], n: drag.toIndex + 1 }) : ''}
          </p>
          {asking ? (
            <div className="fa-board-ask" role="dialog" aria-modal="true" aria-label={t('faWorkbench:board.why', { col: FA_STATUS[asking.toCol] })}>
              <div className="fa-board-ask-card">
                <p className="fa-board-ask-title">{t('faWorkbench:board.why', { col: FA_STATUS[asking.toCol] })}</p>
                <FaReasons label={t('faWorkbench:board.whyLabel')}>
                  <FaTextarea rows={2} autoFocus value={reason} onChange={(event) => { setReason(event.currentTarget.value) }} />
                </FaReasons>
                <div className="fa-board-ask-acts">
                  <FaButton onClick={cancelReason}>{t('faWorkbench:board.cancel')}</FaButton>
                  <FaButton variant="primary" disabled={!reason.trim()} onClick={() => { void confirmReason() }}>{t('faWorkbench:board.confirm')}</FaButton>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </FaGeneralBody>
  )
}

function ProjectCard({
  project, days, lifted, onOpen, onDown, onKey,
}: {
  project: FaListedProject
  days: number | null
  /** 被拿在手里：这一张留在原地，画成一格浅色的空位。 */
  lifted: boolean
  onOpen: () => void
  onDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onKey: (event: KeyboardEvent<HTMLButtonElement>) => void
}) {
  const { t } = useLocale()
  return (
    <button
      type="button"
      className="fa-board-card"
      data-mood={project.near.mood}
      data-deal-id={project.dealId}
      data-lifted={lifted ? 'yes' : undefined}
      aria-hidden={lifted ? true : undefined}
      tabIndex={lifted ? -1 : undefined}
      onClick={onOpen}
      onPointerDown={onDown}
      onKeyDown={onKey}
      onKeyUp={(event) => { if (event.key === ' ') event.preventDefault() }}
    >
      <CardBody project={project} days={days} t={t} />
    </button>
  )
}

/** 跟着指针走的那一张：同样的内容，浮起来、带一点阴影和转角。 */
function Ghost({ drag, days }: { drag: DragState; days: number | null }) {
  const { t } = useLocale()
  return (
    <div
      className="fa-board-card fa-board-ghost"
      style={{
        width: drag.width,
        transform: `translate3d(${drag.ghost.x}px, ${drag.ghost.y}px, 0) rotate(${drag.ghost.tilt.toFixed(2)}deg) scale(1.02)`,
      }}
      aria-hidden="true"
    >
      <CardBody project={drag.project} days={days} t={t} />
    </div>
  )
}

function CardBody({ project, days, t }: { project: FaListedProject; days: number | null; t: ReturnType<typeof useLocale>['t'] }) {
  const { rows } = useFaLibrary()
  const attn = project.kind === 'ended' ? '' : project.attention
  const owner = personName(rows, project.deal.deal_owner, t)
  return (
    <>
      <span className="fa-board-top">
        <FaFace who={whoOf(project.roomId, project.title)} mood={project.near.mood} />
        <span className="fa-board-title">
          <span className="fa-board-pname">{project.title}</span>
          {days ? <span className="fa-board-day">{t('faWorkbench:step.day', { n: days })}</span> : null}
        </span>
      </span>
      {/* 一句话简介：名称下面第一句，两行截断；没写过的项目不占这一行。 */}
      {project.deal.highlights ? <span className="fa-board-blurb">{project.deal.highlights}</span> : null}
      {/* 轮次：档案里还没填轮次的项目不写这一行。 */}
      {project.deal.funding_round ? <span className="fa-board-sub">{project.deal.funding_round}</span> : null}
      {/* 正在做的工作：名单身份行里那一段，和看板按状态分的列是两回事。 */}
      {project.detail ? <span className="fa-board-sub">{project.detail}</span> : null}
      {/* 负责人：没填、占位的 N 不算人，不写这一行。 */}
      {owner ? <span className="fa-board-owner">{owner}</span> : null}
      {/* 没有要处理的事就不写一行：“暂无需要你处理的事项”放在每张卡上只是噪声。 */}
      {attn && attn !== t('faWorkbench:presence.calm') ? <span className="fa-board-attn">{attn}</span> : null}
    </>
  )
}