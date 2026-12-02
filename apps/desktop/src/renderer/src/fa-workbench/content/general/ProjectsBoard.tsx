/**
 * 首页“项目”页：全部项目按状态排成看板，一列一种状态。
 * 列的顺序和名字用 model 里的八种状态：Leads、Pitch、执行中、Follow、Hold、已交割、Lose、Pass。
 * 卡片是项目名、第几天、正在做的工作；要人处理的排一行红字。点卡片打开项目页。
 * 项目本身按名单的先后进来，同一列里要人处理的本来就在前面（见 listProjects 的排序）。
 */
import { useLocale } from '@/i18n/LocaleContext'
import { FA_STATUS, FA_LIFE_ORDER, type FaLife, type FaLifeKind } from '../model'
import { FaFace } from '../../avatar'
import { whoOf } from '../../roster'
import type { FaListedProject } from '../FaProjectList'
import { FaGeneralBody } from './FaGeneralBody'
import './projects-board.css'

/** 状态点的颜色：在推进的绿，暂停的琥珀，已结束的灰；同一个大类里再按状态分深浅。 */
const LIFE_TONE: Record<FaLife, string> = {
  leads: '#8c8cf0',
  pitch: '#4a6fe8',
  run: '#3f9e5f',
  follow: '#c9962b',
  hold: '#d07a3a',
  won: '#1f1f23',
  lose: '#b4342a',
  pass: '#9c9ca6',
}

function kindOf(life: FaLife): FaLifeKind {
  if (life === 'hold') return 'paused'
  if (life === 'won' || life === 'lose' || life === 'pass') return 'ended'
  return 'active'
}

export function ProjectsBoard({
  projects,
  onOpenProject,
}: {
  projects: readonly FaListedProject[]
  onOpenProject: (roomId: string) => void
}) {
  return (
    <FaGeneralBody>
      {() => (
        <div className="fa-board">
          {FA_LIFE_ORDER.map((life) => {
            const list = projects.filter((project) => project.life === life)
            return (
              <section key={life} className="fa-board-col" data-kind={kindOf(life)} aria-label={FA_STATUS[life]}>
                <div className="fa-board-head">
                  <span className="fa-board-dot" style={{ background: LIFE_TONE[life] }} aria-hidden="true" />
                  <span className="fa-board-name">{FA_STATUS[life]}</span>
                  <span className="fa-board-n">{list.length}</span>
                </div>
                <div className="fa-board-cards">
                  {list.map((project) => <ProjectCard key={project.roomId} project={project} onOpen={() => { onOpenProject(project.roomId) }} />)}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </FaGeneralBody>
  )
}

function ProjectCard({ project, onOpen }: { project: FaListedProject; onOpen: () => void }) {
  const { t } = useLocale()
  const days = project.changedAt ? daysIn(project.changedAt) : null
  return (
    <button type="button" className="fa-board-card" data-mood={project.near.mood} onClick={onOpen}>
      <span className="fa-board-top">
        <FaFace who={whoOf(project.roomId, project.title)} mood={project.near.mood} />
        <span className="fa-board-title">
          <span className="fa-board-pname">{project.title}</span>
          {days ? <span className="fa-board-day">{t('faWorkbench:step.day', { n: days })}</span> : null}
        </span>
      </span>
      {project.note ? <span className="fa-board-sub">{project.note}</span> : null}
      {project.attention ? <span className="fa-board-attn">{project.attention}</span> : null}
    </button>
  )
}

/** 进到这种状态以后第几天，从 1 起。 */
function daysIn(since: string): number {
  const time = new Date(since).getTime()
  if (Number.isNaN(time)) return 1
  return Math.max(1, Math.floor((Date.now() - time) / 86_400_000) + 1)
}