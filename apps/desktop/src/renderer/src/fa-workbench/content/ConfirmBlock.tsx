/**
 * 等你确认：一条一行，点开看明细，右边是确认和驳回。一次只展开一条；处理完自动展开下一条，
 * 焦点挪到下一条的“确认”上，并向读屏读一句（方案 4.1，取自原型 demo）。
 * 别的模块登记过的种类（会议的会后整理）展开以后由它自己画，按钮也在它自己画的内容里（见 inbox-details）。
 */
import { createElement, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Mail, Mic } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaEngagementDisposition, FaInboxItemView } from '../../../../shared/fa-workbench'
import { FA_DISPOSITION_LABEL, FA_INBOX_KIND_LABEL } from '../config'
import { faMonthDayTime } from '../format'
import { faInboxItemDomId, FA_INBOX_OPEN_EVENT, inboxDetailOf, takeRequestedInboxOpen } from './inbox-details'
import { FaActs, FaButton, FaCxError, FaItem, FaSection } from './atoms'

interface ConfirmState {
  busy: string | null
  error: string | null
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
  /** 登记过的种类自己写入时用：写入抛错就是没做成，做成了重取数据。 */
  settle?: (item: FaInboxItemView, work: () => Promise<unknown>) => Promise<boolean>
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

export function InboxConfirmSection({
  items,
  state,
  onOpenDocument,
}: {
  items: FaInboxItemView[]
  state: ConfirmState
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t, locale } = useLocale()
  const single = items.filter((item) => item.tier === 'single')
  const batch = items.filter((item) => item.tier === 'batch')
  // 展开的是哪一条：用户点过的那一条；没点过、或者那一条已经处理掉了，就是剩下的第一条；'' 表示全收起。
  // 别的页点了“去处理”（requestInboxOpen）再切过来时，开头就展开那一条。
  const [picked, setPicked] = useState<string | '' | null>(() => takeRequestedInboxOpen())
  const first = single[0]?.id ?? batch[0]?.id ?? null
  const openId = picked === '' ? null : picked !== null && items.some((item) => item.id === picked) ? picked : first
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [announce, setAnnounce] = useState('')
  const confirmRefs = useRef(new Map<string, HTMLButtonElement>())
  /** 每一条整块：自己画按钮的那几种，焦点跟到这一块上。 */
  const itemRefs = useRef(new Map<string, HTMLDivElement>())

  // 别处（“今天的会”点了“整理待确认”）要把某一条展开：展开它，再请外壳把它滚到眼前、把焦点给它（外壳知道哪一层在滚）。
  useEffect(() => {
    const open = (event: Event): void => {
      const id = (event as CustomEvent<{ id?: string } | undefined>).detail?.id
      if (!id) return
      setPicked(id)
      window.dispatchEvent(new CustomEvent('FA_JUMP', { detail: { target: `#${faInboxItemDomId(id)}`, block: 'progress' } }))
    }
    window.addEventListener(FA_INBOX_OPEN_EVENT, open)
    return () => { window.removeEventListener(FA_INBOX_OPEN_EVENT, open) }
  }, [])

  // 从别处“去处理”切过来时记下的那一条：展开着，还要滚到眼前。挂上来以后做一次。
  const jumpedOnce = useRef(false)
  useEffect(() => {
    if (jumpedOnce.current || !picked || !items.some((item) => item.id === picked)) return
    jumpedOnce.current = true
    window.dispatchEvent(new CustomEvent('FA_JUMP', { detail: { target: `#${faInboxItemDomId(picked)}`, block: 'progress' } }))
  }, [items, picked])

  if (items.length === 0) return null

  /** 处理掉一条以后：展开下一条，焦点跟到下一条的“确认”上（它自己画按钮的那种，跟到那一条）。 */
  const advance = (item: FaInboxItemView) => {
    const rest = items.filter((other) => other.id !== item.id)
    const next = rest[0] ?? null
    setPicked(next?.id ?? '')
    setSelected((current) => {
      const copy = new Set(current)
      copy.delete(item.id)
      return copy
    })
    setAnnounce(next ? t('faWorkbench:confirm.next', { title: next.title }) : t('faWorkbench:confirm.allDone'))
    if (next) {
      window.setTimeout(() => { (confirmRefs.current.get(next.id) ?? itemRefs.current.get(next.id))?.focus() }, 0)
    }
  }

  const handle = async (item: FaInboxItemView, ok: boolean) => {
    const done = ok ? await state.onConfirm(item) : await state.onReject(item)
    if (done) advance(item)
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
    // 登记过的种类：小字由它给，按钮和明细都在它自己画的内容里。
    const detail = inboxDetailOf(item.kind)
    const settle = state.settle
    // 它自己写入做成了，照通用的那两种一样：展开下一条，焦点跟过去。
    const custom = open && detail && settle
      ? createElement(detail.render, {
        item,
        busy,
        settle: async (work: () => Promise<unknown>) => {
          const done = await settle(item, work)
          if (done) advance(item)
          return done
        },
        onOpenDocument,
      })
      : null
    // 左上一个类别图标，和原型 .cf 的 .ic 一样：会后整理是话筒，其余是来信。
    const Face = item.kind === 'minutes' ? Mic : Mail
    return (
      // 这一层带着 id，能获得焦点：别处要跳到这一条时找它、聚焦它。
      <div
        key={item.id}
        id={faInboxItemDomId(item.id)}
        ref={(node) => { if (node) itemRefs.current.set(item.id, node); else itemRefs.current.delete(item.id) }}
        tabIndex={-1}
      >
        <FaItem>
          <span className={`fa-pt-cic${item.tier === 'single' ? ' fa-pt-is-need' : ''}`} aria-hidden="true">{withCheck ? null : <Face size={15} strokeWidth={1.8} />}</span>
          <div className={withCheck ? 'fa-cx-item-top fa-cx-batch' : 'fa-cx-item-top'}>
            {withCheck ? (
              <input
                type="checkbox"
                className="fa-cx-chk"
                checked={selected.has(item.id)}
                aria-label={t('faWorkbench:confirm.selectOne', { title: item.title })}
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
                  {detail?.meta
                    ? detail.meta(item)
                    : (
                      <>
                        {t(FA_INBOX_KIND_LABEL[item.kind as keyof typeof FA_INBOX_KIND_LABEL])}
                        {item.institutionTitle ? ` · ${item.institutionTitle}` : ''}
                        {item.feedback?.disposition ? ` · ${t(FA_DISPOSITION_LABEL[item.feedback.disposition as FaEngagementDisposition])}` : ''}
                      </>
                    )}
                </span>
              </span>
              <span className="fa-cx-ico" aria-hidden="true"><ChevronDown size={16} strokeWidth={1.8} /></span>
            </button>
            {open && !custom ? (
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
          {custom}
          {open && !custom ? (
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
      {/* 逐条确认的几条是卡片；批量勾选的那几条照原型 .brow 一行一条，收在一块底板里。两段之间一条小标题，右边是“确认已选”。 */}
      {single.length ? (
        <>
          <div className="fa-pt-cstack">{single.map((item) => row(item, false))}</div>
          {batch.length ? (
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
          ) : null}
        </>
      ) : null}
      {batch.length ? (
        <div className="fa-pt-cstack fa-pt-has-batch">{batch.map((item) => row(item, true))}</div>
      ) : null}
      <span className="fa-sr-only" role="status" aria-live="polite">{announce}</span>
    </FaSection>
  )
}
