/**
 * P10 管理后台补全端点测试:
 * - 非 admin 403 / 未登录 401 / mutation 缺 Idempotency-Key 400;
 * - 会话列表(末四位脱敏)与撤销(撤销后旧 Cookie 立即 401;撤销自己的当前会话允许但审计标 self);
 * - 素材任务取消状态机 + 列表 userId/status/kind 过滤与 model/token/耗时字段;
 * - 奖励只读视图(流水/宝箱/购买/兑换/库存);
 * - 兑换状态机(合法/非法 409/refunded 只能走退款)与退款积分回账;
 * - 补偿积分入流水 + 幂等重放/同键异体 409;
 * - system/health 与 kimi-calls 形状;
 * - backup → restore(confirm 缺失 400;恢复回到备份时点;自动安全快照 + 恢复点记录);
 * - archive-cycle / restore-cycle 闭环与超期 410;
 * - kimi-config PUT/GET 脱敏/DELETE/env 优先/本机密钥文件(0600)。
 * 红线:Kimi Key 永不落日志/响应明文/测试断言(测试里只断言脱敏形状与长度)。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword, tokenHash } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { callKimiJson, kimiConfig } from './kimi.mjs'
import { writeAudit } from './routes-admin.mjs'
import { runVideoReviewJob } from './video-jobs.mjs'

async function startServer(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-p10-'))
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({
    db, dbPath: ':memory:', backupDir: join(dir, 'backups'), dataDir: dir,
    ...(options.mediaDir ? { mediaDir: options.mediaDir } : {}),
  }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, dir, base: `http://127.0.0.1:${server.address().port}` }
}

function insertUser(db, { username, password, roles, displayName = username }) {
  const now = nowIso()
  const id = crypto.randomUUID()
  const mirror = roles.includes('admin') ? 'admin' : roles.includes('teacher') ? 'teacher' : 'student'
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, hashPassword(password), displayName, mirror, 'active', now, now)
  for (const role of roles) db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
  if (roles.includes('learner')) {
    db.prepare('INSERT OR IGNORE INTO learner_profiles(user_id, daily_goal_minutes, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, NULL, ?, ?)')
      .run(id, 30, 'Asia/Shanghai', now, now)
  }
  return id
}

async function login(base, username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200, `${username} 登录失败`)
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
  /* P4c:登录后顺手完成重认证,敏感管理操作测试不再各自补一次 */
  const reauth = await fetch(`${base}/api/v1/auth/reauth`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ password }),
  })
  assert.equal(reauth.status, 200, `${username} 重认证失败`)
  return cookie
}

async function registerStudent(base, username) {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: username }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], id: (await res.json()).user.id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

/** 管理员 + 一名学员的标准夹具。 */
async function fixture(base, db, studentName = 'xiaomei') {
  const adminId = insertUser(db, { username: 'admin', password: 'admin666', roles: ['admin'] })
  const student = await registerStudent(base, studentName)
  const admin = await login(base, 'admin', 'admin666')
  return { adminId, student, admin }
}

/** 多键 env 暂存/恢复(同进程内 HTTP 请求共享 process.env)。 */
function withEnv(patch, fn) {
  const saved = {}
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key]
    if (patch[key] === undefined) delete process.env[key]
    else process.env[key] = patch[key]
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of Object.keys(patch)) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    })
}

function seedAsset(db, { id, userId, status, kind = 'stage-bg', variant, modelVersion = null, startedAt = null, finishedAt = null }) {
  const now = nowIso()
  db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, kind, variant, status, prompt_hash, generation_version, retry_count, provider, model_version, started_at, finished_at, created_at, updated_at)
    VALUES(?, ?, 'world-1', ?, ?, ?, ?, 'v1', 0, 'kimi', ?, ?, ?, ?, ?)`)
    .run(id, userId, kind, variant ?? `v-${id}`, status, `hash-${id}`, modelVersion, startedAt, finishedAt, now, now)
}

function seedKimiCall(db, { id, userId, assetId, status, errorCode = null, createdAt = null, provider = 'kimi' }) {
  const model = provider === 'minimax' ? 'image-01' : 'kimi-k3'
  const modelVersion = provider === 'minimax' ? 'image-01' : 'kimi-k3-2026-01'
  db.prepare(`INSERT INTO kimi_calls(id, user_id, asset_id, provider, model, model_version, prompt_hash, input_hash, prompt_tokens, completion_tokens, total_tokens, cost_estimate, status, error_code, error_message, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, userId ?? null, assetId ?? null, provider, model, modelVersion, `ph-${id}`, `ih-${id}`,
      status === 'succeeded' ? 120 : null, status === 'succeeded' ? 80 : null, status === 'succeeded' ? 200 : null,
      status === 'succeeded' ? 0.0024 : null, status, errorCode, errorCode ? `${provider} 服务暂时不可用` : null,
      createdAt ?? nowIso())
}

function seedRedemption(db, { id, userId, points, status = 'pending', itemId = 'gift-special-score' }) {
  const now = nowIso()
  db.prepare('INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, itemId, points, status, now, now)
  db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'redemption', -points, `redemption:${id}`, now)
}

test('非 admin 一律 403,未登录 401,mutation 缺 Idempotency-Key 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    const gets = [
      `/api/v1/admin/users/${student.id}/sessions`,
      '/api/v1/admin/rewards/ledger',
      '/api/v1/admin/rewards/chests',
      '/api/v1/admin/rewards/purchases',
      '/api/v1/admin/rewards/redemptions',
      `/api/v1/admin/rewards/inventory?userId=${student.id}`,
      '/api/v1/admin/system/health',
      '/api/v1/admin/system/kimi-calls',
      '/api/v1/admin/system/backups',
      '/api/v1/admin/system/disk',
      '/api/v1/admin/system/task-trends',
      '/api/v1/admin/kimi-config',
    ]
    for (const path of gets) {
      assert.equal((await call(base, 'GET', path, student.cookie)).status, 403, `学员访问 ${path} 应 403`)
      assert.equal((await call(base, 'GET', path, '')).status, 401, `未登录访问 ${path} 应 401`)
    }
    const mutations = [
      ['POST', `/api/v1/admin/users/${student.id}/sessions/revoke`],
      ['POST', '/api/v1/admin/assets/tasks/t-x/cancel'],
      ['POST', '/api/v1/admin/rewards/redemptions/r-x/transition'],
      ['POST', '/api/v1/admin/rewards/redemptions/r-x/refund'],
      ['POST', '/api/v1/admin/rewards/compensate'],
      ['POST', '/api/v1/admin/system/backup'],
      ['POST', '/api/v1/admin/system/restore'],
      ['POST', `/api/v1/admin/users/${student.id}/archive-cycle`],
      ['POST', `/api/v1/admin/users/${student.id}/restore-cycle`],
      ['PUT', '/api/v1/admin/kimi-config'],
      ['DELETE', '/api/v1/admin/kimi-config'],
    ]
    for (const [method, path] of mutations) {
      assert.equal((await call(base, method, path, student.cookie, {}, 'k-x')).status, 403, `学员 ${method} ${path} 应 403`)
      assert.equal((await call(base, method, path, admin, {})).status, 400, `缺幂等键 ${method} ${path} 应 400`)
    }
  } finally {
    server.close()
  }
})

