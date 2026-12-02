/**
 * 名单和内容区共用的项目清单：每个项目现在是什么状态、正在做哪一项、有没有要人处理的事。
 * 从全量数据里算出来，不另存。
 */
import { useMemo } from 'react'
import { useLocale, type Translate } from '@/i18n/LocaleContext'
import type { FaDataApi, FaDeal, FaDealProgress, FaDealStateChange, FaDealTodo, FaDealTracklog } from '../../../../shared/fa-data'
import { useFaWorkbench } from '../FaWorkbenchContext'
import {
  approvedOn,
  compareLife,
  faShortDay,
  ganttPlan,
  lifeChange,
  lifeKind,
  lifeOf,
  nearness,
  preSigningItems,
  workingItems,
  type FaGanttPlan,
  type FaLife,
  type FaLifeKind,
  type FaNearness,
} from './model'
import { optionsOf, useFaLibrary, workItemsOf, type FaLibraryRows, type FaOptions } from './FaLibrary'
import { rememberProjects } from '../roster'

export interface FaListedProject {
  roomId: string
  dealId: string
  deal: FaDeal
  title: string
  status: string
  life: FaLife | null
  kind: FaLifeKind
  /** 项目表按状态列哪些工作项。 */
  plan: FaGanttPlan
  progress: FaDealProgress[]
  tracklog: FaDealTracklog[]
  todos: FaDealTodo[]
  changes: FaDealStateChange[]
  near: FaNearness
  /** 身份行里那一句，名单里名称下面也是它：状态，加上正在做的工作。 */
  note: string
  /** note 里状态后面那一段，例如“项目获取与登记”。卡片在按状态分好列的看板里只写这一段，不再重复状态。 */
  detail: string
  /** 有要处理的事时那一句；没有就是空串。 */
  attention: string
  reason: string | null
  /** 最近一次转进现在这种状态的时间。 */
  changedAt: string | null
}

/** 近况那一句。已结束的不写；暂停的写暂停了几天。 */
export function attentionText(near: FaNearness, kind: FaLifeKind, pausedOn: string | null, t: Translate, now = new Date()): string {
  const why = near.why
  if (kind === 'ended') return ''
  if (kind === 'paused') {
    if (!pausedOn) return ''
    const days = Math.max(0, Math.round((now.getTime() - new Date(pausedOn).getTime()) / 86_400_000))
    return t('faWorkbench:presence.pausedFor', { n: days })
  }
  switch (why.reason) {
    case 'need': return t('faWorkbench:presence.need', { n: why.count })
    case 'itemLate': return t('faWorkbench:presence.itemLate', { item: why.item, n: why.late })
    case 'taskLate': return t('faWorkbench:presence.taskLate', { n: why.count })
    case 'owed': return t('faWorkbench:presence.owed', { n: why.count })
    case 'soon': return t('faWorkbench:presence.soon', { n: why.count })
    default: return t('faWorkbench:presence.calm')
  }
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const list = out.get(key) ?? []
    list.push(row)
    out.set(key, list)
  }
  return out
}

/** 身份行里那一句。 */
export function projectNote(
  life: FaLife | null,
  status: string,
  plan: FaGanttPlan,
  progress: readonly FaDealProgress[],
  items: readonly string[],
  since: string | null,
  t: Translate,
): string {
  const work = workingItems(plan, progress)[0]
  const end = faShortDay(since ? since.slice(0, 10) : null)
  const parts = (rest: string | null | undefined): string => [status, rest].filter(Boolean).join(' · ')
  switch (life) {
    case 'leads':
      return parts(preSigningItems(items)[0])
    case 'pitch': {
      const approved = approvedOn(items, progress)
      if (approved) return parts(t('faWorkbench:life.approved', { date: faShortDay(approved) }))
      return parts(work ?? preSigningItems(items)[1])
    }
    case 'follow':
      return parts(work ? t('faWorkbench:life.waiting', { item: work }) : '')
    case 'hold':
      return parts(work ? t('faWorkbench:life.pausedAt', { item: work }) : end)
    default:
      return parts(end)
  }
}

/**
 * 全部的项目，按名单的先后排。pendingByRoom 是旧的名单接口给的“每个项目有几项等你确认”。
 * 只有房间、还没有新表那一行的项目不在里面：打开它的时候补建（见 ensureDealRow）。
 */
