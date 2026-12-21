/**
 * P4 持久点评任务(规格 §5.3): queued → running → succeeded/failed/outcome-unknown;queued → cancelled。
 *
 * 固定链路:创建视频档案 → 上传一次媒体 → 提交点评任务 → 返回任务 ID → 服务端调用 Kimi
 * → 服务端保存点评和用量 → 客户端读取结果 → 同一视频卡更新。
 *
 * 关键规则实现:
 * - Kimi 网络调用不在 SQLite 事务里:只有「认领任务」和「落库结果」两个短事务;
 * - 点评先落库(video_reviews + videos.latest_review_id),客户端再读;
 * - 网络层失败(请求可能已到达上游)→ outcome-unknown:不自动无限重试,提示用量可能已消耗;
 * - 运行中的任务持有媒体引用:video-retention 清扫跳过(见 sweepExpiredVideos);
 * - 同一任务并发认领只有一方成功(UPDATE ... WHERE status='queued' 原子抢占)。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import { getConfigRevision, getEffectiveValue } from './config-center.mjs'
import { nowIso } from './db.mjs'
import { resolveMediaDir } from './generation.mjs'
import { KimiError, callKimiVideoJson } from './kimi.mjs'
import { resolveMediaFile } from './media-state.mjs'
import { K3_REVIEW_SYSTEM_PROMPT, VIDEO_REVIEW_SCHEMA, buildReviewUserText, sanitizeReview } from './routes-kimi-review.mjs'
import { SKILL_BY_ID } from './skills-catalog.mjs'
import { VIDEO_TOO_LARGE_FOR_AI_CODE, prepareVideoForAiReview } from './video-compress.mjs'

/* 测试注入点(生产不需要调用):fetchImpl 注入假 Kimi */
const jobDeps = { fetchImpl: undefined }

export function configureVideoJobDeps(overrides = {}) {
  if ('fetchImpl' in overrides) jobDeps.fetchImpl = overrides.fetchImpl
  return { ...jobDeps }
}

/** 任务视图:稳定错误码 + 用户说明,不含内部路径/密钥。 */
export function jobView(row, review = undefined) {
  const view = {
    id: row.id,
    videoId: row.video_id,
    reviewVersion: row.review_version,
    status: row.status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    resultReviewId: row.result_review_id,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }
  if (review !== undefined) view.review = review
  return view
}

/** 学员当前练习中的技巧名(最近一次老师评级的技能);取不到不阻塞点评。 */
function practicingSkillNames(db, userId) {
  try {
    const rows = db.prepare(`SELECT technique_id AS id FROM ratings WHERE student_id = ?
      GROUP BY technique_id ORDER BY MAX(rated_at) DESC LIMIT 12`).all(userId)
    return rows.map((row) => SKILL_BY_ID[row.id]?.name).filter(Boolean)
  } catch {
    return []
  }
}

/** 学员当前主修阵营偏好(learner_faction_profiles.active_faction 或 faction);取不到不阻塞点评。 */
function learnerActiveFaction(db, userId) {
  try {
    const row = db.prepare('SELECT * FROM learner_faction_profiles WHERE user_id = ?').get(userId)
    const raw = row?.active_faction ?? row?.faction ?? null
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null
  } catch {
    return null
  }
}

/** 曲名:优先曲谱库标题,回落档案标题。 */
function scoreTitleOf(db, video) {
  if (video.score_id) {
    try {
      const score = db.prepare('SELECT title FROM scores WHERE id = ?').get(video.score_id)
      if (score?.title) return score.title
    } catch { /* 曲谱缺失不阻塞 */ }
  }
  return video.title
}

function finishJob(db, jobId, status, errorCode, errorMessage) {
  const now = nowIso()
  db.prepare('UPDATE video_review_jobs SET status = ?, error_code = ?, error_message = ?, finished_at = ?, updated_at = ? WHERE id = ?')
    .run(status, errorCode, errorMessage, now, now, jobId)
}

/**
 * 执行点评任务(异步;不在请求生命周期内 await)。
 * 只有 queued 状态可被认领——重复触发/并发重试只有一方真正执行。
 */
