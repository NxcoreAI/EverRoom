/**
 * 项目「投资人」块里的三个抽屉：添加机构（从机构库里挑）、批量导入（先粘贴再核对）、分发（逐家打水印）。
 * 内容沿用原来的三个面板，放进抽屉里；确定和取消在抽屉底部。
 * 分发记录是页面上的一个区块，它还留在 InvestorsBlock 里。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaDealDocument, FaDealTracklog, FaInvestmentFirm, FaInvestorContact } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import { faShortDay, tickIsOn, type FaTickKey } from './model'
import { FaButton, FaCheck, FaCxError, FaCxSub, FaInput, FaSelect, FaTextarea } from './atoms'
import { dayOf, firmNameOf } from './investor-shared'
import { FaDrawer } from './control/overlay'

/* ── 添加机构 ── */

/** 从机构库里挑。搜名称，按机构性质、偏好赛道、投资阶段筛；已经在清单里的灰着，不能再选。 */
export function AddFirmsDrawer({
  open, project, firms, contacts, onClose, onDone,
}: {
  open: boolean
  project: FaListedProject
  firms: FaInvestmentFirm[]
  contacts: FaInvestorContact[]
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useLocale()
  const write = useFaWrite()
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const [sector, setSector] = useState('')
  const [stage, setStage] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const engaged = new Set(project.tracklog.map((row) => row.firm_id))
  const values = (pick: (firm: FaInvestmentFirm) => readonly string[]): string[] => [...new Set(firms.flatMap(pick).filter(Boolean))]
  const list = firms.filter((firm) => !engaged.has(firm.id)
    && (!query || firm.org_name.includes(query) || firm.org_english_name.toLowerCase().includes(query.toLowerCase()))
    && (!type || firm.fund_type.includes(type))
    && (!sector || firm.preferred_tracks.includes(sector))
    && (!stage || firm.investment_stages.includes(stage)))
  const all = list.length > 0 && list.every((firm) => selected.has(firm.id))
  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <FaDrawer
      open={open}
      title={t('faWorkbench:inv.addTitle')}
      subtitle={project.title}
      onClose={onClose}
      footer={(
        <>
          <FaButton variant="ghost" onClick={onClose}>{t('faWorkbench:content.cancel')}</FaButton>
          <span className="fa-cx-spacer" />
          <FaButton
            variant="primary" disabled={selected.size === 0 || write.busy}
            onClick={() => {
              void write.run(async (data, rowsApi) => {
                for (const firmId of selected) {
                  const contactId = contacts.find((contact) => contact.firm_id === firmId)?.id ?? null
                  const saved = await data.create('deal_tracklog', { deal_id: project.dealId, firm_id: firmId, contact_id: contactId })
                  rowsApi.apply('deal_tracklog', saved)
                }
              }).then((ok) => {
                if (!ok) return
                onDone()
                showToast({ title: t('faWorkbench:inv.addedToast', { n: selected.size }) })
              })
            }}
          >
            {t('faWorkbench:inv.addOk', { n: selected.size })}
          </FaButton>
        </>
      )}
    >
      <div className="fa-cx-tf-grid">
        <span className="fa-cx-chk-line">
          <FaCheck checked={all} disabled={list.length === 0} onChange={() => { setSelected(all ? new Set() : new Set(list.map((firm) => firm.id))) }} />
          {t('faWorkbench:inv.selectAll')}
        </span>
        <FaInput type="search" className="fa-cx-is-wide" placeholder={t('faWorkbench:inv.addSearch')} aria-label={t('faWorkbench:inv.addSearch')} value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} />
        <FaSelect aria-label={t('faWorkbench:inv.addType')} value={type} onChange={(event) => { setType(event.currentTarget.value) }}>
          <option value="">{t('faWorkbench:inv.addType')}</option>
          {values((firm) => firm.fund_type).map((item) => <option key={item} value={item}>{item}</option>)}
        </FaSelect>
        <FaSelect aria-label={t('faWorkbench:inv.addSector')} value={sector} onChange={(event) => { setSector(event.currentTarget.value) }}>
          <option value="">{t('faWorkbench:inv.addSector')}</option>
          {values((firm) => firm.preferred_tracks).map((item) => <option key={item} value={item}>{item}</option>)}
        </FaSelect>
        <FaSelect aria-label={t('faWorkbench:inv.addStage')} value={stage} onChange={(event) => { setStage(event.currentTarget.value) }}>
          <option value="">{t('faWorkbench:inv.addStage')}</option>
          {values((firm) => firm.investment_stages).map((item) => <option key={item} value={item}>{item}</option>)}
        </FaSelect>
      </div>
      <div className="fa-cx-pick-list">
        {list.length ? list.map((firm) => (
          <label key={firm.id} className="fa-cx-pick">
            <FaCheck checked={selected.has(firm.id)} onChange={() => { toggle(firm.id) }} />
            <span>
              <b>{firm.org_name}</b>
              <FaCxSub>{[firm.fund_type.join('、'), firm.preferred_tracks.join('、'), firm.investment_stages.join('、')].filter(Boolean).join(' · ') || '—'}</FaCxSub>
            </span>
            <span />
          </label>
        )) : <p className="fa-empty">{t('faWorkbench:inv.addNone')}</p>}
      </div>
      {project.tracklog.length ? <div className="fa-ghead fa-cx-is-in">{t('faWorkbench:inv.addInList')}</div> : null}
      {project.tracklog.length ? (
        <div className="fa-cx-pick-list">
          {project.tracklog.map((row) => (
            <label key={row.id} className="fa-cx-pick fa-cx-is-out">
              <FaCheck checked disabled />
              <span>
                <b>{firmNameOf(firms, row.firm_id)}</b>
                <FaCxSub>{row.follow_status}</FaCxSub>
              </span>
              <span className="fa-tag">{t('faWorkbench:inv.already')}</span>
            </label>
          ))}
        </div>
      ) : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaDrawer>
  )
}

