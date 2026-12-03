/**
 * 首页内容区的标签页：现在看的是哪一页；从二级页或项目「返回」时回到哪里。
 * 状态放在模块里，不放在组件里：切到机构页或项目页时首页这一栏整个卸载，回来还要接着看。
 *
 * 标签不跟着视图复位：从投资人页点进机构档案，标签停在投资人，回来还是投资人那一页。
 * 只有明确回首页的动作（点侧栏标签、搜索打开某一页、新建项目）才换页。
 */
import { createStore, useStore } from './store'
import { FA_INBOX_OPEN_EVENT, requestInboxOpen } from '../inbox-details'
import { pageLabels, type PageId } from '@/data/navigation'
import { useFaWorkbench } from '../../FaWorkbenchContext'

export type FaGeneralTab = 'overview' | 'projects' | 'investors' | 'events' | 'calendar' | 'contacts'

export const FA_GENERAL_TABS: ReadonlyArray<{ readonly id: FaGeneralTab; readonly label: string }> = [
  { id: 'overview', label: 'faWorkbench:g.tab.overview' },
  { id: 'projects', label: 'faWorkbench:g.tab.projects' },
  { id: 'investors', label: 'faWorkbench:g.tab.investors' },
  { id: 'events', label: 'faWorkbench:g.tab.events' },
  { id: 'calendar', label: 'faWorkbench:g.tab.calendar' },
  { id: 'contacts', label: 'faWorkbench:g.tab.contacts' },
]

/** 二级页的「返回」回到哪：首页的某一页、某个项目，或者应用的别的页（文件、资料、记忆……）。 */
export type FaReturn =
  | { kind: 'general'; tab: FaGeneralTab }
  | { kind: 'project'; roomId: string }
  | { kind: 'page'; page: PageId }

/** 压在上面的那一层是什么：二层页或项目页。 */
export type FaNavTarget =
  | { kind: 'institution'; roomId: string }
  | { kind: 'person'; personId: string }
  | { kind: 'event'; eventId: string }
  | { kind: 'project'; roomId: string; followup?: string }

/** 来处是谁：按层比，不按整条比（同一个项目里换一块，来处不变）。 */
const samePlace = (a: FaNavTarget, b: FaNavTarget): boolean => {
  if (a.kind === 'project' && b.kind === 'project') return a.roomId === b.roomId
  if (a.kind !== 'project' && b.kind !== 'project') return a.kind === b.kind
  return false
}

const tabStore = createStore<{
  tab: FaGeneralTab
  /** 最近一次打开二级页或项目时记下的来处；打开之前为 null。 */
  back: FaReturn | null
  /** 上面压着的那一层。 */
  target: FaNavTarget | null
}>({ tab: 'overview', back: null, target: null })

export const useFaGeneralTab = (): FaGeneralTab => useStore(tabStore).tab

/** 首页挂着的时候换标签：点侧栏标签、搜索打开某一页。 */
export function setFaGeneralTab(tab: FaGeneralTab): void {
  tabStore.set({ tab })
}

/** 读一下现在停在哪一页（不在 React 里的时候用）。 */
export const faGeneralTabNow = (): FaGeneralTab => tabStore.get().tab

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
 * 从首页的某一页点进二级页、或者从列表点进项目时调：来处就是现在停的那一页，标签留在这一页。
 */
export function rememberFromTab(): void {
  tabStore.set({ back: { kind: 'general', tab: tabStore.get().tab } })
}

/**
 * 打开二级页时记下它是从哪来的：
 * - 首页挂着：来处是首页现在停的那一页；
 * - 首页没挂（从项目页或它的跟进页进来）：来处是那个项目；
 * - 都没有（从应用的别的页进来）：来处是那一页。
 * 同一层再点一次（在机构档案里点它的投资人、再点回机构）不重记；在机构档案里换一家机构，来处原样留着；
 * 从左栏标签点开另一层时才换。没有来处就记下现在这一处。
 */
export function rememberEntry(
  target: FaNavTarget | null,
  where: { homeLaidOut: boolean; root: FaNavTarget | null; away?: PageId | null },
  /**
   * 同一层里换了一条（机构档案点进它的投资人、换一家机构）：来处不变。
   * investors 是投资人分区里的几层之间；layer 是这一层自己换家。
   */
  sameSection?: 'investors' | 'layer',
): void {
  const { back, target: last } = tabStore.get()
  const base: FaReturn = where.homeLaidOut
    ? { kind: 'general', tab: tabStore.get().tab }
    : where.away
      ? { kind: 'page', page: where.away }
      : where.root?.kind === 'project'
        ? { kind: 'project', roomId: where.root.roomId }
        : { kind: 'general', tab: 'overview' }
  if (target === null) {
    // Esc 退回一级页：来处换成一级页那一层。来处本来就对不上时不动它。
    if (!back) return
    tabStore.set({ back: base, target: null })
    return
  }
  const sameLayer = last !== null && (sameSection === 'layer'
    ? true
    : sameSection === 'investors'
      ? last.kind === 'institution' || last.kind === 'person'
      : samePlace(last, target))
  const fromHere = target.kind !== 'project' && last?.kind === 'institution'
  // 在机构档案里换一家机构、在项目里换一块：来处不变。打开另一层、或者原来没记过来处：按现在这一处重记。
  if (!back) { tabStore.set({ back: base, target }); return }
  if (sameLayer || fromHere) { tabStore.set({ target }); return }
  tabStore.set({ back: base, target })
}

/** 打开二级页或项目以后清掉来处就不再回得来：新项目自己就是这一摞的底，搜索打开的那一页也不是来处。 */
export function clearFaReturn(): void {
  tabStore.set({ back: null, target: null })
}

export function useFaReturn(): FaReturn | null {
  return useStore(tabStore).back
}

/** 读一下来处（不在 React 里的时候用）。 */
export const faReturnNow = (): FaReturn | null => tabStore.get().back

/** 二级页上「返回」写什么：首页的某一页、项目、应用的别的页。没有来处就不写，只写「返回」。 */
export function faReturnLabel(back: FaReturn | null, t: (key: string, params?: Record<string, string | number>) => string): string | undefined {
  if (!back) return undefined
  const name = back.kind === 'general'
    ? t(FA_GENERAL_TABS.find((option) => option.id === back.tab)?.label ?? 'faWorkbench:g.tab.overview')
    : back.kind === 'project'
      ? null
      : t(pageLabels[back.page])
  return name === null ? t('faWorkbench:obj.backProject') : t('faWorkbench:obj.backTo', { name })
}

/** 走「返回」：从应用的别的页进来时，请应用把页面换回去。 */
export function useFaReturnAction(): { back: FaReturn | null; run: () => void } {
  const back = useFaReturn()
  const { navigate } = useFaWorkbench()
  return { back, run: () => { if (back?.kind === 'page') navigate?.(back.page) } }
}