/** P1 多角色模型:注册默认 learner、种子账号幂等、/me 角色与学员档案、admin 角色授予/撤回与审计。 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { openDatabase } from './db.mjs'
import { seedAccounts } from './seed.mjs'

async function startServer({ seed = false } = {}) {
  const db = openDatabase(':memory:')
  if (seed) seedAccounts(db)
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function cookieOf(response) {
  return (response.headers.get('set-cookie') ?? '').split(';')[0]
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function login(base, username, password) {
  const res = await call(base, 'POST', '/api/v1/auth/login', null, { username, password })
  assert.equal(res.status, 200, `${username} 登录失败`)
  const cookie = cookieOf(res)
  /* P4c:登录后顺手完成重认证,敏感管理操作测试不再各自补一次 */
  const reauth = await call(base, 'POST', '/api/v1/auth/reauth', cookie, { password })
  assert.equal(reauth.status, 200, `${username} 重认证失败`)
  return cookie
}

async function me(base, cookie) {
  const res = await call(base, 'GET', '/api/v1/me', cookie)
  assert.equal(res.status, 200)
  return (await res.json()).user
}

test('注册即 learner:roles 含 learner,学员档案落库(30 分钟 / Asia/Shanghai / 未完成引导)', async () => {
  const { db, server, base } = await startServer()
  try {
    const created = await call(base, 'POST', '/api/v1/auth/register', null, { username: 'xiaoyu', password: 'secret66', displayName: '小雨' })
    assert.equal(created.status, 201)
    const { user } = await created.json()
    assert.deepEqual(user.roles, ['learner'])

    const roles = db.prepare('SELECT role FROM user_roles WHERE user_id = ?').all(user.id).map((row) => row.role)
    assert.deepEqual(roles, ['learner'])
    const profile = db.prepare('SELECT * FROM learner_profiles WHERE user_id = ?').get(user.id)
    assert.equal(profile.daily_goal_minutes, 30)
    assert.equal(profile.timezone, 'Asia/Shanghai')
    assert.equal(profile.onboarding_completed_at, null)
    assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(user.id).role, 'student', 'users.role 镜像为旧名 student')

    const meUser = await me(base, cookieOf(created))
    assert.deepEqual(meUser.roles, ['learner'])
    assert.deepEqual(meUser.learnerProfile, { dailyGoalMinutes: 30, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null })
  } finally {
    server.close()
  }
})

test('种子账号幂等:两次启动不重复建号、不覆盖用户已改密码', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-seed-'))
  try {
    const dbPath = join(dir, 'live.db')
    const first = openDatabase(dbPath)
    seedAccounts(first)
    // 用户随后改了密码
    first.prepare("UPDATE users SET password_hash = 'user-changed' WHERE username = 'ken'").run()
    first.close()

    const second = openDatabase(dbPath)
    seedAccounts(second)
    assert.equal(second.prepare('SELECT COUNT(*) AS n FROM users').get().n, 4, '种子账号不重复创建')
    assert.equal(second.prepare('SELECT COUNT(*) AS n FROM user_roles').get().n, 5, 'ken 2 个角色 + laoshi 1 + test 1 + admin 1')
    assert.equal(second.prepare("SELECT COUNT(*) AS n FROM teacher_students WHERE status = 'active'").get().n, 2)
    assert.equal(second.prepare("SELECT password_hash FROM users WHERE username = 'ken'").get().password_hash, 'user-changed', '不覆盖已改密码')
    assert.deepEqual(
      second.prepare("SELECT role FROM user_roles WHERE user_id = (SELECT id FROM users WHERE username = 'ken') ORDER BY role").all().map((row) => row.role),
      ['admin', 'learner'],
    )
    assert.deepEqual(
      second.prepare("SELECT role FROM user_roles WHERE user_id = (SELECT id FROM users WHERE username = 'admin') ORDER BY role").all().map((row) => row.role),
      ['admin'],
    )
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('生产启动不创建演示账号、角色或师生关系', () => {
  const db = openDatabase(':memory:')
  try {
    seedAccounts(db, { env: { NODE_ENV: 'production' } })
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_roles').get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM teacher_students').get().n, 0)
  } finally {
    db.close()
  }
})

