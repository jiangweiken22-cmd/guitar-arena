import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { rasterFixture } from './test-raster-fixture.mjs'
import { openDatabase } from './db.mjs'

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function start({ provider, qualityCheck, enabled = true }) {
  const db = openDatabase(':memory:')
  if (enabled) publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-card-http-'))
  fs.mkdirSync(path.join(mediaDir, 'daily'))
  fs.writeFileSync(path.join(mediaDir, 'daily/card.jpg'), rasterFixture('jpg', 1152, 2048))
  const server = http.createServer(createApp({ db, mediaDir, dailyKnowledgeCardProvider: provider, dailyKnowledgeCardQualityCheck: qualityCheck }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, mediaDir, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function register(base, username) {
  const response = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: username }),
  })
  assert.equal(response.status, 201)
  return (response.headers.get('set-cookie') ?? '').split(';')[0]
}

function call(base, cookie, method, url, body, key) {
  return fetch(`${base}${url}`, {
    method,
    headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function practiceAndCheckin(base, cookie) {
  const end = Date.now()
  const startedAt = new Date(end - 5 * 60_000).toISOString()
  const endedAt = new Date(end - 3 * 60_000).toISOString()
  const practice = await call(base, cookie, 'POST', '/api/v1/practice-sessions', {
    startedAt, endedAt, completionTimeSource: 'original', seconds: 120, timezone: 'Asia/Shanghai', source: 'timer',
  }, 'practice-daily-card')
  assert.equal(practice.status, 201)
  const date = today()
  const checkin = await call(base, cookie, 'POST', '/api/v1/checkins', { date, minutes: 2 }, 'checkin-daily-card')
  assert.equal(checkin.status, 201)
  return { date, response: await checkin.json() }
}

async function waitForCard(base, cookie, date, expectedStatus) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await call(base, cookie, 'GET', `/api/v1/daily-knowledge-cards/${date}`)
    if (response.status === 200) {
      const { card } = await response.json()
      if (card.status === expectedStatus) return card
    }
    await wait(10)
  }
  assert.fail(`daily card did not reach ${expectedStatus}`)
}

test('HTTP flow: practice → check-in → 9:16 generation → private media/history/favorite and retry', async () => {
  let calls = 0
  const inputs = []
  let fixtureMediaDir
  const provider = { generate: async (input) => {
    calls += 1
    inputs.push(input)
    fs.mkdirSync(path.join(fixtureMediaDir, input.task.userId), { recursive: true })
    fs.copyFileSync(path.join(fixtureMediaDir, 'daily/card.jpg'), path.join(fixtureMediaDir, input.task.userId, 'card.jpg'))
    return { assetPath: `${input.task.userId}/card.jpg`, mimeType: 'image/jpeg', width: 1152, height: 2048, modelVersion: 'test-model' }
  } }
  let qualityCalls = 0
  const { db, mediaDir, server, base } = await start({
    provider,
    qualityCheck: async () => {
      qualityCalls += 1
      if (qualityCalls <= 3) throw Object.assign(new Error('QC rejected candidate'), { code: 'DAILY_CARD_QC_REJECTED' })
      return { hasText: false, hasWatermark: false, hasLogo: false, allCharactersPresent: true,
        unexpectedCharacter: false, hasScene: true, mainSubjectsComplete: true,
        allCharactersGrounded: true, plausibleScaleAndPerspective: true, foregroundIntegrated: true,
        hasContinuousGround: true, foregroundPerspectiveFit: true, groundBand: 'lower-third',
        topicConnectionVisible: true, sharedAdventureVisible: true,
        topicVisualEvidence: 'Injected HTTP-test verdict; not visual acceptance.',
        adventureVisualEvidence: 'Injected HTTP-test verdict; not visual acceptance.' }
    },
  })
  fixtureMediaDir = mediaDir
  try {
    const learner = await register(base, 'dailycard')
    const { date, response } = await practiceAndCheckin(base, learner)
    assert.equal(response.dailyKnowledgeCard.status, 'queued')
    const failed = await waitForCard(base, learner, date, 'failed')
    assert.equal(failed.errorCode, 'DAILY_CARD_BACKGROUND_QC_REJECTED')

    const legacyRetryUrl = `/api/v1/daily-knowledge-cards/cards/${failed.id}/generate`
    const [retry, replay] = await Promise.all([
      call(base, learner, 'POST', legacyRetryUrl, {}, 'retry-daily-card'),
      call(base, learner, 'POST', legacyRetryUrl, {}, 'retry-daily-card'),
    ])
    assert.equal(retry.status, 200)
    assert.equal((await retry.json()).card.status, 'failed')
    assert.equal(replay.status, 200)
    assert.equal((await replay.json()).card.status, 'failed')
    assert.equal(calls, 2, 'replaying a failed retry key must not call the image provider again')
    const canonicalRetryUrl = `/api/v1/daily-cards/cards/${failed.id}/generate`
    const [secondRetry, secondReplay] = await Promise.all([
      call(base, learner, 'POST', canonicalRetryUrl, {}, 'retry-daily-card-2'),
      call(base, learner, 'POST', canonicalRetryUrl, {}, 'retry-daily-card-2'),
    ])
    assert.equal(secondRetry.status, 200)
    assert.equal((await secondRetry.json()).card.status, 'failed')
    assert.equal((await secondReplay.json()).card.status, 'failed')
    assert.equal(calls, 3)
    assert.notEqual(inputs[0].task.idempotencyKey, inputs[1].task.idempotencyKey, 'QC retry must request a fresh image candidate')
    assert.notEqual(inputs[1].task.idempotencyKey, inputs[2].task.idempotencyKey, 'each explicit QC retry must request a new candidate')

    const thirdRetry = await call(base, learner, 'POST', legacyRetryUrl, {}, 'retry-daily-card-3')
    assert.equal((await thirdRetry.json()).card.status, 'ready')
    const thirdReplay = await call(base, learner, 'POST', legacyRetryUrl, {}, 'retry-daily-card-3')
    assert.equal((await thirdReplay.json()).card.status, 'ready')
    assert.equal(calls, 4)
    const ready = await waitForCard(base, learner, date, 'ready')
    assert.deepEqual([ready.width, ready.height], [1152, 2048])
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
    const cachedReady = await call(base, learner, 'POST', canonicalRetryUrl, {}, 'ready-after-close')
    assert.equal(cachedReady.status, 200)
    assert.equal((await cachedReady.json()).cached, true)
    assert.equal(calls, 4)

    const canonical = await call(base, learner, 'GET', `/api/v1/daily-cards/${date}`)
    assert.equal(canonical.status, 200)
    assert.equal((await canonical.json()).card.id, ready.id)
    assert.equal((await call(base, learner, 'GET', '/api/v1/daily-cards?limit=10')).status, 200)
    const canonicalCard = await call(base, learner, 'GET', `/api/v1/daily-cards/cards/${ready.id}`)
    assert.equal(canonicalCard.status, 200)
    assert.equal((await canonicalCard.json()).card.id, ready.id)

    const image = await call(base, learner, 'GET', `/api/v1/daily-knowledge-cards/cards/${ready.id}/image`)
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.equal((await image.arrayBuffer()).byteLength, fs.statSync(path.join(mediaDir, ready.imageAssetPath)).size)
    assert.equal((await fetch(`${base}/api/v1/daily-knowledge-cards/cards/${ready.id}/image`)).status, 401)

    const stranger = await register(base, 'dailyother')
    assert.equal((await call(base, stranger, 'GET', `/api/v1/daily-knowledge-cards/cards/${ready.id}`)).status, 404)
    assert.equal((await call(base, stranger, 'GET', `/api/v1/daily-cards/cards/${ready.id}`)).status, 404)
    assert.equal((await call(base, learner, 'GET', '/api/v1/daily-knowledge-cards?limit=10')).status, 200)
    const canonicalImage = await call(base, learner, 'GET', `/api/v1/daily-cards/cards/${ready.id}/image`)
    assert.equal(canonicalImage.status, 200)
    assert.equal(canonicalImage.headers.get('content-type'), 'image/png')
    const favorite = await call(base, learner, 'POST', `/api/v1/daily-knowledge-cards/cards/${ready.id}/favorite`, { favorite: true }, 'favorite-daily-card')
    assert.equal((await favorite.json()).card.isFavorite, true)
    assert.equal(calls, 4)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
    fs.rmSync(mediaDir, { recursive: true, force: true })
  }
})

test('default-off rollout saves check-in rewards and frozen eligibility without AI calls; the same retry key works after opening', async () => {
  let calls = 0; let qualityCalls = 0
  const provider = { generate: async () => { calls += 1; throw Object.assign(new Error('explicit local provider test'), { code: 'TEST_PROVIDER_ONLY' }) } }
  const { db, mediaDir, server, base } = await start({ enabled: false, provider, qualityCheck: async () => { qualityCalls += 1 } })
  try {
    const learner = await register(base, 'rollout-off')
    const { date, response } = await practiceAndCheckin(base, learner)
    assert.equal(response.points, 20)
    assert.ok(response.awarded.length > 0)
    assert.equal(response.dailyKnowledgeCardQualification.status, 'qualified')
    const reserved = response.dailyKnowledgeCard
    assert.equal(reserved.status, 'queued')
    assert.deepEqual(reserved.generationAvailability, { enabled: false, code: 'DAILY_CARD_GENERATION_NOT_OPEN' })
    const frozen = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(reserved.id)
    // Exercise the real startup recovery entry point with an already-queued row.
    createApp({ db, mediaDir, dailyKnowledgeCardProvider: provider, dailyKnowledgeCardQualityCheck: async () => { qualityCalls++ } })
    await wait(20)
    assert.equal(calls, 0); assert.equal(qualityCalls, 0)
    const url = `/api/v1/daily-cards/cards/${reserved.id}/generate`
    for (const key of ['reopen-same-key', 'different-disabled-key']) {
      const disabled = await call(base, learner, 'POST', url, {}, key)
      assert.equal(disabled.status, 503)
      assert.equal((await disabled.json()).errorCode, 'DAILY_CARD_GENERATION_NOT_OPEN')
    }
    const translation = await call(base, learner, 'POST', `/api/v1/daily-cards/cards/${reserved.id}/translate`, {}, 'translate-closed')
    assert.equal(translation.status, 503)
    assert.equal((await translation.json()).code, 'DAILY_CARD_GENERATION_NOT_OPEN')
    assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(reserved.id), frozen)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kimi_calls').get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkins').get().n, 1)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_ledger').get().n, 1)
    const repeatCheckin = await call(base, learner, 'POST', '/api/v1/checkins', { date, minutes: 2 }, 'checkin-after-close')
    const repeatBody = await repeatCheckin.json()
    assert.equal(repeatCheckin.status, 200)
    assert.equal(repeatBody.points, 20)
    assert.equal(repeatBody.dailyKnowledgeCard.id, reserved.id)
    assert.deepEqual(repeatBody.awarded, [])
    assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(reserved.id), frozen)
    assert.equal(calls, 0); assert.equal(qualityCalls, 0)
    const view = await (await call(base, learner, 'GET', `/api/v1/daily-cards/${date}`)).json()
    assert.equal(view.card.id, reserved.id)
    assert.deepEqual(view.card.generationAvailability, reserved.generationAvailability)
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
    await wait(20)
    assert.equal(calls, 0, 'publishing the gate must not start paid backlog generation')
    const explicit = await call(base, learner, 'POST', url, {}, 'reopen-same-key')
    assert.equal(explicit.status, 200)
    const result = await explicit.json()
    assert.equal(result.errorCode, 'TEST_PROVIDER_ONLY')
    assert.equal(calls, 1)
    assert.equal(result.card.id, reserved.id)
    assert.deepEqual(result.card.topic, reserved.topic)
    assert.equal(result.card.sceneSeed, reserved.sceneSeed)
    assert.equal(result.card.sceneSignature, reserved.sceneSignature)
    assert.equal(result.card.qualification.completionId, reserved.qualification.completionId)
    assert.equal((await call(base, learner, 'POST', url, {}, 'reopen-same-key')).status, 200)
    assert.equal(calls, 1, 'an executed enabled retry still replays without another provider call')
  } finally {
    await new Promise((resolve) => server.close(resolve)); db.close()
    fs.rmSync(mediaDir, { recursive: true, force: true })
  }
})
