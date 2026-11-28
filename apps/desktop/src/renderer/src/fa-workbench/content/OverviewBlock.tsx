/**
 * 概览块：一个项目一屏看全。原来 Room 页的“概览”在这里按 FA 的数据和画法重做：
 * 项目简介与目标、当前状态、建议下一步、关联对象、最新资料、今日日程、未完成的待办，Wiki 有页面时再多一张。
 * 数据都从 FA 自己的表算（项目、立项评估、工作项、对接记录、待办、会议、项目文件），不读 Room 快照里的旧字段。
 * 只读：改东西去进展、投资人、档案这些块，这里的按钮把用户送到那一段。
 */
import { useEffect, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaCalendarEvent, FaDealCallReport, FaDealTodo } from '../../../../shared/fa-data'
import type { KnowledgeWikiPagesResultDto } from '../../../../shared/knowledge'
import type { FaMaterialItem } from '../../../../shared/fa-workbench'
import { useFaMaterials } from '../FaWorkbenchContext'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, personName, useFaLibrary, workItemsOf } from './FaLibrary'
import { legacyFeedbackOf } from './investor-shared'
import {
  FA_MEETING_KINDS,
  FA_TICKS,
  FA_STATUS,
  approvedOn,
  faDay,
  faDaysBetween,
  followRank,
  ganttPlan,
  openTodos,
  progressOf,
  tickIsOn,
  workingItems,
} from './model'
import { faClock, faDayBucket, faMoney, faMonthDay, faMonthDayTime } from '../format'
import { FaDash } from '../primitives'
import { FaLink, FaSection } from './atoms'

export type OverviewTarget = 'progress' | 'gantt' | 'todo' | 'investors' | 'materials'

/** 一家机构在概览里的样子：跟进状态、打了几个勾、最近一次反馈、下一场会。 */
interface FirmLine {
  id: string
  name: string
  step: string
  ticks: number
  next: FaCalendarEvent | null
  feedback: string
}

/** 一条建议：做什么、为什么排在这、点了去哪一段。 */
interface StepLine {
  id: string
  text: string
  note: string
  late: number
  target: 'todo' | 'gantt' | 'investors'
}

const DAY_MS = 86_400_000

/** 预计融资的区间：两个数都有写区间，只有一个写这个数；金额按元记，缩成万、亿。 */
function rangeText(min: number | null, max: number | null, locale: Parameters<typeof faMoney>[2], t: Parameters<typeof faMoney>[3]): string {
  const low = faMoney(min, '元', locale, t)
  const high = faMoney(max, '元', locale, t)
  if (low && high) return low === high ? low : `${low}–${high}`
  return low ?? high ?? ''
}

