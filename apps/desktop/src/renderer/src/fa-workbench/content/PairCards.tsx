/**
 * 智能匹配抽屉里配对一家机构以后、以及投资人清单里新配对的几行上面，给一张推进卡：
 * 机构名、当前环节（和跟进页那条进度条一个口径）、负责人、下一步、约定时间。
 *
 * 配对刚写完，清单要从网关重取；卡上等清单里出现这家机构以后才画（不会凭空出现一份旧数据）。
 * 点卡片跳到这个项目的投资人页，对应那一行亮一下，再点进去就是这家机构的跟进页。
 */
import { useEffect, useMemo, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealTracklog } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { personName, useFaLibrary } from './FaLibrary'
import { followProgress } from './investor-shared'
import { FA_TICKS, faShortDay } from './model'
import { ChevronRight } from 'lucide-react'

/** 这家机构现在在哪个环节：显示环节名，和跟进页进度条上高亮的那一段一致。 */
export function stageLabelOf(row: FaDealTracklog, t: (key: string) => string): string {
  const { steps, current } = followProgress(row)
  const landed = steps.findIndex((step) => step.state === 'current')
  const index = landed >= 0 ? landed : Math.max(0, Math.min(steps.length - 1, current))
  const key = steps[index]?.keys[0] ?? FA_TICKS[0].key
  return t(FA_TICKS.find((tick) => tick.key === key)?.label ?? FA_TICKS[0].label)
}

export function PairCard({
  row,
  title,
  owner,
  onOpen,
  onDismiss,
}: {
  row: FaDealTracklog
  /** 项目名：一张卡上是哪家的、在哪个项目里推。 */
  title: string
  owner: string
  onOpen: () => void
  onDismiss?: () => void
}) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const firm = rows?.investment_firms.find((entry) => entry.id === row.firm_id)
  // 库里的时刻带时区，按天写；本来就是日期的原样写。
  const due = row.next_due_at ? faShortDay(/^\d{4}-\d{2}-\d{2}$/u.test(row.next_due_at) ? row.next_due_at : new Date(row.next_due_at).toISOString().slice(0, 10)) : ''
  return (
    <div className="fa-fu-pair" data-fa-tracklog={row.id}>
      <button type="button" className="fa-fu-pair-main" onClick={onOpen}>
        <span className="fa-fu-pair-mark" aria-hidden="true" />
        <span className="fa-fu-pair-body">
          <span className="fa-fu-pair-line">
            <b className="fa-fu-pair-name">{firm?.org_name ?? title}</b>
            <span className="fa-fu-pair-stage">{stageLabelOf(row, t)}</span>
            <span className="fa-fu-pair-meta">
              {t('faWorkbench:pair.owner')} · {owner || t('faWorkbench:pair.noOwner')}
            </span>
            {due ? <span className="fa-fu-pair-meta">{t('faWorkbench:pair.due', { date: due })}</span> : null}
          </span>
          <span className="fa-fu-pair-next">
            <span className="fa-fu-pair-k">{t('faWorkbench:inv.nextAction')}</span>
            {row.next_action || <span className="fa-fu-muted">{t('faWorkbench:pair.noNext')}</span>}
          </span>
        </span>
        <span className="fa-fu-pair-go">
          {t('faWorkbench:pair.open')}
          <ChevronRight size={14} strokeWidth={1.8} aria-hidden="true" />
        </span>
      </button>
      {onDismiss ? (
        <button type="button" className="fa-fu-pair-x" onClick={onDismiss} aria-label={t('faWorkbench:pair.dismiss')}>
          ×
        </button>
      ) : null}
    </div>
  )
}

/**
 * 一组推进卡。ids 是刚配对的那几行；清单重取以后逐张出现。
 * 卡上的负责人取项目负责人（配对时不指定人）；下一步和约定时间读对接记录上的字段。
 */
export function PairCards({
  project,
  ids,
  onOpen,
  onDismiss,
  onSettled,
}: {
  project: FaListedProject
  ids: readonly string[]
  onOpen: (tracklogId: string) => void
  onDismiss: (tracklogId: string) => void
  /** 清单重取以后接上新数据：上一页据此换掉手里那份旧的对接记录。 */
  onSettled?: () => void
}) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const owner = project.deal.deal_owner ? personName(rows, project.deal.deal_owner, t) : ''
  const known = useMemo(() => ids.filter((id) => project.tracklog.some((row) => row.id === id)), [ids, project.tracklog])
  // 清单重取以后、新数据到之前，旧的 project 里还没有这几行；到了以后叫上一页换掉。
  const waiting = ids.length > 0 && known.length < ids.length
  useEffect(() => {
    if (waiting) onSettled?.()
  }, [waiting, onSettled])
  // 清单重取以后，tracklog 换成新数组；按编号找，找不到的那一版先不画。
  const rowsById = project.tracklog.filter((row) => ids.includes(row.id))
  if (rowsById.length === 0) return null
  return (
    <section className="fa-fu-sec fa-fu-pairs" aria-label={t('faWorkbench:pair.title')}>
      <div className="fa-fu-head">
        <h3>{t('faWorkbench:pair.title')}</h3>
        <span className="fa-fu-n">{ids.length}</span>
      </div>
      {rowsById.map((row) => (
        <PairCard
          key={row.id}
          row={row}
          title={project.title}
          owner={owner}
          onOpen={() => { onOpen(row.id) }}
          onDismiss={() => { onDismiss(row.id) }}
        />
      ))}
    </section>
  )
}

/** 记住刚配对的那几行，清单重取前后都不丢。列表页拿到写回结果时调 remember。 */
export function usePairedRows() {
  const [ids, setIds] = useState<readonly string[]>([])
  const remember = (added: readonly string[]) => {
    setIds((current) => [...new Set([...current, ...added])])
  }
  const forget = (id: string) => {
    setIds((current) => current.filter((entry) => entry !== id))
  }
  const clear = () => { setIds([]) }
  return { ids, remember, forget, clear }
}