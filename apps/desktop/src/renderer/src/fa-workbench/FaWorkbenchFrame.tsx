import type { ReactNode } from 'react'
import { useFaChatOpen } from './chat/chatPanel'

/**
 * 工作台每一页的骨架：中间是内容区（content），右边是对话区（children 画在那一栏里）。
 * layout 是 chat 时右侧那一栏整块不滚动、滚动发生在消息流里；是 page 时整页滚动（机构页，没有内容区）。
 *
 * 对话区可以收起：收起后那一栏不占宽度，内容区一直排到窗口右边，展开按钮在内容区右上角。
 * 展开着的收起按钮也在同一个位置（身份行右上角），收起以后按钮不跳地方。
 * 收起只是把那一栏藏起来，里面的会话一直在，助手正在写的回复不会断。
 * 哪一页有对话区由调用方定（chat）；机构页没有。
 * 内容区还没读出来时先不收：那时身份行不在，收了就没地方放回来。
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
  const hasChat = layout === 'chat' && chat && content !== null
  const chatOpen = !hasChat || open
  return (
    <div className="fa-wb" data-content={String(content !== null)} data-chat={chatOpen ? 'open' : 'closed'}>
      {content}
      <main className="fa-main" data-layout={layout}>{children}</main>
    </div>
  )
}