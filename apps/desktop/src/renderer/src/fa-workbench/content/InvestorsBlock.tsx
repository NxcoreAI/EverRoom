/**
 * 投资人块：七个数字、机构清单、添加机构、批量导入、导出、分发、按周的安排和路演小结。
 * 摆法和交互照原型 demo。丢失和不接的项目只能看。
 *
 * 勾和日期、跟进状态的前进、分发以后的自动打勾，都由网关的规则做；这里只管发请求和重取。
 */
import { useCallback, useMemo, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInvestorContact } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { meKey, optionsOf, useFaLibrary } from './FaLibrary'
import {
  FA_FOLLOWING_AFTER_ROADSHOW,
  followOrder,
  followRank,
  kindOf,
  shiftDay,
  tickDateOf,
  tickIsOn,
  weekStart,
} from './model'
import { FaActs, FaButton, FaItem, FaSection } from './atoms'
import { dayOf, firmNameOf } from './investor-shared'
import { InvestorRow } from './InvestorDetail'
import { AddPanel, DistributePanel, DistributionLog, ImportPanel } from './InvestorPanels'
import { WeeklySection } from './InvestorWeekly'
import { useFaReveal } from '../search/reveal'
import type { FaSearchReveal } from '../search/types'

export function InvestorsBlock({
  project,
  readOnly,
  onOpenInstitution,
}: {
  project: FaListedProject
  readOnly: boolean
  onOpenInstitution: (roomId: string) => void
}) {
  const { t } = useLocale()
  const { data, rows, reload } = useFaLibrary()
  const [filter, setFilter] = useState('all')
  const [openId, setOpenId] = useState<string | null>(null)
  const [panel, setPanel] = useState<'' | 'add' | 'import' | 'dist'>('')
  const [exporting, setExporting] = useState(false)
  // 从搜索点过来某一条对接记录：筛选和面板收掉，把那一行展开。
  const reveal = useCallback((request: FaSearchReveal) => { setFilter('all'); setPanel(''); setOpenId(request.id) }, [])
  useFaReveal('tracklog', reveal)

  const options = optionsOf(rows)
  const firms = rows?.investment_firms ?? []
  const contacts = rows?.investor_contacts ?? []
  const events = (rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)
  const documents = (rows?.deal_documents ?? []).filter((document) => document.deal_id === project.dealId)
  const engagements = project.tracklog
  const me = meKey(rows)
  const contactOf = (id: string | null | undefined): FaInvestorContact | undefined => contacts.find((contact) => contact.id === id)

  const list = useMemo(
    () => [...(filter === 'all' ? engagements : engagements.filter((row) => row.follow_status === filter))]
      .sort((a, b) => followRank(options, a.follow_status) - followRank(options, b.follow_status)
        || firmNameOf(firms, a.firm_id).localeCompare(firmNameOf(firms, b.firm_id), 'zh')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [engagements, filter, firms, rows],
  )

  const seven = useMemo(() => {
    const from = weekStart(0)
    const to = shiftDay(from, 6)
    const inWeek = (iso: string | null | undefined): boolean => {
      const day = dayOf(iso)
      return day !== '' && day >= from && day <= to
    }
    return [
      [t('faWorkbench:inv.seven.recommended'), engagements.filter((row) => row.follow_status !== '待推荐' || tickIsOn(row, 'teaser_sent')).length],
      [t('faWorkbench:inv.seven.roadshowPlanned'), engagements.filter((row) => row.follow_status === '待路演' || events.some((event) => event.firm_id === row.firm_id && kindOf(event.meeting_type) === 'roadshow' && new Date(event.start_time).getTime() >= Date.now())).length],
      [t('faWorkbench:inv.seven.following'), engagements.filter((row) => FA_FOLLOWING_AFTER_ROADSHOW.includes(row.follow_status)).length],
      [t('faWorkbench:inv.seven.ts'), engagements.filter((row) => tickIsOn(row, 'ts_issued')).length],
      [t('faWorkbench:inv.seven.spa'), engagements.filter((row) => tickIsOn(row, 'spa_sha_issued')).length],
      [t('faWorkbench:inv.seven.newThisWeek'), engagements.filter((row) => inWeek(tickDateOf(row, 'teaser_sent'))).length],
      [t('faWorkbench:inv.seven.roadshowThisWeek'), events.filter((event) => kindOf(event.meeting_type) === 'roadshow' && inWeek(event.start_time)).length],
    ] as const
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engagements, events, t, rows])

  /** 导出：把筛过的清单交给网关生成表格。 */
  const exportList = async () => {
    setExporting(true)
    const query = `/v1/fa/tracklog/export?deal_id=${encodeURIComponent(project.dealId)}${filter === 'all' ? '' : `&follow_status=${encodeURIComponent(filter)}`}`
    try {
      const result = await data.save([{ path: query, name: `${project.title}-投资人清单.xlsx` }])
      const saved = result.saved[0]
      if (saved) showToast({ title: t('faWorkbench:inv.exported', { path: saved.path }) })
    } catch (error: unknown) {
      showToast({ variant: 'error', title: error instanceof Error ? error.message : String(error) })
    } finally {
      setExporting(false)
    }
  }

  const distributable = documents.filter((document) => document.doc_type === 'teaser' || document.doc_type === 'bp')

  return (
    <>
      <FaSection>
        <div className="fa-cx-seven">
          {seven.map(([label, value]) => (
            <div key={label} className="fa-cx-sev"><b>{value}</b><span>{label}</span></div>
          ))}
        </div>
      </FaSection>

      <FaSection
        title={t('faWorkbench:inv.list')}
        count={engagements.length}
        trailing={readOnly ? <span className="fa-cx-item-meta">{t('faWorkbench:inv.readOnly')}</span> : null}
      >
        <div className="fa-filters">
          <button type="button" className="fa-flt" aria-pressed={filter === 'all'} onClick={() => { setFilter('all') }}>{t('faWorkbench:inv.all')}</button>
          {followOrder(options).filter((status) => engagements.some((row) => row.follow_status === status)).map((status) => (
            <button key={status} type="button" className="fa-flt" aria-pressed={filter === status} onClick={() => { setFilter(status) }}>{status}</button>
          ))}
          <span className="fa-cx-spacer" />
          {readOnly ? null : (
            <>
              <FaButton size="sm" onClick={() => { setPanel(panel === 'add' ? '' : 'add') }}>{t('faWorkbench:inv.add')}</FaButton>
              <FaButton size="sm" onClick={() => { setPanel(panel === 'import' ? '' : 'import') }}>{t('faWorkbench:inv.import')}</FaButton>
            </>
          )}
          <FaButton size="sm" disabled={exporting} onClick={() => { void exportList() }}>{t('faWorkbench:inv.export')}</FaButton>
        </div>

        {panel === 'add' ? (
          <AddPanel
            project={project}
            firms={firms}
            contacts={contacts}
            onDone={() => { setPanel(''); reload() }}
            onCancel={() => { setPanel('') }}
          />
        ) : null}
        {panel === 'import' ? (
          <ImportPanel
            project={project}
            firms={firms}
            contacts={contacts}
            onDone={() => { setPanel(''); reload() }}
            onCancel={() => { setPanel('') }}
          />
        ) : null}

        <div className="fa-sheet">
          <div className="fa-cx-g fa-cx-head fa-cx-inv2 fa-cx-is-head" aria-hidden="true">
            <span>{t('faWorkbench:inv.firm')}</span>
            <span>{t('faWorkbench:inv.follow')}</span>
            <span>{t('faWorkbench:inv.contact')}</span>
            <span>{t('faWorkbench:inv.next')}</span>
            <span>{t('faWorkbench:inv.owed')}</span>
          </div>
          {list.map((row) => (
            <InvestorRow
              key={row.id}
              row={row}
              project={project}
              readOnly={readOnly}
              firm={firms.find((firm) => firm.id === row.firm_id)}
              contacts={contacts.filter((contact) => contact.firm_id === row.firm_id)}
              firmName={firmNameOf(firms, row.firm_id)}
              events={events}
              meId={me}
              open={openId === row.id}
              onToggle={() => { setOpenId(openId === row.id ? null : row.id) }}
              onOpenInstitution={onOpenInstitution}
            />
          ))}
          {list.length === 0 ? (
            <FaItem><p className="fa-empty">{filter === 'all' ? t('faWorkbench:inv.empty') : t('faWorkbench:inv.emptyFiltered')}</p></FaItem>
          ) : null}
        </div>
      </FaSection>

      {readOnly || distributable.length === 0 ? null : (
        <FaSection title={t('faWorkbench:inv.distTitle')} sub>
          {panel === 'dist' ? (
            <DistributePanel
              documents={distributable}
              engagements={engagements}
              firmName={(id) => firmNameOf(firms, id)}
              contactOf={contactOf}
              onDone={() => { setPanel(''); reload() }}
              onCancel={() => { setPanel('') }}
            />
          ) : (
            <FaActs section><FaButton size="sm" onClick={() => { setPanel('dist') }}>{t('faWorkbench:inv.distOpen')}</FaButton></FaActs>
          )}
          <DistributionLog documents={documents} firms={firms} contacts={contacts} rows={rows} />
        </FaSection>
      )}

      <WeeklySection project={project} events={events} firms={firms} readOnly={readOnly} />
    </>
  )
}