test('会话列表末四位脱敏;指定撤销与全部撤销后旧 Cookie 立即 401;撤销自己标 self 并写审计', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    const cookieB = await login(base, 'xiaomei', 'secret66')
    const tokenOf = (cookie) => cookie.split(';')[0].split('=')[1]
    const hashA = tokenHash(tokenOf(student.cookie))
    const hashB = tokenHash(tokenOf(cookieB))

    const list = await (await call(base, 'GET', `/api/v1/admin/users/${student.id}/sessions`, admin)).json()
    assert.equal(list.sessions.length, 2)
    for (const row of list.sessions) {
      assert.match(row.id, /^….{4}$/, 'id 只露末四位')
      assert.ok(row.createdAt && row.expiresAt)
      assert.equal(row.current, false, '学员的会话对 admin 不是 current')
    }

    // 指定撤销(用末四位后缀定位):A 失效,B 仍可用
    const revoked = await call(base, 'POST', `/api/v1/admin/users/${student.id}/sessions/revoke`, admin, { sessionId: hashA.slice(-4) }, 'rev-a')
    assert.equal(revoked.status, 200)
    assert.deepEqual(await revoked.json(), { revoked: 1, self: false })
    assert.equal((await call(base, 'GET', '/api/v1/me', student.cookie)).status, 401, '被撤销的会话立即失效')
    assert.equal((await call(base, 'GET', '/api/v1/me', cookieB)).status, 200, '其它会话不受影响')

    // 缺省=全部撤销
    const all = await call(base, 'POST', `/api/v1/admin/users/${student.id}/sessions/revoke`, admin, {}, 'rev-all')
    assert.equal((await all.json()).revoked, 1)
    assert.equal((await call(base, 'GET', '/api/v1/me', cookieB)).status, 401)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?').get(student.id).n, 0)

    // 撤销「自己的当前会话」允许,审计标 self
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id
    const self = await call(base, 'POST', `/api/v1/admin/users/${adminId}/sessions/revoke`, admin, {}, 'rev-self')
    assert.equal(self.status, 200)
    assert.equal((await self.json()).self, true)
    const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'admin.sessions-revoke' ORDER BY created_at DESC, rowid DESC LIMIT 1").get()
    assert.equal(JSON.parse(audit.payload_json).self, true)
    assert.equal((await call(base, 'GET', '/api/v1/admin/users', admin)).status, 401, '自己的会话也被撤销')

    // 会话不存在 404;账号不存在 404
    const admin2 = await login(base, 'admin', 'admin666')
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${student.id}/sessions/revoke`, admin2, { sessionId: 'zzzz' }, 'rev-404')).status, 404)
    assert.equal((await call(base, 'GET', `/api/v1/admin/users/${crypto.randomUUID()}/sessions`, admin2)).status, 404)
  } finally {
    server.close()
  }
})

test('素材任务:userId/status/kind 过滤,model/token/耗时字段补齐,取消状态机', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    const other = await registerStudent(base, 'xiaogang')
    seedAsset(db, { id: 't1', userId: student.id, status: 'queued', kind: 'stage-bg' })
    seedAsset(db, { id: 't2', userId: student.id, status: 'running', kind: 'character', startedAt: '2026-01-05T10:00:00.000Z' })
    seedAsset(db, { id: 't3', userId: other.id, status: 'succeeded', kind: 'character', modelVersion: 'kimi-k3-2026-01', startedAt: '2026-01-05T10:00:00.000Z', finishedAt: '2026-01-05T10:00:01.500Z' })
    seedAsset(db, { id: 't4', userId: student.id, status: 'failed', kind: 'stage-bg' })
    seedKimiCall(db, { id: 'kc1', userId: student.id, assetId: 't1', status: 'succeeded' })

    const mine = await (await call(base, 'GET', `/api/v1/admin/assets/tasks?userId=${student.id}`, admin)).json()
    assert.deepEqual(mine.tasks.map((row) => row.id).sort(), ['t1', 't2', 't4'])
    const queued = await (await call(base, 'GET', '/api/v1/admin/assets/tasks?status=queued', admin)).json()
    assert.deepEqual(queued.tasks.map((row) => row.id), ['t1'])
    const byKind = await (await call(base, 'GET', '/api/v1/admin/assets/tasks?kind=character', admin)).json()
    assert.deepEqual(byKind.tasks.map((row) => row.id).sort(), ['t2', 't3'])

    const t1 = mine.tasks.find((row) => row.id === 't1')
    assert.equal(t1.model, 'kimi-k3', 'model_version 为空时回落到最近一次 Kimi 调用的 model')
    assert.equal(t1.promptTokens, 120)
    assert.equal(t1.completionTokens, 80)
    assert.equal(t1.tokens, 200)
    const all = await (await call(base, 'GET', '/api/v1/admin/assets/tasks', admin)).json()
    const t3 = all.tasks.find((row) => row.id === 't3')
    assert.equal(t3.model, 'kimi-k3-2026-01', '落库的 model_version 优先')
    assert.equal(t3.durationMs, 1500)
    assert.equal(t3.startedAt, '2026-01-05T10:00:00.000Z')

    // 取消:queued/running 可以,succeeded/failed/cancelled 409
    const cancel1 = await call(base, 'POST', '/api/v1/admin/assets/tasks/t1/cancel', admin, {}, 'cancel-1')
    assert.equal(cancel1.status, 200)
    assert.equal((await cancel1.json()).task.status, 'cancelled')
    assert.equal(db.prepare('SELECT status FROM generated_assets WHERE id = ?').get('t1').status, 'cancelled')
    assert.equal((await call(base, 'POST', '/api/v1/admin/assets/tasks/t2/cancel', admin, {}, 'cancel-2')).status, 200)
    for (const [id, key] of [['t3', 'cancel-3'], ['t4', 'cancel-4'], ['t1', 'cancel-5']]) {
      const res = await call(base, 'POST', `/api/v1/admin/assets/tasks/${id}/cancel`, admin, {}, key)
      assert.equal(res.status, 409, `${id} 状态不可取消`)
    }
    assert.equal((await call(base, 'POST', '/api/v1/admin/assets/tasks/nope/cancel', admin, {}, 'cancel-404')).status, 404)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.asset-cancel'").get().n, 2)
  } finally {
    server.close()
  }
})

test('奖励只读视图:流水/宝箱/购买/兑换/库存,支持 userId 过滤', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    const other = await registerStudent(base, 'xiaogang')
    const now = nowIso()
    const ledger = db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    ledger.run(crypto.randomUUID(), student.id, 'checkin', 20, 'checkin:2026-01-05', now)
    ledger.run(crypto.randomUUID(), student.id, 'purchase', -60, 'purchase:sticker-sun:u1', now)
    ledger.run(crypto.randomUUID(), other.id, 'checkin', 20, 'checkin:2026-01-05', now)
    db.prepare("INSERT INTO chest_entitlements(id, user_id, date, status, reward_json, created_at, opened_at) VALUES(?, ?, '2026-01-05', 'opened', ?, ?, ?)")
      .run(crypto.randomUUID(), student.id, '{"kind":"points","amount":15}', now, now)
    seedRedemption(db, { id: 'r-view', userId: student.id, points: 300 })
    db.prepare('INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(student.id, 'sticker-sun', now)

    const allLedger = await (await call(base, 'GET', '/api/v1/admin/rewards/ledger', admin)).json()
    assert.equal(allLedger.entries.length, 4, '含兑换扣分行')
    const myLedger = await (await call(base, 'GET', `/api/v1/admin/rewards/ledger?userId=${student.id}`, admin)).json()
    assert.equal(myLedger.entries.length, 3)
    assert.ok(myLedger.entries.every((row) => row.userId === student.id && row.username === 'xiaomei'))

    const chests = await (await call(base, 'GET', `/api/v1/admin/rewards/chests?userId=${student.id}`, admin)).json()
    assert.equal(chests.chests.length, 1)
    assert.equal(chests.chests[0].date, '2026-01-05')
    assert.equal(chests.chests[0].status, 'opened')
    assert.equal(chests.chests[0].reward.amount, 15)
    assert.ok(chests.chests[0].openedAt)

    const purchases = await (await call(base, 'GET', '/api/v1/admin/rewards/purchases', admin)).json()
    assert.equal(purchases.purchases.length, 1)
    assert.equal(purchases.purchases[0].itemId, 'sticker-sun')
    assert.equal(purchases.purchases[0].name, '星光皮肤')
    assert.equal(purchases.purchases[0].points, 60, '负数流水转正展示')

    const redemptions = await (await call(base, 'GET', `/api/v1/admin/rewards/redemptions?userId=${student.id}&status=pending`, admin)).json()
    assert.equal(redemptions.redemptions.length, 1)
    assert.equal(redemptions.redemptions[0].name, '兑换一首老师挑选的特别曲谱')
    const wrongStatus = await (await call(base, 'GET', `/api/v1/admin/rewards/redemptions?userId=${student.id}&status=fulfilled`, admin)).json()
    assert.equal(wrongStatus.redemptions.length, 0)

    const inventory = await (await call(base, 'GET', `/api/v1/admin/rewards/inventory?userId=${student.id}`, admin)).json()
    assert.deepEqual(inventory.items.map((row) => [row.itemId, row.name]), [['sticker-sun', '星光皮肤']])
    assert.equal((await call(base, 'GET', '/api/v1/admin/rewards/inventory', admin)).status, 400, '缺 userId 400')
    assert.equal((await call(base, 'GET', `/api/v1/admin/rewards/inventory?userId=${crypto.randomUUID()}`, admin)).status, 404)
  } finally {
    server.close()
  }
})

test('兑换状态机:合法迁移/非法 409/ refunded 只能走退款;退款积分回账', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    seedRedemption(db, { id: 'r1', userId: student.id, points: 100 })
    seedRedemption(db, { id: 'r2', userId: student.id, points: 200 })
    seedRedemption(db, { id: 'r3', userId: student.id, points: 50 })

    // pending → approved → fulfilled
    const t1 = await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r1/transition', admin, { to: 'approved' }, 'tr-1')
    assert.equal(t1.status, 200)
    assert.equal((await t1.json()).redemption.status, 'approved')
    const replay = await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r1/transition', admin, { to: 'approved' }, 'tr-1')
    assert.equal(replay.status, 200, '幂等重放返回首次结果')
    assert.equal(db.prepare('SELECT status FROM redemptions WHERE id = ?').get('r1').status, 'approved')
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r1/transition', admin, { to: 'fulfilled' }, 'tr-2')).status, 200)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r1/transition', admin, { to: 'cancelled' }, 'tr-3')).status, 409, 'fulfilled 不能再取消')
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r1/refund', admin, {}, 'rf-1')).status, 409, 'fulfilled 不能退款')

    // 非法迁移:refunded 只能走 refund;未知状态 400;pending 不能直接 fulfilled
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r2/transition', admin, { to: 'refunded' }, 'tr-4')).status, 409)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r2/transition', admin, { to: 'bogus' }, 'tr-5')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r2/transition', admin, { to: 'fulfilled' }, 'tr-6')).status, 409)

    // 退款:pending → refunded,积分回账
    const refund = await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r2/refund', admin, {}, 'rf-2')
    assert.equal(refund.status, 200)
    const refundBody = await refund.json()
    assert.equal(refundBody.redemption.status, 'refunded')
    const refundRow = db.prepare("SELECT * FROM point_ledger WHERE type = 'redemption-refund' AND reference_id = 'redemption-refund:r2'").get()
    assert.equal(refundRow.amount, 200)
    assert.equal(refundBody.points, -150, '余额 = -100(r1) - 200(r2) + 200(退款) - 50(r3)')
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r2/refund', admin, {}, 'rf-3')).status, 409, '重复退款 409')

    // cancelled 也可经 refund 退回积分(cancel 本身不退分)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r3/transition', admin, { to: 'cancelled' }, 'tr-7')).status, 200)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/r3/refund', admin, {}, 'rf-4')).status, 200)
    assert.equal(db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM point_ledger WHERE user_id = ?').get(student.id).p, -100)

    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/redemptions/nope/transition', admin, { to: 'approved' }, 'tr-404')).status, 404)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.redemption-transition'").get().n, 3)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.redemption-refund'").get().n, 2)
  } finally {
    server.close()
  }
})

test('补偿积分:正向流水 + 审计;必填校验;幂等重放与同键异体 409', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)

    const created = await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: student.id, amount: 88, reason: '活动补偿' }, 'cp-1')
    assert.equal(created.status, 201)
    const body = await created.json()
    assert.equal(body.entry.type, 'compensation')
    assert.equal(body.entry.amount, 88)
    assert.equal(body.points, 88)

    const replay = await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: student.id, amount: 88, reason: '活动补偿' }, 'cp-1')
    assert.equal(replay.status, 201)
    assert.equal((await replay.json()).entry.id, body.entry.id, '重放不产生第二笔')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE type = 'compensation'").get().n, 1)

    const conflict = await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: student.id, amount: 99, reason: '活动补偿' }, 'cp-1')
    assert.equal(conflict.status, 409, '同键异体 409')

    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: student.id, amount: 10 }, 'cp-2')).status, 400, 'reason 必填')
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: student.id, amount: 0, reason: 'x' }, 'cp-3')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: student.id, amount: -5, reason: 'x' }, 'cp-4')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/rewards/compensate', admin, { userId: crypto.randomUUID(), amount: 10, reason: 'x' }, 'cp-5')).status, 404)

    const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'admin.rewards-compensate'").get()
    assert.equal(JSON.parse(audit.payload_json).reason, '活动补偿')
    assert.equal(audit.target_user_id, student.id)
  } finally {
    server.close()
  }
})

test('system/health 与 kimi-calls:按 provider 隔离、过滤、24h 口径', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    seedKimiCall(db, { id: 'k1', userId: student.id, assetId: 'a1', status: 'succeeded' })
    seedKimiCall(db, { id: 'k2', userId: student.id, status: 'failed', errorCode: 'KIMI_UNAVAILABLE' })
    seedKimiCall(db, { id: 'k3', userId: student.id, status: 'succeeded', createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() })
    seedKimiCall(db, { id: 'mm1', userId: student.id, status: 'succeeded', provider: 'minimax' })

    const health = await (await call(base, 'GET', '/api/v1/admin/system/health', admin)).json()
    assert.equal(health.status, 'ok')
    assert.equal(typeof health.uptimeSeconds, 'number')
    assert.ok(health.startedAt)
    assert.equal(health.db.bytes, null, ':memory: 库没有文件大小')
    assert.equal(health.tables.users, 2)
    assert.equal(health.tables.kimi_calls, 4, '兼容表行数仍反映全部 provider')
    assert.deepEqual(health.kimi24h, { total: 2, succeeded: 1, failed: 1 }, 'Kimi 24h 口径不含旧调用或 MiniMax')
    assert.deepEqual(health.providers24h, {
      kimi: { total: 2, succeeded: 1, failed: 1 },
      minimax: { total: 1, succeeded: 1, failed: 0 },
    }, '24h 调用按 provider 分开统计')

    const calls = await (await call(base, 'GET', '/api/v1/admin/system/kimi-calls', admin)).json()
    assert.equal(calls.calls.length, 3)
    const ok = calls.calls.find((row) => row.id === 'k1')
    assert.equal(ok.provider, 'kimi')
    assert.equal(ok.model, 'kimi-k3')
    assert.equal(ok.totalTokens, 200)
    assert.equal(ok.costEstimate, 0.0024)
    assert.equal(ok.status, 'succeeded')
    assert.equal(ok.username, 'xiaomei')

    const failed = await (await call(base, 'GET', '/api/v1/admin/system/kimi-calls?status=failed', admin)).json()
    assert.deepEqual(failed.calls.map((row) => row.id), ['k2'])
    assert.equal(failed.calls[0].errorCode, 'KIMI_UNAVAILABLE')
    const nobody = await (await call(base, 'GET', `/api/v1/admin/system/kimi-calls?userId=${crypto.randomUUID()}`, admin)).json()
    assert.equal(nobody.calls.length, 0)
    const minimax = await (await call(base, 'GET', '/api/v1/admin/system/kimi-calls?provider=minimax', admin)).json()
    assert.deepEqual(minimax.calls.map((row) => [row.id, row.provider]), [['mm1', 'minimax']], '显式 provider 查询不会混入 Kimi')
  } finally {
    server.close()
  }
})

test('备份→恢复:confirm 缺失 400;恢复回到备份时点;自动安全快照与恢复点留痕', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)

    const backup = await call(base, 'POST', '/api/v1/admin/system/backup', admin, {}, 'bk-1')
    assert.equal(backup.status, 201)
    const backupBody = await backup.json()
    assert.ok(existsSync(backupBody.backup.path), '备份文件落盘')
    assert.ok(backupBody.backup.bytes > 0)
    assert.equal(backupBody.backup.kind, 'manual')
    const backups = await (await call(base, 'GET', '/api/v1/admin/system/backups', admin)).json()
    assert.equal(backups.backups.length, 1)
    assert.equal(backups.backups[0].name, basename(backupBody.backup.path), '列表带文件名')
    assert.equal(backups.backups[0].status, 'available', '文件实测存在')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.system-backup'").get().n, 1, '备份写审计')

    // 备份后破坏现场:塞进一个入侵账号
    insertUser(db, { username: 'intruder', password: 'intruder66', roles: ['learner'] })
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 3)

    const backupId = backupBody.backup.id
    assert.equal((await call(base, 'POST', '/api/v1/admin/system/restore', admin, { backupId }, 'rs-0')).status, 400, '缺 confirm 400')
    assert.equal((await call(base, 'POST', '/api/v1/admin/system/restore', admin, { backupId, confirm: 'yes' }, 'rs-1')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/system/restore', admin, { backupId: crypto.randomUUID(), confirm: 'RESTORE' }, 'rs-2')).status, 404)

    const restored = await call(base, 'POST', '/api/v1/admin/system/restore', admin, { backupId, confirm: 'RESTORE' }, 'rs-3')
    assert.equal(restored.status, 200)
    const restoredBody = await restored.json()
    assert.equal(restoredBody.restored, true)
    assert.ok(restoredBody.safetyBackupId && restoredBody.restorePointId)
    assert.ok(restoredBody.tables > 0)

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'intruder'").get().n, 0, '入侵账号随恢复消失')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(student.id).n, 1, '备份时点的数据还在')
    const kinds = db.prepare('SELECT kind FROM admin_backups ORDER BY created_at, kind').all().map((row) => row.kind)
    assert.deepEqual(kinds.sort(), ['manual', 'pre-restore', 'restore-point'], '手动备份 + 安全快照 + 恢复点都留痕')
    const safety = db.prepare("SELECT path FROM admin_backups WHERE kind = 'pre-restore'").get()
    assert.ok(existsSync(safety.path), '安全快照文件落盘')
    // 审计表随恢复回到备份时点(备份审计写在快照之后,随之消失),恢复审计在复制之后追加,必须存在
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.system-restore'").get().n, 1)

    // 幂等重放(记录随恢复事务落库,重放不重复执行)
    const replay = await call(base, 'POST', '/api/v1/admin/system/restore', admin, { backupId, confirm: 'RESTORE' }, 'rs-3')
    assert.equal(replay.status, 200)
    assert.deepEqual(await replay.json(), restoredBody)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.system-restore'").get().n, 1)

    // admin 会话在备份时点已存在,恢复后仍有效
    assert.equal((await call(base, 'GET', '/api/v1/admin/system/health', admin)).status, 200)
  } finally {
    server.close()
  }
})

test('备份列表:文件被外部删除后状态如实报 missing,不伪造可用', async () => {
  const { db, server, base } = await startServer()
  try {
    const { admin } = await fixture(base, db)
    const backup = await call(base, 'POST', '/api/v1/admin/system/backup', admin, {}, 'bk-missing')
    const backupBody = await backup.json()
    rmSync(backupBody.backup.path)
    const backups = await (await call(base, 'GET', '/api/v1/admin/system/backups', admin)).json()
    assert.equal(backups.backups[0].status, 'missing')
    assert.equal(backups.backups[0].name, basename(backupBody.backup.path))
  } finally {
    server.close()
  }
})

test('system/disk:三目录字节数实测 + statfs 总量/可用量形状(statfs 不可用时 disk=null 诚实降级)', async () => {
  const { db, server, base, dir } = await startServer()
  try {
    const { admin } = await fixture(base, db)
    /* 造一份真实备份,备份目录字节数应 > 0 */
    const backup = await call(base, 'POST', '/api/v1/admin/system/backup', admin, {}, 'bk-disk')
    assert.equal(backup.status, 201)

    const res = await call(base, 'GET', '/api/v1/admin/system/disk', admin)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.data.path, dir)
    assert.ok(typeof data.data.bytes === 'number' && data.data.bytes > 0, '数据目录实测字节数')
    assert.ok(data.media.path, '媒体目录路径如实返回')
    assert.ok(data.media.bytes === null || typeof data.media.bytes === 'number')
    assert.ok(typeof data.backups.bytes === 'number' && data.backups.bytes > 0, '备份目录含刚落盘的备份')
    if (data.disk === null) {
      /* 平台不支持 statfs:按未知处理,不伪造 */
      assert.ok(true)
    } else {
      assert.ok(data.disk.totalBytes > 0)
      assert.ok(data.disk.freeBytes >= 0 && data.disk.availableBytes >= 0)
      assert.ok(data.disk.freeBytes <= data.disk.totalBytes)
    }
  } finally {
    server.close()
  }
})

test('system/task-trends:三表按创建日聚合,无数据日期补 0,days 参数钳制 7-30', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    const now = nowIso()
    const today = now.slice(0, 10)
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    /* 今天:Kimi 2(1 成 1 败) + 素材 1 成 + 点评任务 1 outcome-unknown(计入失败) */
    seedKimiCall(db, { id: 'tt-1', userId: student.id, status: 'succeeded' })
    seedKimiCall(db, { id: 'tt-2', userId: student.id, status: 'failed', errorCode: 'x' })
    seedAsset(db, { id: 'tt-a1', userId: student.id, status: 'succeeded' })
    db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, created_at, updated_at)
      VALUES('tt-j1', 'v1', ?, 1, 'outcome-unknown', ?, ?)`).run(student.id, now, now)
    /* 昨天:素材 1 败;40 天前的旧记录不进入窗口 */
    seedAsset(db, { id: 'tt-a2', userId: student.id, status: 'failed' })
    db.prepare("UPDATE generated_assets SET created_at = ?, updated_at = ? WHERE id = 'tt-a2'")
      .run(`${yesterday}T02:00:00.000Z`, `${yesterday}T02:00:00.000Z`)
    seedKimiCall(db, { id: 'tt-old', userId: student.id, status: 'succeeded', createdAt: '2020-01-01T00:00:00.000Z' })

    const res = await call(base, 'GET', '/api/v1/admin/system/task-trends', admin)
    assert.equal(res.status, 200)
    const { days } = await res.json()
    assert.equal(days.length, 14, '默认 14 天')
    assert.equal(days[0].date, new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10), '按日期升序,首日最早')
    assert.equal(days.at(-1).date, today, '末日为今天')
    assert.deepEqual(days.at(-1), { date: today, total: 4, succeeded: 2, failed: 2 })
    assert.deepEqual(days.at(-2), { date: yesterday, total: 1, succeeded: 0, failed: 1 })
    assert.deepEqual(days[0], { date: days[0].date, total: 0, succeeded: 0, failed: 0 }, '无数据日期补 0')

    const week = await (await call(base, 'GET', '/api/v1/admin/system/task-trends?days=7', admin)).json()
    assert.equal(week.days.length, 7)
    assert.equal((await (await call(base, 'GET', '/api/v1/admin/system/task-trends?days=999', admin)).json()).days.length, 30, '上限钳制 30')
    assert.equal((await (await call(base, 'GET', '/api/v1/admin/system/task-trends?days=abc', admin)).json()).days.length, 14, '非法参数回落默认 14')
  } finally {
    server.close()
  }
})

