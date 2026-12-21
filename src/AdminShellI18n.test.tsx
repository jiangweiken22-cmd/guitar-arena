import React, { useState } from 'react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { AdminNotice, RoleBadge, StatusBadge, fmtDurationMs, fmtMinutes, fmtUptime, useAdminShellText } from './components/admin/shared'
import { useReauthGuard } from './components/admin/useReauthGuard'
import { beginSession } from './domain/accounts'
import i18n from './i18n'
import { ApiError } from './lib/api/client'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import { createMockPracticeServer } from './test/mockPracticeServer'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(value: 'en' | 'zh') {
  await act(async () => { await i18n.changeLanguage(value) })
}
const needsReauth = () => new ApiError(403, '这个操作需要重新验证密码', { code: 'reauth-required' })

function GuardHarness({ action }: { action: () => Promise<string> }) {
  const { guardReauth, reauthDialog } = useReauthGuard()
  const [result, setResult] = useState('waiting')
  return <><button onClick={() => { void guardReauth(action).then((value) => setResult(value ?? 'cancelled')) }}>Run protected action</button>
    <output data-testid="guard-result">{result}</output>{reauthDialog}</>
}

describe('后台壳与密码复验中英文', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    await i18n.changeLanguage('zh')
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('登录错误随语言切换，用户名密码保留，切换不重发登录或身份检查', async () => {
    const calls: string[] = []
    mockApiFetch((path) => { calls.push(path); return undefined })
    window.history.replaceState(null, '', '/admin/users')
    render(<AdminApp />)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: '练吉他 · 管理登录' })
    await user.type(screen.getByLabelText('管理用户名'), 'admin')
    await user.type(screen.getByLabelText('管理密码'), 'wrong-pass')
    await user.click(screen.getByRole('button', { name: '登录后台' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码不对')
    await user.selectOptions(screen.getByLabelText('后台显示语言'), 'en')
    expect(screen.getByRole('heading', { name: 'Lianjita · Admin sign-in' })).toBeInTheDocument()
    expect(screen.getByLabelText('Admin username')).toHaveValue('admin')
    expect(screen.getByLabelText('Admin password')).toHaveValue('wrong-pass')
    expect(screen.getByRole('alert')).toHaveTextContent('The username or password is incorrect. Please try again.')
    expect(calls.filter((path) => path.endsWith('/me'))).toHaveLength(1)
    expect(calls.filter((path) => path.endsWith('/auth/login'))).toHaveLength(1)
    expect(window.location.pathname).toBe('/admin/users')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('用户名或密码不对')
  })

  it('进行中的登录保留 busy、密码和原路由，不随语言切换重发', async () => {
    const pending = deferred<Response>()
    let loginCount = 0
    mockApiFetch((path) => {
      if (path.endsWith('/auth/login')) { loginCount += 1; return pending.promise }
      return undefined
    })
    window.history.replaceState(null, '', '/admin/login')
    render(<AdminApp />)
    const user = userEvent.setup()
    await screen.findByLabelText('管理用户名')
    await user.type(screen.getByLabelText('管理用户名'), 'admin')
    await user.type(screen.getByLabelText('管理密码'), 'admin')
    await user.click(screen.getByRole('button', { name: '登录后台' }))
    await language('en')
    expect(screen.getByRole('button', { name: 'Signing in…' })).toBeDisabled()
    expect(screen.getByLabelText('Admin password')).toHaveValue('admin')
    expect(window.location.pathname).toBe('/admin/login')
    await act(async () => { pending.resolve(new Response(JSON.stringify({ error: '服务器原文 XYZ' }), { status: 503 })) })
    expect(await screen.findByRole('alert')).toHaveTextContent('服务器原文 XYZ')
    expect(loginCount).toBe(1)
  })

  it('导航支持双语搜索，保留抽屉、搜索和退出确认，切换不请求或退出', async () => {
    const server = createMockPracticeServer()
    const pendingLogout = deferred<Response>()
    const authCalls: string[] = []
    mockApiFetch((path, method, body, init) => {
      if (path.endsWith('/me') || path.endsWith('/auth/logout')) authCalls.push(path)
      if (path.endsWith('/auth/logout')) return pendingLogout.promise
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.replaceState(null, '', '/admin/overview')
    render(<AdminApp />)
    const user = userEvent.setup()
    const sidebar = await screen.findByRole('complementary', { name: '后台栏目' })
    await screen.findByRole('heading', { name: '系统概览与待处理事项' })
    await user.type(screen.getByLabelText('搜索后台栏目'), 'REWARDS')
    expect(within(sidebar).getByRole('button', { name: '奖励' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '更多' }))
    await user.click(within(sidebar).getByRole('button', { name: '退出登录' }))
    const count = server.calls.length
    await language('en')
    expect(screen.getByLabelText('Search admin sections')).toHaveValue('REWARDS')
    expect(sidebar).toHaveClass('open')
    expect(within(sidebar).getByRole('button', { name: 'Rewards' })).toBeInTheDocument()
    const dialog = screen.getByRole('alertdialog', { name: 'Sign out of admin' })
    expect(dialog).toHaveTextContent('including the learner app')
    expect(server.calls).toHaveLength(count)
    expect(authCalls.filter((path) => path.endsWith('/me'))).toHaveLength(1)
    expect(authCalls.some((path) => path.endsWith('/auth/logout'))).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await user.clear(screen.getByLabelText('Search admin sections'))
    await user.type(screen.getByLabelText('Search admin sections'), '奖励')
    expect(within(sidebar).getByRole('button', { name: 'Rewards' })).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Search admin sections'))
    expect(within(sidebar).getAllByRole('button').filter((button) => button.classList.contains('admin-shell-nav-item'))).toHaveLength(16)
    await user.click(within(sidebar).getByRole('button', { name: 'Sign out' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirm sign-out' }))
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Processing…' })).toBeDisabled()
    await language('zh')
    expect(within(screen.getByRole('alertdialog', { name: '退出管理后台登录' })).getByRole('button', { name: '处理中…' })).toBeDisabled()
    expect(authCalls.filter((path) => path.endsWith('/auth/logout'))).toHaveLength(1)
    await act(async () => { pendingLogout.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })) })
    await screen.findByRole('heading', { name: '练吉他 · 管理登录' })
    expect(authCalls.filter((path) => path.endsWith('/auth/logout'))).toHaveLength(1)
  })

  it('无权限与离线入口可切语言，切换不重试身份校验', async () => {
    beginSession('test')
    window.history.replaceState(null, '', '/admin/overview')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '没有管理权限' })
    await language('en')
    expect(screen.getByRole('heading', { name: 'Admin access required' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in with an admin account' })).toHaveAttribute('href', '/admin/login')
    cleanup()
    let meCount = 0
    mockApiFetch((path) => {
      if (path.endsWith('/me')) { meCount += 1; return Promise.reject(new TypeError('offline')) }
      return undefined
    })
    render(<AdminApp />)
    await screen.findByRole('heading', { name: 'Cannot connect to the server' })
    await language('zh')
    expect(screen.getByRole('heading', { name: '暂时连不上服务器' })).toBeInTheDocument()
    expect(meCount).toBe(1)
  })

  it('共享状态、角色和时间格式随语言刷新，未知返回文本原样显示', async () => {
    function Shared() {
      useAdminShellText()
      return <><RoleBadge role="teacher" /><StatusBadge status="pending" label="待审核" /><StatusBadge status="custom-status" />
        <p>{fmtMinutes(75)} / {fmtUptime(90061)} / {fmtDurationMs(1250)}</p>
        <AdminNotice notice="操作失败，请稍后再试。" error="服务端原文 XYZ" /></>
    }
    render(<Shared />)
    expect(screen.getByText('老师')).toBeInTheDocument()
    expect(screen.getByText('1 小时 15 分钟 / 1 天 1 小时 / 1.3 秒')).toBeInTheDocument()
    await language('en')
    expect(screen.getByText('Teacher')).toBeInTheDocument()
    expect(screen.getByText('Awaiting review')).toBeInTheDocument()
    expect(screen.getByText('custom-status')).toBeInTheDocument()
    expect(screen.getByText('1 hr 15 min / 1 d 1 hr / 1.3 sec')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('The operation failed. Please try again later.')
    expect(screen.getByRole('alert')).toHaveTextContent('服务端原文 XYZ')
    expect(fmtMinutes(0)).toBe('0 min')
    expect(fmtUptime(3660)).toBe('1 hr 1 min')
    expect(fmtDurationMs(null)).toBe('—')
  })

  it('密码复验切语言保留密码与待重试操作，错误随语言切换，验证成功只重试一次', async () => {
    beginSession('admin')
    const action = vi.fn<() => Promise<string>>().mockRejectedValueOnce(needsReauth()).mockResolvedValue('done')
    const reauthBodies: Record<string, unknown>[] = []
    mockApiFetch((path, _method, body) => { if (path.endsWith('/auth/reauth')) reauthBodies.push(body); return undefined })
    render(<GuardHarness action={action} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Run protected action' }))
    await user.type(await screen.findByLabelText('当前密码'), 'wrong-pass')
    await language('en')
    expect(screen.getByRole('dialog', { name: 'Verify your password again' })).toBeInTheDocument()
    expect(screen.getByLabelText('Current password')).toHaveValue('wrong-pass')
    expect(action).toHaveBeenCalledTimes(1)
    expect(reauthBodies).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Verify and continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect password')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('密码不正确')
    expect(screen.getByLabelText('当前密码')).toHaveValue('wrong-pass')
    await user.clear(screen.getByLabelText('当前密码'))
    await user.type(screen.getByLabelText('当前密码'), 'admin')
    await user.click(screen.getByRole('button', { name: '验证并继续' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('guard-result')).toHaveTextContent('done')
    expect(action).toHaveBeenCalledTimes(2)
    expect(reauthBodies).toEqual([{ password: 'wrong-pass' }, { password: 'admin' }])
  })

  it('进行中的复验不因切语言重复提交，取消仍结束同一个待验证操作', async () => {
    const pending = deferred<Response>()
    let reauthCount = 0
    mockApiFetch((path) => { if (path.endsWith('/auth/reauth')) { reauthCount += 1; return pending.promise }; return undefined })
    const action = vi.fn<() => Promise<string>>().mockRejectedValueOnce(needsReauth()).mockResolvedValue('done')
    render(<GuardHarness action={action} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Run protected action' }))
    await user.type(await screen.findByLabelText('当前密码'), 'admin')
    await user.click(screen.getByRole('button', { name: '验证并继续' }))
    await language('en')
    expect(screen.getByRole('button', { name: 'Processing…' })).toBeDisabled()
    expect(screen.getByLabelText('Current password')).toHaveValue('admin')
    expect(reauthCount).toBe(1)
    expect(action).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })) })
    await waitFor(() => expect(screen.getByTestId('guard-result')).toHaveTextContent('done'))
    expect(action).toHaveBeenCalledTimes(2)
    cleanup()
    const cancelled = vi.fn<() => Promise<string>>().mockRejectedValue(needsReauth())
    render(<GuardHarness action={cancelled} />)
    await user.click(screen.getByRole('button', { name: 'Run protected action' }))
    await screen.findByRole('dialog')
    await language('zh')
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByTestId('guard-result')).toHaveTextContent('cancelled')
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(reauthCount).toBe(1)
  })
})
