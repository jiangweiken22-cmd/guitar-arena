import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getRecord, putRecord } from './lib/db'
import { migrateLocalDataToCloud } from './lib/migration'
import { API_BASE } from './lib/api/client'
import { flushOutbox, listOutboxEntries } from './lib/api/outbox'
import { requestProgressResync, resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch, setMockAuthUser } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/* 与 App.tsx / mockPracticeServer 一致的「上海今天」及日期平移 */
function shanghaiToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}
function dayAdd(date: string, delta: number): string {
  const base = new Date(`${date}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}

const SCORE_KEY = 'test-score-key' // 与 seedCurrentScoreForTest 一致

function setElapsedMinutes(username: string, minutes: number) {
  const endedMs = Date.parse(`${shanghaiToday()}T12:00:00+08:00`)
  const startedAt = new Date(endedMs - minutes * 60_000).toISOString()
  window.localStorage.setItem(`tingxian-practice-timer:${username}:${SCORE_KEY}`, JSON.stringify({
    sessionId: `observed:${username}:${SCORE_KEY}`, userId: username, scoreKey: SCORE_KEY,
    startedAt, elapsedSeconds: minutes * 60, lastActiveAtMs: endedMs,
    running: false, paused: true, saved: false, activityEvidenceVersion: 1,
    goalActiveIntervals: [{ startedAt, endedAt: new Date(endedMs).toISOString() }],
  }))
}

/* P2 进度服务端化集成:启动合并 / 迁移衔接 / 服务端确认 / 断网排队恢复 / 账号切换不串号 / 标签页冲突。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-practice.mjs)。 */
describe('P2 进度与打卡的服务端同步', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T04:30:00Z'))
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('启动时合并服务端权威进度:首页显示服务端积分与连续天数', async () => {
    const server = createMockPracticeServer()
    const today = shanghaiToday()
    server.seedCheckin(dayAdd(today, -2))
    server.seedCheckin(dayAdd(today, -1))
    server.seedCheckin(today)
    server.seedPoints(40) // 3×20 + 40 = 100
    mockApiFetch(server.handler)
    beginSession('ken')
    await seedCurrentScoreForTest()

    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    fireEvent.click(await screen.findByRole('button', { name: /今日挑战/ }))
    const streak = await screen.findByLabelText('连续练习')
    await expect.poll(() => streak.textContent ?? '').toContain('3 天')
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(100)
  })

  it('迁移上云后清空本机:首页进度来自服务端而非旧本机缓存', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const today = shanghaiToday()
    const days = [dayAdd(today, -2), dayAdd(today, -1), today]
    beginSession('ken')
    await seedCurrentScoreForTest()
    await putRecord('progress', {
      id: 'current',
      points: 100, // 本机旧值;上云后应以服务端重算为准
      checkIns: days.map((date) => ({ date, source: 'timer' })),
    })
    await putRecord('sessions', { id: 'timer-old', date: days[0], seconds: 600, source: 'timer', scoreKey: SCORE_KEY })

    const summary = await migrateLocalDataToCloud('ken')
    expect(summary.failed).toBe(0)
    // 服务端:3 天打卡 60 分 + 连续 3 天里程碑 10 分 = 70
    expect(server.totalPoints()).toBe(70)

    await clearLocalData()
    beginSession('ken')
    await seedCurrentScoreForTest() // 首谱门槛;进度已被清空
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    fireEvent.click(await screen.findByRole('button', { name: /今日挑战/ }))
    const streak = await screen.findByLabelText('连续练习')
    await expect.poll(() => streak.textContent ?? '').toContain('3 天')
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(70)
  })

  it('计时打卡:服务端确认后本地入账、outbox 清空、幂等键随请求发出', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('ken')
    await seedCurrentScoreForTest()
    setElapsedMinutes('ken', 30)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已完成今日打卡')
    // 服务端已确认后本地落账
    await expect.poll(async () => (await getRecord<{ points: number; checkIns: Array<{ date: string }> }>('progress', 'current'))?.checkIns.length ?? 0).toBe(1)
    // 直发成功:outbox 清空
    await expect.poll(async () => (await listOutboxEntries()).length).toBe(0)
    // 两个写请求都带了幂等键
    const checkinCall = server.calls.find((call) => call.path === `${API_BASE}/checkins` && call.method === 'POST')
    const sessionCall = server.calls.find((call) => call.path === `${API_BASE}/practice-sessions` && call.method === 'POST')
    expect(checkinCall?.idempotencyKey).toBe(`checkin-v2:observed:ken:${SCORE_KEY}`)
    expect(sessionCall?.idempotencyKey).toBe(`timer-v2:observed:ken:${SCORE_KEY}`)
    expect(sessionCall?.body.activity).toMatchObject({ version: 1, status: 'complete' })
    expect(checkinCall?.body).toEqual({ contractVersion: 2, completionId: `observed:ken:${SCORE_KEY}`, source: 'timer', minutes: 30 })
    // 服务端入账后 resync 纠正:本地积分最终被服务端权威值覆盖(1 天打卡 = 20 分,无里程碑)
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(20)
  })

  it('断网时打卡落 outbox 待同步;恢复后补传成功并回到「已同步」', async () => {
    // 先断网:progress/checkins/practice-sessions 全部网络层失败
    mockApiFetch((path) => {
      if ([`${API_BASE}/progress`, `${API_BASE}/checkins`, `${API_BASE}/practice-sessions`].includes(path)) {
        return Promise.reject(new TypeError('fetch failed'))
      }
      return undefined
    })
    beginSession('ken')
    await seedCurrentScoreForTest()
    setElapsedMinutes('ken', 30)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await waitFor(() => expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled())
    await user.click(await screen.findByRole('button', { name: '完成今日打卡' }))
    expect(await screen.findByRole('status')).toHaveTextContent('奖励日期待联网确认；积分尚未入账')
    expect(screen.queryByText(/已完成今日打卡/)).not.toBeInTheDocument()
    await expect.poll(async () => (await getRecord<{ points: number; checkIns: unknown[] }>('progress', 'current'))?.points ?? 0).toBe(0)
    await expect.poll(async () => (await getRecord<{ checkIns: unknown[] }>('progress', 'current'))?.checkIns.length ?? 0).toBe(0)

    // 两条写操作排队待补传;设置页「账户与偏好设置」显示「待同步」
    await expect.poll(async () => (await listOutboxEntries()).filter((entry) => entry.status === 'pending').length).toBe(2)
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    expect(await screen.findByLabelText('云端同步状态')).toHaveTextContent('已保存本机，待同步')

    // 恢复网络:补传 + 重拉权威进度
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    await act(async () => {
      await flushOutbox({ onSynced: () => requestProgressResync() })
    })
    await expect.poll(() => server.calls.filter((call) => call.method === 'POST' && call.path === `${API_BASE}/checkins`).length).toBe(1)
    await expect.poll(async () => (await listOutboxEntries()).length).toBe(0)
    await expect.poll(() => screen.getByLabelText('云端同步状态').textContent ?? '').toContain('已同步到云端')
    expect(server.totalPoints()).toBe(20)
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(20)
  })

  it('账号切换后,旧账号晚到的 /progress 响应被丢弃,不污染新账号', async () => {
    // test 账号:已完成引导 + 有曲谱 + 迁移提示不再出现
    setMockAuthUser({
      username: 'test',
      roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' },
      password: 'test',
    })
    beginSession('test')
    await seedCurrentScoreForTest()
    window.localStorage.setItem('tingxian-migration-done:test', '1')
    beginSession('ken')
    await seedCurrentScoreForTest()

    // ken 的 /progress 挂起;test 的立即返回空进度
    let resolveKenProgress: ((response: Response) => void) | null = null
    const kenProgress = new Promise<Response>((resolve) => { resolveKenProgress = resolve })
    mockApiFetch((path, method) => {
      const who = window.sessionStorage.getItem('tingxian-auth')
      if (path === `${API_BASE}/progress` && method === 'GET') {
        if (who === 'ken') return kenProgress
        return json({ points: 0, streak: 0, totalSeconds: 0, weekSeconds: 0, checkinDates: [] })
      }
      if (path === `${API_BASE}/checkins` && method === 'GET') return json({ checkins: [] })
      return undefined
    })

    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' }) // ken 的首页(本地缓存先行)

    // 登出 ken,表单登录 test(ken 的 /progress 仍在挂起);P12:退出登录移到设置页「账户与偏好设置」底部
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    await user.click(await screen.findByRole('button', { name: '退出登录' }))
    await screen.findByRole('heading', { name: '练吉他' })
    await user.type(screen.getByLabelText('用户名'), 'test')
    await user.type(screen.getByLabelText('密码'), 'test')
    await user.click(screen.getByRole('button', { name: '登录' }))

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    fireEvent.click(await screen.findByRole('button', { name: /今日挑战/ }))
    const streak = await screen.findByLabelText('连续练习')
    await expect.poll(() => streak.textContent ?? '').toContain('0 天')

    // ken 的响应此时才到达:必须被丢弃,不得覆盖 test 的视图
    await act(async () => {
      resolveKenProgress?.(json({ points: 999, streak: 9, totalSeconds: 0, weekSeconds: 0, checkinDates: [shanghaiToday()] }))
      await kenProgress.catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(streak).toHaveTextContent('0 天')
    expect(streak).not.toHaveTextContent('9 天')
  })

  it('另一个标签页切换账号后,本标签页锁定并要求重新登录', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    const event = typeof StorageEvent === 'function'
      ? new StorageEvent('storage', { key: 'tingxian-active-account', newValue: 'laoshi' })
      : Object.assign(new Event('storage'), { key: 'tingxian-active-account', newValue: 'laoshi' })
    act(() => { window.dispatchEvent(event) })

    expect(await screen.findByRole('alertdialog', { name: '账号已在其他标签页切换' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重新登录' }))
    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBeNull()
  })
})
