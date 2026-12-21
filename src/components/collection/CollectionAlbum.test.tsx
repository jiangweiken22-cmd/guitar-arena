/**
 * P6 卡牌收藏册 UI 测试(计划 §11 / §16 卡牌接口)。
 * 覆盖硬性要求:六类分组渲染、标星切换(幂等键 + 乐观更新 + 失败回滚)、
 * 详情抽屉(大图/描述/获得时间/稀有度)、空组引导、重复角标、素材未 ready 诚实占位、统计条。
 * 服务端由 test/mockAuth.ts 的 mockApiFetch 内存模拟(契约对齐 server/routes-collection.mjs)。
 */

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CollectionCard, CollectionOverview, CollectionStats } from '../../lib/api/collection'
import type { DailyKnowledgeCardView } from '../../lib/api/dailyKnowledgeCards'
import { mockApiFetch } from '../../test/mockAuth'
import { CollectionAlbum } from './CollectionAlbum'
import { CARD_TYPE_META } from './collectionMeta'
import { beginSession } from '../../domain/accounts'
import { createProgress } from '../../domain/progress'
import i18n from '../../i18n'

/* ── 内存 mock 服务端 ── */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

let seq = 0
function makeCard(overrides: Partial<CollectionCard> = {}): CollectionCard {
  seq += 1
  return {
    id: `card-${seq}`,
    userId: 'mock-ken',
    type: 'character',
    sourceId: `src-${seq}`,
    sourceVersion: 'v1',
    rarity: 'common',
    imageAssetPath: null,
    imageStatus: 'pending',
    title: `卡牌${seq}`,
    description: '',
    obtainedAt: '2026-09-10T08:00:00.000Z',
    duplicateCount: 0,
    isFavorite: false,
    ...overrides,
  }
}

/** 与 server/collection.mjs listCollection 同口径:全量倒序 + 六类分组(空组空数组) + 统计。 */
function overviewOf(cards: CollectionCard[]): CollectionOverview {
  const sorted = [...cards].sort((a, b) => b.obtainedAt.localeCompare(a.obtainedAt) || a.id.localeCompare(b.id))
  const groups = Object.fromEntries(
    CARD_TYPE_META.map((meta) => [meta.type, sorted.filter((card) => card.type === meta.type)]),
  ) as CollectionOverview['groups']
  const stats: CollectionStats = { total: sorted.length, favorites: 0, duplicates: 0, byType: {}, byRarity: {} }
  for (const card of sorted) {
    stats.byType[card.type] = (stats.byType[card.type] ?? 0) + 1
    stats.byRarity[card.rarity] = (stats.byRarity[card.rarity] ?? 0) + 1
    if (card.isFavorite) stats.favorites += 1
    stats.duplicates += card.duplicateCount
  }
  return { cards: sorted, groups, stats }
}

type FavoriteCall = { cardId: string; body: Record<string, unknown>; idempotencyKey?: string }

function installCollectionServer(initial: CollectionCard[], options: { failFavorite?: boolean; dailyCards?: DailyKnowledgeCardView[] } = {}) {
  const store = new Map(initial.map((card) => [card.id, { ...card }]))
  const favoriteCalls: FavoriteCall[] = []
  mockApiFetch((path, method, body, init) => {
    if ((path.startsWith('/api/v1/daily-cards') || path.startsWith('/api/v1/daily-knowledge-cards')) && method === 'GET') return json({ cards: options.dailyCards ?? [] })
    if (path === '/api/v1/collection' && method === 'GET') {
      return json(overviewOf([...store.values()]))
    }
    const cardMatch = /^\/api\/v1\/collection\/cards\/([^/]+)$/.exec(path)
    if (cardMatch && method === 'GET') {
      const card = store.get(cardMatch[1])
      return card ? json({ card }) : json({ error: '这张卡牌还没有收集到哦' }, 404)
    }
    const favMatch = /^\/api\/v1\/collection\/cards\/([^/]+)\/favorite$/.exec(path)
    if (favMatch && method === 'POST') {
      const card = store.get(favMatch[1])
      if (!card) return json({ error: '这张卡牌还没有收集到哦' }, 404)
      const headers = (init?.headers ?? {}) as Record<string, string>
      favoriteCalls.push({ cardId: card.id, body, idempotencyKey: headers['idempotency-key'] })
      if (options.failFavorite) return json({ error: '网络有点累，休息一下再试' }, 500)
      const next = { ...card, isFavorite: body.favorite !== false }
      store.set(card.id, next)
      return json({ card: next })
    }
    return undefined
  })
  return { store, favoriteCalls }
}

