import type { FaProjectWorkbenchView, FaSidebarView, FaTimelineEntry } from '../../../../shared/fa-workbench'
import { useLocale, type AppLocale, type Translate } from '@/i18n/LocaleContext'
import {
  FA_ACTIVITY_FILTERS,
  FA_ACTIVITY_ICONS,
  FA_DAY_LABEL,
  FA_INBOX_KIND_LABEL,
  FA_INBOX_STATUS_LABEL,
  type FaActivityFilter,
  type FaActivityType,
} from '../config'
import { faClock, faDayBucket, faMonthDay, type FaDayBucket } from '../format'
import { FaEmpty } from '../primitives'

interface FaActivity {
  type: FaActivityType
  at: string
  title: string
  sub: string | null
  late?: boolean
}

/** 动态标签的三类筛选：会议（含会议纪要）、待办、记录（其余）。 */
const FILTER_OF: Record<FaActivityType, Exclude<FaActivityFilter, 'all'>> = {
  meeting: 'meeting',
  note: 'meeting',
  todo: 'todo',
  stage: 'log',
  contact: 'log',
  log: 'log',
}

/** 项目里发生的事：环节变化、待确认、会议、到期与完成的任务、文档。 */
function activitiesOf(
  view: FaProjectWorkbenchView,
  timeline: FaTimelineEntry[],
  steps: FaSidebarView['steps'],
  t: Translate,
  locale: AppLocale,
): FaActivity[] {
  const gateOf = new Map(steps.map((step) => [step.n, step.gate]))
  const activities: FaActivity[] = []
  for (const entry of timeline) {
    switch (entry.kind) {
      case 'step': {
        const gate = gateOf.get(entry.step)
        activities.push({
          type: 'stage',
          at: entry.at,
          title: t('faWorkbench:timeline.enteredStep', { n: entry.step, name: entry.stepName }),
          sub: gate ? t('faWorkbench:step.gate', { name: gate }) : null,
        })
        break
      }
      case 'inbox':
        if (entry.status === 'pending') {
          activities.push({ type: 'todo', at: entry.at, title: entry.title, sub: t('faWorkbench:rail.pendingConfirm') })
        } else if (entry.status === 'applied') {
          activities.push({ type: 'note', at: entry.at, title: entry.title, sub: t(FA_INBOX_KIND_LABEL[entry.itemKind]) })
        } else {
          activities.push({ type: 'log', at: entry.at, title: entry.title, sub: t(FA_INBOX_STATUS_LABEL[entry.status]) })
        }
        break
      case 'meeting':
        activities.push({
          type: 'meeting',
          at: entry.at,
          title: entry.title,
          sub: entry.endAt ? `${faClock(entry.at, locale)}–${faClock(entry.endAt, locale)}` : null,
        })
        break
      case 'task': {
        const task = view.tasks.find((item) => item.id === entry.actionId)
        if (!task) {
          activities.push({ type: 'log', at: entry.at, title: entry.title, sub: t('faWorkbench:timeline.completed') })
          break
        }
        activities.push({
          type: 'todo',
          at: entry.at,
          title: entry.title,
          sub: [
            task.overdueDays !== null
              ? t('faWorkbench:task.overdueDays', { n: task.overdueDays })
              : t('faWorkbench:timeline.due'),
            task.assignee,
          ].filter(Boolean).join(' · '),
          late: task.overdueDays !== null,
        })
        break
      }
      case 'document':
        activities.push({ type: 'log', at: entry.at, title: entry.title, sub: t('faWorkbench:material.doc') })
        break
    }
  }
  return activities.sort((a, b) => b.at.localeCompare(a.at))
}

export function FaActivityList({
  view,
  timeline,
  steps,
  filter,
  onFilterChange,
}: {
  view: FaProjectWorkbenchView | null
  timeline: FaTimelineEntry[] | null
  steps: FaSidebarView['steps']
  filter: FaActivityFilter
  onFilterChange: (filter: FaActivityFilter) => void
}) {
  const { t, locale } = useLocale()
  const loaded = view !== null && timeline !== null
  const activities = (loaded ? activitiesOf(view, timeline, steps, t, locale) : [])
    .filter((activity) => filter === 'all' || FILTER_OF[activity.type] === filter)
  const groups: Array<{ bucket: FaDayBucket; items: FaActivity[] }> = []
  for (const activity of activities) {
    const bucket = faDayBucket(activity.at)
    const last = groups[groups.length - 1]
    if (last && last.bucket === bucket) last.items.push(activity)
    else groups.push({ bucket, items: [activity] })
  }
  // 现在只在内容区的“动态”那一块里用：外面不再套一层滚动容器，滚动交给内容区。
  return (
    <section className="fa-sec">
      <h2 className="fa-label"><span>{t('faWorkbench:act.timeline')}</span></h2>
      <div className="fa-filters">
        {FA_ACTIVITY_FILTERS.map((option) => (
          <button
            key={option.id}
            type="button"
            className="fa-flt"
            aria-pressed={filter === option.id}
            onClick={() => { onFilterChange(option.id) }}
          >
            {t(option.label)}
          </button>
        ))}
      </div>
      {groups.length ? groups.map((group) => (
        <div key={group.bucket}>
          <div className="fa-ghead">{t(FA_DAY_LABEL[group.bucket])}</div>
          {group.items.map((activity, index) => {
            const Icon = FA_ACTIVITY_ICONS[activity.type]
            const className = `fa-rowitem${activity.late ? ' fa-is-late' : ''}`
            return (
              <div key={`${activity.at}-${String(index)}`} className={className}>
                <Icon strokeWidth={1.8} aria-hidden="true" />
                <span className="fa-ri-text">
                  <span className="fa-ri-title">{activity.title}</span>
                  {activity.sub ? <span className="fa-ri-sub">{activity.sub}</span> : null}
                </span>
                <span className="fa-ri-time">
                  {group.bucket === 'earlier' ? faMonthDay(activity.at) : faClock(activity.at, locale)}
                </span>
              </div>
            )
          })}
        </div>
      )) : loaded ? <FaEmpty>{t('faWorkbench:empty.activity')}</FaEmpty> : null}
    </section>
  )
}
