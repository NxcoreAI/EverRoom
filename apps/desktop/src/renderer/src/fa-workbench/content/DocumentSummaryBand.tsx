/**
 * 资料页顶部 Hero 卡片（2026-12-14 改版）：
 * - 上半：项目 Logo（点击可换）+ 项目代码 / 融资轮次 / 独家标识 + 一句话简介（行内直改）；
 * - 下半：4 格财务锚点条（预计融资、已交割总额与进度条、顾问费、服务截止与剩余天数）。
 *
 * 三个金额都从已有的数据算，不另存：
 * - 预计融资读项目的两个数（接口上都是元）；
 * - 已交割总额读交割明细里“投资额”的和；
 * - 顾问费按已交割总额乘协议里的费率算，费率没填时按交割明细自己的费率。
 *
 * 金额单位只有一处真源：网关的 modules/fa-data/money.ts（interface 上一律是元）。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDeal, FaDealClosing } from '../../../../shared/fa-data'
import { faMoneyRange } from '../format'
import { faLogoUrl } from '../roster'
import { FaFace } from '../avatar'
import { FaCxError, FaInline, FaCxSub } from './atoms'

/** 费率写成 2%、2.5、0.025 都认：返回小数（0.02）。认不出返回 null。 */
export function feeRateOf(raw: string | null | undefined): number | null {
  const text = (raw ?? '').trim()
  if (!text) return null
  // 只取前面的数字，5%（含协议费率那一列）也能读成 5。
  const match = /^\s*(\d+(?:\.\d+)?)/u.exec(text)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value < 0) return null
  if (/%|％/u.test(text)) return value / 100
  return value > 1 ? value / 100 : value
}

/** 金额一格的输入：只收非负整数（可带千分位）。填成空就是 0；不是数、负数时返回 null，表示不收这个值。 */
export function amountInput(raw: string): number | null {
  const text = raw.replace(/[,，\s]/gu, '')
  if (!text) return 0
  if (!/^\d+$|^\d+\.\d+$/u.test(text)) return null
  return Number(text)
}

/** 费率一格的输入：按百分数填（2 就是 2%），0 到 100 之间，最多两位小数。 */
export function rateInput(raw: string): number | null {
  const text = raw.replace(/[%％\s]/gu, '')
  if (!text) return 0
  if (!/^\d+(\.\d+)?$/u.test(text)) return null
  const value = Number(text)
  return value >= 0 && value <= 100 ? Math.round(value * 100) / 100 : null
}

/**
 * 一行的顾问费（元）：交割行自己记着费率（百分数，2 就是 2%）时按它算，没填时用协议费率。
 * 口径和线上系统一致：投资额 × 费率，可收费投资额不参与计算（只记数）。
 */
export function rowFee(investment: number, feeRate: number, agreementRate: string | null): number {
  const rate = Number.isFinite(feeRate) && feeRate > 0 ? feeRate : (feeRateOf(agreementRate) ?? 0) * 100
  return Math.round(investment * rate) / 100
}

/** 已交割总额与顾问费。 */
export function closingTotals(closings: ReadonlyArray<FaDealClosing>, agreementRate: string | null): { invested: number; fee: number } {
  const invested = closings.reduce((sum, row) => sum + Number(row.investment_amount ?? 0), 0)
  const fee = closings.reduce((sum, row) => {
    return sum + rowFee(Number(row.investment_amount ?? 0), Number(row.fee_rate ?? 0), agreementRate)
  }, 0)
  return { invested, fee }
}

/** 计算协议到期日距今天数；无效日期返回 null。 */
function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null
  const target = new Date(iso)
  if (Number.isNaN(target.getTime())) return null
  return Math.ceil((target.getTime() - Date.now()) / 86_400_000)
}

