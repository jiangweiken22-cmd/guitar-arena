import { useLayoutEffect } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import { ChestEntryCard, chestEntryCopy } from './ChestEntryCard'
import { ChestExperience, ChestFigure, ChestRewardList } from './ChestExperience'
import type {
  ChestAssetView,
  ChestClaimOutcome,
  ChestRewardBundle,
  ChestV2State,
} from '../../lib/api/chests'
import { mockApiFetch } from '../../test/mockAuth'

/**
 * P4 宝箱开启 v2 UI(契约对齐 server/chests.mjs + server/routes-rewards.mjs):
 * 状态机渲染 / 跳过动画(不跳过 claim) / claim 幂等防重复 / 静态位图兜底与素材 honest 状态 /
 * prefers-reduced-motion 静态切换 / 入口卡。
 * 服务端由本文件的内存 mock 模拟(mockApiFetch 覆盖 /api/v1/chests/v2/*)。
 */

const DATE = '2026-09-15'

const REWARD: ChestRewardBundle = {
  source: '每日宝箱',
  version: 2,
  awardedAt: '2026-09-15T10:00:00.000Z',
  points: { amount: 30, tier: 'daily' },
  item: { itemId: 'cape-star', name: '星星披风', tier: 'rare' },
  egg: { eggId: 'egg-golden', name: '金色音符彩蛋' },
  card: {
    rarity: 'rare',
    spec: { sourceId: 'test-knowledge-card', type: 'knowledge', title: '金色彩蛋卡', rarity: 'rare', description: '卡牌兼容展示夹具。' },
  },
}

const OUTCOME: ChestClaimOutcome = {
  claimedAt: '2026-09-15T10:01:00.000Z',
  pointsCredited: 30,
  itemGranted: true,
  itemDuplicatePoints: 0,
  eggGranted: true,
  eggDuplicatePoints: 0,
  cardStatus: 'granted',
  cardGranted: true,
  cardDuplicate: false,
  cardCompensationPoints: 0,
}

const MISSING_ASSETS: ChestAssetView[] = ['closed', 'shaking', 'ajar', 'open', 'reward-reveal']
  .map((state) => ({ state: state as ChestAssetView['state'], status: 'missing' }))

type MockSpec = {
  entitled?: boolean
  state?: ChestV2State
  assets?: ChestAssetView[]
  /** claim 响应人为延迟(毫秒),用于构造「连点」并发窗口。 */
  claimDelayMs?: number
}

function createChestV2Mock(spec: MockSpec = {}) {
  const mock = {
    entitled: spec.entitled ?? true,
    state: (spec.state ?? 'ready') as ChestV2State,
    reward: (spec.state === 'revealed' ? REWARD : null) as ChestRewardBundle | null,
    assets: spec.assets ?? MISSING_ASSETS,
    calls: [] as Array<{ path: string; method: string; idempotencyKey: string | null }>,
    beginCalls: 0,
    revealCalls: 0,
    claimCalls: 0,
  }

  const view = () => ({
    date: DATE,
    state: mock.state,
    reward: mock.reward,
    characterSnapshot: { characterId: 'char-panda', characterVersion: 'v1', name: '胖哒', role: 'protagonist', assetUrl: null },
    assets: mock.assets,
    openedAt: '2026-09-15T09:59:00.000Z',
    revealedAt: mock.reward ? '2026-09-15T10:00:00.000Z' : null,
    claimedAt: mock.reward?.outcome ? mock.reward.outcome.claimedAt : null,
  })

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const handler = (path: string, method: string, _body: Record<string, unknown>, init?: RequestInit) => {
    const clean = path.split('?')[0]
    if (!clean.startsWith('/api/v1/chests/v2/')) return undefined
    const headers = (init?.headers ?? {}) as Record<string, string>
    mock.calls.push({ path: clean, method, idempotencyKey: headers['idempotency-key'] ?? null })

    if (clean === '/api/v1/chests/v2/daily' && method === 'GET') return json(view())

    if (clean === '/api/v1/chests/v2/daily/begin-open' && method === 'POST') {
      mock.beginCalls += 1
      if (!mock.entitled) return json({ error: '这一天还没有宝箱，先完成打卡吧', state: 'locked' }, 409)
      if (mock.state === 'ready') { mock.state = 'opening'; return json(view(), 201) }
      if (mock.state === 'opening') return json({ ...view(), alreadyOpening: true })
      return json({ ...view(), alreadyAdvanced: true })
    }

    if (clean === '/api/v1/chests/v2/daily/reveal' && method === 'POST') {
      mock.revealCalls += 1
      if (!mock.entitled) return json({ error: '这一天还没有宝箱，先完成打卡吧', state: 'locked' }, 409)
      if (mock.state === 'ready' || mock.state === 'opening') {
        mock.state = 'revealed'
        mock.reward = REWARD
        return json(view(), 201)
      }
      if (mock.state === 'revealed') return json({ ...view(), alreadyRevealed: true })
      return json({ ...view(), alreadyClaimed: true })
    }

    if (clean === '/api/v1/chests/v2/daily/claim' && method === 'POST') {
      mock.claimCalls += 1
      const respond = () => {
        if (!mock.entitled) return json({ error: '这一天还没有宝箱，先完成打卡吧', state: 'locked' }, 409)
        if (mock.state === 'ready' || mock.state === 'opening' || mock.state === 'revealed') {
          mock.state = 'claimed'
          mock.reward = { ...(mock.reward ?? REWARD), outcome: OUTCOME }
          return json({ ...view(), points: 320 }, 201)
        }
        return json({ ...view(), alreadyClaimed: true, points: 320 })
      }
      const delay = spec.claimDelayMs ?? 0
      if (delay > 0) return new Promise<Response>((resolve) => setTimeout(() => resolve(respond()), delay))
      return respond()
    }

    return undefined
  }

  return { mock, handler }
}

