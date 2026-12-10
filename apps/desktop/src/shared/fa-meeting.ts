/**
 * FA 会议前后自动化的数据契约。
 *
 * 形状和网关模块 fa-meeting 的接口一致（apps/gateway/src/modules/fa-meeting）。
 * 时间是带时区的 ISO 字符串；转写的“第几秒”是离会议开始的秒数。
 * 渲染层只经预加载层的 faMeeting 取数，不碰主进程。
 */

export type FaMeetingProvider = 'tencent-meeting' | 'feishu'

export type FaMeetingRecordState =
  | 'unmatched' | 'ready' | 'drafting' | 'drafted'
  | 'confirmed' | 'rejected' | 'no_transcript' | 'failed' | 'ignored'

/** 转写的一段。i 从 1 起。 */
export interface FaMeetingSegment {
  i: number
  at: number
  speaker: string
  text: string
}

/** 来源：转写的第几段，加那一段里的一句原话。 */
export interface FaMeetingSource {
  i: number
  quote: string
}

export interface FaMeetingPoint {
  text: string
  sources: FaMeetingSource[]
}

export interface FaMeetingTodoDraft {
  title: string
  description: string
  deadline: string
  /** 助手没给出截止时间，用的是默认值。 */
  deadlineDefault: boolean
  sources: FaMeetingSource[]
}

export interface FaMeetingScheduleDraft {
  title: string
  startTime: string
  endTime: string
  meetingType: string
  locationType: string
  locationAddress: string
  sources: FaMeetingSource[]
}

export interface FaMeetingTickDraft {
  item: string
  date: string
  sources: FaMeetingSource[]
}

export interface FaMeetingTracklogDraft {
  followStatus: string | null
  passReason: string | null
  ticks: FaMeetingTickDraft[]
}

export interface FaMeetingUncertain {
  text: string
  reason: string
}

/** 助手整理出来、网关核对过的草稿。 */
export interface FaMeetingDraft {
  minutes: FaMeetingPoint[]
  attitude: { disposition: string; reason: string; sources: FaMeetingSource[] } | null
  nextSteps: Array<{ text: string; due: string | null; owner: 'us' | 'them'; sources: FaMeetingSource[] }>
  owed: Array<{ what: string; owner: 'us' | 'them'; sources: FaMeetingSource[] }>
  todos: FaMeetingTodoDraft[]
  schedule: FaMeetingScheduleDraft | null
  tracklog: FaMeetingTracklogDraft | null
  uncertain: FaMeetingUncertain[]
  /** 转写太长，只整理了前一部分。 */
  truncated: boolean
}

/** 草稿里引到的那一段转写。 */
export interface FaMeetingCitedSegment {
  i: number
  at: number
  speaker: string
  text: string
}

export interface FaMeetingTracklogState {
  followStatus: string | null
  disposition: string | null
  nextAction: string | null
  nextDueAt: string | null
  owed: string | null
  ticks: Array<{ label: string; date: string | null }>
}

/** 确认以后对接记录从什么样变成什么样。 */
export interface FaMeetingTracklogChange {
  exists: boolean
  before: FaMeetingTracklogState
  after: FaMeetingTracklogState
}

/** 一场会的记录给界面看的样子。 */
export interface FaMeetingRecordView {
  id: string
  provider: FaMeetingProvider
  title: string
  startTime: string | null
  endTime: string | null
  participants: string[]
  remoteUrl: string | null
  dealId: string | null
  dealRoomId: string | null
  firmId: string | null
  contactId: string | null
  eventId: string | null
  state: FaMeetingRecordState
  inboxItemId: string | null
  inboxStatus: 'pending' | 'confirmed' | 'rejected' | null
  documentId: string | null
  error: string | null
}

/** 一条会议条目展开时看的全部内容。kind：对不上项目（link）、没有转写（empty）、会后整理（draft）。 */
export interface FaMeetingInboxView {
  kind: 'link' | 'empty' | 'draft'
  record: FaMeetingRecordView
  /** 对不上项目时按时间对得上的会和分数，分数高的在前。 */
  candidates: Array<{ eventId: string; score: number }>
  evidence: string[]
  reason: string | null
  draft: FaMeetingDraft | null
  cited: FaMeetingCitedSegment[]
  tracklog: FaMeetingTracklogChange | null
}

