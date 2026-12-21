/**
 * P4c 安全项(规格 §4.5 第 4-6 条):
 * - POST /auth/reauth 重认证端点;敏感管理操作 5 分钟窗口;
 * - 非 GET 的 /api/* 跨 Origin 拒绝(CSRF);
 * - 登录限速:同 IP+用户名连续失败 ≥5 次锁 10 分钟;
 * - 管理 API 统一 no-store。
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { seedAccounts } from './seed.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  seedAccounts(db)
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function call(base, method, path, cookie, body, extraHeaders = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

/** 只登录,不做重认证(本文件要分别测两种状态)。 */
async function login(base, username, password) {
  const res = await call(base, 'POST', '/api/v1/auth/login', null, { username, password })
  assert.equal(res.status, 200, `${username} 登录失败`)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

async function reauth(base, cookie, password) {
  return call(base, 'POST', '/api/v1/auth/reauth', cookie, { password })
}

test('重认证端点:未登录 401;错密码 401;对密码 200 并写入会话窗口', async () => {
  const { db, server, base } = await startServer()
  try {
    assert.equal((await reauth(base, null, '123456')).status, 401)
    const ken = await login(base, 'ken', '123456')
    const wrong = await reauth(base, ken, 'wrong-pass')
    assert.equal(wrong.status, 401)
    assert.equal((await wrong.json()).error, '密码不正确')
    const ok = await reauth(base, ken, '123456')
    assert.equal(ok.status, 200)
    assert.ok((await ok.json()).reauthenticatedAt)
    const kenId = db.prepare("SELECT id FROM users WHERE username = 'ken'").get().id
    const row = db.prepare('SELECT reauthenticated_at FROM auth_sessions WHERE user_id = ?').get(kenId)
    assert.ok(row.reauthenticated_at, '会话已记录重认证时间')
  } finally {
    server.close()
  }
})

test('敏感操作无重认证一律 403 reauth-required;窗口内放行', async () => {
  const { db, server, base } = await startServer()
  try {
    const ken = await login(base, 'ken', '123456')
    const testId = db.prepare("SELECT id FROM users WHERE username = 'test'").get().id

    // 重置密码:无重认证 403
    let res = await call(base, 'POST', `/api/v1/admin/users/${testId}/reset-password`, ken, { newPassword: 'newpass88' }, { 'idempotency-key': 'rp-1' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'reauth-required')

    // admin 角色授予/撤回:无重认证 403
    res = await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, ken, { role: 'admin', action: 'grant' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'reauth-required')
    res = await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, ken, { role: 'admin', action: 'revoke' })
    assert.equal(res.status, 403)

    // 非 admin 角色(teacher)不受重认证限制
    res = await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, ken, { role: 'teacher', action: 'grant' })
    assert.equal(res.status, 200, '授予 teacher 不需要重认证')
    res = await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, ken, { role: 'teacher', action: 'revoke' })
    assert.equal(res.status, 200)

    // 整库恢复:无重认证 403(先于 Idempotency-Key 校验)
    res = await call(base, 'POST', '/api/v1/admin/system/restore', ken, { confirm: 'RESTORE', backupId: 'x' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'reauth-required')

    // 配置发布:任何 secret 字段都需要重认证
    const config = await (await call(base, 'GET', '/api/v1/admin/config', ken)).json()
    res = await call(base, 'PATCH', '/api/v1/admin/config', ken, { expectedRevision: config.revision, changes: { 'kimi.apiKey': 'sk-test' } })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'reauth-required')
    res = await call(base, 'PATCH', '/api/v1/admin/config', ken, { expectedRevision: config.revision, changes: { 'minimax.apiKey': 'minimax-test-key' } })
    assert.equal(res.status, 403, 'MiniMax Key 同样需要重认证')
    assert.equal((await res.json()).code, 'reauth-required')

    // 旧 Kimi Key 写入口同样不能绕过重认证
    res = await call(base, 'PUT', '/api/v1/admin/kimi-config', ken, { apiKey: 'sk-test-key-1234567890' }, { 'idempotency-key': 'legacy-key-put' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'reauth-required')
    res = await call(base, 'DELETE', '/api/v1/admin/kimi-config', ken, {}, { 'idempotency-key': 'legacy-key-delete' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'reauth-required')

    res = await call(base, 'PATCH', '/api/v1/admin/config', ken, { expectedRevision: config.revision, changes: { 'basic.defaultDailyGoalMinutes': 20 } })
    assert.equal(res.status, 200, '普通配置发布不需要重认证')

    // 重认证后窗口内:重置密码不再被 403 拦截(短密码走到正常 400 校验)
    assert.equal((await reauth(base, ken, '123456')).status, 200)
    res = await call(base, 'POST', `/api/v1/admin/users/${testId}/reset-password`, ken, { newPassword: 'x' }, { 'idempotency-key': 'rp-2' })
    assert.equal(res.status, 400, '通过重认证门后进入正常参数校验')
    assert.equal((await res.json()).error, '新密码至少 6 位')

    // 窗口内:整库恢复不再 403(缺 Idempotency-Key → 400)
    res = await call(base, 'POST', '/api/v1/admin/system/restore', ken, { confirm: 'RESTORE', backupId: 'x' })
    assert.equal(res.status, 400)

    // 窗口内:含密钥的配置发布不再 403(sk-test 非合法 Key → 422 校验失败也算过门)
    res = await call(base, 'PATCH', '/api/v1/admin/config', ken, { expectedRevision: config.revision + 1, changes: { 'kimi.apiKey': 'sk-test' } })
    assert.notEqual(res.status, 403, '重认证后不再被 reauth-required 拦截')
    res = await call(base, 'PATCH', '/api/v1/admin/config', ken, { expectedRevision: config.revision + 1, changes: { 'minimax.apiKey': 'short' } })
    assert.notEqual(res.status, 403, 'MiniMax Key 重认证后进入正常配置校验')
    res = await call(base, 'PUT', '/api/v1/admin/kimi-config', ken, { apiKey: 'bad-key' }, { 'idempotency-key': 'legacy-key-put-after-reauth' })
    assert.equal(res.status, 400, '旧写入口重认证后进入正常 Key 校验')
  } finally {
    server.close()
  }
})

test('CSRF:/api/* 非 GET 请求 Origin 跨站拒绝;同源或无 Origin 放行', async () => {
  const { server, base } = await startServer()
  try {
    // 跨站 Origin → 403 bad-origin
    let res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'ken', password: '123456' }, { origin: 'https://evil.example.com' })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).code, 'bad-origin')

    // 无 Origin(非浏览器客户端)→ 放行
    res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'ken', password: '123456' })
    assert.equal(res.status, 200)

    // 同源 Origin(与 Host 一致)→ 放行
    res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'ken', password: '123456' }, { origin: base })
    assert.equal(res.status, 200)

    // GET 不受 Origin 限制
    res = await call(base, 'GET', '/api/v1/capabilities', null, undefined, { origin: 'https://evil.example.com' })
    assert.equal(res.status, 200)
  } finally {
    server.close()
  }
})

