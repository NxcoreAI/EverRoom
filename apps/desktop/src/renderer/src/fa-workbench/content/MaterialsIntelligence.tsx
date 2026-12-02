/**
 * 项目“资料”里的整理结果：关键数据（每个数带出处）、冲突、缺口、联网核对。
 * 没有的功能不出入口；数据没有的时候照实写。
 */
import { useMemo, useState } from 'react'
import { AlertTriangle, CircleDashed, Globe, Hash } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type {
  FaMaterialsConflict,
  FaMaterialsGap,
  FaMaterialsItem,
  FaMaterialsSource,
} from '../../../../shared/fa-materials'
import { FaButton, FaCxError, FaCxSub, FaLink, FaSection } from './atoms'
import { faMaterialValue, faMoneyText, useFaMaterialsData } from './faMaterialsData'

const CONFLICT_KIND = {
  value: 'faWorkbench:matx.kindValue',
  caliber: 'faWorkbench:matx.kindCaliber',
  period: 'faWorkbench:matx.kindPeriod',
  unit: 'faWorkbench:matx.kindUnit',
  text_table: 'faWorkbench:matx.kindTextTable',
  image_text: 'faWorkbench:matx.kindImageText',
  arithmetic: 'faWorkbench:matx.kindArithmetic',
} as const

const WEB_CLASS = {
  match: 'faWorkbench:webx.match',
  mismatch: 'faWorkbench:webx.mismatch',
  web_only: 'faWorkbench:webx.webOnly',
  internal_only: 'faWorkbench:webx.internalOnly',
} as const

const BASIS = {
  actual: 'faWorkbench:matx.basisActual',
  forecast: 'faWorkbench:matx.basisForecast',
  target: 'faWorkbench:matx.basisTarget',
  unknown: '',
} as const

function shownValueFor(item: FaMaterialsItem): string {
  return item.kind === 'money' ? faMoneyText(item.value, item.currency) : faMaterialValue(item.value, item.text, item.unit, item.currency, item.approx)
}

function sourceText(source: FaMaterialsSource): string {
  return [source.fileName, source.place].filter(Boolean).join(' · ')
}

/** 一处的值按它自己的种类写。 */
function sideValue(side: Record<string, unknown>): string {
  const value = typeof side.value === 'number' ? side.value : null
  const text = typeof side.text === 'string' ? side.text : null
  const unit = typeof side.unit === 'string' ? side.unit : null
  const currency = typeof side.currency === 'string' ? side.currency : null
  const approx = side.approx === true
  if (typeof side.fileName === 'string' && unit !== null) return faMaterialValue(value, text, unit, currency, approx)
  return faMaterialValue(value, text, unit, currency, approx)
}

