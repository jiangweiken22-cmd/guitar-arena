import React from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/* 本文件测 P5 旧宝箱流程(/chests/daily):奖励页的旧「每日宝箱」面板是 v2 关闭时的
   回退入口(审查 P1 后 v2 开启只保留 ChestEntryCard),这里把开关关掉按回退态验证。 */
vi.mock('./config/feature-flags', async (importOriginal) => {
  const original = await importOriginal<typeof import('./config/feature-flags')>()
  return { ...original, FEATURE_FLAGS: { ...original.FEATURE_FLAGS, 'chest-opening-v2': false } }
})

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getAllRecords, getRecord, putRecord } from './lib/db'
import { API_BASE } from './lib/api/client'
import { createCheckin, openDailyChest } from './lib/api/practice'
import { createMockPracticeServer, MOCK_CHEST_DUPLICATE_POINTS } from './test/mockPracticeServer'
import { mockApiFetch } from './test/mockAuth'

/* P5 全链路:打卡→宝箱两段式(打卡不自动开/手动开/重放同结果/断网诚实提示)、
   商店购买服务端事务(扣分+库存+生成任务+「生成中」占位)、已拥有道具折算与重复购买不双扣。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-practice.mjs / routes-rewards.mjs)。 */

const SCORE_KEY = 'p5-score'

function shanghaiToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

async function seedScoreAndTimer(minutes = 30) {
  await putRecord('scores', {
    id: 'current',
    title: 'P5 练习曲',
    sourceFileName: 'p5.png',
    scoreKey: SCORE_KEY,
    detectedTechniqueIds: ['single-note'],
    verifiableTechniqueIds: [],
    draft: { title: 'P5 练习曲', tuning: 'standard', notation: 'tab', events: [] },
    createdAt: '2026-09-12T00:00:00.000Z',
  })
  const endedAt = new Date(Date.now() - 1000).toISOString()
  const startedAt = new Date(Date.parse(endedAt) - minutes * 60_000).toISOString()
  window.localStorage.setItem(`tingxian-practice-timer:ken:${SCORE_KEY}`, JSON.stringify({
    sessionId: `p5-observed:${minutes}`, userId: 'ken', scoreKey: SCORE_KEY,
    startedAt, elapsedSeconds: minutes * 60, lastActiveAtMs: Date.parse(endedAt),
    running: false, paused: true, saved: false, activityEvidenceVersion: 1,
    goalActiveIntervals: [{ startedAt, endedAt }],
  }))
}

type User = ReturnType<typeof userEvent.setup>

/* 从首页进练习页，用明确观测到的 30 分钟会话完成在线打卡。 */
async function checkinFromPracticePage(user: User) {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '练习' })[0])
  const checkinButton = await screen.findByRole('button', { name: '完成今日打卡' })
  await waitFor(() => expect(checkinButton).toBeEnabled())
  await user.click(checkinButton)
  expect(await screen.findByText(/已完成今日打卡/, {}, { timeout: 5_000 })).toBeInTheDocument()
}

async function openShop(user: User) {
  await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
  await screen.findByRole('region', { name: '我的专属展示台与积分' })
}

