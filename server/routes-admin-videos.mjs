/**
 * P5 后台「视频与点评」栏目(规格 §3.3 视频与点评 + §5.2 重复记录检查):
 *
 *   GET  /admin/videos                    搜索/过滤/分页(用户、曲谱、日期、媒体状态、AI 状态、老师状态)
 *   GET  /admin/videos/duplicates         重复记录候选(同哈希/同名+时间接近+相同摘要)与已确认关联
 *   GET  /admin/videos/:id                详情:档案+媒体+全部点评版本+任务+关联(档案 id 或旧点评行 id)
 *   POST /admin/videos/:id/re-review      重新点评(新建持久任务,写审计)
 *   POST /admin/video-links               建立可撤销重复关联(人工确认,写审计)
 *   POST /admin/video-links/:id/revoke    撤销关联(写审计;不物理删除任何记录)
 *   POST /admin/reviews/:id/visibility    隐藏/恢复错误点评(学员端不可见,写审计)
 *
 * 红线:不按文件名直接删除或自动合并;候选必须人工确认;同名不同内容不得折叠。
 */

import crypto from 'node:crypto'
import { getConfigRevision } from './config-center.mjs'
import { nowIso } from './db.mjs'
import { resolveMediaDir } from './generation.mjs'
import { readJson, requireRole, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { computeVideoMediaState } from './media-state.mjs'
import { writeAudit } from './routes-admin.mjs'
import { parseAiReview } from './routes-videos.mjs'
import { jobView, kickVideoReviewJob } from './video-jobs.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const CANDIDATE_WINDOW_MS = 7 * DAY_MS

/* ── 统一身份 ref:档案 'video:<id>';旧未关联点评行 'review:<id>' ── */

const videoRef = (id) => `video:${id}`
const reviewRef = (id) => `review:${id}`

/** 学员端可见的点评(隐藏行除外),按版本倒序。 */
function visibleReviews(db, videoId) {
  return db.prepare(`SELECT id, status, ai_comment, ai_review_json, teacher_comment, review_version, created_at
    FROM video_reviews WHERE video_id = ? AND hidden_at IS NULL
    ORDER BY review_version DESC, created_at DESC, id DESC`).all(videoId)
}

function latestJobOf(db, videoId) {
  return db.prepare('SELECT * FROM video_review_jobs WHERE video_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(videoId)
}

/** 列表行:档案与旧行统一视图,过滤器在 JS 侧计算(数据量小,口径准确优先)。 */
function adminRow(db, entry) {
  const root = resolveMediaDir()
  const user = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(entry.user_id)
  const score = entry.score_id ? db.prepare('SELECT title FROM scores WHERE id = ?').get(entry.score_id) : null
  let mediaState
  let latestSummary = null
  let reviewCount = 0
  let teacherStatus = 'none'
  let aiStatus = 'none'
  if (entry.kind === 'archive') {
    const reviews = visibleReviews(db, entry.id)
    reviewCount = reviews.length
    latestSummary = reviews[0] ? (parseAiReview(reviews[0].ai_review_json)?.summary ?? reviews[0].ai_comment ?? null) : null
    teacherStatus = reviews.some((review) => review.teacher_comment) ? 'commented' : 'none'
    const media = entry.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(entry.media_id) : null
    if (media) {
      mediaState = computeVideoMediaState({ file_path: media.path, media_state: media.state }, root)
    } else if (reviews[0]) {
      const legacyMedia = db.prepare('SELECT file_path, media_state FROM video_reviews WHERE id = ?').get(reviews[0].id)
      mediaState = computeVideoMediaState({ file_path: legacyMedia?.file_path ?? null, media_state: legacyMedia?.media_state ?? null }, root)
    } else {
      mediaState = 'not-uploaded'
    }
    aiStatus = latestJobOf(db, entry.id)?.status ?? 'none'
  } else {
    reviewCount = 1
    latestSummary = parseAiReview(entry.ai_review_json)?.summary ?? entry.ai_comment ?? null
    teacherStatus = entry.teacher_comment ? 'commented' : 'none'
    mediaState = computeVideoMediaState({ file_path: entry.file_path, media_state: entry.media_state }, root)
  }
  return {
    kind: entry.kind,
    ref: entry.kind === 'archive' ? videoRef(entry.id) : reviewRef(entry.id),
    id: entry.id,
    userId: entry.user_id,
    username: user?.username ?? '—',
    displayName: user?.display_name ?? '—',
    title: entry.title,
    scoreId: entry.score_id ?? null,
    scoreTitle: score?.title ?? null,
    createdAt: entry.created_at,
    mediaState,
    aiStatus,
    teacherStatus,
    reviewCount,
    latestSummary,
  }
}

function allEntries(db) {
  const archives = db.prepare('SELECT * FROM videos').all().map((row) => ({ ...row, kind: 'archive' }))
  const legacy = db.prepare('SELECT * FROM video_reviews WHERE video_id IS NULL AND hidden_at IS NULL').all()
    .map((row) => ({ ...row, kind: 'legacy' }))
  return [...archives, ...legacy]
}

/* ── GET /admin/videos:搜索 + 过滤 + 分页 ── */

function handleAdminListVideos(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
  const userId = (url.searchParams.get('userId') ?? '').trim()
  const mediaState = (url.searchParams.get('mediaState') ?? '').trim()
  const aiStatus = (url.searchParams.get('aiStatus') ?? '').trim()
  const teacherStatus = (url.searchParams.get('teacherStatus') ?? '').trim()
  const from = (url.searchParams.get('from') ?? '').trim()
  const to = (url.searchParams.get('to') ?? '').trim()
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 20) || 20))

  /* 已确认关联:duplicate_ref 折叠进 primary_ref,列表按关联显示一张卡(规格 §5.2) */
  const links = db.prepare('SELECT * FROM video_duplicate_links WHERE revoked_at IS NULL').all()
  const folded = new Map(links.map((link) => [link.duplicate_ref, link.primary_ref]))
  const linkCount = new Map()
  for (const link of links) linkCount.set(link.primary_ref, (linkCount.get(link.primary_ref) ?? 0) + 1)

  let rows = allEntries(db)
    .map((entry) => adminRow(db, entry))
    .filter((row) => !folded.has(row.ref))
  for (const row of rows) row.linkedDuplicateCount = linkCount.get(row.ref) ?? 0

  if (q) {
    rows = rows.filter((row) => row.title.toLowerCase().includes(q)
      || row.username.toLowerCase().includes(q)
      || row.displayName.toLowerCase().includes(q)
      || (row.scoreTitle ?? '').toLowerCase().includes(q))
  }
  if (userId) rows = rows.filter((row) => row.userId === userId)
  if (mediaState) rows = rows.filter((row) => row.mediaState === mediaState)
  if (aiStatus) rows = rows.filter((row) => row.aiStatus === aiStatus)
  if (teacherStatus) rows = rows.filter((row) => row.teacherStatus === teacherStatus)
  if (from) rows = rows.filter((row) => row.createdAt >= from)
  if (to) rows = rows.filter((row) => row.createdAt <= `${to}~`)

  rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1))
  const total = rows.length
  const items = rows.slice((page - 1) * pageSize, page * pageSize)
  sendJson(res, 200, { videos: items, total, page, pageSize })
}

