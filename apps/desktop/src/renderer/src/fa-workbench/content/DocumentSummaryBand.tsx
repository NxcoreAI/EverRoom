/**
 * 资料页最上面的一条：左边一句话简介，右边三个钱数（预计融资、已交割总额、顾问费）。
 * 照原型（2026-12-04 用户给的 fa.html）的“一句话简介 + 核心财务锚点”。
 *
 * 三个数都从已有的数据算，不另存：
 * - 预计融资读项目的两个数（和档案里同一处来源）。接口上都是元：旧库把预计融资记成万元，网关读出时按登记表换算；
 * - 已交割总额读交割明细里“投资额”的和；
 * - 顾问费按已交割总额乘协议里的费率算，费率没填时按交割明细自己的费率。
 * 一句话简介在行里直接改。
 *
 * 金额单位只有一处真源：网关的 modules/fa-data/money.ts（interface 上一律是元）。
 */
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDeal, FaDealClosing } from '../../../../shared/fa-data'
import { faMoneyRange } from '../format'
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

export function ProjectSummaryBand({
  deal,
  closings,
  error,
  onSave,
}: {
  deal: FaDeal
  closings: ReadonlyArray<FaDealClosing>
  error: string | null
  onSave: (fields: Record<string, unknown>) => void
}) {
  const { t, locale } = useLocale()
  // 接口上的金额一律是元（网关读出时按登记表把万元列换成了元）。
  // 三个数同一套写法：按万元写，单位挂在标签上（预计融资的标签不挂，区间自己带“万 / 亿”）。
  const wan = (amount: number): string => Number((amount / 10000).toFixed(2)).toLocaleString(locale, { maximumFractionDigits: 2 })
  const ask = faMoneyRange(deal.estimated_funding_min, deal.estimated_funding_max, '元', locale, t)
  const { invested, fee } = closingTotals(closings, deal.fa_fee_rate)
  const rate = feeRateOf(deal.fa_fee_rate)
  return (
    <div className="fa-doc-sum">
      <div className="fa-doc-sum-main">
        <span className="fa-doc-sum-k">{t('faWorkbench:prof.blurb')}</span>
        <span className="fa-doc-sum-blurb">
          <FaInline
            label={t('faWorkbench:prof.blurb')}
            value={deal.highlights ?? ''}
            onSave={(value) => { onSave({ highlights: value || null }) }}
          />
        </span>
      </div>
      <div className="fa-doc-sum-nums num-tabular">
        <div>
          <span className="fa-doc-sum-nk">{t('faWorkbench:res.askFund')}</span>
          <span className="fa-doc-sum-nv">{ask ?? '—'}</span>
        </div>
        <span className="fa-doc-sum-sep" aria-hidden="true" />
        <div>
          <span className="fa-doc-sum-nk">{t('faWorkbench:res.closed')}</span>
          <span className="fa-doc-sum-nv">{closings.length ? wan(invested) : '—'}</span>
        </div>
        <span className="fa-doc-sum-sep" aria-hidden="true" />
        <div>
          <span className="fa-doc-sum-nk">{rate === null ? t('faWorkbench:res.fee') : t('faWorkbench:res.feeRate', { rate: String(Number((rate * 100).toFixed(2))) })}</span>
          <span className="fa-doc-sum-nv fa-doc-sum-accent">{closings.length ? wan(fee) : '—'}</span>
        </div>
      </div>
      {error ? <FaCxError>{error}</FaCxError> : null}
      {closings.length === 0 ? <p className="fa-doc-sum-note"><FaCxSub>{t('faWorkbench:res.noClosing')}</FaCxSub></p> : null}
    </div>
  )
}