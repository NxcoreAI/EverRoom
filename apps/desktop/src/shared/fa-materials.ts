/** 资料整理：项目里整理出来的数据、冲突、缺口、联网核对；一处原文；确认时选哪一处。 */

export type FaMaterialsState = 'never' | 'queued' | 'running' | 'ready' | 'failed'

export interface FaMaterialsRunStats {
  files: number
  parsed: number
  reused: number
  failed: number
  evidences: number
  conflicts: number
  unlabeled: number
}

export interface FaMaterialsSource {
  evidenceId: string
  fileId: string
  fileName: string
  place: string
  locator: string
  part: string
  quote: string
  value: number | null
  text: string | null
  unit: string | null
  currency: string | null
  approx: boolean
}

export interface FaMaterialsItem {
  itemKey: string
  itemName: string
  groupKey: string
  groupName: string
  kind: 'money' | 'percent' | 'count' | 'text' | 'date'
  /** 归一后的期间：2024、2024H1、2024Q3、2024-01~09、2024-06、TTM。空串是没有期间。 */
  period: string
  basis: 'actual' | 'forecast' | 'target' | 'unknown'
  /** 定论的值；没定的给“几处都这么写的那个值”。 */
  value: number | null
  text: string | null
  unit: string | null
  currency: string | null
  approx: boolean
  decided: boolean
  decidedBy: string | null
  consensus: boolean
  hasConflict: boolean
  sources: FaMaterialsSource[]
}

export interface FaMaterialsConflict {
  id: string
  kind: 'value' | 'caliber' | 'period' | 'unit' | 'text_table' | 'image_text' | 'arithmetic'
  itemKey: string
  itemName: string
  period: string
  title: string
  summary: string
  status: 'open' | 'resolved' | 'dismissed'
  inboxItemId: string | null
  detail: Record<string, unknown>
  sides: Array<Record<string, unknown>>
}

export interface FaMaterialsGap {
  key: string
  kind: 'material' | 'item'
  title: string
  detail: string
  markedAt: string | null
}

export interface FaMaterialsWebCheck {
  id: string
  subject: string
  itemKey: string
  itemName: string
  class: 'match' | 'mismatch' | 'web_only' | 'internal_only'
  webValue: string
  internalValue: string
  url: string | null
  title: string | null
  siteName: string | null
  quote: string
  publishedAt: string | null
  retrievedAt: string
}

export interface FaMaterialsSummary {
  roomId: string
  state: FaMaterialsState
  lastRun: {
    id: string
    status: 'queued' | 'running' | 'done' | 'failed'
    trigger: string
    stats: FaMaterialsRunStats
    error: string | null
    finishedAt: string | null
  } | null
  counts: { files: number; evidences: number; conflicts: number; decisions: number; gaps: number; web: number }
  items: FaMaterialsItem[]
  conflicts: FaMaterialsConflict[]
  gaps: FaMaterialsGap[]
  web: FaMaterialsWebCheck[]
}

export interface FaMaterialsEvidenceDetail {
  id: string
  fileId: string
  fileName: string
  place: string
  locator: string
  part: string
  quote: string
  value: number | null
  text: string | null
  unit: string | null
  currency: string | null
  period: string
  basis: string
  approx: boolean
}

/** “等你确认”里资料整理条目的明细载荷（队列条目的 payload，登记在 inbox-details 里画）。 */
export interface FaMaterialsDecisionPayload {
  type: 'materials-decision'
  decisionId: string
  itemKey: string
  itemName: string
  period: string
  conflictId: string | null
  sides: Array<{
    /** 这一处是哪一种写法：数或字。 */
    value: number | null
    text: string | null
    unit: string | null
    currency: string | null
    approx: boolean
    basis: string
    sources: Array<{ evidenceId: string; fileName: string; place: string; locator: string; part: string; quote: string }>
  }>
}

/** 桌面端对资料整理暴露的接口。主进程和预加载层是旧版本时这些函数直接报错。 */
export interface FaMaterialsApi {
  summary(roomId: string): Promise<FaMaterialsSummary>
  run(roomId: string, trigger: 'manual' | 'agent'): Promise<{ runId: string }>
  evidence(roomId: string, evidenceId: string): Promise<FaMaterialsEvidenceDetail>
  markGap(roomId: string, key: string, note?: string): Promise<{ ok: true }>
  confirm(itemId: string, edits: Record<string, unknown>): Promise<{ id: string }>
}

export const FA_MATERIALS_CHANNEL_UNAVAILABLE = 'fa-materials-unavailable'