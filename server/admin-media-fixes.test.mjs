import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { createSession, markReauthenticated } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { adminRoutes } from './routes-admin.mjs'
import { handleMedia, sendMediaFile } from './routes-media.mjs'
import { handlePrivateAsset } from './routes-private-assets.mjs'

process.env.TINGXIAN_CONFIG_SECRET ??= 'test-only-antigravity-secret-at-least-32-characters'

function addUser(db, id, roles, status = 'active') {
  const now = nowIso()
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, id, 'unused', id, roles[0], status, now, now)
  for (const role of roles) db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
}

function adminFixture(context) {
  const db = openDatabase(':memory:')
  context.after(() => db.close())
  addUser(db, 'operator', ['admin', 'teacher'])
  const token = createSession(db, 'operator')
  async function call(routePath, body, id, method = 'POST', key = crypto.randomUUID()) {
    const route = adminRoutes.find((entry) => entry.path === routePath && entry.method === method)
    assert.ok(route)
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.headers = { cookie: `tingxian_sid=${token}`, 'idempotency-key': key }
    let status
    let response
    const res = {
      writeHead(value) { status = value },
      end(value) { response = JSON.parse(value) },
    }
    await route.handler(db, req, res, new URL('http://localhost'), { id })
    return { status, body: response }
  }
  return { db, token, call }
}

test('creating admins requires recent reauthentication, unlike ordinary accounts', async (context) => {
  const { db, token, call } = adminFixture(context)
  const body = { username: 'new-admin', password: 'secret123', roles: ['admin'] }
  const denied = await call('/api/v1/admin/users', body)
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'reauth-required')
  assert.equal(db.prepare('SELECT id FROM users WHERE username = ?').get(body.username), undefined)
  assert.equal((await call('/api/v1/admin/users', { ...body, username: 'new-learner', roles: ['learner'] })).status, 201)
  markReauthenticated(db, token)
  assert.equal((await call('/api/v1/admin/users', body)).status, 201)
})

test('single and batch admin deactivation and deletion require recent reauthentication', async (context) => {
  const { db, token, call } = adminFixture(context)
  addUser(db, 'second-admin', ['admin'])
  for (const status of ['disabled', 'deleted']) {
    const denied = await call('/api/v1/admin/users/:id/status', { status }, 'second-admin', 'PATCH')
    assert.equal(denied.status, 403)
    assert.equal(denied.body.code, 'reauth-required')
  }
  assert.equal((await call('/api/v1/admin/users/batch-status', { ids: ['second-admin'], status: 'disabled' })).status, 403)
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get('second-admin').status, 'active')
  markReauthenticated(db, token)
  assert.equal((await call('/api/v1/admin/users/:id/status', { status: 'disabled' }, 'second-admin', 'PATCH')).status, 200)
  assert.equal((await call('/api/v1/admin/users/:id/status', { status: 'deleted' }, 'second-admin', 'PATCH')).status, 200)
})

test('disabled, deleted and pending admins cannot satisfy the last active admin guard', async (context) => {
  const { db, token, call } = adminFixture(context)
  for (const status of ['disabled', 'deleted', 'pending']) addUser(db, `${status}-admin`, ['admin'], status)
  markReauthenticated(db, token)
  const result = await call('/api/v1/admin/users/:id/roles', { role: 'admin', action: 'revoke' }, 'operator')
  assert.equal(result.status, 409)
  assert.equal(result.body.error, '至少需要保留一名管理员')
  assert.ok(db.prepare("SELECT 1 FROM user_roles WHERE user_id = 'operator' AND role = 'admin'").get())
})

test('batch deactivation preserves the operator and revokes other admin sessions', async (context) => {
  const { db, token, call } = adminFixture(context)
  addUser(db, 'batch-admin', ['admin'])
  createSession(db, 'batch-admin')
  markReauthenticated(db, token)
  const body = { ids: ['batch-admin', 'operator'], status: 'disabled' }
  const key = crypto.randomUUID()
  const result = await call('/api/v1/admin/users/batch-status', body, undefined, 'POST', key)
  assert.equal(result.status, 200)
  assert.equal(result.body.results[0].status, 'disabled')
  assert.equal(result.body.skipped[0].id, 'operator')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?').get('batch-admin').n, 0)
  assert.deepEqual(await call('/api/v1/admin/users/batch-status', body, undefined, 'POST', key), result)
})

test('rejecting a pending admin also requires recent reauthentication', async (context) => {
  const { db, token, call } = adminFixture(context)
  addUser(db, 'pending-admin', ['admin'], 'pending')
  assert.equal((await call('/api/v1/admin/users/:id/reject', {}, 'pending-admin')).status, 403)
  markReauthenticated(db, token)
  assert.equal((await call('/api/v1/admin/users/:id/reject', {}, 'pending-admin')).status, 200)
  assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get('pending-admin').status, 'disabled')
})

