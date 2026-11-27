/**
 * 等你确认：一条一行，点开看明细，右边是确认和驳回。一次只展开一条；处理完自动展开下一条，
 * 焦点挪到下一条的“确认”上，并向读屏读一句（方案 4.1，取自原型 demo）。
 */
import { useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaEngagementDisposition, FaInboxItemView } from '../../../../shared/fa-workbench'
import { FA_DISPOSITION_LABEL, FA_INBOX_KIND_LABEL } from '../config'
import { faMonthDayTime } from '../format'
import { FaActs, FaButton, FaCxError, FaItem, FaSection } from './atoms'

interface ConfirmState {
  busy: string | null
  error: string | null
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
}

function detailRows(item: FaInboxItemView, locale: 'zh-CN' | 'en-US', t: (key: string, params?: Record<string, string | number>) => string): Array<[string, string | ReactNode]> {
  const rows: Array<[string, string | ReactNode]> = []
  const reasons: Record<string, string> = {
    no_dry_powder: 'faWorkbench:reason.no_dry_powder', stage_mismatch: 'faWorkbench:reason.stage_mismatch',
    ticket_mismatch: 'faWorkbench:reason.ticket_mismatch', sector_no_thesis: 'faWorkbench:reason.sector_no_thesis',
    portfolio_conflict: 'faWorkbench:reason.portfolio_conflict', geography_mismatch: 'faWorkbench:reason.geography_mismatch',
    valuation_high: 'faWorkbench:reason.valuation_high', traction_weak: 'faWorkbench:reason.traction_weak',
    timing: 'faWorkbench:reason.timing', other: 'faWorkbench:reason.other',
  }
  if (item.feedback) {
    rows.push([item.feedback.meetingAt ? 'faWorkbench:confirm.meetingLabel' : 'faWorkbench:confirm.feedback', item.feedback.meetingAt ? faMonthDayTime(item.feedback.meetingAt, locale) : ''])
    if (item.feedback.passReasons.length) {
      rows.push(['faWorkbench:confirm.reasons', item.feedback.passReasons.map((reason) => (reasons[reason] ? t(reasons[reason]!) : reason)).join('、')])
    }
    if (item.feedback.reopenConditions) rows.push(['faWorkbench:confirm.reopen', item.feedback.reopenConditions])
  }
  if (item.signal) rows.push(['faWorkbench:confirm.signals', item.signal.text])
  if (item.institutionTitle) rows.push(['faWorkbench:confirm.institution', item.institutionTitle])
  if (item.personName) rows.push(['faWorkbench:confirm.person', item.personName])
  if (item.feedback?.projectUpdates) rows.push(['faWorkbench:confirm.updates', item.feedback.projectUpdates])
  if (item.proposal.task) rows.push(['faWorkbench:confirm.task', `${item.proposal.task.title}${item.proposal.task.assignee ? ` · ${item.proposal.task.assignee}` : ''}`])
  return rows.filter(([, value]) => Boolean(value))
}

