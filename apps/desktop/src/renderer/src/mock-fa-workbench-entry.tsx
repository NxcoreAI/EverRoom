// 临时入口：纯浏览器里挂 FA 工作台，数据是原型 demo 里的虚构数据，用来逐页验证界面。
// 地址带 ?meetings=none|one|many 时，“今天的会”和“等你确认”里有会议自动化的数据（none 是默认，和原来一样）；
// 再带 &paused 时飞书会议的搜索额度是用完的状态。
import { createRoot } from 'react-dom/client'

import type {
  FaInboxItemView,
  FaInstitutionProfileView,
  FaMaterialItem,
  FaProjectWorkbenchView,
  FaSidebarView,
  FaTimelineEntry,
  FaTodayTask,
  FaTodayView,
} from '../../shared/fa-workbench'
import type { FaWorkbenchClient } from './fa-workbench/api'
import type { FaResourceName } from '../../shared/fa-data'
import { ContextRoomStateProvider } from './components/context-room/ContextRoomStateProvider'
import { LocaleProvider } from './i18n/LocaleContext'
import { AccountProvider } from './state/AccountContext'
import i18n from './i18n/i18next'
import { useEffect, useState } from 'react'
import { FaSidebar } from './fa-workbench/FaSidebar'
import { FaDialogs, openFaDialog } from './fa-workbench/dialogs/FaDialogs'
import { withSettingsMocks } from './mock-nxcore-settings'
import { mockFaData, mockSummary } from './mock-fa-data'
import { mockMatch } from './mock-fa-match'
import { addMeetingsToCalendar, mockMeetings, type MockMeetingScenario } from './mock-fa-meeting'
import { FaWorkbenchPage } from './fa-workbench/FaWorkbenchPage'
import { FaWorkbenchProvider, useFaWorkbench } from './fa-workbench/FaWorkbenchContext'
import { requestFaBlock } from './fa-workbench/content/blockRequest'
import type { FaContentBlock } from './fa-workbench/content/FaProjectContent'
import { FaOwnershipProvider } from './fa-workbench/ownership/FaOwnershipContext'
import zh from './i18n/locales/zh-CN/faWorkbench.json'
import en from './i18n/locales/en-US/faWorkbench.json'
import '@/styles/tokens.css'
import './styles.css'

i18n.addResourceBundle('zh-CN', 'faWorkbench', zh, true, true)
i18n.addResourceBundle('en-US', 'faWorkbench', en, true, true)

const DAY = 86_400_000

// 过滤偏好引导每个服务只弹一次，验证页里直接标成已引导。
window.localStorage.setItem('nxcore:filter-guide:guided', JSON.stringify(['gmail', 'outlook', 'google-calendar', 'google-docs', 'notion', 'feishu', 'tencent-meeting']))
const midnight = new Date()
midnight.setHours(0, 0, 0, 0)
/** 今天 days 天前的 hour 点。 */
const at = (daysAgo: number, hour = 9, minute = 0) =>
  new Date(midnight.getTime() - daysAgo * DAY + hour * 3_600_000 + minute * 60_000).toISOString()

const XINGXI = 'proj-xingxi'
const LANFENG = 'inst-lanfeng'
const ENGAGEMENT = (institutionRoomId: string, title: string, values: Partial<FaInboxItemView['engagement']> & object = {}) => ({
  id: `eng-${institutionRoomId}`,
  projectRoomId: XINGXI,
  institutionRoomId,
  institutionTitle: title,
  personRoomId: null,
  personName: '王珉',
  step: '二次会议',
  disposition: 'interest' as const,
  displayDisposition: 'interest' as const,
  reasons: null,
  lastContactAt: at(0, 10),
  nextAction: '发数据室清单',
  nextDueAt: at(1),
  owed: null,
  reopenCondition: null,
  note: null,
  status: 'active' as const,
  ...values,
})

const inboxItem = (values: Partial<FaInboxItemView> & Pick<FaInboxItemView, 'id' | 'tier' | 'title' | 'occurredAt' | 'projectRoomId'>): FaInboxItemView => ({
  kind: 'feedback',
  status: 'pending',
  meta: '星析科技',
  projectTitle: '星析科技',
  institutionRoomId: LANFENG,
  resolvedAt: null,
  personRoomId: null,
  personName: '王珉',
  feedback: {
    id: `fb-${values.id}`,
    meetingAt: values.occurredAt,
    disposition: 'interest',
    passReasons: [],
    reopenConditions: null,
    projectUpdates: null,
    personSignals: null,
    institutionSignals: null,
  },
  signal: null,
  proposal: { lead: null, scheduleActionId: null, engagement: null, task: null },
  engagement: null,
  writes: null,
  institutionTitle: values.institutionRoomId === LANFENG ? '澜峰资本' : values.institutionRoomId === 'inst-yifeng' ? '屹峰投资' : '青楝资本',
  ...values,
})

