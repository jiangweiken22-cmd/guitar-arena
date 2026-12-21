/**
 * 原型偏差补齐(2026-10-01)管理端批量与建号端点测试:
 * - POST /admin/users:管理员建号(校验/重名 409/角色合法/审计/幂等/创建即可登录);
 * - POST /admin/users/batch-status:批量停用/启用(逐账号结算,自己/pending/deleted 进 skipped,
 *   停用吊销会话,逐账号写 admin.user-status:<status> 审计,幂等重放);
 * - POST /admin/content/batch-status:批量停用/归档(逐条走单条同款状态机,不允许迁移进 skipped);
 * - POST /admin/video-links/batch:批量关联(逐对与单条同口径,已有关联去重,审计带 batch);
 * - GET /admin/media:上传记录只读列表(形状/过滤/分页/关联视频)。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { seedAccounts } from './seed.mjs'

async function startServer() {
  const mediaRoot = mkdtempSync(path.join(tmpdir(), 'tingxian-admin-batch-'))
  const prevMediaDir = process.env.MEDIA_DIR
  process.env.MEDIA_DIR = mediaRoot
  const db = openDatabase(':memory:')
  seedAccounts(db)
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const cleanup = () => {
    server.close()
    if (prevMediaDir === undefined) delete process.env.MEDIA_DIR
    else process.env.MEDIA_DIR = prevMediaDir
    rmSync(mediaRoot, { recursive: true, force: true })
  }
  return { db, server, base: `http://127.0.0.1:${server.address().port}`, mediaRoot, cleanup }
}

function call(base, method, path_, cookie, body, extraHeaders = {}) {
  return fetch(`${base}${path_}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...extraHeaders },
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

/** 直插视频档案(+真实落盘媒体)。 */
function makeArchive(db, mediaRoot, { owner, title }) {
  const id = crypto.randomUUID()
  const now = nowIso()
  db.prepare('INSERT INTO videos(id, user_id, client_upload_id, title, score_id, content_hash, created_at, updated_at) VALUES(?, ?, ?, ?, NULL, NULL, ?, ?)')
    .run(id, owner, `up-${id.slice(0, 8)}`, title, now, now)
  const mediaId = crypto.randomUUID()
  const rel = `${owner}/videos/${id}.mp4`
  mkdirSync(path.join(mediaRoot, owner, 'videos'), { recursive: true })
  writeFileSync(path.join(mediaRoot, rel), Buffer.from('fake-video-bytes'))
  db.prepare(`INSERT INTO media_files(id, user_id, kind, path, bytes, sha256, mime_type, state, uploaded_at, expires_at, created_at)
    VALUES(?, ?, 'practice-video', ?, 1000, NULL, 'video/mp4', 'available', ?, ?, ?)`)
    .run(mediaId, owner, `/media/${rel}`, now, new Date(Date.now() + 7 * 86400_000).toISOString(), now)
  db.prepare('UPDATE videos SET media_id = ? WHERE id = ?').run(mediaId, id)
  return { id, mediaId }
}

test('建号:鉴权与校验(401/403/400/409),缺 Idempotency-Key 400', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', null, { username: 'x1', password: 'secret66', roles: ['learner'] }, { 'idempotency-key': 'c-0' })).status, 401)
    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', learner, { username: 'x1', password: 'secret66', roles: ['learner'] }, { 'idempotency-key': 'c-0' })).status, 403)

    const admin = await login(base, 'ken', '123456')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', admin, { username: 'x1', password: 'secret66', roles: ['learner'] })).status, 400, '缺 Idempotency-Key')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', admin, { username: 'x', password: 'secret66', roles: ['learner'] }, { 'idempotency-key': 'c-1' })).status, 400, '用户名过短')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', admin, { username: 'xiao1', password: '123', roles: ['learner'] }, { 'idempotency-key': 'c-2' })).status, 400, '密码过短')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', admin, { username: 'xiao1', password: 'secret66', roles: [] }, { 'idempotency-key': 'c-3' })).status, 400, '角色为空')
    const badRole = await call(base, 'POST', '/api/v1/admin/users', admin, { username: 'xiao1', password: 'secret66', roles: ['superroot'] }, { 'idempotency-key': 'c-4' })
    assert.equal(badRole.status, 400, '角色非法')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users', admin, { username: 'test', password: 'secret66', roles: ['learner'] }, { 'idempotency-key': 'c-5' })).status, 409, '重名')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'xiao1'").get().n, 0, '校验失败不落库')
  } finally {
    cleanup()
  }
})

