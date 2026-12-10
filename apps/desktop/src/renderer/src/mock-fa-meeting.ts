/**
 * 验证页里会议前后自动化的假数据，分三档：没有会、一场会、多场会。项目、机构、投资人和 mock-fa-data 里是同一批，都是虚构的。
 * 假的会议接口照网关的规矩走：确认把记录改成已确认、条目拿掉；驳回什么都不写；归到项目的录制过几秒出草稿；导入过的再导入不重复。
 * 网关没办成时，预加载层交回来的是一段带记号的错误，这里照那个样子抛。
 */
import {
  faMeetingFailureMessage,
  type FaMeetingApi,
  type FaMeetingBrief,
  type FaMeetingBriefExports,
  type FaMeetingBriefReport,
  type FaMeetingDraft,
  type FaMeetingEntrySummary,
  type FaMeetingInboxView,
  type FaMeetingProjectEntry,
  type FaMeetingProvider,
  type FaMeetingRecordState,
  type FaMeetingRecordView,
  type FaMeetingStatus,
  type FaMeetingTracklogChange,
} from '../../shared/fa-meeting'
import type { FaDataApi } from '../../shared/fa-data'
import type { FaInboxItemView, FaInboxStatus, FaTodayMeeting } from '../../shared/fa-workbench'

export type MockMeetingScenario = 'none' | 'one' | 'many'

type At = (daysAgo: number, hour?: number, minute?: number) => string

/** 归到项目以后，后台整理要等的时间（毫秒）。 */
const DRAFT_AFTER_MS = 3_000

const PROJECT = { dealId: 'deal-xingxi', projectRoomId: 'proj-xingxi', projectTitle: '星析科技' }
const FIRMS = {
  lanfeng: { id: 'firm-lanfeng', title: '澜峰资本', contact: { id: 'contacts-wang', title: '王珉，合伙人' } },
  hengyao: { id: 'firm-hengyao', title: '恒曜资本', contact: { id: 'contacts-zhou', title: '周叙，投资总监' } },
  qingkui: { id: 'firm-qingkui', title: '青楝资本', contact: { id: 'contacts-gu', title: '顾言，合伙人' } },
  qilin: { id: 'firm-qilin', title: '启林创投', contact: { id: 'contacts-lin', title: '林一舟，投资总监' } },
  fengrui: { id: 'firm-fengrui', title: '峰瑞远帆', contact: { id: 'contacts-chen', title: '陈砚秋，合伙人' } },
  yifeng: { id: 'firm-yifeng', title: '屹峰投资', contact: { id: 'contacts-sun', title: '孙牧，投资经理' } },
} as const
type Firm = (typeof FIRMS)[keyof typeof FIRMS]

const cite = (i: number, quote: string): { i: number; quote: string } => ({ i, quote })

/** 一场会的转写，六段。AT 是每一段离开始的秒数。 */
const SPEAKERS: readonly string[] = ['周律', '王珉', '王珉', '李展萍', '王珉', '王珉']
const LINES: readonly string[] = [
  '先谢谢王总的时间，今天大概四十五分钟。前一半请星析介绍续约的情况，后一半我们过一下数据包的清单。',
  '我们对企业服务这个方向一直有兴趣，星析的续约率在同类里是靠前的。',
  '毛利率的口径想再确认一下，去年年报里的数和 BP 里的差了三个点。',
  '口径说明这周内补一份，数据包也一起发。',
  '数据包这周内发我们一份，我们内部先过一遍，下周给你反馈。',
  '下周找个时间再聊一次，我拉上我们的投委会同事。',
]
const AT: readonly number[] = [0, 65, 130, 200, 260, 320]
const CITED = LINES.map((text, index) => ({ i: index + 1, at: AT[index]!, speaker: SPEAKERS[index]!, text }))

