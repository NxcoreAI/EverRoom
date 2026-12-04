/**
 * 内容区五块共用的小原件：按钮、链接、输入框、区块、行里直接改的字段、删除前的确认。
 * 样式搬自原型 demo（content.css，类名前缀 fa-cx-）；区块、清单卡片、状态、标签、筛选照旧用 styles.css 里的。
 */
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { ChevronDown } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaDash, FaLabel } from '../primitives'
import './fa-skeleton.css'

// 内容区各块从这一处取竖线的短横，免得各自去引。
export { FaDash }

export function faCx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost'
  size?: 'normal' | 'sm'
  icon?: ReactNode
}

/** 焦点会挪到按钮上（逐条确认处理完，焦点跟到下一条），所以要把引用交出去。 */
export const FaButton = forwardRef<HTMLButtonElement, ButtonProps>(function FaButton(
  { variant = 'default', size = 'normal', icon, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={faCx('fa-cx-btn', variant === 'primary' && 'fa-cx-btn-primary', variant === 'ghost' && 'fa-cx-btn-ghost', size === 'sm' && 'fa-cx-btn-sm', className)}
      {...rest}
    >
      {icon ? <span className="fa-cx-ico" aria-hidden="true">{icon}</span> : null}
      {children}
    </button>
  )
})

export function FaLink({ danger = false, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }) {
  return (
    <button type="button" className={faCx('fa-cx-link', danger && 'fa-cx-is-danger', className)} {...rest}>{children}</button>
  )
}

/** 文字链接样式的名称，点了跳到另一个页面。 */
export function FaCxName({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={faCx('fa-cx-name-link', className)} {...rest}>{children}</button>
}

/** 输入框、多行框、下拉都要能把引用交出去：行里直接改的字段点开以后要把焦点放进去。 */
export const FaInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function FaInput(
  { className, ...rest }, ref,
) {
  return <input ref={ref} className={faCx('fa-cx-inp', className)} {...rest} />
})

export const FaTextarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function FaTextarea(
  { className, ...rest }, ref,
) {
  return <textarea ref={ref} className={faCx('fa-cx-ta', className)} {...rest} />
})

export const FaSelect = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function FaSelect(
  { className, children, ...rest }, ref,
) {
  return <select ref={ref} className={faCx('fa-cx-inp', className)} {...rest}>{children}</select>
})

/** 带说明的输入格：上面是说明，下面是输入框或下拉。 */
export function FaField({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={faCx('fa-cx-tf', className)}>
      <span>{label}</span>
      {children}
    </label>
  )
}

