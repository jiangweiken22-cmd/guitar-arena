import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./lib/audio/practiceCues', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/audio/practiceCues')>(),
  playPracticeCue: vi.fn(async () => undefined),
}))

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, putRecords } from './lib/db'
import { playPracticeCue } from './lib/audio/practiceCues'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

const mockedPlayPracticeCue = vi.mocked(playPracticeCue)

function shanghaiToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

describe('练习打卡提示音', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    setMockAuthUser({
      username: 'ken',
      displayName: 'Ken（演示）',
      roles: ['learner', 'admin'],
      learnerProfile: { dailyGoalMinutes: 10, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' },
      password: '123456',
    })
    await seedCurrentScoreForTest()
    await putRecords('sessions', [{
      id: `timer:already-saved:${shanghaiToday()}`,
      sessionId: 'already-saved',
      date: shanghaiToday(),
      seconds: 600,
      goalActiveIntervals: [{ startedAt: `${shanghaiToday()}T10:00:00+08:00`, endedAt: `${shanghaiToday()}T10:10:00+08:00` }],
      source: 'timer',
      scoreKey: 'test-score-key',
      scoreTitle: '测试练习曲',
    }])
    mockApiFetch(createMockPracticeServer().handler)
    mockedPlayPracticeCue.mockClear()
  })

  afterEach(() => cleanup())

  it('没有进行中会话、仅用已保存时长打卡时不播放结束提示音', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已完成今日打卡')
    expect(mockedPlayPracticeCue).not.toHaveBeenCalledWith('finish')
  })
})
