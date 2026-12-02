import { Lock } from 'lucide-react'
import { useState } from 'react'
import type { FaDataOwnership } from '../../../../shared/sources'
import { useLocale } from '@/i18n/LocaleContext'
import { useAccount } from '@/state/AccountContext'
import { useFaOwnership } from './FaOwnershipContext'
import './ownership.css'

/**
 * 内容区的锁屏：本机数据被账号归属规则锁住时，整区换成这一页。
 *
 * 三种情况：
 * - 没登录：登录后可以打开数据。
 * - 登的是别的账号：数据属于另一个账号。换回那个账号；那份数据确实不要了，就到设置页的数据管理
 *   里删除本机数据，再用现在的账号重新开始。
 * - 有数据、还没记归属（老版本升上来）：确认这份数据归当前账号，确认以后才能用。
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
  const [claiming, setClaiming] = useState(false)
  const [claimError, setClaimError] = useState<string | null>(null)
  // 登录成功以后重新读归属：登录回来的账号就是数据的主人，锁会自己打开。
  const login = async (): Promise<void> => {
    try {
      await window.nxcore?.account.loginWithOidc('apple')
      await refresh()
    } catch {
      // 取消或失败：留在锁屏页，设置页里也能登录。
    }
  }
  // 显式认领：只给和这份数据对得上的账号，网关再验一次。
  const claim = async (): Promise<void> => {
    const userId = account?.user?.id
    if (!userId || !window.nxcore?.faSync) return
    setClaiming(true)
    setClaimError(null)
    try {
      await window.nxcore.faSync.claimOwnership(userId)
      await refresh()
    } catch (error) {
      setClaimError(error instanceof Error ? error.message : t('faWorkbench:ownership.claimFailed'))
    } finally {
      setClaiming(false)
    }
  }
  const loginRequired = ownership.state === 'login-required' && !account?.authenticated
  const unclaimed = ownership.state === 'unclaimed'
  const title = loginRequired ? 'faWorkbench:ownership.loginRequiredTitle'
    : unclaimed ? 'faWorkbench:ownership.unclaimedTitle'
      : 'faWorkbench:ownership.otherAccountTitle'
  const body = loginRequired ? 'faWorkbench:ownership.loginRequiredBody'
    : unclaimed ? 'faWorkbench:ownership.unclaimedBody'
      : 'faWorkbench:ownership.otherAccountBody'
  return (
    <div className="fa-wb fa-ownership-gate">
      <main className="fa-main fa-ownership-main">
        <section className="fa-ownership-card" aria-live="polite">
          <span className="fa-ownership-icon"><Lock aria-hidden="true" strokeWidth={1.6} /></span>
          <h1>{t(title)}</h1>
          <p>{t(body)}</p>
          <div className="fa-ownership-actions">
            {unclaimed ? (
              <button
                type="button"
                className="fa-ownership-button"
                disabled={claiming || !account?.authenticated}
                onClick={() => { void claim() }}
              >
                {t('faWorkbench:ownership.claimAction')}
              </button>
            ) : (
              <button
                type="button"
                className="fa-ownership-button"
                onClick={() => { void login() }}
              >
                {t('surface:settings.signInWithApple')}
              </button>
            )}
            <button
              type="button"
              className="fa-ownership-button fa-ownership-button-quiet"
              onClick={onOpenSettings}
            >
              {t('faWorkbench:ownership.openSettings')}
            </button>
          </div>
          {claimError ? <small className="fa-ownership-error" role="alert">{claimError}</small> : null}
        </section>
      </main>
    </div>
  )
}

/** 归属状态里“要不要锁”的判断：不能用了就锁。没拿到状态时由调用方决定（通常先等结果）。 */
export function isLockedOwnership(ownership: FaDataOwnership | null): ownership is FaDataOwnership {
  return ownership !== null && !ownership.canUse
}
