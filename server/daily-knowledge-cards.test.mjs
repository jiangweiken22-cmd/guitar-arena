import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { openDatabase, nowIso } from './db.mjs'
import { GUITAR_KNOWLEDGE_TOPIC_BY_ID } from './guitar-knowledge-topics.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { rasterFixture } from './test-raster-fixture.mjs'
import {
  DAILY_CARD_DIMENSIONS, buildDailyKnowledgeCardPrompt, ensureDailyKnowledgeCardSchema, ensureDailyKnowledgeCardMedia,
  dailyCardSceneSignature, dailyKnowledgeCardGenerationAvailability,
  generateDailyKnowledgeCard, getDailyKnowledgeCard, listDailyKnowledgeCards, listDailyKnowledgeTopics,
  recoverDailyKnowledgeCardGeneration, reserveDailyKnowledgeCard, setDailyKnowledgeCardFavorite,
  setDailyKnowledgeTopicActive, translateDailyKnowledgeCard, assertDailyCardImageQuality, normalizeDailyCardBackground,
} from './daily-knowledge-cards.mjs'

const DATE = '2026-01-01'
const TOPICS = [
  { id: 'six-strings', active: true, reviewStatus: 'approved', category: 'guitar-parts', difficulty: 'beginner', title: '为什么吉他有六根弦', verifiedFact: '吉他通常有六根弦。', childFriendlyExplanation: '六根弦像六个不同的嗓音。', safeExamples: ['依次拨动六根弦'], sourceNote: '通用教材常识' },
  { id: 'sound-hole', active: true, reviewStatus: 'approved', category: 'guitar-parts', difficulty: 'beginner', title: '音孔有什么用', verifiedFact: '音孔帮助琴身里的空气振动传到外面。', childFriendlyExplanation: '音孔像吉他的声音窗口。', safeExamples: ['对着音孔轻轻说话'], sourceNote: '通用教材常识' },
  { id: 'draft-topic', active: true, reviewStatus: 'draft', category: 'practice', difficulty: 'beginner', title: '未审核主题', verifiedFact: '不应该使用', childFriendlyExplanation: '不应该使用', safeExamples: [], sourceNote: '草稿' },
]
const TEST_IMAGE_QC = async () => ({
  hasText: false, hasWatermark: false, hasLogo: false, allCharactersPresent: true,
  unexpectedCharacter: false, hasScene: true, mainSubjectsComplete: true,
  allCharactersGrounded: true, plausibleScaleAndPerspective: true, foregroundIntegrated: true,
  hasContinuousGround: true, foregroundPerspectiveFit: true, groundBand: 'lower-third',
  topicConnectionVisible: true, sharedAdventureVisible: true,
  topicVisualEvidence: 'Injected unit-test verdict; not actual visual acceptance.',
  adventureVisualEvidence: 'Injected unit-test verdict; not actual visual acceptance.',
})

