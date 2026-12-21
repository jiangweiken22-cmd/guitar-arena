import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { beginSession, findAccount } from '../domain/accounts'
import { createProgress } from '../domain/progress'
import { clearLocalData } from '../lib/db'
import { applyThemeForAccount, saveThemePreference } from '../lib/theme'
import { mockApiFetch } from '../test/mockAuth'
import { AuthGate } from './LoginPage'
import { SettingsPage } from './SettingsPage'
import { OnboardingFlow } from './Onboarding'
import { setSessionUser } from '../lib/api/auth'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

beforeEach(async () => { await clearLocalData(); beginSession('test') })
afterEach(() => cleanup())

it('clears previous inline theme and hides registration when capabilities disable it', async () => {
  saveThemePreference('ken', { kind: 'preset', id: 'frozen' })
  applyThemeForAccount('ken')
  mockApiFetch((path) => path.endsWith('/capabilities') ? json({ selfRegistrationEnabled: false }) : undefined)
  render(<AuthGate onSuccess={vi.fn()} />)
  await screen.findByText('当前暂未开放注册，请联系老师或管理员开通账号。')
  expect(screen.queryByRole('tab', { name: '注册' })).not.toBeInTheDocument()
  expect(document.documentElement.style.getPropertyValue('--ui-accent')).toBe('')
})

it('shows service terms in the shared dialog and records explicit agreement', async () => {
  mockApiFetch((path) => path.endsWith('/capabilities') ? json({ registrationEnabled: true }) : undefined)
  render(<AuthGate onSuccess={vi.fn()} />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: '注册' }))
  await user.click(screen.getByRole('button', { name: '查看服务条款' }))
  const dialog = screen.getByRole('dialog', { name: '服务条款' })
  await user.click(within(dialog).getByRole('button', { name: '同意并继续' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: '同意服务条款' })).toBeChecked()
})

it('renders teacher-only settings without learner panels or learner requests', async () => {
  beginSession('laoshi')
  const learnerRequests = vi.fn()
  mockApiFetch((path) => { learnerRequests(path); return undefined })
  render(<SettingsPage account={findAccount('laoshi')!} roles={['teacher']} progress={createProgress()} syncState="synced" onView={vi.fn()} onLogout={vi.fn()} />)
  expect(screen.getByRole('heading', { name: '我的账户与设置' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '返回老师后台' })).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: '练习目标' })).not.toBeInTheDocument()
  expect(screen.queryByText('我的海报')).not.toBeInTheDocument()
  expect(learnerRequests).not.toHaveBeenCalled()
})

it('uses cloud ledger entries and binds the request to the current username', async () => {
  const ledgerRequest = vi.fn()
  mockApiFetch((path, _method, _body, init) => {
    if (path.endsWith('/point-ledger')) {
      ledgerRequest(init?.headers)
      return json({ entries: [{ type: 'checkin', amount: 37, referenceId: 'cloud-only', createdAt: '2026-12-03T00:00:00Z' }] })
    }
    return undefined
  })
  render(<SettingsPage account={findAccount('test')!} roles={['learner']} progress={createProgress()} syncState="synced" onView={vi.fn()} onLogout={vi.fn()} />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('tab', { name: /账户与偏好设置/ }))
  const ledger = screen.getByRole('region', { name: '云端积分流水' })
  await user.click(within(ledger).getByRole('button', { name: /云端积分流水/ }))
  expect(await within(ledger).findByText('+37')).toBeInTheDocument()
  expect(ledgerRequest).toHaveBeenCalledWith(expect.objectContaining({ 'x-tingxian-expected-user': 'test' }))
})

it('uses the capability default goal only when no cloud learner profile exists', async () => {
  setSessionUser(null)
  mockApiFetch((path) => path.endsWith('/capabilities') ? json({ defaultDailyGoalMinutes: 10 }) : undefined)
  render(<OnboardingFlow account={findAccount('test')!} progress={createProgress()} update={vi.fn()} onDone={vi.fn()} onLogout={vi.fn()} />)
  const button = screen.getByRole('button', { name: '10 分钟' })
  await vi.waitFor(() => expect(button).toHaveClass('selected'))
})

it('keeps learner settings available to a teacher with the learner role', async () => {
  const user = userEvent.setup()
  render(<SettingsPage account={findAccount('test')!} roles={['teacher', 'learner']} progress={createProgress()} syncState="synced" onView={vi.fn()} onLogout={vi.fn()} />)
  expect(screen.queryByRole('tab', { name: /全部总览/ })).not.toBeInTheDocument()
  expect(screen.getByRole('tab', { name: /个人成长与阵营加点/ })).toHaveAttribute('aria-selected', 'true')
  await user.click(screen.getByRole('tab', { name: /账户与偏好设置/ }))
  expect(screen.getByRole('region', { name: '我的收藏' })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: '云端积分流水' })).toBeInTheDocument()
  expect(screen.queryByText('我的海报')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /打开海报工作区/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '教师账户与设置' })).not.toBeInTheDocument()
})
