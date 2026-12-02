import type { PageId } from '@/data/navigation'
import { officePreviewKindForFileName } from '../../../../shared/sources'

export interface FaOfficeOpenRequest {
  fileId: string
  originalName: string
  /** 项目文件记录的编号：本地文件库里没有原件时，按它去云端取。 */
  documentId?: string
}

/** 内容区接手“打开文件”的请求时用的页面事件；接手的一方调用 preventDefault。 */
const FA_OFFICE_OPEN_EVENT = 'fa:office:open'

/** 把请求交给当前挂着的工作台内容区；有内容区接手返回 true。 */
export function offerFaOfficeOpen(request: FaOfficeOpenRequest): boolean {
  const event = new CustomEvent<FaOfficeOpenRequest>(FA_OFFICE_OPEN_EVENT, { detail: request, cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/**
 * 工作台页面上，内置预览打得开的文件交给内容区原位打开。
 * 其余情况返回 false，调用方照旧开顶栏标签或交给系统应用。
 */
export function takeOverOfficeOpen(page: PageId, request: FaOfficeOpenRequest): boolean {
  if (page !== 'home') return false
  if (!request.fileId || officePreviewKindForFileName(request.originalName ?? '') === null) return false
  return offerFaOfficeOpen(request)
}

export function listenFaOfficeOpen(listener: (request: FaOfficeOpenRequest) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<FaOfficeOpenRequest | undefined>).detail
    if (!detail?.fileId || !detail.originalName) return
    event.preventDefault()
    listener({ fileId: detail.fileId, originalName: detail.originalName })
  }
  window.addEventListener(FA_OFFICE_OPEN_EVENT, handler)
  return () => window.removeEventListener(FA_OFFICE_OPEN_EVENT, handler)
}
