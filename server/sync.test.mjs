/** 规格 14.4 + 14.8:练习/打卡端点、幂等重放、事务化积分发放。 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { nowIso, openDatabase } from './db.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(base, username = 'xueyuan') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '学员' }),
  })
  assert.equal(res.status, 201)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

function post(base, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify(body),
  })
}

function shanghaiToday() {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

test('打卡发 20 积分;同一 Idempotency-Key 重放返回相同结果且不重复加分', async () => {
  const { server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const date = shanghaiToday()
    const first = await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30 }, 'checkin-req-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.points, 20)
    assert.deepEqual(firstBody.awarded, [{ type: 'checkin', amount: 20, referenceId: `checkin:${date}` }])

    const replay = await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30 }, 'checkin-req-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '重放必须返回与首次完全相同的响应体')

    const progress = await (await fetch(`${base}/api/v1/progress`, { headers: { cookie } })).json()
    assert.equal(progress.points, 20)
    assert.equal(progress.streak, 1)
  } finally {
    server.close()
  }
})

test('同一天换了 mutation key 重发打卡也不重复加分(唯一约束兜底)', async () => {
  const { server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const date = shanghaiToday()
    await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30 }, 'key-a')
    const again = await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 45 }, 'key-b')
    assert.equal(again.status, 200)
    const body = await again.json()
    assert.equal(body.alreadyCheckedIn, true)
    assert.equal(body.points, 20)
  } finally {
    server.close()
  }
})

test('连续第 3 天打卡触发里程碑 +10,积分与流水一致', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const userId = db.prepare('SELECT id FROM users WHERE username = ?').get('xueyuan').id
    const now = nowIso()
    // 补齐前两天打卡与对应流水
    for (const [date] of [['2026-09-11'], ['2026-09-12']]) {
      db.prepare('INSERT INTO checkins(id, user_id, date, source, minutes, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, date, 'timer', 30, now)
      db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, 'checkin', 20, `checkin:${date}`, now)
    }
    const res = await post(base, '/api/v1/checkins', cookie, { date: '2026-09-13', source: 'timer', minutes: 30 }, 'key-day3')
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.equal(body.streak, 3)
    assert.deepEqual(body.awarded, [
      { type: 'checkin', amount: 20, referenceId: 'checkin:2026-09-13' },
      { type: 'milestone', amount: 10, referenceId: 'milestone:3:2026-09-13' },
    ])
    assert.equal(body.points, 70)
    const ledger = await (await fetch(`${base}/api/v1/point-ledger`, { headers: { cookie } })).json()
    assert.equal(ledger.entries.length, 4)
  } finally {
    server.close()
  }
})

test('练习会话幂等:同一 key 重放返回同一条记录,表里只有一行', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const payload = { seconds: 1800, startedAt: '2026-09-13T01:00:00.000Z', endedAt: '2026-09-13T01:30:00.000Z', source: 'timer' }
    const first = await post(base, '/api/v1/practice-sessions', cookie, payload, 'sess-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    const replay = await post(base, '/api/v1/practice-sessions', cookie, payload, 'sess-1')
    assert.deepEqual(await replay.json(), firstBody)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_sessions').get().n, 1)

    const progress = await (await fetch(`${base}/api/v1/progress`, { headers: { cookie } })).json()
    assert.equal(progress.totalSeconds, 1800)
  } finally {
    server.close()
  }
})

test('权限与请求约束:未登录 401;缺 Idempotency-Key 400;跨用户同键各自幂等成功', async () => {
  const { server, base } = await startServer()
  try {
    const date = shanghaiToday()
    const anon = await post(base, '/api/v1/checkins', '', { date, minutes: 30 }, 'k1')
    assert.equal(anon.status, 401)

    const cookieA = await loginStudent(base, 'user-a')
    const noKey = await post(base, '/api/v1/checkins', cookieA, { date, minutes: 30 })
    assert.equal(noKey.status, 400)

    // 键空间按用户隔离(2026-09-18 迁移):客户端固定键 checkin:<date> 不含用户标识,
    // 同设备/同库第二个用户用同键必须能各自打卡,不再 409
    const first = await post(base, '/api/v1/checkins', cookieA, { date, minutes: 30 }, 'shared-key')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    const cookieB = await loginStudent(base, 'user-b')
    const second = await post(base, '/api/v1/checkins', cookieB, { date, minutes: 30 }, 'shared-key')
    assert.equal(second.status, 201, '跨用户同键各自幂等,互不冲突')

    // A 重放仍返回自己的首次结果,不会串到 B 的
    const replay = await post(base, '/api/v1/checkins', cookieA, { date, minutes: 30 }, 'shared-key')
    assert.deepEqual(await replay.json(), firstBody)
  } finally {
    server.close()
  }
})

test('P11 请求体指纹:同一 key + 相同请求体(键序不同也算相同)重放首次响应,不重复执行', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const date = shanghaiToday()
    const first = await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30, marker: 'p0-plaintext-marker' }, 'fp-key-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.points, 20)

    // 同一请求体、键顺序不同:指纹一致,必须返回与首次完全相同的响应
    const replay = await post(base, '/api/v1/checkins', cookie, { minutes: 30, marker: 'p0-plaintext-marker', source: 'timer', date }, 'fp-key-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '相同请求体的重放必须返回首次完全相同的响应体')

    // 指纹随首次结果存入 sync_mutations:只存 v2 HMAC 摘要,不落请求体明文
    const rawRow = db.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id = ?').get('fp-key-1')
    const stored = JSON.parse(rawRow.result_json)
    assert.equal(typeof stored.requestFingerprintV2, 'string')
    assert.ok(stored.requestFingerprintV2.startsWith('v2.'))
    assert.ok(!rawRow.result_json.includes('"requestFingerprint"'), '不得再落库旧明文指纹字段')
    assert.ok(!rawRow.result_json.includes('p0-plaintext-marker'), '请求体内容不得随幂等记录落库')

    // 没有重复执行:积分仍是 20
    const progress = await (await fetch(`${base}/api/v1/progress`, { headers: { cookie } })).json()
    assert.equal(progress.points, 20)
  } finally {
    server.close()
  }
})

test('P11 请求体指纹:同一 key + 不同请求体 409 且不执行;不同 key 互不影响', async () => {
  const { server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const date = shanghaiToday()
    const first = await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30 }, 'fp-key-2')
    assert.equal(first.status, 201)

    // 同一 key 换了请求体:409,fn 不执行,积分不变
    const conflict = await post(base, '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 45 }, 'fp-key-2')
    assert.equal(conflict.status, 409)
    assert.match((await conflict.json()).error, /请求体/)
    let progress = await (await fetch(`${base}/api/v1/progress`, { headers: { cookie } })).json()
    assert.equal(progress.points, 20, '409 冲突请求不得重复执行')

    // 不同 key 互不影响:新 key 带自己的请求体正常执行(前一天打卡,连续 2 天无里程碑)
    const yesterday = new Date(Date.now() + 8 * 3_600_000 - 24 * 3_600_000).toISOString().slice(0, 10)
    const other = await post(base, '/api/v1/checkins', cookie, { date: yesterday, source: 'timer', minutes: 15 }, 'fp-key-3')
    assert.equal(other.status, 201)
    progress = await (await fetch(`${base}/api/v1/progress`, { headers: { cookie } })).json()
    assert.equal(progress.points, 40)
  } finally {
    server.close()
  }
})
