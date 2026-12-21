import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminCollectionPage } from './components/admin/AdminCollectionPage'
import { AdminChestPoolPage } from './components/admin/AdminChestPoolPage'
import i18n from './i18n'
import { adminCollectionEnglish, adminCollectionMessage, renderAdminCollectionMessage } from './i18n/adminCollectionResources'
import * as api from './lib/api/admin'
import { ApiError } from './lib/api/client'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminCollectionCatalog: vi.fn(), updateAdminCollectionCatalog: vi.fn(),
  fetchAdminChestPool: vi.fn(), updateAdminChestPool: vi.fn(),
}))

const catalog: api.AdminCardCatalog = {
  revision: 7, updatedBy: null, updatedAt: null,
  types: ['reaction', 'equipment'], rarities: ['common', 'special', 'custom-rarity'],
  rarityDuplicatePoints: { common: 10, special: 40, 'custom-rarity': 80 },
  cards: [
    { sourceId: 'reaction-1', title: '胖哒原名', type: 'reaction', rarity: 'common', enabled: true, weight: 2, duplicatePoints: 10 },
    { sourceId: 'custom-1', title: '用户卡牌原名', type: 'custom-type', rarity: 'custom-rarity', enabled: false, weight: 1, duplicatePoints: 80 },
  ],
}
const pool: api.AdminChestPoolView = {
  revision: 11, updatedBy: 'admin', updatedAt: '2026-10-18T03:00:00Z',
  pointsTiers: [{ tier: '自定积分档', kind: 'points', weight: 1, min: 10, max: 20, probability: 1 }],
  itemTiers: [{ tier: '自定道具档', kind: 'item', weight: 1, item: '道具原名', probability: 1 }],
  cards: { rarityWeights: { common: 70, rare: 25, special: 5 }, rarityProbabilities: { common: .7, rare: .25, special: .05 }, pool: catalog.cards },
  eggs: { chance: 10, probability: .1, duplicatePoints: 15, pool: [{ id: 'egg-1', name: '彩蛋原名' }] },
  duplicateRules: { itemDuplicatePoints: 30, eggDuplicatePoints: 15, cardDuplicatePointsByRarity: { common: 10, 'custom-rarity': 80 } },
  dailyLimit: { chestsPerUserPerDay: 1, configurable: false, source: 'chest_entitlements UNIQUE(user_id, date)' },
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(locale: 'zh' | 'en') { await act(async () => { await i18n.changeLanguage(locale) }) }

beforeEach(async () => {
  vi.clearAllMocks()
  vi.mocked(api.fetchAdminCollectionCatalog).mockResolvedValue(structuredClone(catalog))
  vi.mocked(api.fetchAdminChestPool).mockResolvedValue(structuredClone(pool))
  await language('zh')
})
afterEach(async () => { cleanup(); await language('zh') })

describe('Collection and chest prize pool fixed UI languages', () => {
  it('retains the catalog draft, version and pending save across language changes; notices use the current language', async () => {
    const user = userEvent.setup()
    const save = deferred<api.AdminCardCatalog>()
    vi.mocked(api.updateAdminCollectionCatalog).mockReturnValue(save.promise)
    render(<AdminCollectionPage />)
    await screen.findByRole('table', { name: '卡牌目录列表' })
    await user.click(screen.getByRole('button', { name: '编辑目录' }))
    const weight = screen.getByLabelText('胖哒原名奖池权重')
    await user.clear(weight)
    await user.type(weight, '9')
    await user.selectOptions(screen.getByLabelText('胖哒原名启用状态'), 'false')
    await language('en')
    expect(screen.getByLabelText('胖哒原名 pool weight')).toHaveValue(9)
    expect(screen.getByLabelText('胖哒原名 enabled state')).toHaveValue('false')
    expect(screen.getByLabelText('Common duplicate compensation')).toHaveValue(10)
    expect(screen.getByText(/Configuration version 7/)).toBeInTheDocument()
    expect(screen.getByText('custom-type')).toBeInTheDocument()
    expect(screen.getAllByText('custom-rarity').length).toBeGreaterThan(0)
    expect(screen.getByText('用户卡牌原名')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save catalog' }))
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await language('zh')
    expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled()
    expect(screen.getByLabelText('胖哒原名奖池权重')).toHaveValue(9)
    expect(api.fetchAdminCollectionCatalog).toHaveBeenCalledTimes(1)
    expect(api.updateAdminCollectionCatalog).toHaveBeenCalledExactlyOnceWith(7, {
      cards: [{ sourceId: 'reaction-1', enabled: false, weight: 9 }], rarityDuplicatePoints: undefined,
    })
    await act(async () => { save.resolve({ ...catalog, revision: 8 }) })
    expect(screen.getByRole('status')).toHaveTextContent('卡牌目录已保存,配置版本 8')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Card catalog saved, configuration version 8')
    expect(screen.getByRole('button', { name: 'Edit catalog' })).toBeInTheDocument()
  })

  it('re-renders catalog validation and conflicts in the current language without losing the draft', async () => {
    const user = userEvent.setup()
    vi.mocked(api.updateAdminCollectionCatalog).mockRejectedValue(new api.AdminRevisionConflictError('server conflict', 9))
    render(<AdminCollectionPage />)
    await screen.findByRole('table', { name: '卡牌目录列表' })
    await user.click(screen.getByRole('button', { name: '编辑目录' }))
    fireEvent.change(screen.getByLabelText('普通重复补偿'), { target: { value: '-1' } })
    await user.click(screen.getByRole('button', { name: '保存目录' }))
    expect(screen.getByRole('alert')).toHaveTextContent('稀有度 普通 的重复补偿应为非负整数')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('Duplicate compensation for Common must be a non-negative integer')
    expect(api.updateAdminCollectionCatalog).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Common duplicate compensation'))
    await user.type(screen.getByLabelText('Common duplicate compensation'), '12')
    await user.click(screen.getByRole('button', { name: 'Save catalog' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else just changed the card catalog')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('卡牌目录刚被其他人修改')
    expect(screen.getByLabelText('普通重复补偿')).toHaveValue(12)
    expect(api.fetchAdminCollectionCatalog).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '刷新目录' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已读取最新卡牌目录')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Loaded the latest card catalog.')
  })

  it('preserves an unknown server validation message and dynamic card title in English', async () => {
    const user = userEvent.setup()
    vi.mocked(api.updateAdminCollectionCatalog).mockRejectedValue(new ApiError(400, '服务端自定义错误：保留原文 {"weight":0}'))
    await language('en')
    render(<AdminCollectionPage />)
    const table = await screen.findByRole('table', { name: 'Card catalog list' })
    expect(within(table).getByText('胖哒原名')).toBeInTheDocument()
    expect(within(table).getByText('Reaction')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit catalog' }))
    await user.clear(screen.getByLabelText('胖哒原名 pool weight'))
    await user.type(screen.getByLabelText('胖哒原名 pool weight'), '3')
    await user.click(screen.getByRole('button', { name: 'Save catalog' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务端自定义错误：保留原文 {"weight":0}')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('服务端自定义错误：保留原文 {"weight":0}')
  })

  it('retains the pool draft, version and pending save while switching language; names and database source stay verbatim', async () => {
    const user = userEvent.setup()
    const save = deferred<api.AdminChestPoolView>()
    vi.mocked(api.updateAdminChestPool).mockReturnValue(save.promise)
    render(<AdminChestPoolPage />)
    await screen.findByRole('table', { name: '积分档位列表' })
    await user.click(screen.getByRole('button', { name: '编辑奖池' }))
    await user.clear(screen.getByLabelText('彩蛋掉率（0-100）'))
    await user.type(screen.getByLabelText('彩蛋掉率（0-100）'), '20')
    await language('en')
    expect(screen.getByLabelText('Egg drop rate (0–100)')).toHaveValue(20)
    expect(screen.getByText(/Configuration version 11/)).toBeInTheDocument()
    expect(screen.getByText('自定积分档')).toBeInTheDocument()
    expect(screen.getByText('道具原名')).toBeInTheDocument()
    expect(screen.getByText(/Egg pool: 彩蛋原名/)).toBeInTheDocument()
    expect(screen.getByText(/Duplicate items: 30 points.*Common 10.*custom-rarity 80/)).toBeInTheDocument()
    expect(screen.getByText(/fixed database constraint \(chest_entitlements UNIQUE\(user_id, date\)\)/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save prize pool' }))
    await language('zh')
    expect(screen.getByRole('button', { name: '保存中…' })).toBeDisabled()
    expect(screen.getByLabelText('彩蛋掉率（0-100）')).toHaveValue(20)
    expect(api.fetchAdminChestPool).toHaveBeenCalledTimes(1)
    expect(api.updateAdminChestPool).toHaveBeenCalledExactlyOnceWith(11, { eggChance: 20 })
    await act(async () => { save.resolve({ ...pool, revision: 12, eggs: { ...pool.eggs, chance: 20 } }) })
    expect(screen.getByRole('status')).toHaveTextContent('宝箱奖池已保存,配置版本 12')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Chest prize pool saved, configuration version 12')
  })

  it('re-renders pool validation and conflicts, keeps the draft and localizes refresh notices', async () => {
    const user = userEvent.setup()
    vi.mocked(api.updateAdminChestPool).mockRejectedValue(new api.AdminRevisionConflictError('server conflict', 15))
    render(<AdminChestPoolPage />)
    await screen.findByRole('table', { name: '积分档位列表' })
    await user.click(screen.getByRole('button', { name: '编辑奖池' }))
    await user.clear(screen.getByLabelText('普通卡权重'))
    await user.type(screen.getByLabelText('普通卡权重'), '60')
    await user.click(screen.getByRole('button', { name: '保存奖池' }))
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('Common + Rare + Special card rarity weights must total 100')
    expect(api.updateAdminChestPool).not.toHaveBeenCalled()
    await user.clear(screen.getByLabelText('Rare card weight'))
    await user.type(screen.getByLabelText('Rare card weight'), '35')
    await user.click(screen.getByRole('button', { name: 'Save prize pool' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else just changed the chest prize pool')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('宝箱奖池刚被其他人修改')
    expect(screen.getByLabelText('普通卡权重')).toHaveValue(60)
    expect(screen.getByLabelText('稀有卡权重')).toHaveValue(35)
    expect(screen.getByText(/配置版本 11/)).toBeInTheDocument()
    expect(api.fetchAdminChestPool).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '刷新奖池' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已读取最新宝箱奖池')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Loaded the latest chest prize pool.')
  })

  it('renders all fixed English catalog and pool resources without Chinese copy, retaining unknown messages verbatim', async () => {
    await language('en')
    for (const key of Object.keys(adminCollectionEnglish)) {
      expect(renderAdminCollectionMessage(adminCollectionMessage(key))).not.toMatch(/[\u4e00-\u9fff]/)
    }
    expect(renderAdminCollectionMessage('原始服务端信息')).toBe('原始服务端信息')
  })
})
