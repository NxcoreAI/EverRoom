import { Lock } from 'lucide-react'
import type { FaDataOwnership } from '../../../../shared/sources'
import { useLocale } from '@/i18n/LocaleContext'
import { useAccount } from '@/state/AccountContext'
import { useFaOwnership } from './FaOwnershipContext'
import './ownership.css'

/**
 * 内容区的锁屏：本机数据被账号归属规则锁住时，整区换成这一页。
 *
 * 两种情况：
 * - 没登录：登录后这份数据归你，登录即可用。
 * - 登的是别的账号：数据属于另一个账号。换回那个账号；那份数据确实不要了，就到设置页的数据管理
 *   里删除本机数据，再用现在的账号重新开始。
 */
export function FaOwnershipGate({
  ownership,
  onOpenSettings,
}: {
  ownership: FaDataOwnership
  onOpenSettings: () => void
}) {
  const { t } = useLocale()
  const { account } = useAccount()
  const { refresh } = useFaOwnership()
  // 登录成功以后重新读归属：登录回来的账号就是数据的主人，锁会自己打开。
  const login = async (): Promise<void> => {
    try {
      await window.nxcore?.account.loginWithOidc('apple')
      await refresh()
    } catch {
      // 取消或失败：留在锁屏页，设置页里也能登录。
    }
  }
  const loginRequired = ownership.state === 'login-required' && !account?.authenticated
  return (
    <div className="fa-wb fa-ownership-gate">
      <main className="fa-main fa-ownership-main">
        <section className="fa-ownership-card" aria-live="polite">
          <span className="fa-ownership-icon"><Lock aria-hidden="true" strokeWidth={1.6} /></span>
          <h1>{t(loginRequired ? 'faWorkbench:ownership.loginRequiredTitle' : 'faWorkbench:ownership.otherAccountTitle')}</h1>
          <p>{t(loginRequired ? 'faWorkbench:ownership.loginRequiredBody' : 'faWorkbench:ownership.otherAccountBody')}</p>
          <div className="fa-ownership-actions">
            <button
              type="button"
              className="fa-ownership-button"
              onClick={() => { void login() }}
            >
              {t('surface:settings.signInWithApple')}
            </button>
            <button
              type="button"
              className="fa-ownership-button fa-ownership-button-quiet"
              onClick={onOpenSettings}
            >
              {t('faWorkbench:ownership.openSettings')}
            </button>
          </div>
        </section>
      </main>
    </div>
  )
}

/** 归属状态里“要不要锁”的判断：不能用了就锁。没拿到状态时由调用方决定（通常先等结果）。 */
export function isLockedOwnership(ownership: FaDataOwnership | null): ownership is FaDataOwnership {
  return ownership !== null && !ownership.canUse
}