/* ── 批量导入 ── */

interface ImportRow {
  pasted: string
  person: string
  firmId: string | null
  similar: boolean
  duplicate: boolean
  on: boolean
  candidates: string[]
}

/** 批量导入：先粘贴，再核对。同名的直接对上，相似的给选项，已经在清单里或和上面重复的不勾。 */
export function ImportDrawer({
  open, project, firms, contacts, onClose, onDone,
}: {
  open: boolean
  project: FaListedProject
  firms: FaInvestmentFirm[]
  contacts: FaInvestorContact[]
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useLocale()
  const write = useFaWrite()
  const [text, setText] = useState('')
  const [parsed, setParsed] = useState<ImportRow[] | null>(null)
  const engaged = new Set(project.tracklog.map((row) => row.firm_id))

  const guess = (input: string): ImportRow[] => {
    const seen = new Set<string>()
    return input.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 30).map((line) => {
      const [pasted = '', person = ''] = line.split(/[\s,，、]+/u).filter(Boolean)
      const exact = firms.find((firm) => firm.org_name === pasted)
      const candidates = exact
        ? [exact]
        : firms.filter((firm) => firm.org_name.includes(pasted) || pasted.includes(firm.org_name)
          || [...pasted].filter((char) => firm.org_name.includes(char)).length >= 2).slice(0, 3)
      const pick = candidates[0] ?? null
      const duplicate = Boolean(pick) && (engaged.has(pick.id) || seen.has(pick.id))
      if (pick && !duplicate) seen.add(pick.id)
      return { pasted, person, firmId: pick?.id ?? null, similar: !exact, duplicate, on: Boolean(pick) && !duplicate, candidates: candidates.map((firm) => firm.id) }
    })
  }

  if (parsed === null) {
    return (
      <FaDrawer
        open={open}
        title={t('faWorkbench:inv.importTitle')}
        subtitle={project.title}
        onClose={onClose}
        footer={(
          <>
            <FaButton variant="ghost" onClick={onClose}>{t('faWorkbench:content.cancel')}</FaButton>
            <span className="fa-cx-spacer" />
            <FaButton variant="primary" disabled={!text.trim()} onClick={() => { setParsed(guess(text)) }}>{t('faWorkbench:inv.importNext')}</FaButton>
          </>
        )}
      >
        <FaTextarea rows={8} aria-label={t('faWorkbench:inv.importTitle')} placeholder={t('faWorkbench:inv.importPlaceholder')} value={text} onChange={(event) => { setText(event.currentTarget.value) }} />
      </FaDrawer>
    )
  }
  const chosen = parsed.filter((row) => row.on && row.firmId)
  return (
    <FaDrawer
      open={open}
      title={t('faWorkbench:inv.importTitle')}
      subtitle={project.title}
      onClose={onClose}
      width="min(620px, 94vw)"
      footer={(
        <>
          <FaButton variant="ghost" onClick={() => { setParsed(null) }}>{t('faWorkbench:inv.importBack')}</FaButton>
          <span className="fa-cx-spacer" />
          <FaButton
            variant="primary" disabled={chosen.length === 0 || write.busy}
            onClick={() => {
              void write.run(async (data, rowsApi) => {
                for (const row of chosen) {
                  let contactId = contacts.find((contact) => contact.firm_id === row.firmId && contact.name === row.person)?.id ?? null
                  if (!contactId && row.person) {
                    const created = await data.create('investor_contacts', { firm_id: row.firmId, name: row.person })
                    rowsApi.apply('investor_contacts', created)
                    contactId = created.id
                  }
                  const saved = await data.create('deal_tracklog', { deal_id: project.dealId, firm_id: row.firmId!, contact_id: contactId ?? undefined })
                  rowsApi.apply('deal_tracklog', saved)
                }
              }).then((ok) => {
                if (!ok) return
                onDone()
                showToast({ title: t('faWorkbench:inv.importedToast', { n: chosen.length }) })
              })
            }}
          >
            {t('faWorkbench:inv.importOk', { n: chosen.length })}
          </FaButton>
        </>
      )}
    >
      <p className="fa-fu-n">{t('faWorkbench:inv.importRows', { n: parsed.length })}</p>
      <div className="fa-cx-g fa-cx-head fa-cx-imp fa-cx-is-head" aria-hidden="true">
        <span /><span>{t('faWorkbench:inv.importPasted')}</span><span>{t('faWorkbench:inv.firm')}</span><span>{t('faWorkbench:inv.contact')}</span>
      </div>
      {parsed.map((row, index) => {
        const firm = firms.find((entry) => entry.id === row.firmId)
        const contactNote = row.duplicate
          ? t('faWorkbench:inv.importDup')
          : !row.firmId ? ''
            : !row.person ? '—'
              : contacts.some((contact) => contact.firm_id === row.firmId && contact.name === row.person)
                ? row.person
                : t('faWorkbench:inv.importNewContact', { name: row.person })
        return (
          <div key={`${row.pasted}-${String(index)}`} className={`fa-cx-g fa-cx-imp${row.duplicate ? ' fa-cx-is-dup' : ''}`}>
            <span>
              <FaCheck
                checked={row.on} disabled={row.duplicate || !row.firmId}
                aria-label={row.pasted}
                onChange={() => { setParsed(parsed.map((entry, at) => (at === index ? { ...entry, on: !entry.on } : entry))) }}
              />
            </span>
            <span className="fa-cx-c-title">{row.pasted}{row.person ? <FaCxSub>{row.person}</FaCxSub> : null}</span>
            <span>
              {row.candidates.length > 1 ? (
                <FaSelect
                  value={row.firmId ?? ''}
                  aria-label={`${row.pasted} ${t('faWorkbench:inv.firm')}`}
                  onChange={(event) => { setParsed(parsed.map((entry, at) => (at === index ? { ...entry, firmId: event.currentTarget.value } : entry))) }}
                >
                  {row.candidates.map((id) => <option key={id} value={id}>{firmNameOf(firms, id)}{firmNameOf(firms, id) === row.pasted ? '' : t('faWorkbench:inv.importSimilar')}</option>)}
                </FaSelect>
              ) : firm ? `${firm.org_name}${row.similar ? t('faWorkbench:inv.importSimilar') : ''}` : <span className="fa-tag fa-tag-need">{t('faWorkbench:inv.importNotFound')}</span>}
            </span>
            <span className="fa-cx-c-sub">{contactNote}</span>
          </div>
        )
      })}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaDrawer>
  )
}

