import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Growth } from './Growth'
import { SettingsPage } from './SettingsPage'
import { ShopPage } from './ShopPage'
import { applyCheckIn, createProgress, type Progress } from '../domain/progress'
import { beginSession, findAccount } from '../domain/accounts'
import { setSessionUser } from '../lib/api/auth'
import { requestProgressResync } from '../lib/api/progressSync'
import { clearLocalData, putRecord } from '../lib/db'
import { mockApiFetch } from '../test/mockAuth'
import { createMockPracticeServer } from '../test/mockPracticeServer'
import i18n from '../i18n'

function renderGrowth(progress: Progress = createProgress(), onView = vi.fn()) {
  const update = vi.fn()
  return {
    ...render(
      <Growth
        progress={progress}
        update={update}
        onView={onView}
        stageReaction={null}
        fireStageReaction={vi.fn()}
      />,
    ),
    update,
    onView,
  }
}

function powerKpiValue(container: HTMLElement): string {
  return container.querySelector('.gw-v8-kpi-pill.is-power b')?.textContent?.trim() ?? ''
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function session(username: string) {
  beginSession(username)
  setSessionUser({ id: `mock-${username}`, username, displayName: username, roles: ['learner'] })
}

describe('Growth v8 排行与奖杯状态同步及迁移至奖励/设置页的状态契约', () => {
  beforeEach(async () => {
    await clearLocalData()
    localStorage.clear()
    sessionStorage.clear()
    session('test')
    await i18n.changeLanguage('zh')
  })

  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    await i18n.changeLanguage('zh')
  })

  it('排行与奖杯页严格聚焦小队排行领奖台、五阶奖杯柜与三级成就徽章，不再混入展示台/知识卡/故事章节', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const onView = vi.fn()
    const { update } = renderGrowth(createProgress(), onView)
    const user = userEvent.setup()

    const hero = screen.getByRole('banner', { name: '排行与奖杯总览' })
    const leaderboard = screen.getByRole('region', { name: /小队排行榜/ })
    const trophies = screen.getByRole('region', { name: /我的荣誉奖杯/ })
    const badges = screen.getByRole('region', { name: /练习成就徽章/ })

    expect(hero.compareDocumentPosition(leaderboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(leaderboard.compareDocumentPosition(trophies) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(trophies.compareDocumentPosition(badges) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(leaderboard).getByLabelText('前三名领奖台')).toBeInTheDocument()

    // 已下线或迁移至 #shop / #settings 的模块不再出现在 #growth
    expect(screen.queryByRole('button', { name: '换装' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /故事章节/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /每日冒险知识卡/ })).not.toBeInTheDocument()

    // 点击任意五阶奖杯可展开/收起明细并跳转技能中心，且不产生进度写副作用
    const trophyS = within(trophies).getByRole('button', { name: /钻石 S/ })
    expect(trophyS).toHaveAttribute('aria-expanded', 'false')
    await user.click(trophyS)
    expect(trophyS).toHaveAttribute('aria-expanded', 'true')
    const detail = screen.getByRole('region', { name: /钻石 S 明细/ })
    await user.click(within(detail).getByRole('button', { name: /前往技能中心/ }))
    expect(onView).toHaveBeenCalledWith('skills')
    await user.click(trophyS)
    expect(trophyS).toHaveAttribute('aria-expanded', 'false')
    expect(update).not.toHaveBeenCalled()
  })

  it('在积分与奖励页保持展示台居首，舞台背景切换与积分探险寻宝默认精简折叠、按需展开', async () => {
    mockApiFetch(createMockPracticeServer().handler)
    session('ken')
    const update = vi.fn()
    const user = userEvent.setup()
    render(
      <ShopPage
        progress={{ ...createProgress(), expeditionStep: 2 }}
        update={update}
        stageReaction={null}
        fireStageReaction={vi.fn()}
      />,
    )

    const stageHub = screen.getByRole('region', { name: '我的专属展示台与积分' })
    const bgToggle = screen.getByRole('button', { name: '舞台背景切换' })
    expect(bgToggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: '舞台背景选择' })).not.toBeInTheDocument()

    await user.click(bgToggle)
    const bgDrawer = screen.getByRole('region', { name: '舞台背景选择' })
    expect(stageHub.compareDocumentPosition(bgDrawer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.click(within(bgDrawer).getByRole('button', { name: '完成' }))
    expect(screen.queryByRole('region', { name: '舞台背景选择' })).not.toBeInTheDocument()
    expect(bgToggle).toHaveAttribute('aria-expanded', 'false')

    // 积分探险寻宝未到待开宝箱站时默认折叠，点开后展示 7 格进度
    const expeditionToggle = screen.getByRole('button', { name: /积分探险寻宝与道具合成/ })
    expect(expeditionToggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(expeditionToggle)
    expect(expeditionToggle).toHaveAttribute('aria-expanded', 'true')
    const expeditionBox = screen.getByRole('region', { name: '探险寻宝与积分流水' })
    expect(expeditionBox).toHaveTextContent('本段已走 2 / 7 格 · 再走 5 格遇见惊喜宝箱')
    await user.click(expeditionToggle)
    expect(expeditionToggle).toHaveAttribute('aria-expanded', 'false')
    expect(update).not.toHaveBeenCalled()
  })

  it('在个人主页与设置页诚实标注库存拥有的金色惊喜蛋且不编造工坊来源，支持展开乐力逐项明细', async () => {
    const server = createMockPracticeServer()
    server.seedSkillRating('single-note', 'S')
    server.seedSkillRating('melody-flow', 'B')
    mockApiFetch(server.handler)
    const user = userEvent.setup()

    render(
      <SettingsPage
        account={findAccount('test')!}
        roles={['learner']}
        progress={{
          ...createProgress(),
          inventory: ['egg-golden'],
          allocatedStats: { rhythm: 3 },
          passedScoreKeysByTechnique: { 'single-note': ['one', 'two'] },
          craftedTechniqueIds: ['melody-flow'],
        }}
        syncState="synced"
        onView={vi.fn()}
        onLogout={vi.fn()}
      />,
    )

    // 彩蛋收藏盒：已拥有金色惊喜蛋显示「已收入珍藏」，不虚构工坊或里程碑站次
    const eggCell = screen.getByAltText('金色惊喜蛋').closest('.set-v8-egg-cell')!
    expect(eggCell).toHaveTextContent('金色惊喜蛋')
    expect(eggCell).toHaveTextContent('已收入珍藏')

    // 乐力值面板：合并服务端已掌握技巧与本机属性/旧升级，总计 85，点开 <details> 查看逐项来源
    const powerCard = screen.getByRole('region', { name: /乐力值与成长构成/ })
    await waitFor(() => expect(powerCard.querySelector('.set-v8-power-num b')).toHaveTextContent(/^85$/))
    expect(powerCard).toHaveTextContent('点亮掌握技巧（2 项 ×20）')
    expect(powerCard).toHaveTextContent('历史技巧进阶（1 次 ×15）')

    const summary = within(powerCard).getByText('展开查看逐项乐力来源')
    await user.click(summary)
    const details = powerCard.querySelector('details')!
    expect(details).toHaveAttribute('open')
    expect(details).toHaveTextContent('节奏心跳 ×3')
    expect(details).toHaveTextContent('单音音高')
    expect(details).toHaveTextContent('旋律连贯')
    expect(
      [...details.querySelectorAll('li b')].reduce((sum, item) => sum + Number(item.textContent), 0),
    ).toBe(85)
  })

  it('uses the cloud weekly goal before old local progress inside collapsible weekly summary', async () => {
    setSessionUser({
      id: 'test',
      username: 'test',
      displayName: 'test',
      roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, weeklySessions: 7, timezone: 'Asia/Shanghai', onboardingCompletedAt: null },
    })
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
    renderGrowth({ ...createProgress(), weeklyGoalSessions: 3, checkIns: [{ date: today, source: 'manual' }] })

    const weeklyFold = screen.getByRole('region', { name: '本周进步摘要' })
    await userEvent.setup().click(within(weeklyFold).getByRole('button', { name: /本周进步摘要/ }))
    expect(await within(weeklyFold).findByText('目标 14%')).toBeInTheDocument()
  })

  it('reads mastered skills from GET skills with expected user header and gives a fresh local archive nonzero power without writes', async () => {
    const server = createMockPracticeServer()
    server.seedSkillRating('chord', 'S')
    let expectedUsername: string | null = null
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/skills') expectedUsername = new Headers(init?.headers).get('x-tingxian-expected-user')
      return server.handler(path, method, body, init)
    })
    const progress = createProgress()
    const original = structuredClone(progress)
    const { container, update } = renderGrowth(progress)

    await waitFor(() => expect(powerKpiValue(container)).toBe('20 · Lv.1'))
    expect(expectedUsername).toBe('test')

    // S 级奖杯自动点亮且「技巧开拓者」三级成就徽章升至 Lv.1
    const trophies = screen.getByRole('region', { name: /我的荣誉奖杯/ })
    expect(within(trophies).getByRole('button', { name: /钻石 S · 已获得/ })).toBeInTheDocument()
    expect(screen.getByRole('article', { name: '技巧开拓者 Lv.1' })).toBeInTheDocument()

    // 切换至乐力值榜时，排行榜分值同步展示 ⚡ 20
    const leaderboard = screen.getByRole('region', { name: /小队排行榜/ })
    await userEvent.setup().click(within(leaderboard).getByRole('button', { name: '乐力值榜 ⚡' }))
    expect(within(leaderboard).getAllByText('⚡ 20').length).toBeGreaterThan(0)

    expect(update).not.toHaveBeenCalled()
    expect(progress).toEqual(original)
    expect(server.calls.filter((call) => call.method !== 'GET')).toEqual([])
  })

  it('deduplicates server mastery and local skills while preserving local LV upgrade and stat contributions', async () => {
    const server = createMockPracticeServer()
    server.seedSkillRating('single-note', 'S')
    server.seedSkillRating('melody-flow', 'B')
    mockApiFetch(server.handler)
    const { container } = renderGrowth({
      ...createProgress(),
      allocatedStats: { rhythm: 3 },
      passedScoreKeysByTechnique: { 'single-note': ['one', 'two'] },
      craftedTechniqueIds: ['melody-flow'],
    })

    // 3×10(属性) + 2×20(去重掌握) + 1×15(单音 LV2 旧进阶) = 85
    await waitFor(() => expect(powerKpiValue(container)).toBe('85 · Lv.1'))
    const badge = screen.getByRole('article', { name: '技巧开拓者 Lv.1' })
    expect(badge).toHaveTextContent('2 / 3 项')
  })

  it('keeps local power on remote skills failure and refreshes when progress resync triggers', async () => {
    const server = createMockPracticeServer()
    server.seedSkillRating('chord', 'B')
    const first = deferred<Response>()
    let reads = 0
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/skills' && ++reads === 1) return first.promise
      return server.handler(path, method, body, init)
    })
    const { container } = renderGrowth({ ...createProgress(), allocatedStats: { rhythm: 1 } })

    expect(powerKpiValue(container)).toBe('10 · Lv.1')
    await act(async () => {
      first.resolve(new Response(JSON.stringify({ error: 'offline' }), { status: 503 }))
    })
    expect(powerKpiValue(container)).toBe('10 · Lv.1')

    // 触发同步重试后成功合并服务端技能 (+20 -> 30)
    act(() => {
      requestProgressResync()
    })
    await waitFor(() => expect(powerKpiValue(container)).toBe('30 · Lv.1'))
  })

  it('refreshes on progress sync and ignores superseded responses', async () => {
    const stale = deferred<Response>()
    const server = createMockPracticeServer()
    server.seedSkillRating('chord', 'D')
    let reads = 0
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/skills' && ++reads === 1) return stale.promise
      return server.handler(path, method, body, init)
    })
    const { container } = renderGrowth()
    act(() => {
      requestProgressResync()
    })
    await waitFor(() => expect(powerKpiValue(container)).toBe('20 · Lv.1'))
    await act(async () => {
      stale.resolve(new Response(JSON.stringify({ skills: [], currentScore: null })))
    })
    expect(powerKpiValue(container)).toBe('20 · Lv.1')
  })

  it('discards delayed responses from a previous session even after the same username signs in again', async () => {
    const delayed = deferred<Response>()
    const server = createMockPracticeServer()
    server.seedSkillRating('chord', 'S')
    mockApiFetch((path, method, body, init) =>
      path === '/api/v1/skills' ? delayed.promise : server.handler(path, method, body, init),
    )
    const { container } = renderGrowth()
    session('ken')
    session('test')
    await act(async () => {
      delayed.resolve(server.handler('/api/v1/skills', 'GET', {})!)
    })
    expect(powerKpiValue(container)).toBe('0 · Lv.1')
  })

  it('ignores unmounted reads and unsubscribes from progress sync', async () => {
    const delayed = deferred<Response>()
    let reads = 0
    mockApiFetch((path) => {
      if (path !== '/api/v1/skills') return undefined
      reads += 1
      return delayed.promise
    })
    const { unmount } = renderGrowth()
    unmount()
    act(() => {
      requestProgressResync()
    })
    await act(async () => {
      delayed.resolve(new Response(JSON.stringify({ skills: [], currentScore: null })))
    })
    expect(reads).toBe(1)
  })

  it('keeps zero musical power for ordinary manual timer check-ins while lighting streak/check-in badges honestly', async () => {
    mockApiFetch(createMockPracticeServer().handler)
    const { container } = renderGrowth(applyCheckIn(createProgress(), '2026-10-28', 'manual', 30))

    await waitFor(() => expect(powerKpiValue(container)).toBe('0 · Lv.1'))
    const trophies = screen.getByRole('region', { name: /我的荣誉奖杯/ })
    expect(trophies).toHaveTextContent('完成老师技能评级，点亮你的第一枚奖章。')

    await act(async () => {
      await i18n.changeLanguage('en')
    })
    expect(screen.getByRole('region', { name: /My Honor Trophies/ })).toHaveTextContent(
      'Complete a teacher skill rating to earn your first medal.',
    )
  })

  it('translates leaderboard, trophies and achievement badges without translating learner display name or reloading skills', async () => {
    const server = createMockPracticeServer()
    server.seedSkillRating('chord', 'S')
    let reads = 0
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/skills') reads += 1
      return server.handler(path, method, body, init)
    })
    const { container } = renderGrowth({ ...createProgress(), allocatedStats: { rhythm: 1 }, inventory: ['medal-b'] })

    await waitFor(() => expect(powerKpiValue(container)).toBe('30 · Lv.1'))
    const initialSelfName = container.querySelector('.gw-v8-podium-slot.is-self .gw-v8-podium-name')?.textContent ?? ''
    expect(initialSelfName).toContain('测试学员')
    await act(async () => {
      await i18n.changeLanguage('en')
    })

    expect(screen.getByRole('heading', { name: 'Leaderboard & Trophies' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: /Squad Leaderboard/ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: /My Honor Trophies/ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: /Practice Achievement Badges/ })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Gold medal', exact: true })).toBeInTheDocument()
    expect(screen.getAllByText(/测试学员/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/胖哒/).length).toBeGreaterThan(0)
    expect(reads).toBe(1)
  })

  it('reuses local weekly time and goal check-ins inside collapsible weekly summary without treating attendance as mastery', async () => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
    await putRecord('sessions', {
      id: 'growth-week-session',
      sessionId: 'growth-week-session',
      date: today,
      seconds: 1500,
    })
    mockApiFetch(createMockPracticeServer().handler)

    const { container } = renderGrowth()
    const weeklyFold = screen.getByRole('region', { name: '本周进步摘要' })
    await userEvent.setup().click(within(weeklyFold).getByRole('button', { name: /本周进步摘要/ }))

    const innerSummary = weeklyFold.querySelector('[data-source="local"]')!
    expect(innerSummary).toBeTruthy()
    await waitFor(() => expect(innerSummary).toHaveAttribute('data-status', 'ready'))
    expect(weeklyFold).toHaveTextContent('25 分钟')
    expect(weeklyFold).toHaveTextContent('0 次')
    expect(powerKpiValue(container)).toBe('0 · Lv.1')
  })
})