const items: FaInboxItemView[] = [
  inboxItem({
    id: 's1', tier: 'single', title: '屹峰投资 · 电话反馈', occurredAt: at(1, 16, 14), projectRoomId: XINGXI, institutionRoomId: 'inst-yifeng',
    meta: '星析科技 · 孙牧 · 昨天 16:00',
    feedback: {
      id: 'fb-s1', meetingAt: at(1, 16), disposition: 'pass', passReasons: ['no_dry_powder'], reopenConditions: null,
      projectUpdates: '屹峰二号已停止新投，本轮无法参与', personSignals: null, institutionSignals: '屹峰二号已停止新投',
    },
  }),
  inboxItem({
    id: 'b1', tier: 'batch', title: '澜峰资本 · 二次会议反馈', occurredAt: at(0, 10, 52), projectRoomId: XINGXI, institutionRoomId: LANFENG,
    meta: '星析科技 · 今天 10:00–10:45 · 录音 43 分钟',
    engagement: ENGAGEMENT(LANFENG, '澜峰资本', { displayDisposition: 'pending', owed: '数据室清单 · 对方本周内要' }),
    feedback: {
      id: 'fb-b1', meetingAt: at(0, 10), disposition: 'strong_interest', passReasons: [], reopenConditions: null,
      projectUpdates: '对方本周内要数据室清单，12-02 上立项会', personSignals: '关注前五大客户集中度与续约', institutionSignals: null,
    },
    proposal: {
      lead: '澜峰资本二次会议的反馈整理好了，等你确认。',
      scheduleActionId: 'meet-1',
      engagement: { step: '推进中', nextAction: '发数据室清单' },
      task: { title: '发数据室清单给王珉', assignee: '李展萍', dueAt: at(1, 11) },
    },
  }),
  inboxItem({
    id: 'b2', tier: 'batch', title: '青楝资本 · 跟投沟通反馈', occurredAt: at(1, 11, 38), projectRoomId: XINGXI, institutionRoomId: 'inst-qingkui',
    meta: '星析科技 · 昨天 11:00 · 录音 28 分钟',
    engagement: ENGAGEMENT('inst-qingkui', '青楝资本', { personName: '顾言', step: '跟投沟通', displayDisposition: 'pending' }),
    feedback: {
      id: 'fb-b2', meetingAt: at(1, 11), disposition: 'interest', passReasons: [], reopenConditions: null,
      projectUpdates: '拟跟投 5,000 万，12-05 前出跟投意向函', personSignals: null, institutionSignals: '老股东跟投意愿明确',
    },
    proposal: { lead: null, scheduleActionId: null, engagement: null, task: { title: '收青楝资本跟投意向函', assignee: null, dueAt: at(9) } },
  }),
  inboxItem({
    id: 'b3', tier: 'batch', title: '启林创投 · 电话反馈', occurredAt: at(1, 15, 21), projectRoomId: XINGXI, institutionRoomId: 'inst-qilin',
    meta: '星析科技 · 昨天 15:00 · 录音 17 分钟',
    engagement: ENGAGEMENT('inst-qilin', '启林创投', { personName: '林一舟', step: '电话初筛', displayDisposition: 'pending', owed: '前五大客户续约补充材料' }),
    feedback: {
      id: 'fb-b3', meetingAt: at(1, 15), disposition: 'watch', passReasons: ['traction_weak'], reopenConditions: '续约情况补充后再推进',
      projectUpdates: '补充前五大客户续约情况后再推进', personSignals: '关注前五大客户续约与大客户依赖', institutionSignals: null,
    },
    proposal: { lead: null, scheduleActionId: null, engagement: null, task: { title: '发前五大客户续约补充材料给林一舟', assignee: '李展萍', dueAt: at(0, 18) } },
  }),
  inboxItem({
    id: 's3', tier: 'single', title: '澜峰资本 · 机构信号', occurredAt: at(1, 9, 10), kind: 'signal', projectRoomId: XINGXI, institutionRoomId: LANFENG,
    meta: '来源：王珉 · 11-20 初会', feedback: null, signal: { scope: 'institution', text: '本期基金优先看企业服务方向', source: '王珉 · 初会录音' },
  }),
  inboxItem({
    id: 'a1', tier: 'auto', status: 'applied', kind: 'minutes', title: '澜峰资本 二次会议纪要', occurredAt: at(0, 10, 45), projectRoomId: XINGXI, institutionRoomId: LANFENG,
    feedback: null, signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null },
  }),
  inboxItem({
    id: 'a4', tier: 'auto', status: 'applied', kind: 'minutes', title: '尽调问答 3 条进问题库', occurredAt: at(0, 9, 5), projectRoomId: 'proj-jianshan', institutionRoomId: null,
    meta: '见山智造', projectTitle: '见山智造', feedback: null, signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null },
  }),
]

const pending = items.filter((item) => item.status === 'pending')

