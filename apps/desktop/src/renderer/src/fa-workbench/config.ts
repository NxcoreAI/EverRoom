import type { LucideIcon } from 'lucide-react'
import { FileText, Globe2, Table2 } from 'lucide-react'
import type { FaEngagementDisposition, FaMaterialKind } from '../../../shared/fa-workbench'

export type FaMaterialFilter = 'all' | FaMaterialKind

export const FA_MATERIAL_ICONS: Record<FaMaterialKind, LucideIcon> = {
  doc: FileText,
  web: Globe2,
  file: Table2,
}

export const FA_DISPOSITION_LABEL: Record<FaEngagementDisposition, string> = {
  strong_interest: 'faWorkbench:disposition.strong_interest',
  interest: 'faWorkbench:disposition.interest',
  watch: 'faWorkbench:disposition.watch',
  pass: 'faWorkbench:disposition.pass',
  pending: 'faWorkbench:disposition.pending',
  unknown: 'faWorkbench:disposition.unknown',
  none: 'faWorkbench:disposition.none',
}

export const FA_INBOX_KIND_LABEL = {
  feedback: 'faWorkbench:inboxKind.feedback',
  signal: 'faWorkbench:inboxKind.signal',
  minutes: 'faWorkbench:inboxKind.minutes',
  task: 'faWorkbench:inboxKind.task',
  fact: 'faWorkbench:inboxKind.fact',
} as const

export const FA_PRESENCE_LABEL = {
  need: 'faWorkbench:presence.need',
  alert: 'faWorkbench:presence.alert',
  live: 'faWorkbench:presence.live',
  calm: 'faWorkbench:presence.calm',
} as const

export const FA_DAY_LABEL = {
  today: 'faWorkbench:day.today',
  yesterday: 'faWorkbench:day.yesterday',
  earlier: 'faWorkbench:day.earlier',
} as const
