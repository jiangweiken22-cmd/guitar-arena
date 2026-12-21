import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'

const ROOT = '/api/v1/knowledge-lessons'
const FIRST = 'note-find-1'
const SECOND = 'note-identify-1'

async function startServer(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guitar-knowledge-lessons-'))
  const oldDataDir = process.env.TINGXIAN_DATA_DIR
  process.env.TINGXIAN_DATA_DIR = dir
  const dbPath = path.join(dir, 'test.db')
  const db = openDatabase(dbPath)
  const server = http.createServer(createApp({ db, dbPath }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
    if (oldDataDir === undefined) delete process.env.TINGXIAN_DATA_DIR
    else process.env.TINGXIAN_DATA_DIR = oldDataDir
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const call = (method, route = ROOT, cookie, body, key) => fetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const register = async (username) => {
    const response = await call('POST', '/api/v1/auth/register', null, { username, password: 'secret66', displayName: username })
    assert.equal(response.status, 201)
    return {
      cookie: response.headers.get('set-cookie').split(';')[0],
      userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id,
    }
  }
  return { db, dbPath, call, register }
}

const attempt = (overrides = {}) => ({ attemptId: crypto.randomUUID(), answered: 10, correct: 8, durationMs: 25_000, ...overrides })
const attemptPath = (id = FIRST) => `${ROOT}/${id}/attempts`

test('knowledge lessons require login and return the fixed ordered scope with only lesson one open', async (t) => {
  const { call, register } = await startServer(t)
  assert.equal((await call('GET')).status, 401)
  assert.equal((await call('POST', attemptPath(), null, attempt(), 'missing-user')).status, 401)
  const { cookie } = await register('knowledge-catalog')
  const response = await call('GET', ROOT, cookie)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const progress = await response.json()
  assert.deepEqual(progress.lessons.map(({ id, mode, order, prerequisiteId }) => ({ id, mode, order, prerequisiteId })), [
    { id: FIRST, mode: 'find-note', order: 1, prerequisiteId: null },
    { id: SECOND, mode: 'identify-position', order: 2, prerequisiteId: FIRST },
  ])
  for (const lesson of progress.lessons) {
    assert.equal(lesson.questionCount, 10)
    assert.deepEqual(lesson.scope, { strings: [1], minFret: 0, maxFret: 5, naturalOnly: true })
    assert.equal(lesson.completed, false)
    assert.equal(lesson.attempts, 0)
    assert.equal(lesson.bestCorrect, null)
    assert.equal(lesson.lastCorrect, null)
    assert.equal(lesson.completedAt, null)
    assert.equal(lesson.lastAttemptAt, null)
  }
  assert.deepEqual(progress.lessons.map((lesson) => lesson.unlocked), [true, false])
  assert.equal(progress.nextLessonId, FIRST)
  assert.equal(progress.completedCount, 0)
  assert.equal(progress.totalLessons, 2)
})

test('incomplete or invalid attempts and locked lessons cannot create completion', async (t) => {
  const { db, call, register } = await startServer(t)
  const { cookie } = await register('knowledge-validation')
  assert.equal((await call('POST', attemptPath('unknown'), cookie, attempt(), 'unknown')).status, 404)
  assert.equal((await call('POST', attemptPath(), cookie, attempt())).status, 400)
  const invalid = [
    null, [],
    attempt({ attemptId: '' }), attempt({ attemptId: 'bad/attempt' }), attempt({ attemptId: 'a'.repeat(101) }),
    attempt({ answered: 9 }), attempt({ answered: 11 }), attempt({ answered: '10' }),
    attempt({ correct: -1 }), attempt({ correct: 11 }), attempt({ correct: 2.5 }), attempt({ correct: '8' }),
    attempt({ durationMs: -1 }), attempt({ durationMs: 1.5 }), attempt({ durationMs: 86_400_001 }), attempt({ durationMs: '20' }),
  ]
  for (const body of invalid) {
    const response = await call('POST', attemptPath(), cookie, body, crypto.randomUUID())
    assert.equal(response.status, 400, JSON.stringify(body))
    assert.equal(typeof (await response.json()).error, 'string')
  }
  const locked = await call('POST', attemptPath(SECOND), cookie, attempt(), 'locked-second')
  assert.equal(locked.status, 409)
  assert.equal((await locked.json()).prerequisiteId, FIRST)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge_lesson_attempts').get().n, 0)
})

test('a complete round persists, opens the next lesson, and never writes skill, check-in, or reward state', async (t) => {
  const { db, dbPath, call, register } = await startServer(t)
  const { cookie } = await register('knowledge-progress')
  const untouched = ['skill_evidence', 'ratings', 'point_ledger', 'inventory', 'checkins', 'practice_sessions']
  const before = untouched.map((table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n)
  const round = attempt({ correct: 0 })
  const response = await call('POST', attemptPath(), cookie, round, round.attemptId)
  assert.equal(response.status, 201)
  const saved = await response.json()
  assert.deepEqual(saved.attempt, { id: round.attemptId, lessonId: FIRST, answered: 10, correct: 0, durationMs: 25_000, completedAt: saved.attempt.completedAt })
  assert.ok(Number.isFinite(Date.parse(saved.attempt.completedAt)))
  assert.deepEqual(saved.progress.lessons.map((lesson) => [lesson.unlocked, lesson.completed, lesson.attempts]), [[true, true, 1], [true, false, 0]])
  assert.equal(saved.progress.nextLessonId, SECOND)
  assert.equal(saved.progress.completedCount, 1)
  assert.deepEqual(await (await call('GET', ROOT, cookie)).json(), saved.progress, 'refresh reads persisted state')
  const otherConnection = openDatabase(dbPath)
  try {
    const stored = otherConnection.prepare('SELECT correct, answered, result_json FROM knowledge_lesson_attempts WHERE attempt_id = ?').get(round.attemptId)
    assert.equal(stored.correct, 0)
    assert.equal(stored.answered, 10)
    assert.deepEqual(JSON.parse(stored.result_json), saved)
  } finally { otherConnection.close() }
  const secondRound = attempt({ correct: 10, durationMs: 0 })
  const finished = await call('POST', attemptPath(SECOND), cookie, secondRound, secondRound.attemptId)
  assert.equal(finished.status, 201)
  const finishedBody = await finished.json()
  assert.equal(finishedBody.progress.nextLessonId, null)
  assert.equal(finishedBody.progress.completedCount, 2)
  assert.deepEqual(untouched.map((table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n), before)
})

test('both request keys and attempt IDs replay exactly once; changed payload or lesson is rejected', async (t) => {
  const { db, call, register } = await startServer(t)
  const { cookie } = await register('knowledge-idempotency')
  const round = attempt()
  const first = await (await call('POST', attemptPath(), cookie, round, 'first-key')).json()
  assert.deepEqual(await (await call('POST', attemptPath(), cookie, round, 'first-key')).json(), first)
  assert.deepEqual(await (await call('POST', attemptPath(), cookie, round, 'new-key')).json(), first)
  assert.equal((await call('POST', attemptPath(), cookie, { ...round, correct: 9 }, 'first-key')).status, 409)
  assert.equal((await call('POST', attemptPath(), cookie, { ...round, correct: 9 }, 'changed-body')).status, 409)
  assert.equal((await call('POST', attemptPath(SECOND), cookie, round, 'changed-lesson')).status, 409)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge_lesson_attempts').get().n, 1)
  const retry = attempt({ correct: 6 })
  const retried = await call('POST', attemptPath(), cookie, retry, retry.attemptId)
  assert.equal(retried.status, 201)
  const lesson = (await retried.json()).progress.lessons[0]
  assert.equal(lesson.attempts, 2)
  assert.equal(lesson.bestCorrect, 8)
  assert.equal(lesson.lastCorrect, 6)
  assert.equal(lesson.completedAt, first.attempt.completedAt)
})

test('progress, prerequisite checks, attempt IDs, and request keys are isolated per user', async (t) => {
  const { db, call, register } = await startServer(t)
  const a = await register('knowledge-user-a')
  const b = await register('knowledge-user-b')
  const round = attempt({ userId: b.userId })
  assert.equal((await call('POST', attemptPath(), a.cookie, round, round.attemptId)).status, 201)
  const bProgress = await (await call('GET', ROOT, b.cookie)).json()
  assert.equal(bProgress.completedCount, 0)
  assert.equal(bProgress.lessons[1].unlocked, false)
  assert.equal((await call('POST', attemptPath(SECOND), b.cookie, attempt(), 'b-locked')).status, 409)
  assert.equal((await call('POST', attemptPath(), b.cookie, round, round.attemptId)).status, 201)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge_lesson_attempts WHERE attempt_id = ?').get(round.attemptId).n, 2)
  assert.equal((await (await call('GET', ROOT, a.cookie)).json()).lessons[0].attempts, 1)
  assert.equal((await (await call('GET', ROOT, b.cookie)).json()).lessons[0].attempts, 1)
})

test('opening an existing database adds the lesson table idempotently without changing existing data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guitar-knowledge-migration-'))
  const dbPath = path.join(dir, 'old.db')
  try {
    const old = openDatabase(dbPath)
    old.exec("DROP TABLE knowledge_lesson_attempts; CREATE TABLE knowledge_migration_sentinel(value TEXT); INSERT INTO knowledge_migration_sentinel VALUES('keep')")
    old.close()
    for (let index = 0; index < 2; index += 1) {
      const upgraded = openDatabase(dbPath)
      assert.equal(upgraded.prepare('SELECT value FROM knowledge_migration_sentinel').get().value, 'keep')
      assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM knowledge_lesson_attempts').get().n, 0)
      upgraded.close()
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