const projects: FaSidebarView['projects'] = [
  { projectRoomId: XINGXI, title: '星析科技', summary: 'AI 视觉质检', dealId: 'deal-1', dealType: 'equity', round: 'B 轮', fundingRound: 'B 轮', askAmount: 200_000_000, askCurrency: 'CNY',
    step: { n: 11, name: '会后反馈与跟进', gate: '会后回写', enteredAt: at(38), days: 38 },
    presence: { mood: 'need', rank: 0, pendingInbox: 3, overdueTasks: 1, owed: 1, soonTasks: 1 } },
  { projectRoomId: 'proj-chengshi', title: '澄石储能', summary: '工商业储能系统', dealId: 'deal-2', dealType: 'equity', round: 'A+ 轮', fundingRound: 'A+ 轮', askAmount: 100_000_000, askCurrency: 'CNY',
    step: { n: 13, name: '条款与谈判准备', gate: '条款底线', enteredAt: at(9), days: 9 },
    presence: { mood: 'live', rank: 2, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 2 } },
  { projectRoomId: 'proj-jianshan', title: '见山智造', summary: '协作机器人', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 12, name: '尽调与问答', gate: '对外发送与披露', enteredAt: at(17), days: 17 },
    presence: { mood: 'alert', rank: 1, pendingInbox: 0, overdueTasks: 1, owed: 1, soonTasks: 0 } },
  { projectRoomId: 'proj-tuoxing', title: '拓行低空', summary: '低空巡检', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 8, name: '投资人筛选与匹配', gate: '名单与时机', enteredAt: at(6), days: 6 },
    presence: { mood: 'live', rank: 2, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 1 } },
  { projectRoomId: 'proj-yaotu', title: '曜途科技', summary: '企业服务', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 7, name: 'BP 与融资材料制作', gate: '对外材料批准', enteredAt: at(21), days: 21 },
    presence: { mood: 'alert', rank: 1, pendingInbox: 0, overdueTasks: 1, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-qingwu', title: '青芜农业', summary: '智慧农业', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 5, name: '材料收集与核验', gate: null, enteredAt: at(12), days: 12 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-hengwei', title: '衡微传感', summary: 'MEMS 传感器', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 3, name: '评估与内部立项', gate: '立项', enteredAt: at(3), days: 3 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-yunfan', title: '沄帆生物', summary: '合成生物制造', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 1, name: '项目获取与登记', gate: null, enteredAt: at(2), days: 2 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-chongling', title: '崇岭导航', summary: '高精定位', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 14, name: '签约交割与收费', gate: '交割与复盘结论', enteredAt: at(8), days: 8 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 1 } },
  { projectRoomId: 'proj-luming', title: '鹿鸣出行', summary: '网约车队调度', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 5, name: '材料收集与核验', gate: null, enteredAt: at(15), days: 15 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-nanwan', title: '南湾智联', summary: '工业网关', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 19, name: '交割收款', gate: '交割与复盘结论', enteredAt: at(7), days: 7 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-sanjing', title: '三径新材料', summary: '可降解材料', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 13, name: '条款与谈判准备', gate: '条款底线', enteredAt: at(19), days: 19 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
  { projectRoomId: 'proj-shixing', title: '拾星教育', summary: '素质教育', dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
    step: { n: 2, name: '初筛与创始人访谈', gate: null, enteredAt: at(22), days: 22 },
    presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 } },
]
projects.sort((a, b) => a.presence.rank - b.presence.rank || b.step.n - a.step.n)

const sidebar: FaSidebarView = {
  pendingCount: pending.length,
  steps: Array.from({ length: 15 }, (_, index) => ({
    n: index + 1,
    name: ['项目获取与登记', '初筛与创始人访谈', '评估与内部立项', '委托签约与启动', '材料收集与核验', '行业研究与融资定位', 'BP 与融资材料制作',
      '投资人筛选与匹配', '定向触达与约见', '路演与会前准备', '会后反馈与跟进', '尽调与问答', '条款与谈判准备', '签约交割与收费', '复盘与持续积累'][index]!,
    gate: [null, null, '立项', '启动计划与授权边界', null, '叙事与交易策略', '对外材料批准', '名单与时机', '对外发送与披露', '对外发送与披露',
      '会后回写', '对外发送与披露', '条款底线', '交割与复盘结论', '交割与复盘结论'][index] ?? null,
  })),
  projects,
  institutions: [
    { roomId: 'inst-fengrui', title: '峰瑞远帆', status: 'active', periodEnd: 2028, unconfirmed: 3, pendingInbox: 0 },
    { roomId: 'inst-qingkui', title: '青楝资本', status: 'active', periodEnd: 2027, unconfirmed: 0, pendingInbox: 1 },
    { roomId: LANFENG, title: '澜峰资本', status: 'active', periodEnd: 2027, unconfirmed: 1, pendingInbox: 2 },
    { roomId: 'inst-hengyao', title: '恒曜资本', status: 'unknown', periodEnd: null, unconfirmed: 1, pendingInbox: 0 },
    { roomId: 'inst-qilin', title: '启林创投', status: 'active', periodEnd: 2026, unconfirmed: 0, pendingInbox: 1 },
    { roomId: 'inst-hengyue', title: '衡岳资本', status: 'active', periodEnd: 2028, unconfirmed: 0, pendingInbox: 0 },
    { roomId: 'inst-yifeng', title: '屹峰投资', status: 'unknown', periodEnd: null, unconfirmed: 2, pendingInbox: 1 },
  ],
}

