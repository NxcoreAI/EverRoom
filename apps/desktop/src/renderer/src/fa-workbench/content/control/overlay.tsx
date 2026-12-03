/**
 * 二级页和抽屉共用的几样：右侧抽屉、二级页的对象头。
 *
 * 抽屉照原型：遮罩加从右滑进来的面板，底部一排按钮。遮罩关了、面板滑出去了才从页面里拿掉；
 * prefers-reduced-motion 时不滑，直接出现。Esc 先关抽屉（在捕获阶段收住，不再退页）；
 * Tab 在抽屉里转，走不到后面那一页。
 *
 * 对象头照原型：最左边是「返回」，和一级页身份行的头像同一水平；中间是对象，右边是这一页的操作。
 * 第三级（从二级页再进去）的返回回到第二级，字号比第二级小一号。
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { faReturnLabel, useFaReturn } from '../general/generalState'

export const FA_SLIDE_MS = 240
const REDUCED = '(prefers-reduced-motion: reduce)'
/** 没有 matchMedia 的环境（测试、最小化的运行环境）不做动画：状态当场换好，也方便断言。 */
export const prefersReducedMotion = (): boolean =>
  typeof window === 'undefined' || typeof window.matchMedia !== 'function' || window.matchMedia(REDUCED).matches

/* ── 右侧抽屉 ── */

export function FaDrawer({
  open,
  title,
  subtitle,
  onClose,
  footer,
  width,
  children,
}: {
  open: boolean
  title: ReactNode
  subtitle?: ReactNode
  onClose: () => void
  /** 底部的按钮：取消、保存。 */
  footer?: ReactNode
  /** 面板宽度，给宽一点的核对表用。 */
  width?: string
  children: ReactNode
}) {
  const { t } = useLocale()
  const labelId = useId()
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const closers = useRef(onClose)
  closers.current = onClose

  useEffect(() => {
    if (open) {
      setMounted(true)
      if (prefersReducedMotion()) { setShown(true); return }
      const frame = requestAnimationFrame(() => { setShown(true) })
      return () => { cancelAnimationFrame(frame) }
    }
    setShown(false)
    if (prefersReducedMotion()) { setMounted(false); return }
    const timer = window.setTimeout(() => { setMounted(false) }, 260)
    return () => { window.clearTimeout(timer) }
  }, [open])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const first = panel?.querySelector<HTMLElement>('input, select, textarea, button')
    const focusTimer = window.setTimeout(() => { first?.focus({ preventScroll: true }) }, prefersReducedMotion() ? 0 : 80)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closers.current()
        return
      }
      if (event.key !== 'Tab' || !panel) return
      const focusables = [...panel.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])')]
        .filter((node) => !node.hasAttribute('disabled') && node.offsetParent !== null)
      if (focusables.length === 0) return
      const firstNode = focusables[0]!
      const lastNode = focusables[focusables.length - 1]!
      if (!event.shiftKey && document.activeElement === lastNode) { event.preventDefault(); firstNode.focus() }
      else if (event.shiftKey && document.activeElement === firstNode) { event.preventDefault(); lastNode.focus() }
    }
    const host = typeof document !== 'undefined' && typeof document.addEventListener === 'function' ? document : null
    if (!host) return () => { window.clearTimeout(focusTimer) }
    host.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.clearTimeout(focusTimer)
      host.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  if (!mounted) return null
  return (
    <>
      <div className={`fa-drawer-scrim${shown ? ' fa-is-on' : ''}`} aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        className={`fa-drawer${shown ? ' fa-is-on' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        {...(width ? { style: { width } } : {})}
      >
        <header className="fa-drawer-head">
          <div className="fa-drawer-title">
            <h2 id={labelId}>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="fa-drawer-close" aria-label={t('faWorkbench:drawer.close')} onClick={onClose}>
            <X size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>
        <div className="fa-drawer-body">{children}</div>
        {footer ? <footer className="fa-drawer-foot">{footer}</footer> : null}
      </div>
    </>
  )
}

/* ── 二级页的对象头 ── */

export function FaBackButton({ onClick, label }: { onClick: () => void; label?: string }) {
  const { t } = useLocale()
  const text = label ?? t('faWorkbench:obj.back')
  return (
    <button type="button" className="fa-obj-back" aria-label={text} onClick={onClick}>
      <ArrowLeft size={15} strokeWidth={1.9} aria-hidden="true" />
      <span>{text}</span>
    </button>
  )
}

/**
 * 二级页顶上的对象头。标题在页面画好以后把焦点接过去，读屏从这一页的名字开始念。
 * level 2 是普通二级页，3 是从二级页再进去的第三级，字小一号。
 */
export function FaObjectHeader({
  face,
  name,
  meta,
  actions,
  onBack,
  level = 2,
  backLabel,
}: {
  face: ReactNode
  name: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  onBack: () => void
  level?: 2 | 3
  /** 「返回」上写来处。不写就是「返回」。 */
  backLabel?: string
}) {
  const { t } = useLocale()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const back = useFaReturn()
  const first = useRef(true)
  useEffect(() => {
    if (!first.current) return
    first.current = false
    const timer = window.setTimeout(() => { titleRef.current?.focus({ preventScroll: true }) }, prefersReducedMotion() ? 0 : 60)
    return () => { window.clearTimeout(timer) }
  }, [])
  return (
    <header className="fa-objhead" data-level={level}>
      <FaBackButton onClick={onBack} label={backLabel ?? faReturnLabel(back, t)} />
      <span className="fa-objhead-face" aria-hidden="true">{face}</span>
      <div className="fa-objhead-who">
        <h1 ref={titleRef} tabIndex={-1}>{name}</h1>
        {meta ? <div className="fa-objhead-meta">{meta}</div> : null}
      </div>
      {actions ? <div className="fa-objhead-acts">{actions}</div> : null}
    </header>
  )
}