function makeDailyCard(overrides: Partial<DailyKnowledgeCardView> = {}): DailyKnowledgeCardView {
  const id = overrides.id ?? 'daily-1'
  return {
    id,
    date: '2026-10-14',
    topic: {
      id: `topic-${id}`,
      category: '吉他结构',
      title: '琴桥如何传递振动',
      verifiedFact: '琴桥帮助琴弦把振动传给琴身。',
      childFriendlyExplanation: '琴桥会把琴弦的振动传给琴身。',
      sourceNote: '吉他基础知识',
    },
    characters: [],
    status: 'ready',
    imageMimeType: 'image/webp',
    width: 900,
    height: 1600,
    isFavorite: true,
    retryCount: 0,
    createdAt: '2026-10-14T08:00:00.000Z',
    updatedAt: '2026-10-14T08:00:00.000Z',
    ...overrides,
  }
}

/* ── 用例 ── */

describe('卡牌收藏册 UI(P6)', () => {
  beforeEach(() => {
    // jsdom has no layout; expose the same visible focus targets as the browser.
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.parentElement })
  })
  afterEach(async () => { cleanup(); vi.restoreAllMocks(); await i18n.changeLanguage('zh') })

  it('uses English fixed collection labels and updates open detail labels without translating content', async () => {
    beginSession('ken')
    installCollectionServer([makeCard({ title: '用户保存的卡牌名' })])
    await act(async () => { await i18n.changeLanguage('en') })
    const user = userEvent.setup()
    render(<CollectionAlbum progress={{ ...createProgress(), claimedTreasures: [7] }} />)
    expect(await screen.findByRole('heading', { name: 'My collection' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Adventure eggs' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /用户保存的卡牌名.*View details/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '萤火音符, View details' }))
    const egg = screen.getByRole('dialog', { name: '萤火音符 details' })
    expect(egg).toHaveTextContent('Obtained from the chest at stop 7')
    expect(within(egg).getByRole('button', { name: 'Close details' })).toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('dialog', { name: '萤火音符详情' })).toHaveTextContent('第 7 站宝箱已获得')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: /知识卡分组|Knowledge/i })).not.toBeInTheDocument()
  })

  it('isolates the collection background and restores scrolling after a detail closes', async () => {
    installCollectionServer([makeCard({ title: '隔离卡' })])
    const user = userEvent.setup()
    const { container } = render(<CollectionAlbum />)
    const tile = await screen.findByRole('button', { name: /隔离卡/ })
    const previousOverflow = document.body.style.overflow
    await user.click(tile)
    expect(container).toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('hidden')
    expect(container).not.toContainElement(screen.getByRole('dialog'))
    await user.keyboard('{Escape}')
    expect(container).not.toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe(previousOverflow)
    expect(tile).toHaveFocus()
  })

  it('五类收藏分组全部渲染且退场知识卡不再活体渲染:有卡的组出网格卡(图/名称/稀有度),空组显示「去开宝箱收集吧」', async () => {
    installCollectionServer([
      makeCard({ id: 'c1', type: 'character', title: '胖哒角色卡', rarity: 'rare', imageStatus: 'ready', imageAssetPath: 'mock-ken/c1.webp' }),
      makeCard({ id: 'c2', type: 'skill', title: '扫弦纪念卡', rarity: 'legendary', imageStatus: 'ready', imageAssetPath: 'mock-ken/c2.webp', obtainedAt: '2026-09-11T08:00:00.000Z' }),
      makeCard({ id: 'c3', type: 'reaction', title: '开心动作卡' }),
    ])
    render(<CollectionAlbum />)

    // 五类在役收藏分组标题(角色/动作/装扮/舞台道具/技能)，已退场的知识卡分组不再渲染
    for (const meta of CARD_TYPE_META.filter((item) => item.type !== 'knowledge')) {
      expect(await screen.findByRole('heading', { name: new RegExp(meta.label) })).toBeInTheDocument()
    }
    expect(screen.queryByRole('region', { name: '知识卡分组' })).not.toBeInTheDocument()

    // 有卡的组:网格卡带名称与稀有度徽章
    const characterGroup = screen.getByRole('region', { name: '角色卡分组' })
    const tile = within(characterGroup).getByRole('button', { name: /胖哒角色卡/ })
    expect(within(tile).getByText('稀有')).toBeInTheDocument()
    // ready 卡出图(经 /media/ 私有媒体路由)
    expect(within(tile).getByRole('img', { name: '胖哒角色卡卡牌插图' })).toHaveAttribute('src', '/media/mock-ken/c1.webp')
    // 组计数
    expect(within(characterGroup).getByText('1 张')).toBeInTheDocument()

    // 空组(装扮/舞台道具):诚实空态 + 引导
    for (const label of ['装扮', '舞台道具']) {
      const group = screen.getByRole('region', { name: `${label}卡分组` })
      expect(within(group).getByText(/去开宝箱收集吧/)).toBeInTheDocument()
      expect(within(group).getByText('0 张')).toBeInTheDocument()
    }

    // 素材未 ready:诚实「素材生成中」占位,不伪造图片
    const reactionTile = within(screen.getByRole('region', { name: '动作卡分组' })).getByRole('button', { name: /开心动作卡/ })
    expect(within(reactionTile).getByText('素材生成中')).toBeInTheDocument()
    expect(within(reactionTile).queryByRole('img', { name: /插图/ })).not.toBeInTheDocument()
  })

  it('统计条:总收集数、传说数、最爱数', async () => {
    installCollectionServer([
      makeCard({ id: 'c1', rarity: 'legendary', title: '传说卡' }),
      makeCard({ id: 'c2', rarity: 'rare', title: '稀有卡', isFavorite: true }),
      makeCard({ id: 'c3', rarity: 'common', title: '常见卡' }),
    ])
    render(<CollectionAlbum />)
    const stats = await screen.findByRole('list', { name: '收集统计' })
    expect(stats).toHaveTextContent('已收集 3 张')
    expect(stats).toHaveTextContent('传说 1 张')
    expect(stats).toHaveTextContent('最爱 1 张')
  })

  it('已退场的知识卡不再渲染也不发起每日知识卡请求；装扮卡保留独立分组', async () => {
    beginSession('ken')
    let dailyCardRequests = 0
    mockApiFetch((path, method) => {
      if (path.startsWith('/api/v1/daily-cards') || path.startsWith('/api/v1/daily-knowledge-cards')) {
        dailyCardRequests += 1
        return json({ cards: [makeDailyCard()] })
      }
      if (path === '/api/v1/collection' && method === 'GET') {
        return json(overviewOf([makeCard({ id: 'equipment-history', type: 'equipment', title: '星星披风卡' })]))
      }
      return undefined
    })
    render(<CollectionAlbum />)

    expect(await screen.findByRole('button', { name: /星星披风卡/ })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '装扮卡分组' })).getByRole('button', { name: /星星披风卡/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '知识卡分组' })).not.toBeInTheDocument()
    expect(dailyCardRequests).toBe(0)
  })

  it.each([
    ['egg-qiqi-pick', '奇奇的拨片彩蛋', './assets/generated/egg-qiqi-pick-20260907.webp'],
    ['egg-star-string', '星星琴弦彩蛋', './assets/generated/egg-star-string-20260907.webp'],
  ])('shows saved daily-chest egg %s with its reviewed collectible illustration', async (id, name, expectedSrc) => {
    beginSession('ken')
    installCollectionServer([])
    const user = userEvent.setup()
    render(<CollectionAlbum progress={{ ...createProgress(), inventory: [id] }} />)
    const eggs = await screen.findByRole('region', { name: '彩蛋收藏' })
    expect(within(eggs).getByText('已收集 1 / 9')).toBeInTheDocument()
    expect(within(eggs).queryByText(/还没有获得彩蛋/)).not.toBeInTheDocument()
    const tile = within(eggs).getByRole('button', { name: `${name}，查看详情` })
    expect(tile.querySelector('img')).toHaveAttribute('src', expectedSrc)
    expect(tile.querySelector('img')).toHaveAttribute('data-card-media-kind', 'egg')
    expect(tile).not.toHaveTextContent('暂无插图')
    await user.click(tile)
    const dialog = screen.getByRole('dialog', { name: `${name}详情` })
    expect(within(dialog).getByText('已获得')).toBeInTheDocument()
    expect(dialog.querySelector('img')).toHaveAttribute('src', expectedSrc)
    expect(dialog.querySelector('img')).toHaveAttribute('data-card-media-kind', 'egg')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(within(screen.getByRole('dialog', { name: `${name} details` })).getByText('Collected')).toBeInTheDocument()
  })

  it('彩蛋从网格进入详情抽屉，未获得彩蛋不伪造为收藏，知识卡已退场', async () => {
    beginSession('ken')
    installCollectionServer([])
    const progress = { ...createProgress(), claimedTreasures: [7], inventory: ['egg-golden'] }
    const user = userEvent.setup()
    render(<CollectionAlbum progress={progress} />)

    const eggs = await screen.findByRole('region', { name: '彩蛋收藏' })
    const egg = within(eggs).getByRole('button', { name: '萤火音符，查看详情' })
    expect(within(eggs).getByText('已收集 2 / 9')).toBeInTheDocument()
    expect(within(eggs).queryByRole('button', { name: /星尘调音叉/ })).not.toBeInTheDocument()
    await user.click(egg)
    expect(await screen.findByRole('dialog', { name: '萤火音符详情' })).toHaveTextContent('第 7 站宝箱已获得')
    expect(screen.getByRole('button', { name: '关闭详情' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(egg).toHaveFocus()

    await user.click(within(eggs).getByRole('button', { name: '金色惊喜蛋，查看详情' }))
    const golden = screen.getByRole('dialog', { name: '金色惊喜蛋详情' })
    expect(within(golden).getByText('已获得')).toBeInTheDocument()
    expect(golden).not.toHaveTextContent('合成工坊已获得')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '知识卡分组' })).not.toBeInTheDocument()
  })

  it('详情抽屉:大图/描述/获得时间/稀有度/类型,关闭按钮与 Esc 均可关闭', async () => {
    installCollectionServer([
      makeCard({
        id: 'c1',
        title: '胖哒角色卡',
        rarity: 'rare',
        description: '胖哒抱着木吉他向你挥手。',
        imageStatus: 'ready',
        imageAssetPath: 'mock-ken/c1.webp',
      }),
    ])
    const user = userEvent.setup()
    render(<CollectionAlbum />)

    await user.click(await screen.findByRole('button', { name: /胖哒角色卡/ }))
    const dialog = await screen.findByRole('dialog', { name: '胖哒角色卡卡牌详情' })

    expect(within(dialog).getByRole('img', { name: '胖哒角色卡卡牌插图' })).toHaveAttribute('src', '/media/mock-ken/c1.webp')
    expect(within(dialog).getByText('胖哒抱着木吉他向你挥手。')).toBeInTheDocument()
    expect(within(dialog).getByText('稀有')).toBeInTheDocument()
    expect(within(dialog).getByText('角色卡')).toBeInTheDocument()
    expect(within(dialog).getByText('获得时间')).toBeInTheDocument()
    // 2026-09-10T08:00Z → 上海时区 16:00(与 App.tsx formatChestTime 同口径)
    expect(within(dialog).getByText(/2026年9月10日/)).toBeInTheDocument()

    // 关闭按钮(≥44px 见 CSS)
    await user.click(within(dialog).getByRole('button', { name: '关闭详情' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // Esc 关闭
    await user.click(screen.getByRole('button', { name: /胖哒角色卡/ }))
    await screen.findByRole('dialog', { name: '胖哒角色卡卡牌详情' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('标星切换:POST 带 favorite 与幂等键,乐观更新,网格卡与统计条同步', async () => {
    const { favoriteCalls } = installCollectionServer([
      makeCard({ id: 'c1', title: '胖哒角色卡' }),
    ])
    const user = userEvent.setup()
    render(<CollectionAlbum />)

    await user.click(await screen.findByRole('button', { name: /胖哒角色卡/ }))
    const dialog = await screen.findByRole('dialog', { name: '胖哒角色卡卡牌详情' })

    const toggle = within(dialog).getByRole('button', { name: '标星收藏' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)

    // 服务端确认后按钮翻转为「取消标星」
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '取消标星' })).toHaveAttribute('aria-pressed', 'true'))
    // mutation 契约:body.favorite + Idempotency-Key 头
    expect(favoriteCalls).toHaveLength(1)
    expect(favoriteCalls[0]).toMatchObject({ cardId: 'c1', body: { favorite: true } })
    expect(favoriteCalls[0].idempotencyKey).toBeTruthy()

    // 关闭抽屉:网格卡出现已标星星标,统计条最爱数 +1
    await user.click(within(dialog).getByRole('button', { name: '关闭详情' }))
    expect(await screen.findByRole('img', { name: '已标星' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: '收集统计' })).toHaveTextContent('最爱 1 张')

    // 再点一次取消标星(幂等:显式 favorite:false)
    await user.click(screen.getByRole('button', { name: /胖哒角色卡/ }))
    const dialog2 = await screen.findByRole('dialog', { name: '胖哒角色卡卡牌详情' })
    await user.click(within(dialog2).getByRole('button', { name: '取消标星' }))
    await waitFor(() => expect(within(dialog2).getByRole('button', { name: '标星收藏' })).toBeInTheDocument())
    expect(favoriteCalls[1]).toMatchObject({ cardId: 'c1', body: { favorite: false } })
  })

  it('标星失败:回滚星标并诚实提示,不伪造成功', async () => {
    installCollectionServer([makeCard({ id: 'c1', title: '胖哒角色卡' })], { failFavorite: true })
    const user = userEvent.setup()
    render(<CollectionAlbum />)

    await user.click(await screen.findByRole('button', { name: /胖哒角色卡/ }))
    const dialog = await screen.findByRole('dialog', { name: '胖哒角色卡卡牌详情' })
    await user.click(within(dialog).getByRole('button', { name: '标星收藏' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('网络有点累，休息一下再试')
    // 回滚:按钮回到未标星,关闭后网格无星标
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '标星收藏' })).toHaveAttribute('aria-pressed', 'false'))
    await user.click(within(dialog).getByRole('button', { name: '关闭详情' }))
    expect(screen.queryByRole('img', { name: '已标星' })).not.toBeInTheDocument()
  })

  it('重复角标:duplicateCount>0 显示 ×N,抽屉说明重复已转积分', async () => {
    installCollectionServer([
      makeCard({ id: 'c1', title: '胖哒角色卡', duplicateCount: 2 }),
    ])
    const user = userEvent.setup()
    render(<CollectionAlbum />)

    const tile = await screen.findByRole('button', { name: /胖哒角色卡/ })
    expect(within(tile).getByRole('img', { name: '重复获得 2 次' })).toHaveTextContent('×2')

    await user.click(tile)
    const dialog = await screen.findByRole('dialog', { name: '胖哒角色卡卡牌详情' })
    expect(within(dialog).getByText(/重复获得/)).toBeInTheDocument()
    expect(within(dialog).getByText(/已经变成积分啦/)).toBeInTheDocument()
  })

  it('全册为空:每组都显示「去开宝箱收集吧」,并显示鼓励收集的空态引导', async () => {
    installCollectionServer([])
    render(<CollectionAlbum />)

    expect(await screen.findByText('卡牌收藏还空着')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: '收集统计' })).toHaveTextContent('已收集 0 张')
    // 角色/动作/装扮/道具/技能五组保留宝箱引导;知识组改为每日知识卡历史
    expect(screen.getAllByText(/去开宝箱收集吧/)).toHaveLength(5)
  })

  it('卡牌读取失败不阻断独立的彩蛋收藏，也不伪报卡牌空态', async () => {
    beginSession('ken')
    mockApiFetch((path, method) => {
      if (path === '/api/v1/collection' && method === 'GET') return json({ error: '卡牌读取失败' }, 503)
      return undefined
    })
    render(<CollectionAlbum progress={{ ...createProgress(), claimedTreasures: [7] }} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('卡牌读取失败')
    expect(screen.queryByText('卡牌收藏还空着')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '萤火音符，查看详情' })).toBeInTheDocument()
  })

  it('加载失败:诚实报错并可重试', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/collection' && method === 'GET') return json({ error: '服务开小差了' }, 500)
      if (path.startsWith('/api/v1/daily-cards') && method === 'GET') return json({ cards: [] })
      return undefined
    })
    const user = userEvent.setup()
    render(<CollectionAlbum />)

    expect(await screen.findByRole('alert')).toHaveTextContent('服务开小差了')
    expect(screen.getByRole('button', { name: '再试一次' })).toBeInTheDocument()

    // 重试成功:恢复正常渲染
    installCollectionServer([makeCard({ id: 'c1', title: '胖哒角色卡' })])
    await user.click(screen.getByRole('button', { name: '再试一次' }))
    expect(await screen.findByRole('button', { name: /胖哒角色卡/ })).toBeInTheDocument()
  })
})
