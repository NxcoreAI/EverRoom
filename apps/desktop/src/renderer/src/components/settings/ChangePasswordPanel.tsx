/**
 * 改自己的密码：当前密码、新密码、确认新密码。
 * 走主进程的账号通道；成功后其他设备的会话注销，本机继续用。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'

import type { CloudAccountStatus } from '../../../../shared/sources'
import { useLocale } from '@/i18n/LocaleContext'
import './ChangePasswordPanel.css'

export function ChangePasswordPanel(props: {
  /** 必须改密码（管理员设的初始密码）时面板一开始就展开，并且不给收起。 */
  required?: boolean
  onChanged?: (status: CloudAccountStatus) => void
}) {
  const { t } = useLocale()
  const [open, setOpen] = useState(props.required === true)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const currentInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) currentInput.current?.focus()
  }, [open])

  const submit = useCallback(async () => {
    if (!window.nxcore || pending) return
    if (!current || !next) {
      setError(t('surface:settings.changePasswordRequired'))
      return
    }
    if (next !== confirm) {
      setError(t('surface:settings.changePasswordMismatch'))
      return
    }
    setPending(true)
    setError(null)
    try {
      const status = await window.nxcore.account.changePassword({ currentPassword: current, newPassword: next })
      setCurrent('')
      setNext('')
      setConfirm('')
      setDone(true)
      setOpen(false)
      props.onChanged?.(status)
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t('surface:settings.changePasswordSubmit'))
    } finally {
      setPending(false)
    }
  }, [confirm, current, next, pending, props, t])

  if (!open) {
    return (
      <div className="change-password-row">
        <button type="button" className="secondary-button" onClick={() => { setDone(false); setError(null); setOpen(true) }}>
          {t('surface:settings.changePassword')}
        </button>
        {done ? <small className="change-password-done">{t('surface:settings.changePasswordSuccess')}</small> : null}
      </div>
    )
  }

  return (
    <form
      className="change-password-panel"
      aria-label={t('surface:settings.changePassword')}
      onSubmit={(event) => { event.preventDefault(); void submit() }}
    >
      {props.required ? (
        <header className="change-password-required">
          <strong>{t('surface:settings.mustChangePasswordTitle')}</strong>
          <small>{t('surface:settings.mustChangePasswordDescription')}</small>
        </header>
      ) : null}
      <label className="change-password-field">
        <span>{t('surface:settings.changePasswordCurrent')}</span>
        <input
          ref={currentInput}
          type="password"
          name="current-password"
          autoComplete="current-password"
          value={current}
          disabled={pending}
          onChange={(event) => setCurrent(event.target.value)}
        />
      </label>
      <label className="change-password-field">
        <span>{t('surface:settings.changePasswordNew')}</span>
        <input
          type="password"
          name="new-password"
          autoComplete="new-password"
          value={next}
          disabled={pending}
          onChange={(event) => setNext(event.target.value)}
        />
      </label>
      <label className="change-password-field">
        <span>{t('surface:settings.changePasswordConfirm')}</span>
        <input
          type="password"
          name="confirm-password"
          autoComplete="new-password"
          value={confirm}
          disabled={pending}
          onChange={(event) => setConfirm(event.target.value)}
        />
      </label>
      {error ? <p className="change-password-error" role="alert">{error}</p> : null}
      <div className="change-password-actions">
        {props.required ? null : (
          <button
            type="button"
            className="secondary-button"
            disabled={pending}
            onClick={() => { setCurrent(''); setNext(''); setConfirm(''); setError(null); setOpen(false) }}
          >
            {t('surface:agentChat.cancel')}
          </button>
        )}
        <button type="submit" className="primary-button" disabled={pending}>
          {pending ? <LoaderCircle className="spin" aria-hidden="true" /> : null}
          {t('surface:settings.changePasswordSubmit')}
        </button>
      </div>
    </form>
  )
}