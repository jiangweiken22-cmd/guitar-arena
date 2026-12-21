/**
 * P4 视频档案与点评任务路由(规格 §5.1/§5.3/§5.4,接口清单 §七):
 *
 *   POST /videos                        创建(或打开已有)视频档案;旧格式提交转发到新链路
 *   GET  /videos                        档案卡列表(一个档案一张卡)+ 旧未关联行兼容
 *   GET  /videos/:id                    档案详情 + 点评版本列表
 *   PUT  /videos/:id/media              流式二进制上传(替代 base64 反复拷贝),原子发布
 *   POST /videos/:id/reviews            提交点评任务(持久任务,重复提交返回已有任务)
 *   GET  /video-review-jobs/:id         任务状态轮询(切页/刷新后可恢复)
 *   POST /video-review-jobs/:id/cancel  仅 queued 可取消;running 不承诺取消计费
 *   POST /videos/:id/reviews/:reviewId/read  标记某版点评已读
 *   POST /videos/:id/read               旧已读端点(档案 id 与旧点评行 id 都兼容)
 *   DELETE /videos/:id                  本人删除视频记录(档案/旧行兼容;点评中 409)
 *
 * 统一身份:clientUploadId 选文件即生成,UNIQUE(user_id, client_upload_id);
 * 服务端按流式接收的实际字节算 sha256,不只信客户端哈希;
 * 同名不同内容须换 clientUploadId(两份档案);同档案同内容重复上传幂等返回已有媒体。
 */

import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { getConfigRevision, getEffectiveValue } from './config-center.mjs'
import { nowIso } from './db.mjs'
import { resolveMediaDir } from './generation.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { computeVideoMediaState, resolveMediaFile } from './media-state.mjs'
import { VIDEO_MIME_WHITELIST, sniffVideo } from './routes-media.mjs'
import { jobView, kickVideoReviewJob } from './video-jobs.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const CLIENT_UPLOAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const SHA256_RE = /^[0-9a-f]{64}$/i

/* ── 共享视图助手(routes-teacher 复用 parseAiReview/withMediaState/时间轴评语) ── */

const TIMESTAMP_NOTE_LINE_RE = /^\s*\[(\d{1,3}):([0-5]\d)\]\s*(.+?)\s*$/

/** 将秒数格式化为 [M:SS] 时间轴标签。 */
export function formatTimestampTag(seconds) {
  const total = Math.max(0, Math.min(36000, Math.floor(Number(seconds) || 0)))
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `[${mins}:${String(secs).padStart(2, '0')}]`
}

/** 从 teacherComment 中解析形如 `[0:15] 左手虎口放松` 的时间轴打点评语。 */
export function parseTeacherTimestampNotes(comment) {
  if (typeof comment !== 'string' || !comment.trim()) return []
  const notes = []
  for (const rawLine of comment.split(/\r?\n/)) {
    const match = rawLine.match(TIMESTAMP_NOTE_LINE_RE)
    if (!match) continue
    const mins = Number(match[1])
    const secs = Number(match[2])
    const note = match[3].trim()
    if (!note) continue
    const seconds = mins * 60 + secs
    notes.push({
      seconds,
      timeLabel: `${mins}:${String(secs).padStart(2, '0')}`,
      note,
    })
  }
  return notes
}

/**
 * 合并老师自由评语与可选 timestampNotes（Array<{ seconds, note }>）：
 * - 向后兼容纯文本 comment 与已内嵌 `[M:SS]` 的 teacherComment；
 * - 若传了 timestampNotes 且原文未包含对应 `[M:SS]` 行，按时间升序自动格式化追加，不改写 SQLite 表结构。
 */
