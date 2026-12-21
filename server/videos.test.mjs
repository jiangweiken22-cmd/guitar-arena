/**
 * 练习视频上云 + 历史评语 + 7 天留存(2026-09-14):
 * - POST /api/v1/videos/upload:鉴权/类型/魔数/大小/幂等/落盘/回放隔离(本人·他人·授权老师);
 * - POST /videos 带完整 aiReview → GET /videos 原样返回(旧行无 aiReview 不炸);
 * - sweepExpiredVideos:过期记录删文件+file_path 置空(评语保留),未过期不动,孤儿文件清理。
 */

import assert from 'node:assert/strict'
import { existsSync, chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { configureMediaDeps } from './routes-media.mjs'
import { seedAccounts } from './seed.mjs'
import { sweepExpiredVideos } from './video-retention.mjs'

let dir
let db
let server
let base

/* 合法 mp4 魔数:.... ftyp isom */
const MP4_BYTES = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(16)])
const MP4_BASE64 = MP4_BYTES.toString('base64')
const REVIEW = {
  summary: '这一遍弹得很投入',
  strengths: [{ title: '节奏很稳', detail: '全程节奏稳定。' }],
  improvements: [{ title: '左手靠近品丝', detail: '按弦再靠近品丝一点。' }],
}

function loginCookie(res) {
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

async function register(username) {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'secret66' }),
  })
  assert.equal(res.status, 201)
  return { cookie: loginCookie(res), userId: (await res.json()).user.id }
}

async function login(username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200)
  return loginCookie(res)
}

function post(path, cookie, body, key = `k-${crypto.randomUUID()}`) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'idempotency-key': key },
    body: JSON.stringify(body),
  })
}

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tingxian-videos-'))
  process.env.MEDIA_DIR = dir
  db = openDatabase(':memory:')
  seedAccounts(db)
  server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

test.afterEach(async () => {
  server.close()
  db.close()
  configureMediaDeps({ maxVideoUploadBytes: undefined })
  delete process.env.MEDIA_DIR
  rmSync(dir, { recursive: true, force: true })
})

test('videos/upload:未登录 401;坏 mime 400;魔数不符 415;超上限 413', async () => {
  const { cookie } = await register('mei')
  const anon = await post('/api/v1/videos/upload', '', { fileName: 'a.mp4', mimeType: 'video/mp4', base64: MP4_BASE64 })
  assert.equal(anon.status, 401)
  const badMime = await post('/api/v1/videos/upload', cookie, { fileName: 'a.gif', mimeType: 'image/gif', base64: MP4_BASE64 })
  assert.equal(badMime.status, 400)
  const sniff = await post('/api/v1/videos/upload', cookie, { fileName: 'a.webm', mimeType: 'video/webm', base64: MP4_BASE64 })
  assert.equal(sniff.status, 415) // 声明 webm 实为 mp4 族
  configureMediaDeps({ maxVideoUploadBytes: 8 })
  const big = await post('/api/v1/videos/upload', cookie, { fileName: 'a.mp4', mimeType: 'video/mp4', base64: MP4_BASE64 })
  assert.equal(big.status, 413)
})

test('videos/upload 成功:落盘 + 幂等 + 本人可回放,他人 404,授权老师可回放', async () => {
  const { cookie, userId } = await register('mei')
  const key = `up-${crypto.randomUUID()}`
  const res = await post('/api/v1/videos/upload', cookie, { fileName: 'take.mp4', mimeType: 'video/mp4', base64: MP4_BASE64 }, key)
  assert.equal(res.status, 201)
  const { media } = await res.json()
  assert.ok(media.path.startsWith(`/media/${userId}/videos/`))
  assert.equal(media.kind, 'video')
  const rel = media.path.slice('/media/'.length)
  assert.ok(existsSync(join(dir, rel)), '视频应落盘')

  // 同幂等键+同请求体重放:同一路径,不重复落盘
  const replay = await post('/api/v1/videos/upload', cookie, { fileName: 'take.mp4', mimeType: 'video/mp4', base64: MP4_BASE64 }, key)
  assert.equal(replay.status, 201)
  assert.equal((await replay.json()).media.path, media.path)

  // 本人回放 200
  const own = await fetch(`${base}${media.path}`, { headers: { cookie } })
  assert.equal(own.status, 200)
  assert.match(own.headers.get('content-type'), /video\/mp4/)

  // 其他学员 404
  const other = await register('bob')
  const denied = await fetch(`${base}${media.path}`, { headers: { cookie: other.cookie } })
  assert.equal(denied.status, 404)

  // 无师生关系的老师 404;建立关系后 200
  const teacher = await login('laoshi', 'laoshi')
  const noRelation = await fetch(`${base}${media.path}`, { headers: { cookie: teacher } })
  assert.equal(noRelation.status, 404)
  const teacherId = db.prepare('SELECT id FROM users WHERE username = ?').get('laoshi').id
  db.prepare("INSERT INTO teacher_students(teacher_id, student_id, status, assigned_at) VALUES(?, ?, 'active', ?)")
    .run(teacherId, userId, new Date().toISOString())
  const related = await fetch(`${base}${media.path}`, { headers: { cookie: teacher } })
  assert.equal(related.status, 200)
})