const task = (id: string, roomId: string, title: string, dueAt: string, overdueDays: number | null, assignee: string | null = null) =>
  ({ id, roomId, title, notes: null, priority: null, dueAt, assignee, createdAt: at(5), overdueDays })

// 编号和 mock-fa-data 里新表的待办一致：点“完成”改的就是那一行。
const dueTasks: FaTodayTask[] = [
  { ...task('todo-t6', 'proj-jianshan', '尽调问题清单第 3 批回复（12 条）', at(1, 18), 1, '见山智造 CFO'), projectTitle: '见山智造', state: 'overdue', overdueDays: 1 },
  { ...task('todo-t5', 'proj-chengshi', '两份条款清单比较表交合伙人', at(2, 18), 2, '李展萍'), projectTitle: '澄石储能', state: 'overdue', overdueDays: 2 },
  { ...task('todo-t3', XINGXI, '催星析 COO 交前五大客户续约合同', at(0, 18), 0, '李展萍'), projectTitle: '星析科技', state: 'today', overdueDays: 0 },
  { ...task('todo-t10', 'proj-hengwei', '立项会材料', at(0, 18), 0, '李展萍'), projectTitle: '衡微传感', state: 'today', overdueDays: 0 },
]

const params = new URLSearchParams(window.location.search)
const scenario = (params.get('meetings') ?? 'none') as MockMeetingScenario
const nextMonth = new Date()
nextMonth.setDate(1)
nextMonth.setMonth(nextMonth.getMonth() + 1)
const meetings = mockMeetings(scenario === 'one' || scenario === 'many' ? scenario : 'none', at, { feishuPausedUntil: params.has('paused') ? nextMonth.toISOString() : null })

const todayOf = (): FaTodayView => ({
  date: 'today',
  timezone: 'Asia/Shanghai',
  single: [...pending.filter((item) => item.tier === 'single'), ...meetings.inboxItems()],
  batch: pending.filter((item) => item.tier === 'batch'),
  meetings: meetings.todayMeetings(),
  dueTasks,
  autoWrites: items.filter((item) => item.status === 'applied'),
  handled: [{
    id: 'h1', kind: 'feedback', tier: 'batch', status: 'confirmed', title: '曜途科技 · 周会反馈', meta: null,
    projectRoomId: 'proj-yaotu', projectTitle: '曜途科技', institutionRoomId: null, institutionTitle: null,
    resolvedAt: at(0, 11, 40), writes: { feedbackId: 'fb-h1' },
  }],
})

const xingxiProject: FaProjectWorkbenchView = {
  project: { roomId: XINGXI, title: '星析科技', summary: 'AI 视觉质检' },
  deal: {
    id: 'deal-1', dealType: 'equity', round: 'B 轮', askAmount: 200_000_000, askCurrency: 'CNY', valuation: null, valuationCurrency: null,
    targetCloseAt: at(-70), plan: '寻领投；老股东青楝资本拟跟投 5,000 万；目标 2027Q1 关闭', createdAt: at(38),
  },
  step: { n: 11, name: '会后反馈与跟进', gate: '会后回写', enteredAt: at(38), days: 38 },
  presence: { mood: 'need', rank: 0, pendingInbox: 3, overdueTasks: 1, owed: 1, soonTasks: 1 },
  counts: { engagements: 6, pendingFeedback: 2, pendingInbox: 3, openTasks: 3, overdueTasks: 1, owed: 1 },
  engagements: [
    ENGAGEMENT(LANFENG, '澜峰资本', { displayDisposition: 'pending', owed: '数据室清单 · 对方本周内要', lastContactAt: at(0, 10) }),
    ENGAGEMENT('inst-qingkui', '青楝资本', { personName: '顾言', step: '跟投沟通', displayDisposition: 'pending', lastContactAt: at(1) }),
    ENGAGEMENT('inst-fengrui', '峰瑞远帆', { personName: '陈砚秋', step: '初会', disposition: 'watch', displayDisposition: 'watch', reasons: ['timing'],
      nextAction: '等 12 月新签名单（重启条件）', reopenCondition: '12 月底新签名单确认，且前五大客户续约落地', owed: '前五大客户续约合同', lastContactAt: at(13) }),
    ENGAGEMENT('inst-hengyao', '恒曜资本', { personName: '周叙', step: '初会', disposition: 'unknown', displayDisposition: 'unknown', lastContactAt: null, nextAction: '今天 14:00 初会' }),
    ENGAGEMENT('inst-qilin', '启林创投', { personName: '林一舟', step: '电话初筛', displayDisposition: 'pending', owed: '前五大客户续约补充材料', lastContactAt: at(1, 15) }),
    ENGAGEMENT('inst-hengyue', '衡岳资本', { personName: '韩沁', step: '电话沟通', disposition: 'pass', displayDisposition: 'pass', reasons: ['valuation_high'],
      nextAction: '估值预期调整后可重启', reopenCondition: '估值预期调整后可重启', status: 'out', lastContactAt: at(17) }),
  ],
  tasks: [
    task('t1', XINGXI, '前五大客户续约合同收齐并转给陈砚秋', at(5), null, '星析 COO（李展萍跟进）'),
    task('t3', XINGXI, '催星析 COO 交前五大客户续约合同', at(0, 18), 0, '李展萍'),
    task('t2', XINGXI, '12 月新签客户名单', at(35), null, '星析 COO'),
  ],
}

