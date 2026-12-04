/**
 * 资料“文档和文件”的标题行：右边是“导入会议”。贴一个飞书妙记或纪要的链接、腾讯会议的会议号，
 * 这场会就归到这个项目，接着在后台整理。导入过的、认不出的，各自说一声。
 */
import { useRef, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaListedProject } from '../content/FaProjectList'
import { FaButton, FaInput } from '../content/atoms'
import { FaLabel } from '../primitives'
import { FA_MATERIALS_CHANGED_EVENT } from '../rail/FaMaterialsList'
import { faMeetingErrorText, useFaMeeting } from './api'
import { useFaMeetingDocs } from './hooks'
import { importNoticeOf } from './model'

/** 导入以后过这么久再看一眼文档写出没写出。 */
const RECHECK_MS = 5_000

/** bare：外面已经有自己的标题行（资料页的资料清单），只要右边那个按钮，不再画“文档和文件”标题。 */
export function ImportMeeting({ project, count, bare = false }: { project: FaListedProject; count: number; bare?: boolean }) {
  const { t } = useLocale()
  const meeting = useFaMeeting()
  const recheckDocs = useFaMeetingDocs(project.roomId, project.dealId)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const close = (): void => {
    setOpen(false)
    setText('')
    setError(null)
  }

  const submit = async (): Promise<void> => {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    setError(null)
    try {
      const outcome = await meeting.importMeeting({ text: value, dealId: project.dealId })
      showToast({ title: t(importNoticeOf(outcome.records[0]?.state ?? 'ready')) })
      close()
      // 这场会的文档是网关在后台写出来的：现在让清单重取一次（导入过的文档已经在），过几秒再看一眼新写出来的。
      window.dispatchEvent(new CustomEvent(FA_MATERIALS_CHANGED_EVENT, { detail: { roomId: project.roomId } }))
      window.setTimeout(() => { void recheckDocs() }, RECHECK_MS)
    } catch (caught: unknown) {
      setError(faMeetingErrorText(caught))
    } finally {
      setBusy(false)
    }
  }

  const trailing = open ? (
    <span className="fa-mt-import">
      <FaInput
        ref={inputRef}
        aria-label={t('faWorkbench:mtg.import')}
        placeholder={t('faWorkbench:mtg.importPlaceholder')}
        value={text}
        disabled={busy}
        onChange={(event) => { setText(event.currentTarget.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); void submit() }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
        }}
      />
      <FaButton size="sm" variant="primary" disabled={busy || text.trim() === ''} onClick={() => { void submit() }}>{t('faWorkbench:mtg.importSend')}</FaButton>
      <FaButton size="sm" variant="ghost" disabled={busy} onClick={close}>{t('faWorkbench:content.cancel')}</FaButton>
    </span>
  ) : (
    <FaButton size="sm" onClick={() => { setOpen(true); window.setTimeout(() => { inputRef.current?.focus() }, 0) }}>{t('faWorkbench:mtg.import')}</FaButton>
  )

  return (
    <div className={bare ? 'fa-mt-docshead fa-mt-docshead-bare' : 'fa-mt-docshead'}>
      {bare ? null : <FaLabel count={count} trailing={trailing}>{t('faWorkbench:mat.docs')}</FaLabel>}
      {bare ? trailing : null}
      {error ? <p className="fa-mt-import-note" role="alert">{error}</p> : null}
    </div>
  )
}
