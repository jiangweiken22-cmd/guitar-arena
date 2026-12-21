import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { seedAccounts } from './seed.mjs'

function cookieOf(res) { return (res.headers.get('set-cookie') ?? '').split(';')[0] }
async function start(options = {}) {
  const db = openDatabase(':memory:')
  seedAccounts(db)
  const server = http.createServer(createApp({ db, ...options }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

test('同班头像仅分享当前已批准主角图,不开放私有媒体树,撤销关系立即收回', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'tingxian-social-avatar-'))
  const { db, server, base } = await start({ mediaDir })
  try {
    const cookie = await login(base, 'test', 'test')
    const firstList = await (await call(base, 'GET', '/api/v1/friends', cookie)).json()
    const peer = firstList.friends.find((row) => row.displayName.includes('Ken'))
    const characterId = peer.character.id
    const now = new Date().toISOString()
    const approvedPath = `${peer.id}/characters/approved.svg`
    const pendingPath = `${peer.id}/characters/pending.svg`
    const historicalPath = `${peer.id}/characters/history.svg`
    mkdirSync(join(mediaDir, peer.id, 'characters'), { recursive: true })
    for (const [index, assetPath] of [approvedPath, pendingPath, historicalPath].entries()) {
      writeFileSync(join(mediaDir, assetPath), `<svg xmlns="http://www.w3.org/2000/svg"><title>asset-${index}</title></svg>`)
      db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, kind, variant, character_id, status,
        asset_path, prompt_hash, generation_version, retry_count, created_at, updated_at)
        VALUES(?, ?, 'character-roster', 'character-base', ?, ?, 'succeeded', ?, ?, ?, 0, ?, ?)`)
        .run(`friend-asset-${index}`, peer.id, characterId, characterId, assetPath, `friend-hash-${index}`, `v${index + 1}`, now, now)
    }
    db.prepare(`UPDATE user_characters SET source = 'custom', template_id = NULL, approved_asset_id = ?, approved_version = 'v1',
      idle_asset_id = ?, pending_asset_id = ?, pending_version = 'v2', asset_version = 'v2' WHERE id = ?`)
      .run('friend-asset-0', 'friend-asset-1', 'friend-asset-1', characterId)
    const list = await (await call(base, 'GET', '/api/v1/friends', cookie)).json()
    const avatarUrl = list.friends.find((row) => row.id === peer.id).character.assetUrl
    const avatar = await call(base, 'GET', avatarUrl, cookie)
    assert.equal(avatar.status, 200, '好友列表提供的已批准头像应真正可读取')
    assert.equal(avatar.headers.get('cache-control'), 'private, no-store')
    assert.match(await avatar.text(), /asset-0/)
    assert.ok(avatarUrl.startsWith(`/api/v1/friends/${peer.id}/avatar`))
    for (const assetPath of [approvedPath, pendingPath, historicalPath]) {
      assert.equal((await call(base, 'GET', `/media/${assetPath}`, cookie)).status, 404, '原私有媒体路径不可因好友关系公开')
    }
    assert.equal((await fetch(`${base}${avatarUrl}`)).status, 401)
    const teacherCookie = await login(base, 'laoshi', 'laoshi')
    assert.equal((await call(base, 'GET', avatarUrl, teacherCookie)).status, 403)
    const outsider = await fetch(`${base}/api/v1/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'avataroutsider', password: 'secret66' }),
    })
    assert.equal(outsider.status, 201)
    assert.equal((await call(base, 'GET', avatarUrl, cookieOf(outsider))).status, 404)

    db.prepare("UPDATE generated_assets SET status = 'failed' WHERE id = 'friend-asset-0'").run()
    assert.equal((await call(base, 'GET', avatarUrl, cookie)).status, 404, '失败任务不能作为已批准头像')
    db.prepare("UPDATE generated_assets SET status = 'succeeded' WHERE id = 'friend-asset-0'").run()
    db.prepare("UPDATE user_characters SET approved_version = 'stale' WHERE id = ?").run(characterId)
    assert.equal((await call(base, 'GET', avatarUrl, cookie)).status, 404, '版本不匹配时不退回新图或旧图')
    db.prepare("UPDATE user_characters SET approved_version = 'v1' WHERE id = ?").run(characterId)

    db.prepare("UPDATE user_characters SET approved_asset_id = NULL WHERE id = ?").run(characterId)
    assert.equal((await call(base, 'GET', avatarUrl, cookie)).status, 404, '没有已批准图时不允许退到 pending 图')
    db.prepare("UPDATE user_characters SET approved_asset_id = 'friend-asset-0' WHERE id = ?").run(characterId)
    const defaultId = db.prepare("SELECT id FROM user_characters WHERE user_id = ? AND source = 'default' LIMIT 1").get(peer.id).id
    db.prepare('UPDATE character_rosters SET active_protagonist_id = ? WHERE user_id = ?').run(defaultId, peer.id)
    assert.equal((await call(base, 'GET', avatarUrl, cookie)).status, 404, '旧主角图不再共享')
    db.prepare('UPDATE character_rosters SET active_protagonist_id = ? WHERE user_id = ?').run(characterId, peer.id)
    db.prepare("UPDATE teacher_students SET revoked_at = ? WHERE student_id = ?").run(now, peer.id)
    assert.equal((await call(base, 'GET', avatarUrl, cookie)).status, 404, '撤销绑定立即拒绝旧头像 URL')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
    rmSync(mediaDir, { recursive: true, force: true })
  }
})
async function login(base, username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
  assert.equal(res.status, 200)
  return cookieOf(res)
}
async function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
}

