/**
 * 本机 FA 数据的归属状态：属于哪个账号、现在能不能用。
 *
 * 规则（用户定的）：数据不登录不能用，账号之间隔离。归属由网关算，主进程把当前账号交给网关；
 * 这里只读结果并跟着账号变化刷新。登录完、内容区打开前都先拿一次最新的（ownershipAfterSync）。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import type { CloudAccountStatus, FaDataOwnership } from '../../../../shared/sources'

interface FaOwnershipContextValue {
  /** null 还没有结果（启动中或通道不可用）。 */
  ownership: FaDataOwnership | null
  refresh(): Promise<FaDataOwnership | null>
}

const FaOwnershipContext = createContext<FaOwnershipContextValue | null>(null)

/**
 * 没有外壳上那一层时的兜底：直接画某个内容块（测试页面、单独看一块）就当数据没有锁。
 * 外壳上那一层照旧管着自己的归属。
 */
const UNLOCKED: FaOwnershipContextValue = { ownership: null, refresh: async () => null }

/** 归属只认带 canUse 的对象：通道没就绪或主进程给了空值时，按“还没有结果”处理，整页不能崩。 */
function normalizeOwnership(value: unknown): FaDataOwnership | null {
  if (!value || typeof value !== 'object') return null
  return typeof (value as { canUse?: unknown }).canUse === 'boolean' ? value as FaDataOwnership : null
}

export function FaOwnershipProvider({ children }: { children: ReactNode }) {
  const [ownership, setOwnership] = useState<FaDataOwnership | null>(null)

  const refresh = useCallback(async () => {
    const api = window.nxcore?.faSync
    if (!api) return null
    try {
      const next = normalizeOwnership(await api.ownershipAfterSync({ quiet: true }))
      setOwnership(next)
      return next
    } catch {
      return null
    }
  }, [])

  useEffect(() => {
    // 启动读一次、账号变化时读一次（setState 在异步回调里）。
    const initial = window.setTimeout(() => { void refresh() }, 0)
    const api = window.nxcore?.faSync
    const offOwnership = api?.onOwnershipChanged((next) => setOwnership(normalizeOwnership(next)))
    const onAccountChanged = (event: Event) => {
      const account = (event as CustomEvent<CloudAccountStatus>).detail
      // 账号状态落定以后再读：主进程收到登录/登出会先交给网关，这里拿的是交完的结果。
      if (account && typeof account.authenticated === 'boolean') void refresh()
    }
    window.addEventListener('everroom-account-status-changed', onAccountChanged)
    return () => {
      window.clearTimeout(initial)
      offOwnership?.()
      window.removeEventListener('everroom-account-status-changed', onAccountChanged)
    }
  }, [refresh])

  const value = useMemo(() => ({ ownership, refresh }), [ownership, refresh])
  return <FaOwnershipContext.Provider value={value}>{children}</FaOwnershipContext.Provider>
}

export function useFaOwnership(): FaOwnershipContextValue {
  return useContext(FaOwnershipContext) ?? UNLOCKED
}