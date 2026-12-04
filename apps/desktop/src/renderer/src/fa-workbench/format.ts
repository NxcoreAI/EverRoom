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

/** 金额：2 亿 CNY、8,000 万、5,000 万元；中文单位直接跟在后面，字母开头的币种或单位前留一个空格。 */
export function faMoney(
  amount: number | null | undefined,
  unit: string | null | undefined,
  locale: AppLocale,
  t: Translate,
): string | null {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return null
  const abs = Math.abs(amount)
  // 单位里已经带万或亿（万元、亿元）时，数值本身就是按这个单位记的，不再缩写。
  const prescaled = unit !== null && unit !== undefined && /[万亿]/.test(unit)
  let text: string
  if (!prescaled && locale === 'zh-CN' && abs >= 1e8) text = t('faWorkbench:money.hundredMillion', { n: trimmed(amount / 1e8, locale) })
  else if (!prescaled && locale === 'zh-CN' && abs >= 1e4) text = t('faWorkbench:money.tenThousand', { n: trimmed(amount / 1e4, locale) })
  else text = amount.toLocaleString(locale, !prescaled && abs >= 1e4 ? { notation: 'compact', maximumFractionDigits: 1 } : undefined)
  if (!unit) return text
  return /^[A-Za-z]/.test(unit) ? `${text} ${unit}` : `${text}${unit}`
}

/** 金额区间：0.1 亿 – 0.2 亿元、500 万 – 1,000 万元。两头单位一样时只在右头写单位；有一头没填时直接写那一头。 */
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
  const suffix = unit ? (/^[A-Za-z]/.test(unit) ? ` ${unit}` : unit) : ''
  // 两头缩写以后单位一样（0.1 亿、0.2 亿）就只留右头那一个，左头的单位去掉。
  const left = faMoney(min, unit, locale, t)
  const right = faMoney(max, unit, locale, t)
  if (!left || !right) return null
  const leftBare = suffix && left.endsWith(suffix) ? left.slice(0, -suffix.length) : left
  return `${leftBare} – ${right}`
}