export function FaCheck({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input type="checkbox" className={faCx('fa-cx-chk', className)} {...rest} />
}

/** 可选中的小胶囊：aria-pressed 说明现在选没选中。 */
export function FaPill({ on = false, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on?: boolean }) {
  return (
    <button type="button" className={faCx('fa-cx-pill', className)} aria-pressed={on} {...rest}>{children}</button>
  )
}

/** 内容区里的一个区块：标题带计数，右侧可以放操作。sub 是收紧的那一种（标题本身是一个按钮时用）。 */
export function FaSection({
  title,
  count,
  trailing,
  sub = false,
  className,
  children,
}: {
  title?: ReactNode
  count?: number
  trailing?: ReactNode
  sub?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <section className={faCx('fa-sec', 'fa-cx', sub && 'fa-cx-is-sub', className)}>
      {title !== undefined ? <FaLabel count={count} trailing={trailing}>{title}</FaLabel> : null}
      {children}
    </section>
  )
}

/** 清单卡片里的一条。要直接放在卡片（FaSheet）下面，条和条之间才有分隔线。 */
export function FaItem({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={faCx('fa-cx-item', className)}>{children}</div>
}

export function FaItemTop({ title, meta, time, children }: { title: ReactNode; meta?: ReactNode; time?: ReactNode; children?: ReactNode }) {
  return (
    <div className="fa-cx-item-top">
      <span className="fa-cx-item-text">
        <span className="fa-cx-item-title">{title}</span>
        {meta ? <span className="fa-cx-item-meta">{meta}</span> : null}
      </span>
      {time ?? <span />}
      {children}
    </div>
  )
}

export function FaActs({ children, section = false }: { children: ReactNode; section?: boolean }) {
  return <div className={faCx('fa-cx-acts', section && 'fa-cx-sec-acts')}>{children}</div>
}

export function FaCxError({ children }: { children: ReactNode }) {
  return <p className="fa-cx-err" role="alert">{children}</p>
}

export function FaCxSub({ children }: { children: ReactNode }) {
  return <span className="fa-cx-c-sub">{children}</span>
}

export function FaCxTitle({ children }: { children: ReactNode }) {
  return <span className="fa-cx-c-title">{children}</span>
}

/** 两列的清单：左边是名目，右边是值或内容。 */
export function FaKv({ rows }: { rows: ReadonlyArray<readonly [ReactNode, ReactNode]> }) {
  return (
    <dl className="fa-cx-kv">
      {rows.map(([name, value]) => (value ? [<dt key={`k${String(name)}`}>{name}</dt>, <dd key={`v${String(name)}`}>{value}</dd>] : null))}
    </dl>
  )
}

/** 一排可以选的原因：一个标签，后面是胶囊。 */
export function FaReasons({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="fa-cx-reasons">
      <span className="fa-tag">{label}</span>
      {children}
    </div>
  )
}

/** 删除以前的那一句确认。 */
export function FaConfirm({ text, onOk, onCancel }: { text: ReactNode; onOk: () => void; onCancel: () => void }) {
  const { t } = useLocale()
  return (
    <span className="fa-cx-confirm-del" role="alert">
      {text}
      <FaLink onClick={onCancel}>{t('faWorkbench:content.cancel')}</FaLink>
      <FaLink danger onClick={onOk}>{t('faWorkbench:content.delete')}</FaLink>
    </span>
  )
}

/** 档案里的一行：名目在左，值在右，值可以直接在行里改。 */
export function FaFieldRow({ name, children, long = false }: { name: ReactNode; children: ReactNode; long?: boolean }) {
  return (
    <div className={faCx('fa-cx-frow', long && 'fa-cx-is-long')}>
      <span className="fa-cx-fk">{name}</span>
      <div className="fa-cx-fv">{children}</div>
    </div>
  )
}

export type FaInlineKind = 'text' | 'date' | 'number' | 'textarea' | 'select'

/**
 * 行里直接改的一个值：点开变成输入框，改完即存，不用保存按钮（这里留了“保存”，回车也行）。
 * onSave 返回 false 表示没存上，停在输入框里，错误由外面显示。
 */
export function FaInline({
  value,
  display,
  kind = 'text',
  options,
  label,
  ariaLabel,
  invalid = false,
  onSave,
  disabled = false,
}: {
  value: string
  /** 画出来的样子。不给就画值本身，空值画一个短横。 */
  display?: ReactNode
  kind?: FaInlineKind
  options?: readonly string[]
  label: string
  /** 读屏念的名字。有的格子标题很短（合计行的“加权”），单独写一句说清是什么。 */
  ariaLabel?: string
  /** 上一次填的值没被收下：输入框先标红一下，外面已经把原因写成一句话。 */
  invalid?: boolean
  onSave: (value: string) => Promise<boolean | void> | boolean | void
  disabled?: boolean
}) {
  const { t } = useLocale()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLInputElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  // 存完或取消以后焦点回到这个值上，接着按 Tab 就从这里往后走，不用从头找（2026-11-28 改）
  const buttonRef = useRef<HTMLButtonElement>(null)
  const focusBack = useRef(false)
  const closeEditing = () => {
    setEditing(false)
    focusBack.current = true
  }
  // 关掉输入框以后，等那一个能点的值画出来再把焦点放回去
  useEffect(() => {
    if (editing || !focusBack.current) return
    focusBack.current = false
    buttonRef.current?.focus({ preventScroll: true })
  }, [editing])
  // 回车保存、Esc 取消：三个输入法共用一个处理函数。
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' && !(event.currentTarget instanceof HTMLTextAreaElement)) {
      event.preventDefault()
      void save()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeEditing()
    }
  }

  // 点开以后，焦点放进输入框，文字选中。
  useEffect(() => {
    if (!editing) return
    const node = kind === 'textarea' ? areaRef.current : kind === 'select' ? selectRef.current : inputRef.current
    node?.focus()
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) node.select()
  }, [editing, kind])

  const save = async () => {
    const next = draft.trim()
    if (next === value || await onSave(next) !== false) closeEditing()
  }
  if (!editing) {
    return (
      <button
        ref={buttonRef}
        type="button"
        className="fa-cx-fval"
        title={t('faWorkbench:content.clickToEdit')}
        aria-label={ariaLabel ?? label}
        disabled={disabled}
        onClick={() => { setDraft(value); setEditing(true) }}
      >
        {display ?? (value || <FaDash />)}
      </button>
    )
  }
  const shared = { 'aria-label': ariaLabel ?? label, onKeyDown, ...(invalid ? { 'aria-invalid': true, className: 'fa-cx-is-bad' } : {}) }
  const control = kind === 'textarea'
    ? <FaTextarea {...shared} ref={areaRef} rows={3} value={draft} onChange={(event) => { setDraft(event.currentTarget.value) }} />
    : kind === 'select'
      ? (
        <FaSelect {...shared} ref={selectRef} value={draft} onChange={(event) => { setDraft(event.currentTarget.value) }}>
          {(options ?? []).map((option) => <option key={option} value={option}>{option}</option>)}
        </FaSelect>
      )
      : <FaInput {...shared} ref={inputRef} type={kind} value={draft} onChange={(event) => { setDraft(event.currentTarget.value) }} />
  return (
    <span className="fa-cx-fedit">
      {control}
      <FaLink onClick={() => { void save() }}>{t('faWorkbench:content.save')}</FaLink>
      <FaLink onClick={closeEditing}>{t('faWorkbench:content.cancel')}</FaLink>
    </span>
  )
}

