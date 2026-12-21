/**
 * P5 后台「视频与点评」(规格 §3.3 + §5.2):
 * 列表过滤分页、详情、重复候选、人工确认关联(可撤销、学员端折叠)、
 * 重新点评(审计+任务)、隐藏/恢复点评(学员端不可见)。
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
  /* available 状态要求文件真实落盘:测试媒体目录放临时目录 */
  const mediaRoot = mkdtempSync(path.join(tmpdir(), 'tingxian-media-'))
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

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const HASH_C = 'c'.repeat(64)
const HASH_D = 'd'.repeat(64)

/** 直插视频档案(+可选媒体/首版点评);withMedia 时媒体文件真实落盘。 */
function makeArchive(db, mediaRoot, { owner, title, hash = null, withMedia = false, summary = null, teacherComment = null, createdAt }) {
  const id = crypto.randomUUID()
  const now = createdAt ?? nowIso()
  db.prepare('INSERT INTO videos(id, user_id, client_upload_id, title, score_id, content_hash, created_at, updated_at) VALUES(?, ?, ?, ?, NULL, ?, ?, ?)')
    .run(id, owner, `up-${id.slice(0, 8)}`, title, hash, now, now)
  let reviewId = null
  if (withMedia) {
    const mediaId = crypto.randomUUID()
    const rel = `${owner}/videos/${id}.mp4`
    mkdirSync(path.join(mediaRoot, owner, 'videos'), { recursive: true })
    writeFileSync(path.join(mediaRoot, rel), Buffer.from('fake-video-bytes'))
    db.prepare(`INSERT INTO media_files(id, user_id, kind, path, bytes, sha256, mime_type, state, uploaded_at, expires_at, created_at)
      VALUES(?, ?, 'practice-video', ?, 1000, ?, 'video/mp4', 'available', ?, ?, ?)`)
      .run(mediaId, owner, `/media/${rel}`, hash, now, new Date(Date.now() + 7 * 86400_000).toISOString(), now)
    db.prepare('UPDATE videos SET media_id = ? WHERE id = ?').run(mediaId, id)
  }
  if (summary !== null || teacherComment !== null) {
    reviewId = crypto.randomUUID()
    db.prepare(`INSERT INTO video_reviews(id, user_id, title, status, ai_comment, ai_review_json, teacher_comment, video_id, review_version, created_at, updated_at)
      VALUES(?, ?, ?, 'reviewed', ?, ?, ?, ?, 1, ?, ?)`)
      .run(reviewId, owner, title, summary, summary ? JSON.stringify({ summary, strengths: [], improvements: [] }) : null,
        teacherComment, id, now, now)
    db.prepare('UPDATE videos SET latest_review_id = ? WHERE id = ?').run(reviewId, id)
  }
  return { id, reviewId }
}

/** 直插旧未关联点评行。 */
function makeLegacy(db, { owner, title, summary = null, teacherComment = null, createdAt }) {
  const id = crypto.randomUUID()
  const now = createdAt ?? nowIso()
  db.prepare(`INSERT INTO video_reviews(id, user_id, title, status, ai_comment, ai_review_json, teacher_comment, video_id, created_at, updated_at)
    VALUES(?, ?, ?, 'reviewed', ?, ?, ?, NULL, ?, ?)`)
    .run(id, owner, title, summary, summary ? JSON.stringify({ summary, strengths: [], improvements: [] }) : null, teacherComment, now, now)
  return { id }
}

test('列表:档案+旧行统一卡片,过滤与分页;非 admin 403', async () => {
  const { db, server, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const testId = userId(db, 'test')
    makeArchive(db, mediaRoot, { owner: ken, title: '欢乐颂练习', hash: HASH_A, withMedia: true, summary: '节奏稳定' })
    makeArchive(db, mediaRoot, { owner: testId, title: '小星星', summary: '按弦准确', teacherComment: '很好' })
    makeLegacy(db, { owner: ken, title: '旧视频', summary: '旧摘要' })

    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/admin/videos', learner)).status, 403)

    const admin = await login(base, 'ken', '123456')
    const all = await (await call(base, 'GET', '/api/v1/admin/videos', admin)).json()
    assert.equal(all.total, 3)
    assert.deepEqual(all.videos.map((v) => v.title).sort(), ['欢乐颂练习', '小星星', '旧视频'].sort())

    const byQ = await (await call(base, 'GET', '/api/v1/admin/videos?q=欢乐颂', admin)).json()
    assert.equal(byQ.total, 1)
    assert.equal(byQ.videos[0].username, 'ken')

    const byTeacher = await (await call(base, 'GET', '/api/v1/admin/videos?teacherStatus=commented', admin)).json()
    assert.equal(byTeacher.total, 1)
    assert.equal(byTeacher.videos[0].title, '小星星')

    const byMedia = await (await call(base, 'GET', '/api/v1/admin/videos?mediaState=available', admin)).json()
    assert.equal(byMedia.total, 1)
    assert.equal(byMedia.videos[0].title, '欢乐颂练习')

    const page = await (await call(base, 'GET', '/api/v1/admin/videos?page=2&pageSize=2', admin)).json()
    assert.equal(page.videos.length, 1)
    assert.equal(page.total, 3)
  } finally {
    cleanup()
  }
})

