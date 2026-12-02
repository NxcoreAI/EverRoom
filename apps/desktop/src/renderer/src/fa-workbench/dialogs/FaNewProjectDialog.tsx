import { useEffect, useRef, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { nextProjectTitle, useFaWorkbench } from '../FaWorkbenchContext'
import { FaDialog } from './FaDialog'

const TITLE_ID = 'fa-new-project-title'

/**
 * 新建项目：在弹窗里起名，点“创建”才建项目。
 * 头像不再选：项目有 logo 就显示 logo，没有就显示名字的缩写。
 * 表单只在弹窗开着的时候挂载，所以名字和出错提示每次打开都从默认值开始。
 */
export function FaNewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <FaDialog open={open} onOpenChange={onOpenChange} className="fa-dlg-new" labelledBy={TITLE_ID}>
      <NewProjectForm onDone={() => onOpenChange(false)} />
    </FaDialog>
  )
}

function NewProjectForm({ onDone }: { onDone: () => void }) {
  const { t } = useLocale()
  const { createProject, renameProject, actionError, sidebar } = useFaWorkbench()
  // 默认名避开名单里已有的名字。
  const [name, setName] = useState(() => nextProjectTitle(
    [...(sidebar?.projects ?? []).map((project) => project.title)],
    t('faWorkbench:project.newTitle'),
  ))
  const defaultName = useRef(name).current
  const [busy, setBusy] = useState(false)
  // 出错提示只在这回打开以后点过“创建”时才显示。
  const [attempted, setAttempted] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // 打开就把默认名全选：直接打字就是新名字。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])

  const trimmed = name.trim()

  const submit = async () => {
    if (busy || !trimmed) return
    setBusy(true)
    setAttempted(true)
    try {
      const id = await createProject()
      if (!id) return
      // 先按默认名建好，再改成输入的名字；名字没改就不多登记一次。
      if (trimmed !== defaultName) await renameProject(id, trimmed)
      onDone()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="fa-new" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <header className="fa-new-head">
        <h2 id={TITLE_ID}>{t('faWorkbench:newProject.title')}</h2>
      </header>
      <div className="fa-new-body">
        <input
          ref={inputRef}
          className="fa-new-name"
          value={name}
          onChange={(event) => { setName(event.target.value) }}
          placeholder={t('faWorkbench:newProject.namePlaceholder')}
          aria-label={t('faWorkbench:project.nameLabel')}
          maxLength={120}
        />
        {attempted && actionError ? <p className="fa-error fa-new-error" role="alert">{actionError}</p> : null}
      </div>
      <footer className="fa-new-foot">
        <button type="button" className="fa-new-cancel" disabled={busy} onClick={onDone}>
          {t('faWorkbench:newProject.cancel')}
        </button>
        <button type="submit" className="fa-new-create" disabled={busy || !trimmed}>
          {t('faWorkbench:newProject.create')}
        </button>
      </footer>
    </form>
  )
}