afterEach(() => cleanup())

describe('宝箱开启 v2:状态机渲染', () => {
  it('locked:展示今日目标进度与「去练习」,不开箱', async () => {
    const { mock, handler } = createChestV2Mock({ entitled: false })
    mock.state = 'locked'
    mockApiFetch(handler)
    const user = userEvent.setup()
    let goPractice = 0
    render(
      <ChestExperience
        open
        onClose={() => undefined}
        goalProgress={{ todaySeconds: 8 * 60, goalMinutes: 20 }}
        onGoPractice={() => { goPractice += 1 }}
      />,
    )

    expect(await screen.findByText('宝箱在等你今天的琴声')).toBeInTheDocument()
    expect(screen.getByText('未解锁')).toBeInTheDocument()
    expect(screen.getByText('今日已练 8 / 20 分钟')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /开启宝箱/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /去练习/ }))
    expect(goPractice).toBe(1)
  })

  it('完整流程:ready → opening → revealed(奖励 + 稀有度) → claim → claimed', async () => {
    const { mock, handler } = createChestV2Mock({ state: 'ready' })
    mockApiFetch(handler)
    const user = userEvent.setup()
    let closed = 0
    let claimedView: string | null = null
    render(
      <ChestExperience
        open
        onClose={() => { closed += 1 }}
        timings={{ openingMs: 20 }}
        onClaimed={(view) => { claimedView = view.state }}
      />,
    )

    // ready
    expect(await screen.findByText('今日宝箱已解锁！')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '开启宝箱' }))
    expect(mock.beginCalls).toBe(1)

    // opening:摇晃 + 跳过动画可用
    expect(await screen.findByText('听，宝箱在轻轻摇晃…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '跳过动画' })).toBeInTheDocument()

    // 摇晃到点自动 reveal(不入账)
    expect(await screen.findByText('哇，宝箱打开啦！')).toBeInTheDocument()
    expect(mock.revealCalls).toBe(1)
    expect(mock.claimCalls).toBe(0) // reveal 只定奖不入账
    expect(screen.getByText('胖哒 为你鼓掌：今天的练习真闪亮。')).toBeInTheDocument()
    expect(screen.getByText('+30 积分')).toBeInTheDocument()
    expect(screen.getByText('星星披风')).toBeInTheDocument()
    expect(screen.getByText('新道具')).toBeInTheDocument()
    expect(screen.getByText('金色彩蛋卡')).toBeInTheDocument()
    expect(screen.getByText('稀有')).toBeInTheDocument()
    expect(screen.getByText('金色音符彩蛋')).toBeInTheDocument()
    expect(screen.getByText('彩蛋 · 稀有')).toBeInTheDocument()
    // 计划红线:绝不出现准确率类 UI
    expect(screen.queryByText(/准确率/)).not.toBeInTheDocument()

    // claim:收下奖励才入账
    await user.click(screen.getByRole('button', { name: '收下奖励' }))
    expect(await screen.findByText('奖励已收好！')).toBeInTheDocument()
    expect(mock.claimCalls).toBe(1)
    expect(screen.getByText(/今日共进账 \+30 积分/)).toBeInTheDocument()
    expect(screen.getByText(/今日共进账 \+30 积分/)).toBeInTheDocument()
    expect(screen.queryByText(/漫画|小剧场|画师/)).not.toBeInTheDocument()
    expect(claimedView).toBe('claimed')

    await user.click(screen.getByRole('button', { name: '收下啦' }))
    expect(closed).toBe(1)
  })

  it('ready/opening:宝箱视觉内显示「未揭晓」悬念条;reveal 后奖励卡注明获得方式(随机掉落)', async () => {
    const { handler } = createChestV2Mock({ state: 'ready' })
    mockApiFetch(handler)
    const user = userEvent.setup()
    render(<ChestExperience open onClose={() => undefined} timings={{ openingMs: 20 }} />)

    // ready:悬念条只承诺当前奖池支持的三个类别。
    expect(await screen.findByText('今日宝箱已解锁！')).toBeInTheDocument()
    const mystery = screen.getByLabelText('宝箱里的奖励还未揭晓')
    expect(mystery).toHaveTextContent('积分')
    expect(mystery).toHaveTextContent('道具')
    expect(mystery).not.toHaveTextContent('卡牌')
    expect(mystery).toHaveTextContent('彩蛋')
    expect(screen.getAllByText('未揭晓')).toHaveLength(3)

    // opening:仍在视觉内保持悬念
    await user.click(screen.getByRole('button', { name: '开启宝箱' }))
    expect(await screen.findByText('听，宝箱在轻轻摇晃…')).toBeInTheDocument()
    expect(screen.getByLabelText('宝箱里的奖励还未揭晓')).toBeInTheDocument()

    // revealed:悬念条撤下,每张小惊喜卡注明获得方式
    expect(await screen.findByText('哇，宝箱打开啦！')).toBeInTheDocument()
    expect(screen.queryByLabelText('宝箱里的奖励还未揭晓')).not.toBeInTheDocument()
    const sources = screen.getAllByText('每日宝箱 · 随机掉落')
    expect(sources.length).toBeGreaterThanOrEqual(4) // 积分 + 道具 + 卡牌 + 彩蛋
  })

  it('mutation 都带 Idempotency-Key', async () => {
    const { mock, handler } = createChestV2Mock({ state: 'ready' })
    mockApiFetch(handler)
    const user = userEvent.setup()
    render(<ChestExperience open onClose={() => undefined} timings={{ openingMs: 10 }} />)

    await user.click(await screen.findByRole('button', { name: '开启宝箱' }))
    await screen.findByText('哇，宝箱打开啦！')
    await user.click(screen.getByRole('button', { name: '收下奖励' }))
    await screen.findByText('奖励已收好！')

    const mutations = mock.calls.filter((call) => call.method === 'POST')
    expect(mutations).toHaveLength(3)
    for (const call of mutations) expect(call.idempotencyKey).toBeTruthy()
  })
})

