/**
 * FA 内容区的数据契约。
 *
 * 形状和网关的 FA 数据接口一致（apps/gateway/src/modules/fa-data）：每张表是一个资源，
 * 列名和线上的写法一致。界面和助手走同一个接口，规则只在网关里写一遍。
 * 时间是带时区的 ISO 字符串，日期是 YYYY-MM-DD；工作项的 started_at、ended_at 是日期。
 * 能筛选、搜索、排序的列由网关按资源登记，用了没登记的会被拦下。
 * actor 不对应一张表，只有列出这一种读法：本地当前用户和他的角色，最多一行。
 */

export type FaResourceName =
  | 'deals'
  | 'deal_progress'
  | 'deal_tracklog'
  | 'deal_call_reports'
  | 'deal_closings'
  | 'deal_todos'
  | 'calendar_events'
  | 'deal_documents'
  | 'watermark_logs'
  | 'deal_roadshow_summaries'
  | 'investment_firms'
  | 'investor_contacts'
  | 'investment_events'
  | 'investment_event_rounds'
  | 'custom_options'
  | 'track_categories'
  | 'profiles'
  | 'deal_state_changes'
  | 'activity_log'
  | 'deal_insights'
  | 'actor'

/** 项目。room_id 连到项目的房间，建好以后不能换。 */
export interface FaDeal {
  id: string
  room_id: string
  short_name: string
  project_code: string | null
  company_full_name: string | null
  track: string[]
  funding_round: string | null
  funding_amount: string | null
  /** 状态、轮次这类列的值是选项表里的，见 custom_options。 */
  status: string
  highlights: string | null
  founder: string | null
  founder_contact: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  /** 负责人，同事的编号。 */
  deal_owner: string | null
  internal_source: string | null
  external_source_type: string
  external_source_contact_id: string | null
  external_source_text: string
  /** 团队成员，同事的编号。 */
  team_members: string[]
  logo_url: string
  fa_signing_date: string | null
  fa_expiry_date: string | null
  is_exclusive: boolean | null
  fa_fee_rate: string
  estimated_funding_min: number | null
  estimated_funding_max: number | null
  company_address: string
  team_member_roles: Record<string, string>
  founder_team_background: string
  funding_history: string
  business_details: string
  launch_date: string | null
  priority: string
  tracklog_sort_config: unknown | null
  lose_reason: string
  investment_logic: string | null
  rejection_reason: string | null
  updated_by: string | null
  /** 看板里同一列内的排位，只在本机用，不同步云端。 */
  board_rank: number | null
}

/** 一项工作的进度。一个项目里一项只有一行。 */
export interface FaDealProgress {
  id: string
  deal_id: string
  phase: string
  started: boolean
  started_at: string | null
  ended: boolean
  ended_at: string | null
  not_applicable: boolean
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
  planned_date: string | null
  redo_at: string | null
  redo_reason: string | null
  not_applicable_reason: string | null
}

/** 对接记录：一个项目乘一家机构，最多一行。带日期的勾表示文件发出去了没有；没发过时勾是 null 或 false。 */
export interface FaDealTracklog {
  id: string
  deal_id: string
  firm_id: string
  contact_id: string | null
  priority: string | null
  follow_status: string
  investor_feedback: string | null
  feedback_updated_at: string | null
  feedback_updated_by: string | null
  teaser_sent: boolean | null
  teaser_sent_at: string | null
  bp_sent: boolean | null
  bp_sent_at: string | null
  dp_sent: boolean | null
  dp_sent_at: string | null
  fm_sent: boolean | null
  fm_sent_at: string | null
  dd_materials_sent: boolean | null
  dd_materials_sent_at: string | null
  ts_sent: boolean | null
  ts_sent_at: string | null
  spa_sha_sent: boolean | null
  spa_sha_sent_at: string | null
  payment_sent: boolean | null
  payment_sent_at: string | null
  ts_issued: boolean | null
  ts_issued_at: string | null
  ts_signed: boolean | null
  ts_signed_at: string | null
  spa_sha_issued: boolean | null
  spa_sha_issued_at: string | null
  spa_sha_signed: boolean | null
  spa_sha_signed_at: string | null
  nda_sent: boolean | null
  nda_sent_at: string | null
  contact_ids: string[]
  investor_feedbacks: unknown[]
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
  disposition: string | null
  reasons: string[]
  next_action: string | null
  next_due_at: string | null
  owed: string | null
  reopen_condition: string | null
  note: string | null
  step: string | null
  last_contact_at: string | null
}

