import * as Sentry from '@sentry/electron/renderer'
import React from 'react'

import { faErrorText } from '../format'

interface FaDialogBoundaryProps {
  children: React.ReactNode
  /** 出错时在弹窗里显示的内容。 */
  renderError: (message: string) => React.ReactNode
}

/**
 * 弹窗里的页面出错时，只在弹窗里说明原因，不牵连整个界面。
 * 弹窗关掉再打开会重新挂载，也就重试了。
 */
export class FaDialogBoundary extends React.Component<FaDialogBoundaryProps, { message: string | null }> {
  state: { message: string | null } = { message: null }

  static getDerivedStateFromError(error: unknown): { message: string } {
    return { message: faErrorText(error) }
  }

  componentDidCatch(error: Error): void {
    console.error('[fa] dialog render error', error)
    try {
      Sentry.captureException(error)
    } catch {
      // 上报失败不影响弹窗里的提示。
    }
  }

  render(): React.ReactNode {
    return this.state.message === null ? this.props.children : this.props.renderError(this.state.message)
  }
}