const xingxiTimeline: FaTimelineEntry[] = [
  { kind: 'inbox', at: at(0, 10, 52), itemId: 'b1', itemKind: 'feedback', status: 'pending', title: '澜峰资本 · 二次会议反馈', institutionRoomId: LANFENG, disposition: 'strong_interest' },
  { kind: 'meeting', at: at(0, 10), actionId: 'meet-1', title: '澜峰资本 · 二次会议', endAt: at(0, 10, 45) },
  { kind: 'inbox', at: at(0, 10, 45), itemId: 'a1', itemKind: 'minutes', status: 'applied', title: '澜峰资本 二次会议纪要', institutionRoomId: LANFENG, disposition: null },
  { kind: 'inbox', at: at(1, 16, 14), itemId: 's1', itemKind: 'feedback', status: 'pending', title: '屹峰投资 · 电话反馈', institutionRoomId: 'inst-yifeng', disposition: 'pass' },
  { kind: 'meeting', at: at(1, 11), actionId: 'meet-3', title: '青楝资本 · 跟投沟通', endAt: null },
  { kind: 'inbox', at: at(4, 9), itemId: 'h9', itemKind: 'feedback', status: 'confirmed', title: '启林创投 · 初次电话反馈', institutionRoomId: 'inst-qilin', disposition: 'interest' },
  { kind: 'task', at: at(1, 18), actionId: 't6', title: '尽调问题清单第 3 批回复', taskStatus: 'open' },
  { kind: 'document', at: at(3, 15), documentId: 'doc-bp', title: 'BP v3.2', origin: 'import' },
  { kind: 'step', at: at(38), step: 11, stepName: '会后反馈与跟进' },
  { kind: 'step', at: at(52), step: 10, stepName: '路演与会前准备' },
]

const xingxiMaterials: FaMaterialItem[] = [
  { kind: 'doc', id: 'doc-progress', title: '融资进展', at: at(0, 11, 20), detail: 'native' },
  { kind: 'file', id: 'file-model', title: '财务模型 2026Q3.xlsx', at: at(15), detail: 'XLSX' },
  { kind: 'file', id: 'file-cases', title: '客户案例 3 份.docx', at: at(20), detail: 'DOCX' },
  { kind: 'doc', id: 'doc-bp', title: 'BP v3.2', at: at(23), detail: 'import' },
  { kind: 'file', id: 'file-audit', title: '审计报告 2025 年度.pdf', at: at(210), detail: 'PDF' },
  { kind: 'web', id: 'web-lanfeng', title: '澜峰资本官网 · 基金与任职', at: at(7), detail: null },
]

const lanfengProfile: FaInstitutionProfileView = {
  room: { roomId: LANFENG, title: '澜峰资本', summary: '人民币 VC，看企业服务和 AI 应用', aliases: [] },
  status: 'active',
  periodEnd: 2027,
  counts: { unconfirmed: 1, pendingInbox: 2 },
  funds: [
    { id: 'f1', name: '澜峰创投二期', sequence: null, currency: 'CNY', vintageYear: 2024, targetSize: 2_000_000_000, sizeUnit: '元', investmentPeriodEnd: 2027,
      constraints: null, status: 'active', note: null, confirmedAt: at(200), confirmed: true },
    { id: 'f2', name: '澜峰一期', sequence: null, currency: 'CNY', vintageYear: 2020, targetSize: 1_000_000_000, sizeUnit: '元', investmentPeriodEnd: 2024,
      constraints: null, status: 'inactive', note: '公告披露，待确认', confirmedAt: null, confirmed: false },
  ],
  investments: [
    { id: 'i1', fundId: null, portfolioCompany: '云枢科技', projectRoomId: null, round: 'A 轮', investedOn: '2024-11', role: 'lead', ticketSize: null, ticketCurrency: null,
      relationToPortfolio: null, sourceUrl: null, note: null, confirmedAt: at(200), confirmed: true },
    { id: 'i2', fundId: null, portfolioCompany: '拾光出行', projectRoomId: null, round: 'B 轮', investedOn: '2026-08', role: 'lead', ticketSize: null, ticketCurrency: null,
      relationToPortfolio: null, sourceUrl: null, note: '公开报道，待确认', confirmedAt: null, confirmed: false },
  ],
  positions: [
    { id: 'p1', personRoomId: 'person-wang', personName: '王珉', title: '合伙人', fromYear: 2020, toYear: null, icMember: true, canLead: true,
      sectors: ['企业服务'], note: null, confirmedAt: at(200), confirmed: true },
  ],
  inPlay: [
    { projectTitle: '星析科技', engagement: xingxiProject.engagements[0]! },
    { projectTitle: '拓行低空', engagement: ENGAGEMENT(LANFENG, '澜峰资本', { id: 'eng-2', projectRoomId: 'proj-tuoxing', step: '已推荐', disposition: 'none', displayDisposition: 'none', nextAction: '等回复', lastContactAt: at(1) }) },
  ],
  feedbacks: [
    { id: 'fb-old', meetingAt: at(5), projectRoomId: XINGXI, projectTitle: '星析科技', disposition: 'interest', passReasons: [], reopenConditions: null, status: 'confirmed' },
    { id: 'fb-b1', meetingAt: at(0, 10), projectRoomId: XINGXI, projectTitle: '星析科技', disposition: 'strong_interest', passReasons: [], reopenConditions: null, status: 'draft' },
  ],
  signals: [
    { id: 'sig-1', scope: 'institution', roomTitle: '澜峰资本', content: '会议信号（11-20）：本期优先看企业服务', createdAt: at(5), sourceKind: 'reality-event' },
    { id: 'sig-2', scope: 'person', roomTitle: '王珉', content: '人物观点（11-20）：前五大客户的集中度是投委会一定会问的', createdAt: at(5), sourceKind: 'reality-event' },
  ],
}