export function OverviewBlock({
  project,
  pending,
  report,
  plan,
  onOpen,
  onOpenDocument,
}: {
  project: FaListedProject
  pending: readonly { id: string }[]
  report: FaDealCallReport | null
  /** 对话区里写的计划，和进展概览带上的同一段。 */
  plan: string | null
  onOpen: (target: OverviewTarget) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const { data: materials } = useFaMaterials(project.roomId)
  const options = optionsOf(rows)
  const deal = project.deal
  const items = workItemsOf(options)
  const plans = ganttPlan(project.life, items, null)
  const progress = project.progress
  const tracklog = project.tracklog
  const events = (rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)
  const firms = rows?.investment_firms ?? []
  const contacts = rows?.investor_contacts ?? []
  const documents = (rows?.deal_documents ?? []).filter((document) => document.deal_id === project.dealId)
  const now = new Date()

  /* ── 简介与目标 ── */
  const intro = deal.business_details.trim()
  const highlights = deal.highlights?.trim() ?? ''
  const goalParts = [
    rangeText(deal.estimated_funding_min, deal.estimated_funding_max, locale, t),
    plan?.trim() ?? '',
  ].filter(Boolean)
  const goalText = goalParts.join(' · ')

  /* ── 当前状态 ── */
  const approved = approvedOn(items, progress)
  const work = workingItems(plans, progress)[0] ?? null
  const started = work ? progressOf(progress, work)?.started_at ?? null : null
  const days = started ? faDaysBetween(faDay(new Date(started)), faDay(now)) + 1 : null
  const stage = project.life === 'leads'
    ? items[0] ?? ''
    : project.life === 'pitch' && approved
      ? t('faWorkbench:life.approved', { date: faMonthDay(approved) })
      : work ?? (project.life ? FA_STATUS[project.life] : project.status)
  // 阶段下面补一句：停在哪个环节、这个环节做到第几天
  const stageNote = work && days ? t('faWorkbench:overview.daysInItem', { n: days }) : work ? '' : ''
  const expected = faMoney(report?.expected_funding_amount ?? null, '元', locale, t) ?? ''
  const valuation = faMoney(report?.expected_valuation_amount ?? null, '元', locale, t) ?? ''
  const competing = report?.competing_fa?.trim() ?? ''

  /* ── 建议下一步：超期的待办、要重做的工作项、还没开始的下一项、还没收到 TS 时最该推的那家 ── */
  const steps: StepLine[] = []
  for (const todo of openTodos(project.todos)) {
    const late = Math.max(0, Math.floor((faDay(new Date(todo.deadline)) >= faDay(now)
      ? 0
      : (new Date(`${faDay(now)}T00:00:00`).getTime() - new Date(`${faDay(new Date(todo.deadline))}T00:00:00`).getTime()))
      / DAY_MS))
    if (late <= 0) continue
    steps.push({ id: `todo-${todo.id}`, text: todo.title, note: t('faWorkbench:overview.lateFor', { n: late }), late, target: 'todo' })
  }
  for (const phase of [...plans.pre, ...plans.items]) {
    const row = progressOf(progress, phase)
    if (row?.redo_at) steps.push({ id: `redo-${phase}`, text: phase, note: row.redo_reason ?? '', late: 0, target: 'gantt' })
  }
  if (!work) {
    const next = [...plans.pre, ...plans.items].find((phase) => {
      const row = progressOf(progress, phase)
      return !row || (!row.ended && !row.not_applicable && !row.started)
    })
    if (next) steps.push({ id: `start-${next}`, text: next, note: '', late: 0, target: 'gantt' })
  }
  const tsFirms = tracklog.filter((row) => tickIsOn(row, 'ts_issued')).length
  if (tsFirms === 0 && tracklog.length > 0) {
    const candidate = tracklog
      .filter((row) => ['已推荐', '待路演', '已路演', '持续跟进中'].includes(row.follow_status))
      .sort((a, b) => followRank(options, a.follow_status) - followRank(options, b.follow_status))[0]
    if (candidate) {
      const firm = firms.find((item) => item.id === candidate.firm_id)
      steps.push({ id: `ts-${candidate.id}`, text: firm?.org_name ?? candidate.firm_id, note: candidate.follow_status, late: 0, target: 'investors' })
    }
  }
  const nextSteps = steps.sort((a, b) => b.late - a.late).slice(0, 4)

  /* ── 关联对象：在接触的机构，和见过的人 ── */
  const firmLines: FirmLine[] = [...tracklog]
    .sort((a, b) => followRank(options, a.follow_status) - followRank(options, b.follow_status))
    .slice(0, 5)
    .map((row) => {
      // 导入的历史只有旧字段 investor_feedback 里有内容，条目数组是空的：数组空时读旧字段的最后一段。
      const feedbacks = Array.isArray(row.investor_feedbacks) ? row.investor_feedbacks : []
      const last = (feedbacks[feedbacks.length - 1] as { text?: string } | undefined)
        ?? legacyFeedbackOf(row).at(-1)
      return {
        id: row.id,
        name: firms.find((item) => item.id === row.firm_id)?.org_name ?? row.firm_id,
        step: row.follow_status,
        ticks: FA_TICKS.filter((tick) => tickIsOn(row, tick.key)).length,
        next: events
          .filter((event) => event.firm_id === row.firm_id && new Date(event.start_time).getTime() >= now.getTime())
          .sort((a, b) => a.start_time.localeCompare(b.start_time))[0] ?? null,
        feedback: typeof last?.text === 'string' ? last.text : '',
      }
    })
  const people: string[] = (() => {
    const seen = new Set<string>()
    const out: string[] = []
    const push = (id: string): void => {
      if (seen.has(id)) return
      seen.add(id)
      out.push(contacts.find((contact) => contact.id === id)?.name ?? id)
    }
    for (const row of tracklog) {
      // 线上的宽表能勾好几位投资人；只勾了一位时看的那一列是 contact_id，两边都收。
      for (const id of row.contact_ids ?? []) push(id)
      if (row.contact_id) push(row.contact_id)
      if (out.length >= 8) break
    }
    return out
  })()

  /* ── 最新资料：Room 里的文档和文件，加项目文件，按时间倒序取前 5 ── */
  type Latest = { key: string; id: string; title: string; at: string; kind: 'doc' | 'file'; label: string }
  const latest: Latest[] = (() => {
    const fromRoom: Latest[] = (materials?.items ?? []).map((item: FaMaterialItem) => ({
      key: `room-${item.id}`,
      id: item.id,
      title: item.title,
      at: item.at,
      kind: item.kind === 'doc' ? 'doc' : 'file',
      label: item.kind === 'doc' ? t('faWorkbench:material.doc') : t('faWorkbench:material.file'),
    }))
    const fromDeal: Latest[] = documents.map((document) => ({
      key: `deal-${document.id}`,
      id: document.id,
      title: document.file_name,
      at: document.created_at,
      kind: 'file',
      label: t('faWorkbench:mat.project'),
    }))
    return [...fromRoom, ...fromDeal].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5)
  })()

  /* ── 今日日程 ── */
  const today = events
    .filter((event) => faDayBucket(event.start_time, now) === 'today')
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
  const meetingsToday = today.filter((event) => FA_MEETING_KINDS.includes(event.meeting_type))

  /* ── 未完成的待办 ── */
  const open = openTodos(project.todos)

  /* ── Wiki：项目房间有生成过的页面时才出现这一段 ── */
  const [wiki, setWiki] = useState<{ roomId: string; data: KnowledgeWikiPagesResultDto | null } | null>(null)
  useEffect(() => {
    let cancelled = false
    window.nxcore?.knowledge?.listWikiPages(project.roomId)
      .then((data) => { if (!cancelled) setWiki({ roomId: project.roomId, data }) })
      .catch(() => { if (!cancelled) setWiki({ roomId: project.roomId, data: null }) })
    return () => { cancelled = true }
  }, [project.roomId])
  const wikiData = wiki?.roomId === project.roomId ? wiki.data : null
  const wikiPages = wikiData?.items ?? []
  const wikiPoints = (wikiData?.summary ?? '').split(/[。；;！!？?\n]+/u).map((part) => part.trim()).filter(Boolean).slice(0, 4)

  const nameOf = (id: string | null | undefined) => personName(rows, id, t)
  const openMaterial = (item: Latest) => {
    if (item.kind === 'doc') { onOpenDocument({ roomId: project.roomId, documentId: item.id }); return }
    window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId: item.id, originalName: item.title } }))
  }

  return (
    <div className="fa-cx fa-cx-ov-page">
      <div className="fa-cx-ov-grid">
        <div className="fa-cx-ov-col">
          <FaSection title={t('faWorkbench:overview.summary')}>
            <div className="fa-sheet">
              <div className="fa-cx-item">
                {intro || deal.company_full_name ? (
                  <>
                    {deal.company_full_name ? (
                      <div className="fa-cx-ov-kv"><span>{t('faWorkbench:overview.company')}</span><b>{deal.company_full_name}</b></div>
                    ) : null}
                    {highlights ? <p className="fa-cx-ov-para">{highlights}</p> : null}
                    {intro ? <p className="fa-cx-ov-para">{intro}</p> : null}
                  </>
                ) : <p className="fa-empty">{t('faWorkbench:overview.summaryEmpty')}</p>}
                <div className="fa-cx-ov-kv">
                  <span>{t('faWorkbench:summary.round')}</span>
                  <b>{deal.funding_round || <FaDash />}</b>
                </div>
                <div className="fa-cx-ov-kv">
                  <span>{t('faWorkbench:summary.amount')}</span>
                  <b>{deal.funding_amount || <FaDash />}</b>
                </div>
                <div className="fa-cx-ov-kv">
                  <span>{t('faWorkbench:overview.goal')}</span>
                  <b>{goalText || <span className="fa-cx-ov-muted">{t('faWorkbench:overview.goalEmpty')}</span>}</b>
                </div>
              </div>
            </div>
          </FaSection>

          <FaSection title={t('faWorkbench:overview.status')}>
            <div className="fa-sheet">
              <div className="fa-cx-item">
                <div className="fa-cx-ov-kv"><span>{t('faWorkbench:overview.stage')}</span><b>{stage || <FaDash />}</b></div>
                <div className="fa-cx-ov-kv"><span>{t('faWorkbench:summary.owner')}</span><b>{nameOf(deal.deal_owner) || <FaDash />}</b></div>
                <div className="fa-cx-ov-kv"><span>{t('faWorkbench:summary.founder')}</span><b>{deal.founder || <FaDash />}</b></div>
                <div className="fa-cx-ov-kv"><span>{t('faWorkbench:overview.fundingNeeds')}</span><b>{expected || <FaDash />}</b></div>
                <div className="fa-cx-ov-kv"><span>{t('faWorkbench:overview.valuation')}</span><b>{valuation || <FaDash />}</b></div>
                <div className="fa-cx-ov-kv"><span>{t('faWorkbench:overview.competingFa')}</span><b>{competing || <FaDash />}</b></div>
                {stageNote ? <div className="fa-cx-ov-kv"><span>{t('faWorkbench:overview.inStage')}</span><b>{stageNote}</b></div> : null}
                {!report ? <p className="fa-cx-ov-muted fa-cx-ov-note">{t('faWorkbench:overview.noEval')}</p> : null}
              </div>
            </div>
          </FaSection>
        </div>

        <div className="fa-cx-ov-col">
          <FaSection
            title={t('faWorkbench:overview.materials')}
            count={latest.length || undefined}
            trailing={<FaLink onClick={() => { onOpen('materials') }}>{t('faWorkbench:overview.openMaterials')}</FaLink>}
          >
            <div className="fa-sheet">
              {latest.length ? latest.map((item) => (
                <div className="fa-cx-item" key={item.key}>
                  <button type="button" className="fa-cx-ov-mat" onClick={() => { openMaterial(item) }}>
                    <span className="fa-cx-ov-mat-k">{item.label}</span>
                    <span className="fa-cx-ov-mat-t">{item.title}</span>
                    <span className="fa-cx-ov-muted">{faMonthDay(item.at)}</span>
                  </button>
                </div>
              )) : <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.materialsEmpty')}</p></div>}
            </div>
          </FaSection>

          <FaSection title={t('faWorkbench:overview.nextSteps')} count={nextSteps.length || undefined}>
            <div className="fa-sheet">
              {nextSteps.length ? nextSteps.map((step) => (
                <div className="fa-cx-item" key={step.id}>
                  <div className="fa-cx-ov-row">
                    <span className="fa-cx-ov-row-text">{step.text}</span>
                    <span className="fa-cx-ov-row-side">
                      {step.note ? <span className={step.late ? 'fa-cx-ov-red' : 'fa-cx-ov-muted'}>{step.note}</span> : null}
                      <FaLink onClick={() => { onOpen(step.target) }}>{t('faWorkbench:ov.go')}</FaLink>
                    </span>
                  </div>
                </div>
              )) : <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.nextStepsEmpty')}</p></div>}
            </div>
          </FaSection>

          <FaSection
            title={t('faWorkbench:overview.entities')}
            count={firmLines.length + people.length || undefined}
            trailing={<FaLink onClick={() => { onOpen('investors') }}>{t('faWorkbench:overview.openFirms')}</FaLink>}
          >
            <div className="fa-sheet">
              {firmLines.map((firm) => (
                <div className="fa-cx-item" key={firm.id}>
                  <div className="fa-cx-ov-row">
                    <span className="fa-cx-ov-row-text">
                      <b>{firm.name}</b>
                      <span className="fa-cx-ov-muted">{firm.step}</span>
                    </span>
                    <span className="fa-cx-ov-row-side">
                      <span className="fa-cx-ov-muted">{t('faWorkbench:overview.ticks', { n: firm.ticks })}</span>
                      {firm.next ? <span>{faMonthDayTime(firm.next.start_time, locale, now)}</span> : null}
                    </span>
                  </div>
                  {firm.feedback ? <p className="fa-cx-ov-muted fa-cx-ov-note">{firm.feedback}</p> : null}
                </div>
              ))}
              {people.length ? (
                <div className="fa-cx-item">
                  <div className="fa-cx-ov-row">
                    <span className="fa-cx-ov-row-text">
                      <span className="fa-cx-ov-muted">{t('faWorkbench:overview.people')}</span>
                      {people.join('、')}
                    </span>
                  </div>
                </div>
              ) : null}
              {!firmLines.length && !people.length ? <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.entitiesEmpty')}</p></div> : null}
            </div>
          </FaSection>

          {wikiPages.length ? (
            <FaSection title={t('faWorkbench:overview.wiki')} count={wikiPages.length}>
              <div className="fa-sheet">
                <div className="fa-cx-item">
                  <ul className="fa-cx-ov-list">
                    {(wikiPoints.length ? wikiPoints : wikiPages.slice(0, 4).map((page) => page.title)).map((line, index) => (
                      <li key={`${String(index)}-${line}`}>{line}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </FaSection>
          ) : null}
        </div>

        <div className="fa-cx-ov-col">
          <FaSection title={t('faWorkbench:overview.today')} count={meetingsToday.length || undefined}>
            <div className="fa-sheet">
              {today.length ? today.slice(0, 3).map((event) => (
                <div className="fa-cx-item" key={event.id}>
                  <div className="fa-cx-ov-row">
                    <span className="fa-cx-ov-row-text">
                      <b>{event.meeting_name || event.custom_meeting_name || t('faWorkbench:overview.unnamedMeeting')}</b>
                      <span className="fa-cx-ov-muted">{event.meeting_type}</span>
                    </span>
                    <span className="fa-cx-ov-row-side">{faClock(event.start_time, locale)}</span>
                  </div>
                </div>
              )) : <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.todayEmpty')}</p></div>}
            </div>
          </FaSection>

          <FaSection
            title={t('faWorkbench:overview.todo')}
            count={open.length || undefined}
            trailing={<FaLink onClick={() => { onOpen('todo') }}>{t('faWorkbench:overview.openTodo')}</FaLink>}
          >
            <div className="fa-sheet">
              {open.length ? open.slice(0, 5).map((todo: FaDealTodo) => (
                <TodoLine key={todo.id} todo={todo} name={nameOf(todo.assignees[0])} />
              )) : <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.todoEmpty')}</p></div>}
            </div>
          </FaSection>

          <p className="fa-cx-ov-pending">{t('faWorkbench:overview.pending', { n: pending.length })}</p>
        </div>
      </div>
    </div>
  )
}

/** 待办的一行：标题、负责人、截止。这里只读，勾完成在进展的待办那一段。 */
function TodoLine({ todo, name }: { todo: FaDealTodo; name: string }) {
  const { t, locale } = useLocale()
  const now = new Date()
  const due = new Date(todo.deadline)
  const late = due.getTime() < now.getTime()
  const dueToday = !late && faDayBucket(todo.deadline, now) === 'today'
  const when = late
    ? ` · ${t('faWorkbench:todo.overdue', { n: Math.max(1, Math.floor((new Date(`${faDay(now)}T00:00:00`).getTime() - new Date(`${faDay(due)}T00:00:00`).getTime()) / DAY_MS)) })}`
    : dueToday ? ` · ${t('faWorkbench:todo.dueToday')}` : ''
  return (
    <div className={`fa-cx-item${late ? ' fa-cx-ov-is-late' : ''}`}>
      <div className="fa-cx-ov-row">
        <span className="fa-cx-ov-row-text">
          <b>{todo.title}</b>
          <span className="fa-cx-ov-muted">{name || <FaDash />}</span>
        </span>
        <span className="fa-cx-ov-row-side">{faMonthDayTime(todo.deadline, locale, now)}{when}</span>
      </div>
    </div>
  )
}