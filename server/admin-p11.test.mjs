/**
 * P8/P11 服务端测试(计划 §15 管理后台新栏目端点 + 老师只读三端点):
 * - 六默认库读取、toggle 幂等+审计;
 * - 自定义角色任务列表 status/userId 过滤与失败重试(幂等键重放);
 * - 卡牌目录与宝箱奖池:版本+审计、并发版本冲突 409;
 * - 非 admin 一律 403;
 * - teacher 只读三端点(characters/daily-knowledge-cards/collection)师生关系 403/404。
 *
 * 注:adminP11Routes 的正式挂载由主会话在 app.mjs 完成;这里用与 app.mjs 相同的
 * :param 编译规则在 createApp 之前预挂,保证测试覆盖端点本身契约。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { DEFAULT_CHARACTER_TEMPLATES } from './characters.mjs'
import { CHEST_V2_CARD_POOL } from './chests.mjs'
import { GUITAR_KNOWLEDGE_TOPICS, activeTopics } from './guitar-knowledge-topics.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { ensureDailyKnowledgeCardSchema, listDailyKnowledgeTopics, reserveDailyKnowledgeCard } from './daily-knowledge-cards.mjs'
import { sendJson } from './http.mjs'
import { adminP11Routes, enabledDefaultCharacterTemplates, ensureAdminP11Schema } from './routes-admin-p11.mjs'
import { seedAccounts } from './seed.mjs'

/* ── 与 app.mjs 相同的 :param 路径编译(测试内预挂用) ── */
function compilePath(path) {
  const names = []
  const pattern = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      names.push(segment.slice(1))
      return '([^/]+)'
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { regex: new RegExp(`^${pattern}$`), names }
}

