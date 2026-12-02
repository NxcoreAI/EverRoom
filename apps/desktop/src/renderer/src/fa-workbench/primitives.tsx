import type { CSSProperties, ReactNode } from 'react'

export function FaSheet({
  children,
  className = '',
  role,
  style,
}: {
  children: ReactNode
  className?: string
  role?: 'table'
  style?: CSSProperties
}) {
  return (
    <div className={`fa-sheet${className ? ` ${className}` : ''}`} role={role} style={style}>{children}</div>
  )
}

/** 区块标题：名称、计数，右侧可以放一个操作。 */
export function FaLabel({
  children,
  count,
  trailing,
}: {
  children: ReactNode
  count?: number
  trailing?: ReactNode
}) {
  return (
    <h2 className="fa-label">
      <span>{children}</span>
      {count !== undefined ? <span className="fa-label-n">{count}</span> : null}
      {trailing ? <span className="fa-label-spacer" /> : null}
      {trailing}
    </h2>
  )
}

/** 带圆点的状态。tone 是状态的语义名，颜色跟着它走。 */
export function FaStatus({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`fa-st fa-st-${tone}`}>{children}</span>
}

export function FaTag({ children, need = false }: { children: ReactNode; need?: boolean }) {
  return <span className={need ? 'fa-tag fa-tag-need' : 'fa-tag'}>{children}</span>
}

export function FaEmpty({ children }: { children: ReactNode }) {
  return <p className="fa-empty">{children}</p>
}

export type FaGridLayout = 'deal' | 'fund' | 'inv' | 'pos' | 'fb'

/** 分栏列表：一行一个记录。窄窗口下横向滚动，不挤压文字。 */
export function FaGrid({
  layout,
  head,
  rows,
}: {
  layout: FaGridLayout
  head: ReactNode[]
  rows: ReactNode[][]
}) {
  const className = `fa-grid fa-grid-${layout}`
  return <FaGridRows className={className} head={head} rows={rows} />
}

/** 按调用方给的列宽排，不套固定的几种：机构页里联系人那一栏的列和任职不同。 */
export function FaGridAt({
  cols,
  min = '0',
  head,
  rows,
}: {
  cols: string
  min?: string
  head: ReactNode[]
  rows: ReactNode[][]
}) {
  return <FaGridRows className="fa-grid" style={{ '--fa-cols': cols, '--fa-min': min } as CSSProperties} head={head} rows={rows} />
}

function FaGridRows({ className, style, head, rows }: { className: string; style?: CSSProperties; head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <FaSheet className={className} role="table" style={style}>
      <div className="fa-grid-row fa-grid-head" role="row">
        {head.map((cell, index) => <span key={index} role="columnheader">{cell}</span>)}
      </div>
      {rows.map((cells, rowIndex) => (
        <div key={rowIndex} className="fa-grid-row" role="row">
          {cells.map((cell, cellIndex) => <span key={cellIndex} role="cell">{cell}</span>)}
        </div>
      ))}
    </FaSheet>
  )
}

/** 点了会跳到另一个页面的名称。 */
export function FaNameLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="fa-name-link" onClick={onClick}>{children}</button>
  )
}

export function FaDash() {
  return <span className="fa-dash">—</span>
}