const draftOf = (at: At, truncated = false): FaMeetingDraft => ({
  minutes: [
    { text: '对方对企业服务方向有兴趣，认可续约率', sources: [cite(2, '星析的续约率在同类里是靠前的')] },
    { text: '对方要求说明去年毛利率口径', sources: [cite(3, '毛利率的口径想再确认一下')] },
  ],
  attitude: { disposition: 'interest', reason: '方向匹配、续约率靠前，但对毛利率口径有疑问。', sources: [cite(2, '一直有兴趣'), cite(3, '差了三个点')] },
  nextSteps: [
    { text: '我方发送数据包和毛利率口径说明', due: '2026-12-04', owner: 'us', sources: [cite(4, '数据包也一起发'), cite(5, '这周内发我们一份')] },
    { text: '对方内部过一遍后给反馈', due: null, owner: 'them', sources: [cite(5, '内部先过一遍')] },
    { text: '约下一次会议，对方拉上投委会同事', due: null, owner: 'us', sources: [cite(6, '拉上我们的投委会同事')] },
  ],
  owed: [
    { what: '数据包', owner: 'us', sources: [cite(4, '数据包也一起发')] },
    { what: '毛利率口径说明', owner: 'us', sources: [cite(3, '毛利率的口径'), cite(4, '口径说明这周内补一份')] },
  ],
  todos: [
    { title: '发数据包给澜峰资本', description: '', deadline: '2026-12-04', deadlineDefault: true, sources: [cite(5, '这周内发我们一份')] },
    { title: '补一份毛利率口径说明', description: '和 BP 对齐去年的口径', deadline: '2026-12-01', deadlineDefault: false, sources: [cite(4, '口径说明这周内补一份')] },
    { title: '约澜峰资本下一次会议', description: '', deadline: '2026-12-11', deadlineDefault: true, sources: [cite(6, '下周找个时间再聊一次')] },
  ],
  schedule: {
    title: '澜峰资本 · 三次会议', startTime: at(0, 18), endTime: at(0, 18, 45), meetingType: '投资人约见公司', locationType: '线上', locationAddress: 'https://meeting.example/x',
    sources: [cite(6, '下周找个时间再聊一次')],
  },
  tracklog: {
    followStatus: '持续跟进中', passReason: null,
    ticks: [{ item: 'bp', date: '2026-11-27', sources: [cite(5, '数据包这周内发我们一份')] }],
  },
  uncertain: [{ text: '续约率 92% 是前五大客户的口径还是全量的口径', reason: '会上两种说法都出现了' }],
  truncated,
})

/** 确认以后对接记录从什么样变成什么样。 */
const TRACKLOG_CHANGE: FaMeetingTracklogChange = {
  exists: true,
  before: {
    followStatus: '已路演', disposition: null, nextAction: '补一页续约口径说明', nextDueAt: '2026-12-01', owed: '续约口径说明',
    ticks: [{ label: '匿名概要', date: '2026-11-10' }],
  },
  after: {
    followStatus: '持续跟进中', disposition: '有兴趣', nextAction: '我方发送数据包和毛利率口径说明', nextDueAt: '2026-12-04', owed: '数据包；毛利率口径说明',
    ticks: [{ label: '匿名概要', date: '2026-11-10' }, { label: 'BP', date: '2026-11-27' }],
  },
}

export interface MockRecord {
  view: FaMeetingRecordView
  draft: FaMeetingDraft | null
}

/** 一条待确认的会议条目：哪种、属于哪条记录。 */
interface MockItem {
  id: string
  kind: 'link' | 'empty' | 'draft'
  recordId: string
  title: string
  meta: string | null
}

interface World {
  /** “今天的会”。 */
  meetings: FaTodayMeeting[]
  records: MockRecord[]
  items: MockItem[]
}

function fail(code: string, message: string): never {
  throw new Error(faMeetingFailureMessage({ code, message }))
}

const meeting = (id: string, title: string, firm: Firm, start: string, end: string | null, briefReady = false): FaTodayMeeting => ({
  id, dealId: PROJECT.dealId, projectRoomId: PROJECT.projectRoomId, projectTitle: PROJECT.projectTitle, title, notes: null, location: null,
  startedAt: start, endAt: end, allDay: false, meetingType: '投资人约见公司', institutionRoomId: null, institutionTitle: firm.title,
  firmId: firm.id, contactId: firm.contact.id, contactTitle: firm.contact.title, attendeeNames: ['李展萍', '周律'], state: 'ended',
  feedbackItemId: null, feedbackStatus: null, record: null, briefReady,
})

