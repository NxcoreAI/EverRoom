import { useEffect, useRef, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaFace } from '../avatar'
import { FA_SHAPES, FA_TONES, randomAvatar, setFaAvatarChoice, type FaAvatar, type FaShape, type FaTone } from '../config'
import { nextProjectTitle, useFaWorkbench } from '../FaWorkbenchContext'
import { FaDialog } from './FaDialog'

const TITLE_ID = 'fa-new-project-title'

const SHAPE_NAME: Record<FaShape, string> = {
  round: 'faWorkbench:newProject.shape.round',
  square: 'faWorkbench:newProject.shape.square',
  pill: 'faWorkbench:newProject.shape.pill',
  drop: 'faWorkbench:newProject.shape.drop',
  tri: 'faWorkbench:newProject.shape.tri',
  diamond: 'faWorkbench:newProject.shape.diamond',
}
/** 头像令牌的名字是旧的，这里的叫法按实际颜色来。 */
const TONE_NAME: Record<FaTone, string> = {
  ink: 'faWorkbench:newProject.color.red',
  slate: 'faWorkbench:newProject.color.blue',
  clay: 'faWorkbench:newProject.color.orange',
  moss: 'faWorkbench:newProject.color.green',
  plum: 'faWorkbench:newProject.color.magenta',
  teal: 'faWorkbench:newProject.color.teal',
}

/**
 * 新建项目：先在这个弹窗里选头像、起名，点“创建”才建项目。
 * 照 Grok Bot 的“创建新 Bot”：上面是放大的预览，起名在中间，下面是形状和颜色两排。
 * 表单只在弹窗开着的时候挂载，所以名字、头像、出错提示每次打开都从默认值开始。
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
  // 默认名避开名单里已有的名字；默认头像随机一组。
  const [name, setName] = useState(() => nextProjectTitle(
    [...(sidebar?.projects ?? []).map((project) => project.title)],
    t('faWorkbench:project.newTitle'),
  ))
  const defaultName = useRef(name).current
  const [avatar, setAvatar] = useState<FaAvatar>(() => randomAvatar())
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
      setFaAvatarChoice(id, avatar)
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
        <div className="fa-new-face">
          <FaFace shape={avatar.shape} tone={avatar.tone} mood="calm" large />
        </div>
        <input
          ref={inputRef}
          className="fa-new-name"
          value={name}
          onChange={(event) => { setName(event.target.value) }}
          placeholder={t('faWorkbench:newProject.namePlaceholder')}
          aria-label={t('faWorkbench:project.nameLabel')}
          maxLength={120}
        />
        <fieldset className="fa-new-shapes">
          <legend className="fa-sr-only">{t('faWorkbench:newProject.shape')}</legend>
          {FA_SHAPES.map((item) => (
            <button
              key={item}
              type="button"
              className="fa-new-shape"
              aria-pressed={avatar.shape === item}
              aria-label={t(SHAPE_NAME[item])}
              onClick={() => { setAvatar((current) => ({ ...current, shape: item })) }}
            >
              <FaFace shape={item} tone={avatar.tone} mood="calm" />
            </button>
          ))}
        </fieldset>
        <fieldset className="fa-new-tones">
          <legend className="fa-sr-only">{t('faWorkbench:newProject.color')}</legend>
          {FA_TONES.map((item) => (
            <button
              key={item}
              type="button"
              className="fa-new-tone"
              data-tone={item}
              aria-pressed={avatar.tone === item}
              aria-label={t(TONE_NAME[item])}
              onClick={() => { setAvatar((current) => ({ ...current, tone: item })) }}
            />
          ))}
        </fieldset>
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
