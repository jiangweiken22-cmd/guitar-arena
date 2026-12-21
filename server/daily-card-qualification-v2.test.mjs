import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { normalizePracticeActivity } from './practice-activity.mjs'
import { dailyKnowledgeCardQualification, ensureDailyKnowledgeCardSchema,
  generateDailyKnowledgeCard, getDailyKnowledgeCard, reserveDailyKnowledgeCard } from './daily-knowledge-cards.mjs'

const NOW = '2026-10-18T17:03:00.000Z'
const TOPICS = Array.from({ length: 5 }, (_, index) => ({ id: `v2-topic-${index}`, active: true, reviewStatus: 'approved',
  title: `知识${index}`, verifiedFact: '吉他琴弦振动发声。', childFriendlyExplanation: '拨弦可以观察振动。', sourceNote: '测试夹具' }))

function fixture(t) {
  t.mock.method(Date, 'now', () => Date.parse(NOW))
  const db = openDatabase(':memory:')
  ensureDailyKnowledgeCardSchema(db)
  t.after(() => db.close())
  db.prepare(`INSERT INTO users(id,username,password_hash,display_name,role,status,created_at,updated_at)
    VALUES('owner','owner','x','Owner','student','active',?,?),('other','other','x','Other','student','active',?,?)`).run(NOW, NOW, NOW, NOW)
  function addCompletion(id, { completedAt = '2026-10-18T16:59:00.000Z', status = 'complete', userId = 'owner', rewardDate = '2026-10-18' } = {}) {
    const startedAt = new Date(Date.parse(completedAt) - 120_000).toISOString()
    const segments = status === 'unavailable' ? [] : [{ startedAt, endedAt: status === 'partial'
      ? new Date(Date.parse(startedAt) + 60_000).toISOString() : completedAt }]
    const activity = normalizePracticeActivity({ version: 1, status, segments }, 120, Date.parse(completedAt))
    assert.equal(activity.error, undefined)
    const cardDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(completedAt))
    db.prepare(`INSERT INTO practice_completions(id,user_id,started_at,completed_at,seconds,source,practice_timezone,card_timezone,card_date,created_at,
      contract_version,reward_date,reward_timezone,activity_version,activity_status,activity_segments_json,activity_hash)
      VALUES(?,?,?,?,120,'timer','UTC','Asia/Shanghai',?,?,2,?,'UTC',1,?,?,?)`)
      .run(id, userId, startedAt, completedAt, cardDate, NOW, rewardDate, status, activity.json, activity.hash)
    db.prepare(`INSERT INTO practice_sessions(id,user_id,started_at,ended_at,seconds,source,timezone,created_at,completion_id)
      VALUES(?,?,?,?,120,'timer','UTC',?,?)`).run(`session:${id}`, userId, startedAt, completedAt, NOW, id)
    return cardDate
  }
  function link(id, { checkinId = 'checkin', checkinUser = 'owner', linkUser = 'owner', date = '2026-10-18' } = {}) {
    db.prepare("INSERT OR IGNORE INTO checkins(id,user_id,date,source,minutes,created_at) VALUES(?,?,?,'timer',2,?)").run(checkinId, checkinUser, date, NOW)
    db.prepare('INSERT INTO checkin_practice_completions(user_id,checkin_id,completion_id,created_at) VALUES(?,?,?,?)').run(linkUser, checkinId, id, NOW)
  }
  return { db, addCompletion, link }
}

test('v2 permits distinct Shanghai card days from one UTC reward checkin and freezes source dates', (t) => {
  const { db, addCompletion, link } = fixture(t)
  const dates = [addCompletion('before', { completedAt: '2026-10-18T15:59:00.000Z' }), addCompletion('after')]
  link('before'); link('after')
  const cards = dates.map((date) => reserveDailyKnowledgeCard(db, 'owner', date, { topics: TOPICS }))
  assert.deepEqual(cards.map((result) => result.status), [201, 201])
  assert.deepEqual(cards.map((result) => result.body.card.date), ['2026-10-18', '2026-10-19'])
  for (const { body: { card } } of cards) {
    assert.equal(card.qualification.version, 2)
    assert.equal(card.qualification.checkinId, 'checkin')
    assert.equal(card.qualification.rewardDate, '2026-10-18')
    assert.equal(card.qualification.rewardTimezone, 'UTC')
    assert.equal(card.qualification.cardDate, card.date)
    assert.equal(card.qualification.cardTimezone, 'Asia/Shanghai')
    assert.deepEqual(card.generationAvailability, { enabled: false, code: 'DAILY_CARD_GENERATION_NOT_OPEN' })
    assert.equal(dailyKnowledgeCardQualification(db, 'owner', card.date).version, 2)
  }
  const frozen = db.prepare('SELECT * FROM daily_knowledge_cards ORDER BY card_date').all()
  ensureDailyKnowledgeCardSchema(db)
  assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards ORDER BY card_date').all(), frozen)
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', dates[1], { topics: [] }).body.card.id, cards[1].body.card.id)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkins').get().n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards').get().n, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards WHERE source_reward_date <> card_date').get().n, 1)
})

