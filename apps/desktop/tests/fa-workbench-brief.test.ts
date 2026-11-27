import { describe, expect, it } from 'vitest'

import type { FaInboxItemView, FaProjectWorkbenchView, FaTodayView } from '../src/shared/fa-workbench'
import { faLinkHref, faLinkTarget, faMd, generalBrief, projectBrief } from '../src/renderer/src/fa-workbench/brief'
import { faMonthDay } from '../src/renderer/src/fa-workbench/format'
import { translate } from '../src/renderer/src/i18n/LocaleContext'

const t = (message: string, values?: Record<string, string | number>) => translate('zh-CN', message, values)
const at = (dayOffset: number, hour = 10) => {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  return new Date(date.getTime() + dayOffset * 86_400_000 + hour * 3_600_000).toISOString()
}
const day = (dayOffset: number) => faMonthDay(at(dayOffset))

const XINGXI = 'proj-xingxi'
const YAOTU = 'proj-yaotu'

const item = (id: string, values: Partial<FaInboxItemView> = {}): FaInboxItemView => ({
  id, kind: 'feedback', tier: 'batch', status: 'pending', title: `反馈 ${id}`, meta: '星析科技', occurredAt: at(0),
  resolvedAt: null, projectRoomId: XINGXI, projectTitle: '星析科技', institutionRoomId: 'inst-lanfeng', institutionTitle: '澜峰资本',
  personRoomId: null, personName: null,
  feedback: { id: `fb-${id}`, meetingAt: at(0), disposition: 'strong_interest', passReasons: [], reopenConditions: null,
    projectUpdates: null, personSignals: null, institutionSignals: null },
  signal: null, proposal: { lead: null, scheduleActionId: null, engagement: null, task: null }, engagement: null, writes: null,
  ...values,
})

const quietToday: FaTodayView = {
  date: '2026-11-27', timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [],
}

const quietProject: FaProjectWorkbenchView = {
  project: { roomId: YAOTU, title: '曜途科技', summary: null },
  deal: null,
  step: { n: 7, name: 'BP 与融资材料制作', gate: '对外材料批准', enteredAt: at(-21), days: 21 },
  presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
  counts: { engagements: 0, pendingFeedback: 0, pendingInbox: 0, openTasks: 0, overdueTasks: 0, owed: 0 },
  engagements: [],
  tasks: [],
}