const emptyProfile = (roomId: string): FaInstitutionProfileView => ({
  room: { roomId, title: sidebar.institutions.find((item) => item.roomId === roomId)?.title ?? roomId, summary: null, aliases: [] },
  status: sidebar.institutions.find((item) => item.roomId === roomId)?.status ?? 'unknown',
  periodEnd: null,
  counts: { unconfirmed: 0, pendingInbox: 0 },
  funds: [],
  investments: [],
  positions: [],
  inPlay: [],
  feedbacks: [],
  signals: [],
})

// 现场新建的项目（点加号建的）：没有待办也没有动态，和真实的新项目一样。
const registered = new Set<string>()

const client: FaWorkbenchClient = {
  // 待确认的数字跟着会议条目走：确认一条、驳回一条以后重取，名单上的数字跟着变。
  sidebar: async () => ({ ...sidebar, pendingCount: sidebar.pendingCount + meetings.inboxItems().length }),
  today: async () => todayOf(),
  project: async (roomId) => {
    if (roomId === XINGXI) return xingxiProject
    const fresh = registered.has(roomId)
    const listed = sidebar.projects.find((item) => item.projectRoomId === roomId)
    return {
      project: { roomId, title: listed?.title ?? roomId, summary: listed?.summary ?? null },
      deal: null,
      step: listed?.step ?? { n: 1, name: '项目获取与登记', gate: null, enteredAt: at(0), days: 1 },
      presence: listed?.presence ?? { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
      counts: fresh
        ? { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 }
        : { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 1, overdueTasks: 1, owed: 0 },
      engagements: [],
      tasks: fresh ? [] : [task('t-other', roomId, '补充材料', at(1, 18), 1, '李展萍')],
    }
  },
  timeline: async (roomId) => ({
    items: roomId === XINGXI ? xingxiTimeline : registered.has(roomId) ? [] : [{ kind: 'step', at: at(6), step: 8, stepName: '投资人筛选与匹配' }],
  }),
  materials: async (roomId) => ({ items: roomId === XINGXI ? xingxiMaterials : [] }),
  institution: async (roomId) => (roomId === LANFENG ? lanfengProfile : emptyProfile(roomId)),
  summary: async (roomId) => ({ summary: mockSummary(roomId) }),
  match: async (roomId) => ({ match: mockMatch(roomId) }),
  // 登记（新建和改名）：名单夹具跟着变，刷新后侧栏能看到新项目。
  registerProject: async ({ id, title }) => {
    registered.add(id)
    const existing = sidebar.projects.find((item) => item.projectRoomId === id)
    if (existing) existing.title = title
    else sidebar.projects.push({
      projectRoomId: id, title, summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
      step: { n: 1, name: '项目获取与登记', gate: null, enteredAt: at(0), days: 1 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    })
    return { id, title, kind: '项目' }
  },
}

// 和真实应用一样：侧栏点账号或“连接应用”时打开弹窗，弹窗由 FaDialogs 托管；收起按钮把名单收成窄栏。
function Shell() {
  // 和真实应用一样：窗口窄到 980 像素以下时侧栏自动收成图标栏，宽回来交给用户的开关。
  const [navMode, setNavMode] = useState<'full' | 'rail'>(() => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 980px)').matches ? 'rail' : 'full'))
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const query = window.matchMedia('(max-width: 980px)')
    const collapse = (event: MediaQueryListEvent | MediaQueryList): void => { if (event.matches) setNavMode('rail') }
    collapse(query)
    query.addEventListener('change', collapse)
    return () => { query.removeEventListener('change', collapse) }
  }, [])
  // 地址带 ?open=proj-xingxi&block=wiki：打开就把那个项目切到那一块，方便走查。
  const { openProject } = useFaWorkbench()
  const [entered] = useState(() => {
    if (params.get('open')) {
      openProject(params.get('open')!)
      if (params.get('block')) requestFaBlock(params.get('open')!, params.get('block') as FaContentBlock)
    }
    return true
  })
  void entered
  const navigate = (page: string) => {
    if (page === 'settings') openFaDialog('settings')
    else if (page === 'sources') openFaDialog('connect')
  }
  return (
    <div
      className="app-shell"
      data-shell="fa"
      data-fa-bare="true"
      data-agent-open="false"
      data-agent-resizing="false"
      data-context-room-focused="false"
      data-mac-desktop="false"
      data-nav-collapsed={String(navMode !== 'full')}
      data-fa-nav={navMode}
    >
      <FaSidebar
        activePage="home"
        onNavigate={navigate}
        navMode={navMode}
        onToggleNav={() => { setNavMode((current) => (current === 'full' ? 'rail' : 'full')) }}
        onOpenSearch={() => undefined}
      />
      <main className="workspace-main">
        <div className="workspace-page-transition" data-page="home">
          <FaWorkbenchPage onOpenDocument={openDocument} onOpenSettings={() => undefined} />
        </div>
      </main>
      <FaDialogs />
    </div>
  )
}

