import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearLocalData } from './db'
import { endPracticeSession, loadPracticeSession, pausePracticeSession, practiceGoalIntervals, practiceGoalSeconds, practiceSessionStorageKey, resumePracticeSession, startPracticeSession, unsavedPracticeGoalSeconds } from './practiceTimer'
import { sumPracticeGoalSeconds, useToday } from '../views/shared'
import { mockApiFetch } from '../test/mockAuth'
import { listOutboxEntries } from './api/outbox'

const zone = 'America/Los_Angeles'
const beforeMidnight = Date.parse('2026-10-21T06:59:00.000Z') // Oct 20, 23:59 PDT
const date = '2026-10-21'
const interval = (start: number, end: number) => ({ startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString() })

describe('practice goal uses replayable activity and the learner timezone', () => {
  beforeEach(async () => { await clearLocalData(); localStorage.clear(); localStorage.setItem('tingxian-active-account', 'ken') })
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('clips a running interval at learner midnight, keeps Shanghai independent, and isolates accounts', () => {
    startPracticeSession('ken', 'score', { now: () => beforeMidnight })
    const after = beforeMidnight + 120_000
    expect(unsavedPracticeGoalSeconds('ken', date, zone, after)).toBe(60)
    expect(unsavedPracticeGoalSeconds('ken', '2026-10-20', zone, after)).toBe(60)
    expect(unsavedPracticeGoalSeconds('ken', date, 'Asia/Shanghai', after)).toBe(120)
    expect(unsavedPracticeGoalSeconds('other', date, zone, after)).toBe(0)
  })

  it('does not move paused minutes to tomorrow, then keeps disjoint active intervals across refresh', () => {
    startPracticeSession('ken', 'score', { now: () => beforeMidnight })
    pausePracticeSession('ken', 'score', { now: () => beforeMidnight + 30_000 })
    expect(unsavedPracticeGoalSeconds('ken', date, zone, beforeMidnight + 3_600_000)).toBe(0)
    expect(unsavedPracticeGoalSeconds('ken', '2026-10-20', zone, beforeMidnight + 3_600_000)).toBe(30)
    resumePracticeSession('ken', 'score', { now: () => beforeMidnight + 120_000 })
    const restored = loadPracticeSession('ken', 'score')!
    expect(practiceGoalSeconds(practiceGoalIntervals(restored, beforeMidnight + 150_000), date, zone)).toBe(30)
    expect(unsavedPracticeGoalSeconds('ken', '2026-10-20', zone, beforeMidnight + 150_000)).toBe(30)
  })

  it('resuming an older paused score pauses the newer score, without overlapping goal time', () => {
    startPracticeSession('ken', 'old', { now: () => beforeMidnight })
    pausePracticeSession('ken', 'old', { now: () => beforeMidnight + 10_000 })
    startPracticeSession('ken', 'new', { now: () => beforeMidnight + 10_000 })
    resumePracticeSession('ken', 'old', { now: () => beforeMidnight + 20_000 })
    expect(loadPracticeSession('ken', 'new')?.running).toBe(false)
    expect(unsavedPracticeGoalSeconds('ken', '2026-10-20', zone, beforeMidnight + 30_000)).toBe(30)
  })

  it('preserves original goal intervals offline while the existing accounting payload stays compressed', async () => {
    mockApiFetch(() => Promise.reject(new TypeError('offline')))
    startPracticeSession('ken', 'score', { now: () => beforeMidnight })
    pausePracticeSession('ken', 'score', { now: () => beforeMidnight + 30_000 })
    resumePracticeSession('ken', 'score', { now: () => beforeMidnight + 120_000 })
    const ended = (await endPracticeSession('ken', 'score', { now: () => beforeMidnight + 150_000 }, { timezone: zone }))!
    expect(ended.syncResult).toBe('queued')
    expect(ended.goalActiveIntervals).toEqual([interval(beforeMidnight, beforeMidnight + 30_000), interval(beforeMidnight + 120_000, beforeMidnight + 150_000)])
    expect(ended.seconds).toBe(60)
    const [queued] = await listOutboxEntries()
    expect(queued.body).toMatchObject({ seconds: 60, startedAt: new Date(beforeMidnight + 90_000).toISOString(), endedAt: new Date(beforeMidnight + 150_000).toISOString(), timezone: zone })
    expect(queued.body).not.toHaveProperty('goalActiveIntervals')
    const records = [
      { id: 'timer:one:2026-10-20', sessionId: ended.sessionId, date: '2026-10-20', seconds: 1, goalActiveIntervals: ended.goalActiveIntervals },
      { id: 'timer:one:2026-10-21', sessionId: ended.sessionId, date, seconds: 59, goalActiveIntervals: ended.goalActiveIntervals },
      { id: 'duplicate', sessionId: ended.sessionId, date, seconds: 59 },
    ]
    expect(sumPracticeGoalSeconds(records, date, zone) + unsavedPracticeGoalSeconds('ken', date, zone, beforeMidnight + 150_000)).toBe(30)
    expect(sumPracticeGoalSeconds(records, '2026-10-20', zone)).toBe(30)
    expect(sumPracticeGoalSeconds(records, date, 'Asia/Shanghai')).toBe(60)
  })

  it('does not invent legacy pause endpoints; a new active segment can contribute without promoting old seconds', () => {
    localStorage.setItem(practiceSessionStorageKey('ken', 'score'), JSON.stringify({ startedAt: null, accumulatedMs: 600_000, running: false }))
    expect(unsavedPracticeGoalSeconds('ken', date, zone, beforeMidnight + 120_000)).toBe(0)
    resumePracticeSession('ken', 'score', { now: () => beforeMidnight + 120_000 })
    expect(unsavedPracticeGoalSeconds('ken', date, zone, beforeMidnight + 150_000)).toBe(30)
    pausePracticeSession('ken', 'score', { now: () => beforeMidnight + 150_000 })
    expect(unsavedPracticeGoalSeconds('ken', date, zone, beforeMidnight + 180_000)).toBe(30)
    expect(loadPracticeSession('ken', 'score')?.elapsedSeconds).toBe(630)
    expect(sumPracticeGoalSeconds([{ id: 'legacy-saved', date, seconds: 120 }], date, zone)).toBe(120)
  })

  it('refreshes the goal date at midnight, on timezone changes and after a suspended tab returns', () => {
    vi.useFakeTimers()
    vi.setSystemTime(beforeMidnight + 59_999)
    function Today({ timezone }: { timezone: string }) { return <output aria-label="goal date">{useToday(timezone)}</output> }
    const view = render(<Today timezone={zone} />)
    expect(screen.getByLabelText('goal date')).toHaveTextContent('2026-10-20')
    act(() => { vi.advanceTimersByTime(2) })
    expect(screen.getByLabelText('goal date')).toHaveTextContent(date)
    view.rerender(<Today timezone="Pacific/Honolulu" />)
    expect(screen.getByLabelText('goal date')).toHaveTextContent('2026-10-20')
    vi.setSystemTime('2026-10-23T07:00:00Z')
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByLabelText('goal date')).toHaveTextContent('2026-10-22')
  })
})