export function mergeTeacherCommentWithTimestampNotes(rawComment, rawTimestampNotes) {
  const baseComment = typeof rawComment === 'string' ? rawComment.trim() : ''
  if (rawTimestampNotes === undefined || rawTimestampNotes === null) {
    return {
      comment: baseComment,
      timestampNotes: parseTeacherTimestampNotes(baseComment),
    }
  }
  if (!Array.isArray(rawTimestampNotes)) {
    return { error: 'timestampNotes 应为时间轴评语数组' }
  }
  if (rawTimestampNotes.length > 50) {
    return { error: '单次最多提交 50 条时间轴评语' }
  }
  const normalized = []
  for (const item of rawTimestampNotes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: 'timestampNotes 元素需为 { seconds, note } 对象' }
    }
    const seconds = Number(item.seconds)
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 36000) {
      return { error: 'timestampNotes.seconds 需为非负秒数' }
    }
    const note = String(item.note ?? '').trim().slice(0, 300)
    if (!note) continue
    normalized.push({ seconds: Math.floor(seconds), note })
  }
  normalized.sort((a, b) => a.seconds - b.seconds)

  const existingSeconds = new Set(parseTeacherTimestampNotes(baseComment).map((n) => n.seconds))
  const appendedLines = []
  const seenAppended = new Set()
  for (const item of normalized) {
    if (existingSeconds.has(item.seconds)) continue
    const line = `${formatTimestampTag(item.seconds)} ${item.note}`
    if (seenAppended.has(line)) continue
    seenAppended.add(line)
    appendedLines.push(line)
  }

  const comment = [baseComment, ...appendedLines].filter(Boolean).join('\n')
  return {
    comment,
    timestampNotes: parseTeacherTimestampNotes(comment),
  }
}

/** ai_review_json 安全解析:坏了就当没有(旧行/手写行不拖垮列表)。 */
export function parseAiReview(json) {
  if (!json) return null
  try {
    const value = JSON.parse(json)
    return value && typeof value.summary === 'string' ? value : null
  } catch { return null }
}

/** P1:为视频行附加精确媒体状态(七态),旧空路径 → unknown,绝不虚构清理时间。 */
export function withMediaState(row) {
  const mediaState = computeVideoMediaState({ file_path: row.filePath, media_state: row.media_state }, resolveMediaDir())
  return {
    ...row,
    mediaState,
    mediaCleanedAt: row.media_cleaned_at ?? null,
    aiReview: parseAiReview(row.aiReviewJson),
    teacherTimestampNotes: parseTeacherTimestampNotes(row.teacherComment),
    aiReviewJson: undefined,
    media_state: undefined,
    media_cleaned_at: undefined,
  }
}

function mediaView(row) {
  return {
    id: row.id,
    path: row.path,
    bytes: row.bytes,
    sha256: row.sha256,
    mimeType: row.mime_type,
    state: row.state,
    uploadedAt: row.uploaded_at,
    expiresAt: row.expires_at,
    cleanedAt: row.cleaned_at,
    cleanReason: row.clean_reason,
  }
}

const REVIEW_SELECT = `id, title, status, file_path AS filePath, ai_comment AS aiComment, ai_review_json AS aiReviewJson,
  teacher_comment AS teacherComment, media_state, media_uploaded_at, media_cleaned_at, learner_read_at AS learnerReadAt,
  video_id AS videoId, review_version AS reviewVersion, created_at AS createdAt`

