/**
 * 工作台搜索的类型。
 *
 * 搜索把工作台里展示的数据分成八类，每一类是一个标签页；选“全部”时按类分组列出来。
 * 每一条能搜到的东西是一条记录（FaSearchDoc）：自己的名字、下面一行、能检索的字段、点了去哪里。
 * 结构化数据由索引从数据底座里生成（index.ts）；文件、文档、对话由全文检索的结果转过来（content.ts）。
 */
import type { SearchHitDto } from '../../../../shared/search'
import type { FaContentBlock } from '../content/FaProjectContent'

export type FaSearchCategory = 'project' | 'investor' | 'event' | 'schedule' | 'todo' | 'material' | 'chat' | 'team'

export type FaSearchTab = 'all' | FaSearchCategory

/** 标签页的先后：照应用里的位置排，先是项目，再是总助手的四页，再是挂在项目上的东西。 */
export const FA_SEARCH_CATEGORIES: ReadonlyArray<FaSearchCategory> = [
  'project', 'investor', 'event', 'schedule', 'team', 'todo', 'material', 'chat',
]

export type FaSearchKind =
  | 'deal' | 'progress' | 'report' | 'closing' | 'inbox' | 'summary'
  | 'firm' | 'person' | 'tracklog'
  | 'company' | 'round'
  | 'meeting'
  | 'todo'
  | 'deal-doc' | 'file' | 'document' | 'watermark'
  | 'message'
  | 'profile'

export const FA_SEARCH_CATEGORY_OF: Record<FaSearchKind, FaSearchCategory> = {
  deal: 'project', progress: 'project', report: 'project', closing: 'project', inbox: 'project', summary: 'project',
  firm: 'investor', person: 'investor', tracklog: 'investor',
  company: 'event', round: 'event',
  meeting: 'schedule',
  todo: 'todo',
  'deal-doc': 'material', file: 'material', document: 'material', watermark: 'material',
  message: 'chat',
  profile: 'team',
}

/** 一个可检索的字段。text 已经转成小写；hidden 的字段只用来匹配，永远不显示（联系方式）。 */
export interface FaSearchField {
  w: number
  text: string
  /** 命中别的字段都不算数时，拿这一段前后当摘要（备注、反馈这类长文字）。raw 是原文，只在这种字段上有。 */
  snippet?: boolean
  raw?: string
  hidden?: boolean
}

export type FaSearchIcon = 'meeting' | 'todo' | 'file' | 'web' | 'send' | 'round'

export type FaSearchAvatar =
  | { type: 'face'; roomId: string; name: string }
  | { type: 'gram'; name: string }
  | { type: 'general' }
  | { type: 'icon'; icon: FaSearchIcon; alert?: boolean }

/** 点了这条记录去哪里。 */
export type FaSearchTarget =
  | {
    kind: 'project'
    roomId: string
    block?: FaContentBlock
    /** 到了那一块以后滚到并高亮的元素。 */
    anchor?: string
    /** 进了项目以后在内容区原位预览的文件；documentId 给本地没有原件时去云端取。 */
    preview?: { fileId: string; name: string; documentId?: string }
    /** 交给那一块的请求：把某一行展开、把某一天的日程选上。 */
    reveal?: FaSearchReveal
  }
  | { kind: 'general'; tab: string; reveal?: FaSearchReveal; anchor?: string }
  | { kind: 'institution'; roomId: string }
  | { kind: 'libraryFile'; fileId: string; name: string }
  | { kind: 'document'; roomId: string; documentId: string }
  | { kind: 'message'; roomId: string | null; messageId: string | null; legacy?: SearchHitDto }

/** 交给页面里某一处的请求。kind 是哪一处（投资人页、日历页、项目里的机构清单……），id 是哪一条。 */
export interface FaSearchReveal {
  kind: string
  id: string
  hint?: Record<string, string>
}

export interface FaSearchDoc {
  /** `${kind}:${id}`，一条记录一个。 */
  key: string
  kind: FaSearchKind
  category: FaSearchCategory
  id: string
  title: string
  /** 名字下面那一行。 */
  sub: string
  /** 右边的小字：这一条是什么，或者它的状态。 */
  note: string
  /** note 要不要按提醒色画（超期）。 */
  alert: boolean
  avatar: FaSearchAvatar
  target: FaSearchTarget
  /** 同分时谁在前：数字小的在前。 */
  rank: number
  /** 这条记录是哪一天的，给“即将开始”“最近打开”排先后用；没有时间的没有。 */
  at: number | null
  /** 结束的时刻（日程）。在它以前都算没开完。 */
  end?: number | null
  /** 已经做完的（待办）。 */
  done?: boolean
  fields: FaSearchField[]
  /** 所有字段合在一起，先在这里找一遍，找不到就不用逐个字段比。 */
  hay: string
}

export interface FaSearchHit {
  doc: FaSearchDoc
  score: number
  /** 只在长文字里命中时，那一段前后。显示成名字下面那一行。 */
  snippet: string | null
}

export interface FaSearchGroup {
  category: FaSearchCategory
  hits: FaSearchHit[]
  /** 这一类一共命中多少条，没截断以前的数。 */
  total: number
}

export const docKey = (kind: FaSearchKind, id: string): string => `${kind}:${id}`