test('scene QC rejects floating cast, incompatible foreground and missing judgments despite legacy seven checks passing', async () => {
  const good = await TEST_IMAGE_QC()
  assert.equal(assertDailyCardImageQuality(good).sceneQcVersion, 'observed-ground-narrative-v4')
  for (const field of ['allCharactersGrounded', 'plausibleScaleAndPerspective', 'foregroundIntegrated']) {
    assert.throws(() => assertDailyCardImageQuality({ ...good, [field]: false }), { code: 'DAILY_CARD_SCENE_QC_REJECTED' })
    const missing = { ...good }; delete missing[field]
    assert.throws(() => assertDailyCardImageQuality(missing), { code: 'DAILY_CARD_QC_UNAVAILABLE' })
  }
  const old = { ...good }; delete old.allCharactersGrounded; delete old.plausibleScaleAndPerspective; delete old.foregroundIntegrated
  assert.equal(assertDailyCardImageQuality(old, 'background').hasScene, true)
  assert.throws(() => assertDailyCardImageQuality({ ...old, hasContinuousGround: false, groundBand: 'none' }, 'background'), { code: 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE' })
  assert.throws(() => assertDailyCardImageQuality(old), { code: 'DAILY_CARD_QC_UNAVAILABLE' })
})

test('final narrative review fails closed for unrelated scenery, sticker portraits and absent or unknown evidence', async () => {
  const good = await TEST_IMAGE_QC()
  for (const field of ['topicConnectionVisible', 'sharedAdventureVisible']) {
    assert.throws(() => assertDailyCardImageQuality({ ...good, [field]: false }), { code: 'DAILY_CARD_NARRATIVE_QC_REJECTED' })
    for (const unknown of [undefined, null, 'unknown', 'true']) {
      assert.throws(() => assertDailyCardImageQuality({ ...good, [field]: unknown }), { code: 'DAILY_CARD_QC_UNAVAILABLE' })
    }
  }
  for (const field of ['topicVisualEvidence', 'adventureVisualEvidence']) {
    for (const unavailable of [undefined, null, '', '   ', 'x'.repeat(1201)]) {
      assert.throws(() => assertDailyCardImageQuality({ ...good, [field]: unavailable }), { code: 'DAILY_CARD_QC_UNAVAILABLE' })
    }
  }
  // A character-free background is not falsely required to show participation.
  const background = { ...good }
  for (const key of ['topicConnectionVisible', 'sharedAdventureVisible', 'topicVisualEvidence', 'adventureVisualEvidence']) delete background[key]
  assert.equal(assertDailyCardImageQuality(background, 'background').hasScene, true)
})

function linkFixtureCompletion(db, userId, sessionId) {
  const row = db.prepare('SELECT * FROM practice_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId)
  const date = row.ended_at.slice(0, 10)
  const id = `completion:${sessionId}`
  db.prepare(`INSERT INTO practice_completions(id, user_id, started_at, completed_at, seconds, source,
    practice_timezone, card_timezone, card_date, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'Asia/Shanghai', ?, ?)`)
    .run(id, userId, row.started_at, row.ended_at, row.seconds, row.source, row.timezone, date, row.created_at)
  db.prepare('UPDATE practice_sessions SET completion_id = ? WHERE id = ?').run(id, sessionId)
  db.prepare('INSERT INTO practice_completion_refs(user_id, client_ref, completion_id) VALUES(?, ?, ?)').run(userId, id, id)
  db.prepare('UPDATE checkins SET practice_completion_ref = ? WHERE user_id = ? AND date = ?').run(id, userId, date)
}

function fixture({ withCheckin = true, withPractice = true } = {}) {
  const db = openDatabase(':memory:')
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  ensureDailyKnowledgeCardSchema(db)
  const userId = 'card-user'
  const now = nowIso()
  db.prepare(`INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at)
    VALUES(?, ?, 'x', '测试学员', 'student', 'active', ?, ?)`).run(userId, userId, now, now)
  db.prepare(`INSERT INTO learner_profiles(user_id, daily_goal_minutes, timezone, created_at, updated_at)
    VALUES(?, 5, 'Asia/Shanghai', ?, ?)`).run(userId, now, now)
  if (withCheckin) db.prepare(`INSERT INTO checkins(id, user_id, date, source, minutes, created_at)
    VALUES('checkin-1', ?, ?, 'timer', 5, ?)`).run(userId, DATE, now)
  if (withPractice) db.prepare(`INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at)
    VALUES('practice-1', ?, NULL, '2026-01-01T04:00:00.000Z', '2026-01-01T04:05:00.000Z', 300, 'timer', 'Asia/Shanghai', ?)`).run(userId, now)
  if (withPractice) linkFixtureCompletion(db, userId, 'practice-1')
  return { db, userId }
}

test('reserve requires a saved check-in and real same-local-day practice; only approved topics are eligible', () => {
  const noCheckin = fixture({ withCheckin: false })
  try {
    assert.equal(reserveDailyKnowledgeCard(noCheckin.db, noCheckin.userId, DATE, { topics: TOPICS }).body.code, 'CHECKIN_REQUIRED')
  } finally { noCheckin.db.close() }

  const noPractice = fixture({ withPractice: false })
  try {
    assert.equal(reserveDailyKnowledgeCard(noPractice.db, noPractice.userId, DATE, { topics: TOPICS }).body.code, 'PRACTICE_REQUIRED')
  } finally { noPractice.db.close() }

  const { db, userId } = fixture()
  try {
    const result = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS })
    assert.equal(result.status, 201)
    assert.equal(result.body.card.topicId, 'six-strings')
    assert.equal(result.body.card.topic.reviewStatus, 'approved')
    assert.equal(result.body.card.characters[0].role, 'protagonist')
    const guest = result.body.card.characters.filter((character) => character.role === 'guest')
    assert.ok(guest.length <= 1)
    if (guest.length) assert.equal(guest[0].reviewStatus, 'approved')
    assert.ok(result.body.card.sceneSeed)
    assert.ok(result.body.card.sceneSignature)
    const replay = reserveDailyKnowledgeCard(db, userId, DATE, { topics: [] })
    assert.equal(replay.status, 200)
    assert.equal(replay.body.card.id, result.body.card.id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_knowledge_cards').get().n, 1)
  } finally { db.close() }
})

test('a missing active roster character remains an explicit failed cast member and blocks paid generation', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-invalid-roster-'))
  try {
    db.prepare(`INSERT INTO character_rosters(user_id, active_protagonist_id, active_companion_ids_json, updated_at)
      VALUES(?, 'missing-protagonist', '["missing-companion"]', ?)`).run(userId, nowIso())
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    assert.deepEqual(card.characters.slice(0, 2).map((character) => character.id), ['missing-protagonist', 'missing-companion'])
    assert.equal(card.characters[0].role, 'protagonist')
    assert.equal(card.characters[1].renderError, 'DAILY_CARD_CHARACTER_ROSTER_INVALID')
    const result = await generateDailyKnowledgeCard(db, card.id, { mediaDir,
      provider: { generate: async () => assert.fail('invalid cast must fail before a paid provider call') } })
    assert.equal(result.errorCode, 'DAILY_CARD_CHARACTER_ROSTER_INVALID')
    assert.equal(result.status, 'failed')
    assert.equal(result.card.imageAssetPath, null)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('daily topic activation is stored separately from legacy comic topic switches', () => {
  const { db, userId } = fixture()
  const topic = TOPICS[0]
  try {
    db.exec(`CREATE TABLE admin_p11_topic_states(topic_id TEXT PRIMARY KEY, active INTEGER NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL)`)
    db.prepare("INSERT INTO admin_p11_topic_states(topic_id, active, updated_at) VALUES(?, 0, 'legacy')").run(topic.id)
    const selected = reserveDailyKnowledgeCard(db, userId, DATE, { topics: [topic] })
    assert.equal(selected.body.card.topicId, topic.id, 'comic admin state does not suppress daily knowledge')

    assert.equal(setDailyKnowledgeTopicActive(db, topic.id, false, { topics: [topic] }).status, 200)
    assert.equal(listDailyKnowledgeTopics(db, { topics: [topic] })[0].dailyCardActive, false)
    db.prepare("INSERT INTO checkins(id, user_id, date, source, minutes, created_at) VALUES('checkin-next', ?, '2026-01-02', 'timer', 5, ?)").run(userId, nowIso())
    db.prepare(`INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at)
      VALUES('practice-next', ?, NULL, '2026-01-02T04:00:00.000Z', '2026-01-02T04:05:00.000Z', 300, 'timer', 'Asia/Shanghai', ?)`).run(userId, nowIso())
    linkFixtureCompletion(db, userId, 'practice-next')
    assert.equal(reserveDailyKnowledgeCard(db, userId, '2026-01-02', { topics: [topic] }).body.code, 'DAILY_CARD_TOPIC_EXHAUSTED')
    assert.equal(db.prepare('SELECT active FROM admin_p11_topic_states WHERE topic_id = ?').get(topic.id).active, 0)
    assert.equal(db.prepare('SELECT active FROM daily_knowledge_topic_states WHERE topic_id = ?').get(topic.id).active, 0)
  } finally { db.close() }
})

test('scene signature collision selects a deterministic alternate instead of returning a null idempotent card', () => {
  const { db, userId } = fixture()
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS admin_p11_character_defaults(template_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL)`)
    db.prepare('INSERT INTO admin_p11_character_defaults(template_id, enabled) VALUES(?, 0)')
      .run('momo')
    for (const id of ['lili', 'aju', 'ameng', 'qiqi']) db.prepare('INSERT INTO admin_p11_character_defaults(template_id, enabled) VALUES(?, 0)').run(id)

    const first = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const secondDate = '2026-01-02'
    db.prepare("INSERT INTO checkins(id, user_id, date, source, minutes, created_at) VALUES('checkin-next', ?, ?, 'timer', 5, ?)")
      .run(userId, secondDate, nowIso())
    db.prepare(`INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at)
      VALUES('practice-next', ?, NULL, '2026-01-02T04:00:00.000Z', '2026-01-02T04:05:00.000Z', 300, 'timer', 'Asia/Shanghai', ?)`)
      .run(userId, nowIso())
    linkFixtureCompletion(db, userId, 'practice-next')

    const nextTopic = TOPICS.find((topic) => topic.id !== first.topicId)
    const collision = dailyCardSceneSignature({ userId, date: secondDate, topic: nextTopic, characters: first.characters })
    db.prepare('UPDATE daily_knowledge_cards SET scene_signature = ? WHERE id = ?').run(collision.signature, first.id)

    const second = reserveDailyKnowledgeCard(db, userId, secondDate, { topics: TOPICS })
    assert.equal(second.status, 201)
    assert.ok(second.body.card.id)
    assert.notEqual(second.body.card.sceneSignature, collision.signature)
    assert.notEqual(second.body.card.sceneSeed, collision.seed)
  } finally { db.close() }
})

test('generation uses 1152x2048, checks portrait ratio, and retry preserves topic and cast snapshot', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-card-test-'))
  try {
    fs.mkdirSync(path.join(mediaDir, userId, 'daily'), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'daily/card.jpg'), rasterFixture('jpg', 1152, 2048))
    const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const sent = []
    const failed = await generateDailyKnowledgeCard(db, reserved.id, {
      provider: { generate: async (input) => { sent.push(input); throw Object.assign(new Error('temporary'), { code: 'UPSTREAM' }) } },
      qualityCheck: TEST_IMAGE_QC,
    })
    assert.equal(failed.status, 'failed')
    const afterFailure = getDailyKnowledgeCard(db, userId, DATE)
    assert.equal(afterFailure.topicId, reserved.topicId)
    assert.deepEqual(afterFailure.characters, reserved.characters)

    const ready = await generateDailyKnowledgeCard(db, reserved.id, {
      mediaDir,
      provider: { generate: async (input) => { sent.push(input); return { assetPath: `${userId}/daily/card.jpg`, mimeType: 'image/jpeg', width: 1152, height: 2048, modelVersion: 'test-model', promptHash: 'hash' } } },
      qualityCheck: TEST_IMAGE_QC,
    })
    assert.equal(ready.status, 'ready')
    assert.deepEqual([sent[1].width, sent[1].height], [DAILY_CARD_DIMENSIONS.width, DAILY_CARD_DIMENSIONS.height])
    assert.match(buildDailyKnowledgeCardPrompt(ready.card), /9:16/)
    assert.match(buildDailyKnowledgeCardPrompt(ready.card), /在插画外排版/)
    assert.match(buildDailyKnowledgeCardPrompt(ready.card), /无需预留文字区/)
    assert.match(buildDailyKnowledgeCardPrompt(ready.card), /不能被裁切/)
    assert.equal(ready.card.retryCount, 1)
    assert.equal(ready.card.imageMimeType, 'image/png')
    assert.ok(ready.card.imagePerceptualHash)
    assert.equal(ready.card.imageQuality.hasText, false)
    assert.equal(ready.card.sceneSignature, reserved.sceneSignature, 'retry must preserve the frozen scene signature')
    assert.equal(sent[0].prompt, sent[1].prompt, 'retry must preserve the exact frozen scene prompt')
    assert.equal(listDailyKnowledgeCards(db, userId)[0].id, reserved.id)

    const bad = await generateDailyKnowledgeCard(db, reserved.id, {
      provider: { generate: async () => ({ assetPath: 'bad.jpg', width: 1152, height: 1024 }) },
    })
    assert.equal(bad.status, 'ready', 'ready images are immutable and do not regenerate')
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('bad aspect ratio fails honestly; favorites are owner-scoped and reversible', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-card-test-'))
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'wrong.jpg'), rasterFixture('jpg', 1152, 1024))
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const failed = await generateDailyKnowledgeCard(db, card.id, {
      mediaDir,
      provider: { generate: async () => ({ assetPath: `${userId}/wrong.jpg`, mimeType: 'image/jpeg', width: 1152, height: 1024 }) },
      qualityCheck: async () => ({ hasText: false, hasWatermark: false, hasLogo: false, allCharactersPresent: true, unexpectedCharacter: false, hasScene: true, mainSubjectsComplete: true }),
    })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'DAILY_CARD_BAD_ASPECT')
    assert.equal(setDailyKnowledgeCardFavorite(db, 'another-user', card.id).status, 404)
    assert.equal(setDailyKnowledgeCardFavorite(db, userId, card.id).body.card.isFavorite, true)
    assert.equal(setDailyKnowledgeCardFavorite(db, userId, card.id, false).body.card.isFavorite, false)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('near-9:16 provider backgrounds are center-cropped and resampled with raw provenance', () => {
  const width = 1536; const height = 2752
  const pixels = Buffer.alloc(width * height * 4, 255)
  const normalized = normalizeDailyCardBackground({ width, height, pixels, bytes: Buffer.from('raw-provider-bytes') })
  assert.equal(normalized.normalized, true)
  assert.deepEqual([normalized.crop.width, normalized.crop.height], [1536, 2730])
  assert.deepEqual(normalized.crop, { left: 0, top: 11, width: 1536, height: 2730 })
  const output = PNG.sync.read(normalized.bytes)
  assert.deepEqual([output.width, output.height], [DAILY_CARD_DIMENSIONS.width, DAILY_CARD_DIMENSIONS.height])
  assert.ok(normalized.bytes.length > 0)
  assert.throws(() => normalizeDailyCardBackground({ width: 1536, height: 2700, pixels }), { code: 'DAILY_CARD_BAD_ASPECT' })
})

test('a near-9:16 provider background publishes an exact 9:16 composite with raw crop provenance', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-card-near-portrait-'))
  const rawWidth = 1536; const rawHeight = 2752
  const rawBytes = rasterFixture('png', rawWidth, rawHeight)
  const rawAssetPath = `${userId}/provider-background.png`
  try {
    fs.mkdirSync(path.dirname(path.join(mediaDir, rawAssetPath)), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, rawAssetPath), rawBytes)
    const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const reviewedPaths = []
    const ready = await generateDailyKnowledgeCard(db, reserved.id, {
      mediaDir,
      provider: { generate: async () => ({ assetPath: rawAssetPath, modelVersion: 'near-portrait-provider', promptHash: 'raw-source-prompt' }) },
      qualityCheck: async ({ phase, assetPath }) => {
        reviewedPaths.push({ phase, assetPath })
        return TEST_IMAGE_QC()
      },
    })

    assert.equal(ready.status, 'ready')
    assert.deepEqual([ready.card.width, ready.card.height], [DAILY_CARD_DIMENSIONS.width, DAILY_CARD_DIMENSIONS.height])
    const finalImage = PNG.sync.read(fs.readFileSync(path.join(mediaDir, ready.card.imageAssetPath)))
    assert.deepEqual([finalImage.width, finalImage.height], [1152, 2048])
    assert.deepEqual(reviewedPaths.map(({ phase }) => phase), ['background', 'composite'])

    const row = db.prepare(`SELECT background_asset_path, background_sha256, background_metadata_json
      FROM daily_knowledge_cards WHERE id = ?`).get(reserved.id)
    const metadata = JSON.parse(row.background_metadata_json)
    assert.equal(metadata.rawAssetPath, rawAssetPath)
    assert.equal(metadata.rawSha256, crypto.createHash('sha256').update(rawBytes).digest('hex'))
    assert.deepEqual([metadata.rawWidth, metadata.rawHeight], [rawWidth, rawHeight])
    assert.ok(metadata.sourceRatioError > 0 && metadata.sourceRatioError <= 0.01)
    assert.deepEqual(metadata.normalization, {
      version: 'center-crop-resample-9x16-v1',
      crop: { left: 0, top: 11, width: 1536, height: 2730 },
      outputSha256: row.background_sha256,
    })
    const normalizedBackground = PNG.sync.read(fs.readFileSync(path.join(mediaDir, row.background_asset_path)))
    assert.deepEqual([normalizedBackground.width, normalizedBackground.height], [1152, 2048])
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('背景 QC 拒绝后重试保留主题和角色快照并请求新背景', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-card-qc-retry-'))
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'candidate.jpg'), rasterFixture('jpg', 1152, 2048))
    const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const generatedInputs = []
    let qcCalls = 0
    const provider = { generate: async (input) => {
      generatedInputs.push(input)
      return { assetPath: `${userId}/candidate.jpg`, mimeType: 'image/jpeg', width: 1152, height: 2048 }
    } }
    const qualityCheck = async () => {
      qcCalls += 1
      if (qcCalls === 1) throw Object.assign(new Error('QC rejected candidate'), { code: 'DAILY_CARD_QC_REJECTED' })
      return TEST_IMAGE_QC()
    }
    const failed = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'DAILY_CARD_BACKGROUND_QC_REJECTED')

    const ready = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck })
    assert.equal(ready.status, 'ready')
    assert.equal(generatedInputs[0].task.idempotencyKey, `daily-knowledge-card:${reserved.id}`)
    assert.equal(generatedInputs[1].task.idempotencyKey, `daily-knowledge-card:${reserved.id}:background-1`)
    assert.notEqual(generatedInputs[1].prompt, generatedInputs[0].prompt)
    assert.equal(ready.card.sceneSignature, reserved.sceneSignature)
    assert.equal(ready.card.topicId, reserved.topicId)
    assert.deepEqual(ready.card.characters, reserved.characters)
    assert.equal(ready.card.retryCount, 1)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('queued and stale generating cards recover after a process restart', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-card-recovery-'))
  try {
    fs.mkdirSync(path.join(mediaDir, userId, 'daily'), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'daily/recovered.jpg'), rasterFixture('jpg', 1152, 2048))
    const queued = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const provider = { generate: async () => ({
      assetPath: `${userId}/daily/recovered.jpg`, mimeType: 'image/jpeg', width: 1152, height: 2048,
    }) }
    const recovered = await recoverDailyKnowledgeCardGeneration(db, {
      mediaDir, provider, staleBefore: '2099-01-01T00:00:00.000Z',
      qualityCheck: TEST_IMAGE_QC,
    })
    assert.equal(recovered.length, 1)
    assert.equal(getDailyKnowledgeCard(db, userId, DATE).status, 'ready')

    // The first ready fixture predates perceptual-hash coverage for this recovery test.
    db.prepare('UPDATE daily_knowledge_cards SET image_perceptual_hash = NULL WHERE id = ?').run(queued.id)
    db.prepare("INSERT INTO checkins(id, user_id, date, source, minutes, created_at) VALUES('checkin-2', ?, '2026-01-02', 'timer', 5, ?)").run(userId, nowIso())
    db.prepare(`INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at)
      VALUES('practice-2', ?, NULL, '2026-01-02T04:00:00.000Z', '2026-01-02T04:05:00.000Z', 300, 'timer', 'Asia/Shanghai', ?)`)
      .run(userId, nowIso())
    linkFixtureCompletion(db, userId, 'practice-2')
    const stale = reserveDailyKnowledgeCard(db, userId, '2026-01-02', { topics: TOPICS }).body.card
    db.prepare("UPDATE daily_knowledge_cards SET status = 'generating', updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(stale.id)
    const resumed = await recoverDailyKnowledgeCardGeneration(db, {
      mediaDir, provider, staleBefore: '2021-01-01T00:00:00.000Z',
      qualityCheck: TEST_IMAGE_QC,
    })
    assert.equal(resumed.length, 1)
    assert.equal(db.prepare('SELECT status FROM daily_knowledge_cards WHERE id = ?').get(stale.id).status, 'ready')
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('composite-only retry reuses the frozen background and references without another image call', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-local-retry-'))
  let calls = 0; let compositeCalls = 0; let backgroundCalls = 0
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'scene.jpg'), rasterFixture('jpg', 1152, 2048))
    const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const provider = { generate: async (input) => {
      calls += 1
      assert.deepEqual(input.referenceAssetPaths, [])
      assert.match(input.prompt, /禁止人物/)
      return { assetPath: `${userId}/scene.jpg`, modelVersion: 'local-fixture' }
    } }
    const qualityCheck = async ({ phase }) => {
      if (phase === 'background') backgroundCalls += 1
      else if (++compositeCalls === 1) throw Object.assign(new Error('local composite QC failed'), { code: 'DAILY_CARD_QC_REJECTED' })
      return TEST_IMAGE_QC()
    }
    const failed = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck })
    assert.equal(failed.errorCode, 'DAILY_CARD_QC_REJECTED')
    const frozen = getDailyKnowledgeCard(db, userId, DATE).characters
    assert.ok(frozen.every((character) => character.renderRef.sha256))
    const ready = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck })
    assert.equal(ready.status, 'ready')
    assert.equal(calls, 1)
    assert.equal(backgroundCalls, 1)
    assert.equal(compositeCalls, 2)
    assert.deepEqual(ready.card.characters, frozen)
    assert.equal(ready.card.renderManifest.cast.length, frozen.length)
    assert.ok(ready.card.imageAssetPath.startsWith(`${userId}/daily-cards/`))
    const before = fs.readFileSync(path.join(mediaDir, ready.card.imageAssetPath))
    const immutable = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider: { generate() { throw new Error('ready must not call provider') } } })
    assert.equal(immutable.cached, true)
    assert.deepEqual(fs.readFileSync(path.join(mediaDir, immutable.card.imageAssetPath)), before)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('a failed scene-integration verdict never publishes a card and local retry reuses the saved background', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-ground-qc-'))
  let imageCalls = 0
  try {
    writeCardFixture()
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const provider = { generate: async () => { imageCalls += 1; return { assetPath: `${userId}/scene.jpg` } } }
    const verdict = await TEST_IMAGE_QC()
    const rejected = await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider,
      qualityCheck: async ({ phase }) => phase === 'background' ? verdict : { ...verdict, foregroundIntegrated: false } })
    assert.equal(rejected.status, 'failed')
    assert.equal(rejected.errorCode, 'DAILY_CARD_SCENE_QC_REJECTED')
    assert.equal(rejected.card.imageAssetPath, null)
    const succeeded = await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider, qualityCheck: TEST_IMAGE_QC })
    assert.equal(succeeded.status, 'ready')
    assert.equal(imageCalls, 1, 'a local integration/QC failure must not automatically spend another image call')
    assert.equal(succeeded.card.imageQuality.foregroundIntegrated, true)
    assert.equal(succeeded.card.renderManifest.grounding.version, 'observed-continuous-ground-band-v1')
    const ready = await generateDailyKnowledgeCard(db, card.id, { mediaDir,
      provider: { generate: async () => assert.fail('ready is immutable') },
      qualityCheck: async () => assert.fail('ready is not rejudged') })
    assert.equal(ready.cached, true)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
  function writeCardFixture() {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'scene.jpg'), rasterFixture('jpg', 1152, 2048))
  }
})

test('an observed canyon or multiple platform background is rejected before composition and never becomes ready', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-negative-ground-'))
  let finalQcCalls = 0
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'candidate.jpg'), rasterFixture('jpg', 1152, 2048))
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const good = await TEST_IMAGE_QC()
    const result = await generateDailyKnowledgeCard(db, card.id, { mediaDir,
      provider: { generate: async () => ({ assetPath: `${userId}/candidate.jpg` }) },
      qualityCheck: async ({ phase }) => {
        if (phase !== 'background') { finalQcCalls += 1; assert.fail('unsuitable ground cannot reach final QC') }
        return { ...good, hasContinuousGround: false, foregroundPerspectiveFit: false, groundBand: 'none' }
      } })
    assert.equal(result.status, 'failed')
    assert.equal(result.errorCode, 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE')
    assert.equal(result.card.imageAssetPath, null)
    assert.equal(finalQcCalls, 0)
    assert.equal(fs.existsSync(path.join(mediaDir, userId, 'daily-cards', card.id, 'composite.png')), false)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('explicit retry of unsuitable ground requests a fresh background while retaining the frozen topic and cast', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-ground-retry-'))
  const keys = []
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'candidate.jpg'), rasterFixture('jpg', 1152, 2048))
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const good = await TEST_IMAGE_QC()
    const provider = { generate: async ({ task }) => {
      keys.push(task.idempotencyKey)
      return { assetPath: `${userId}/candidate.jpg` }
    } }
    const failed = await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider,
      qualityCheck: async () => ({ ...good, hasContinuousGround: false, groundBand: 'none' }) })
    assert.equal(failed.errorCode, 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE')
    assert.equal(keys.length, 1, 'a failed attempt does not automatically buy another background')
    const ready = await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider, qualityCheck: TEST_IMAGE_QC })
    assert.equal(ready.status, 'ready')
    assert.deepEqual(keys, [`daily-knowledge-card:${card.id}`, `daily-knowledge-card:${card.id}:background-1`])
    assert.equal(ready.card.topicId, failed.card.topicId)
    assert.deepEqual(ready.card.characters, failed.card.characters)
    assert.equal(db.prepare('SELECT background_attempt FROM daily_knowledge_cards WHERE id = ?').get(card.id).background_attempt, 1)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('failed topic or shared-adventure review cannot publish or automatically buy another image; explicit retry preserves frozen inputs', async () => {
  for (const failedField of ['topicConnectionVisible', 'sharedAdventureVisible']) {
    const { db, userId } = fixture()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-narrative-retry-'))
    const keys = []
    try {
      fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
      fs.writeFileSync(path.join(mediaDir, userId, 'scene.jpg'), rasterFixture('jpg', 1152, 2048))
      const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
      const provider = { generate: async ({ task, prompt }) => {
        keys.push(task.idempotencyKey)
        assert.match(prompt, /可观察的环境线索/)
        return { assetPath: `${userId}/scene.jpg` }
      } }
      const good = await TEST_IMAGE_QC()
      const rejected = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider,
        qualityCheck: async ({ phase, topic, characters }) => {
          assert.deepEqual(topic, reserved.topic, 'review must receive the frozen topic rather than the current topic bank')
          if (phase === 'composite') assert.deepEqual(characters, reserved.characters)
          return phase === 'background' ? good : { ...good, [failedField]: false }
        } })
      assert.equal(rejected.status, 'failed')
      assert.equal(rejected.errorCode, 'DAILY_CARD_NARRATIVE_QC_REJECTED')
      assert.equal(rejected.card.imageAssetPath, null)
      assert.equal(ensureDailyKnowledgeCardMedia(db, reserved.id, userId), null)
      assert.equal(keys.length, 1)
      assert.deepEqual(await recoverDailyKnowledgeCardGeneration(db, { mediaDir,
        provider: { generate: async () => assert.fail('failed narrative is not automatically retried') } }), [])
      const ready = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck: TEST_IMAGE_QC })
      assert.equal(ready.status, 'ready')
      assert.deepEqual(keys, [`daily-knowledge-card:${reserved.id}`, `daily-knowledge-card:${reserved.id}:background-1`])
      assert.deepEqual(ready.card.topic, reserved.topic)
      assert.deepEqual(ready.card.characters, reserved.characters)
      assert.match(ready.card.imageQuality.qualityInputHash, /^[a-f0-9]{64}$/)
      assert.equal(ready.card.imageQuality.sceneQcVersion, 'observed-ground-narrative-v4')
      // Existing ready cards do not retroactively become invalid after a rubric update.
      const historicQuality = { hasScene: true, sceneQcVersion: 'observed-ground-band-v3' }
      db.prepare('UPDATE daily_knowledge_cards SET image_quality_json = ? WHERE id = ?').run(JSON.stringify(historicQuality), reserved.id)
      const cached = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir,
        provider: { generate: async () => assert.fail('ready is immutable') },
        qualityCheck: async () => assert.fail('ready is not rejudged') })
      assert.equal(cached.cached, true)
      assert.deepEqual(cached.card.imageQuality, historicQuality)
    } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
  }
})

test('stale background QC version or frozen-input hash is rejudged while final QC is never read from an old pass', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-qc-version-'))
  let imageCalls = 0; let backgroundCalls = 0; let finalCalls = 0
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'scene.jpg'), rasterFixture('jpg', 1152, 2048))
    const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const provider = { generate: async () => { imageCalls += 1; return { assetPath: `${userId}/scene.jpg` } } }
    const good = await TEST_IMAGE_QC()
    const qualityCheck = async ({ phase }) => {
      if (phase === 'background') { backgroundCalls += 1; return good }
      finalCalls += 1
      const missing = { ...good }; delete missing.sharedAdventureVisible
      return missing
    }
    assert.equal((await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck })).errorCode, 'DAILY_CARD_QC_UNAVAILABLE')
    for (const stale of ['sceneQcVersion', 'qualityInputHash']) {
      const metadata = JSON.parse(db.prepare('SELECT background_metadata_json FROM daily_knowledge_cards WHERE id = ?').get(reserved.id).background_metadata_json)
      metadata.quality[stale] = 'old-review'
      db.prepare('UPDATE daily_knowledge_cards SET background_metadata_json = ?, image_quality_json = ? WHERE id = ?')
        .run(JSON.stringify(metadata), JSON.stringify({ ...good, sceneQcVersion: 'observed-ground-band-v3' }), reserved.id)
      const retried = await generateDailyKnowledgeCard(db, reserved.id, { mediaDir, provider, qualityCheck })
      assert.equal(retried.errorCode, 'DAILY_CARD_QC_UNAVAILABLE')
      assert.equal(retried.card.imageAssetPath, null)
    }
    assert.equal(imageCalls, 1, 'stale or incomplete QC needs another review, not a paid background')
    assert.equal(backgroundCalls, 3)
    assert.equal(finalCalls, 3, 'a legacy final pass cannot bypass current narrative questions')
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('default final QC sends frozen topic/cast evidence and independent narrative questions to the vision reviewer', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-narrative-prompt-'))
  const previousKey = process.env.MOONSHOT_API_KEY
  process.env.MOONSHOT_API_KEY = 'mock-only-narrative-key'
  let calls = 0
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'scene.jpg'), rasterFixture('jpg', 1152, 2048))
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const good = await TEST_IMAGE_QC()
    const rejected = await generateDailyKnowledgeCard(db, card.id, { mediaDir,
      provider: { generate: async () => ({ assetPath: `${userId}/scene.jpg` }) },
      fetchImpl: async (_url, input) => {
        const request = JSON.parse(input.body)
        calls += 1
        const text = request.messages[1].content[0].text
        const schema = request.response_format.json_schema.schema
        const isFinal = schema.required.includes('topicConnectionVisible')
        if (isFinal) {
          assert.ok(schema.required.includes('sharedAdventureVisible'))
          assert.ok(schema.required.includes('topicVisualEvidence'))
          assert.ok(schema.required.includes('adventureVisualEvidence'))
          assert.ok(text.includes(card.topic.title))
          assert.ok(text.includes(card.topic.verifiedFact))
          assert.ok(text.includes(card.characters[0].characterVersion))
          assert.ok(text.includes(card.characters[0].renderRef.sha256))
          assert.match(text, /不得虚构朝向、视线或动作/)
          assert.match(text, /任何未知、无法确定、未看见/)
          assert.equal(request.max_tokens, 900)
        } else assert.equal(request.max_tokens, 512)
        return new Response(JSON.stringify({ model: 'mock-narrative-vision',
          choices: [{ message: { content: JSON.stringify(isFinal ? { ...good, topicConnectionVisible: false,
            topicVisualEvidence: 'Only generic landscape is visible; no topic-specific environmental relationship.' } : good) } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } })
      } })
    assert.equal(rejected.errorCode, 'DAILY_CARD_NARRATIVE_QC_REJECTED')
    assert.equal(rejected.card.imageAssetPath, null)
    assert.equal(calls, 2, 'one background and one final review, with no automatic retry')
  } finally {
    if (previousKey === undefined) delete process.env.MOONSHOT_API_KEY
    else process.env.MOONSHOT_API_KEY = previousKey
    db.close(); fs.rmSync(mediaDir, { recursive: true, force: true })
  }
})

test('missing old approved version and frozen hash changes fail before the background provider', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-old-cast-'))
  let calls = 0
  const provider = { generate: async () => { calls += 1; throw new Error('must not call') } }
  try {
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const oldCustom = [{ id: 'old-custom', source: 'custom', characterVersion: 'old-v1', approvedAssetId: 'missing-old-id' }]
    db.prepare('UPDATE daily_knowledge_cards SET character_snapshot_json = ? WHERE id = ?').run(JSON.stringify(oldCustom), card.id)
    assert.equal((await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider })).errorCode, 'DAILY_CARD_CHARACTER_ASSET_UNAVAILABLE')
    const broken = structuredClone(card.characters)
    broken[0].renderRef.sha256 = '0'.repeat(64)
    db.prepare('UPDATE daily_knowledge_cards SET character_snapshot_json = ? WHERE id = ?').run(JSON.stringify(broken), card.id)
    assert.equal((await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider })).errorCode, 'DAILY_CARD_CHARACTER_HASH_MISMATCH')
    assert.equal(calls, 0)
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('background output cannot copy another owner and a changed saved background never triggers a paid retry', async () => {
  const { db, userId } = fixture()
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-bg-boundary-'))
  let calls = 0
  try {
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, userId, 'scene.jpg'), rasterFixture('jpg', 1152, 2048))
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const provider = { generate: async () => { calls += 1; return { assetPath: `${userId}/scene.jpg` } } }
    const qualityCheck = async ({ phase }) => {
      if (phase === 'composite') throw Object.assign(new Error('keep for retry'), { code: 'DAILY_CARD_QC_REJECTED' })
      return TEST_IMAGE_QC()
    }
    assert.equal((await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider, qualityCheck })).errorCode, 'DAILY_CARD_QC_REJECTED')
    const saved = db.prepare('SELECT background_asset_path FROM daily_knowledge_cards WHERE id = ?').get(card.id)
    fs.writeFileSync(path.join(mediaDir, saved.background_asset_path), rasterFixture('jpg', 576, 1024))
    assert.equal((await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider, qualityCheck })).errorCode, 'DAILY_CARD_BACKGROUND_HASH_MISMATCH')
    assert.equal(calls, 1)
    db.prepare('UPDATE daily_knowledge_cards SET background_asset_path = NULL WHERE id = ?').run(card.id)
    const crossOwner = await generateDailyKnowledgeCard(db, card.id, { mediaDir, provider: { generate: async () => ({ assetPath: 'stranger/private.jpg' }) } })
    assert.equal(crossOwner.errorCode, 'DAILY_CARD_BACKGROUND_OWNER_MISMATCH')
  } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
})

test('英文知识卡按源快照翻译并缓存，provider 失败时保留中文', async () => {
  const { db, userId } = fixture()
  const previousKey = process.env.MOONSHOT_API_KEY
  process.env.MOONSHOT_API_KEY = 'daily-card-test-key'
  try {
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    let calls = 0
    assert.equal(card.topic.copyVersion, 2)
    assert.equal(card.topic.practiceTip, card.topic.safeExamples[0])
    const unavailable = await translateDailyKnowledgeCard(db, userId, card.id, {
      fetchImpl: async () => { throw new Error('temporary provider failure') },
    })
    assert.equal(unavailable.status, 502)
    assert.equal(getDailyKnowledgeCard(db, userId, DATE).topic.title, '为什么吉他有六根弦')
    const fetchImpl = async (_url, options) => {
      calls += 1
      const request = JSON.parse(options.body)
      assert.equal(request.response_format.json_schema.name, 'daily_guitar_knowledge_translation')
      assert.ok(request.response_format.json_schema.schema.required.includes('practiceTip'))
      return new Response(JSON.stringify({
        model: 'kimi-k3-daily-card-test',
        choices: [{ message: { content: JSON.stringify({
          title: 'Why does a guitar have six strings?',
          verifiedFact: 'A guitar usually has six strings.',
          childFriendlyExplanation: 'The six strings are like six singing friends.',
          sourceNote: 'Common guitar textbook knowledge',
          practiceTip: 'Pluck each of the six strings in order.',
          characterNames: card.characters.map((character) => character.templateId === 'pangda' ? 'Pangda' : `Guest ${character.templateId}`),
        }) } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const [first, concurrent] = await Promise.all([
      translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl }),
      translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl }),
    ])
    assert.equal(first.status, 200)
    assert.equal(concurrent.status, 200)
    assert.equal(calls, 1)
    assert.equal(first.body.card.topic.translations.en.title, 'Why does a guitar have six strings?')
    assert.equal(first.body.card.topic.translations.en.practiceTip, 'Pluck each of the six strings in order.')
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
    const cached = await translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl: async () => { throw new Error('must use cache') } })
    assert.equal(cached.body.cached, true)
    assert.equal(cached.body.card.topic.translations.en.language, 'en')

    const frozen = { ...cached.body.card.topic, translations: { en: { ...cached.body.card.topic.translations.en, sourceHash: 'stale-source' } } }
    db.prepare('UPDATE daily_knowledge_cards SET topic_snapshot_json = ? WHERE id = ?').run(JSON.stringify(frozen), card.id)
    const refusedOverwrite = await translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl })
    assert.equal(refusedOverwrite.status, 409)
    assert.equal(refusedOverwrite.body.code, 'DAILY_CARD_TRANSLATION_FROZEN_INVALID')
    assert.equal(calls, 1, 'an existing frozen translation is never regenerated or overwritten')
  } finally {
    if (previousKey === undefined) delete process.env.MOONSHOT_API_KEY
    else process.env.MOONSHOT_API_KEY = previousKey
    db.close()
  }
})

test('new translations require the frozen theme activity; legacy ready English retains its original hash and no invented tip', async () => {
  const { db, userId } = fixture()
  const previousKey = process.env.MOONSHOT_API_KEY
  process.env.MOONSHOT_API_KEY = 'daily-card-test-key'
  try {
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    const english = {
      title: 'Six guitar strings', verifiedFact: 'A guitar usually has six strings.',
      childFriendlyExplanation: 'Six strings are like six singing friends.', sourceNote: 'Guitar basics',
      characterNames: card.characters.map((_, index) => `Character ${index + 1}`),
    }
    let calls = 0
    for (const badTip of [undefined, '', english.verifiedFact, english.childFriendlyExplanation]) {
      const invalid = await translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl: async () => {
        calls += 1
        return new Response(JSON.stringify({ model: 'test', choices: [{ message: { content: JSON.stringify({ ...english, practiceTip: badTip }) } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } })
      } })
      assert.equal(invalid.status, 502)
      assert.equal(invalid.body.code, 'DAILY_CARD_TRANSLATION_INVALID')
    }
    assert.equal(getDailyKnowledgeCard(db, userId, DATE).topic.translations, undefined)

    const legacyTopic = { ...card.topic }
    delete legacyTopic.copyVersion; delete legacyTopic.practiceTip; delete legacyTopic.safeExamples
    const oldSource = {
      title: legacyTopic.title, verifiedFact: legacyTopic.verifiedFact,
      childFriendlyExplanation: legacyTopic.childFriendlyExplanation, sourceNote: legacyTopic.sourceNote ?? '',
      characterNames: card.characters.map((character) => character.name),
    }
    legacyTopic.translations = { en: { ...english, language: 'en', sourceHash: crypto.createHash('sha256').update(JSON.stringify(oldSource)).digest('hex') } }
    const frozenJson = JSON.stringify(legacyTopic)
    db.prepare("UPDATE daily_knowledge_cards SET topic_snapshot_json = ?, status = 'ready' WHERE id = ?").run(frozenJson, card.id)
    const legacy = await translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl: async () => { throw new Error('legacy must stay cached') } })
    assert.equal(legacy.status, 200)
    assert.equal(legacy.body.cached, true)
    assert.equal(legacy.body.card.topic.translations.en.practiceTip, undefined)
    assert.equal(db.prepare('SELECT topic_snapshot_json FROM daily_knowledge_cards WHERE id = ?').get(card.id).topic_snapshot_json, frozenJson)
    assert.equal(calls, 4)

    const newSource = { ...oldSource, copyVersion: 2, practiceTip: card.topic.practiceTip }
    const invalidNewTopic = { ...card.topic, translations: { en: {
      ...english, sourceHash: crypto.createHash('sha256').update(JSON.stringify(newSource)).digest('hex'),
    } } }
    db.prepare('UPDATE daily_knowledge_cards SET topic_snapshot_json = ? WHERE id = ?').run(JSON.stringify(invalidNewTopic), card.id)
    const cannotDowngrade = await translateDailyKnowledgeCard(db, userId, card.id)
    assert.equal(cannotDowngrade.status, 409)
    assert.equal(cannotDowngrade.body.code, 'DAILY_CARD_TRANSLATION_FROZEN_INVALID')
  } finally {
    if (previousKey === undefined) delete process.env.MOONSHOT_API_KEY
    else process.env.MOONSHOT_API_KEY = previousKey
    db.close()
  }
})


test('disabled worker and direct generation preserve queued/stale/failed rows; ready cards and favorites stay readable', async () => {
  const { db, userId } = fixture()
  try {
    const reserved = reserveDailyKnowledgeCard(db, userId, DATE, { topics: TOPICS }).body.card
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
    let calls = 0
    const options = { provider: { generate: async () => { calls++; throw new Error('must not execute') } }, qualityCheck: async () => { calls++; throw new Error('must not execute') } }
    for (const status of ['queued', 'generating', 'failed']) {
      db.prepare("UPDATE daily_knowledge_cards SET status = ?, updated_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(status, reserved.id)
      const before = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(reserved.id)
      assert.deepEqual(await recoverDailyKnowledgeCardGeneration(db, { ...options, staleBefore: '2021-01-01T00:00:00Z' }), [])
      assert.equal((await generateDailyKnowledgeCard(db, reserved.id, { ...options, force: true })).status, 503)
      assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(reserved.id), before)
    }
    db.prepare("UPDATE daily_knowledge_cards SET status = 'ready', image_asset_path = 'old/image.png', image_width = 1152, image_height = 2048 WHERE id = ?").run(reserved.id)
    const ready = await generateDailyKnowledgeCard(db, reserved.id, options)
    assert.equal(ready.status, 'ready'); assert.equal(ready.cached, true)
    assert.equal(getDailyKnowledgeCard(db, userId, DATE).status, 'ready')
    assert.equal(listDailyKnowledgeCards(db, userId)[0].status, 'ready')
    assert.equal(ensureDailyKnowledgeCardMedia(db, reserved.id, userId).path, 'old/image.png')
    db.prepare('UPDATE daily_knowledge_cards SET image_width = 1440, image_height = 2560 WHERE id = ?').run(reserved.id)
    assert.equal(ensureDailyKnowledgeCardMedia(db, reserved.id, userId), null, 'private media must not expose a non-contract final card')
    assert.equal(setDailyKnowledgeCardFavorite(db, userId, reserved.id).body.card.isFavorite, true)
    assert.equal(calls, 0)
    // Invalid/corrupted values never grant execution, even when truthy.
    db.prepare("UPDATE app_config_values SET value = ? WHERE key = 'daily_cards.enabled'").run('"true"')
    assert.equal(dailyKnowledgeCardGenerationAvailability(db, {}).enabled, false)
    assert.equal(dailyKnowledgeCardGenerationAvailability(db, { TINGXIAN_DAILY_CARDS_ENABLED: 'true' }).enabled, true)
    assert.equal(dailyKnowledgeCardGenerationAvailability(db, { TINGXIAN_DAILY_CARDS_ENABLED: 'off' }).enabled, false)
  } finally { db.close() }
})


test('researched v3 sources and native English freeze at reservation, survive catalog changes and need no provider', async () => {
  const { db, userId } = fixture()
  try {
    const topic = structuredClone(GUITAR_KNOWLEDGE_TOPIC_BY_ID['rest-is-music'])
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: [topic], now: '2026-10-16T10:00:00Z' }).body.card
    assert.equal(card.topic.copyVersion, 3)
    assert.equal(card.topic.translations.en.modelVersion, 'reviewed-topic-catalog-v1')
    assert.deepEqual(card.topic.translations.en.characterNames, card.characters.map((character) => character.name))
    const source = {
      title: card.topic.title, verifiedFact: card.topic.verifiedFact, childFriendlyExplanation: card.topic.childFriendlyExplanation,
      sourceNote: card.topic.sourceNote, characterNames: card.characters.map((character) => character.name),
      copyVersion: 3, practiceTip: card.topic.practiceTip, sourceReferences: card.topic.sourceReferences,
    }
    assert.equal(card.topic.translations.en.sourceHash, crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex'))
    const frozen = db.prepare('SELECT topic_snapshot_json FROM daily_knowledge_cards WHERE id = ?').get(card.id).topic_snapshot_json
    topic.sourceReferences[0].title.en = 'Catalog changed later'
    topic.translations.en.title = 'Catalog changed later'
    topic.title = '主题后来修改'
    const replay = reserveDailyKnowledgeCard(db, userId, DATE, { topics: [topic] })
    assert.equal(replay.body.alreadyReserved, true)
    assert.equal(replay.body.card.topic.sourceReferences[0].title.en, 'Rest Duration')
    let calls = 0
    const cached = await translateDailyKnowledgeCard(db, userId, card.id, { fetchImpl: async () => { calls++; throw new Error('must not call') } })
    assert.equal(cached.status, 200)
    assert.equal(cached.body.cached, true)
    assert.equal(calls, 0)
    assert.equal(db.prepare('SELECT topic_snapshot_json FROM daily_knowledge_cards WHERE id = ?').get(card.id).topic_snapshot_json, frozen)
    const changed = structuredClone(card.topic)
    changed.sourceReferences[0].url = 'https://example.com/changed'
    db.prepare('UPDATE daily_knowledge_cards SET topic_snapshot_json = ? WHERE id = ?').run(JSON.stringify(changed), card.id)
    assert.equal((await translateDailyKnowledgeCard(db, userId, card.id)).body.code, 'DAILY_CARD_TRANSLATION_FROZEN_INVALID')
    delete changed.translations
    db.prepare('UPDATE daily_knowledge_cards SET topic_snapshot_json = ? WHERE id = ?').run(JSON.stringify(changed), card.id)
    assert.equal((await translateDailyKnowledgeCard(db, userId, card.id)).body.code, 'DAILY_CARD_TRANSLATION_SOURCE_INVALID')
    assert.equal(calls, 0)
  } finally { db.close() }
})

test('reservation rejects an unverified structured citation instead of freezing unsafe references', () => {
  const { db, userId } = fixture()
  try {
    const topic = structuredClone(GUITAR_KNOWLEDGE_TOPIC_BY_ID['rest-is-music'])
    topic.sourceReferences[0].url = 'javascript:alert(1)'
    assert.throws(() => reserveDailyKnowledgeCard(db, userId, DATE, { topics: [topic] }), { code: 'DAILY_CARD_TOPIC_SOURCES_INVALID' })
    assert.equal(db.prepare('SELECT count(*) AS count FROM daily_knowledge_cards').get().count, 0)
  } finally { db.close() }
})

test('translation rejects an unknown or mismatched frozen source contract before any provider call', async () => {
  const { db, userId } = fixture()
  try {
    const card = reserveDailyKnowledgeCard(db, userId, DATE, { topics: [GUITAR_KNOWLEDGE_TOPIC_BY_ID['rest-is-music']] }).body.card
    for (const mutate of [
      (topic) => { topic.copyVersion = 4 },
      (topic) => { topic.copyVersion = 2 },
      (topic) => { delete topic.copyVersion },
    ]) {
      const topic = structuredClone(card.topic)
      mutate(topic)
      db.prepare('UPDATE daily_knowledge_cards SET topic_snapshot_json = ? WHERE id = ?')
        .run(JSON.stringify(topic), card.id)
      let calls = 0
      const result = await translateDailyKnowledgeCard(db, userId, card.id, {
        fetchImpl: async () => { calls += 1; throw new Error('source contract must fail closed') },
      })
      assert.equal(result.status, 409)
      assert.equal(result.body.code, 'DAILY_CARD_TRANSLATION_SOURCE_INVALID')
      assert.equal(calls, 0)
    }
  } finally { db.close() }
})
