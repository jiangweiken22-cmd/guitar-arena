/**
 * 私有媒体路由:GET /media/* + POST /api/v1/media(P3 曲谱媒体上传)。
 * - 必须登录;按路径前缀做用户隔离(素材 <userId>/...,海报 posters/<userId>/...);
 * - placeholders/ 是同风格中性占位素材,任何登录用户可读;
 * - reference-videos/<teacherId>/ 是教师示范视频(POST /teacher/reference-videos/upload 落盘):
 *   上传教师本人、与其有生效师生关系的学员、admin 可读,其余 404 防枚举;
 * - admin 角色可读全部(素材任务后台排查用);
 * - 拒绝路径穿越及目录内 symlink;按白名单返回图片/PDF/音视频 MIME,媒体加 CSP default-src 'none'。
 * - 上传:JSON { fileName, mimeType, base64 };仅 image/png、image/jpeg、image/webp、application/pdf;
 *   魔数嗅探不符 → 415;解码后 ≤10MB;PDF 做最小页数解析(取不到不报错,pageCount=null);
 *   落盘 <MEDIA_DIR>/<userId>/<uuid>.<ext>,幂等(带请求体指纹),返回 /media/<userId>/<file>。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveMediaDir } from './generation.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { readJson, requireUser, rolesOf, sendJson } from './http.mjs'
import { isPublishedExampleMedia, isPublishedVoicePackMedia } from './content.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'

const CONTENT_TYPES = {
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  /* 2026-10-03:皮肤成套动图(GIF)走私有/媒体通道 */
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  /* 练习视频回放(POST /api/v1/videos/upload 落盘 <userId>/videos/) */
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
}

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm'])

/** 老师读学员视频:需有生效中的师生关系(与 routes-teacher 的 hasActiveRelation 同表同口径)。 */
function teacherCanReadStudent(db, teacherId, studentId) {
  return !!db.prepare("SELECT 1 FROM teacher_students WHERE teacher_id = ? AND student_id = ? AND status = 'active' AND revoked_at IS NULL")
    .get(teacherId, studentId)
}

export function handleMedia(db, req, res, url, mediaDir) {
  const session = requireUser(db, req)
  let rel
  try { rel = decodeURIComponent(url.pathname.slice('/media/'.length)) }
  catch { return sendJson(res, 404, { error: '素材不存在' }) }
  // 穿越/绝对路径/反斜杠一律拒绝(口径同 404,不暴露文件系统细节)
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) {
    return sendJson(res, 404, { error: '素材不存在' })
  }
  const segments = rel.split('/').filter(Boolean)
  const ext = path.extname(segments.at(-1) ?? '').toLowerCase()
  const contentType = CONTENT_TYPES[ext]
  if (segments.length < 2 || !contentType) return sendJson(res, 404, { error: '素材不存在' })

  const isAdmin = rolesOf(db, session.row.id).includes('admin')
  const isPlaceholder = segments[0] === 'placeholders'
  /* Reviewed built-in character references are copied into MEDIA_DIR by the
     poster pipeline so MiniMax can read them as subject references.  They are
     shared read-only assets, not a user's private media tree. */
  const isBuiltinCharacter = segments.length === 3 && segments[0] === 'builtins' && segments[1] === 'characters'
  const isPublishedVoicePack = segments[0] === 'voice-packs' && isPublishedVoicePackMedia(db, `/media/${rel}`)
  /* 教师示范视频:reference-videos/<teacherId>/<file>(POST /teacher/reference-videos/upload 落盘) */
  const isReferenceTree = segments[0] === 'reference-videos'
  const ownerId = (segments[0] === 'posters' || isReferenceTree) ? segments[1] : segments[0]
  /* 视频放宽一档:有生效师生关系的老师可回放学员练习视频(点评场景);图片仍只本人/admin */
  const isTeacherOfOwner = !isReferenceTree && VIDEO_EXTENSIONS.has(ext)
    && rolesOf(db, session.row.id).includes('teacher')
    && teacherCanReadStudent(db, session.row.id, ownerId)
  /* 示范视频放宽一档:与上传教师有生效师生关系的学员可回放;教师本人(ownerId===自己)/admin 走下方通用分支 */
  const isStudentOfUploader = isReferenceTree && VIDEO_EXTENSIONS.has(ext)
    && teacherCanReadStudent(db, ownerId, session.row.id)
  const isPublicReference = VIDEO_EXTENSIONS.has(ext) && Boolean(db.prepare('SELECT 1 FROM reference_videos WHERE teacher_id IS NULL AND file_path IN (?, ?)').get(`/media/${rel}`, rel))
  /* P5b:已发布「公共示例曲谱」的源图所有登录学员可读(内容栏目下线即收回) */
  const isPublicExample = !isAdmin && !isPlaceholder && !isPublishedVoicePack && !isTeacherOfOwner && !isStudentOfUploader && ownerId !== session.row.id
    && isPublishedExampleMedia(db, `/media/${rel}`)
  if (!isAdmin && !isPlaceholder && !isBuiltinCharacter && !isPublishedVoicePack && !isTeacherOfOwner && !isStudentOfUploader && !isPublicReference && !isPublicExample && ownerId !== session.row.id) {
    return sendJson(res, 404, { error: '素材不存在' })
  }

  return sendMediaFile(res, rel, mediaDir, undefined, req)
}