/** 进度是这三种的记录，在“等你确认”里有条目。 */
const HAS_ITEM: ReadonlySet<FaMeetingRecordState> = new Set(['drafted', 'unmatched', 'no_transcript'])
/** 进度是这三种的记录，原文已经写进项目。 */
const HAS_DOCUMENT: ReadonlySet<FaMeetingRecordState> = new Set(['drafted', 'confirmed', 'rejected'])

const record = (
  at: At, id: string, title: string, provider: FaMeetingProvider, start: string, end: string | null, state: FaMeetingRecordState,
  extra: Partial<FaMeetingRecordView> = {},
  truncated = false,
): MockRecord => ({
  view: {
    id, provider, title, startTime: start, endTime: end, participants: ['王珉', '周律'], remoteUrl: null,
    dealId: PROJECT.dealId, dealRoomId: PROJECT.projectRoomId, firmId: FIRMS.lanfeng.id, contactId: FIRMS.lanfeng.contact.id, eventId: null,
    state, inboxItemId: HAS_ITEM.has(state) ? `inbox-${id}` : null, inboxStatus: state === 'drafted' ? 'pending' : null,
    documentId: HAS_DOCUMENT.has(state) ? `doc-${id}` : null, error: null, ...extra,
  },
  draft: draftOf(at, truncated),
})

/** 确认以后写进对接记录的那几段，会议卡摘要用。 */
const summaryOfDraft = (draft: FaMeetingDraft): FaMeetingEntrySummary => ({
  minutes: draft.minutes.map((point) => point.text),
  nextSteps: draft.nextSteps.filter((step) => step.owner === 'us').map((step) => `${step.text}${step.due ? `（${step.due} 前）` : ''}`),
  owed: draft.owed.filter((item) => item.owner === 'us').map((item) => item.what),
  disposition: draft.attitude?.disposition ?? null,
  reason: draft.attitude?.reason ?? null,
})

const itemOf = (record: MockRecord): MockItem | null => {
  const { id, title, provider, state, inboxItemId } = record.view
  if (!inboxItemId) return null
  if (state === 'drafted') return { id: inboxItemId, kind: 'draft', recordId: id, title: `会后整理 · ${title}`, meta: PROJECT.projectTitle }
  const platform = provider === 'feishu' ? '飞书会议' : '腾讯会议'
  if (state === 'unmatched') return { id: inboxItemId, kind: 'link', recordId: id, title: `对不上项目的录制 · ${title}`, meta: platform }
  return { id: inboxItemId, kind: 'empty', recordId: id, title: `录制没有转写 · ${title}`, meta: null }
}