test('提交视频带完整 aiReview:GET /videos 原样返回;旧行无 aiReview 不炸', async () => {
  const { cookie, userId } = await register('mei')
  const res = await post('/api/v1/videos', cookie, {
    title: 'take.mp4', filePath: `/media/${userId}/videos/x.mp4`, aiComment: REVIEW.summary, aiReview: REVIEW,
  })
  assert.equal(res.status, 201)
  // 旧格式行(没有 ai_review_json)共存
  db.prepare('INSERT INTO video_reviews(id, user_id, title, status, ai_comment, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run('legacy-1', userId, 'old.mp4', 'submitted', '旧摘要', new Date().toISOString(), new Date().toISOString())

  const list = await fetch(`${base}/api/v1/videos`, { headers: { cookie } })
  assert.equal(list.status, 200)
  const { videos } = await list.json()
  assert.equal(videos.length, 2)
  const fresh = videos.find((v) => v.title === 'take.mp4')
  assert.deepEqual(fresh.aiReview, REVIEW)
  const legacy = videos.find((v) => v.title === 'old.mp4')
  assert.equal(legacy.aiReview, null)
  assert.equal(legacy.aiComment, '旧摘要')
})

test('sweepExpiredVideos:过期记录删文件+file_path 置空(评语保留),未过期与孤儿各归各位', async () => {
  const { userId } = await register('mei')
  const now = Date.now()
  const oldIso = new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString()
  const newIso = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString()
  const oldRel = `${userId}/videos/old.mp4`
  const newRel = `${userId}/videos/new.mp4`
  mkdirSync(join(dir, userId, 'videos'), { recursive: true })
  writeFileSync(join(dir, oldRel), MP4_BYTES)
  writeFileSync(join(dir, newRel), MP4_BYTES)
  // 孤儿文件:DB 无引用,mtime 10 天前
  const orphanRel = `${userId}/videos/orphan.mp4`
  writeFileSync(join(dir, orphanRel), MP4_BYTES)
  const tenDaysAgo = new Date(now - 10 * 24 * 60 * 60 * 1000)
  utimesSync(join(dir, orphanRel), tenDaysAgo, tenDaysAgo)

  const insert = db.prepare('INSERT INTO video_reviews(id, user_id, title, file_path, status, ai_comment, ai_review_json, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
  insert.run('v-old', userId, 'old.mp4', `/media/${oldRel}`, 'submitted', '旧摘要', JSON.stringify(REVIEW), oldIso, oldIso)
  insert.run('v-new', userId, 'new.mp4', `/media/${newRel}`, 'submitted', '新摘要', null, newIso, newIso)

  const result = sweepExpiredVideos(db, { nowMs: now })
  assert.equal(result.rowsCleared, 1)
  assert.equal(result.orphansRemoved, 1)

  // 过期:文件删除、file_path 置空、评语完整保留、精确终态落库(P1)
  const oldRow = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get('v-old')
  assert.equal(oldRow.file_path, null)
  assert.equal(oldRow.media_state, 'expired')
  assert.ok(oldRow.media_cleaned_at, '清理时间应落库')
  assert.equal(oldRow.media_clean_reason, 'retention-7d')
  assert.equal(oldRow.ai_comment, '旧摘要')
  assert.deepEqual(JSON.parse(oldRow.ai_review_json), REVIEW)
  assert.ok(!existsSync(join(dir, oldRel)), '过期视频文件应被删除')

  // 未过期:原样保留
  const newRow = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get('v-new')
  assert.equal(newRow.file_path, `/media/${newRel}`)
  assert.ok(existsSync(join(dir, newRel)), '未过期视频文件不动')

  // 孤儿:已删除
  assert.ok(!existsSync(join(dir, orphanRel)), '孤儿文件应被删除')
})

test('P1 媒体状态七态:unknown(旧空路径)/available/missing/expired 精确区分', async () => {
  const { cookie, userId } = await register('mei')
  mkdirSync(join(dir, userId, 'videos'), { recursive: true })

  // available:真实上传落盘后提交
  const up = await post('/api/v1/videos/upload', cookie, { fileName: 'ok.mp4', mimeType: 'video/mp4', base64: MP4_BASE64 })
  const { media } = await up.json()
  await post('/api/v1/videos', cookie, { title: 'ok.mp4', filePath: media.path, aiComment: '好' })

  // missing:file_path 非空但磁盘文件不存在
  db.prepare('INSERT INTO video_reviews(id, user_id, title, file_path, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run('v-missing', userId, 'gone.mp4', `/media/${userId}/videos/gone.mp4`, 'submitted', new Date().toISOString(), new Date().toISOString())

  // unknown:旧版只有评语、从未有文件路径(不得显示"已超 7 天清理")
  db.prepare('INSERT INTO video_reviews(id, user_id, title, status, ai_comment, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run('v-legacy', userId, 'legacy.mp4', 'submitted', '旧摘要', new Date(Date.now() - 30 * 86400_000).toISOString(), new Date().toISOString())

  // expired:留存清扫真实删除后落库终态
  const expRel = `${userId}/videos/exp.mp4`
  writeFileSync(join(dir, expRel), MP4_BYTES)
  const oldIso = new Date(Date.now() - 8 * 86400_000).toISOString()
  db.prepare('INSERT INTO video_reviews(id, user_id, title, file_path, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run('v-exp', userId, 'exp.mp4', `/media/${expRel}`, 'submitted', oldIso, oldIso)
  sweepExpiredVideos(db)

  const { videos } = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  const byTitle = Object.fromEntries(videos.map((v) => [v.title, v]))
  assert.equal(byTitle['ok.mp4'].mediaState, 'available')
  assert.equal(byTitle['gone.mp4'].mediaState, 'missing')
  assert.equal(byTitle['legacy.mp4'].mediaState, 'unknown', '旧空路径必须是 unknown,不得虚构清理')
  assert.equal(byTitle['exp.mp4'].mediaState, 'expired')
  assert.ok(byTitle['exp.mp4'].mediaCleanedAt, 'expired 应带真实清理时间')
  assert.equal(byTitle['legacy.mp4'].mediaCleanedAt, null, 'unknown 不得补写清理时间')
})

test('P1 清扫删除失败不伪装成功:保留 file_path + 记录错误,下轮可重试', async () => {
  const { userId } = await register('mei')
  const rel = `${userId}/videos/locked.mp4`
  mkdirSync(join(dir, userId, 'videos'), { recursive: true })
  writeFileSync(join(dir, rel), MP4_BYTES)
  const oldIso = new Date(Date.now() - 8 * 86400_000).toISOString()
  db.prepare('INSERT INTO video_reviews(id, user_id, title, file_path, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
    .run('v-locked', userId, 'locked.mp4', `/media/${rel}`, 'submitted', oldIso, oldIso)

  const videosDir = join(dir, userId, 'videos')
  chmodSync(videosDir, 0o555) // 目录只读 → unlink 失败
  try {
    const result = sweepExpiredVideos(db)
    assert.equal(result.rowsCleared, 0, '删除失败不得计入已清理')
    assert.equal(result.cleanErrors, 1)
    const row = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get('v-locked')
    assert.equal(row.file_path, `/media/${rel}`, '失败时保留 file_path')
    assert.notEqual(row.media_state, 'expired', '失败不得标记 expired')
    assert.ok(row.media_clean_error, '应记录清理错误')
    assert.ok(existsSync(join(dir, rel)), '文件应仍在')
  } finally {
    chmodSync(videosDir, 0o755)
  }

  // 恢复权限后下轮重试成功
  const retry = sweepExpiredVideos(db)
  assert.equal(retry.rowsCleared, 1)
  const row = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get('v-locked')
  assert.equal(row.media_state, 'expired')
  assert.equal(row.media_clean_error, null)
})

test('P1 通知去重:学员标记已读 learnerReadAt;他人/未登录不可标记', async () => {
  const { cookie, userId } = await register('mei')
  await post('/api/v1/videos', cookie, { title: 'read.mp4', aiComment: '评语' })
  const { videos } = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  const video = videos.find((v) => v.title === 'read.mp4')
  assert.equal(video.learnerReadAt, null)

  const res = await post(`/api/v1/videos/${video.id}/read`, cookie, {})
  assert.equal(res.status, 200)
  const { video: marked } = await res.json()
  assert.ok(marked.learnerReadAt)

  const again = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  assert.equal(again.videos.find((v) => v.id === video.id).learnerReadAt, marked.learnerReadAt)

  // 他人 404(防枚举),未登录 401
  const other = await register('bob')
  const denied = await post(`/api/v1/videos/${video.id}/read`, other.cookie, {})
  assert.equal(denied.status, 404)
  const anon = await post(`/api/v1/videos/${video.id}/read`, '', {})
  assert.equal(anon.status, 401)
})

/* ── P1 审查修复:DELETE /videos 本人删除自己的视频记录 ── */

test('DELETE /videos:未登录 401;他人 404;本人删除档案(媒体文件/点评/任务/档案一并移除)', async () => {
  const { cookie } = await register('deleter')
  const created = await post('/api/v1/videos', cookie, { clientUploadId: 'up-del-0001', title: '练习.mp4' })
  assert.equal(created.status, 201)
  const video = (await created.json()).video
  const put = await fetch(`${base}/api/v1/videos/${video.id}/media`, {
    method: 'PUT',
    headers: { cookie, 'content-type': 'video/mp4', 'idempotency-key': `put-${crypto.randomUUID()}` },
    body: MP4_BYTES,
  })
  assert.equal(put.status, 201)
  const { media } = await put.json()
  const rel = media.path.slice('/media/'.length)
  assert.ok(existsSync(join(dir, rel)), '上传后文件应落盘')

  const anon = await fetch(`${base}/api/v1/videos/${video.id}`, { method: 'DELETE', headers: { 'idempotency-key': 'del-anon' } })
  assert.equal(anon.status, 401)
  const other = await register('outsider2')
  const denied = await fetch(`${base}/api/v1/videos/${video.id}`, { method: 'DELETE', headers: { cookie: other.cookie, 'idempotency-key': 'del-other' } })
  assert.equal(denied.status, 404, '他人删除一律 404,不暴露存在性')
  assert.ok(existsSync(join(dir, rel)), '他人删除失败后文件不动')

  const res = await fetch(`${base}/api/v1/videos/${video.id}`, { method: 'DELETE', headers: { cookie, 'idempotency-key': 'del-1' } })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, deletedId: video.id })
  const { videos } = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  assert.ok(!videos.some((row) => row.id === video.id), '列表不再出现已删档案')
  const detail = await fetch(`${base}/api/v1/videos/${video.id}`, { headers: { cookie } })
  assert.equal(detail.status, 404)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM videos WHERE id = ?').get(video.id).n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM video_reviews WHERE video_id = ?').get(video.id).n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM media_files WHERE id = ?').get(media.id).n, 0)
  assert.ok(!existsSync(join(dir, rel)), '物理文件一并删除')
})

test('DELETE /videos:进行中点评任务 409,终态后可删;旧未关联行兼容删除', async () => {
  const { cookie, userId } = await register('legacydel')
  const archive = await post('/api/v1/videos', cookie, { clientUploadId: 'up-del-0002', title: '点评中.mp4' })
  assert.equal(archive.status, 201)
  const video = (await archive.json()).video
  const now = new Date().toISOString()
  db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, idempotency_key, created_at, updated_at)
    VALUES(?, ?, ?, 1, 'queued', ?, ?, ?)`).run(crypto.randomUUID(), video.id, userId, `job-${crypto.randomUUID()}`, now, now)
  const conflict = await fetch(`${base}/api/v1/videos/${video.id}`, { method: 'DELETE', headers: { cookie, 'idempotency-key': 'del-busy' } })
  assert.equal(conflict.status, 409)
  assert.match((await conflict.json()).error, /点评中/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM videos WHERE id = ?').get(video.id).n, 1, '409 不删任何行')

  db.prepare("UPDATE video_review_jobs SET status = 'cancelled' WHERE video_id = ?").run(video.id)
  const ok = await fetch(`${base}/api/v1/videos/${video.id}`, { method: 'DELETE', headers: { cookie, 'idempotency-key': 'del-after' } })
  assert.equal(ok.status, 200)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM video_review_jobs WHERE video_id = ?').get(video.id).n, 0, '任务行一并移除')

  /* 旧未关联行(video_id IS NULL)直接插行模拟,删除后列表清空 */
  const legacyId = crypto.randomUUID()
  db.prepare(`INSERT INTO video_reviews(id, user_id, title, status, created_at, updated_at)
    VALUES(?, ?, '旧记录.mp4', 'submitted', ?, ?)`).run(legacyId, userId, now, now)
  const before = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  assert.ok(before.videos.some((row) => row.id === legacyId), '旧行先在列表里')
  const res = await fetch(`${base}/api/v1/videos/${legacyId}`, { method: 'DELETE', headers: { cookie, 'idempotency-key': 'del-legacy' } })
  assert.equal(res.status, 200)
  const after = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  assert.equal(after.videos.length, 0, '档案与旧行都已删除')
})