test('v2 cannot borrow a checkin or mint from partial, unlinked, corrupt activity or incomplete accounting', (t) => {
  const { db, addCompletion, link } = fixture(t)
  const date = addCompletion('chosen')
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_COMPLETION_ASSOCIATION_PENDING')
  link('chosen', { checkinId: 'foreign', checkinUser: 'other' })
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_COMPLETION_ASSOCIATION_PENDING')
  db.prepare('DELETE FROM checkin_practice_completions').run()
  link('chosen', { checkinId: 'wrong-day', date: '2026-10-17' })
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_COMPLETION_ASSOCIATION_PENDING')
  db.prepare('DELETE FROM checkin_practice_completions').run(); link('chosen')
  const completion = db.prepare("SELECT * FROM practice_completions WHERE id='chosen'").get()
  db.prepare("UPDATE practice_completions SET activity_status='partial' WHERE id='chosen'").run()
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_ACTIVITY_INCOMPLETE')
  db.prepare("UPDATE practice_completions SET activity_status='complete',activity_hash='corrupt' WHERE id='chosen'").run()
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_ACTIVITY_INVALID')
  db.prepare("UPDATE practice_completions SET activity_hash=? WHERE id='chosen'").run(completion.activity_hash)
  db.prepare("UPDATE practice_sessions SET seconds=119 WHERE completion_id='chosen'").run()
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_COMPLETION_PENDING')
  db.prepare("UPDATE practice_sessions SET seconds=120,user_id='other' WHERE completion_id='chosen'").run()
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date).body.code, 'DAILY_CARD_COMPLETION_PENDING')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards').get().n, 0)
  assert.equal(getDailyKnowledgeCard(db, 'other', date), null)
})

test('v2 generation validates exact frozen source before lease/provider and leaves default-off snapshots untouched', async (t) => {
  const { db, addCompletion, link } = fixture(t)
  const date = addCompletion('chosen'); link('chosen')
  const card = reserveDailyKnowledgeCard(db, 'owner', date, { topics: TOPICS }).body.card
  let calls = 0
  const options = { userId: 'owner', provider: { generate: async () => { calls++; assert.fail('qualification checks must not generate') } } }
  const frozen = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id=?').get(card.id)
  assert.equal((await generateDailyKnowledgeCard(db, card.id, options)).status, 503)
  assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id=?').get(card.id), frozen)
  // In-memory guard-only probe: a live lease prevents reaching any provider.
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  db.prepare("UPDATE daily_knowledge_cards SET status='generating',updated_at=? WHERE id=?").run(NOW, card.id)
  assert.equal((await generateDailyKnowledgeCard(db, card.id, options)).errorCode, 'DAILY_CARD_BUSY')
  for (const [column, value, code] of [
    ['source_reward_date', '2026-10-17', 'DAILY_CARD_FROZEN_SOURCE_MISMATCH'],
    ['source_reward_timezone', 'Asia/Shanghai', 'DAILY_CARD_FROZEN_SOURCE_MISMATCH'],
    ['source_session_ids_json', '["missing"]', 'DAILY_CARD_FROZEN_SOURCE_MISMATCH'],
    ['qualification_version', 7, 'DAILY_CARD_LEGACY_SOURCE_PENDING'],
  ]) {
    db.prepare(`UPDATE daily_knowledge_cards SET ${column}=? WHERE id=?`).run(value, card.id)
    assert.equal((await generateDailyKnowledgeCard(db, card.id, options)).errorCode, code)
    db.prepare(`UPDATE daily_knowledge_cards SET ${column}=? WHERE id=?`).run(frozen[column], card.id)
  }
  db.prepare('DELETE FROM checkin_practice_completions').run()
  assert.equal((await generateDailyKnowledgeCard(db, card.id, options)).errorCode, 'DAILY_CARD_COMPLETION_ASSOCIATION_PENDING')
  assert.equal(calls, 0)
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
  assert.equal(getDailyKnowledgeCard(db, 'owner', date).generationAvailability.enabled, false)
})

