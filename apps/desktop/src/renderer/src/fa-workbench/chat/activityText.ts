import type { Translate } from '@/i18n/LocaleContext'

/**
 * 把助手执行轨迹里的说明（工具结果摘要、状态句）换成当前语言的文案。
 * 轨迹里有些说明是网关按中文写死的；这里认得出就译，认不出原样返回。
 * 旧面板里逐句的映射表随面板一起删了，这里只保留 FA 轨迹真正用到的几句。
 */
export function localizeAgentActivityText(value: string | undefined, t: Translate): string | undefined {
  if (!value) return value
  const exactKeys: Record<string, string> = {
    '工具调用失败': 'surface:agentExecutionTimeline.failed',
    '工具调用失败。': 'surface:agentExecutionTimeline.failed',
    '操作已停止。': 'surface:agentExecutionTimeline.stopped',
    '操作已停止': 'surface:agentExecutionTimeline.stopped',
  }
  const exactKey = exactKeys[value]
  if (exactKey) return t(exactKey)
  const resultCount = /^获得 (\d+) 条结果$/.exec(value)
  if (resultCount) return t('surface:agentExecutionTimeline.countResults', { count: resultCount[1]! })
  const executed = /^已执行\s+(.+)$/u.exec(value)
  if (executed) return t('surface:agentExecutionTimeline.executedName', { name: executed[1]! })
  const executing = /^执行\s+(.+)$/u.exec(value)
  if (executing) return t('surface:agentExecutionTimeline.executingName', { name: executing[1]! })
  return value
}