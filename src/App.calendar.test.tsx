import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { mockApiFetch } from './test/mockAuth'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { clearLocalData, getAllRecords, getRecord } from './lib/db'
import { seedCurrentScoreForTest } from './test/seedScore'

/* 一一女王大冒险:练习日历视图集成测试——打卡标记、月历、日程备忘全部来自真实记录 */
describe('练习日历', () => {
  let server: ReturnType<typeof createMockPracticeServer>
  let today: string

  beforeEach(async () => {
    today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${today}T12:00:00+08:00`))
    await clearLocalData()
    window.localStorage.clear()
    window.sessionStorage.clear()
    beginSession('ken')
    await seedCurrentScoreForTest()
    server = createMockPracticeServer()
    mockApiFetch(server.handler)
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('marks the practiced day on the calendar and surfaces the next lesson after adding one', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    const navigation = within(screen.getByRole('navigation', { name: '主导航' }))
    await user.click(screen.getByRole('button', { name: '练习' }))
    const practice = within(await screen.findByRole('main'))
    await practice.findByText('测试练习曲')
    const timer = within(practice.getByRole('region', { name: '练习计时' }))
    await user.click(timer.getByRole('button', { name: '开始计时' }))
    await act(async () => { vi.setSystemTime(new Date(Date.now() + 1800_000)) })
    await user.click(timer.getByRole('button', { name: '暂停' }))
    expect(timer.getByText('30:00')).toBeInTheDocument()
    await user.click(timer.getByRole('button', { name: '完成今日打卡' }))
    await expect.poll(async () => (await getRecord<{ checkIns: Array<{ date: string }>; points: number }>('progress', 'current')))
      .toMatchObject({ checkIns: [{ date: today }], points: 20 })
    expect(await practice.findByRole('status')).toHaveTextContent(`已完成今日打卡（${today}）！`)
    expect(await getAllRecords('sessions')).toMatchObject([{ date: today, seconds: 1800, contractVersion: 2, activity: { status: 'complete' } }])
    await expect.poll(async () => getAllRecords('pointLedger'))
      .toMatchObject([{ type: 'checkin', amount: 20, referenceId: `checkin:${today}` }])
    expect(server.state.completions.size).toBe(1)
    expect(server.state.checkins.get(today)?.minutes).toBe(30)
    expect(server.totalPoints()).toBe(20)
    expect(server.calls.find(call => call.path === '/api/v1/checkins' && call.method === 'POST')?.body)
      .toMatchObject({ contractVersion: 2, minutes: 30 })

    // 日历是首页关卡卡片/挑战浮层次级入口，不占用六项主导航。
    await user.click(navigation.getByRole('button', { name: '首页', exact: true }))
    await user.click(await screen.findByRole('button', { name: '今日弹奏' }))
    await user.click(screen.getByRole('button', { name: '日历补卡' }))
    expect(await screen.findByRole('heading', { name: '每一个练过琴的日子，都会发光' })).toBeInTheDocument()

    // 摘要:累计练习天数统计卡来自真实打卡(新旧对应:旧「总练习 1 天」chip → 新「累计练习天数」统计卡);今天的格子带打卡标记
    const summary = container.querySelector('.calendar-summary')
    expect(summary).toHaveTextContent('累计练习天数')
    expect(summary?.querySelector('.cal-stat-total .cal-stat-value')).toHaveTextContent('1')
    const todayCell = container.querySelector('.sd-calendar-day.is-today')
    expect(todayCell).not.toBeNull()
    expect(todayCell).toHaveClass('is-practiced')

    // 手机版双卡(本月已练习 / 即将到来的课程)同样来自真实打卡序列
    const duo = container.querySelector('.cal-duo')
    expect(duo).toHaveTextContent('本月已练习')
    expect(duo?.querySelector('.cal-duo-month .cal-duo-value')).toHaveTextContent('1')
    expect(duo).toHaveTextContent('比上月多了 1 天！')
    expect(duo).toHaveTextContent('即将到来的课程')

    // 添加一条「上课」日程,摘要出现下次上课;月历对应格子出现日程标记
    await user.selectOptions(screen.getByLabelText('日程类型'), 'lesson')
    await user.type(screen.getByLabelText('日程内容'), '周六吉他课')
    await user.click(screen.getByRole('button', { name: '添加日程' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已记到日历上啦')
    expect(screen.getByText('下次上课')).toBeInTheDocument()
    expect(screen.getAllByText(/周六吉他课/).length).toBeGreaterThan(0)
    expect(container.querySelector('.sd-calendar-day.is-today')).toHaveClass('has-note')
    expect(container.querySelector('.sd-schedule-item.is-lesson')).not.toBeNull()

    // 「我的日程」类型筛选:选「表演」时上课条目不出现,切回「全部类型」恢复(纯展示筛选,数据不动)
    await user.selectOptions(screen.getByLabelText('日程筛选'), 'performance')
    expect(container.querySelector('.sd-schedule-item')).toBeNull()
    expect(screen.getByText('这个类型还没有日程。')).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('日程筛选'), 'all')
    expect(container.querySelector('.sd-schedule-item.is-lesson')).not.toBeNull()

    // 每条日程可删除,摘要恢复「还没安排」
    await user.click(screen.getByRole('button', { name: '删除日程：周六吉他课' }))
    expect(await screen.findByRole('status')).toHaveTextContent('这条日程已删除')
    expect(screen.getAllByText(/还没安排，记一笔吧/).length).toBeGreaterThan(0)
  }, 10_000)
})
