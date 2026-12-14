/**
 * 项目投资人页那一行旁边的抽屉：点一家机构，从右边推开，看这一家跟进到哪、下一步、欠什么、来往。
 * 跟进状态能直接换（经“本机构约见投资人”那套值），换了以后清单那一行和概览里的数一起跟着变。
 * 抽屉只管看和改状态；加反馈、加会在机构跟进页里做（“机构档案”那个按钮过去）。
 * 画法照原型 docs/design/fa-project-tabs-redesign.html 的 .drawer。
 */
import { useEffect, useRef } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealTracklog } from '../../../../shared/fa-data'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import { faShortDay, followOrder, tickDateOf, tickIsOn } from './model'
import { STAGE_KEYS } from './investor-shared'
import { FaButton, FaCxError } from './atoms'

const TICK_LABEL: Record<string, string> = {
  teaser_sent: 'faWorkbench:tick.teaser', nda_sent: 'faWorkbench:tick.nda', bp_sent: 'faWorkbench:tick.bp', fm_sent: 'faWorkbench:tick.fm',
  dp_sent: 'faWorkbench:tick.dp', dd_materials_sent: 'faWorkbench:tick.dd', ts_issued: 'faWorkbench:tick.tsIssued', ts_signed: 'faWorkbench:tick.tsSigned',
  spa_sha_issued: 'faWorkbench:tick.spaIssued', spa_sha_signed: 'faWorkbench:tick.spaSigned', payment_sent: 'faWorkbench:tick.pay',
}

export function InvestorDrawer({
  row,
  onClose,
  onOpenFollowup,
}: {
  /** 正开着的那一家。 */
  row: FaDealTracklog
  onClose: () => void
  onOpenFollowup: (tracklogId: string) => void
}) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const closeRef = useRef<HTMLButtonElement>(null)
  const firm = rows?.investment_firms.find((entry) => entry.id === row.firm_id)
  const contact = rows?.investor_contacts.find((entry) => entry.id === row.contact_id)
  const options = rows?.custom_options ?? []
  const statuses = options.filter((option) => option.category === 'follow_status').map((option) => option.label)
  const ladder = (statuses.length ? statuses : followOrder({})).filter((status) => status !== 'Hold' && status !== 'Pass')
  const sent = STAGE_KEYS.filter((stage) => tickIsOn(row, stage.key)).map((stage) => ({ key: stage.key, at: tickDateOf(row, stage.key) }))
  const feedback = typeof row.investor_feedback === 'string' ? row.investor_feedback.trim() : ''

  // 打开时把焦点放进来；Esc 收起（和别的弹窗一致）。
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [onClose])

  const setStatus = (status: string) => {
    if (status === row.follow_status) return
    void write.run(async (data, rowsApi) => {
      rowsApi.apply('deal_tracklog', await data.update('deal_tracklog', row.id, { follow_status: status }))
      reload()
    })
  }

  return (
    <>
      <div className="fa-pt-scrim" role="presentation" onClick={onClose} />
      <aside className="fa-pt-drawer" role="dialog" aria-modal="true" aria-label={firm?.org_name ?? t('faWorkbench:inv.firm')}>
        <header className="fa-pt-drawer-head">
          <span className="fa-pt-drawer-ico" aria-hidden="true">{(firm?.org_name ?? '—').slice(0, 1)}</span>
          <div className="fa-pt-drawer-title">
            <h3>{firm?.org_name ?? '—'}</h3>
            <p>{[firm?.fund_type?.join('、'), contact ? contact.name : null].filter(Boolean).join(' · ') || t('faWorkbench:inv.firm')}</p>
          </div>
          <button type="button" className="fa-pt-iconbtn" aria-label={t('faWorkbench:stageDetail.close')} onClick={onClose} ref={closeRef}>×</button>
        </header>
        <div className="fa-pt-drawer-body">
          <h6>{t('faWorkbench:inv.nextAction')}</h6>
          <div className="fa-pt-quote">
            {row.next_action || t('faWorkbench:drawer.noNext')}
            {row.next_due_at ? <small>{faShortDay(row.next_due_at.slice(0, 10))}</small> : null}
          </div>
          {feedback ? (
            <>
              <h6>{t('faWorkbench:inv.feedback')}</h6>
              <div className="fa-pt-quote">“{feedback.split('\n').filter(Boolean).pop()}”</div>
            </>
          ) : null}
          <h6>{t('faWorkbench:drawer.status')}</h6>
          <div className="fa-pt-ladder">
            {ladder.map((status) => (
              <button
                key={status}
                type="button"
                className={`fa-pt-rung${status === row.follow_status ? ' fa-pt-is-cur' : ''}`}
                aria-pressed={status === row.follow_status}
                disabled={write.busy}
                onClick={() => { setStatus(status) }}
              >
                <i aria-hidden="true" />
                {status}
                {status === row.follow_status ? <small>{t('faWorkbench:drawer.current')}</small> : null}
              </button>
            ))}
          </div>
          <div className="fa-pt-side-states">
            {(['Hold', 'Pass'] as const).map((status) => (
              <button key={status} type="button" className={`fa-pt-pill${row.follow_status === status ? ' fa-pt-is-on' : ''}`} aria-pressed={row.follow_status === status} disabled={write.busy} onClick={() => { setStatus(status) }}>
                {t(status === 'Hold' ? 'faWorkbench:drawer.hold' : 'faWorkbench:drawer.pass')}
              </button>
            ))}
          </div>
          {row.owed ? (
            <>
              <h6>{t('faWorkbench:inv.owed')}</h6>
              <div className="fa-pt-quote fa-pt-is-us">{row.owed}</div>
            </>
          ) : null}
          {row.reopen_condition ? (
            <>
              <h6>{t('faWorkbench:confirm.reopen')}</h6>
              <div className="fa-pt-quote">{row.reopen_condition}</div>
            </>
          ) : null}
          {sent.length ? (
            <>
              <h6>{t('faWorkbench:drawer.sent')}</h6>
              <div className="fa-pt-mini">
                {sent.map((item) => (
                  <div key={item.key}>
                    <small>{item.at ? faShortDay(item.at.slice(0, 10)) : '—'}</small>
                    {t(TICK_LABEL[item.key] ?? item.key)}
                  </div>
                ))}
              </div>
            </>
          ) : null}
          {row.note ? (
            <>
              <h6>{t('faWorkbench:inv.note')}</h6>
              <div className="fa-pt-quote">{row.note}</div>
            </>
          ) : null}
          {row.last_contact_at ? (
            <p className="fa-pt-faint">{t('faWorkbench:drawer.lastContact', { date: faShortDay(row.last_contact_at.slice(0, 10)) })}</p>
          ) : null}
          {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
          <div className="fa-pt-drawer-acts">
            <FaButton size="sm" onClick={() => { onOpenFollowup(row.id) }}>{t('faWorkbench:inv.firmProfile')}</FaButton>
          </div>
        </div>
      </aside>
    </>
  )
}