test('schema upgrades old checkin uniqueness without rewriting v1 snapshots or weakening completion uniqueness', (t) => {
  const { db, addCompletion, link } = fixture(t)
  const date = addCompletion('chosen'); link('chosen')
  const card = reserveDailyKnowledgeCard(db, 'owner', date, { topics: TOPICS }).body.card
  db.prepare('UPDATE daily_knowledge_cards SET qualification_version=1,source_reward_date=NULL,source_reward_timezone=NULL WHERE id=?').run(card.id)
  db.exec('DROP INDEX idx_daily_knowledge_cards_checkin; CREATE UNIQUE INDEX idx_daily_knowledge_cards_checkin ON daily_knowledge_cards(source_checkin_id) WHERE source_checkin_id IS NOT NULL')
  const frozen = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id=?').get(card.id)
  ensureDailyKnowledgeCardSchema(db)
  assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id=?').get(card.id), frozen)
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name='idx_daily_knowledge_cards_checkin'").get().sql, /qualification_version = 1/)
  const copy = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id=?').get(card.id)
  const columns = Object.keys(copy)
  const insert = db.prepare(`INSERT INTO daily_knowledge_cards(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`)
  assert.throws(() => insert.run(...columns.map((key) => ({ ...copy, id: 'second-v1', card_date: '2026-10-20', source_completion_id: 'different', scene_signature: 'different' })[key])), /UNIQUE.*source_checkin_id/)
  assert.throws(() => insert.run(...columns.map((key) => ({ ...copy, id: 'same-completion-v2', card_date: '2026-10-20', qualification_version: 2, scene_signature: 'different' })[key])), /UNIQUE.*source_completion_id/)
})

test('reserved v1 unreferenced source stays frozen when later same-day completions become ambiguous', async (t) => {
  const { db, addCompletion, link } = fixture(t)
  const date = addCompletion('original-v1', { completedAt: '2026-10-18T15:59:00.000Z' })
  db.prepare("UPDATE practice_completions SET contract_version=1,created_at='2026-10-18T15:59:01.000Z' WHERE id='original-v1'").run()
  link('original-v1')
  const card = reserveDailyKnowledgeCard(db, 'owner', date, { topics: TOPICS }).body.card
  assert.equal(card.qualification.version, 1)
  addCompletion('later-v1', { completedAt: '2026-10-18T15:59:30.000Z' })
  db.prepare("UPDATE practice_completions SET contract_version=1 WHERE id='later-v1'").run()
  db.prepare(`INSERT INTO practice_sessions(id,user_id,started_at,ended_at,seconds,source,timezone)
    VALUES('unproven','owner','2026-10-18T15:00:00.000Z','2026-10-18T15:01:00.000Z',60,'timer','UTC')`).run()
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  db.prepare("UPDATE daily_knowledge_cards SET status='generating',updated_at=? WHERE id=?").run(NOW, card.id)
  let calls = 0
  const options = { provider: { generate: async () => { calls++; assert.fail('guard-only test') } } }
  assert.equal((await generateDailyKnowledgeCard(db, card.id, options)).errorCode, 'DAILY_CARD_BUSY')
  assert.equal(getDailyKnowledgeCard(db, 'owner', date).qualification.completionId, 'original-v1')
  db.prepare("UPDATE daily_knowledge_cards SET source_session_ids_json='[\"other\"]' WHERE id=?").run(card.id)
  assert.equal((await generateDailyKnowledgeCard(db, card.id, options)).errorCode, 'DAILY_CARD_FROZEN_SOURCE_MISMATCH')
  assert.equal(calls, 0)
  db.prepare('DELETE FROM daily_knowledge_cards WHERE id=?').run(card.id)
  assert.equal(reserveDailyKnowledgeCard(db, 'owner', date, { topics: TOPICS }).body.code, 'DAILY_CARD_COMPLETION_AMBIGUOUS')
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
})

