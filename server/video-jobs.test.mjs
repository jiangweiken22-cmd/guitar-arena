/**
 * P4 视频档案 + 持久点评任务测试(规格 §5.1/§5.3/§5.4):
 * - 统一身份:clientUploadId 建档去重;流式上传服务端实算 sha256;同内容幂等/异内容 409;
 * - 持久任务:提交即 202,重复提交返回已有任务;成功落库点评+latest_review_id;重评=同档案新版本;
 *   网络失败 outcome-unknown;429/未配置/坏输出 failed;取消仅 queued;他人不可见;
 * - 留存:media_files 到期清理 + 同步点评终态;运行中任务引用的媒体跳过;
 * - 旧格式提交转发:产生关联档案,不再出现未关联第二份。
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { publishConfigChanges } from './config-center.mjs'
import { openDatabase } from './db.mjs'
import { configureVideoJobDeps } from './video-jobs.mjs'
import { sweepExpiredVideos } from './video-retention.mjs'

const FAKE_KEY = 'sk-test-dummy-jobs-not-real'
const MP4_BYTES = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from('p4-video-payload-0123456789')])
const GOOD_REVIEW = {
  summary: '这一遍弹得很投入，节奏比上次稳。',
  strengths: [{ title: '右手拨弦很放松', detail: '0:03 起拨弦动作自然。' }],
  improvements: [{ title: '左手按弦靠近品丝', detail: '0:41 处音有点闷。' }],
}

let dir
let db
let server
let base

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

function post(path, cookie, body, key = `k-${crypto.randomUUID()}`) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'idempotency-key': key },
    body: JSON.stringify(body ?? {}),
  })
}

function putMedia(videoId, cookie, bytes = MP4_BYTES, mime = 'video/mp4') {
  return fetch(`${base}/api/v1/videos/${videoId}/media`, {
    method: 'PUT',
    headers: { 'content-type': mime, cookie },
    body: bytes,
  })
}

/** 假 Kimi:捕获请求体,返回固定 review;status !== 200 模拟限流;throwOnCall 模拟网络失败;delayMs 模拟慢调用。 */
function fakeKimi(captured, { content = GOOD_REVIEW, status = 200, throwOnCall = false, delayMs = 0 } = {}) {
  return async (url, options) => {
    captured.push(JSON.parse(options.body))
    if (throwOnCall) throw new Error('socket hang up')
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
    if (status !== 200) return { ok: false, status, json: async () => ({}), text: async () => 'rate limited' }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'kimi-k3-jobs-test',
        choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
        usage: { prompt_tokens: 120, completion_tokens: 230, total_tokens: 350 },
      }),
      text: async () => '',
    }
  }
}

