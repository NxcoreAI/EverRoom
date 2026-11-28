/**
 * 总助手标签页（投资人、日历、事件）的表单和清单共用的小件：回车和 Esc、小标签、成排的可选标签、贴底的“取消”“保存”、删除确认。
 */
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaLink, FaPill } from '../atoms'
import { orderedValues } from './investorsModel'

const toggleIn = (list: readonly string[], item: string): string[] => (list.includes(item) ? list.filter((one) => one !== item) : [...list, item])

/** 等页面画完再滚、再放焦点。没有这一步的环境（测试）里就地做。 */
export const nextFrame = (step: () => void): void => {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(step)
  else step()
}

/** 表单里输入框上的回车和 Esc：单行输入框里回车保存，Esc 取消。多行输入框里回车换行。焦点在表单里的按钮上时，Esc 也等于取消。 */
export function formKeys(onSave: () => void, onCancel: () => void) {
  return (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
    } else if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
      event.preventDefault()
      onSave()
    }
  }
}

/** 表单长过一屏时，“取消”“保存”停在内容区的底边。有的浏览器把内容区的下留白也算进去，量出差多少就往下挪多少。 */
export function stickActs(body: HTMLElement | null, formSelector: string): void {
  const form = body?.querySelector<HTMLElement>(formSelector)
  if (!body || !form) return
  const bar = form.querySelector<HTMLElement>('.fa-cx-acts')
  const port = body.getBoundingClientRect()
  if (form.getBoundingClientRect().bottom - port.bottom <= 0) return
  const gap = port.bottom - (bar?.getBoundingClientRect().bottom ?? port.bottom)
  if (bar && gap > 1) bar.style.bottom = `${-gap}px`
}

export function GTag({ line = false, children }: { line?: boolean; children: ReactNode }) {
  return <span className={line ? 'fa-g-tag fa-g-is-line' : 'fa-g-tag'}>{children}</span>
}

export function GTags({ values, line = false }: { values: readonly string[]; line?: boolean }) {
  return <>{values.map((value) => <GTag key={value} line={line}>{value}</GTag>)}</>
}

/** 删除确认：一句话加“取消”“删除”。点了删除以后，原来那一排操作换成它。marks 落在“取消”上，删完或者取消以后好把焦点放回原来的地方。 */
export function Confirm({ text, marks, onCancel, onDelete }: { text: ReactNode; marks: Record<string, string>; onCancel: () => void; onDelete: () => void }) {
  const { t } = useLocale()
  return (
    <span className="fa-cx-confirm-del" role="alert">
      {text}
      <FaLink {...marks} data-act="del-cancel" onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaLink>
      <FaLink danger onClick={onDelete}>{t('faWorkbench:content.delete')}</FaLink>
    </span>
  )
}

/** 可选项多过这个数时，小标签前面加一个筛选框。原型里只有七家，真实数据有七百多家，不筛没法挑。 */
export const PICK_FILTER_AFTER = 12

/** 小标签前面的筛选框：打着字只留名字对得上的。这个框里的回车是筛选，不是保存。 */
export function PickFilter({ label, value, onChange }: { label: string; value: string; onChange: (next: string) => void }) {
  return (
    <input
      className="fa-cx-inp fa-g-pick-filter"
      type="search"
      aria-label={label}
      placeholder={label}
      autoComplete="off"
      value={value}
      onChange={(event) => { onChange(event.currentTarget.value) }}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation() } }}
    />
  )
}

/** 给了 filterLabel、可选项又多过 PICK_FILTER_AFTER 个时，前面加筛选框。筛选只管没选中的，选中的一直在。 */
export function ChipPick({ label, filterLabel, options, value, onChange }: {
  label: ReactNode
  filterLabel?: string
  options: readonly string[]
  value: readonly string[]
  onChange: (next: string[]) => void
}) {
  const [q, setQ] = useState('')
  // 记录里有、选项里没有的取值也画出来，不然存的时候看不出它还在
  const all = orderedValues([...value, ...options], options)
  const long = Boolean(filterLabel) && all.length > PICK_FILTER_AFTER
  const kw = long ? q.trim().toLowerCase() : ''
  const shown = kw ? all.filter((option) => value.includes(option) || option.toLowerCase().includes(kw)) : all
  return (
    <div className="fa-g-inv-pick">
      <span>{label}</span>
      <span className="fa-g-inv-chips">
        {long ? <PickFilter label={filterLabel ?? ''} value={q} onChange={setQ} /> : null}
        {shown.map((option) => (
          <FaPill key={option} on={value.includes(option)} onClick={() => { onChange(toggleIn(value, option)) }}>{option}</FaPill>
        ))}
      </span>
    </div>
  )
}