describe('FA 工作台：对话区的 markdown', () => {
  it('数据里的文字放进 markdown 以前先转义，换行并成空格', () => {
    expect(faMd('星析 *Alpha* [一期]\n  第二行')).toBe('星析 \\*Alpha\\* \\[一期\\] 第二行')
  })

  it('站内链接能还原出目标，别的链接不算站内链接', () => {
    expect(faLinkTarget(faLinkHref('project', 'room a/1'))).toEqual({ kind: 'project', roomId: 'room a/1' })
    expect(faLinkTarget(faLinkHref('institution', 'inst-lanfeng'))).toEqual({ kind: 'institution', roomId: 'inst-lanfeng' })
    expect(faLinkTarget('https://example.com')).toBeNull()
    expect(faLinkTarget('fa://unknown/x')).toBeNull()
  })

  it('没有事情的一天只说一句', () => {
    expect(generalBrief(quietToday, t, 'zh-CN')).toEqual(['现在没有等你确认的事项。'])
  })

  it('总助手的简报：逐条确认的带明细，批量确认的只有一行，项目名是链接', () => {
    const single = item('s1', {
      tier: 'single', title: '屹峰投资 · 电话反馈', meta: '星析科技 · 孙牧 · 昨天 16:00',
      feedback: { id: 'fb-s1', meetingAt: at(-1), disposition: 'pass', passReasons: ['no_dry_powder'], reopenConditions: null,
        projectUpdates: '屹峰二号已停止新投', personSignals: null, institutionSignals: null },
      proposal: {
        lead: null, scheduleActionId: null,
        engagement: { step: '电话初筛', nextAction: '发材料', owed: '数据室清单' },
        task: { title: '补一份材料', assignee: '李展萍', dueAt: at(-2) },
      },
    })
    const batch = item('b1', { title: '澜峰资本 · 反馈 *b1*' })
    const today: FaTodayView = {
      ...quietToday,
      single: [single],
      batch: [batch],
      meetings: [{
        id: 'meet-1', projectRoomId: XINGXI, projectTitle: '星析科技', title: '澜峰资本 · 二次会议', notes: null, location: null,
        startedAt: at(0), endAt: at(0, 10.5), allDay: null, institutionRoomId: 'inst-lanfeng', institutionTitle: '澜峰资本',
        state: 'ended', feedbackItemId: 'b1', feedbackStatus: 'pending',
      }],
      dueTasks: [{
        id: 'task-1', roomId: YAOTU, title: '尽调问题清单', notes: null, priority: null, dueAt: at(-1, 18), assignee: '李展萍',
        createdAt: at(-5), projectTitle: '见山智造', state: 'overdue', overdueDays: 1,
      }],
      autoWrites: [item('a1', { title: '澜峰资本 二次会议纪要', tier: 'auto', status: 'applied', occurredAt: at(0, 10.75) })],
      handled: [{
        id: 'h1', kind: 'feedback', tier: 'batch', status: 'confirmed', title: '启林创投 · 初次电话反馈', meta: null,
        projectRoomId: YAOTU, projectTitle: '曜途科技', institutionRoomId: 'inst-qilin', institutionTitle: '启林创投',
        resolvedAt: at(0, 11.5), writes: null,
      }],
    }

    const messages = generalBrief(today, t, 'zh-CN')
    expect(messages).toHaveLength(3)

    const [pending, schedule, bookkeeping] = messages as [string, string, string]
    expect(pending).toContain('今天有 2 项等你确认。')
    expect(pending).toContain('**需要你逐条确认 1**')
    expect(pending).toContain(`- **[屹峰投资 · 电话反馈](<${faLinkHref('project', XINGXI)}>)**（星析科技 · 孙牧 · 昨天 16:00） — 建议记为「拒绝」`)
    expect(pending).toContain('  - 原因：额度用尽')
    expect(pending).toContain('  - 项目侧：屹峰二号已停止新投')
    expect(pending).toContain('  - 人物侧：不写入')
    expect(pending).toContain('  - 接触：电话初筛 · 发材料（欠：数据室清单）')
    expect(pending).toContain(`  - 任务：补一份材料 · 李展萍 · ${day(-2)}`)
    expect(pending).toContain('**可以批量确认 1**')
    // 批量确认的事项没有明细；标题里的星号被转义，不会被当成加粗。
    expect(pending).toContain(`- **[澜峰资本 · 反馈 \\*b1\\*](<${faLinkHref('project', XINGXI)}>)**（星析科技） — 建议记为「强兴趣」`)
    expect(pending.endsWith('建议记为「强兴趣」')).toBe(true)

    expect(schedule).toContain('今天有 1 场会，1 项到期。')
    expect(schedule).toContain(`- **10:00–10:30**（已结束）**[澜峰资本 · 二次会议](<${faLinkHref('project', XINGXI)}>)** — 澜峰资本 · 星析科技 · 反馈待确认`)
    expect(schedule).toContain(`- [尽调问题清单](<${faLinkHref('project', YAOTU)}>) — 见山智造 · 李展萍 · ${day(-1)} 18:00 · 超期 1 天`)

    expect(bookkeeping).toContain('已自动入库 1 条。')
    expect(bookkeeping).toContain(`- [澜峰资本 二次会议纪要](<${faLinkHref('project', XINGXI)}>) — 已写入 星析科技 · 时间线 · ${day(0)} 10:45`)
    expect(bookkeeping).toContain('今天已处理 1 项。')
    expect(bookkeeping).toContain(`- 已确认 · [启林创投 · 初次电话反馈](<${faLinkHref('project', YAOTU)}>) — 曜途科技 · 启林创投 · ${day(0)} 11:30`)
  })

  it('项目的简报：没有的交易不列，没有的接触和待办各说一句', () => {
    const messages = projectBrief(quietProject, [], t, 'zh-CN')
    expect(messages).toHaveLength(3)
    expect(messages[0]).toContain('**曜途科技**现在的进展：')
    expect(messages[0]).toContain('- **当前环节**：环节 7 · BP 与融资材料制作 · 第 21 天 · 关口 对外材料批准')
    expect(messages[0]).toContain('- **投资人接触**：还没有开始')
    expect(messages[0]).not.toContain('交易类型')
    expect(messages[0]).not.toContain('- **融资**')
    expect(messages[1]).toBe('还没有开始接触投资人。')
    expect(messages[2]).toBe('没有未完成的待办。')
  })

  it('项目的简报：交易、待确认、接触的原因和还欠对方、待办的超期和今天', () => {
    const view: FaProjectWorkbenchView = {
      ...quietProject,
      project: { roomId: XINGXI, title: '星析科技', summary: 'AI 视觉质检' },
      deal: { id: 'deal-1', dealType: 'equity', round: 'B 轮', askAmount: 200_000_000, askCurrency: 'CNY', valuation: null,
        valuationCurrency: null, targetCloseAt: null, plan: '寻领投', createdAt: at(-38) },
      step: { n: 11, name: '会后反馈与跟进', gate: '会后回写', enteredAt: at(-38), days: 38 },
      counts: { engagements: 2, pendingFeedback: 2, pendingInbox: 1, openTasks: 3, overdueTasks: 1, owed: 1 },
      engagements: [{
        id: 'eng-1', projectRoomId: XINGXI, institutionRoomId: 'inst-lanfeng', institutionTitle: '澜峰资本', personRoomId: null,
        personName: '王珉', step: '二次会议', disposition: 'interest', displayDisposition: 'pending', reasons: null,
        lastContactAt: at(0), nextAction: '发数据室清单', nextDueAt: null, owed: '数据室清单', reopenCondition: null, note: null, status: 'active',
      }, {
        id: 'eng-2', projectRoomId: XINGXI, institutionRoomId: 'inst-hengyue', institutionTitle: '衡岳资本', personRoomId: null,
        personName: null, step: '电话沟通', disposition: 'pass', displayDisposition: 'pass', reasons: ['valuation_high'],
        lastContactAt: null, nextAction: '估值预期调整后可重启', nextDueAt: null, owed: null, reopenCondition: '估值调整', note: '等回复', status: 'out',
      }],
      tasks: [
        { id: 'task-1', roomId: XINGXI, title: '催续约合同', notes: '星析 COO', priority: null, dueAt: at(-1, 18), assignee: '李展萍', createdAt: at(-5), overdueDays: 1 },
        { id: 'task-2', roomId: XINGXI, title: '今天到期的事', notes: null, priority: null, dueAt: at(0, 18), assignee: null, createdAt: at(-5), overdueDays: 0 },
        { id: 'task-3', roomId: XINGXI, title: '没有截止时间', notes: null, priority: null, dueAt: null, assignee: '周岚', createdAt: at(-5), overdueDays: null },
      ],
    }
    const messages = projectBrief(view, [item('s1', { tier: 'single' })], t, 'zh-CN')
    expect(messages).toHaveLength(4)

    expect(messages[0]).toContain('- **交易类型**：股权融资')
    expect(messages[0]).toContain('- **融资**：B 轮 · 2 亿 CNY')
    expect(messages[0]).toContain('- **投资人接触**：2 家，其中 2 份反馈待确认')
    expect(messages[0]).toContain('- **待办**：3 项，超期 1 项')
    expect(messages[0]).toContain('- **计划**：寻领投')

    expect(messages[1]).toContain('有 1 项等你确认。')
    expect(messages[1]).toContain(`- **反馈 s1**（星析科技） — 建议记为「强兴趣」`)

    expect(messages[2]).toContain('正在接触 2 家投资人。')
    expect(messages[2]).toContain(`- **[澜峰资本](<${faLinkHref('institution', 'inst-lanfeng')}>)**（王珉 · 二次会议 · ${day(0)}） — 反馈待确认。下一步：发数据室清单。还欠对方：数据室清单。`)
    expect(messages[2]).toContain(`- **[衡岳资本](<${faLinkHref('institution', 'inst-hengyue')}>)**（电话沟通） — 拒绝，原因：估值偏高，重启条件：估值调整，已出局。下一步：估值预期调整后可重启（等回复）。`)

    expect(messages[3]).toContain('未完成的待办有 3 项。')
    expect(messages[3]).toContain(`- **催续约合同**（星析 COO） — 李展萍 · ${day(-1)} 18:00 · 超期 1 天`)
    expect(messages[3]).toContain(`- **今天到期的事** — ${day(0)} 18:00 · 今天`)
    expect(messages[3]).toContain('- **没有截止时间** — 周岚')
  })
})
