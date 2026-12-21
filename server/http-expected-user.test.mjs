import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'

test('expected account rejects another account Cookie before practice writes; matching and legacy requests remain valid', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'expected-user-'))
  const previousDataDirectory = process.env.TINGXIAN_DATA_DIR
  process.env.TINGXIAN_DATA_DIR = directory
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/api/v1`
  const call = (path, body, cookie, headers = {}) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: JSON.stringify(body),
  })
  const register = async username => {
    const response = await call('/auth/register', { username, password: 'secret66', displayName: username })
    assert.equal(response.status, 201)
    return { cookie: response.headers.get('set-cookie').split(';')[0], id: db.prepare('SELECT id FROM users WHERE username=?').get(username).id }
  }
  try {
    const a = await register('expected-a'), b = await register('cookie-b')
    const endedAt = new Date(Date.now() - 1000).toISOString()
    const startedAt = new Date(Date.parse(endedAt) - 60_000).toISOString()
    const body = { contractVersion: 2, completionId: 'expected-a-event', completionTimeSource: 'original', seconds: 60,
      startedAt, endedAt, source: 'timer', activity: { version: 1, status: 'complete', segments: [{ startedAt, endedAt }] } }
    const expectedHeaders = { 'x-tingxian-expected-user': 'expected-a', 'idempotency-key': 'timer-v2:expected-a-event' }
    const rejected = await call('/practice-sessions', body, b.cookie, expectedHeaders)
    assert.equal(rejected.status, 401)
    assert.deepEqual(await rejected.json(), { error: '登录账号已变化，请切回原账号后重试。' })
    for (const table of ['practice_sessions', 'practice_completions', 'practice_completion_refs', 'sync_mutations']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0, `${table} must stay empty after account mismatch`)
    }

    const accepted = await call('/practice-sessions', body, a.cookie, expectedHeaders)
    assert.equal(accepted.status, 201)
    assert.equal((await accepted.json()).eventId, 'expected-a-event')
    assert.equal(db.prepare('SELECT sum(seconds) seconds FROM practice_sessions WHERE user_id=?').get(a.id).seconds, 60)
    assert.equal(db.prepare('SELECT count(*) n FROM practice_sessions WHERE user_id=?').get(b.id).n, 0)

    const checkinBody = { contractVersion: 2, completionId: 'expected-a-event', minutes: 1 }
    const checkinHeaders = { 'x-tingxian-expected-user': 'expected-a', 'idempotency-key': 'checkin-v2:expected-a-event' }
    assert.equal((await call('/checkins', checkinBody, b.cookie, checkinHeaders)).status, 401)
    assert.equal(db.prepare('SELECT count(*) n FROM checkins').get().n, 0)
    assert.equal(db.prepare('SELECT count(*) n FROM point_ledger').get().n, 0)
    const checkin = await call('/checkins', checkinBody, a.cookie, checkinHeaders)
    assert.equal(checkin.status, 201)
    assert.equal((await checkin.json()).points, 20)

    for (const headers of [{}, { 'x-tingxian-expected-user': '' }]) {
      const legacy = await call('/practice-sessions', { seconds: 1 }, b.cookie, { 'idempotency-key': `legacy-${Object.keys(headers).length}`, ...headers })
      assert.equal(legacy.status, 201)
    }
    assert.equal(db.prepare('SELECT sum(seconds) seconds FROM practice_sessions WHERE user_id=?').get(b.id).seconds, 2)
    const unauthenticated = await call('/practice-sessions', body, undefined, expectedHeaders)
    assert.equal(unauthenticated.status, 401)
    assert.deepEqual(await unauthenticated.json(), { error: '未登录' }, 'the expected account header does not authenticate a caller')

    const me = (cookie, expectedUser) => fetch(base + '/me', { headers: { ...(cookie ? { cookie } : {}),
      ...(expectedUser === undefined ? {} : { 'x-tingxian-expected-user': expectedUser }) } })
    const wrongMe = await me(b.cookie, 'expected-a')
    assert.equal(wrongMe.status, 401)
    assert.deepEqual(await wrongMe.json(), { error: '登录账号已变化，请切回原账号后重试。' })
    const wrongLogout = await call('/auth/logout', {}, b.cookie, { 'x-tingxian-expected-user': 'expected-a' })
    assert.equal(wrongLogout.status, 401)
    assert.equal(wrongLogout.headers.get('set-cookie'), null, 'rejected stale-tab logout must not clear another account Cookie')
    assert.deepEqual(await wrongLogout.json(), { error: '登录账号已变化，请切回原账号后重试。' })
    const bStillActive = await me(b.cookie, 'cookie-b')
    assert.equal(bStillActive.status, 200)
    assert.equal((await bStillActive.json()).user.username, 'cookie-b')
    const sameMe = await me(a.cookie, 'expected-a')
    assert.equal(sameMe.status, 200)
    assert.equal((await sameMe.json()).user.username, 'expected-a')
    const sameLogout = await call('/auth/logout', {}, a.cookie, { 'x-tingxian-expected-user': 'expected-a' })
    assert.equal(sameLogout.status, 200)
    assert.match(sameLogout.headers.get('set-cookie'), /Max-Age=0/)
    assert.equal((await me(a.cookie, 'expected-a')).status, 401)
    assert.equal((await me(b.cookie)).status, 200, 'logging out A must leave B session active')
    for (const headers of [{}, { 'x-tingxian-expected-user': '' }]) {
      assert.equal((await call('/auth/logout', {}, undefined, headers)).status, 200, 'legacy unauthenticated logout stays compatible')
    }
    assert.equal((await call('/auth/logout', {}, undefined, { 'x-tingxian-expected-user': 'expected-a' })).status, 401)
    assert.equal((await me(undefined)).status, 401)
  } finally {
    await new Promise(resolve => server.close(resolve))
    db.close()
    if (previousDataDirectory === undefined) delete process.env.TINGXIAN_DATA_DIR
    else process.env.TINGXIAN_DATA_DIR = previousDataDirectory
    rmSync(directory, { recursive: true, force: true })
  }
})
