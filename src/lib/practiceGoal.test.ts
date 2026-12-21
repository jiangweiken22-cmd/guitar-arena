import { beforeEach, describe, expect, it } from 'vitest'
import { beginSession } from '../domain/accounts'
import { setSessionUser } from './api/auth'
import { clearLocalData, getAllRecords, putRecord } from './db'
import { mockApiFetch } from '../test/mockAuth'
import type { ServerPracticeCompletion } from './api/practice'
import { derivePracticeGoal, goalDayWindow, observedGoalSeconds, refreshCompletionWindow } from './practiceGoal'

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
const from = '2026-10-18T00:00:00.000Z', to = '2026-10-19T00:00:00.000Z'
const segment = (a: string, b: string) => ({ startedAt: `2026-10-18T${a}:00.000Z`, endedAt: `2026-10-18T${b}:00.000Z` })
const completion = (id: string, segments: ReturnType<typeof segment>[], refs = [id]): ServerPracticeCompletion => ({
  canonicalCompletionId: id, contractVersion: 2, refs, sessionIds: [], startedAt: from, completedAt: to, seconds: 300,
  activity: { version: 1, status: 'complete', segments },
})

describe('cross-device observed practice goal', () => {
  beforeEach(async () => { await clearLocalData(); beginSession('ken'); setSessionUser({ username: 'ken', roles: ['learner'] }) })
  it('unions cloud, local aliases, accounting splits and running intervals without changing accounting', () => {
    const cloud = completion('canonical', [segment('10:00', '10:05')], ['device-a', 'imported'])
    const local = [
      { id: 'split-a', sessionId: 'imported', date: '2026-10-18', seconds: 300, goalActiveIntervals: cloud.activity.segments },
      { id: 'split-b', sessionId: 'device-a', date: '2026-10-18', seconds: 300, goalActiveIntervals: cloud.activity.segments },
    ]
    expect(derivePracticeGoal(local, [cloud, cloud], '2026-10-18', 'UTC', [segment('10:05', '10:08')]).seconds).toBe(480)
    expect(derivePracticeGoal(local, [cloud], '2026-10-18', 'UTC', [segment('10:03', '10:06')]).seconds).toBe(360)
    expect(local.reduce((sum, row) => sum + row.seconds, 0)).toBe(600)
  })
  it('keeps unknown old seconds separate when cloud observed events are available', () => {
    const local = [{ id: 'unknown', date: '2026-10-18', seconds: 300 }]
    const value = derivePracticeGoal(local, [completion('cloud', [segment('10:00', '10:05')])], '2026-10-18', 'UTC')
    expect(value).toMatchObject({ seconds: 300, observedSeconds: 300, estimatedSeconds: 300 })
    expect(derivePracticeGoal(local, [], '2026-10-18', 'UTC').seconds).toBe(300)
  })
  it('counts partial known segments only and never guesses unavailable activity', () => {
    const partial = completion('p', [segment('10:00', '10:01')]); partial.activity.status = 'partial'
    const old = completion('old', []); old.activity = { version: null, status: 'unavailable', segments: [] }
    expect(derivePracticeGoal([], [partial, old], '2026-10-18', 'UTC')).toMatchObject({ seconds: 60, incomplete: true })
  })
  it('handles DST days and accumulates milliseconds before rounding', () => {
    const spring = goalDayWindow('2026-03-08', 'America/New_York')
    const autumn = goalDayWindow('2026-11-01', 'America/New_York')
    expect(Date.parse(spring.to) - Date.parse(spring.from)).toBe(23 * 3_600_000)
    expect(Date.parse(autumn.to) - Date.parse(autumn.from)).toBe(25 * 3_600_000)
    expect(observedGoalSeconds([
      { startedAt: '2026-10-18T00:00:00.100Z', endedAt: '2026-10-18T00:00:00.600Z' },
      { startedAt: '2026-10-18T00:00:01.100Z', endedAt: '2026-10-18T00:00:01.600Z' },
    ], from, to)).toBe(1)
  })
  it('commits complete pages together and preserves last snapshot after half-page failure', async () => {
    const cloud = completion('cloud', [segment('10:00', '10:05')])
    let requests = 0
    mockApiFetch((path) => {
      if (!path.includes('/practice-completions?')) return json({})
      requests += 1
      if (path.includes('cursor=')) return json({ completions: [], hasMore: false, nextCursor: null, window: { from, to } })
      return json({ completions: [cloud], hasMore: true, nextCursor: 'page2', window: { from, to } })
    })
    const saved = await refreshCompletionWindow('ken', '2026-10-18', 'UTC')
    expect(saved?.completions).toHaveLength(1); expect(requests).toBe(2)
    mockApiFetch((path) => {
      if (path.includes('cursor=')) throw new TypeError('offline halfway')
      return json({ completions: [], hasMore: true, nextCursor: 'page2', window: { from, to } })
    })
    await expect(refreshCompletionWindow('ken', '2026-10-18', 'UTC')).rejects.toThrow()
    expect((await getAllRecords<{ id: string; completions: ServerPracticeCompletion[] }>('settings'))[0].completions).toHaveLength(1)
  })
  it('drops a delayed page across account ABA switches without writing cache', async () => {
    let reply!: (body: unknown) => void
    mockApiFetch(() => new Promise((resolve) => { reply = resolve }))
    const pending = refreshCompletionWindow('ken', '2026-10-18', 'UTC')
    beginSession('other'); setSessionUser({ username: 'other', roles: ['learner'] })
    beginSession('ken'); setSessionUser({ username: 'ken', roles: ['learner'] })
    reply(json({ completions: [], hasMore: false, nextCursor: null, window: { from, to } }))
    expect(await pending).toBeNull()
    expect(await getAllRecords('settings')).toHaveLength(0)
  })
})
