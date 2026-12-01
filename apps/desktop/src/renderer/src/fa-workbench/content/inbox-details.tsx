/**
 * “等你确认”里由别的模块登记的条目种类：展开以后画什么、确认和驳回的按钮放哪里，都由登记的模块定。
 * 会后反馈和机构信号两种照旧由 ConfirmBlock 自己画；会议的会后整理在 meeting 里登记。
 * 要登记一种，在自己的模块加载时调 registerInboxDetail，再把那个模块引到挂得上的地方。
 */
import type { ReactNode } from 'react'
import type { FaInboxItemView } from '../../../../shared/fa-workbench'

/** 展开一条登记过的条目时交给它的东西。 */
export interface FaInboxDetailProps {
  item: FaInboxItemView
  /** 正在处理这一条。 */
  busy: boolean
  /** 这一条自己的写入：抛错就是没做成。做成了清单接着处理下一条。 */
  settle: (work: () => Promise<unknown>) => Promise<boolean>
  /** 打开项目里的原文。 */
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}

export interface FaInboxDetail {
  /** 展开以后画的内容，确认和驳回的按钮也在里面。 */
  render: (props: FaInboxDetailProps) => ReactNode
  /** 标题下面那一行小字。不给就照默认的写：种类 · 机构。 */
  meta?: (item: FaInboxItemView) => ReactNode
}

const details = new Map<string, FaInboxDetail>()

export function registerInboxDetail(kind: string, detail: FaInboxDetail): void {
  details.set(kind, detail)
}

export function inboxDetailOf(kind: string): FaInboxDetail | null {
  return details.get(kind) ?? null
}

/** 别处要把某一条展开、滚到眼前（“今天的会”点了“整理待确认”）：发这个页面事件，detail 是 { id }。 */
export const FA_INBOX_OPEN_EVENT = 'fa:inbox-open'
export const FA_INBOX_ITEM_ID = 'fa-inbox-item'

/**
 * 换一页再展开某一条（总助手的“资料整理”点“去处理”）：那一页的清单还没挂上，事件会丢。
 * 先记在这里，清单挂上来时取走，用它当“点过的那一条”。
 */
let requestedOpenId: string | null = null

export function requestInboxOpen(id: string): void {
  requestedOpenId = id
}

export function takeRequestedInboxOpen(): string | null {
  const id = requestedOpenId
  requestedOpenId = null
  return id
}

/** 画出来的那一条的 id：事件找到它，滚过去、把焦点给它。 */
export const faInboxItemDomId = (itemId: string): string => `${FA_INBOX_ITEM_ID}-${itemId}`