export async function runVideoReviewJob(db, jobId) {
  /* P5c 受控运维:暂停 AI 消费时任务保持 queued,不认领、不发起 Kimi 调用(恢复后自然被拾取) */
  try { if (getEffectiveValue(db, 'ai.paused') === true) return null } catch { /* 配置缺失不阻塞 */ }
  const claim = db.prepare("UPDATE video_review_jobs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'")
    .run(nowIso(), nowIso(), jobId)
  if (claim.changes === 0) return null // 已被别处认领或已取消/结束

  const job = db.prepare('SELECT * FROM video_review_jobs WHERE id = ?').get(jobId)
  try {
    const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(job.video_id)
    const media = video?.media_id ? db.prepare('SELECT * FROM media_files WHERE id = ?').get(video.media_id) : null
    if (!video || !media || media.state !== 'available') {
      finishJob(db, jobId, 'failed', 'media-unavailable', '视频文件不可用，请重新上传后再提交点评')
      return null
    }
    const full = resolveMediaFile(resolveMediaDir(), media.path)
    if (!full || !fs.existsSync(full)) {
      finishJob(db, jobId, 'failed', 'media-missing', '视频文件已不存在，请重新上传后再提交点评')
      return null
    }

    /* 读文件 + base64(媒体上限 100MB,点评上限由配置中心把关) */
    const reviewMaxBytes = getEffectiveValue(db, 'media.reviewMaxBytes')
    if (media.bytes > reviewMaxBytes) {
      finishJob(db, jobId, 'failed', 'too-large', `视频超过 ${Math.round(reviewMaxBytes / 1024 / 1024)}MB，无法送云端细评`)
      return null
    }
    const rawBuffer = fs.readFileSync(full)
    const prepared = await prepareVideoForAiReview({
      buffer: rawBuffer,
      mimeType: media.mime_type || 'video/mp4',
    })
    const base64 = prepared.buffer.toString('base64')

    const userText = buildReviewUserText({
      scoreTitle: scoreTitleOf(db, video),
      skillNames: practicingSkillNames(db, job.user_id),
      metrics: null, // 持久任务链路不做本机音频分析,绝口不提指标
      activeFaction: learnerActiveFaction(db, job.user_id),
    })
    const result = await callKimiVideoJson({
      messages: [
        { role: 'system', content: K3_REVIEW_SYSTEM_PROMPT },
        { role: 'user', content: [{ type: 'video_url', video_url: { url: `data:${prepared.mimeType};base64,${base64}` } }, { type: 'text', text: userText }] },
      ],
      schema: VIDEO_REVIEW_SCHEMA,
      schemaName: 'guitar_video_review',
      maxTokens: getEffectiveValue(db, 'ai.perTaskMaxTokens'),
      fetchImpl: jobDeps.fetchImpl,
      db,
      userId: job.user_id,
      assetId: job.id,
    })
    const review = sanitizeReview(result.json)
    if (!review) {
      finishJob(db, jobId, 'failed', 'kimi-bad-output', 'Kimi 返回的点评格式不完整，请重试')
      return null
    }

    /* 结果短事务:点评行 + 档案最新点评 + 任务终态 同生共死(网络调用已在事务外完成) */
    const now = nowIso()
    const reviewId = crypto.randomUUID()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`INSERT INTO video_reviews(id, user_id, score_id, title, file_path, status, ai_comment, ai_review_json,
          media_state, media_uploaded_at, video_id, review_version, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(reviewId, job.user_id, video.score_id, video.title, media.path, 'submitted', review.summary, JSON.stringify(review),
          'available', media.uploaded_at, video.id, job.review_version, now, now)
      db.prepare('UPDATE videos SET latest_review_id = ?, updated_at = ? WHERE id = ?').run(reviewId, now, video.id)
      db.prepare("UPDATE video_review_jobs SET status = 'succeeded', result_review_id = ?, finished_at = ?, updated_at = ? WHERE id = ?")
        .run(reviewId, now, now, jobId)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return reviewId
  } catch (error) {
    if (error?.code === VIDEO_TOO_LARGE_FOR_AI_CODE) {
      finishJob(db, jobId, 'failed', VIDEO_TOO_LARGE_FOR_AI_CODE, error.message)
    } else if (error instanceof KimiError) {
      if (error.message.includes('未配置密钥')) {
        finishJob(db, jobId, 'failed', 'kimi-unconfigured', '云端点评暂未配置，请稍后再试')
      } else if (error.code === 'KIMI_RATE_LIMIT') {
        finishJob(db, jobId, 'failed', 'kimi-rate-limit', 'Kimi 请求被限流，请稍后重试')
      } else if (error.code === 'KIMI_BAD_OUTPUT') {
        finishJob(db, jobId, 'failed', 'kimi-bad-output', 'Kimi 返回的点评格式不完整，请重试')
      } else if (error.message.includes('网络请求失败')) {
        /* 上游是否接收不明:不自动重试,明确提示用量可能已消耗(规格 §5.3) */
        finishJob(db, jobId, 'outcome-unknown', 'kimi-outcome-unknown',
          '未能确认 Kimi 是否已处理本次请求，用量可能已消耗；请稍等片刻刷新查看结果，确认未生成后再决定是否重新提交')
      } else {
        finishJob(db, jobId, 'failed', 'kimi-unavailable', 'Kimi 云端点评暂时不可用，请稍后重试')
      }
    } else {
      finishJob(db, jobId, 'failed', 'internal', '服务器开小差了，请稍后再试')
    }
    return null
  }
}

/** 提交即异步执行(不阻塞响应);异常只在任务行里落终态,不抛出。 */
export function kickVideoReviewJob(db, jobId) {
  setImmediate(() => {
    runVideoReviewJob(db, jobId).catch(() => { /* runVideoReviewJob 内部已落终态,这里兜底防未捕获 */ })
  })
}

/** 创建任务时的静态字段(模型/配置版本留痕,规格 §5.3「输入、提示词、模型及配置版本」)。 */
export function jobTraceFields(db) {
  return { configRevision: getConfigRevision(db) }
}
