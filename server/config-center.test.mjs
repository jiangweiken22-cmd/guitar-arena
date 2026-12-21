/**
 * P3 配置中心测试(规格 §4/§7 门禁:「UI 保存会影响真实业务,环境覆盖明确」):
 * - 视图:默认值/来源/可编辑;未登录 401、非 admin 403;
 * - 发布:unknown 字段 422、越界 422、env 强制字段 422、版本冲突 409、no-store 头;
 * - 密钥:只回脱敏视图、历史与响应绝无明文、null 删除回落;
 * - 历史与回滚:非密钥逐版本可见,回滚恢复旧值且版本前进;
 * - 真实消费:注册开关/默认目标/生成额度(旧端点兼容)/媒体上限(capabilities)/宝箱奖池/保留期;
 * - 环境覆盖:env 强制值生效且后台拒改;
 * - 旧 generation_limits 自定义值一次性迁移。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { getConfigRevision, getEffectiveValue, getSecretValue, publishConfigChanges } from './config-center.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { getGenerationLimits } from './generation.mjs'
import { kimiConfig } from './kimi.mjs'
import { getChestPool, rollChestReward } from './routes-rewards.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db, dbPath: ':memory:' }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function insertUser(db, { username, password, roles }) {
  const now = nowIso()
  const id = crypto.randomUUID()
  const mirror = roles.includes('admin') ? 'admin' : roles.includes('teacher') ? 'teacher' : 'student'
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, hashPassword(password), username, mirror, 'active', now, now)
  for (const role of roles) db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
  if (roles.includes('learner')) {
    db.prepare('INSERT OR IGNORE INTO learner_profiles(user_id, daily_goal_minutes, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, NULL, ?, ?)')
      .run(id, 30, 'Asia/Shanghai', now, now)
  }
  return id
}

async function login(base, username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200)
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
  /* P4c:登录后顺手完成重认证,敏感管理操作测试不再各自补一次 */
  const reauth = await fetch(`${base}/api/v1/auth/reauth`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ password }),
  })
  assert.equal(reauth.status, 200)
  return cookie
}

function call(base, method, path, cookie, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function adminFixture(base, db) {
  insertUser(db, { username: 'admin', password: 'admin666', roles: ['admin'] })
  return login(base, 'admin', 'admin666')
}

function fieldOf(view, key) {
  for (const group of view.groups) {
    const found = group.fields.find((field) => field.key === key)
    if (found) return found
  }
  throw new Error(`字段不存在:${key}`)
}

test('配置视图:默认来源 default、未登录 401、学员 403、响应 no-store', async () => {
  const { db, server, base } = await startServer()
  try {
    assert.equal((await call(base, 'GET', '/api/v1/admin/config')).status, 401)
    insertUser(db, { username: 'kid', password: 'kid6666', roles: ['learner'] })
    const kidCookie = await login(base, 'kid', 'kid6666')
    assert.equal((await call(base, 'GET', '/api/v1/admin/config', kidCookie)).status, 403)

    const cookie = await adminFixture(base, db)
    const res = await call(base, 'GET', '/api/v1/admin/config', cookie)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const view = await res.json()
    assert.equal(view.revision, 0)
    assert.deepEqual(view.groups.map((group) => group.id), ['basic', 'kimi', 'minimax', 'ai', 'media', 'rewards', 'daily_cards'])
    const gate = fieldOf(view, 'daily_cards.enabled')
    assert.deepEqual({ value: gate.value, source: gate.source, editable: gate.editable }, { value: false, source: 'default', editable: true })
    assert.equal(gate.labelEn, 'Enable daily card generation')
    assert.equal(view.groups.find((group) => group.id === 'daily_cards').labelEn, 'Daily knowledge cards')
    const goal = fieldOf(view, 'basic.defaultDailyGoalMinutes')
    assert.deepEqual({ value: goal.value, source: goal.source, editable: goal.editable }, { value: 30, source: 'default', editable: true })
    const retention = fieldOf(view, 'media.retentionDays')
    assert.equal(retention.value, 7)
    const key = fieldOf(view, 'kimi.apiKey')
    assert.equal(key.configured, false)
    assert.equal(key.source, 'none')
  } finally {
    server.close()
    db.close()
  }
})

test('发布:生效并升版本;未知字段/越界 422;版本冲突 409;表单错误按字段返回', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)

    /* 未知字段与越界 */
    let res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 0, changes: { 'ai.noSuchField': 1 } })
    assert.equal(res.status, 422)
    assert.match((await res.json()).errors['ai.noSuchField'], /未知配置字段/)
    res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 0, changes: { 'ai.dailyMaxTasks': 9999 } })
    assert.equal(res.status, 422)
    assert.match((await res.json()).errors['ai.dailyMaxTasks'], /1-500/)

    /* 版本冲突 */
    res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 7, changes: { 'ai.dailyMaxTasks': 40 } })
    assert.equal(res.status, 409)
    assert.equal((await res.json()).currentRevision, 0)

    /* 正常发布 → 有效值与来源 */
    res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 0, changes: { 'ai.dailyMaxTasks': 40, 'media.retentionDays': 10 } })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.revision, 1)
    assert.deepEqual(body.applied.sort(), ['ai.dailyMaxTasks', 'media.retentionDays'])
    assert.equal(fieldOf(body.config, 'ai.dailyMaxTasks').value, 40)
    assert.equal(fieldOf(body.config, 'ai.dailyMaxTasks').source, 'published')
    assert.ok(fieldOf(body.config, 'ai.dailyMaxTasks').updatedAt)
    /* 真实消费:生成额度读取同一有效值 */
    assert.equal(getGenerationLimits(db).dailyMaxTasks, 40)
    assert.equal(getEffectiveValue(db, 'media.retentionDays'), 10)

    /* validate 端点不落库 */
    res = await call(base, 'POST', '/api/v1/admin/config/validate', cookie, { changes: { 'ai.dailyMaxTasks': 45 } })
    assert.equal((await res.json()).ok, true)
    assert.equal(getGenerationLimits(db).dailyMaxTasks, 40)
  } finally {
    server.close()
    db.close()
  }
})

