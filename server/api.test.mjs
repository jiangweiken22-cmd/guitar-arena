/** 规格 14.1 认证端点测试:注册/登录/登出/me/改密 + Cookie 与安全口径。 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { publishConfigChanges } from './config-center.mjs'
import { nowIso, openDatabase } from './db.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return { db, server, base }
}

function cookieOf(response) {
  const raw = response.headers.get('set-cookie') ?? ''
  return raw.split(';')[0]
}

async function registerUser(base, { username = 'xiaoyu', password = 'secret66', displayName = '小雨' } = {}) {
  return fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, displayName }),
  })
}

test('健康检查无需登录,返回 ok 与服务名(部署探活用)', async () => {
  const { server, base } = await startServer()
  try {
    const res = await fetch(`${base}/api/health`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.service, 'tingxian-api')
    assert.ok(typeof body.time === 'string')
  } finally {
    server.close()
  }
})

test('旧漫画学员 API 已不存在', async () => {
  const { server, base } = await startServer()
  try {
    const res = await fetch(`${base}/api/v1/comics/today`)
    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: '接口不存在' })
  } finally {
    server.close()
  }
})

test('注册后即登录,me 返回当前用户,登出后 me 变 401', async () => {
  const { server, base } = await startServer()
  try {
    const created = await registerUser(base)
    assert.equal(created.status, 201)
    const { user } = await created.json()
    assert.equal(user.username, 'xiaoyu')
    assert.deepEqual(user.roles, ['learner'])
    const cookie = cookieOf(created)
    assert.match(cookie, /^tingxian_sid=/)

    const me = await fetch(`${base}/api/v1/me`, { headers: { cookie } })
    assert.equal(me.status, 200)
    assert.equal((await me.json()).user.username, 'xiaoyu')

    const out = await fetch(`${base}/api/v1/auth/logout`, { method: 'POST', headers: { cookie } })
    assert.equal(out.status, 200)
    const meAfter = await fetch(`${base}/api/v1/me`, { headers: { cookie } })
    assert.equal(meAfter.status, 401)
  } finally {
    server.close()
  }
})

test('Cookie 带 HttpOnly 与 SameSite=Lax;重复注册返回 409', async () => {
  const { server, base } = await startServer()
  try {
    const first = await registerUser(base)
    const setCookie = first.headers.get('set-cookie') ?? ''
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /SameSite=Lax/i)
    const dup = await registerUser(base)
    assert.equal(dup.status, 409)
  } finally {
    server.close()
  }
})

test('登录失败口径统一:未知账号/错误密码/被停用账号均为同一句 401', async () => {
  const { db, server, base } = await startServer()
  try {
    await registerUser(base, { username: 'ken', password: '123456' })
    const now = nowIso()
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run('u-disabled', 'stop', hashPassword('123456'), '停用学员', 'student', 'disabled', now, now)

    const attempts = [
      { username: 'nobody', password: '123456' },
      { username: 'ken', password: 'wrong-pass' },
      { username: 'stop', password: '123456' },
    ]
    const messages = new Set()
    for (const body of attempts) {
      const res = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      assert.equal(res.status, 401)
      messages.add((await res.json()).error)
    }
    assert.equal(messages.size, 1, '三种失败必须返回完全相同的提示')

    const ok = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'ken', password: '123456' }),
    })
    assert.equal(ok.status, 200)
  } finally {
    server.close()
  }
})

test('修改密码:原密码错误拒绝;改后旧密码失效、新密码可登录、其它会话被吊销', async () => {
  const { server, base } = await startServer()
  try {
    const created = await registerUser(base, { username: 'duo', password: 'first66' })
    const cookieA = cookieOf(created)
    const second = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'duo', password: 'first66' }),
    })
    const cookieB = cookieOf(second)
    assert.notEqual(cookieA, cookieB)

    const wrong = await fetch(`${base}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ oldPassword: 'nope', newPassword: 'second66' }),
    })
    assert.equal(wrong.status, 400)

    const changed = await fetch(`${base}/api/v1/auth/change-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ oldPassword: 'first66', newPassword: 'second66' }),
    })
    assert.equal(changed.status, 200)

    // 其它会话(cookieB)被吊销,当前会话(cookieA)保留
    assert.equal((await fetch(`${base}/api/v1/me`, { headers: { cookie: cookieB } })).status, 401)
    assert.equal((await fetch(`${base}/api/v1/me`, { headers: { cookie: cookieA } })).status, 200)

    const oldLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'duo', password: 'first66' }),
    })
    assert.equal(oldLogin.status, 401)
    const newLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'duo', password: 'second66' }),
    })
    assert.equal(newLogin.status, 200)
  } finally {
    server.close()
  }
})

test('注册参数校验:非法用户名 400,短密码 400', async () => {
  const { server, base } = await startServer()
  try {
    const badName = await registerUser(base, { username: '哈 喽', password: 'secret66' })
    assert.equal(badName.status, 400)
    const shortPass = await registerUser(base, { username: 'okname', password: '123' })
    assert.equal(shortPass.status, 400)
  } finally {
    server.close()
  }
})

test('开启注册审核:待审核不建会话、错误密码不泄露状态,管理员批准后才可登录', async () => {
  const { db, server, base } = await startServer()
  try {
    publishConfigChanges(db, { expectedRevision: 0, changes: { 'basic.registrationRequiresApproval': true }, actorId: null })
    const created = await registerUser(base, { username: 'pending-one', password: 'secret66', displayName: '待审核用户' })
    assert.equal(created.status, 202)
    assert.equal(created.headers.get('set-cookie'), null)
    const body = await created.json()
    assert.equal(body.registration.status, 'pending')

    const me = await fetch(`${base}/api/v1/me`)
    assert.equal(me.status, 401)

    const wrong = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'pending-one', password: 'wrong-pass' }),
    })
    assert.equal(wrong.status, 401)
    assert.equal((await wrong.json()).code, undefined)

    const waiting = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'pending-one', password: 'secret66' }),
    })
    assert.equal(waiting.status, 403)
    assert.equal((await waiting.json()).code, 'registration-pending')

    const adminId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(adminId, 'approval-admin', hashPassword('admin666'), '审核管理员', 'admin', 'active', now, now)
    db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(adminId, 'admin')
    const adminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'approval-admin', password: 'admin666' }),
    })
    assert.equal(adminLogin.status, 200)
    const adminCookie = cookieOf(adminLogin)
    const pendingId = db.prepare('SELECT id FROM users WHERE username = ?').get('pending-one').id
    const approved = await fetch(`${base}/api/v1/admin/users/${pendingId}/approve`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: adminCookie, 'idempotency-key': 'approve-pending-one' },
    })
    assert.equal(approved.status, 200)
    assert.equal((await approved.json()).user.status, 'active')
    const replay = await fetch(`${base}/api/v1/admin/users/${pendingId}/approve`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: adminCookie, 'idempotency-key': 'approve-pending-one' },
    })
    assert.equal(replay.status, 200)

    const loggedIn = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'pending-one', password: 'secret66' }),
    })
    assert.equal(loggedIn.status, 200)
  } finally {
    server.close()
  }
})

test('管理员拒绝注册后账号不能登录,重复拒绝保持幂等', async () => {
  const { db, server, base } = await startServer()
  try {
    publishConfigChanges(db, { expectedRevision: 0, changes: { 'basic.registrationRequiresApproval': true }, actorId: null })
    await registerUser(base, { username: 'pending-two', password: 'secret66' })
    const adminId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(adminId, 'reject-admin', hashPassword('admin666'), '拒绝管理员', 'admin', 'active', now, now)
    db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(adminId, 'admin')
    const adminLogin = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'reject-admin', password: 'admin666' }),
    })
    const adminCookie = cookieOf(adminLogin)
    const pendingId = db.prepare('SELECT id FROM users WHERE username = ?').get('pending-two').id
    const reject = await fetch(`${base}/api/v1/admin/users/${pendingId}/reject`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: adminCookie, 'idempotency-key': 'reject-pending-two' },
    })
    assert.equal(reject.status, 200)
    assert.equal((await reject.json()).user.status, 'disabled')
    const replay = await fetch(`${base}/api/v1/admin/users/${pendingId}/reject`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: adminCookie, 'idempotency-key': 'reject-pending-two' },
    })
    assert.equal(replay.status, 200)
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'pending-two', password: 'secret66' }),
    })
    assert.equal(login.status, 401)
    assert.equal((await login.json()).code, undefined)
  } finally {
    server.close()
  }
})
