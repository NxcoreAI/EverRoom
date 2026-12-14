/**
 * 动态块：项目里发生过的事，新的在前，按今天、昨天、更早分组。
 * 记录从新表里算：状态变更、工作项的变化、会议、对接反馈、材料发出、文件、交割、待办、分发。
 * 明细够写一句话的（对接反馈、分发给了谁）就写出来；一行一条，一条只讲一件事。
 *
 * 旧的“时间线”只给一条“进入环节 1”，每个项目都一样，已经不用了；原因见
 * docs/design/fa-progress-activity-review.zh-CN.md。
 */
import { useMemo, useState } from 'react'
import { CalendarDays, Check, FileText, Flag, Inbox, Link2, Mic } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealTracklog } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import type { FaProjectBundleRows } from './bundle'
import { personName, useFaLibrary, type FaLibraryRows } from './FaLibrary'
import { bundleOf } from './bundle'
import { faClock, faDayBucket, faMoney, faMonthDay, type FaDayBucket } from '../format'
import type { AppLocale } from '@/i18n/LocaleContext'
import { FA_TICKS, itemMoves, tickDateOf } from './model'
import { FaSection } from './atoms'
import { useFaMeetingEntries } from '../FaWorkbenchContext'
import { MeetingCard, isMeetingCardEntry } from './MeetingCards'
import type { FaMeetingProjectEntry } from '../../../../shared/fa-meeting'

/** 一类记录：决定图标、归到哪个筛选项。 */
type ActKind = 'status' | 'item' | 'meeting' | 'contact' | 'file' | 'todo' | 'log'

type ActFilter = 'all' | 'status' | 'item' | 'meeting' | 'log'

const FILTER_LABEL: Record<ActFilter, string> = {
  all: 'faWorkbench:act.all',
  status: 'faWorkbench:act.status',
  item: 'faWorkbench:act.item',
  meeting: 'faWorkbench:act.meeting',
  log: 'faWorkbench:act.log',
}

const GROUP_OF: Record<ActKind, ActFilter> = {
  status: 'status',
  item: 'item',
  meeting: 'meeting',
  contact: 'log',
  file: 'log',
  todo: 'log',
  log: 'log',
}

const ICON_OF: Record<ActKind, typeof Mic> = {
  status: Flag,
  item: Check,
  meeting: Mic,
  contact: Inbox,
  file: FileText,
  todo: CalendarDays,
  log: Link2,
}

interface Act {
  id: string
  kind: ActKind
  at: string
  title: string
  /** 一行小字：谁做的、或一句明细。 */
  sub: string | null
  /** 能点开看的：开会前简报，或会议记录写好的原文。 */
  open?: { entry: FaMeetingProjectEntry }
}

const GROUP_LABEL: Record<FaDayBucket, string> = {
  today: 'faWorkbench:act.today',
  yesterday: 'faWorkbench:act.yesterday',
  earlier: 'faWorkbench:act.earlier',
}

/** 一句话里的名字：机构名去重靠它。 */
type Translate = (key: string, params?: Record<string, string | number>) => string

function firmName(rows: FaLibraryRows | null, id: string | null | undefined): string {
  return rows?.investment_firms.find((row) => row.id === id)?.org_name ?? ''
}

/**
 * 对接记录上的联系人是谁：列里记的常常是投资人库里的联系人，不是同事。
 * 先在对接记录自己的联系人清单里找，找不到再按登录账号编号找同事（换目录那一列不影响这两处）。
 */
function contactOf(rows: FaLibraryRows | null, t: Translate, row: FaDealTracklog): string {
  const at = (id: string | null | undefined): string => rows?.investor_contacts.find((contact) => contact.id === id)?.name ?? ''
  return at(row.contact_id) || (row.contact_ids ?? []).map(at).filter(Boolean)[0] || (row.contact_id ? personName(rows, row.contact_id, t) : '')
}