test('密钥:发布只存密文、视图脱敏、历史不含密钥、明文不出现在任何响应', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    const secret = 'sk-test-aaaabbbbccccddddeeee'

    const res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 0, changes: { 'kimi.apiKey': secret } })
    assert.equal(res.status, 200)
    const raw = await res.text()
    assert.ok(!raw.includes(secret), '发布响应不得包含密钥明文')
    const view = JSON.parse(raw).config
    const key = fieldOf(view, 'kimi.apiKey')
    assert.equal(key.configured, true)
    assert.equal(key.source, 'published')
    assert.equal(key.masked, '…eeee')

    /* 历史不含密钥字段 */
    const historyRes = await call(base, 'GET', '/api/v1/admin/config/history', cookie)
    const history = await historyRes.json()
    assert.ok(!JSON.stringify(history).includes(secret))
    assert.ok(!history.history.some((row) => row.key === 'kimi.apiKey'))

    /* 真实消费:kimiConfig 读取后台 Key 与模型 */
    const config = kimiConfig(process.env, db)
    assert.equal(config.apiKey, secret)
    assert.equal(config.model, 'kimi-k3')
    assert.equal(config.timeoutMs, 120000)

    /* null 删除 → 回落未配置 */
    const current = getConfigRevision(db)
    const del = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: current, changes: { 'kimi.apiKey': null } })
    assert.equal(del.status, 200)
    assert.equal(fieldOf((await del.json()).config, 'kimi.apiKey').configured, false)
    assert.equal(kimiConfig(process.env, db).apiKey, '')
  } finally {
    server.close()
    db.close()
  }
})

