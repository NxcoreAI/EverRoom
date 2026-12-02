import { useEffect, useSyncExternalStore } from 'react'

let clock = 0
const subscribe = (): (() => void) => () => undefined
const snapshot = (): number => clock || (clock = Date.now())
const server = (): number => 0

/**
 * 打开面板的那一刻。面板每次挂上来重新取一次，挂着的时候不变；画的时候不取时间。
 */
export function useFaSearchClock(): number {
  useEffect(() => () => { clock = 0 }, [])
  return useSyncExternalStore(subscribe, snapshot, server)
}