/** 对接记录这一条说的是哪一段：没有反馈就讲状态，有反馈就讲反馈这一句。 */
function contactAct(rows: FaLibraryRows | null, t: Translate, row: FaDealTracklog): Act | null {
  const firm = firmName(rows, row.firm_id)
  const name = firm || contactOf(rows, t, row)
  const feedback = (row.investor_feedback ?? '').trim()
  if (feedback && row.feedback_updated_at) {
    // 反馈常写成好几行（一天一行）；动态里只写最后一段，全文在投资人那一块
    const last = feedback.split('\n').map((line) => line.trim()).filter(Boolean).pop() ?? feedback
    return {
      id: `fb-${row.id}`,
      kind: 'contact',
      at: row.feedback_updated_at,
      title: name ? t('faWorkbench:act.feedbackOf', { firm: name }) : t('faWorkbench:act.feedback'),
      sub: [row.follow_status, last].filter(Boolean).join(' · '),
    }
  }
  if (!row.updated_at) return null
  return {
    id: `st-${row.id}`,
    kind: 'contact',
    at: row.updated_at,
    title: name ? t('faWorkbench:act.followOf', { firm: name }) : t('faWorkbench:act.follow'),
    sub: row.follow_status || null,
  }
}

/** 一个项目里发生过的事。反馈、会议、文件这些新表的记录都在这里。 */
function actsOf(project: FaListedProject, bundle: FaProjectBundleRows, rows: FaLibraryRows | null, meetings: FaMeetingProjectEntry[], t: Translate, locale: AppLocale): Act[] {
  const out: Act[] = []
  const items = [...project.plan.pre, ...project.plan.items]

  // 状态变更：转成现在这一种（网关记的那一笔）
  const change = bundle.changes.filter((row) => row.to_status === project.status).pop()
  if (change) {
    out.push({
      id: `sh-${change.id}`,
      kind: 'status',
      at: change.created_at,
      title: change.from_status
        ? t('faWorkbench:act.statusChange', { from: change.from_status, to: change.to_status })
        : t('faWorkbench:act.statusChangeFrom', { to: change.to_status }),
      sub: change.reason || null,
    })
  }

  // 工作项的变化：改动的日子晚于打勾日子的才算（见 model 的 itemMoves）
  const labelOf: Record<string, string> = {
    done: 'faWorkbench:act.itemDone', doing: 'faWorkbench:act.itemStart', na: 'faWorkbench:act.itemNa', redo: 'faWorkbench:act.itemRedo',
  }
  for (const move of itemMoves(project.progress, items)) {
    const key = labelOf[move.next]
    // 记录还在、甘特图上已经没有这一项的（导进来时叫别的名字）：照样列出，说一句已经不在表上，别把这件事抹掉
    const gone = items.some((item) => item === move.phase || (item.length >= 4 && move.phase.endsWith(item))) ? null : t('faWorkbench:act.itemGone')
    out.push({ id: `mv-${move.phase}`, kind: 'item', at: move.at, title: key ? t(key, { item: move.phase }) : move.phase, sub: gone })
  }

  // 会议：开过的会（只列到这个月为止），会前简报不算“发生了什么”
  const now = Date.now()
  for (const event of bundle.events) {
    if (new Date(event.start_time).getTime() > now) continue
    out.push({
      id: `mt-${event.id}`,
      kind: 'meeting',
      at: event.start_time,
      title: event.meeting_name || event.meeting_type,
      sub: [event.meeting_type, firmName(rows, event.firm_id)].filter(Boolean).join(' · ') || null,
    })
  }

  // 会前简报和会议记录：一个项目出一份简报就是一件事，会前做完了；记录写好了也列出来，能点开看原文
  for (const entry of meetings) {
    if (!entry.at) continue
    // 简报占满内容区；会议记录如果有原文，点开是那份文档。只有简报能点
    const openable = entry.kind === 'brief' && Boolean(entry.eventId)
    out.push({
      id: `me-${entry.id}`,
      kind: 'meeting',
      at: entry.at,
      title: entry.title,
      sub: entry.kind === 'brief' ? t('faWorkbench:mtg.brief') : null,
      ...(openable ? { open: { entry } } : {}),
    })
  }

  // 对接记录：每家有反馈的记一条，没有反馈的按跟进状态记一条
  for (const row of project.tracklog) {
    const act = contactAct(rows, t, row)
    if (act) out.push(act)
  }

  // 材料发出去：十一个勾，每个勾一条
  const tickLabel = new Map(FA_TICKS.map((tick) => [tick.key, tick.label]))
  for (const row of project.tracklog) {
    const firm = firmName(rows, row.firm_id)
    for (const tick of FA_TICKS) {
      const at = tickDateOf(row, tick.key)
      if (!at) continue
      out.push({
        id: `tk-${row.id}-${tick.key}`,
        kind: 'file',
        at,
        title: t('faWorkbench:act.sentTo', { what: t(tickLabel.get(tick.key)!), firm: firm || t('faWorkbench:act.aFirm') }),
        sub: null,
      })
    }
  }

  // 文件：上传的日子
  for (const document of bundle.documents) {
    out.push({
      id: `dc-${document.id}`,
      kind: 'file',
      at: document.created_at,
      title: t('faWorkbench:act.fileAdded', { name: document.file_name }),
      sub: null,
    })
  }

  // 交割：一家一条
  for (const closing of bundle.closings) {
    out.push({
      id: `cl-${closing.id}`,
      kind: 'log',
      at: closing.created_at,
      title: t('faWorkbench:act.closingOf', { firm: firmName(rows, closing.firm_id) || t('faWorkbench:act.aFirm') }),
      sub: closing.investment_amount ? faMoney(closing.investment_amount, '元', locale, t) : null,
    })
  }

  // 待办：新建的记“建立”，做完的记“完成”；已经做完的只记完成这一条
  for (const todo of project.todos) {
    if (todo.completed) {
      out.push({ id: `td-${todo.id}`, kind: 'todo', at: todo.updated_at ?? todo.created_at, title: todo.title, sub: t('faWorkbench:act.todoDone') })
    } else {
      out.push({ id: `tn-${todo.id}`, kind: 'todo', at: todo.created_at, title: todo.title, sub: t('faWorkbench:act.todoNew') })
    }
  }

  // 分发：发给了谁，留痕表里有水印的文字
  for (const log of rows?.watermark_logs ?? []) {
    if (!bundle.documents.some((document) => document.id === log.document_id)) continue
    const name = firmName(rows, log.firm_id) || (log.contact_id ? (rows?.investor_contacts.find((contact) => contact.id === log.contact_id)?.name ?? personName(rows, log.contact_id, t)) : '')
    out.push({
      id: `wm-${log.id}`,
      kind: 'log',
      at: log.created_at,
      title: t('faWorkbench:act.distributed', { firm: name || t('faWorkbench:act.aFirm') }),
      sub: log.watermark_text || null,
    })
  }

  return out
    .filter((act) => Boolean(act.at))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, LIMIT)
}