/** 三档里各有哪些会、哪些记录。at 是验证页的“今天几点”。truncated：草稿是不是只整理了转写的前一部分。 */
function worldOf(name: MockMeetingScenario, at: At, truncated = false): World {
  const first = meeting('meet-1', '澜峰资本 · 二次会议', FIRMS.lanfeng, at(0, 10), at(0, 10, 45), name !== 'none')
  const second = meeting('meet-2', '恒曜资本 · 初会', FIRMS.hengyao, at(0, 14), null)
  if (name === 'none') {
    // 老的会后反馈：这场会连着“等你确认”里的一条反馈，不是会议自动化出的。
    Object.assign(first, { feedbackItemId: 'b1', feedbackStatus: 'pending' })
    return { meetings: [first, second], records: [], items: [] }
  }
  const drafted = record(at, 'rec-1', '澜峰资本 · 二次会议', 'tencent-meeting', at(0, 10), at(0, 10, 45), 'drafted', { eventId: 'meet-1' }, truncated)
  if (name === 'one') return { meetings: [first, second], records: [drafted], items: [itemOf(drafted)!] }

  // 多场会：每一种进度各一场。
  const hengyao = record(at, 'rec-2', '恒曜资本 · 初会', 'feishu', at(0, 14), at(0, 15), 'confirmed', firmOf(FIRMS.hengyao, 'meet-2'))
  const third = meeting('meet-3', '青楝资本 · 跟投沟通', FIRMS.qingkui, at(0, 11), at(0, 11, 45), true)
  const working = record(at, 'rec-3', '青楝资本 · 跟投沟通', 'feishu', at(0, 11), at(0, 11, 45), 'drafting', firmOf(FIRMS.qingkui, 'meet-3'))
  const fourth = meeting('meet-4', '启林创投 · 电话沟通', FIRMS.qilin, at(0, 13, 30), at(0, 14))
  const silent = record(at, 'rec-4', '启林创投 · 电话沟通', 'tencent-meeting', at(0, 13, 30), at(0, 14), 'no_transcript', firmOf(FIRMS.qilin, 'meet-4'))
  const fifth = meeting('meet-5', '峰瑞远帆 · 初会', FIRMS.fengrui, at(0, 16, 30), at(0, 17, 15), true)
  const sixth = meeting('meet-6', '屹峰投资 · 电话沟通', FIRMS.yifeng, at(0, 9), at(0, 9, 30))
  const broken = record(at, 'rec-5', '屹峰投资 · 电话沟通', 'tencent-meeting', at(0, 9), at(0, 9, 30), 'failed', { ...firmOf(FIRMS.yifeng, 'meet-6'), error: '没有配置模型' })
  // 对不上任何一场会的录制：今天上午 8 点 55，没有哪场会在这个时间。
  const lost = record(at, 'rec-lost', '周叙的快速会议', 'feishu', at(0, 8, 55), at(0, 9, 25), 'unmatched', {
    dealId: null, dealRoomId: null, firmId: null, contactId: null, participants: ['周叙'],
  })
  const records = [drafted, hengyao, working, silent, broken, lost]
  return { meetings: [first, second, third, fourth, fifth, sixth], records, items: records.map(itemOf).filter((item): item is MockItem => item !== null) }
}

const firmOf = (firm: Firm, eventId: string): Partial<FaMeetingRecordView> => ({ eventId, firmId: firm.id, contactId: firm.contact.id })

const inboxViewOf = (item: MockItem, record: MockRecord, meetings: FaTodayMeeting[]): FaMeetingInboxView => {
  if (item.kind === 'draft') {
    return { kind: 'draft', record: record.view, candidates: [], evidence: [], reason: null, draft: record.draft, cited: CITED, tracklog: TRACKLOG_CHANGE }
  }
  if (item.kind === 'link') {
    // 时间对得上的会：开始时间和录制相差一个小时以内。
    const start = new Date(record.view.startTime ?? '').getTime()
    const candidates = meetings
      .filter((one) => Math.abs(new Date(one.startedAt).getTime() - start) <= 3_600_000)
      .map((one) => ({ eventId: one.id, score: 0 }))
    return { kind: 'link', record: record.view, candidates, evidence: [], reason: '录制的时间和参会人对不上任何一场会', draft: null, cited: [], tracklog: null }
  }
  return { kind: 'empty', record: record.view, candidates: [], evidence: [], reason: '平台上读不到这场录制的转写', draft: null, cited: [], tracklog: null }
}

const inboxItemOf = (item: MockItem, record: MockRecord): FaInboxItemView => {
  const unassigned = record.view.dealId === null
  const firm = Object.values(FIRMS).find((one) => one.id === record.view.firmId) ?? null
  return {
    id: item.id, kind: 'minutes', tier: 'single', status: 'pending', title: item.title, meta: item.meta, occurredAt: record.view.startTime ?? '',
    resolvedAt: null, projectRoomId: unassigned ? 'fa-meeting:unassigned' : PROJECT.projectRoomId, projectTitle: unassigned ? '' : PROJECT.projectTitle,
    institutionRoomId: null, institutionTitle: firm?.title ?? null, personRoomId: null, personName: null,
    feedback: null, signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null,
    detail: { kind: item.kind, recordId: record.view.id },
  }
}

/** 导出过的 Word / PDF：验证页里点过导出就记在这里。 */
const exportsOf = new Map<string, FaMeetingBriefExports>()

