/**
 * 资料页（2026-12-14 改版，对齐 docs/design/fa-resources-redesign-demo.html）：
 * - 取消左侧 148px 竖目录，改为顶部吸顶轻锚点条，把横向空间还给交割表与双栏档案；
 * - 顶上是项目核心抬头 + 4 格财务锚点卡（ProjectSummaryBand），下面按高频顺序排 4 张统一白卡：
 *   项目资料（文档与文件）→ 投资逻辑与立项判断 → 交割明细与 FA 协议 → 公司与项目团队。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaListedProject } from './FaProjectList'
import { optionsOf, useFaLibrary, useFaWrite } from './FaLibrary'
import { ProjectSummaryBand } from './DocumentSummaryBand'
import { ProjectMaterialsSection } from './ProjectMaterialsSection'
import { LogicSection } from './LogicSection'
import { ClosingSection } from './ClosingSection'
import { TeamSection } from './TeamSection'

type SectionKey = 'docs' | 'logic' | 'closing' | 'company'

const SECTIONS: ReadonlyArray<{ key: SectionKey; label: string }> = [
  { key: 'docs', label: 'faWorkbench:res.secDocs' },
  { key: 'logic', label: 'faWorkbench:res.secLogic' },
  { key: 'closing', label: 'faWorkbench:res.secClosing' },
  { key: 'company', label: 'faWorkbench:res.secCompany' },
]

const idOf = (key: SectionKey): string => `fa-res-${key}`

export function ResourcesBlock({
  project,
  onOpenDocument,
}: {
  project: FaListedProject
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { t } = useLocale()
  const { rows, apply } = useFaLibrary()
  const dealWrite = useFaWrite()
  const [active, setActive] = useState<SectionKey>('docs')
  const rootRef = useRef<HTMLDivElement>(null)
  const options = optionsOf(rows)
  const closings = (rows?.deal_closings ?? []).filter((row) => row.deal_id === project.dealId)
  const docCount = (rows?.deal_documents ?? []).filter((row) => row.deal_id === project.dealId).length

  const saveDealFields = (fields: Record<string, unknown>) => {
    void dealWrite.run(async (data, rowsApi) => {
      rowsApi.apply('deals', await data.update('deals', project.deal.id, fields as never))
    })
  }

  // 滚动时联动高亮顶部锚点条（滚动容器是外层的 .fa-cx-cbody）。
  useEffect(() => {
    const root = rootRef.current
    if (!root) return undefined
    let box: HTMLElement | null = root.parentElement
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    if (!box) return undefined
    const onScroll = (): void => {
      const top = box!.getBoundingClientRect().top + 96
      let current: SectionKey = SECTIONS[0]!.key
      for (const section of SECTIONS) {
        const node = document.getElementById(idOf(section.key))
        if (node && node.getBoundingClientRect().top <= top) current = section.key
      }
      setActive(current)
    }
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => { box!.removeEventListener('scroll', onScroll) }
  }, [])

  const jump = (key: SectionKey): void => {
    setActive(key)
    const root = rootRef.current
    let box: HTMLElement | null = root?.parentElement ?? null
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    const node = document.getElementById(idOf(key))
    if (!node) return
    if (box) box.scrollTo({ top: node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 52, behavior: 'smooth' })
    else node.scrollIntoView({ block: 'start' })
    node.focus({ preventScroll: true })
  }

  const section = (key: SectionKey, children: ReactNode): ReactNode => (
    <div className="fa-doc-anchor" id={idOf(key)} tabIndex={-1}>
      {children}
    </div>
  )

  return (
    <div className="fa-doc-root" ref={rootRef}>
      <nav className="fa-doc-subnav" aria-label={t('faWorkbench:res.toc')}>
        {SECTIONS.map((entry) => {
          const count = entry.key === 'docs' ? docCount : entry.key === 'closing' ? closings.length : 0
          return (
            <button
              key={entry.key}
              type="button"
              className={active === entry.key ? 'fa-doc-subnav-btn fa-pt-is-on' : 'fa-doc-subnav-btn'}
              aria-current={active === entry.key ? 'true' : undefined}
              onClick={() => { jump(entry.key) }}
            >
              <span>{t(entry.label)}</span>
              {count > 0 ? <span className="fa-doc-subnav-cnt num-tabular">{count}</span> : null}
            </button>
          )
        })}
      </nav>

      <ProjectSummaryBand
        deal={project.deal}
        closings={closings}
        roundOptions={options.funding_round ?? []}
        error={dealWrite.error?.message ?? null}
        onSave={saveDealFields}
        onLogoApplied={(objectKey) => { apply('deals', { ...project.deal, logo_url: objectKey }) }}
      />
      {section('docs', <ProjectMaterialsSection project={project} onOpenDocument={onOpenDocument} />)}
      {section('logic', <LogicSection project={project} />)}
      {section('closing', <ClosingSection project={project} />)}
      {section('company', <TeamSection project={project} />)}
    </div>
  )
}