test('登录限速:同 IP+用户名连续失败 5 次锁定;其他用户名不受影响', async () => {
  const { server, base } = await startServer()
  try {
    // 注册两个独立用户(注册即登录,不影响限速计数)
    for (const username of ['rluser1', 'rluser2']) {
      const res = await call(base, 'POST', '/api/v1/auth/register', null, { username, password: 'secret66' })
      assert.equal(res.status, 201)
    }
    // 前 4 次失败仍是统一 401 口径
    for (let i = 0; i < 4; i += 1) {
      const res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'rluser1', password: 'bad' })
      assert.equal(res.status, 401, `第 ${i + 1} 次失败应为 401`)
    }
    // 第 5 次失败触发锁定 → 429
    let res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'rluser1', password: 'bad' })
    assert.equal(res.status, 429)
    assert.equal((await res.json()).code, 'login-rate-limited')
    // 锁定期间连正确密码也拒绝
    res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'rluser1', password: 'secret66' })
    assert.equal(res.status, 429)
    // 其他用户名不受影响
    res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'rluser2', password: 'bad' })
    assert.equal(res.status, 401)
    res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'rluser2', password: 'secret66' })
    assert.equal(res.status, 200, '其他用户正常登录且成功清零计数')
  } finally {
    server.close()
  }
})

test('管理 API 统一 no-store;学员 API 不受影响', async () => {
  const { server, base } = await startServer()
  try {
    const ken = await login(base, 'ken', '123456')
    const res = await call(base, 'GET', '/api/v1/admin/users', ken)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('cache-control') ?? '', /no-store/)

    const test2 = await login(base, 'test', 'test')
    const learner = await call(base, 'GET', '/api/v1/me', test2)
    assert.equal(learner.status, 200)
    assert.ok(!/no-store/.test(learner.headers.get('cache-control') ?? ''), '学员 API 未被误加 no-store')
  } finally {
    server.close()
  }
})
