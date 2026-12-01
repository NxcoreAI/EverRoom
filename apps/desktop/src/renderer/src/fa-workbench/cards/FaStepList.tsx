import type { FaSidebarView } from '../../../../shared/fa-workbench'
import { useLocale } from '@/i18n/LocaleContext'
import { FaFace } from '../avatar'
import { FA_PRESENCE_LABEL } from '../config'
import { whoOf } from '../roster'

function StepChips({ sidebar, step, onOpenProject }: {
  sidebar: FaSidebarView
  step: number
  onOpenProject: (roomId: string) => void
}) {
  const { t } = useLocale()
  const projects = sidebar.projects
    .filter((project) => project.step.n === step)
    .sort((a, b) => a.step.days - b.step.days)
  return (
    <>
      {projects.map((project) => (
        <button
          key={project.projectRoomId}
          type="button"
          className="fa-pchip"
          title={t(FA_PRESENCE_LABEL[project.presence.mood], { n: project.presence.pendingInbox })}
          onClick={() => { onOpenProject(project.projectRoomId) }}
        >
          <FaFace who={whoOf(project.projectRoomId, project.title)} mood={project.presence.mood} />
          <span>{project.title}</span>
        </button>
      ))}
    </>
  )
}

/** 全部项目按环节排开，放在总助手的内容区。 */
export function FaStepList({ sidebar, onOpenProject }: {
  sidebar: FaSidebarView
  onOpenProject: (roomId: string) => void
}) {
  const { t } = useLocale()
  return (
    <>
      {sidebar.steps.map((step) => {
        const empty = !sidebar.projects.some((project) => project.step.n === step.n)
        return (
          <div key={step.n} className={empty ? 'fa-steprow fa-is-empty' : 'fa-steprow'}>
            <span className="fa-stepn">{String(step.n).padStart(2, '0')}</span>
            <div className="fa-stepbody">
              <div className="fa-stephead">
                <span className="fa-stepname">{step.name}</span>
                <StepChips sidebar={sidebar} step={step.n} onOpenProject={onOpenProject} />
              </div>
              {step.gate ? <div className="fa-c-sub">{t('faWorkbench:step.gate', { name: step.gate })}</div> : null}
            </div>
          </div>
        )
      })}
    </>
  )
}