test('归档周期:归档清空当期并留快照;幂等保护;恢复写回;超期 410', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    await call(base, 'POST', '/api/v1/checkins', student.cookie, { date: '2026-01-05', minutes: 30 }, 'ck-1')
    await call(base, 'POST', '/api/v1/practice-sessions', student.cookie, { startedAt: '2026-01-05T10:00:00.000Z', endedAt: '2026-01-05T10:10:00.000Z' }, 'ps-1')
    const countOf = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(student.id).n
    assert.deepEqual([countOf('checkins'), countOf('practice_sessions'), countOf('point_ledger'), countOf('chest_entitlements')], [1, 1, 1, 1])

    const archived = await call(base, 'POST', `/api/v1/admin/users/${student.id}/archive-cycle`, admin, {}, 'arc-1')
    assert.equal(archived.status, 201)
    const archivedBody = await archived.json()
    assert.equal(archivedBody.cycle.cycleNo, 1)
    assert.deepEqual(archivedBody.cycle.counts, { checkins: 1, practiceSessions: 1, pointLedger: 1, chests: 1 })
    assert.equal(archivedBody.cycle.rangeStart, '2026-01-05')
    assert.ok(archivedBody.cycle.restoreDeadline > nowIso(), '恢复期限在未来(30 天)')
    assert.deepEqual([countOf('checkins'), countOf('practice_sessions'), countOf('point_ledger'), countOf('chest_entitlements')], [0, 0, 0, 0], '归档后当期清空')
    const cycleRow = db.prepare('SELECT * FROM practice_cycles WHERE user_id = ?').get(student.id)
    assert.equal(cycleRow.status, 'archived')
    assert.equal(JSON.parse(cycleRow.snapshot_json).checkins.length, 1)

    // 同键重放返回首次结果,不产生第二个周期;新键归档空周期 409
    const replay = await call(base, 'POST', `/api/v1/admin/users/${student.id}/archive-cycle`, admin, {}, 'arc-1')
    assert.equal((await replay.json()).cycle.id, archivedBody.cycle.id)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_cycles').get().n, 1)
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${student.id}/archive-cycle`, admin, {}, 'arc-2')).status, 409, '当期已空无需归档')

    // 恢复:快照写回,周期置 restored
    const restored = await call(base, 'POST', `/api/v1/admin/users/${student.id}/restore-cycle`, admin, {}, 'rst-1')
    assert.equal(restored.status, 200)
    assert.equal((await restored.json()).restored.checkins, 1)
    assert.deepEqual([countOf('checkins'), countOf('practice_sessions'), countOf('point_ledger'), countOf('chest_entitlements')], [1, 1, 1, 1], '恢复后数据写回')
    assert.equal(db.prepare('SELECT status FROM practice_cycles WHERE id = ?').get(cycleRow.id).status, 'restored')
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${student.id}/restore-cycle`, admin, {}, 'rst-2')).status, 404, '没有可恢复的归档')

    // 再归档出 cycle 2,然后人为超期 → 410
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${student.id}/archive-cycle`, admin, {}, 'arc-3')).status, 201)
    assert.equal(db.prepare('SELECT MAX(cycle_no) AS n FROM practice_cycles WHERE user_id = ?').get(student.id).n, 2)
    db.prepare("UPDATE practice_cycles SET restore_deadline = '2020-01-01T00:00:00.000Z' WHERE cycle_no = 2").run()
    const expired = await call(base, 'POST', `/api/v1/admin/users/${student.id}/restore-cycle`, admin, {}, 'rst-3')
    assert.equal(expired.status, 410, '超过 30 天恢复期限')
    assert.match((await expired.json()).error, /恢复期限/)

    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${crypto.randomUUID()}/archive-cycle`, admin, {}, 'arc-404')).status, 404)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.archive-cycle'").get().n, 2)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.restore-cycle'").get().n, 1)
  } finally {
    server.close()
  }
})