/* ── 分发 ── */

/** 选一份 Teaser 或 BP，勾还没发过的机构，逐家打水印，存到用户选的文件夹，再各记一条分发记录。 */
export function DistributeDrawer({
  open, documents, engagements, firmName, contactOf, onClose, onDone,
}: {
  open: boolean
  documents: readonly FaDealDocument[]
  engagements: readonly FaDealTracklog[]
  firmName: (id: string | null | undefined) => string
  contactOf: (id: string | null | undefined) => FaInvestorContact | undefined
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useLocale()
  const { data } = useFaLibrary()
  const write = useFaWrite()
  const kinds = documents.map((document) => document.doc_type).filter((kind, index, all) => all.indexOf(kind) === index)
  const [kind, setKind] = useState(kinds[0] ?? 'teaser')
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
  const document = documents.find((entry) => entry.doc_type === kind) ?? documents[0]!
  const tickKey: FaTickKey = document.doc_type === 'bp' ? 'bp_sent' : 'teaser_sent'
  const receivers = engagements.filter((row) => !tickIsOn(row, tickKey))
  const watermark = (id: string | null | undefined): string => t('faWorkbench:inv.watermark', { firm: firmName(id) })

  const send = async () => {
    const chosen = engagements.filter((row) => picked.has(row.id))
    const stem = document.file_name.replace(/\.pdf$/iu, '')
    const result = await data.save(chosen.map((row) => ({
      path: `/v1/fa/documents/${encodeURIComponent(document.id)}/watermark`,
      body: { watermark_text: watermark(row.firm_id) },
      name: `${stem}-${firmName(row.firm_id)}.pdf`,
    }))).catch((error: unknown) => {
      showToast({ variant: 'error', title: error instanceof Error ? error.message : String(error) })
      return null
    })
    // 没存下来（出错或用户取消了选保存位置）：不记分发记录。
    if (!result || result.saved.length === 0) return
    const ok = await write.run(async (client, rowsApi) => {
      for (const row of chosen) {
        const log = await client.create('watermark_logs', {
          document_id: document.id,
          watermark_text: watermark(row.firm_id),
          recipient_type: 'firm',
          firm_id: row.firm_id,
          contact_id: contactOf(row.contact_id) ? row.contact_id : null,
        })
        rowsApi.apply('watermark_logs', log)
      }
    })
    if (!ok) return
    onDone()
    showToast({ title: t('faWorkbench:inv.distSavedToast', { n: chosen.length }) })
  }

  return (
    <FaDrawer
      open={open}
      title={t('faWorkbench:inv.distTitle')}
      onClose={onClose}
      footer={(
        <>
          <FaButton variant="ghost" onClick={onClose}>{t('faWorkbench:content.cancel')}</FaButton>
          <span className="fa-cx-spacer" />
          <FaButton variant="primary" disabled={picked.size === 0 || write.busy} onClick={() => { void send() }}>
            {t('faWorkbench:inv.distOk', { n: picked.size })}
          </FaButton>
        </>
      )}
    >
      <div className="fa-fu-pickline">
        <span className="fa-fu-picklabel">{t('faWorkbench:inv.distFile')}</span>
        <span className="fa-fu-pills">
          {documents.filter((entry, index) => documents.findIndex((other) => other.doc_type === entry.doc_type) === index).map((entry) => (
            <button
              key={entry.doc_type}
              type="button"
              className="fa-fu-pill"
              aria-pressed={entry.doc_type === document.doc_type}
              onClick={() => { setKind(entry.doc_type); setPicked(new Set()) }}
            >
              {entry.file_name}
            </button>
          ))}
        </span>
      </div>
      <div className="fa-fu-pickline">
        <span className="fa-fu-picklabel">{t('faWorkbench:inv.distTo')}</span>
        <span className="fa-fu-pills">
          {receivers.length === 0 ? <span className="fa-cx-dash">{t('faWorkbench:inv.distAlready')}</span> : null}
          {receivers.map((row) => (
            <button
              key={row.id}
              type="button"
              className="fa-fu-pill"
              aria-pressed={picked.has(row.id)}
              onClick={() => {
                setPicked((current) => {
                  const next = new Set(current)
                  if (next.has(row.id)) next.delete(row.id)
                  else next.add(row.id)
                  return next
                })
              }}
            >
              {firmName(row.firm_id)}
            </button>
          ))}
        </span>
      </div>
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
    </FaDrawer>
  )
}

/** 分发记录：谁、什么时候、把哪一份文件发给了哪家。跟着项目的文件走。 */
export function DistributionLog({
  documents, firms, contacts, rows,
}: {
  documents: readonly FaDealDocument[]
  firms: readonly FaInvestmentFirm[]
  contacts: readonly FaInvestorContact[]
  rows: ReturnType<typeof useFaLibrary>['rows']
}) {
  const { t } = useLocale()
  const documentIds = new Set(documents.map((document) => document.id))
  const logs = (rows?.watermark_logs ?? []).filter((log) => documentIds.has(log.document_id))
  if (logs.length === 0) return null
  return (
    <div className="fa-sheet">
      <div className="fa-cx-g fa-cx-head fa-cx-dl fa-cx-is-head" aria-hidden="true">
        <span>{t('faWorkbench:inv.distLog')}</span><span>{t('faWorkbench:inv.distFileCol')}</span><span>{t('faWorkbench:inv.firm')}</span><span>{t('faWorkbench:inv.contact')}</span>
      </div>
      {logs.map((log) => {
        const document = documents.find((entry) => entry.id === log.document_id)
        return (
          <div key={log.id} className="fa-cx-g fa-cx-dl">
            <span className="fa-cx-tl-time">{faShortDay(dayOf(log.created_at))}</span>
            <span className="fa-cx-c-title">{document?.file_name ?? ''}</span>
            <span>{firmNameOf(firms, log.firm_id)}</span>
            <span>{contacts.find((contact) => contact.id === log.contact_id)?.name ?? '—'}</span>
          </div>
        )
      })}
    </div>
  )
}