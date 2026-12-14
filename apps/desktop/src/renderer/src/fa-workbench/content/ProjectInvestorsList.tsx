/**
 * 项目「投资人」那一页：机构清单（点一家开右边抽屉）、添加机构 / 批量导入 / 配对（抽屉）、分发记录、按周的安排。
 * 清单照原型 docs/design/fa-project-tabs-redesign.html 的 .tbl：
 * 机构（名字和类型两行）| 跟进到哪（一排点位，走到第几个，下面写状态）| 下一步 | 负责人 | 最近联系。
 * 顶上一行工具栏：搜索框、全部和九种跟进状态的筛选。读写的规则都在网关；这里只管发请求和重取。
 */
import { useMemo, useState } from 'react'
import { Search, Sparkles } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaDealTracklog } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, useFaLibrary } from './FaLibrary'
import { faShortDay, followOrder, followRank, nextMeeting } from './model'
import { faClock } from '../format'
import { FaButton, FaSection } from './atoms'
import { firmNameOf, STAGE_KEYS } from './investor-shared'
import { WeeklySection } from './InvestorWeekly'
import { DistributionLog, DistributeDrawer, ImportDrawer, AddFirmsDrawer } from './investorDrawers'
import { MatchDrawer } from './MatchDrawer'
import { PairCards, usePairedRows } from './PairCards'
import { InvestorDrawer } from './InvestorDrawer'

type DrawerKind = 'add' | 'import' | 'dist' | null