test('kimi-config:PUT 校验与脱敏/GET/DELETE/env 优先;Key 永不落响应与审计', async () => {
  const { db, server, base } = await startServer()
  try {
    const { admin } = await fixture(base, db)
    // 测试用假 Key(非真实密钥);断言只对脱敏形状/长度/末四位,不断言明文相等
    const FAKE_DB_KEY = 'sk-p10-fake-db-key-000000abcd'
    const FAKE_ENV_KEY = 'sk-p10-fake-env-key-00000wxyz'

    await withEnv({ MOONSHOT_API_KEY: undefined, TINGXIAN_CONFIG_SECRET: 'p10-test-secret' }, async () => {
      const empty = await (await call(base, 'GET', '/api/v1/admin/kimi-config', admin)).json()
      assert.deepEqual(empty, { configured: false, maskedKey: null, source: null })

      assert.equal((await call(base, 'PUT', '/api/v1/admin/kimi-config', admin, { apiKey: 'bad-key' }, 'kc-0')).status, 400)
      assert.equal((await call(base, 'PUT', '/api/v1/admin/kimi-config', admin, { apiKey: 'sk-too-short' }, 'kc-1')).status, 400, '长度不足 20')

      const put = await call(base, 'PUT', '/api/v1/admin/kimi-config', admin, { apiKey: FAKE_DB_KEY }, 'kc-2')
      assert.equal(put.status, 200)
      const putBody = await put.json()
      assert.equal(putBody.configured, true)
      assert.equal(putBody.source, 'db')
      assert.equal(putBody.effectiveSource, 'db')
      assert.equal(putBody.maskedKey, `…${FAKE_DB_KEY.slice(-4)}`)
      assert.ok(!JSON.stringify(putBody).includes(FAKE_DB_KEY), '响应不应包含 Key 明文')

      const stored = db.prepare('SELECT value FROM admin_config WHERE key = ?').get('kimi_api_key')
      assert.ok(stored.value.startsWith('v1.'), '库中只存加密密文')
      assert.ok(!stored.value.includes(FAKE_DB_KEY), '密文不应包含 Key 明文')

      const view = await (await call(base, 'GET', '/api/v1/admin/kimi-config', admin)).json()
      assert.deepEqual(view, { configured: true, maskedKey: `…${FAKE_DB_KEY.slice(-4)}`, source: 'db' })

      // kimiConfig:无 env 时回落到 DB 配置(只断言形状,不断言明文)
      const fromDb = kimiConfig(process.env, db)
      assert.equal(fromDb.apiKey.length, FAKE_DB_KEY.length)
      assert.ok(fromDb.apiKey.startsWith('sk-'))
      assert.equal(fromDb.apiKey.slice(-4), FAKE_DB_KEY.slice(-4))
      assert.equal(kimiConfig({}).apiKey, '', '不传 db 时行为与旧版一致')

      await withEnv({ MOONSHOT_API_KEY: FAKE_ENV_KEY }, async () => {
        const envView = await (await call(base, 'GET', '/api/v1/admin/kimi-config', admin)).json()
        assert.deepEqual(envView, { configured: true, maskedKey: `…${FAKE_ENV_KEY.slice(-4)}`, source: 'env' }, 'env 优先于 DB')
        assert.equal(kimiConfig(process.env, db).apiKey.length, FAKE_ENV_KEY.length, 'kimiConfig 同样 env 优先')

        const deleted = await call(base, 'DELETE', '/api/v1/admin/kimi-config', admin, {}, 'kc-3')
        assert.equal(deleted.status, 200)
        const deletedBody = await deleted.json()
        assert.equal(deletedBody.removed, true)
        assert.equal(deletedBody.source, 'env', '删除 DB 配置后回退到 env')
      })

      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_config').get().n, 0)
      const after = await (await call(base, 'GET', '/api/v1/admin/kimi-config', admin)).json()
      assert.deepEqual(after, { configured: false, maskedKey: null, source: null })
      const deleteAgain = await call(base, 'DELETE', '/api/v1/admin/kimi-config', admin, {}, 'kc-4')
      assert.equal((await deleteAgain.json()).removed, false, '重复删除幂等')
    })

    const audits = db.prepare("SELECT action, payload_json FROM audit_logs WHERE action LIKE 'admin.kimi-config%'").all()
    assert.deepEqual(audits.map((row) => row.action).sort(), ['admin.kimi-config-delete', 'admin.kimi-config-delete', 'admin.kimi-config-set'])
    for (const row of audits) {
      assert.ok(!row.payload_json.includes(FAKE_DB_KEY), '审计绝不记录 Key')
      assert.ok(!row.payload_json.includes(FAKE_ENV_KEY), '审计绝不记录 Key')
    }
  } finally {
    server.close()
  }
})

