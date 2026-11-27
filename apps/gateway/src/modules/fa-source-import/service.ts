/**
 * 数据迁移：把线上 FA 库的备份导进本地。
 *
 * 放在设置页里，选一份备份，先看清里面有什么，再决定导哪些表。导入以后：
 * 1. 每个项目、机构、投资人各建一个房间（旧侧栏看的是房间和旧模型的两张表）。
 * 2. 镜像表逐行写进去。旧编号照用，所以再导一次不会多出两份。
 * 3. 旧模型的两张表（fa_deals、fa_engagements）各补一行，旧侧栏、对话区和机构页照常能读。
 * 4. 按线上版的触发器补两件规则会自动做的事：分发过了的打勾、排了路演或访谈的跟进状态往前走。
 *
 * 已经在库里的项目、机构、投资人不再动镜像表里的行；只补缺的。
 */
import { statSync } from "node:fs";
import { basename } from "node:path";
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { ensureFaPresets } from "../fa-data/options.js";
import { insertRow, updateRow, type FaDb } from "../fa-data/rows.js";
import { resourceOf } from "../fa-data/resources.js";
import { readBackup, type DumpTable } from "./dump.js";

/** 导入认的表。顺序就是写入的顺序：主表在前。 */
const IMPORT_ORDER = [
  "deals",
  "deal_progress",
  "deal_call_reports",
  "deal_closings",
  "deal_todos",
  "calendar_events",
  "deal_documents",
  "watermark_logs",
  "deal_roadshow_summaries",
  "investment_firms",
  "investor_contacts",
  "investment_events",
  "investment_event_rounds",
  "custom_options",
  "track_categories",
  "profiles",
] as const

type ImportName = (typeof IMPORT_ORDER)[number]

/** 预览里每张表的行数和能不能导。 */
export interface ImportTablePreview {
  name: string
  rows: number
  /** 有数据、要导的。 */
  importable: boolean
  /** 不导的原因。 */
  note?: string
}

export interface ImportPreview {
  tables: ImportTablePreview[]
  /** 备份里的表一个都不认识时给一句为什么。 */
  problem?: string
}

export interface ImportResult {
  projects: number
  firms: number
  contacts: number
  progress: number
  tracklog: number
  todos: number
  events: number
  documents: number
  watermarkLogs: number
  summaries: number
  callReports: number
  closings: number
  options: number
  tracks: number
  investmentEvents: number
  investmentEventRounds: number
  profiles: number
  /** 跳过的行和原因。 */
  skipped: string[]
}

/** 线上库的八种状态；旧写法"拟接触""已接触"并入线索。 */
const STATUS_MAP: Record<string, string> = {
  拟接触: "Leads", 已接触: "Leads", Leads: "Leads", Pitch: "Pitch", 执行中: "执行中", Follow: "Follow",
  Hold: "Hold", 已交割: "已交割", Lose: "Lose", Pass: "Pass",
}

/** 线上库里带客户机构名的会议类型，本地存中性的叫法（和选项表的预置一致）。 */
const MEETING_TYPE_MAP: Record<string, string> = {
  谦恒约见公司: "投资人约见公司",
  谦恒约见投资人: "本机构约见投资人",
}

/** 线上库里带客户机构名的工作项，本地存中性的叫法。 */
const PHASE_MAP: Record<string, string> = {
  谦恒管理层访谈: "管理层访谈",
}

/** 旧模型的十五环节里，每种状态对应的起点。只是让旧侧栏显示得像样，新内容区不读它。 */
const STATUS_STEP: Record<string, number> = { Leads: 1, Pitch: 3, 执行中: 8, Follow: 11, Hold: 6, 已交割: 19, Lose: 11, Pass: 2 }

/** 线上库的分发记录只给这几种文件打勾。 */
const SENT_TICK: Record<string, string> = { teaser: "teaser_sent", bp: "bp_sent" }

/** 导入时用的表名，和接口上的资源名不一定一样（deals 在本地是 fa_projects）。 */
const TABLE_OF: Record<ImportName, string> = {
  deals: "fa_projects", deal_progress: "fa_deal_progress", deal_call_reports: "fa_deal_call_reports",
  deal_closings: "fa_deal_closings", deal_todos: "fa_deal_todos", calendar_events: "fa_calendar_events",
  deal_documents: "fa_deal_documents", watermark_logs: "fa_watermark_logs", deal_roadshow_summaries: "fa_deal_roadshow_summaries",
  investment_firms: "fa_investment_firms", investor_contacts: "fa_investor_contacts",
  investment_events: "fa_investment_events", investment_event_rounds: "fa_investment_event_rounds",
  custom_options: "fa_custom_options",
  track_categories: "fa_track_categories", profiles: "fa_profiles",
}

