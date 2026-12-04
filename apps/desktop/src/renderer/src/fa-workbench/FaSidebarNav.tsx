import { ArrowLeftFromLine, PanelLeft, Plus, Search } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { PageId } from '@/data/navigation'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaSidebarProject } from '../../../shared/fa-workbench'
import { FaFace } from './avatar'
import { openFaDialog } from './dialogs/store'
import { startFaRosterMotion, type FaRosterMotion } from './motion'
import { FaGeneralTabIcon } from './content/general/FaGeneralTabs'
import { FA_GENERAL_TABS, setFaGeneralTab, useFaGeneralTab, useFaReturn, type FaGeneralTab } from './content/general/generalState'
import { faNavTargetOf, useFaWorkbench } from './FaWorkbenchContext'
import { useFaRecentProjects } from './search/recent'
import { whoOf } from './roster'

/** 名单里的一行：名字下面是项目的真实融资轮次，例如“天使轮”。 */
function ProjectRow({
  project, current, collapsed, tabIndex, onOpen, onKeyDown,
}: {
  project: FaSidebarProject
  current: boolean
  collapsed: boolean
  tabIndex: number
  onOpen: () => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}) {
  const { t } = useLocale()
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
      <span className="fa-row-n">{t('faWorkbench:step.day', { n: project.step.days })}</span>
    </button>
  )
}

/**
 * 名单一栏：没收起时顶部是三个圆按钮；下面竖排首页的六个标签，再往下是“近期项目”。
 * 近期项目按最近打开的先后排，最近打开的在第一行；没打开过的项目接着排在后面；全部列出，不截断。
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
  const recentRooms = useFaRecentProjects()
  const tab = useFaGeneralTab()
  const onHome = activePage === 'home'
  const nav = faNavTargetOf(view)
  const currentRoom = onHome && view.kind === 'project' ? view.roomId : null
  const projects = sidebar?.projects ?? []

  // 项目名单的补间动作：点开项目会把那一行挪到第一行，这里让行从旧位置滑过去，不瞬间跳。
  // 旧位置必须在顺序改变之前记下：点击一发生就记，而不是等新顺序画完再记。
  const roster = useRef<HTMLDivElement | null>(null)
  const rosterMotion = useRef<FaRosterMotion | null>(null)
  useLayoutEffect(() => {
    const node = roster.current
    if (!node) return
    const motion = startFaRosterMotion(node)
    rosterMotion.current = motion
    return () => {
      motion.layout()
      rosterMotion.current = null
    }
  }, [])
  // 每次重画后按记下的旧位置滑一次；没记过位置（首次画出、周期性刷新）时什么都不做。
  useLayoutEffect(() => { rosterMotion.current?.layout() })

  // 近期项目：最近打开的在前，没打开过的接着排，全部列出。
  const byRoom = new Map(projects.map((project) => [project.projectRoomId, project]))
  const seen = new Set<string>()
  const visible: FaSidebarProject[] = []
  for (const roomId of recentRooms) {
    const project = byRoom.get(roomId)
    if (!project || seen.has(roomId)) continue
    seen.add(roomId)
    visible.push(project)
  }
  for (const project of projects) {
    if (seen.has(project.projectRoomId)) continue
    visible.push(project)
  }

  // 焦点：名单里看得见的那些行只有一个 Tab 停靠点；上下键在行间走，Home 和 End 到两头，回车打开。
  const rowKeys = visible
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
  const open = (roomId: string) => { openProject(roomId); onNavigate('home') }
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
      <div
        className="fa-side-scroll"
        ref={roster}
        onClickCapture={() => { rosterMotion.current?.measure() }}
        onKeyDownCapture={(event) => {
          // 回车和空格会打开行；行上已经 preventDefault，浏览器不会再合成点击，所以要在这里也记一次。
          if (event.key === 'Enter' || event.key === ' ') rosterMotion.current?.measure()
        }}
      >
        <div className="fa-side-label">
          <span>{t('faWorkbench:nav.projects')}</span>
          {visible.length ? <span className="fa-label-n">{visible.length}</span> : null}
        </div>
        {visible.map((project) => {
          const key = project.projectRoomId
          return (
            <ProjectRow
              key={key}
              project={project}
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
        {actionError ? <p className="fa-error fa-side-error" role="alert">{actionError}</p> : null}
        {sidebar && projects.length === 0 ? (
          <p className="fa-side-empty">{t('faWorkbench:empty.projects')}</p>
        ) : null}
        {sidebarError ? <p className="fa-error fa-side-error">{t('faWorkbench:loadFailed', { message: sidebarError })}</p> : null}
      </div>
    </nav>
  )
}