test('生产启动按发布决策允许 admin/admin 验收口令，且不修改现有数据', () => {
  const db = openDatabase(':memory:')
  try {
    seedAccounts(db, { env: { NODE_ENV: 'development' } })
    const before = db.prepare('SELECT * FROM users ORDER BY username').all()
    assert.doesNotThrow(() => seedAccounts(db, { env: { NODE_ENV: 'production' } }))
    assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY username').all(), before)
  } finally {
    db.close()
  }
})

test('生产启动允许已改口令与停用的演示账号，且不补回删除的账号或关系', () => {
  const db = openDatabase(':memory:')
  try {
    seedAccounts(db, { env: { NODE_ENV: 'development' } })
    db.prepare("UPDATE users SET password_hash = ? WHERE username = 'ken'").run(hashPassword('unique-test-only-passphrase'))
    db.prepare("UPDATE users SET password_hash = ? WHERE username = 'admin'").run(hashPassword('unique-admin-test-only-passphrase'))
    db.prepare("UPDATE users SET status = 'disabled' WHERE username = 'laoshi'").run()
    db.prepare("DELETE FROM users WHERE username = 'test'").run()
    db.prepare('DELETE FROM teacher_students').run()
    const before = db.prepare('SELECT * FROM users ORDER BY username').all()
    assert.doesNotThrow(() => seedAccounts(db, { env: { NODE_ENV: 'production' } }))
    assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY username').all(), before)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM teacher_students').get().n, 0)
  } finally {
    db.close()
  }
})

test('Ken 保留 learner+admin 历史兼容；独立 admin 可供后台验收', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const cookie = await login(base, 'ken', '123456')
    const user = await me(base, cookie)
    assert.equal(user.username, 'ken')
    assert.deepEqual(user.roles, ['admin', 'learner'])
    assert.equal(user.learnerProfile.dailyGoalMinutes, 30)
    assert.equal(user.learnerProfile.timezone, 'Asia/Shanghai')
    assert.ok(user.learnerProfile.onboardingCompletedAt, 'ken 的引导已完成')

    // 兼容已有 Ken 管理权限；实际后台验收使用下方独立 admin/admin。
    const users = await call(base, 'GET', '/api/v1/admin/users', cookie)
    assert.equal(users.status, 200)
    const list = (await users.json()).users
    assert.equal(list.length, 4)
    assert.deepEqual(list.find((row) => row.username === 'ken').roles, ['admin', 'learner'], '用户列表带 roles 数组')
  } finally {
    server.close()
  }
})

test('独立 admin/admin 种子账号可登录后台且仅有 admin 角色', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const cookie = await login(base, 'admin', 'admin')
    const user = await me(base, cookie)
    assert.equal(user.username, 'admin')
    assert.deepEqual(user.roles, ['admin'])
    assert.equal(user.learnerProfile, null)
    assert.equal((await call(base, 'GET', '/api/v1/admin/users', cookie)).status, 200)
  } finally {
    server.close()
  }
})

test('laoshi 只有 teacher 角色、没有 learnerProfile,也不能访问管理员端点', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const cookie = await login(base, 'laoshi', 'laoshi')
    const user = await me(base, cookie)
    assert.deepEqual(user.roles, ['teacher'])
    assert.equal(user.learnerProfile, null)

    assert.equal((await call(base, 'GET', '/api/v1/admin/users', cookie)).status, 403)
    // 但老师端点可用:能看到种子学员 ken 与 test
    const students = await (await call(base, 'GET', '/api/v1/teacher/students', cookie)).json()
    assert.deepEqual(students.students.map((row) => row.username).sort(), ['ken', 'test'])
  } finally {
    server.close()
  }
})

