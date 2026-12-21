/**
 * P4c 敏感操作重认证守卫(规格 §4.5 第 4 条)。
 * 用法:`const { guardReauth, reauthDialog } = useReauthGuard()`,页面渲染 reauthDialog,
 * 敏感 mutation 包一层 `guardReauth(() => …)`:
 * - 正常结果原样返回;
 * - 被 403 reauth-required 拦截 → 弹密码复验框;复验成功自动重试一次;
 * - 用户取消 → 返回 null(调用方据此静默收尾,不报错);
 * - 其他错误原样抛出,由页面既有错误口径展示。
 */

import React, { useCallback, useState } from 'react'

import { ApiError } from '../../lib/api/client'
import { isAdminReauthError } from '../../lib/api/admin'
import { reauth } from '../../lib/api/auth'
import { AdminDialog, AdminDialogActions, useAdminShellText } from './shared'

type Pending = {
  action: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

function ReauthDialog({ busy, error, onSubmit, onCancel }: {
  busy: boolean
  error: string
  onSubmit: (password: string) => void
  onCancel: () => void
}) {
  const text = useAdminShellText()
  const [password, setPassword] = useState('')
  return <AdminDialog title={text('需要重新验证密码')} onClose={onCancel}>
    <p>{text('这是敏感操作，请输入当前登录账号的密码继续。验证通过后 5 分钟内无需重复验证。')}</p>
    <label className="admin-field">{text('当前密码')}
      <input type="password" autoComplete="current-password" value={password} autoFocus
        onChange={(event) => setPassword(event.target.value)} />
    </label>
    {error && <p className="notice notice-error" role="alert">{text(error)}</p>}
    <AdminDialogActions confirmLabel={text('验证并继续')} busy={busy} confirmDisabled={!password}
      onCancel={onCancel} onConfirm={() => onSubmit(password)} />
  </AdminDialog>
}

export function useReauthGuard() {
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const guardReauth = useCallback(async <T,>(action: () => Promise<T>): Promise<T | null> => {
    try {
      return await action()
    } catch (cause) {
      if (!isAdminReauthError(cause)) throw cause
      return new Promise<T | null>((resolve, reject) => {
        setError('')
        setPending({
          action: action as () => Promise<unknown>,
          resolve: resolve as (value: unknown) => void,
          reject,
        })
      })
    }
  }, [])

  const cancel = useCallback(() => {
    if (!pending) return
    pending.resolve(null)
    setPending(null)
  }, [pending])

  const submit = useCallback(async (password: string) => {
    if (!pending) return
    setBusy(true)
    setError('')
    try {
      await reauth(password)
    } catch (cause) {
      setBusy(false)
      // 密码错误:留在弹窗里提示;其他异常(断网等)也按文案提示,不吞掉
      setError(cause instanceof ApiError && cause.status === 401 ? '密码不正确' : '验证失败，请稍后再试。')
      return
    }
    try {
      const result = await pending.action()
      pending.resolve(result)
    } catch (cause) {
      // 重试失败(如版本冲突、参数校验):抛回调用方既有错误口径
      pending.reject(cause)
    } finally {
      setPending(null)
      setBusy(false)
    }
  }, [pending])

  const reauthDialog = pending
    ? <ReauthDialog busy={busy} error={error} onSubmit={(password) => void submit(password)} onCancel={cancel} />
    : null
  return { guardReauth, reauthDialog }
}
