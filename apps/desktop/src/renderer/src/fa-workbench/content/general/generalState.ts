/**
 * 首页内容区的标签页：现在看的是哪一页，从机构页“返回”时回到哪一页。
 * 状态放在模块里，不放在组件里：切到机构页或项目页时首页这一栏整个卸载，回来还要接着看。
 */
import { createStore, useStore } from './store'
import { FA_INBOX_OPEN_EVENT, requestInboxOpen } from '../inbox-details'

export type FaGeneralTab = 'overview' | 'projects' | 'investors' | 'events' | 'calendar' | 'contacts'

export const FA_GENERAL_TABS: ReadonlyArray<{ readonly id: FaGeneralTab; readonly label: string }> = [
  { id: 'overview', label: 'faWorkbench:g.tab.overview' },
  { id: 'projects', label: 'faWorkbench:g.tab.projects' },
  { id: 'investors', label: 'faWorkbench:g.tab.investors' },
  { id: 'events', label: 'faWorkbench:g.tab.events' },
  { id: 'calendar', label: 'faWorkbench:g.tab.calendar' },
  { id: 'contacts', label: 'faWorkbench:g.tab.contacts' },
]

const tabStore = createStore({ tab: 'overview' as FaGeneralTab, returnTo: null as FaGeneralTab | null })

export const useFaGeneralTab = (): FaGeneralTab => useStore(tabStore).tab

export function setFaGeneralTab(tab: FaGeneralTab): void {
  tabStore.set({ tab })
}

/**
 * 别处把一条待确认项展开：先切回概览，再请“等你确认”那一块把它展开。
 * 已经挂在概览上时靠事件；刚从别的页切回来时清单还没挂上，事件会丢，所以另记一份，清单挂上来时取走。
 */
export function openGeneralInboxItem(id: string): void {
  requestInboxOpen(id)
  setFaGeneralTab('overview')
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(FA_INBOX_OPEN_EVENT, { detail: { id } }))
  }, 0)
}

/**
 * 首页这一栏挂上来的时候调。从名单点进来回到“概览”；从机构页的“返回”回来，回到走以前看的那一页。
 * 同一个栏只挂一次就只调一次，所以调用方要用 ref 挡住开发模式下的第二次。
 */
export function enterFaGeneralView(): void {
  const { returnTo } = tabStore.get()
  tabStore.set({ tab: returnTo ?? 'overview', returnTo: null })
}

export function returnToFaGeneralTab(tab: FaGeneralTab): void {
  tabStore.set({ returnTo: tab })
}

let backTarget: { roomId: string; tab: FaGeneralTab } | null = null

/** 从首页的某一页点进机构页以前调：记下是从哪一页来的。 */
export function setFaGeneralBack(roomId: string, tab: FaGeneralTab): void {
  backTarget = { roomId, tab }
}

/** 机构页挂上来的时候取一次。来处不是这家机构时返回 null。 */
export function takeFaGeneralBack(roomId: string): FaGeneralTab | null {
  return backTarget && backTarget.roomId === roomId ? backTarget.tab : null
}

/** 取过就清掉：以后再从项目页点进任何一家机构，不会带着旧的来处。 */
export function clearFaGeneralBack(): void {
  backTarget = null
}
