/**
 * K3 云端视频点评代理(2026-09-14):Key 只留在服务端(env MOONSHOT_API_KEY 或管理后台
 * admin_config 加密存储),任何已登录学员在任何设备都能用云端点评——
 * 浏览器不再要求填 Key(此前 Key 存本机 localStorage,换手机/微信浏览器即失效)。
 *
 * - GET  /api/v1/kimi/status:云端点评是否可用({ configured }),不泄露 Key 本身;
 *   前端据此决定要不要展示「去设置填 Key」提示。
 * - POST /api/v1/kimi/video-review:{ fileName, mimeType, base64, metrics?, scoreTitle?, skillNames? }
 *   → { review, modelVersion, usage }。提示词/Schema/清洗口径与前端 src/lib/k3/videoReview.ts
 *   保持一致(浏览器直连 fallback 仍在,服务端未配置 Key 时才用到)。
 * - 服务端未配置 Key:503 { code:'kimi-unconfigured' },前端回落用户自填 Key 的直连路径;
 *   限流 429 { code:'kimi-rate-limit' };其余上游故障 502 { code:'kimi-unavailable' }。
 * - 视频原文只活在请求生命周期内:不落盘、不入库;kimi_calls 只记哈希与 token 用量。
 */

import { readJson, requireUser, sendJson } from './http.mjs'
import { KimiError, callKimiVideoJson, kimiConfig } from './kimi.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { VIDEO_TOO_LARGE_FOR_AI_CODE, prepareVideoForAiReview } from './video-compress.mjs'
import {
  GUITAR_VIDEO_REVIEW_SCHEMA,
  GUITAR_VIDEO_REVIEW_SYSTEM_PROMPT,
  buildReviewUserText,
  sanitizeGuitarVideoReview,
} from './guitar-video-rubric.mjs'

/* P3:默认值已迁入配置中心(media.reviewMaxBytes=80MB);常量仅作文档基准 */
const MAX_VIDEO_BYTES = 80 * 1024 * 1024
/* base64 膨胀约 4/3 + JSON 包装与 metrics,读取上限放宽到 120MB */
const REVIEW_JSON_LIMIT = 120 * 1024 * 1024
const ALLOWED_MIME = new Set(['video/mp4', 'video/quicktime', 'video/webm'])

/** base64 解码后字节数(不整段解码——80MB 视频解一次再编码一次白白翻倍内存)。 */
function decodedBase64Bytes(base64) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor(base64.length * 3 / 4) - padding
}

/* ── 统一评价体系框架(server/guitar-video-rubric.mjs)，保持同名 export 向后兼容 ── */

export const VIDEO_REVIEW_SCHEMA = GUITAR_VIDEO_REVIEW_SCHEMA
export const K3_REVIEW_SYSTEM_PROMPT = GUITAR_VIDEO_REVIEW_SYSTEM_PROMPT
export { buildReviewUserText }
export const sanitizeReview = sanitizeGuitarVideoReview

/** 学员主修阵营参考（learner_faction_profiles.active_faction 或 faction）；查不到不影响点评。 */
function learnerActiveFaction(db, userId) {
  try {
    const row = db.prepare('SELECT * FROM learner_faction_profiles WHERE user_id = ?').get(userId)
    const raw = row?.active_faction ?? row?.faction ?? null
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null
  } catch {
    return null
  }
}

/* ── 测试注入点(生产不需要调用);maxVideoBytes 供测试缩小上限,免造 80MB 大body ── */

const reviewDeps = { fetchImpl: undefined, maxVideoBytes: undefined }

export function configureKimiReviewDeps(overrides = {}) {
  if ('fetchImpl' in overrides) reviewDeps.fetchImpl = overrides.fetchImpl
  if ('maxVideoBytes' in overrides) reviewDeps.maxVideoBytes = overrides.maxVideoBytes
  return { ...reviewDeps }
}

/* ── 端点 ── */

function handleKimiStatus(db, req, res) {
  requireUser(db, req)
  const configured = Boolean(kimiConfig(process.env, db).apiKey)
  sendJson(res, 200, { configured })
}

