/**
 * 概览页：助手在这个项目的对话里做完的事，按时间倒序一行一条。
 * 只有助手的成果出现在这里：总结、起草、整理、登记文件。人自己的写入不产生这一行。
 *
 * 一条都没有的时候，写清楚这里是放什么的，并留一个说到对话里去的入口。
 * 点开一条：结果有文件就打开那份文件，没有就把对话区放出来。
 */
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealInsight } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaChatOpen } from '../chat/chatPanel'
import { faMonthDay } from '../format'
import { FaSection } from './atoms'

const KIND_LABEL: Record<FaDealInsight['kind'], string> = {
  summary: 'faWorkbench:insight.kind.summary',
  eval: 'faWorkbench:insight.kind.eval',
  document: 'faWorkbench:insight.kind.document',
  file: 'faWorkbench:insight.kind.file',
  task: 'faWorkbench:insight.kind.task',
}

export function InsightsBlock({
  project,
  items,
  onOpenDocument,
}: {
  project: FaListedProject
  items: readonly FaDealInsight[]
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t } = useLocale()
  const { setOpen } = useFaChatOpen()

  const open = (item: FaDealInsight) => {
    if (item.document_id) {
      onOpenDocument({ roomId: project.roomId, documentId: item.document_id })
      return
    }
    setOpen(true)
  }

  return (
    <FaSection title={t('faWorkbench:insight.title')} count={items.length || undefined}>
      {items.length ? (
        <div className="fa-sheet">
          {items.map((item) => (
            <div className="fa-cx-item" key={item.id}>
              <button type="button" className="fa-cx-ins" onClick={() => { open(item) }}>
                <span className="fa-cx-ins-head">
                  <span className="fa-cx-ins-k">{t(KIND_LABEL[item.kind])}</span>
                  <span className="fa-cx-ins-t">{item.title}</span>
                  <span className="fa-cx-ins-at">{faMonthDay(item.created_at)}</span>
                </span>
                {item.body ? <span className="fa-cx-ins-body">{item.body}</span> : null}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="fa-sheet">
          <div className="fa-cx-item">
            <div className="fa-cx-ins-empty">
              <p className="fa-empty">{t('faWorkbench:insight.empty')}</p>
              <button type="button" className="fa-btn" onClick={() => { setOpen(true) }}>{t('faWorkbench:insight.toChat')}</button>
            </div>
          </div>
        </div>
      )}
    </FaSection>
  )
}