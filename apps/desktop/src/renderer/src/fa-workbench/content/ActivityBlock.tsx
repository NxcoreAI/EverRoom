/**
 * 动态块：状态变更、工作项的变化、会议和接触、人工做的修改。每条带人和时间，按今天、昨天、更早分组。
 * 时间线和原来的活动清单在上面（由 LegacyActivityList 画），这里接在后面补新表的记录。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaActivityEntry } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { personName, useFaLibrary } from './FaLibrary'
import { faDayBucket, faMonthDay, faClock } from '../format'
import { FaSection } from './atoms'

type ActFilter = 'all' | 'status' | 'item' | 'meeting' | 'edit' | 'log'

const FILTER_LABEL: Record<ActFilter, string> = {
  all: 'faWorkbench:act.all',
  status: 'faWorkbench:act.status',
  item: 'faWorkbench:act.item',
  meeting: 'faWorkbench:act.meeting',
  edit: 'faWorkbench:act.edit',
  log: 'faWorkbench:act.log',
}

function groupOf(entry: FaActivityEntry): ActFilter {
  if (entry.resource === 'deals') return 'status'
  if (entry.resource === 'deal_progress') return 'item'
  if (entry.resource === 'calendar_events' || entry.resource === 'deal_roadshow_summaries') return 'meeting'
  if (entry.resource === 'deal_tracklog' || entry.resource === 'watermark_logs') return 'log'
  return 'edit'
}

const GROUP_LABEL: Record<'today' | 'yesterday' | 'earlier', string> = {
  today: 'faWorkbench:act.today',
  yesterday: 'faWorkbench:act.yesterday',
  earlier: 'faWorkbench:act.earlier',
}

const RESOURCE_LABEL: Record<string, string> = {
  deals: 'faWorkbench:act.whatDeal', deal_progress: 'faWorkbench:act.whatItem', deal_tracklog: 'faWorkbench:act.whatTracklog',
  calendar_events: 'faWorkbench:act.whatMeeting', watermark_logs: 'faWorkbench:act.whatDistribution', deal_documents: 'faWorkbench:act.whatDocument',
  deal_todos: 'faWorkbench:act.whatTodo', deal_call_reports: 'faWorkbench:act.whatReport', deal_closings: 'faWorkbench:act.whatClosing',
  deal_roadshow_summaries: 'faWorkbench:act.whatSummary',
}

/** 一条记录的说法。状态变更讲从什么到什么；其余的讲对什么做了什么。 */
function sentenceOf(entry: FaActivityEntry, t: (key: string, params?: Record<string, string | number>) => string): string {
  const changes = entry.changes ?? []
  if (entry.resource === 'deals' && changes.some((change) => change.field === 'status')) {
    const change = changes.find((item) => item.field === 'status')!
    return String(change.before)
      ? t('faWorkbench:act.statusChange', { from: String(change.before), to: String(change.after) })
      : t('faWorkbench:act.statusChangeFrom', { to: String(change.after) })
  }
  const what = RESOURCE_LABEL[entry.resource] ? t(RESOURCE_LABEL[entry.resource]!) : entry.resource
  return t(entry.action === 'create' ? 'faWorkbench:act.createdWhat' : entry.action === 'delete' ? 'faWorkbench:act.deletedWhat' : 'faWorkbench:act.editedWhat', { what })
}

export function ActivityBlock({ project }: { project: FaListedProject }) {
  const { t, locale } = useLocale()
  const { rows } = useFaLibrary()
  const [filter, setFilter] = useState<ActFilter>('all')
  const entries = (rows?.activity_log ?? [])
    .filter((entry) => entry.deal_id === project.dealId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const shown = entries.filter((entry) => filter === 'all' || groupOf(entry) === filter)
  const sourceLabel = (entry: FaActivityEntry): string =>
    entry.source === 'agent' ? t('faWorkbench:act.agent') : entry.source === 'rule' ? t('faWorkbench:act.rule') : personName(rows, entry.actor_id, t) || t('faWorkbench:act.me')
  const has = new Set(entries.map(groupOf))
  // 分组照原来的：今天、昨天、更早。
  const groups: Array<{ key: 'today' | 'yesterday' | 'earlier'; items: FaActivityEntry[] }> = []
  for (const entry of shown) {
    const key = faDayBucket(entry.created_at)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(entry)
    else groups.push({ key, items: [entry] })
  }

  return (
    <FaSection title={t('faWorkbench:act.count', { n: entries.length })}>
      <div className="fa-filters">
        {(['all', 'status', 'item', 'meeting', 'edit', 'log'] as ActFilter[])
          .filter((kind) => kind === 'all' || has.has(kind))
          .map((kind) => (
            <button key={kind} type="button" className="fa-flt" aria-pressed={filter === kind} onClick={() => { setFilter(kind) }}>{t(FILTER_LABEL[kind])}</button>
          ))}
      </div>
      {shown.length ? groups.map((group) => (
        <div key={group.key}>
          <div className="fa-ghead">{t(GROUP_LABEL[group.key])}</div>
          {group.items.map((entry) => (
            <div key={entry.id} className="fa-rowitem-static">
              <span className="fa-ri-text">
                <span className="fa-ri-title">{sentenceOf(entry, t)}</span>
                <span className="fa-ri-sub">{sourceLabel(entry)}</span>
              </span>
              <span className="fa-ri-time">{faMonthDay(entry.created_at)} {faClock(entry.created_at, locale)}</span>
            </div>
          ))}
        </div>
      )) : <p className="fa-empty">{t('faWorkbench:act.empty')}</p>}
    </FaSection>
  )
}