import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P11 后台「宝箱奖池」栏目(计划 §15):
   积分/道具/卡牌/彩蛋/概率/重复规则/每日上限渲染;彩蛋掉率等配置化保存(expectedRevision 乐观锁);
   409 冲突提示刷新;稀有度权重合计校验;每日上限诚实标注不可配置。 */
describe('P11 后台宝箱奖池 /admin/chest-pool', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  type Pool = {
    revision: number; updatedBy: string | null; updatedAt: string | null
    pointsTiers: Array<{ tier: string; kind: 'points'; weight: number; min: number; max: number; probability: number }>
    itemTiers: Array<{ tier: string; kind: 'item'; weight: number; item?: string; probability: number }>
    cards: {
      rarityWeights: { common: number; rare: number; special: number }
      rarityProbabilities: Record<string, number>
      pool: Array<{ sourceId: string; type: string; title: string; rarity: string; enabled: boolean; weight: number; duplicatePoints: number }>
    }
    eggs: { chance: number; probability: number; duplicatePoints: number; pool: Array<{ id: string; name: string }> }
    duplicateRules: { itemDuplicatePoints: number; eggDuplicatePoints: number; cardDuplicatePointsByRarity: Record<string, number> }
    dailyLimit: { chestsPerUserPerDay: number; configurable: false; source: string }
  }

  function makePool(over: Partial<Pool> = {}): Pool {
    return {
      revision: 2, updatedBy: 'mock-ken', updatedAt: '2026-09-19T10:00:00.000Z',
      pointsTiers: [
        { tier: 'points-small', kind: 'points', weight: 45, min: 10, max: 20, probability: 0.45 },
        { tier: 'points-mid', kind: 'points', weight: 25, min: 25, max: 40, probability: 0.25 },
      ],
      itemTiers: [{ tier: 'sticker', kind: 'item', weight: 12, item: 'sticker', probability: 0.12 }],
      cards: {
        rarityWeights: { common: 70, rare: 25, special: 5 },
        rarityProbabilities: { common: 0.7, rare: 0.25, special: 0.05 },
        pool: [
          { sourceId: 'test-card-pangda-reaction', type: 'reaction', title: '胖哒开心卡', rarity: 'common', enabled: true, weight: 1, duplicatePoints: 10 },
          { sourceId: 'test-card-star-cape', type: 'equipment', title: '星星披风卡', rarity: 'special', enabled: false, weight: 1, duplicatePoints: 40 },
        ],
      },
      eggs: { chance: 10, probability: 0.1, duplicatePoints: 15, pool: [{ id: 'egg-golden', name: '金色音符彩蛋' }] },
      duplicateRules: { itemDuplicatePoints: 30, eggDuplicatePoints: 15, cardDuplicatePointsByRarity: { common: 10, rare: 20, special: 40, legendary: 80 } },
      dailyLimit: { chestsPerUserPerDay: 1, configurable: false, source: 'chest_entitlements UNIQUE(user_id, date)' },
      ...over,
    }
  }

  function setup(options: { postBehavior?: 'ok' | 'conflict' } = {}) {
    let pool = makePool()
    const posts: Array<{ body: Record<string, unknown> }> = []
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/admin/chests/pool' && method === 'GET') {
        return new Response(JSON.stringify({ pool }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === '/api/v1/admin/chests/pool' && method === 'POST') {
        posts.push({ body })
        if (options.postBehavior === 'conflict') {
          return new Response(JSON.stringify({ error: '配置已被其他人修改，请刷新后重试', code: 'revision-conflict', currentRevision: 5 }), { status: 409, headers: { 'content-type': 'application/json' } })
        }
        const config = (body as { config?: Partial<Pool['duplicateRules'] & { eggChance?: number; cardRarityWeights?: { common: number; rare: number; special: number } }> }).config ?? {}
        const rarityWeights = config.cardRarityWeights ?? pool.cards.rarityWeights
        const rarityTotal = rarityWeights.common + rarityWeights.rare + rarityWeights.special
        pool = {
          ...pool,
          revision: pool.revision + 1,
          updatedAt: '2026-09-20T03:00:00.000Z',
          eggs: {
            ...pool.eggs,
            chance: config.eggChance ?? pool.eggs.chance,
            probability: (config.eggChance ?? pool.eggs.chance) / 100,
            duplicatePoints: config.eggDuplicatePoints ?? pool.eggs.duplicatePoints,
          },
          cards: {
            ...pool.cards,
            rarityWeights,
            rarityProbabilities: Object.fromEntries(Object.entries(rarityWeights).map(([rarity, weight]) => [rarity, rarityTotal > 0 ? weight / rarityTotal : 0])),
          },
          duplicateRules: {
            ...pool.duplicateRules,
            itemDuplicatePoints: config.itemDuplicatePoints ?? pool.duplicateRules.itemDuplicatePoints,
            eggDuplicatePoints: config.eggDuplicatePoints ?? pool.duplicateRules.eggDuplicatePoints,
          },
        }
        return new Response(JSON.stringify({ pool, revision: pool.revision }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/chest-pool')
    render(<AdminApp />)
    return { posts, getPool: () => pool }
  }

  it('渲染奖池全貌:积分/道具档位与概率、卡牌权重、彩蛋、重复规则、版本号', async () => {
    setup()
    await screen.findByRole('heading', { name: '宝箱奖池' })
    const points = await screen.findByRole('table', { name: '积分档位列表' })
    expect(within(points).getByText('points-small')).toBeInTheDocument()
    expect(within(points).getByText('10 - 20')).toBeInTheDocument()
    expect(within(points).getByText('45.0%')).toBeInTheDocument()

    const items = screen.getByRole('table', { name: '道具档位列表' })
    expect(within(items).getAllByText('sticker')).toHaveLength(2)
    expect(screen.getByText(/普通 70\.0% · 稀有 25\.0% · 特别 5\.0%/)).toBeInTheDocument()
    expect(screen.getByText(/宝箱卡池共 2 张（启用 1 张）/)).toBeInTheDocument()
    expect(screen.getByText(/当前概率 10\.0%/)).toBeInTheDocument()
    expect(screen.getByText(/金色音符彩蛋/)).toBeInTheDocument()
    expect(screen.getByText(/道具重复折 30 积分 · 彩蛋重复折 15 积分/)).toBeInTheDocument()
    expect(screen.getByText(/配置版本 2/)).toBeInTheDocument()
  })

  it('每日上限诚实标注:固定每天 1 个,数据库硬约束不可配置', async () => {
    setup()
    await screen.findByRole('heading', { name: '宝箱奖池' })
    expect(await screen.findByText(/每位学员每天最多 1 个每日宝箱/)).toBeInTheDocument()
    expect(screen.getByText(/后台不可配置/)).toBeInTheDocument()
    expect(screen.getByText(/chest_entitlements/)).toBeInTheDocument()
    /* 每日上限区没有任何输入框 */
    const daily = screen.getByText(/每位学员每天最多/).closest('section')!
    expect(within(daily).queryByRole('spinbutton')).toBeNull()
  })

  it('编辑彩蛋掉率并保存:POST 带 expectedRevision 与稀疏 config;成功后版本+1', async () => {
    const { posts } = setup()
    const user = userEvent.setup()
    await screen.findByRole('table', { name: '积分档位列表' })

    await user.click(screen.getByRole('button', { name: '编辑奖池' }))
    const eggChance = screen.getByLabelText('彩蛋掉率（0-100）')
    await user.clear(eggChance)
    await user.type(eggChance, '20')
    await user.click(screen.getByRole('button', { name: '保存奖池' }))

    expect(await screen.findByRole('status')).toHaveTextContent('配置版本 3')
    expect(posts).toHaveLength(1)
    expect(posts[0].body.expectedRevision).toBe(2)
    expect(posts[0].body.config).toEqual({ eggChance: 20 })
  })

  it('稀有度权重合计不为 100:前端拦截,不发 POST', async () => {
    const { posts } = setup()
    const user = userEvent.setup()
    await screen.findByRole('table', { name: '积分档位列表' })

    await user.click(screen.getByRole('button', { name: '编辑奖池' }))
    const common = screen.getByLabelText('普通卡权重')
    await user.clear(common)
    await user.type(common, '60')
    await user.click(screen.getByRole('button', { name: '保存奖池' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('必须合计 100')
    expect(posts).toHaveLength(0)
  })

  it('409 版本冲突:提示刷新,草稿保留;「刷新奖池」读取最新版本', async () => {
    setup({ postBehavior: 'conflict' })
    const user = userEvent.setup()
    await screen.findByRole('table', { name: '积分档位列表' })

    await user.click(screen.getByRole('button', { name: '编辑奖池' }))
    const eggChance = screen.getByLabelText('彩蛋掉率（0-100）')
    await user.clear(eggChance)
    await user.type(eggChance, '30')
    await user.click(screen.getByRole('button', { name: '保存奖池' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('刚被其他人修改,请刷新后再改')
    expect(screen.getByLabelText('彩蛋掉率（0-100）')).toHaveValue(30)

    await user.click(screen.getByRole('button', { name: '刷新奖池' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已读取最新宝箱奖池')
    expect(screen.queryByRole('button', { name: '保存奖池' })).toBeNull()
  })
})
