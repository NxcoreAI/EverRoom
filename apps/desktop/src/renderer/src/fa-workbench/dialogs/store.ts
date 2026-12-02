import { useSyncExternalStore } from 'react'

export type FaDialogKind = 'settings' | 'connect' | 'new-project'

function createFaDialogStore() {
  let current: FaDialogKind | null = null
  const listeners = new Set<() => void>()
  const emit = () => { listeners.forEach((listener) => listener()) }
  return {
    open(kind: FaDialogKind) {
      current = kind
      emit()
    },
    close() {
      if (current === null) return
      current = null
      emit()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    current: () => current,
  }
}

const store = createFaDialogStore()

/** 打开工作台的弹窗：设置、连接应用、新建项目。一次只开一个。 */
export function openFaDialog(kind: FaDialogKind): void {
  store.open(kind)
}

export function closeFaDialog(): void {
  store.close()
}

export function faDialogKind(): FaDialogKind | null {
  return store.current()
}

export function useFaDialogKind(): FaDialogKind | null {
  return useSyncExternalStore(store.subscribe, store.current, store.current)
}
