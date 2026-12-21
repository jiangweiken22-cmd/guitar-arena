import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { createProgress, type CheckIn, type Progress } from './domain/progress'
import { clearLocalData, getRecord, putRecord } from './lib/db'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

/* P13 Duolingo 式坚持体验集成测试:
   今天的 3 步渲染与勾选 / 连续保护 UI(自动消耗·鼓励文案) / 回归卡出现条件 /
   个人最佳计算 / 章节解锁互动与重播 / 每周小演出卡。
   服务端由 test/mockPracticeServer.ts 内存模拟;文案纪律:断签/回归不出现惩罚措辞。 */

function shanghaiToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

function shiftDate(date: string, delta: number): string {
  return new Date(new Date(`${date}T12:00:00Z`).getTime() + delta * 86_400_000).toISOString().slice(0, 10)
}

/** 本周(周一起)第 n 天(0=周一)的日期标签。 */
function thisWeekDay(offset: number): string {
  const today = shanghaiToday()
  const value = new Date(`${today}T12:00:00Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1 + offset)
  return value.toISOString().slice(0, 10)
}

async function seedProgress(checkInDates: string[], patch: Partial<Progress> = {}): Promise<void> {
  const progress = createProgress()
  const checkIns: CheckIn[] = checkInDates.map((date) => ({ date, source: 'recognized' }))
  await putRecord('progress', { ...progress, ...patch, checkIns, id: 'current' })
}

/* 显式模拟新计时器已观测的原始活动，不把旧累计秒数升级成活动证据。
   测试时钟固定在上海中午之后，完整区间落在同一天且不在未来。 */
async function seedTimer(minutes = 30) {
  const endedMs = Date.parse(`${shanghaiToday()}T12:00:00+08:00`)
  window.localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
    sessionId: `test-timer:test-score-key:${minutes}`,
    userId: 'ken',
    scoreId: 'test-score-key',
    scoreKey: 'test-score-key',
    startedAt: new Date(endedMs - minutes * 60_000).toISOString(),
    elapsedSeconds: minutes * 60,
    running: false,
    paused: true,
    saved: false,
    lastActiveAtMs: endedMs,
    activityEvidenceVersion: 1,
    goalActiveIntervals: [{ startedAt: new Date(endedMs - minutes * 60_000).toISOString(), endedAt: new Date(endedMs).toISOString() }],
  }))
}

async function renderHome() {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
}

describe('P13 坚持体验', () => {
  let server: ReturnType<typeof createMockPracticeServer>

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T04:30:00Z'))
    await clearLocalData()
    window.localStorage.clear()
    window.sessionStorage.clear()
    beginSession('ken')
    server = createMockPracticeServer()
    mockApiFetch(server.handler)
    await seedCurrentScoreForTest()
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('今天的 3 步:渲染三步,看谱标记/练满目标/打卡分别勾选', async () => {
    const today = shanghaiToday()
    // 第 ① 步:本地看谱标记(练习页打开曲谱查看器时写入)
    await putRecord('settings', { id: 'p13-score-viewed', dates: [today] })
    await seedTimer(30)
    const user = userEvent.setup()
    await renderHome()

    // 初始:看谱已标记 + 计时已练满目标(两步勾选 2/3),只剩打卡
    const fabBefore = await screen.findByRole('button', { name: '今日挑战 2/3' })
    await user.click(fabBefore)
    const steps = await screen.findByRole('region', { name: '日挑战' })
    expect(within(steps).getByText('看曲谱热身')).toBeInTheDocument()
    expect(within(steps).getByText('专注练琴 30 分钟')).toBeInTheDocument()
    expect(within(steps).getByText('完成今日打卡')).toBeInTheDocument()
    expect(within(steps).getByText('2/3')).toBeInTheDocument()
    expect(within(steps).getByText('30/30m')).toBeInTheDocument()

    // 练满目标并完成打卡 → 三步全部勾选
    await user.click(within(steps).getByRole('button', { name: '前往练习室完成挑战' }))
    const practice = within(await screen.findByRole('main'))
    await practice.findByText('测试练习曲')
    const timer = within(practice.getByRole('region', { name: '练习计时' }))
    expect(await timer.findByText('30:00')).toBeInTheDocument()
    await user.click(timer.getByRole('button', { name: '完成今日打卡' }))
    await expect.poll(async () => getRecord<Progress & { id: string }>('progress', 'current'))
      .toMatchObject({ points: 20, checkIns: [{ date: today }] })
    expect(await practice.findByRole('status')).toHaveTextContent(`已完成今日打卡（${today}）！`)
    expect(server.state.checkins.size).toBe(1)
    expect(server.totalPoints()).toBe(20)

    const navigation = within(screen.getByRole('navigation', { name: '主导航' }))
    await user.click(navigation.getByRole('button', { name: '首页', exact: true }))

    const fabAfter = await screen.findByRole('button', { name: '今日挑战 3/3' })
    await user.click(fabAfter)
    const stepsAfter = await screen.findByRole('region', { name: '日挑战' })
    expect(within(stepsAfter).getByText('3/3')).toBeInTheDocument()
    expect(within(stepsAfter).getAllByText('1/1')).toHaveLength(2)
    expect(within(stepsAfter).getByRole('button', { name: '再去练一会儿' })).toBeInTheDocument()
  })

  it('连续保护:漏打一天自动消耗,连续天数保住且文案鼓励', async () => {
    const today = shanghaiToday()
    // 连续 3 天(d-4/d-3/d-2),昨天漏打 → 打开首页自动消耗保护
    await seedProgress([shiftDate(today, -4), shiftDate(today, -3), shiftDate(today, -2)])
    const user = userEvent.setup()
    await renderHome()
    await user.click(await screen.findByRole('button', { name: /今日挑战/ }))

    const streakPanel = await screen.findByRole('region', { name: '连续练习' })
    expect(within(streakPanel).getByText('连续天数')).toBeInTheDocument()
    expect(within(streakPanel).getByText('3 天')).toBeInTheDocument()
    expect(within(streakPanel).getByText(/连续保护已用掉/)).toBeInTheDocument()
    expect(within(streakPanel).getByText(/明天继续练就能重新开始攒/)).toBeInTheDocument()

    // 消耗已持久化到本地 settings(保护不可购买不可叠加,只有消耗事实)
    await expect.poll(async () => (await getRecord<{ activeGap?: string | null }>('settings', 'p13-streak-shield'))?.activeGap).toBe(shiftDate(today, -1))
    // 没有任何惩罚措辞
    expect(streakPanel).not.toHaveTextContent('失败')
    expect(streakPanel).not.toHaveTextContent('清零')
    expect(streakPanel).not.toHaveTextContent('扣除')
  })

  it('回归机制:≥3 天未练保持零惩罚文案并提供一键轻量热身与继续曲目入口', async () => {
    const today = shanghaiToday()
    await seedProgress([shiftDate(today, -4)])
    const user = userEvent.setup()
    await renderHome()

    expect(await screen.findByText('测试练习曲')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /今日挑战/ }))
    const streakPanel = await screen.findByRole('region', { name: '连续练习' })
    expect(streakPanel).not.toHaveTextContent('扣除')
    expect(streakPanel).not.toHaveTextContent('失败')
    await user.click(screen.getByRole('button', { name: '关闭挑战面板' }))

    // 路线主线卡片提供 30 秒轻量热身药丸 → 打开声音实验室热身弹窗
    await user.click(screen.getByRole('button', { name: '今日弹奏' }))
    await user.click(screen.getByRole('button', { name: '30秒热身' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    cleanup()
    await clearLocalData()
    beginSession('ken')
    mockApiFetch(createMockPracticeServer().handler)
    await seedCurrentScoreForTest()
    await seedProgress([today]) // 今天已练:主线节点标记完成
    await renderHome()
    expect(screen.getByRole('button', { name: '今日弹奏' })).toHaveAttribute('data-state', 'done')
  })

  it('个人最佳:成长页按真实 sessions 与打卡计算,缺数据诚实「还没有」', async () => {
    const today = shanghaiToday()
    await seedProgress([shiftDate(today, -1), today])
    // 本曲 2 次练习;今天两段共 30 分钟练满目标(本地档案 dailyMinutes: 30) → 最快熟悉 1 天;单周最高 30 分钟
    await putRecord('sessions', { id: 'p13-s1', sessionId: 'p13-s1', date: today, seconds: 1200, scoreKey: 'test-score-key' })
    await putRecord('sessions', { id: 'p13-s2', sessionId: 'p13-s2', date: today, seconds: 600, scoreKey: 'test-score-key' })
    const user = userEvent.setup()
    await renderHome()

    await user.click(screen.getAllByRole('button', { name: '奖杯' })[0])
    await user.click(await screen.findByRole('button', { name: /个人最佳纪录/ }))
    const bests = await screen.findByRole('region', { name: '个人最佳' })
    expect(within(bests).getByText('最长连续天数')).toBeInTheDocument()
    expect(within(bests).getByText('2 天')).toBeInTheDocument()
    expect(within(bests).getByText('本曲练习次数')).toBeInTheDocument()
    expect(within(bests).getByText('2 次')).toBeInTheDocument()
    expect(within(bests).getByText('本曲最快熟悉时间')).toBeInTheDocument()
    expect(within(bests).getByText('1 天')).toBeInTheDocument()
    expect(within(bests).getByText('单周最高分钟')).toBeInTheDocument()
    expect(within(bests).getByText('30 分钟')).toBeInTheDocument()
    // 技能没有达标记录 → 诚实显示「还没有」
    expect(within(bests).getByText('技能成长数量')).toBeInTheDocument()
    expect(within(bests).getByText('还没有')).toBeInTheDocument()
  })

  it('连续 7 天里程碑:第 7 次打卡正常结算 7 日里程碑积分，且已下线的故事章节弹窗与入口不再出现', async () => {
    const today = shanghaiToday()
    const previousDates = [-6, -5, -4, -3, -2, -1].map((delta) => shiftDate(today, delta))
    for (const date of previousDates) server.seedCheckin(date)
    await seedProgress(previousDates, { points: 120 })
    await seedTimer(30)
    const user = userEvent.setup()
    await renderHome()

    await user.click(screen.getByRole('button', { name: '练习' }))
    const practice = within(await screen.findByRole('main'))
    await practice.findByText('测试练习曲')
    const timer = within(practice.getByRole('region', { name: '练习计时' }))
    expect(await timer.findByText('30:00')).toBeInTheDocument()
    await user.click(timer.getByRole('button', { name: '完成今日打卡' }))
    await expect.poll(async () => getRecord<Progress & { id: string }>('progress', 'current'))
      .toMatchObject({ points: 170, checkIns: [...previousDates, today].map(date => ({ date })) })
    expect(await practice.findByRole('status')).toHaveTextContent(`已完成今日打卡（${today}）！`)
    expect(screen.queryByRole('dialog', { name: /故事章节/ })).toBeNull()
    expect(server.state.checkins.size).toBe(7)
    expect(server.totalPoints()).toBe(170)
    expect(server.calls.find(call => call.path === '/api/v1/checkins' && call.method === 'POST')?.body)
      .toMatchObject({ contractVersion: 2, completionId: 'test-timer:test-score-key:30', minutes: 30 })

    // 排行与奖杯页不再展示已下线的故事章节入口
    const navigation = within(screen.getByRole('navigation', { name: '主导航' }))
    await user.click(navigation.getByRole('button', { name: '奖杯', exact: true }))
    await screen.findByRole('heading', { name: '排行与奖杯' })
    expect(screen.queryByRole('button', { name: /故事章节/ })).toBeNull()
  })

  it('每周小演出:达成周目标出现登台喝彩卡,按钮跳排行与奖杯而非海报工作区', async () => {
    // 本周打卡 5 次 = 周目标(ken 档案 weeklySessions: 5)
    await seedProgress([0, 1, 2, 3, 4].map(thisWeekDay))
    const user = userEvent.setup()
    await renderHome()
    await user.click(await screen.findByRole('button', { name: /今日挑战/ }))

    const show = await screen.findByRole('region', { name: '本周登台荣耀' })
    expect(within(show).getByText(/练了/)).toBeInTheDocument()
    expect(within(show).getByRole('img', { name: /登台喝彩/ })).toBeInTheDocument()
    expect(within(show).queryByRole('button', { name: /生成我的演出海报|海报工作区/ })).toBeNull()
    await user.click(within(show).getByRole('button', { name: '查看排行与奖杯' }))

    // 海报双卡工作区已下线，每周登台挑战达标后引导进入排行与奖杯页(#growth)
    await screen.findByRole('heading', { name: '排行与奖杯' })
    expect(window.location.hash).toBe('#growth')
    expect(screen.queryByRole('heading', { name: '海报双卡工作区' })).toBeNull()
  })
})