async function startServer({ provider, qualityCheck } = {}) {
  const db = openDatabase(':memory:')
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  seedAccounts(db)
  const fallback = createApp({ db, dailyKnowledgeCardProvider: provider, dailyKnowledgeCardQualityCheck: qualityCheck })
  const p11 = adminP11Routes.map((route) => ({ ...route, ...compilePath(route.path) }))
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    for (const route of p11) {
      if (route.method !== req.method) continue
      const match = route.regex.exec(url.pathname)
      if (!match) continue
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
      try {
        await route.handler(db, req, res, url, params, {
          dailyKnowledgeCardProvider: provider,
          dailyKnowledgeCardQualityCheck: qualityCheck,
        })
      } catch (error) {
        sendJson(res, error.status ?? 500, { error: error.status ? error.message : '服务器开小差了，请稍后再试' })
      }
      return
    }
    return fallback(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function call(base, method, path_, cookie, body, key) {
  return fetch(`${base}${path_}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function login(base, username, password) {
  const res = await call(base, 'POST', '/api/v1/auth/login', null, { username, password })
  assert.equal(res.status, 200, `${username} 登录失败`)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

function userId(db, username) {
  return db.prepare('SELECT id FROM users WHERE username = ?').get(username).id
}

function auditCount(db, action) {
  return db.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?').get(action).n
}

/** 给 test 建一个自定义角色并确认提示词,产生一条 kind=character-base 生成任务。 */
async function createCustomCharacterTask(base, learner) {
  const draft = await call(base, 'POST', '/api/v1/characters/draft', learner, {
    name: '小弦', speciesOrType: '小松鼠', personality: '认真', clothing: '蓝色背带裤',
    colorPalette: ['#8B5E3C'], favoriteElements: ['木吉他'],
  }, crypto.randomUUID())
  assert.equal(draft.status, 201)
  const characterId = (await draft.json()).character.id
  const confirmed = await call(base, 'POST', `/api/v1/characters/${characterId}/confirm-generation`, learner, {}, crypto.randomUUID())
  assert.equal(confirmed.status, 200)
  return (await confirmed.json()).taskId
}

test('六默认库读取:六个模板齐全(名称/性格/素材版本/提示词/启用),非 admin 403', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const res = await call(base, 'GET', '/api/v1/admin/characters/defaults', admin)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.templates.length, DEFAULT_CHARACTER_TEMPLATES.length)
    const pangda = data.templates.find((t) => t.templateId === 'pangda')
    assert.equal(pangda.name, '胖哒')
    assert.equal(pangda.personality, '暖心鼓励队长')
    assert.equal(pangda.assetVersion, 'v1')
    assert.ok(pangda.prompt.includes('胖哒'), '提示词原文下发')
    assert.equal(pangda.enabled, true)
    assert.equal(pangda.isProtagonistDefault, true)

    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/admin/characters/defaults', learner)).status, 403)
    const teacher = await login(base, 'laoshi', 'laoshi')
    assert.equal((await call(base, 'GET', '/api/v1/admin/characters/defaults', teacher)).status, 403)
  } finally { server.close() }
})

test('默认角色 toggle:幂等(同值 unchanged)+ 审计;未知模板 404;参数非法 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const off = await call(base, 'POST', '/api/v1/admin/characters/defaults/momo/toggle', admin, { enabled: false })
    assert.equal(off.status, 200)
    assert.equal((await off.json()).template.enabled, false)

    const again = await call(base, 'POST', '/api/v1/admin/characters/defaults/momo/toggle', admin, { enabled: false })
    assert.equal((await again.json()).unchanged, true)
    assert.equal(auditCount(db, 'admin.character-default-toggle'), 1, '同值幂等不重复写审计')

    const on = await call(base, 'POST', '/api/v1/admin/characters/defaults/momo/toggle', admin, { enabled: true })
    assert.equal((await on.json()).template.enabled, true)
    assert.equal(auditCount(db, 'admin.character-default-toggle'), 2)
    const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'admin.character-default-toggle' ORDER BY created_at").all()
    assert.deepEqual(JSON.parse(audit[0].payload_json), { templateId: 'momo', from: true, to: false })

    assert.equal((await call(base, 'POST', '/api/v1/admin/characters/defaults/nope/toggle', admin, { enabled: true })).status, 404)
    assert.equal((await call(base, 'POST', '/api/v1/admin/characters/defaults/momo/toggle', admin, { enabled: 'yes' })).status, 400)
  } finally { server.close() }
})

test('自定义角色任务:列表含用户/名称/版本/状态/promptHash;status 过滤;失败重试幂等+审计', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    const taskId = await createCustomCharacterTask(base, learner)

    const list = await (await call(base, 'GET', '/api/v1/admin/characters/tasks', admin)).json()
    const task = list.tasks.find((row) => row.id === taskId)
    assert.ok(task, '任务进列表')
    assert.equal(task.username, 'test')
    assert.equal(task.characterName, '小弦')
    assert.equal(task.characterVersion, 'v1')
    assert.equal(task.status, 'queued')
    assert.ok(task.promptHash, '带 promptHash')

    const queuedOnly = await (await call(base, 'GET', '/api/v1/admin/characters/tasks?status=queued', admin)).json()
    assert.ok(queuedOnly.tasks.some((row) => row.id === taskId))
    const failedOnly = await (await call(base, 'GET', '/api/v1/admin/characters/tasks?status=failed', admin)).json()
    assert.ok(!failedOnly.tasks.some((row) => row.id === taskId))
    const byUser = await (await call(base, 'GET', `/api/v1/admin/characters/tasks?userId=${userId(db, 'test')}`, admin)).json()
    assert.ok(byUser.tasks.some((row) => row.id === taskId))

    /* 未失败不可重试 */
    assert.equal((await call(base, 'POST', `/api/v1/admin/characters/tasks/${taskId}/retry`, admin, {}, crypto.randomUUID())).status, 409)

    /* 落 failed 后重试:pending、retryCount+1、审计;同键重放不重复累加 */
    db.prepare("UPDATE generated_assets SET status = 'failed', error_code = 'GENERATION_FAILED', error_message = '额度不足' WHERE id = ?").run(taskId)
    const failedList = await (await call(base, 'GET', '/api/v1/admin/characters/tasks?status=failed', admin)).json()
    assert.equal(failedList.tasks.find((row) => row.id === taskId).errorMessage, '额度不足')

    const key = crypto.randomUUID()
    const retried = await call(base, 'POST', `/api/v1/admin/characters/tasks/${taskId}/retry`, admin, {}, key)
    assert.equal(retried.status, 200)
    assert.deepEqual((await retried.json()).task, { id: taskId, status: 'pending', retryCount: 1 })
    const replay = await call(base, 'POST', `/api/v1/admin/characters/tasks/${taskId}/retry`, admin, {}, key)
    assert.equal((await replay.json()).task.retryCount, 1, '幂等键重放返回首次结果')
    assert.equal(db.prepare('SELECT retry_count FROM generated_assets WHERE id = ?').get(taskId).retry_count, 1)
    assert.equal(auditCount(db, 'admin.character-task-retry'), 1)

    assert.equal((await call(base, 'POST', `/api/v1/admin/characters/tasks/${crypto.randomUUID()}/retry`, admin, {}, crypto.randomUUID())).status, 404)
  } finally { server.close() }
})

test('每日知识主题:持久开关与审计;拒绝未登录/学员/教师且不修改默认知识数据', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    const path = '/api/v1/admin/daily-knowledge-topics'
    const list = await (await call(base, 'GET', path, admin)).json()
    const target = list.topics.find((topic) => topic.id === 'why-six-strings')
    assert.equal(target.active, true)
    assert.equal(target.reviewStatus, 'approved')
    assert.ok(target.sourceNote)
    assert.equal(target.sourceReferences, undefined, 'unresearched categories never claim concrete citations')
    const researched = list.topics.find((topic) => topic.id === 'rest-is-music')
    assert.equal(researched.sourceReferences.length, 2)
    assert.equal(researched.sourceReferences[0].url, 'https://www.musictheory.net/lessons/13')
    assert.equal(researched.translations.en.title, 'Rests: sound stops, the beat continues')
    const same = await (await call(base, 'POST', `${path}/${researched.id}/toggle`, admin, { active: true })).json()
    assert.equal(same.unchanged, true)
    assert.deepEqual(same.topic.sourceReferences, researched.sourceReferences)
    assert.deepEqual(same.topic.translations, researched.translations)
    assert.equal((await call(base, 'GET', path)).status, 401)
    assert.equal((await call(base, 'GET', path, learner)).status, 403)
    assert.equal((await call(base, 'POST', `${path}/${target.id}/toggle`, learner, { active: false })).status, 403)

    const teacher = await login(base, 'laoshi', 'laoshi')
    assert.equal((await call(base, 'GET', path, teacher)).status, 403)
    assert.equal((await call(base, 'POST', `${path}/${target.id}/toggle`, teacher, { active: false })).status, 403)

    const off = await call(base, 'POST', `${path}/${target.id}/toggle`, admin, { active: false })
    assert.equal(off.status, 200)
    assert.equal((await off.json()).topic.active, false)
    assert.equal(listDailyKnowledgeTopics(db).find((topic) => topic.id === target.id).dailyCardActive, false)
    assert.ok(activeTopics().some((topic) => topic.id === target.id), '后台覆盖不修改默认知识数据')
    assert.equal(auditCount(db, 'admin.daily-knowledge-topic-toggle'), 1)
    const again = await call(base, 'POST', `${path}/${target.id}/toggle`, admin, { active: false })
    assert.equal((await again.json()).unchanged, true)
    assert.equal(auditCount(db, 'admin.daily-knowledge-topic-toggle'), 1)
    assert.equal((await call(base, 'POST', `${path}/${target.id}/toggle`, admin, { active: 'false' })).status, 400)
    assert.equal((await call(base, 'POST', `${path}/unknown/toggle`, admin, { active: false })).status, 404)
    const on = await call(base, 'POST', `${path}/${target.id}/toggle`, admin, { active: true })
    assert.equal((await on.json()).topic.active, true)
  } finally { server.close() }
})

test('每日知识卡任务:管理员筛选/失败重试保留快照与幂等;非管理员拒绝', async () => {
  const provider = { generate: async () => { throw Object.assign(new Error('测试供应商暂不可用'), { code: 'TEST_CARD_PROVIDER_DOWN' }) } }
  const { db, server, base } = await startServer({ provider })
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    const teacher = await login(base, 'laoshi', 'laoshi')
    const learnerId = userId(db, 'test')
    ensureDailyKnowledgeCardSchema(db)
    const topic = listDailyKnowledgeTopics(db).find((item) => item.id === 'rest-is-music')
    assert.ok(topic)
    const completionId = crypto.randomUUID()
    const checkinId = crypto.randomUUID()
    const sessionId = crypto.randomUUID()
    const created = nowIso()
    db.prepare(`INSERT INTO practice_completions(id, user_id, started_at, completed_at, seconds, source,
      practice_timezone, card_timezone, card_date, created_at)
      VALUES(?, ?, '2026-10-14T04:00:00Z', '2026-10-14T04:05:00Z', 300, 'timer', 'Asia/Shanghai', 'Asia/Shanghai', '2026-10-14', ?)`)
      .run(completionId, learnerId, created)
    db.prepare('INSERT INTO practice_completion_refs(user_id, client_ref, completion_id) VALUES(?, ?, ?)').run(learnerId, completionId, completionId)
    db.prepare(`INSERT INTO practice_sessions(id, user_id, started_at, ended_at, seconds, source, timezone, created_at, completion_id)
      VALUES(?, ?, '2026-10-14T04:00:00Z', '2026-10-14T04:05:00Z', 300, 'timer', 'Asia/Shanghai', ?, ?)`)
      .run(sessionId, learnerId, created, completionId)
    db.prepare(`INSERT INTO checkins(id, user_id, date, source, minutes, created_at, practice_completion_ref)
      VALUES(?, ?, '2026-10-14', 'timer', 5, ?, ?)`)
      .run(checkinId, learnerId, created, completionId)
    const reserved = reserveDailyKnowledgeCard(db, learnerId, '2026-10-14', { topics: [topic] })
    assert.equal(reserved.status, 201)
    const cardId = reserved.body.card.id
    db.prepare("UPDATE daily_knowledge_cards SET status='failed' WHERE id=?").run(cardId)

    const path = '/api/v1/admin/daily-knowledge-cards'
    const list = await (await call(base, 'GET', `${path}?status=failed&userId=${learnerId}&date=2026-10-14&topicId=${topic.id}`, admin)).json()
    assert.deepEqual(list.statuses, ['queued', 'generating', 'ready', 'failed'])
    assert.equal(list.tasks.length, 1)
    assert.equal(list.tasks[0].id, cardId)
    assert.equal(list.tasks[0].topicId, topic.id)
    assert.deepEqual(list.tasks[0].topic.sourceReferences, reserved.body.card.topic.sourceReferences)
    assert.equal(list.tasks[0].topic.translations.en.sourceHash, reserved.body.card.topic.translations.en.sourceHash)
    assert.equal(list.tasks[0].imageReady, false)
    db.prepare("UPDATE daily_knowledge_cards SET status = 'ready', image_asset_path = 'test/non-contract.png', image_width = 1440, image_height = 2560 WHERE id = ?").run(cardId)
    const nonContract = await (await call(base, 'GET', `${path}?userId=${learnerId}`, admin)).json()
    assert.equal(nonContract.tasks[0].imageReady, false, 'admin must not represent a non-1152×2048 row as publishable artwork')
    db.prepare("UPDATE daily_knowledge_cards SET status = 'failed', image_asset_path = NULL, image_width = NULL, image_height = NULL WHERE id = ?").run(cardId)
    assert.equal((await call(base, 'GET', path)).status, 401)
    assert.equal((await call(base, 'GET', path, learner)).status, 403)
    assert.equal((await call(base, 'GET', path, teacher)).status, 403)
    assert.equal((await call(base, 'GET', `${path}?status=unknown`, admin)).status, 400)

    const key = crypto.randomUUID()
    const original = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId)
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': false } })
    const disabled = await call(base, 'POST', `${path}/${cardId}/retry`, admin, {}, key)
    assert.equal(disabled.status, 503)
    assert.equal((await disabled.json()).errorCode, 'DAILY_CARD_GENERATION_NOT_OPEN')
    assert.deepEqual(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId), original)
    assert.equal(auditCount(db, 'admin.daily-knowledge-card-retry'), 0)
    const closedList = await (await call(base, 'GET', `${path}?userId=${learnerId}`, admin)).json()
    assert.equal(closedList.tasks[0].generationAvailability.enabled, false)
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
    const retry = await call(base, 'POST', `${path}/${cardId}/retry`, admin, {}, key)
    assert.equal(retry.status, 502)
    const retryBody = await retry.json()
    assert.equal(retryBody.task.status, 'failed')
    assert.equal(retryBody.task.retryCount, 1)
    assert.equal(retryBody.task.topicId, topic.id)
    assert.equal(retryBody.errorCode, 'TEST_CARD_PROVIDER_DOWN')
    const replay = await call(base, 'POST', `${path}/${cardId}/retry`, admin, {}, key)
    assert.equal(replay.status, 502)
    assert.equal((await replay.json()).task.retryCount, 1)
    assert.equal(auditCount(db, 'admin.daily-knowledge-card-retry'), 1)
    assert.equal((await call(base, 'POST', `${path}/${cardId}/retry`, admin, {}, crypto.randomUUID())).status, 502)
    assert.equal((await call(base, 'POST', `${path}/missing/retry`, admin, {}, crypto.randomUUID())).status, 404)
  } finally { server.close() }
})

test('卡牌目录:漫画池退役;补偿配置版本+审计;旧卡不能重新启用', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const before = await (await call(base, 'GET', '/api/v1/admin/collection/catalog', admin)).json()
    assert.equal(before.catalog.revision, 0)
    assert.deepEqual(CHEST_V2_CARD_POOL, [])
    assert.ok(Object.isFrozen(CHEST_V2_CARD_POOL))
    assert.deepEqual(before.catalog.cards, [])
    assert.equal(before.catalog.rarityDuplicatePoints.common, 10)
    assert.ok(!before.catalog.types.includes('comic'))
    assert.deepEqual(before.catalog.rarities, ['common', 'rare', 'special', 'legendary'])

    const updated = await call(base, 'POST', '/api/v1/admin/collection/catalog', admin, {
      expectedRevision: 0,
      rarityDuplicatePoints: { common: 15 },
    })
    assert.equal(updated.status, 200)
    assert.equal((await updated.json()).revision, 1)
    const after = await (await call(base, 'GET', '/api/v1/admin/collection/catalog', admin)).json()
    assert.equal(after.catalog.revision, 1)
    assert.equal(after.catalog.rarityDuplicatePoints.common, 15)
    assert.deepEqual(after.catalog.cards, [])
    assert.equal(after.catalog.rarityDuplicatePoints.rare, before.catalog.rarityDuplicatePoints.rare, '未改稀有度保持默认')
    assert.equal(auditCount(db, 'admin.collection-catalog-update'), 1)
    const audit = JSON.parse(db.prepare("SELECT payload_json FROM audit_logs WHERE action = 'admin.collection-catalog-update'").get().payload_json)
    assert.equal(audit.revision, 1)
    assert.deepEqual(audit.changes, { rarityDuplicatePoints: { common: 15 } })

    /* 并发版本冲突:旧版本号再提交 → 409 + currentRevision */
    const conflict = await call(base, 'POST', '/api/v1/admin/collection/catalog', admin, {
      expectedRevision: 0,
      rarityDuplicatePoints: { common: 20 },
    })
    assert.equal(conflict.status, 409)
    assert.equal((await conflict.json()).currentRevision, 1)
    assert.equal(auditCount(db, 'admin.collection-catalog-update'), 1, '冲突不写审计')

    for (const sourceId of ['chest-card-pick-star', 'chest-card-note-buddy', 'chest-card-golden-egg', 'chest-card-rainbow-string']) {
      assert.equal((await call(base, 'POST', '/api/v1/admin/collection/catalog', admin, {
        expectedRevision: 1, cards: [{ sourceId, enabled: true }],
      })).status, 400, `旧卡 ${sourceId} 不可重新启用`)
    }
    assert.equal((await call(base, 'POST', '/api/v1/admin/collection/catalog', admin, {
      expectedRevision: 1, cards: [{ sourceId: 'no-such-card', enabled: true }],
    })).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/collection/catalog', admin, {
      expectedRevision: 1, rarityDuplicatePoints: { common: -1 },
    })).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/collection/catalog', admin, { expectedRevision: 1 })).status, 400)
    assert.equal(auditCount(db, 'admin.collection-catalog-update'), 1, '非法输入不写审计')
    const unchanged = await (await call(base, 'GET', '/api/v1/admin/collection/catalog', admin)).json()
    assert.equal(unchanged.catalog.revision, 1)
    assert.deepEqual(unchanged.catalog.cards, [])

    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/admin/collection/catalog', learner)).status, 403)
  } finally { server.close() }
})

test('宝箱奖池:读取概率/重复规则/每日上限;更新版本+审计;409 冲突;权重合计校验', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')

    const before = await (await call(base, 'GET', '/api/v1/admin/chests/pool', admin)).json()
    assert.equal(before.pool.revision, 0)
    assert.ok(before.pool.pointsTiers.length >= 3, '积分档下发')
    const totalProbability = [...before.pool.pointsTiers, ...before.pool.itemTiers].reduce((sum, t) => sum + t.probability, 0)
    assert.ok(Math.abs(totalProbability - 1) < 1e-9, '主奖概率归一')
    assert.equal(before.pool.eggs.chance, 10)
    assert.equal(before.pool.eggs.probability, 0.1)
    assert.equal(before.pool.eggs.pool.length, 3)
    assert.deepEqual(before.pool.cards.rarityWeights, { common: 70, rare: 25, special: 5 })
    assert.equal(before.pool.cards.pool.length, CHEST_V2_CARD_POOL.length)
    assert.equal(before.pool.duplicateRules.itemDuplicatePoints, 30)
    assert.equal(before.pool.duplicateRules.eggDuplicatePoints, 15)
    assert.equal(before.pool.duplicateRules.cardDuplicatePointsByRarity.legendary, 80)
    assert.deepEqual(before.pool.dailyLimit.chestsPerUserPerDay, 1)
    assert.equal(before.pool.dailyLimit.configurable, false, '每日上限是资格表硬规则,不可配置')

    const updated = await call(base, 'POST', '/api/v1/admin/chests/pool', admin, {
      expectedRevision: 0,
      config: { eggChance: 20, eggDuplicatePoints: 18, cardRarityWeights: { common: 60, rare: 30, special: 10 } },
    })
    assert.equal(updated.status, 200)
    const after = await (await call(base, 'GET', '/api/v1/admin/chests/pool', admin)).json()
    assert.equal(after.pool.revision, 1)
    assert.equal(after.pool.eggs.chance, 20)
    assert.equal(after.pool.eggs.duplicatePoints, 18)
    assert.deepEqual(after.pool.cards.rarityWeights, { common: 60, rare: 30, special: 10 })
    assert.equal(after.pool.duplicateRules.itemDuplicatePoints, 30, '未改字段保持默认')
    assert.equal(auditCount(db, 'admin.chest-pool-update'), 1)

    const conflict = await call(base, 'POST', '/api/v1/admin/chests/pool', admin, { expectedRevision: 0, config: { eggChance: 5 } })
    assert.equal(conflict.status, 409)
    assert.equal((await conflict.json()).currentRevision, 1)

    const badWeights = await call(base, 'POST', '/api/v1/admin/chests/pool', admin, {
      expectedRevision: 1, config: { cardRarityWeights: { common: 60, rare: 30, special: 5 } },
    })
    assert.equal(badWeights.status, 400)
    assert.match((await badWeights.json()).error, /合计 100/)
    assert.equal((await call(base, 'POST', '/api/v1/admin/chests/pool', admin, { expectedRevision: 1, config: { eggChance: 101 } })).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/chests/pool', admin, { expectedRevision: 1 })).status, 400)

    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/admin/chests/pool', learner)).status, 403)
  } finally { server.close() }
})

test('老师只读三端点:被授权学员 200 且只含本人数据;无关系 404+审计;学员 403', async () => {
  const { db, server, base } = await startServer()
  try {
    const teacher = await login(base, 'laoshi', 'laoshi')
    const learner = await login(base, 'test', 'test')
    const testId = userId(db, 'test')
    ensureDailyKnowledgeCardSchema(db)
    const cardId = crypto.randomUUID()
    const topic = structuredClone(GUITAR_KNOWLEDGE_TOPICS.find((item) => item.id === 'rest-is-music'))
    topic.sourceReferences[0].url = 'https://example.com/frozen-teacher-source'
    const now = nowIso()
    db.prepare(`INSERT INTO daily_knowledge_cards(
      id, user_id, card_date, topic_id, topic_snapshot_json, character_snapshot_json,
      status, created_at, updated_at
    ) VALUES(?, ?, ?, ?, ?, '[]', 'ready', ?, ?)`)
      .run(cardId, testId, '2026-03-10', topic.id, JSON.stringify(topic), now, now)

    /* characters:种子默认角色(含水晶王子) + 花名册 */
    const characters = await call(base, 'GET', `/api/v1/teacher/students/${testId}/characters`, teacher)
    assert.equal(characters.status, 200)
    const charactersBody = await characters.json()
    assert.equal(charactersBody.characters.length, 6)
    assert.equal(charactersBody.roster.activeProtagonistId, `${testId}|default|pangda`)
    assert.ok(charactersBody.characters.every((c) => c.userId === testId), '只含该学员角色')

    /* 每日知识卡:含刚解锁的 9:16 卡片 */
    const cards = await call(base, 'GET', `/api/v1/teacher/students/${testId}/daily-knowledge-cards`, teacher)
    assert.equal(cards.status, 200)
    const cardsBody = await cards.json()
    assert.ok(cardsBody.cards.some((c) => c.id === cardId))
    assert.equal(cardsBody.cards.find((c) => c.id === cardId).topic.sourceReferences[0].url, 'https://example.com/frozen-teacher-source')
    assert.ok(cardsBody.cards.every((c) => c.userId === testId))

    /* collection:空册也如实返回分组与统计 */
    const collection = await call(base, 'GET', `/api/v1/teacher/students/${testId}/collection`, teacher)
    assert.equal(collection.status, 200)
    const collectionBody = await collection.json()
    assert.equal(collectionBody.stats.total, 0)
    assert.ok(Array.isArray(collectionBody.groups.knowledge), '合法空类型分组也返回')
    assert.ok(!Object.hasOwn(collectionBody.groups, 'comic'), '漫画分组已退役')

    /* 无关系学员:404 防枚举 + teacher.authz-denied 审计 */
    const outsider = await call(base, 'POST', '/api/v1/auth/register', null, { username: 'wairen2', password: 'secret66', displayName: '外人' })
    const outsiderId = (await outsider.json()).user.id
    for (const suffix of ['characters', 'daily-knowledge-cards', 'collection']) {
      const denied = await call(base, 'GET', `/api/v1/teacher/students/${outsiderId}/${suffix}`, teacher)
      assert.equal(denied.status, 404, suffix)
      assert.equal((await denied.json()).error, '学员不存在')
    }
    const deniedAudits = db.prepare("SELECT * FROM audit_logs WHERE action = 'teacher.authz-denied'").all()
    assert.equal(deniedAudits.length, 3)
    assert.ok(deniedAudits.every((row) => row.target_user_id === outsiderId))

    /* 不存在的学员:同样 404,但不记越权审计(无可越对象) */
    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${crypto.randomUUID()}/characters`, teacher)).status, 404)
    assert.equal(auditCount(db, 'teacher.authz-denied'), 3)

    /* 学员/未登录:403 / 401;三端点只读(POST 不存在) */
    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${testId}/characters`, learner)).status, 403)
    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${testId}/daily-knowledge-cards`, null)).status, 401)
    assert.equal((await call(base, 'POST', `/api/v1/teacher/students/${testId}/collection`, teacher, {})).status, 404)
  } finally { server.close() }
})

test('admin 也可读老师只读三端点(不受师生关系限制)', async () => {
  const { db, server, base } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const testId = userId(db, 'test')
    for (const suffix of ['characters', 'daily-knowledge-cards', 'collection']) {
      const res = await call(base, 'GET', `/api/v1/teacher/students/${testId}/${suffix}`, admin)
      assert.equal(res.status, 200, suffix)
    }
  } finally { server.close() }
})

test('ensureAdminP11Schema 幂等:重复调用不报错,默认配置为空覆盖', async () => {
  const db = openDatabase(':memory:')
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  try {
    ensureAdminP11Schema(db)
    ensureAdminP11Schema(db)
    assert.equal(enabledDefaultCharacterTemplates(db).length, DEFAULT_CHARACTER_TEMPLATES.length)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_p11_configs').get().n, 0)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'admin_p11_topic_states'").get().n, 0, '不再创建旧漫画主题表')
  } finally { db.close() }
})
