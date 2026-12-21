import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { clearLocalData, putRecord } from './lib/db'
import { createProgress } from './domain/progress'
import { seedCurrentScoreForTest } from './test/seedScore'

/* 一一女王大冒险主题:主角换装 / 购买 / 道具合成(积分与奖励页) 与 主角加点(个人主页与设置页) 的集成测试 */

async function openShopShowcase(user: ReturnType<typeof userEvent.setup>) {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
  await screen.findByRole('region', { name: '我的专属展示台与积分' })
}

async function openProfileSettings(user: ReturnType<typeof userEvent.setup>) {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '设置' })[0])
  await screen.findByRole('heading', { name: '我的个人主页与设置' })
}

describe('一一女王主角与成长', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.setItem("tingxian-auth", "ken")
    window.localStorage.setItem("tingxian-active-account", "ken")
    await seedCurrentScoreForTest()
  })

  afterEach(() => cleanup())

  it('keeps streak and points out of the global top bar', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    expect(screen.queryByLabelText('学习旅程')).not.toBeInTheDocument()
    expect(screen.queryByText(/今天开始第一段连续/)).not.toBeInTheDocument()
  })

  it('lets the user switch avatars from the stage picker', async () => {
    const user = userEvent.setup()
    await openShopShowcase(user)

    // Ken 的旧角色素材走会话鉴权路由，不再暴露为公开静态文件。
    expect(screen.getByRole('img', { name: '一一女王主角形象' })).toHaveAttribute('src', '/api/v1/private-assets/avatar-yiyi-queen-20260907.webp')
    expect(screen.queryByText(/不靠随机，也不扣分/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '更换形象' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '舞台背景切换' }))
    await user.click(screen.getByRole('button', { name: '选择彩虹小猫' }))

    expect(await screen.findByText(/已换上彩虹小猫/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '彩虹小猫主角形象' })).toBeInTheDocument()
  })

  it('purchases a shop avatar with points and then selects it', async () => {
    const progress = createProgress()
    await putRecord('progress', { id: 'current', ...progress, points: 200 })
    const user = userEvent.setup()
    await openShopShowcase(user)

    await user.click(screen.getByRole('button', { name: '舞台背景切换' }))
    // 未解锁的商店形象标注价格,点购买后扣积分入衣橱
    expect(screen.getAllByText('100 积分').length).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: '购买星尾小狐狸' }))
    expect(await screen.findByText(/已把星尾小狐狸带回家/)).toHaveAttribute('role', 'status')

    await user.click(screen.getByRole('button', { name: '选择星尾小狐狸' }))
    expect(await screen.findByRole('img', { name: '星尾小狐狸主角形象' })).toBeInTheDocument()
  })

  it('crafts the minion avatar from recipe materials and unlocks it', async () => {
    const progress = createProgress()
    await putRecord('progress', {
      id: 'current',
      ...progress,
      points: 30,
      inventory: ['sticker-banana', 'frame-lemon-goggle'],
    })
    const user = userEvent.setup()
    await openShopShowcase(user)

    await user.click(screen.getByRole('button', { name: '道具合成工坊' }))
    // 新结构:配方按产物类型分选项卡,星星小伙伴在「伙伴配方」页签(IP 替代:小黄人退役)
    await user.click(screen.getByRole('tab', { name: '伙伴配方' }))
    await user.click(screen.getByRole('button', { name: '合成星星与飞船的召唤' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已合成「星星小伙伴」')
    expect(screen.getByRole('button', { name: '合成星星与飞船的召唤' })).toBeDisabled()

    await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
    await user.click(await screen.findByRole('button', { name: '舞台背景切换' }))
    await user.click(screen.getByRole('button', { name: '选择星星小伙伴' }))
    expect(await screen.findByRole('img', { name: '星星小伙伴主角形象' })).toBeInTheDocument()
  })

  it('allocates a stat point earned from recognized check-ins', async () => {
    const progress = createProgress()
    await putRecord('progress', {
      id: 'current',
      ...progress,
      startedAt: '2026-08-27',
      checkIns: [
        { date: '2026-08-27', source: 'recognized' },
        { date: '2026-08-28', source: 'recognized' },
      ],
    })
    const user = userEvent.setup()
    await openProfileSettings(user)

    await user.click(screen.getByRole('button', { name: '为音准耳朵加一点' }))
    expect(await screen.findByText(/「音准耳朵」提升了一格/)).toHaveAttribute('role', 'status')
    // 两点可用,分配一点后仍可继续分配;点数全部来自真实打卡
    expect(screen.getByRole('button', { name: '为节奏心跳加一点' })).toBeEnabled()
  })
})