describe('宝箱开启 v2:跳过动画与 claim 幂等', () => {
  it('旧漫画卡在揭晓和退役领取后均隐藏，积分、道具和彩蛋保持可见', () => {
    const oldReward = { ...REWARD, card: { ...REWARD.card!, spec: { ...REWARD.card!.spec!, type: 'comic', title: '已退役漫画奖励' } } }
    const { rerender } = render(<ChestRewardList reward={oldReward} />)
    expect(screen.queryByText('已退役漫画奖励')).not.toBeInTheDocument()
    rerender(<ChestRewardList reward={{ ...oldReward, outcome: { ...OUTCOME, cardStatus: 'retired', cardGranted: false } }} />)
    expect(screen.queryByText('已退役漫画奖励')).not.toBeInTheDocument()
    expect(screen.getByText('+30 积分')).toBeInTheDocument()
    expect(screen.getByText('星星披风')).toBeInTheDocument()
    expect(screen.getByText('金色音符彩蛋')).toBeInTheDocument()
  })

  it('「跳过动画」直达 reveal,但仍须亲手点「收下奖励」才入账', async () => {
    const { mock, handler } = createChestV2Mock({ state: 'ready' })
    mockApiFetch(handler)
    const user = userEvent.setup()
    render(<ChestExperience open onClose={() => undefined} timings={{ openingMs: 60_000 }} />)

    await user.click(await screen.findByRole('button', { name: '开启宝箱' }))
    await screen.findByText('听，宝箱在轻轻摇晃…')
    await user.click(screen.getByRole('button', { name: '跳过动画' }))

    // 直达 reveal;动画计时器(60s)不影响
    expect(await screen.findByText('哇，宝箱打开啦！')).toBeInTheDocument()
    expect(mock.revealCalls).toBe(1)
    expect(mock.claimCalls).toBe(0) // 跳过动画 ≠ 跳过服务端确认

    await user.click(screen.getByRole('button', { name: '收下奖励' }))
    await screen.findByText('奖励已收好！')
    expect(mock.claimCalls).toBe(1)
  })

  it('连点「收下奖励」只发一次 claim(in-flight 锁);重开已领取视图不再出现领取按钮', async () => {
    const { mock, handler } = createChestV2Mock({ state: 'revealed', claimDelayMs: 50 })
    mockApiFetch(handler)
    const user = userEvent.setup()
    const { unmount } = render(<ChestExperience open onClose={() => undefined} />)

    const claimButton = await screen.findByRole('button', { name: '收下奖励' })
    await user.click(claimButton)
    await user.click(claimButton) // 第一次还在飞,第二击被锁拦下
    await user.click(claimButton)
    await screen.findByText('奖励已收好！')
    expect(mock.claimCalls).toBe(1)

    // 刷新/重开:服务端已是 claimed → 只展示已领取结果
    unmount()
    render(<ChestExperience open onClose={() => undefined} />)
    expect(await screen.findByText('奖励已收好！')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '收下奖励' })).not.toBeInTheDocument()
    expect(screen.getByText(/今日共进账 \+30 积分/)).toBeInTheDocument()
  })

  it('claimed 是已领取终态，展示入账结果且不能再次领取', async () => {
    const { mock, handler } = createChestV2Mock({ state: 'claimed' })
    mock.reward = { ...REWARD, outcome: OUTCOME }
    mockApiFetch(handler)
    const { container } = render(<ChestExperience open onClose={() => undefined} />)
    expect(await screen.findByText('奖励已收好！')).toBeInTheDocument()
    expect(screen.getByText(/今日共进账 \+30 积分/)).toBeInTheDocument()
    expect(container.ownerDocument.querySelector('.chest-figure-asset--open')).not.toBeNull()
    expect(screen.queryByRole('button', { name: '收下奖励' })).not.toBeInTheDocument()
    expect(mock.claimCalls).toBe(0)
  })
})

