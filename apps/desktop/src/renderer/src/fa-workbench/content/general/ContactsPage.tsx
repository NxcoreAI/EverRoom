/**
 * 总助手“通讯录”页：只读的团队名单。一行一个人：头像、姓名、职级和英文名，右边是入职日期。
 * 邀请、改资料、改角色、标记离职都在管理端，这里一个都不放。
 *
 * 线上版这一页还有手机号和角色，离职的人只给超级管理员看。本地数据底座的同事表里没有手机号、角色和离职时间，
 * 应用里也没有同事的详情页，所以这里不画这几样，姓名也不能点。等表补上再接。
 */
import { useLocale } from '@/i18n/LocaleContext'
import type { FaProfile } from '../../../../../shared/fa-data'
import type { FaLibraryRows } from '../FaLibrary'
import { FaGram } from '../../avatar'
import { FaEmpty, FaLabel } from '../../primitives'
import { FaGeneralBody } from './FaGeneralBody'
import { faMeId } from './who'

/** 自己最前，其余按入职先后。没填入职日期的排在后面。 */
export function teammatesOf(profiles: readonly FaProfile[], me: string | null): FaProfile[] {
  const joined = (profile: FaProfile): number => {
    const time = profile.joined_at ? new Date(`${profile.joined_at}T12:00:00`).getTime() : Number.NaN
    return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time
  }
  return [...profiles].sort((a, b) => {
    if (a.id === me) return b.id === me ? 0 : -1
    if (b.id === me) return 1
    return joined(a) - joined(b) || a.chinese_name.localeCompare(b.chinese_name, 'zh') || (a.id < b.id ? -1 : 1)
  })
}

function ContactsList({ rows }: { rows: FaLibraryRows }) {
  const { t } = useLocale()
  const me = faMeId(rows)
  const mates = teammatesOf(rows.profiles, me)
  return (
    <section className="fa-sec fa-g-sec">
      <FaLabel count={mates.length}>{t('faWorkbench:g.dir.team')}</FaLabel>
      {mates.length
        ? (
          <div className="fa-sheet fa-g-list">
            {mates.map((profile) => {
              const who = profile.chinese_name || profile.english_name || '—'
              const sub = [profile.title, profile.english_name].filter(Boolean).join(' · ')
              return (
                <div key={profile.id} className="fa-g-row fa-g-contacts-row" data-fa-profile={profile.id}>
                  <span className="fa-g-contacts-open">
                    <FaGram name={who} />
                    <span className="fa-g-contacts-text">
                      <span className="fa-g-row-title">
                        {who}
                        {profile.id === me ? <> <span className="fa-g-contacts-me">{t('faWorkbench:act.me')}</span></> : null}
                      </span>
                      {sub ? <span className="fa-g-row-sub">{sub}</span> : null}
                    </span>
                  </span>
                  <span className="fa-g-row-side fa-g-contacts-side">
                    {profile.joined_at ? <span className="fa-g-contacts-joined">{t('faWorkbench:g.dir.joined', { date: profile.joined_at })}</span> : null}
                  </span>
                </div>
              )
            })}
          </div>
        )
        : <FaEmpty>{t('faWorkbench:g.dir.empty')}</FaEmpty>}
    </section>
  )
}

export function ContactsPage() {
  return <FaGeneralBody>{(rows) => <ContactsList rows={rows} />}</FaGeneralBody>
}
