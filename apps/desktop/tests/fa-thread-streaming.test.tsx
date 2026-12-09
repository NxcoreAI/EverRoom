/**
 * 对话区流式渲染的回归：一条回复边出字边画时，已有消息的 markdown 不能跟着每个字重新解析。
 * 修复前 30 条历史消息下，每来一个字把 31 个块全部重解析一遍，单字要 6 毫秒多，回复越长越卡。
 */
import TestRenderer, { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 每画一次 markdown 记一笔；替代真的解析器，数字就是“解析了多少次”。 */
const state = { parses: 0 }
vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: string }) => {
    state.parses += 1
    return <div>{children}</div>
  },
  defaultUrlTransform: (url: string) => url,
}))

import { FaMarkdown, FaMessage, FaThread } from '../src/renderer/src/fa-workbench/thread'

/**
 * 每次画都给新的 onLink 函数——真实对话里就是这样（回调写在组件函数体里）。
 * 历史段落不能因为这个重新解析。
 */
function Stream({ history, tail }: { history: string[]; tail: string }) {
  const onLink = (_href: string): void => undefined
  return (
    <FaThread label="bench">
      {history.map((text, at) => (
        <FaMessage key={at} avatar={<span />}>
          <FaMarkdown markdown={text} onLink={onLink} />
        </FaMessage>
      ))}
      <FaMessage avatar={<span />}>
        <FaMarkdown markdown={tail} onLink={onLink} />
      </FaMessage>
    </FaThread>
  )
}

describe('对话流式渲染', () => {
  beforeEach(() => {
    state.parses = 0
  })

  it('出字过程中历史消息不重新解析，只有正在写的那一条变', () => {
    const history = Array.from({ length: 30 }, (_, at) => `## 第 ${at} 段\n\n- 要点\n`)
    let tail = '开始'
    let renderer: TestRenderer.ReactTestRenderer | null = null
    act(() => {
      renderer = TestRenderer.create(<Stream history={history} tail={tail} />)
    })
    expect(state.parses).toBe(31)
    const tokens = 50
    for (let at = 0; at < tokens; at += 1) {
      tail += '字'
      const next = tail
      act(() => {
        renderer!.update(<Stream history={history} tail={next} />)
      })
    }
    // 50 个字只让最后那一段解析 50 次，历史 30 段一次都不该再解析。
    expect(state.parses).toBe(31 + 50)
  })

  it('同样的一段 markdown 重画时不重新解析', () => {
    const history = ['甲', '乙']
    let renderer: TestRenderer.ReactTestRenderer | null = null
    act(() => {
      renderer = TestRenderer.create(<Stream history={history} tail="丙" />)
    })
    expect(state.parses).toBe(3)
    act(() => {
      renderer!.update(<Stream history={history} tail="丙" />)
    })
    expect(state.parses).toBe(3)
  })
})