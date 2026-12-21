import { beforeEach, describe, expect, it } from 'vitest'
import { beginSession } from '../domain/accounts'
import { setSessionUser } from './api/auth'
import { clearLocalData, getAllRecordsAny } from './db'
import { mockApiFetch } from '../test/mockAuth'
import { refreshCompletionWindow } from './practiceGoal'

const from = '2026-10-18T00:00:00.000Z', to = '2026-10-19T00:00:00.000Z'
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
const adopt = (username: string) => { beginSession(username); setSessionUser({ id: username, username, displayName: username, roles: ['learner'] }) }

describe('practice completion account ownership boundaries', () => {
  beforeEach(async () => { await clearLocalData(); adopt('account-a') })

  it('does not pull or cache another tab account completions under the stale local user', async () => {
    localStorage.setItem('tingxian-active-account', 'account-b')
    let requests = 0
    mockApiFetch(() => { requests += 1; return json({ completions: [{ canonicalCompletionId: 'b-private-event' }],
      hasMore: false, nextCursor: null, window: { from, to } }) })
    expect(await refreshCompletionWindow('account-a', '2026-10-18', 'UTC')).toBeNull()
    expect(requests).toBe(0)
    expect(await getAllRecordsAny('settings')).toEqual([])
  })

  it('drops a delayed completion page if another tab changes the shared active account', async () => {
    let reply!: (response: Response) => void
    mockApiFetch(() => new Promise((resolve) => { reply = resolve }))
    const pending = refreshCompletionWindow('account-a', '2026-10-18', 'UTC')
    localStorage.setItem('tingxian-active-account', 'account-b')
    reply(json({ completions: [], hasMore: false, nextCursor: null, window: { from, to } }))
    expect(await pending).toBeNull()
    expect(await getAllRecordsAny('settings')).toEqual([])
  })
})