const briefOf = (one: FaTodayMeeting): FaMeetingBrief => ({
  eventId: one.id,
  meeting: { title: one.title, meetingType: one.meetingType, startTime: one.startedAt, endTime: one.endAt ?? one.startedAt, place: '线上', attendees: one.attendeeNames },
  project: { dealId: PROJECT.dealId, roomId: PROJECT.projectRoomId, title: PROJECT.projectTitle },
  firm: one.firmId ? { firmId: one.firmId, title: one.institutionTitle ?? '' } : null,
  contact: one.contactId && one.contactTitle ? { contactId: one.contactId, name: one.contactTitle.split('，')[0] ?? '', title: one.contactTitle.split('，')[1] ?? '' } : null,
  sections: [
    { key: 'firm', lines: [
      { text: '澜峰资本（Lanfeng Capital）' },
      { text: '机构性质：人民币；投资阶段：成长期；偏好赛道：企业服务' },
      { text: '投资人：王珉，合伙人' },
    ] },
    { key: 'history', lines: [
      { text: '跟进状态：已路演', source: 'tracklog:track-deal-xingxi-firm-lanfeng' },
      { text: '已经发过：匿名概要（11 月 10 日）', source: 'tracklog:track-deal-xingxi-firm-lanfeng' },
      { text: '11 月 20 日 反馈：想再看一下续约合同的期限分布。', source: 'feedback:track:1', at: '2026-11-20' },
      { text: '上次记的下一步：补一页续约口径说明（期限 12 月 1 日）' },
    ] },
    { key: 'others', lines: [{ text: '别的项目里的往来：曜途科技 · 待推荐 · 王珉' }] },
    { key: 'project', lines: [
      { text: '星析科技（星析智能科技（上海）有限公司） · 执行中 · B 轮 · 2 亿', source: 'deal:deal-xingxi' },
      { text: '赛道：企业服务' },
      { text: '一句话亮点：面向连锁零售的 AI 视觉质检，续约率 92%。' },
      { text: '负责人：李展萍；团队：李展萍、周律' },
      { text: '项目文件：星析科技-BP v3.2.pdf（bp）', source: 'file:bp-file', file: { fileId: 'file-11111111-1111-1111-1111-111111111111', documentId: 'doc-bp', name: '星析科技-BP v3.2.pdf' } },
      { text: '项目里的文档：星析科技六问', source: 'document:doc-six', file: { fileId: '', cloudDocumentId: 'doc-six', name: '星析科技六问' } },
    ] },
    { key: 'owed', lines: [
      { text: '待交付事项：续约口径说明' },
      { text: '答应过的下一步：补一页续约口径说明' },
      { text: '还没做完的待办：补一页续约口径说明（12 月 1 日 18:00，李展萍）' },
    ] },
  ],
  points: {
    state: 'ready',
    items: [
      { text: '对方上次要的续约口径说明还没给，这次开会前要备好。', sources: ['tracklog:track-deal-xingxi-firm-lanfeng', 'feedback:track:1'] },
      { text: '接着聊数据包清单，别再从头介绍。', sources: ['deal:deal-xingxi'] },
    ],
  },
  report: {
    state: 'ready',
    report: {
      opening: '澜峰对企业服务有兴趣，上次要的续约口径还没给他们，这次先补上再谈数据包。',
      openingSources: ['firm:lanfeng'],
      audience: 'associate',
      blocks: [
        { kind: 'paragraph', title: '背景', text: '星析科技做连锁零售的 AI 视觉质检，B 轮。澜峰资本是社会资本，关注企业服务，上次路演后认可续约率，对毛利率口径有疑问。这次要推进到数据包和下一轮管理层访谈。', claims: [{ text: '星析科技做连锁零售的 AI 视觉质检，B 轮。澜峰资本是社会资本，关注企业服务，上次路演后认可续约率，对毛利率口径有疑问。这次要推进到数据包和下一轮管理层访谈。', sources: ['deal:xingxi', 'firm:lanfeng', 'file:bp-file'] }] },
        { kind: 'list', title: '上次说到哪', claims: [
          { text: '11 月 20 日对方认可续约率在同类靠前。', sources: ['feedback:track:1'] },
          { text: '11 月 20 日对方要求补毛利率口径说明，还没给。', sources: ['feedback:track:1', 'tracklog:track-deal-xingxi-firm-lanfeng'] },
          { text: '上次答应的下一步：补一页续约口径说明。', sources: ['tracklog:track-deal-xingxi-firm-lanfeng'] },
        ] },
        { kind: 'list', title: '今天的议题', claims: [
          { text: '补上续约口径和毛利率说明。', sources: ['tracklog:track-deal-xingxi-firm-lanfeng'] },
          { text: '把数据包清单定下来。', sources: ['deal:xingxi'] },
          { text: '约下一轮管理层访谈的时间。', sources: [] },
        ] },
        { kind: 'qa', title: '要问的问题', questions: ['续约口径还有哪些疑问？', '这轮希望什么样的领投？'], claims: [
          { text: '对方上次明确提过口径不一致，答上来说明这一关过了。', sources: ['feedback:track:1'] },
          { text: '确认对方能不能自己领投，决定下一步推哪几家。', sources: ['firm:lanfeng'] },
        ] },
        { kind: 'paragraph', title: '分寸', text: '续约率和毛利率口径都还没有定论，今天不要许诺具体数字。估值口径还没内部统一，不要主动提。', claims: [{ text: '续约率和毛利率口径都还没有定论，今天不要许诺具体数字。估值口径还没内部统一，不要主动提。', sources: ['tracklog:track-deal-xingxi-firm-lanfeng'] }] },
      ],
    },
    shareable: null,
    generatedAt: one.startedAt,
  },
  exports: exportsOf.get(one.id) ?? { docx: null, pdf: null },
})