test('同一老师学员可看彼此动态，越权账号看不到', async () => {
  const { server, base } = await start()
  try {
    const testCookie = await login(base, 'test', 'test')
    const list = await call(base, 'GET', '/api/v1/friends', testCookie)
    assert.equal(list.status, 200)
    const body = await list.json()
    assert.ok(body.friends.some((row) => row.displayName.includes('Ken')))
    const poke = await call(base, 'POST', `/api/v1/friends/${body.friends[0].id}/poke`, testCookie, {}, 'poke-1')
    assert.equal(poke.status, 201)
    const kenCookie = await login(base, 'ken', '123456')
    const kenView = await (await call(base, 'GET', '/api/v1/friends', kenCookie)).json()
    const testRow = kenView.friends.find((row) => row.displayName.includes('测试'))
    assert.equal(testRow.incomingPoke.date, kenView.today, '接收方可以看到同班提醒日期')
    assert.equal(testRow.incomingPoke.message, undefined, '提醒正文不对外暴露')
    const replay = await call(base, 'POST', `/api/v1/friends/${body.friends[0].id}/poke`, testCookie, {}, 'poke-2')
    assert.equal(replay.status, 201)
    assert.equal((await replay.json()).alreadySent, true)
  } finally { server.close() }
})

test('同学互动不会泄露 Ken 的 legacy 私人角色、道具或头像路径', async () => {
  const { server, base } = await start()
  try {
    const testCookie = await login(base, 'test', 'test')
    const body = await (await call(base, 'GET', '/api/v1/friends', testCookie)).json()
    const ken = body.friends.find((row) => row.displayName.includes('Ken'))
    assert.ok(ken)
    assert.notEqual(ken.character?.name, '一一女王')
    assert.equal(ken.character?.source, 'default')
    assert.equal(ken.character?.templateId, 'pangda')
    assert.deepEqual(ken.character?.equippedItems, [])
    assert.equal(ken.character?.assetUrl, null, '默认公共角色不应生成 Ken 私有头像 URL')
    const avatar = await call(base, 'GET', `/api/v1/friends/${ken.id}/avatar`, testCookie)
    assert.equal(avatar.status, 404)
  } finally { server.close() }
})

