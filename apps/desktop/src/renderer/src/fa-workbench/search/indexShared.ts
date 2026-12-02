/**
 * 结构化索引的几段共用的东西：输入是什么、一条记录在建成以前长什么样、从数据底座里查名字的几张表。
 * 各段的算法在 indexProject.ts（项目）、indexInvestor.ts（投资人）、indexLibrary.ts（事件、日程、待办、资料、同事），
 * index.ts 把它们拼成一份索引。
 */
import type { AppLocale, Translate } from '@/i18n/LocaleContext'
import type { FaDealDocument, FaInvestmentFirm, FaInvestorContact } from '../../../../shared/fa-data'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'
import { personName, type FaLibraryRows } from '../content/FaLibrary'
import type { FaListedProject } from '../content/FaProjectList'
import { eventsOf, type FaEventView } from '../content/general/calendarModel'
import { firmsOf, peopleOf, type FaFirmView, type FaPersonView } from '../content/general/investorsModel'
import { faDay } from '../content/model'
import type { FaSearchDoc, FaSearchField } from './types'

/** 没开完的日程和快到期的待办在“全部”里各列几条；待办往后看这么多天。 */
export const FA_SEARCH_UPCOMING_WINDOW = 3 * 86_400_000

export const join = (parts: ReadonlyArray<string | false | null | undefined>): string => parts.filter(Boolean).join(' · ')

export const time = (iso: string | null | undefined): number => {
  const parsed = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

export const extOf = (name: string): string => {
  const match = name.match(/\.([a-z0-9]+)$/i)
  return match?.[1] ? match[1].toUpperCase() : ''
}

/** 项目文件的类别，和资料块里的叫法一样。 */
export const DOC_TYPE_LABEL: Record<string, string> = {
  pitch_deck: 'faWorkbench:mat.kindPitch', teaser: 'faWorkbench:mat.kindTeaser', bp: 'faWorkbench:mat.kindBp', other: 'faWorkbench:mat.kindOther',
}

export interface FaSearchIndexInput {
  rows: FaLibraryRows
  /** 名单的先后：在推进的、暂停的、已结束的。 */
  projects: FaListedProject[]
  /** 还没有处理的待确认项。 */
  inbox: FaInboxItemView[]
  t: Translate
  locale: AppLocale
  /** 打开面板的那一刻。 */
  now: number
}

export interface FaIndexContext extends FaSearchIndexInput {
  /** 本地日期，YYYY-MM-DD。 */
  today: string
  nowDate: Date
  dealById: Map<string, FaListedProject>
  firmById: Map<string, FaInvestmentFirm>
  contactById: Map<string, FaInvestorContact>
  dealDocById: Map<string, FaDealDocument>
  /** 机构到它的房间编号。 */
  firmRooms: Map<string, string>
  firms: FaFirmView[]
  people: FaPersonView[]
  /** 全部的日程，各带着日历页列不列它。 */
  meetings: FaMeetingSource[]
  /** 同事的名字；名字没填时是界面上的叫法（“我”、职级）。 */
  nameOf: (id: string | null | undefined) => string
  firmName: (id: string | null | undefined) => string
  projectOf: (dealId: string | null | undefined) => FaListedProject | null
}

/** 一条记录在建成以前的样子。fields 里可以有 null，建成时滤掉。 */
export interface FaSearchDraft {
  kind: FaSearchDoc['kind']
  id: string
  title: string
  sub: string
  note?: string
  alert?: boolean
  avatar: FaSearchDoc['avatar']
  target: FaSearchDoc['target']
  at?: number | null
  /** 结束的时刻。日程在它以前都算没开完。 */
  end?: number | null
  /** 已经做完的（待办）。 */
  done?: boolean
  fields: Array<FaSearchField | null>
}

/** 一场日程，和它在不在日历页的清单里。 */
export interface FaMeetingSource {
  view: FaEventView
  inCalendar: boolean
}

/**
 * 日历页只列自己参与的、还在推进的项目的日程；挂在别的项目上的、项目已经结束的，日历页不列，
 * 但在项目页的投资人那一块里还看得到（每家机构下面的会和按周的安排）。两边都算展示出来的，都收。
 */
function meetingSources(rows: FaLibraryRows): FaMeetingSource[] {
  const listed = new Map(eventsOf(rows).map((view) => [view.id, view] as const))
  const todoEvents = new Set(rows.deal_todos.map((todo) => todo.calendar_event_id).filter((id): id is string => Boolean(id)))
  const deals = new Map(rows.deals.map((deal) => [deal.id, deal] as const))
  const pad = (value: number): string => String(value).padStart(2, '0')
  const out: FaMeetingSource[] = []
  for (const row of rows.calendar_events) {
    // 待办自动占的那一小时跟着待办走，待办自己有一条记录。
    if (todoEvents.has(row.id)) continue
    const shown = listed.get(row.id)
    if (shown) {
      out.push({ view: shown, inCalendar: true })
      continue
    }
    const start = new Date(row.start_time)
    const end = new Date(row.end_time)
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue
    const deal = row.deal_id ? deals.get(row.deal_id) ?? null : null
    const custom = row.is_custom ? row.custom_meeting_name?.trim() : ''
    const text = (value: string | null | undefined): string => (typeof value === 'string' ? value.trim() : '')
    out.push({
      inCalendar: false,
      view: {
        id: row.id,
        row,
        dealId: deal?.id ?? null,
        projectTitle: deal?.short_name || deal?.company_full_name || null,
        todoId: null,
        title: custom || text(row.meeting_name),
        type: text(row.meeting_type),
        date: faDay(start),
        start: `${pad(start.getHours())}:${pad(start.getMinutes())}`,
        end: `${pad(end.getHours())}:${pad(end.getMinutes())}`,
        startMs: start.getTime(),
        endMs: end.getTime(),
        place: text(row.location_type) || '线下',
        address: text(row.location_address),
        attendees: Array.isArray(row.attendees) ? row.attendees.filter((item): item is string => typeof item === 'string') : [],
      },
    })
  }
  return out
}

export function indexContextOf(input: FaSearchIndexInput): FaIndexContext {
  const { rows, t } = input
  const firmRooms = new Map<string, string>()
  for (const firm of rows.investment_firms) if (firm.room_id) firmRooms.set(firm.id, firm.room_id)
  const firmById = new Map(rows.investment_firms.map((firm) => [firm.id, firm] as const))
  const dealById = new Map(input.projects.map((project) => [project.dealId, project] as const))
  const firms = firmsOf(rows)
  return {
    ...input,
    today: faDay(new Date(input.now)),
    nowDate: new Date(input.now),
    dealById,
    firmById,
    contactById: new Map(rows.investor_contacts.map((contact) => [contact.id, contact] as const)),
    dealDocById: new Map(rows.deal_documents.map((doc) => [doc.id, doc] as const)),
    firmRooms,
    firms,
    people: peopleOf(rows, firms),
    meetings: meetingSources(rows),
    nameOf: (id) => personName(rows, id, t),
    firmName: (id) => (id ? firmById.get(id)?.org_name ?? '' : ''),
    projectOf: (dealId) => (dealId ? dealById.get(dealId) ?? null : null),
  }
}