test('admin 授予/撤回角色成功并写审计;grant learner 自动补建学员档案', async () => {
  const { db, server, base } = await startServer({ seed: true })
  try {
    const admin = await login(base, 'ken', '123456')
    const laoshiId = db.prepare("SELECT id FROM users WHERE username = 'laoshi'").get().id

    const granted = await call(base, 'POST', `/api/v1/admin/users/${laoshiId}/roles`, admin, { role: 'learner', action: 'grant' })
    assert.equal(granted.status, 200)
    assert.deepEqual((await granted.json()).user.roles, ['teacher', 'learner'])
    const profile = db.prepare('SELECT * FROM learner_profiles WHERE user_id = ?').get(laoshiId)
    assert.ok(profile, 'grant learner 补建学员档案')
    assert.equal(profile.daily_goal_minutes, 30)
    assert.equal(profile.timezone, 'Asia/Shanghai')

    const revoked = await call(base, 'POST', `/api/v1/admin/users/${laoshiId}/roles`, admin, { role: 'teacher', action: 'revoke' })
    assert.equal(revoked.status, 200)
    assert.deepEqual((await revoked.json()).user.roles, ['learner'])
    assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(laoshiId).role, 'student', '镜像同步为剩余最高优先级角色')

    const actions = db.prepare("SELECT action FROM audit_logs WHERE target_user_id = ? ORDER BY created_at").all(laoshiId).map((row) => row.action)
    assert.deepEqual(actions, ['admin.role-grant', 'admin.role-revoke'], '角色变更必须写审计')

    // 非法参数
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${laoshiId}/roles`, admin, { role: 'superuser', action: 'grant' })).status, 400)
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${laoshiId}/roles`, admin, { role: 'teacher', action: 'delete' })).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/admin/users/nobody/roles', admin, { role: 'teacher', action: 'grant' })).status, 404)
  } finally {
    server.close()
  }
})

test('非 admin 调角色端点 403;未登录 401', async () => {
  const { db, server, base } = await startServer({ seed: true })
  try {
    const testId = db.prepare("SELECT id FROM users WHERE username = 'test'").get().id
    const teacher = await login(base, 'laoshi', 'laoshi')
    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, teacher, { role: 'admin', action: 'grant' })).status, 403)
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, learner, { role: 'admin', action: 'grant' })).status, 403)
    assert.equal((await call(base, 'POST', `/api/v1/admin/users/${testId}/roles`, null, { role: 'admin', action: 'grant' })).status, 401)
  } finally {
    server.close()
  }
})

test('撤回 Ken 的 admin 角色成功;撤回独立 admin 的最后管理员保护返回 409', async () => {
  const { db, server, base } = await startServer({ seed: true })
  try {
    const admin = await login(base, 'ken', '123456')
    const kenId = db.prepare("SELECT id FROM users WHERE username = 'ken'").get().id
    const revokedKen = await call(base, 'POST', `/api/v1/admin/users/${kenId}/roles`, admin, { role: 'admin', action: 'revoke' })
    assert.equal(revokedKen.status, 200)
    assert.deepEqual((await me(base, admin)).roles, ['learner'], 'Ken 可在独立 admin 存在时撤回自己的 admin 角色')

    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id
    const dedicatedAdmin = await login(base, 'admin', 'admin')
    const last = await call(base, 'POST', `/api/v1/admin/users/${adminId}/roles`, dedicatedAdmin, { role: 'admin', action: 'revoke' })
    assert.equal(last.status, 409)
    assert.deepEqual((await me(base, dedicatedAdmin)).roles, ['admin'], '最后一个 admin 保护不影响独立管理员当前角色')
  } finally {
    server.close()
  }
})

test('停用账号不能登录,失败口径与其他登录失败一致', async () => {
  const { db, server, base } = await startServer({ seed: true })
  try {
    const admin = await login(base, 'ken', '123456')
    const testId = db.prepare("SELECT id FROM users WHERE username = 'test'").get().id
    const disabled = await call(base, 'PATCH', `/api/v1/admin/users/${testId}/status`, admin, { status: 'disabled' }, 'disable-test')
    assert.equal(disabled.status, 200)

    const res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'test', password: 'test' })
    assert.equal(res.status, 401)
    assert.equal((await res.json()).error, '账号或密码不正确', '停用与密码错误同一句模糊口径')
  } finally {
    server.close()
  }
})

test('登出后 Cookie 失效:/me 返回 401', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const cookie = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/me', cookie)).status, 200)
    const out = await call(base, 'POST', '/api/v1/auth/logout', cookie)
    assert.equal(out.status, 200)
    assert.equal((await call(base, 'GET', '/api/v1/me', cookie)).status, 401)
  } finally {
    server.close()
  }
})

