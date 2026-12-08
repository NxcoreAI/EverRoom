import { ArrowLeftFromLine, PanelLeft, Plus, Search } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { PageId } from '@/data/navigation'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaSidebarProject } from '../../../shared/fa-workbench'
import { FaFace } from './avatar'
import { openFaDialog } from './dialogs/store'
import { FaGeneralTabIcon } from './content/general/FaGeneralTabs'
import { FA_GENERAL_TABS, setFaGeneralTab, useFaGeneralTab, useFaReturn, type FaGeneralTab } from './content/general/generalState'
import { useFaProjectList } from './content/FaProjectList'
import { faNavTargetOf, useFaWorkbench } from './FaWorkbenchContext'
import { faRecents } from './search/recent'
import { whoOf } from './roster'

/** 项目名单一次列几个：默认 5 个，“显示更多”每点一次多 5 个。 */
const LIST_STEP = 5
/** 点开项目时那一行飞到最上面用的时长和曲线（和舞台换页同一档）。 */
const FLY_MS = 280
const FLY_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

/** 名单里的一行：名字下面是项目的真实融资轮次，例如“天使轮”；行尾是项目状态，例如“执行中”。 */
function ProjectRow({
  project, status, current, collapsed, tabIndex, onOpen, onKeyDown,
}: {
  project: FaSidebarProject
  /** 项目状态，取自项目表；没有这一行时为 null。 */
  status: string | null
  current: boolean
  collapsed: boolean
  tabIndex: number
  onOpen: () => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}) {
  // 名称下面写真实融资轮次；档案里还没填轮次的项目不写这一行。
  const sub = project.fundingRound || null
  return (
    <button
      type="button"
      className="fa-row"
      data-roster-key={project.projectRoomId}
      data-current={String(current)}
      tabIndex={tabIndex}
      title={collapsed ? project.title : sub ?? undefined}
      aria-label={collapsed ? project.title : undefined}
      onClick={onOpen}
      onKeyDown={onKeyDown}
    >
      <FaFace who={whoOf(project.projectRoomId, project.title)} mood={project.presence.mood} />
      <span className="fa-row-text">
        <span className="fa-row-name">{project.title}</span>
        {sub ? <span className="fa-row-sub">{sub}</span> : null}
      </span>
      <span className="fa-row-n fa-row-stage">{status}</span>
    </button>
  )
}

/**
 * 名单一栏：没收起时顶部是三个圆按钮；下面竖排首页的六个标签，再往下是“近期项目”。
 * 近期项目照会话列表的排法：最近用过的五个在最上面，点开一个项目，它带着动画飞回第一行，
 * 列表同时滚回顶部。名单默认只列 5 个，下面“显示更多”每点一次多列 5 个；“收起”回到 5 个。
 * 项目名单整列只占一个 Tab 焦点，上下键在行间走，回车打开。
 */
