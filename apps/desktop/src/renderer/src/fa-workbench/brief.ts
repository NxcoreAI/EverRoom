import type { AppLocale, Translate } from '@/i18n/LocaleContext'
import type { FaEngagementView, FaInboxItemView, FaProjectWorkbenchView, FaTodayMeeting, FaTodayView } from '../../../shared/fa-workbench'
import { FA_DEAL_TYPE_LABEL, FA_DISPOSITION_LABEL, FA_INBOX_STATUS_LABEL, FA_PASS_REASON_LABEL } from './config'
import { faDayBucket, faMoney, faMonthDay, faMonthDayTime, faTimeRange } from './format'

/** 数据里的文字要放进 markdown，先转义会被当成格式的字符。 */
export function faMd(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|~]/g, '\\$&')
}

/** 松散对象里的文字字段：不是非空字符串就当没有。 */
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? faMd(value) : null)

const joined = (parts: Array<string | null | undefined>): string => parts.filter(Boolean).join(' · ')

export const FA_LINK_PREFIX = 'fa://'

export type FaLinkKind = 'project' | 'institution'

export function faLinkHref(kind: FaLinkKind, roomId: string): string {
  return `${FA_LINK_PREFIX}${kind}/${encodeURIComponent(roomId)}`
}

/** 站内链接的目标；不是站内链接返回 null。 */
export function faLinkTarget(href: string): { kind: FaLinkKind; roomId: string } | null {
  const match = href.startsWith(FA_LINK_PREFIX) ? /^fa:\/\/(project|institution)\/(.+)$/u.exec(href) : null
  if (!match) return null
  try {
    return { kind: match[1] as FaLinkKind, roomId: decodeURIComponent(match[2]!) }
  } catch {
    return null
  }
}

function link(label: string, kind: FaLinkKind, roomId: string): string {
  return `[${faMd(label)}](<${faLinkHref(kind, roomId)}>)`
}

const labelled = (label: string, value: string | null | undefined, empty: string): string =>
  `${label}：${value ?? empty}`

const reasonsText = (reasons: string[], t: Translate): string =>
  reasons.map((reason) => t(FA_PASS_REASON_LABEL[reason] ?? reason)).join('、')

const counted = (t: Translate, n: number, some: string, none: string): string => (n > 0 ? t(some, { n }) : t(none))

/** 一条待确认事项的明细，一项一行。 */
function itemDetails(item: FaInboxItemView, t: Translate): string[] {
  const feedback = item.feedback
  if (item.kind === 'feedback') {
    // 拟写入的接触记录是网关给的松散对象，这里只取用得到的三个字段。
    const contact = item.proposal.engagement as { step?: unknown; nextAction?: unknown; owed?: unknown } | null
    const task = item.proposal.task
    const owed = text(contact?.owed)
    return [
      feedback?.passReasons.length
        ? labelled(t('faWorkbench:inbox.reasons'), reasonsText(feedback.passReasons, t), '')
        : null,
      labelled(t('faWorkbench:inbox.projectSide'), text(feedback?.projectUpdates), t('faWorkbench:inbox.notWritten')),
      labelled(t('faWorkbench:inbox.personSide'), text(feedback?.personSignals), t('faWorkbench:inbox.notWritten')),
      labelled(t('faWorkbench:inbox.institutionSide'), text(feedback?.institutionSignals), t('faWorkbench:inbox.notWritten')),
      `${labelled(t('faWorkbench:inbox.engagement'), joined([text(contact?.step), text(contact?.nextAction)]) || '—', '')}`
        + (owed ? `（${t('faWorkbench:inbox.owed', { text: owed })}）` : ''),
      labelled(t('faWorkbench:inbox.task'), task
        ? joined([text(task.title), text(task.assignee), faMonthDay(task.dueAt)])
        : null, t('faWorkbench:inbox.noTask')),
    ].filter((line): line is string => line !== null)
  }
  if (item.kind === 'signal') {
    const signal = item.signal
    return [
      labelled(t('faWorkbench:inbox.institution'), text(item.institutionTitle), '—'),
      labelled(t('faWorkbench:inbox.person'), text(item.personName), '—'),
      labelled(t('faWorkbench:inbox.source'), text(signal?.source), '—'),
      `${t(signal?.scope === 'person' ? 'faWorkbench:inbox.personSignal' : 'faWorkbench:inbox.institutionSignal')}：${text(signal?.text) ?? ''}`,
    ]
  }
  return [labelled(t('faWorkbench:inbox.source'), text(item.meta), '—')]
}

/** 一条待确认事项：标题、来源，和建议记成的态度。toProject 为真时标题链到项目。 */
function itemLine(item: FaInboxItemView, t: Translate, toProject: boolean): string {
  const disposition = item.feedback?.disposition
  const title = toProject ? link(item.title, 'project', item.projectRoomId) : faMd(item.title)
  const source = text(item.meta) ?? text(item.projectTitle)
  return `- **${title}**${source ? `（${source}）` : ''}`
    + (disposition ? ` — ${t('faWorkbench:brief.proposed', { label: t(FA_DISPOSITION_LABEL[disposition]) })}` : '')
}