async function waitJob(cookie, jobId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = await fetch(`${base}/api/v1/video-review-jobs/${jobId}`, { headers: { cookie } })
    assert.equal(res.status, 200)
    const { job } = await res.json()
    if (!['queued', 'running'].includes(job.status)) return job
    if (Date.now() > deadline) assert.fail(`任务 ${jobId} 超时未结束,停在 ${job.status}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** 建档 + 上传媒体,返回 { videoId, media }。 */
async function archiveWithMedia(cookie, clientUploadId = `up-${crypto.randomUUID()}`) {
  const created = await post('/api/v1/videos', cookie, { clientUploadId, title: 'take.mp4' })
  assert.equal(created.status, 201)
  const { video } = await created.json()
  const uploaded = await putMedia(video.id, cookie)
  assert.equal(uploaded.status, 201)
  const body = await uploaded.json()
  return { videoId: video.id, media: body.media }
}

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tingxian-jobs-'))
  process.env.MEDIA_DIR = dir
  db = openDatabase(':memory:')
  server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

test.afterEach(async () => {
  server.close()
  db.close()
  configureVideoJobDeps({ fetchImpl: undefined })
  delete process.env.MEDIA_DIR
  delete process.env.MOONSHOT_API_KEY
  rmSync(dir, { recursive: true, force: true })
})

test('统一身份:同 clientUploadId 不重复建档;坏标识/坏哈希 400', async () => {
  const { cookie } = await register('mei')
  const clientUploadId = `up-${crypto.randomUUID()}`
  const first = await post('/api/v1/videos', cookie, { clientUploadId, title: 'take.mp4' })
  assert.equal(first.status, 201)
  const firstBody = await first.json()
  assert.equal(firstBody.existing, false)
  assert.equal(firstBody.video.reviewCount, 0)
  assert.equal(firstBody.video.mediaState, 'not-uploaded')

  const again = await post('/api/v1/videos', cookie, { clientUploadId, title: 'take.mp4' })
  assert.equal(again.status, 200)
  const againBody = await again.json()
  assert.equal(againBody.existing, true)
  assert.equal(againBody.video.id, firstBody.video.id)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM videos').get().n, 1)

  const badId = await post('/api/v1/videos', cookie, { clientUploadId: '短', title: 'x' })
  assert.equal(badId.status, 400)
  const badHash = await post('/api/v1/videos', cookie, { clientUploadId: `up-${crypto.randomUUID()}`, title: 'x', contentHash: 'not-a-hash' })
  assert.equal(badHash.status, 400)
})

test('流式上传:落盘+服务端实算 sha256;同内容重传幂等;异内容/声明哈希不符 409;类型与上限把关', async () => {
  const { cookie, userId } = await register('mei')
  const created = await post('/api/v1/videos', cookie, { clientUploadId: `up-${crypto.randomUUID()}`, title: 'take.mp4' })
  const { video } = await created.json()

  const badMime = await putMedia(video.id, cookie, MP4_BYTES, 'image/gif')
  assert.equal(badMime.status, 400)
  const sniff = await putMedia(video.id, cookie, MP4_BYTES, 'video/webm')
  assert.equal(sniff.status, 415) // 声明 webm 实为 mp4 族

  const uploaded = await putMedia(video.id, cookie)
  assert.equal(uploaded.status, 201)
  const { media, video: card } = await uploaded.json()
  assert.ok(media.path.startsWith(`/media/${userId}/videos/`))
  assert.equal(media.bytes, MP4_BYTES.length)
  assert.match(media.sha256, /^[0-9a-f]{64}$/)
  assert.equal(media.state, 'available')
  assert.ok(media.expiresAt, '应带到期时间(默认 7 天)')
  assert.equal(card.mediaState, 'available')
  assert.ok(existsSync(join(dir, media.path.slice('/media/'.length))), '文件应落盘')
  /* 服务端实算:与 createHash 独立复算一致 */
  const nodeCrypto = await import('node:crypto')
  assert.equal(media.sha256, nodeCrypto.createHash('sha256').update(MP4_BYTES).digest('hex'))

  /* 同内容重传:幂等返回已有媒体,不产生第二份文件 */
  const replay = await putMedia(video.id, cookie)
  assert.equal(replay.status, 200)
  const replayBody = await replay.json()
  assert.equal(replayBody.media.id, media.id)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM media_files').get().n, 1)

  /* 异内容:409(同名不同内容须换 clientUploadId 另建档案) */
  const other = Buffer.concat([MP4_BYTES, Buffer.from('different-tail')])
  const mismatch = await putMedia(video.id, cookie, other)
  assert.equal(mismatch.status, 409)
  assert.equal((await mismatch.json()).code, 'content-mismatch')

  /* 创建时声明的哈希与服务端实算不符:409 */
  const declared = await post('/api/v1/videos', cookie, {
    clientUploadId: `up-${crypto.randomUUID()}`, title: 'd.mp4',
    contentHash: '0'.repeat(64),
  })
  const declaredVideo = (await declared.json()).video
  const hashMismatch = await putMedia(declaredVideo.id, cookie)
  assert.equal(hashMismatch.status, 409)

  /* 超限:配置中心发布小上限,免造大 body */
  publishConfigChanges(db, { expectedRevision: 0, changes: { 'media.uploadMaxBytes': 1024 * 1024 }, actorId: 'test' })
  const big = Buffer.alloc(1024 * 1024 + 1)
  MP4_BYTES.copy(big, 0)
  const tooBig = await putMedia(video.id, cookie, big)
  assert.equal(tooBig.status, 413)
})

test('点评任务:无媒体 409;提交 202;重复提交返回已有任务;成功落库一卡一版;重评=同档案新版本', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  /* 慢调用 200ms:保证重复提交时首个任务仍在执行,去重判定确定 */
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured, { delayMs: 200 }) })
  const { cookie, userId } = await register('mei')

  const created = await post('/api/v1/videos', cookie, { clientUploadId: `up-${crypto.randomUUID()}`, title: '欢乐颂-take1.mp4' })
  const { video } = await created.json()
  const noMedia = await post(`/api/v1/videos/${video.id}/reviews`, cookie, {})
  assert.equal(noMedia.status, 409)

  await putMedia(video.id, cookie)
  const submitted = await post(`/api/v1/videos/${video.id}/reviews`, cookie, {})
  assert.equal(submitted.status, 202)
  const { job } = await submitted.json()
  assert.equal(job.status, 'queued')
  assert.equal(job.reviewVersion, 1)

  /* 重复提交(新幂等键):返回同一个执行中任务,不产生第二次调用 */
  const dup = await post(`/api/v1/videos/${video.id}/reviews`, cookie, {})
  assert.equal(dup.status, 200)
  const dupBody = await dup.json()
  assert.equal(dupBody.job.id, job.id)
  assert.equal(dupBody.deduped, true)

  /* 等首个任务完成 */
  const done = await waitJob(cookie, job.id)
  assert.equal(done.status, 'succeeded')
  assert.ok(done.resultReviewId)
  assert.ok(done.review, 'succeeded 应回传点评')
  assert.equal(done.review.aiReview.summary, GOOD_REVIEW.summary)
  assert.equal(captured.length, 1, '重复提交不得重复调用 Kimi')

  /* 档案卡:一张卡,reviewCount 1,latest_review_id 落库 */
  const list = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  assert.equal(list.videos.length, 1)
  assert.equal(list.videos[0].reviewCount, 1)
  assert.equal(list.videos[0].aiComment, GOOD_REVIEW.summary)
  const videoRow = db.prepare('SELECT * FROM videos WHERE id = ?').get(video.id)
  assert.equal(videoRow.latest_review_id, done.resultReviewId)
  /* kimi_calls 按用户记账 */
  const call = db.prepare('SELECT * FROM kimi_calls WHERE user_id = ?').get(userId)
  assert.equal(call.status, 'succeeded')
  assert.equal(call.total_tokens, 350)

  /* 重新点评:同档案新版本(reviewVersion 2),不新增第二张卡 */
  const sameKey = `job-${crypto.randomUUID()}`
  const again = await post(`/api/v1/videos/${video.id}/reviews`, cookie, {}, sameKey)
  assert.equal(again.status, 202)
  const againJob = (await again.json()).job
  assert.notEqual(againJob.id, job.id)
  assert.equal(againJob.reviewVersion, 2)

  /* 同幂等键重放:返回首次创建的任务,不新建 */
  const replay = await post(`/api/v1/videos/${video.id}/reviews`, cookie, {}, sameKey)
  assert.equal(replay.status, 200)
  const replayBody = await replay.json()
  assert.equal(replayBody.job.id, againJob.id)
  assert.equal(replayBody.replayed, true)

  const done2 = await waitJob(cookie, againJob.id)
  assert.equal(done2.status, 'succeeded')
  const list2 = await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()
  assert.equal(list2.videos.length, 1, '重评不得新增第二张视频卡')
  assert.equal(list2.videos[0].reviewCount, 2)

  /* 详情:两版点评都在 */
  const detail = await (await fetch(`${base}/api/v1/videos/${video.id}`, { headers: { cookie } })).json()
  assert.equal(detail.reviews.length, 2)
  assert.equal(detail.reviews[0].reviewVersion, 2)
})

test('任务失败口径:网络失败 outcome-unknown;429 failed;未配置 Key failed;坏输出 failed', async () => {
  const { cookie } = await register('mei')

  /* 网络层失败(请求可能已到达上游)→ outcome-unknown,不自动重试 */
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured, { throwOnCall: true }) })
  const a = await archiveWithMedia(cookie)
  const ja = (await (await post(`/api/v1/videos/${a.videoId}/reviews`, cookie, {})).json()).job
  const da = await waitJob(cookie, ja.id)
  assert.equal(da.status, 'outcome-unknown')
  assert.equal(da.errorCode, 'kimi-outcome-unknown')
  assert.match(da.errorMessage, /用量可能已消耗/)

  /* 429 → failed kimi-rate-limit */
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured, { status: 429 }) })
  const b = await archiveWithMedia(cookie)
  const jb = (await (await post(`/api/v1/videos/${b.videoId}/reviews`, cookie, {})).json()).job
  const db_ = await waitJob(cookie, jb.id)
  assert.equal(db_.status, 'failed')
  assert.equal(db_.errorCode, 'kimi-rate-limit')

  /* 未配置 Key → failed kimi-unconfigured,不触达上游 */
  delete process.env.MOONSHOT_API_KEY
  const beforeCalls = captured.length
  const c = await archiveWithMedia(cookie)
  const jc = (await (await post(`/api/v1/videos/${c.videoId}/reviews`, cookie, {})).json()).job
  const dc = await waitJob(cookie, jc.id)
  assert.equal(dc.status, 'failed')
  assert.equal(dc.errorCode, 'kimi-unconfigured')
  assert.equal(captured.length, beforeCalls, '未配置 Key 不应触达上游')

  /* 坏输出 → failed kimi-bad-output */
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured, { content: '{"summary":""}' }) })
  const d = await archiveWithMedia(cookie)
  const jd = (await (await post(`/api/v1/videos/${d.videoId}/reviews`, cookie, {})).json()).job
  const dd = await waitJob(cookie, jd.id)
  assert.equal(dd.status, 'failed')
  assert.equal(dd.errorCode, 'kimi-bad-output')
})

test('任务取消:queued 可取消;running/已结束 409;他人任务 404', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured) })
  const { cookie, userId } = await register('mei')
  const { videoId } = await archiveWithMedia(cookie)

  /* queued:直接在库里造一条(不 kick),走端点取消 */
  const now = new Date().toISOString()
  db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, idempotency_key, created_at, updated_at)
    VALUES('job-q', ?, ?, 1, 'queued', 'kq', ?, ?)`).run(videoId, userId, now, now)
  const cancelled = await post('/api/v1/video-review-jobs/job-q/cancel', cookie, {})
  assert.equal(cancelled.status, 200)
  assert.equal((await cancelled.json()).job.status, 'cancelled')

  /* running:409 不承诺取消计费 */
  db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, idempotency_key, created_at, updated_at)
    VALUES('job-r', ?, ?, 2, 'running', 'kr', ?, ?)`).run(videoId, userId, now, now)
  const running = await post('/api/v1/video-review-jobs/job-r/cancel', cookie, {})
  assert.equal(running.status, 409)
  assert.match((await running.json()).error, /无法保证取消计费/)

  /* 已结束:409 */
  db.prepare("UPDATE video_review_jobs SET status = 'succeeded' WHERE id = 'job-r'").run()
  const finished = await post('/api/v1/video-review-jobs/job-r/cancel', cookie, {})
  assert.equal(finished.status, 409)

  /* 他人:任务查询/取消 404(防枚举) */
  const other = await register('bob')
  const seeOther = await fetch(`${base}/api/v1/video-review-jobs/job-q`, { headers: { cookie: other.cookie } })
  assert.equal(seeOther.status, 404)
  const cancelOther = await post('/api/v1/video-review-jobs/job-q/cancel', other.cookie, {})
  assert.equal(cancelOther.status, 404)
})

test('已读:按版本标记;旧端点兼容档案 id;旧格式提交转发产生关联档案', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured) })
  const { cookie } = await register('mei')
  const { videoId } = await archiveWithMedia(cookie)
  const job = (await (await post(`/api/v1/videos/${videoId}/reviews`, cookie, {})).json()).job
  const done = await waitJob(cookie, job.id)
  assert.equal(done.status, 'succeeded')

  /* 按版本已读 */
  const read = await post(`/api/v1/videos/${videoId}/reviews/${done.resultReviewId}/read`, cookie, {})
  assert.equal(read.status, 200)
  assert.ok((await read.json()).video.learnerReadAt)
  const card = (await (await fetch(`${base}/api/v1/videos`, { headers: { cookie } })).json()).videos[0]
  assert.ok(card.learnerReadAt)

  /* 旧格式提交(无 clientUploadId):转发新链路——档案+首版点评关联,不再出现未关联行。
     旧契约:响应 id 是点评行 id(老师评语等旧链路以 video_reviews.id 为键) */
  const legacy = await post('/api/v1/videos', cookie, { title: 'old-take.mp4', aiComment: '旧摘要', aiReview: GOOD_REVIEW })
  assert.equal(legacy.status, 201)
  const legacyVideo = (await legacy.json()).video
  const linked = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get(legacyVideo.id)
  assert.ok(linked, '旧提交应产生首版点评')
  assert.ok(linked.video_id, '首版点评应关联档案')
  assert.equal(linked.review_version, 1)
  const archiveRow = db.prepare('SELECT * FROM videos WHERE id = ?').get(linked.video_id)
  assert.ok(archiveRow, '旧提交也应建档')
  assert.match(archiveRow.client_upload_id, /^legacy-/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM video_reviews WHERE video_id IS NULL AND user_id = ?').get(linked.user_id).n, 0)

  /* 旧端点 /videos/:id/read 用档案 id 标记最新版 */
  const markArchive = await post(`/api/v1/videos/${videoId}/read`, cookie, {})
  assert.equal(markArchive.status, 200)
})

test('留存:media_files 到期清理并同步点评终态;运行中任务引用的媒体跳过', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured) })
  const { cookie, userId } = await register('mei')

  /* 档案 A:任务完成后媒体到期 → 清理 */
  const a = await archiveWithMedia(cookie)
  const ja = (await (await post(`/api/v1/videos/${a.videoId}/reviews`, cookie, {})).json()).job
  const da = await waitJob(cookie, ja.id)
  assert.equal(da.status, 'succeeded')

  /* 档案 B:媒体到期但有运行中任务引用 → 跳过 */
  const b = await archiveWithMedia(cookie)
  const now = new Date().toISOString()
  db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, status, idempotency_key, created_at, updated_at)
    VALUES('job-hold', ?, ?, 1, 'running', 'kh', ?, ?)`).run(b.videoId, userId, now, now)

  const past = new Date(Date.now() - 8 * 86400_000).toISOString()
  db.prepare('UPDATE media_files SET expires_at = ? WHERE user_id = ?').run(past, userId)

  const result = sweepExpiredVideos(db)
  assert.ok(result.rowsCleared >= 1)
  const mediaA = db.prepare('SELECT * FROM media_files WHERE id = ?').get(a.media.id)
  assert.equal(mediaA.state, 'expired')
  assert.ok(mediaA.cleaned_at)
  assert.ok(!existsSync(join(dir, mediaA.path.slice('/media/'.length))), '到期文件应删除')
  /* 同路径点评记录同步终态 */
  const reviewA = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get(da.resultReviewId)
  assert.equal(reviewA.media_state, 'expired')
  assert.equal(reviewA.file_path, null)
  assert.ok(reviewA.ai_comment, '评语永久保留')

  const mediaB = db.prepare('SELECT * FROM media_files WHERE id = ?').get(b.media.id)
  assert.equal(mediaB.state, 'available', '运行中任务引用的媒体不得清理')
  assert.ok(existsSync(join(dir, mediaB.path.slice('/media/'.length))))

  /* 任务结束后下轮正常清理 */
  db.prepare("UPDATE video_review_jobs SET status = 'succeeded' WHERE id = 'job-hold'").run()
  const retry = sweepExpiredVideos(db)
  const mediaB2 = db.prepare('SELECT * FROM media_files WHERE id = ?').get(b.media.id)
  assert.equal(mediaB2.state, 'expired')
})

