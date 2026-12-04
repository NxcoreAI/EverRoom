/**
 * 资料页：五段，照原型（2026-12-04 用户给的 fa.html）从上到下排。
 * 1. 摘要带：一句话简介 + 预计融资、已交割总额、顾问费；
 * 2. 项目资料：一份清单，项目文件、会议文档、导入的原件、网页剪藏混着列；
 * 3. 投资逻辑与立项评估；
 * 4. 交割明细与关键日期；
 * 5. 团队与基础档案；
 * 最后是档案块里没搬走的其余几项（协议的其余字段、拒绝原因、立项评估的细节）。
 */
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import { ProjectSummaryBand } from './DocumentSummaryBand'
import { ProjectMaterialsSection } from './ProjectMaterialsSection'
import { LogicSection } from './LogicSection'
import { ClosingSection } from './ClosingSection'
import { TeamSection } from './TeamSection'
import { ProfileBlock } from './ProfileBlock'

export function ResourcesBlock({
  project,
  onOpenDocument,
}: {
  project: FaListedProject
  onOpenDocument: (target: { roomId: string; documentId: string }) => void
}) {
  const { rows } = useFaLibrary()
  const dealWrite = useFaWrite()
  const saveDealFields = (fields: Record<string, unknown>) => { void dealWrite.run(async (data, rowsApi) => {
    rowsApi.apply('deals', await data.update('deals', project.deal.id, fields as never))
  }) }
  return (
    <>
      <ProjectSummaryBand
        deal={project.deal}
        closings={(rows?.deal_closings ?? []).filter((row) => row.deal_id === project.dealId)}
        error={dealWrite.error?.message ?? null}
        onSave={saveDealFields}
      />
      <ProjectMaterialsSection project={project} onOpenDocument={onOpenDocument} />
      <LogicSection project={project} />
      <ClosingSection project={project} />
      <TeamSection project={project} />
      <div id="fa-sec-profile" tabIndex={-1}>
        <ProfileBlock project={project} scope="resources" />
      </div>
    </>
  )
}