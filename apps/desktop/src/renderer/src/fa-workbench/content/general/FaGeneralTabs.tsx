/**
 * 首页的标签页：概览、项目、投资人、事件、日历、通讯录。
 * 标签竖排在侧栏里（见 FaSidebarNav），内容区跟着现在选中的那一页画。
 * 概览那一段还是原来的 FaContentArea，这里不动它；项目是看板；另外四页各是一个组件，都在这个目录里。
 */
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import type { FaListedProject } from '../FaProjectList'
import { CalendarPage } from './CalendarPage'
import { ContactsPage } from './ContactsPage'
import { EventsPage } from './EventsPage'
import { InvestorsPage } from './InvestorsPage'
import { ProjectsBoard } from './ProjectsBoard'
import { enterFaGeneralView, useFaGeneralTab, type FaGeneralTab } from './generalState'
import './general.css'

/** 侧栏标签按下以后跳到首页：从项目页或机构页切回首页，内容区换成选中的那一页。 */
export function useFaGeneralEntry(): void {
  // 开发模式下 React 会把挂载的副作用跑两遍：用 ref 挡住第二遍，不然从机构页返回时又被拨回概览。
  const entered = useRef(false)
  useLayoutEffect(() => {
    if (entered.current) return
    entered.current = true
    enterFaGeneralView()
  }, [])
  // 已经在首页里时又点了一次侧栏的标签：回到概览。名单每点一次都换一个新的视图对象，栏没有重新挂上，只能靠这个认出来。
  const { view } = useFaWorkbench()
  const openedWith = useRef(view)
  useEffect(() => {
    if (openedWith.current === view) return
    openedWith.current = view
    enterFaGeneralView()
  }, [view])
}

/** 侧栏每个标签前面画的小图标。没有图片资源，用简单的形状区分。 */
export function FaGeneralTabIcon({ tab }: { tab: FaGeneralTab }) {
  switch (tab) {
    case 'overview':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="2" y="2" width="5" height="5" rx="1" />
          <rect x="9" y="2" width="5" height="5" rx="1" />
          <rect x="2" y="9" width="5" height="5" rx="1" />
          <rect x="9" y="9" width="5" height="5" rx="1" />
        </svg>
      )
    case 'projects':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="8" cy="8" r="5.6" />
          <circle cx="8" cy="8" r="2" />
        </svg>
      )
    case 'investors':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="8" cy="8" r="5.6" />
          <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'events':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M8 2 14 8 8 14 2 8Z" />
        </svg>
      )
    case 'calendar':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="2.5" y="3" width="11" height="10.5" rx="1.5" />
          <path d="M2.5 6.5h11M5.5 1.8v2.4M10.5 1.8v2.4" />
        </svg>
      )
    case 'contacts':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="8" cy="5.5" r="2.6" />
          <path d="M3 13.5c.7-2.6 2.6-4 5-4s4.3 1.4 5 4" />
        </svg>
      )
  }
}

/** 概览以外的一页。项目那页要看项目清单，别的页自己取数据。 */
export function FaGeneralTabPage({
  tab,
  listed,
  onOpenProject,
  onOpenInstitution,
}: {
  tab: Exclude<FaGeneralTab, 'overview'>
  listed: readonly FaListedProject[]
  onOpenProject: (roomId: string) => void
  onOpenInstitution: (roomId: string) => void
}) {
  if (tab === 'projects') return <ProjectsBoard projects={listed} onOpenProject={onOpenProject} />
  if (tab === 'investors') return <InvestorsPage onOpenInstitution={onOpenInstitution} />
  if (tab === 'events') return <EventsPage onOpenInstitution={onOpenInstitution} />
  if (tab === 'calendar') return <CalendarPage onOpenProject={onOpenProject} />
  return <ContactsPage />
}