test('重复候选:同哈希/同名+时间接近+相同摘要;同名不同摘要不生成候选', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    /* 同哈希两份(生产 beethoven-demo.mp4 情形) */
    makeArchive(db, mediaRoot, { owner: ken, title: 'beethoven-demo.mp4', hash: HASH_A, withMedia: true, summary: '同一摘要' })
    makeArchive(db, mediaRoot, { owner: ken, title: 'beethoven-demo.mp4', hash: HASH_A, withMedia: true, summary: '同一摘要' })
    /* 同名、时间接近、摘要不同 → 不得折叠,也不生成候选(哈希也刻意不同) */
    makeArchive(db, mediaRoot, { owner: ken, title: '练习.mp4', hash: HASH_C, summary: '摘要甲' })
    makeArchive(db, mediaRoot, { owner: ken, title: '练习.mp4', hash: HASH_D, summary: '摘要乙' })
    /* 同名同摘要但时间差 10 天 → 不生成 */
    makeArchive(db, mediaRoot, { owner: ken, title: '旧曲', summary: '相同', createdAt: '2026-09-01T00:00:00.000Z' })
    makeArchive(db, mediaRoot, { owner: ken, title: '旧曲', summary: '相同', createdAt: '2026-09-11T00:00:00.000Z' })
    /* 哈希相同但标题不同 → 同内容即候选(规格:已有准确内容哈希优先于文件名) */
    makeArchive(db, mediaRoot, { owner: ken, title: '不同名甲.mp4', hash: HASH_B, summary: null })
    makeArchive(db, mediaRoot, { owner: ken, title: '不同名乙.mp4', hash: HASH_B, summary: null })

    const admin = await login(base, 'ken', '123456')
    const { candidates } = await (await call(base, 'GET', '/api/v1/admin/videos/duplicates', admin)).json()
    const pair = candidates.filter((c) => c.a.title === 'beethoven-demo.mp4' || c.b.title === 'beethoven-demo.mp4')
    assert.equal(pair.length, 1)
    assert.ok(pair[0].reasons.includes('same-hash'))
    assert.ok(pair[0].reasons.includes('same-name-summary'))
    assert.equal(candidates.filter((c) => c.a.title === '练习.mp4' || c.b.title === '练习.mp4').length, 0, '同名不同摘要不出候选')
    assert.equal(candidates.filter((c) => c.a.title === '旧曲' || c.b.title === '旧曲').length, 0, '时间差超窗不出候选')
    const crossName = candidates.filter((c) => c.reasons.includes('same-hash') && c.a.title !== c.b.title)
    assert.equal(crossName.length, 1, '同哈希不同名也是候选(人工确认才折叠)')
  } finally {
    cleanup()
  }
})

test('关联:人工确认建立、学员端折叠一张卡、撤销后恢复', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const a = makeArchive(db, mediaRoot, { owner: ken, title: 'demo.mp4', hash: HASH_A, withMedia: true, summary: '同' })
    const b = makeArchive(db, mediaRoot, { owner: ken, title: 'demo.mp4', hash: HASH_A, withMedia: true, summary: '同' })
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'ken', '123456')

    /* 建立关联(幂等:重复提交返回已有) */
    const created = await call(base, 'POST', '/api/v1/admin/video-links', admin,
      { primaryRef: `video:${a.id}`, duplicateRef: `video:${b.id}`, note: '同一文件' }, { 'idempotency-key': 'link-1' })
    assert.equal(created.status, 201)
    const link = (await created.json()).link
    const replay = await call(base, 'POST', '/api/v1/admin/video-links', admin,
      { primaryRef: `video:${a.id}`, duplicateRef: `video:${b.id}` }, { 'idempotency-key': 'link-2' })
    assert.equal((await replay.json()).deduped, true)

    /* 审计留痕 */
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.video-link'").get().n, 1)

    /* 学员端折叠:两张卡变一张,主卡带关联数 */
    const list = await (await call(base, 'GET', '/api/v1/videos', learner)).json()
    const cards = list.videos.filter((v) => v.title === 'demo.mp4')
    assert.equal(cards.length, 1)
    assert.equal(cards[0].id, a.id)
    assert.equal(cards[0].linkedDuplicateCount, 1)

    /* 后台列表同样折叠 */
    const adminList = await (await call(base, 'GET', '/api/v1/admin/videos', admin)).json()
    assert.equal(adminList.videos.filter((v) => v.title === 'demo.mp4').length, 1)

    /* 原记录与文件都还在(不物理删除) */
    assert.ok(db.prepare('SELECT id FROM videos WHERE id = ?').get(b.id))

    /* 撤销 → 学员端恢复两张卡 */
    const revoked = await call(base, 'POST', `/api/v1/admin/video-links/${link.id}/revoke`, admin, {}, { 'idempotency-key': 'revoke-1' })
    assert.equal(revoked.status, 200)
    const after = await (await call(base, 'GET', '/api/v1/videos', learner)).json()
    assert.equal(after.videos.filter((v) => v.title === 'demo.mp4').length, 2)
  } finally {
    cleanup()
  }
})