describe('宝箱开启 v2:降级路径与减少动态', () => {
  it('五状态素材未就绪时用静态位图兜底;素材 ready 时用 Kimi 图;generating 时如实提示', async () => {
    // missing → 静态位图兜底(AppDialog portal 到 body,用 document 查询)
    const missing = createChestV2Mock({ state: 'ready' })
    mockApiFetch(missing.handler)
    const { unmount } = render(<ChestExperience open onClose={() => undefined} />)
    await screen.findByText('今日宝箱已解锁！')
    const fallbackImg = document.querySelector('[data-visual="fallback"]')
    expect(fallbackImg).not.toBeNull()
    expect(fallbackImg).toHaveAttribute('src', './assets/generated/prototype-chest-closed-20261001-transparent.png')
    expect(document.querySelector('[data-visual="asset"]')).toBeNull()
    unmount()

    // closed 素材 ready → 用图
    const withAsset = createChestV2Mock({
      state: 'ready',
      assets: MISSING_ASSETS.map((asset) =>
        asset.state === 'closed' ? { ...asset, status: 'ready', assetPath: '/media/chest/closed.svg' } : asset),
    })
    mockApiFetch(withAsset.handler)
    render(<ChestExperience open onClose={() => undefined} />)
    await screen.findByText('今日宝箱已解锁！')
    const img = document.querySelector('[data-visual="asset"]')
    expect(img).not.toBeNull()
    expect(img).toHaveAttribute('src', '/media/chest/closed.svg')
    cleanup()

    // generating → 诚实「素材生成中」提示 + 静态位图兜底
    const generating = createChestV2Mock({
      state: 'ready',
      assets: MISSING_ASSETS.map((asset) => asset.state === 'closed' ? { ...asset, status: 'generating' } : asset),
    })
    mockApiFetch(generating.handler)
    render(<ChestExperience open onClose={() => undefined} />)
    await screen.findByText('今日宝箱已解锁！')
    expect(screen.getByText('专属宝箱素材还在绘制中')).toBeInTheDocument()
    expect(document.querySelector('[data-visual="fallback"]')).not.toBeNull()
  })

  it('摇晃阶段优先引用 20261001 原型批次位图,加载失败逐级降级到并存期旧图与通用位图', async () => {
    // opening 状态 → phase shaking → 链首 prototype-chest-shaking-20261001-transparent.png,
    // onError 降级 chest-shaking-20260916.webp(并存期) → chest-closed-20260907.webp(通用位图)
    const { handler } = createChestV2Mock({ state: 'opening' })
    mockApiFetch(handler)
    render(<ChestExperience open onClose={() => undefined} timings={{ openingMs: 60_000 }} />)
    await screen.findByText('听，宝箱在轻轻摇晃…')
    const img = document.querySelector('[data-visual="fallback"]')
    expect(img).not.toBeNull()
    expect(img).toHaveAttribute('src', './assets/generated/prototype-chest-shaking-20261001-transparent.png')
    fireEvent.error(img!)
    expect(document.querySelector('[data-visual="fallback"]')).toHaveAttribute('src', './assets/generated/chest-shaking-20260916.webp')
    fireEvent.error(document.querySelector('[data-visual="fallback"]')!)
    expect(document.querySelector('[data-visual="fallback"]')).toHaveAttribute('src', './assets/generated/chest-closed-20260907.webp')
  })

  it('首图在挂载 passive effect 前失败时仍推进降级，不被延迟清零跳回链首', () => {
    function FailDuringCommit() {
      useLayoutEffect(() => {
        document.querySelector('[data-visual="fallback"]')!.dispatchEvent(new Event('error'))
      }, [])
      return <ChestFigure phase="shaking" />
    }

    render(<FailDuringCommit />)

    expect(document.querySelector('[data-visual="fallback"]')).toHaveAttribute('src', './assets/generated/chest-shaking-20260916.webp')
  })

  it('prefers-reduced-motion:不播放摇晃,opening 静态直达 reveal(无需点跳过)', async () => {
    const originalMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    })
    try {
      const { mock, handler } = createChestV2Mock({ state: 'ready' })
      mockApiFetch(handler)
      const user = userEvent.setup()
      // 即使摇晃时长很长,减少动态也应立即静态切换
      render(<ChestExperience open onClose={() => undefined} timings={{ openingMs: 60_000 }} />)

      await user.click(await screen.findByRole('button', { name: '开启宝箱' }))
      expect(await screen.findByText('哇，宝箱打开啦！')).toBeInTheDocument()
      expect(mock.revealCalls).toBe(1)
    } finally {
      if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
    }
  })
})