/* ── 重复记录候选(规格 §5.2):只生成候选,不自动确认 ── */

function summarize(entry) {
  if (entry.kind === 'archive') return null // 档案摘要在点评行上,候选比较在 candidatePairs 里补齐
  return parseAiReview(entry.ai_review_json)?.summary ?? entry.ai_comment ?? null
}

function candidatePairs(db) {
  const entries = allEntries(db)
  const links = db.prepare('SELECT * FROM video_duplicate_links WHERE revoked_at IS NULL').all()
  const linkedPairs = new Set(links.flatMap((link) => [
    `${link.primary_ref}|${link.duplicate_ref}`, `${link.duplicate_ref}|${link.primary_ref}`,
  ]))
  /* 档案的最新可见摘要(用于同名+摘要一致判定) */
  const summaryCache = new Map()
  const summaryOf = (entry) => {
    if (entry.kind !== 'archive') return summarize(entry)
    if (!summaryCache.has(entry.id)) {
      const latest = visibleReviews(db, entry.id)[0]
      summaryCache.set(entry.id, latest ? (parseAiReview(latest.ai_review_json)?.summary ?? latest.ai_comment ?? null) : null)
    }
    return summaryCache.get(entry.id)
  }

  const candidates = []
  const byUser = new Map()
  for (const entry of entries) {
    const list = byUser.get(entry.user_id) ?? []
    list.push(entry)
    byUser.set(entry.user_id, list)
  }
  for (const list of byUser.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]
        const b = list[j]
        const refA = a.kind === 'archive' ? videoRef(a.id) : reviewRef(a.id)
        const refB = b.kind === 'archive' ? videoRef(b.id) : reviewRef(b.id)
        if (linkedPairs.has(`${refA}|${refB}`)) continue
        const reasons = []
        /* 1. 相同非空内容哈希(最强信号) */
        if (a.content_hash && b.content_hash && a.content_hash === b.content_hash) reasons.push('same-hash')
        /* 2. 同名 + 时间接近 + 相同非空摘要(旧记录无哈希时只生成候选) */
        if (a.title === b.title
          && Math.abs(Date.parse(a.created_at) - Date.parse(b.created_at)) <= CANDIDATE_WINDOW_MS) {
          const summaryA = summaryOf(a)
          const summaryB = summaryOf(b)
          if (summaryA && summaryA === summaryB) reasons.push('same-name-summary')
        }
        if (reasons.length > 0) {
          candidates.push({
            reasons,
            a: adminRow(db, a),
            b: adminRow(db, b),
          })
        }
      }
    }
  }
  return candidates.sort((x, y) => (y.reasons.includes('same-hash') ? 1 : 0) - (x.reasons.includes('same-hash') ? 1 : 0))
}

