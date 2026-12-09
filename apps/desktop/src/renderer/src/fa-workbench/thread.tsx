import { memo, useRef, type MouseEvent, type ReactNode } from 'react'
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

/**
 * 对话区里的一段 markdown。站内链接（fa:// 开头）交给 onLink，其他链接交给系统浏览器。
 *
 * 流式回复时每来一个字，整条消息流都会重画。这里按 markdown 文本比较，没变的段落不重新解析：
 * 解析一段要一两毫秒，历史消息一多，每个字都重解析全部段落就会卡。
 * 回调走 ref，调用方每次重画都给新函数也不影响比较。
 */
export const FaMarkdown = memo(function FaMarkdown({ markdown, onLink }: { markdown: string; onLink?: (href: string) => void }) {
  const linkRef = useRef(onLink)
  linkRef.current = onLink
  const onAnchor = (event: MouseEvent<HTMLAnchorElement>) => {
    const href = event.currentTarget.getAttribute('href') ?? ''
    if (!href.startsWith(FA_LINK_PREFIX)) return
    event.preventDefault()
    linkRef.current?.(href)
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
}, (before, after) => before.markdown === after.markdown)
