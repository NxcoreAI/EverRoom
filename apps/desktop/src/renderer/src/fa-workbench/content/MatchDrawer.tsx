/**
 * 项目「投资人」页的「智能匹配机构」抽屉：按团队机构库给这个项目算一份一对多名单。
 *
 * 布局沿用工作台的画法（投资人列表 + 概览总结卡）：
 * 1. 顶部工具栏：搜索框、分段式档位切换（灰底圆角槽 + 深色选中块）、次要筛选项与一键全选；
 * 2. 概览卡：像概览页总结一样放进带左侧紫线的浅底卡片，一行总数加两句要点；
 * 3. 机构列表：一张白底外框（fa-sheet 风格）里按行分隔，每行带首字徽章、机构名和分数、
 *    五个维度的紧凑分条（看得出为什么拿这些分）、右栏联系人、整行点击就能选进清单。
 *
 * 计算在网关的 fa-data/project-match；这里只读名单和写回清单。
 */
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Lightbulb, Search, Sparkles } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleContext'
import { showToast } from '@/state/toast'
import type { FaProjectMatchView, FaMatchCandidateView, FaMatchTier } from '../../../../shared/fa-workbench'
import type { FaDealTracklog } from '../../../../shared/fa-data'
import type { FaListedProject } from './FaProjectList'
import { faInitials } from '../roster'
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
  /** 写回清单成功以后由这一页重取数据；参数是刚建好的那几条对接记录。 */
  onAdded: (added: ReadonlyArray<FaDealTracklog>) => void
}) {
  const { t } = useLocale()
  useFaLibrary()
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
  const [briefOpen, setBriefOpen] = useState(false)

  const load = async (): Promise<void> => {
    setState('loading')
    try {
      const result = await client.match(project.roomId)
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
    setBriefOpen(false)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project.roomId])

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
    const createdRows: FaDealTracklog[] = []
    const ok = await write.run(async (client, rows) => {
      for (const candidate of picked) {
        const contactId = candidate.contacts[0]?.id ?? null
        const saved = await client.create('deal_tracklog', {
          deal_id: project.dealId,
          firm_id: candidate.firmId,
          contact_id: contactId,
          follow_status: '待推荐',
        } as never)
        createdRows.push(saved)
        rows.apply('deal_tracklog', saved)
      }
    })
    if (!ok) return
    setAdded((current) => new Set([...current, ...picked.map((candidate) => candidate.firmId)]))
    setSelected(new Set())
    onAdded(createdRows)
    showToast({ title: t('faWorkbench:match.addedToast', { n: picked.length }) })
  }

  const scoreTone = (score: number): string =>
    score >= 85 ? ' fa-is-high' : score >= 70 ? ' fa-is-mid' : ' fa-is-low'

  const facts = [
    t('faWorkbench:match.factTotal', { n: counts.total }),
    t('faWorkbench:match.factRecommend', { n: counts.recommend }),
    reviewRest > 0 ? t('faWorkbench:match.factRest', { n: reviewRest }) : null,
  ].filter((item): item is string => Boolean(item))

  const briefDetails = [
    ...(match?.notes ?? []),
    ...(reviewRest > 0 ? [t('faWorkbench:match.listTruncated', { n: reviewShown + counts.recommend, rest: reviewRest })] : []),
  ]

  return (
    <FaDrawer
      open={open}
      width="min(820px, 94vw)"
      title={(
        <span className="fa-mm-title">
          <Sparkles size={15} strokeWidth={1.8} aria-hidden="true" />
          {t('faWorkbench:match.title')}
        </span>
      )}
      subtitle={t('faWorkbench:match.subtitle', { title: project.title })}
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
      {/* 顶部控制区：分段档位 + 搜索框，下面一行小筛选项和全选。 */}
      <div className="fa-mm-head">
        <div className="fa-mm-top">
          <div className="fa-mm-seg" role="group" aria-label={t('faWorkbench:match.tier')}>
            <FaPill on={tier === 'all'} onClick={() => { setTier('all') }}>{t('faWorkbench:match.tierAll', { n: counts.recommend + counts.review })}</FaPill>
            <FaPill on={tier === 'recommend'} onClick={() => { setTier('recommend') }}>{t('faWorkbench:match.tierRecommend', { n: counts.recommend })}</FaPill>
            <FaPill on={tier === 'review'} onClick={() => { setTier('review') }}>{t('faWorkbench:match.tierReview', { n: counts.review })}</FaPill>
            <FaPill on={tier === 'excluded'} onClick={() => { setTier('excluded') }}>{t('faWorkbench:match.tierExcluded', { n: counts.excluded })}</FaPill>
          </div>
          <label className="fa-mm-searchbox">
            <Search size={14} strokeWidth={1.8} aria-hidden="true" />
            <FaInput
              type="search"
              className="fa-mm-search"
              placeholder={t('faWorkbench:match.search')}
              aria-label={t('faWorkbench:match.search')}
              value={query}
              onChange={(event) => { setQuery(event.currentTarget.value) }}
            />
          </label>
        </div>

        <div className="fa-mm-subbar">
          <label className="fa-mm-check">
            <FaCheck checked={hideExisting} onChange={(event) => { setHideExisting(event.currentTarget.checked) }} />
            {t('faWorkbench:match.hideExisting', { n: existingCount })}
          </label>
          <label className="fa-mm-check">
            <FaCheck checked={onlyContact} onChange={(event) => { setOnlyContact(event.currentTarget.checked) }} />
            {t('faWorkbench:match.onlyContact')}
          </label>
          {state === 'ready' && match && addable.length > 0 && !readOnly ? (
            <label className="fa-mm-check fa-mm-selectall">
              <FaCheck
                checked={allPicked}
                onChange={() => {
                  setSelected(allPicked ? new Set() : new Set(addable.map((candidate) => candidate.firmId)))
                }}
              />
              {t('faWorkbench:match.selectPage')}
            </label>
          ) : null}
        </div>
      </div>

      {state === 'loading' ? <p className="fa-mm-note">{t('faWorkbench:match.loading')}</p> : null}
      {state === 'failed' ? <FaCxError>{t('faWorkbench:match.failed')}</FaCxError> : null}
      {write.error ? <FaCxError>{write.error.message}</FaCxError> : null}
      {state === 'ready' && !match ? <p className="fa-mm-note">{t('faWorkbench:match.noDeal')}</p> : null}
      {state === 'ready' && match ? (
        <>
          {/* 总结卡：第一行是核心计数；细节默认收起来，点一下展开，不占列表第一屏。 */}
          <div className="fa-mm-brief">
            {briefDetails.length > 0 ? (
              <button
                type="button"
                className="fa-mm-brief-toggle"
                aria-expanded={briefOpen}
                onClick={() => { setBriefOpen((openNow) => !openNow) }}
              >
                <Lightbulb size={14} strokeWidth={1.8} aria-hidden="true" />
                <span className="fa-mm-brief-head">{facts.join(' · ')}</span>
                <span className="fa-mm-brief-more">
                  {t(briefOpen ? 'faWorkbench:match.briefLess' : 'faWorkbench:match.briefMore')}
                  {briefOpen ? <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" /> : <ChevronRight size={14} strokeWidth={1.8} aria-hidden="true" />}
                </span>
              </button>
            ) : (
              <div className="fa-mm-brief-toggle fa-is-plain">
                <Lightbulb size={14} strokeWidth={1.8} aria-hidden="true" />
                <span className="fa-mm-brief-head">{facts.join(' · ')}</span>
              </div>
            )}
            {briefOpen && briefDetails.length > 0 ? (
              <div className="fa-mm-brief-body">
                {briefDetails.map((note) => <p key={note} className="fa-mm-brief-p">{note}</p>)}
              </div>
            ) : null}
          </div>

          {sections.length === 0 ? <p className="fa-empty">{t('faWorkbench:match.empty')}</p> : null}

          {sections.map(([key, rows]) => (
            <section key={key} className="fa-mm-sec">
              <div className="fa-mm-sec-head">
                <h3 className="fa-mm-sec-title">{t(`faWorkbench:match.sec.${key}`)}</h3>
                <span className="fa-mm-sec-n">{rows.length}</span>
              </div>

              {key === 'excluded' ? (
                <ul className="fa-mm-reasons">
                  {match.excludedSummary.map((entry) => (
                    <li key={entry.reason}>
                      <span>{entry.reason}</span>
                      <b>{entry.count}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="fa-mm-list">
                  {rows.map((candidate) => {
                    const inList = isInList(candidate)
                    const picked = selected.has(candidate.firmId)
                    const canPick = !readOnly && !inList
                    const scoreItems = candidate.breakdown.filter((item) => item.points > 0)
                    return (
                      <div
                        key={candidate.firmId}
                        className={`fa-mm-row${picked ? ' fa-is-picked' : ''}${inList ? ' fa-in-list' : ''}${canPick ? ' fa-is-pickable' : ''}`}
                        onClick={canPick ? (event) => {
                          if ((event.target as HTMLElement).closest('input, button, a, label')) return
                          toggle(candidate.firmId)
                        } : undefined}
                      >
                        <div className="fa-mm-pick">
                          {readOnly ? null : (
                            <FaCheck
                              checked={picked || inList}
                              disabled={inList}
                              aria-label={t('faWorkbench:match.pick', { name: candidate.firmName })}
                              onChange={() => { toggle(candidate.firmId) }}
                            />
                          )}
                        </div>
                        <span className="fa-mm-avatar" aria-hidden="true">{faInitials(candidate.firmName)}</span>
                        <div className="fa-mm-main">
                          <div className="fa-mm-line">
                            <span className="fa-mm-name">{candidate.firmName}</span>
                            {inList ? (
                              <span className="fa-mm-badge fa-mm-badge-in">
                                {t('faWorkbench:match.inList', { status: listStatus(candidate) })}
                              </span>
                            ) : null}
                            {candidate.gaps.map((gap) => (
                              <span key={gap} className="fa-mm-gap">{gap}</span>
                            ))}
                          </div>
                          {scoreItems.length > 0 ? (
                            <div className="fa-mm-factors">
                              {scoreItems.map((item) => (
                                <span key={`${item.factor}-${item.points}`} className="fa-mm-factor" title={item.basis}>
                                  <span>{item.factor}</span>
                                  <b>{item.points}</b>
                                </span>
                              ))}
                            </div>
                          ) : null}
                          {candidate.lastFeedback ? <p className="fa-mm-feedback">{candidate.lastFeedback}</p> : null}
                        </div>
                        <div className="fa-mm-right">
                          <div className={`fa-mm-score${scoreTone(candidate.score)}`}>
                            <strong>{candidate.score}</strong>
                            <span>{t('faWorkbench:match.scoreUnit')}</span>
                          </div>
                          {candidate.contacts.length > 0 ? (
                            <div className="fa-mm-contacts">
                              {candidate.contacts.map((contact) => (
                                <span key={contact.id} className="fa-mm-contact" title={contact.why}>
                                  {contact.name}{contact.title ? ` · ${contact.title}` : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="fa-mm-muted">{t('faWorkbench:match.noContact')}</span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          ))}
        </>
      ) : null}
    </FaDrawer>
  )
}