/** 动态留最近这么多条。再往前的用不上，也不拖慢这一页。 */
const LIMIT = 120

export function ActivityBlock({ project, onOpenMeeting, onOpenDocument, onOpenTodo }: {
  project: FaListedProject
  onOpenMeeting: (entry: FaMeetingProjectEntry) => void
  /** 点会议卡上的“看记录原文”：打开这场会的会议记录文档。 */
  onOpenDocument: (target: { documentId: string }) => void
  /** 点会议卡里产生的待办：跳进展页的那一条。 */
  onOpenTodo: (todoId: string) => void
}) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const [filter, setFilter] = useState<ActFilter>('all')
  const t2 = t as Translate
  const bundle = useMemo(() => bundleOf(rows ?? ({} as FaLibraryRows), project.dealId), [rows, project.dealId])
  const { data: meetingData } = useFaMeetingEntries(project.dealId)
  const meetings = useMemo(() => meetingData?.items ?? [], [meetingData])
  // 会议记录提到最上面：一场会一张卡，新的在前；会前简报不算“会议记录”，留在下面的时间线里。
  const records = useMemo(() => meetings
    .filter(isMeetingCardEntry)
    .sort((left, right) => (right.at ?? '').localeCompare(left.at ?? '')), [meetings])
  const acts = useMemo(() => actsOf(project, bundle, rows, meetings, t2, locale), [project, bundle, rows, meetings, t2, locale])
  const shown = acts.filter((act) => filter === 'all' || GROUP_OF[act.kind] === filter)
  const has = new Set(acts.map((act) => GROUP_OF[act.kind]))
  const groups: Array<{ key: FaDayBucket; items: Act[] }> = []
  for (const act of shown) {
    const key = faDayBucket(act.at)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(act)
    else groups.push({ key, items: [act] })
  }

  return (
    <>
      {records.length ? (
        <FaSection title={t('faWorkbench:mtg.card.section')} count={records.length}>
          <div className="fa-mcards">
            {records.map((entry) => (
              <MeetingCard
                key={entry.id}
                entry={entry}
                onOpenDocument={(target) => { onOpenDocument(target) }}
                onOpenTodo={onOpenTodo}
              />
            ))}
          </div>
        </FaSection>
      ) : null}
      <FaSection title={t('faWorkbench:act.count', { n: acts.length })}>
        <div className="fa-pt-filters">
          {(['all', 'status', 'item', 'meeting', 'log'] as ActFilter[])
            .filter((kind) => kind === 'all' || has.has(kind))
            .map((kind) => (
              <button key={kind} type="button" className={`fa-pt-pill${filter === kind ? ' fa-pt-is-on' : ''}`} aria-pressed={filter === kind} onClick={() => { setFilter(kind) }}>{t(FILTER_LABEL[kind])}</button>
            ))}
        </div>
        {shown.length ? groups.map((group) => (
          <div key={group.key} className="fa-pt-day">
            <h5>{t(GROUP_LABEL[group.key])}</h5>
            <div className="fa-pt-tl">
              {group.items.map((act) => {
                const Icon = ICON_OF[act.kind]
                const tone = act.kind === 'meeting' ? 'fa-pt-is-k-meeting' : act.kind === 'status' || act.kind === 'item' ? 'fa-pt-is-k-status' : act.kind === 'todo' ? 'fa-pt-is-k-todo' : ''
                const inner = (
                  <>
                    <time>{group.key === 'earlier' ? faMonthDay(act.at) : faClock(act.at, locale)}</time>
                    <span className={`fa-pt-evi ${tone}`} aria-hidden="true"><Icon size={14} strokeWidth={1.8} /></span>
                    <span className="fa-pt-ev-body">
                      <span className="fa-pt-ri-title">{act.title}</span>
                      {act.sub ? <small>{act.sub}</small> : null}
                    </span>
                  </>
                )
                return act.open ? (
                  <button
                    key={act.id}
                    type="button"
                    className="fa-pt-ev"
                    data-kind={act.kind}
                    data-fa-brief={act.open.entry.kind === 'brief' ? act.open.entry.eventId : undefined}
                    onClick={() => { if (act.open) onOpenMeeting(act.open.entry) }}
                  >
                    {inner}
                  </button>
                ) : (
                  <div key={act.id} className="fa-pt-ev fa-pt-ev-static" data-kind={act.kind}>{inner}</div>
                )
              })}
            </div>
          </div>
        )) : <p className="fa-empty">{t('faWorkbench:act.empty')}</p>}
      </FaSection>
    </>
  )
}