export function ProjectSummaryBand({
  deal,
  closings,
  roundOptions = [],
  error,
  onSave,
  onLogoApplied,
}: {
  deal: FaDeal
  closings: ReadonlyArray<FaDealClosing>
  roundOptions?: ReadonlyArray<string>
  error: string | null
  onSave: (fields: Record<string, unknown>) => void
  onLogoApplied?: (objectKey: string) => void
}) {
  const { t, locale } = useLocale()
  const [logoBusy, setLogoBusy] = useState(false)
  const [logoError, setLogoError] = useState<string | null>(null)

  const wan = (amount: number): string => Number((amount / 10000).toFixed(2)).toLocaleString(locale, { maximumFractionDigits: 2 })
  const ask = faMoneyRange(deal.estimated_funding_min, deal.estimated_funding_max, '元', locale, t)
  const { invested, fee } = closingTotals(closings, deal.fa_fee_rate)
  const rate = feeRateOf(deal.fa_fee_rate)
  const targetMin = typeof deal.estimated_funding_min === 'number' && deal.estimated_funding_min > 0
    ? deal.estimated_funding_min
    : (typeof deal.estimated_funding_max === 'number' && deal.estimated_funding_max > 0 ? deal.estimated_funding_max : null)
  const progressPct = targetMin && invested > 0 ? Math.min(100, Math.round((invested / targetMin) * 100)) : null
  const remainingDays = daysUntil(deal.fa_expiry_date)

  const changeLogo = async (): Promise<void> => {
    const files = window.nxcore?.files
    const sync = window.nxcore?.faSync
    if (!files || !sync?.replaceDealLogo) {
      setLogoError(t('faWorkbench:content.unavailable'))
      return
    }
    setLogoError(null)
    setLogoBusy(true)
    try {
      const outcome = await files.pickAndImport({ roomId: deal.room_id, extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] })
      const picked = outcome.find((item) => item.fileId)
      if (!picked?.fileId) {
        const skipped = outcome.find((item) => item.error ?? item.skippedReason)
        if (skipped) setLogoError(skipped.error ?? String(skipped.skippedReason))
        return
      }
      const result = await sync.replaceDealLogo(deal.id, picked.fileId)
      onLogoApplied?.(result.objectKey)
    } catch (err: unknown) {
      setLogoError(err instanceof Error ? err.message : String(err))
    } finally {
      setLogoBusy(false)
    }
  }

  return (
    <section className="fa-cx fa-doc-hero" aria-label={t('faWorkbench:prof.blurb')}>
      <div className="fa-doc-hero-top">
        <button
          type="button"
          className="fa-doc-hero-logo"
          title={t('faWorkbench:prof.logoChange')}
          aria-label={t('faWorkbench:prof.logoChange')}
          disabled={logoBusy}
          onClick={() => { void changeLogo() }}
        >
          <FaFace who={{ roomId: deal.room_id, name: deal.short_name, logo: faLogoUrl(deal.logo_url) }} mood="calm" />
          <span className="fa-doc-hero-logo-mask" aria-hidden="true">
            {logoBusy ? '…' : t('faWorkbench:res.edit')}
          </span>
        </button>

        <div className="fa-doc-hero-meta">
          <div className="fa-doc-hero-chips">
            <span className="fa-doc-chip fa-doc-chip-code">
              <FaInline
                label={t('faWorkbench:prof.code')}
                value={deal.project_code ?? ''}
                display={deal.project_code || t('faWorkbench:prof.code')}
                onSave={(value) => { onSave({ project_code: value || null }) }}
              />
            </span>
            <span className="fa-doc-chip fa-doc-chip-live">
              <FaInline
                label={t('faWorkbench:prof.round')}
                value={deal.funding_round ?? ''}
                display={deal.funding_round || t('faWorkbench:prof.round')}
                kind="select"
                options={['', ...roundOptions]}
                onSave={(value) => { onSave({ funding_round: value || null }) }}
              />
            </span>
            {deal.is_exclusive ? (
              <span className="fa-doc-chip">{t('faWorkbench:prof.exclusive')}</span>
            ) : null}
            {deal.funding_amount ? (
              <span className="fa-doc-chip">{deal.funding_amount}</span>
            ) : null}
          </div>

          <div className="fa-doc-hero-blurb">
            <FaInline
              label={t('faWorkbench:prof.blurb')}
              value={deal.highlights ?? ''}
              onSave={(value) => { onSave({ highlights: value || null }) }}
            />
          </div>
        </div>
      </div>

      <div className="fa-doc-kpis num-tabular">
        <div className="fa-doc-kpi">
          <span className="fa-doc-kpi-k">{t('faWorkbench:res.askFund')}</span>
          <span className="fa-doc-kpi-v">{ask ?? '—'}</span>
          <span className="fa-doc-kpi-sub">
            <FaInline
              label={t('faWorkbench:prof.fundingAmount')}
              value={deal.funding_amount ?? ''}
              display={deal.funding_amount || t('faWorkbench:prof.fundingAmount')}
              onSave={(value) => { onSave({ funding_amount: value || null }) }}
            />
          </span>
        </div>

        <div className="fa-doc-kpi">
          <span className="fa-doc-kpi-k">{t('faWorkbench:res.closed')}</span>
          <span className="fa-doc-kpi-v">{closings.length ? wan(invested) : '—'}</span>
          <span className="fa-doc-kpi-sub">
            {progressPct !== null ? (
              <>
                <span>{progressPct}%</span>
                <span className="fa-doc-kpi-bar" aria-hidden="true"><i style={{ width: `${progressPct}%` }} /></span>
              </>
            ) : (
              <span>{t('faWorkbench:res.closingCount', { n: closings.length })}</span>
            )}
          </span>
        </div>

        <div className="fa-doc-kpi">
          <span className="fa-doc-kpi-k">
            {rate === null ? t('faWorkbench:res.fee') : t('faWorkbench:res.feeRate', { rate: String(Number((rate * 100).toFixed(2))) })}
          </span>
          <span className="fa-doc-kpi-v is-accent">{closings.length ? wan(fee) : '—'}</span>
          <span className="fa-doc-kpi-sub">{deal.fa_fee_rate || '—'}</span>
        </div>

        <div className="fa-doc-kpi">
          <span className="fa-doc-kpi-k">{t('faWorkbench:res.expiry')}</span>
          <span className="fa-doc-kpi-v">{deal.fa_expiry_date ?? '—'}</span>
          <span className="fa-doc-kpi-sub">
            {remainingDays !== null
              ? (remainingDays >= 0 ? `${remainingDays}d` : `${Math.abs(remainingDays)}d`)
              : (deal.fa_signing_date ?? '—')}
          </span>
        </div>
      </div>

      {error || logoError || closings.length === 0 ? (
        <div className="fa-doc-hero-foot">
          {error ? <FaCxError>{error}</FaCxError> : null}
          {logoError ? <FaCxError>{logoError}</FaCxError> : null}
          {closings.length === 0 ? <FaCxSub>{t('faWorkbench:res.noClosing')}</FaCxSub> : null}
        </div>
      ) : null}
    </section>
  )
}
