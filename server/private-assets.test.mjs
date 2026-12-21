import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'

const FILE = 'avatar-yiyi-queen-20260907.webp'
const SKIN_FILE = 'skin-private-yiyi-queen-magic-note-v3.gif'
const FILES = [
  'avatar-yiyi-queen-20260907.webp',
  'avatar-yiyi-guitar-20260907.webp',
  'chapter-banner-castle-20260918.jpg',
  'adventure-map-desktop-20260918.jpg',
  'adventure-map-mobile-20260918.jpg',
  SKIN_FILE,
]

function seedUser(db, id, username, roles = ['learner']) {
  const now = nowIso()
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, hashPassword('secret66'), username, roles.includes('admin') ? 'admin' : roles.includes('teacher') ? 'teacher' : 'student', 'active', now, now)
  for (const role of roles) db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
}

function cookieOf(response) {
  return (response.headers.get('set-cookie') ?? '').split(';')[0]
}

async function start() {
  const db = openDatabase(':memory:')
  const privateAssetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-private-assets-'))
  for (const file of FILES) fs.writeFileSync(path.join(privateAssetDir, file), Buffer.from(`private-${file}`))
  seedUser(db, 'u-ken', 'ken')
  seedUser(db, 'u-test', 'test')
  seedUser(db, 'u-laoshi', 'laoshi', ['teacher'])
  seedUser(db, 'u-admin', 'admin', ['admin'])
  const server = http.createServer(createApp({ db, privateAssetDir }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, privateAssetDir, base: `http://127.0.0.1:${server.address().port}` }
}

async function login(base, username) {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66' }),
  })
  assert.equal(response.status, 200)
  return cookieOf(response)
}

test('private assets are session-gated to ken and keep safe media headers', async () => {
  const { server, privateAssetDir, base } = await start()
  try {
    assert.equal((await fetch(`${base}/api/v1/private-assets/${FILE}`)).status, 401)
    const ken = await login(base, 'ken')
    const response = await fetch(`${base}/api/v1/private-assets/${FILE}`, { headers: { cookie: ken } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/webp')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('content-security-policy'), "default-src 'none'")
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(path.join(privateAssetDir, FILE)))
    const skin = await fetch(`${base}/api/v1/private-assets/${SKIN_FILE}`, { headers: { cookie: ken } })
    assert.equal(skin.status, 200)
    assert.equal(skin.headers.get('content-type'), 'image/gif')
    assert.deepEqual(Buffer.from(await skin.arrayBuffer()), fs.readFileSync(path.join(privateAssetDir, SKIN_FILE)))
  } finally { server.close() }
})

test('private assets return indistinguishable 404 for non-ken, unknown, and traversal paths', async () => {
  const { server, base } = await start()
  try {
    for (const username of ['test', 'laoshi', 'admin']) {
      const cookie = await login(base, username)
      assert.equal((await fetch(`${base}/api/v1/private-assets/${FILE}`, { headers: { cookie } })).status, 404)
      assert.equal((await fetch(`${base}/api/v1/private-assets/${SKIN_FILE}`, { headers: { cookie } })).status, 404)
    }
    const ken = await login(base, 'ken')
    for (const suffix of ['missing.webp', '../server.mjs', '%2e%2e%2fserver.mjs', 'avatar-yiyi-queen-20260907.webp/extra']) {
      assert.equal((await fetch(`${base}/api/v1/private-assets/${suffix}`, { headers: { cookie: ken } })).status, 404)
    }
  } finally { server.close() }
})
