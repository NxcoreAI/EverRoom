/**
 * 时间轴：一项一条横条，从启动日画到结束日，没结束的画到今天。菱形是计划完成日，竖线是今天。只能看。
 */
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealProgress } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import {
  FA_ITEM_STATE_MARK,
  REVIEW_ITEM,
  faDay,
  faDaysBetween,
  itemState,
  progressOf,
  type FaItemState,
} from './model'
import { FaSection } from './atoms'

interface Bar {
  name: string
  state: FaItemState
  start: string
  end: string | null
  planned: string | null
}

function addDays(day: string, count: number): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  return faDay(new Date(year, month - 1, date + count))
}

const earliest = (days: Array<string | null | undefined>): string | null => {
  const list = days.filter((day): day is string => Boolean(day)).sort()
  return list[0] ?? null
}
const latest = (days: Array<string | null | undefined>): string | null => {
  const list = days.filter((day): day is string => Boolean(day)).sort()
  return list[list.length - 1] ?? null
}

/** 一条横条：同名的几行（签约前三项收成一条时是三项）合起来算。 */
function barOf(name: string, rows: readonly FaDealProgress[]): Bar | null {
  const live = rows.filter((row) => itemState(row) !== 'todo' && itemState(row) !== 'na')
  if (live.length === 0) return null
  return {
    name,
    state: live.every((row) => itemState(row) === 'done') ? 'done' : live.some((row) => itemState(row) === 'redo') ? 'redo' : 'doing',
    start: earliest(live.map((row) => row.started_at)) ?? '',
    end: latest(live.map((row) => row.ended_at)),
    planned: earliest(live.map((row) => row.planned_date)),
  }
}

export function TimelineChart({ project }: { project: FaListedProject }) {
  const { t } = useLocale()
  const plan = project.plan
  const progress = project.progress
  const rowsOf = (phase: string): FaDealProgress[] => [progressOf(progress, phase)].filter(nonNull)
  const bars: Bar[] = []
  if (plan.folded) {
    const pre = barOf(t('faWorkbench:item.preSigning'), plan.pre.flatMap(rowsOf))
    if (pre) bars.push(pre)
  }
  for (const phase of plan.items) {
    const bar = barOf(phase, rowsOf(phase))
    if (bar) bars.push(bar)
  }
  if (plan.review) {
    const bar = barOf(REVIEW_ITEM, rowsOf(REVIEW_ITEM))
    if (bar) bars.push(bar)
  }
  const dated = bars.filter((bar) => bar.start !== '')
  const section = (
    <FaSection title={t('faWorkbench:timeline.title')}>
      {dated.length === 0 ? <p className="fa-empty">{t('faWorkbench:timeline.empty')}</p> : null}
    </FaSection>
  )
  if (dated.length === 0) return section

  const today = faDay(new Date())
  const endOf = (bar: Bar) => bar.end ?? (bar.state === 'done' ? bar.start : today)
  const from = addDays(earliest(dated.map((bar) => bar.start)) ?? today, -4)
  const to = addDays(latest([today, ...dated.map(endOf), ...dated.map((bar) => bar.planned)]) ?? today, 8)
  const span = Math.max(1, faDaysBetween(from, to))
  const at = (day: string) => Math.max(0, Math.min(100, (faDaysBetween(from, day) / span) * 100))
  // 月份刻度：每个月的 1 号一条；开头不是 1 号时，左边先标当月。
  const ticks: Array<{ key: string; at: number }> = []
  const seen = new Set<string>()
  for (let cursor = from; cursor <= to; cursor = addDays(cursor, 1)) {
    const isFirst = cursor === from
    if (!isFirst && !cursor.endsWith('-01')) continue
    const key = cursor.slice(0, 7)
    if (seen.has(key)) continue
    seen.add(key)
    ticks.push({ key, at: at(cursor) })
  }

  return (
    <FaSection title={t('faWorkbench:timeline.title')}>
      <div className="fa-cx-tl-chart">
        <div className="fa-cx-tl-axis" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick.key} style={{ left: `${String(tick.at)}%` }}>{t('faWorkbench:timeline.month', { n: Number(tick.key.slice(5)) })}</span>
          ))}
        </div>
        <div className="fa-cx-tl-body">
          <i className="fa-cx-tl-now" data-label={t('faWorkbench:timeline.today')} style={{ left: `${String(at(today))}%` }} />
          {dated.map((bar) => {
            const left = at(bar.start)
            const width = Math.max(0.6, at(endOf(bar)) - left)
            const open = bar.state === 'doing' || bar.state === 'redo'
            const late = open && bar.planned !== null && faDaysBetween(bar.planned, today) > 0
            return (
              <div key={bar.name} className="fa-cx-tl-row" title={`${bar.name} · ${t(`faWorkbench:item.${bar.state}`)}`}>
                <span className="fa-cx-tl-name">{bar.name}</span>
                <span className="fa-cx-tl-track">
                  <i className={`fa-cx-tl-bar fa-cx-is-${FA_ITEM_STATE_MARK[bar.state]}${open ? ' fa-cx-is-open' : ''}`} style={{ left: `${String(left)}%`, width: `${String(width)}%` }} />
                  {bar.planned && open ? (
                    <i className={`fa-cx-tl-plan${late ? ' fa-cx-is-late' : ''}`} style={{ left: `${String(at(bar.planned))}%` }} title={t('faWorkbench:item.plan', { date: bar.planned.slice(5) })} />
                  ) : null}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </FaSection>
  )
}

function nonNull<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}