test('建号:成功创建(多角色+学员档案+审计),创建即可登录,同键重放不重复建', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const res = await call(base, 'POST', '/api/v1/admin/users', admin,
      { username: 'newbie', password: 'secret66', displayName: '新同学', roles: ['learner', 'teacher'] },
      { 'idempotency-key': 'create-1' })
    assert.equal(res.status, 201)
    const created = (await res.json()).user
    assert.equal(created.username, 'newbie')
    assert.equal(created.displayName, '新同学')
    assert.equal(created.status, 'active')
    assert.deepEqual(created.roles, ['teacher', 'learner'], '角色按 admin>teacher>learner 排序')

    const id = userId(db, 'newbie')
    assert.ok(db.prepare('SELECT 1 FROM learner_profiles WHERE user_id = ?').get(id), '含 learner 角色补建学员档案')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.user-create'").get().n, 1)

    /* 同键重放:返回首次结果,不产生第二个账号/第二条审计 */
    const replay = await call(base, 'POST', '/api/v1/admin/users', admin,
      { username: 'newbie', password: 'secret66', displayName: '新同学', roles: ['learner', 'teacher'] },
      { 'idempotency-key': 'create-1' })
    assert.equal(replay.status, 201)
    assert.equal((await replay.json()).user.id, created.id)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'newbie'").get().n, 1)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.user-create'").get().n, 1)

    /* 创建即可登录(管理员建号视为已审核) */
    const cookie = await login(base, 'newbie', 'secret66')
    assert.ok(cookie.includes('tingxian_sid'))
  } finally {
    cleanup()
  }
})

test('批量账号状态:逐账号结算(自己/pending/deleted/未变),停用吊销会话,审计逐条,幂等重放', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const adminId = userId(db, 'ken')
    const testId = userId(db, 'test')
    const laoshiId = userId(db, 'laoshi')
    /* 待审核账号(直接落库,模拟注册审核流中的 pending 行) */
    const pendingId = crypto.randomUUID()
    db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, 'waiter', 'x', '待审', 'student', 'pending', ?, ?)")
      .run(pendingId, nowIso(), nowIso())
    /* test 有一个活跃会话(停用后应被吊销) */
    const testSession = await login(base, 'test', 'test')

    assert.equal((await call(base, 'POST', '/api/v1/admin/users/batch-status', admin, { ids: [testId], status: 'deleted' }, { 'idempotency-key': 'b-0' })).status, 400, '批量不支持 deleted')
    assert.equal((await call(base, 'POST', '/api/v1/admin/users/batch-status', admin, { ids: [], status: 'disabled' }, { 'idempotency-key': 'b-0b' })).status, 400, 'ids 为空')

    const res = await call(base, 'POST', '/api/v1/admin/users/batch-status', admin,
      { ids: [testId, laoshiId, adminId, pendingId, 'missing-id'], status: 'disabled' },
      { 'idempotency-key': 'b-1' })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.deepEqual(body.results.map((row) => row.username).sort(), ['laoshi', 'test'])
    assert.ok(body.results.every((row) => row.unchanged === false))
    const skippedById = Object.fromEntries(body.skipped.map((row) => [row.id, row.reason]))
    assert.match(skippedById[adminId], /自己/)
    assert.match(skippedById[pendingId], /待审核/)
    assert.match(skippedById['missing-id'], /不存在/)
    assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(testId).status, 'disabled')
    assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(laoshiId).status, 'disabled')
    assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(adminId).status, 'active', '自己不被停用')
    assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(pendingId).status, 'pending', '待审核不被批量停用')

    /* 停用即吊销会话 */
    assert.equal((await call(base, 'GET', '/api/v1/me', testSession)).status, 401)
    /* 逐账号审计(与单条同动作名,payload 带 batch) */
    const audits = db.prepare("SELECT target_user_id, payload_json FROM audit_logs WHERE action = 'admin.user-status:disabled' ORDER BY created_at").all()
    assert.equal(audits.length, 2)
    assert.ok(audits.every((row) => JSON.parse(row.payload_json).batch === true))

    /* 幂等重放:同键同体返回首次结果,不重复审计 */
    const replay = await call(base, 'POST', '/api/v1/admin/users/batch-status', admin,
      { ids: [testId, laoshiId, adminId, pendingId, 'missing-id'], status: 'disabled' },
      { 'idempotency-key': 'b-1' })
    assert.equal((await replay.json()).results.length, 2)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.user-status:disabled'").get().n, 2)

    /* 批量启用:disabled → active;已是 active 记 unchanged;deleted 单独恢复不在批量范围 */
    db.prepare("UPDATE users SET status = 'deleted' WHERE id = ?").run(laoshiId)
    const enable = await call(base, 'POST', '/api/v1/admin/users/batch-status', admin,
      { ids: [testId, laoshiId, adminId], status: 'active' },
      { 'idempotency-key': 'b-2' })
    const enabled = await enable.json()
    assert.deepEqual(enabled.results.find((row) => row.id === testId), { id: testId, username: 'test', status: 'active', unchanged: false })
    assert.equal(enabled.results.find((row) => row.id === adminId).unchanged, true, '自己已是 active 记 unchanged')
    assert.match(enabled.skipped.find((row) => row.id === laoshiId).reason, /已删除/)
    assert.equal(db.prepare('SELECT status FROM users WHERE id = ?').get(laoshiId).status, 'deleted', 'deleted 不被批量启用')
  } finally {
    cleanup()
  }
})