test('HTTP v2 different Shanghai dates share one reward, keep generation closed, replay and private reads', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse(NOW))
  const db = openDatabase(':memory:')
  let calls = 0
  const server = http.createServer(createApp({ db, dailyKnowledgeCardProvider: { generate: async () => { calls++; assert.fail('default-off') } } }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close() })
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(url, { method = 'GET', body, key, cookie } = {}) {
    const response = await fetch(base + '/api/v1' + url, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], body: await response.json() }
  }
  const user = await request('/auth/register', { method: 'POST', body: { username: 'card-v2', password: 'secret66', displayName: 'V2' } })
  assert.equal(user.status, 201)
  const cookie = user.cookie
  const userId = db.prepare("SELECT id FROM users WHERE username='card-v2'").get().id
  db.prepare("UPDATE learner_profiles SET timezone='UTC' WHERE user_id=?").run(userId)
  const cards = []
  for (const [id, completedAt] of [['before', '2026-10-18T15:59:00.000Z'], ['after', '2026-10-18T16:59:00.000Z']]) {
    const startedAt = new Date(Date.parse(completedAt) - 120_000).toISOString()
    const practice = await request('/practice-sessions', { method: 'POST', cookie, key: `timer-v2:${id}`, body: { contractVersion: 2, completionId: id,
      completionTimeSource: 'original', startedAt, endedAt: completedAt, seconds: 120, timezone: 'UTC', activity: { version: 1, status: 'complete', segments: [{ startedAt, endedAt: completedAt }] } } })
    assert.equal(practice.status, 201)
    const body = { contractVersion: 2, completionId: id, source: 'timer', minutes: 2 }
    const checked = await request('/checkins', { method: 'POST', cookie, key: `checkin-v2:${id}`, body })
    assert.ok([200, 201].includes(checked.status), JSON.stringify(checked.body))
    assert.equal(checked.body.points, 20)
    const card = checked.body.dailyKnowledgeCard
    assert.equal(card.qualification.version, 2)
    assert.equal(card.qualification.rewardDate, '2026-10-18')
    assert.equal(card.generationAvailability.enabled, false)
    assert.deepEqual((await request('/checkins', { method: 'POST', cookie, key: `checkin-v2:${id}`, body })).body, checked.body)
    assert.equal((await request(`/daily-cards/${card.date}`, { cookie })).body.card.id, card.id)
    assert.equal((await request(`/daily-cards/cards/${card.id}/generate`, { method: 'POST', cookie, key: `closed:${id}`, body: {} })).status, 503)
    cards.push(card)
  }
  assert.deepEqual(cards.map((card) => card.date), ['2026-10-18', '2026-10-19'])
  assert.equal(cards[0].qualification.checkinId, cards[1].qualification.checkinId)
  const frozenCards = db.prepare('SELECT * FROM daily_knowledge_cards ORDER BY card_date').all()
  const extraStart = '2026-10-18T16:59:00.000Z'
  const extraEnd = '2026-10-18T17:01:00.000Z'
  assert.equal((await request('/practice-sessions', { method: 'POST', cookie, key: 'timer-v2:same-card-day', body: {
    contractVersion: 2, completionId: 'same-card-day', completionTimeSource: 'original', startedAt: extraStart, endedAt: extraEnd, seconds: 120,
    activity: { version: 1, status: 'complete', segments: [{ startedAt: extraStart, endedAt: extraEnd }] },
  } })).status, 201)
  const extraCheckin = await request('/checkins', { method: 'POST', cookie, key: 'checkin-v2:same-card-day',
    body: { contractVersion: 2, completionId: 'same-card-day', source: 'timer', minutes: 2 } })
  assert.equal(extraCheckin.body.dailyKnowledgeCard.id, cards[1].id)
  assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards ORDER BY card_date').all(), frozenCards)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkins WHERE user_id=?').get(userId).n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id=?').get(userId).n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chest_entitlements WHERE user_id=?').get(userId).n, 1)
  assert.equal(db.prepare('SELECT practice_completion_ref FROM checkins WHERE user_id=?').get(userId).practice_completion_ref, null)
  assert.equal(calls, 0)
  const stranger = await request('/auth/register', { method: 'POST', body: { username: 'card-other-v2', password: 'secret66', displayName: 'Other' } })
  assert.equal((await request(`/daily-cards/cards/${cards[0].id}`, { cookie: stranger.cookie })).status, 404)
  db.prepare("UPDATE users SET role='admin' WHERE username='card-other-v2'").run()
  db.prepare("INSERT INTO user_roles(user_id,role) SELECT id,'admin' FROM users WHERE username='card-other-v2'").run()
  const admin = await request(`/admin/daily-knowledge-cards?userId=${userId}`, { cookie: stranger.cookie })
  assert.equal(admin.status, 200)
  assert.equal(admin.body.tasks.length, 2)
  for (const task of admin.body.tasks) {
    assert.equal(task.qualification.version, 2)
    assert.equal(task.qualification.rewardDate, '2026-10-18')
    assert.equal(task.qualification.rewardTimezone, 'UTC')
    assert.equal(task.qualification.cardDate, task.date)
    assert.equal(task.qualification.cardTimezone, 'Asia/Shanghai')
  }
})
