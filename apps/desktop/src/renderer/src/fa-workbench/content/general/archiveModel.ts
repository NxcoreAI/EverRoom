/**
 * 档案页（机构档案、投资人档案）的纯逻辑：从数据底座取出它们的行、联系方式打码、联系人怎么列。
 * 档案页在项目里是第三级，在首页是第二级；两种来处画的是同一种页面，只是对象头里那句归档说明不同。
 */
import type { FaLibraryRows } from '../FaLibrary'
import { maskContact, peopleOf, firmsOf, type FaFirmView, type FaPersonView } from './investorsModel'

/** 这一页是从哪条路进来的：项目里（跟进页的右上「机构档案」）还是首页投资人页。 */
export interface FaArchiveContext {
  /** 在项目里时带上项目名，对象头写「在 xxx 的机构档案」。 */
  projectTitle: string | null
}

export function firmArchiveOf(rows: FaLibraryRows, roomId: string): FaFirmView | null {
  return firmsOf(rows).find((firm) => firm.row.room_id === roomId) ?? null
}

export function personArchiveOf(rows: FaLibraryRows, personId: string): FaPersonView | null {
  const id = personId.startsWith('p:') ? personId.slice(2) : personId
  return peopleOf(rows, firmsOf(rows)).find((person) => person.row.id === id) ?? null
}

/** 一位投资人的联系方式：有值的那几项，名字和打码以后的值。 */
export function contactLinesOf(person: FaPersonView): Array<{ key: 'phone' | 'wechat' | 'email'; value: string; masked: string }> {
  return (['phone', 'wechat', 'email'] as const)
    .filter((key) => Boolean(person[key]))
    .map((key) => ({ key, value: person[key], masked: maskContact(person[key]) }))
}

/** 一家机构里的投资人（联系人）。 */
export function membersOf(firm: FaFirmView, rows: FaLibraryRows): FaPersonView[] {
  return peopleOf(rows, firmsOf(rows)).filter((person) => person.firm?.row.id === firm.row.id)
}

/** 这家机构在几个项目里有对接记录：档案页上「在谈项目」一栏用。 */
export function firmInPlay(rows: FaLibraryRows, firmId: string): Array<{ dealId: string; status: string; owed: string | null; next: string | null; step: string | null }> {
  return rows.deal_tracklog
    .filter((log) => log.firm_id === firmId)
    .map((log) => ({ dealId: log.deal_id, status: log.follow_status, owed: log.owed, next: log.next_action, step: log.step }))
}

/** 一位投资人在几个项目里挂过名：按对接记录的联系人列。 */
export function personInPlay(rows: FaLibraryRows, personId: string): Array<{ dealId: string; status: string }> {
  return rows.deal_tracklog
    .filter((log) => log.contact_id === personId || log.contact_ids.includes(personId))
    .map((log) => ({ dealId: log.deal_id, status: log.follow_status }))
}