test('批量内容状态:逐条状态机(不允许迁移/不存在进 skipped),版本 +1,审计逐条,幂等', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    /* 已发布/草稿(可归档)/已归档(记 unchanged)/新草稿(停用方向非法,进 skipped) */
    const mk = (status, key) => {
      const id = crypto.randomUUID()
      db.prepare(`INSERT INTO content_items(id, type, key, title, payload_json, status, version, created_by, updated_by, created_at, updated_at)
        VALUES(?, 'shop-item', ?, ?, '{}', ?, 1, NULL, NULL, ?, ?)`)
        .run(id, key, `内容-${key}`, status, nowIso(), nowIso())
      return id
    }
    const published = mk('published', 'batch-a')
    const draft = mk('draft', 'batch-b')
    const archived = mk('archived', 'batch-c')
    const draftOnly = mk('draft', 'batch-d')

    assert.equal((await call(base, 'POST', '/api/v1/admin/content/batch-status', admin, { ids: [published], status: 'published' }, { 'idempotency-key': 'cb-0' })).status, 400, '批量不支持 published')

    const res = await call(base, 'POST', '/api/v1/admin/content/batch-status', admin,
      { ids: [published, draft, archived, 'missing-id'], status: 'archived' },
      { 'idempotency-key': 'cb-1' })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.deepEqual(body.results.map((row) => row.key).sort(), ['batch-a', 'batch-b', 'batch-c'], '草稿可直接归档(与单条状态机一致)')
    assert.equal(body.results.find((row) => row.key === 'batch-a').unchanged, false)
    assert.equal(body.results.find((row) => row.key === 'batch-b').unchanged, false)
    assert.equal(body.results.find((row) => row.key === 'batch-c').unchanged, true)
    assert.match(body.skipped.find((row) => row.id === 'missing-id').reason, /不存在/)
    assert.equal(db.prepare('SELECT version FROM content_items WHERE id = ?').get(published).version, 2, '归档版本 +1')
    assert.equal(db.prepare('SELECT status FROM content_items WHERE id = ?').get(draft).status, 'archived')
    const auditRows = db.prepare("SELECT payload_json FROM audit_logs WHERE action = 'admin.content-status'").all()
    assert.equal(auditRows.length, 2, '只有真正迁移的条目写审计')
    assert.ok(auditRows.every((row) => JSON.parse(row.payload_json).batch === true))

    /* 幂等重放不重复审计 */
    await call(base, 'POST', '/api/v1/admin/content/batch-status', admin,
      { ids: [published, draft, archived, 'missing-id'], status: 'archived' },
      { 'idempotency-key': 'cb-1' })
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.content-status'").get().n, 2)

    /* 草稿 → 停用是状态机不允许的方向:进 skipped,不整批失败 */
    const disableDraft = await call(base, 'POST', '/api/v1/admin/content/batch-status', admin,
      { ids: [draftOnly], status: 'disabled' }, { 'idempotency-key': 'cb-2' })
    const disableBody = await disableDraft.json()
    assert.equal(disableBody.results.length, 0)
    assert.match(disableBody.skipped[0].reason, /不能从/)
    assert.equal(db.prepare('SELECT status FROM content_items WHERE id = ?').get(draftOnly).status, 'draft')

    /* 已归档 → 停用合法(取消归档) */
    const disable = await call(base, 'POST', '/api/v1/admin/content/batch-status', admin,
      { ids: [published], status: 'disabled' }, { 'idempotency-key': 'cb-3' })
    assert.equal((await disable.json()).results[0].status, 'disabled')
  } finally {
    cleanup()
  }
})

