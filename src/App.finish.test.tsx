import React from 'react'
import { cleanup, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession, updateAccount } from './domain/accounts'
import { clearLocalData, getAllRecords, getRecord, putRecord } from './lib/db'
import { API_BASE } from './lib/api/client'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { listOutboxEntries } from './lib/api/outbox'
import i18n from './i18n'

const SCORE_KEY = 'timer-score'

/* P4:每日目标的权威来源是服务端学员档案(/me 的 learnerProfile),本机档案作回退;
   两边一起写,模拟「设置页保存目标」的真实双写路径。 */
function setLearnerGoal(dailyMinutes: number) {
  updateAccount('ken', (account) => account.profile ? {
    ...account,
    profile: { ...account.profile, goal: { ...account.profile.goal, dailyMinutes } },
  } : account)
  setMockAuthUser({
    username: 'ken',
    roles: ['learner', 'admin'],
    learnerProfile: { dailyGoalMinutes: dailyMinutes, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' },
    password: '123456',
  })
}

/* 明确观测到的暂停会话；固定测试日期后中午结束，不将 legacy 累计值补成活动证据。 */
function setElapsedMinutes(minutes: number) {
  const shanghaiToday = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
  const endedMs = Date.parse(`${shanghaiToday}T12:00:00+08:00`)
  window.localStorage.setItem(`tingxian-practice-timer:ken:${SCORE_KEY}`, JSON.stringify({
    sessionId: `test-timer:${SCORE_KEY}:${minutes}`,
    userId: 'ken',
    scoreId: SCORE_KEY,
    scoreKey: SCORE_KEY,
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

describe('看谱计时达标', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T06:00:00Z'))
    await clearLocalData()
    beginSession('ken')
    setLearnerGoal(30)
    mockApiFetch(createMockPracticeServer().handler)
    await putRecord('scores', {
      id: 'current',
      title: '计时练习曲',
      sourceFileName: 'timer.png',
      scoreKey: SCORE_KEY,
      detectedTechniqueIds: ['single-note'],
      verifiableTechniqueIds: [],
      draft: { title: '计时练习曲', tuning: 'standard', notation: 'tab', events: [] },
      createdAt: '2026-09-12T00:00:00.000Z',
    })
    setElapsedMinutes(30)
  })

  afterEach(() => {
    cleanup()
    setLearnerGoal(30)
    void i18n.changeLanguage('zh')
    vi.useRealTimers()
  })

  it('records a completed timer against the selected score and offers video review', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])

    expect(await screen.findByText('计时练习曲')).toBeInTheDocument()
    expect(await screen.findByText('30:00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /去上传视频点评/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '完成今日打卡' }))

    expect(await screen.findByRole('status', {}, { timeout: 5000 })).toHaveTextContent('已完成今日打卡')
    await expect.poll(async () => getRecord<{ checkIns: Array<{ source: string }>; pieceSeconds?: Record<string, number> }>('progress', 'current'), { timeout: 5000 }).toMatchObject({
      checkIns: [expect.objectContaining({ source: 'manual' })],
      pieceSeconds: { [SCORE_KEY]: 1800 },
    })
  })

  it('opens optional video analysis without requesting a microphone', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(await screen.findByRole('button', { name: /去上传视频点评/ }))

    expect(await screen.findByRole('heading', { name: '上传一段弹奏视频，听听看' })).toBeInTheDocument()
    expect(screen.queryByText(/麦克风|校准|实时跟弹/)).toBeNull()
  })

  it.each([false, true])('练完打卡保留同一个完成引用（离线=%s）', async (offline) => {
    const server = createMockPracticeServer()
    const writes: Array<{ path: string; body: Record<string, unknown> }> = []
    mockApiFetch((path, method, body, init) => {
      if (method === 'POST' && ['/api/v1/practice-sessions', '/api/v1/checkins'].includes(path)) {
        writes.push({ path, body })
        if (offline) return Promise.reject(new TypeError('offline'))
      }
      return server.handler(path, method, body, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))
    const expectedId = `test-timer:${SCORE_KEY}:30`
    if (offline) {
      await expect.poll(async () => (await listOutboxEntries()).find((entry) => entry.path === '/checkins')?.body)
        .toMatchObject({ completionId: expectedId })
      const entries = await listOutboxEntries()
      expect(entries.find((entry) => entry.path === '/practice-sessions')?.body).toMatchObject({ completionId: expectedId, completionTimeSource: 'original' })
      expect(entries.find((entry) => entry.path === '/checkins')?.dependsOn).toContain(`timer-v2:${expectedId}`)
      expect(await screen.findByRole('status')).toHaveTextContent('积分尚未入账')
      expect(await getRecord('progress', 'current')).toMatchObject({ points: 0, checkIns: [] })
    } else {
      await expect.poll(() => writes.find((entry) => entry.path === '/api/v1/checkins')?.body).toMatchObject({ completionId: expectedId })
      expect(writes.find((entry) => entry.path === '/api/v1/practice-sessions')?.body).toMatchObject({ completionId: expectedId, completionTimeSource: 'original' })
    }
  })

  it('英文打卡完成提示保持英文且不再暴露已下线的知识卡待确认入口', async () => {
    await i18n.changeLanguage('en')
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/checkins' && method === 'POST') {
        const response = server.handler(path, method, body, init)!
        return response.json().then(payload => new Response(JSON.stringify({ ...payload,
          dailyKnowledgeCardQualification: { status: 'pending', code: 'DAILY_CARD_COMPLETION_PENDING' },
        }), { status: response.status, headers: { 'content-type': 'application/json' } }))
      }
      return server.handler(path, method, body, init)
    })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: 'Practice' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check in today' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: 'Check in today' }))
    expect(await screen.findByText(/Check-in completed \(\d{4}-\d{2}-\d{2}\)!/)).toBeInTheDocument()
    expect(screen.queryByText(/knowledge card/i)).not.toBeInTheDocument()
  })

  it.each([10, 20])('honors a learner goal of %i minutes as a real check-in and session', async (goalMinutes) => {
    setLearnerGoal(goalMinutes)
    setElapsedMinutes(goalMinutes)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])

    expect(await screen.findByText(`目标 ${goalMinutes} 分钟`)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '完成今日打卡' }))

    await expect.poll(async () => getRecord<{ checkIns: Array<{ source: string }>; points: number; pieceSeconds?: Record<string, number> }>('progress', 'current')).toMatchObject({
      checkIns: [expect.objectContaining({ source: 'manual' })],
      pieceSeconds: { [SCORE_KEY]: goalMinutes * 60 },
    })
    await expect.poll(async () => (await getRecord<{ id: string; points: number }>('progress', 'current'))?.points ?? 0).toBeGreaterThanOrEqual(20)
    await expect.poll(async () => getAllRecords<{ id: string; date: string; seconds: number; source: string; scoreKey: string }>('sessions')).toEqual([
      expect.objectContaining({
        date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        seconds: goalMinutes * 60,
        source: 'timer',
        scoreKey: SCORE_KEY,
      }),
    ])
  })

  it('feeds a completed timer session into the teacher total and current-week duration', async () => {
    /* P9:老师端数据来自服务端(契约 server/routes-teacher.mjs),不再读本机命名空间。
       这里用内存服务端验证闭环:学员完成的计时会话直发服务端后,老师可见总时长与本周分钟。 */
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedTeacherStudent('ken')
    // 历史 10 分钟(远早于本周),与本次 20 分钟合计 30 分钟
    server.seedTeacherSession('ken', { seconds: 10 * 60, startedAt: '2020-01-01T08:00:00.000Z' })
    setLearnerGoal(20)
    setElapsedMinutes(20)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))
    await expect.poll(async () => (await getAllRecords('sessions')).length).toBe(1)
    // 计时会话已直发服务端(练习会话与老师读同一张表)
    await expect.poll(() => server.calls.filter((call) => call.path === `${API_BASE}/practice-sessions` && call.method === 'POST').length).toBe(1)

    cleanup()
    beginSession('laoshi')
    render(<App />)

    // 学员列表:总时长 30 分钟;详情:本周 20 分钟
    await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })
    await user.click(screen.getByRole('button', { name: '学员' }))
    const table = await screen.findByRole('table', { name: '学员列表' })
    const learnerRow = (await within(table).findAllByText('ken'))[0].closest('tr')
    expect(learnerRow).not.toBeNull()
    expect(within(learnerRow!).getByText('30 分钟')).toBeInTheDocument()
    await user.click(within(learnerRow!).getByRole('button', { name: '查看详情' }))
    const weekCell = await screen.findByText('本周练习')
    expect(weekCell.closest('.td-kv-grid')).toHaveTextContent('20 分钟')
  })

  it('shared v2 server rejects missing sources and freezes dual dates without duplicating rewards or accounting', async () => {
    const server = createMockPracticeServer({ timezone: 'UTC' })
    const missing = server.handler(`${API_BASE}/checkins`, 'POST', { contractVersion: 2, completionId: 'not-saved' })!
    expect(missing.status).toBe(409)
    expect(await missing.json()).toMatchObject({ code: 'PRACTICE_COMPLETION_PENDING', retryable: true })
    expect(server.totalPoints()).toBe(0)

    const startedAt = '2026-10-17T16:50:00.000Z', endedAt = '2026-10-17T17:00:00.000Z'
    const body = { contractVersion: 2, completionId: 'observed-source', completionTimeSource: 'original', seconds: 600,
      startedAt, endedAt, source: 'timer', timezone: 'UTC',
      activity: { version: 1, status: 'complete', segments: [{ startedAt, endedAt }] } }
    const first = await server.handler(`${API_BASE}/practice-sessions`, 'POST', body)!.json()
    expect(first).toMatchObject({ rewardDate: '2026-10-17', rewardTimezone: 'UTC', cardDate: '2026-10-18', cardTimezone: 'Asia/Shanghai' })
    const alias = await server.handler(`${API_BASE}/practice-sessions`, 'POST', { ...body, completionId: 'same-endpoints' })!.json()
    expect(alias.canonicalCompletionId).toBe(first.canonicalCompletionId)
    expect(server.state.sessions.reduce((sum, row) => sum + row.seconds, 0)).toBe(600)
    for (const completionId of ['observed-source', 'same-endpoints']) {
      const response = server.handler(`${API_BASE}/checkins`, 'POST', { contractVersion: 2, completionId, minutes: 10 })!
      expect(await response.json()).toMatchObject({ checkin: { date: '2026-10-17' }, rewardDate: '2026-10-17', cardDate: '2026-10-18', points: 20 })
    }
    expect(server.state.ledger.filter(row => row.type === 'checkin')).toHaveLength(1)
    expect(server.state.chests.size).toBe(1)
    expect(server.state.checkinCompletions.size).toBe(1)
  })
})