/** Call only after route-specific authorization; the file boundary remains
 * shared so narrow avatar access cannot bypass path/symlink checks. */
export function sendMediaFile(res, rel, mediaDir, cacheControl = 'private, max-age=3600', req) {
  const contentType = CONTENT_TYPES[path.extname(rel).toLowerCase()]
  if (!contentType || !rel || rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) {
    return sendJson(res, 404, { error: '素材不存在' })
  }
  const root = path.resolve(resolveMediaDir(mediaDir))
  const full = path.resolve(root, rel)
  if (!full.startsWith(root + path.sep)) return sendJson(res, 404, { error: '素材不存在' })
  let total
  try {
    /* Canonical root may itself be a deployment symlink; descendants may not
       redirect to another user's media or outside the configured root. */
    const rootReal = fs.realpathSync(root)
    const fullReal = fs.realpathSync(full)
    if (fullReal !== path.resolve(rootReal, rel)) return sendJson(res, 404, { error: '素材不存在' })
    const stat = fs.statSync(fullReal)
    if (!stat.isFile()) return sendJson(res, 404, { error: '素材不存在' })
    total = stat.size
  } catch {
    return sendJson(res, 404, { error: '素材不存在' })
  }
  const headers = {
    'content-type': contentType,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
    'cache-control': cacheControl,
    'accept-ranges': 'bytes',
    'content-length': total,
  }
  let start = 0
  let end = total - 1
  let status = 200
  if (req?.headers?.range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range).trim())
    if (match && (match[1] || match[2])) {
      if (!match[1]) {
        const suffix = Number(match[2])
        start = Number.isSafeInteger(suffix) && suffix > 0 ? Math.max(0, total - suffix) : total
      } else {
        start = Number(match[1])
        if (match[2]) end = Math.min(Number(match[2]), total - 1)
      }
    }
    if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start)
      || !Number.isSafeInteger(end) || start >= total || end < start) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${total}`, 'content-length': 0 })
      return res.end()
    }
    status = 206
    headers['content-range'] = `bytes ${start}-${end}/${total}`
    headers['content-length'] = end - start + 1
  }
  res.writeHead(status, headers)
  if (req?.method === 'HEAD') return res.end()
  const stream = fs.createReadStream(full, status === 206 ? { start, end } : undefined)
  res.on('close', () => stream.destroy())
  stream.on('error', (error) => res.destroy(error))
  return stream.pipe(res)
}

/* ── P3 上传:POST /api/v1/media ── */

/** 解码后大小上限 10MB;请求体是 base64(约 1.37 倍)+ JSON 包装,读取上限放宽到 15MB。 */
const MAX_MEDIA_BYTES = 10 * 1024 * 1024
const MEDIA_JSON_LIMIT = 15 * 1024 * 1024

/** 类型白名单:mimeType → 魔数标识 / 落盘扩展名 / 媒体种类。 */
const MIME_WHITELIST = {
  'image/png': { sniff: 'png', ext: '.png', kind: 'image' },
  'image/jpeg': { sniff: 'jpeg', ext: '.jpg', kind: 'image' },
  'image/webp': { sniff: 'webp', ext: '.webp', kind: 'image' },
  'application/pdf': { sniff: 'pdf', ext: '.pdf', kind: 'pdf' },
}

/** 魔数嗅探:只认 PNG/JPEG/WEBP/PDF 的文件头,其余返回 null。 */
function sniffMedia(bytes) {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes.length >= 12
    && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (bytes.length >= 4 && bytes.toString('latin1', 0, 4) === '%PDF') return 'pdf'
  return null
}

/**
 * 最小 PDF 页数解析:找 `/Type /Pages` 段里的 `/Count N`,页树有多个节点时取最大(根节点是总页数)。
 * 解析不出来返回 null——不许因为页数失败让整个上传失败。
 */
function pdfPageCount(bytes) {
  const text = bytes.toString('latin1')
  const pattern = /\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/g
  let max = null
  for (const match of text.matchAll(pattern)) {
    const n = Number.parseInt(match[1], 10)
    if (Number.isFinite(n)) max = max === null ? n : Math.max(max, n)
  }
  return max
}

function writeUploadedMedia(mediaDir, rel, bytes) {
  const root = path.resolve(resolveMediaDir(mediaDir))
  const full = path.resolve(root, rel)
  const invalidPath = () => Object.assign(new Error('素材路径非法'), { status: 400 })
  if (!full.startsWith(root + path.sep)) throw invalidPath()
  fs.mkdirSync(root, { recursive: true })
  let parent = fs.realpathSync(root)
  /* Walk before creating: recursive mkdir would follow an existing user or
     videos-directory symlink and create files outside the media tree. */
  for (const segment of path.dirname(rel).split(path.sep)) {
    parent = path.join(parent, segment)
    try {
      const entry = fs.lstatSync(parent)
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw invalidPath()
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      fs.mkdirSync(parent)
    }
  }
  fs.writeFileSync(path.join(parent, path.basename(rel)), bytes, { flag: 'wx' })
}

async function handleUploadMedia(db, req, res, _url, _params, ctx) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req, MEDIA_JSON_LIMIT)
  const fileName = String(body.fileName ?? '').trim()
  const mimeType = String(body.mimeType ?? '').trim().toLowerCase()
  const base64 = typeof body.base64 === 'string' ? body.base64 : ''
  if (!fileName) return sendJson(res, 400, { error: '缺少 fileName' })
  if (fileName.length > 200) return sendJson(res, 400, { error: 'fileName 过长' })
  const spec = MIME_WHITELIST[mimeType]
  if (!spec) return sendJson(res, 400, { error: '仅支持 PNG/JPEG/WebP 图片或 PDF 文件' })
  if (!base64) return sendJson(res, 400, { error: '缺少 base64 文件内容' })
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length === 0) return sendJson(res, 400, { error: 'base64 内容无法解码' })
  if (bytes.length > MAX_MEDIA_BYTES) return sendJson(res, 413, { error: '文件超过 10MB 大小上限' })
  if (sniffMedia(bytes) !== spec.sniff) return sendJson(res, 415, { error: '文件内容与声明的类型不符' })
  const pageCount = spec.kind === 'pdf' ? pdfPageCount(bytes) : null
  const userId = session.row.id

  const result = runIdempotent(db, userId, key, () => {
    // 文件名用随机 UUID,与原有 GET /media 的 per-user 目录一致
    const rel = `${userId}/${crypto.randomUUID()}${spec.ext}`
    writeUploadedMedia(ctx?.mediaDir, rel, bytes)
    const media = { path: `/media/${rel}`, kind: spec.kind, bytes: bytes.length }
    if (spec.kind === 'pdf') media.pageCount = pageCount
    return { status: 201, body: { media } }
  }, body)
  sendJson(res, result.status, result.body)
}

export const mediaRoutes = [
  { method: 'POST', path: '/api/v1/media', handler: handleUploadMedia },
  { method: 'POST', path: '/api/v1/videos/upload', handler: handleUploadVideo },
]

/* ── 练习视频上传:POST /api/v1/videos/upload(2026-09-14,历史记录跨设备可见) ──
   JSON { fileName, mimeType, base64 };仅 mp4/mov/webm,魔数嗅探;解码后 ≤100MB;
   落盘 <MEDIA_DIR>/<userId>/videos/<uuid>.<ext>,幂等(带请求体指纹);
   返回 /media/<userId>/videos/<file>,随 video_reviews 提交记录关联;
   文件只存 7 天(video-retention 定时清扫),评语文本永久保留。 */

/** 解码后大小上限 100MB;base64 约 1.37 倍 + JSON 包装,读取上限放宽到 150MB(nginx 200m 内)。 */
const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024
/* 教师示范视频上传(routes-teacher)复用同一读取上限 */
export const VIDEO_JSON_LIMIT = 150 * 1024 * 1024

/* 测试注入点(生产不需要调用):缩小上限,免造 100MB 大 body */
const mediaDeps = { maxVideoUploadBytes: undefined }

export function configureMediaDeps(overrides = {}) {
  if ('maxVideoUploadBytes' in overrides) mediaDeps.maxVideoUploadBytes = overrides.maxVideoUploadBytes
  return { ...mediaDeps }
}

/** 视频上传大小上限(字节):测试注入优先,否则读配置中心 media.uploadMaxBytes。 */
export function videoUploadMaxBytes(db) {
  return mediaDeps.maxVideoUploadBytes ?? getEffectiveValue(db, 'media.uploadMaxBytes')
}

/* P4:导出给 routes-videos(流式上传复用同一白名单与嗅探口径) */
export const VIDEO_MIME_WHITELIST = {
  'video/mp4': { sniff: 'mp4', ext: '.mp4' },
  'video/quicktime': { sniff: 'mov', ext: '.mov' },
  'video/webm': { sniff: 'webm', ext: '.webm' },
}

/** 魔数嗅探:mp4/mov 看 ftyp box(webm 看 EBML 头);只认这三种,其余返回 null。 */
export function sniffVideo(bytes) {  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    const brand = bytes.toString('latin1', 8, 12)
    if (brand === 'qt  ') return 'mov'
    return 'mp4' // isom/iso2/mp41/mp42/M4V 等都归 mp4 族
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm'
  return null
}

async function handleUploadVideo(db, req, res, _url, _params, ctx) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req, VIDEO_JSON_LIMIT)
  const fileName = String(body.fileName ?? '').trim()
  const mimeType = String(body.mimeType ?? '').trim().toLowerCase()
  const base64 = typeof body.base64 === 'string' ? body.base64 : ''
  if (!fileName) return sendJson(res, 400, { error: '缺少 fileName' })
  if (fileName.length > 200) return sendJson(res, 400, { error: 'fileName 过长' })
  const spec = VIDEO_MIME_WHITELIST[mimeType]
  if (!spec) return sendJson(res, 400, { error: '仅支持 MP4、MOV 或 WebM 视频' })
  if (!base64) return sendJson(res, 400, { error: '缺少 base64 文件内容' })
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length === 0) return sendJson(res, 400, { error: 'base64 内容无法解码' })
  /* P3:存档上限由配置中心下发(media.uploadMaxBytes,env 可强制);测试注入优先 */
  const uploadMaxBytes = videoUploadMaxBytes(db)
  if (bytes.length > uploadMaxBytes) return sendJson(res, 413, { error: `视频超过 ${Math.round(uploadMaxBytes / 1024 / 1024)}MB 大小上限` })
  const sniffed = sniffVideo(bytes)
  /* iPhone MOV 常报 video/quicktime 但品牌是 qt;mp4 族品牌互认,只拦完全对不上的 */
  if (!sniffed || (sniffed === 'webm') !== (spec.sniff === 'webm')) {
    return sendJson(res, 415, { error: '文件内容与声明的类型不符' })
  }
  const userId = session.row.id

  const result = runIdempotent(db, userId, key, () => {
    const rel = `${userId}/videos/${crypto.randomUUID()}${spec.ext}`
    writeUploadedMedia(ctx?.mediaDir, rel, bytes)
    return { status: 201, body: { media: { path: `/media/${rel}`, kind: 'video', bytes: bytes.length } } }
  }, body)
  sendJson(res, result.status, result.body)
}
