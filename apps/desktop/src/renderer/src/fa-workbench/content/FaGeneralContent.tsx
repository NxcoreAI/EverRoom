/**
 * 总助手的内容区：不逐个列项目（名单已经列过），只放要整体看的几段：
 * 项目分布、等你确认、今天的会、今天到期、等你处理、其余项目（按状态分组，默认收起）。
 * 哪一段没有内容就不放。
 */
import { useState } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaInboxItemView, FaTodayView } from '../../../../shared/fa-workbench'
import { FaFace } from '../avatar'
import { faAvatarOf } from '../config'
import { FaStatus } from '../primitives'
import { useFaLibrary, optionsOf } from './FaLibrary'
import { listProjects } from './FaProjectList'
import { FA_STATUS, faShortDay, type FaLife } from './model'
import { FaDistributionDonut } from './DistributionDonut'
import { InboxConfirmSection } from './ConfirmBlock'
import { FaCxSub, FaFold, FaLink, FaSection } from './atoms'

export function FaGeneralContent({
  pendingByRoom,
  pendingItems,
  today,
  onOpenProject,
  onConfirm,
  onReject,
  confirmBusy,
  confirmError,
}: {
  pendingByRoom: ReadonlyMap<string, number>
  pendingItems: FaInboxItemView[]
  today: FaTodayView | null
  onOpenProject: (roomId: string) => void
  onConfirm: (item: FaInboxItemView) => Promise<boolean>
  onReject: (item: FaInboxItemView) => Promise<boolean>
  confirmBusy: string | null
  confirmError: string | null
}) {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const [restOpen, setRestOpen] = useState(false)
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set())
  const listed = rows ? listProjects(rows, optionsOf(rows), pendingByRoom, t) : []
  const need = listed.filter((project) => project.kind === 'active' && project.near.rank < 3)
  const rest = listed.filter((project) => !need.includes(project))
  const pending = pendingItems.filter((item) => item.tier === 'single' || item.tier === 'batch')
  const meetings = today?.meetings ?? []
  const due = (today?.dueTasks ?? []).filter((task) => !done.has(task.id))
  /** 每种状态各有几个项目、几个要你处理、最近动过的几个名字：圆饼按这个画。 */
  const counts: Record<FaLife, number> = { leads: 0, pitch: 0, run: 0, follow: 0, hold: 0, won: 0, lose: 0, pass: 0 }
  const pendingByLife: Record<FaLife, number> = { leads: 0, pitch: 0, run: 0, follow: 0, hold: 0, won: 0, lose: 0, pass: 0 }
  const examples: Record<FaLife, string[]> = { leads: [], pitch: [], run: [], follow: [], hold: [], won: [], lose: [], pass: [] }
  for (const project of listed) {
    if (!project.life) continue
    counts[project.life] += 1
    if (pendingByRoom.has(project.roomId)) pendingByLife[project.life] += 1
    if (examples[project.life].length < 6) examples[project.life].push(project.title)
  }

  /** 今天到期的待办：点“完成”走旧的房间接口，右边换成“已完成”，这一条先留在原处。 */
  const complete = async (task: FaTodayView['dueTasks'][number]): Promise<void> => {
    const api = window.nxcore?.contextRooms
    if (!api || typeof api.completeLocalAction !== 'function') {
      showToast({ variant: 'error', title: t('faWorkbench:content.unavailable') })
      return
    }
    try {
      await api.completeLocalAction(task.roomId, task.id, true)
      setDone((current) => new Set(current).add(task.id))
      showToast({ title: t('faWorkbench:general.doneToast') })
    } catch (error: unknown) {
      showToast({ variant: 'error', title: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <div className="fa-cx fa-cx-cbody">
      <FaDistributionDonut
          counts={counts}
          pending={pendingByLife}
          examples={examples}
          title={t('faWorkbench:general.distribution')}
        />

      <InboxConfirmSection items={pending} state={{ busy: confirmBusy, error: confirmError, onConfirm, onReject }} />

      {meetings.length ? (
        <FaSection title={t('faWorkbench:general.meetings', { n: meetings.length })}>
          <div className="fa-sheet">
            {meetings.map((meeting) => (
              <div key={meeting.id} className="fa-line">
                <span className="fa-cx-tl-time">
                  {meeting.startedAt.slice(11, 16)}–{(meeting.endAt ?? meeting.startedAt).slice(11, 16)}
                  <FaCxSub>{t(`faWorkbench:meeting.${meeting.state}`)}</FaCxSub>
                </span>
                <span className="fa-line-text">
                  <span className="fa-line-title">{meeting.title}</span>
                  <span className="fa-line-sub">{meeting.projectTitle}{meeting.institutionTitle ? ` · ${meeting.institutionTitle}` : ''}</span>
                </span>
                <FaLink onClick={() => { onOpenProject(meeting.projectRoomId) }}>{t('faWorkbench:general.openProject')}</FaLink>
              </div>
            ))}
          </div>
        </FaSection>
      ) : null}

      {due.length ? (
        <FaSection title={t('faWorkbench:general.due', { n: due.length })}>
          <div className="fa-sheet">
            {due.map((task) => (
              <div key={task.id} className="fa-line">
                <span className={`fa-cx-tl-time${task.state === 'overdue' ? ' fa-cx-late' : ''}`}>
                  {task.state === 'overdue' ? t('faWorkbench:general.overdue', { n: task.overdueDays }) : t('faWorkbench:general.today')}
                </span>
                <span className="fa-line-text">
                  <span className="fa-line-title">{task.title}</span>
                  <span className="fa-line-sub">{task.projectTitle}</span>
                </span>
                <FaLink onClick={() => { void complete(task) }}>{t('faWorkbench:general.done')}</FaLink>
              </div>
            ))}
          </div>
        </FaSection>
      ) : null}

      <FaSection title={t('faWorkbench:general.todo')} count={need.length}>
        {need.length ? (
          <div className="fa-sheet">
            {need.map((project) => (
              <button key={project.roomId} type="button" className="fa-cx-trow" onClick={() => { onOpenProject(project.roomId) }}>
                <FaFace shape={faAvatarOf(project.roomId).shape} tone={faAvatarOf(project.roomId).tone} mood={project.near.mood} />
                <span className="fa-cx-tname">{project.title}</span>
                <FaStatus tone={project.near.mood === 'need' ? 'pending' : project.near.mood === 'alert' ? 'alert' : 'live'}>
                  {project.attention || t('faWorkbench:side.noAttention')}
                </FaStatus>
              </button>
            ))}
          </div>
        ) : <p className="fa-empty">{t('faWorkbench:general.noTodo')}</p>}
      </FaSection>

      {rest.length ? (
        <FaSection sub>
          <FaFold open={restOpen} onToggle={() => { setRestOpen(!restOpen) }}>{t('faWorkbench:general.others', { n: rest.length })}</FaFold>
          {restOpen ? (
            <div className="fa-sheet">
              {Object.entries(FA_STATUS).map(([life, name]) => {
                const group = rest.filter((project) => project.life === life)
                if (group.length === 0) return null
                return (
                  <div key={life} className="fa-cx-rest">
                    <span className="fa-cx-rest-name">{name}</span>
                    <span className="fa-cx-rest-list">
                      {group.map((project, index) => (
                        <span key={project.roomId}>
                          {index > 0 ? '、' : ''}
                          <button
                            type="button"
                            className={`fa-cx-qname${project.kind === 'ended' ? ' fa-cx-is-ended' : ''}`}
                            onClick={() => { onOpenProject(project.roomId) }}
                          >
                            {project.title}
                          </button>
                          {project.kind === 'paused' && project.changedAt
                            ? <span className="fa-cx-rest-note"> · {t('faWorkbench:general.pausedSince', { date: faShortDay(project.changedAt.slice(0, 10)) })}</span>
                            : null}
                        </span>
                      ))}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : null}
        </FaSection>
      ) : null}
    </div>
  )
}