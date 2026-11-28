/**
 * 资料整理的界面：取值、发整理、取一处原文、标缺口。
 *
 * 和 FaLibrary 一样把数据放在内存里，一个项目一份；整理在后台跑的时候隔几秒重取一次，跑完就停。
 * 主进程和预加载层还是旧版本时（改了代码还没重启应用）如实报不可用，不假装有数据。
 */
import { useCallback, useEffect, useState } from 'react'
import {
  FA_MATERIALS_CHANNEL_UNAVAILABLE,
  type FaMaterialsApi,
  type FaMaterialsEvidenceDetail,
  type FaMaterialsSummary,
} from '../../../../shared/fa-materials'
import { faErrorText } from '../format'

/** 工作台现在只接桌面端；验证页（浏览器 mock）没有这条通道。 */
export function desktopFaMaterialsClient(): FaMaterialsApi | null {
  const api = window.nxcore?.faMaterials
  if (!api || typeof api.summary !== 'function') return null
  return api
}

export interface FaMaterialsData {
  data: FaMaterialsSummary | null
  error: string | null
  loading: boolean
  refresh: () => void
  /** 发起整理；发完立刻重取一次（状态变成排队）。 */
  run: () => Promise<void>
  markGap: (key: string) => Promise<void>
  evidence: (evidenceId: string) => Promise<FaMaterialsEvidenceDetail>
  /** 整理在后台跑的时候是 true：隔几秒自动重取。 */
  polling: boolean
}

const POLL_MS = 3000

export function useFaMaterialsData(roomId: string): FaMaterialsData {
  const client = desktopFaMaterialsClient()
  const [data, setData] = useState<FaMaterialsSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => { setTick((value) => value + 1) }, [])

  useEffect(() => {
    if (!client) {
      setError(FA_MATERIALS_CHANNEL_UNAVAILABLE)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void client.summary(roomId)
      .then((summary) => {
        if (cancelled) return
        setData(summary)
        setError(null)
      })
      .catch((reason: unknown) => { if (!cancelled) setError(faErrorText(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [client, roomId, tick])

  const polling = data?.state === 'queued' || data?.state === 'running'
  useEffect(() => {
    if (!polling) return
    const timer = window.setTimeout(() => { refresh() }, POLL_MS)
    return () => { window.clearTimeout(timer) }
  }, [polling, data, refresh])

  const run = useCallback(async () => {
    if (!client) throw new Error(FA_MATERIALS_CHANNEL_UNAVAILABLE)
    await client.run(roomId, 'manual')
    refresh()
  }, [client, roomId, refresh])

  const markGap = useCallback(async (key: string) => {
    if (!client) throw new Error(FA_MATERIALS_CHANNEL_UNAVAILABLE)
    await client.markGap(roomId, key)
    refresh()
  }, [client, roomId, refresh])

  const evidence = useCallback(async (evidenceId: string) => {
    if (!client) throw new Error(FA_MATERIALS_CHANNEL_UNAVAILABLE)
    return client.evidence(roomId, evidenceId)
  }, [client, roomId])

  return { data, error, loading, refresh, run, markGap, evidence, polling }
}

/** 一处取值给人看的写法：“1.2 亿元”“87 家”“58.3%”。 */
export function faMaterialValue(value: number | null, text: string | null, unit: string | null, currency: string | null, approx = false): string {
  if (text !== null) return text
  if (value === null) return '—'
  const number = unit === '%'
    ? `${trimNumber(value, 1)}%`
    : currency && !['CNY', '元'].includes(currency)
      ? `${trimNumber(value, 2)} ${currency}`
      : `${trimNumber(value, 2)} ${unit ?? ''}`
  return `${approx ? '约 ' : ''}${number.trim()}`
}

function trimNumber(value: number, digits: number): string {
  const fixed = Number(value.toFixed(digits))
  return fixed.toLocaleString('zh-CN')
}

/** 金额按中文习惯写成亿/万：“1.2 亿元”“9,870 万元”。 */
export function faMoneyText(value: number | null, currency: string | null): string {
  if (value === null) return '—'
  const unit = currency && !['CNY', '元'].includes(currency) ? currency : '元'
  const abs = Math.abs(value)
  if (abs >= 1e8) return `${trimNumber(value / 1e8, 2)} 亿${unit}`
  if (abs >= 1e4) return `${trimNumber(value / 1e4, 2)} 万${unit}`
  return `${trimNumber(value, 2)} ${unit}`
}