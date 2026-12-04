import type { AppLocale, Translate } from '@/i18n/LocaleContext'

export function faTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function faErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validDate(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

// 日期格式器造一次很慢（一次几十微秒），清单里一行要造两三次。同一种写法只造一次，以后拿来用。
const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(key: string, make: () => Intl.DateTimeFormat): Intl.DateTimeFormat {
  let found = formatters.get(key)
  if (!found) {
    found = make()
    formatters.set(key, found)
  }
  return found
}

/** 时刻：10:00。 */
export function faClock(iso: string | null | undefined, locale: AppLocale): string {
  const date = validDate(iso)
  if (!date) return ''
  return formatter(`clock|${locale}`, () => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false })).format(date)
}

/** 一天内的时段：10:00–10:45。 */
export function faTimeRange(startIso: string, endIso: string | null, locale: AppLocale): string {
  const end = faClock(endIso, locale)
  return end ? `${faClock(startIso, locale)}–${end}` : faClock(startIso, locale)
}

function localDayKey(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth())}-${String(date.getDate())}`
}

/** 月日：11-25；不是今年时带年份：2025-12-31。 */
export function faMonthDay(iso: string | null | undefined, now = new Date()): string {
  const date = validDate(iso)
  if (!date) return ''
  const withYear = date.getFullYear() !== now.getFullYear()
  const parts = formatter(withYear ? 'monthDay|year' : 'monthDay', () => new Intl.DateTimeFormat('en-US', {
    ...(withYear ? { year: 'numeric' as const } : {}),
    month: '2-digit',
    day: '2-digit',
  })).formatToParts(date)
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ''
  return [pick('year'), pick('month'), pick('day')].filter(Boolean).join('-')
}

/** 月日加时刻：11-25 10:45。 */
export function faMonthDayTime(iso: string | null | undefined, locale: AppLocale, now = new Date()): string {
  const clock = faClock(iso, locale)
  return clock ? `${faMonthDay(iso, now)} ${clock}` : faMonthDay(iso, now)
}

export type FaDayBucket = 'today' | 'yesterday' | 'earlier'

export function faDayBucket(iso: string, now = new Date()): FaDayBucket {
  const date = validDate(iso)
  if (!date) return 'earlier'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const key = localDayKey(date)
  if (key === localDayKey(now)) return 'today'
  if (key === localDayKey(yesterday)) return 'yesterday'
  return 'earlier'
}

function trimmed(value: number, locale: AppLocale): string {
  return value.toLocaleString(locale, { maximumFractionDigits: 1 })
}

/**
 * 金额的数值部分，全界面同一种写法：中文按“万 / 亿”缩写（2 亿、8,000 万、1,234），英文按千分位。
 * 单位另写在列标题或标签上一次，不跟在每个数后面。不是数时返回 null。
 */
function condensed(amount: number | null | undefined, locale: AppLocale): string | null {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return null
  const abs = Math.abs(amount)
  if (locale === 'zh-CN' && abs >= 1e8) return trimmed(amount / 1e8, locale)
  if (locale === 'zh-CN' && abs >= 1e4) return trimmed(amount / 1e4, locale)
  return amount.toLocaleString(locale)
}

/** 这个数按缩写以后用的量级单位：亿、万，或者空串。英文不分档。 */
function amountUnit(amount: number, locale: AppLocale, t: Translate): string {
  if (locale !== 'zh-CN') return ''
  const abs = Math.abs(amount)
  if (abs >= 1e8) return t('faWorkbench:money.hundredMillionUnit')
  if (abs >= 1e4) return t('faWorkbench:money.tenThousandUnit')
  return ''
}

/** 金额：2亿元、8,000万元；中文单位直接跟在后面，字母开头的币种或单位前留一个空格。 */
export function faMoney(
  amount: number | null | undefined,
  unit: string | null | undefined,
  locale: AppLocale,
  t: Translate,
): string | null {
  const text = condensed(amount, locale)
  if (text === null) return null
  return withUnit(text, `${amountUnit(amount as number, locale, t)}${unit ?? ''}`)
}

/** 单位直接跟在数字后面：中文单位不留空格，字母开头的币种或单位前留一个空格。 */
function withUnit(text: string, unit: string | null | undefined): string {
  if (!unit) return text
  return /^[A-Za-z]/.test(unit) ? `${text} ${unit}` : `${text}${unit}`
}

/** 金额的数值部分，全界面同一种写法（写单元格式）。单位另写在列标题或标签上一次。 */
export function faNumber(amount: number | null | undefined, locale: AppLocale): string {
  return condensed(amount, locale) ?? '—'
}

/** 各个数按自己的量级带单位（表格里一列数大小差得多时用）：1,500万、8,000万、1亿。 */
export function faNumberUnit(amount: number | null | undefined, locale: AppLocale, t: Translate): string {
  const text = condensed(amount, locale)
  if (text === null) return '—'
  return withUnit(text, amountUnit(amount as number, locale, t))
}

/**
 * 金额区间：500 – 1,000万元、500万元 – 2亿元。
 * 两头按各自的量级缩写；量级一样时只在右头写一次单位，量级不同时两头各写。
 */
export function faMoneyRange(
  min: number | null | undefined,
  max: number | null | undefined,
  unit: string | null | undefined,
  locale: AppLocale,
  t: Translate,
): string | null {
  const ends = [min, max].filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value))
  if (!ends.length) return null
  if (ends.length === 1) return faMoney(ends[0], unit, locale, t)
  const left = condensed(min, locale)
  const right = faMoney(max, unit, locale, t)
  if (left === null || right === null) return null
  const sameScale = amountUnit(min as number, locale, t) === amountUnit(max as number, locale, t)
  return sameScale ? `${left} – ${right}` : `${faMoney(min, unit, locale, t)} – ${right}`
}