describe('宝箱开启 v2:入口卡', () => {
  it('按状态显示文案;点击打开抽屉,关闭后刷新视图', async () => {
    const { mock, handler } = createChestV2Mock({ state: 'ready' })
    mockApiFetch(handler)
    const user = userEvent.setup()
    render(<ChestEntryCard />)

    const entry = await screen.findByRole('button', { name: /今日宝箱已解锁/ })
    await user.click(entry)
    expect(await screen.findByRole('dialog', { name: '每日宝箱' })).toBeInTheDocument()
    expect(await screen.findByText('今日宝箱已解锁！')).toBeInTheDocument()

    const getsBefore = mock.calls.filter((call) => call.method === 'GET').length
    await user.click(screen.getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日宝箱' })).not.toBeInTheDocument())
    await waitFor(() => {
      expect(mock.calls.filter((call) => call.method === 'GET').length).toBeGreaterThan(getsBefore)
    })
  })

  it('locked 入口卡带目标进度条;claimed 状态显示已领取', async () => {
    expect(chestEntryCopy('locked', 'ready').note).toContain('完成今日练习目标')
    expect(chestEntryCopy('revealed', 'ready').note).toContain('奖励还没收下')
    expect(chestEntryCopy('claimed', 'ready').note).toContain('明天完成目标')
    expect(chestEntryCopy('claimed', 'ready').title).toBe('今日宝箱已领取')

    const locked = createChestV2Mock({ entitled: false, state: 'locked' })
    mockApiFetch(locked.handler)
    const { container } = render(<ChestEntryCard goalProgress={{ todaySeconds: 5 * 60, goalMinutes: 20 }} />)
    expect(await screen.findByText('完成今日练习目标后解锁')).toBeInTheDocument()
    expect(container.querySelector('.chest-entry__bar')).not.toBeNull()
  })
})
