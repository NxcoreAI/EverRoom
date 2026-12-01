/**
 * 资料块：现在的文档和文件清单照旧；下面多一类“项目文件”，分四种，只收 PDF，分发只认 PDF。
 * 项目文件可以上传、打开、改名、删除、改类别，每份能看分发记录。文档清单还是原来的那一套。
 */
import { useCallback, useState } from 'react'
import { FileText } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaDealDocument } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import type { FaMaterialFilter } from '../config'
import { faMonthDay } from '../format'
import { FaMaterialsList } from '../rail/FaMaterialsList'
import { MaterialsIntelligence } from './MaterialsIntelligence'
import { ImportMeeting } from '../meeting/ImportMeeting'
import { useFaReveal } from '../search/reveal'
import type { FaSearchReveal } from '../search/types'
import {
  FaButton,
  FaConfirm,
  FaCxError,
  FaCxSub,
  FaInline,
  FaLink,
  FaSection,
  FaSelect,
} from './atoms'

const DOC_TYPES = ['pitch_deck', 'teaser', 'bp', 'other'] as const
type DocType = (typeof DOC_TYPES)[number]
const DOC_TYPE_LABEL: Record<DocType, string> = {
  pitch_deck: 'faWorkbench:mat.kindPitch', teaser: 'faWorkbench:mat.kindTeaser', bp: 'faWorkbench:mat.kindBp', other: 'faWorkbench:mat.kindOther',
}

