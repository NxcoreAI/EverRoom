/**
 * 概览块：打开一个项目先看这一页。按“删掉这一条这一页就不及格”的标准只留三类：
 * 建议下一步（超期的事在前）、在接触的机构（名单、跟进状态、下一场会、欠什么）、最新资料。
 * 下面一行是今天要办的：到期或约在今天的事、负责人、创始人、没做完的待办。
 * 只读：改东西去进展、投资人、档案这些块，这里的按钮把用户送到那一段。
 *
 * 状态、环节、轮次、拟融资不在这一页重复：身份行和进展最上面的概览带已经有了。
 * 一页里没有能下判断的东西就不画那一段；有就空着的地方写清楚缺什么，不留空白也不写占位（2026-11-28 改）。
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
import { faDay, faDaysBetween, followRank, ganttPlan, openTodos, progressOf, tickIsOn, workingItems } from './model'
import { faClock, faDayBucket, faMonthDay, faMonthDayTime } from '../format'
import { FaLink, FaSection } from './atoms'

export type OverviewTarget = 'progress' | 'gantt' | 'todo' | 'investors' | 'materials'

/** 一家机构在概览里的样子：跟进状态、最近一次反馈、下一场会，和还欠对方的那件事。 */
interface FirmLine {
  id: string
  name: string
  step: string
  feedback: string
  next: FaCalendarEvent | null
  owed: string
}

/** 一条建议：做什么、为什么排在这、点了去哪一段。late 大的排前面。 */
interface StepLine {
  id: string
  text: string
  note: string
  late: number
  target: 'todo' | 'gantt' | 'investors'
}

const DAY_MS = 86_400_000

/** 机构那一行右面的一句话：先写还欠对方什么，再写下一场会。都没有就不写。 */
function firmNote(line: { owed: string; next: FaCalendarEvent | null }, locale: Parameters<typeof faMonthDayTime>[1], now: Date): string {
  if (line.owed) return line.owed
  return line.next ? faMonthDayTime(line.next.start_time, locale, now) : ''
}

