import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LoaderCircle, LockKeyhole } from 'lucide-react'

import type { CloudAccountStatus } from '../../../../shared/sources'
import './PasswordLoginPanel.css'

/** 账号密码登录面板：邮箱 + 密码，登录后与其他登录方式走同一条会话流程（含设备准入）。
 *  失败时只显示服务端给出的原因（密码错误、账号停用、团队没有套餐等），不区分账号是否存在。 */
export function PasswordLoginPanel(props: {
  onAccountChanged: (status: CloudAccountStatus) => void
  /** 登录成功（含设备替换后）回调；gate 场景用于拉取 runtime config 并放行。 */
  onLoginSucceeded?: () => void
  /** 入口按钮禁用（父级正忙于其他登录流程时）。 */
  entryDisabled?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const unmounted = useRef(false)
  const emailInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    unmounted.current = false
    return () => { unmounted.current = true }
  }, [])

  // 打开表单后把焦点放到邮箱输入框，键盘用户不用再找一次。
  useEffect(() => {
    if (open) emailInput.current?.focus()
  }, [open])

  const submit = useCallback(async () => {
    if (!window.nxcore || pending) return
    const email = identifier.trim()
    if (!email || !password) {
      setError(t('surface:passwordLogin.required'))
      return
    }
    setPending(true)
    setError(null)
    try {
      const status = await window.nxcore.account.login({ identifier: email, password })
      if (unmounted.current) return
      props.onAccountChanged(status)
      /* 设备数已满：主进程保存了准入挑战，等父级弹出设备选择后走替换设备再登录。 */
      if (status.admission) {
        const admission = new Error(t('surface:passwordLogin.deviceLimit'))
        admission.name = 'DEVICE_ADMISSION_REQUIRED'
        throw admission
      }
      props.onLoginSucceeded?.()
      setPassword('')
      setOpen(false)
    } catch (cause) {
      if (unmounted.current) return
      if (cause instanceof Error && cause.name === 'DEVICE_ADMISSION_REQUIRED') {
        /* 交给父级的设备准入弹窗；面板收起，避免和弹窗叠在一起。 */
        setPassword('')
        setOpen(false)
        return
      }
      setError(cause instanceof Error && cause.message ? cause.message : t('surface:passwordLogin.failed'))
    } finally {
      if (!unmounted.current) setPending(false)
    }
  }, [identifier, password, pending, props, t])

  if (!open) {
    return (
      <>
        <div className="password-login-divider" aria-hidden="true"><span>{t('surface:passwordLogin.orDivider')}</span></div>
        <button
          className="password-login-entry-button"
          type="button"
          disabled={props.entryDisabled}
          onClick={() => { setError(null); setOpen(true) }}
        >
          <LockKeyhole aria-hidden="true" />
          {t('surface:passwordLogin.signInWithPassword')}
        </button>
      </>
    )
  }

  return (
    <form
      className="password-login-panel"
      onSubmit={(event) => { event.preventDefault(); void submit() }}
      aria-label={t('surface:passwordLogin.signInWithPassword')}
    >
      <label className="password-login-field">
        <span>{t('surface:passwordLogin.emailLabel')}</span>
        <input
          ref={emailInput}
          type="email"
          name="username"
          autoComplete="username"
          inputMode="email"
          spellCheck={false}
          autoCapitalize="off"
          value={identifier}
          disabled={pending}
          onChange={(event) => setIdentifier(event.target.value)}
        />
      </label>
      <label className="password-login-field">
        <span>{t('surface:passwordLogin.passwordLabel')}</span>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          disabled={pending}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      {error ? <p className="password-login-error" role="alert">{error}</p> : null}
      <div className="password-login-actions">
        <button
          className="password-login-cancel"
          type="button"
          disabled={pending}
          onClick={() => { setPassword(''); setError(null); setOpen(false) }}
        >
          {t('surface:passwordLogin.cancel')}
        </button>
        <button className="password-login-submit" type="submit" disabled={pending || props.entryDisabled}>
          {pending ? <LoaderCircle className="spin" aria-hidden="true" /> : null}
          {pending ? t('surface:passwordLogin.signingIn') : t('surface:passwordLogin.submit')}
        </button>
      </div>
    </form>
  )
}