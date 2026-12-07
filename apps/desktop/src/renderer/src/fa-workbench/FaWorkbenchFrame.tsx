import type { ReactNode } from 'react'
import { RailToggle, useFaChatOpen } from './chat/chatPanel'

/**
 * 工作台每一页的骨架：中间是内容区（content），右边是对话区（children 画在那一栏里）。
 * layout 是 chat 时右侧那一栏整块不滚动、滚动发生在消息流里；是 page 时整页滚动（机构页，没有内容区）。
 *
 * 内容区整页铺满；对话区浮在它右边，是一张带圆角和柔影的白卡（stage.css），两区间留一道空当。
 *
 * 对话区可以收起：收起后那一栏不占宽度，内容区一直排到窗口右边，展开按钮在窗口右上角。
 * 收起和展开是同一个按钮、同一个位置：压在身份行的顶边上，两边都不给它留地方。
 * 收起只是把那一栏藏起来，里面的会话一直在，助手正在写的回复不会断。
 * 哪一页有对话区由调用方定（chat）；机构页没有。
 */
export function FaWorkbenchFrame({
  layout,
  content,
  children,
  chat = false,
}: {
  layout: 'chat' | 'page'
  content: ReactNode
  children: ReactNode
  /** 这一页有可以收放的对话区。 */
  chat?: boolean
}) {
  const { open } = useFaChatOpen()
  const hasChat = layout === 'chat' && chat
  const chatOpen = !hasChat || open
  return (
    <div className="fa-wb" data-content={String(content !== null)} data-chat={chatOpen ? 'open' : 'closed'}>
      {content}
      <main className="fa-main" data-layout={layout}>{children}</main>
      {hasChat ? (
        <div className="fa-chat-toggle"><RailToggle /></div>
      ) : null}
    </div>
  )
}
