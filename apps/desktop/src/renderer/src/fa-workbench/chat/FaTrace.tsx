/**
 * 对话里助手的执行轨迹：执行过哪些工具、中间写了什么、想了什么。
 * 一行一条，收起时只看得到一行汇总；点开才展开明细。
 * 助手说完以后整块收起，仍然留在对话里，可以再看。
 */
import {
  AlertCircle,
  Bot,
  Brain,
  CalendarDays,
  Check,
  ChevronRight,
  Circle,
  FileJson,
  FileText,
  Image as ImageIcon,
  Lightbulb,
  ListTodo,
  LoaderCircle,
  Mail,
  Play,
  Plug,
  Presentation,
  Search,
  Sparkles,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react'
import { useState } from 'react'
import { useLocale, type Translate } from '@/i18n/LocaleContext'
import {
  agentToolCommand,
  agentToolKind,
  agentToolLabel,
  agentToolSubject,
  type AgentRunActivity,
  type AgentToolKind,
  type DisplayAgentToolCall,
} from '@/components/agent/agentRunActivity'
import { localizeAgentActivityText } from '@/components/agent/AgentExecutionTimeline'
import './chat.css'

const KIND_ICON: Record<AgentToolKind, typeof Wrench> = {
  search: Search,
  memory: Brain,
  file: FileText,
  document: FileText,
  slides: Presentation,
  task: ListTodo,
  email: Mail,
  calendar: CalendarDays,
  image: ImageIcon,
  command: Terminal,
  schema: FileJson,
  connector: Plug,
  action: Play,
  agent: Bot,
  analysis: Lightbulb,
  other: Wrench,
}

function StatusIcon({ status }: { status: DisplayAgentToolCall['status'] }) {
  if (status === 'completed') return <Check aria-hidden="true" />
  if (status === 'error') return <AlertCircle aria-hidden="true" />
  if (status === 'stopped') return <Square aria-hidden="true" />
  if (status === 'running' || status === 'pending') return <LoaderCircle className="fa-trace-spin" aria-hidden="true" />
  return <Circle aria-hidden="true" />
}

function detailText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value.trim().slice(0, 6_000) || undefined
  try {
    return JSON.stringify(value, null, 2).slice(0, 6_000)
  } catch {
    return String(value)
  }
}

function statusText(status: DisplayAgentToolCall['status'], t: (key: string) => string): string {
  if (status === 'completed') return t('faWorkbench:chat.trace.status.completed')
  if (status === 'error') return t('faWorkbench:chat.trace.status.error')
  if (status === 'stopped') return t('faWorkbench:chat.trace.status.stopped')
  if (status === 'running') return t('faWorkbench:chat.trace.status.running')
  return t('faWorkbench:chat.trace.status.waiting')
}

/** 一行一句话：做了哪类事、对谁做的、做没做成。参数和结果点开才看。 */
function stepLine(tool: DisplayAgentToolCall, t: Translate): string {
  const label = agentToolLabel(tool, tool.status === 'completed', t)
  const subject = agentToolSubject(tool)
  if (tool.status === 'error') {
    return t('faWorkbench:chat.trace.stepFailed', { label, subject: subject ? ` ${subject}` : '' })
  }
  if (tool.status === 'stopped') {
    return t('faWorkbench:chat.trace.stepStopped', { label, subject: subject ? ` ${subject}` : '' })
  }
  return subject ? `${label} ${subject}` : label
}

/** 一个工具调用：平时一行“做了什么事”的完整句子，点开才看参数和结果。 */
function TraceTool({ tool }: { tool: DisplayAgentToolCall }) {
  const { t } = useLocale()
  const line = stepLine(tool, t)
  const command = agentToolCommand(tool)
  const args = command ? undefined : detailText(tool.args)
  const result = detailText(tool.result ?? tool.partialResult)
  const Icon = KIND_ICON[agentToolKind(tool.name)]
  const status = statusText(tool.status, t)
  return (
    <details className="fa-trace-row" data-status={tool.status}>
      <summary title={line}>
        <span className="fa-trace-rail" aria-hidden="true"><Icon /></span>
        <span className="fa-trace-text"><strong>{line}</strong></span>
        <span className="fa-trace-tag">{status}</span>
        <ChevronRight className="fa-trace-chevron" aria-hidden="true" />
      </summary>
      <div className="fa-trace-details">
        {command ? <pre>{command}</pre> : null}
        {!command && args ? <pre>{args}</pre> : null}
        {tool.error ? <p className="fa-trace-error">{localizeAgentActivityText(tool.error, t)}</p> : null}
        {result ? <pre>{result}</pre> : null}
      </div>
    </details>
  )
}

