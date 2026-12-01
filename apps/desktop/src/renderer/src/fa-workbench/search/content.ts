/**
 * 全文检索的结果（网关的 /v1/search）转成搜索面板的记录：资料（文件、文档）和对话（消息）。
 * 文件和文档的内容、对话的内容不在数据底座里，只有网关的全文索引搜得到。
 *
 * 全文索引里的 Room 不列：项目、机构、人物已经在结构化索引里，那边的信息更全。
 */
import type { Translate } from '@/i18n/LocaleContext'
import type { SearchHitDto, SearchItemType } from '../../../../shared/search'
import { faMonthDay } from '../format'
import { FA_GENERAL_CHAT_PAGE_LABEL } from '../chat/useFaGeneralChat'
import { extOf, join, time } from './indexShared'
import { hitOf, norm, termsOf } from './match'
import type { FaSearchIndex } from './index'
import { docKey, type FaSearchDoc, type FaSearchHit, type FaSearchTab } from './types'

/** 一次最多问全文检索要多少条。网关的上限是 50。 */
export const FA_SEARCH_CONTENT_LIMIT = 50
/** 一次最多送多少个字给全文检索。网关的上限是 2048。 */
export const FA_SEARCH_CONTENT_MAX_QUERY = 1000

/** 名字对上了的全文结果排得和“别的实体的名字”一档；只在内容里对上的排在长文字那一档下面。 */
const NAME_SCORE = 60
const CONTENT_SCORE = 12

/** 哪些标签页要问全文检索，问哪几类。别的标签页不问。 */
export function contentTypesFor(tab: FaSearchTab): SearchItemType[] | null {
  if (tab === 'all') return ['file', 'document', 'message']
  if (tab === 'material') return ['file', 'document']
  if (tab === 'chat') return ['message']
  return null
}

export interface FaContentContext {
  t: Translate
  /** 打开面板的那一刻。 */
  now: number
}

export function contentGroups(
  items: ReadonlyArray<SearchHitDto>,
  index: FaSearchIndex,
  query: string,
  ctx: FaContentContext,
): { material: FaSearchHit[]; chat: FaSearchHit[] } {
  const material: FaSearchHit[] = []
  const chat: FaSearchHit[] = []
  const terms = termsOf(query)
  const nowDate = new Date(ctx.now)
  // 名字里把输入的每个词都对上了：下一行照常；只在内容里对上：下一行换成搜到的那一段。
  const named = (title: string): boolean => terms.length > 0 && terms.every((term) => norm(title).includes(term))

  items.forEach((item, rank) => {
    const roomId = item.roomIds.find((id) => index.byRoom.has(id)) ?? null
    const project = roomId ? index.byRoom.get(roomId) ?? null : null
    const at = time(item.occurredAt ?? item.ingestedAt)
    const when = faMonthDay(item.occurredAt ?? item.ingestedAt, nowDate)

    if (item.itemType === 'file') {
      const web = item.sourceKind === 'web-clipper'
      const known = index.byFile.get(item.refId)
      if (known) {
        // 项目文件的内容里搜到了：并到那一条上，下一行换成那一段。
        if (!named(known.title)) material.push(hitOf(known, CONTENT_SCORE, item.snippet))
        return
      }
      const ext = web ? ctx.t('faWorkbench:material.web') : extOf(item.title)
      const doc: FaSearchDoc = {
        key: docKey('file', item.refId), kind: 'file', category: 'material', id: item.refId,
        title: item.title,
        sub: join([project?.title, ext, when]),
        note: ext,
        alert: false,
        // 网页剪藏现在只能看标题，资料清单里它也不能点开；这里点了只是回到它在清单里的那一行。
        avatar: { type: 'icon', icon: web ? 'web' : 'file' },
        target: roomId
          ? {
            kind: 'project', roomId, block: 'resources',
            ...(web ? { anchor: `[data-fa-material="${item.refId}"]` } : { preview: { fileId: item.refId, name: item.title } }),
          }
          : { kind: 'libraryFile', fileId: item.refId, name: item.title },
        rank, at, fields: [], hay: '',
      }
      material.push(hitOf(doc, named(doc.title) ? NAME_SCORE : CONTENT_SCORE, named(doc.title) ? null : item.snippet))
      return
    }

    if (item.itemType === 'document') {
      // 文档的阅读页要带着房间才打得开。不在任何项目里的文档没有去处，不列。
      if (!roomId) return
      const kind = ctx.t('faWorkbench:material.doc')
      const doc: FaSearchDoc = {
        key: docKey('document', item.refId), kind: 'document', category: 'material', id: item.refId,
        title: item.title,
        sub: join([project?.title, kind, item.versionLabel, when]),
        note: kind,
        alert: false,
        avatar: { type: 'icon', icon: 'file' },
        target: { kind: 'document', roomId, documentId: item.refId },
        rank, at, fields: [], hay: '',
      }
      material.push(hitOf(doc, named(doc.title) ? NAME_SCORE : CONTENT_SCORE, named(doc.title) ? null : item.snippet))
      return
    }

    if (item.itemType === 'message') {
      const general = item.pageId === FA_GENERAL_CHAT_PAGE_LABEL
      const mine = Boolean(project) || general
      const doc: FaSearchDoc = {
        key: docKey('message', item.refId), kind: 'message', category: 'chat', id: item.refId,
        // 工作台里每段对话固定属于一个项目（或总助手），标题写它属于谁，比会话自己的名字好认。
        title: project?.title ?? (general ? ctx.t('faWorkbench:general.name') : item.title),
        sub: item.snippet,
        note: when,
        alert: false,
        avatar: project && roomId ? { type: 'face', roomId, name: project.title } : { type: 'general' },
        target: mine
          ? { kind: 'message', roomId: project && roomId ? roomId : null, messageId: item.refId }
          : { kind: 'message', roomId: null, messageId: null, legacy: item },
        rank, at, fields: [], hay: '',
      }
      chat.push(hitOf(doc, named(doc.title) ? NAME_SCORE : CONTENT_SCORE))
    }
  })

  return { material, chat }
}
