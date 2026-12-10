/**
 * 会议前后自动化的数据形状。这里只有类型和常量，没有逻辑。
 * 工作过程的表（会议记录、简报）只在本机；确认以后的结果才写进新表。
 */

export type FaMeetingProvider = "tencent-meeting" | "feishu";

export const FA_MEETING_PROVIDER_LABEL: Readonly<Record<FaMeetingProvider, string>> = {
  "tencent-meeting": "腾讯会议",
  feishu: "飞书",
};

/** 对不上项目的录制还没有项目。待确认条目的项目栏一定要有值，先写这个记号。 */
export const FA_MEETING_UNASSIGNED = "fa-meeting:unassigned";

export type FaMeetingRecordState =
  | "unmatched"
  | "ready"
  | "drafting"
  | "drafted"
  | "confirmed"
  | "rejected"
  | "no_transcript"
  | "failed"
  | "ignored";

/** 转写的一段。i 从 1 起；at 是会议开始后的秒数。 */
export interface FaMeetingSegment {
  i: number;
  at: number;
  speaker: string;
  text: string;
}

/** 平台上的一场会或一份录制，还没取内容。 */
export interface FaMeetingRemote {
  provider: FaMeetingProvider;
  remoteId: string;
  remoteUrl: string | null;
  title: string;
  startTime: Date | null;
  endTime: Date | null;
  participants: string[];
  /** 飞书上这场会的会议编号；不是从会议来的（比如本机上传生成的妙记）是空的。 */
  meetingId: string | null;
  /** 飞书上这场会关联的妙记；没有妙记、只有智能纪要时是空的。 */
  minuteToken: string | null;
  /** 飞书上这场会关联的智能纪要。 */
  noteId: string | null;
}

/** 从平台取到的内容。 */
export interface FaMeetingContent {
  segments: FaMeetingSegment[];
  platformMinutes: string | null;
  platformTodos: string[];
  participants: string[];
  /** 会上说定了的下一场会，平台自己认出来的；没有是空。 */
  url: string | null;
}

/** 来源：转写的第几段，加那一段里的一句原话。 */
export interface FaMeetingSource {
  i: number;
  quote: string;
}

export interface FaMeetingPoint {
  text: string;
  sources: FaMeetingSource[];
}

export interface FaMeetingTodoDraft {
  title: string;
  description: string;
  /** 带时区的 ISO 时间。 */
  deadline: string;
  /** 助手没给出截止时间，这一条用的是默认值。 */
  deadlineDefault: boolean;
  sources: FaMeetingSource[];
}

export interface FaMeetingScheduleDraft {
  title: string;
  startTime: string;
  endTime: string;
  meetingType: string;
  locationType: string;
  locationAddress: string;
  sources: FaMeetingSource[];
}

export interface FaMeetingTickDraft {
  /** 勾的名字，和对接记录的列对得上：teaser、nda、bp、dp、fm、dd、ts_issued、ts_signed、spa_issued、spa_signed、payment。 */
  item: string;
  date: string;
  sources: FaMeetingSource[];
}

export interface FaMeetingTracklogDraft {
  followStatus: string | null;
  /** 跟进状态改成 Pass 时，原因。 */
  passReason: string | null;
  ticks: FaMeetingTickDraft[];
}

export interface FaMeetingUncertain {
  text: string;
  /** 为什么没进草稿。 */
  reason: string;
}

/** 助手整理出来、程序核对过的草稿。 */
export interface FaMeetingDraft {
  minutes: FaMeetingPoint[];
  attitude: { disposition: string; reason: string; sources: FaMeetingSource[] } | null;
  nextSteps: Array<{ text: string; due: string | null; owner: "us" | "them"; sources: FaMeetingSource[] }>;
  owed: Array<{ what: string; owner: "us" | "them"; sources: FaMeetingSource[] }>;
  todos: FaMeetingTodoDraft[];
  schedule: FaMeetingScheduleDraft | null;
  tracklog: FaMeetingTracklogDraft | null;
  uncertain: FaMeetingUncertain[];
  /** 转写太长，只整理了前一部分。 */
  truncated: boolean;
}

