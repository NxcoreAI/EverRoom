import { useEffect, useState } from 'react'
import type { AgentSession } from '@nxcore/agent-contract'
import type { AppLocale } from '@/i18n/LocaleContext'

/**
 * 空对话时浮在输入框上方的开场建议，由后台模型按最近的会话记录生成。
 * 生成失败、超时或没配 runtime 时返回空数组，界面不画这一块。
 */

/** 生成结果记 5 分钟，来回切页面不用每次都等模型。 */
const CACHE_MS = 5 * 60_000

interface Cache {
  key: string
  prompts: readonly string[]
  at: number
}

/** 每条对话各自一份：总助手和项目对话的最近记录不一样。 */
const caches = new Map<string, Cache>()

export function resetStarterPromptsForTests(): void {
  caches.clear()
}

/** 最近几条会话的标题，最像用户最近在忙的事。只取有标题的，空对话不占名额。 */
function recentTitles(sessions: readonly AgentSession[]): Array<{ title: string; updatedAt: string }> {
  return [...sessions]
    .filter((session) => (session.title ?? '').trim().length > 0)
    .sort((left, right) => Date.parse(right.updatedAt ?? '') - Date.parse(left.updatedAt ?? ''))
    .slice(0, 8)
    .map((session) => ({ title: session.title!.trim(), updatedAt: session.updatedAt }))
}

export function useStarterPrompts(input: {
  /** 这段对话是哪一页：总助手或项目。 */
  pageLabel: string
  /** 项目对话给项目的名字，总助手没有。 */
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
  // 总助手和每个项目的建议各自一份，切项目时不会串。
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
    let cancelled = false
    api.suggestStarterPrompts({ pageLabel, roomTitle, recentSessions, language: locale })
      .then(({ prompts: next }) => {
        if (cancelled || !next?.length) return
        caches.set(cacheKey, { key, prompts: next, at: Date.now() })
        setPrompts(next)
      })
      .catch(() => {
        // 模型没配好或者超时：不画这一块，输入框照常。
      })
    return () => { cancelled = true }
    // recentKey 已经把会话列表按内容收进来了。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pageLabel, roomTitle, locale, recentKey])

  return prompts
}