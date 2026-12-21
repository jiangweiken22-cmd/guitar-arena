import { beforeEach, describe, expect, it } from 'vitest'
import { cacheMeSnapshot, fetchMeDetailed, getSessionUser, logout, patchLearnerProfile, readLatestMeSnapshot, setSessionUser, type SessionUser } from './auth'

const user = (username: string): SessionUser => ({ id: `test-${username}`, username, displayName: username, roles: ['learner'],
  learnerProfile: { dailyGoalMinutes: 10, weeklySessions: 5, timezone: 'UTC', onboardingCompletedAt: '2026-10-01T00:00:00Z' } })
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
function adopt(username: string) {
  const next = user(username)
  localStorage.setItem('tingxian-active-account', username)
  setSessionUser(next)
  cacheMeSnapshot(next)
}

describe('authentication asynchronous account boundaries', () => {
  beforeEach(() => { localStorage.clear(); adopt('account-a') })

  it('does not let a delayed /me success replace the next account or its offline snapshot', async () => {
    const response = deferred<Response>()
    const pending = fetchMeDetailed({ fetchImpl: async () => response.promise })
    adopt('account-b')
    response.resolve(json(200, { user: user('account-a') }))
    expect(await pending).toEqual({ outcome: 'superseded', user: null })
    expect(getSessionUser()?.username).toBe('account-b')
    expect(readLatestMeSnapshot()?.username).toBe('account-b')
  })

  it.each([401, 403])('does not erase the next account snapshot when an old /me returns %s', async (status) => {
    const response = deferred<Response>()
    const pending = fetchMeDetailed({ fetchImpl: async () => response.promise })
    adopt('account-b')
    response.resolve(json(status, { error: 'old session expired' }))
    expect(await pending).toEqual({ outcome: 'superseded', user: null })
    expect(getSessionUser()?.username).toBe('account-b')
    expect(readLatestMeSnapshot()?.username).toBe('account-b')
  })

  it.each(['account-b', 'account-a'])('does not merge an old profile PATCH into the active session after A→B%s', async (destination) => {
    const response = deferred<Response>()
    const pending = patchLearnerProfile({ timezone: 'Asia/Shanghai' }, { fetchImpl: async () => response.promise })
    const rejected = expect(pending).rejects.toThrow('Session changed')
    adopt('account-b')
    if (destination === 'account-a') adopt('account-a')
    response.resolve(json(200, { learnerProfile: { dailyGoalMinutes: 99, weeklySessions: 7, timezone: 'Asia/Shanghai', onboardingCompletedAt: null } }))
    await rejected
    expect(getSessionUser()?.username).toBe(destination)
    expect(getSessionUser()?.learnerProfile).toEqual(user(destination).learnerProfile)
  })

  it('在线保存学员目标后，断网恢复读取同一份最新离线快照', async () => {
    const savedProfile = { dailyGoalMinutes: 25, weeklySessions: 7, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-10-01T00:00:00Z' }
    await patchLearnerProfile({ dailyGoalMinutes: 25, weeklySessions: 7, timezone: 'Asia/Shanghai' }, {
      fetchImpl: async () => json(200, { learnerProfile: savedProfile }),
    })
    expect(getSessionUser()?.learnerProfile).toEqual(savedProfile)

    const offline = await fetchMeDetailed({ fetchImpl: async () => { throw new TypeError('network offline') } })

    expect(offline).toEqual({ outcome: 'offline', user: null })
    expect(readLatestMeSnapshot()?.username).toBe('account-a')
    expect(readLatestMeSnapshot()?.learnerProfile).toEqual(savedProfile)
  })

  it.each(['account-b', 'account-a'])('does not clear the new session or snapshot after an old logout resolves following A→B%s', async (destination) => {
    const response = deferred<Response>()
    const pending = logout({ fetchImpl: async () => response.promise })
    adopt('account-b')
    if (destination === 'account-a') adopt('account-a')
    response.resolve(json(200, { ok: true }))
    await pending
    expect(getSessionUser()?.username).toBe(destination)
    expect(readLatestMeSnapshot()?.username).toBe(destination)
  })
})