export function FaSidebarNav({ activePage, onNavigate, collapsed = false, onToggleNav, onOpenSearch }: {
  activePage: PageId
  onNavigate: (page: PageId) => void
  /** 收成窄栏：只留图标。 */
  collapsed?: boolean
  onToggleNav?: () => void
  onOpenSearch?: () => void
}) {
  const { t } = useLocale()
  const { view, sidebar, sidebarError, actionError, openGeneral, openProject, goBack } = useFaWorkbench()
  // 打开着的二级页（或者从别处点开的项目）可以退回打开它的地方：按钮跟在收放、搜索两个圆按钮后面。
  const back = useFaReturn()
  // 项目页有自己的「返回」行；从别处打开、底下还压着一层时，侧栏这里也放一个。
  const canReturn = view.kind === 'institution' || view.kind === 'person' || view.kind === 'event'
    || (view.kind === 'project' && (view.followup !== undefined || back !== null))
  const tab = useFaGeneralTab()
  const onHome = activePage === 'home'
  const nav = faNavTargetOf(view)
  const currentRoom = onHome && view.kind === 'project' ? view.roomId : null
  const projects = sidebar?.projects ?? []
  // 行尾写项目状态（Leads、Pitch、执行中、Follow、已交割……），和看板同一份数据。
  const listed = useFaProjectList()
  const statusByRoom = useMemo(() => new Map(listed.map((item) => [item.roomId, item.status])), [listed])

  // 近期项目：按最近使用的先后排，最上面一行是“最近用过的”。最近用过的是哪几个跟着打开的动作走，
  // 第一次画出来时照本机记着的“最近打开”（拿它们和网关给的名单对上）。名单以外的项目（新建、导入的）
  // 接着排在后面；刚打开的新项目直接排第一。
  const seen = new Set<string>()
  const visible: FaSidebarProject[] = []
  const byRoom = new Map(projects.map((project) => [project.projectRoomId, project]))
  let recent = faRecents()
    .filter((mark) => mark.startsWith('project:'))
    .map((mark) => mark.slice('project:'.length))
  if (currentRoom) recent = [currentRoom, ...recent.filter((roomId) => roomId !== currentRoom)]
  for (const roomId of recent) {
    const project = byRoom.get(roomId)
    if (!project || seen.has(roomId)) continue
    seen.add(roomId)
    visible.push(project)
  }
  for (const project of projects) {
    if (seen.has(project.projectRoomId)) continue
    seen.add(project.projectRoomId)
    visible.push(project)
  }

  // 名单一次列几步：默认 5 个，每点一次“显示更多”多列 5 个。收成窄栏时全是图标，占不了多少地方，全部列出。
  const [shownCount, setShownCount] = useState(LIST_STEP)
  const shown = collapsed ? visible.length : Math.min(visible.length, shownCount)
  const shownProjects = visible.slice(0, shown)
  const hidden = visible.length - shown

  // 点开一个项目时，那几行按新顺序重新画：飞回去的那一行从旧位置滑到第一行，其余行从旧位置让到新位置。
  // 飞行的这一行盖在其余行上面，从它们头顶掠过去，不会出现两行字叠在一起。
  const rosterRef = useRef<HTMLDivElement | null>(null)
  const rosterBefore = useRef<Map<string, number> | null>(null)
  const rosterAnchor = useRef<HTMLElement | null>(null)
  const rosterFlying = useRef<HTMLElement | null>(null)
  const measureRoster = useCallback((): void => {
    const node = rosterRef.current
    if (!node || rosterBefore.current !== null) return
    const tops = new Map<string, number>()
    for (const row of node.querySelectorAll<HTMLElement>('[data-roster-key]')) {
      tops.set(row.dataset.rosterKey ?? '', row.getBoundingClientRect().top)
    }
    rosterBefore.current = tops
    rosterAnchor.current = node
  }, [])
  useLayoutEffect(() => {
    const node = rosterRef.current
    const before = rosterBefore.current
    rosterBefore.current = null
    if (!node || !before || rosterAnchor.current !== node) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    // 列表先回到顶部：飞到顶上的那几行才看得见。
    node.scrollTop = 0
    for (const row of node.querySelectorAll<HTMLElement>('[data-roster-key]')) {
      const from = before.get(row.dataset.rosterKey ?? '')
      if (from === undefined) continue
      const shift = from - row.getBoundingClientRect().top
      if (Math.abs(shift) < 1) continue
      const flying = row.dataset.current === 'true'
      if (flying) {
        rosterFlying.current = row
        row.classList.add('fa-row-fly')
        const done = (): void => {
          row.classList.remove('fa-row-fly')
          if (rosterFlying.current === row) rosterFlying.current = null
        }
        row.animate([{ transform: `translateY(${String(shift)}px)` }, { transform: 'none' }], { duration: FLY_MS, easing: FLY_EASE, fill: 'backwards' })
          .addEventListener('finish', done)
        continue
      }
      // 让位置的行照原来那样滑过去；目标位置可能正被飞过的那一行压着，让它们从下面过。
      if (rosterFlying.current) row.classList.add('fa-row-behind')
      const animation = row.animate([{ transform: `translateY(${String(shift)}px)` }, { transform: 'none' }], { duration: FLY_MS, easing: FLY_EASE, fill: 'backwards' })
      animation.addEventListener('finish', () => { row.classList.remove('fa-row-behind') })
    }
  })

  // 焦点：名单里看得见的那些行只有一个 Tab 停靠点；上下键在行间走，Home 和 End 到两头，回车打开。
  const rowKeys = shownProjects
    .map((project) => project.projectRoomId)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const tabIndexOf = (key: string): number => {
    if (focusKey !== null && rowKeys.includes(focusKey)) return focusKey === key ? 0 : -1
    return currentRoom === key ? 0 : -1
  }
  const move = (key: string, step: number): void => {
    const at = rowKeys.indexOf(key)
    if (at < 0) return
    const next = Math.max(0, Math.min(rowKeys.length - 1, at + step))
    setFocusKey(rowKeys[next] ?? key)
    requestAnimationFrame(() => {
      const node = document.querySelector<HTMLElement>(`[data-roster-key="${CSS.escape(rowKeys[next] ?? key)}"]`)
      node?.focus()
    })
  }
  const onRowKeyDown = (key: string) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); move(key, 1) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(key, -1) }
    else if (event.key === 'Home') { event.preventDefault(); move(key, -rowKeys.length) }
    else if (event.key === 'End') { event.preventDefault(); move(key, rowKeys.length) }
  }
  const open = (roomId: string) => { measureRoster(); openProject(roomId); onNavigate('home') }
  // 标签：已经在首页里就直接换页；从项目页或机构页回来时先记下来处，首页挂上来会回到这一页（照搜索结果打开首页的做法）。
  const pickGeneralTab = (next: FaGeneralTab): void => {
    if (onHome && view.kind === 'general') { setFaGeneralTab(next); return }
    openGeneral()
    setFaGeneralTab(next)
    onNavigate('home')
  }

  return (
    <nav className="fa-side-nav" aria-label={t('faWorkbench:nav.name')}>
      <div className="fa-side-top">
        {collapsed ? null : (
          <>
            {onToggleNav ? (
              <button
                type="button"
                className="fa-side-btn"
                title={t('faWorkbench:side.collapse')}
                aria-label={t('faWorkbench:side.collapse')}
                onClick={onToggleNav}
              >
                <PanelLeft strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : null}
            {onOpenSearch ? (
              <button
                type="button"
                className="fa-side-btn"
                title={t('faWorkbench:side.search')}
                aria-label={t('faWorkbench:side.search')}
                onClick={onOpenSearch}
              >
                <Search strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : null}
            {canReturn ? (
              <button
                type="button"
                className="fa-side-btn"
                title={t('faWorkbench:obj.back')}
                aria-label={t('faWorkbench:obj.back')}
                onClick={() => { goBack() }}
              >
                <ArrowLeftFromLine strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              className="fa-side-btn"
              title={t('faWorkbench:action.newProject')}
              aria-label={t('faWorkbench:action.newProject')}
              onClick={() => { openFaDialog('new-project') }}
            >
              <Plus strokeWidth={1.8} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      <div className="fa-side-tabs" role="tablist" aria-orientation="vertical">
        {FA_GENERAL_TABS.map((option) => {
          // 项目页和项目里的跟进页跟项目；档案页（机构档案、投资人档案）属于投资人分区：左侧栏亮「投资人」。
          // 从项目里进去的档案页也亮「投资人」：项目页本身已经没有标签亮着，这里把去处置过来。
          const selected = onHome && (
            (view.kind === 'general' && tab === option.id)
            || (nav?.kind === 'investors' && option.id === 'investors')
            || (nav?.kind === 'project' && view.kind === 'institution' && option.id === 'investors'))
          return (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className="fa-side-tab"
              data-general-tab={option.id}
              data-current={String(selected)}
              title={collapsed ? t(option.label) : undefined}
              aria-label={collapsed ? t(option.label) : undefined}
              onClick={() => { pickGeneralTab(option.id) }}
            >
              <span className="fa-side-tab-icon" aria-hidden="true"><FaGeneralTabIcon tab={option.id} /></span>
              {collapsed ? null : <span className="fa-side-tab-name">{t(option.label)}</span>}
            </button>
          )
        })}
      </div>
      {collapsed ? <div className="fa-side-rule" aria-hidden="true" /> : null}
      <div className="fa-side-scroll" ref={rosterRef}>
        <div className="fa-side-label">
          <span>{t('faWorkbench:nav.projects')}</span>
          {visible.length ? <span className="fa-label-n">{visible.length}</span> : null}
        </div>
        {shownProjects.map((project) => {
          const key = project.projectRoomId
          return (
            <ProjectRow
              key={key}
              project={project}
              status={statusByRoom.get(key) || null}
              current={currentRoom === key}
              collapsed={collapsed}
              tabIndex={tabIndexOf(key)}
              onOpen={() => { open(key) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(key); return }
                onRowKeyDown(key)(event)
              }}
            />
          )
        })}
        {hidden > 0 ? (
          <button
            type="button"
            className="fa-side-more"
            onClick={() => { setShownCount(shown + LIST_STEP) }}
          >
            {t('faWorkbench:nav.more', { n: hidden })}
          </button>
        ) : null}
        {!collapsed && shown > LIST_STEP ? (
          <button
            type="button"
            className="fa-side-more"
            onClick={() => { setShownCount(LIST_STEP) }}
          >
            {t('faWorkbench:nav.less')}
          </button>
        ) : null}
        {actionError ? <p className="fa-error fa-side-error" role="alert">{actionError}</p> : null}
        {sidebar && projects.length === 0 ? (
          <p className="fa-side-empty">{t('faWorkbench:empty.projects')}</p>
        ) : null}
        {sidebarError ? <p className="fa-error fa-side-error">{t('faWorkbench:loadFailed', { message: sidebarError })}</p> : null}
      </div>
    </nav>
  )
}