export function MaterialsBlock({
  project,
  onOpenDocument,
}: {
  project: FaListedProject
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t } = useLocale()
  const { rows, reload } = useFaLibrary()
  const write = useFaWrite()
  const [filter, setFilter] = useState<FaMaterialFilter>('all')
  const [kind, setKind] = useState<'all' | DocType>('all')
  const [recordsFor, setRecordsFor] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // 从搜索点过来某一条分发记录：这份文件的分发记录展开。
  const reveal = useCallback((request: FaSearchReveal) => { setKind('all'); setRecordsFor(request.id) }, [])
  useFaReveal('deal-doc', reveal)
  const docs = project.dealId ? (rows?.deal_documents ?? []).filter((row) => row.deal_id === project.dealId) : []
  const shown = docs.filter((doc) => kind === 'all' || doc.doc_type === kind)
  const hasProject = project.dealId !== ''

  /** 上传：选择框只列 PDF，选中的存进文件库，再在项目文件里各记一笔。库里的条目编号就是 file_url。 */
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
        // 用户取消，或者这个文件没导进来（比如高风险批次要转人工确认）。
        const skipped = outcome.find((item) => item.error ?? item.skippedReason)
        if (skipped) setNotice(t('faWorkbench:mat.uploadFailed', { message: skipped.error ?? String(skipped.skippedReason) }))
        return
      }
      const ok = await write.run(async (data, rowsApi) => {
        for (const item of imported) {
          const saved = await data.create('deal_documents', { deal_id: project.dealId, doc_type: guessKind(item.filename), file_name: item.filename, file_url: item.fileId, local_file_id: item.fileId } as never)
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

  /** 本地导入过原件的，编号在 local_file_id；没有的带记录编号，打开时去云端取。 */
  const open = (doc: FaDealDocument) => {
    const fileId = doc.local_file_id ?? doc.file_url
    window.dispatchEvent(new CustomEvent('nxcore:office:open', { detail: { fileId, originalName: doc.file_name, documentId: doc.id } }))
  }

  if (!hasProject) {
    // 新表那一行还没建好：文档和文件的清单照常能看、能打开；项目文件等那一行有了再说。
    return (
      <>
        <FaMaterialsList roomId={project.roomId} filter={filter} onFilterChange={setFilter} onOpenDocument={onOpenDocument} />
        <MaterialsIntelligence roomId={project.roomId} onOpenDocument={onOpenDocument} />
      </>
    )
  }

  return (
    <>
      <FaMaterialsList
        roomId={project.roomId}
        filter={filter}
        onFilterChange={setFilter}
        onOpenDocument={onOpenDocument}
        head={(count) => <ImportMeeting project={project} count={count} />}
      />
      <FaSection title={t('faWorkbench:mat.project')} count={docs.length} trailing={(
        <FaButton size="sm" onClick={() => { void upload() }}>{t('faWorkbench:mat.upload')}</FaButton>
      )}>
        <div className="fa-filters">
          <button type="button" className="fa-flt" aria-pressed={kind === 'all'} onClick={() => { setKind('all') }}>{t('faWorkbench:inv.all')}</button>
          {DOC_TYPES.filter((type) => docs.some((doc) => doc.doc_type === type)).map((type) => (
            <button key={type} type="button" className="fa-flt" aria-pressed={kind === type} onClick={() => { setKind(type) }}>{t(DOC_TYPE_LABEL[type])}</button>
          ))}
        </div>
        <div className="fa-sheet">
          {shown.length ? shown.map((doc) => {
            const records = (rows?.watermark_logs ?? []).filter((log) => log.document_id === doc.id)
            const firmOf = (id: string | null) => rows?.investment_firms.find((firm) => firm.id === id)?.org_name ?? '—'
            const contactOf = (id: string | null) => rows?.investor_contacts.find((contact) => contact.id === id)?.name ?? null
            const showRecords = recordsFor === doc.id
            return (
              <div key={doc.id} className="fa-cx-pfrow" data-fa-doc={doc.id}>
                <span className="fa-cx-ico" aria-hidden="true"><FileText size={16} strokeWidth={1.8} /></span>
                <span className="fa-cx-pf-main">
                  <span className="fa-cx-pf-name">
                    <FaInline label={t('faWorkbench:mat.fileName')} value={doc.file_name} onSave={(value) => save(doc, { file_name: value || doc.file_name })} />
                  </span>
                  <span className="fa-cx-c-sub">
                    <FaSelect
                      className="fa-cx-pf-kind"
                      aria-label={t('faWorkbench:mat.kind')}
                      value={doc.doc_type}
                      onChange={(event) => { void save(doc, { doc_type: event.currentTarget.value }) }}
                    >
                      {DOC_TYPES.map((type) => <option key={type} value={type}>{t(DOC_TYPE_LABEL[type])}</option>)}
                    </FaSelect>
                    {' · PDF · '}
                    {faMonthDay(doc.created_at)}
                  </span>
                </span>
                <span className="fa-cx-pf-acts">
                  <FaLink onClick={() => { open(doc) }}>{t('faWorkbench:mat.open')}</FaLink>
                  {deleting === doc.id ? (
                    <FaConfirm
                      text={t('faWorkbench:mat.deleteConfirm')}
                      onOk={() => { void write.run(async (data, rowsApi) => { await data.remove('deal_documents', doc.id); rowsApi.drop('deal_documents', doc.id); reload() }); setDeleting(null) }}
                      onCancel={() => { setDeleting(null) }}
                    />
                  ) : <FaLink danger onClick={() => { setDeleting(doc.id) }}>{t('faWorkbench:content.delete')}</FaLink>}
                  <FaLink onClick={() => { setRecordsFor(showRecords ? null : doc.id) }}>{t('faWorkbench:mat.records', { n: records.length })}</FaLink>
                </span>
                {showRecords ? (
                  <div className="fa-cx-pf-recs">
                    {records.length ? records.map((log) => (
                      <div key={log.id} className="fa-cx-ed-fb">
                        <span className="fa-cx-tl-time">{faMonthDay(log.created_at)}</span>
                        <span>{firmOf(log.firm_id)}{contactOf(log.contact_id) ? ` · ${String(contactOf(log.contact_id))}` : ''}</span>
                        <FaCxSub>{log.watermark_text}</FaCxSub>
                      </div>
                    )) : <span className="fa-dash">{t('faWorkbench:mat.noRecords')}</span>}
                  </div>
                ) : null}
              </div>
            )
          }) : <p className="fa-empty">{kind === 'all' ? t('faWorkbench:mat.empty') : t('faWorkbench:mat.emptyKind')}</p>}
        </div>
        {notice ? <p className="fa-cx-item-meta" role="status">{notice}</p> : null}
        {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      </FaSection>
      <MaterialsIntelligence roomId={project.roomId} onOpenDocument={onOpenDocument} />
    </>
  )
}

/** 文件名里带着类别就按它归，否则记成“其他”，上传的人可以在清单里改。 */
function guessKind(name: string): DocType {
  const lower = name.toLowerCase()
  if (/(teaser|匿名概要)/u.test(lower)) return 'teaser'
  if (/\bbp\b|(?<![a-z])bp(?![a-z])/u.test(lower)) return 'bp'
  if (/deck|pitch/i.test(lower)) return 'pitch_deck'
  return 'other'
}