/** 一排点位：十一个环节走到第几个就实心几个；Hold、Pass 停在打到勾的那一段。 */
function StageDots({ row }: { row: FaDealTracklog }) {
  const ladder = STAGE_KEYS.map((stage) => stage.key as string)
  const at = ladder.reduce((last, key, index) => (row[key as keyof FaDealTracklog] === true ? index : last), -1)
  return (
    <span className={`fa-pt-dots${at < 0 ? ' fa-pt-is-off' : ''}`} aria-hidden="true">
      {ladder.map((entry, index) => <i key={entry} className={at >= 0 && index <= at ? 'fa-pt-is-on' : undefined} />)}
    </span>
  )
}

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
  const [query, setQuery] = useState('')
  const [onlyMine, setOnlyMine] = useState(false)
  const [view, setView] = useState<'list' | 'board'>('list')
  const [drawer, setDrawer] = useState<DrawerKind>(null)
  /** 抽屉里那一家（对接记录的编号）。 */
  const [openFirm, setOpenFirm] = useState<string | null>(null)
  const [matchOpen, setMatchOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const paired = usePairedRows()
  const [justAdded, setJustAdded] = useState<FaDealTracklog[]>([])
  const [reveal, setReveal] = useState<string | null>(null)
  const revealRow = (tracklogId: string) => {
    setReveal(tracklogId)
    setFilter('all')
    window.setTimeout(() => {
      const hits = document.querySelectorAll(`[data-fa-tracklog="${tracklogId}"]`)
      hits[hits.length - 1]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 0)
  }

  const options = optionsOf(rows)
  const firms = rows?.investment_firms ?? []
  const statusOptions = followOrder(options)
  const events = (rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)
  const documents = (rows?.deal_documents ?? []).filter((document) => document.deal_id === project.dealId)
  const engagements = mergeAdded(project, justAdded).tracklog
  const isMine = (row: FaDealTracklog): boolean => Boolean(row.next_action) && row.follow_status !== 'Pass' && row.follow_status !== 'Hold'
  const rowMatches = (row: FaDealTracklog): boolean => {
    const word = query.trim().toLowerCase()
    const firm = firms.find((entry) => entry.id === row.firm_id)
    return (filter === 'all' || row.follow_status === filter)
      && (!onlyMine || isMine(row))
      && (!word || (firm?.org_name ?? '').toLowerCase().includes(word) || (firm?.fund_type ?? []).join('').toLowerCase().includes(word))
  }
  const matched = engagements.filter(rowMatches)
  const shown = [...matched].sort((a, b) => followRank(options, a.follow_status) - followRank(options, b.follow_status)
    || firmNameOf(firms, a.firm_id).localeCompare(firmNameOf(firms, b.firm_id), 'zh'))
  const board = followOrder(options).map((status) => [status, matched.filter((row) => row.follow_status === status)] as const)
  const counts = statusOptions.map((status) => [status, engagements.filter((row) => row.follow_status === status).length] as const).filter(([, n]) => n > 0)
  const mineCount = engagements.filter(isMine).length
  const current = engagements.find((row) => row.id === openFirm) ?? null

  /** 导出：把筛过的清单交给网关生成表格。 */
  const exportList = async () => {
    setExporting(true)
    const filterQuery = filter === 'all' ? '' : `&follow_status=${encodeURIComponent(filter)}`
    const target = `/v1/fa/tracklog/export?deal_id=${encodeURIComponent(project.dealId)}${filterQuery}`
    try {
      const result = await data.save([{ path: target, name: `${project.title}-投资人清单.xlsx` }])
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
        <div className="fa-pt-toolbar">
          <label className="fa-pt-search">
            <Search size={14} strokeWidth={1.8} aria-hidden="true" />
            <input value={query} placeholder={t('faWorkbench:inv.search')} aria-label={t('faWorkbench:inv.search')} onChange={(event) => { setQuery(event.currentTarget.value) }} />
          </label>
          <button type="button" className={`fa-pt-pill${onlyMine ? ' fa-pt-is-on' : ''}`} aria-pressed={onlyMine} onClick={() => { setOnlyMine(!onlyMine) }}>
            {t('faWorkbench:inv.mine')}<b>{mineCount}</b>
          </button>
          <div className="fa-pt-view" role="group" aria-label={t('faWorkbench:inv.list')}>
            <button type="button" className={view === 'list' ? 'fa-pt-is-on' : undefined} aria-pressed={view === 'list'} onClick={() => { setView('list') }}>{t('faWorkbench:inv.viewList')}</button>
            <button type="button" className={view === 'board' ? 'fa-pt-is-on' : undefined} aria-pressed={view === 'board'} onClick={() => { setView('board') }}>{t('faWorkbench:inv.viewBoard')}</button>
          </div>
          <span className="fa-pt-spacer" />
          {readOnly ? <span className="fa-cx-item-meta">{t('faWorkbench:inv.readOnly')}</span> : (
            <>
              <FaButton size="sm" variant="primary" icon={<Sparkles size={14} aria-hidden="true" />} onClick={() => { setMatchOpen(true) }}>{t('faWorkbench:match.open')}</FaButton>
              <FaButton size="sm" onClick={() => { setDrawer('add') }}>{t('faWorkbench:inv.add')}</FaButton>
              <FaButton size="sm" onClick={() => { setDrawer('import') }}>{t('faWorkbench:inv.import')}</FaButton>
              <FaButton size="sm" disabled={exporting} onClick={() => { void exportList() }}>{t('faWorkbench:inv.export')}</FaButton>
            </>
          )}
        </div>
        <div className="fa-pt-filters" role="group" aria-label={t('faWorkbench:inv.follow')}>
          <button type="button" className={`fa-pt-pill${filter === 'all' ? ' fa-pt-is-on' : ''}`} aria-pressed={filter === 'all'} onClick={() => { setFilter('all') }}>
            {t('faWorkbench:inv.all')}<b>{engagements.length}</b>
          </button>
          {counts.map(([status, n]) => (
            <button key={status} type="button" className={`fa-pt-pill${filter === status ? ' fa-pt-is-on' : ''}`} aria-pressed={filter === status} onClick={() => { setFilter(status) }}>
              {status}<b>{n}</b>
            </button>
          ))}
        </div>

        {view === 'list' ? (
          <div className="fa-pt-tbl" role="table" aria-label={t('faWorkbench:inv.list')}>
            <div className="fa-pt-tr fa-pt-is-th" role="row" aria-hidden="true">
              <span>{t('faWorkbench:inv.firm')}</span>
              <span>{t('faWorkbench:inv.follow')}</span>
              <span>{t('faWorkbench:inv.nextAction')}</span>
              <span>{t('faWorkbench:inv.contact')}</span>
              <span>{t('faWorkbench:inv.lastContact')}</span>
            </div>
            {shown.map((row) => {
              const firm = firms.find((entry) => entry.id === row.firm_id)
              const next = nextMeeting(events, row.firm_id)
              const owner = (rows?.profiles ?? []).find((profile) => profile.user_id === row.created_by || profile.id === row.created_by)
              const nextText = next ? `${t('faWorkbench:inv.meeting')} · ${faShortDay(next.start_time.slice(0, 10))} ${faClock(next.start_time, locale)}` : row.next_action
              return (
                <button
                  key={row.id}
                  type="button"
                  role="row"
                  className={`fa-pt-tr fa-pt-is-row${openFirm === row.id ? ' fa-pt-is-sel' : ''}${reveal === row.id ? ' fa-fu-is-reveal' : ''}`}
                  data-fa-tracklog={row.id}
                  onClick={() => { setOpenFirm(row.id) }}
                >
                  <span className="fa-pt-firm">
                    <b aria-hidden="true">{(firm?.org_name ?? '—').slice(0, 1)}</b>
                    <span>
                      <span className="fa-pt-firm-name">{firm?.org_name ?? '—'}</span>
                      {firm?.fund_type?.length ? <small>{firm.fund_type.join('、')}</small> : null}
                    </span>
                  </span>
                  <span className="fa-pt-prog">
                    <StageDots row={row} />
                    <span>{row.follow_status}</span>
                  </span>
                  <span className="fa-pt-nx">
                    {nextText || '—'}
                    {row.next_due_at && !next ? <small> · {faShortDay(row.next_due_at.slice(0, 10))}</small> : null}
                  </span>
                  <span className="fa-pt-muted">{owner ? owner.chinese_name || owner.english_name || '—' : '—'}</span>
                  <span className="fa-pt-last">{row.last_contact_at ? faShortDay(row.last_contact_at.slice(0, 10)) : '—'}</span>
                </button>
              )
            })}
            {shown.length === 0 ? (
              <p className="fa-pt-empty">{query || filter !== 'all' || onlyMine ? t('faWorkbench:inv.emptyFiltered') : t('faWorkbench:inv.empty')}</p>
            ) : null}
          </div>
        ) : (
          <div className="fa-pt-board">
            {board.map(([status, cards]) => (
              <div key={status} className="fa-pt-bcol">
                <h6>{status}<em>{cards.length}</em></h6>
                {cards.map((row) => {
                  const firm = firms.find((entry) => entry.id === row.firm_id)
                  const next = nextMeeting(events, row.firm_id)
                  return (
                    <button key={row.id} type="button" className="fa-pt-bcard" data-fa-tracklog={row.id} onClick={() => { setOpenFirm(row.id) }}>
                      <b>{firm?.org_name ?? '—'}</b>
                      <small className={isMine(row) ? 'fa-pt-is-us' : undefined}>{next ? t('faWorkbench:inv.meeting') : row.next_action || t('faWorkbench:drawer.noNext')}</small>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </section>

      {readOnly || distributable.length === 0 ? null : (
        <FaSection title={t('faWorkbench:inv.distTitle')} sub>
          <div className="fa-pt-acts-line"><FaButton size="sm" onClick={() => { setDrawer('dist') }}>{t('faWorkbench:inv.distOpen')}</FaButton></div>
          <DistributionLog documents={documents} firms={firms} contacts={rows?.investor_contacts ?? []} rows={rows} />
        </FaSection>
      )}

      <WeeklySection project={project} events={events} firms={firms} readOnly={readOnly} />

      <AddFirmsDrawer open={drawer === 'add'} project={project} firms={firms} contacts={rows?.investor_contacts ?? []} onClose={() => { setDrawer(null) }} onDone={done} />
      <ImportDrawer open={drawer === 'import'} project={project} firms={firms} contacts={rows?.investor_contacts ?? []} onClose={() => { setDrawer(null) }} onDone={done} />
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
          contactOf={(id) => rows?.investor_contacts.find((entry) => entry.id === id)}
          onClose={() => { setDrawer(null) }}
          onDone={done}
        />
      ) : null}
      {current ? (
        <InvestorDrawer row={current} onClose={() => { setOpenFirm(null) }} onOpenFollowup={onOpenFollowup} />
      ) : null}
    </>
  )
}