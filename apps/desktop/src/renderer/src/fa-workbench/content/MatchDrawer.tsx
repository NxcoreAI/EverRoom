/**
 * 项目「投资人」页的「智能匹配机构」抽屉：按团队机构库给这个项目算一份一对多名单。
 *
 * 名单分三档：推荐、待核、出局。档内按分数降序，分数显示成「78 分」。
 * 每家的理由只用后端返回的结构化字段：分数项、资料缺口、跟进状态、联系人，
 * 不拼自然语言句子。出局档只给理由分类和总数。
 * 选中几家以后一次写进项目清单，跟进状态是「待推荐」。
 *
 * 计算在网关的 fa-data/project-match；这里只读名单和写回清单。
 */
import { useEffect, useMemo, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaProjectMatchView, FaMatchCandidateView, FaMatchTier } from '../../../../shared/fa-workbench'
import type { FaListedProject } from './FaProjectList'
import { useFaLibrary, useFaWrite } from './FaLibrary'
import { FaButton, FaCheck, FaCxError, FaInput, FaPill } from './atoms'
import { FaDrawer } from './control/overlay'
import { useFaWorkbench } from '../FaWorkbenchContext'

const TIERS: ReadonlyArray<FaMatchTier> = ['recommend', 'review', 'excluded']