/** 立项评估。一个项目一份。 */
export interface FaDealCallReport {
  id: string
  deal_id: string
  meeting_date: string
  client_attendees: string
  internal_attendees: string[]
  expected_funding_currency: string
  expected_funding_amount: number | null
  expected_valuation_currency: string
  expected_valuation_amount: number | null
  competing_fa: string
  score_industry: number | null
  score_team: number | null
  score_competitiveness: number | null
  score_financials: number | null
  score_valuation: number | null
  score_industry_na: boolean
  score_team_na: boolean
  score_competitiveness_na: boolean
  score_financials_na: boolean
  score_valuation_na: boolean
  meeting_notes: string
  team_background: string
  business_details: string
  funding_history_expectation: string
  other_notes: string
  /**
   * 判断卡的四样由网关在读的时候从本地备注列里拆出来（见 call-report-note）。表里没有这几列，
   * 所以标成可选：旧数据、测试里的构造器不用都补一遍，缺了按空值读。
   */
  verdict?: string
  review_reasons?: string[]
  review_risks?: string
  review_decided_at?: string
  core_shareholders: unknown[]
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

/** 交割：一行一家投资机构。 */
export interface FaDealClosing {
  id: string
  deal_id: string
  firm_id: string
  investor_type: string
  investment_amount: number
  chargeable_amount: number
  fee_rate: number
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
  /** 顾问费，不存，读的时候按投资额乘费率算。 */
  fa_fee: number
}

/** 项目待办。新建时自动建一条日程，编号记在 calendar_event_id。 */
export interface FaDealTodo {
  id: string
  deal_id: string
  title: string
  description: string
  deadline: string
  assignees: string[]
  created_by: string | null
  calendar_event_id: string | null
  created_at: string
  updated_at: string
  completed: boolean
  completed_at: string | null
  updated_by: string | null
}

/** 会议。deal_id 是 null 时不归任何项目。 */
export interface FaCalendarEvent {
  id: string
  deal_id: string | null
  is_custom: boolean
  custom_meeting_name: string | null
  meeting_type: string
  meeting_name: string
  start_time: string
  end_time: string
  location_type: string
  location_address: string | null
  attendees: string[]
  created_by: string | null
  created_at: string
  updated_at: string
  firm_id: string | null
  contact_id: string | null
  notes: string
  updated_by: string | null
}

/** 项目文件。file_url 连到本地文件库。 */
export interface FaDealDocument {
  id: string
  deal_id: string
  doc_type: string
  file_name: string
  file_url: string
  /** 原件在本地的文件库条目编号。云端没有这一列，同步不推也不拉；本地导入过原件才有。 */
  local_file_id: string | null
  /** 这一版是不是当前版。同一份文件的各版里通常只标一版，历史版留着备查。云端没有这一列，同步不推也不拉。 */
  is_current: boolean
  uploaded_by: string | null
  created_at: string
}

/** 分发记录：一份打了水印的文件发给了谁。 */
export interface FaWatermarkLog {
  id: string
  document_id: string
  watermark_text: string
  recipient_type: string
  firm_id: string | null
  contact_id: string | null
  distributed_by: string | null
  created_at: string
}

/** 路演小结：一周一条。 */
export interface FaDealRoadshowSummary {
  id: string
  deal_id: string
  week_start: string
  summary: string
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

/** 投资机构。room_id 连到机构的房间。 */
export interface FaInvestmentFirm {
  id: string
  room_id: string | null
  org_name: string
  org_english_name: string
  preferred_tracks: string[]
  org_description: string
  ic_mechanism: string
  fund_type: string[]
  investment_stages: string[]
  latest_meeting_notes: string
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

/** 投资人。room_id 连到人物的房间。 */
export interface FaInvestorContact {
  id: string
  room_id: string | null
  firm_id: string | null
  name: string
  english_name: string
  preferred_tracks: string[]
  investment_stages: string[]
  email: string
  wechat: string
  phone: string
  title: string
  past_investments: string
  latest_meeting_notes: string
  education_background: string
  work_experience: string
  investment_preference: string
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

/** 选项：状态、跟进状态、会议类型、原因清单等，按 category 分类。 */
export interface FaCustomOption {
  id: string
  category: string
  label: string
  sort_order: number
  created_at: string
}

export interface FaTrackCategory {
  id: string
  name: string
  parent_id: string | null
  sort_order: number
  created_at: string
}

/** 投资事件库里的一家公司：市场上别的公司融了哪一轮。deal_id 是从已交割的项目复制来时记的项目，界面上不显示。 */
export interface FaInvestmentEvent {
  id: string
  deal_id: string | null
  short_name: string
  company_full_name: string
  /** 一级、二级赛道的名字。 */
  primary_track: string
  secondary_track: string
  description: string
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

/** 融资记录里的一家机构或一位投资人：名字，加上库里那一家（那位）的编号；库里没有的是 null。 */
export interface FaInvestorRef {
  id: string | null
  name: string
}

/** 一轮融资记录：时间、轮次、投资机构、投资人、金额、估值、FA。 */
export interface FaInvestmentEventRound {
  id: string
  event_id: string
  /** 融资月份，YYYY-MM；没填的是空串。 */
  funding_date: string
  funding_round: string
  investor_firms: FaInvestorRef[]
  investor_contacts: FaInvestorRef[]
  firm_ids: string[]
  contact_ids: string[]
  funding_amount: string
  valuation: string
  fa_info: string[]
  created_by: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

/** 同事。 */
export interface FaProfile {
  id: string
  user_id: string
  chinese_name: string
  english_name: string
  title: string
  joined_at: string | null
  /** 在职同事目录里有这一行。离职的人留行不删，历史记录还要靠它显示姓名。 */
  in_directory: boolean
  created_at: string
  updated_at: string
}

/** 项目的一次状态变更。 */
export interface FaDealStateChange {
  id: string
  deal_id: string
  from_status: string | null
  to_status: string
  reason: string
  actor_id: string | null
  created_at: string
}

/** 一次写入的记录：谁、何时、人工还是助手还是规则、改了什么。 */
export interface FaActivityEntry {
  id: string
  actor_id: string | null
  source: 'human' | 'agent' | 'rule'
  resource: string
  record_id: string
  action: 'create' | 'update' | 'delete'
  deal_id: string | null
  changes: Array<{ field: string; before: unknown; after: unknown }> | null
  evidence: unknown | null
  created_at: string
}

/** 概览页上的一条助手成果：助手在项目对话里做完一件事，按一段话写在这里。
 * meeting 是后台写成的会前简报，一场会一条，session_id 记成 fa-meeting-brief:<会议编号>。 */
export interface FaDealInsight {
  id: string
  deal_id: string
  /** 做成的是哪一类事。 */
  kind: 'summary' | 'eval' | 'document' | 'file' | 'task' | 'meeting'
  title: string
  /** 几句话的结果。 */
  body: string
  /** 点开能回到出处：项目里的哪一份文档、哪一次会话。 */
  document_id: string | null
  session_id: string | null
  actor_id: string | null
  created_at: string
}

/** 本地当前用户和他的角色。导过备份的库里他是超级管理员；连着云端团队的按云端角色（user / admin / super_admin）。 */
export interface FaActor {
  id: string
  name: string
  super_admin: boolean
  /** 云端角色。没连云端、也没导过备份时是 user。 */
  role?: 'user' | 'admin' | 'super_admin'
  /** 能不能删机构和投资人：管理员以上。 */
  can_delete?: boolean
}

export interface FaRows {
  deals: FaDeal
  deal_progress: FaDealProgress
  deal_tracklog: FaDealTracklog
  deal_call_reports: FaDealCallReport
  deal_closings: FaDealClosing
  deal_todos: FaDealTodo
  calendar_events: FaCalendarEvent
  deal_documents: FaDealDocument
  watermark_logs: FaWatermarkLog
  deal_roadshow_summaries: FaDealRoadshowSummary
  investment_firms: FaInvestmentFirm
  investor_contacts: FaInvestorContact
  investment_events: FaInvestmentEvent
  investment_event_rounds: FaInvestmentEventRound
  custom_options: FaCustomOption
  track_categories: FaTrackCategory
  profiles: FaProfile
  deal_state_changes: FaDealStateChange
  activity_log: FaActivityEntry
  deal_insights: FaDealInsight
  actor: FaActor
}

export type FaRow<K extends FaResourceName> = FaRows[K]

/** 新增或修改时能给的列。创建和更新的时间、操作人不收。新增时必填的列由网关检查，缺了会指出是哪一列。 */
export type FaFields<K extends FaResourceName> = Partial<Omit<FaRow<K>, 'id' | 'created_at' | 'updated_at' | 'created_by' | 'updated_by'>>

export interface FaListQuery {
  page?: number
  pageSize?: number
  /** 模糊搜索。 */
  q?: string
  /** 排序的列。 */
  sort?: string
  order?: 'asc' | 'desc'
  /** 按列筛选，取相等的。真假写 true 或 false。空字符串的条件不带。 */
  [column: string]: string | number | boolean | undefined
}

export interface FaPage<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

/** 网关拦下一次读或写的理由。forbidden 是不是这个项目的成员。request_failed 是请求没送到，或者网关出了错。 */
export const FA_DATA_ERROR_CODES = [
  'resource_not_found',
  'record_not_found',
  'forbidden',
  'invalid_value',
  'empty_update',
  'read_only',
  'duplicate',
  'invalid_query',
  'rule_blocked',
  'not_ready',
  'request_failed',
] as const

export type FaDataErrorCode = (typeof FA_DATA_ERROR_CODES)[number]

export interface FaDataError {
  code: FaDataErrorCode
  message: string
  /** 出错的列；和列无关时是 null。 */
  field: string | null
}

export interface FaDataApi {
  list<K extends FaResourceName>(resource: K, query?: FaListQuery): Promise<FaPage<FaRow<K>>>
  get<K extends FaResourceName>(resource: K, id: string): Promise<FaRow<K>>
  /** evidence 是这次写入的依据，例如一段录音的位置和原话。 */
  create<K extends FaResourceName>(resource: K, fields: FaFields<K>, evidence?: unknown): Promise<FaRow<K>>
  update<K extends FaResourceName>(resource: K, id: string, fields: FaFields<K>, evidence?: unknown): Promise<FaRow<K>>
  remove(resource: FaResourceName, id: string): Promise<{ id: string }>
  /**
   * 把网关生成的文件存到用户电脑上：一份弹保存框，多份先选一个文件夹。用户取消时 saved 是空的。
   * path 是网关的接口，body 给了就用 POST。name 是默认的文件名。
   */
  save(requests: FaSaveRequest[]): Promise<FaSaveResult>
  /** 确认或驳回一条待确认项。 */
  confirmInbox(itemId: string, reject?: boolean): Promise<{ id: string }>
  /** 确认时带修订（资料整理：选哪一处、自己填的值）。 */
  confirmWithEdits(itemId: string, edits: Record<string, unknown>): Promise<{ id: string }>
  /** 登记一条新线索（只有房间，没有新表那一行）。 */
  registerRoom(input: { id: string; title: string }): Promise<{ id: string; title: string; created: number }>
  /**
   * 看板里把一张项目卡片放到某列、某个位置。换列时就地改状态，规则照旧检查；
   * reason 是拖之前用户写的原因（暂停、丢失、不接），没有就由网关补一句默认说明。
   */
  moveOnBoard(dealId: string, move: FaBoardMove): Promise<FaDeal>
  /** 数据迁移：选一份线上库的备份，先看清里面有什么。用户取消选文件时返回 null。 */
  pickImportBackup(): Promise<FaImportPreview | null>
  /** 数据迁移：导入刚才选的那一份。路径只能来自 pickImportBackup。 */
  runImport(path: string): Promise<FaImportResult>
  /** 上一次导入导了什么；没导过是 null。 */
  lastImport(): Promise<FaImportSummary | null>
}

export interface FaImportTable { name: string; rows: number; importable: boolean; note?: string }
export interface FaImportPreview { path: string; fileName: string; tables: FaImportTable[]; problem?: string }
export interface FaImportResult {
  path: string
  counts: Record<string, number>
  skipped: string[]
}
export interface FaImportSummary { fileName: string; at: string; result: Record<string, number> }

/** 看板拖拽：拖到第几列（从 0 起，顺序见看板的八列）、这一列里的第几位，和拖之前写的原因。 */
export interface FaBoardMove {
  /** 列的下标：0 Leads、1 Pitch、2 执行中、3 Follow、4 Hold、5 已交割、6 Lose、7 Pass。 */
  column: number
  /** 放下以后在这一列里的位置，从 0 起。 */
  rank: number
  /** 暂停原因、丢失原因、不接的原因。不写时由网关补一句默认说明。 */
  reason?: string
}

export interface FaSaveRequest {
  path: string
  body?: unknown
  name: string
}

export interface FaSaveResult {
  saved: Array<{ name: string; path: string }>
}

/* 拦下的读写怎么过桌面通道：错误对象过不了通道的边界，说明文字能。
 * 主进程把代码和列名交回来，预加载层把它们写进一句带记号的说明再抛出，渲染层取回来。 */

export interface FaDataFailure {
  __faDataError: FaDataError
}

export function isFaDataFailure(value: unknown): value is FaDataFailure {
  return typeof value === 'object' && value !== null && '__faDataError' in value
}

export function isFaDataErrorCode(value: unknown): value is FaDataErrorCode {
  return (FA_DATA_ERROR_CODES as readonly unknown[]).includes(value)
}

const FA_DATA_ERROR_PREFIX = 'fa-data:'

export function faDataFailureMessage(error: FaDataError): string {
  return `${FA_DATA_ERROR_PREFIX}${JSON.stringify(error)}`
}

/** 从抛出的错误里取回代码和出错的列；不是网关拦下的返回 null。 */
export function faDataErrorOf(error: unknown): FaDataError | null {
  if (!(error instanceof Error) || !error.message.startsWith(FA_DATA_ERROR_PREFIX)) return null
  try {
    const parsed = JSON.parse(error.message.slice(FA_DATA_ERROR_PREFIX.length)) as Partial<FaDataError>
    if (!isFaDataErrorCode(parsed.code) || typeof parsed.message !== 'string') return null
    return { code: parsed.code, message: parsed.message, field: typeof parsed.field === 'string' ? parsed.field : null }
  } catch {
    return null
  }
}

/** 应用还没重启时，主进程里还没有这条通道。 */
export const FA_DATA_CHANNEL_UNAVAILABLE = 'FA 数据通道不可用，重启应用后生效'
