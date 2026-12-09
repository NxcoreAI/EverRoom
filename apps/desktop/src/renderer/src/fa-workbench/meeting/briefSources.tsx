/**
 * 会前简报的来源：给负责人的那份每句都带凭据。点句尾的链接图标，在右侧对话栏里出一张来源卡，
 * 写这一句凭借了哪几条记录。卡片和助手的一条回复一样：左边是头像，右边是正文，
 * 顶上一行写“来源 · 会议标题”，最下面一行小字写明它是怎么看来的。
 * 关掉对话栏还留在这里，再点一次换一张。
 *
 * 对话栏的插卡位置（asides）在首页对话里已经用了，项目对话里还是空的，所以卡片交给两边各画一个：
 * 首页的插卡来自别的模块，这里只追加自己那一张，不碰别人的。
 */
import { FileText, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaChatAside } from '../chat/FaChat'
import { faChatSwitching, toggleFaChatPanel } from '../chat/chatPanel'
import { FaGeneralFace } from '../avatar'
import { FaMessage } from '../thread'
import type { FaBriefFile, FaBriefLine, FaMeetingBrief, FaMeetingReportBlock } from '../../../../shared/fa-meeting'

export interface FaBriefSource {
  /** 这一段从哪里来：报告的哪一段。 */
  block: string
  /** 哪一句话。 */
  sentence: string
  /** 这个编号对应的简报原文行。 */
  lines: FaBriefLine[]
}

interface BriefSourceState {
  eventId: string
  title: string
  sources: FaBriefSource[]
}

let current: BriefSourceState | null = null

const listeners = new Set<() => void>()
const emit = (): void => { listeners.forEach((listener) => listener()) }

/** 点了一个来源图标：记下这一句的来源，把对话栏放出来。
 *  换页那一帧里最上面还是滑走的旧层：先记下“打开到的那一页要开着”，那一层退出去时换成底下那一层。 */
export function showBriefSources(eventId: string, title: string, sources: FaBriefSource[]): void {
  current = { eventId, title, sources }
  emit()
  if (faChatSwitching()) return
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

/** 一句的依据：从简报正文里找出这些编号对应的行。 */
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

/** 一条记录涉及的文件：云文档走云文档的打开；其余交给内置预览，或系统应用。 */
function openBriefFile(file: FaBriefFile): void {
  if (!file.cloudDocumentId && !file.fileId) return
  window.dispatchEvent(new CustomEvent('nxcore:office:open', {
    detail: {
      fileId: file.fileId,
      originalName: file.name,
      ...(file.documentId ? { documentId: file.documentId } : {}),
    },
  }))
}

/** 来源卡里一条记录：涉及文件的那一条能点开文件，单击和键盘的 Enter / 空格都行。 */
function BriefSourceLine({ line, onOpen }: { line: FaBriefLine; onOpen: (file: FaBriefFile) => void }) {
  const { t } = useLocale()
  const file = line.file
  if (!file || (!file.fileId && !file.cloudDocumentId)) return <li>{line.text}</li>
  return (
    <li>
      <button
        type="button"
        className="fa-brief-src-file"
        aria-label={`${line.text}：${t('faWorkbench:mtg.sourcesOpenFile')}`}
        title={t('faWorkbench:mtg.sourcesOpenFile')}
        onClick={() => { onOpen(file) }}
      >
        <span className="fa-brief-src-filetext">{line.text}</span>
        <FileText size={13} strokeWidth={1.8} aria-hidden="true" />
      </button>
    </li>
  )
}

/** 来源卡本身。两个对话栏共用这一份，样子和助手的一条回复一致。 */
export function BriefSourceCard() {
  const card = useBriefSourceState()
  const { t } = useLocale()
  const close = useCallback(() => { clearBriefSources() }, [])
  const openFile = useCallback((file: FaBriefFile) => { openBriefFile(file) }, [])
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
      <FaMessage avatar={<FaGeneralFace size="sm" />}>
        {card.sources.map((source, index) => (
          <div key={index} className="fa-brief-src-item">
            <span className="fa-brief-src-block">{source.block}</span>
            <p className="fa-brief-src-sentence">{source.sentence}</p>
            <ul className="fa-brief-src-lines">
              {source.lines.map((line, lineIndex) => <BriefSourceLine key={lineIndex} line={line} onOpen={openFile} />)}
            </ul>
          </div>
        ))}
        <p className="fa-brief-src-note">{t('faWorkbench:mtg.sourcesNote')}</p>
      </FaMessage>
    </div>
  )
}

/** 对话栏里的那一张插卡。没有来源卡时返回空数组，原来那几张小卡照旧。 */
export function briefSourceAsides(at: string): FaChatAside[] {
  if (!current) return []
  return [{ id: 'fa-brief-sources', at, node: <BriefSourceCard /> }]
}