/* ── PATCH /me/learner-profile:引导完成写回 + 每日目标/时区校验 ── */

test('学员档案自更新:引导完成写回、每日目标合法化、老师账号 409', async () => {
  const { db, server, base } = await startServer({ seed: true })
  try {
    const learner = await login(base, 'test', 'test')
    const done = await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { completeOnboarding: true, dailyGoalMinutes: 20 })
    assert.equal(done.status, 200)
    const profile = (await done.json()).learnerProfile
    assert.equal(profile.dailyGoalMinutes, 20)
    assert.ok(profile.onboardingCompletedAt, '引导完成时间已写入')

    // 刷新后 /me 仍带回完成态(不再重复引导)
    const user = await me(base, learner)
    assert.equal(user.learnerProfile.dailyGoalMinutes, 20)
    assert.ok(user.learnerProfile.onboardingCompletedAt)

    // 非法每日目标 / 非法时区
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { dailyGoalMinutes: 15 })).status, 400)
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { timezone: 'Mars/Olympus' })).status, 400)

    // 合法时区可改
    const tz = await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { timezone: 'Asia/Tokyo' })
    assert.equal((await tz.json()).learnerProfile.timezone, 'Asia/Tokyo')

    // 老师无学员档案 → 409;未登录 → 401
    const teacher = await login(base, 'laoshi', 'laoshi')
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', teacher, { completeOnboarding: true })).status, 409)
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', null, { completeOnboarding: true })).status, 401)

    // 完成时间只写一次(再次 completeOnboarding 不覆盖首次时间)
    const firstAt = db.prepare("SELECT onboarding_completed_at FROM learner_profiles WHERE user_id = (SELECT id FROM users WHERE username = 'test')").get().onboarding_completed_at
    await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { completeOnboarding: true })
    assert.equal(db.prepare("SELECT onboarding_completed_at FROM learner_profiles WHERE user_id = (SELECT id FROM users WHERE username = 'test')").get().onboarding_completed_at, firstAt)
  } finally {
    server.close()
  }
})

test('学员档案保存每周练习目标:PATCH 与刷新后的 /me 都保留 weeklySessions', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const learner = await login(base, 'test', 'test')
    const updated = await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { weeklySessions: 7, dailyGoalMinutes: 20 })
    assert.equal(updated.status, 200)
    assert.deepEqual((await updated.json()).learnerProfile, {
      dailyGoalMinutes: 20,
      weeklySessions: 7,
      timezone: 'Asia/Shanghai',
      onboardingCompletedAt: null,
    })

    const refreshed = await me(base, learner)
    assert.deepEqual(refreshed.learnerProfile, {
      dailyGoalMinutes: 20,
      weeklySessions: 7,
      timezone: 'Asia/Shanghai',
      onboardingCompletedAt: null,
    })

    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', learner, { weeklySessions: 2 })).status, 400)
  } finally {
    server.close()
  }
})

test('登录/注册响应与 /me 同口径带 learnerProfile(重新登录已引导学员不再误回引导页)', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    // ken 已完成引导:登录响应直接带 onboardingCompletedAt
    const res = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'ken', password: '123456' })
    assert.equal(res.status, 200)
    const { user } = await res.json()
    assert.deepEqual(user.roles, ['admin', 'learner'])
    assert.ok(user.learnerProfile?.onboardingCompletedAt, 'login 响应带已完成引导的 learnerProfile')

    // 新注册:learnerProfile.onboardingCompletedAt 为 null(进入引导)
    const created = await call(base, 'POST', '/api/v1/auth/register', null, { username: 'xiaoxin', password: 'secret66', displayName: '小新' })
    assert.equal(created.status, 201)
    const createdUser = (await created.json()).user
    assert.deepEqual(createdUser.roles, ['learner'])
    assert.equal(createdUser.learnerProfile.onboardingCompletedAt, null)
    assert.equal(createdUser.learnerProfile.dailyGoalMinutes, 30)
  } finally {
    server.close()
  }
})
