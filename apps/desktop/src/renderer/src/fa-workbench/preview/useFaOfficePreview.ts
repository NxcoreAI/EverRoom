import { useCallback, useEffect, useState } from 'react'
import { listenFaOfficeOpen, type FaOfficeOpenRequest } from './officeOpen'

/**
 * 项目的内容区接手“打开文件”的请求：记住要预览的文件，并切到“资料”。
 * 清单让位给预览；关掉预览，焦点回到清单里刚才那一行。
 */
export function useFaOfficePreview(showFiles: () => void) {
  const [target, setTarget] = useState<FaOfficeOpenRequest | null>(null)

  useEffect(() => listenFaOfficeOpen((request) => {
    showFiles()
    setTarget(request)
  }), [showFiles])

  /** restoreFocus：回到清单时把焦点还给刚才那一行；切去别的标签时不还。 */
  const close = useCallback((restoreFocus = true) => {
    const name = target?.originalName
    setTarget(null)
    if (!restoreFocus || !name || typeof window.requestAnimationFrame !== 'function') return
    window.requestAnimationFrame(() => {
      const row = [...document.querySelectorAll<HTMLElement>('.fa-rowitem')]
        .find((node) => node.textContent?.includes(name))
      row?.focus()
    })
  }, [target])

  return { target, close }
}
