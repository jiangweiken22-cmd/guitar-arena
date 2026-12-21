import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AdminRewardsPage } from './components/admin/AdminRewardsPage'
import i18n from './i18n'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminUsers: vi.fn(), fetchAdminRewardsLedger: vi.fn(), fetchAdminRewardsChests: vi.fn(),
  fetchAdminRewardsPurchases: vi.fn(), fetchAdminRedemptions: vi.fn(), refundAdminRedemption: vi.fn(),
  transitionAdminRedemption: vi.fn(), fetchAdminRewardsInventory: vi.fn(), compensateAdminPoints: vi.fn(),
}))

async function language(locale: 'zh' | 'en') { await act(async () => { await i18n.changeLanguage(locale) }) }
beforeEach(async () => {
  vi.clearAllMocks()
  vi.mocked(api.fetchAdminUsers).mockResolvedValue([])
  vi.mocked(api.fetchAdminRewardsLedger).mockResolvedValue([])
  vi.mocked(api.fetchAdminRewardsChests).mockResolvedValue([])
  vi.mocked(api.fetchAdminRewardsPurchases).mockResolvedValue([])
  vi.mocked(api.fetchAdminRewardsInventory).mockResolvedValue([])
  vi.mocked(api.fetchAdminRedemptions).mockResolvedValue([{
    id: 'redemption-1', userId: 'learner-1', username: '学员原名', itemId: 'gift-1', name: '礼品原名', points: 123,
    status: 'pending', createdAt: '2026-10-18T01:02:03Z', updatedAt: '2026-10-18T01:02:03Z',
  }])
  await language('zh')
})
afterEach(async () => { cleanup(); await language('zh') })

it('translates reward encouragement and refund action while retaining the selected redemption confirmation', async () => {
  const user = userEvent.setup()
  render(<AdminRewardsPage />)
  const table = await screen.findByRole('table', { name: '兑换记录' })
  await language('en')
  expect(screen.getByText('Nice work')).toBeInTheDocument()
  expect(screen.getByText('You deserve a reward')).toBeInTheDocument()
  expect(screen.getByRole('table', { name: 'Redemption records' })).toBe(table)
  expect(within(table).getByText('礼品原名')).toBeInTheDocument()
  expect(within(table).getByText('学员原名')).toBeInTheDocument()
  await user.click(within(table).getByRole('button', { name: 'Refund', exact: true }))
  const dialog = screen.getByRole('alertdialog', { name: 'Refund: 礼品原名' })
  expect(dialog).toHaveTextContent('This returns 123 points to 学员原名')
  await language('zh')
  expect(screen.getByRole('alertdialog', { name: '退款:礼品原名' })).toBe(dialog)
  expect(within(table).getByRole('button', { name: '退款', exact: true })).toBeInTheDocument()
  expect(dialog).toHaveTextContent('将把这 123 积分退回给 学员原名')
  expect(api.fetchAdminRedemptions).toHaveBeenCalledTimes(1)
  expect(api.refundAdminRedemption).not.toHaveBeenCalled()
})

it('retranslates a transition notice including its status and keeps one pending action across language changes', async () => {
  const user = userEvent.setup()
  let resolve!: (value: Awaited<ReturnType<typeof api.transitionAdminRedemption>>) => void
  vi.mocked(api.transitionAdminRedemption).mockReturnValue(new Promise((done) => { resolve = done }))
  render(<AdminRewardsPage />)
  const table = await screen.findByRole('table', { name: '兑换记录' })
  await user.click(within(table).getByRole('button', { name: '批准' }))
  await language('en')
  expect(within(table).getByRole('button', { name: 'Approve' })).toBeDisabled()
  expect(api.transitionAdminRedemption).toHaveBeenCalledExactlyOnceWith('redemption-1', 'approved')
  expect(api.fetchAdminRedemptions).toHaveBeenCalledTimes(1)
  await act(async () => { resolve({ id: 'redemption-1', status: 'approved' }) })
  expect(screen.getByRole('status')).toHaveTextContent('Redemption “礼品原名” is now Approved.')
  await language('zh')
  expect(screen.getByRole('status')).toHaveTextContent('兑换「礼品原名」已批准。')
  expect(api.transitionAdminRedemption).toHaveBeenCalledTimes(1)
})

it('keeps compensation drafts and re-renders local validation, then preserves interpolated successful compensation', async () => {
  const user = userEvent.setup()
  vi.mocked(api.fetchAdminUsers).mockResolvedValue([{
    id: 'learner-1', username: 'learner-original', displayName: '昵称原名', role: 'learner', roles: ['learner'],
    status: 'active', createdAt: '2026-10-18T01:02:03Z', points: 10, totalSeconds: 0,
  }])
  vi.mocked(api.compensateAdminPoints).mockResolvedValue({ points: 25 })
  render(<AdminRewardsPage />)
  await screen.findByRole('table', { name: '兑换记录' })
  await user.type(screen.getByLabelText('搜索用户'), 'learner')
  await user.click(await screen.findByRole('button', { name: /learner-original/ }))
  const amount = screen.getByLabelText('补偿金额')
  await user.type(amount, '0')
  await user.type(screen.getByLabelText('补偿事由'), '事由原文')
  await user.click(screen.getByRole('button', { name: '补偿积分', exact: true }))
  expect(screen.getByRole('alert')).toHaveTextContent('补偿积分应为不小于 1 的整数')
  await language('en')
  expect(screen.getByRole('alert')).toHaveTextContent('Compensation points must be a whole number of at least 1')
  expect(screen.getByLabelText('Compensation amount')).toHaveValue(0)
  expect(screen.getByLabelText('Compensation reason')).toHaveValue('事由原文')
  await user.clear(screen.getByLabelText('Compensation amount'))
  await user.type(screen.getByLabelText('Compensation amount'), '15')
  await user.click(screen.getByRole('button', { name: 'Compensation points', exact: true }))
  expect(await screen.findByRole('status')).toHaveTextContent('Compensated learner-original with 15 points (25 points total).')
  await language('zh')
  expect(screen.getByRole('status')).toHaveTextContent('已补偿 learner-original 15 积分（当前共 25 分）。')
  expect(api.compensateAdminPoints).toHaveBeenCalledExactlyOnceWith({ userId: 'learner-1', amount: 15, reason: '事由原文' })
})