/** 这一行涉及的文件：点来源卡里的这一行走它。打开文件要用，不交给模型。 */
export interface FaBriefFile {
  /** 文件库条目编号；线上旧文件没有时为空串。 */
  fileId: string
  /** 项目文件记录的编号：本地没有原件时按它去云端取。 */
  documentId?: string
  /** 云文档的编号。有它按云文档打开，能跳到具体一段。 */
  cloudDocumentId?: string
  name: string
}

export interface FaBriefLine {
  text: string
  at?: string
  /** 出自哪一条记录，例如 deal:<编号>、tracklog:<编号>。 */
  source?: string
  /** 这一行涉及的文件。 */
  file?: FaBriefFile
}

export interface FaBriefSection {
  key: 'firm' | 'history' | 'others' | 'project' | 'owed'
  lines: FaBriefLine[]
}

export interface FaMeetingBrief {
  eventId: string
  meeting: {
    title: string
    meetingType: string
    startTime: string
    endTime: string
    place: string
    attendees: string[]
  }
  project: { dealId: string; roomId: string; title: string } | null
  firm: { firmId: string; title: string } | null
  contact: { contactId: string; name: string; title: string } | null
  sections: FaBriefSection[]
  /** 要点由助手写。none：还没到点；pending：在写或等着重试；failed：写不出来。 */
  points: {
    state: 'ready' | 'pending' | 'failed' | 'none'
    items: Array<{ text: string; sources: string[] }>
  }
  /** 参会简报。给去开会的人看。none：还没到点或没有模型。 */
  report: FaMeetingBriefReport
  /** 导出过的 Word 和 PDF。没导出过是 null。 */
  exports: FaMeetingBriefExports
}

/** 参会简报的一段。paragraph 看 text，list 看 claims，qa 看 questions 配 claims。每句都带凭据。 */
export interface FaMeetingReportBlock {
  kind: 'paragraph' | 'list' | 'qa'
  title: string
  claims: Array<{ text: string; sources: string[] }>
  text?: string
  questions?: string[]
}

export interface FaMeetingReport {
  opening: string
  /** 开场那句凭借的记录。 */
  openingSources: string[]
  audience: 'associate' | 'founder'
  blocks: FaMeetingReportBlock[]
}

export interface FaMeetingBriefReport {
  state: 'ready' | 'pending' | 'failed' | 'none'
  error?: string
  report: FaMeetingReport | null
  /** 对外版，Markdown 正文。已经不用了，一直是 null，留着是数据库和旧数据的形状。 */
  shareable: string | null
  generatedAt: string | null
}

export interface FaMeetingBriefExports {
  docx: { fileId: string; originalName: string; at: string } | null
  pdf: { fileId: string; originalName: string; at: string } | null
}

/** 项目里和会议有关的东西：导入的会议记录，和出过要点的简报。新的在前。 */
export interface FaMeetingProjectEntry {
  kind: 'record' | 'brief'
  id: string
  title: string
  at: string | null
  provider: FaMeetingProvider | null
  state: string
  documentId: string | null
  eventId: string | null
  inboxItemId: string | null
  inboxStatus: 'pending' | 'confirmed' | 'rejected' | null
  error: string | null
  /** 人确认过的纪要。 */
  minutes: string[] | null
  /** 参会人：转写的演讲者，或者平台给的参会人。 */
  participants: string[]
  /** 这场会确认以后建成的待办数。没确认、或者待办已经删掉的都是 0。 */
  todoCount: number
  /** 这场会确认以后建成的待办，已经删掉的不在内。点开一场会跳到这些待办。 */
  todoIds: string[]
  /** 确认时写进对接记录的那几段。会议卡摘要用。没确认时是 null。 */
  summary: FaMeetingEntrySummary | null
}