export function listProjects(
  rows: FaLibraryRows,
  options: FaOptions,
  pendingByRoom: ReadonlyMap<string, number>,
  t: Translate,
  now = new Date(),
): FaListedProject[] {
  const items = workItemsOf(options)
  const owedByDeal = groupBy(rows.deal_tracklog.filter((row) => Boolean(row.owed)), (row) => row.deal_id)
  const listed = rows.deals.filter((deal) => deal.room_id).map((deal) => {
    const life = lifeOf(deal.status)
    const bundle = {
      progress: rows.deal_progress.filter((row) => row.deal_id === deal.id),
      tracklog: rows.deal_tracklog.filter((row) => row.deal_id === deal.id),
      todos: rows.deal_todos.filter((row) => row.deal_id === deal.id),
      changes: rows.deal_state_changes.filter((row) => row.deal_id === deal.id),
    }
    const change = lifeChange(bundle.changes, life)
    // 丢在哪个阶段，就看转成丢失以前是什么状态。
    const lost = life === 'lose' ? change : null
    const plan = ganttPlan(life, items, lost?.from_status ?? null)
    const near = nearness(life, plan, {
      pendingInbox: pendingByRoom.get(deal.room_id) ?? 0,
      progress: bundle.progress,
      todos: bundle.todos,
      owed: (owedByDeal.get(deal.id) ?? []).length,
    }, now)
    return { deal, life, plan, ...bundle, near, change }
  })
  listed.sort((a, b) => {
    const life = compareLife({ life: a.life, rank: a.near.rank }, { life: b.life, rank: b.near.rank })
    if (life !== 0) return life
    // 同一列里，拖过的按看板排位排（没有的排后面，保持原来的先后）。
    const rankA = a.deal.board_rank ?? Number.MAX_SAFE_INTEGER
    const rankB = b.deal.board_rank ?? Number.MAX_SAFE_INTEGER
    return rankA - rankB
  })
  return listed.map((entry) => {
    const kind = lifeKind(entry.life)
    const changedAt = entry.change?.created_at ?? null
    const note = projectNote(entry.life, entry.deal.status, entry.plan, entry.progress, items, changedAt, t)
    return {
      roomId: entry.deal.room_id,
      dealId: entry.deal.id,
      deal: entry.deal,
      title: entry.deal.short_name,
      status: entry.deal.status,
      life: entry.life,
      kind,
      plan: entry.plan,
      progress: entry.progress,
      tracklog: entry.tracklog,
      todos: entry.todos,
      changes: entry.changes,
      near: entry.near,
      note,
      detail: note.split(' · ').slice(1).join(' · '),
      attention: attentionText(entry.near, kind, entry.life === 'hold' ? changedAt : null, t, now),
      reason: entry.change?.reason || null,
      changedAt,
    }
  })
}

/** 名单里“每个项目有几项等你确认”：旧的名单接口按房间编号给。 */
export function pendingByRoomOf(projects: ReadonlyArray<{ projectRoomId: string; presence: { pendingInbox: number } }>): Map<string, number> {
  const map = new Map<string, number>()
  for (const project of projects) {
    if (project.presence.pendingInbox > 0) map.set(project.projectRoomId, project.presence.pendingInbox)
  }
  return map
}

/** 全部的项目，按名单的先后排。数据底座挂在最外层，名单和内容区都从这里取，算的是同一份。 */
export function useFaProjectList(): FaListedProject[] {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const { sidebar } = useFaWorkbench()
  const pendingByRoom = useMemo(() => pendingByRoomOf(sidebar?.projects ?? []), [sidebar])
  const listed = useMemo(() => (rows ? listProjects(rows, optionsOf(rows), pendingByRoom, t) : []), [rows, pendingByRoom, t])
  // 外壳和内容区不在这一层的下面，按房间编号找项目和头像的地方从这里取最新的。
  return useMemo(() => { rememberProjects(listed); return listed }, [listed])
}

/** 这次会话里已经试着补建过的房间。补建只试一次，失败了也不再反复重试。 */
const ensureTried = new Set<string>()

/** 只有房间、还没有新表那一行的项目（刚登记的线索）：补建一行，成功返回 true。同一个房间只试一次。 */
export async function ensureDealRow(data: FaDataApi, roomId: string, title: string): Promise<boolean> {
  if (ensureTried.has(roomId)) return false
  ensureTried.add(roomId)
  try {
    await data.create('deals', { room_id: roomId, short_name: title } as never)
    return true
  } catch {
    return false
  }
}
