import { useSyncExternalStore } from 'react'

/** 一个模块自己的状态。组件卸载再挂上来还在，所以切走再切回标签页，搜过的字、展开的行都还在。 */
export interface FaStore<T extends object> {
  get: () => T
  set: (patch: Partial<T> | ((current: T) => Partial<T>)) => void
  subscribe: (listener: () => void) => () => void
}

export function createStore<T extends object>(initial: T): FaStore<T> {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set: (patch) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export function useStore<T extends object>(store: FaStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
