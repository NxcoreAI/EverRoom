import type { ErrorInfo, ReactNode } from 'react'
import { Component } from 'react'

/**
 * 内容区的错误边界：某一块的数据形状不对时，只把这一块换成一句话，
 * 不让 React 把整个应用卸掉（白屏、名单和标签页一起消失）。
 */
export class FaContentBoundary extends Component<{ children: ReactNode; label: string }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('FA 内容区渲染出错', error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.failed) {
      return <p className="fa-error" role="alert">{this.props.label}</p>
    }
    return this.props.children
  }
}