function handleAdminDuplicates(db, req, res) {
  requireRole(db, req, ['admin'])
  const links = db.prepare('SELECT * FROM video_duplicate_links ORDER BY created_at DESC, id DESC').all()
  sendJson(res, 200, {
    candidates: candidatePairs(db),
    links: links.map((link) => ({
      id: link.id,
      primaryRef: link.primary_ref,
      duplicateRef: link.duplicate_ref,
      note: link.note,
      createdBy: link.created_by,
      createdAt: link.created_at,
      revokedAt: link.revoked_at,
      revokedBy: link.revoked_by,
    })),
  })
}

/* ── 详情:档案或旧行 ── */

function handleAdminGetVideo(db, req, res, url, params) {
  requireRole(db, req, ['admin'])
  const archive = db.prepare('SELECT * FROM videos WHERE id = ?').get(params.id)
  const legacy = archive ? null : db.prepare('SELECT * FROM video_reviews WHERE id = ? AND video_id IS NULL').get(params.id)
  if (!archive && !legacy) return sendJson(res, 404, { error: '视频不存在' })

  const entry = archive ? { ...archive, kind: 'archive' } : { ...legacy, kind: 'legacy' }
  const row = adminRow(db, entry)
  const ref = row.ref

  let media = null
  let reviews = []
  let jobs = []
  if (archive) {
    const mediaRow = archive.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(archive.media_id) : null
    media = mediaRow ? {
      id: mediaRow.id, path: mediaRow.path, bytes: mediaRow.bytes, sha256: mediaRow.sha256,
      mimeType: mediaRow.mime_type, state: mediaRow.state, uploadedAt: mediaRow.uploaded_at,
      expiresAt: mediaRow.expires_at, cleanedAt: mediaRow.cleaned_at, cleanReason: mediaRow.clean_reason,
      cleanError: mediaRow.clean_error,
    } : null
    /* 管理端看全部版本(含已隐藏),hidden 标记透出 */
    reviews = db.prepare(`SELECT id, status, ai_comment, ai_review_json, teacher_comment, teacher_id, review_version,
        hidden_at, hidden_by, learner_read_at, created_at
      FROM video_reviews WHERE video_id = ? ORDER BY review_version DESC, created_at DESC, id DESC`).all(archive.id)
      .map((review) => ({
        id: review.id,
        reviewVersion: review.review_version,
        status: review.status,
        aiComment: review.ai_comment,
        aiReview: parseAiReview(review.ai_review_json),
        teacherComment: review.teacher_comment,
        teacherId: review.teacher_id,
        hiddenAt: review.hidden_at,
        hiddenBy: review.hidden_by,
        learnerReadAt: review.learner_read_at,
        createdAt: review.created_at,
      }))
    jobs = db.prepare('SELECT * FROM video_review_jobs WHERE video_id = ? ORDER BY created_at DESC, id DESC').all(archive.id)
      .map((job) => jobView(job))
  } else {
    reviews = [{
      id: legacy.id,
      reviewVersion: legacy.review_version ?? null,
      status: legacy.status,
      aiComment: legacy.ai_comment,
      aiReview: parseAiReview(legacy.ai_review_json),
      teacherComment: legacy.teacher_comment,
      teacherId: legacy.teacher_id,
      hiddenAt: legacy.hidden_at ?? null,
      hiddenBy: legacy.hidden_by ?? null,
      learnerReadAt: legacy.learner_read_at ?? null,
      createdAt: legacy.created_at,
    }]
  }

  const links = db.prepare('SELECT * FROM video_duplicate_links WHERE primary_ref = ? OR duplicate_ref = ? ORDER BY created_at DESC').all(ref, ref)
  sendJson(res, 200, {
    video: row,
    media,
    reviews,
    jobs,
    links: links.map((link) => ({
      id: link.id, primaryRef: link.primary_ref, duplicateRef: link.duplicate_ref, note: link.note,
      createdBy: link.created_by, createdAt: link.created_at, revokedAt: link.revoked_at,
    })),
  })
}

