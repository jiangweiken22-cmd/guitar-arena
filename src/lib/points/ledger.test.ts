import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearLocalData, getAllRecords } from '../db'
import { appendPointLedger, appendPointLedgerFor, ledgerAmountFor, loadMyPointLedger, type PointLedgerEntry } from './ledger'

const ACTIVE_ACCOUNT_KEY = 'tingxian-active-account'

describe('积分流水', () => {
  beforeEach(async () => {
    await clearLocalData()
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-a')
  })

  afterEach(() => localStorage.removeItem(ACTIVE_ACCOUNT_KEY))

  it('所有积分变动写入流水,含正负金额与引用', async () => {
    await appendPointLedger('user-a', [
      { type: 'checkin', amount: 20, referenceId: 'checkin:2026-09-13' },
      { type: 'milestone', amount: 10, referenceId: 'milestone:3:2026-09-13' },
      { type: 'purchase', amount: -60, referenceId: 'purchase:sticker-sun' },
    ], '2026-09-13T08:00:00.000Z')
    const records = await loadMyPointLedger()
    expect(records).toHaveLength(3)
    expect(records.map((entry) => entry.amount)).toEqual([20, 10, -60])
    expect(records.every((entry) => entry.userId === 'user-a' && entry.createdAt === '2026-09-13T08:00:00.000Z')).toBe(true)
  })

  it('幂等:同一事件重复写入只保留一条', async () => {
    const entry = { type: 'chest' as const, amount: 30, referenceId: 'chest:2026-09-13' }
    await appendPointLedger('user-a', [entry])
    await appendPointLedger('user-a', [entry])
    expect(await loadMyPointLedger()).toHaveLength(1)
    expect(await ledgerAmountFor('user-a', 'chest', 'chest:2026-09-13')).toBe(30)
  })

  it('0 金额与非有限金额不入账', async () => {
    const written = await appendPointLedger('user-a', [
      { type: 'checkin', amount: 0, referenceId: 'checkin:2026-09-13' },
      { type: 'chest', amount: Number.NaN, referenceId: 'chest:2026-09-13' },
    ])
    expect(written).toEqual([])
    expect(await loadMyPointLedger()).toEqual([])
  })

  it('跨账号写入(老师给学员发奖):学员登录可见,老师命名空间不可见', async () => {
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'laoshi')
    await appendPointLedgerFor('ken', [
      { type: 'teacher-rating', amount: 50, referenceId: 'teacher-rating:chord-c:B' },
    ], '2026-09-13T09:00:00.000Z')
    expect(await loadMyPointLedger()).toEqual([])
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'ken')
    const records = await loadMyPointLedger()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: 'ken|teacher-rating|teacher-rating:chord-c:B',
      userId: 'ken',
      amount: 50,
      createdAt: '2026-09-13T09:00:00.000Z',
    })
    expect(await ledgerAmountFor('ken', 'teacher-rating', 'teacher-rating:chord-c:B')).toBe(50)
  })

  it('用户 A 看不到用户 B 的流水(命名空间隔离)', async () => {
    await appendPointLedger('user-a', [{ type: 'checkin', amount: 20, referenceId: 'checkin:2026-09-13' }])
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-b')
    expect(await loadMyPointLedger()).toEqual([])
    await appendPointLedger('user-b', [{ type: 'purchase', amount: -60, referenceId: 'purchase:sticker-sun' }])
    const records = await getAllRecords<PointLedgerEntry>('pointLedger')
    expect(records).toHaveLength(1)
    expect(records[0].userId).toBe('user-b')
  })
})