test('点评任务:不可压缩的超大视频落库 failed + VIDEO_TOO_LARGE_FOR_AI 且不触达上游', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured) })
  const { cookie } = await register('bigvid')

  const created = await post('/api/v1/videos', cookie, { clientUploadId: `up-${crypto.randomUUID()}`, title: 'huge.mp4' })
  const { video } = await created.json()
  const bigFakeMp4 = Buffer.alloc(7_400_000, 0x22)
  MP4_BYTES.copy(bigFakeMp4, 0)
  const uploaded = await putMedia(video.id, cookie, bigFakeMp4, 'video/mp4')
  assert.equal(uploaded.status, 201)

  const submitted = await post(`/api/v1/videos/${video.id}/reviews`, cookie, {})
  assert.equal(submitted.status, 202)
  const { job } = await submitted.json()
  const done = await waitJob(cookie, job.id)
  assert.equal(done.status, 'failed')
  assert.equal(done.errorCode, 'VIDEO_TOO_LARGE_FOR_AI')
  assert.match(done.errorMessage, /约 7MB/)
  assert.equal(captured.length, 0)
})

test('点评任务:注入主修阵营参考上下文，仍允许准确识别并落库电贝司五维评价与明日微练习', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const bassReview = {
    instrument: 'bass',
    playGrade: 'effective_play',
    isValidPlay: true,
    overallScore: 86,
    summary: '0:04 低频轮指律动稳健，护弦消音意识清晰。',
    dimensions: [
      { key: 'posture_hands', score: 4, label: '一指一品较规整' },
      { key: 'intonation', score: 5, label: '根音落点扎实' },
      { key: 'rhythm_groove', score: 4, label: '四分低频推进稳' },
      { key: 'tone_clean', score: 4, label: '空弦制音干净' },
      { key: 'fluency', score: 4, label: '换把衔接自然' },
    ],
    strengths: [{ title: '右手轮指均匀', detail: '0:04 食指中指交替颗粒饱满。' }],
    improvements: [{ title: '加强左手护弦', detail: '0:15 换弦时用食指指腹轻触低音弦消音。' }],
    tomorrowDrill: { bpm: 64, durationMin: 4, drill: '四分音符护弦轮拨' },
  }
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured, { content: bassReview }) })
  const { cookie, userId } = await register('bass_switcher')

  /* 学员主修民谣指弹，但本次上传电贝司视频：上下文带主修参考且强调以视频音画为准 */
  db.exec(`CREATE TABLE IF NOT EXISTS learner_faction_profiles(
    user_id TEXT PRIMARY KEY,
    faction TEXT NOT NULL DEFAULT 'fingerstyle',
    allocated_stats_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  )`)
  db.prepare('INSERT OR REPLACE INTO learner_faction_profiles(user_id, faction, updated_at) VALUES(?, ?, ?)')
    .run(userId, 'fingerstyle', new Date().toISOString())

  const { videoId } = await archiveWithMedia(cookie)
  const submitted = await post(`/api/v1/videos/${videoId}/reviews`, cookie, {})
  assert.equal(submitted.status, 202)
  const { job } = await submitted.json()
  const done = await waitJob(cookie, job.id)

  assert.equal(done.status, 'succeeded')
  assert.equal(captured.length, 1)
  const userParts = captured[0].messages.find((m) => m.role === 'user').content
  const promptText = userParts.find((p) => p.type === 'text').text
  assert.ok(promptText.includes('指弹秘境'), '应注入学员主修阵营作为参考上下文')
  assert.ok(promptText.includes('以视频实际画面和声音为准'), '应强调以视频音画为准，不被主修偏好误导')

  assert.equal(done.review.aiReview.instrument, 'bass')
  assert.equal(done.review.aiReview.overallScore, 86)
  assert.equal(done.review.aiReview.dimensions.length, 5)
  assert.deepEqual(done.review.aiReview.tomorrowDrill, { bpm: 64, durationMin: 4, drill: '四分音符护弦轮拨' })
})