/* ── 重新点评:新建持久任务(规格 §3.3:写审计;重复提交防护与学员端同口径) ── */

async function handleAdminReReview(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(params.id)
  if (!video) return sendJson(res, 404, { error: '视频档案不存在(旧未关联记录请先在学员端打开一次以建立档案)' })

  const inflight = db.prepare("SELECT * FROM video_review_jobs WHERE video_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC, id DESC LIMIT 1").get(video.id)
  if (inflight) return sendJson(res, 200, { job: jobView(inflight), deduped: true })

  const media = video.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
  if (!media || media.state !== 'available') return sendJson(res, 409, { error: '媒体不可用，无法重新点评', code: 'media-missing' })

  const result = runIdempotent(db, session.row.id, key, () => {
    const nextVersion = (db.prepare('SELECT MAX(review_version) AS v FROM video_reviews WHERE video_id = ?').get(video.id)?.v ?? 0) + 1
    const jobId = crypto.randomUUID()
    const now = nowIso()
    db.prepare(`INSERT INTO video_review_jobs(id, video_id, user_id, review_version, score_id, config_revision, status, idempotency_key, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`)
      .run(jobId, video.id, video.user_id, nextVersion, video.score_id, getConfigRevision(db), `admin-rereview:${key}`, now, now)
    writeAudit(db, session.row.id, 'admin.video-rereview', video.user_id, { videoId: video.id, jobId, reviewVersion: nextVersion })
    return { status: 202, body: { job: jobView(db.prepare('SELECT * FROM video_review_jobs WHERE id = ?').get(jobId)) } }
  }, { videoId: video.id })
  if (result.status === 202 && result.body.job?.id) kickVideoReviewJob(db, result.body.job.id)
  sendJson(res, result.status, result.body)
}

/* ── 重复关联:建立(人工确认)/撤销;绝不物理删除(规格 §5.2) ── */

function resolveRef(db, ref) {
  const match = /^(video|review):(.+)$/.exec(String(ref ?? ''))
  if (!match) return null
  const [, kind, id] = match
  if (kind === 'video') {
    const row = db.prepare('SELECT id, title FROM videos WHERE id = ?').get(id)
    return row ? { kind, id, title: row.title } : null
  }
  const row = db.prepare('SELECT id, title FROM video_reviews WHERE id = ? AND video_id IS NULL').get(id)
  return row ? { kind, id, title: row.title } : null
}