/** 确认这场会时写进对接记录的内容。 */
export interface FaMeetingEntrySummary {
  minutes: string[]
  /** 我方的下一步，带截止日时写成“某日前”。 */
  nextSteps: string[]
  /** 我方要交的东西。 */
  owed: string[]
  disposition: string | null
  reason: string | null
}

export interface FaMeetingStatus {
  providers: Array<{
    provider: FaMeetingProvider
    connected: boolean
    reason: string | null
    lastSyncAt: string | null
    /** 自动搜索停到什么时候（额度用完时）。 */
    pausedUntil: string | null
  }>
}

/** 确认一条会后整理时的取舍。没给的就是全要。 */
export interface FaMeetingConfirmInput {
  /** 不要的待办，在草稿里的序号，从 0 起。 */
  skipTodos?: number[]
  /** 不要新日程。 */
  skipSchedule?: boolean
  /** 人改了态度。 */
  disposition?: string
  /** 不改对接记录的跟进状态。 */
  skipFollowStatus?: boolean
}

/** 归到一个项目时选的东西。 */
export interface FaMeetingLinkInput {
  dealId: string
  firmId?: string
  contactId?: string
  /** 人挑了日历里已有的一场会。 */
  eventId?: string
}

/** 应用还没重启时，主进程里还没有这条通道。 */
export const FA_MEETING_CHANNEL_UNAVAILABLE = 'FA 会议数据通道不可用，重启应用后生效'

/* 网关没办成的事怎么过桌面通道：错误对象过不了通道的边界，说明文字能。
 * 主进程把代码和说明交回来，预加载层把它写回一句带记号的说明再抛出，渲染层取出来。 */
export interface FaMeetingFailure {
  __faMeetingError: { code: string; message: string }
}

export function isFaMeetingFailure(value: unknown): value is FaMeetingFailure {
  return typeof value === 'object' && value !== null && '__faMeetingError' in value
}

const FA_MEETING_ERROR_PREFIX = 'fa-meeting:'

export function faMeetingFailureMessage(error: { code: string; message: string }): string {
  return `${FA_MEETING_ERROR_PREFIX}${JSON.stringify(error)}`
}

/** 从抛出的错误里取回代码；不是网关拦下的返回 null。 */
export function faMeetingErrorOf(error: unknown): { code: string; message: string } | null {
  if (!(error instanceof Error) || !error.message.startsWith(FA_MEETING_ERROR_PREFIX)) return null
  try {
    const parsed = JSON.parse(error.message.slice(FA_MEETING_ERROR_PREFIX.length)) as { code?: unknown; message?: unknown }
    return typeof parsed.code === 'string' && typeof parsed.message === 'string' ? { code: parsed.code, message: parsed.message } : null
  } catch {
    return null
  }
}

export interface FaMeetingApi {
  brief(eventId: string): Promise<FaMeetingBrief>
  /** 重新写要点。 */
  refreshBrief(eventId: string): Promise<FaMeetingBrief>
  /** 重新生成参会简报。 */
  refreshBriefReport(eventId: string): Promise<FaMeetingBriefReport>
  /** 导出参会简报：Word 一份，可选再加一份 PDF。两份都进文件库。 */
  exportBrief(eventId: string, options: { pdf: boolean }): Promise<FaMeetingBriefExports>
  /** 一条会议条目展开时看的内容。 */
  inboxItem(itemId: string): Promise<FaMeetingInboxView>
  /** 确认一条会议条目：草稿带上取舍；对不上项目的录制带上选的项目。 */
  confirmInbox(itemId: string, input?: { selection?: FaMeetingConfirmInput; link?: FaMeetingLinkInput }): Promise<{ id: string; status: string }>
  /** 驳回一条会议条目。 */
  rejectInbox(itemId: string): Promise<{ id: string; status: string }>
  /** 贴一个链接或会议号导入。dealId 是从哪个项目的“资料”里贴的。 */
  importMeeting(input: { text: string; dealId?: string | null }): Promise<{ records: FaMeetingRecordView[]; reasons: string[] }>
  /** 项目里的会议记录和简报。 */
  projectMeetings(dealId: string): Promise<{ items: FaMeetingProjectEntry[] }>
  status(): Promise<FaMeetingStatus>
}
