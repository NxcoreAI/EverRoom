import type { PageId } from '@/data/navigation'
import type { OfficeAgentAskEvent } from '../../../../shared/office'

/** 内容区接手“把文件里选中的内容发给助手”时用的页面事件；接手的一方调用 preventDefault。 */
const FA_OFFICE_ASK_EVENT = 'fa:office:ask'

function offerFaOfficeAsk(request: OfficeAgentAskEvent): boolean {
  const event = new CustomEvent<OfficeAgentAskEvent>(FA_OFFICE_ASK_EVENT, { detail: request, cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/**
 * 工作台页面上，文件里选中的内容要发给助手时，交给工作台自己处理，由文件所属项目的对话区接手。
 * 没有对话区接手时返回 false，调用方照旧切到那个 Room、打开全局对话栏。
 */
export function takeOverOfficeAsk(page: PageId, request: OfficeAgentAskEvent): boolean {
  if (page !== 'home' || !request.roomId || !request.message) return false
  return offerFaOfficeAsk(request)
}

/**
 * 监听要发给助手的批注。listener 返回 true 表示接手了：
 * 立即发送的由它发出去；攒着以后一起发的，批注仍由外壳记进待发送清单，接手的一方只管把自己亮出来。
 */
export function listenFaOfficeAsk(listener: (request: OfficeAgentAskEvent) => boolean): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<OfficeAgentAskEvent | undefined>).detail
    if (!detail?.roomId || !detail.message) return
    if (listener(detail)) event.preventDefault()
  }
  window.addEventListener(FA_OFFICE_ASK_EVENT, handler)
  return () => window.removeEventListener(FA_OFFICE_ASK_EVENT, handler)
}