test('MiniMax 配置:Key 只回配置状态与来源;损坏密文按不可用展示且不泄露', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    const secret = 'minimax-secret-aaaabbbbcccc'
    const published = await call(base, 'PATCH', '/api/v1/admin/config', cookie, {
      expectedRevision: 0,
      changes: {
        'minimax.apiKey': secret,
        'minimax.imageModel': 'image-01-live',
        'minimax.speechModel': 'speech-2.8-hd',
        'minimax.baseUrl': 'https://images.example.test',
      },
    })
    assert.equal(published.status, 200)
    const raw = await published.text()
    assert.ok(!raw.includes(secret), '发布响应不得包含 MiniMax Key 明文')
    const view = JSON.parse(raw).config
    assert.deepEqual(
      { configured: fieldOf(view, 'minimax.apiKey').configured, source: fieldOf(view, 'minimax.apiKey').source, masked: fieldOf(view, 'minimax.apiKey').masked },
      { configured: true, source: 'published', masked: '…cccc' },
    )
    assert.deepEqual(
      { value: fieldOf(view, 'minimax.imageModel').value, source: fieldOf(view, 'minimax.imageModel').source },
      { value: 'image-01-live', source: 'published' },
    )
    assert.deepEqual(
      { value: fieldOf(view, 'minimax.speechModel').value, source: fieldOf(view, 'minimax.speechModel').source },
      { value: 'speech-2.8-hd', source: 'published' },
    )
    assert.deepEqual(
      { value: fieldOf(view, 'minimax.baseUrl').value, source: fieldOf(view, 'minimax.baseUrl').source },
      { value: 'https://images.example.test', source: 'published' },
    )
    assert.equal(getSecretValue(db, 'minimax.apiKey'), secret, '真实消费读取同一有效 Key')
    const badSpeechModel = await call(base, 'POST', '/api/v1/admin/config/validate', cookie, {
      changes: { 'minimax.speechModel': 'unofficial-speech-model' },
    })
    assert.equal(badSpeechModel.status, 200)
    assert.equal((await badSpeechModel.json()).ok, false)

    db.prepare("UPDATE admin_config SET value = 'broken-ciphertext' WHERE key = 'minimax_api_key'").run()
    const damagedResponse = await call(base, 'GET', '/api/v1/admin/config', cookie)
    const damagedRaw = await damagedResponse.text()
    assert.ok(!damagedRaw.includes(secret))
    assert.ok(!damagedRaw.includes('broken-ciphertext'))
    const damaged = fieldOf(JSON.parse(damagedRaw), 'minimax.apiKey')
    assert.deepEqual(
      { configured: damaged.configured, source: damaged.source, masked: damaged.masked },
      { configured: false, source: 'published', masked: '(密文无法解密)' },
    )
    assert.equal(getSecretValue(db, 'minimax.apiKey'), null, '消费方不可用时配置页也不能误报已配置')
  } finally {
    server.close()
    db.close()
  }
})

test('MiniMax 图片模型默认使用 image-01-live', async () => {
  const db = openDatabase(':memory:')
  try {
    assert.equal(getEffectiveValue(db, 'minimax.imageModel', {}), 'image-01-live')
  } finally {
    db.close()
  }
})

test('历史与回滚:非密钥逐版本可见;回滚恢复旧值且作为新版本发布', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 0, changes: { 'ai.dailyMaxTasks': 40 } })
    await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 1, changes: { 'ai.dailyMaxTasks': 45, 'media.retentionDays': 14 } })

    const historyRes = await call(base, 'GET', '/api/v1/admin/config/history', cookie)
    const { history } = await historyRes.json()
    assert.deepEqual(history.map((row) => [row.revision, row.key]), [
      [2, 'ai.dailyMaxTasks'], [2, 'media.retentionDays'], [1, 'ai.dailyMaxTasks'],
    ])
    assert.equal(history.find((row) => row.revision === 1).changedBy, 'admin')

    /* 回滚到 rev1:45 → 40,retentionDays 回默认 7 */
    const res = await call(base, 'POST', '/api/v1/admin/config/rollback', cookie, { targetRevision: 1, expectedRevision: 2 })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.revision, 3)
    assert.equal(fieldOf(body.config, 'ai.dailyMaxTasks').value, 40)
    const retention = fieldOf(body.config, 'media.retentionDays')
    assert.equal(retention.value, 7)
    assert.equal(retention.source, 'default')

    /* 已一致时拒绝空回滚;目标版本越界 422 */
    const again = await call(base, 'POST', '/api/v1/admin/config/rollback', cookie, { targetRevision: 1, expectedRevision: 3 })
    assert.equal(again.status, 422)
    const future = await call(base, 'POST', '/api/v1/admin/config/rollback', cookie, { targetRevision: 99, expectedRevision: 3 })
    assert.equal(future.status, 422)
  } finally {
    server.close()
    db.close()
  }
})

test('真实消费:注册开关与默认目标;旧额度端点兼容同一底层', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    /* 关闭注册 → 403;打开后注册的目标分钟走配置 */
    await call(base, 'PATCH', '/api/v1/admin/config', cookie, {
      expectedRevision: 0,
      changes: { 'basic.registrationEnabled': false, 'basic.defaultDailyGoalMinutes': 10 },
    })
    let res = await call(base, 'POST', '/api/v1/auth/register', null, { username: 'newbie', password: 'secret66' })
    assert.equal(res.status, 403)
    assert.match((await res.json()).error, /暂未开放注册/)

    await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 1, changes: { 'basic.registrationEnabled': true } })
    res = await call(base, 'POST', '/api/v1/auth/register', null, { username: 'newbie', password: 'secret66' })
    assert.equal(res.status, 201)
    assert.equal((await res.json()).user.learnerProfile.dailyGoalMinutes, 10)

    /* 旧端点 PUT /admin/generation-limits → 配置中心可见同一值 */
    res = await call(base, 'PUT', '/api/v1/admin/generation-limits', cookie, { dailyMaxTasks: 33 })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).limits.dailyMaxTasks, 33)
    const view = await (await call(base, 'GET', '/api/v1/admin/config', cookie)).json()
    assert.equal(fieldOf(view, 'ai.dailyMaxTasks').value, 33)
    assert.equal(fieldOf(view, 'ai.dailyMaxTasks').source, 'published')

    /* capabilities 无需登录即可读,且与配置一致 */
    res = await call(base, 'GET', '/api/v1/capabilities')
    const caps = await res.json()
    assert.equal(caps.registrationEnabled, true)
    assert.equal(caps.defaultDailyGoalMinutes, 10)
    assert.equal(caps.media.retentionDays, 7)
    assert.equal(caps.media.uploadMaxBytes, 100 * 1024 * 1024)
  } finally {
    server.close()
    db.close()
  }
})

