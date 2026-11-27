import type { ReactNode } from 'react'
import { FaChatReopen, toggleFaChatPanel, useFaChatOpen } from './chat/chatPanel'

/**
 * 工作台每一页的骨架：中间是内容区（content），右边是对话区（children 画在那一栏里）。
 * layout 是 chat 时右侧那一栏整块不滚动、滚动发生在消息流里；是 page 时整页滚动（机构页，没有内容区）。
 *
 * 对话区可以收起：收起后那一栏不占宽度，内容区排到右边的一条细边，细边中间的按钮把对话区放回来。
 * 收起只是把那一栏藏起来，里面的会话一直在，助手正在写的回复不会断。
 */
export function FaWorkbenchFrame({
  layout,
  content,
  children,
}: {
  layout: 'chat' | 'page'
  content: ReactNode
  children: ReactNode
}) {
  const { open } = useFaChatOpen()
  // 有内容区、并且这一页是对话布局，才有对话区可收。机构页和内容区还没读出来的时候照常摆。
  const hasChat = layout === 'chat' && content !== null
  const chatOpen = !hasChat || open
  return (
    <div className="fa-wb" data-content={String(content !== null)} data-chat={chatOpen ? 'open' : 'closed'}>
      {content}
      <main className="fa-main" data-layout={layout}>{children}</main>
      {hasChat && !chatOpen ? (
        <div className="fa-chat-edge"><FaChatReopen onOpen={(button) => { toggleFaChatPanel(true, button) }} /></div>
      ) : null}
    </div>
  )
}
