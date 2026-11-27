import { useEffect, useState } from 'react'
import { providerIconKind } from '@/components/pages/sources/sourceKinds'
import type { SourceIconKind } from '@/components/pages/sources/SourceIcon'

const REFRESH_MS = 30_000

/** 侧栏底部“连接应用”上的小图标：已经连上的几类应用，最多取前几个。每 30 秒跟着数据刷新一次。 */
export function useConnectedAppIcons(limit = 3): SourceIconKind[] {
  const [icons, setIcons] = useState<SourceIconKind[]>([])

  useEffect(() => {
    const nxcore = window.nxcore
    if (!nxcore?.sources || !nxcore.nangoConnector || !nxcore.obsidian || !nxcore.agentAuth) return
    let cancelled = false
    let timer = 0
    const load = async () => {
      const [local, connector, vaults, auth] = await Promise.allSettled([
        nxcore.sources.list(),
        nxcore.nangoConnector.status(),
        nxcore.obsidian.list(),
        nxcore.agentAuth.status(),
      ])
      if (cancelled) return
      const next: SourceIconKind[] = []
      if (auth.status === 'fulfilled') {
        if (auth.value.feishu.userAuthorized) next.push('feishu')
        if (auth.value.tencentMeeting.userAuthorized) next.push('tencent-meeting')
      }
      if (local.status === 'fulfilled') {
        for (const source of local.value) next.push(source.kind as SourceIconKind)
      }
      if (vaults.status === 'fulfilled' && vaults.value.length > 0) next.push('obsidian-vault')
      if (connector.status === 'fulfilled') {
        for (const connection of connector.value?.connections ?? []) next.push(providerIconKind(connection.provider))
      }
      // 内容没变就不更新，免得每 30 秒白重画一次侧栏。
      setIcons((current) => (
        current.length === next.length && current.every((kind, index) => kind === next[index]) ? current : next
      ))
    }
    const tick = () => { void load().catch(() => undefined) }
    tick()
    timer = window.setInterval(() => { if (!document.hidden) tick() }, REFRESH_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  return icons.slice(0, limit)
}