// 地址带 ?deny=<资源名>（几个用逗号分开）时，这几类资源一写就报“权限不足”，照网关对不是项目成员的人的报法。
const deny = (params.get('deny') ?? '').split(',').filter(Boolean) as FaResourceName[]
// 地址带 ?admin=0 时本地当前用户不是超级管理员（没导过备份的库）；带 ?rooms=1 时两家机构带着机构页。
const superAdmin = params.get('admin') !== '0'
const firmPages = params.get('rooms') === '1'
const data = mockFaData({ deny, superAdmin, firmPages })
// 带会议的那几档：这几场会在新表的日程里也各有一行，和真实应用一样（“今天的会”读的就是那张表）。
if (scenario === 'one' || scenario === 'many') addMeetingsToCalendar(data, meetings)

// 点开原文时真实应用会打开项目的文档；这里没有文档，记下来，走查脚本看。
const opened: Array<{ roomId: string; documentId: string }> = []
const openDocument = (target: { roomId: string; documentId: string }): void => {
  opened.push(target)
  console.info('mock: open document', target)
}
Object.assign(window, { __faMock: { opened, meetings, data } })

// ── wiki：本模块项目（星析）有一份 wiki，其余项目没有。页面正文用真实 markdown，走同一套渲染。 ──
const WIKI_PAGES = [
  { id: 'w-overview', title: '概览', type: 'page', path: 'wiki/overview.md', description: '项目一句话与关键结论' },
  { id: 'w-purpose', title: '目的与范围', type: 'page', path: 'wiki/purpose.md' },
  { id: 'w-concept-product', title: '产品与市场', type: 'page', path: 'wiki/concepts/product-market.md' },
  { id: 'w-concept-competition', title: '竞争格局', type: 'page', path: 'wiki/concepts/competition.md' },
  { id: 'w-concept-customers', title: '客户与案例', type: 'page', path: 'wiki/concepts/customers.md' },
  { id: 'w-entity-company', title: '星析科技', type: 'page', path: 'wiki/entities/xingxi.md' },
  { id: 'w-entity-founder', title: '周立', type: 'page', path: 'wiki/entities/zhouli.md' },
  { id: 'w-source-dd1128', title: '2026-11-28 尽调', type: 'page', path: 'wiki/sources/2026-11-28-dd.md' },
  { id: 'w-index', title: 'index', type: 'page', path: 'wiki/index.md' },
]
const WIKI_MARKDOWN: Record<string, string> = {
  'wiki/overview.md': `---
title: 概览
updated: 2026-12-01
---

# 星析科技 · 项目概览

星析科技做 AI 视觉质检，客户集中在 3C 制造和汽车零部件。团队 46 人，总部在苏州。目前接洽 B 轮，拟融资 2 亿元人民币。

## 本轮要点

- 收入：2025 年 8600 万元，2026 年预测 1.5 亿元。
- 客户：累计 57 家，前五大客户占收入 41%。
- 竞争：见 [[竞争格局]]。

## 相关

创始人背景见 [[周立]]；最近一场尽调见 [[2026-11-28 尽调]]。
`,
  'wiki/purpose.md': `# 目的与范围

这份 wiki 回答三件事：星析做什么、拿什么证明、值多少。
`,
  'wiki/concepts/product-market.md': `# 产品与市场

## 产品

线扫相机 + 缺陷检测模型，装在产线末端。单线部署约 3 周。

## 市场

3C 制造视觉质检年规模约 60 亿元，年增速 18%。
`,
  'wiki/concepts/competition.md': `# 竞争格局

- 基恩士：硬件强、价格高，主打外资工厂。
- 国内两家同行：模型准确率落后约 5 个百分点。
`,
  'wiki/concepts/customers.md': `# 客户与案例

## 标杆

- 苏州某消费电子厂：部署 12 条线，漏检率从 3.1% 降到 0.4%。
- 宁波某汽车零部件厂：试点 2 条线，2026 年 Q1 扩到 8 条。
`,
  'wiki/entities/xingxi.md': `# 星析科技

成立于 2021 年，苏州。注册资本 2000 万元。
`,
  'wiki/entities/zhouli.md': `# 周立

创始人兼 CEO。前华为海思视觉算法负责人，12 年工业视觉经验。
`,
  'wiki/sources/2026-11-28-dd.md': `# 2026-11-28 尽调

## 结论

产品已过验证期，本轮关注收入的可持续性。客户集中度偏高，需要看 2026 年新客户贡献。
`,
  'wiki/index.md': '# 索引\n\n自动生成的页面索引。\n',
}
const WIKI_GRAPH = {
  nodes: WIKI_PAGES.map((page, index) => ({ id: page.path, title: page.title, path: page.path, inLinks: index === 0 ? 0 : 1 })),
  edges: [
    { source: 'wiki/overview.md', target: 'wiki/concepts/competition.md' },
    { source: 'wiki/overview.md', target: 'wiki/entities/zhouli.md' },
    { source: 'wiki/overview.md', target: 'wiki/sources/2026-11-28-dd.md' },
    { source: 'wiki/concepts/product-market.md', target: 'wiki/concepts/customers.md' },
    { source: 'wiki/concepts/competition.md', target: 'wiki/concepts/product-market.md' },
    { source: 'wiki/sources/2026-11-28-dd.md', target: 'wiki/entities/xingxi.md' },
  ],
}
const wikiRoomOf = (roomId: string): string => (roomId.startsWith('proj') && roomId !== XINGXI ? 'none' : 'ready')
// 云盘：一棵固定的目录树，挂载点放在 1. Live Deal，走查云盘页用。
let cloudMounted: string | null = '/谦恒资本/1. Live Deal'
const cloudTree: Record<string, Array<{ name: string; isDir: boolean; size: number; modified: string | null }>> = {
  '/': [{ name: '谦恒资本', isDir: true, size: 0, modified: '2026-02-06T15:11:24.000Z' }],
  '/谦恒资本': [
    { name: '0. Library', isDir: true, size: 0, modified: null },
    { name: '1. Live Deal', isDir: true, size: 0, modified: null },
    { name: '2. Pitch 项目', isDir: true, size: 0, modified: null },
  ],
  '/谦恒资本/1. Live Deal': [
    { name: '闪电兔—C轮', isDir: true, size: 0, modified: null },
    { name: '箭元科技', isDir: true, size: 0, modified: null },
    { name: 'BP 汇总.pdf', isDir: false, size: 2411724, modified: '2026-12-01T10:00:00.000Z' },
    { name: '条款清单 v3.docx', isDir: false, size: 182400, modified: '2026-11-28T09:00:00.000Z' },
  ],
  '/谦恒资本/1. Live Deal/闪电兔—C轮': [
    { name: 'TS 2026 C轮.pdf', isDir: false, size: 1024000, modified: '2026-12-02T10:00:00.000Z' },
  ],
}
const cloudDriveMock = {
  status: async () => ({ configured: true, baseUrl: 'https://api.perago.vyitec.com/api/v1', reachable: true, username: 'HZ@hkilin.cn', error: null }),
  saveConfig: async () => ({ configured: true, baseUrl: '', reachable: true, username: '', error: null }),
  list: async (path?: string) => ({ path: path ?? '/', entries: cloudTree[path ?? '/'] ?? [] }),
  suggest: async () => ({ suggestions: [{ drivePath: '/谦恒资本/1. Live Deal/闪电兔—C轮', dirName: '闪电兔—C轮', matchedOn: '闪电兔智能' }] }),
  getMount: async () => cloudMounted ? { dealId: 'deal-xingxi', drivePath: cloudMounted, mountedAt: '2026-12-03T13:00:13.000Z' } : null,
  setMount: async (_id: string, path: string) => { cloudMounted = path; return { dealId: 'deal-xingxi', drivePath: path, mountedAt: new Date().toISOString() } },
  removeMount: async () => { cloudMounted = null },
  upload: async () => [],
}
Object.assign(window.nxcore as unknown as Record<string, unknown>, {
  cloudDrive: cloudDriveMock,
  knowledge: {
    listWikiPages: async (roomId: string) => ({
      status: wikiRoomOf(roomId),
      items: roomId === XINGXI ? WIKI_PAGES : [],
      pageCount: roomId === XINGXI ? WIKI_PAGES.length : 0,
    }),
    readWikiPage: async (roomId: string, ref: string) => ({ ref, markdown: WIKI_MARKDOWN[ref] ?? `# ${ref}\n\n（mock 没有这一页的正文）\n` }),
    getWikiGraph: async () => WIKI_GRAPH,
    retryWikiBuild: async () => undefined,
  },
})

window.nxcore = withSettingsMocks((window.nxcore ?? {}) as Record<string, unknown>, 'pro', true)
createRoot(document.getElementById('mock-root')!).render(
  <LocaleProvider>
    <AccountProvider>
      <ContextRoomStateProvider>
        <FaOwnershipProvider>
        <FaWorkbenchProvider client={client} data={data} meeting={meetings.api}>
          <Shell />
        </FaWorkbenchProvider>
        </FaOwnershipProvider>
      </ContextRoomStateProvider>
    </AccountProvider>
  </LocaleProvider>,
)
