import type { LucideIcon } from 'lucide-react'
import { AlertCircle, Check, FileText, Flag, Globe2, Inbox, Mic, Table2 } from 'lucide-react'
import type { FaEngagementDisposition, FaMaterialKind } from '../../../shared/fa-workbench'

export type FaRailTab = 'act' | 'files'
export type FaActivityType = 'stage' | 'meeting' | 'todo' | 'note' | 'contact' | 'log'
export type FaActivityFilter = 'all' | 'meeting' | 'todo' | 'log'
export type FaMaterialFilter = 'all' | FaMaterialKind
export type FaShape = 'round' | 'square' | 'pill' | 'drop' | 'tri' | 'diamond'
export type FaTone = 'ink' | 'slate' | 'clay' | 'moss' | 'plum' | 'teal'

export const FA_RAIL_TABS: ReadonlyArray<{ id: FaRailTab; label: string }> = [
  { id: 'act', label: 'faWorkbench:rail.tab.act' },
  { id: 'files', label: 'faWorkbench:rail.tab.files' },
]

export const FA_ACTIVITY_FILTERS: ReadonlyArray<{ id: FaActivityFilter; label: string }> = [
  { id: 'all', label: 'faWorkbench:rail.filter.all' },
  { id: 'meeting', label: 'faWorkbench:rail.filter.meeting' },
  { id: 'todo', label: 'faWorkbench:rail.filter.todo' },
  { id: 'log', label: 'faWorkbench:rail.filter.log' },
]

export const FA_ACTIVITY_ICONS: Record<FaActivityType, LucideIcon> = {
  stage: Flag,
  meeting: Mic,
  todo: AlertCircle,
  note: FileText,
  contact: Inbox,
  log: Check,
}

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

export const FA_INBOX_STATUS_LABEL = {
  pending: 'faWorkbench:inboxStatus.pending',
  confirmed: 'faWorkbench:inboxStatus.confirmed',
  rejected: 'faWorkbench:inboxStatus.rejected',
  applied: 'faWorkbench:inboxStatus.applied',
  undone: 'faWorkbench:inboxStatus.undone',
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

export const FA_DEAL_TYPE_LABEL = {
  equity: 'faWorkbench:dealType.equity',
  secondary: 'faWorkbench:dealType.secondary',
  ma: 'faWorkbench:dealType.ma',
} as const

export const FA_INSTITUTION_STATUS_LABEL = {
  active: 'faWorkbench:institutionStatus.active',
  inactive: 'faWorkbench:institutionStatus.inactive',
  unknown: 'faWorkbench:institutionStatus.unknown',
} as const

export const FA_FUND_STATUS_LABEL = {
  active: 'faWorkbench:fundStatus.active',
  inactive: 'faWorkbench:fundStatus.inactive',
  unknown: 'faWorkbench:fundStatus.unknown',
} as const

export const FA_INVESTMENT_ROLE_LABEL = {
  lead: 'faWorkbench:investmentRole.lead',
  follow: 'faWorkbench:investmentRole.follow',
  unknown: 'faWorkbench:investmentRole.unknown',
} as const

export const FA_FEEDBACK_STATUS_LABEL = {
  draft: 'faWorkbench:feedbackStatus.draft',
  confirmed: 'faWorkbench:feedbackStatus.confirmed',
  dismissed: 'faWorkbench:feedbackStatus.dismissed',
} as const

/** 拒绝和观察的标准原因，取值与网关 FA_PASS_REASONS 一致。 */
export const FA_PASS_REASON_LABEL: Record<string, string> = {
  stage_mismatch: 'faWorkbench:reason.stage_mismatch',
  ticket_mismatch: 'faWorkbench:reason.ticket_mismatch',
  sector_no_thesis: 'faWorkbench:reason.sector_no_thesis',
  portfolio_conflict: 'faWorkbench:reason.portfolio_conflict',
  geography_mismatch: 'faWorkbench:reason.geography_mismatch',
  valuation_high: 'faWorkbench:reason.valuation_high',
  traction_weak: 'faWorkbench:reason.traction_weak',
  no_dry_powder: 'faWorkbench:reason.no_dry_powder',
  timing: 'faWorkbench:reason.timing',
  other: 'faWorkbench:reason.other',
}

export const FA_SHAPES: ReadonlyArray<FaShape> = ['round', 'square', 'pill', 'drop', 'tri', 'diamond']
export const FA_TONES: ReadonlyArray<FaTone> = ['ink', 'slate', 'clay', 'moss', 'plum', 'teal']

export type FaAvatar = { shape: FaShape; tone: FaTone }

/*
 * 用户给项目选过的头像记在本机。没选过的项目，头像由项目编号算出来，每次都一样。
 * 以后项目表有了形状和颜色两个字段，加载名单时调 setFaAvatarChoice 登记进来，调用处不用改。
 */
const CHOSEN_AVATARS_KEY = 'everroom:fa:project-avatar:v1'
const chosenAvatars = new Map<string, FaAvatar>()
let chosenAvatarsLoaded = false

function avatarStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function isAvatar(value: unknown): value is FaAvatar {
  if (!value || typeof value !== 'object') return false
  const { shape, tone } = value as Record<string, unknown>
  return FA_SHAPES.includes(shape as FaShape) && FA_TONES.includes(tone as FaTone)
}

function loadChosenAvatars(): void {
  if (chosenAvatarsLoaded) return
  chosenAvatarsLoaded = true
  try {
    const raw = avatarStorage()?.getItem(CHOSEN_AVATARS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object') {
      for (const [roomId, avatar] of Object.entries(parsed)) {
        if (isAvatar(avatar)) chosenAvatars.set(roomId, avatar)
      }
    }
  } catch {
    // 本机存储读不了：按没选过处理。
  }
}

export function setFaAvatarChoice(roomId: string, avatar: FaAvatar): void {
  loadChosenAvatars()
  chosenAvatars.set(roomId, avatar)
  try {
    avatarStorage()?.setItem(CHOSEN_AVATARS_KEY, JSON.stringify(Object.fromEntries(chosenAvatars)))
  } catch {
    // 写不进去就先用着，下次启动回到按编号算出来的头像。
  }
}

/** 随机一个头像形状和颜色：新建项目弹窗打开时的默认预览。 */
export function randomAvatar(): FaAvatar {
  return {
    shape: FA_SHAPES[Math.floor(Math.random() * FA_SHAPES.length)]!,
    tone: FA_TONES[Math.floor(Math.random() * FA_TONES.length)]!,
  }
}

/** 头像：用户选过的用选的，没选过的由项目编号决定。 */
export function faAvatarOf(roomId: string): FaAvatar {
  loadChosenAvatars()
  const chosen = chosenAvatars.get(roomId)
  if (chosen) return chosen
  let hash = 0x811c9dc5
  for (const char of roomId) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return {
    shape: FA_SHAPES[hash % FA_SHAPES.length]!,
    tone: FA_TONES[(hash >>> 8) % FA_TONES.length]!,
  }
}