/** 验证页里让简报一开始就显示“导出过”：地址带 ?brief=exported 时用。 */
export function markBriefExported(meetingId: string): void {
  const at = new Date().toISOString()
  exportsOf.set(meetingId, {
    docx: { fileId: `brief-docx-${meetingId}`, originalName: `星析科技 · 会前简报 · ${at.slice(0, 10)}.docx`, at },
    pdf: { fileId: `brief-pdf-${meetingId}`, originalName: `星析科技 · 会前简报 · ${at.slice(0, 10)}.pdf`, at },
  })
}

export interface MockMeetings {
  /** 交给工作台最外层的假会议接口。 */
  api: FaMeetingApi
  /** “今天的会”，带着各自的记录到了哪一步。 */
  todayMeetings(): FaTodayMeeting[]
  /** “等你确认”里还在等的会议条目。 */
  inboxItems(): FaInboxItemView[]
  /** 做过什么：确认、驳回、导入、重写要点。断言用。 */
  calls: string[]
}

export function mockMeetings(
  scenario: MockMeetingScenario,
  at: At,
  options: { feishuPausedUntil?: string | null; truncated?: boolean } = {},
): MockMeetings {
  const world = worldOf(scenario, at, options.truncated ?? false)
  const records = new Map(world.records.map((record) => [record.view.id, record]))
  /** 一场会的简报要点现在是哪一步。不在里面的都是写好了。 */
  const pointStates = new Map<string, FaMeetingBrief['points']['state']>()
  const calls: string[] = []

  const recordOf = (id: string): MockRecord => {
    const record = records.get(id)
    if (!record) fail('not_found', '这场会的记录不在了')
    return record
  }
  const entryOf = (itemId: string): { item: MockItem; record: MockRecord } => {
    const item = world.items.find((one) => one.id === itemId)
    if (!item) fail('not_found', '没有这一条')
    return { item, record: recordOf(item.recordId) }
  }
  /** 归到项目以后的后台整理：过几秒出草稿，进“等你确认”。 */
  const draftLater = (record: MockRecord): void => {
    window.setTimeout(() => {
      const id = record.view.id
      record.view = { ...record.view, state: 'drafted', inboxItemId: `inbox-${id}-draft`, inboxStatus: 'pending', documentId: `doc-${id}` }
      world.items.push({ id: `inbox-${id}-draft`, kind: 'draft', recordId: id, title: `会后整理 · ${record.view.title}`, meta: PROJECT.projectTitle })
    }, DRAFT_AFTER_MS)
  }

  const api: FaMeetingApi = {
    inboxItem: async (itemId) => {
      const { item, record } = entryOf(itemId)
      return inboxViewOf(item, record, world.meetings)
    },
    confirmInbox: async (itemId, input) => {
      const { item, record } = entryOf(itemId)
      calls.push(`confirm:${itemId}`)
      if (item.kind === 'empty') fail('confirm_blocked', '这场录制没有可以确认的东西')
      world.items.splice(world.items.indexOf(item), 1)
      if (item.kind === 'link') {
        const link = input?.link
        if (!link?.dealId) fail('invalid_input', '要先选一个项目')
        const chosen = world.meetings.find((one) => one.id === link.eventId) ?? null
        record.view = {
          ...record.view, dealId: link.dealId, dealRoomId: PROJECT.projectRoomId, eventId: link.eventId ?? null,
          firmId: chosen?.firmId ?? link.firmId ?? null, contactId: chosen?.contactId ?? link.contactId ?? null,
          state: 'drafting', inboxStatus: null, inboxItemId: null,
        }
        draftLater(record)
      } else {
        record.view = { ...record.view, state: 'confirmed', inboxStatus: 'confirmed' }
      }
      return { id: itemId, status: 'confirmed' }
    },
    rejectInbox: async (itemId) => {
      const { item, record } = entryOf(itemId)
      calls.push(`reject:${itemId}`)
      world.items.splice(world.items.indexOf(item), 1)
      record.view = { ...record.view, state: item.kind === 'draft' ? 'rejected' : 'ignored', inboxStatus: item.kind === 'draft' ? 'rejected' : null, error: null }
      return { id: itemId, status: 'rejected' }
    },
    brief: async (eventId) => {
      const one = world.meetings.find((meeting) => meeting.id === eventId)
      if (!one) fail('not_found', '这场会不在你的日历里')
      calls.push(`brief:${eventId}`)
      const brief = briefOf(one)
      const state = pointStates.get(eventId)
      return state ? { ...brief, points: { ...brief.points, state } } : brief
    },
    refreshBrief: async (eventId) => {
      const one = world.meetings.find((meeting) => meeting.id === eventId)
      if (!one) fail('not_found', '这场会不在你的日历里')
      calls.push(`rewrite:${eventId}`)
      pointStates.set(eventId, 'ready')
      return briefOf(one)
    },
    refreshBriefReport: async (eventId) => {
      const one = world.meetings.find((meeting) => meeting.id === eventId)
      if (!one) fail('not_found', '这场会不在你的日历里')
      calls.push(`rewrite-report:${eventId}`)
      return briefOf(one).report as FaMeetingBriefReport
    },
    exportBrief: async (eventId, options) => {
      const one = world.meetings.find((meeting) => meeting.id === eventId)
      if (!one) fail('not_found', '这场会不在你的日历里')
      calls.push(`export:${eventId}:${options.pdf ? 'pdf' : 'docx'}`)
      const current = exportsOf.get(eventId) ?? { docx: null, pdf: null }
      const at = new Date().toISOString()
      const next: FaMeetingBriefExports = {
        docx: current.docx ?? { fileId: `brief-docx-${eventId}`, originalName: `${PROJECT.projectTitle} · 会前简报 · ${at.slice(0, 10)}.docx`, at },
        pdf: options.pdf ? (current.pdf ?? { fileId: `brief-pdf-${eventId}`, originalName: `${PROJECT.projectTitle} · 会前简报 · ${at.slice(0, 10)}.pdf`, at }) : current.pdf,
      }
      exportsOf.set(eventId, next)
      return next
    },
    importMeeting: async ({ text, dealId }) => {
      const value = text.trim()
      calls.push(`import:${value}`)
      if (!value) fail('invalid_input', '要贴一个链接或会议号')
      if (dealId && dealId !== PROJECT.dealId) fail('not_found', '项目不在了')
      if (options.feishuPausedUntil) fail('quota_exceeded', '额度用完')
      if (!/feishu\.cn|^\d{9,12}$/u.test(value)) fail('not_found', '认不出这个链接或会议号')
      const existing = records.get('rec-imported')
      if (existing) return { records: [existing.view], reasons: [] }
      const record: MockRecord = {
        view: {
          id: 'rec-imported', provider: 'feishu', title: '和客户吃饭时录的', startTime: at(1, 19), endTime: at(1, 19, 40), participants: ['王珉'],
          remoteUrl: value, dealId: PROJECT.dealId, dealRoomId: PROJECT.projectRoomId, firmId: FIRMS.lanfeng.id, contactId: FIRMS.lanfeng.contact.id, eventId: null,
          state: 'drafting', inboxItemId: null, inboxStatus: null, documentId: null, error: null,
        },
        draft: draftOf(at),
      }
      records.set(record.view.id, record)
      draftLater(record)
      return { records: [record.view], reasons: [] }
    },
    projectMeetings: async (dealId) => {
      const entries: FaMeetingProjectEntry[] = []
      for (const { view, draft } of records.values()) {
        if (view.dealId !== dealId || view.state === 'unmatched' || view.state === 'ignored') continue
        const confirmed = view.state === 'confirmed' && draft !== null
        entries.push({
          kind: 'record', id: view.id, title: view.title, at: view.startTime, provider: view.provider, state: view.state, documentId: view.documentId,
          eventId: view.eventId, inboxItemId: view.inboxItemId, inboxStatus: view.inboxStatus, error: view.error,
          minutes: view.state === 'confirmed' ? draft?.minutes.map((point) => point.text) ?? null : null,
          participants: view.participants,
          todoCount: confirmed ? draft.todos.length : 0,
          // 验证页里已确认的会关联这个项目现有的待办，用来看卡片上的待办链接。
          todoIds: confirmed ? ['todo-t3', 'todo-t2', 'todo-t1'] : [],
          summary: confirmed ? summaryOfDraft(draft) : null,
        })
      }
      for (const one of world.meetings) {
        if (!one.briefReady) continue
        entries.push({
          kind: 'brief', id: one.id, title: one.title, at: one.startedAt, provider: null, state: 'ready', documentId: null,
          eventId: one.id, inboxItemId: null, inboxStatus: null, error: null, minutes: null,
          participants: [], todoCount: 0, todoIds: [], summary: null,
        })
      }
      return { items: entries.sort((left, right) => (right.at ?? '').localeCompare(left.at ?? '')) }
    },
    status: async (): Promise<FaMeetingStatus> => ({
      providers: [
        { provider: 'tencent-meeting', connected: true, reason: null, lastSyncAt: at(0, 9), pausedUntil: null },
        { provider: 'feishu', connected: true, reason: null, lastSyncAt: at(0, 8), pausedUntil: options.feishuPausedUntil ?? null },
      ],
    }),
  }

  return {
    api,
    calls,
    todayMeetings: () => [...world.meetings].sort((left, right) => left.startedAt.localeCompare(right.startedAt)).map((one) => {
      const record = [...records.values()].find(({ view }) => view.eventId === one.id)
      const status: FaInboxStatus | null = record?.view.inboxStatus ?? null
      return {
        ...one,
        feedbackItemId: status === 'pending' ? record?.view.inboxItemId ?? null : one.feedbackItemId,
        feedbackStatus: status ?? one.feedbackStatus,
        record: record ? { id: record.view.id, state: record.view.state, documentId: record.view.documentId, error: record.view.error } : null,
      }
    }),
    inboxItems: () => world.items.map((item) => inboxItemOf(item, recordOf(item.recordId))),
  }
}

/**
 * 把这几场会写进新表的日程：和真实应用一样，“今天的会”读的就是那张表，
 * 对不上项目的录制挑“日历里的会”时，也是从那里找到那场会。
 */
export function addMeetingsToCalendar(data: FaDataApi, meetings: MockMeetings): void {
  for (const one of meetings.todayMeetings()) {
    void data.create('calendar_events', {
      id: one.id, deal_id: one.dealId, firm_id: one.firmId, contact_id: one.contactId, is_custom: false, custom_meeting_name: null,
      meeting_type: one.meetingType, meeting_name: one.title, start_time: one.startedAt, end_time: one.endAt, location_type: '线上', location_address: '',
      attendees: ['p-lizp'], created_by: 'p-lizp', notes: '',
    } as never)
  }
}
