/**
 * 项目里打开一家机构的跟进页：对象头上写这家机构和「在 xxx 的跟进」，左边是「返回」，右边是编辑和「机构档案」。
 * 它压在项目页上面，左侧栏仍然跟这个项目（项目分区）；右上「机构档案」才切到投资人分区。
 * 只看别人项目的情况：项目已经丢失或放弃时，勾和编辑都点不了。
 */
import { useEffect, useState, type RefObject } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import { useFaWorkbench } from '../FaWorkbenchContext'
import { useFaLibrary } from '../content/FaLibrary'
import { useFaProjectList } from '../content/FaProjectList'
import { FaButton } from '../content/atoms'
import { FaGram } from '../avatar'
import { FaObjectHeader } from '../content/control/overlay'
import { InvestorDetail, FollowStatusChip } from '../content/InvestorDetail'

export function FaFollowupPage({ roomId, tracklogId, onOpenInstitution, onOpenPerson, scrollRef }: {
  roomId: string
  tracklogId: string
  onOpenInstitution: (roomId: string) => void
  onOpenPerson: (personId: string) => void
  /** 对象头固定、下面这一栏滚动；外层要接管滚动位置时把这一栏的引用交给它。 */
  scrollRef?: RefObject<HTMLDivElement>
}) {
  const { t } = useLocale()
  const { goBack } = useFaWorkbench()
  const { rows, error } = useFaLibrary()
  const listed = useFaProjectList()
  const project = listed.find((entry) => entry.roomId === roomId) ?? null
  const [follow, setFollow] = useState(false)
  // 对象头的「编辑」只管把视线移到跟进状态和联系人那一块；移过去以后收回来。
  const [focusRequest, setFocusRequest] = useState(0)
  useEffect(() => { if (!follow) return; const timer = window.setTimeout(() => { setFollow(false) }, 400); return () => { window.clearTimeout(timer) } }, [follow])
  const row = project?.tracklog.find((entry) => entry.id === tracklogId) ?? null
  const firm = row && rows ? rows.investment_firms.find((entry) => entry.id === row.firm_id) : undefined
  const name = firm?.org_name ?? '—'
  const room = firm?.room_id ?? null
  const readOnly = !project || project.life === 'lose' || project.life === 'pass'
  const metaParts = firm ? [firm.fund_type.join('、'), firm.investment_stages.join('、'), firm.preferred_tracks.join('、')].filter(Boolean) : []

  return (
    <div className="fa-fu-shell">
      <FaObjectHeader
        onBack={goBack}
        face={<FaGram name={name} />}
        name={<>{name}{project ? <span className="fa-fu-objtag">{t('faWorkbench:fu.inProject', { name: project.title })}</span> : null}</>}
        meta={row ? (
          <>
            <FollowStatusChip status={row.follow_status} />
            {metaParts.length ? <span className="fa-fu-muted">{metaParts.join(' · ')}</span> : null}
          </>
        ) : null}
        actions={(
          <>
            <FaButton size="sm" onClick={() => { setFocusRequest((value) => value + 1); setFollow(true) }}>{t('faWorkbench:obj.edit')}</FaButton>
            {room ? <FaButton size="sm" variant="primary" onClick={() => { onOpenInstitution(room) }}>{t('faWorkbench:fu.firmArchive')}</FaButton> : null}
          </>
        )}
      />
      <div ref={scrollRef} className="fa-fu-body" data-stage-scroll>
        {error ? <p className="fa-error">{t('faWorkbench:content.loadFailed', { message: error })}</p> : null}
        {!error && !project ? <p className="fa-empty">{t('faWorkbench:content.loading')}</p> : null}
        {row && project ? (
          <InvestorDetail
            row={row}
            project={project}
            readOnly={readOnly}
            contacts={(rows?.investor_contacts ?? []).filter((contact) => contact.firm_id === row.firm_id)}
            firmName={name}
            events={(rows?.calendar_events ?? []).filter((event) => event.deal_id === project.dealId)}
            meId={null}
            onOpenInstitution={room ? () => { onOpenInstitution(room!) } : undefined}
            onOpenPerson={(personRoomId) => { onOpenPerson(personRoomId) }}
            focus={follow ? 'follow' : null}
            onFocusDone={() => { void focusRequest }}
          />
        ) : null}
        {project && !row ? <p className="fa-empty">{t('faWorkbench:fu.missing')}</p> : null}
      </div>
    </div>
  )
}