/** 档案卡:一个视频档案一张卡,展示最新一版点评;字段是旧行超集,旧前端不炸。 */
function archiveCard(db, video) {
  const root = resolveMediaDir()
  /* P5:管理端隐藏的点评学员不可见(规格 §3.3) */
  const reviews = db.prepare(`SELECT ${REVIEW_SELECT} FROM video_reviews WHERE video_id = ? AND hidden_at IS NULL ORDER BY review_version DESC, created_at DESC, id DESC`).all(video.id)
  const latest = reviews[0] ?? null
  const media = video.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
  const mediaState = media
    ? computeVideoMediaState({ file_path: media.path, media_state: media.state }, root)
    : latest
      ? computeVideoMediaState({ file_path: latest.filePath, media_state: latest.media_state }, root)
      : 'not-uploaded'
  const latestJob = db.prepare('SELECT * FROM video_review_jobs WHERE video_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(video.id)
  return {
    id: video.id,
    videoId: video.id,
    clientUploadId: video.client_upload_id,
    title: video.title,
    scoreId: video.score_id,
    status: latest?.status ?? 'uploaded',
    filePath: latest?.filePath ?? (media && media.state !== 'expired' ? media.path : null),
    aiComment: latest?.aiComment ?? null,
    aiReview: parseAiReview(latest?.aiReviewJson),
    teacherComment: latest?.teacherComment ?? null,
    teacherTimestampNotes: parseTeacherTimestampNotes(latest?.teacherComment),
    mediaState,
    mediaCleanedAt: media?.cleaned_at ?? latest?.media_cleaned_at ?? null,
    learnerReadAt: latest?.learnerReadAt ?? null,
    createdAt: video.created_at,
    reviewCount: reviews.length,
    latestReviewId: video.latest_review_id,
    latestJob: latestJob ? jobView(latestJob) : null,
  }
}

/** 旧未关联行(无 video_id)继续以单卡显示,摘要/老师评语不消失(规格 §5.2)。 */
function legacyCard(row) {
  return {
    ...withMediaState(row),
    id: row.id,
    videoId: null,
    clientUploadId: null,
    reviewCount: 1,
    latestReviewId: row.id,
    latestJob: null,
  }
}

/* ── POST /videos:新链路建/取档案;旧格式提交转发(档案+首版点评,不再产生未关联档案) ── */

async function handlePostVideo(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  const clientUploadId = typeof body.clientUploadId === 'string' ? body.clientUploadId.trim() : ''

  if (clientUploadId) {
    /* 新链路:创建或打开已有档案 */
    if (!CLIENT_UPLOAD_ID_RE.test(clientUploadId)) return sendJson(res, 400, { error: 'clientUploadId 需为 8-64 位字母、数字、下划线或短横线' })
    const title = String(body.title ?? '').trim().slice(0, 200)
    if (!title) return sendJson(res, 400, { error: '视频需要标题' })
    const contentHash = body.contentHash === undefined || body.contentHash === null ? null : String(body.contentHash)
    if (contentHash !== null && !SHA256_RE.test(contentHash)) return sendJson(res, 400, { error: 'contentHash 需为 sha256 十六进制' })

    const result = runIdempotent(db, userId, key, () => {
      const existing = db.prepare('SELECT * FROM videos WHERE user_id = ? AND client_upload_id = ?').get(userId, clientUploadId)
      if (existing) {
        if (contentHash && existing.content_hash && existing.content_hash !== contentHash) {
          return { status: 409, body: { error: '同一标识对应的文件内容不一致，请重新选择文件', code: 'content-mismatch' } }
        }
        if (contentHash && !existing.content_hash) {
          db.prepare('UPDATE videos SET content_hash = ?, updated_at = ? WHERE id = ?').run(contentHash, nowIso(), existing.id)
          existing.content_hash = contentHash
        }
        return { status: 200, body: { video: archiveCard(db, existing), existing: true } }
      }
      const id = crypto.randomUUID()
      const now = nowIso()
      db.prepare('INSERT INTO videos(id, user_id, client_upload_id, title, score_id, content_hash, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, userId, clientUploadId, title, body.scoreId ? String(body.scoreId) : null, contentHash, now, now)
      const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(id)
      return { status: 201, body: { video: archiveCard(db, video), existing: false } }
    }, { clientUploadId, title, contentHash })
    return sendJson(res, result.status, result.body)
  }

  /* 旧格式(迁移期):title/filePath/aiComment/aiReview → 档案 + 首版点评,不再产生未关联第二份档案。
     注意:新链路不再接受客户端自报的 aiReview 作为可信 Kimi 结果;此入口仅为旧客户端兼容,随前端切换后下线。 */
  const title = String(body.title ?? '').trim()
  if (!title) return sendJson(res, 400, { error: '视频需要标题' })
  const aiReview = body.aiReview && typeof body.aiReview === 'object' && !Array.isArray(body.aiReview)
    && typeof body.aiReview.summary === 'string' && body.aiReview.summary.trim()
    ? JSON.stringify({
        summary: String(body.aiReview.summary),
        strengths: Array.isArray(body.aiReview.strengths) ? body.aiReview.strengths : [],
        improvements: Array.isArray(body.aiReview.improvements) ? body.aiReview.improvements : [],
      })
    : null

  const result = runIdempotent(db, userId, key, () => {
    const id = crypto.randomUUID()
    const now = nowIso()
    const reviewId = crypto.randomUUID()
    db.prepare('INSERT INTO videos(id, user_id, client_upload_id, title, score_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, `legacy-${reviewId}`, title, body.scoreId ? String(body.scoreId) : null, now, now)
    db.prepare(`INSERT INTO video_reviews(id, user_id, score_id, title, file_path, status, ai_comment, ai_review_json,
        media_state, media_uploaded_at, video_id, review_version, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(reviewId, userId, body.scoreId ? String(body.scoreId) : null, title, body.filePath ? String(body.filePath) : null,
        'submitted', body.aiComment ? String(body.aiComment) : null, aiReview,
        body.filePath ? 'available' : null, body.filePath ? now : null, id, 1, now, now)
    db.prepare('UPDATE videos SET latest_review_id = ? WHERE id = ?').run(reviewId, id)
    /* 旧契约:返回点评行 id(老师评语/已读等旧链路以 video_reviews.id 为键) */
    return { status: 201, body: { video: { id: reviewId, title, status: 'submitted', createdAt: now } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── GET /videos:档案卡 + 旧未关联行,合并按创建时间倒序(同毫秒按 id 决胜,P0c) ── */

function handleListVideos(db, req, res) {
  const session = requireUser(db, req)
  const archives = db.prepare('SELECT * FROM videos WHERE user_id = ?').all(session.row.id)
    .map((video) => archiveCard(db, video))
  const legacy = db.prepare(`SELECT ${REVIEW_SELECT} FROM video_reviews WHERE user_id = ? AND video_id IS NULL AND hidden_at IS NULL`).all(session.row.id)
    .map(legacyCard)
  /* P5 重复关联折叠(规格 §5.2):已确认关联只显示主卡,不物理删除 */
  const links = db.prepare('SELECT primary_ref, duplicate_ref FROM video_duplicate_links WHERE revoked_at IS NULL').all()
  const folded = new Set(links.map((link) => link.duplicate_ref))
  const linkCount = new Map()
  for (const link of links) linkCount.set(link.primary_ref, (linkCount.get(link.primary_ref) ?? 0) + 1)
  const videos = [...archives, ...legacy]
    .filter((card) => !folded.has(card.videoId ? `video:${card.videoId}` : `review:${card.id}`))
    .map((card) => {
      const ref = card.videoId ? `video:${card.videoId}` : `review:${card.id}`
      const count = linkCount.get(ref) ?? 0
      return count > 0 ? { ...card, linkedDuplicateCount: count } : card
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1))
  sendJson(res, 200, { videos })
}

/* ── GET /videos/:id:档案详情 + 点评版本(旧行 id 兼容) ── */

function reviewView(row) {
  return {
    id: row.id,
    reviewVersion: row.reviewVersion,
    status: row.status,
    aiComment: row.aiComment,
    aiReview: parseAiReview(row.aiReviewJson),
    teacherComment: row.teacherComment,
    teacherTimestampNotes: parseTeacherTimestampNotes(row.teacherComment),
    learnerReadAt: row.learnerReadAt,
    createdAt: row.createdAt,
  }
}

function handleGetVideo(db, req, res, url, params) {
  const session = requireUser(db, req)
  const video = db.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').get(params.id, session.row.id)
  if (video) {
    const reviews = db.prepare(`SELECT ${REVIEW_SELECT} FROM video_reviews WHERE video_id = ? AND hidden_at IS NULL ORDER BY review_version DESC, created_at DESC, id DESC`).all(video.id)
    const media = video.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
    return sendJson(res, 200, {
      video: archiveCard(db, video),
      media: media ? mediaView(media) : null,
      reviews: reviews.map(reviewView),
    })
  }
  /* 旧行 id 兼容:合成单版本详情 */
  const legacy = db.prepare(`SELECT ${REVIEW_SELECT} FROM video_reviews WHERE id = ? AND user_id = ? AND video_id IS NULL AND hidden_at IS NULL`).get(params.id, session.row.id)
  if (!legacy) return sendJson(res, 404, { error: '视频不存在' })
  sendJson(res, 200, { video: legacyCard(legacy), media: null, reviews: [reviewView(legacy)] })
}

/* ── PUT /videos/:id/media:流式上传(规格 §七:有大小上限的流式二进制写入,原子发布) ── */

/** 流式落临时文件并同步算 sha256;超限/失败清理临时文件。 */
async function streamBodyToFile(req, tmpPath, maxBytes) {
  const hash = crypto.createHash('sha256')
  const out = fs.createWriteStream(tmpPath)
  let size = 0
  let head = Buffer.alloc(0)
  try {
    for await (const chunk of req) {
      if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)])
      size += chunk.length
      if (size > maxBytes) {
        const error = new Error('too-large')
        error.status = 413
        throw error
      }
      hash.update(chunk)
      if (!out.write(chunk)) await once(out, 'drain')
    }
    await new Promise((resolvePromise, rejectPromise) => out.end((err) => (err ? rejectPromise(err) : resolvePromise())))
    return { size, sha256: hash.digest('hex'), head }
  } catch (error) {
    out.destroy()
    await fs.promises.unlink(tmpPath).catch(() => {})
    throw error
  }
}

async function handlePutVideoMedia(db, req, res, url, params) {
  const session = requireUser(db, req)
  const userId = session.row.id
  const video = db.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').get(params.id, userId)
  if (!video) return sendJson(res, 404, { error: '视频不存在' })

  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  const spec = VIDEO_MIME_WHITELIST[mimeType]
  if (!spec) return sendJson(res, 400, { error: '仅支持 MP4、MOV 或 WebM 视频', code: 'bad-mime' })
  const maxBytes = getEffectiveValue(db, 'media.uploadMaxBytes')
  const declared = Number(req.headers['content-length'] ?? 0)
  if (declared > maxBytes) {
    return sendJson(res, 413, { error: `视频超过 ${Math.round(maxBytes / 1024 / 1024)}MB 大小上限`, code: 'too-large' })
  }

  const root = resolveMediaDir()
  const videosDir = path.join(root, userId, 'videos')
  fs.mkdirSync(videosDir, { recursive: true })
  const tmpPath = path.join(videosDir, `.tmp-${crypto.randomUUID()}`)

  let streamed
  try {
    streamed = await streamBodyToFile(req, tmpPath, maxBytes)
  } catch (error) {
    if (error.status === 413) {
      return sendJson(res, 413, { error: `视频超过 ${Math.round(maxBytes / 1024 / 1024)}MB 大小上限`, code: 'too-large' })
    }
    throw error
  }
  if (streamed.size === 0) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    return sendJson(res, 400, { error: '上传内容为空' })
  }
  const sniffed = sniffVideo(streamed.head)
  /* 与 base64 上传同口径:iPhone MOV 常报 quicktime 但品牌互认,只拦完全对不上的 */
  if (!sniffed || (sniffed === 'webm') !== (spec.sniff === 'webm')) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    return sendJson(res, 415, { error: '文件内容与声明的类型不符', code: 'sniff-mismatch' })
  }
  /* 服务端实算哈希,不只信客户端:与档案声明不符 → 拒绝(规格 §5.1) */
  if (video.content_hash && video.content_hash !== streamed.sha256) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    return sendJson(res, 409, { error: '上传内容与创建档案时声明的哈希不一致，请确认选择了同一个文件', code: 'content-mismatch' })
  }

  const existingMedia = video.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
  if (existingMedia?.sha256) {
    if (existingMedia.sha256 !== streamed.sha256) {
      await fs.promises.unlink(tmpPath).catch(() => {})
      return sendJson(res, 409, { error: '该视频档案已关联不同内容的文件；同名不同内容请作为新文件重新选择', code: 'content-mismatch' })
    }
    if (existingMedia.state === 'available' && fs.existsSync(resolveMediaFile(root, existingMedia.path) ?? '')) {
      /* 同内容重复上传:幂等返回已有媒体,不产生第二份文件 */
      await fs.promises.unlink(tmpPath).catch(() => {})
      return sendJson(res, 200, { video: archiveCard(db, db.prepare('SELECT * FROM videos WHERE id = ?').get(video.id)), media: mediaView(existingMedia) })
    }
    /* 同内容但已过期/丢失:允许重传恢复(换新媒体记录) */
  }

  /* 原子发布:临时文件 rename 到正式路径(同一文件系统内原子) */
  const rel = `${userId}/videos/${crypto.randomUUID()}${spec.ext}`
  const full = path.resolve(root, rel)
  if (!full.startsWith(root + path.sep)) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    return sendJson(res, 400, { error: '素材路径非法' })
  }
  try {
    fs.renameSync(tmpPath, full)
  } catch (error) {
    await fs.promises.unlink(tmpPath).catch(() => {})
    throw error
  }

  const now = nowIso()
  const mediaId = crypto.randomUUID()
  const retentionDays = getEffectiveValue(db, 'media.retentionDays')
  const expiresAt = new Date(Date.now() + retentionDays * DAY_MS).toISOString()
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`INSERT INTO media_files(id, user_id, kind, path, bytes, sha256, mime_type, state, uploaded_at, expires_at, created_at)
      VALUES(?, ?, 'practice-video', ?, ?, ?, ?, 'available', ?, ?, ?)`)
      .run(mediaId, userId, `/media/${rel}`, streamed.size, streamed.sha256, mimeType, now, expiresAt, now)
    db.prepare('UPDATE videos SET media_id = ?, content_hash = ?, updated_at = ? WHERE id = ?')
      .run(mediaId, streamed.sha256, now, video.id)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    await fs.promises.unlink(full).catch(() => {})
    throw error
  }
  const media = db.prepare('SELECT * FROM media_files WHERE id = ?').get(mediaId)
  sendJson(res, 201, { video: archiveCard(db, db.prepare('SELECT * FROM videos WHERE id = ?').get(video.id)), media: mediaView(media) })
}

/* ── POST /videos/:id/reviews:提交点评任务(规格 §5.3 重复提交返回已有任务) ── */

async function handleCreateReviewJob(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  const video = db.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').get(params.id, userId)
  if (!video) return sendJson(res, 404, { error: '视频不存在' })

  /* 幂等键重放:返回首次创建的任务 */
  const replay = db.prepare('SELECT * FROM video_review_jobs WHERE idempotency_key = ?').get(key)
  if (replay) {
    if (replay.user_id !== userId) return sendJson(res, 409, { error: 'Idempotency-Key 与其它请求冲突' })
    return sendJson(res, 200, { job: jobView(replay), replayed: true })
  }
  /* 业务去重:同档案有排队/执行中的任务 → 返回已有任务,不重复扣费 */
  const inflight = db.prepare("SELECT * FROM video_review_jobs WHERE video_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC, id DESC LIMIT 1").get(video.id)
  if (inflight) return sendJson(res, 200, { job: jobView(inflight), deduped: true })

  const media = video.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
  if (!media || media.state !== 'available') return sendJson(res, 409, { error: '请先上传视频文件，再提交点评', code: 'media-missing' })

  const nextVersion = (db.prepare('SELECT MAX(review_version) AS v FROM video_reviews WHERE video_id = ?').get(video.id)?.v ?? 0) + 1
  const jobId = crypto.randomUUID()
  const now = nowIso()
  try {
    db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, score_id, config_revision, status, idempotency_key, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`)
      .run(jobId, video.id, userId, nextVersion, video.score_id, getConfigRevision(db), key, now, now)
  } catch (error) {
    /* 并发下同键撞 UNIQUE:返回已有任务(规格:并发重复请求只能有一个任务取得执行权) */
    if (String(error?.message ?? '').includes('UNIQUE')) {
      const existing = db.prepare('SELECT * FROM video_review_jobs WHERE idempotency_key = ?').get(key)
      if (existing) return sendJson(res, 200, { job: jobView(existing), deduped: true })
    }
    throw error
  }
  const job = db.prepare('SELECT * FROM video_review_jobs WHERE id = ?').get(jobId)
  kickVideoReviewJob(db, jobId)
  sendJson(res, 202, { job: jobView(job) })
}

/* ── 任务查询/取消 ── */

function handleGetReviewJob(db, req, res, url, params) {
  const session = requireUser(db, req)
  const job = db.prepare('SELECT * FROM video_review_jobs WHERE id = ? AND user_id = ?').get(params.id, session.row.id)
  if (!job) return sendJson(res, 404, { error: '任务不存在' })
  let review
  if (job.result_review_id) {
    const row = db.prepare(`SELECT ${REVIEW_SELECT} FROM video_reviews WHERE id = ?`).get(job.result_review_id)
    if (row) review = reviewView(row)
  }
  sendJson(res, 200, { job: jobView(job, review) })
}

function handleCancelReviewJob(db, req, res, url, params) {
  const session = requireUser(db, req)
  requireIdempotencyKey(req)
  const job = db.prepare('SELECT * FROM video_review_jobs WHERE id = ? AND user_id = ?').get(params.id, session.row.id)
  if (!job) return sendJson(res, 404, { error: '任务不存在' })
  if (job.status === 'queued') {
    const now = nowIso()
    db.prepare("UPDATE video_review_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'").run(now, now, job.id)
    return sendJson(res, 200, { job: jobView(db.prepare('SELECT * FROM video_review_jobs WHERE id = ?').get(job.id)) })
  }
  if (job.status === 'running') {
    /* 规格 §5.3:正在调用上游时不承诺取消计费;客户端按钮叫「停止等待」 */
    return sendJson(res, 409, { error: '任务正在调用 Kimi，无法保证取消计费；你可以停止等待，结果出来后仍会保存', code: 'job-running' })
  }
  return sendJson(res, 409, { error: '任务已结束，无法取消', code: 'job-finished' })
}

/* ── 已读:新版本(档案+版本)与旧端点(档案 id / 旧行 id 都兼容) ── */

async function handleReviewRead(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const review = db.prepare('SELECT id, video_id FROM video_reviews WHERE id = ? AND user_id = ?').get(params.reviewId, session.row.id)
  if (!review || review.video_id !== params.id) return sendJson(res, 404, { error: '点评记录不存在' })
  const result = runIdempotent(db, session.row.id, key, () => {
    const readAt = nowIso()
    db.prepare('UPDATE video_reviews SET learner_read_at = ? WHERE id = ?').run(readAt, review.id)
    return { status: 200, body: { video: { id: params.id, reviewId: review.id, learnerReadAt: readAt } } }
  })
  sendJson(res, result.status, result.body)
}

async function handleVideoRead(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  /* 档案 id:标记最新一版点评 */
  const video = db.prepare('SELECT id, latest_review_id FROM videos WHERE id = ? AND user_id = ?').get(params.id, session.row.id)
  let reviewId = video?.latest_review_id ?? null
  if (!video) {
    /* 旧行 id 兼容 */
    const legacy = db.prepare('SELECT id FROM video_reviews WHERE id = ? AND user_id = ?').get(params.id, session.row.id)
    if (!legacy) return sendJson(res, 404, { error: '视频不存在' })
    reviewId = legacy.id
  }
  if (!reviewId) return sendJson(res, 409, { error: '该视频还没有点评记录' })
  const result = runIdempotent(db, session.row.id, key, () => {
    const readAt = nowIso()
    db.prepare('UPDATE video_reviews SET learner_read_at = ? WHERE id = ?').run(readAt, reviewId)
    return { status: 200, body: { video: { id: params.id, learnerReadAt: readAt } } }
  })
  sendJson(res, result.status, result.body)
}

/* ── DELETE /videos/:id:本人删除自己的视频记录(审查修复;鉴权与本人校验同 GET 口径) ──
   档案与旧未关联行都兼容;非本人一律 404 不暴露存在性。
   有 queued/running 点评任务时 409 诚实拒绝(任务持有媒体引用,终态后再删)。
   媒体文件按「无其它记录引用」才删;删不掉留作孤儿由留存清扫兜底,不伪装成败。 */

/** 仅当没有其它档案/旧行引用同一媒体或路径时才删物理文件与媒体行(媒体按记录管理,不按共享路径删)。 */
function removeMediaIfUnreferenced(db, media, excludingVideoId) {
  if (!media) return
  const stillUsed = db.prepare('SELECT 1 FROM videos WHERE media_id = ? AND id != ? LIMIT 1').get(media.id, excludingVideoId)
    ?? db.prepare('SELECT 1 FROM video_reviews WHERE file_path = ? LIMIT 1').get(media.path)
  if (stillUsed) return
  const full = resolveMediaFile(resolveMediaDir(), media.path)
  if (full && fs.existsSync(full)) {
    try { fs.unlinkSync(full) } catch { /* 删不掉留作孤儿文件,留存清扫按 mtime 兜底 */ }
  }
  db.prepare('DELETE FROM media_files WHERE id = ?').run(media.id)
}

async function handleDeleteVideo(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  const video = db.prepare('SELECT * FROM videos WHERE id = ? AND user_id = ?').get(params.id, userId)
  if (video) {
    const inflight = db.prepare("SELECT 1 FROM video_review_jobs WHERE video_id = ? AND status IN ('queued', 'running') LIMIT 1").get(video.id)
    if (inflight) {
      return sendJson(res, 409, { error: '这个视频正在点评中，等点评结束或先取消点评后再删除', code: 'job-inflight' })
    }
    const result = runIdempotent(db, userId, key, () => {
      const media = video.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
      removeMediaIfUnreferenced(db, media, video.id)
      db.prepare('DELETE FROM video_reviews WHERE video_id = ?').run(video.id)
      db.prepare('DELETE FROM video_review_jobs WHERE video_id = ?').run(video.id)
      db.prepare('DELETE FROM video_duplicate_links WHERE primary_ref = ? OR duplicate_ref = ?').run(`video:${video.id}`, `video:${video.id}`)
      db.prepare('DELETE FROM videos WHERE id = ?').run(video.id)
      return { status: 200, body: { ok: true, deletedId: video.id } }
    }, {})
    return sendJson(res, result.status, result.body)
  }
  /* 旧未关联行兼容(与 GET/已读同口径):删行 + 无其它引用时删文件 */
  const legacy = db.prepare('SELECT * FROM video_reviews WHERE id = ? AND user_id = ? AND video_id IS NULL').get(params.id, userId)
  if (!legacy) return sendJson(res, 404, { error: '视频不存在' })
  const result = runIdempotent(db, userId, key, () => {
    if (legacy.file_path) {
      const stillUsed = db.prepare('SELECT 1 FROM video_reviews WHERE file_path = ? AND id != ? LIMIT 1').get(legacy.file_path, legacy.id)
      if (!stillUsed) {
        const full = resolveMediaFile(resolveMediaDir(), legacy.file_path)
        if (full && fs.existsSync(full)) {
          try { fs.unlinkSync(full) } catch { /* 孤儿文件由留存清扫兜底 */ }
        }
      }
    }
    db.prepare('DELETE FROM video_duplicate_links WHERE primary_ref = ? OR duplicate_ref = ?').run(`review:${legacy.id}`, `review:${legacy.id}`)
    db.prepare('DELETE FROM video_reviews WHERE id = ?').run(legacy.id)
    return { status: 200, body: { ok: true, deletedId: legacy.id } }
  }, {})
  sendJson(res, result.status, result.body)
}

export const videoRoutes = [
  { method: 'POST', path: '/api/v1/videos', handler: handlePostVideo },
  { method: 'GET', path: '/api/v1/videos', handler: handleListVideos },
  { method: 'GET', path: '/api/v1/videos/:id', handler: handleGetVideo },
  { method: 'DELETE', path: '/api/v1/videos/:id', handler: handleDeleteVideo },
  { method: 'PUT', path: '/api/v1/videos/:id/media', handler: handlePutVideoMedia },
  { method: 'POST', path: '/api/v1/videos/:id/reviews', handler: handleCreateReviewJob },
  { method: 'POST', path: '/api/v1/videos/:id/reviews/:reviewId/read', handler: handleReviewRead },
  { method: 'POST', path: '/api/v1/videos/:id/read', handler: handleVideoRead },
  { method: 'GET', path: '/api/v1/video-review-jobs/:id', handler: handleGetReviewJob },
  { method: 'POST', path: '/api/v1/video-review-jobs/:id/cancel', handler: handleCancelReviewJob },
]
