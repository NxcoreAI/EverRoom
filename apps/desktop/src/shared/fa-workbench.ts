/**
 * FA 工作台只读数据契约。
 *
 * 形状与网关模块 fa-workbench 的读接口一致（apps/gateway/src/modules/fa-workbench）。
 * 时间一律是 ISO 字符串。时区由调用方传入（IANA 名称），网关按它划分"今天"。
 */

export type FaPresenceMood = 'need' | 'alert' | 'live' | 'calm'

export interface FaPresence {
  mood: FaPresenceMood
  /** 越小越靠前。 */
  rank: number
  pendingInbox: number
  overdueTasks: number
  owed: number
  soonTasks: number
}

export interface FaStepView {
  n: number
  name: string
  /** 这个环节里需要人做决定的关口；没有则为 null。 */
  gate: string | null
  enteredAt: string
  /** 项目的第几天，自建档日起，从 1 起；不随环节推进重置。名单行尾不再显示它。 */
  days: number
}

export interface FaSidebarProject {
  projectRoomId: string
  title: string
  summary: string | null
  dealId: string | null
  dealType: FaDealType | null
  round: string | null
  /** 项目档案里的融资轮次，例如“天使轮”；名单名称下面显示的就是它。 */
  fundingRound: string | null
  askAmount: number | null
  askCurrency: string | null
  step: FaStepView
  presence: FaPresence
}

export interface FaSidebarInstitution {
  roomId: string
  title: string
  status: 'active' | 'inactive' | 'unknown'
  periodEnd: number | null
  /** 基金、投资、任职三张表里还没确认的行数。 */
  unconfirmed: number
  pendingInbox: number
}

export interface FaSidebarView {
  pendingCount: number
  /** 十五个环节，名称与关口以产品说明书为准；渲染层不另存一份。 */
  steps: ReadonlyArray<{ n: number; name: string; gate: string | null }>
  projects: FaSidebarProject[]
  institutions: FaSidebarInstitution[]
}

export type FaInboxKind = 'feedback' | 'signal' | 'minutes' | 'task' | 'fact'
export type FaInboxTier = 'single' | 'batch' | 'auto'
export type FaInboxStatus = 'pending' | 'confirmed' | 'rejected' | 'applied' | 'undone'
export type FaDealType = 'equity' | 'secondary' | 'ma'
/** 会后反馈的态度。接触记录在此之外还有 pending（反馈待确认）和 none（未回复）。 */
export type FaFeedbackDisposition = 'strong_interest' | 'interest' | 'watch' | 'pass' | 'unknown'
export type FaEngagementDisposition = FaFeedbackDisposition | 'pending' | 'none'

export interface FaEngagementView {
  id: string
  projectRoomId: string
  institutionRoomId: string
  institutionTitle: string
  personRoomId: string | null
  personName: string | null
  step: string | null
  disposition: FaEngagementDisposition
  /** 这个项目对这家机构还有待确认的会后反馈时为 pending。 */
  displayDisposition: FaEngagementDisposition
  reasons: string[] | null
  lastContactAt: string | null
  nextAction: string | null
  nextDueAt: string | null
  owed: string | null
  reopenCondition: string | null
  note: string | null
  status: 'active' | 'out'
}

export interface FaInboxItemView {
  id: string
  kind: FaInboxKind
  tier: FaInboxTier
  status: FaInboxStatus
  title: string
  meta: string | null
  occurredAt: string
  resolvedAt: string | null
  projectRoomId: string
  projectTitle: string
  institutionRoomId: string | null
  institutionTitle: string | null
  personRoomId: string | null
  personName: string | null
  feedback: null | {
    id: string
    meetingAt: string | null
    disposition: FaFeedbackDisposition
    passReasons: string[]
    reopenConditions: string | null
    projectUpdates: string | null
    personSignals: string | null
    institutionSignals: string | null
  }
  signal: null | { scope: 'institution' | 'person'; text: string; source: string | null }
  /** 起草方拟定的写入内容。 */
  proposal: {
    lead: string | null
    scheduleActionId: string | null
    engagement: Record<string, unknown> | null
    task: { title: string; assignee: string | null; dueAt: string } | null
  }
  engagement: FaEngagementView | null
  writes: Record<string, unknown> | null
  /**
   * 别的模块登记的条目种类（会议的会后整理等）的专属内容，原样给界面，形状由那个模块定。
   * 会后反馈和机构信号这两种没有。
   */
  detail?: Record<string, unknown> | null
}

export interface FaOpenTask {
  id: string
  roomId: string
  title: string
  notes: string | null
  priority: string | null
  dueAt: string | null
  assignee: string | null
  createdAt: string
}

