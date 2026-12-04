import { describe, expect, it } from 'vitest'

import { faInitials, faLogoUrl } from '../src/renderer/src/fa-workbench/roster'
import { faClock, faDayBucket, faMoney, faMoneyRange, faMonthDay, faMonthDayTime, faNumber, faNumberUnit, faTimeRange } from '../src/renderer/src/fa-workbench/format'
import { translate } from '../src/renderer/src/i18n/LocaleContext'

// 固定"现在"：2026-11-26 10:30（本机时区），所有判断都按本地日历日。
const NOW = new Date(2026, 10, 26, 10, 30, 0)
const local = (day: number, hour = 9, minute = 0) => new Date(2026, 10, day, hour, minute).toISOString()
const t = (message: string, values?: Record<string, string | number>) => translate('zh-CN', message, values)

describe('FA 工作台：时间格式', () => {
  it('按本地日历日分成今天、昨天、更早', () => {
    expect(faDayBucket(local(26, 0, 0), NOW)).toBe('today')
    expect(faDayBucket(local(26, 23, 59), NOW)).toBe('today')
    expect(faDayBucket(local(25, 23, 59), NOW)).toBe('yesterday')
    expect(faDayBucket(local(24, 23, 59), NOW)).toBe('earlier')
    expect(faDayBucket('不是时间', NOW)).toBe('earlier')
  })

  it('时刻是 24 小时制；跨日 UTC 时间先换算成本地时间', () => {
    expect(faClock(local(26, 9, 5), 'zh-CN')).toBe('09:05')
    expect(faClock(null, 'zh-CN')).toBe('')
    expect(faTimeRange(local(26, 10), local(26, 10, 45), 'zh-CN')).toBe('10:00–10:45')
    expect(faTimeRange(local(26, 14), null, 'zh-CN')).toBe('14:00')
  })

  it('月日：今年只给月日，不是今年带年份，无法解析给空串', () => {
    expect(faMonthDay(local(26, 16, 14), NOW)).toBe('11-26')
    expect(faMonthDay(new Date(2025, 11, 31).toISOString(), NOW)).toBe('2025-12-31')
    expect(faMonthDay('x', NOW)).toBe('')
    expect(faMonthDayTime(local(26, 16, 14), 'zh-CN', NOW)).toBe('11-26 16:14')
  })
})

describe('FA 工作台：金额格式', () => {
  it('中文按亿、万缩写；单位跟在数字后面，字母开头的币种前留空格', () => {
    expect(faMoney(200_000_000, 'CNY', 'zh-CN', t)).toBe('2亿CNY')
    expect(faMoney(80_000_000, null, 'zh-CN', t)).toBe('8,000万')
    expect(faMoney(2_000_000_000, '元', 'zh-CN', t)).toBe('20亿元')
    expect(faMoney(10_000_000, '元', 'zh-CN', t)).toBe('1,000万元')
    expect(faMoney(1500, 'USD', 'zh-CN', t)).toBe('1,500 USD')
  })

  it('万元已写进单位时，数值本身按万元记，不再按万、亿缩写', () => {
    expect(faMoney(3000, '万元', 'zh-CN', t)).toBe('3,000万元')
    expect(faMoney(5000, '万元', 'zh-CN', t)).toBe('5,000万元')
  })

  it('单元格式只给数字，单位由列标题写一次', () => {
    expect(faNumber(10_000_000, 'zh-CN')).toBe('1,000')
    expect(faNumber(80_000_000, 'zh-CN')).toBe('8,000')
    expect(faNumber(1_234, 'zh-CN')).toBe('1,234')
    expect(faNumber(null, 'zh-CN')).toBe('—')
  })

  it('同一列数大小差得多时，各按自己的量级带单位', () => {
    expect(faNumberUnit(15_000_000, 'zh-CN', t)).toBe('1,500万')
    expect(faNumberUnit(80_000_000, 'zh-CN', t)).toBe('8,000万')
    expect(faNumberUnit(100_000_000, 'zh-CN', t)).toBe('1亿')
    expect(faNumberUnit(1_234, 'zh-CN', t)).toBe('1,234')
  })

  it('金额区间：两头量级一样时只在右头写单位，不一样时两头各写', () => {
    expect(faMoneyRange(5_000_000, 10_000_000, '元', 'zh-CN', t)).toBe('500 – 1,000万元')
    expect(faMoneyRange(10_000_000, 20_000_000, '元', 'zh-CN', t)).toBe('1,000 – 2,000万元')
    expect(faMoneyRange(5_000_000, 200_000_000, '元', 'zh-CN', t)).toBe('500万元 – 2亿元')
    expect(faMoneyRange(10_000_000, null, '元', 'zh-CN', t)).toBe('1,000万元')
    expect(faMoneyRange(null, null, '元', 'zh-CN', t)).toBeNull()
  })

  it('没有金额或不是有限数时返回 null，界面不显示这一行', () => {
    expect(faMoney(null, 'CNY', 'zh-CN', t)).toBeNull()
    expect(faMoney(Number.NaN, 'CNY', 'zh-CN', t)).toBeNull()
  })

  it('英文用紧凑写法', () => {
    const en = (message: string, values?: Record<string, string | number>) => translate('en-US', message, values)
    expect(faMoney(200_000_000, 'CNY', 'en-US', en)).toBe('200,000,000 CNY')
  })
})

describe('FA 工作台：项目头像', () => {
  it('没有 logo 的项目用名字的缩写：中文取前两个字，英文取词首，空名字给问号', () => {
    expect(faInitials('星析科技')).toBe('星析')
    expect(faInitials('Pavo 适境创新')).toBe('P适')
    expect(faInitials('Cyplore')).toBe('CY')
    expect(faInitials('   ')).toBe('?')
  })

  it('logo 是完整的网址、本地文件库的条目或云端对象路径才能当头像；旧系统的相对路径按没有头像处理', () => {
    expect(faLogoUrl('https://example.com/logo.png')).toBe('https://example.com/logo.png')
    expect(faLogoUrl('data:image/png;base64,abc')).toBe('data:image/png;base64,abc')
    expect(faLogoUrl('file-0123456789ab')).toBe('file-0123456789ab')
    expect(faLogoUrl('fa-deal-files/t/logos/d/1.png')).toBe('fa-deal-files/t/logos/d/1.png')
    expect(faLogoUrl('logos/abc/123.png')).toBeNull()
    expect(faLogoUrl('')).toBeNull()
    expect(faLogoUrl(null)).toBeNull()
  })
})
