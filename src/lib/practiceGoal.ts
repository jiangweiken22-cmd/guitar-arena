import { useEffect, useMemo, useState } from 'react'
import { currentSessionUsername } from '../domain/accounts'
import { getAllRecordsAny, getRecordAny, putRecord } from './db'
import { listPracticeCompletions, type PracticeActivitySnapshot, type ServerPracticeCompletion } from './api/practice'
import { getSessionRevision } from './api/auth'
import { onProgressResync } from './api/progressSync'
import { listPracticeSessions, localDateInZone, nextLocalMidnightMs, practiceGoalIntervals, type PracticeActiveInterval, sessionElapsedSeconds } from './practiceTimer'

export type GoalSessionRecord = {
  id: string; sessionId?: string; date?: string; seconds?: number; synced?: boolean
  goalActiveIntervals?: PracticeActiveInterval[]
  canonicalCompletionId?: string; contractVersion?: number
  mutationId?: string; endedAt?: string; completionSeconds?: number; rewardDate?: string; cardDate?: string
  activity?: PracticeActivitySnapshot
}
export type CompletionWindow = {
  id: string; username: string; timezone: string; date: string
  from: string; to: string; receivedAt: number; completions: ServerPracticeCompletion[]
}

/** Find a real local midnight, including 23/25-hour DST days. */
export function goalDayWindow(date: string, timezone: string): { from: string; to: string } {
  const anchor = Date.parse(`${date}T00:00:00Z`)
  let low = anchor - 36 * 3_600_000
  let high = anchor + 36 * 3_600_000
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (localDateInZone(timezone, mid) < date) low = mid + 1
    else high = mid
  }
  return { from: new Date(low).toISOString(), to: new Date(nextLocalMidnightMs(timezone, low)).toISOString() }
}

/** Union absolute observed milliseconds before clipping and rounding once. */
export function observedGoalSeconds(intervals: PracticeActiveInterval[], from: string, to: string): number {
  const start = Date.parse(from), end = Date.parse(to)
  const spans = intervals.map((item) => [Math.max(start, Date.parse(item.startedAt)), Math.min(end, Date.parse(item.endedAt))])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).sort((a, b) => a[0] - b[0])
  let milliseconds = 0, left = 0, right = 0
  for (const [a, b] of spans) {
    if (a > right) { milliseconds += right - left; left = a; right = b }
    else right = Math.max(right, b)
  }
  return Math.floor((milliseconds + right - left) / 1000)
}

export function derivePracticeGoal(records: GoalSessionRecord[], completions: ServerPracticeCompletion[], date: string, timezone: string, running: PracticeActiveInterval[] = [], window = goalDayWindow(date, timezone)) {
  const { from, to } = window
  const canonical = new Map<string, ServerPracticeCompletion>()
  for (const item of completions) canonical.set(item.canonicalCompletionId, item)
  const aliases = new Map<string, ServerPracticeCompletion>()
  const intervals = [...running]
  let incomplete = false
  for (const item of canonical.values()) {
    for (const ref of [item.canonicalCompletionId, ...(item.refs ?? [])]) if (ref) aliases.set(ref, item)
    intervals.push(...(item.activity?.segments ?? []))
    if (item.activity?.status !== 'complete') incomplete = true
  }
  const seen = new Set<string>()
  const estimated = new Set<string>()
  let estimatedSeconds = 0
  for (const record of records) {
    const key = record.canonicalCompletionId ?? record.sessionId ?? record.id
    const remote = aliases.get(key) ?? (record.sessionId ? aliases.get(record.sessionId) : undefined)
    if (Array.isArray(record.goalActiveIntervals)) {
      if (seen.has(key)) continue
      seen.add(key)
      // An accepted snapshot is authoritative; v1 may still lack local observed evidence.
      if (!remote || remote.activity?.status === 'unavailable') {
        intervals.push(...(record.activity?.segments ?? record.goalActiveIntervals))
        if (record.activity && record.activity.status !== 'complete') incomplete = true
      }
    } else if (!remote && record.date === date && !estimated.has(`${key}:${date}`)
      && !records.some((row) => (row.sessionId ?? row.id) === (record.sessionId ?? record.id) && Array.isArray(row.goalActiveIntervals))) {
      estimated.add(`${key}:${date}`)
      estimatedSeconds += Math.max(0, Number(record.seconds) || 0)
    }
  }
  const observedSeconds = observedGoalSeconds(intervals, from, to)
  return { seconds: observedSeconds + (completions.length ? 0 : estimatedSeconds), observedSeconds, estimatedSeconds, incomplete }
}

const windowKey = (username: string, timezone: string, date: string) => `u:${username}:practice-goal:${encodeURIComponent(timezone)}:${date}`
const inFlight = new Map<string, Promise<CompletionWindow | null>>()