export interface FaTodayMeeting {
  id: string
  /** 项目在新表里的编号。 */
  dealId: string
  projectRoomId: string
  projectTitle: string
  title: string
  notes: string | null
  location: string | null
  startedAt: string
  endAt: string | null
  allDay: boolean | null
  meetingType: string
  /** 机构在新表里的房间。新表的机构多数没有房间，所以常常是空的。 */
  institutionRoomId: string | null
  institutionTitle: string | null
  firmId: string | null
  contactId: string | null
  /** 投资人的名字和职位，中间用逗号连着。 */
  contactTitle: string | null
  /** 我方参会人的名字。 */
  attendeeNames: string[]
  state: 'ended' | 'ongoing' | 'upcoming'
  /** 和这场会连着的待确认条目（会后整理，或旧的会后反馈）。 */
  feedbackItemId: string | null
  feedbackStatus: FaInboxStatus | null
  /** 会议自动化里这场会的记录到了哪一步。没有记录是 null。 */
  record: { id: string; state: string; documentId: string | null; error: string | null } | null
  /** 会前简报的要点写出来了。 */
  briefReady: boolean
}

export interface FaTodayTask extends FaOpenTask {
  projectTitle: string
  state: 'overdue' | 'today'
  overdueDays: number
}

export interface FaHandledItem {
  id: string
  kind: FaInboxKind
  tier: FaInboxTier
  status: FaInboxStatus
  title: string
  meta: string | null
  projectRoomId: string
  projectTitle: string
  institutionRoomId: string | null
  institutionTitle: string | null
  resolvedAt: string
  writes: Record<string, unknown> | null
}

export interface FaTodayView {
  /** 本地日期，YYYY-MM-DD。 */
  date: string
  timezone: string
  single: FaInboxItemView[]
  batch: FaInboxItemView[]
  meetings: FaTodayMeeting[]
  dueTasks: FaTodayTask[]
  /** 到期没做完的待办有几条，超期的也在里面；dueTasks 缺这个数时按它算。 */
  dueCount?: number
  autoWrites: FaInboxItemView[]
  handled: FaHandledItem[]
}

export interface FaProjectDeal {
  id: string
  dealType: FaDealType
  round: string | null
  askAmount: number | null
  askCurrency: string | null
  valuation: number | null
  valuationCurrency: string | null
  targetCloseAt: string | null
  plan: string | null
  createdAt: string
}

export interface FaProjectWorkbenchView {
  project: { roomId: string; title: string; summary: string | null }
  deal: FaProjectDeal | null
  step: FaStepView
  presence: FaPresence
  counts: {
    engagements: number
    pendingFeedback: number
    pendingInbox: number
    openTasks: number
    overdueTasks: number
    owed: number
  }
  /** 含出局的接触记录。 */
  engagements: FaEngagementView[]
  tasks: Array<FaOpenTask & { overdueDays: number | null }>
}

export type FaTimelineEntry =
  | { kind: 'step'; at: string; step: number; stepName: string }
  | {
    kind: 'inbox'
    at: string
    itemId: string
    itemKind: FaInboxKind
    status: FaInboxStatus
    title: string
    institutionRoomId: string | null
    disposition: string | null
  }
  | { kind: 'meeting'; at: string; actionId: string; title: string; endAt: string | null }
  | { kind: 'task'; at: string; actionId: string; title: string; taskStatus: 'open' | 'completed' }
  | { kind: 'document'; at: string; documentId: string; title: string; origin: string | null }

export type FaMaterialKind = 'doc' | 'web' | 'file'

export interface FaMaterialItem {
  kind: FaMaterialKind
  id: string
  title: string
  /** 最近更新时间；清单按它倒序。 */
  at: string
  /** 文档：来源（native 或 import）；文件：扩展名。 */
  detail: string | null
}

export interface FaFundView {
  id: string
  name: string
  sequence: string | null
  currency: string | null
  vintageYear: number | null
  targetSize: number | null
  sizeUnit: string | null
  investmentPeriodEnd: number | null
  constraints: string[] | null
  status: 'active' | 'inactive' | 'unknown'
  note: string | null
  confirmedAt: string | null
  confirmed: boolean
}

export interface FaInvestmentView {
  id: string
  fundId: string | null
  portfolioCompany: string
  projectRoomId: string | null
  round: string | null
  investedOn: string | null
  role: 'lead' | 'follow' | 'unknown'
  ticketSize: number | null
  ticketCurrency: string | null
  relationToPortfolio: 'synergy' | 'conflict' | 'neutral' | 'unknown' | null
  sourceUrl: string | null
  note: string | null
  confirmedAt: string | null
  confirmed: boolean
}

