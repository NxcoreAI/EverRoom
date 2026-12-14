/**
 * 资料页的“交割明细”：照原型（2026-12-04 用户给的 fa.html）。
 * 一行一家机构：投资人、类型、投资额、可收费投资额、费率、顾问费；金额都能在行里直接改，改了即存；
 * 底下是合计行，最右是“加一家”；表格下面一行四个关键日期。
 *
 * 和原来档案块里的写法相比：
 * - 金额按元记、显示成带千分位的数；费率按小数记，显示成百分数；
 * - 合计行右边有“加权”两个字说明费率那一格；
 * - 日期一行紧凑排，不各占一块。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealClosing } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import { FaConfirm, FaCxError, FaInline } from './atoms'
import { amountInput as amountOf, rateInput as rateOf, rowFee } from './DocumentSummaryBand'

export function ClosingSection({ project }: { project: FaListedProject }) {
  const { t, locale } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const [deleting, setDeleting] = useState<string | null>(null)
  const [invalid, setInvalid] = useState<{ topic: string; text: string } | null>(null)
  
  const deal = project.deal
  const closings = rows?.deal_closings.filter((row) => row.deal_id === project.dealId) ?? []
  const firmOf = (id: string): string => rows?.investment_firms.find((firm) => firm.id === id)?.org_name ?? '—'
  const sum = (key: 'investment_amount' | 'chargeable_amount'): number => closings.reduce((total, row) => total + Number(row[key] ?? 0), 0)
  const open = project.tracklog.filter((row) => !closings.some((closing) => closing.firm_id === row.firm_id))
  // 顾问费合计与加权费率，算法和摘要带共用一处（rowFee）：投资额 × 费率，可收费投资额不参与计算。
  const feeTotal = closings.reduce((total, row) => total + rowFee(row.investment_amount, row.fee_rate, deal.fa_fee_rate), 0)
  const investedTotal = sum('investment_amount')
  const weighted = investedTotal > 0 ? (feeTotal / investedTotal) * 100 : null

  const save = (row: FaDealClosing, fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deal_closings', row.id, fields as never)
    rowsApi.apply('deal_closings', saved)
  })
  const saveDeal = (fields: Record<string, unknown>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deals', deal.id, fields as never)
    rowsApi.apply('deals', saved)
  })
  const externalSources = ['投资人', '创始人', '其他']


  /** 保存一个金额格：不合法就停在这一格、给一句话，不存。 */
  const saveAmount = (row: FaDealClosing, key: 'investment_amount' | 'chargeable_amount', raw: string): boolean => {
    const value = amountOf(raw)
    if (value === null) {
      setInvalid({ topic: `${row.id}:${key}`, text: t('faWorkbench:closing.invalidAmount') })
      return false
    }
    setInvalid(null)
    // 一格按万元填，存的是元：500 就是 500 万元。
    void save(row, { [key]: Math.round(value * 10000) })
    return true
  }

  const saveRate = (row: FaDealClosing, raw: string): boolean => {
    const value = rateOf(raw)
    if (value === null) {
      setInvalid({ topic: `${row.id}:rate`, text: t('faWorkbench:closing.invalidRate') })
      return false
    }
    setInvalid(null)
    void save(row, { fee_rate: value })
    return true
  }

  const add = (firmId: string) => {
    void write.run(async (data, rowsApi) => {
      const saved = await data.create('deal_closings', {
        deal_id: project.dealId, firm_id: firmId, investor_type: t('faWorkbench:res.newShareholder'),
        investment_amount: 0, chargeable_amount: 0, fee_rate: 0,
      } as never)
      rowsApi.apply('deal_closings', saved)
      reload()
    })
  }

  const percent = (value: number): string => `${Number(value.toFixed(2))}%`
  // 元写成万元：最多两位小数（8,000 就是 8,000 万元；2,295.08 就是 2,295.08 万元）。
  const wan = (amount: number): string => Number((amount / 10000).toFixed(2)).toLocaleString(locale, { maximumFractionDigits: 2 })

  return (
    <section className="fa-cx fa-doc-sec" aria-label={t('faWorkbench:closing.title')}>
      <div className="fa-doc-head">
        <h2 className="fa-doc-title">
          {t('faWorkbench:closing.title')}
          <span className="fa-doc-count num-tabular">{t('faWorkbench:res.closingCount', { n: closings.length })}</span>
        </h2>
        {open.length ? (
          <label className="fa-doc-add">
            <select
              className="fa-doc-add-select" aria-label={t('faWorkbench:res.addClosing')} value=""
              onChange={(event) => { if (event.currentTarget.value) add(event.currentTarget.value) }}
            >
              <option value="">+ {t('faWorkbench:res.addClosing')}</option>
              {open.map((row) => <option key={row.id} value={row.firm_id} disabled={!row.firm_id}>{firmOf(row.firm_id)}</option>)}
            </select>
          </label>
        ) : null}
      </div>

      <div className="fa-doc-table num-tabular">
        <div className="fa-doc-tr fa-doc-th" aria-hidden="true">
          <span>{t('faWorkbench:closing.investor')}</span>
          <span>{t('faWorkbench:closing.type')}</span>
          <span className="fa-doc-num">{t('faWorkbench:closing.amountHead')}</span>
          <span className="fa-doc-num">{t('faWorkbench:closing.billableHead')}</span>
          <span className="fa-doc-num">{t('faWorkbench:res.rate')}</span>
          <span className="fa-doc-num">{t('faWorkbench:closing.feeHead')}</span>
          <span />
        </div>
        {closings.map((row) => (
          <div key={row.id} className="fa-doc-tr">
            <span className="fa-doc-firm">{firmOf(row.firm_id)}</span>
            <span className="fa-doc-type">{row.investor_type}</span>
            <span className="fa-doc-num">
              <FaInline
                label={t('faWorkbench:closing.amount')}
                value={String(row.investment_amount / 10000)}
                display={wan(row.investment_amount)}
                kind="number"
                invalid={invalid?.topic === `${row.id}:investment_amount`}
                onSave={(value) => saveAmount(row, 'investment_amount', value)}
              />
            </span>
            <span className="fa-doc-num">
              <FaInline
                label={t('faWorkbench:closing.billable')}
                value={String(row.chargeable_amount / 10000)}
                display={wan(row.chargeable_amount)}
                kind="number"
                invalid={invalid?.topic === `${row.id}:chargeable_amount`}
                onSave={(value) => saveAmount(row, 'chargeable_amount', value)}
              />
            </span>
            <span className="fa-doc-num">
              {/* 费率按百分数存（2 就是 2%），和线上系统、本机库里的记法一致；显示时带百分号。 */}
              <FaInline
                label={t('faWorkbench:closing.rate')}
                value={String(row.fee_rate)}
                display={percent(row.fee_rate)}
                kind="number"
                onSave={(value) => saveRate(row, value)}
              />
            </span>
            <span className="fa-doc-num fa-doc-fee">{wan(rowFee(row.investment_amount, row.fee_rate, deal.fa_fee_rate))}</span>
            <span>
              {deleting === row.id ? (
                <FaConfirm
                  text={t('faWorkbench:closing.deleteConfirm')}
                  onOk={() => {
                    void write.run(async (data, rowsApi) => { await data.remove('deal_closings', row.id); rowsApi.drop('deal_closings', row.id); reload() })
                    setDeleting(null)
                  }}
                  onCancel={() => { setDeleting(null) }}
                />
              ) : (
                <button type="button" className="fa-doc-textlink fa-doc-danger" onClick={() => { setDeleting(row.id) }}>{t('faWorkbench:closing.delete')}</button>
              )}
            </span>
          </div>
        ))}
        {closings.length ? (
          <div className="fa-doc-tr fa-doc-total">
            <span>{t('faWorkbench:closing.total')}</span>
            <span className="fa-doc-type">{t('faWorkbench:res.firmCount', { n: new Set(closings.map((row) => row.firm_id)).size })}</span>
            <span className="fa-doc-num">{wan(sum('investment_amount'))}</span>
            <span className="fa-doc-num">{wan(sum('chargeable_amount'))}</span>
            <span className="fa-doc-num fa-doc-type">{weighted === null ? '—' : `${t('faWorkbench:res.weighted')} ${percent(weighted)}`}</span>
            <span className="fa-doc-num fa-doc-fee">{wan(feeTotal)}</span>
            <span />
          </div>
        ) : null}
      </div>

      {/* 紧贴交割表下方的 FA 协议条款带（合并原 ProfileBlock 协议段，零重复字段，保留 fa-srch-at-agreement 定位钩子） */}
      <div className="fa-doc-terms fa-srch-at-agreement num-tabular">
        <div className="fa-doc-term">
          <span className="fa-doc-term-k">{t('faWorkbench:prof.startDate')}</span>
          <span className="fa-doc-term-v">
            <FaInline label={t('faWorkbench:prof.startDate')} value={deal.launch_date ?? ''} kind="date" onSave={(value) => { void saveDeal({ launch_date: value || null }) }} />
          </span>
        </div>
        <div className="fa-doc-term">
          <span className="fa-doc-term-k">{t('faWorkbench:res.signDate')}</span>
          <span className="fa-doc-term-v">
            <FaInline label={t('faWorkbench:res.signDate')} value={deal.fa_signing_date ?? ''} kind="date" onSave={(value) => { void saveDeal({ fa_signing_date: value || null }) }} />
          </span>
        </div>
        <div className="fa-doc-term">
          <span className="fa-doc-term-k">{t('faWorkbench:res.expiry')}</span>
          <span className="fa-doc-term-v">
            <FaInline label={t('faWorkbench:prof.expiry')} value={deal.fa_expiry_date ?? ''} kind="date" onSave={(value) => { void saveDeal({ fa_expiry_date: value || null }) }} />
          </span>
        </div>
        <div className="fa-doc-term">
          <span className="fa-doc-term-k">{t('faWorkbench:prof.exclusive')}</span>
          <span className="fa-doc-term-v">
            <FaInline
              label={t('faWorkbench:prof.exclusive')}
              value={deal.is_exclusive ? t('faWorkbench:prof.yes') : t('faWorkbench:prof.no')}
              kind="select"
              options={[t('faWorkbench:prof.yes'), t('faWorkbench:prof.no')]}
              onSave={(value) => { void saveDeal({ is_exclusive: value === t('faWorkbench:prof.yes') }) }}
            />
          </span>
        </div>
        <div className="fa-doc-term">
          <span className="fa-doc-term-k">{t('faWorkbench:prof.feeRate')}</span>
          <span className="fa-doc-term-v">
            <FaInline label={t('faWorkbench:prof.feeRate')} value={deal.fa_fee_rate} onSave={(value) => { void saveDeal({ fa_fee_rate: value }) }} />
          </span>
        </div>
        <div className="fa-doc-term">
          <span className="fa-doc-term-k">{t('faWorkbench:res.external')}</span>
          <span className="fa-doc-term-v">
            <FaInline
              label={t('faWorkbench:prof.external')}
              value={deal.external_source_type}
              kind="select"
              options={['', ...externalSources]}
              onSave={(value) => { void saveDeal({ external_source_type: value }) }}
            />
          </span>
        </div>
      </div>
      {invalid ? <div className="fa-doc-body"><FaCxError>{invalid.text}</FaCxError></div> : null}
      {write.error ? <div className="fa-doc-body"><FaCxError>{write.error.message}</FaCxError></div> : null}
    </section>
  )
}