function goalOwnerIsActive(username: string): boolean {
  try { return currentSessionUsername() === username && localStorage.getItem('tingxian-active-account') === username }
  catch { return false }
}

/** A single settings row commits only a fully fetched window, outside the accounting ledger. */
export function refreshCompletionWindow(username: string, date: string, timezone: string): Promise<CompletionWindow | null> {
  const id = windowKey(username, timezone, date)
  const identityRevision = getSessionRevision()
  if (!goalOwnerIsActive(username)) return Promise.resolve(null)
  const flightKey = `${id}:${identityRevision}`
  const existing = inFlight.get(flightKey)
  if (existing) return existing
  const pending = (async () => {
    const window = goalDayWindow(date, timezone)
    const completions: ServerPracticeCompletion[] = []
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      const page = await listPracticeCompletions({ ...window, cursor, limit: 200 }, { expectedUsername: username })
      if (!goalOwnerIsActive(username) || getSessionRevision() !== identityRevision) return null
      if (page.window.from !== window.from || page.window.to !== window.to || !Array.isArray(page.completions)) throw new Error('Invalid completion window')
      completions.push(...page.completions)
      if (!page.hasMore) break
      if (!page.nextCursor || seen.has(page.nextCursor)) throw new Error('Incomplete completion window')
      cursor = page.nextCursor
      seen.add(cursor)
    } while (true)
    if (!goalOwnerIsActive(username) || getSessionRevision() !== identityRevision) return null
    const snapshot: CompletionWindow = { id, username, timezone, date, ...window, receivedAt: Date.now(), completions }
    await putRecord('settings', snapshot)
    return snapshot
  })().finally(() => { inFlight.delete(flightKey) })
  inFlight.set(flightKey, pending)
  return pending
}

export function usePracticeGoal(username: string, date: string, timezone: string, revision = 0) {
  const key = windowKey(username, timezone, date)
  const dayWindow = useMemo(() => goalDayWindow(date, timezone), [date, timezone])
  const [saved, setSaved] = useState<{ key: string; records: GoalSessionRecord[]; snapshot: CompletionWindow | null; fresh: boolean }>({ key: '', records: [], snapshot: null, fresh: false })
  const [, setTick] = useState(0)
  useEffect(() => {
    let active = true, sequence = 0
    const refresh = async () => {
      const request = ++sequence
      const identityRevision = getSessionRevision()
      const valid = () => active && request === sequence && getSessionRevision() === identityRevision
        && (username === 'guest' ? !currentSessionUsername() : goalOwnerIsActive(username))
      const prefix = username === 'guest' ? '' : `u:${username}:`
      const [records, snapshot] = await Promise.all([
        getAllRecordsAny<GoalSessionRecord>('sessions').then((rows) => rows.filter((row) => prefix ? row.id.startsWith(prefix) : !row.id.startsWith('u:'))).catch(() => []),
        getRecordAny<CompletionWindow>('settings', key).catch(() => undefined),
      ])
      if (!valid()) return
      setSaved({ key, records, snapshot: snapshot ?? null, fresh: false })
      if (username === 'guest') return
      try {
        const next = await refreshCompletionWindow(username, date, timezone)
        if (valid() && next) setSaved({ key, records, snapshot: next, fresh: true })
      } catch { /* Keep the last complete window; a partial pull never erases it. */ }
    }
    void refresh()
    const unsubscribe = onProgressResync(() => { void refresh() })
    const foreground = () => { if (document.visibilityState !== 'hidden') { setTick((value) => value + 1); void refresh() } }
    window.addEventListener('focus', foreground)
    window.addEventListener('online', foreground)
    document.addEventListener('visibilitychange', foreground)
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000)
    return () => { active = false; unsubscribe(); window.clearInterval(timer); window.removeEventListener('focus', foreground); window.removeEventListener('online', foreground); document.removeEventListener('visibilitychange', foreground) }
  }, [username, date, timezone, key, revision])
  const current = saved.key === key ? saved : { records: [], snapshot: null, fresh: false }
  const timers = listPracticeSessions(username)
  const running = timers.flatMap((session) => practiceGoalIntervals(session))
  const legacyUnsavedEstimate = timers.filter((session) => !Array.isArray(session.goalActiveIntervals) && !practiceGoalIntervals(session).length)
    .reduce((total, session) => total + sessionElapsedSeconds(session), 0)
  const derived = derivePracticeGoal(current.records, current.snapshot?.completions ?? [], date, timezone, running, dayWindow)
  return { ...derived, estimatedSeconds: derived.estimatedSeconds + legacyUnsavedEstimate, seconds: current.snapshot ? derived.observedSeconds : derived.seconds + legacyUnsavedEstimate, fresh: current.fresh, receivedAt: current.snapshot?.receivedAt, completions: current.snapshot?.completions ?? [] }
}