export function OverviewBlock({
  project,
  report,
  plan,
  onOpen,
  onOpenDocument,
}: {
  project: FaListedProject
  report: FaDealCallReport | null
  /** 对话区里写的计划。写得长的时候并进“建议下一步”的第一句。 */
  plan: string | null
  onOpen: (target: OverviewTarget) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const [planOpen, setPlanOpen] = useState(false)
  const { data: materials } = useFaMaterials(project.roomId)
  const options = optionsOf(rows)
  const deal = project.deal
  const items = workItemsOf(options)
  const plans = ganttPlan(project.life, items, null)
  const progress = project.progress
  const tracklog = project.tracklog
  const events = (rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)
  const firms = rows?.investment_firms ?? []
  const documents = (rows?.deal_documents ?? []).filter((document) => document.deal_id === project.dealId)
  const now = new Date()
  const today = faDay(now)

  /* ── 建议下一步：超期的待办、要重做的工作项、还没开始的下一项、还没收到 TS 时最该推的那一家 ── */
  const steps: StepLine[] = []
  for (const todo of openTodos(project.todos)) {
    const daysLate = faDaysBetween(faDay(new Date(todo.deadline)), today)
    if (daysLate <= 0) continue
    steps.push({ id: `todo-${todo.id}`, text: todo.title, note: t('faWorkbench:overview.lateFor', { n: daysLate }), late: daysLate, target: 'todo' })
  }
  for (const phase of [...plans.pre, ...plans.items]) {
    const row = progressOf(progress, phase)
    if (row?.redo_at) steps.push({ id: `redo-${phase}`, text: phase, note: row.redo_reason ?? '', late: 0, target: 'gantt' })
  }
  const work = workingItems(plans, progress)[0] ?? null
  if (!work) {
    const next = [...plans.pre, ...plans.items].find((phase) => {
      const row = progressOf(progress, phase)
      return !row || (!row.ended && !row.not_applicable && !row.started)
    })
    if (next) steps.push({ id: `start-${next}`, text: next, note: '', late: 0, target: 'gantt' })
  }
  // 已经有不少机构在看了、一份 TS 都还没收到：挑跟进最靠前的那一家说一句，别让最好的机会停在原地
  const tsFirms = tracklog.filter((row) => tickIsOn(row, 'ts_issued')).length
  if (tsFirms === 0 && tracklog.length > 0) {
    const candidate = [...tracklog]
      .filter((row) => ['已推荐', '待路演', '已路演', '持续跟进中'].includes(row.follow_status))
      .sort((a, b) => followRank(options, b.follow_status) - followRank(options, a.follow_status))[0]
    if (candidate) {
      const firm = firms.find((item) => item.id === candidate.firm_id)
      steps.push({ id: `ts-${candidate.id}`, text: firm?.org_name ?? candidate.firm_id, note: candidate.follow_status, late: 0, target: 'investors' })
    }
  }
  const nextSteps = steps.sort((a, b) => b.late - a.late).slice(0, 4)
  const planText = plan?.trim() ?? ''

  /* ── 在接触的机构：跟进状态从已交割往前排，先列最靠前的 6 家 ── */
  const firmLines: FirmLine[] = [...tracklog]
    .sort((a, b) => followRank(options, b.follow_status) - followRank(options, a.follow_status))
    .slice(0, 6)
    .map((row) => {
      // 导入的历史只有旧字段 investor_feedback 里有内容，条目数组是空的：数组空时读旧字段的最后一段。
      const feedbacks = Array.isArray(row.investor_feedbacks) ? row.investor_feedbacks : []
      const last = (feedbacks[feedbacks.length - 1] as { text?: string } | undefined)
        ?? legacyFeedbackOf(row).at(-1)
      return {
        id: row.id,
        name: firms.find((item) => item.id === row.firm_id)?.org_name ?? row.firm_id,
        step: row.follow_status,
        feedback: typeof last?.text === 'string' ? last.text : (row.investor_feedback ?? '').trim(),
        next: events
          .filter((event) => event.firm_id === row.firm_id && new Date(event.start_time).getTime() >= now.getTime())
          .sort((a, b) => a.start_time.localeCompare(b.start_time))[0] ?? null,
        owed: (row.owed ?? '').trim(),
      }
    })

  /* ── 最新资料：Room 里的文档和文件，加项目文件，按时间倒序取前 5 ── */
  /* fileId 是打开文件时用的编号；项目文件另外带记录编号 documentId，本地没有原件时按它去云端取。 */
  type Latest = { key: string; id: string; fileId: string; documentId?: string; title: string; at: string; kind: 'doc' | 'file'; label: string }
  const latest: Latest[] = (() => {
    const fromRoom: Latest[] = (materials?.items ?? []).map((item: FaMaterialItem) => ({
      key: `room-${item.id}`,
      id: item.id,
      fileId: item.id,
      title: item.title,
      at: item.at,
      kind: item.kind === 'doc' ? 'doc' : 'file',
      label: item.kind === 'doc' ? t('faWorkbench:material.doc') : t('faWorkbench:material.file'),
    }))
    const fromDeal: Latest[] = documents.map((document) => ({
      key: `deal-${document.id}`,
      id: document.id,
      /* 本地导入过原件的用 local_file_id；没有的带着记录编号，打开时去云端取。 */
      fileId: document.local_file_id ?? document.file_url,
      documentId: document.id,
      title: document.file_name,
      at: document.created_at,
      kind: 'file',
      label: t('faWorkbench:mat.project'),
    }))
    return [...fromRoom, ...fromDeal].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5)
  })()

  /* ── 今天要办的：到期或约在今天的事，没做完的待办 ── */
  const todayEvents = events
    .filter((event) => faDayBucket(event.start_time, now) === 'today')
    .sort((a, b) => a.start_time.localeCompare(b.start_time))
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
    window.dispatchEvent(new CustomEvent('nxcore:office:open', {
      detail: { fileId: item.fileId, originalName: item.title, ...(item.documentId ? { documentId: item.documentId } : {}) },
    }))
  }

  return (
    <div className="fa-cx fa-cx-ov-page">
      <div className="fa-cx-ov-grid">
        <div className="fa-cx-ov-col">
          <FaSection title={t('faWorkbench:overview.nextSteps')} count={nextSteps.length || undefined}>
            <div className="fa-sheet fa-cx-ov-sheet-1">
              {planText ? (
                <div className="fa-cx-item">
                  {planText.length > LONG_PLAN ? (
                    <button type="button" className="fa-cx-ov-plan" aria-expanded={planOpen} onClick={() => { setPlanOpen(!planOpen) }}>
                      {planText}
                    </button>
                  ) : <p className="fa-cx-ov-plan">{planText}</p>}
                </div>
              ) : null}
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
              )) : !planText ? <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.nextStepsEmpty')}</p></div> : null}
            </div>
          </FaSection>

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
        </div>

        <div className="fa-cx-ov-col">
          <FaSection
            className="fa-cx-ov-sheet-2"
            title={t('faWorkbench:overview.entities')}
            count={tracklog.length || undefined}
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
                    <span className="fa-cx-ov-row-side">{firmNote(firm, locale, now)}</span>
                  </div>
                  {firm.feedback ? <p className="fa-cx-ov-muted fa-cx-ov-note">{firm.feedback}</p> : null}
                </div>
              ))}
              {firmLines.length ? null : <div className="fa-cx-item"><p className="fa-empty">{t('faWorkbench:overview.entitiesEmpty')}</p></div>}
            </div>
          </FaSection>
        </div>
      </div>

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

      <div className="fa-cx-ov-foot">
        <div className="fa-cx-ov-fact-line">
          <span className="fa-cx-sum-k">{t('faWorkbench:summary.owner')}</span>
          <span className="fa-cx-sum-v">{nameOf(deal.deal_owner) || <FaDashLine />}</span>
          <span className="fa-cx-sum-k">{t('faWorkbench:summary.founder')}</span>
          <span className="fa-cx-sum-v">{deal.founder || <FaDashLine />}</span>
        </div>
        <div className="fa-cx-ov-today-line">
          {todayEvents.length ? todayEvents.slice(0, 3).map((event) => (
            <span className="fa-cx-ov-today" key={event.id}>
              <span className="fa-cx-ov-muted">{faClock(event.start_time, locale)}</span>
              {event.meeting_name || event.custom_meeting_name || t('faWorkbench:overview.unnamedMeeting')}
            </span>
          )) : <span className="fa-cx-ov-muted">{t('faWorkbench:overview.todayEmpty')}</span>}
          {open.length ? (
            <button type="button" className="fa-cx-ov-todo-line" onClick={() => { onOpen('todo') }}>
              <span className="fa-cx-sum-k">{t('faWorkbench:overview.todo')}</span>
              <b>{open.length}</b>
              <span className="fa-cx-ov-muted">{open.slice(0, 2).map((todo: FaDealTodo) => todo.title).join('、')}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** 计划写到这个长度以上，窄窗口里会占好几行：只画三行，点一下展开。 */
const LONG_PLAN = 60

/** 没填的短横。这里只画一条线，不占位。 */
function FaDashLine() {
  return <span className="fa-cx-ov-muted">—</span>
}
