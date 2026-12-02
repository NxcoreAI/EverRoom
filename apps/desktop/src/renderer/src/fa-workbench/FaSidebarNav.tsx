import { ChevronDown, PanelLeft, Plus, Search } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { PageId } from '@/data/navigation'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaSidebarProject } from '../../../shared/fa-workbench'
import { FaFace } from './avatar'
import { openFaDialog } from './dialogs/store'
import { useFaProjectList, type FaListedProject } from './content/FaProjectList'
import { FaGeneralTabIcon } from './content/general/FaGeneralTabs'
import { FA_GENERAL_TABS, setFaGeneralTab, useFaGeneralTab, type FaGeneralTab } from './content/general/generalState'
import { faNavTargetOf, useFaWorkbench } from './FaWorkbenchContext'
import hkcapLogo from '@/assets/hkcap/full.png'
import { whoOf } from './roster'

/** 刚建好的项目：这一行是输入框，回车或点到别处就定名，Esc 保留默认名。 */
function NamingRow({ project, current }: {
  project: FaSidebarProject
  current: boolean
}) {
  const { t } = useLocale()
  const { renameProject, cancelNaming } = useFaWorkbench()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const commit = (value: string) => { void renameProject(project.projectRoomId, value) }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commit(event.currentTarget.value)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancelNaming()
    }
  }

  return (
    <div className="fa-row" data-current={String(current)} data-naming="true">
      <FaFace who={whoOf(project.projectRoomId, project.title)} mood={project.presence.mood} />
      <input
        ref={inputRef}
        className="fa-row-input"
        defaultValue={project.title}
        aria-label={t('faWorkbench:project.nameLabel')}
        onKeyDown={onKeyDown}
        onBlur={(event) => { commit(event.currentTarget.value) }}
      />
      <span className="fa-row-n">{t('faWorkbench:step.day', { n: project.step.days })}</span>
    </div>
  )
}

/** 名单里的一行：名字下面是状态加正在做的工作；已结束的整行变淡。 */
function ProjectRow({
  project, listed, current, collapsed, tabIndex, onOpen, onKeyDown,
}: {
  project: FaSidebarProject
  listed: FaListedProject | undefined
  current: boolean
  collapsed: boolean
  tabIndex: number
  onOpen: () => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
}) {
  const { t } = useLocale()
  const ended = listed?.kind === 'ended'
  const sub = listed?.note || t('faWorkbench:step.label', { n: project.step.n, name: project.step.name })
  return (
    <button
      type="button"
      className="fa-row"
      data-roster-key={project.projectRoomId}
      data-current={String(current)}
      data-ended={ended ? 'true' : undefined}
      tabIndex={tabIndex}
      title={collapsed
        ? `${project.title}${listed?.attention ? ` · ${listed.attention}` : ''}`
        : listed?.attention || t('faWorkbench:side.noAttention')}
      aria-label={collapsed ? project.title : undefined}
      onClick={onOpen}
      onKeyDown={onKeyDown}
    >
      <FaFace who={whoOf(project.projectRoomId, project.title)} mood={project.presence.mood} />
      <span className="fa-row-text">
        <span className="fa-row-name">{project.title}</span>
        <span className="fa-row-sub">{sub}</span>
      </span>
      <span className="fa-row-n">{t('faWorkbench:step.day', { n: project.step.days })}</span>
    </button>
  )
}

/** 名单一栏：没收起时顶部是三个圆按钮；下面竖排首页的六个标签，再往下是“近期项目”。
 *  项目名单整列只占一个 Tab 焦点，上下键在行间走，回车打开。 */