test('批量关联:主卡 + 多条折叠,学员端一张卡;已有关联去重;非法引用 skipped;幂等与审计', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const a = makeArchive(db, mediaRoot, { owner: ken, title: 'demo.mp4' })
    const b = makeArchive(db, mediaRoot, { owner: ken, title: 'demo.mp4' })
    const c = makeArchive(db, mediaRoot, { owner: ken, title: 'demo.mp4' })
    const admin = await login(base, 'ken', '123456')

    assert.equal((await call(base, 'POST', '/api/v1/admin/video-links/batch', admin,
      { primaryRef: 'video:missing', duplicateRefs: [`video:${b.id}`] }, { 'idempotency-key': 'lb-0' })).status, 400, '主卡不存在')
    assert.equal((await call(base, 'POST', '/api/v1/admin/video-links/batch', admin,
      { primaryRef: `video:${a.id}`, duplicateRefs: [] }, { 'idempotency-key': 'lb-0b' })).status, 400, 'duplicateRefs 为空')

    const res = await call(base, 'POST', '/api/v1/admin/video-links/batch', admin,
      { primaryRef: `video:${a.id}`, duplicateRefs: [`video:${b.id}`, `video:${c.id}`, `video:${a.id}`, 'video:missing'], note: '同一文件' },
      { 'idempotency-key': 'lb-1' })
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.equal(body.links.length, 2)
    assert.deepEqual(body.deduped, [])
    assert.equal(body.skipped.length, 2, '自关联与不存在的引用进 skipped')

    /* 学员端折叠:三张卡变一张 */
    const list = await (await call(base, 'GET', '/api/v1/videos', admin)).json()
    assert.equal(list.videos.filter((v) => v.title === 'demo.mp4').length, 1)
    /* 审计逐条(batch 标记),原记录不物理删除 */
    const audits = db.prepare("SELECT payload_json FROM audit_logs WHERE action = 'admin.video-link'").all()
    assert.equal(audits.length, 2)
    assert.ok(audits.every((row) => JSON.parse(row.payload_json).batch === true))
    assert.ok(db.prepare('SELECT id FROM videos WHERE id = ?').get(b.id))
    assert.ok(db.prepare('SELECT id FROM videos WHERE id = ?').get(c.id))

    /* 同键重放:不重复建关联 */
    const replay = await call(base, 'POST', '/api/v1/admin/video-links/batch', admin,
      { primaryRef: `video:${a.id}`, duplicateRefs: [`video:${b.id}`, `video:${c.id}`, `video:${a.id}`, 'video:missing'], note: '同一文件' },
      { 'idempotency-key': 'lb-1' })
    assert.equal(replay.status, 201)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM video_duplicate_links').get().n, 2)

    /* 不同键重复提交:已有关联去重(任一方向),200 + deduped */
    const again = await call(base, 'POST', '/api/v1/admin/video-links/batch', admin,
      { primaryRef: `video:${b.id}`, duplicateRefs: [`video:${a.id}`] },
      { 'idempotency-key': 'lb-2' })
    assert.equal(again.status, 200)
    assert.deepEqual((await again.json()).deduped, [`video:${a.id}`])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM video_duplicate_links').get().n, 2)
  } finally {
    cleanup()
  }
})

test('上传记录:只读列表形状/过滤/分页/关联视频;非 admin 403', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const testUid = userId(db, 'test')
    const a = makeArchive(db, mediaRoot, { owner: ken, title: '小星星' })
    makeArchive(db, mediaRoot, { owner: testUid, title: '欢乐颂' })
    /* 未关联视频的媒体行(直插,无 videos 引用) */
    db.prepare(`INSERT INTO media_files(id, user_id, kind, path, bytes, sha256, mime_type, state, uploaded_at, expires_at, created_at)
      VALUES(?, ?, 'score-image', '/media/${testUid}/scores/x.png', 2048, NULL, 'image/png', 'available', ?, NULL, ?)`)
      .run(crypto.randomUUID(), testUid, nowIso(), nowIso())

    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/admin/media', learner)).status, 403)

    const admin = await login(base, 'ken', '123456')
    const all = await (await call(base, 'GET', '/api/v1/admin/media', admin)).json()
    assert.equal(all.total, 3)
    const row = all.items.find((item) => item.id === a.mediaId)
    assert.equal(row.username, 'ken')
    assert.equal(row.state, 'available')
    assert.equal(row.bytes, 1000)
    assert.deepEqual(row.video, { id: a.id, title: '小星星' }, '关联视频按 media_id 反查')
    assert.equal(all.items.find((item) => item.kind === 'score-image').video, null, '未关联视频为 null')

    const byUser = await (await call(base, 'GET', `/api/v1/admin/media?userId=${testUid}`, admin)).json()
    assert.equal(byUser.total, 2)
    const byQ = await (await call(base, 'GET', '/api/v1/admin/media?q=ken', admin)).json()
    assert.equal(byQ.total, 1)
    const byState = await (await call(base, 'GET', '/api/v1/admin/media?state=expired', admin)).json()
    assert.equal(byState.total, 0)
    const page = await (await call(base, 'GET', '/api/v1/admin/media?page=2&pageSize=2', admin)).json()
    assert.equal(page.items.length, 1)
    assert.equal(page.total, 3)
  } finally {
    cleanup()
  }
})