/** 助手这一轮的想法：有思考内容才画，默认收起。 */
function TraceReasoning({ text }: { text: string }) {
  const { t } = useLocale()
  return (
    <details className="fa-trace-row fa-trace-reason" data-status="completed">
      <summary>
        <span className="fa-trace-rail" aria-hidden="true"><Sparkles /></span>
        <span className="fa-trace-text"><strong>{t('faWorkbench:chat.trace.reasoning')}</strong></span>
        <ChevronRight className="fa-trace-chevron" aria-hidden="true" />
      </summary>
      <div className="fa-trace-details">
        <p className="fa-trace-reason-text">{text.slice(-6_000).trim()}</p>
      </div>
    </details>
  )
}

/** 一轮对话的执行轨迹。active 为真表示这一轮还在跑；跑的时候默认展开，跑完自动收起，用户手动点过以后就不再自动管。 */
export function FaTrace({
  activity,
  reasoning,
  active,
}: {
  activity?: AgentRunActivity
  reasoning?: string
  active?: boolean
}) {
  const { t } = useLocale()
  const steps = activity?.steps ?? []
  const reason = reasoning?.trim()
  // 收起跟着这一轮走：同一轮跑完自动收起；用户手动点过以后不再自动管。
  const [expanded, setExpanded] = useState(Boolean(active))
  const [touched, setTouched] = useState(false)
  const [activeBefore, setActiveBefore] = useState(Boolean(active))
  if (activeBefore !== Boolean(active)) {
    setActiveBefore(Boolean(active))
    if (!active && !touched) setExpanded(false)
  }
  if (!steps.length && !reason) return null

  const failed = steps.filter((step) => step.tool.status === 'error').length
  const stopped = steps.some((step) => step.tool.status === 'stopped')
  const count = steps.length
  // 跑的时候先说正在做哪一步（完整一句）；某一步失败不打断这一轮，汇总行只记一笔，明细里能看到原因。
  const runningTool = [...steps].reverse().find((step) => step.tool.status === 'running' || step.tool.status === 'pending')
  const summary = active
    ? runningTool
      ? t('faWorkbench:chat.trace.doing', { step: stepLine(runningTool.tool, t) })
      : count > 0
        ? t('faWorkbench:chat.trace.running', { count })
        : t('faWorkbench:chat.trace.thinking')
    : stopped
      ? t('faWorkbench:chat.trace.stopped')
      : failed > 0
        ? t('faWorkbench:chat.trace.partial', { count, failed })
        : count > 0
          ? t('faWorkbench:chat.trace.done', { count })
          : t('faWorkbench:chat.trace.thought')
  const note = active && failed > 0 ? t('faWorkbench:chat.trace.partial', { count, failed }) : null
  const status: DisplayAgentToolCall['status'] = active ? 'running' : failed > 0 ? 'error' : stopped ? 'stopped' : 'completed'

  return (
    <section className="fa-trace" data-running={String(Boolean(active))} data-expanded={String(expanded)}>
      <button
        type="button"
        className="fa-trace-summary"
        aria-expanded={expanded}
        onClick={() => {
          setTouched(true)
          setExpanded((current) => !current)
        }}
      >
        <span className="fa-trace-status" aria-hidden="true"><StatusIcon status={status} /></span>
        <strong>{summary}</strong>
        <span className="fa-trace-summary-spacer" aria-hidden="true" />
        {note ? <span className="fa-trace-note">{note}</span> : null}
        <ChevronRight className="fa-trace-chevron" aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="fa-trace-list">
          {steps.map((step) => {
            const before = localizeAgentActivityText(step.beforeText, t)
            const after = localizeAgentActivityText(step.afterText, t)
            return (
              <div key={step.id} className="fa-trace-step">
                {before ? <p className="fa-trace-said">{before}</p> : null}
                <TraceTool tool={step.tool} />
                {after ? <p className="fa-trace-said">{after}</p> : null}
              </div>
            )
          })}
          {reason ? <TraceReasoning text={reason} /> : null}
        </div>
      ) : null}
    </section>
  )
}