/**
 * 项目打开到哪一块。每个项目记着自己上次看的那一块；别的地方（搜索）也能要它打开到某一块。
 *
 * 记忆和请求都放在这里，不在页面组件里：搜索只要项目、不要页面，页面卸载了记忆和请求也要在。
 */
import type { FaContentBlock } from './FaProjectContent'
import { createStore, useStore } from './general/store'

export interface FaBlockRequest {
  roomId: string
  block: FaContentBlock
}

/** 每个项目上次看的那一块。头一回打开是“概览”。 */
const seen = new Map<string, FaContentBlock>()
const store = createStore<{ request: FaBlockRequest | null }>({ request: null })

export function faBlockOf(roomId: string): FaContentBlock {
  return seen.get(roomId) ?? 'overview'
}

export function faRememberBlock(roomId: string, block: FaContentBlock): void {
  seen.set(roomId, block)
}

/** 要把某个项目打开到某一块。那个项目的页面挂着就切过去；没挂着，下次挂上来就是这一块。 */
export function requestFaBlock(roomId: string, block: FaContentBlock): void {
  faRememberBlock(roomId, block)
  store.set({ request: { roomId, block } })
}

/** 项目页面里换了一块以后调：不再照请求里的那一块显示。 */
export function clearFaBlockRequest(): void {
  if (store.get().request) store.set({ request: null })
}

export function useFaBlockRequest(): FaBlockRequest | null {
  return useStore(store).request
}
