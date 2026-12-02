/** @vitest-environment happy-dom */
/**
 * 空对话的开场建议：失败以后自己再试。
 * 网关刚起、模型配置刚保存时建议服务常常晚一步才好，一直停在失败的画面上用户看不到建议。
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentSession } from '@nxcore/agent-contract'
import { LocaleProvider } from '../src/renderer/src/i18n/LocaleContext'
import { resetStarterPromptsForTests, useStarterPrompts } from '../src/renderer/src/fa-workbench/chat/starterPrompts'

const session = (title: string): AgentSession => ({
  id: `s-${title}`, roomId: null, pageLabel: 'FA 首页', runtimeId: 'pi', activeAgentId: 'main',
  title, status: 'idle', createdAt: '2026-12-02T01:00:00.000Z', updatedAt: '2026-12-02T01:00:00.000Z',
})

let container: HTMLDivElement | null = null
let root: Root | null = null

function Probe({ enabled }: { enabled: boolean }) {
  const prompts = useStarterPrompts({
    pageLabel: 'FA 首页',
    roomTitle: null,
    locale: 'zh-CN',
    enabled,
    sessions: [session('看板项目状态整理')],
  })
  // 把建议写进 DOM，测试从页面上读，和用户看到的一样。
  return <div data-count={prompts.length}>{prompts.join('|')}</div>
}

async function mount(enabled = true): Promise<void> {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(<LocaleProvider><Probe enabled={enabled} /></LocaleProvider>)
  })
}

beforeEach(() => {
  resetStarterPromptsForTests()
  vi.useFakeTimers()
})

afterEach(() => {
  act(() => { root?.unmount() })
  container?.remove()
  root = null
  container = null
  vi.useRealTimers()
  delete (window as { nxcore?: unknown }).nxcore
})

/** 页面上现在画出的建议。 */
function shownPrompts(): string[] {
  const text = container?.textContent ?? ''
  return text ? text.split('|') : []
}

function installSuggest(implementation: () => Promise<{ prompts: string[] }>): ReturnType<typeof vi.fn> {
  const suggest = vi.fn(implementation)
  ;(window as unknown as { nxcore: unknown }).nxcore = {
    agent: { suggestStarterPrompts: suggest },
    locale: { system: 'zh-CN', getSystem: async () => 'zh-CN', set: () => undefined },
  }
  return suggest
}

describe('开场建议的失败重试', () => {
  it('模型配置还没配好：等一会儿自己再问，配好后建议出现', async () => {
    let attempt = 0
    const suggest = installSuggest(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('Conversation suggestion runtime is not configured')
      return { prompts: ['跟进星析科技的进展'] }
    })
    await mount()
    expect(suggest).toHaveBeenCalledTimes(1)
    expect(shownPrompts()).toEqual([])

    // 15 秒后再试一次，这次成功了。
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(suggest).toHaveBeenCalledTimes(2)
    expect(shownPrompts()).toEqual(['跟进星析科技的进展'])
  })

  it('生成中的占位：一秒后再问，不停在空画面上', async () => {
    let attempt = 0
    const suggest = installSuggest(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('suggestion busy')
      return { prompts: ['整理本周待办'] }
    })
    await mount()
    expect(suggest).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(suggest).toHaveBeenCalledTimes(2)
    expect(shownPrompts()).toEqual(['整理本周待办'])
  })

  it('暂时性失败按退避最多再试两次，之后不再空跑', async () => {
    const suggest = installSuggest(async () => { throw new Error('Request failed with status code 500') })
    await mount()
    expect(suggest).toHaveBeenCalledTimes(1)
    // 第一次等 30 秒，第二次等 60 秒。
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    expect(suggest).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(suggest).toHaveBeenCalledTimes(3)
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000) })
    expect(suggest).toHaveBeenCalledTimes(3)
    expect(shownPrompts()).toEqual([])
  })

  it('成功后 5 分钟内重开不再请求', async () => {
    const suggest = installSuggest(async () => ({ prompts: ['整理本周待办'] }))
    await mount()
    expect(suggest).toHaveBeenCalledTimes(1)
    expect(shownPrompts()).toEqual(['整理本周待办'])
    await act(async () => { root!.unmount() })
    root = createRoot(container!)
    await act(async () => {
      root!.render(<LocaleProvider><Probe enabled /></LocaleProvider>)
    })
    expect(suggest).toHaveBeenCalledTimes(1)
    expect(shownPrompts()).toEqual(['整理本周待办'])
  })
})