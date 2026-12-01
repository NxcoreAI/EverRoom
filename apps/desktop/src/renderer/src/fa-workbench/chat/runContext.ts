import type { Translate } from '@/i18n/LocaleContext'
import type { FaSidebarView } from '../../../../shared/fa-workbench'

/**
 * 网关的文档工具一看到提示词里有第三方服务的名字，就当成用户在要第三方服务，不去动云文档
 * （apps/gateway/src/modules/documents/pi-tools.ts 的 EXTERNAL_SERVICE_REQUEST）。
 * 工作台的数据只是资料，所以里面的服务名换成英文写。
 */
const SERVICE_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/日历/gu, 'calendar'],
  [/邮件/gu, 'email'],
  [/邮箱/gu, 'mailbox'],
  [/云盘/gu, 'cloud drive'],
  [/第三方服务/gu, 'third-party service'],
]

/** 简报是 markdown。给助手当数据时只留文字：链接只留标题，加粗和转义去掉。 */
function plain(markdown: string): string {
  const text = markdown
    .replace(/\[([^\]]+)\]\(<[^>]*>\)/gu, '$1')
    .replace(/\*\*/gu, '')
    .replace(/\\([\\`*_[\]<>|~])/gu, '$1')
  return SERVICE_NAMES.reduce((value, [pattern, name]) => value.replace(pattern, name), text)
}

/** 项目现状的一行。 */
export function projectLine(project: FaSidebarView['projects'][number], t: Translate): string {
  const state = [
    project.presence.pendingInbox > 0 ? t('faWorkbench:presence.need', { n: project.presence.pendingInbox }) : null,
    project.presence.overdueTasks > 0 ? t('faWorkbench:chat.contextOverdue', { n: project.presence.overdueTasks }) : null,
    project.presence.owed > 0 ? t('faWorkbench:chat.contextOwed', { n: project.presence.owed }) : null,
  ].filter(Boolean).join('，') || t('faWorkbench:presence.calm')
  return `- ${plain(project.title)}：${t('faWorkbench:step.label', { n: project.step.n, name: plain(project.step.name) })}`
    + ` · ${t('faWorkbench:step.day', { n: project.step.days })}；${state}`
}
