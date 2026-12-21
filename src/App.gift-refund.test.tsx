import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const giftsMock = vi.hoisted(() => ({ redeemGift: vi.fn(), loadMyRedemptions: vi.fn() }))

vi.mock('./domain/gifts', async (importOriginal) => ({
  ...await importOriginal<typeof import('./domain/gifts')>(),
  redeemGift: giftsMock.redeemGift,
  loadMyRedemptions: giftsMock.loadMyRedemptions,
}))

import App from './App'
import { beginSession } from './domain/accounts'
import { createProgress } from './domain/progress'
import { clearLocalData, getRecord, putRecord } from './lib/db'
import { loadMyPointLedger } from './lib/points/ledger'
import { seedCurrentScoreForTest } from './test/seedScore'

/* 礼品兑换由服务端事务扣分；失败不改本地余额，成功只镜像服务端返回余额。 */
describe('老师礼品兑换服务端余额', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    await seedCurrentScoreForTest()
    await putRecord('progress', { id: 'current', ...createProgress(), points: 500 })
    giftsMock.redeemGift.mockReset()
    giftsMock.loadMyRedemptions.mockResolvedValue([])
  })

  afterEach(() => cleanup())

  async function openShopAndRedeem(user: ReturnType<typeof userEvent.setup>) {
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
    await user.click(await screen.findByRole('button', { name: '老师礼品' }))
    await user.click(await screen.findByRole('button', { name: '120 积分兑换' }))
  }

  it('兑换失败时积分不减少,也不写扣分流水', async () => {
    giftsMock.redeemGift.mockRejectedValue(new Error('network'))
    const user = userEvent.setup()
    await openShopAndRedeem(user)

    expect(await screen.findByText('兑换没有成功，请再试一次。')).toHaveAttribute('role', 'status')
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(500)
    expect((await loadMyPointLedger()).filter((entry) => entry.type === 'gift-redemption')).toEqual([])
  })

  it('兑换成功时使用服务端余额，不重复写本机扣分流水', async () => {
    giftsMock.redeemGift.mockResolvedValue({ points: 380, redemption: { giftId: 'gift-snacks', at: '2026-10-06T00:00:00Z', status: 'pending' } })
    const user = userEvent.setup()
    await openShopAndRedeem(user)

    expect(await screen.findByText('已兑换「音乐能量零食盒」，等老师线下发给你哦。')).toHaveAttribute('role', 'status')
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(380)
    expect((await loadMyPointLedger()).filter((entry) => entry.type === 'gift-redemption')).toEqual([])
  })
})