const MEETING_FEEDBACK_LABEL = {
  pending: 'faWorkbench:meeting.feedbackPending',
  confirmed: 'faWorkbench:meeting.feedbackConfirmed',
  rejected: 'faWorkbench:meeting.feedbackRejected',
} as const

function meetingLine(meeting: FaTodayMeeting, t: Translate, locale: AppLocale): string {
  const state = t(meeting.state === 'ended' ? 'faWorkbench:meeting.ended'
    : meeting.state === 'ongoing' ? 'faWorkbench:meeting.ongoing' : 'faWorkbench:meeting.upcoming')
  const feedback = meeting.feedbackStatus && meeting.feedbackStatus in MEETING_FEEDBACK_LABEL
    ? t(MEETING_FEEDBACK_LABEL[meeting.feedbackStatus as keyof typeof MEETING_FEEDBACK_LABEL])
    : null
  const parties = joined([text(meeting.institutionTitle), text(meeting.projectTitle)])
  return `- **${faTimeRange(meeting.startedAt, meeting.endAt, locale)}**（${state}）`
    + `**${link(meeting.title, 'project', meeting.projectRoomId)}**`
    + (parties ? ` — ${parties}` : '')
    + (feedback ? ` · ${feedback}` : '')
}

/** 总助手的对话：今天的简报。每条消息是一段 markdown。 */
export function generalBrief(today: FaTodayView, t: Translate, locale: AppLocale): string[] {
  const messages: string[] = []
  const pending = today.single.length + today.batch.length

  if (pending === 0) {
    messages.push(t('faWorkbench:general.noPending'))
  } else {
    const lines = [t('faWorkbench:general.pendingLead', { n: pending }), '']
    if (today.single.length) {
      lines.push(`**${t('faWorkbench:general.single', { n: today.single.length })}**`, '')
      for (const item of today.single) {
        lines.push(itemLine(item, t, true), ...itemDetails(item, t).map((line) => `  - ${line}`))
      }
      lines.push('')
    }
    if (today.batch.length) {
      lines.push(`**${t('faWorkbench:general.batch', { n: today.batch.length })}**`, '')
      lines.push(...today.batch.map((item) => itemLine(item, t, true)))
    }
    messages.push(lines.join('\n').trimEnd())
  }

  if (today.meetings.length || today.dueTasks.length) {
    const lead = today.meetings.length && today.dueTasks.length
      ? t('faWorkbench:general.todayBoth', { meetings: today.meetings.length, due: today.dueTasks.length })
      : today.meetings.length
        ? t('faWorkbench:general.meetingsLead', { n: today.meetings.length })
        : t('faWorkbench:general.dueLead', { n: today.dueTasks.length })
    const lines = [lead, '']
    if (today.meetings.length) {
      lines.push(`**${t('faWorkbench:general.meetings', { n: today.meetings.length })}**`, '')
      lines.push(...today.meetings.map((meeting) => meetingLine(meeting, t, locale)))
      lines.push('')
    }
    if (today.dueTasks.length) {
      lines.push(`**${t('faWorkbench:general.due', { n: today.dueTasks.length })}**`, '')
      for (const task of today.dueTasks) {
        const state = task.state === 'overdue'
          ? t('faWorkbench:task.overdueDays', { n: task.overdueDays })
          : t('faWorkbench:task.dueToday')
        lines.push(`- ${link(task.title, 'project', task.roomId)} — `
          + joined([text(task.projectTitle), text(task.assignee), faMonthDayTime(task.dueAt, locale), state]))
      }
    }
    messages.push(lines.join('\n').trimEnd())
  }

  const bookkeeping: string[] = []
  if (today.autoWrites.length) {
    bookkeeping.push(t('faWorkbench:general.autoLead', { n: today.autoWrites.length }), '')
    bookkeeping.push(...today.autoWrites.map((item) => (
      `- ${link(item.title, 'project', item.projectRoomId)} — ${t('faWorkbench:auto.written', {
        project: faMd(item.projectTitle),
        time: faMonthDayTime(item.occurredAt, locale),
      })}`
    )), '')
  }
  if (today.handled.length) {
    bookkeeping.push(t('faWorkbench:general.handledLead', { n: today.handled.length }), '')
    bookkeeping.push(...today.handled.map((item) => (
      `- ${t(FA_INBOX_STATUS_LABEL[item.status])} · ${link(item.title, 'project', item.projectRoomId)} — `
        + joined([text(item.projectTitle), text(item.institutionTitle), faMonthDayTime(item.resolvedAt, locale)]))
    ))
  }
  if (bookkeeping.length) messages.push(bookkeeping.join('\n').trimEnd())
  return messages
}

