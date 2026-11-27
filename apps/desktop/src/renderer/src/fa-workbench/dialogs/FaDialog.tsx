import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { FaDialogBoundary } from './FaDialogBoundary'
import './styles.css'

/**
 * 内容里的页面还会打开自己的遮罩或二级页（数据源的抽屉和对话框、删除确认、授权）。
 * 有的挂在整个窗口上，不在弹窗里面，所以要到整个文档里找。
 */
const NESTED = '.src-scrim, .evidence-dialog-backdrop, .data-wipe-confirm-overlay, .connector-dialog-backdrop, .obsidian-import-backdrop, .agent-auth-dialog-backdrop, .src-page[data-subpage]'
/**
 * 其中挂在窗口上的几层，原来的层次低于弹窗的遮罩。弹窗打开期间要排到弹窗上面，
 * 规则一条一条写在 styles.css 里，tests/fa-styles.test.ts 按这份清单逐个核对。
 */
export const FA_DIALOG_PORTAL_NESTED = ['.src-scrim', '.src-drawer', '.agent-auth-dialog-backdrop'] as const

/** 弹窗开着时不打开 ⌘K 搜索面板：面板挂在弹窗外面的窗口上，在这里收不到焦点，也点不到。 */
function blockSearchHotkey(event: ReactKeyboardEvent<HTMLDivElement>) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    event.stopPropagation()
  }
}
/** 其中自己不响应 Esc 的几种：关它们靠点遮罩。数据源的抽屉和二级页自己处理 Esc。 */
const NESTED_BACKDROP = '.evidence-dialog-backdrop, .data-wipe-confirm-overlay, .connector-dialog-backdrop, .obsidian-import-backdrop'

/** 工作台的弹窗外壳：遮罩、圆角面板、右上角关闭。 */
export function FaDialog({
  open,
  onOpenChange,
  className = '',
  title,
  labelledBy,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  className?: string
  /** 读屏用的标题，不显示。内容自己带了可见标题时改用 labelledBy。 */
  title?: string
  labelledBy?: string
  children: ReactNode
}) {
  const { t } = useLocale()
  const contentRef = useRef<HTMLDivElement>(null)
  const nestedIn = (selector: string) => {
    const doc = contentRef.current?.ownerDocument
    return doc ? Array.from(doc.querySelectorAll<HTMLElement>(selector)) : []
  }
  const onEscapeKeyDown = (event: KeyboardEvent) => {
    if (nestedIn(NESTED).length === 0) return
    // 里层还开着：这一次 Esc 不关弹窗。
    event.preventDefault()
    // 旧页面的几个对话框和删除确认自己不响应 Esc。等这一下按键处理完它们还开着，就替它们点一下遮罩。
    const backdrops = nestedIn(NESTED_BACKDROP)
    const top = backdrops[backdrops.length - 1]
    if (top) window.setTimeout(() => { if (top.isConnected) top.click() }, 0)
  }
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fa-dlg-overlay" />
        <Dialog.Content
          ref={contentRef}
          className={`fa-dlg ${className}`.trim()}
          aria-describedby={undefined}
          {...(labelledBy ? { 'aria-labelledby': labelledBy } : {})}
          onEscapeKeyDown={onEscapeKeyDown}
          onInteractOutside={(event) => { if (nestedIn(NESTED).length > 0) event.preventDefault() }}
          onKeyDown={blockSearchHotkey}
        >
          {labelledBy ? null : <Dialog.Title className="fa-sr-only">{title}</Dialog.Title>}
          <Dialog.Close className="fa-dlg-close" aria-label={t('faWorkbench:dialog.close')}>
            <X strokeWidth={1.8} aria-hidden="true" />
          </Dialog.Close>
          <div className="fa-dlg-in">
            <FaDialogBoundary
              renderError={(message) => (
                <p className="fa-error fa-dlg-error" role="alert">{t('faWorkbench:loadFailed', { message })}</p>
              )}
            >
              {children}
            </FaDialogBoundary>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