test('点评任务防幻觉:模型返回 no_play 时服务端强制清洗为 isValidPlay=false 且清空表扬与评分', async () => {
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const badPraiseNoPlay = {
    instrument: 'acoustic_guitar',
    playGrade: 'no_play',
    isValidPlay: false,
    overallScore: 88,
    summary: '未检测到有效弹奏，仅录到环境底噪。',
    dimensions: [{ key: 'rhythm_groove', score: 4, label: '编造节奏' }],
    strengths: [{ title: '编造表扬', detail: '0:02 很稳' }],
    improvements: [{ title: '重录清晰弹奏', detail: '0:00 靠近麦克风完整弹奏至少 10 秒。' }],
  }
  const captured = []
  configureVideoJobDeps({ fetchImpl: fakeKimi(captured, { content: badPraiseNoPlay }) })
  const { cookie } = await register('silent_job')

  const { videoId } = await archiveWithMedia(cookie)
  const submitted = await post(`/api/v1/videos/${videoId}/reviews`, cookie, {})
  assert.equal(submitted.status, 202)
  const done = await waitJob(cookie, (await submitted.json()).job.id)
  assert.equal(done.status, 'succeeded')
  assert.equal(done.review.aiReview.isValidPlay, false)
  assert.equal(done.review.aiReview.playGrade, 'no_play')
  assert.equal(done.review.aiReview.overallScore, null)
  assert.deepEqual(done.review.aiReview.dimensions, [])
  assert.deepEqual(done.review.aiReview.strengths, [])
})
