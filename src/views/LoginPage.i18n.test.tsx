import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthGate, MigrationPrompt } from './LoginPage'
import i18n from '../i18n'
import * as auth from '../lib/api/auth'
import * as migration from '../lib/migration'
import { ApiError } from '../lib/api/client'

vi.mock('../lib/api/auth', async (original) => ({
  ...await original<typeof import('../lib/api/auth')>(), login: vi.fn(), register: vi.fn(),
}))
vi.mock('../lib/migration', async (original) => ({
  ...await original<typeof import('../lib/migration')>(), migrateLocalDataToCloud: vi.fn(),
}))
vi.mock('./shared', async (original) => ({
  ...await original<typeof import('./shared')>(), migrateLegacyDataIfNeeded: vi.fn().mockResolvedValue(undefined),
}))
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
async function language(locale: 'zh' | 'en') { await act(async () => { await i18n.changeLanguage(locale) }) }
beforeEach(async () => { vi.clearAllMocks(); localStorage.clear(); await language('zh') })
afterEach(async () => { cleanup(); await language('zh') })

describe('Public authentication languages', () => {
  it('offers an accessible language switch and retains login drafts, password visibility and a pending request', async () => {
    const user = userEvent.setup()
    const pending = deferred<auth.SessionUser>()
    vi.mocked(auth.login).mockReturnValue(pending.promise)
    const onSuccess = vi.fn()
    render(<AuthGate onSuccess={onSuccess} />)
    await user.type(screen.getByLabelText('用户名'), 'learner_name')
    await user.type(screen.getByLabelText('密码'), 'Pass123!')
    await user.click(screen.getByRole('button', { name: '显示密码' }))
    const languages = screen.getByRole('group', { name: '显示语言' })
    await user.click(within(languages).getByRole('button', { name: 'English' }))
    expect(screen.getByRole('heading', { name: 'Lianjita' })).toBeInTheDocument()
    expect(document.querySelector('.login-brand-mark img')).toHaveAttribute('src', './brand-mark.png')
    expect(screen.getByLabelText('Username')).toHaveValue('learner_name')
    expect(screen.getByLabelText('Password')).toHaveValue('Pass123!')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')
    expect(screen.getByRole('link', { name: 'Admin sign-in' })).toHaveAttribute('href', '/admin/login')
    expect(screen.getByRole('img', { name: 'Pangda character artwork' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sign in', exact: true }))
    expect(screen.getByRole('button', { name: 'Signing in…' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByRole('button', { name: '登录中…' })).toBeDisabled()
    expect(screen.getByLabelText('用户名')).toHaveValue('learner_name')
    expect(auth.login).toHaveBeenCalledExactlyOnceWith('learner_name', 'Pass123!')
    await act(async () => { pending.reject(new TypeError('Failed to fetch')) })
    expect(screen.getByRole('alert')).toHaveTextContent('现在连不上服务器，请检查网络后再试。')
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Cannot reach the server. Check your connection and try again.')
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('retains registration drafts and terms through locale changes and pending review, preserving the account name', async () => {
    const user = userEvent.setup()
    const pending = deferred<auth.RegistrationResult>()
    vi.mocked(auth.register).mockReturnValue(pending.promise)
    const onSuccess = vi.fn()
    render(<AuthGate onSuccess={onSuccess} />)
    await user.click(screen.getByRole('button', { name: '注册新账号' }))
    await user.type(screen.getByLabelText('注册用户名'), 'waiting_user')
    await user.type(screen.getByLabelText('昵称'), '学员原名')
    await user.type(screen.getByLabelText('注册密码'), 'Strong123!')
    await user.click(screen.getByLabelText('同意服务条款'))
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByLabelText('Registration username')).toHaveValue('waiting_user')
    expect(screen.getByLabelText('Display name')).toHaveValue('学员原名')
    expect(screen.getByLabelText('Registration password')).toHaveValue('Strong123!')
    expect(screen.getByLabelText('Agree to the terms of service')).toBeChecked()
    expect(screen.getByRole('status')).toHaveTextContent('Password strength: Strong')
    await user.click(screen.getByRole('button', { name: 'Submit registration' }))
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByRole('button', { name: '提交中…' })).toBeDisabled()
    expect(auth.register).toHaveBeenCalledExactlyOnceWith('waiting_user', 'Strong123!', '学员原名')
    await act(async () => { pending.resolve({ kind: 'pending', username: 'waiting_user', displayName: '学员原名', message: '服务端审核说明' }) })
    expect(screen.getByRole('heading', { name: '注册申请已提交' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('heading', { name: 'Registration submitted' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Account waiting_user is awaiting review.')
    expect(onSuccess).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Back to sign-in' }))
    expect(screen.getByLabelText('Username')).toHaveValue('waiting_user')
    expect(screen.getByLabelText('Password')).toHaveValue('')
  })

  it('retains unknown server errors verbatim and localizes demo labels without changing the supplied username or password', async () => {
    const user = userEvent.setup()
    vi.mocked(auth.login).mockRejectedValue(new ApiError(401, '服务端原始错误：账号暂不可用'))
    render(<AuthGate onSuccess={vi.fn()} />)
    await user.type(screen.getByLabelText('密码'), 'keep-password')
    await user.click(screen.getByRole('button', { name: 'English' }))
    await user.click(screen.getByRole('button', { name: 'Teacher demo account: laoshi; character: Momo' }))
    expect(screen.getByLabelText('Username')).toHaveValue('laoshi')
    expect(screen.getByLabelText('Password')).toHaveValue('keep-password')
    await user.click(screen.getByRole('button', { name: 'Sign in', exact: true }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务端原始错误：账号暂不可用')
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByRole('alert')).toHaveTextContent('服务端原始错误：账号暂不可用')
  })

  it('keeps migration running across locale changes, localizes failures and retries, then shows the same result counts', async () => {
    const user = userEvent.setup()
    const first = deferred<migration.MigrationSummary>()
    const second = deferred<migration.MigrationSummary>()
    vi.mocked(migration.migrateLocalDataToCloud).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const onClose = vi.fn()
    render(<MigrationPrompt username="原始账号" onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('dialog', { name: 'Sync local data' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sync to the cloud' }))
    expect(screen.getByRole('status')).toHaveTextContent('Syncing, please wait…')
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByRole('status')).toHaveTextContent('正在同步，请稍等…')
    expect(migration.migrateLocalDataToCloud).toHaveBeenCalledExactlyOnceWith('原始账号')
    await act(async () => { first.resolve({ scores: 1, sessions: 2, checkIns: 1, failed: 2 }) })
    expect(screen.getByRole('alert')).toHaveTextContent('有 2 条记录没能同步成功')
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('alert')).toHaveTextContent('2 records could not be synced.')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await act(async () => { second.resolve({ scores: 3, sessions: 2, checkIns: 4, failed: 0 }) })
    expect(screen.getByRole('status')).toHaveTextContent('3 scores and 6 practice records')
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(screen.getByRole('status')).toHaveTextContent('曲谱 3 首、练习记录 6 条')
    await user.click(screen.getByRole('button', { name: '开始今天的练习' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(migration.migrateLocalDataToCloud).toHaveBeenCalledTimes(2)
  })
})
