import React from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Home } from './views/Home'
import { ChallengeFloatingRail } from './components/challenges/ChallengeFloatingRail'
import { beginSession } from './domain/accounts'
import { createProgress } from './domain/progress'
import { clearLocalData, getAllRecords, putRecord } from './lib/db'
import { setSessionUser } from './lib/api/auth'
import { seedCurrentScoreForTest } from './test/seedScore'

const props = {
  update: vi.fn(),
  celebration: null,
  onCelebrationDone: vi.fn(),
  stageReaction: null,
  onChangeScore: vi.fn(),
  onMakeShowPoster: vi.fn(),
  onOpenCharacters: vi.fn(),
  serverStats: null,
}

beforeEach(async () => {
  await clearLocalData()
  beginSession('test')
})

afterEach(() => cleanup())

it('uses the cloud weekly goal instead of the older local account goal', async () => {
  setSessionUser({ id: 'test', username: 'test', displayName: 'test', roles: ['learner'], learnerProfile: { dailyGoalMinutes: 20, weeklySessions: 7, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } })
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const progress = { ...createProgress(), checkIns: [{ date: today, source: 'manual' as const }] }
  const user = userEvent.setup()
  render(
    <>
      <Home {...props} onView={vi.fn()} progress={progress} />
      <ChallengeFloatingRail view="home" progress={progress} protagonist={{ name: '胖哒', asset: '' }} onView={vi.fn()} />
    </>,
  )

  const hero = screen.getByRole('region', { name: '今日练习' })
  expect(hero).toHaveAttribute('data-quest-progress', '1/3')
  expect(within(hero).getByRole('button', { name: '和弦魔法' })).toHaveAttribute('data-state', 'ready')
  expect(within(hero).getByRole('button', { name: '今日弹奏' })).toHaveAttribute('data-state', 'done')
  expect(within(hero).getByRole('button', { name: '每日宝箱' })).toHaveAttribute('data-state', 'unlocked')

  await user.click(screen.getByRole('button', { name: '今日挑战 1/3' }))
  const special = await screen.findByRole('region', { name: '特别挑战' })
  expect(within(special).getByText('1/7')).toBeInTheDocument()
  expect(special.querySelector('.duo-quest-bar.is-purple i')).toHaveStyle({ width: '14%' })
})

it('首页只有一个今日练习主操作并直接进入练习工作台', async () => {
  const onView = vi.fn()
  const user = userEvent.setup()
  render(<Home {...props} onView={onView} progress={createProgress()} />)

  expect(screen.getByLabelText('今日任务进度 0 / 3')).toBeInTheDocument()
  expect(screen.getByRole('region', { name: '今日练习' })).toHaveAttribute('data-quest-progress', '0/3')

  await user.click(screen.getByRole('button', { name: '今日弹奏' }))
  const primary = screen.getByRole('button', { name: '开始今日练习' })
  expect(screen.getAllByRole('button', { name: '开始今日练习' })).toHaveLength(1)

  await user.click(primary)
  expect(onView).toHaveBeenCalledWith('practice')
})

it('久未练习返回首页仍只有今日练习主操作，热身与接着练保留为辅助动作', async () => {
  await seedCurrentScoreForTest()
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const lastPracticeDate = new Date(Date.parse(`${today}T12:00:00Z`) - 4 * 86_400_000).toISOString().slice(0, 10)
  const onView = vi.fn()
  const user = userEvent.setup()
  render(<Home {...props} onView={onView} progress={{ ...createProgress(), checkIns: [{ date: lastPracticeDate, source: 'manual' }] }} />)

  expect(await screen.findByText('测试练习曲')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '今日弹奏' }))
  const primary = screen.getByRole('button', { name: '开始今日练习' })
  const warmup = screen.getByRole('button', { name: '30秒热身' })
  expect(screen.getAllByRole('button').filter((button) => button.matches('.primary, .sd-btn-primary'))).toEqual([primary])
  expect(warmup).toHaveClass('duo-lesson-pill')

  await user.click(warmup)
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
  expect(onView).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '练习' }))
  expect(onView).toHaveBeenCalledWith('practice')
})

it('首页有今日练习记录时将唯一主操作改为继续今日练习', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
  await putRecord('sessions', { id: 'u:test:home-mainline-session', sessionId: 'home-mainline-session', date: today, seconds: 120 })
  expect(await getAllRecords('sessions')).toHaveLength(1)
  const onView = vi.fn()
  const user = userEvent.setup()
  render(<Home {...props} onView={onView} progress={createProgress()} />)

  await waitFor(() => expect(screen.getByRole('button', { name: '拨弦热身' })).toHaveClass('is-done'))
  await user.click(screen.getByRole('button', { name: '今日弹奏' }))
  expect(await screen.findByRole('button', { name: '继续今日练习' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '开始今日练习' })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: '继续今日练习' }))
  expect(onView).toHaveBeenCalledWith('practice')
})
