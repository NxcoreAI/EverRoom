import { useEffect, useRef, useState } from 'react'

import { FaFace } from '../src/renderer/src/fa-workbench/avatar'
import { FA_SHAPES, FA_TONES, faAvatarOf, setFaAvatarChoice, type FaShape, type FaTone } from '../src/renderer/src/fa-workbench/config'
import { useFaWorkbench } from '../src/renderer/src/fa-workbench/FaWorkbenchContext'

/**
 * 新建项目弹窗的测试替身。
 * 真实弹窗走弹窗库，弹窗库在没有 DOM 的测试环境里什么都不画；这里搬同样的逻辑，只去掉弹窗库那一层。
 * 按钮的点击和提交都传到表单（onSubmit），测试据此走和真实弹窗一样的路。
 */
export function FaNewProjectStandIn({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { createProject, renameProject } = useFaWorkbench()
  const [name, setName] = useState('')
  const [shape, setShape] = useState<FaShape>('round')
  const [tone, setTone] = useState<FaTone>('slate')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const avatar = faAvatarOf(`standin-${String(Date.now())}-${String(Math.random())}`)
    setName('新项目')
    setShape(avatar.shape)
    setTone(avatar.tone)
    setBusy(false)
  }, [open])

  if (!open) return null
  const trimmed = name.trim()

  const submit = async () => {
    if (busy || !trimmed) return
    setBusy(true)
    try {
      const id = await createProject()
      if (!id) return
      // 和真实弹窗一样：名字没改就不多登记一次改名。
      if (trimmed !== '新项目') await renameProject(id, trimmed)
      setFaAvatarChoice(id, { shape, tone })
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="fa-dlg fa-dlg-new"
      onSubmit={(event) => { event.preventDefault(); void submit() }}
    >
      <h2>新建项目</h2>
      <div className="fa-new-face"><FaFace shape={shape} tone={tone} mood="calm" large /></div>
      <input
        ref={inputRef}
        className="fa-new-name"
        value={name}
        placeholder="给你的项目起个名字"
        aria-label="给你的项目起个名字"
        onChange={(event) => setName(event.target.value)}
      />
      {FA_SHAPES.map((item) => (
        <button key={item} type="button" className="fa-new-shape" aria-pressed={shape === item} aria-label={item} onClick={() => setShape(item)}>
          <FaFace shape={item} tone={tone} mood="calm" />
        </button>
      ))}
      {FA_TONES.map((item) => (
        <button key={item} type="button" className="fa-new-tone" data-tone={item} aria-pressed={tone === item} aria-label={item} onClick={() => setTone(item)} />
      ))}
      <button type="button" className="fa-new-cancel" onClick={() => onOpenChange(false)}>取消</button>
      <button type="submit" className="fa-new-create" disabled={!trimmed}>创建</button>
    </form>
  )
}