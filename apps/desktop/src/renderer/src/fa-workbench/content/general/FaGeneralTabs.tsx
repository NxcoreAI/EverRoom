/**
 * 总助手内容区的标签栏：概览、投资人、事件、日历、通讯录。
 * 概览那一段还是原来的 FaContentArea，这里不动它；另外四页各是一个组件，都在这个目录里。
 *
 * 用法：FaGeneralRail 里调 useFaGeneralTabs()，把返回的 bar 放进身份行的 tabs；
 * tab 不是概览时画 FaGeneralTabPage，是概览时照旧画 FaContentArea。
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaWorkbench } from '../../FaWorkbenchContext'
import { CalendarPage } from './CalendarPage'
import { EventsPage } from './EventsPage'
import { ContactsPage } from './ContactsPage'
import { FA_GENERAL_TABS, enterFaGeneralView, setFaGeneralTab, useFaGeneralTab, type FaGeneralTab } from './generalState'
import { InvestorsPage } from './InvestorsPage'
import './general.css'

export function useFaGeneralTabs(): { tab: FaGeneralTab; bar: ReactNode } {
  const { t } = useLocale()
  const tab = useFaGeneralTab()
  // 开发模式下 React 会把挂载的副作用跑两遍：用 ref 挡住第二遍，不然从机构页返回时又被拨回概览。
  const entered = useRef(false)
  useLayoutEffect(() => {
    if (entered.current) return
    entered.current = true
    enterFaGeneralView()
  }, [])
  // 已经在总助手里时又点了一次名单里的总助手：回到概览。名单每点一次都换一个新的视图对象，栏没有重新挂上，只能靠这个认出来。
  const { view } = useFaWorkbench()
  const openedWith = useRef(view)
  useEffect(() => {
    if (openedWith.current === view) return
    openedWith.current = view
    setFaGeneralTab('overview')
  }, [view])
  const bar = (
    <div className="fa-tabrow">
      <div className="fa-tabs fa-cx-tabs" role="tablist">
        {FA_GENERAL_TABS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={tab === option.id}
            className="fa-tab"
            data-general-tab={option.id}
            onClick={() => { setFaGeneralTab(option.id) }}
          >
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
  return { tab, bar }
}

/** 概览以外的一页。 */
export function FaGeneralTabPage({
  tab,
  onOpenProject,
  onOpenInstitution,
}: {
  tab: Exclude<FaGeneralTab, 'overview'>
  onOpenProject: (roomId: string) => void
  onOpenInstitution: (roomId: string) => void
}) {
  if (tab === 'investors') return <InvestorsPage onOpenInstitution={onOpenInstitution} />
  if (tab === 'events') return <EventsPage onOpenInstitution={onOpenInstitution} />
  if (tab === 'calendar') return <CalendarPage onOpenProject={onOpenProject} />
  return <ContactsPage />
}