test('kimi-config:无 TINGXIAN_CONFIG_SECRET 时自动生成本机密钥文件(0600,不进数据目录之外)', async () => {
  const { db, server, dir, base } = await startServer()
  try {
    const { admin } = await fixture(base, db)
    const FAKE_KEY = 'sk-p10-file-secret-key-0000efgh'
    await withEnv({ MOONSHOT_API_KEY: undefined, TINGXIAN_CONFIG_SECRET: undefined, TINGXIAN_DATA_DIR: dir }, async () => {
      const put = await call(base, 'PUT', '/api/v1/admin/kimi-config', admin, { apiKey: FAKE_KEY }, 'kf-1')
      assert.equal(put.status, 200)
      const secretFile = join(dir, '.tingxian-config-secret')
      assert.ok(existsSync(secretFile), '自动生成本机密钥文件')
      assert.equal(statSync(secretFile).mode & 0o777, 0o600, '密钥文件权限 0600')
      assert.ok(!readFileSync(secretFile, 'utf8').includes(FAKE_KEY), '密钥文件不含 Key 明文')

      const view = await (await call(base, 'GET', '/api/v1/admin/kimi-config', admin)).json()
      assert.equal(view.source, 'db', '用本机密钥文件解密成功')
      const fromDb = kimiConfig(process.env, db)
      assert.equal(fromDb.apiKey.length, FAKE_KEY.length)
      assert.equal(fromDb.apiKey.slice(-4), FAKE_KEY.slice(-4))
    })
  } finally {
    server.close()
  }
})

