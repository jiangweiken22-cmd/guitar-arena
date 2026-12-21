import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getAllRecords, getRecord, putRecord } from './lib/db'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, setMockAuthUser } from './test/mockAuth'
import { listOutboxEntries } from './lib/api/outbox'

/* P4 验收口径(计划「练习计时和每日目标」):
   - 多首曲谱累计达标(A 5 分钟 + B 5 分钟完成 10 分钟目标);
   - 切换曲谱前自动保存当前会话;
   - 今日分钟数 = 已保存 + 未保存合并口径。 */

const SCORE_A = 'p4-score-a'
const SCORE_B = 'p4-score-b'

function shanghaiToday(): string {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

function seedObservedTimer(scoreKey: string, minutes: number) {
  const endedMs = Date.parse(`${shanghaiToday()}T12:00:00+08:00`)
  window.localStorage.setItem(`tingxian-practice-timer:ken:${scoreKey}`, JSON.stringify({
    sessionId: `observed:${scoreKey}`, userId: 'ken', scoreKey,
    startedAt: new Date(endedMs - minutes * 60_000).toISOString(),
    elapsedSeconds: minutes * 60, lastActiveAtMs: endedMs,
    running: false, paused: true, saved: false,
    activityEvidenceVersion: 1,
    goalActiveIntervals: [{ startedAt: new Date(endedMs - minutes * 60_000).toISOString(), endedAt: new Date(endedMs).toISOString() }],
  }))
}

async function seedScore(id: string, title: string, scoreKey: string) {
  await putRecord('scores', {
    id,
    title,
    sourceFileName: `${title}.png`,
    scoreKey,
    detectedTechniqueIds: ['single-note'],
    verifiableTechniqueIds: [],
    draft: { title, tuning: 'standard', notation: 'tab', events: [] },
    createdAt: '2026-09-12T00:00:00.000Z',
  })
}

async function goPractice(user: ReturnType<typeof userEvent.setup>) {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getByRole('button', { name: '练习' }))
  const practice = within(await screen.findByRole('main'))
  await practice.findByText('曲子A')
  return practice
}

describe('P4 练习计时与每日目标验收', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-18T04:30:00Z'))
    await clearLocalData()
    window.localStorage.clear()
    window.sessionStorage.clear()
    beginSession('ken')
  })

  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('A 练 5 分钟 + B 练 5 分钟可完成 10 分钟目标(今日累计口径)', async () => {
    setMockAuthUser({
      username: 'ken',
      roles: ['learner', 'admin'],
      learnerProfile: { dailyGoalMinutes: 10, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' },
      password: '123456',
    })
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const today = shanghaiToday()
    await seedScore('current', '曲子A', SCORE_A)
    await seedScore(`score:${SCORE_B}`, '曲子B', SCORE_B)
    const user = userEvent.setup()
    const practice = await goPractice(user)
    const timer = within(practice.getByRole('region', { name: '练习计时' }))

    await user.click(timer.getByRole('button', { name: '开始计时' }))
    await act(async () => { vi.setSystemTime(new Date(Date.now() + 300_000)) })
    await user.click(timer.getByRole('button', { name: '暂停' }))
    expect(timer.getByText('05:00')).toBeInTheDocument()
    expect(timer.queryByRole('button', { name: '完成今日打卡' })).not.toBeInTheDocument()
    await user.click(await practice.findByRole('button', { name: /^曲子B/ }))
    await expect.poll(async () => (await getAllRecords<{ scoreKey: string; seconds: number }>('sessions'))
      .map(row => ({ scoreKey: row.scoreKey, seconds: row.seconds }))).toEqual([{ scoreKey: SCORE_A, seconds: 300 }])
    await expect.poll(async () => (await getRecord<{ scoreKey: string }>('scores', 'current'))?.scoreKey).toBe(SCORE_B)
    expect(timer.getByText('00:00')).toBeInTheDocument()
    expect(await timer.findByText(/今日已练 5 分钟 \/ 目标 10 分钟/)).toBeInTheDocument()

    await user.click(timer.getByRole('button', { name: '开始计时' }))
    await act(async () => { vi.setSystemTime(new Date(Date.now() + 300_000)) })
    await user.click(timer.getByRole('button', { name: '暂停' }))
    expect(timer.getByText('05:00')).toBeInTheDocument()
    expect(timer.getByText(/今日已练 10 分钟 \/ 目标 10 分钟/)).toBeInTheDocument()
    await user.click(timer.getByRole('button', { name: '结束并保存' }))
    expect(await practice.findByText('本次练习 5 分钟 已同步保存。')).toBeInTheDocument()
    await expect.poll(async () => (await getAllRecords('sessions')).length).toBe(2)
    expect(timer.getByText('00:00')).toBeInTheDocument()
    expect(await timer.findByText(/今日已练 10 分钟 \/ 目标 10 分钟/)).toBeInTheDocument()
    await user.click(timer.getByRole('button', { name: '完成今日打卡' }))
    await expect.poll(async () => getRecord<{ checkIns: Array<{ date: string }>; points: number }>('progress', 'current'))
      .toMatchObject({ checkIns: [{ date: today }], points: 20 })
    expect(await practice.findByText(`已完成今日打卡（${today}）！`)).toBeInTheDocument()
    expect(timer.getByText(/今日已练 10 分钟 \/ 目标 10 分钟/)).toBeInTheDocument()
    expect(server.state.checkins.get(today)?.minutes).toBe(5)
    expect(server.state.sessions.reduce((sum, row) => sum + row.seconds, 0)).toBe(600)
    expect([...server.state.completions.values()].map(row => row.activity.status)).toEqual(['complete', 'complete'])
    expect(server.totalPoints()).toBe(20)
    expect(await listOutboxEntries()).toEqual([])
    const checkin = server.calls.find(call => call.path === '/api/v1/checkins' && call.method === 'POST')
    expect(checkin?.body).toMatchObject({ contractVersion: 2, minutes: 5 })
    expect(checkin?.body).not.toHaveProperty('date')
    expect(await getAllRecords('sessions')).toHaveLength(2)
    await expect.poll(async () => getAllRecords('pointLedger'))
      .toMatchObject([{ type: 'checkin', amount: 20, referenceId: `checkin:${today}` }])
  })

  it('切换曲谱前自动保存当前会话,旧曲时长进入今日累计', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    await seedScore('current', '曲子A', SCORE_A)
    await seedScore(`score:${SCORE_B}`, '曲子B', SCORE_B)
    seedObservedTimer(SCORE_A, 5)
    const user = userEvent.setup()
    await goPractice(user)

    // 曲子A 有 5 分钟未保存会话;切到曲子B
    expect(await screen.findByText('05:00')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^曲子B/ }))

    // 曲子A 的会话已落账:本地 sessions 一条 300 秒,服务端 practice-sessions 一条
    await expect.poll(async () => (await getAllRecords<{ scoreKey: string; seconds: number }>('sessions'))
      .some((record) => record.scoreKey === SCORE_A && record.seconds === 300)).toBe(true)
    await expect.poll(() => server.state.sessions.reduce((sum, row) => sum + row.seconds, 0)).toBe(300)
    // 旧会话已清除(不会重复计时),今日累计仍在
    expect(window.localStorage.getItem(`tingxian-practice-timer:ken:${SCORE_A}`)).toBeNull()
    expect(await screen.findByText(/今日已练 5 分钟 \/ 目标 30 分钟/)).toBeInTheDocument()
  })
})
