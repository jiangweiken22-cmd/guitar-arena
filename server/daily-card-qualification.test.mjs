import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { openDatabase } from './db.mjs'
import { generateDailyKnowledgeCard, getDailyKnowledgeCard } from './daily-knowledge-cards.mjs'

async function fixture(t) {
  const db = openDatabase(':memory:')
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  const server = http.createServer(createApp({ db, dailyKnowledgeCardProvider: {
    generate: async () => { throw new Error('qualification test: image generation disabled') },
  } }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close() })
  async function register(username) {
    const response = await fetch(`${base}/api/v1/auth/register`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'secret66', displayName: username }) })
    assert.equal(response.status, 201)
    return { cookie: response.headers.get('set-cookie').split(';')[0],
      id: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
  }
  async function post(user, path, body, key) {
    const response = await fetch(`${base}/api/v1/${path}`, { method: 'POST',
      headers: { 'content-type': 'application/json', cookie: user.cookie, 'idempotency-key': key }, body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  async function checkins(user) {
    return (await (await fetch(`${base}/api/v1/checkins`, { headers: { cookie: user.cookie } })).json()).checkins
  }
  const practice = (completionId, startedAt = '2026-09-13T15:59:00.000Z', endedAt = '2026-09-13T16:01:00.000Z', timezone = 'Asia/Shanghai') =>
    ({ completionId, completionTimeSource: 'original', startedAt, endedAt, seconds: Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000), timezone })
  return { db, register, post, checkins, practice }
}

test('Shanghai completion freezes all split sources; zone change and new-key duplicates cannot mint twice', async (t) => {
  const { db, register, post, practice } = await fixture(t)
  const user = await register('split-source')
  const first = await post(user, 'practice-sessions', practice('original'), 'upload-one')
  assert.equal(first.status, 201)
  assert.equal(first.body.sessions.length, 2)
  const priorDay = await post(user, 'checkins', { date: '2026-09-13', completionId: 'original' }, 'checkin-before-midnight')
  assert.equal(priorDay.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_DATE_MISMATCH')
  const completedDay = await post(user, 'checkins', { date: '2026-09-14', completionId: 'original' }, 'checkin-after-midnight')
  const card = completedDay.body.dailyKnowledgeCard
  assert.equal(card.date, '2026-09-14')
  assert.equal(card.qualification.timezone, 'Asia/Shanghai')
  assert.equal(card.qualification.completedAt, '2026-09-13T16:01:00.000Z')
  assert.deepEqual(card.qualification.sessionIds, first.body.sessions.map((row) => row.id))
  assert.equal(card.qualification.checkinId, db.prepare('SELECT id FROM checkins WHERE user_id = ? AND date = ?').get(user.id, card.date).id)
  db.prepare("UPDATE learner_profiles SET timezone = 'UTC' WHERE user_id = ?").run(user.id)
  const duplicate = await post(user, 'practice-sessions', { ...practice('alias'), timezone: 'UTC' }, 'upload-new-key')
  assert.deepEqual(duplicate.body.sessions, first.body.sessions)
  assert.equal(duplicate.body.dailyKnowledgeCards[0].id, card.id)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_sessions').get().n, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards').get().n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chest_entitlements').get().n, 2, 'reward dates remain independent of card eligibility')
})

test('checkin-first and out-of-order sessions resolve only the explicitly referenced completion', async (t) => {
  const { db, register, post, checkins, practice } = await fixture(t)
  const user = await register('checkin-first')
  const pending = await post(user, 'checkins', { date: '2026-09-14', completionId: 'chosen' }, 'checkin')
  assert.equal(pending.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_PENDING')
  const other = await post(user, 'practice-sessions', practice('other', '2026-09-14T03:00:00Z', '2026-09-14T03:02:00Z'), 'other')
  assert.equal(other.body.dailyKnowledgeCards, undefined)
  const chosen = await post(user, 'practice-sessions', practice('chosen', '2026-09-14T02:00:00Z', '2026-09-14T02:02:00Z'), 'chosen')
  assert.equal(chosen.body.dailyKnowledgeCards.length, 1)
  const card = chosen.body.dailyKnowledgeCards[0]
  assert.deepEqual(card.qualification.sessionIds, chosen.body.sessions.map((row) => row.id))
  assert.equal((await checkins(user))[0].dailyKnowledgeCardQualification.status, 'qualified')
  const replay = await post(user, 'checkins', { date: '2026-09-14', completionId: 'chosen' }, 'checkin')
  assert.equal(replay.body.dailyKnowledgeCardQualification.status, 'pending', 'idempotency keeps original response; GET exposes fresh state')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?').get(user.id).n, 1)
})

test('late offline completion cannot become today card; UTC accounting dates do not override Shanghai completion date', async (t) => {
  const { db, register, post, practice } = await fixture(t)
  const user = await register('offline-date')
  await post(user, 'practice-sessions', practice('offline-old', '2026-09-13T15:59:00Z', '2026-09-13T16:01:00Z', 'UTC'), 'old-upload')
  for (const date of ['2026-09-13', '2026-09-15']) {
    const result = await post(user, 'checkins', { date, completionId: 'offline-old' }, `checkin:${date}`)
    assert.equal(result.body.dailyKnowledgeCard, undefined)
    assert.equal(result.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_DATE_MISMATCH')
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards').get().n, 0)
  const correct = await post(user, 'checkins', { date: '2026-09-14', completionId: 'offline-old' }, 'old-day-checkin')
  assert.equal(correct.body.dailyKnowledgeCard.date, '2026-09-14')
})

test('Shanghai card date cannot advance the UTC reward date or grant a second early chest', async (t) => {
  const { db, register, post, practice } = await fixture(t)
  const user = await register('utc-midnight')
  db.prepare("UPDATE learner_profiles SET timezone = 'UTC' WHERE user_id = ?").run(user.id)
  let observedNow = Date.parse('2026-09-13T16:03:00Z')
  t.mock.method(Date, 'now', () => observedNow)
  const saved = await post(user, 'practice-sessions', practice('midnight'), 'practice')
  assert.equal(saved.status, 201)
  assert.equal(db.prepare('SELECT card_date FROM practice_completions WHERE user_id = ?').get(user.id).card_date, '2026-09-14')
  const current = await post(user, 'checkins', { date: '2026-09-13', completionId: 'midnight' }, 'checkin-current')
  assert.equal(current.status, 201)
  assert.equal(current.body.points, 20)
  assert.equal(current.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_DATE_MISMATCH')
  const early = await post(user, 'checkins', { date: '2026-09-14', completionId: 'midnight' }, 'checkin-early')
  assert.equal(early.status, 400)
  assert.equal((await post(user, 'checkins', { date: '2026-09-14' }, 'checkin-early-no-reference')).status, 400)
  assert.equal((await post(user, 'checkins', { date: '2026-09-15' }, 'future')).status, 400)
  assert.deepEqual(db.prepare('SELECT date FROM checkins WHERE user_id = ?').all(user.id).map((row) => row.date), ['2026-09-13'])
  assert.equal(db.prepare('SELECT SUM(amount) AS total FROM point_ledger WHERE user_id = ?').get(user.id).total, 20)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chest_entitlements WHERE user_id = ?').get(user.id).n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards WHERE user_id = ?').get(user.id).n, 0)
  // The original completion keeps its Shanghai date; claiming after UTC midnight
  // uses the same source without moving the economic date ahead of the profile.
  observedNow = Date.parse('2026-09-14T00:03:00Z')
  const later = await post(user, 'checkins', { date: '2026-09-14', completionId: 'midnight' }, 'checkin-later')
  assert.equal(later.status, 201)
  assert.equal(later.body.dailyKnowledgeCard.date, '2026-09-14')
  assert.equal(later.body.dailyKnowledgeCard.qualification.completedAt, '2026-09-13T16:01:00.000Z')
})

test('legacy inferred timing and pre-migration segment rows remain visibly pending', async (t) => {
  const { db, register, post, checkins } = await fixture(t)
  const user = await register('legacy-source')
  const saved = await post(user, 'practice-sessions', { seconds: 120, completionId: 'no-original-time' }, 'legacy')
  assert.equal(saved.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_LEGACY_SOURCE_PENDING')
  const result = await post(user, 'checkins', { date: '2026-09-14', completionId: 'no-original-time' }, 'checkin')
  assert.equal(result.body.dailyKnowledgeCardQualification.status, 'pending')
  assert.equal(result.body.dailyKnowledgeCard, undefined)
  db.prepare(`INSERT INTO practice_sessions(id,user_id,started_at,ended_at,seconds,source,timezone)
    VALUES('unproven-segment',?,'2026-09-14T03:00:00Z','2026-09-14T03:02:00Z',120,'timer','Asia/Shanghai')`).run(user.id)
  const noRef = await post(user, 'checkins', { date: '2026-09-15' }, 'no-ref')
  assert.equal(noRef.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_LEGACY_SOURCE_PENDING')
  assert.equal((await checkins(user)).every((row) => row.dailyKnowledgeCardQualification.status === 'pending'), true)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards').get().n, 0)
})

test('unreferenced multiple completions and Shanghai-crossing completion require clarification', async (t) => {
  const { register, post, practice } = await fixture(t)
  const user = await register('ambiguous')
  for (const hour of ['02', '03']) await post(user, 'practice-sessions', practice(`p${hour}`, `2026-09-14T${hour}:00:00Z`, `2026-09-14T${hour}:02:00Z`), hour)
  const multiple = await post(user, 'checkins', { date: '2026-09-14' }, 'checkin')
  assert.equal(multiple.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_AMBIGUOUS')
  const clarified = await post(user, 'checkins', { date: '2026-09-14', completionId: 'p02' }, 'clarify')
  assert.ok(clarified.body.dailyKnowledgeCard)
  const rebind = await post(user, 'checkins', { date: '2026-09-14', completionId: 'p03' }, 'rebind')
  assert.equal(rebind.status, 409)
  const crossed = await register('unreferenced-split')
  await post(crossed, 'practice-sessions', practice('cross'), 'practice')
  const missing = await post(crossed, 'checkins', { date: '2026-09-14' }, 'checkin')
  assert.equal(missing.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_REFERENCE_REQUIRED')
})

test('foreign completion references never qualify another account and bound refs cannot change time', async (t) => {
  const { db, register, post, practice } = await fixture(t)
  const owner = await register('source-owner')
  await post(owner, 'practice-sessions', practice('private-original'), 'private-mutation')
  const stranger = await register('source-stranger')
  const canonical = db.prepare('SELECT id FROM practice_completions WHERE user_id = ?').get(owner.id).id
  for (const ref of ['private-original', 'private-mutation', canonical]) {
    const pending = await post(stranger, 'checkins', { date: '2026-09-14', completionId: ref }, `foreign:${ref}`)
    assert.equal(pending.body.dailyKnowledgeCard, undefined)
    assert.ok(pending.status === 409 || pending.body.dailyKnowledgeCardQualification.status === 'pending')
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards WHERE user_id = ?').get(stranger.id).n, 0)
  const changed = await post(owner, 'practice-sessions', practice('private-original', '2026-09-14T03:00:00Z', '2026-09-14T03:02:00Z'), 'changed')
  assert.equal(changed.status, 409)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_completions WHERE user_id = ?').get(owner.id).n, 1)
})

test('old unlinked queued/failed cards cannot generate; old ready cards remain readable without invented sources', async (t) => {
  const { db, register, post, practice } = await fixture(t)
  const user = await register('legacy-card')
  await post(user, 'practice-sessions', practice('original', '2026-09-14T02:00:00Z', '2026-09-14T02:02:00Z'), 'practice')
  const result = await post(user, 'checkins', { date: '2026-09-14', completionId: 'original' }, 'checkin')
  const id = result.body.dailyKnowledgeCard.id
  db.prepare(`UPDATE daily_knowledge_cards SET source_completion_id = NULL, source_checkin_id = NULL,
    source_session_ids_json = NULL, source_completed_at = NULL, source_timezone = NULL, qualification_version = NULL,
    status = 'queued' WHERE id = ?`).run(id)
  let called = false
  const queued = await generateDailyKnowledgeCard(db, id, { provider: { generate: async () => { called = true } } })
  assert.equal(queued.status, 409)
  assert.equal(queued.errorCode, 'DAILY_CARD_LEGACY_SOURCE_PENDING')
  assert.equal(getDailyKnowledgeCard(db, user.id, '2026-09-14').qualification.status, 'pending')
  assert.equal(called, false)
  db.prepare("UPDATE daily_knowledge_cards SET status = 'ready', image_asset_path = 'old/image.png' WHERE id = ?").run(id)
  const ready = await generateDailyKnowledgeCard(db, id)
  assert.equal(ready.status, 'ready')
  assert.deepEqual(ready.card.qualification, { status: 'legacy-unverified' })
})

test('unreferenced checkin-first and timestamps without UTC offsets stay pending', async (t) => {
  const { db, register, post, practice } = await fixture(t)
  const user = await register('old-checkin-first')
  await post(user, 'checkins', { date: '2026-09-14' }, 'checkin')
  db.prepare("UPDATE checkins SET created_at = '2026-09-14T04:00:00Z' WHERE user_id = ?").run(user.id)
  const late = await post(user, 'practice-sessions', practice('late', '2026-09-14T02:00:00Z', '2026-09-14T02:02:00Z'), 'late')
  assert.equal(late.body.dailyKnowledgeCards, undefined)
  assert.equal(late.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_COMPLETION_REFERENCE_REQUIRED')
  const noOffset = await register('missing-offset')
  const ambiguous = await post(noOffset, 'practice-sessions', { startedAt: '2026-09-14T02:00:00', endedAt: '2026-09-14T02:02:00', seconds: 120 }, 'no-offset')
  assert.equal(ambiguous.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_LEGACY_SOURCE_PENDING')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_completions WHERE user_id = ?').get(noOffset.id).n, 0)
  const unmarked = await post(noOffset, 'practice-sessions', { ...practice('old-unmarked'), completionTimeSource: undefined }, 'unmarked')
  assert.equal(unmarked.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_LEGACY_SOURCE_PENDING')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_completions WHERE user_id = ?').get(noOffset.id).n, 0)
  const inferred = await post(noOffset, 'practice-sessions', { ...practice('client-inferred'), completionTimeSource: 'inferred' }, 'inferred')
  assert.equal(inferred.body.dailyKnowledgeCardQualification.code, 'DAILY_CARD_LEGACY_SOURCE_PENDING')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_completions WHERE user_id = ?').get(noOffset.id).n, 0)
})
