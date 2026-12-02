/**
 * 首页概览上的“资料整理”：所有项目合起来，有多少处对不上、几个缺口、几个该定的数还没定。
 * 一行一个项目，按要处理的多少排。点“看整理结果”去项目的资料那一块，点“去处理”展开“等你确认”里那一条。
 *
 * 资料整理按项目各取一份（和项目“资料”那一块用同一个接口）；没整理过的项目不算在里面。
 * 桌面通道不可用时整段不画：概览不认识它，不会因为资料整理取不到数就整页空掉。
 */
import { useEffect, useState } from 'react'
import { CircleDashed, Hash, TriangleAlert } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMaterialsSummary } from '../../../../../shared/fa-materials'
import { useFaLibrary } from '../FaLibrary'
import { FaCxSub, FaLink, FaSection } from '../atoms'
import { desktopFaMaterialsClient } from '../faMaterialsData'
import { requestFaBlock } from '../blockRequest'
import { openGeneralInboxItem } from './generalState'

/** 接口是不是回了一份长得对的结果。验证页里没有这条通道时，拿回来的是个别的东西（万能对象），当没有这条通道。 */
const usable = (summary: FaMaterialsSummary | null | undefined): summary is FaMaterialsSummary =>
  typeof summary === 'object' && summary !== null && typeof summary.state === 'string'

interface Row {
  roomId: string
  title: string
  summary: FaMaterialsSummary
  openConflicts: number
  openGaps: number
  firstInboxId: string | null
}

/** 每个项目一行：没整理过、上次整理没做完、接口回来缺字段的都不列；按要处理的多少排。 */
export function overviewRows(
  current: ReadonlyArray<readonly [string, FaMaterialsSummary]>,
  titleOf: (roomId: string) => string,
): Row[] {
  return current
    // 接口回来缺字段的一份（老版本的网关、半路出错）当没整理过：这一段宁可不画，也不让整页崩掉。
    .filter(([, summary]) => summary?.state === 'ready' || summary?.state === 'queued' || summary?.state === 'running')
    .map(([roomId, summary]) => {
      const conflicts = summary.conflicts ?? []
      return {
        roomId,
        title: titleOf(roomId),
        summary,
        openConflicts: conflicts.filter((conflict) => conflict.status === 'open').length,
        openGaps: summary.gaps?.length ?? 0,
        firstInboxId: conflicts.find((conflict) => conflict.status === 'open' && conflict.inboxItemId)?.inboxItemId ?? null,
      }
    })
    .sort((left, right) => (right.openConflicts + right.openGaps) - (left.openConflicts + left.openGaps))
}

export function MaterialsOverview({
  onOpenProject,
}: {
  onOpenProject: (roomId: string) => void
}) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const client = desktopFaMaterialsClient()
  const [loaded, setLoaded] = useState<{ key: string; data: ReadonlyArray<readonly [string, FaMaterialsSummary]> } | null>(null)

  // 项目这一份是哪几个：名单里的全部项目。按编号拼一个键，重取时用它认出旧的一份。
  const rooms = (rows?.deals ?? []).map((deal) => deal.room_id).filter(Boolean)
  const key = rooms.join(',')

  useEffect(() => {
    if (!client || rooms.length === 0) return
    let cancelled = false
    void Promise.all(rooms.map(async (roomId) => {
      try {
        const summary = await client.summary(roomId)
        return usable(summary) ? [roomId, summary] as const : null
      } catch {
        return null
      }
    })).then((out) => {
      if (cancelled) return
      setLoaded({ key, data: out.filter((item): item is readonly [string, FaMaterialsSummary] => item !== null) })
    })
    return () => { cancelled = true }
  }, [client, key])

  if (!client || !rows) return null
  const current = loaded?.key === key ? loaded.data : null
  if (!current) return null

  const titleOf = (roomId: string): string => {
    const seen = rows.deals.find((deal) => deal.room_id === roomId)
    return seen ? seen.short_name : roomId
  }
  const list: Row[] = overviewRows(current, titleOf)

  if (list.length === 0) return null
  const totals = list.reduce(
    (sum, row) => ({
      files: sum.files + (row.summary.counts?.files ?? 0),
      conflicts: sum.conflicts + row.openConflicts,
      gaps: sum.gaps + row.openGaps,
      undecided: sum.undecided + (row.summary.items ?? []).filter((item) => !item.decided && item.hasConflict).length,
    }),
    { files: 0, conflicts: 0, gaps: 0, undecided: 0 },
  )

  // 汇总这一行只写有数的：没有冲突、没有缺口就不写这一项，免得一行里叠满零。
  const summary = [
    totals.files > 0 ? t('faWorkbench:matx.sumFiles', { n: totals.files }) : null,
    totals.conflicts > 0 ? t('faWorkbench:matx.sumConflicts', { n: totals.conflicts }) : null,
    totals.gaps > 0 ? t('faWorkbench:matx.sumGaps', { n: totals.gaps }) : null,
  ].filter((part): part is string => part !== null).join(' · ')

  return (
    <FaSection title={t('faWorkbench:matx.allTitle')} count={list.length}>
      {summary ? <p className="fa-cx-item-meta">{summary}</p> : null}
      <div className="fa-sheet">
        {list.map((row) => {
          const evidences = row.summary.counts?.evidences ?? 0
          return (
            <div key={row.roomId} className="fa-line fa-line-no-time" data-fa-materials={row.roomId}>
              <span className="fa-line-mark" aria-hidden="true"><TriangleAlert size={15} strokeWidth={1.8} /></span>
              <div className="fa-line-text">
                <div className="fa-line-title">{row.title}</div>
                <div className="fa-line-sub fa-g-mat-marks">
                  {row.openConflicts > 0 ? (
                    <span data-tone="warn">
                      <TriangleAlert size={13} strokeWidth={1.8} aria-hidden="true" />
                      {t('faWorkbench:matx.marks.conflicts', { n: row.openConflicts })}
                    </span>
                  ) : null}
                  {row.openGaps > 0 ? (
                    <span>
                      <CircleDashed size={13} strokeWidth={1.8} aria-hidden="true" />
                      {t('faWorkbench:matx.marks.gaps', { n: row.openGaps })}
                    </span>
                  ) : null}
                  {evidences > 0 ? (
                    <span>
                      <Hash size={13} strokeWidth={1.8} aria-hidden="true" />
                      {t('faWorkbench:matx.marks.evidences', { n: evidences })}
                    </span>
                  ) : null}
                  {row.summary.lastRun?.finishedAt ? <FaCxSub>{t('faWorkbench:matx.marks.ranAt', { date: row.summary.lastRun.finishedAt.slice(0, 10) })}</FaCxSub> : null}
                </div>
              </div>
              <span className="fa-cx-pf-acts">
                {row.firstInboxId ? (
                  <button type="button" className="fa-cx-link" onClick={() => { openGeneralInboxItem(row.firstInboxId!) }}>{t('faWorkbench:matx.goHandle')}</button>
                ) : null}
                <FaLink
                  onClick={() => {
                    requestFaBlock(row.roomId, 'resources')
                    onOpenProject(row.roomId)
                  }}
                >
                  {t('faWorkbench:matx.openBlock')}
                </FaLink>
              </span>
          </div>
          )
        })}
      </div>
    </FaSection>
  )
}