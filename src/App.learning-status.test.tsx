import React from 'react'
import { act, cleanup, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { beginSession, updateAccount } from './domain/accounts'
import { requestProgressResync } from './lib/api/progressSync'
import { clearLocalData, getAllRecords, putRecord } from './lib/db'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'
import i18n from './i18n'

const today = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
const goalBar = () => screen.getByRole('progressbar', { name: '今日目标' })

describe('persistent daily goal after session save', () => {
  beforeEach(async () => {
    await clearLocalData()
    for (const key of Object.keys(window.localStorage)) if (key.startsWith('tingxian-practice-timer:')) window.localStorage.removeItem(key)
    beginSession('ken')
    updateAccount('ken', (account) => account.profile ? { ...account, profile: { ...account.profile, goal: { ...account.profile.goal, dailyMinutes: 10 } } } : account)
    setMockAuthUser({ username: 'ken', roles: ['learner'], password: '123456', learnerProfile: {
      dailyGoalMinutes: 10, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z',
    } })
    await seedCurrentScoreForTest()
  })
  afterEach(async () => { cleanup(); vi.restoreAllMocks(); await i18n.changeLanguage('zh') })

  it.each([
    ['结束并保存', false], ['结束并保存', true], ['完成今日打卡', false], ['完成今日打卡', true],
  ] as const)('retains completed minutes after %s (offline=%s)', async (action, offline) => {
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (offline && method === 'POST' && ['/api/v1/practice-sessions', '/api/v1/checkins'].includes(path)) return Promise.reject(new TypeError('offline'))
      return server.handler(path, method, body, init)
    })
    const endedMs = Date.parse(`${today()}T12:00:00+08:00`)
    window.localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
      sessionId: 'status-session', userId: 'ken', scoreId: 'test-score-key', scoreKey: 'test-score-key',
      startedAt: new Date(endedMs - 600_000).toISOString(), elapsedSeconds: 600,
      running: false, paused: true, saved: false, lastActiveAtMs: endedMs, activityEvidenceVersion: 1,
      goalActiveIntervals: [{ startedAt: new Date(endedMs - 600_000).toISOString(), endedAt: new Date(endedMs).toISOString() }],
    }))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(goalBar()).toHaveAttribute('aria-valuenow', '100')
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: action })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: action }))
    await expect.poll(async () => (await getAllRecords<{ id: string; seconds: number }>('sessions')).map((record) => record.seconds)).toEqual([600])
    await screen.findByRole('button', { name: '开始计时' })
    await expect.poll(() => goalBar().getAttribute('aria-valuenow')).toBe('100')
  })

  it('uses the cloud goal in the top bar when this device still has an older target', async () => {
    updateAccount('ken', (account) => account.profile ? { ...account, profile: { ...account.profile, goal: { ...account.profile.goal, dailyMinutes: 30 } } } : account)
    mockApiFetch(createMockPracticeServer().handler)
    const endedMs = Date.parse(`${today()}T12:00:00+08:00`)
    window.localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
      sessionId: 'cloud-goal', userId: 'ken', scoreKey: 'test-score-key', activityEvidenceVersion: 1,
      startedAt: new Date(endedMs - 300_000).toISOString(), elapsedSeconds: 300, lastActiveAtMs: endedMs,
      goalActiveIntervals: [{ startedAt: new Date(endedMs - 300_000).toISOString(), endedAt: new Date(endedMs).toISOString() }],
      running: false, paused: true, saved: false,
    }))
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(await screen.findByText('5/10m')).toBeInTheDocument()
    expect(goalBar()).toHaveAttribute('aria-valuenow', '50')
  })

  it('rereads saved minutes on the existing resync event without a new timer', async () => {
    mockApiFetch(createMockPracticeServer().handler)
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(goalBar()).toHaveAttribute('aria-valuenow', '0')
    await putRecord('sessions', { id: 'external-session', sessionId: 'external', date: today(), seconds: 300, goalActiveIntervals: [{ startedAt: `${today()}T10:00:00+08:00`, endedAt: `${today()}T10:05:00+08:00` }] })
    await act(async () => { requestProgressResync() })
    await expect.poll(() => goalBar().getAttribute('aria-valuenow')).toBe('50')
  })

  it('labels the spendable point balance as points in both languages', async () => {
    mockApiFetch(createMockPracticeServer().handler)
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    const status = screen.getByRole('progressbar', { name: '今日目标' }).closest('.learning-status-bar') as HTMLElement
    expect(within(status).getByText('积分')).toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(within(status).getByText('Points')).toBeInTheDocument()
    expect(within(status).queryByText('XP')).not.toBeInTheDocument()
  })

  it('retains saved minutes when switching scores automatically ends the old session', async () => {
    mockApiFetch(createMockPracticeServer().handler)
    await seedCurrentScoreForTest({ id: 'score:next', title: '下一首曲子', scoreKey: 'next-score' })
    const endedMs = Date.parse(`${today()}T12:00:00+08:00`)
    window.localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
      sessionId: 'score-switch', userId: 'ken', scoreKey: 'test-score-key',
      startedAt: new Date(endedMs - 300_000).toISOString(), elapsedSeconds: 300, lastActiveAtMs: endedMs, activityEvidenceVersion: 1,
      goalActiveIntervals: [{ startedAt: new Date(endedMs - 300_000).toISOString(), endedAt: new Date(endedMs).toISOString() }],
      running: false, paused: true, saved: false,
    }))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(goalBar()).toHaveAttribute('aria-valuenow', '50')
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(await screen.findByRole('button', { name: /^下一首曲子/ }))
    await expect.poll(async () => (await getAllRecords<{ id: string; seconds: number }>('sessions')).map((record) => record.seconds)).toEqual([300])
    await screen.findByRole('button', { name: '开始计时' })
    await expect.poll(() => goalBar().getAttribute('aria-valuenow')).toBe('50')
  })

  it('uses the profile date in the status bar and practice panel, including an offline save', async () => {
    const now = Date.parse('2026-10-21T06:30:00.000Z') // Shanghai Oct 21; Los Angeles Oct 20.
    vi.spyOn(Date, 'now').mockReturnValue(now)
    setMockAuthUser({ username: 'ken', roles: ['learner'], learnerProfile: {
      dailyGoalMinutes: 10, timezone: 'America/Los_Angeles', onboardingCompletedAt: '2026-09-01T00:00:00Z',
    } })
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => method === 'POST' && path === '/api/v1/practice-sessions'
      ? Promise.reject(new TypeError('offline')) : server.handler(path, method, body, init))
    window.localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
      sessionId: 'timezone-save', userId: 'ken', scoreKey: 'test-score-key', activityEvidenceVersion: 1,
      startedAt: new Date(now - 300_000).toISOString(), elapsedSeconds: 300, lastActiveAtMs: now,
      goalActiveIntervals: [{ startedAt: new Date(now - 300_000).toISOString(), endedAt: new Date(now).toISOString() }],
      running: false, paused: true, saved: false,
    }))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(goalBar()).toHaveAttribute('aria-valuenow', '50')
    // 首页、顶部状态栏和练习页必须以同一份学员时区目标账本展示。
    expect(await screen.findByText('5/10m')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(await screen.findByText(/今日已练 5 分钟 \/ 目标 10 分钟/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '结束并保存' }))
    await expect.poll(async () => (await getAllRecords<{ id: string; date: string }>('sessions')).map((row) => row.date)).toEqual(['2026-10-20'])
    await expect.poll(() => goalBar().getAttribute('aria-valuenow')).toBe('50')
    expect(await screen.findByText(/今日已练 5 分钟 \/ 目标 10 分钟/)).toBeInTheDocument()
  })

  it('refreshes a running goal after learner midnight without moving yesterday into today', async () => {
    const started = Date.parse('2026-10-21T06:58:30Z')
    const now = vi.spyOn(Date, 'now').mockReturnValue(started + 60_000)
    setMockAuthUser({ username: 'ken', roles: ['learner'], learnerProfile: {
      dailyGoalMinutes: 10, timezone: 'America/Los_Angeles', onboardingCompletedAt: '2026-09-01T00:00:00Z',
    } })
    mockApiFetch(createMockPracticeServer().handler)
    window.localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
      sessionId: 'timezone-running', userId: 'ken', scoreKey: 'test-score-key',
      startedAt: new Date(started).toISOString(), elapsedSeconds: 0, goalActiveIntervals: [],
      running: true, paused: false, saved: false, segmentStartedAtMs: started,
    }))
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    expect(goalBar()).toHaveAttribute('aria-valuenow', '10')
    now.mockReturnValue(started + 120_000)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(goalBar()).toHaveAttribute('aria-valuenow', '5')
  })

})