async function handleAdminCreateLink(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const primary = resolveRef(db, body.primaryRef)
  const duplicate = resolveRef(db, body.duplicateRef)
  if (!primary || !duplicate) return sendJson(res, 400, { error: 'primaryRef/duplicateRef 应为存在的 video:<id> 或 review:<id>' })
  if (body.primaryRef === body.duplicateRef) return sendJson(res, 400, { error: '不能把记录关联到自己' })

  /* 已有有效关联(任一方向) → 幂等返回 */
  const existing = db.prepare(`SELECT * FROM video_duplicate_links WHERE revoked_at IS NULL
    AND ((primary_ref = ? AND duplicate_ref = ?) OR (primary_ref = ? AND duplicate_ref = ?))`)
    .get(body.primaryRef, body.duplicateRef, body.duplicateRef, body.primaryRef)
  if (existing) return sendJson(res, 200, { link: linkView(existing), deduped: true })

  const result = runIdempotent(db, session.row.id, key, () => {
    const id = crypto.randomUUID()
    db.prepare('INSERT INTO video_duplicate_links(id, primary_ref, duplicate_ref, note, created_by, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(id, body.primaryRef, body.duplicateRef, body.note ? String(body.note).slice(0, 500) : null, session.row.id, nowIso())
    writeAudit(db, session.row.id, 'admin.video-link', null, {
      linkId: id, primaryRef: body.primaryRef, duplicateRef: body.duplicateRef,
      primaryTitle: primary.title, duplicateTitle: duplicate.title,
    })
    return { status: 201, body: { link: linkView(db.prepare('SELECT * FROM video_duplicate_links WHERE id = ?').get(id)) } }
  }, { primaryRef: body.primaryRef, duplicateRef: body.duplicateRef })
  sendJson(res, result.status, result.body)
}

/**
 * 批量关联(原型视频表勾选列 + 「重复视频归并」配套):选一个主卡,把多条记录折叠进它。
 * 逐对与单条 POST /admin/video-links 同口径:已有关联(任一方向)去重记 deduped;
 * 引用不存在/关联到自己记 skipped,不整批失败。每条新建写 admin.video-link 审计(payload 带 batch)。
 */
async function handleAdminCreateLinksBatch(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const primaryRef = String(body.primaryRef ?? '')
  const primary = resolveRef(db, primaryRef)
  if (!primary) return sendJson(res, 400, { error: 'primaryRef 应为存在的 video:<id> 或 review:<id>' })
  const duplicateRefs = [...new Set(Array.isArray(body.duplicateRefs) ? body.duplicateRefs.map((ref) => String(ref)) : [])]
  if (duplicateRefs.length === 0 || duplicateRefs.length > 50) return sendJson(res, 400, { error: 'duplicateRefs 需为 1-50 个 ref' })
  const note = body.note ? String(body.note).slice(0, 500) : null

  const result = runIdempotent(db, session.row.id, key, () => {
    const links = []
    const deduped = []
    const skipped = []
    for (const duplicateRef of duplicateRefs) {
      if (duplicateRef === primaryRef) { skipped.push({ ref: duplicateRef, reason: '不能把记录关联到自己' }); continue }
      const duplicate = resolveRef(db, duplicateRef)
      if (!duplicate) { skipped.push({ ref: duplicateRef, reason: '记录不存在' }); continue }
      const existing = db.prepare(`SELECT * FROM video_duplicate_links WHERE revoked_at IS NULL
        AND ((primary_ref = ? AND duplicate_ref = ?) OR (primary_ref = ? AND duplicate_ref = ?))`)
        .get(primaryRef, duplicateRef, duplicateRef, primaryRef)
      if (existing) { deduped.push(duplicateRef); continue }
      const id = crypto.randomUUID()
      db.prepare('INSERT INTO video_duplicate_links(id, primary_ref, duplicate_ref, note, created_by, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(id, primaryRef, duplicateRef, note, session.row.id, nowIso())
      writeAudit(db, session.row.id, 'admin.video-link', null, {
        linkId: id, primaryRef, duplicateRef,
        primaryTitle: primary.title, duplicateTitle: duplicate.title, batch: true,
      })
      links.push(linkView(db.prepare('SELECT * FROM video_duplicate_links WHERE id = ?').get(id)))
    }
    return { status: links.length > 0 ? 201 : 200, body: { links, deduped, skipped } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 上传记录(原型视频页右上入口):media_files 只读列表,含关联视频 ── */

function handleAdminListMedia(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const userId = (url.searchParams.get('userId') ?? '').trim()
  const kind = (url.searchParams.get('kind') ?? '').trim()
  const state = (url.searchParams.get('state') ?? '').trim()
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 20) || 20))

  const conditions = []
  const values = []
  if (userId) { conditions.push('m.user_id = ?'); values.push(userId) }
  if (kind) { conditions.push('m.kind = ?'); values.push(kind) }
  if (state) { conditions.push('m.state = ?'); values.push(state) }
  if (q) { conditions.push('(LOWER(m.path) LIKE ? OR LOWER(u.username) LIKE ? OR LOWER(u.display_name) LIKE ?)'); values.push(`%${q}%`, `%${q}%`, `%${q}%`) }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS n FROM media_files m JOIN users u ON u.id = m.user_id ${where}`).get(...values).n
  const rows = db.prepare(`
    SELECT m.*, u.username, v.id AS videoId, v.title AS videoTitle
    FROM media_files m
    JOIN users u ON u.id = m.user_id
    LEFT JOIN videos v ON v.media_id = m.id
    ${where}
    ORDER BY m.uploaded_at DESC, m.id DESC LIMIT ? OFFSET ?`).all(...values, pageSize, (page - 1) * pageSize)
  sendJson(res, 200, {
    items: rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      kind: row.kind,
      path: row.path,
      bytes: row.bytes,
      sha256: row.sha256 ?? null,
      mimeType: row.mime_type,
      state: row.state,
      uploadedAt: row.uploaded_at,
      expiresAt: row.expires_at ?? null,
      cleanedAt: row.cleaned_at ?? null,
      cleanReason: row.clean_reason ?? null,
      video: row.videoId ? { id: row.videoId, title: row.videoTitle } : null,
    })),
    total, page, pageSize,
  })
}

function linkView(link) {
  return {
    id: link.id,
    primaryRef: link.primary_ref,
    duplicateRef: link.duplicate_ref,
    note: link.note,
    createdBy: link.created_by,
    createdAt: link.created_at,
    revokedAt: link.revoked_at,
    revokedBy: link.revoked_by,
  }
}

async function handleAdminRevokeLink(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const link = db.prepare('SELECT * FROM video_duplicate_links WHERE id = ?').get(params.id)
  if (!link) return sendJson(res, 404, { error: '关联不存在' })
  if (link.revoked_at) return sendJson(res, 200, { link: linkView(link), deduped: true })
  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare('UPDATE video_duplicate_links SET revoked_at = ?, revoked_by = ? WHERE id = ?').run(nowIso(), session.row.id, link.id)
    writeAudit(db, session.row.id, 'admin.video-link-revoke', null, { linkId: link.id, primaryRef: link.primary_ref, duplicateRef: link.duplicate_ref })
    return { status: 200, body: { link: linkView(db.prepare('SELECT * FROM video_duplicate_links WHERE id = ?').get(link.id)) } }
  }, { linkId: link.id })
  sendJson(res, result.status, result.body)
}

/* ── 隐藏/恢复错误点评(学员端不可见;管理端仍可见原文,绝不改写内容) ── */

async function handleAdminReviewVisibility(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const hidden = body.hidden === true
  const review = db.prepare('SELECT id, hidden_at FROM video_reviews WHERE id = ?').get(params.id)
  if (!review) return sendJson(res, 404, { error: '点评不存在' })
  const result = runIdempotent(db, session.row.id, key, () => {
    if (hidden && !review.hidden_at) {
      db.prepare('UPDATE video_reviews SET hidden_at = ?, hidden_by = ? WHERE id = ?').run(nowIso(), session.row.id, review.id)
    } else if (!hidden && review.hidden_at) {
      db.prepare('UPDATE video_reviews SET hidden_at = NULL, hidden_by = NULL WHERE id = ?').run(review.id)
    }
    writeAudit(db, session.row.id, hidden ? 'admin.review-hide' : 'admin.review-unhide', null, { reviewId: review.id })
    const row = db.prepare('SELECT id, hidden_at AS hiddenAt, hidden_by AS hiddenBy FROM video_reviews WHERE id = ?').get(review.id)
    return { status: 200, body: { review: row } }
  }, { reviewId: review.id, hidden })
  sendJson(res, result.status, result.body)
}

export const adminVideoRoutes = [
  /* 字面路由先于 :id,避免 duplicates 被当档案 id */
  { method: 'GET', path: '/api/v1/admin/videos/duplicates', handler: handleAdminDuplicates },
  { method: 'GET', path: '/api/v1/admin/videos', handler: handleAdminListVideos },
  { method: 'GET', path: '/api/v1/admin/videos/:id', handler: handleAdminGetVideo },
  { method: 'POST', path: '/api/v1/admin/videos/:id/re-review', handler: handleAdminReReview },
  { method: 'POST', path: '/api/v1/admin/video-links/batch', handler: handleAdminCreateLinksBatch },
  { method: 'POST', path: '/api/v1/admin/video-links', handler: handleAdminCreateLink },
  { method: 'POST', path: '/api/v1/admin/video-links/:id/revoke', handler: handleAdminRevokeLink },
  { method: 'POST', path: '/api/v1/admin/reviews/:id/visibility', handler: handleAdminReviewVisibility },
  { method: 'GET', path: '/api/v1/admin/media', handler: handleAdminListMedia },
]
