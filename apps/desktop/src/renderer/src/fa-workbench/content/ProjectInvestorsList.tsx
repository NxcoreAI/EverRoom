/**
 * 项目「投资人」那一页：七个数字、机构清单（点一家进跟进页）、添加机构 / 批量导入 / 分发（抽屉）、分发记录、按周的安排。
 * 列表照原型：一行一家机构，跟进状态、联系人、下次见面、待交付事项一列一列对齐；表头下每行底下一条细线。
 * 读写的规则都在网关；这里只管发请求和重取。
 */
import { useMemo, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaDealTracklog, FaInvestorContact } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, useFaLibrary } from './FaLibrary'
import {
  FA_FOLLOWING_AFTER_ROADSHOW,
  faShortDay,
  followRank,
  kindOf,
  nextMeeting,
  shiftDay,
  tickDateOf,
  tickIsOn,
  weekStart,
} from './model'
import { FaStatus } from '../primitives'
import { FaActs, FaButton, FaCxSub, FaSection } from './atoms'
import { faClock } from '../format'
import { FOLLOW_TONE, dayOf, firmNameOf } from './investor-shared'
import { WeeklySection } from './InvestorWeekly'
import { DistributionLog, DistributeDrawer, ImportDrawer, AddFirmsDrawer } from './investorDrawers'
import { MatchDrawer } from './MatchDrawer'
import { PairCards, usePairedRows } from './PairCards'

type DrawerKind = 'add' | 'import' | 'dist' | null

/** 刚建好的那几条对接记录先并进项目里；清单重取以后同编号自动换成新数据。 */
function mergeAdded(project: FaListedProject, added: readonly FaDealTracklog[]): FaListedProject {
  if (added.length === 0) return project
  const missing = added.filter((row) => !project.tracklog.some((one) => one.id === row.id))
  return missing.length === 0 ? project : { ...project, tracklog: [...project.tracklog, ...missing] }
}