/** 待确认条目里属于会议的专属内容。草稿本身在会议记录里，这里只放指针。 */
export type FaMeetingInboxPayload =
  /** 对不上项目的录制，等人选项目。 */
  | { kind: "link"; recordId: string }
  /** 平台上没有可读的转写。 */
  | { kind: "empty"; recordId: string; reason: string }
  /** 会后整理的草稿。 */
  | { kind: "draft"; recordId: string };

/** 确认草稿时人的取舍。没给的就是全要。 */
export interface FaMeetingSelection {
  /** 不要的待办，在草稿里的序号，从 0 起。 */
  skipTodos?: number[];
  /** 不要新日程。 */
  skipSchedule?: boolean;
  /** 人改了态度。 */
  disposition?: string;
  /** 不改对接记录的跟进状态。 */
  skipFollowStatus?: boolean;
}

/** 简报里的一行。source 是它出自哪一条记录，界面上用来标来源。 */
/** 这一行涉及的文件：点来源卡里的这一行走它。打开文件要用，不交给模型。 */
export interface FaBriefFile {
  /** 文件库条目编号；线上旧文件没有时为空串。 */
  fileId: string;
  /** 项目文件记录的编号：本地没有原件时按它去云端取。 */
  documentId?: string;
  /** 云文档的编号。有它按云文档打开，能跳到具体一段。 */
  cloudDocumentId?: string;
  name: string;
}

export interface FaBriefLine {
  text: string;
  /** 时间，ISO。 */
  at?: string;
  source?: string;
  file?: FaBriefFile;
}

export interface FaBriefSection {
  key: string;
  lines: FaBriefLine[];
}

export interface FaMeetingBriefPoint {
  text: string;
  /** 出自简报里哪一条记录。 */
  sources: string[];
}

/** 会前简报。正文现算；要点由助手写，按数据的指纹缓存。 */
export interface FaMeetingBrief {
  eventId: string;
  meeting: {
    title: string;
    meetingType: string;
    startTime: string;
    endTime: string;
    place: string;
    attendees: string[];
  };
  project: { dealId: string; roomId: string; title: string } | null;
  firm: { firmId: string; title: string } | null;
  contact: { contactId: string; name: string; title: string } | null;
  sections: FaBriefSection[];
  points: { state: "ready" | "pending" | "failed" | "none"; items: FaMeetingBriefPoint[] };
  /** 助手写的参会简报。没配模型、或还没到会前 72 小时以外的时候是 none。 */
  report: FaMeetingBriefReport;
  /** 导出过的 Word 和 PDF：文件库编号、文件名、导出时间。没导出过是 null。 */
  exports: FaMeetingBriefExports;
}

/** 简报里一句话和它凭借的记录。来源是记录编号，例如 deal:编号、tracklog:编号。 */
export interface FaMeetingReportClaim {
  text: string;
  sources: string[];
}

/** 参会简报的一段。kind 定这一段怎么画：段落、清单、问答。每句都带着凭据。 */
export interface FaMeetingReportBlock {
  kind: "paragraph" | "list" | "qa";
  title: string;
  /** list 是每行一条。 */
  claims: FaMeetingReportClaim[];
  /** 段落式（背景、分寸）用。 */
  text?: string;
  /** qa 时每条的“问”，claims 里是“问”对应的“怎么答 / 理由”。 */
  questions?: string[];
}

/** 参会简报：给谁看、看什么，以及替用户挑出来要问的问题。 */
export interface FaMeetingReport {
  /** 一句话：为什么是这家、为什么现在，给开场用。 */
  opening: string;
  /** 开场那一句凭借的记录。 */
  openingSources: string[];
  /** 这份是给谁看的。 */
  audience: "associate" | "founder";
  /** 五段：背景、上次说到哪、今天的议题、要问的问题、分寸。 */
  blocks: FaMeetingReportBlock[];
}

export interface FaMeetingBriefReport {
  state: "ready" | "pending" | "failed" | "none";
  /** 写不出时的原因。 */
  error?: string;
  report: FaMeetingReport | null;
  /** 对外版，Markdown 正文。已经不用了，一直是 null，留着是数据库和旧数据的形状。 */
  shareable: string | null;
  generatedAt: string | null;
}

export interface FaMeetingBriefExports {
  docx: { fileId: string; originalName: string; at: string } | null;
  pdf: { fileId: string; originalName: string; at: string } | null;
}

