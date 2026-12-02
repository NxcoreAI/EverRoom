import type { MouseEvent, ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { FA_LINK_PREFIX } from './brief'

/** 对话区里可滚动的消息流。 */
export function FaThread({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="fa-thread" aria-label={label}>
      {children}
    </div>
  )
}

/** 一条消息：左边是头像，右边是正文。messageId 是它在会话里的编号，从搜索跳过来时要靠它找到这一条。 */
export function FaMessage({ avatar, messageId, children }: { avatar: ReactNode; messageId?: string; children: ReactNode }) {
  return (
    <div className="fa-msg" data-fa-msg={messageId}>
      {avatar}
      <div className="fa-msg-body">{children}</div>
    </div>
  )
}

/** 对话区里的一段 markdown。站内链接（fa:// 开头）交给 onLink，其他链接交给系统浏览器。 */
export function FaMarkdown({ markdown, onLink }: { markdown: string; onLink?: (href: string) => void }) {
  const onAnchor = (event: MouseEvent<HTMLAnchorElement>) => {
    const href = event.currentTarget.getAttribute('href') ?? ''
    if (!href.startsWith(FA_LINK_PREFIX)) return
    event.preventDefault()
    onLink?.(href)
  }
  return (
    <div className="fa-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (url.startsWith(FA_LINK_PREFIX) ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, node: _node, ...rest }) => (href?.startsWith(FA_LINK_PREFIX)
            ? <a {...rest} href={href} onClick={onAnchor} />
            : <a {...rest} href={href} target="_blank" rel="noreferrer noopener" />),
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  )
}
