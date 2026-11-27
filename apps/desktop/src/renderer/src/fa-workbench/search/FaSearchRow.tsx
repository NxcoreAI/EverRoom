/**
 * 搜索面板里的一条结果：头像、名字，名字下面一行；右边是它是什么、或者它的状态。整行点了打开。
 */
import { memo, useMemo } from 'react'
import { CalendarDays, CircleCheck, FileText, Globe2, Layers, Send } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { splitHighlight } from '@/components/search/search-highlight'
import type { FaPresenceMood } from '../../../../shared/fa-workbench'
import { FaGeneralFace, FaFace, FaGram } from '../avatar'
import { faAvatarOf } from '../config'
import type { FaSearchAvatar, FaSearchHit, FaSearchIcon } from './types'

const ICONS: Record<FaSearchIcon, LucideIcon> = {
  meeting: CalendarDays, todo: CircleCheck, file: FileText, web: Globe2, send: Send, round: Layers,
}

interface FaSearchRowProps {
  id: string
  hit: FaSearchHit
  query: string
  selected: boolean
  moodOf: (roomId: string) => FaPresenceMood
  onOpen: (hit: FaSearchHit) => void
}

export const FaSearchRow = memo(function FaSearchRow({ id, hit, query, selected, moodOf, onOpen }: FaSearchRowProps) {
  const { doc } = hit
  return (
    <div
      id={id}
      className="fa-srch-row"
      role="option"
      aria-selected={selected}
      data-key={doc.key}
      // 按下去不让输入框丢焦点：焦点一直在输入框里，上下键才接着好使。
      onMouseDown={(event) => { event.preventDefault() }}
      onClick={() => { onOpen(hit) }}
    >
      <FaSearchAvatar avatar={doc.avatar} moodOf={moodOf} />
      <span className="fa-srch-text">
        <span className="fa-srch-title"><Highlighted text={doc.title} query={query} /></span>
        <span className="fa-srch-sub"><Highlighted text={hit.snippet ?? doc.sub} query={query} /></span>
      </span>
      {doc.note ? <span className="fa-srch-note" data-alert={doc.alert ? 'true' : undefined}>{doc.note}</span> : null}
    </div>
  )
})

/** 头像照界面上别处的画法：项目用它自己的那个头像，机构和人是名字的第一个字，别的用一个图标。 */
function FaSearchAvatar({ avatar, moodOf }: { avatar: FaSearchAvatar; moodOf: (roomId: string) => FaPresenceMood }) {
  if (avatar.type === 'face') {
    const face = faAvatarOf(avatar.roomId)
    return <FaFace shape={face.shape} tone={face.tone} mood={moodOf(avatar.roomId)} />
  }
  if (avatar.type === 'gram') return <FaGram name={avatar.name} />
  if (avatar.type === 'general') return <FaGeneralFace />
  const Icon = ICONS[avatar.icon]
  // 圆圈里一个图标：样子和机构、人物的头像（.fa-gram）一样。
  return (
    <span className="fa-gram fa-gram-icon fa-srch-ico" data-alert={avatar.alert ? 'true' : undefined} aria-hidden="true">
      <Icon strokeWidth={1.8} />
    </span>
  )
}

/** 对上的字加一层底色。 */
function Highlighted({ text, query }: { text: string; query: string }) {
  const segments = useMemo(() => splitHighlight(text, query), [text, query])
  return (
    <>
      {segments.map((segment, index) => (segment.hit
        ? <mark key={index} className="fa-srch-mark">{segment.text}</mark>
        : <span key={index}>{segment.text}</span>))}
    </>
  )
}
