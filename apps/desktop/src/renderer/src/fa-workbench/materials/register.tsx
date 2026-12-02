/**
 * “等你确认”里资料整理的条目：几处对不上（或者到了该有数的阶段），选一处或者自己填一个值，定下来。
 *
 * 条目载荷 type 是 materials-decision（见 shared/fa-materials）。确认时带 { evidenceId } 或 { value } / { text }，
 * 定论写进资料整理的定论表和事实库。以 fact 这一种登记（见 content/inbox-details）。
 */
import { useState, type ReactNode } from 'react'
import { useCallback } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMaterialsDecisionPayload } from '../../../../shared/fa-materials'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'
import { useFaLibrary } from '../content/FaLibrary'
import { registerInboxDetail, type FaInboxDetailProps } from '../content/inbox-details'
import { faMaterialValue } from '../content/faMaterialsData'
import { FaActs, FaButton, FaCxError, FaLink, FaCxSub } from '../content/atoms'

const payloadOf = (item: FaInboxItemView): FaMaterialsDecisionPayload | null => {
  const detail = item.detail as FaMaterialsDecisionPayload | null
  return detail && detail.type === 'materials-decision' ? detail : null
}

const metaOf = (item: FaInboxItemView): ReactNode => {
  const payload = payloadOf(item)
  if (!payload) return null
  return [payload.period, item.meta].filter(Boolean).join(' · ') || null
}

function MaterialsDecisionDetail(props: FaInboxDetailProps) {
  const { t } = useLocale()
  const payload = payloadOf(props.item)
  const { data } = useFaLibrary()
  const [picked, setPicked] = useState<string | null>(null)
  const [custom, setCustom] = useState('')
  const [error, setError] = useState<string | null>(null)
  const confirmWith = useCallback(async (edits: Record<string, unknown>) => {
    setError(null)
    return props.settle(async () => {
      if (!data.confirmWithEdits) throw new Error('fa-data-unavailable')
      await data.confirmWithEdits(props.item.id, edits)
    })
  }, [data, props])

  if (!payload) return <FaCxError>{t('faWorkbench:loadFailed', { message: 'materials-decision' })}</FaCxError>

  const submit = async () => {
    const chosen = payload.sides.flatMap((side) => side.sources).find((source) => source.evidenceId === picked)
    if (chosen) { await confirmWith({ evidenceId: chosen.evidenceId }); return }
    const value = custom.trim()
    if (!value) { setError(t('faWorkbench:decide.needChoice')); return }
    const numeric = Number(value.replace(/,/gu, ''))
    await confirmWith(Number.isFinite(numeric) && /^-?[\d,]+(?:\.\d+)?$/u.test(value) ? { value: numeric } : { text: value })
  }

  const reject = async () => {
    setError(null)
    await props.settle(async () => {
      if (!data.confirmInbox) throw new Error('fa-data-unavailable')
      await data.confirmInbox(props.item.id, true)
    })
  }

  return (
    <div>
      {payload.conflictId ? null : <div className="fa-cx-item-meta">{t('faWorkbench:decide.noConflict')}</div>}
      {payload.sides.map((side, index) => (
        <div key={index} className="fa-cx-ed-fb">
          <label className="fa-cx-item-meta">
            <input
              type="radio"
              name={`materials-side-${props.item.id}`}
              checked={side.sources.some((source) => source.evidenceId === picked)}
              onChange={() => { setPicked(side.sources[0]?.evidenceId ?? null) }}
              disabled={props.busy || side.sources.length === 0}
            />
            {' '}{faMaterialValue(side.value, side.text, side.unit, side.currency, side.approx)}
          </label>
          {side.sources.map((source) => (
            <FaCxSub key={source.evidenceId}>
              {[source.fileName, source.place].filter(Boolean).join(' · ')} — {source.quote}
            </FaCxSub>
          ))}
        </div>
      ))}
      <label className="fa-cx-item-meta">
        {t('faWorkbench:decide.custom')}
        <input
          type="text"
          value={custom}
          placeholder={t('faWorkbench:decide.customPlaceholder')}
          onChange={(event) => { setCustom(event.currentTarget.value); setPicked(null) }}
          disabled={props.busy}
        />
      </label>
      {error ? <FaCxError>{error}</FaCxError> : null}
      <FaActs>
        <FaButton size="sm" variant="primary" disabled={props.busy} onClick={() => { void submit() }}>{t('faWorkbench:decide.confirm')}</FaButton>
        <FaButton size="sm" variant="ghost" disabled={props.busy} onClick={() => { void reject() }}>{t('faWorkbench:decide.reject')}</FaButton>
      </FaActs>
    </div>
  )
}

registerInboxDetail('fact', { render: MaterialsDecisionDetail, meta: metaOf })