test('P5c system/overview:今日活跃/待点评/AI 任务/待发礼品/Kimi 预算/清理与备份告警全部为实测值', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    const now = nowIso()
    const today = now.slice(0, 10)
    /* 今日:2 次练习 + 1 条打卡(同学员)→ 活跃 1、练习 2 */
    const insertSession = db.prepare('INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source) VALUES(?, ?, NULL, ?, ?, 600, ?)')
    insertSession.run(crypto.randomUUID(), student.id, `${today}T01:00:00.000Z`, `${today}T01:10:00.000Z`, 'timer')
    insertSession.run(crypto.randomUUID(), student.id, `${today}T02:00:00.000Z`, `${today}T02:10:00.000Z`, 'timer')
    insertSession.run(crypto.randomUUID(), student.id, '2020-01-01T01:00:00.000Z', '2020-01-01T01:10:00.000Z', 'timer')
    db.prepare('INSERT INTO checkins(id, user_id, date, source, minutes, created_at) VALUES(?, ?, ?, ?, 10, ?)')
      .run(crypto.randomUUID(), student.id, today, 'practice', now)
    /* 待点评 1(无老师评语)+ 已点评 1 */
    const insertReview = db.prepare(`INSERT INTO video_reviews(id, user_id, title, status, ai_comment, teacher_comment, created_at, updated_at)
      VALUES(?, ?, ?, 'reviewed', '摘要', ?, ?, ?)`)
    insertReview.run(crypto.randomUUID(), student.id, 'a.mp4', null, now, now)
    insertReview.run(crypto.randomUUID(), student.id, 'b.mp4', '很好', now, now)
    /* AI 点评任务:1 queued、1 running、1 24h 内 failed、1 3 天前 failed(不计入 24h) */
    const insertJob = db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, created_at, updated_at)
      VALUES(?, 'v1', ?, 1, ?, ?, ?)`)
    insertJob.run(crypto.randomUUID(), student.id, 'queued', now, now)
    insertJob.run(crypto.randomUUID(), student.id, 'running', now, now)
    insertJob.run(crypto.randomUUID(), student.id, 'failed', now, now)
    insertJob.run(crypto.randomUUID(), student.id, 'failed', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')
    /* 素材失败口径同样只统计最近 24h；旧失败仍保留在任务历史中。 */
    seedAsset(db, { id: 'asset-failed-recent', userId: student.id, status: 'failed' })
    seedAsset(db, { id: 'asset-failed-old', userId: student.id, status: 'failed' })
    db.prepare("UPDATE generated_assets SET created_at = ?, updated_at = ? WHERE id = 'asset-failed-old'")
      .run('2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z')
    /* 待发礼品 1 */
    db.prepare(`INSERT INTO redemptions(id, user_id, item_id, item_name, points, status, created_at, updated_at)
      VALUES(?, ?, 'gift-special-score', '专属曲谱兑换券', 300, 'pending', ?, ?)`).run(crypto.randomUUID(), student.id, now, now)
    /* Kimi:24h 内 2 次共 400 token,其中 1 失败;另 1 次落在本月内(月初钳制,避免跨月 flake)。 */
    seedKimiCall(db, { id: 'm1', userId: student.id, status: 'succeeded', totalTokens: 150 })
    seedKimiCall(db, { id: 'm2', userId: student.id, status: 'failed', totalTokens: 250 })
    /* Kimi:24h 内 2 次共 400 token,其中 1 失败;另 1 次尽量落在本月内(月初 1–3 号钳制到本月 1 号,避免跨月 flake)。 */
    const m3At = (() => {
      const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000)
      const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0)
      return (threeDaysAgo >= monthStart ? threeDaysAgo : monthStart).toISOString()
    })()
    seedKimiCall(db, { id: 'm3', userId: student.id, status: 'succeeded', totalTokens: 100, createdAt: m3At })
    const m3Within24h = Date.now() - new Date(m3At).getTime() < 86_400_000
    seedKimiCall(db, { id: 'mm-overview', userId: student.id, status: 'succeeded', provider: 'minimax' })
    /* 待清理过期媒体 1 */
    db.prepare(`INSERT INTO media_files(id, user_id, kind, path, bytes, sha256, mime_type, state, uploaded_at, expires_at, created_at)
      VALUES(?, ?, 'practice-video', '/media/x/y.mp4', 100, ?, 'video/mp4', 'available', ?, '2020-01-01T00:00:00.000Z', ?)`)
      .run(crypto.randomUUID(), student.id, 'h'.repeat(64), now, now)

    const res = await call(base, 'GET', '/api/v1/admin/system/overview', admin)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.deepEqual(data.today, { activeLearners: 1, practiceSessions: 2 })
    assert.equal(data.videos.pendingReview, 1)
    assert.deepEqual(data.aiTasks.review, { queued: 1, running: 1, failed24h: 1 })
    assert.deepEqual(data.aiTasks.assets, { queued: 0, running: 0, failed: 1 })
    assert.equal(data.gifts.pending, 1)
    /* 月初钳制使 m3 仍在本月(monthTokens 恒 400);若钳制后落进 24h 窗口,24h 口径同步折算。 */
    assert.equal(data.kimi.calls24h, m3Within24h ? 3 : 2)
    assert.equal(data.kimi.failed24h, 1)
    assert.equal(data.kimi.tokens24h, m3Within24h ? 400 : 200, '失败调用没有 token 数')
    assert.equal(data.kimi.monthTokens, 400, '本月口径含月初调用')
    assert.ok(typeof data.kimi.monthlyBudget === 'number' && data.kimi.monthlyBudget > 0)
    assert.equal(data.storage.expiredPending, 1)
    assert.equal(data.backup.count, 0)
    assert.equal(data.backup.lastAt, null)
    assert.ok(data.aiTasks.assets)
  } finally {
    server.close()
  }
})

/* ── P5c 受控运维(规格 §4.4) ── */

test('P5c AI 暂停:点评任务保持排队、同步 Kimi 调用被拦截,恢复后开关回落', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)

    const pause = await call(base, 'POST', '/api/v1/admin/system/ai-consumption', admin, { paused: true })
    assert.equal(pause.status, 200)
    assert.equal((await pause.json()).aiPaused, true)

    /* 排队的点评任务:执行器不认领、不发起 Kimi 调用,状态保持 queued */
    const now = nowIso()
    db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, created_at, updated_at)
      VALUES('job-pause', 'v-none', ?, 1, 'queued', ?, ?)`).run(student.id, now, now)
    const claimed = await runVideoReviewJob(db, 'job-pause')
    assert.equal(claimed, null)
    assert.equal(db.prepare("SELECT status FROM video_review_jobs WHERE id = 'job-pause'").get().status, 'queued')

    /* 同步 Kimi 调用(识谱/海报等共用入口):一律 KIMI_PAUSED,不触网 */
    await assert.rejects(
      () => callKimiJson({ prompt: 'x', schema: { type: 'object' }, db, userId: student.id }),
      (error) => error.code === 'KIMI_PAUSED',
    )

    const health = await (await call(base, 'GET', '/api/v1/admin/system/health', admin)).json()
    assert.equal(health.ops.aiPaused, true)
    const overview = await (await call(base, 'GET', '/api/v1/admin/system/overview', admin)).json()
    assert.equal(overview.ops.aiPaused, true)

    const resume = await call(base, 'POST', '/api/v1/admin/system/ai-consumption', admin, { paused: false })
    assert.equal(resume.status, 200)
    assert.equal((await resume.json()).aiPaused, false)

    const actions = db.prepare("SELECT action FROM audit_logs WHERE action IN ('admin.ai-pause', 'admin.ai-resume') ORDER BY created_at").all()
    assert.deepEqual(actions.map((row) => row.action), ['admin.ai-pause', 'admin.ai-resume'])

    const bad = await call(base, 'POST', '/api/v1/admin/system/ai-consumption', admin, { paused: 'yes' })
    assert.equal(bad.status, 400)
  } finally {
    server.close()
  }
})

test('P5c 维护模式:非管理员业务请求 503,登录/健康可用,管理员全通,关闭后恢复', async () => {
  const { db, server, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)

    const on = await call(base, 'POST', '/api/v1/admin/system/maintenance', admin, { enabled: true })
    assert.equal(on.status, 200)
    assert.equal((await on.json()).maintenance, true)

    /* 学员业务请求被拦截 */
    const blocked = await call(base, 'GET', '/api/v1/videos', student.cookie)
    assert.equal(blocked.status, 503)
    assert.equal((await blocked.json()).code, 'maintenance')
    /* 学员管理端请求同样 503(优先于 403) */
    assert.equal((await call(base, 'GET', '/api/v1/admin/system/health', student.cookie)).status, 503)
    /* 开放路径:whoami / 重新登录 / 健康探活 不受影响 */
    assert.equal((await call(base, 'GET', '/api/v1/me', student.cookie)).status, 200)
    assert.equal((await call(base, 'POST', '/api/v1/auth/login', '', { username: 'xiaomei', password: 'secret66' })).status, 200)
    assert.equal((await fetch(`${base}/api/health`)).status, 200)
    /* 管理员全通(以便恢复) */
    assert.equal((await call(base, 'GET', '/api/v1/admin/system/health', admin)).status, 200)

    const off = await call(base, 'POST', '/api/v1/admin/system/maintenance', admin, { enabled: false })
    assert.equal(off.status, 200)
    assert.equal((await off.json()).maintenance, false)
    assert.equal((await call(base, 'GET', '/api/v1/videos', student.cookie)).status, 200)

    const actions = db.prepare("SELECT action FROM audit_logs WHERE action IN ('admin.maintenance-on', 'admin.maintenance-off')").all()
    assert.deepEqual(actions.map((row) => row.action), ['admin.maintenance-on', 'admin.maintenance-off'])
  } finally {
    server.close()
  }
})