async function handleVideoReview(db, req, res) {
  const session = requireUser(db, req)
  const body = await readJson(req, REVIEW_JSON_LIMIT)

  const fileName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim().slice(0, 120) : '练习视频'
  const mimeType = String(body.mimeType ?? '')
  if (!ALLOWED_MIME.has(mimeType)) return sendJson(res, 400, { error: '仅支持 MP4、MOV 或 WebM 视频' })
  const base64 = typeof body.base64 === 'string' ? body.base64 : ''
  if (!base64) return sendJson(res, 400, { error: '缺少 base64 视频内容' })
  /* P3:云端点评上限由配置中心下发(media.reviewMaxBytes,env 可强制);测试注入优先 */
  const maxVideoBytes = reviewDeps.maxVideoBytes ?? getEffectiveValue(db, 'media.reviewMaxBytes')
  if (decodedBase64Bytes(base64) > maxVideoBytes) {
    return sendJson(res, 413, { error: `视频超过 ${Math.round(maxVideoBytes / 1024 / 1024)}MB，无法送云端细评`, code: 'too-large' })
  }

  const scoreTitle = typeof body.scoreTitle === 'string' && body.scoreTitle.trim() ? body.scoreTitle.trim().slice(0, 80) : '（未知曲名）'
  const skillNames = Array.isArray(body.skillNames) ? body.skillNames.filter((name) => typeof name === 'string' && name.trim()).slice(0, 12) : []
  const metrics = body.metrics && typeof body.metrics === 'object' && !Array.isArray(body.metrics) ? body.metrics : null

  const activeFaction = learnerActiveFaction(db, session.row.id)
  const userText = buildReviewUserText({ scoreTitle, skillNames, metrics, activeFaction })

  try {
    const rawBuffer = Buffer.from(base64, 'base64')
    const prepared = await prepareVideoForAiReview({ buffer: rawBuffer, mimeType })
    const finalBase64 = prepared.transcoded ? prepared.buffer.toString('base64') : base64
    const result = await callKimiVideoJson({
      messages: [
        { role: 'system', content: K3_REVIEW_SYSTEM_PROMPT },
        { role: 'user', content: [{ type: 'video_url', video_url: { url: `data:${prepared.mimeType};base64,${finalBase64}` } }, { type: 'text', text: userText }] },
      ],
      schema: VIDEO_REVIEW_SCHEMA,
      schemaName: 'guitar_video_review',
      maxTokens: 4096,
      fetchImpl: reviewDeps.fetchImpl,
      db,
      userId: session.row.id,
    })
    const review = sanitizeReview(result.json)
    if (!review) return sendJson(res, 502, { error: 'Kimi 返回的点评格式不完整，请重试', code: 'kimi-bad-output' })
    return sendJson(res, 200, { review, modelVersion: result.modelVersion, usage: result.usage, fileName })
  } catch (error) {
    if (error?.code === VIDEO_TOO_LARGE_FOR_AI_CODE) {
      return sendJson(res, 413, { error: error.message, code: VIDEO_TOO_LARGE_FOR_AI_CODE })
    }
    if (error instanceof KimiError) {
      if (error.message.includes('未配置密钥')) {
        return sendJson(res, 503, { error: '云端点评暂未配置，请稍后再试', code: 'kimi-unconfigured' })
      }
      if (error.code === 'KIMI_RATE_LIMIT') {
        return sendJson(res, 429, { error: 'Kimi 请求被限流，请稍后重试', code: 'kimi-rate-limit' })
      }
      if (error.code === 'KIMI_BAD_OUTPUT') {
        return sendJson(res, 502, { error: 'Kimi 返回的点评格式不完整，请重试', code: 'kimi-bad-output' })
      }
    }
    return sendJson(res, 502, { error: 'Kimi 云端点评暂时不可用，请稍后重试', code: 'kimi-unavailable' })
  }
}

export const kimiReviewRoutes = [
  { method: 'GET', path: '/api/v1/kimi/status', handler: handleKimiStatus },
  { method: 'POST', path: '/api/v1/kimi/video-review', handler: handleVideoReview },
]