const asText = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const asTrim = (value: unknown): string => (value === null || value === undefined ? "" : String(value))
const asDate = (value: unknown): string | null => {
  const text = asText(value)
  if (!text) return null
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}
const asDay = (value: unknown): string | null => {
  const text = asText(value)
  return text ? text.slice(0, 10) : null
}
const asBool = (value: unknown): boolean => value === true || value === "true" || value === "t" || value === 1
const asList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String).filter(Boolean)
  const text = asText(value) ?? ""
  if (!text) return []
  try {
    const parsed = JSON.parse(text) as unknown
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean)
  } catch {
    // 不是 JSON 就按 PostgreSQL 的数组写法解：{a,b}
  }
  return text.replace(/^\{|\}$/gu, "").split(",").map((item) => item.trim().replace(/^"|"$/gu, "")).filter(Boolean)
}
const asJson = (value: unknown): unknown => {
  if (value === null || value === undefined) return null
  if (typeof value === "object") return value
  const text = String(value)
  if (!text) return null
  try { return JSON.parse(text) as unknown } catch { return null }
}
function rowGetter(table: DumpTable) {
  const index = new Map(table.columns.map((column, at) => [column.toLowerCase(), at]))
  return (row: unknown[], name: string): unknown => {
    const at = index.get(name.toLowerCase())
    return at === undefined ? null : row[at] ?? null
  }
}

/** 预览：哪几张表有数据、导几张。 */
export function previewContents(tables: Map<string, DumpTable>): ImportPreview {
  const preview: ImportTablePreview[] = IMPORT_ORDER.map((name) => {
    const table = tables.get(name)
    return table
      ? { name, rows: table.rows.length, importable: true }
      : { name, rows: 0, importable: false, note: "备份里没有这张表" }
  })
  const extra = [...tables.keys()].filter((name) => !(IMPORT_ORDER as readonly string[]).includes(name))
  const extraRows = extra.reduce((sum, name) => sum + (tables.get(name)?.rows.length ?? 0), 0)
  if (extra.length) preview.push({ name: `另外 ${String(extra.length)} 张表（线上库的账号、存储等）`, rows: extraRows, importable: false, note: "本地没有对应，不导" })
  return IMPORT_ORDER.every((name) => !tables.has(name))
    ? { tables: preview, problem: "备份里没有 FA 的表。导出时请选 public 下面的 FA 表。" }
    : { tables: preview }
}

