import { Sparkles } from 'lucide-react'
import type { CSSProperties } from 'react'
import type { FaPresenceMood } from '../../../shared/fa-workbench'
import type { FaShape, FaTone } from './config'

const SHAPES: Record<FaShape, { path: string; eyeY: number }> = {
  round: { path: 'M50 4A46 46 0 1 1 50 96A46 46 0 0 1 50 4Z', eyeY: 50 },
  square: { path: 'M34 6H66Q94 6 94 34V66Q94 94 66 94H34Q6 94 6 66V34Q6 6 34 6Z', eyeY: 50 },
  pill: { path: 'M27 27H73A23 23 0 0 1 73 73H27A23 23 0 0 1 27 27Z', eyeY: 50 },
  drop: { path: 'M50 5C50 5 95 44 95 67A45 45 0 0 1 5 67C5 44 50 5 50 5Z', eyeY: 66 },
  tri: { path: 'M50 7C55 7 58 10 61 16L94 77A13 13 0 0 1 82 96H18A13 13 0 0 1 6 77L39 16C42 10 45 7 50 7Z', eyeY: 68 },
  diamond: { path: 'M50 6L92 48A10 10 0 0 1 92 52L50 94L8 52A10 10 0 0 1 8 48Z', eyeY: 50 },
}

/** 眼睛是状态：等你确认时睁圆眼，超期或欠材料时眯成一条线，其余是平时。 */
function eyes(mood: FaPresenceMood, cy: number) {
  if (mood === 'need') {
    return [37, 63].map((cx) => <circle key={cx} cx={cx} cy={cy} r={8} fill="#fff" />)
  }
  if (mood === 'alert') {
    return [37, 63].map((cx) => (
      <rect key={cx} x={cx - 8} y={cy - 2.5} width={16} height={5} rx={2.5} fill="#fff" />
    ))
  }
  return [37, 63].map((cx) => (
    <rect
      key={cx}
      x={cx - 4}
      y={cy - 9}
      width={8}
      height={18}
      rx={4}
      fill="#fff"
      transform={`rotate(-30 ${String(cx)} ${String(cy)})`}
    />
  ))
}

export function FaFace({
  shape,
  tone,
  mood,
  large = false,
}: {
  shape: FaShape
  tone: FaTone
  mood: FaPresenceMood
  large?: boolean
}) {
  const form = SHAPES[shape]
  return (
    <span
      className={large ? 'fa-face fa-face-lg' : 'fa-face'}
      data-mood={mood}
      style={{ '--fa-tone': `var(--fa-avatar-${tone})` } as CSSProperties}
      aria-hidden="true"
    >
      <svg viewBox="0 0 100 100">
        <path d={form.path} fill="var(--fa-tone)" />
        <g className="fa-face-eyes">{eyes(mood, form.eyeY)}</g>
      </svg>
      {mood === 'calm' ? null : <i className="fa-face-dot" />}
    </span>
  )
}

/** 机构与人物的头像：圆形里放名称的第一个字。 */
export function FaGram({ name, large = false }: { name: string; large?: boolean }) {
  const initial = Array.from(name.trim())[0] ?? '?'
  return (
    <span className={large ? 'fa-gram fa-gram-lg' : 'fa-gram'} aria-hidden="true">
      {initial}
    </span>
  )
}

/** 总助手的头像：黑底星形，有待确认事项时带琥珀色角标。 */
export function FaGeneralFace({ size, hasPending = false }: { size?: 'sm' | 'lg'; hasPending?: boolean }) {
  const sizeClass = size === 'sm' ? ' fa-gface-sm' : size === 'lg' ? ' fa-gface-lg' : ''
  return (
    <span className={`fa-gface${sizeClass}${hasPending ? ' fa-gface-has' : ''}`} aria-hidden="true">
      <Sparkles strokeWidth={1.8} />
      <i className="fa-face-dot" />
    </span>
  )
}