export function MatchDrawer({
  open,
  project,
  readOnly,
  onClose,
  onAdded,
}: {
  open: boolean
  project: FaListedProject
  readOnly: boolean
  onClose: () => void
  /** 写回清单成功以后由这一页重取数据。 */
  onAdded: () => void
}) {
  const { t } = useLocale()
  const { data } = useFaLibrary()
  const { client } = useFaWorkbench()
  const write = useFaWrite()
  const [match, setMatch] = useState<FaProjectMatchView | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [query, setQuery] = useState('')
  const [tier, setTier] = useState<FaMatchTier | 'all'>('all')
  const [hideExisting, setHideExisting] = useState(false)
  const [onlyContact, setOnlyContact] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set())

  const load = async (input?: { round?: string; tracks?: string[] }): Promise<void> => {
    setState('loading')
    try {
      const result = await client.match(project.roomId, input)
      setMatch(result.match)
      setState('ready')
    } catch {
      setState('failed')
    }
  }

  useEffect(() => {
    if (!open) return
    setSelected(new Set())
    setAdded(new Set())
    setQuery('')
    setTier('all')
    setHideExisting(false)
    setOnlyContact(false)
    setDraftRound('')
    setDraftTracks('')
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project.roomId])

  /** 匹配依据：默认用项目档案里的轮次和赛道；界面上改了以后按改的算。 */
  const [draftRound, setDraftRound] = useState('')
  const [draftTracks, setDraftTracks] = useState('')
  const criteria = match?.project
  const criteriaRound = draftRound || criteria?.round || ''
  const criteriaTracks = draftTracks || criteria?.tracks.join('、') || ''
  const recalculate = (): void => {
    const tracks = criteriaTracks.split(/[、,，|]/u).map((track) => track.trim()).filter(Boolean)
    void load({
      ...(criteriaRound ? { round: criteriaRound } : {}),
      ...(tracks.length > 0 ? { tracks } : {}),
    })
  }

  const engagedFirms = useMemo(() => new Map(project.tracklog.map((row) => [row.firm_id, row.follow_status])), [project.tracklog])
  const isInList = (candidate: FaMatchCandidateView): boolean =>
    engagedFirms.has(candidate.firmId) || added.has(candidate.firmId)
  /** 已在清单时显示的跟进状态：名单里的优先，没有就用这一页清单里的。 */
  const listStatus = (candidate: FaMatchCandidateView): string =>
    candidate.followStatus ?? engagedFirms.get(candidate.firmId) ?? t('faWorkbench:match.untouched')

  const visible = useMemo(() => {
    const rows = match?.candidates ?? []
    const q = query.trim().toLowerCase()
    return rows.filter((candidate) => {
      if (candidate.tier === 'excluded') return tier === 'excluded' || tier === 'all' ? !q || candidate.firmName.toLowerCase().includes(q) : false
      if (tier !== 'all' && candidate.tier !== tier) return false
      if (hideExisting && isInList(candidate)) return false
      if (onlyContact && candidate.contacts.length === 0) return false
      if (q) {
        const hay = [candidate.firmName, ...candidate.contacts.map((c) => c.name), ...candidate.portfolio].join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match, query, tier, hideExisting, onlyContact, engagedFirms, added])

  const sections = useMemo(() => TIERS
    .filter((key) => key !== 'excluded' || tier === 'excluded' || tier === 'all')
    .map((key) => [key, visible.filter((candidate) => candidate.tier === key)] as const)
    .filter(([, rows]) => rows.length > 0), [visible, tier])

  const addable = visible.filter((candidate) => candidate.tier !== 'excluded' && !isInList(candidate))
  const allPicked = addable.length > 0 && addable.every((candidate) => selected.has(candidate.firmId))
  const counts = match?.counts ?? { recommend: 0, review: 0, excluded: 0, total: 0 }
  const existingCount = (match?.candidates ?? []).filter((candidate) => engagedFirms.has(candidate.firmId)).length
  // 接口只带前 150 家（推荐全给、待核补足）。带回来的待核少于总数时，说明后面还有没列出的。
  const reviewShown = (match?.candidates ?? []).filter((candidate) => candidate.tier === 'review').length
  const reviewRest = Math.max(0, counts.review - reviewShown)

  const toggle = (firmId: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(firmId)) next.delete(firmId)
      else next.add(firmId)
      return next
    })
  }

  /** 选中的一次写进清单：一家一条对接记录，状态待推荐。联系人有就带上。 */
  const addSelected = async (): Promise<void> => {
    const picked = match?.candidates.filter((candidate) => selected.has(candidate.firmId) && !isInList(candidate)) ?? []
    if (picked.length === 0) return
    const ok = await write.run(async (client, rows) => {
      for (const candidate of picked) {
        const contactId = candidate.contacts[0]?.id ?? null
        const saved = await client.create('deal_tracklog', {
          deal_id: project.dealId,
          firm_id: candidate.firmId,
          contact_id: contactId,
          follow_status: '待推荐',
        } as never)
        rows.apply('deal_tracklog', saved)
      }
    })
    if (!ok) return
    setAdded((current) => new Set([...current, ...picked.map((candidate) => candidate.firmId)]))
    setSelected(new Set())
    onAdded()
    showToast({ title: t('faWorkbench:match.addedToast', { n: picked.length }) })
  }

  const scoreClass = (score: number): string =>
    score >= 85 ? ' fa-is-high' : score >= 70 ? ' fa-is-mid' : ' fa-is-low'

  return (
    <FaDrawer
      open={open}
      width="min(780px, 94vw)"
      title={(
        <span className="fa-mm-title">
          <Sparkles size={15} aria-hidden="true" />
          {t('faWorkbench:match.title')}
        </span>
      )}
      subtitle={t('faWorkbench:match.subtitle', { title: project.title, n: counts.total })}
      onClose={onClose}
      footer={(
        <>
          <FaButton variant="ghost" onClick={onClose}>{t('faWorkbench:match.close')}</FaButton>
          <span className="fa-cx-spacer" />
          {readOnly ? null : (
            <FaButton variant="primary" disabled={selected.size === 0 || write.busy} onClick={() => { void addSelected() }}>
              {t('faWorkbench:match.addSelected', { n: selected.size })}
            </FaButton>
          )}
        </>
      )}
    >
      <div className="fa-mm-criteria">
        <span className="fa-mm-criteria-label">{t('faWorkbench:match.criteria')}</span>
        <label className="fa-mm-field">
          <span>{t('faWorkbench:match.round')}</span>
          <FaInput
            aria-label={t('faWorkbench:match.round')}
            value={criteriaRound}
            placeholder={t('faWorkbench:match.roundEmpty')}
            onChange={(event) => { setDraftRound(event.currentTarget.value) }}
          />
        </label>
        <label className="fa-mm-field fa-is-wide">
          <span>{t('faWorkbench:match.tracks')}</span>
          <FaInput
            aria-label={t('faWorkbench:match.tracks')}
            value={criteriaTracks}
            onChange={(event) => { setDraftTracks(event.currentTarget.value) }}
          />
        </label>
        <FaButton size="sm" disabled={state === 'loading'} onClick={recalculate}>{t('faWorkbench:match.recalculate')}</FaButton>
      </div>

      <div className="fa-mm-tools">
        <FaInput
          type="search"
          className="fa-mm-search"
          placeholder={t('faWorkbench:match.search')}
          aria-label={t('faWorkbench:match.search')}
          value={query}
          onChange={(event) => { setQuery(event.currentTarget.value) }}
        />
        <label className="fa-cx-chk-line">
          <FaCheck checked={hideExisting} onChange={(event) => { setHideExisting(event.currentTarget.checked) }} />
          {t('faWorkbench:match.hideExisting', { n: existingCount })}
        </label>
        <label className="fa-cx-chk-line">
          <FaCheck checked={onlyContact} onChange={(event) => { setOnlyContact(event.currentTarget.checked) }} />
          {t('faWorkbench:match.onlyContact')}
        </label>
      </div>

      <div className="fa-mm-filters" role="group" aria-label={t('faWorkbench:match.tier')}>
        <FaPill on={tier === 'all'} onClick={() => { setTier('all') }}>{t('faWorkbench:match.tierAll', { n: counts.recommend + counts.review })}</FaPill>
        <FaPill on={tier === 'recommend'} onClick={() => { setTier('recommend') }}>{t('faWorkbench:match.tierRecommend', { n: counts.recommend })}</FaPill>
        <FaPill on={tier === 'review'} onClick={() => { setTier('review') }}>{t('faWorkbench:match.tierReview', { n: counts.review })}</FaPill>
        <FaPill on={tier === 'excluded'} onClick={() => { setTier('excluded') }}>{t('faWorkbench:match.tierExcluded', { n: counts.excluded })}</FaPill>
      </div>

      {state === 'loading' ? <p className="fa-mm-note">{t('faWorkbench:match.loading')}</p> : null}
      {state === 'failed' ? <FaCxError>{t('faWorkbench:match.failed')}</FaCxError> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      {state === 'ready' && !match ? <p className="fa-mm-note">{t('faWorkbench:match.noDeal')}</p> : null}
      {state === 'ready' && match ? (
        <>
          {addable.length > 0 && !readOnly ? (
            <label className="fa-cx-chk-line fa-mm-selectall">
              <FaCheck
                checked={allPicked}
                onChange={() => {
                  setSelected(allPicked ? new Set() : new Set(addable.map((candidate) => candidate.firmId)))
                }}
              />
              {t('faWorkbench:match.selectPage')}
            </label>
          ) : null}

          {match.notes.map((note) => <p key={note} className="fa-mm-note">{note}</p>)}
          {reviewRest > 0 ? (
            <p className="fa-mm-note">{t('faWorkbench:match.listTruncated', { n: reviewShown + counts.recommend, rest: reviewRest })}</p>
          ) : null}

          {sections.length === 0 ? <p className="fa-empty">{t('faWorkbench:match.empty')}</p> : null}

          {sections.map(([key, rows]) => (
            <section key={key} className="fa-mm-sec">
              <h3 className="fa-mm-sec-title">
                {t(`faWorkbench:match.sec.${key}`)}
                <span className="fa-fu-n">{rows.length}</span>
              </h3>
              {key === 'excluded' ? (
                <ul className="fa-mm-reasons">
                  {match.excludedSummary.map((entry) => (
                    <li key={entry.reason}>
                      <span>{entry.reason}</span>
                      <b>{entry.count}</b>
                    </li>
                  ))}
                </ul>
              ) : rows.map((candidate) => {
                const inList = isInList(candidate)
                const picked = selected.has(candidate.firmId)
                return (
                  <article key={candidate.firmId} className={`fa-mm-row${picked ? ' fa-is-picked' : ''}`}>
                    {readOnly ? <span className="fa-mm-pick-space" /> : (
                      <FaCheck
                        checked={picked || inList}
                        disabled={inList}
                        aria-label={t('faWorkbench:match.pick', { name: candidate.firmName })}
                        onChange={() => { toggle(candidate.firmId) }}
                      />
                    )}
                    <div className="fa-mm-main">
                      <div className="fa-mm-line">
                        <b className="fa-mm-name">{candidate.firmName}</b>
                        <span className={`fa-mm-score${scoreClass(candidate.score)}`}>{t('faWorkbench:match.score', { n: candidate.score })}</span>
                        {inList ? (
                          <span className="fa-mm-badge fa-mm-badge-in">
                            {t('faWorkbench:match.inList', { status: listStatus(candidate) })}
                          </span>
                        ) : null}
                      </div>
                      <div className="fa-mm-tags">
                        {candidate.breakdown.filter((item) => item.points > 0).map((item) => (
                          <span key={`${item.factor}-${item.points}`} className="fa-mm-tag fa-mm-tag-score" title={item.basis}>
                            {item.factor} {item.points}
                          </span>
                        ))}
                        {candidate.gaps.map((gap) => (
                          <span key={gap} className="fa-mm-tag fa-mm-tag-gap">{gap}</span>
                        ))}
                      </div>
                      {candidate.lastFeedback ? <p className="fa-mm-feedback">{candidate.lastFeedback}</p> : null}
                    </div>
                    <div className="fa-mm-side">
                      {candidate.contacts.length > 0 ? candidate.contacts.map((contact) => (
                        <span key={contact.id} className="fa-mm-contact" title={contact.why}>
                          {contact.name}{contact.title ? ` · ${contact.title}` : ''}
                        </span>
                      )) : <span className="fa-mm-muted">{t('faWorkbench:match.noContact')}</span>}
                    </div>
                  </article>
                )
              })}
            </section>
          ))}
        </>
      ) : null}
    </FaDrawer>
  )
}