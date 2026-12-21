import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as db from '../db'
import { getSessionRevision, setSessionUser } from './auth'
import { enqueueMutation, flushOutbox, syncOrEnqueue, type OutboxEntry } from './outbox'

const originalReadAll = db.getAllRecordsAny
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const user = (username: string) => ({ id: `test-${username}`, username, displayName: username, roles: ['learner'] })

function adopt(username: string) {
  localStorage.setItem('tingxian-active-account', username)
  setSessionUser(user(username))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('outbox asynchronous account boundaries', () => {
  beforeEach(async () => {
    await db.clearLocalData()
    localStorage.clear()
    adopt('account-a')
  })
  afterEach(() => { vi.restoreAllMocks(); setSessionUser(null); localStorage.clear() })

  it.each([401, 403, 409, 503])('keeps a delayed direct-send %s failure inside the original namespace', async (status) => {
    const started = deferred<void>(), response = deferred<Response>()
    const onSent = vi.fn(), onSynced = vi.fn()
    const pending = syncOrEnqueue({ path: '/practice-sessions', body: { seconds: 123, privateMarker: 'account-a-only' }, idempotencyKey: 'a-event' }, {
      fetchImpl: async () => { started.resolve(); return response.promise }, onSent, onSynced,
    })
    await started.promise
    adopt('account-b')
    response.resolve(json(status, { error: 'delayed failure' }))
    expect(await pending).toBe('queued')

    const rows = await db.getAllRecordsAny<OutboxEntry>('syncOutbox')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ userId: 'account-a', idempotencyKey: 'a-event', body: { privateMarker: 'account-a-only' } })
    expect(rows[0].id).toMatch(/^u:account-a:/)
    expect(await db.getAllRecords('syncOutbox')).toEqual([])
    expect(onSent).not.toHaveBeenCalled()
    expect(onSynced).not.toHaveBeenCalled()
  })

  it.each(['account-b', 'account-a'])('suppresses direct-send callbacks after A→B%s', async (destination) => {
    const started = deferred<void>(), response = deferred<Response>()
    const onSent = vi.fn(), onSynced = vi.fn()
    const revision = getSessionRevision()
    const pending = syncOrEnqueue({ path: '/practice-sessions', body: { seconds: 12 }, idempotencyKey: 'a-event' }, {
      fetchImpl: async () => { started.resolve(); return response.promise }, onSent, onSynced,
    })
    await started.promise
    adopt('account-b')
    if (destination === 'account-a') adopt('account-a')
    expect(getSessionRevision()).not.toBe(revision)
    response.resolve(json(201, { owner: 'account-a' }))
    expect(await pending).toBe('sent')
    expect(onSent).not.toHaveBeenCalled()
    expect(onSynced).not.toHaveBeenCalled()
    expect(await db.getAllRecordsAny('syncOutbox')).toEqual([])
  })

  it.each(['account-b', 'account-a'])('does not enter dependency flush after A→B%s during its asynchronous queue read', async (destination) => {
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 12, owner: 'account-a' }, idempotencyKey: 'a-practice' })
    adopt('account-b')
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 34, owner: 'account-b' }, idempotencyKey: 'b-practice' })
    adopt('account-a')

    const entered = deferred<void>(), release = deferred<void>()
    let reads = 0
    vi.spyOn(db, 'getAllRecordsAny').mockImplementation(async (store) => {
      const rows = await originalReadAll(store)
      if (store === 'syncOutbox' && ++reads === 2) { entered.resolve(); await release.promise }
      return rows
    })
    const fetchImpl = vi.fn(async () => json(201, { accepted: true }))
    const onSent = vi.fn(), onSynced = vi.fn()
    const pending = syncOrEnqueue({ path: '/checkins', body: { contractVersion: 2, completionId: 'a-practice' },
      idempotencyKey: 'a-checkin', dependsOn: ['a-practice'] }, { fetchImpl, onSent, onSynced })
    await entered.promise
    adopt('account-b')
    if (destination === 'account-a') adopt('account-a')
    release.resolve()
    expect(await pending).toBe('queued')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(onSent).not.toHaveBeenCalled()
    expect(onSynced).not.toHaveBeenCalled()
    const rows = await originalReadAll<OutboxEntry>('syncOutbox')
    expect(rows).toHaveLength(3)
    expect(rows.find(row => row.idempotencyKey === 'a-checkin')?.body).toEqual({ contractVersion: 2, completionId: 'a-practice' })
  })

  it.each(['account-b', 'account-a'])('halts flush and suppresses callbacks after A→B%s while a request is pending', async (destination) => {
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 12 }, idempotencyKey: 'a-first' }, () => new Date('2026-10-18T04:00:00Z'))
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 34 }, idempotencyKey: 'a-second' }, () => new Date('2026-10-18T04:00:01Z'))
    const started = deferred<void>(), response = deferred<Response>()
    const fetchImpl = vi.fn(async () => { started.resolve(); return response.promise })
    const onSent = vi.fn(), onSynced = vi.fn()
    const pending = flushOutbox({ fetchImpl, onSent, onSynced })
    await started.promise
    adopt('account-b')
    if (destination === 'account-a') adopt('account-a')
    response.resolve(json(201, { owner: 'account-a' }))
    expect(await pending).toMatchObject({ sent: 1, deferred: 1 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(onSent).not.toHaveBeenCalled()
    expect(onSynced).not.toHaveBeenCalled()
    expect((await originalReadAll<OutboxEntry>('syncOutbox')).map(row => row.idempotencyKey)).toEqual(['a-second'])
  })

  it('does not flush A mutations after another tab changed the shared active account and Cookie to B', async () => {
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 12, privateMarker: 'account-a-only' }, idempotencyKey: 'a-practice' })
    // A different tab changes shared localStorage and Cookie. This tab's in-memory user is still A.
    localStorage.setItem('tingxian-active-account', 'account-b')
    const fetchImpl = vi.fn(async () => json(201, { authenticatedOwner: 'account-b' }))
    const onSent = vi.fn(), onSynced = vi.fn()
    const summary = await flushOutbox({ fetchImpl, onSent, onSynced })
    expect(summary.sent).toBe(0)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(onSent).not.toHaveBeenCalled()
    expect(onSynced).not.toHaveBeenCalled()
    expect((await originalReadAll<OutboxEntry>('syncOutbox')).map(row => row.id)).toHaveLength(1)
  })

  it('does not directly send or write A payload into B namespace during a cross-tab identity conflict', async () => {
    localStorage.setItem('tingxian-active-account', 'account-b')
    const fetchImpl = vi.fn(async () => json(201, { authenticatedOwner: 'account-b' }))
    const onSent = vi.fn(), onSynced = vi.fn()
    await expect(syncOrEnqueue({ path: '/practice-sessions', body: { seconds: 12, privateMarker: 'account-a-only' }, idempotencyKey: 'a-practice' },
      { fetchImpl, onSent, onSynced })).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(onSent).not.toHaveBeenCalled()
    expect(onSynced).not.toHaveBeenCalled()
    expect((await originalReadAll<OutboxEntry>('syncOutbox')).filter(row => row.id.startsWith('u:account-b:'))).toEqual([])
  })
})