test('撤销师生关系后不再泄露旧的一起练习会话', async () => {
  const { db, server, base } = await start()
  try {
    const testCookie = await login(base, 'test', 'test')
    const friends = await (await call(base, 'GET', '/api/v1/friends', testCookie)).json()
    const ken = friends.friends.find((row) => row.displayName.includes('Ken'))
    const invited = await call(base, 'POST', `/api/v1/friends/${ken.id}/together`, testCookie, {}, 'revoke-invite')
    assert.equal(invited.status, 201)
    const sessionId = (await invited.json()).session.id

    db.prepare("UPDATE teacher_students SET status = 'revoked', revoked_at = ? WHERE student_id = ?")
      .run(new Date().toISOString(), ken.id)

    const afterRevoke = await (await call(base, 'GET', '/api/v1/friends', testCookie)).json()
    assert.equal(afterRevoke.friends.some((row) => row.id === ken.id), false)
    assert.equal(afterRevoke.together.some((row) => row.id === sessionId), false,
      '旧会话 ID 和参与者 ID 不应绕过已撤销的同班关系')
  } finally { server.close() }
})

test('一起练习邀请必须被接受，双方完成后各发一次加成', async () => {
  const { db, server, base } = await start()
  try {
    const testCookie = await login(base, 'test', 'test')
    const kenCookie = await login(base, 'ken', '123456')
    const friends = await (await call(base, 'GET', '/api/v1/friends', testCookie)).json()
    const ken = friends.friends.find((row) => row.displayName.includes('Ken'))
    assert.ok(ken)
    const invited = await call(base, 'POST', `/api/v1/friends/${ken.id}/together`, testCookie, {}, 'together-invite')
    assert.equal(invited.status, 201)
    const session = (await invited.json()).session
    assert.equal(session.peerId, ken.id)
    assert.equal((await call(base, 'POST', `/api/v1/friends/together/${session.id}`, kenCookie, { action: 'accept' }, 'together-accept')).status, 200)
    const testId = db.prepare("SELECT id FROM users WHERE username = 'test'").get().id
    const kenId = db.prepare("SELECT id FROM users WHERE username = 'ken'").get().id
    const now = new Date().toISOString()
    db.prepare('INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at) VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?)' )
      .run('social-practice-test', testId, now, now, 60, 'timer', 'Asia/Shanghai', now)
    db.prepare('INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at) VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?)' )
      .run('social-practice-ken', kenId, now, now, 75, 'timer', 'Asia/Shanghai', now)
    // minutes 伪造值应被忽略，完成量来自真实练习 session。
    const testComplete = await call(base, 'POST', `/api/v1/friends/together/${session.id}`, testCookie, { action: 'complete', minutes: 999 }, 'together-test')
    assert.equal(testComplete.status, 200)
    assert.equal((await testComplete.json()).session.ownerSeconds, 60)
    const kenComplete = await call(base, 'POST', `/api/v1/friends/together/${session.id}`, kenCookie, { action: 'complete', minutes: 999 }, 'together-ken')
    assert.equal(kenComplete.status, 200)
    assert.equal((await kenComplete.json()).session.peerSeconds, 75)
    const rows = db.prepare("SELECT user_id, amount FROM point_ledger WHERE type = 'together-practice'").all()
    assert.equal(rows.length, 2)
    assert.deepEqual(rows.map((row) => row.amount), [10, 10])
    const replay = await call(base, 'POST', `/api/v1/friends/together/${session.id}`, kenCookie, { action: 'complete', minutes: 999 }, 'together-ken')
    assert.equal(replay.status, 200)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE type = 'together-practice'").get().n, 2)
    const duplicateInvite = await call(base, 'POST', `/api/v1/friends/${ken.id}/together`, testCookie, {}, 'together-invite-again')
    assert.equal(duplicateInvite.status, 200)
    assert.equal((await duplicateInvite.json()).alreadyExists, true)
    const actions = db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'social.%' ORDER BY created_at").all().map((row) => row.action)
    assert.deepEqual(actions, ['social.together-invite', 'social.together-accept', 'social.together-complete', 'social.together-complete', 'social.together-award'])
  } finally { server.close() }
})
