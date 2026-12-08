import type { Translate } from '@/i18n/LocaleContext'
import { isStaleApprovalError } from '@/fa-workbench/agent/agentShellApprovals'

/** 原文太长时截断；完整报文用户在日志里找。 */
function shorten(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim()
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

/**
 * 运行失败的原因换成用户看得懂的话。认不出来的错误保留原文，
 * 再加一句它能做什么：重试，或找管理员。
 */
export function friendlyRunError(raw: string, t: Translate): string {
  const text = raw.trim()
  if (!text) return t('faWorkbench:chat.error.unknown')
  if (/runtime_config_not_ready/i.test(text)) return t('faWorkbench:chat.error.runtimeNotReady')
  if (/model_not_found|Model not exist/i.test(text)) return t('faWorkbench:chat.error.modelMissing')
  if (/rejected by an internal MaaS|The request is invalid|packy_invalid_request/i.test(text)) {
    return t('faWorkbench:chat.error.upstreamRejected')
  }
  if (/ai_quota_exhausted/i.test(text)) return t('faWorkbench:chat.error.quota')
  if (/already has an active run|agent_session_busy/i.test(text)) return t('faWorkbench:chat.error.busy')
  if (/local_agent_runtime_unavailable/i.test(text)) return t('faWorkbench:chat.error.runtimeUnavailable')
  if (isStaleApprovalError(text)) return t('surface:useAgentSession.approvalExpired')
  if (/Agent run failed|runFailed/i.test(text)) return t('faWorkbench:chat.error.unknown')
  return t('faWorkbench:chat.error.unknownDetail', { detail: shorten(text) })
}