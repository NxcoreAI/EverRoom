/**
 * 资料页的“项目资料”：一份清单，三种来源混着列，顶上按来源和年份筛。
 * 照原型（2026-12-04 用户给的 fa.html）的资料标签页：
 * - 一张清单按年份分组；每行标着种类，当前版在前；
 * - 顶上“导入会议”“+ 上传 BP / 模型”和筛选；
 * - 行上悬停能打开、问右侧 AI，右键菜单能设为当前版、移出。
 *
 * 三种来源：
 * - 项目文件（deal_documents）：只收 PDF，能改名、改类别、删除、看分发记录，能标当前版；
 * - 文档和文件（工作台自己的清单）：会议整理出的纪要、导入的原件，点开各自的原生阅读；
 * - 网页剪藏：只能看标题，不能点开。
 * 文档、剪藏不归资料页管：改名、删除去文件库；这里只给“问 AI”。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { MoreHorizontal, Search } from 'lucide-react'
import { useLocale, type Translate } from '@/i18n/LocaleContext'
import type { FaDealDocument } from '../../../../shared/fa-data'
import type { FaMaterialItem } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite, type FaLibraryRows } from './FaLibrary'
import { faMonthDay } from '../format'
import { useFaMaterials } from '../FaWorkbenchContext'
import { FA_MATERIALS_CHANGED_EVENT } from '../rail/FaMaterialsList'
import { revealMaterial } from '../rail/FaMaterialMenu'
import { ImportMeeting } from '../meeting/ImportMeeting'
import { useFaReveal } from '../search/reveal'
import type { FaSearchReveal } from '../search/types'
import { mentionInProjectChat } from '../chat/mentions'
import { useFaChatOpen } from '../chat/chatPanel'
import {
  FaConfirm,
  FaCxError,
  FaInline,
  FaSelect,
} from './atoms'

const DOC_TYPES = ['pitch_deck', 'teaser', 'bp', 'other'] as const
type DocType = (typeof DOC_TYPES)[number]
const DOC_TYPE_LABEL: Record<DocType, string> = {
  pitch_deck: 'faWorkbench:mat.kindPitch', teaser: 'faWorkbench:mat.kindTeaser', bp: 'faWorkbench:mat.kindBp', other: 'faWorkbench:mat.kindOther',
}

/** 一份资料在清单里：项目文件和另外两种来源合到一起。 */
interface MaterialRow {
  key: string
  /** 年份分组的年头。 */
  year: string
  /** 最近更新，用来排先后。 */
  at: string
  /** 项目文件：能标当前版、删、改名。 */
  doc?: FaDealDocument
  /** 文档和文件：只看和问。 */
  item?: FaMaterialItem
}

type SourceFilter = 'all' | 'project' | 'doc' | 'file' | 'web'

/** 文件名里带着类别就按它归，否则记成“其他”，上传的人可以在清单里改。 */
export function guessKind(name: string): DocType {
  const lower = name.toLowerCase()
  if (/(teaser|匿名概要)/u.test(lower)) return 'teaser'
  if (/\bbp\b|(?<![a-z])bp(?![a-z])/u.test(lower)) return 'bp'
  if (/deck|pitch/i.test(lower)) return 'pitch_deck'
  return 'other'
}

/** 按年份分组：连着同一年份的合成一组，新年份换一个标题。 */
function groupByYear(rows: ReadonlyArray<MaterialRow>): Array<{ year: string; rows: MaterialRow[] }> {
  const groups: Array<{ year: string; rows: MaterialRow[] }> = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last && last.year === row.year) last.rows.push(row)
    else groups.push({ year: row.year, rows: [row] })
  }
  return groups
}

/** 按年份分组的年头。 */
function yearOf(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : String(date.getFullYear())
}

/** 点开一行：项目文件原位预览原件；文档进阅读页，文件走 Office 预览；剪藏不打开。 */
function openRow(
  row: MaterialRow,
  roomId: string,
  onOpenDocument: (target: { roomId: string; documentId: string }) => void,
): void {
  if (row.doc) {
    const fileId = row.doc.local_file_id ?? row.doc.file_url
    window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId, originalName: row.doc.file_name, documentId: row.doc.id, roomId } }))
    return
  }
  if (!row.item) return
  if (row.item.kind === 'doc') onOpenDocument({ roomId, documentId: row.item.id })
  else if (row.item.kind === 'file') {
    window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId: row.item.id, originalName: row.item.title } }))
  }
}