test('真实消费:宝箱奖池配置生效;媒体上限配置生效(capabilities 下发)', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    const res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, {
      expectedRevision: 0,
      changes: {
        'rewards.chestPool': [{ tier: 'only', kind: 'points', weight: 1, min: 5, max: 5 }],
        'media.uploadMaxBytes': 64 * 1024 * 1024,
        'media.reviewMaxBytes': 32 * 1024 * 1024,
      },
    })
    assert.equal(res.status, 200)

    /* 奖池:唯一档位 → 开箱必中 5 积分 */
    const pool = getChestPool(db)
    assert.equal(pool.length, 1)
    const rolled = rollChestReward([], () => 0, pool)
    assert.deepEqual({ kind: rolled.kind, amount: rolled.amount }, { kind: 'points', amount: 5 })

    /* 上限:capabilities 与前端读取同一值 */
    const caps = await (await call(base, 'GET', '/api/v1/capabilities')).json()
    assert.equal(caps.media.uploadMaxBytes, 64 * 1024 * 1024)
    assert.equal(caps.media.reviewMaxBytes, 32 * 1024 * 1024)

    /* 非法奖池被 422 拒绝,不影响现有有效值 */
    const bad = await call(base, 'PATCH', '/api/v1/admin/config', cookie, {
      expectedRevision: 1,
      changes: { 'rewards.chestPool': [{ tier: 'bad', kind: 'item', weight: 1, item: 'unknown-source' }] },
    })
    assert.equal(bad.status, 422)
    assert.equal(getChestPool(db).length, 1)
  } finally {
    server.close()
    db.close()
  }
})

test('环境覆盖:env 强制值生效、视图只读、后台拒改', async () => {
  const { db, server, base } = await startServer()
  const saved = { ...process.env }
  try {
    process.env.TINGXIAN_AI_DAILY_MAX_TASKS = '7'
    process.env.TINGXIAN_VIDEO_RETENTION_DAYS = '3'
    process.env.KIMI_MODEL = 'kimi-env-model'

    assert.equal(getGenerationLimits(db).dailyMaxTasks, 7)
    assert.equal(getEffectiveValue(db, 'media.retentionDays'), 3)
    assert.equal(kimiConfig(process.env, db).model, 'kimi-env-model')

    const cookie = await adminFixture(base, db)
    const view = await (await call(base, 'GET', '/api/v1/admin/config', cookie)).json()
    const tasks = fieldOf(view, 'ai.dailyMaxTasks')
    assert.deepEqual({ value: tasks.value, source: tasks.source, editable: tasks.editable, envForced: tasks.envForced },
      { value: 7, source: 'env', editable: false, envForced: true })
    assert.equal(tasks.envName, 'TINGXIAN_AI_DAILY_MAX_TASKS')

    const res = await call(base, 'PATCH', '/api/v1/admin/config', cookie, { expectedRevision: 0, changes: { 'ai.dailyMaxTasks': 40 } })
    assert.equal(res.status, 422)
    assert.match((await res.json()).errors['ai.dailyMaxTasks'], /环境变量 TINGXIAN_AI_DAILY_MAX_TASKS 强制/)
    assert.equal(getGenerationLimits(db).dailyMaxTasks, 7)
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
    server.close()
    db.close()
  }
})

