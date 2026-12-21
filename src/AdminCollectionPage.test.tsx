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

/* P11 后台「卡牌目录」栏目(计划 §15):
   目录渲染(类型/稀有度/权重/重复补偿/启用)、编辑模式稀疏保存(带 expectedRevision)、
   409 revision-conflict 提示刷新(不静默覆盖)、400 校验错误如实展示。 */
describe('P11 后台卡牌目录 /admin/collection', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  type Card = { sourceId: string; type: string; title: string; rarity: string; description?: string; enabled: boolean; weight: number; duplicatePoints: number }
  type Catalog = {
    revision: number; updatedBy: string | null; updatedAt: string | null
    types: string[]; rarities: string[]; rarityDuplicatePoints: Record<string, number>; cards: Card[]
  }

  function makeCatalog(over: Partial<Catalog> = {}): Catalog {
    return {
      revision: 0, updatedBy: null, updatedAt: null,
      types: ['character', 'reaction', 'equipment', 'stage-prop', 'skill', 'knowledge'], rarities: ['common', 'rare', 'special', 'legendary'],
      rarityDuplicatePoints: { common: 10, rare: 20, special: 40, legendary: 80 },
      cards: [
        { sourceId: 'test-card-pangda-reaction', type: 'reaction', title: '胖哒开心卡', rarity: 'common', enabled: true, weight: 1, duplicatePoints: 10 },
        { sourceId: 'test-card-star-cape', type: 'equipment', title: '星星披风卡', rarity: 'special', enabled: true, weight: 1, duplicatePoints: 40 },
      ],
      ...over,
    }
  }

  function setup(options: { postBehavior?: 'ok' | 'conflict' | 'invalid' } = {}) {
    let catalog = makeCatalog()
    const posts: Array<{ body: Record<string, unknown> }> = []
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/admin/collection/catalog' && method === 'GET') {
        return new Response(JSON.stringify({ catalog }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (path === '/api/v1/admin/collection/catalog' && method === 'POST') {
        posts.push({ body })
        if (options.postBehavior === 'conflict') {
          return new Response(JSON.stringify({ error: '配置已被其他人修改，请刷新后重试', code: 'revision-conflict', currentRevision: 3 }), { status: 409, headers: { 'content-type': 'application/json' } })
        }
        if (options.postBehavior === 'invalid') {
          return new Response(JSON.stringify({ error: '卡牌 test-card-pangda-reaction 的奖池权重需为 1-10000 的整数' }), { status: 400, headers: { 'content-type': 'application/json' } })
        }
        if (body.expectedRevision !== catalog.revision) {
          return new Response(JSON.stringify({ error: '配置已被其他人修改，请刷新后重试', code: 'revision-conflict', currentRevision: catalog.revision }), { status: 409, headers: { 'content-type': 'application/json' } })
        }
        /* 稀疏合并覆盖并版本+1(与服务端 writeSection 口径一致) */
        const changes = body as { rarityDuplicatePoints?: Record<string, number>; cards?: Array<{ sourceId: string; enabled?: boolean; weight?: number; duplicatePoints?: number }> }
        catalog = {
          ...catalog,
          revision: catalog.revision + 1,
          updatedAt: '2026-09-20T03:00:00.000Z',
          rarityDuplicatePoints: { ...catalog.rarityDuplicatePoints, ...(changes.rarityDuplicatePoints ?? {}) },
          cards: catalog.cards.map((card) => ({ ...card, ...(changes.cards?.find((entry) => entry.sourceId === card.sourceId) ?? {}) })),
        }
        return new Response(JSON.stringify({ catalog, revision: catalog.revision }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/collection')
    render(<AdminApp />)
    return { posts, getCatalog: () => catalog }
  }

  it('渲染目录:版本号/卡牌行(类型/稀有度/权重/重复补偿/状态)', async () => {
    setup()
    await screen.findByRole('heading', { name: '卡牌目录' })
    const table = await screen.findByRole('table', { name: '卡牌目录列表' })
    expect(screen.getByText(/配置版本 0/)).toBeInTheDocument()
    expect(screen.getByText(/还没有后台修改/)).toBeInTheDocument()
    expect(within(table).getByText('胖哒开心卡')).toBeInTheDocument()
    expect(within(table).getByText('表情')).toBeInTheDocument()
    expect(within(table).getByText('装备')).toBeInTheDocument()
    expect(within(table).getByText('特别')).toBeInTheDocument()
    expect(within(table).getAllByText('启用中')).toHaveLength(2)
  })

  it('编辑权重并保存:POST 带 expectedRevision 与稀疏变更;成功后版本+1', async () => {
    const { posts } = setup()
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '卡牌目录列表' })

    await user.click(screen.getByRole('button', { name: '编辑目录' }))
    const weight = within(table).getByLabelText('胖哒开心卡奖池权重')
    await user.clear(weight)
    await user.type(weight, '5')
    /* 停用星星披风卡 */
    await user.selectOptions(within(table).getByLabelText('星星披风卡启用状态'), 'false')
    await user.click(screen.getByRole('button', { name: '保存目录' }))

    expect(await screen.findByRole('status')).toHaveTextContent('配置版本 1')
    expect(posts).toHaveLength(1)
    expect(posts[0].body.expectedRevision).toBe(0)
    expect(posts[0].body.cards).toEqual([
      { sourceId: 'test-card-pangda-reaction', weight: 5 },
      { sourceId: 'test-card-star-cape', enabled: false },
    ])
    /* 保存后退出编辑模式,稀有度默认补偿未改则不发送 */
    expect(posts[0].body.rarityDuplicatePoints).toBeUndefined()
  })

  it('409 版本冲突:提示刷新,草稿保留;点「刷新目录」读取最新版本', async () => {
    setup({ postBehavior: 'conflict' })
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '卡牌目录列表' })

    await user.click(screen.getByRole('button', { name: '编辑目录' }))
    const weight = within(table).getByLabelText('胖哒开心卡奖池权重')
    await user.clear(weight)
    await user.type(weight, '7')
    await user.click(screen.getByRole('button', { name: '保存目录' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('刚被其他人修改,请刷新后再改')
    /* 草稿保留:仍处于编辑模式且输入值还在 */
    expect(within(table).getByLabelText('胖哒开心卡奖池权重')).toHaveValue(7)

    await user.click(screen.getByRole('button', { name: '刷新目录' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已读取最新卡牌目录')
    expect(screen.queryByRole('button', { name: '保存目录' })).toBeNull()
  })

  it('400 校验错误:如实展示服务端文案', async () => {
    setup({ postBehavior: 'invalid' })
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '卡牌目录列表' })
    await user.click(screen.getByRole('button', { name: '编辑目录' }))
    const weight = within(table).getByLabelText('胖哒开心卡奖池权重')
    await user.clear(weight)
    await user.type(weight, '5')
    await user.click(screen.getByRole('button', { name: '保存目录' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('奖池权重需为 1-10000 的整数')
  })
})