function engagementLine(row: FaEngagementView, t: Translate): string {
  const reasons = row.reasons?.length
    ? `，${labelled(t('faWorkbench:inbox.reasons'), reasonsText(row.reasons, t), '')}`
    : ''
  const reopen = text(row.reopenCondition)
    ? `，${labelled(t('faWorkbench:feedback.reopen'), text(row.reopenCondition), '')}`
    : ''
  const out = row.status === 'out' ? `，${t('faWorkbench:engagement.out')}` : ''
  const next = text(row.nextAction)
    ? `${t('faWorkbench:engagement.next')}：${text(row.nextAction)}${text(row.note) ? `（${text(row.note)}）` : ''}。`
    : ''
  const owed = text(row.owed) ? `${t('faWorkbench:engagement.owed')}：${text(row.owed)}。` : ''
  return `- **${link(row.institutionTitle, 'institution', row.institutionRoomId)}**`
    + `（${joined([text(row.personName), text(row.step), row.lastContactAt ? faMonthDay(row.lastContactAt) : null])}）`
    + ` — ${t(FA_DISPOSITION_LABEL[row.displayDisposition])}${reasons}${reopen}${out}。${next}${owed}`
}

function taskLine(task: FaProjectWorkbenchView['tasks'][number], t: Translate, locale: AppLocale): string {
  const state = task.overdueDays
    ? t('faWorkbench:task.overdueDays', { n: task.overdueDays })
    : task.dueAt && faDayBucket(task.dueAt) === 'today' ? t('faWorkbench:task.dueToday') : null
  const notes = text(task.notes)
  return `- **${faMd(task.title)}**${notes ? `（${notes}）` : ''}`
    + ` — ${joined([text(task.assignee), faMonthDayTime(task.dueAt, locale), state])}`
}

/** 项目的对话：进展、等你确认的事、投资人接触、待办。每条消息是一段 markdown。 */
export function projectBrief(
  view: FaProjectWorkbenchView,
  pending: FaInboxItemView[],
  t: Translate,
  locale: AppLocale,
): string[] {
  const { step, deal, counts, project, engagements, tasks } = view
  const rows: Array<[string, string | null]> = [
    [t('faWorkbench:progress.step'), joined([
      t('faWorkbench:step.label', { n: step.n, name: faMd(step.name) }),
      t('faWorkbench:step.day', { n: step.days }),
      step.gate ? t('faWorkbench:step.gate', { name: faMd(step.gate) }) : null,
    ])],
    [t('faWorkbench:progress.dealType'), deal ? t(FA_DEAL_TYPE_LABEL[deal.dealType]) : null],
    [t('faWorkbench:progress.finance'), joined([
      text(deal?.round),
      faMoney(deal?.askAmount ?? null, deal?.askCurrency ?? null, locale, t),
    ])],
    [t('faWorkbench:progress.engagements'), counts.engagements === 0
      ? t('faWorkbench:progress.notStarted')
      : counts.pendingFeedback > 0
        ? t('faWorkbench:progress.engagementsPending', { n: counts.engagements, pending: counts.pendingFeedback })
        : t('faWorkbench:progress.engagementsValue', { n: counts.engagements })],
    [t('faWorkbench:progress.pending'), counted(t, counts.pendingInbox, 'faWorkbench:progress.pendingValue', 'faWorkbench:progress.none')],
    [t('faWorkbench:progress.tasks'), counts.openTasks === 0
      ? t('faWorkbench:progress.none')
      : counts.overdueTasks > 0
        ? t('faWorkbench:progress.tasksOverdue', { n: counts.openTasks, overdue: counts.overdueTasks })
        : t('faWorkbench:progress.tasksValue', { n: counts.openTasks })],
    [t('faWorkbench:progress.owed'), counted(t, counts.owed, 'faWorkbench:progress.owedValue', 'faWorkbench:progress.none')],
    [t('faWorkbench:progress.plan'), text(deal?.plan) ?? text(project.summary)],
  ]
  const progress = [
    t('faWorkbench:project.progressLead', { name: `**${faMd(project.title)}**` }),
    '',
    ...rows
      .filter((row): row is [string, string] => row[1] !== null && row[1] !== '')
      .map(([label, value]) => `- **${label}**：${value}`),
  ].join('\n')

  const confirmations = pending.length ? [[
    t('faWorkbench:project.pendingCount', { n: pending.length }),
    '',
    ...pending.flatMap((item) => [
      itemLine(item, t, false),
      ...(item.tier === 'single' ? itemDetails(item, t).map((line) => `  - ${line}`) : []),
    ]),
  ].join('\n')] : []

  const contacts = engagements.length ? [[
    t('faWorkbench:project.engagementsLead', { n: engagements.length }),
    '',
    ...engagements.map((row) => engagementLine(row, t)),
  ].join('\n')] : [t('faWorkbench:project.noEngagements')]

  const todos = tasks.length ? [[
    t('faWorkbench:project.tasksLead', { n: tasks.length }),
    '',
    ...tasks.map((task) => taskLine(task, t, locale)),
  ].join('\n')] : [t('faWorkbench:project.noTasks')]

  return [progress, ...confirmations, ...contacts, ...todos]
}