/** 一场会在自动化里到了哪一步。给“今天的会”用。没有会议记录、只出过简报的会，recordId 和 provider 是空的，state 是 none。 */
export interface FaMeetingState {
  recordId: string | null;
  provider: FaMeetingProvider | null;
  state: FaMeetingRecordState | "none";
  /** 这一场的待确认条目；没有是 null。 */
  inboxItemId: string | null;
  inboxStatus: "pending" | "confirmed" | "rejected" | null;
  documentId: string | null;
  error: string | null;
  briefReady: boolean;
}

/** 自动化的状态：两个平台连没连上，上次同步是什么时候。 */
export interface FaMeetingStatus {
  providers: Array<{
    provider: FaMeetingProvider;
    connected: boolean;
    /** 没连上的原因。 */
    reason: string | null;
    lastSyncAt: string | null;
    /** 自动搜索停到什么时候（额度用完时）。 */
    pausedUntil: string | null;
  }>;
}

/** 一场会的记录给界面看的样子。 */
export interface FaMeetingRecordView {
  id: string;
  provider: FaMeetingProvider;
  title: string;
  startTime: string | null;
  endTime: string | null;
  participants: string[];
  remoteUrl: string | null;
  dealId: string | null;
  dealRoomId: string | null;
  firmId: string | null;
  contactId: string | null;
  eventId: string | null;
  state: FaMeetingRecordState;
  inboxItemId: string | null;
  inboxStatus: "pending" | "confirmed" | "rejected" | null;
  documentId: string | null;
  error: string | null;
}

/** 草稿里引到的那一段转写。 */
export interface FaMeetingCitedSegment {
  i: number;
  at: number;
  speaker: string;
  text: string;
}

export interface FaMeetingTracklogState {
  followStatus: string | null;
  disposition: string | null;
  nextAction: string | null;
  nextDueAt: string | null;
  owed: string | null;
  ticks: Array<{ label: string; date: string | null }>;
}

/** 确认以后对接记录从什么样变成什么样。 */
export interface FaMeetingTracklogChange {
  exists: boolean;
  before: FaMeetingTracklogState;
  after: FaMeetingTracklogState;
}

/** 一条会议条目展开时要看的全部内容。 */
export interface FaMeetingInboxView {
  kind: FaMeetingInboxPayload["kind"];
  record: FaMeetingRecordView;
  /** 对不上项目时：按时间对得上的会和分数，分数高的在前。选项目时照它预选。 */
  candidates: Array<{ eventId: string; score: number }>;
  evidence: string[];
  /** 平台上没有可读的转写时的原因。 */
  reason: string | null;
  draft: FaMeetingDraft | null;
  cited: FaMeetingCitedSegment[];
  tracklog: FaMeetingTracklogChange | null;
}

/** 项目里和会议有关的东西：导入的会议记录，和出过要点的简报。给“资料”和“动态”用。 */
export interface FaMeetingProjectEntry {
  kind: "record" | "brief";
  id: string;
  title: string;
  at: string | null;
  provider: FaMeetingProvider | null;
  state: string;
  documentId: string | null;
  eventId: string | null;
  inboxItemId: string | null;
  inboxStatus: "pending" | "confirmed" | "rejected" | null;
  error: string | null;
  /** 人确认过的纪要。 */
  minutes: string[] | null;
  /** 参会人：演讲者文件名里的名字，或者平台给的参会人。 */
  participants: string[];
  /** 这场会确认以后建成的待办数。没确认、或者待办已经删掉的都是 0。 */
  todoCount: number;
  /** 这场会确认以后建成的待办，已经删掉的不在内。 */
  todoIds: string[];
  /** 确认时写进对接记录、摘要那一块用的几段：纪要、下一步、待交付事项、态度和原因。没确认时都是空的。 */
  summary: FaMeetingEntrySummary | null;
}

/** 确认这场会时写进对接记录的内容，给项目动态和概览的会议卡用。 */
export interface FaMeetingEntrySummary {
  minutes: string[];
  /** 我方的下一步，带截止日时写成“某日前”。 */
  nextSteps: string[];
  /** 我方要交的东西。 */
  owed: string[];
  disposition: string | null;
  reason: string | null;
}