test('重新点评:缺媒体 409;有媒体建任务+审计;进行中任务去重', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const noMedia = makeArchive(db, mediaRoot, { owner: ken, title: '无媒体' })
    const withMedia = makeArchive(db, mediaRoot, { owner: ken, title: '有媒体', withMedia: true })
    const admin = await login(base, 'ken', '123456')

    const missing = await call(base, 'POST', `/api/v1/admin/videos/${noMedia.id}/re-review`, admin, {}, { 'idempotency-key': 'rr-1' })
    assert.equal(missing.status, 409)
    assert.equal((await missing.json()).code, 'media-missing')

    const ok = await call(base, 'POST', `/api/v1/admin/videos/${withMedia.id}/re-review`, admin, {}, { 'idempotency-key': 'rr-2' })
    assert.equal(ok.status, 202)
    const job = (await ok.json()).job
    assert.ok(job.id)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.video-rereview'").get().n, 1)

    /* 进行中(queued/running)再去重 */
    db.prepare("UPDATE video_review_jobs SET status = 'queued' WHERE id = ?").run(job.id)
    const dup = await call(base, 'POST', `/api/v1/admin/videos/${withMedia.id}/re-review`, admin, {}, { 'idempotency-key': 'rr-3' })
    assert.equal((await dup.json()).deduped, true)
  } finally {
    cleanup()
  }
})

test('隐藏点评:学员端不可见(档案版+旧行),恢复后回来;审计留痕', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const archive = makeArchive(db, mediaRoot, { owner: ken, title: '档案版', summary: '错误点评' })
    const legacy = makeLegacy(db, { owner: ken, title: '旧行版', summary: '错误旧点评' })
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'ken', '123456')

    /* 隐藏档案最新版 → 卡片摘要消失但卡还在;隐藏旧行 → 旧行卡消失 */
    await call(base, 'POST', `/api/v1/admin/reviews/${archive.reviewId}/visibility`, admin, { hidden: true }, { 'idempotency-key': 'hide-1' })
    await call(base, 'POST', `/api/v1/admin/reviews/${legacy.id}/visibility`, admin, { hidden: true }, { 'idempotency-key': 'hide-2' })

    let list = await (await call(base, 'GET', '/api/v1/videos', learner)).json()
    const archiveCard = list.videos.find((v) => v.id === archive.id)
    assert.equal(archiveCard.aiComment, null, '隐藏后学员看不到点评摘要')
    assert.equal(archiveCard.reviewCount, 0)
    assert.equal(list.videos.find((v) => v.id === legacy.id), undefined, '隐藏的旧行不再显示')

    /* 管理端仍可见原文与 hidden 标记 */
    const detail = await (await call(base, 'GET', `/api/v1/admin/videos/${archive.id}`, admin)).json()
    assert.equal(detail.reviews[0].aiComment, '错误点评')
    assert.ok(detail.reviews[0].hiddenAt)

    /* 恢复 */
    await call(base, 'POST', `/api/v1/admin/reviews/${legacy.id}/visibility`, admin, { hidden: false }, { 'idempotency-key': 'unhide-1' })
    list = await (await call(base, 'GET', '/api/v1/videos', learner)).json()
    assert.ok(list.videos.find((v) => v.id === legacy.id), '恢复后旧行卡回来')

    const actions = db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'admin.review-%' ORDER BY created_at").all().map((r) => r.action)
    assert.deepEqual(actions, ['admin.review-hide', 'admin.review-hide', 'admin.review-unhide'])
  } finally {
    cleanup()
  }
})

test('详情:档案含媒体/版本/任务/关联;旧行合成单版本;404', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const ken = userId(db, 'ken')
    const archive = makeArchive(db, mediaRoot, { owner: ken, title: '详情', withMedia: true, summary: 'v1' })
    const legacy = makeLegacy(db, { owner: ken, title: '旧详情', summary: '旧摘要' })
    const admin = await login(base, 'ken', '123456')

    const detail = await (await call(base, 'GET', `/api/v1/admin/videos/${archive.id}`, admin)).json()
    assert.equal(detail.video.title, '详情')
    assert.ok(detail.media)
    assert.equal(detail.media.state, 'available')
    assert.equal(detail.reviews.length, 1)
    assert.equal(detail.reviews[0].aiReview.summary, 'v1')
    assert.deepEqual(detail.jobs, [])
    assert.deepEqual(detail.links, [])

    const legacyDetail = await (await call(base, 'GET', `/api/v1/admin/videos/${legacy.id}`, admin)).json()
    assert.equal(legacyDetail.video.kind, 'legacy')
    assert.equal(legacyDetail.reviews.length, 1)
    assert.equal(legacyDetail.reviews[0].aiComment, '旧摘要')

    assert.equal((await call(base, 'GET', `/api/v1/admin/videos/${crypto.randomUUID()}`, admin)).status, 404)
  } finally {
    cleanup()
  }
})
