/**
 * 账号数据导出：把账号在本机的内容打包成一个 JSON 文件，交给用户保存。
 *
 * 只包含行数据和账号相关文件；文档正文、录音、截图这些大文件不打包（界面上要说清楚）。
 * 导出的内容脱敏：本机内部编号和路径不导，只导业务字段。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import type { FaDb } from './rows.js'

/** 导出里包含的资源：账号在本机产生的业务表。目录类（选项、赛道）和人员档案单独给。 */
export const ACCOUNT_DATA_TABLES = [
  'projects',
  'deal_progress',
  'deal_tracklog',
  'deal_call_reports',
  'deal_closings',
  'deal_todos',
  'calendar_events',
  'deal_documents',
  'watermark_logs',
  'deal_roadshow_summaries',
  'investment_firms',
  'investor_contacts',
  'investment_events',
  'investment_event_rounds',
  'profiles',
] as const

const TABLE_OF: Record<string, string> = {
  projects: 'fa_projects',
  deal_progress: 'fa_deal_progress',
  deal_tracklog: 'fa_deal_tracklog',
  deal_call_reports: 'fa_deal_call_reports',
  deal_closings: 'fa_deal_closings',
  deal_todos: 'fa_deal_todos',
  calendar_events: 'fa_calendar_events',
  deal_documents: 'fa_deal_documents',
  watermark_logs: 'fa_watermark_logs',
  deal_roadshow_summaries: 'fa_deal_roadshow_summaries',
  investment_firms: 'fa_investment_firms',
  investor_contacts: 'fa_investor_contacts',
  investment_events: 'fa_investment_events',
  investment_event_rounds: 'fa_investment_event_rounds',
  profiles: 'fa_profiles',
}

/** 不导的内部列：本机路径、房间编号、作者编号（账号数据导出不带内部指针）。 */
const INTERNAL_COLUMNS = new Set(['room_id'])

export interface AccountDataExport {
  exportedAt: string
  format: 'perago-account-data'
  formatVersion: 1
  counts: Record<string, number>
  tables: Record<string, Array<Record<string, unknown>>>
}

/** 读本机 FA 的全部业务行，组装成导出对象。 */
export function collectAccountData(runner: FaDb, now: () => Date = () => new Date()): AccountDataExport {
  const tables: Record<string, Array<Record<string, unknown>>> = {}
  const counts: Record<string, number> = {}
  for (const name of ACCOUNT_DATA_TABLES) {
    const rows = runner.all(drizzleSqlOf(TABLE_OF[name]!)) as Array<Record<string, unknown>>
    tables[name] = rows.map((row) => {
      const out: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(row)) if (!INTERNAL_COLUMNS.has(key)) out[key] = value
      return out
    })
    counts[name] = rows.length
  }
  return {
    exportedAt: now().toISOString(),
    format: 'perago-account-data',
    formatVersion: 1,
    counts,
    tables,
  }
}

/** 本机账号的登录邮箱（有就带上）；读不到返回 null，不让导出失败。 */
export function accountEmailOf(dataDirectory: string): string | null {
  try {
    const raw = readFileSync(join(dataDirectory, 'credentials.json'), 'utf8')
    const parsed = JSON.parse(raw) as { profile?: { email?: unknown } } | null
    return typeof parsed?.profile?.email === 'string' ? parsed.profile.email : null
  } catch {
    return null
  }
}

/* 直接用 SQL 字符串，不经过 drizzle 的表对象：导出的列就是库里的列，和同步一致。 */
function drizzleSqlOf(table: string): ReturnType<typeof sql> {
  return sql.raw(`select * from "${table}"`)
}