/** 默认收起的一段：点标题展开。 */
export function FaFold({
  open,
  onToggle,
  children,
  className,
}: {
  open: boolean
  onToggle: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <button type="button" className={faCx('fa-cx-rest-toggle', open && 'fa-cx-is-open', className)} aria-expanded={open} onClick={onToggle}>
      {children}
      <span className="fa-cx-spacer" />
      <span className="fa-cx-ico" aria-hidden="true"><ChevronDown size={14} strokeWidth={1.8} /></span>
    </button>
  )
}

/** 骨架屏：数据还在取（整表拉取半路、云盘目录读取中）时按最终布局摆灰块。 */
export function FaRowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="fa-skel-rows" aria-hidden="true">
      {Array.from({ length: rows }).map((_value, index) => (
        <div className="fa-skel-row" key={index}>
          <span className="fa-skel-bar" />
          <span className="fa-skel-bar" />
          <span className="fa-skel-bar" />
        </div>
      ))}
    </div>
  )
}

/** 内容区的骨架：几段区块，每段一条标题加几行。 */
export function FaContentSkeleton({ sections = 3, rowsPerSection = 3 }: { sections?: number; rowsPerSection?: number }) {
  return (
    <div className="fa-skel" aria-hidden="true">
      {Array.from({ length: sections }).map((_value, index) => (
        <div className="fa-skel-sec" key={index}>
          <span className="fa-skel-bar fa-skel-title" />
          <FaRowsSkeleton rows={index === 0 ? rowsPerSection : Math.max(1, rowsPerSection - 1)} />
        </div>
      ))}
    </div>
  )
}
