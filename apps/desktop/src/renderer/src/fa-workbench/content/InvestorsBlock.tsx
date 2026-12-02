/**
 * 项目「投资人」块里点开一家机构以后画的那一页跟进：跟进状态、十一个带日期的勾、反馈历史、会议。
 * 这一页不是摊在清单下面的明细，而是压在项目页上面的二级页（rail/FollowupRail 画对象头）。
 * 勾和日期、跟进状态的前进、分发以后的自动打勾，都由网关的规则做；这里只管发请求和重取。
 */
import type { FaListedProject } from './FaProjectList'
import { meKey, useFaLibrary } from './FaLibrary'
import { InvestorDetail } from './InvestorDetail'

export function InvestorsBlock({
  project,
  tracklogId,
  readOnly,
  follow,
  onFollowDone,
}: {
  project: FaListedProject
  /** 打开的是哪一行：对接记录的编号。 */
  tracklogId: string
  readOnly: boolean
  /** 对象头点了「编辑」：把视线移到跟进状态和联系人那一块。 */
  follow?: boolean
  onFollowDone?: () => void
}) {
  const { rows } = useFaLibrary()
  const firms = rows?.investment_firms ?? []
  const contacts = rows?.investor_contacts ?? []
  const events = (rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)
  const row = project.tracklog.find((entry) => entry.id === tracklogId)
  if (!row) return null
  return (
    <InvestorDetail
      row={row}
      project={project}
      readOnly={readOnly}
      contacts={contacts.filter((contact) => contact.firm_id === row.firm_id)}
      firmName={firms.find((entry) => entry.id === row.firm_id)?.org_name ?? '—'}
      events={events}
      meId={meKey(rows)}
      focus={follow ? 'follow' : null}
      {...(onFollowDone ? { onFocusDone: onFollowDone } : {})}
    />
  )
}