export function ProjectMaterialsSection({
  project,
  onOpenDocument,
}: {
  project: FaListedProject
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t, locale } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const { setOpen: setChatOpen } = useFaChatOpen()
  const materials = useFaMaterials(project.roomId)
  const [source, setSource] = useState<SourceFilter>('all')
  const [year, setYear] = useState<string>('all')
  const [search, setSearch] = useState<string>('')
  const [recordsFor, setRecordsFor] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // 点击菜单外或按 Esc 收起操作菜单。
  useEffect(() => {
    if (!menuFor || typeof document === 'undefined') return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest?.('.fa-doc-menu-wrap')) return
      setMenuFor(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuFor(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuFor])
  // 从搜索点过来某一条分发记录：这份文件的分发记录展开。
  const reveal = useCallback((request: FaSearchReveal) => { setSource('all'); setYear('all'); setRecordsFor(request.id) }, [])
  useFaReveal('deal-doc', reveal)

  // 本项目的文件变了（会议整理完、助手写完）就重取清单。
  const refreshMaterials = materials.refresh
  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ roomId?: string } | undefined>).detail
      if (!detail?.roomId || detail.roomId === project.roomId) refreshMaterials()
    }
    window.addEventListener(FA_MATERIALS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(FA_MATERIALS_CHANGED_EVENT, onChanged)
  }, [refreshMaterials, project.roomId])

  const docs = useMemo(() => (project.dealId ? (rows?.deal_documents ?? []).filter((row) => row.deal_id === project.dealId) : []), [rows, project.dealId])
  const list: MaterialRow[] = useMemo(() => {
    const out: MaterialRow[] = docs.map((doc) => ({ key: `doc-${doc.id}`, year: yearOf(doc.created_at), at: doc.created_at, doc }))
    for (const item of materials.data?.items ?? []) {
      out.push({ key: `${item.kind}-${item.id}`, year: yearOf(item.at), at: item.at, item })
    }
    // 当前版在前；其余按时间，新的在前。
    out.sort((a, b) => Number(b.doc?.is_current ?? false) - Number(a.doc?.is_current ?? false) || b.at.localeCompare(a.at))
    return out
  }, [docs, materials.data])

  const years = useMemo(() => [...new Set(list.map((row) => row.year).filter(Boolean))].sort((a, b) => b.localeCompare(a)), [list])
  const pinned = useMemo(() => list.filter((row) => row.doc?.is_current).slice(0, 3), [list])
  const trimmedQuery = search.trim().toLowerCase()
  const shown = list.filter((row) => {
    if (year !== 'all' && row.year !== year) return false
    if (trimmedQuery) {
      const name = (row.doc?.file_name ?? row.item?.title ?? '').toLowerCase()
      if (!name.includes(trimmedQuery)) return false
    }
    if (source === 'all') return true
    if (source === 'project') return Boolean(row.doc)
    return row.item?.kind === source
  })

  /**
   * 问右侧 AI：把这份资料作为高亮引用插进右侧输入框（隔开一个空格放光标），展开对话区，绝不直接发送。
   */
  const ask = (name: string, id?: string) => {
    mentionInProjectChat({
      roomId: project.roomId,
      label: name,
      ...(id ? { fileId: id } : {}),
    })
    setChatOpen(true)
  }

  /** 上传：选择框只列 PDF，选中的存进文件库，再在项目文件里各记一笔。同名的旧版不删，只取消当前版。 */
  const upload = async () => {
    setNotice(null)
    const files = window.nxcore?.files
    if (!files || typeof files.pickAndImport !== 'function') {
      setNotice(t('faWorkbench:mat.uploadFailed', { message: t('faWorkbench:content.unavailable') }))
      return
    }
    try {
      const outcome = await files.pickAndImport({ roomId: project.roomId, extensions: ['pdf'] })
      const imported = outcome.filter((item) => item.fileId)
      if (imported.length === 0) {
        const skipped = outcome.find((item) => item.error ?? item.skippedReason)
        if (skipped) setNotice(t('faWorkbench:mat.uploadFailed', { message: skipped.error ?? String(skipped.skippedReason) }))
        return
      }
      const sameName = new Set(imported.map((item) => item.filename))
      const demoted = docs.filter((doc) => sameName.has(doc.file_name) && doc.is_current)
      const ok = await write.run(async (data, rowsApi) => {
        for (const old of demoted) {
          rowsApi.apply('deal_documents', await data.update('deal_documents', old.id, { is_current: false }))
        }
        for (const item of imported) {
          const saved = await data.create('deal_documents', {
            deal_id: project.dealId, doc_type: guessKind(item.filename), file_name: item.filename,
            file_url: item.fileId, local_file_id: item.fileId, is_current: true,
          } as never)
          rowsApi.apply('deal_documents', saved)
        }
      })
      if (ok) reload()
    } catch (error: unknown) {
      setNotice(t('faWorkbench:mat.uploadFailed', { message: error instanceof Error ? error.message : String(error) }))
    }
  }

  const save = (doc: FaDealDocument, fields: Partial<FaDealDocument>) => write.run(async (data, rowsApi) => {
    const saved = await data.update('deal_documents', doc.id, fields as never)
    rowsApi.apply('deal_documents', saved)
  })

  /** 标成当前版：同一类别的其他当前版跟着取消（一份文件留一版当前版）。 */
  const makeCurrent = (doc: FaDealDocument) => {
    void write.run(async (data, rowsApi) => {
      const family = docs.filter((other) => other.id !== doc.id && other.is_current && other.doc_type === doc.doc_type)
      for (const other of family) {
        rowsApi.apply('deal_documents', await data.update('deal_documents', other.id, { is_current: false }))
      }
      rowsApi.apply('deal_documents', await data.update('deal_documents', doc.id, { is_current: true }))
    })
  }

  /** 移出项目资料（项目文件）或删除文件库原件（文件）。 */
  const remove = (row: MaterialRow) => {
    if (row.doc) {
      const doc = row.doc
      void write.run(async (data, rowsApi) => {
        await data.remove('deal_documents', doc.id)
        rowsApi.drop('deal_documents', doc.id)
        reload()
      })
      setDeleting(null)
      return
    }
    if (row.item?.kind === 'file') {
      const fileItem = row.item
      const files = window.nxcore?.files
      if (!files || typeof files.delete !== 'function') {
        setNotice(t('faWorkbench:res.deleteFileFailed', { message: t('faWorkbench:content.unavailable') }))
        setDeleting(null)
        return
      }
      setNotice(null)
      void files.delete(fileItem.id).then(
        () => {
          setDeleting(null)
          refreshMaterials()
          window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId: project.roomId } }))
        },
        (error: unknown) => {
          setDeleting(null)
          setNotice(t('faWorkbench:res.deleteFileFailed', { message: error instanceof Error ? error.message : String(error) }))
        },
      )
      return
    }
    setNotice(t('faWorkbench:res.removeElsewhere'))
    setDeleting(null)
  }

  return (
    <section className="fa-cx fa-doc-sec fa-doc-sec-materials" aria-label={t('faWorkbench:res.title')}>
      <div className="fa-doc-head">
        <h2 className="fa-doc-title">
          {t('faWorkbench:res.title')}
          <span className="fa-doc-count num-tabular">{t('faWorkbench:mat.fileCount', { n: list.length })}</span>
        </h2>
        <div className="fa-doc-head-acts">
          <ImportMeeting project={project} count={list.length} bare />
          <button type="button" className="fa-doc-btn fa-doc-btn-primary" onClick={() => { void upload() }}>+ {t('faWorkbench:res.upload')}</button>
        </div>
      </div>

      {pinned.length > 0 && source === 'all' && year === 'all' && !trimmedQuery ? (
        <div className="fa-doc-pins">
          {pinned.map((row) => {
            const doc = row.doc!
            const recCount = (rows?.watermark_logs ?? []).filter((log) => log.document_id === doc.id).length
            const badge = fileBadgeOf(doc.file_name, row.item?.kind)
            return (
              <div key={`pin-${doc.id}`} className="fa-doc-pin">
                <div className="fa-doc-pin-top">
                  <span className={`fa-doc-ftype ${badge.tone}`} aria-hidden="true">{badge.label}</span>
                  <KindBadge row={row} t={t} />
                  <span className="fa-doc-cur" style={{ marginLeft: 'auto' }}>{t('faWorkbench:res.current')}</span>
                </div>
                <button type="button" className="fa-doc-pin-name" onClick={() => { openRow(row, project.roomId, onOpenDocument) }}>
                  {doc.file_name}
                </button>
                <div className="fa-doc-pin-foot num-tabular">
                  <span>{faMonthDay(doc.created_at)}{recCount ? ` · ${t('faWorkbench:mat.records', { n: recCount })}` : ''}</span>
                  <span className="fa-doc-pin-acts">
                    <button type="button" className="fa-doc-chip-btn" onClick={() => { openRow(row, project.roomId, onOpenDocument) }}>{t('faWorkbench:mat.open')}</button>
                    <button type="button" className="fa-doc-chip-btn is-ai" onClick={() => { ask(doc.file_name, doc.local_file_id ?? doc.file_url) }}>{t('faWorkbench:res.ask')}</button>
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      ) : null}

      <div className="fa-doc-filters">
        <div className="fa-doc-seg">
          {(['all', 'project', 'doc', 'file', 'web'] as const).map((option) => (
            <button key={option} type="button" className="fa-doc-pill" aria-pressed={source === option} onClick={() => { setSource(option) }}>
              {t(option === 'all' ? 'faWorkbench:res.all'
                : option === 'project' ? 'faWorkbench:res.sourceProject'
                  : option === 'doc' ? 'faWorkbench:material.doc'
                    : option === 'file' ? 'faWorkbench:material.file' : 'faWorkbench:material.web')}
            </button>
          ))}
        </div>
        <label className="fa-doc-search">
          <Search size={13} strokeWidth={1.8} aria-hidden="true" />
          <input
            type="search"
            value={search}
            placeholder={t('faWorkbench:cloud.searchPlaceholder')}
            aria-label={t('faWorkbench:cloud.searchPlaceholder')}
            onChange={(event) => { setSearch(event.currentTarget.value) }}
          />
        </label>
        {years.length > 1 ? (
          <label className="fa-doc-year">
            <FaSelect aria-label={t('faWorkbench:res.year')} value={year} onChange={(event) => { setYear(event.currentTarget.value) }}>
              <option value="all">{t('faWorkbench:res.allYears')}</option>
              {years.map((value) => <option key={value} value={value}>{value}</option>)}
            </FaSelect>
          </label>
        ) : null}
      </div>

      {shown.length ? (
        <div className="fa-doc-list">
          {groupByYear(shown).map((group) => (
            <div key={group.year || 'none'} className="fa-doc-group">
              {group.year ? <div className="fa-doc-yearhead num-tabular">{group.year}</div> : null}
              {group.rows.map((row) => (
                <DocumentLine
                  key={row.key}
                  row={row}
                  t={t}
                  locale={locale}
                  rows={rows}
                  menuOpen={menuFor === row.key}
                  onToggleMenu={() => { setMenuFor((cur) => (cur === row.key ? null : row.key)) }}
                  onCloseMenu={() => { setMenuFor(null) }}
                  onOpen={() => { openRow(row, project.roomId, onOpenDocument) }}
                  onAsk={() => { ask(row.doc?.file_name ?? row.item?.title ?? '', row.doc?.local_file_id ?? row.doc?.file_url ?? row.item?.id) }}
                  onReveal={row.item?.kind === 'file' ? () => {
                    void revealMaterial(row.item!).then(
                      () => { setNotice('') },
                      (error: unknown) => { setNotice(t('faWorkbench:mat.revealFailed', { message: error instanceof Error ? error.message : String(error) })) },
                    )
                  } : null}
                  onSaveName={row.doc ? async (value) => { await save(row.doc!, { file_name: value || row.doc!.file_name }); return true } : null}
                  onToggleCurrent={row.doc ? () => { makeCurrent(row.doc!) } : null}
                  onDeleteStart={row.doc || row.item?.kind === 'file' ? () => { setDeleting(row.key) } : null}
                  deleting={deleting === row.key}
                  onDelete={() => { remove(row) }}
                  onDeleteCancel={() => { setDeleting(null) }}
                  records={row.doc ? (rows?.watermark_logs ?? []).filter((log) => log.document_id === row.doc!.id) : []}
                  showRecords={Boolean(row.doc) && recordsFor === row.doc?.id}
                  onToggleRecords={() => { setRecordsFor(recordsFor === row.doc?.id ? null : row.doc?.id ?? null) }}
                />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="fa-doc-empty">
          <p className="fa-doc-empty-title">{t('faWorkbench:res.empty')}</p>
          <p className="fa-doc-empty-sub">{t('faWorkbench:res.emptyHint')}</p>
          <div className="fa-doc-empty-acts">
            <button type="button" className="fa-doc-btn fa-doc-btn-primary" onClick={() => { void upload() }}>{t('faWorkbench:res.upload')}</button>
          </div>
        </div>
      )}

      {notice ? <p className="fa-cx-item-meta" role="status">{notice}</p> : null}
      {materials.error ? <FaCxError>{t('faWorkbench:loadFailed', { message: materials.error })}</FaCxError> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </section>
  )
}

/** 清单里的一行。 */
function DocumentLine({
  row, t, locale, rows, menuOpen, onToggleMenu, onCloseMenu, onOpen, onAsk, onReveal, onSaveName, onToggleCurrent, onDeleteStart, deleting, onDelete, onDeleteCancel, records, showRecords, onToggleRecords,
}: {
  row: MaterialRow
  t: Translate
  locale: string
  rows: FaLibraryRows | null
  menuOpen: boolean
  onToggleMenu: () => void
  onCloseMenu: () => void
  onOpen: () => void
  onAsk: () => void
  onReveal: (() => void) | null
  onSaveName: ((value: string) => boolean | void | Promise<boolean | void>) | null
  onToggleCurrent: (() => void) | null
  onDeleteStart: (() => void) | null
  deleting: boolean
  onDelete: () => void
  onDeleteCancel: () => void
  records: ReadonlyArray<{ id: string; created_at: string; firm_id: string | null; contact_id: string | null; watermark_text: string }>
  showRecords: boolean
  onToggleRecords: () => void
}) {
  const doc = row.doc
  const item = row.item
  const name = doc?.file_name ?? item?.title ?? ''
  const isCurrent = doc?.is_current ?? false
  const firmOf = (id: string | null): string => rows?.investment_firms.find((firm) => firm.id === id)?.org_name ?? '—'
  const contactOf = (id: string | null): string | null => rows?.investor_contacts.find((contact) => contact.id === id)?.name ?? null
  // 网页剪藏没有本体，不能打开。
  const openable = !(item?.kind === 'web')
  const badge = fileBadgeOf(name, item?.kind)
  const runAndClose = (fn: (() => void) | null | undefined) => {
    onCloseMenu()
    fn?.()
  }
  return (
    <div className={`fa-doc-row file-row${menuOpen ? ' is-menu-open' : ''}`} data-fa-doc={doc?.id ?? item?.id}>
      <span className={`fa-doc-ftype ${badge.tone}`} aria-hidden="true">{badge.label}</span>
      <span className="fa-doc-text">
        <span className="fa-doc-name">
          {onSaveName
            ? <FaInline label={t('faWorkbench:mat.fileName')} value={name} onSave={onSaveName} />
            : openable && item?.kind === 'file'
              ? <button type="button" className="fa-doc-name-btn" onClick={onOpen}>{name}</button>
              : <span className="fa-doc-name-plain">{name}</span>}
        </span>
        <span className="fa-doc-meta">
          <KindBadge row={row} t={t} />
          {isCurrent ? <span className="fa-doc-cur">{t('faWorkbench:res.current')}</span>
            : doc ? <span className="fa-doc-old">{t('faWorkbench:res.history')}</span> : null}
          <span className="fa-doc-date num-tabular">{faMonthDay(doc?.created_at ?? item?.at)}</span>
          {item && item.kind === 'doc' ? <span className="fa-doc-date">{itemsDetail(item, locale, t)}</span> : null}
        </span>
      </span>
      <span className="fa-doc-acts row-actions">
        {deleting ? (
          <FaConfirm text={t('faWorkbench:mat.deleteConfirm')} onOk={onDelete} onCancel={onDeleteCancel} />
        ) : (
          <span className="fa-doc-menu-wrap">
            <button
              type="button"
              className="fa-doc-more-btn"
              aria-label={t('faWorkbench:res.moreActions')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={onToggleMenu}
            >
              <MoreHorizontal size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>
            {menuOpen ? (
              <div className="fa-doc-more-menu" role="menu">
                {openable ? (
                  <button type="button" role="menuitem" className="fa-doc-menu-item" onClick={() => { runAndClose(onOpen) }}>
                    {t('faWorkbench:mat.open')}
                  </button>
                ) : null}
                {onReveal ? (
                  <button type="button" role="menuitem" className="fa-doc-menu-item" onClick={() => { runAndClose(onReveal) }}>
                    {t('faWorkbench:res.reveal')}
                  </button>
                ) : null}
                <button type="button" role="menuitem" className="fa-doc-menu-item is-ai" onClick={() => { runAndClose(onAsk) }}>
                  {t('faWorkbench:res.ask')}
                </button>
                {doc ? (
                  <button type="button" role="menuitem" className="fa-doc-menu-item" onClick={() => { runAndClose(onToggleRecords) }}>
                    {t('faWorkbench:mat.records', { n: records.length })}
                  </button>
                ) : null}
                {doc ? (
                  <button type="button" role="menuitem" className="fa-doc-menu-item" onClick={() => { runAndClose(onToggleCurrent) }}>
                    {isCurrent ? t('faWorkbench:res.unsetCurrent') : t('faWorkbench:res.setCurrent')}
                  </button>
                ) : null}
                {onDeleteStart ? (
                  <>
                    <div className="fa-doc-menu-sep" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className="fa-doc-menu-item fa-doc-danger"
                      onClick={() => { runAndClose(onDeleteStart) }}
                    >
                      {doc ? t('faWorkbench:res.remove') : t('faWorkbench:res.deleteFile')}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </span>
        )}
      </span>
      {showRecords ? (
        <div className="fa-doc-recs">
          {records.length ? records.map((log) => (
            <div key={log.id} className="fa-doc-rec">
              <span className="fa-doc-rec-date num-tabular">{faMonthDay(log.created_at)}</span>
              <span>{firmOf(log.firm_id)}{contactOf(log.contact_id) ? ` · ${String(contactOf(log.contact_id))}` : ''}</span>
              <span className="fa-doc-rec-text">{log.watermark_text}</span>
            </div>
          )) : <span className="fa-cx-ov-muted">{t('faWorkbench:mat.noRecords')}</span>}
        </div>
      ) : null}
    </div>
  )
}

/** 文档的补充说明：来源（本库写的、导入的）。 */
function itemsDetail(item: FaMaterialItem, locale: string, t: Translate): string {
  void locale
  if (!item.detail) return ''
  return item.detail === 'native' ? t('faWorkbench:res.originNative') : item.detail === 'import' ? t('faWorkbench:res.originImport') : item.detail
}

/** 按扩展名或来源决定文件类型色标。 */
function fileBadgeOf(name: string, kind?: FaMaterialItem['kind']): { label: string; tone: string } {
  if (kind === 'web') return { label: 'WEB', tone: '' }
  if (kind === 'doc') return { label: 'DOC', tone: 'is-doc' }
  const lower = name.toLowerCase()
  if (/\.xlsx?$|\.csv$/u.test(lower)) return { label: 'XLS', tone: 'is-xls' }
  if (/\.pptx?$/u.test(lower)) return { label: 'PPT', tone: 'is-pdf' }
  if (/\.docx?$/u.test(lower)) return { label: 'DOC', tone: 'is-doc' }
  if (/\.pdf$/u.test(lower)) return { label: 'PDF', tone: 'is-pdf' }
  return { label: 'FILE', tone: '' }
}

/** 一行里的来源标记。 */
function KindBadge({ row, t }: { row: MaterialRow; t: Translate }) {
  if (row.doc) {
    const kind: DocType = (DOC_TYPES as readonly string[]).includes(row.doc.doc_type) ? row.doc.doc_type as DocType : 'other'
    return <span className="fa-doc-badge">{t(DOC_TYPE_LABEL[kind])}</span>
  }
  const kind = row.item?.kind ?? 'file'
  return <span className="fa-doc-badge fa-doc-badge-plain">{t(kind === 'doc' ? 'faWorkbench:material.doc' : kind === 'web' ? 'faWorkbench:material.web' : 'faWorkbench:material.file')}</span>
}