export class FaSourceImportService {
  constructor(
    private readonly db: GatewayDatabase,
    /** 同一个数据库文件上的连接，用来开事务。 */
    private readonly sqlite: { transaction: (work: () => void) => unknown },
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** 在同一个事务里跑一段：中间出错整段回滚。 */
  private inTransaction(work: () => void): void {
    // better-sqlite3 的 transaction(fn) 返回一个包装好的函数，调用它才会真的跑。
    const wrap = this.sqlite.transaction as unknown as (run: () => void) => () => void
    wrap.call(this.sqlite, work)()
  }

  async preview(file: string): Promise<ImportPreview> {
    return previewContents((await readBackup(file)).tables)
  }

  /** 导入。已有的项目、机构、投资人不动；其余的表只补缺的行。 */
  async run(file: string): Promise<ImportResult> {
    const filePath = file
    const { tables } = await readBackup(file)
    const dumped = new Set(tables.keys())
    const result: ImportResult = {
      projects: 0, firms: 0, contacts: 0, progress: 0, tracklog: 0, todos: 0, events: 0, documents: 0,
      watermarkLogs: 0, summaries: 0, callReports: 0, closings: 0, investmentEvents: 0, investmentEventRounds: 0, options: 0, tracks: 0, profiles: 0, skipped: [],
    }
    const now = this.now()
    const iso = now.toISOString()
    const runner = this.db as unknown as FaDb

    this.inTransaction(() => {
      const db = this.db
      void 0

      // 1. 补上预置；线上库那边多出来的选项也一起收下。
      ensureFaPresets(runner, now)
      if (tables.has("custom_options")) {
        const table = tables.get("custom_options")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const category = asTrim(get(row, "category"))
          const label = asTrim(get(row, "label"))
          if (!category || !label) continue
          const has = db.get(sql`select id from fa_custom_options where category = ${category} and label = ${label}`)
          if (has) continue
          insertRow(runner, resourceOf("custom_options"), {
            id: asText(get(row, "id")) ?? crypto.randomUUID(), category, label,
            sort_order: Number(get(row, "sort_order") ?? 0) || 0, created_at: asDate(get(row, "created_at")) ?? iso,
          })
          result.options += 1
        }
      }

      // 2. 同事：把线上库的人接到本地用户上。第一个同事就是本地当前用户。
      const actor = this.localUserId(db, runner, iso)
      if (tables.has("profiles")) {
        const table = tables.get("profiles")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          if (!id) continue
          // 线上版各处引用的是登录账号的编号（user_id），不是人员表这一行的编号。
          const userId = asText(get(row, "user_id")) || id
          const chinese = asTrim(get(row, "chinese_name"))
          const english = asTrim(get(row, "english_name"))
          const title = asTrim(get(row, "title"))
          const existing = db.get(sql`select * from fa_profiles where id = ${id}`) as
            | { user_id: string; chinese_name: string; english_name: string; title: string }
            | undefined
          if (existing) {
            // 已经在库里的：补上账号编号、姓名和职级。上次导进来时 user_id 记成了人员表编号，重导一次才修得好。
            if (existing.user_id === userId && existing.chinese_name === chinese && existing.english_name === english && existing.title === title) continue
            updateRow(runner, resourceOf("profiles"), id, { user_id: userId, chinese_name: chinese, english_name: english, title, updated_at: iso })
            result.profiles += 1
            continue
          }
          // 没填姓名的也导：别处的记录引用了这个人时，界面上会显示职级或“成员”，不会露编号。
          insertRow(runner, resourceOf("profiles"), {
            id, user_id: userId, chinese_name: chinese, english_name: english, title,
            joined_at: asDay(get(row, "joined_at")), created_at: asDate(get(row, "created_at")) ?? iso, updated_at: iso,
          })
          result.profiles += 1
        }
      }

      // 3. 赛道树。
      if (tables.has("track_categories")) {
        const table = tables.get("track_categories")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          if (!id || db.get(sql`select id from fa_track_categories where id = ${id}`)) continue
          insertRow(runner, resourceOf("track_categories"), {
            id, name: asTrim(get(row, "name")), parent_id: asText(get(row, "parent_id")),
            sort_order: Number(get(row, "sort_order") ?? 0) || 0, created_at: asDate(get(row, "created_at")) ?? iso,
          })
          result.tracks += 1
        }
      }

      // 4. 机构：一个建一个房间，同时补镜像表。
      const firmNames = new Map<string, string>()
      if (tables.has("investment_firms")) {
        const table = tables.get("investment_firms")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          const name = asTrim(get(row, "org_name"))
          if (!id || !name) continue
          firmNames.set(id, name)
          const exists = db.get(sql`select id from fa_investment_firms where id = ${id}`)
          const roomId = exists ? asText(db.get(sql`select room_id from fa_investment_firms where id = ${id}`)) : this.room(db, id, name, "机构", iso)
          if (!exists) {
            insertRow(runner, resourceOf("investment_firms"), {
              id, room_id: roomId, org_name: name, org_english_name: asTrim(get(row, "org_english_name")),
              preferred_tracks: asList(get(row, "preferred_tracks")), org_description: asTrim(get(row, "org_description")),
              ic_mechanism: asTrim(get(row, "ic_mechanism")), fund_type: asList(get(row, "fund_type")),
              investment_stages: asList(get(row, "investment_stages")), latest_meeting_notes: asTrim(get(row, "latest_meeting_notes")),
              created_by: actor, created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
            })
            result.firms += 1
          }
        }
      }

