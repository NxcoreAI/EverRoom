/**
 * 总助手顶上的项目分布：圆环饼 ＋ 数字 ＋ 颜色说明，三块并排。
 * 每种状态一个颜色、都和相邻的能分清；Lose 和 Pass 用中性灰，因为它们的名字本身就是“没成”。
 * 指到哪一块，左上的数字和说明就换到那一种状态；不指的时候是全部项目。
 */
import { useState } from 'react'
import { FA_STATUS, type FaLife } from './model'

/** 唯一的一份颜色表：画饼和画说明都从这里取。色值取自风格库的默认配色，已过色盲与对比度校验。 */
export const FA_LIFE_FILL: Record<FaLife, string> = {
  leads: '#2a78d6',
  pitch: '#1baf7a',
  run: '#eb6834',
  follow: '#6250d6',
  hold: '#8a8a94',
  won: '#008300',
  lose: '#e34948',
  pass: '#b6b6bd',
}

const LIVES = Object.keys(FA_STATUS) as FaLife[]

function point(cx: number, cy: number, r: number, angle: number): string {
  return `${(cx + r * Math.cos(angle)).toFixed(2)} ${(cy + r * Math.sin(angle)).toFixed(2)}`
}

/** 环形的一段；两头各收掉 gap 弧度，靠底色留缝，不描边。 */
function ringSlice(cx: number, cy: number, outer: number, inner: number, start: number, end: number, gap: number): string {
  const large = end - start > Math.PI ? 1 : 0
  return [
    `M ${point(cx, cy, outer, start)}`,
    `A ${outer} ${outer} 0 ${large} 1 ${point(cx, cy, outer, end)}`,
    `L ${point(cx, cy, inner, end)}`,
    `A ${inner} ${inner} 0 ${large} 0 ${point(cx, cy, inner, start)}`,
    'Z',
  ].join(' ')
}

/** 按状态在 FA_STATUS 里的顺序一段接一段排满一整圈；个数为 0 的不画。 */
export function distributionPaths(counts: Partial<Record<FaLife, number>>, size = 168): { paths: Array<{ life: FaLife; d: string }>; total: number } {
  const total = LIVES.reduce((sum, life) => sum + (counts[life] ?? 0), 0)
  if (total === 0) return { paths: [], total }
  const c = size / 2
  const outer = c - 2
  const inner = outer * 0.6
  const gap = 0.014
  let passed = 0
  const paths: Array<{ life: FaLife; d: string }> = []
  for (const life of LIVES) {
    const n = counts[life] ?? 0
    if (n <= 0) continue
    const start = -Math.PI / 2 + (passed / total) * Math.PI * 2
    const end = -Math.PI / 2 + ((passed + n) / total) * Math.PI * 2
    passed += n
    // 只有一段时不留缝，否则整圈会开口
    paths.push({ life, d: ringSlice(c, c, outer, inner, start + (n === total ? 0 : gap), end - (n === total ? 0 : gap), 0) })
  }
  return { paths, total }
}

/** 占比文案：整数不带小数点，其余保留一位。 */
export function shareText(count: number, total: number): string {
  if (total <= 0) return '0%'
  return `${String(Math.round((count / total) * 1000) / 10).replace(/\.0$/, '')}%`
}

export function FaDistributionDonut({
  counts,
  title,
  pending,
  examples,
}: {
  counts: Partial<Record<FaLife, number>>
  title: string
  /** 要你处理的个数，按状态分。 */
  pending: Partial<Record<FaLife, number>>
  /** 每种状态下最近动过的几个项目名。 */
  examples: Partial<Record<FaLife, string[]>>
}) {
  const size = 168
  const { paths, total } = distributionPaths(counts, size)
  const [hover, setHover] = useState<FaLife | null>(null)
  const active = hover ?? null
  const visible = LIVES.filter((life) => (counts[life] ?? 0) > 0)

  const shown = active ?? null
  const shownCount = shown ? counts[shown] ?? 0 : total
  const shownPending = shown ? pending[shown] ?? 0 : visible.reduce((sum, life) => sum + (pending[life] ?? 0), 0)
  const shownNames = shown ? (examples[shown] ?? []).slice(0, 5) : []

  return (
    <section
      className="fa-sec fa-dist"
      onMouseLeave={() => { setHover(null) }}
      aria-label={visible.map((life) => `${FA_STATUS[life]} ${String(counts[life] ?? 0)}`).join('，')}
    >
      <h2 className="fa-label">{title}</h2>
      <div className="fa-dist-body">
        <div className="fa-dist-info">
          <div className="fa-dist-num">
            <span className="fa-dist-count">{shownCount}</span>
            <span className="fa-dist-unit">个项目</span>
            {shown ? <span className="fa-dist-state">{FA_STATUS[shown]}</span> : null}
          </div>
          {shownPending > 0 ? (
            <p className="fa-dist-sub">{shown ? '其中' : '一共'} {shownPending} 个要你处理</p>
          ) : (
            <p className="fa-dist-sub is-quiet">{shown ? '暂时没有要处理的事务' : '现在都没有要处理的事务'}</p>
          )}
          {shown ? (
            <p className="fa-dist-names">
              {shownNames.length ? shownNames.join('、') + (shownCount > shownNames.length ? ' 等' : '') : '还没有项目'}
            </p>
          ) : (
            <ul className="fa-dist-legend" aria-hidden="true">
              {visible.map((life) => (
                <li key={life}>
                  <i style={{ background: FA_LIFE_FILL[life] }} />
                  <span className="fa-dist-legend-name">{FA_STATUS[life]}</span>
                  <span className="fa-dist-legend-n">{counts[life] ?? 0}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <svg
          className="fa-dist-pie"
          viewBox={`0 0 ${String(size)} ${String(size)}`}
          width={size}
          height={size}
          role="img"
          aria-label={visible.map((life) => `${FA_STATUS[life]} ${String(counts[life] ?? 0)} 个`).join('，')}
        >
          {paths.map(({ life, d }) => (
            <path
              key={life}
              d={d}
              fill={FA_LIFE_FILL[life]}
              onMouseEnter={() => { setHover(life) }}
            >
              <title>{`${FA_STATUS[life]} ${String(counts[life] ?? 0)} 个 · ${shareText(counts[life] ?? 0, total)}`}</title>
            </path>
          ))}
        </svg>
      </div>
    </section>
  )
}