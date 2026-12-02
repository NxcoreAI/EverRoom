import { useEffect, useState } from 'react'
import type { AgentSession } from '@nxcore/agent-contract'
import type { AppLocale } from '@/i18n/LocaleContext'

/**
 * 空对话时浮在输入框上方的开场建议，由后台模型按最近的会话记录生成。
 * 生成失败、超时或没配 runtime 时返回空数组，界面不画这一块。
 * 失败以后自己再试：网关刚起、模型配置刚保存时，建议服务常常晚一步才好，
 * 用户停在空对话上等得到建议。
 */

/** 生成结果记 5 分钟，来回切页面不用每次都等模型。 */
const CACHE_MS = 5 * 60_000
/** 网关不可用、模型没配好这类失败：等这么久再试。模型配置随时可能被保存。 */
const CONFIG_RETRY_MS = 15_000
/** 生成中、超时、上游报错：按翻倍退避再试，最多两次。 */
const TRANSIENT_RETRY_MS = 30_000
const MAX_TRANSIENT_RETRIES = 2

interface Cache {
  key: string
  prompts: readonly string[]
  at: number
}

/**
 * 失败退避：同一页同一份输入（key）在什么时候之前不重试、已经试过几次。
 * 生成成功就清掉；用户离开这段空对话再回来，间隔够长就再试。
 */
interface Failure {
  key: string
  until: number
  retries: number
}

/** 每条对话各自一份：首页和项目对话的最近记录不一样。 */
const caches = new Map<string, Cache>()
const failures = new Map<string, Failure>()

export function resetStarterPromptsForTests(): void {
  caches.clear()
  failures.clear()
}

/** 最近几条会话的标题，最像用户最近在忙的事。只取有标题的，空对话不占名额。 */
function recentTitles(sessions: readonly AgentSession[]): Array<{ title: string; updatedAt: string }> {
  return [...sessions]
    .filter((session) => (session.title ?? '').trim().length > 0)
    .sort((left, right) => Date.parse(right.updatedAt ?? '') - Date.parse(left.updatedAt ?? ''))
    .slice(0, 8)
    .map((session) => ({ title: session.title!.trim(), updatedAt: session.updatedAt }))
}

/**
 * 网关没起、或建议用的模型运行时还没配好：用户一保存模型配置就可能好，等一会儿再试。
 * 主进程对网关不可用的回答是"…Gateway 尚未就绪"，建议服务没配好是
 * "Conversation suggestion runtime is not configured"；生成的 run 还在跑是 "suggestion busy"。
 */
function isConfigFailure(message: string): boolean {
  return /尚未就绪|not configured|suggestion_runtime_unavailable/i.test(message)
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useStarterPrompts(input: {
  /** 这段对话是哪一页：首页或项目。 */
  pageLabel: string
  /** 项目对话给项目的名字，首页没有。 */
  roomTitle: string | null
  locale: AppLocale
  /** 只有空对话才要建议。 */
  enabled: boolean
  sessions: readonly AgentSession[]
}): readonly string[] {
  const { pageLabel, roomTitle, locale, enabled, sessions } = input
  const [prompts, setPrompts] = useState<readonly string[]>([])
  // 会话列表每个渲染都可能换一个新数组，按内容算的 key 才是稳定的。
  const recentKey = recentTitles(sessions).map((item) => item.title).join('/')
  // 首页和每个项目的建议各自一份，切项目时不会串。
  const cacheKey = `${pageLabel}|${roomTitle ?? ''}`

  // 空对话时才生成；对话一开始、或者这一段不显示建议，就把旧的清掉。
  useEffect(() => {
    if (!enabled) {
      setPrompts([])
      return
    }
    const api = window.nxcore?.agent
    if (!api?.suggestStarterPrompts) return
    const recentSessions = recentTitles(sessions)
    const key = `${cacheKey}|${locale}|${recentKey}`
    const cached = caches.get(cacheKey)
    if (cached && cached.key === key && Date.now() - cached.at < CACHE_MS) {
      setPrompts(cached.prompts)
      return
    }
    // 刚失败过、还没到重试时间，或者暂时性失败已经试满：不画，也不发请求。
    const failed = failures.get(cacheKey)
    if (failed && failed.key === key && Date.now() < failed.until) return

    let cancelled = false
    let timer: number | null = null
    const request = (): void => {
      // 每次先清掉旧建议再等：不能一边显示错的建议一边重试。
      api.suggestStarterPrompts!({ pageLabel, roomTitle, recentSessions, language: locale })
        .then(({ prompts: next }) => {
          if (cancelled) return
          // 模型没给内容（偶尔空回复），过一会儿再试一次。
          if (!next?.length) throw new Error('suggestion_empty')
          failures.delete(cacheKey)
          caches.set(cacheKey, { key, prompts: next, at: Date.now() })
          setPrompts(next)
        })
        .catch((error: unknown) => {
          if (cancelled) return
          const message = errorMessageOf(error)
          // 生成中的占位不是错：马上再问一次。
          if (/suggestion busy/i.test(message)) {
            timer = window.setTimeout(request, 1_000)
            return
          }
          const previous = failures.get(cacheKey)
          const retries = previous && previous.key === key ? previous.retries : 0
          const config = isConfigFailure(message)
          if (!config && retries >= MAX_TRANSIENT_RETRIES) {
            failures.set(cacheKey, { key, until: Number.POSITIVE_INFINITY, retries })
            return
          }
          const wait = config ? CONFIG_RETRY_MS : TRANSIENT_RETRY_MS * 2 ** retries
          failures.set(cacheKey, { key, until: Date.now() + wait, retries: retries + 1 })
          timer = window.setTimeout(request, wait)
        })
    }
    request()
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
    }
    // recentKey 已经把会话列表按内容收进来了。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pageLabel, roomTitle, locale, recentKey])

  return prompts
}