test('P5c 清理:dry-run 只盘点不删除,confirm CLEAN 才真正清扫并写审计', async () => {
  const { db, server, dir, base } = await startServer()
  try {
    const { student, admin } = await fixture(base, db)
    await withEnv({ MEDIA_DIR: join(dir, 'media') }, async () => {
      /* 8 天前的练习视频:文件 123 字节 + video_reviews 记录 */
      const videosDir = join(dir, 'media', student.id, 'videos')
      mkdirSync(videosDir, { recursive: true })
      writeFileSync(join(videosDir, 'old.mp4'), Buffer.alloc(123, 7))
      const past = new Date(Date.now() - 8 * 86_400_000).toISOString()
      const reviewId = crypto.randomUUID()
      db.prepare(`INSERT INTO video_reviews(id, user_id, title, status, file_path, created_at, updated_at)
        VALUES(?, ?, 'old.mp4', 'reviewed', ?, ?, ?)`)
        .run(reviewId, student.id, `/media/${student.id}/videos/old.mp4`, past, past)

      /* dry-run(缺省):只盘点 */
      const preview = await call(base, 'POST', '/api/v1/admin/system/cleanup', admin, {})
      assert.equal(preview.status, 200)
      const previewBody = await preview.json()
      assert.equal(previewBody.dryRun, true)
      assert.equal(previewBody.rowsCleared, 1)
      assert.equal(previewBody.bytes, 123)
      assert.ok(existsSync(join(videosDir, 'old.mp4')), 'dry-run 不删文件')
      assert.equal(db.prepare('SELECT file_path FROM video_reviews WHERE id = ?').get(reviewId).file_path, `/media/${student.id}/videos/old.mp4`, 'dry-run 不落库')

      /* 执行:缺 confirm 400 */
      const noConfirm = await call(base, 'POST', '/api/v1/admin/system/cleanup', admin, { dryRun: false }, 'cl-0')
      assert.equal(noConfirm.status, 400)

      /* 执行:confirm CLEAN */
      const run = await call(base, 'POST', '/api/v1/admin/system/cleanup', admin, { dryRun: false, confirm: 'CLEAN' }, 'cl-1')
      assert.equal(run.status, 200)
      const runBody = await run.json()
      assert.equal(runBody.rowsCleared, 1)
      assert.equal(runBody.bytes, 123)
      assert.ok(!existsSync(join(videosDir, 'old.mp4')), '执行后文件已删除')
      const row = db.prepare('SELECT file_path, media_state FROM video_reviews WHERE id = ?').get(reviewId)
      assert.equal(row.file_path, null)
      assert.equal(row.media_state, 'expired')
      const audit = db.prepare("SELECT payload_json FROM audit_logs WHERE action = 'admin.cleanup'").get()
      assert.ok(audit, '清理写审计')
      const payload = JSON.parse(audit.payload_json)
      assert.equal(payload.dryRun, false)
      assert.equal(payload.bytes, 123)

      /* 同 key 重放:返回首次结果,不重复审计 */
      const replay = await call(base, 'POST', '/api/v1/admin/system/cleanup', admin, { dryRun: false, confirm: 'CLEAN' }, 'cl-1')
      assert.equal(replay.status, 200)
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.cleanup'").get().n, 1)
    })
  } finally {
    server.close()
  }
})

test('P5c 备份下载:授权流式下载,路径穿越一律 404', async () => {
  const { db, server, dir, base } = await startServer()
  try {
    const { admin } = await fixture(base, db)
    const created = await call(base, 'POST', '/api/v1/admin/system/backup', admin, {}, 'bk-dl-1')
    assert.equal(created.status, 201)
    const backup = (await created.json()).backup

    const download = await call(base, 'GET', `/api/v1/admin/system/backups/${backup.id}/download`, admin)
    assert.equal(download.status, 200)
    assert.equal(download.headers.get('content-type'), 'application/octet-stream')
    assert.ok((download.headers.get('content-disposition') ?? '').includes('attachment'))
    const body = await download.arrayBuffer()
    assert.equal(body.byteLength, backup.bytes)
    assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action = 'admin.backup-download'").get(), '下载写审计')

    /* 穿越:登记一个 backupDir 之外的路径 → 404(不泄露文件系统信息) */
    const outside = join(dir, 'outside.db')
    writeFileSync(outside, 'x')
    db.prepare('INSERT INTO admin_backups(id, path, bytes, kind, created_at) VALUES(?, ?, ?, ?, ?)')
      .run('evil-1', outside, 1, 'manual', nowIso())
    const evil = await call(base, 'GET', '/api/v1/admin/system/backups/evil-1/download', admin)
    assert.equal(evil.status, 404)
  } finally {
    server.close()
  }
})

test('P5c health 只读环境块:路径/HTTPS 标注/上游来源/主密钥可用性如实呈现', async () => {
  const { db, server, dir, base } = await startServer()
  try {
    const { admin } = await fixture(base, db)
    const res = await call(base, 'GET', '/api/v1/admin/system/health', admin)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.deepEqual(data.ops, { aiPaused: false, maintenance: false })
    assert.equal(data.env.paths.db, ':memory:')
    assert.equal(data.env.paths.backups, join(dir, 'backups'))
    assert.ok(typeof data.env.paths.media === 'string')
    assert.ok(data.env.https.note.includes('nginx'), 'HTTPS 应用层不可测如实标注')
    assert.equal(data.env.https.secureCookie, false)
    assert.equal(data.env.upstream.kimiBaseUrlSource, 'default')
    assert.deepEqual(data.env.upstream.minimax, {
      configured: false,
      keySource: 'none',
      model: 'image-01-live',
      modelSource: 'default',
      baseUrl: 'https://api.minimaxi.com',
      baseUrlSource: 'default',
    }, 'MiniMax 上游状态必须报告有效来源但不暴露密钥')
    assert.equal(data.env.secrets.configMasterKeyAvailable, true)
    /* 环境块不含任何密钥明文形状 */
    assert.ok(!JSON.stringify(data.env).includes('sk-'), '环境块绝不带 Key')
  } finally {
    server.close()
  }
})

test('P5c 生产备份目录可由 BACKUP_DIR 统一覆盖数据目录默认值', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-backup-dir-env-'))
  const previous = process.env.BACKUP_DIR
  process.env.BACKUP_DIR = join(dir, 'outside-backups')
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db, dbPath: ':memory:', dataDir: dir }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const { admin } = await fixture(base, db, 'backup-dir-env')
    const data = await (await call(base, 'GET', '/api/v1/admin/system/health', admin)).json()
    assert.equal(data.env.paths.backups, process.env.BACKUP_DIR)
  } finally {
    if (previous === undefined) delete process.env.BACKUP_DIR
    else process.env.BACKUP_DIR = previous
    server.close()
  }
})

test('P5c health 报告注入媒体目录与可选 MiniMax speech 就绪度', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'tingxian-health-media-'))
  const { db, server, base } = await startServer({ mediaDir })
  try {
    const { admin } = await fixture(base, db, 'speech-health')
    await withEnv({
      MINIMAX_API_KEY: 'minimax-speech-health-key',
      MINIMAX_SPEECH_MODEL: 'speech-2.8-hd',
      MINIMAX_BASE_URL: 'https://speech.example.test',
      MEDIA_DIR: '/must-not-win-over-injection',
    }, async () => {
      const data = await (await call(base, 'GET', '/api/v1/admin/system/health', admin)).json()
      assert.equal(data.env.paths.media, mediaDir)
      assert.deepEqual(data.env.storage.media, { ready: true, reason: null })
      assert.deepEqual(data.env.upstream.minimaxSpeech, {
        configured: true,
        ready: true,
        reason: null,
        keySource: 'env',
        model: 'speech-2.8-hd',
        modelSource: 'env',
        baseUrl: 'https://speech.example.test',
        baseUrlSource: 'env',
      })
      assert.ok(!JSON.stringify(data.env).includes('minimax-speech-health-key'))
    })
  } finally {
    server.close()
    rmSync(mediaDir, { recursive: true, force: true })
  }
})