export function ProjectInvestorsList({
  project,
  readOnly,
  onOpenFollowup,
}: {
  project: FaListedProject
  readOnly: boolean
  onOpenFollowup: (tracklogId: string) => void
}) {
  const { t, locale } = useLocale()
  const { data, rows, reload } = useFaLibrary()
  const [filter, setFilter] = useState('all')
  const [drawer, setDrawer] = useState<DrawerKind>(null)
  const [matchOpen, setMatchOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  // 刚配对的那几行：抽屉配对完先放一组编号。清单要等重取才有这几行；
  // 先记下刚建好的那几条对接记录，重取前后卡片都能画（新数据到了会换成同一行）。
  const paired = usePairedRows()
  const [justAdded, setJustAdded] = useState<FaDealTracklog[]>([])
  // 推进卡点了“打开”：清单里对应那一行亮一下，并滚到它。
  const [reveal, setReveal] = useState<string | null>(null)
  const revealRow = (tracklogId: string) => {
    setReveal(tracklogId)
    setFilter('all')
    window.setTimeout(() => {
      // 推进卡和清单里的行都带这个编号，取清单里的那一行（最后出现的那个）。
      const hits = document.querySelectorAll(`[data-fa-tracklog="${tracklogId}"]`)
      hits[hits.length - 1]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 0)
  }

  const options = optionsOf(rows)
  const firms = rows?.investment_firms ?? []
  const contacts = rows?.investor_contacts ?? []
  const events = (rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)
  const documents = (rows?.deal_documents ?? []).filter((document) => document.deal_id === project.dealId)
  const engagements = project.tracklog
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
  const done = (): void => { setDrawer(null); reload() }

  return (
    <>
      <PairCards
        project={mergeAdded(project, justAdded)}
        ids={paired.ids}
        onOpen={revealRow}
        onDismiss={paired.forget}
        onSettled={() => { setJustAdded((current) => (current.every((row) => project.tracklog.some((one) => one.id === row.id)) ? [] : current)) }}
      />

      <section className="fa-fu-sec">
        <div className="fa-fu-kpis">
          {seven.map(([label, value]) => (
            <div key={label} className="fa-fu-kpi"><b>{value}</b><span>{label}</span></div>
          ))}
        </div>
      </section>

      <section className="fa-fu-sec">
        <div className="fa-fu-head">
          <h3>{t('faWorkbench:inv.list')}</h3>
          <span className="fa-fu-n">{engagements.length}</span>
          <span className="fa-cx-spacer" />
          <FaButton size="sm" variant="primary" icon={<Sparkles size={14} aria-hidden="true" />} onClick={() => { setMatchOpen(true) }}>
            {t('faWorkbench:match.open')}
          </FaButton>
          {readOnly ? <span className="fa-cx-item-meta">{t('faWorkbench:inv.readOnly')}</span> : (
            <>
              <FaButton size="sm" onClick={() => { setDrawer('add') }}>{t('faWorkbench:inv.add')}</FaButton>
              <FaButton size="sm" onClick={() => { setDrawer('import') }}>{t('faWorkbench:inv.import')}</FaButton>
            </>
          )}
          <FaButton size="sm" disabled={exporting} onClick={() => { void exportList() }}>{t('faWorkbench:inv.export')}</FaButton>
        </div>
        <div className="fa-fu-filters">
          <button type="button" className="fa-flt" aria-pressed={filter === 'all'} onClick={() => { setFilter('all') }}>{t('faWorkbench:inv.all')}</button>
          {[...new Set(engagements.map((row) => row.follow_status))]
            .sort((a, b) => followRank(options, a) - followRank(options, b))
            .map((status) => (
              <button key={status} type="button" className="fa-flt" aria-pressed={filter === status} onClick={() => { setFilter(status) }}>{status}</button>
            ))}
        </div>

        <div className="fa-fu-sheet">
          <div className="fa-fu-list" data-role="head" aria-hidden="true">
            <span>{t('faWorkbench:inv.firm')}</span>
            <span>{t('faWorkbench:inv.follow')}</span>
            <span>{t('faWorkbench:inv.contact')}</span>
            <span>{t('faWorkbench:inv.next')}</span>
            <span>{t('faWorkbench:inv.owed')}</span>
            <span />
          </div>
          {list.map((row) => {
            const firm = firms.find((entry) => entry.id === row.firm_id)
            const contact = contacts.find((entry) => entry.id === row.contact_id)
            const next = nextMeeting(events, row.firm_id)
            return (
              <button
                key={row.id}
                type="button"
                className={`fa-fu-list fa-fu-listrow${reveal === row.id ? ' fa-fu-is-reveal' : ''}`}
                data-fa-tracklog={row.id}
                onClick={() => { onOpenFollowup(row.id) }}
              >
                <span>
                  <span className="fa-fu-c-title">{firm?.org_name ?? '—'}</span>
                  {firm?.org_english_name ? <FaCxSub>{firm.org_english_name}</FaCxSub> : null}
                </span>
                <span><FaStatus tone={FOLLOW_TONE[row.follow_status] ?? 'unknown'}>{row.follow_status}</FaStatus></span>
                <span className="fa-fu-muted">{contact ? contact.name : '—'}</span>
                <span className="fa-fu-muted">
                  {next ? <>{faShortDay(dayOf(next.start_time))} {faClock(next.start_time, locale)}</> : '—'}
                </span>
                <span className="fa-fu-muted">{row.owed || '—'}</span>
                <span className="fa-fu-chev" aria-hidden="true">›</span>
              </button>
            )
          })}
          {list.length === 0 ? (
            <p className="fa-empty">{filter === 'all' ? t('faWorkbench:inv.empty') : t('faWorkbench:inv.emptyFiltered')}</p>
          ) : null}
        </div>
      </section>

      {readOnly || distributable.length === 0 ? null : (
        <FaSection title={t('faWorkbench:inv.distTitle')} sub>
          <FaActs section><FaButton size="sm" onClick={() => { setDrawer('dist') }}>{t('faWorkbench:inv.distOpen')}</FaButton></FaActs>
          <DistributionLog documents={documents} firms={firms} contacts={contacts} rows={rows} />
        </FaSection>
      )}

      <WeeklySection project={project} events={events} firms={firms} readOnly={readOnly} />

      <AddFirmsDrawer open={drawer === 'add'} project={project} firms={firms} contacts={contacts} onClose={() => { setDrawer(null) }} onDone={done} />
      <ImportDrawer open={drawer === 'import'} project={project} firms={firms} contacts={contacts} onClose={() => { setDrawer(null) }} onDone={done} />
      <MatchDrawer
        open={matchOpen}
        project={project}
        readOnly={readOnly}
        onClose={() => { setMatchOpen(false) }}
        onAdded={(added) => {
          paired.remember(added.map((row) => row.id))
          setJustAdded((current) => [...added, ...current.filter((row) => !added.some((one) => one.id === row.id))])
          reload()
        }}
      />
      {distributable.length ? (
        <DistributeDrawer
          open={drawer === 'dist'}
          documents={distributable}
          engagements={engagements}
          firmName={(id) => firmNameOf(firms, id)}
          contactOf={contactOf}
          onClose={() => { setDrawer(null) }}
          onDone={done}
        />
      ) : null}
    </>
  )
}