describe('P5 积分/宝箱/商店全链路', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T06:00:00Z'))
    await clearLocalData()
    beginSession('ken')
    await seedScoreAndTimer(30)
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('打卡只创建宝箱资格;手动打开后弹窗展示名称/数量/来源/时间,积分为打卡20+宝箱15', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await checkinFromPracticePage(user)

    // 打卡后不自动弹宝箱(P5 红线)
    expect(screen.queryByRole('dialog', { name: '今日惊喜宝箱' })).not.toBeInTheDocument()
    // 服务端只有资格,未开启(POST /checkins 在提示后异步落库,轮询等待到达)
    await expect.poll(() => server.state.chests.get(shanghaiToday())?.status).toBe('earned')
    await expect.poll(() => server.totalPoints()).toBe(20)

    // 手动打开 → 弹窗四要素齐全
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }))
    const dialog = await screen.findByRole('dialog', { name: '今日惊喜宝箱' })
    expect(dialog).toHaveTextContent('星星积分')
    expect(dialog).toHaveTextContent('15 积分')
    expect(dialog).toHaveTextContent('来源：每日宝箱')
    expect(dialog).toHaveTextContent('时间：')

    // 服务端:宝箱已开,积分 35 = 20 打卡 + 15 宝箱;本地经 resync 与权威值一致
    await expect.poll(() => server.state.chests.get(shanghaiToday())?.status).toBe('opened')
    await expect.poll(() => server.totalPoints()).toBe(35)
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(35)

    await user.click(within(dialog).getByRole('button', { name: '收下啦' }))
    expect(screen.queryByRole('dialog', { name: '今日惊喜宝箱' })).not.toBeInTheDocument()
  })

  it('重复打开返回同一奖励不重复入账;重复打卡 alreadyCheckedIn 积分不变', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await checkinFromPracticePage(user)
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }))
    const dialog = await screen.findByRole('dialog', { name: '今日惊喜宝箱' })
    await user.click(within(dialog).getByRole('button', { name: '收下啦' }))
    const pointsAfterOpen = server.totalPoints()

    // 重放开箱(双击/重试/刷新后再点):返回同一结果,积分不变
    const replay = await openDailyChest()
    expect(replay.alreadyOpened).toBe(true)
    expect(replay.reward.name).toBe('星星积分')
    expect(replay.reward.amount).toBe(15)
    expect(server.totalPoints()).toBe(pointsAfterOpen)

    // 重复打卡(同一幂等键):alreadyCheckedIn,不产生第二条流水
    const again = await createCheckin({ date: shanghaiToday(), source: 'timer', minutes: 30 }, { idempotencyKey: `checkin:${shanghaiToday()}` })
    expect(again.alreadyCheckedIn).toBe(true)
    expect(server.totalPoints()).toBe(pointsAfterOpen)
    expect(server.state.ledger.filter((entry) => entry.type === 'checkin').length).toBe(1)
  })

  it('断网开箱:诚实提示、不动积分、资格保留,联网后可再开', async () => {
    const server = createMockPracticeServer()
    let chestOffline = false
    mockApiFetch((path, method, body, init) => {
      if (chestOffline && path === `${API_BASE}/chests/daily/open`) return Promise.reject(new TypeError('fetch failed'))
      return server.handler(path, method, body, init)
    })
    const user = userEvent.setup()
    await checkinFromPracticePage(user)

    chestOffline = true
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }))
    expect(await screen.findByText(/打开宝箱需要联网/)).toBeInTheDocument()
    // 资格保留、积分只有打卡的 20、没有弹窗
    expect(server.state.chests.get(shanghaiToday())?.status).toBe('earned')
    expect(server.totalPoints()).toBe(20)
    expect(screen.queryByRole('dialog', { name: '今日惊喜宝箱' })).not.toBeInTheDocument()

    // 恢复网络后同一个宝箱还能打开
    chestOffline = false
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }))
    expect(await screen.findByRole('dialog', { name: '今日惊喜宝箱' })).toBeInTheDocument()
    await expect.poll(() => server.totalPoints()).toBe(35)
  })

  it('打卡后离开练习页再返回,练习室仍保留并能打开未开启的宝箱', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await checkinFromPracticePage(user)
    // 不开箱先切去排行与奖杯页(v8 中奖杯页聚焦排行/五阶奖杯/三级徽章)，再返回练习页开箱
    await user.click(screen.getAllByRole('button', { name: '奖杯' })[0])
    await screen.findByRole('heading', { name: '排行与奖杯' })
    await user.click(screen.getAllByRole('button', { name: '首页' })[0])
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    const practiceCard = screen.getByRole('region', { name: '今日练习' })
    await user.click(within(practiceCard).getByRole('button', { name: '练习' }))
    expect(await screen.findByText('有一个每日宝箱待打开')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }))
    const dialog = await screen.findByRole('dialog', { name: '今日惊喜宝箱' })
    expect(dialog).toHaveTextContent('星星积分')
    expect(dialog).toHaveTextContent('15 积分')
    expect(dialog).toHaveTextContent('来源：每日宝箱')
    expect(dialog).toHaveTextContent('时间：')
    await user.click(within(dialog).getByRole('button', { name: '收下啦' }))
    // 已开后待打开入口收起，积分与服务端状态更新为 opened (20 + 15 = 35)
    await expect.poll(() => screen.queryByText('有一个每日宝箱待打开')).toBeNull()
    await expect.poll(() => server.state.chests.get(shanghaiToday())?.status).toBe('opened')
    await expect.poll(() => server.totalPoints()).toBe(35)
  })

  it('购买走服务端事务:扣分+库存+生成任务,本地卡片显示「生成中」占位', async () => {
    const server = createMockPracticeServer()
    server.seedPoints(200)
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    // 等服务端权威积分(200)合并进本地缓存
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(200)

    await openShop(user)
    const card = screen.getByRole('heading', { name: '星光皮肤' }).closest('article')
    expect(card).not.toBeNull()
    await user.click(within(card!).getByRole('button', { name: '60 积分' }))
    expect(await screen.findByText(/已收入你的装扮盒/)).toBeInTheDocument()

    // 服务端事务:库存 + 流水 -60;2026-10-03 口径:贴纸是独立道具,官方素材即舞台素材,不再建生成任务
    await expect.poll(() => [...server.state.inventory]).toContain('skin-sun')
    expect(server.state.ledger.some((entry) => entry.type === 'purchase' && entry.amount === -60)).toBe(true)
    expect([...server.state.assetTasks.values()].some((task) => task.kind === 'equipment' && task.variant === 'skin-sun')).toBe(false)
    await expect.poll(() => server.totalPoints()).toBe(140)
    // 2026-10-03 §一:贴纸已是皮肤(外观槽),不再产生舞台道具素材记录/生成占位
    await expect.poll(async () => (await getAllRecords<{ variant: string; status: string }>('assets'))
      .some((asset) => asset.variant === 'skin-sun')).toBe(false)
    expect(within(card!).queryByText(/正在为你生成展示素材/)).toBeNull()
  }, 15_000)

  it('宝箱开出已拥有道具折算 30 积分;库存上云后商店不再出现重复购买入口(alreadyOwned 兜底不双扣)', async () => {
    const server = createMockPracticeServer({
      rollChest: () => ({ kind: 'item', tier: 'skin', name: '星光皮肤', itemId: 'skin-sun', quantity: 1 }),
    })
    server.seedInventory('skin-sun')
    server.seedPoints(200)
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await checkinFromPracticePage(user)

    // 宝箱开出已拥有道具 → 服务端折算积分补偿,不产生重复道具
    await user.click(await screen.findByRole('button', { name: '打开宝箱' }))
    const dialog = await screen.findByRole('dialog', { name: '今日惊喜宝箱' })
    expect(dialog).toHaveTextContent(`${MOCK_CHEST_DUPLICATE_POINTS} 积分`)
    const authoritative = 200 + 20 + MOCK_CHEST_DUPLICATE_POINTS
    await expect.poll(() => server.totalPoints()).toBe(authoritative)
    await user.click(within(dialog).getByRole('button', { name: '收下啦' }))

    // P2b 库存上云:服务端已拥有经 GET /inventory 合并进本地,卡片直接显示「装备」,
    // 跨设备场景下商店不再出现重复购买入口
    await openShop(user)
    const card = screen.getByRole('heading', { name: '星光皮肤' }).closest('article')
    await expect.poll(() => within(card!).queryByRole('button', { name: '装备' }) !== null).toBe(true)
    expect(within(card!).queryByRole('button', { name: '60 积分' })).toBeNull()

    // 服务端兜底仍在:直接重放购买请求 → alreadyOwned,不重复扣分
    const replay = server.handler(`${API_BASE}/items/skin-sun/purchase`, 'POST', {})
    expect(replay?.status).toBe(200)
    expect(await replay?.json()).toMatchObject({ alreadyOwned: true })
    expect(server.totalPoints()).toBe(authoritative)
  })
})
