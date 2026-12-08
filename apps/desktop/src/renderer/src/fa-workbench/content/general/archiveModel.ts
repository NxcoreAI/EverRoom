/**
 * 档案页（机构档案、投资人档案）的纯逻辑：从数据底座取出它们的行、联系方式打码、联系人怎么列。
 * 档案页在项目里是第三级，在首页是第二级；两种来处画的是同一种页面，只是对象头里那句归档说明不同。
 */
import type { FaLibraryRows } from '../FaLibrary'
import { maskContact, peopleOf, firmsOf, type FaFirmView, type FaPersonView } from './investorsModel'

export function firmArchiveOf(rows: FaLibraryRows, roomId: string): FaFirmView | null {
  return firmsOf(rows).find((firm) => firm.row.room_id === roomId) ?? null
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