export interface FaPositionView {
  id: string
  personRoomId: string
  personName: string | null
  title: string | null
  fromYear: number | null
  toYear: number | null
  icMember: boolean | null
  canLead: boolean | null
  sectors: string[] | null
  note: string | null
  confirmedAt: string | null
  confirmed: boolean
}

export interface FaInstitutionProfileView {
  room: { roomId: string; title: string; summary: string | null; aliases: string[] }
  status: 'active' | 'inactive' | 'unknown'
  periodEnd: number | null
  counts: { unconfirmed: number; pendingInbox: number }
  funds: FaFundView[]
  investments: FaInvestmentView[]
  positions: FaPositionView[]
  inPlay: Array<{ projectTitle: string; engagement: FaEngagementView }>
  feedbacks: Array<{
    id: string
    meetingAt: string | null
    projectRoomId: string
    projectTitle: string
    disposition: FaFeedbackDisposition
    passReasons: string[]
    reopenConditions: string | null
    status: string
  }>
  signals: Array<{
    id: string
    scope: 'institution' | 'person'
    roomTitle: string
    content: string
    createdAt: string
    sourceKind: string
  }>
}

export interface FaWorkbenchApi {
  sidebar(timezone?: string): Promise<FaSidebarView>
  today(timezone?: string): Promise<FaTodayView>
  project(roomId: string, timezone?: string): Promise<FaProjectWorkbenchView>
  timeline(roomId: string, timezone?: string): Promise<{ items: FaTimelineEntry[] }>
  materials(roomId: string): Promise<{ items: FaMaterialItem[] }>
  institution(roomId: string, timezone?: string): Promise<FaInstitutionProfileView>
  /** 项目概览的自动总结：助手按项目资料写的，不靠用户先聊天。没写过时 summary 里有一句说明。 */
  summary(roomId: string): Promise<{ summary: FaProjectSummaryView | null }>
  /** 项目对投资人的批量匹配：三档名单，每档按分数降序。项目还没有新表那一行时 match 是 null。 */
  match(roomId: string, input?: FaProjectMatchInput): Promise<{ match: FaProjectMatchView | null }>
}

export type FaMatchTier = 'recommend' | 'review' | 'excluded'

/** 界面上改匹配依据时带上：不给就用项目档案里的。 */
export interface FaProjectMatchInput {
  round?: string
  tracks?: string[]
}

export interface FaMatchScoreItem {
  /** 分数项名称，例如「赛道」「阶段」「历史对接」。 */
  factor: string
  points: number
  /** 这一项为什么得分或不得分。 */
  basis: string
}

export interface FaMatchContact {
  id: string
  name: string
  title: string
  /** 联系人为什么被选中。 */
  why: string
}

export interface FaMatchCandidateView {
  firmId: string
  firmName: string
  /** 0 到 100。 */
  score: number
  tier: FaMatchTier
  breakdown: FaMatchScoreItem[]
  /** 硬筛出局的理由（只有出局档有）。 */
  reasons: string[]
  /** 本项目的跟进状态；没对接过是 null，表示「未接触」。 */
  followStatus: string | null
  lastFeedback: string | null
  contacts: FaMatchContact[]
  /** 投过的公司，最多 6 家。 */
  portfolio: string[]
  /** 资料缺什么。只提示，不影响分数和分档。 */
  gaps: string[]
  /** 被上限压住：阶段没填，或者没有投资记录也没有本项目对接记录。这类最高只到待核。 */
  capped: boolean
}

export interface FaProjectMatchView {
  project: { dealId: string; title: string; round: string; tracks: string[] }
  counts: { recommend: number; review: number; excluded: number; total: number }
  /** 赛道认知来源：调用方给的、按项目赛道从投资记录里找的、没有。 */
  comparableSource: 'input' | 'portfolio' | 'none'
  /** 出局按理由归类计数。出局者不逐家列出。 */
  excludedSummary: Array<{ reason: string; count: number }>
  candidates: FaMatchCandidateView[]
  notes: string[]
}

/** 项目概览的自动总结。 */
export interface FaProjectSummaryView {
  overview: string
  status: string
  /** 概览卡上不画下一步（助手已经建成待办）。字段还在，别的读者用。 */
  nextSteps: string[]
  /** 旧字段：每条下一步对应的待办。概览卡不再用。 */
  stepTodos: Array<{ id: string; title: string } | null>
  /** 没写过总结、也没有助手成果时的一句说明。 */
  note: string
  generatedAt: string | null
  /** 补建待办、或者待办刚有变动时的一句话；平时是空串。 */
  notice?: string
  /** 写总结时读进去的资料和现在的不一样：正在等后台重写。 */
  stale: boolean
  /** 有下一步还没建成待办：打开页面时排一次补建。 */
  todoMissing: boolean
}