test('旧 generation_limits 自定义值一次性迁入配置中心', async () => {
  const dirDb = openDatabase(':memory:')
  try {
    /* 模拟旧库:额度被管理员改过 */
    dirDb.prepare(`INSERT INTO generation_limits(id, daily_max_tasks, monthly_token_budget, per_task_max_tokens, concurrency, max_retries, updated_at, updated_by)
      VALUES(1, 66, 3000000, 2048, 4, 5, ?, 'someone')`).run(nowIso())
    const server = http.createServer(createApp({ db: dirDb, dbPath: ':memory:' }))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    server.close()

    const limits = getGenerationLimits(dirDb)
    assert.deepEqual(
      { daily: limits.dailyMaxTasks, monthly: limits.monthlyTokenBudget, perTask: limits.perTaskMaxTokens, cc: limits.concurrency, retry: limits.maxRetries },
      { daily: 66, monthly: 3000000, perTask: 2048, cc: 4, retry: 5 },
    )
    assert.equal(getConfigRevision(dirDb), 1)
    /* 再次启动不重复迁移 */
    const server2 = http.createServer(createApp({ db: dirDb, dbPath: ':memory:' }))
    await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve))
    server2.close()
    assert.equal(getConfigRevision(dirDb), 1)

    /* 未改动过的旧库不迁移(保持默认,版本 0) */
    const fresh = openDatabase(':memory:')
    const server3 = http.createServer(createApp({ db: fresh, dbPath: ':memory:' }))
    await new Promise((resolve) => server3.listen(0, '127.0.0.1', resolve))
    server3.close()
    assert.equal(getConfigRevision(fresh), 0)
    assert.equal(getGenerationLimits(fresh).dailyMaxTasks, 50)
    fresh.close()
  } finally {
    dirDb.close()
  }
})

test('发布值驱动 kimiConfig:模型/视觉模型/超时读取配置中心', async () => {
  const db = openDatabase(':memory:')
  try {
    publishConfigChanges(db, {
      expectedRevision: 0,
      changes: { 'kimi.model': 'kimi-k3-turbo', 'kimi.visionModel': 'kimi-vision-x', 'kimi.timeoutMs': 60000 },
      actorId: null,
    })
    const config = kimiConfig(process.env, db)
    assert.equal(config.model, 'kimi-k3-turbo')
    assert.equal(config.visionModel, 'kimi-vision-x')
    assert.equal(config.timeoutMs, 60000)
    /* env 仍优先 */
    const saved = process.env.KIMI_MODEL
    process.env.KIMI_MODEL = 'kimi-env-wins'
    try {
      assert.equal(kimiConfig(process.env, db).model, 'kimi-env-wins')
    } finally {
      if (saved === undefined) delete process.env.KIMI_MODEL
      else process.env.KIMI_MODEL = saved
    }
  } finally {
    db.close()
  }
})

test('连通性测试:未配置 Key 时返回 503 稳定错误码,不消耗业务路径', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    const res = await call(base, 'POST', '/api/v1/admin/config/test-provider', cookie, {})
    assert.equal(res.status, 503)
    const body = await res.json()
    assert.equal(body.ok, false)
    assert.equal(body.code, 'KIMI_UNAVAILABLE')
  } finally {
    server.close()
    db.close()
  }
})

test('daily card rollout config is audited, reversible, and independent of other AI availability', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await adminFixture(base, db)
    assert.equal(getEffectiveValue(db, 'daily_cards.enabled', {}), false)
    assert.equal(getEffectiveValue(db, 'ai.paused', {}), false)
    const response = await call(base, 'PATCH', '/api/v1/admin/config', cookie,
      { expectedRevision: 0, changes: { 'daily_cards.enabled': true } })
    assert.equal(response.status, 200)
    assert.equal(getEffectiveValue(db, 'daily_cards.enabled', {}), true)
    assert.equal(getEffectiveValue(db, 'ai.paused', {}), false)
    const view = (await response.json()).config
    assert.equal(fieldOf(view, 'daily_cards.enabled').source, 'published')
    assert.equal(fieldOf(view, 'daily_cards.enabled').updatedBy, db.prepare("SELECT id FROM users WHERE username='admin'").get().id)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.config-publish'").get().n, 1)
    const history = await (await call(base, 'GET', '/api/v1/admin/config/history', cookie)).json()
    assert.ok(history.history.some((row) => row.key === 'daily_cards.enabled' && row.value === true))
    const rollback = await call(base, 'POST', '/api/v1/admin/config/rollback', cookie, { expectedRevision: 1, targetRevision: 0 })
    assert.equal(rollback.status, 200)
    assert.equal(getEffectiveValue(db, 'daily_cards.enabled', {}), false)
    assert.equal(getEffectiveValue(db, 'ai.paused', {}), false)
    assert.equal(getEffectiveValue(db, 'daily_cards.enabled', { TINGXIAN_DAILY_CARDS_ENABLED: 'true' }), true)
  } finally { await new Promise((resolve) => server.close(resolve)); db.close() }
})