test('last role is protected and learner profile uses effective default goal', async (context) => {
  const { db, call } = adminFixture(context)
  addUser(db, 'teacher-only', ['teacher'])
  const denied = await call('/api/v1/admin/users/:id/roles', { role: 'teacher', action: 'revoke' }, 'teacher-only')
  assert.equal(denied.status, 409)
  assert.equal(denied.body.error, '每个账号至少需要保留一个角色')
  db.prepare('INSERT INTO app_config_values(key, value, updated_at) VALUES(?, ?, ?)')
    .run('basic.defaultDailyGoalMinutes', '20', nowIso())
  const previous = process.env.TINGXIAN_DEFAULT_DAILY_GOAL_MINUTES
  delete process.env.TINGXIAN_DEFAULT_DAILY_GOAL_MINUTES
  try {
    assert.equal((await call('/api/v1/admin/users/:id/roles', { role: 'learner', action: 'grant' }, 'teacher-only')).status, 200)
    assert.equal(db.prepare('SELECT daily_goal_minutes FROM learner_profiles WHERE user_id = ?').get('teacher-only').daily_goal_minutes, 20)
  } finally {
    if (previous === undefined) delete process.env.TINGXIAN_DEFAULT_DAILY_GOAL_MINUTES
    else process.env.TINGXIAN_DEFAULT_DAILY_GOAL_MINUTES = previous
  }
})

async function mediaFixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-media-fixes-'))
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index))
  fs.writeFileSync(path.join(root, 'sample.mp4'), bytes)
  fs.mkdirSync(path.join(root, 'ken'))
  fs.writeFileSync(path.join(root, 'ken', 'sample.mp4'), bytes)
  fs.writeFileSync(path.join(root, 'avatar-yiyi-queen-20260907.webp'), bytes)
  const db = openDatabase(':memory:')
  addUser(db, 'ken', ['learner'])
  const token = createSession(db, 'ken')
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname.startsWith('/media/')) return handleMedia(db, req, res, url, root)
      if (url.pathname === '/private') return handlePrivateAsset(db, req, res, url, { file: 'avatar-yiyi-queen-20260907.webp' }, { privateAssetDir: root })
      return sendMediaFile(res, url.pathname.slice(1), root, 'private, no-store', req)
    } catch (error) {
      res.writeHead(error.status ?? 500)
      res.end()
    }
  })
  context.after(async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return { root, bytes, get: (file, options = {}) => fetch(`${base}${file}`, { ...options, headers: { cookie: `tingxian_sid=${token}`, ...options.headers } }) }
}

test('media streams exact byte ranges, open and suffix ranges, and normal responses', async (context) => {
  const { bytes, get } = await mediaFixture(context)
  for (const [range, start, end] of [['bytes=0-99', 0, 99], ['bytes=200-', 200, 255], ['bytes=-20', 236, 255], ['bytes=250-999', 250, 255]]) {
    const response = await get('/sample.mp4', { headers: { range } })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/256`)
    assert.equal(response.headers.get('content-length'), String(end - start + 1))
    assert.equal(response.headers.get('accept-ranges'), 'bytes')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end + 1))
  }
  const response = await get('/sample.mp4')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-length'), '256')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
})

test('media rejects invalid or unsatisfiable ranges with 416', async (context) => {
  const { root, get } = await mediaFixture(context)
  fs.writeFileSync(path.join(root, 'empty.mp4'), '')
  for (const range of ['bytes=256-', 'bytes=99-0', 'bytes=-0', 'bytes=-', 'bytes=0-1,3-4', 'items=0-99']) {
    const response = await get('/sample.mp4', { headers: { range } })
    assert.equal(response.status, 416, range)
    assert.equal(response.headers.get('content-range'), 'bytes */256')
    assert.equal((await response.arrayBuffer()).byteLength, 0)
  }
  assert.equal((await get('/empty.mp4', { headers: { range: 'bytes=0-99' } })).status, 416)
})

test('media and private-asset handlers forward Range and HEAD without bodies', async (context) => {
  const { bytes, get } = await mediaFixture(context)
  for (const file of ['/sample.mp4', '/media/ken/sample.mp4', '/private']) {
    const partial = await get(file, { headers: { range: 'bytes=0-99' } })
    assert.equal(partial.status, 206)
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(0, 100))
    for (const headers of [{}, { range: 'bytes=0-99' }]) {
      const response = await get(file, { method: 'HEAD', headers })
      assert.equal(response.status, headers.range ? 206 : 200)
      assert.equal(response.headers.get('content-length'), headers.range ? '100' : '256')
      assert.equal((await response.arrayBuffer()).byteLength, 0)
    }
  }
})

test('streaming preserves missing-file, directory and symlink boundaries', async (context) => {
  const { root, get } = await mediaFixture(context)
  fs.mkdirSync(path.join(root, 'directory.mp4'))
  fs.symlinkSync(path.join(root, 'sample.mp4'), path.join(root, 'alias.mp4'))
  for (const file of ['/missing.mp4', '/directory.mp4', '/alias.mp4', '/unsupported.txt']) {
    assert.equal((await get(file)).status, 404)
  }
})
