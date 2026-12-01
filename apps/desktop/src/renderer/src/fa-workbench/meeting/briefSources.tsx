/**
 * 会前简报的来源：给负责人的那份每句都带凭据。点句尾的链接图标，在右侧对话栏里出一张来源卡，
 * 写这一句凭借了哪几条记录。卡片和交接卡一样是“插在对话流里的一块”，关掉对话栏还留在这里，再点一次换一张。
 *
 * 对话栏的插卡位置（asides）在总助手对话里已经用了，项目对话里还是空的，所以卡片交给两边各画一个：
 * 总助手的插卡来自别的模块，这里只追加自己那一张，不碰别人的。
 */
import { X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaChatAside } from '../chat/FaChat'
import { toggleFaChatPanel } from '../chat/chatPanel'
import type { FaMeetingBrief, FaMeetingReportBlock } from '../../../../shared/fa-meeting'

export interface FaBriefSource {
  /** 这一段从哪里来：报告的哪一段。 */
  block: string
  /** 哪一句话。 */
  sentence: string
  /** 这个编号对应的简报正文行。 */
  lines: Array<{ text: string; source?: string }>
}

interface BriefSourceState {
  eventId: string
  title: string
  sources: FaBriefSource[]
}

let current: BriefSourceState | null = null

const listeners = new Set<() => void>()
const emit = (): void => { listeners.forEach((listener) => listener()) }

/** 点了一个来源图标：记下这一句的来源，把对话栏放出来。 */
export function showBriefSources(eventId: string, title: string, sources: FaBriefSource[]): void {
  current = { eventId, title, sources }
  emit()
  toggleFaChatPanel(true, null)
}

/** 关掉来源卡。卡片上那个叉用。 */
export function clearBriefSources(): void {
  if (!current) return
  current = null
  emit()
}

function useBriefSourceState(): BriefSourceState | null {
  const [state, setState] = useState<BriefSourceState | null>(current)
  useEffect(() => subscribeToSources(() => { setState(current) }), [])
  return state
}

/** 现在有没有来源卡：对话栏要不要多留一张插卡看这个。 */
export function useBriefSourceOpen(): boolean {
  const [open, setOpen] = useState(current !== null)
  useEffect(() => subscribeToSources(() => { setOpen(current !== null) }), [])
  return open
}

function subscribeToSources(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 一句的依据：从简报六段里找出这些编号对应的行。 */
export function sourcesOfBlock(brief: FaMeetingBrief, block: string, sentence: string, keys: readonly string[]): FaBriefSource {
  const lines = brief.sections
    .flatMap((section) => section.lines)
    .filter((line) => typeof line.source === 'string' && keys.includes(line.source))
  return { block, sentence, lines }
}

/** 报告里每一句的依据：开场、五段里每条有编号的说明、每个问题。没编号的不进来源卡。 */
export function reportSources(report: { opening: string; openingSources: string[]; blocks: FaMeetingReportBlock[] }, brief: FaMeetingBrief): FaBriefSource[] {
  const out: FaBriefSource[] = []
  if (report.openingSources.length > 0) out.push(sourcesOfBlock(brief, '开场', report.opening, report.openingSources))
  for (const block of report.blocks) {
    if (block.kind === 'qa') {
      (block.questions ?? []).forEach((question, index) => {
        const claim = block.claims[index]
        if (claim && claim.sources.length > 0) out.push(sourcesOfBlock(brief, block.title, `${question}${claim.text}`, claim.sources))
      })
      continue
    }
    for (const claim of block.claims) {
      if (claim.sources.length > 0) out.push(sourcesOfBlock(brief, block.title, claim.text, claim.sources))
    }
  }
  return out
}

/** 来源卡本身。两个对话栏共用这一份。 */
export function BriefSourceCard() {
  const card = useBriefSourceState()
  const { t } = useLocale()
  const close = useCallback(() => { clearBriefSources() }, [])
  if (!card) return null
  return (
    <div className="fa-brief-src" role="region" aria-label={t('faWorkbench:mtg.sources')}>
      <div className="fa-brief-src-head">
        <span className="fa-brief-src-title">{t('faWorkbench:mtg.sourcesOf', { title: card.title })}</span>
        <button
          type="button"
          className="fa-brief-src-close"
          aria-label={t('faWorkbench:mtg.sourcesClose')}
          title={t('faWorkbench:mtg.sourcesClose')}
          onClick={close}
        >
          <X strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <ul className="fa-brief-src-list">
        {card.sources.map((source, index) => (
          <li key={index} className="fa-brief-src-item">
            <span className="fa-brief-src-block">{source.block}</span>
            <p className="fa-brief-src-sentence">{source.sentence}</p>
            <ul className="fa-brief-src-lines">
              {source.lines.map((line, lineIndex) => <li key={lineIndex}>{line.text}</li>)}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 对话栏里的那一张插卡。没有来源卡时返回空数组，原来那几张小卡照旧。 */
export function briefSourceAsides(at: string): FaChatAside[] {
  if (!current) return []
  return [{ id: 'fa-brief-sources', at, node: <BriefSourceCard /> }]
}