test('MiniMax 健康视图报告 env / 后台配置来源，但绝不泄露 Key', async () => {
  const { db, server, base } = await startServer()
  try {
    const { admin } = await fixture(base, db, 'minimax-health-env')
    await withEnv({
      MINIMAX_API_KEY: 'minimax-secret-env-value',
      MINIMAX_IMAGE_MODEL: 'image-01-live',
      MINIMAX_BASE_URL: 'https://images.example.test',
    }, async () => {
      const res = await call(base, 'GET', '/api/v1/admin/system/health', admin)
      assert.equal(res.status, 200)
      const data = await res.json()
      assert.deepEqual(data.env.upstream.minimax, {
        configured: true,
        keySource: 'env',
        model: 'image-01-live',
        modelSource: 'env',
        baseUrl: 'https://images.example.test',
        baseUrlSource: 'env',
      })
      assert.ok(!JSON.stringify(data.env).includes('minimax-secret-env-value'))
    })

    const config = await (await call(base, 'GET', '/api/v1/admin/config', admin)).json()
    const published = await call(base, 'PATCH', '/api/v1/admin/config', admin, {
      expectedRevision: config.revision,
      changes: {
        'minimax.apiKey': 'minimax-secret-db-value',
        'minimax.imageModel': 'image-01-live',
        'minimax.baseUrl': 'https://db-images.example.test',
      },
    })
    assert.equal(published.status, 200)
    await withEnv({ MINIMAX_API_KEY: undefined, MINIMAX_IMAGE_MODEL: undefined, MINIMAX_BASE_URL: undefined }, async () => {
      const res = await call(base, 'GET', '/api/v1/admin/system/health', admin)
      assert.equal(res.status, 200)
      const data = await res.json()
      assert.deepEqual(data.env.upstream.minimax, {
        configured: true,
        keySource: 'db',
        model: 'image-01-live',
        modelSource: 'published',
        baseUrl: 'https://db-images.example.test',
        baseUrlSource: 'published',
      })
      assert.ok(!JSON.stringify(data.env).includes('minimax-secret-db-value'))

      db.prepare("UPDATE admin_config SET value = 'broken-ciphertext' WHERE key = 'minimax_api_key'").run()
      const damaged = await (await call(base, 'GET', '/api/v1/admin/system/health', admin)).json()
      assert.equal(damaged.env.upstream.minimax.configured, false, '无法解密的 Key 不能误报为可用')
      assert.equal(damaged.env.upstream.minimax.keySource, 'db', '仍标明故障配置来自后台，便于管理员修复')
      assert.ok(!JSON.stringify(damaged.env).includes('broken-ciphertext'))
    })
  } finally {
    server.close()
  }
})

test('P5c-3 审计分页:page/pageSize/total 与动作过滤(q)', async () => {
  const { db, server, base } = await startServer()
  try {
    const { adminId, admin } = await fixture(base, db)
    for (let i = 0; i < 25; i += 1) writeAudit(db, adminId, i % 2 === 0 ? 'admin.cleanup' : 'admin.ai-pause', null, { i })

    const page1 = await (await call(base, 'GET', '/api/v1/admin/audit-logs?page=1&pageSize=10', admin)).json()
    assert.equal(page1.logs.length, 10)
    assert.equal(page1.page, 1)
    assert.equal(page1.pageSize, 10)
    assert.equal(page1.total, 25)

    const page3 = await (await call(base, 'GET', '/api/v1/admin/audit-logs?page=3&pageSize=10', admin)).json()
    assert.equal(page3.logs.length, 5)
    /* 页间不重叠(同毫秒行由 id 决胜,顺序确定) */
    const ids1 = new Set(page1.logs.map((row) => row.id))
    assert.ok(page3.logs.every((row) => !ids1.has(row.id)), '页间不重叠')

    /* 动作过滤:子串匹配 action */
    const filtered = await (await call(base, 'GET', '/api/v1/admin/audit-logs?q=cleanup&pageSize=100', admin)).json()
    assert.equal(filtered.total, 13)
    assert.equal(filtered.logs.length, 13)
    assert.ok(filtered.logs.every((row) => row.action.includes('cleanup')))

    /* 无参数等价旧行为(前 50 条),total 如实 */
    const legacy = await (await call(base, 'GET', '/api/v1/admin/audit-logs', admin)).json()
    assert.equal(legacy.logs.length, 25)
    assert.equal(legacy.total, 25)
  } finally {
    server.close()
  }
})

test('审计四维筛选:from/to/actorId/action/result 单维与组合过滤、行内 result/显示名、actors 候选', async () => {
  const { db, server, base } = await startServer()
  try {
    const { adminId, admin } = await fixture(base, db, 'audit4-student')
    const teacherId = insertUser(db, { username: 'teacher-li', password: 'secret66', roles: ['teacher'], displayName: '李老师' })
    /* 直接落库以控制 created_at(与 writeAudit 同一张表同一种写法) */
    const seedAudit = (id, actorId, action, createdAt) => db.prepare(
      'INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, NULL, ?, ?)',
    ).run(id, actorId, action, '{}', createdAt)
    seedAudit('a-1', adminId, 'admin.cleanup', '2026-09-10T08:00:00.000Z')
    seedAudit('a-2', adminId, 'admin.ai-pause', '2026-09-15T08:00:00.000Z')
    seedAudit('a-3', teacherId, 'comic.script-failed', '2026-09-20T08:00:00.000Z')
    seedAudit('a-4', teacherId, 'teacher.authz-denied', '2026-09-25T08:00:00.000Z')
    seedAudit('a-5', adminId, 'admin.cleanup', '2026-10-01T08:00:00.000Z')

    const get = async (query) => {
      const res = await call(base, 'GET', `/api/v1/admin/audit-logs?pageSize=100${query ? `&${query}` : ''}`, admin)
      assert.equal(res.status, 200, `查询 ${query} 应 200`)
      return res.json()
    }
    const idsOf = (data) => data.logs.map((row) => row.id).sort()

    /* 日期范围:闭区间,纯日期 to 覆盖 UTC 当日全天 */
    assert.deepEqual(idsOf(await get('from=2026-09-15&to=2026-09-25')), ['a-2', 'a-3', 'a-4'])
    /* from/to 也接受完整时间戳 */
    assert.deepEqual(idsOf(await get('from=2026-09-15T00:00:00Z&to=2026-09-15T23:59:59Z')), ['a-2'])
    /* 操作者精确过滤 */
    assert.deepEqual(idsOf(await get(`actorId=${teacherId}`)), ['a-3', 'a-4'])
    /* 操作类型精确过滤(区别于 q 的子串匹配) */
    assert.deepEqual(idsOf(await get('action=admin.cleanup')), ['a-1', 'a-5'])
    /* 结果过滤:-failed 后缀动作与 teacher.authz-denied 计为失败 */
    assert.deepEqual(idsOf(await get('result=failed')), ['a-3', 'a-4'])
    assert.deepEqual(idsOf(await get('result=succeeded')), ['a-1', 'a-2', 'a-5'])
    /* 组合:操作者 + 结果 + 日期范围三维交集 */
    assert.deepEqual(idsOf(await get(`actorId=${teacherId}&result=failed&from=2026-09-21&to=2026-09-30`)), ['a-4'])
    /* 四维 + 关键字同时生效 */
    assert.deepEqual(idsOf(await get('action=admin.cleanup&result=succeeded&from=2026-09-01&to=2026-09-30&q=clean')), ['a-1'])

    /* 每行带推导的 result 与操作者显示名;actors 候选不受筛选影响且含显示名 */
    const all = await get('')
    assert.equal(all.logs.find((row) => row.id === 'a-3').result, 'failed')
    assert.equal(all.logs.find((row) => row.id === 'a-3').actorDisplayName, '李老师')
    assert.equal(all.logs.find((row) => row.id === 'a-1').result, 'succeeded')
    assert.equal(all.logs.find((row) => row.id === 'a-1').actorDisplayName, 'admin')
    assert.deepEqual(all.actors.map((actor) => actor.id).sort(), [adminId, teacherId].sort())
    assert.equal(all.actors.find((actor) => actor.id === teacherId).displayName, '李老师')

    /* 非法参数如实 400,不静默忽略 */
    assert.equal((await call(base, 'GET', '/api/v1/admin/audit-logs?from=not-a-date', admin)).status, 400)
    assert.equal((await call(base, 'GET', '/api/v1/admin/audit-logs?to=2026-13-99', admin)).status, 400)
    assert.equal((await call(base, 'GET', '/api/v1/admin/audit-logs?result=unknown', admin)).status, 400)
  } finally {
    server.close()
  }
})