export function MaterialsIntelligence({ roomId, onOpenDocument }: {
  roomId: string
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t } = useLocale()
  const loaded = useFaMaterialsData(roomId)
  // 接口回来缺字段的一份（老版本的网关、半路出错）当没整理过：这一块照“还没整理过”画，不让整页崩掉。
  const whole = loaded.data
  const data = whole && typeof whole.state === 'string' && whole.state !== 'never'
    ? {
      ...whole,
      items: whole.items ?? [],
      conflicts: whole.conflicts ?? [],
      gaps: whole.gaps ?? [],
      web: whole.web ?? [],
      counts: whole.counts ?? { files: 0, evidences: 0, conflicts: 0, decisions: 0, gaps: 0, web: 0 },
    }
    : whole
  const { error, loading, run, markGap, polling } = loaded
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [onlyDecided, setOnlyDecided] = useState(false)
  const [openItem, setOpenItem] = useState<string | null>(null)

  const items = useMemo(() => {
    if (!data) return []
    return onlyDecided ? data.items.filter((item) => item.decided) : data.items
  }, [data, onlyDecided])

  const start = async () => {
    setNotice(null)
    try {
      await run()
    } catch (reason: unknown) {
      setNotice(reason instanceof Error ? reason.message : String(reason))
    }
  }

  if (error) return <FaSection title={t('faWorkbench:matx.title')}><FaCxError>{t('faWorkbench:loadFailed', { message: error })}</FaCxError></FaSection>
  if (loading && !data) return <FaSection title={t('faWorkbench:matx.title')}><p className="fa-empty">{t('faWorkbench:content.loading')}</p></FaSection>
  if (!data) return null

  if (data.state === 'never') {
    return (
      <FaSection title={t('faWorkbench:matx.title')}>
        <p className="fa-empty">{t('faWorkbench:matx.never')}</p>
        <FaButton size="sm" variant="primary" onClick={() => { void start() }}>{t('faWorkbench:matx.run')}</FaButton>
        {notice ? <p className="fa-cx-item-meta" role="status">{notice}</p> : null}
      </FaSection>
    )
  }

  const openConflicts = data.conflicts.filter((conflict) => conflict.status === 'open')
  // 一次整理可能一条都没定：逐条数的“定了几个”比 data.counts.decisions（表里决策的条数）更对得上关键数据那一段。
  const decidedItems = data.items.filter((item) => item.decided).length
  const totalItems = data.items.length
  // 没有东西的段不画（2026-12-01 用户定的）：关键数据、对不上的地方、缺口、联网核对各自空了就不出这一段，
  // 四样都空就只留上面那一段（份数、缺口、重新整理）。份数里也把联网核对算进去。
  const hasItems = data.items.length > 0
  const hasConflicts = openConflicts.length > 0
  const hasGaps = data.gaps.length > 0
  const hasWeb = data.web.length > 0
  // 份数里只写有数的几样：没有冲突的不写“未决冲突 0 处”，关键数据一条没有时不写“已定 0 / 0”
  const counts = [
    t('faWorkbench:matx.countFiles', { n: data.counts.files }),
    ...(hasConflicts ? [t('faWorkbench:matx.countConflicts', { n: openConflicts.length })] : []),
    ...(hasGaps ? [t('faWorkbench:matx.countGaps', { n: data.gaps.length })] : []),
    ...(hasWeb ? [t('faWorkbench:matx.countWeb', { n: data.web.length })] : []),
    ...(hasItems ? [t('faWorkbench:matx.decidedCount', { decided: decidedItems, n: totalItems })] : []),
  ].join(' · ')
  return (
    <>
      <FaSection title={t('faWorkbench:matx.title')} count={data.counts.evidences}>
        <p className="fa-cx-item-meta">
          {counts}
          {polling ? ` · ${t('faWorkbench:matx.running')}` : ''}
          {data.lastRun?.status === 'failed' ? ` · ${t('faWorkbench:matx.failed', { message: data.lastRun.error ?? '' })}` : ''}
        </p>
        <div className="fa-cx-item-acts">
          <FaButton size="sm" disabled={polling} onClick={() => { void start() }}>{t('faWorkbench:matx.runAgain')}</FaButton>
        </div>
        {notice ? <p className="fa-cx-item-meta" role="status">{notice}</p> : null}
      </FaSection>

      {hasItems ? (
        <FaSection title={t('faWorkbench:matx.items')} count={data.items.length} trailing={(
          <label className="fa-cx-item-meta">
            <input type="checkbox" checked={onlyDecided} onChange={(event) => { setOnlyDecided(event.currentTarget.checked) }} />
            {' '}{t('faWorkbench:matx.onlyDecided')}
          </label>
        )}>
          <div className="fa-sheet">
            {items.length ? items.map((item) => {
              const key = `${item.itemKey}:${item.period}`
              const open = openItem === key
              return (
                <div key={key} className="fa-cx-pfrow" data-fa-item={key}>
                  <span className="fa-cx-ico" aria-hidden="true"><Hash size={15} strokeWidth={1.8} /></span>
                  <span className="fa-cx-pf-main">
                    <span className="fa-cx-pf-name">{item.itemName}{item.period ? ` · ${item.period}` : ''}</span>
                    <span className="fa-cx-c-sub">
                      {shownValueFor(item)}
                      {item.basis !== 'unknown' ? ` · ${t(BASIS[item.basis])}` : ''}
                      {item.decided ? ` · ${t('faWorkbench:matx.decided')}` : item.hasConflict ? ` · ${t('faWorkbench:matx.undecided')}` : ''}
                    </span>
                  </span>
                  <span className="fa-cx-pf-acts">
                    <FaLink onClick={() => { setOpenItem(open ? null : key) }}>{t('faWorkbench:matx.sources', { n: item.sources.length })}</FaLink>
                  </span>
                  {open ? (
                    <div className="fa-cx-pf-recs">
                      {item.sources.map((source) => (
                        <div key={source.evidenceId} className="fa-cx-ed-fb">
                          <span>
                            {source.value !== null || source.text !== null
                              ? `${item.kind === 'money' ? faMoneyText(source.value, source.currency) : faMaterialValue(source.value, source.text, source.unit, source.currency, source.approx)} · `
                              : ''}
                            <FaLink onClick={() => { onOpenDocument({ roomId, documentId: source.fileId }) }}>{sourceText(source)}</FaLink>
                          </span>
                          <FaCxSub>{source.quote}</FaCxSub>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            }) : <p className="fa-empty">{t('faWorkbench:matx.noItems')}</p>}
          </div>
        </FaSection>
      ) : null}

      {hasConflicts ? (
        <FaSection title={t('faWorkbench:matx.conflicts')} count={openConflicts.length}>
          <div className="fa-sheet">
            {openConflicts.map((conflict) => (
              <ConflictRow key={conflict.id} conflict={conflict} openDocument={(fileId) => { onOpenDocument({ roomId, documentId: fileId }) }} />
            ))}
          </div>
        </FaSection>
      ) : null}

      {hasGaps ? (
        <FaSection title={t('faWorkbench:matx.gaps')} count={data.gaps.length}>
          <div className="fa-sheet">
            {data.gaps.map((gap) => (
              <GapRow key={gap.key} gap={gap} busy={busy === gap.key} onMark={async () => {
                setBusy(gap.key)
                try { await markGap(gap.key) } catch (reason: unknown) { setNotice(reason instanceof Error ? reason.message : String(reason)) }
                setBusy(null)
              }} />
            ))}
          </div>
        </FaSection>
      ) : null}

      {hasWeb ? (
        <FaSection title={t('faWorkbench:matx.web')} count={data.web.length}>
          <div className="fa-sheet">
            {data.web.map((check) => (
              <div key={check.id} className="fa-cx-pfrow">
                <span className="fa-cx-ico" aria-hidden="true"><Globe size={15} strokeWidth={1.8} /></span>
                <span className="fa-cx-pf-main">
                  <span className="fa-cx-pf-name">{check.itemName} · {t(WEB_CLASS[check.class])}</span>
                  <span className="fa-cx-c-sub">
                    {check.internalValue ? `${t('faWorkbench:webx.internal')} ${check.internalValue}` : ''}
                    {check.webValue ? ` · ${t('faWorkbench:webx.web')} ${check.webValue}` : ''}
                    {check.retrievedAt ? ` · ${t('faWorkbench:webx.retrieved', { date: check.retrievedAt.slice(0, 10) })}` : ''}
                  </span>
                </span>
                <span className="fa-cx-pf-acts">
                  {check.url ? <FaLink onClick={() => { window.open(check.url!, '_blank') }}>{check.siteName ?? check.title ?? check.url}</FaLink> : null}
                </span>
              </div>
            ))}
          </div>
        </FaSection>
      ) : null}
    </>
  )
}

/** 冲突行下面那一行：标题里已经写着种类的就不重复。 */
function conflictDetailText(conflict: FaMaterialsConflict, t: (key: string) => string): string {
  const kind = t(CONFLICT_KIND[conflict.kind])
  const prefix = conflict.title.startsWith(kind) ? '' : `${kind} · `
  return `${prefix}${conflict.summary}`.trim()
}

function ConflictRow({ conflict, openDocument }: { conflict: FaMaterialsConflict; openDocument: (fileId: string) => void }) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const sides = conflict.sides
  return (
    <div className="fa-cx-pfrow" data-fa-conflict={conflict.id}>
      <span className="fa-cx-ico" aria-hidden="true"><AlertTriangle size={15} strokeWidth={1.8} /></span>
      <span className="fa-cx-pf-main">
        <span className="fa-cx-pf-name">{conflict.title}</span>
        <span className="fa-cx-c-sub">{conflictDetailText(conflict, t)}</span>
      </span>
      <span className="fa-cx-pf-acts">
        <FaLink onClick={() => { setOpen(!open) }}>{t(open ? 'faWorkbench:matx.hide' : 'faWorkbench:matx.detail')}</FaLink>
      </span>
      {open ? (
        <div className="fa-cx-pf-recs">
          {sides.map((side, index) => (
            <div key={index} className="fa-cx-ed-fb">
              <span>{sideValue(side)}</span>
              <FaCxSub>
                {[side.fileName, side.place].filter(Boolean).join(' · ')}
                {typeof side.quote === 'string' && side.quote ? ` — ${side.quote}` : ''}
              </FaCxSub>
              {typeof side.fileId === 'string' ? <FaLink onClick={() => { openDocument(side.fileId as string) }}>{t('faWorkbench:matx.openSource')}</FaLink> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function GapRow({ gap, busy, onMark }: { gap: FaMaterialsGap; busy: boolean; onMark: () => Promise<void> }) {
  const { t } = useLocale()
  return (
    <div className="fa-cx-pfrow" data-fa-gap={gap.key}>
      <span className="fa-cx-ico" aria-hidden="true"><CircleDashed size={15} strokeWidth={1.8} /></span>
      <span className="fa-cx-pf-main">
        <span className="fa-cx-pf-name">{gap.title}</span>
        <span className="fa-cx-c-sub">{gap.detail}</span>
      </span>
      <span className="fa-cx-pf-acts">
        <FaLink disabled={busy} onClick={() => { void onMark() }}>{t('faWorkbench:matx.gapNone')}</FaLink>
      </span>
    </div>
  )
}