export function InboxConfirmSection({ items, state }: { items: FaInboxItemView[]; state: ConfirmState }) {
  const { t, locale } = useLocale()
  const single = items.filter((item) => item.tier === 'single')
  const batch = items.filter((item) => item.tier === 'batch')
  // 展开的是哪一条：用户点过的那一条；没点过、或者那一条已经处理掉了，就是剩下的第一条；'' 表示全收起。
  const [picked, setPicked] = useState<string | '' | null>(null)
  const first = single[0]?.id ?? batch[0]?.id ?? null
  const openId = picked === '' ? null : picked !== null && items.some((item) => item.id === picked) ? picked : first
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [announce, setAnnounce] = useState('')
  const confirmRefs = useRef(new Map<string, HTMLButtonElement>())

  if (items.length === 0) return null

  const handle = async (item: FaInboxItemView, ok: boolean) => {
    const done = ok ? await state.onConfirm(item) : await state.onReject(item)
    if (!done) return
    const rest = items.filter((other) => other.id !== item.id)
    const next = rest[0] ?? null
    setPicked(next?.id ?? '')
    setSelected((current) => {
      const copy = new Set(current)
      copy.delete(item.id)
      return copy
    })
    setAnnounce(next ? t('faWorkbench:confirm.next', { title: next.title }) : t('faWorkbench:confirm.allDone'))
    // 焦点跟到下一条的“确认”上。
    if (next) window.setTimeout(() => confirmRefs.current.get(next.id)?.focus(), 0)
  }

  const toggle = (id: string) => {
    setSelected((current) => {
      const copy = new Set(current)
      if (copy.has(id)) copy.delete(id)
      else copy.add(id)
      return copy
    })
  }

  const row = (item: FaInboxItemView, withCheck: boolean) => {
    const open = openId === item.id
    const busy = state.busy === item.id
    return (
      <div key={item.id}>
        <FaItem>
          <div className={withCheck ? 'fa-cx-item-top fa-cx-batch' : 'fa-cx-item-top'}>
            {withCheck ? (
              <input
                type="checkbox"
                className="fa-cx-chk"
                checked={selected.has(item.id)}
                aria-label={t('faWorkbench:confirm.selectAll')}
                onChange={() => { toggle(item.id) }}
              />
            ) : null}
            <button
              type="button"
              className="fa-cx-item-toggle"
              aria-expanded={open}
              onClick={() => { setPicked(open ? '' : item.id) }}
            >
              <span className="fa-cx-item-text">
                <span className="fa-cx-item-title">{item.title}</span>
                <span className="fa-cx-item-meta">
                  {t(FA_INBOX_KIND_LABEL[item.kind as keyof typeof FA_INBOX_KIND_LABEL])}
                  {item.institutionTitle ? ` · ${item.institutionTitle}` : ''}
                  {item.feedback?.disposition ? ` · ${t(FA_DISPOSITION_LABEL[item.feedback.disposition as FaEngagementDisposition])}` : ''}
                </span>
              </span>
              <span className="fa-cx-ico" aria-hidden="true"><ChevronDown size={16} strokeWidth={1.8} /></span>
            </button>
            {open ? (
              <FaActs>
                <FaButton
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  ref={(node) => { if (node) confirmRefs.current.set(item.id, node); else confirmRefs.current.delete(item.id) }}
                  onClick={() => { void handle(item, true) }}
                >
                  {t('faWorkbench:confirm.confirm')}
                </FaButton>
                <FaButton size="sm" variant="ghost" disabled={busy} onClick={() => { void handle(item, false) }}>
                  {t('faWorkbench:confirm.reject')}
                </FaButton>
              </FaActs>
            ) : null}
          </div>
          {open ? (
            <>
              {detailRows(item, locale, t).map(([label, value]) => (
                <div key={label} className="fa-cx-item-meta">{t(label)}：{value}</div>
              ))}
              {item.proposal.lead ? <div className="fa-cx-item-meta">{item.proposal.lead}</div> : null}
            </>
          ) : null}
        </FaItem>
      </div>
    )
  }

  return (
    <FaSection title={t('faWorkbench:confirm.title')} count={items.length}>
      {state.error ? <FaCxError>{state.error}</FaCxError> : null}
      {single.length ? (
        <>
          <div className="fa-cx-subhead"><span>{t('faWorkbench:confirm.single', { n: single.length })}</span></div>
          <div className="fa-sheet">{single.map((item) => row(item, false))}</div>
        </>
      ) : null}
      {batch.length ? (
        <>
          <div className="fa-cx-subhead">
            <span>{t('faWorkbench:confirm.batch', { n: batch.length })}</span>
            <FaButton
              size="sm"
              variant="primary"
              disabled={selected.size === 0 || state.busy !== null}
              onClick={() => {
                const chosen = batch.filter((item) => selected.has(item.id))
                void (async () => {
                  for (const item of chosen) {
                    const done = await state.onConfirm(item)
                    if (!done) return
                    setSelected((current) => {
                      const copy = new Set(current)
                      copy.delete(item.id)
                      return copy
                    })
                  }
                  setAnnounce(t('faWorkbench:confirm.allDone'))
                })()
              }}
            >
              {t('faWorkbench:confirm.confirmSelected', { n: selected.size })}
            </FaButton>
          </div>
          <div className="fa-sheet">{batch.map((item) => row(item, true))}</div>
        </>
      ) : null}
      <span className="fa-sr-only" role="status" aria-live="polite">{announce}</span>
    </FaSection>
  )
}
