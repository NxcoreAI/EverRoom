/**
 * 结构化数据的索引：把数据底座里的行变成一条条能搜的记录。只算不画，也不取数。
 *
 * 工作台里展示的每一种数据都在索引里有一段，分在三个文件里：
 * indexProject.ts（项目和挂在项目上的）、indexInvestor.ts（机构、投资人、对接记录）、
 * indexLibrary.ts（事件、日程、待办、项目文件和分发记录、同事）。以后多一种能搜的数据，在对应的文件里加一段。
 * 文件、文档、对话的内容不在数据底座里，由 content.ts 从全文检索的结果转过来。
 */
import { haystackOf } from './match'
import { FA_SEARCH_UPCOMING_WINDOW, indexContextOf, type FaIndexContext, type FaSearchDraft, type FaSearchIndexInput } from './indexShared'
import { investorDrafts } from './indexInvestor'
import { libraryDrafts } from './indexLibrary'
import { projectDrafts } from './indexProject'
import { docKey, FA_SEARCH_CATEGORIES, FA_SEARCH_CATEGORY_OF, type FaSearchCategory, type FaSearchDoc, type FaSearchField } from './types'

export type { FaSearchIndexInput } from './indexShared'

export interface FaSearchIndex {
  /** 每一类的全部记录，按它们自己的先后排好。 */
  docs: Record<FaSearchCategory, FaSearchDoc[]>
  byKey: Map<string, FaSearchDoc>
  /** 项目的房间编号到项目。 */
  byRoom: Map<string, FaSearchDoc>
  /** 机构的房间编号到机构。从机构页回来时记“最近打开”用。 */
  byInstitutionRoom: Map<string, FaSearchDoc>
  /** 文件库里的编号到项目文件。全文检索搜到一份项目文件的内容时，并到这一条上。 */
  byFile: Map<string, FaSearchDoc>
  /** 还没开完的日程，按开始时间从近到远。 */
  upcoming: FaSearchDoc[]
  /** 没做完、三天内到期的待办，超期的在前。 */
  due: FaSearchDoc[]
}

export function buildFaSearchIndex(input: FaSearchIndexInput): FaSearchIndex {
  const ctx = indexContextOf(input)
  const drafts = emptyDrafts()
  for (const draft of [...projectDrafts(ctx), ...investorDrafts(ctx), ...libraryDrafts(ctx)]) {
    drafts[FA_SEARCH_CATEGORY_OF[draft.kind]].push(draft)
  }
  return finish(ctx, drafts)
}

function emptyDrafts(): Record<FaSearchCategory, FaSearchDraft[]> {
  return { project: [], investor: [], event: [], schedule: [], team: [], todo: [], material: [], chat: [] }
}

/** 给每条记上先后和合并的检索串，再建几张查找表。 */
function finish(ctx: FaIndexContext, drafts: Record<FaSearchCategory, FaSearchDraft[]>): FaSearchIndex {
  const { now } = ctx
  // 日程：没开完的在前，开始早的在前；开完的在后，开始晚的在前。
  drafts.schedule.sort((a, b) => {
    const waitingA = (a.end ?? a.at ?? 0) >= now
    const waitingB = (b.end ?? b.at ?? 0) >= now
    if (waitingA !== waitingB) return waitingA ? -1 : 1
    return waitingA ? (a.at ?? 0) - (b.at ?? 0) : (b.at ?? 0) - (a.at ?? 0)
  })
  // 待办：没做完的在前，截止早的在前（超期的自然在最前）；做完的在后。
  drafts.todo.sort((a, b) => Number(Boolean(a.done)) - Number(Boolean(b.done)) || (a.at ?? 0) - (b.at ?? 0))

  const docs = {} as Record<FaSearchCategory, FaSearchDoc[]>
  const byKey = new Map<string, FaSearchDoc>()
  const byRoom = new Map<string, FaSearchDoc>()
  const byInstitutionRoom = new Map<string, FaSearchDoc>()
  const byFile = new Map<string, FaSearchDoc>()
  for (const category of FA_SEARCH_CATEGORIES) {
    docs[category] = drafts[category].map((draft, rank): FaSearchDoc => {
      const fields = draft.fields.filter((item): item is FaSearchField => item !== null)
      const doc: FaSearchDoc = {
        key: docKey(draft.kind, draft.id),
        kind: draft.kind,
        category,
        id: draft.id,
        title: draft.title,
        sub: draft.sub,
        note: draft.note ?? '',
        alert: Boolean(draft.alert),
        done: Boolean(draft.done),
        avatar: draft.avatar,
        target: draft.target,
        rank,
        at: draft.at ?? null,
        end: draft.end ?? null,
        fields,
        hay: haystackOf(fields),
      }
      byKey.set(doc.key, doc)
      if (doc.kind === 'deal' && doc.target.kind === 'project') byRoom.set(doc.target.roomId, doc)
      if (doc.kind === 'firm') {
        const room = ctx.firmRooms.get(doc.id)
        if (room) byInstitutionRoom.set(room, doc)
      }
      if (doc.target.kind === 'project' && doc.target.preview) byFile.set(doc.target.preview.fileId, doc)
      return doc
    })
  }
  return {
    docs,
    byKey,
    byRoom,
    byInstitutionRoom,
    byFile,
    // schedule 已经排好：没开完的按开始时间从近到远。只列日历上看得到的那几场。
    upcoming: docs.schedule.filter((doc) => (doc.end ?? 0) >= now && doc.target.kind === 'general').slice(0, 6),
    due: docs.todo.filter((doc) => !doc.done && doc.at !== null && doc.at < now + FA_SEARCH_UPCOMING_WINDOW).slice(0, 6),
  }
}