export function FaSidebarNav({ activePage, onNavigate, collapsed = false, onToggleNav, onOpenSearch }: {
  activePage: PageId
  onNavigate: (page: PageId) => void
  /** 收成窄栏：只留头像和图标。 */
  collapsed?: boolean
  onToggleNav?: () => void
  onOpenSearch?: () => void
}) {
  const { t } = useLocale()
  const { view, sidebar, sidebarError, actionError, namingProjectId, openGeneral, openProject } = useFaWorkbench()
  const listed = useFaProjectList()
  const onHome = activePage === 'home'
  const projects = sidebar?.projects ?? []
  const byRoom = new Map(listed.map((entry) => [entry.roomId, entry]))
  const ordered = [...projects].sort((a, b) => {
    const left = byRoom.get(a.projectRoomId)
    const right = byRoom.get(b.projectRoomId)
    return (left?.kind === 'ended' ? 1 : 0) - (right?.kind === 'ended' ? 1 : 0)
  })
  const live = ordered.filter((project) => byRoom.get(project.projectRoomId)?.kind !== 'ended')
  const ended = ordered.filter((project) => byRoom.get(project.projectRoomId)?.kind === 'ended')
  // 侧栏跟哪一块：项目页和项目里的跟进页跟项目；首页的机构和投资人档案跟「投资人」。
  // 项目页和项目里的跟进页（压在项目上）都算在这个项目上；档案页不算，它属于投资人分区。
  const nav = faNavTargetOf(view)
  const currentRoom = onHome && view.kind === 'project' ? view.roomId : null
  const generalTab = useFaGeneralTab()
  const [endedOpen, setEndedOpen] = useState(false)
  // 打开一个已结束的项目时，“已结束”那一组自动展开，能看到它。
  const showEnded = endedOpen || Boolean(currentRoom && ended.some((project) => project.projectRoomId === currentRoom))

  // 焦点：名单里看得见的那些行只有一个 Tab 停靠点；上下键在行间走，Home 和 End 到两头，回车打开。
  const rowKeys = [...live, ...(showEnded ? ended : [])]
    .filter((project) => project.projectRoomId !== namingProjectId)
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
  // 标签：先记下选中的那一页再切过去；已经在首页里就直接换页，从项目页或机构页回来时一起跳回首页。
  const pickGeneralTab = (tab: FaGeneralTab): void => {
    setFaGeneralTab(tab)
    if (!(onHome && view.kind === 'general')) openGeneral()
    if (!onHome) onNavigate('home')
  }

  return (
    <nav className="fa-side-nav" aria-label={t('faWorkbench:nav.name')}>
      <div className="fa-side-top">
        {collapsed ? null : (
          <>
            <img className="fa-side-brand" src={hkcapLogo} alt={t('faWorkbench:brand')} draggable={false} />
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
          // 档案页（机构档案、投资人档案）属于投资人分区：左侧栏亮「投资人」，项目那一行不亮。
          const selected = onHome && ((view.kind === 'general' && generalTab === option.id) || (nav?.kind === 'investors' && option.id === 'investors'))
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
      <div className="fa-side-scroll">
        <div className="fa-side-label">
          <span>{t('faWorkbench:nav.projects')}</span>
          {projects.length ? <span className="fa-label-n">{projects.length}</span> : null}
        </div>
        {live.map((project) => {
          if (project.projectRoomId === namingProjectId) {
            return <NamingRow key={project.projectRoomId} project={project} current={currentRoom === project.projectRoomId} />
          }
          const key = project.projectRoomId
          return (
            <ProjectRow
              key={key}
              project={project}
              listed={byRoom.get(key)}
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
        {ended.length ? (
          <>
            <button
              type="button"
              className={`fa-side-fold${showEnded ? ' fa-is-open' : ''}`}
              aria-expanded={showEnded}
              onClick={() => { setEndedOpen(!showEnded) }}
            >
              <span>{t('faWorkbench:side.endedGroup')}</span>
              <span className="fa-label-n">{ended.length}</span>
              <span className="fa-cx-spacer" />
              <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
            {showEnded ? ended.map((project) => {
              if (project.projectRoomId === namingProjectId) {
                return <NamingRow key={project.projectRoomId} project={project} current={currentRoom === project.projectRoomId} />
              }
              const key = project.projectRoomId
              return (
                <ProjectRow
                  key={key}
                  project={project}
                  listed={byRoom.get(key)}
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
            }) : null}
          </>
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