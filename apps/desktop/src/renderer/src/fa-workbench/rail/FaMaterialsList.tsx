import { useEffect, useState, type ReactNode } from 'react'
import type { FaMaterialItem, FaMaterialKind } from '../../../../shared/fa-workbench'
import { useLocale } from '@/i18n/LocaleContext'
import { FA_DAY_LABEL, FA_MATERIAL_ICONS, type FaMaterialFilter } from '../config'
import { faClock, faDayBucket, faMonthDay, type FaDayBucket } from '../format'
import { useFaMaterials } from '../FaWorkbenchContext'
import { FaEmpty } from '../primitives'
import { FaMaterialMenu } from './FaMaterialMenu'

/** 项目的文件变了（助手写完、在编辑器里改完）时发的页面事件，detail 是 { roomId }。 */
export const FA_MATERIALS_CHANGED_EVENT = 'fa:materials-changed'

const MATERIAL_KIND_LABEL = {
  doc: 'faWorkbench:material.doc',
  web: 'faWorkbench:material.web',
  file: 'faWorkbench:material.file',
} as const

const KINDS: ReadonlyArray<FaMaterialKind> = ['doc', 'web', 'file']

/**
 * 文档和文件沿用现有的打开方式：文档进原有的阅读页，文件走 Office 预览或系统应用。
 * 右侧的文件行还能右键，在访达或文件夹里找到文件本体；网页剪藏只能看标题，不做可点的行。
 */
function openMaterial(
  item: FaMaterialItem,
  roomId: string,
  onOpenDocument: (target: { roomId: string; documentId: string }) => void,
): void {
  if (item.kind === 'doc') onOpenDocument({ roomId, documentId: item.id })
  else if (item.kind === 'file') {
    window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId: item.id, originalName: item.title } }))
  }
}

export function FaMaterialsList({
  roomId,
  filter,
  onFilterChange,
  onOpenDocument,
  head,
}: {
  roomId: string
  filter: FaMaterialFilter
  onFilterChange: (filter: FaMaterialFilter) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 清单最上面的标题行：拿到清单里有几样，画标题和右边的操作。不给就没有这一行。 */
  head?: (count: number) => ReactNode
}) {
  const { t, locale } = useLocale()
  const { data, error, refresh } = useFaMaterials(roomId)
  const [notice, setNotice] = useState<string | null>(null)
  // 本项目的文件变了就重取清单；别的项目的不相干。
  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ roomId?: string } | undefined>).detail
      if (detail?.roomId === roomId) refresh()
    }
    window.addEventListener(FA_MATERIALS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(FA_MATERIALS_CHANGED_EVENT, onChanged)
  }, [refresh, roomId])
  const all = data?.items ?? []
  const items = all.filter((item) => filter === 'all' || item.kind === filter)
  // 只有清单里确实有的类型才给筛选按钮。
  const kinds = KINDS.filter((kind) => all.some((item) => item.kind === kind))
  const groups: Array<{ bucket: FaDayBucket; items: FaMaterialItem[] }> = []
  for (const item of items) {
    const bucket = faDayBucket(item.at)
    const last = groups[groups.length - 1]
    if (last && last.bucket === bucket) last.items.push(item)
    else groups.push({ bucket, items: [item] })
  }
  return (
    <div className="fa-rail-body">
      {error ? <p className="fa-error">{t('faWorkbench:loadFailed', { message: error })}</p> : null}
      {head ? head(all.length) : null}
      {kinds.length > 1 ? (
        <div className="fa-filters">
          {(['all', ...kinds] as const).map((option) => (
            <button
              key={option}
              type="button"
              className="fa-flt"
              aria-pressed={filter === option}
              onClick={() => { onFilterChange(option) }}
            >
              {t(option === 'all' ? 'faWorkbench:rail.filter.all' : MATERIAL_KIND_LABEL[option])}
            </button>
          ))}
        </div>
      ) : null}
      {groups.map((group) => (
        <div key={group.bucket}>
          <div className="fa-ghead">{t(FA_DAY_LABEL[group.bucket])}</div>
          {group.items.map((item, index) => {
            const Icon = FA_MATERIAL_ICONS[item.kind]
            const detail = item.kind === 'file' && item.detail ? item.detail : null
            const inner = (
              <>
                <Icon strokeWidth={1.8} aria-hidden="true" />
                <span className="fa-ri-text">
                  <span className="fa-ri-title">{item.title}</span>
                  <span className="fa-ri-sub">{[t(MATERIAL_KIND_LABEL[item.kind]), detail].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="fa-ri-time">
                  {group.bucket === 'earlier' ? faMonthDay(item.at) : faClock(item.at, locale)}
                </span>
              </>
            )
            const key = `${item.id}-${String(index)}`
            if (item.kind === 'web') return <div key={key} className="fa-rowitem-static" data-fa-material={item.id}>{inner}</div>
            if (item.kind === 'file') {
              return (
                <FaMaterialMenu key={key} item={item} onOpened={setNotice}>
                  <button type="button" className="fa-rowitem" data-fa-material={item.id} onClick={() => { openMaterial(item, roomId, onOpenDocument) }}>
                    {inner}
                  </button>
                </FaMaterialMenu>
              )
            }
            return (
              <button
                key={key}
                type="button"
                className="fa-rowitem"
                data-fa-material={item.id}
                onClick={() => { openMaterial(item, roomId, onOpenDocument) }}
              >
                {inner}
              </button>
            )
          })}
        </div>
      ))}
      {groups.length === 0 && !error ? <FaEmpty>{t('faWorkbench:empty.materials')}</FaEmpty> : null}
      {notice ? <p className="fa-error" role="status">{notice}</p> : null}
    </div>
  )
}
