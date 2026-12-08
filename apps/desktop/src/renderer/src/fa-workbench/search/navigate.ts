/**
 * 点了一条搜索结果以后去哪里。只管跳：项目开到哪一块、首页切到哪一页、文件在哪里打开。
 * “把那一行展开、滚到它”交给 reveal.ts。
 */
import { useCallback } from 'react'
import type { PageId } from '@/data/navigation'
import type { SearchHitDto } from '../../../../shared/search'
import { faChatSwitching, faChatTopScope, toggleFaChatPanel } from '../chat/chatPanel'
import { requestFaBlock } from '../content/blockRequest'
import { clearFaReturn, setFaGeneralTab, type FaGeneralTab } from '../content/general/generalState'
import { useFaWorkbench } from '../FaWorkbenchContext'
import { touchFaRecent } from './recent'
import { requestFaReveal, revealNode, whenDrawn } from './reveal'
import type { FaSearchHit } from './types'

export interface FaSearchOpenDeps {
  onNavigate: (page: PageId) => void
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
  /** 不是工作台里的对话（全局面板自己的会话）：照原来的办法打开。 */
  onOpenSession: (hit: SearchHitDto) => void
  /** 文件库里不归任何项目的文件：去文件页，定位到它。 */
  onOpenFile: (fileId: string) => void
}

const OFFICE_OPEN_EVENT = 'nxcore:office:open'

/** 返回“打开这一条”的函数。调用的地方在 React 的事件里，所以这里改了状态，事件结束时界面就画好了。 */
export function useFaSearchOpen(deps: FaSearchOpenDeps): (hit: FaSearchHit) => void {
  const { view, openGeneral, openProject, openInstitution } = useFaWorkbench()
  const { onNavigate, onOpenDocument, onOpenSession, onOpenFile } = deps
  return useCallback((hit: FaSearchHit): void => {
    const { doc } = hit
    const target = doc.target
    // 最近打开：项目按房间记（名单、别处的链接打开它时记的是同一个记号），别的按记录记。
    if (doc.kind === 'deal' && target.kind === 'project') touchFaRecent(`project:${target.roomId}`)
    else touchFaRecent(`doc:${doc.key}`)

    switch (target.kind) {
      case 'project': {
        if (target.block) requestFaBlock(target.roomId, target.block)
        // 搜索结果打开的项目不在来处那一摞里：以前记的来处不算数。
        clearFaReturn()
        openProject(target.roomId)
        onNavigate('home')
        if (target.reveal) requestFaReveal(target.reveal)
        if (target.preview) {
          // 进了项目再把文件交给内容区：文件的原位预览只认挂在当前项目上的那一块。
          const { fileId, name, documentId } = target.preview
          whenDrawn('.fa-rail', () => {
            window.dispatchEvent(new CustomEvent(OFFICE_OPEN_EVENT, { detail: { fileId, originalName: name, ...(documentId ? { documentId } : {}) } }))
          })
        } else if (target.anchor) {
          revealNode(target.anchor)
        }
        return
      }
      case 'general': {
        const tab = target.tab as FaGeneralTab
        // 首页的内容区已经挂着：直接切页。还没挂（在项目里、机构页里，或者在应用的别的页上）：
        // 整摞换成首页，再切到这一页。
        const drawn = typeof document !== 'undefined' && document.querySelector('.fa-rail') !== null
        onNavigate('home')
        if (view.kind === 'general' && drawn) {
          setFaGeneralTab(tab)
        } else {
          openGeneral()
          setFaGeneralTab(tab)
        }
        if (target.reveal) requestFaReveal(target.reveal)
        if (target.anchor) revealNode(target.anchor)
        return
      }
      case 'institution':
        clearFaReturn()
        openInstitution(target.roomId)
        onNavigate('home')
        return
      case 'libraryFile':
        onNavigate('files')
        onOpenFile(target.fileId)
        return
      case 'document':
        onOpenDocument({ roomId: target.roomId, documentId: target.documentId })
        return
      case 'message': {
        if (target.legacy) {
          onOpenSession(target.legacy)
          return
        }
        // 对话区收起着的时候看不见消息，先放回来（它只是藏着，会话还在）。
        // 换页那一帧里最上面还是滑走的旧层：先记下“打开到的那一页要开着”，换好以后按它画。
        if (faChatSwitching()) toggleFaChatPanel(true, null)
        else if (target.roomId) toggleFaChatPanel(true, null)
        else if (faChatTopScope() === 'general:overview') toggleFaChatPanel(true, null)
        if (target.roomId) openProject(target.roomId)
        else openGeneral()
        onNavigate('home')
        if (target.messageId) revealNode(`[data-fa-msg="${target.messageId}"]`, 6000)
        return
      }
    }
  }, [onNavigate, onOpenDocument, onOpenFile, onOpenSession, openGeneral, openInstitution, openProject, view.kind])
}