      // 5. 投资人：一个建一个人物房间。
      if (tables.has("investor_contacts")) {
        const table = tables.get("investor_contacts")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          const name = asTrim(get(row, "name"))
          if (!id || !name) continue
          const exists = db.get(sql`select id from fa_investor_contacts where id = ${id}`)
          const roomId = exists ? null : this.room(db, id, name, "人物", iso)
          if (!exists) {
            insertRow(runner, resourceOf("investor_contacts"), {
              id, room_id: roomId, firm_id: asText(get(row, "firm_id")), name, english_name: asTrim(get(row, "english_name")),
              preferred_tracks: asList(get(row, "preferred_tracks")), investment_stages: asList(get(row, "investment_stages")),
              email: asTrim(get(row, "email")), wechat: asTrim(get(row, "wechat")), phone: asTrim(get(row, "phone")),
              title: asTrim(get(row, "title")), past_investments: asTrim(get(row, "past_investments")),
              latest_meeting_notes: asTrim(get(row, "latest_meeting_notes")), education_background: asTrim(get(row, "education_background")),
              work_experience: asTrim(get(row, "work_experience")), investment_preference: asTrim(get(row, "investment_preference")),
              created_by: actor, created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
            })
            result.contacts += 1
          }
        }
      }

      // 6. 项目：一个建一个项目房间，同时补镜像表和旧模型的那一行。
      const dealIds = new Map<string, string>()
      const dealTitles = new Map<string, string>()
      if (tables.has("deals")) {
        const table = tables.get("deals")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          const title = asTrim(get(row, "short_name"))
          if (!id || !title) continue
          dealIds.set(id, asText(db.get(sql`select room_id from fa_projects where id = ${id}`)) ?? id)
          dealTitles.set(id, title)
          const exists = db.get(sql`select id from fa_projects where id = ${id}`)
          if (exists) continue
          const roomId = this.room(db, id, title, "项目", iso)
          const status = STATUS_MAP[asTrim(get(row, "status"))] ?? "Leads"
          const team = asList(get(row, "team_members"))
          const owner = asText(get(row, "deal_owner"))
          insertRow(runner, resourceOf("deals"), {
            id, room_id: roomId, short_name: title, project_code: asText(get(row, "project_code")),
            company_full_name: asText(get(row, "company_full_name")), track: asList(get(row, "track")),
            funding_round: asText(get(row, "funding_round")), funding_amount: asText(get(row, "funding_amount")),
            status, highlights: asText(get(row, "highlights")), founder: asText(get(row, "founder")),
            founder_contact: asText(get(row, "founder_contact")), created_by: actor,
            created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso,
            deal_owner: owner ?? actor, internal_source: asText(get(row, "internal_source")),
            external_source_type: asTrim(get(row, "external_source_type")) || "其他",
            external_source_contact_id: asText(get(row, "external_source_contact_id")),
            external_source_text: asTrim(get(row, "external_source_text")), team_members: team.length ? team : [actor],
            logo_url: asTrim(get(row, "logo_url")), fa_signing_date: asDay(get(row, "fa_signing_date")),
            fa_expiry_date: asDay(get(row, "fa_expiry_date")), is_exclusive: asBool(get(row, "is_exclusive")),
            fa_fee_rate: asTrim(get(row, "fa_fee_rate")), estimated_funding_min: Number(get(row, "estimated_funding_min") ?? 0) || null,
            estimated_funding_max: Number(get(row, "estimated_funding_max") ?? 0) || null,
            company_address: asTrim(get(row, "company_address")),
            team_member_roles: (asJson(get(row, "team_member_roles")) as Record<string, string> | null) ?? {},
            founder_team_background: asTrim(get(row, "founder_team_background")), funding_history: asTrim(get(row, "funding_history")),
            business_details: asTrim(get(row, "business_details")), launch_date: asDay(get(row, "launch_date")),
            priority: asTrim(get(row, "priority")) || "中", tracklog_sort_config: null,
            lose_reason: asTrim(get(row, "lose_reason")), investment_logic: asText(get(row, "investment_logic")),
            rejection_reason: asText(get(row, "rejection_reason")), updated_by: actor,
          })
          // 旧模型那一行：旧侧栏、对话区、机构页按它读。环节按状态给一个合适的起点，元数据从镜像表取。
          const legacy = db.get(sql`select id from fa_deals where id = ${id}`)
          if (!legacy) {
            const step = STATUS_STEP[status] ?? 1
            const created = asDate(get(row, "created_at")) ?? iso
            db.run(sql`insert into fa_deals (id, project_room_id, deal_type, round, ask_amount, ask_currency, current_step, step_entered_at, step_history, plan, status, created_at, updated_at)
              values (${id}, ${roomId}, 'equity', ${asText(get(row, "funding_round"))}, ${null}, ${null}, ${step}, ${now.getTime()}, ${JSON.stringify([{ step, enteredAt: now.getTime() }])}, ${asText(get(row, "highlights"))}, ${status === "Lose" || status === "Pass" || status === "已交割" ? "closed" : "active"}, ${created}, ${created})`)
          }
          result.projects += 1
        }
      }

      // 7. 工作项进度。
      if (tables.has("deal_progress")) {
        const table = tables.get("deal_progress")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          const dealId = asText(get(row, "deal_id"))
          const phase = PHASE_MAP[asTrim(get(row, "phase"))] ?? asTrim(get(row, "phase"))
          if (!id || !dealId || !phase || !dealIds.has(dealId)) continue
          if (db.get(sql`select id from fa_deal_progress where id = ${id}`)) continue
          insertRow(runner, resourceOf("deal_progress"), {
            id, deal_id: dealId, phase,
            started: asBool(get(row, "started")), started_at: asDay(get(row, "started_at")),
            ended: asBool(get(row, "ended")), ended_at: asDay(get(row, "ended_at")),
            not_applicable: asBool(get(row, "not_applicable")), created_by: actor,
            created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
          })
          result.progress += 1
        }
      }

      // 8. 对接记录。
      const tracklogSent = new Map<string, { follow: string; dealId: string; firmId: string }>()
      if (tables.has("deal_tracklog")) {
        const table = tables.get("deal_tracklog")!
        const get = rowGetter(table)
        for (const row of table.rows) {
          const id = asText(get(row, "id"))
          const dealId = asText(get(row, "deal_id"))
          const firmId = asText(get(row, "firm_id"))
          if (!id || !dealId || !firmId || !dealIds.has(dealId)) continue
          const feedbacks = (asJson(get(row, "investor_feedbacks")) as unknown[]) ?? []
          const contactId = asText(get(row, "contact_id"))
          const sent = Number(get(row, "teaser_sent") === true ? 1 : 0)
          const follow = asTrim(get(row, "follow_status")) || "待推荐"
          tracklogSent.set(id, { follow, dealId, firmId })
          if (db.get(sql`select id from fa_deal_tracklog where id = ${id}`)) continue
          const sentFields = (key: string) => ({
            [`${key}_sent`]: asBool(get(row, `${key}_sent`)),
            [`${key}_sent_at`]: asDate(get(row, `${key}_sent_at`)),
          })
          insertRow(runner, resourceOf("deal_tracklog"), {
            id, deal_id: dealId, firm_id: firmId, contact_id: contactId, priority: asText(get(row, "priority")) || "高",
            follow_status: follow === "已接触" ? "已推荐" : follow, investor_feedback: asText(get(row, "investor_feedback")),
            feedback_updated_at: asDate(get(row, "feedback_updated_at")), feedback_updated_by: asText(get(row, "feedback_updated_by")),
            ...sentFields("teaser"), ...sentFields("bp"), ...sentFields("dp"), ...sentFields("fm"), ...sentFields("dd_materials"),
            ...sentFields("nda"), ...sentFields("payment"), ...sentFields("spa_sha"),
            ts_issued: asBool(get(row, "ts_issued")), ts_issued_at: asDate(get(row, "ts_issued_at")),
            ts_signed: asBool(get(row, "ts_signed")), ts_signed_at: asDate(get(row, "ts_signed_at")),
            spa_sha_issued: asBool(get(row, "spa_sha_issued")), spa_sha_issued_at: asDate(get(row, "spa_sha_issued_at")),
            spa_sha_signed: asBool(get(row, "spa_sha_signed")), spa_sha_signed_at: asDate(get(row, "spa_sha_signed_at")),
            contact_ids: asList(get(row, "contact_ids")), investor_feedbacks: feedbacks,
            created_by: actor, created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
          })
          result.tracklog += 1
          void sent
        }
      }

      // 9. 其余几张表：编号照用，一行一行补。
      const seenReports = new Set<string>()
      result.callReports = this.copyRows(db, runner, "deal_call_reports", tables, result.skipped, (row, get) => {
        const dealId = asText(get(row, "deal_id"))
        if (dealId && seenReports.has(dealId)) return null
        if (dealId) seenReports.add(dealId)
        if (!dealId || !dealIds.has(dealId)) return null
        return {
          id: asText(get(row, "id")), deal_id: dealId, meeting_date: asDay(get(row, "meeting_date")) ?? asDay(get(row, "created_at")) ?? iso.slice(0, 10),
          client_attendees: asTrim(get(row, "client_attendees")), internal_attendees: asList(get(row, "internal_attendees")),
          expected_funding_currency: asTrim(get(row, "expected_funding_currency")) || "CNY",
          expected_funding_amount: Number(get(row, "expected_funding_amount") ?? 0) || null,
          expected_valuation_currency: asTrim(get(row, "expected_valuation_currency")) || "CNY",
          expected_valuation_amount: Number(get(row, "expected_valuation_amount") ?? 0) || null,
          competing_fa: asTrim(get(row, "competing_fa")), score_industry: null, score_team: null, score_competitiveness: null, score_financials: null, score_valuation: null,
          score_industry_na: false, score_team_na: false, score_competitiveness_na: false, score_financials_na: false, score_valuation_na: false,
          meeting_notes: asTrim(get(row, "meeting_notes")), team_background: asTrim(get(row, "team_background")),
          business_details: asTrim(get(row, "business_details")), funding_history_expectation: asTrim(get(row, "funding_history_expectation")),
          other_notes: asTrim(get(row, "other_notes")), core_shareholders: asJson(get(row, "core_shareholders")) ?? [],
          created_by: actor, created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
        }
      })
      result.closings = this.copyRows(db, runner, "deal_closings", tables, result.skipped, (row, get) => {
        const dealId = asText(get(row, "deal_id"))
        if (!dealId || !dealIds.has(dealId)) return null
        return {
          id: asText(get(row, "id")), deal_id: dealId, firm_id: asText(get(row, "firm_id")), investor_type: asTrim(get(row, "investor_type")) || "新股东",
          investment_amount: Number(get(row, "investment_amount") ?? 0) || 0, chargeable_amount: Number(get(row, "chargeable_amount") ?? 0) || 0,
          fee_rate: Number(get(row, "fee_rate") ?? 0) || 0, created_by: actor, created_at: asDate(get(row, "created_at")) ?? iso,
          updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
        }
      })
      result.todos = this.copyRows(db, runner, "deal_todos", tables, result.skipped, (row, get) => {
        const dealId = asText(get(row, "deal_id"))
        if (!dealId || !dealIds.has(dealId)) return null
        return {
          id: asText(get(row, "id")), deal_id: dealId, title: asTrim(get(row, "title")), description: asTrim(get(row, "description")),
          deadline: asDate(get(row, "deadline")) ?? iso, assignees: asList(get(row, "assignees")), created_by: actor,
          calendar_event_id: null, created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso,
          completed: asBool(get(row, "completed")), completed_at: asDate(get(row, "completed_at")), updated_by: actor,
        }
      })
      result.events = this.copyRows(db, runner, "calendar_events", tables, result.skipped, (row, get) => {
        const dealId = asText(get(row, "deal_id"))
        const rawType = asTrim(get(row, "meeting_type"))
        const meetingType = (MEETING_TYPE_MAP[rawType] ?? rawType) || "其他"
        return {
          id: asText(get(row, "id")), deal_id: dealId && dealIds.has(dealId) ? dealId : null,
          is_custom: asBool(get(row, "is_custom")), custom_meeting_name: asText(get(row, "custom_meeting_name")),
          meeting_type: meetingType, meeting_name: asTrim(get(row, "meeting_name")),
          start_time: asDate(get(row, "start_time")) ?? iso, end_time: asDate(get(row, "end_time")) ?? iso,
          location_type: asTrim(get(row, "location_type")) || "线上", location_address: asTrim(get(row, "location_address")),
          attendees: asList(get(row, "attendees")), created_by: asText(get(row, "created_by")) ?? actor,
          created_at: asDate(get(row, "created_at")) ?? iso, updated_at: asDate(get(row, "updated_at")) ?? iso,
          firm_id: asText(get(row, "firm_id")), contact_id: asText(get(row, "contact_id")), notes: asTrim(get(row, "notes")), updated_by: actor,
        }
      })
      result.documents = this.copyRows(db, runner, "deal_documents", tables, result.skipped, (row, get) => {
        const dealId = asText(get(row, "deal_id"))
        if (!dealId || !dealIds.has(dealId)) return null
        return {
          id: asText(get(row, "id")), deal_id: dealId, doc_type: asTrim(get(row, "doc_type")) || "other",
          file_name: asTrim(get(row, "file_name")), file_url: asTrim(get(row, "file_url")), uploaded_by: actor,
          created_at: asDate(get(row, "created_at")) ?? iso,
        }
      })
      result.watermarkLogs = this.copyRows(db, runner, "watermark_logs", tables, result.skipped, (row, get) => ({
        id: asText(get(row, "id")), document_id: asText(get(row, "document_id")), watermark_text: asTrim(get(row, "watermark_text")),
        recipient_type: asTrim(get(row, "recipient_type")) || "firm", firm_id: asText(get(row, "firm_id")), contact_id: asText(get(row, "contact_id")),
        distributed_by: asText(get(row, "distributed_by")) ?? actor, created_at: asDate(get(row, "created_at")) ?? iso,
      }))
      result.summaries = this.copyRows(db, runner, "deal_roadshow_summaries", tables, result.skipped, (row, get) => {
        const dealId = asText(get(row, "deal_id"))
        if (!dealId || !dealIds.has(dealId)) return null
        return {
          id: asText(get(row, "id")), deal_id: dealId, week_start: asDay(get(row, "week_start")) ?? iso.slice(0, 10),
          summary: asTrim(get(row, "summary")), created_by: actor, created_at: asDate(get(row, "created_at")) ?? iso,
          updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
        }
      })

      // 9b. 投资事件：公司一行，融资记录按公司挂。
      result.investmentEvents = this.copyRows(db, runner, "investment_events", tables, result.skipped, (row, get) => ({
        id: asText(get(row, "id")), short_name: asTrim(get(row, "short_name")), company_full_name: asTrim(get(row, "company_full_name")),
        primary_track: asTrim(get(row, "primary_track")), secondary_track: asTrim(get(row, "secondary_track")),
        description: asTrim(get(row, "description")), deal_id: asText(get(row, "deal_id")),
        created_by: asText(get(row, "created_by")) ?? actor, created_at: asDate(get(row, "created_at")) ?? iso,
        updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
      }))
      result.investmentEventRounds = this.copyRows(db, runner, "investment_event_rounds", tables, result.skipped, (row, get) => {
        const eventId = asText(get(row, "event_id"))
        // 所属公司在备份里没有：页面永远看不见这条记录，不导。
        if (!eventId || !db.get(sql`select 1 from fa_investment_events where id = ${eventId}`)) return null
        const refs = (value: unknown): Array<{ id: string | null; name: string }> => {
          const list = Array.isArray(value) ? value : (asJson(value) as unknown[] | null) ?? []
          return list.map((item) => {
            const entry = item as { id?: unknown; name?: unknown }
            return { id: entry.id === undefined || entry.id === null ? null : String(entry.id), name: String(entry.name ?? "") }
          })
        }
        return {
          id: asText(get(row, "id")), event_id: eventId, funding_date: asTrim(get(row, "funding_date")),
          funding_round: asTrim(get(row, "funding_round")), investor_firms: refs(get(row, "investor_firms")),
          investor_contacts: refs(get(row, "investor_contacts")), firm_ids: asList(get(row, "firm_ids")),
          contact_ids: asList(get(row, "contact_ids")), funding_amount: asTrim(get(row, "funding_amount")),
          valuation: asTrim(get(row, "valuation")), fa_info: asList(get(row, "fa_info")),
          created_by: asText(get(row, "created_by")) ?? actor, created_at: asDate(get(row, "created_at")) ?? iso,
          updated_at: asDate(get(row, "updated_at")) ?? iso, updated_by: actor,
        }
      })

      // 10. 旧模型的对接记录：旧侧栏、对话区、机构页按它读。
      for (const [id, entry] of tracklogSent) {
        if (db.get(sql`select id from fa_engagements where id = ${id}`)) continue
        const roomId = dealIds.get(entry.dealId) ?? entry.dealId
        db.run(sql`insert into fa_engagements (id, deal_id, project_room_id, institution_room_id, step, disposition, status, created_at, updated_at)
          values (${id}, ${entry.dealId}, ${roomId}, ${entry.firmId}, ${null}, ${entry.follow === "Pass" ? "pass" : "interest"}, ${entry.follow === "Pass" ? "out" : "active"}, ${now.getTime()}, ${now.getTime()})`)
      }

      // 11. 线上版触发器会做的事：分发过的打勾，排了路演和访谈的往前走。
      this.applyTriggers(db, tracklogSent)

      // 12. 记一条流水。
      db.run(sql`insert into fa_source_imports (id, file_name, file_size, tables, result, created_at)
        values (${crypto.randomUUID()}, ${basename(filePath)}, ${statSync(filePath).size}, ${JSON.stringify(IMPORT_ORDER.filter((name) => dumped.has(name)))}, ${JSON.stringify({
          projects: result.projects, firms: result.firms, contacts: result.contacts, tracklog: result.tracklog,
          todos: result.todos, events: result.events, documents: result.documents, watermarkLogs: result.watermarkLogs,
        })}, ${now.getTime()})`)
    })
    return result
  }

  /** 最近一次导入：文件名、时间、各表导了几行。没导过返回 null。 */
  lastImport(): { fileName: string; at: string; result: Record<string, number> } | null {
    const row = this.db.get(sql`select file_name, result, created_at from fa_source_imports order by created_at desc limit 1`) as
      | { file_name: string; result: string; created_at: number }
      | undefined
    if (!row) return null
    let result: Record<string, number>
    try { result = JSON.parse(row.result) as Record<string, number> } catch { result = {} }
    return { fileName: row.file_name, at: new Date(row.created_at).toISOString(), result }
  }

  /** 逐行补一张表；返回补进去的行数。row 返回 null 表示这一行不导。 */
  private copyRows(
    db: GatewayDatabase,
    runner: FaDb,
    resourceName: ImportName,
    tables: Map<string, DumpTable>,
    skipped: string[],
    build: (row: unknown[], get: (row: unknown[], name: string) => unknown) => Record<string, unknown> | null,
  ): number {
    const table = tables.get(resourceName)
    if (!table) return 0
    const get = rowGetter(table)
    let count = 0
    for (const row of table.rows) {
      const id = asText(get(row, "id"))
      if (!id) { skipped.push(`${resourceName}：有一行没有编号`); continue }
      if (db.get(sql`select 1 from ${sql.identifier(TABLE_OF[resourceName])} where id = ${id}`)) continue
      const values = build(row, get)
      if (!values) { skipped.push(`${resourceName}：${id} 跳过`); continue }
      try {
        insertRow(runner, resourceOf(resourceName), values)
      } catch (error) {
        skipped.push(`${resourceName}：${id} 写不进去（${(error as Error).message.slice(0, 80)}）`)
        continue
      }
      count += 1
    }
    return count
  }

  /** 房间：已经有同名同类的就用它，没有就建一个。 */
  private room(db: GatewayDatabase, id: string, title: string, kind: string, iso: string): string {
    const existing = db.get(sql`select id from rooms where id = ${id}`)
    if (existing) return id
    db.run(sql`insert into rooms (id, title, kind, origin, created_at, updated_at) values (${id}, ${title}, ${kind}, 'user', ${iso}, ${iso})`)
    return id
  }

  /** 本地当前用户：记的是这个人的登录账号编号（各处引用的是它）；一个都没有就建一个。 */
  private localUserId(db: GatewayDatabase, runner: FaDb, iso: string): string {
    const existing = db.get(sql`select id, user_id from fa_profiles order by created_at, id limit 1`) as { id: string; user_id: string } | undefined
    if (existing) return existing.user_id
    const id = crypto.randomUUID()
    insertRow(runner, resourceOf("profiles"), { id, user_id: id, created_at: iso, updated_at: iso })
    return id
  }

  /** 照线上版的触发器补两件：Teaser 和 BP 分发过了要打勾；路演按开始时间往前推跟进状态。 */
  private applyTriggers(db: GatewayDatabase, entries: Map<string, { follow: string; dealId: string; firmId: string }>): void {
    void entries
    const now = this.now().toISOString()
    // 分发记录写全了这张表就能自己算：文件是 Teaser 或 BP、发给机构、这家机构有对接记录。
    const logs = db.all(sql`select wl.firm_id, wl.created_at, dd.doc_type, dd.deal_id
      from fa_watermark_logs wl join fa_deal_documents dd on dd.id = wl.document_id
      where wl.recipient_type = 'firm' and wl.firm_id is not null and dd.doc_type in ('teaser', 'bp')`) as Array<{ firm_id: string; created_at: string; doc_type: string; deal_id: string }>
    for (const log of logs) {
      const tick = SENT_TICK[log.doc_type]!
      db.run(sql`update fa_deal_tracklog
        set ${sql.identifier(tick)} = 1,
          ${sql.identifier(`${tick}_at`)} = coalesce(${sql.identifier(`${tick}_at`)}, ${Date.parse(log.created_at) || Date.now()}),
          follow_status = case when follow_status = '待推荐' then '已推荐' else follow_status end,
          updated_at = ${now}
        where deal_id = ${log.deal_id} and firm_id = ${log.firm_id}`)
    }
    // 路演：待推荐、已推荐、待路演按开始时间往前推；管理层访谈等只不动状态。
    const roadshows = db.all(sql`select deal_id, firm_id, start_time from fa_calendar_events
      where meeting_type = '投资人约见公司' and deal_id is not null and firm_id is not null`) as Array<{ deal_id: string; firm_id: string; start_time: string }>
    for (const event of roadshows) {
      const next = Date.parse(event.start_time) > this.now().getTime() ? "待路演" : "已路演"
      db.run(sql`update fa_deal_tracklog set follow_status = ${next}, updated_at = ${now}
        where deal_id = ${event.deal_id} and firm_id = ${event.firm_id} and follow_status in ('待推荐', '已推荐', '待路演')`)
    }
  }
}