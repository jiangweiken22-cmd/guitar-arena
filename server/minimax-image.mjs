/**
 * MiniMax 图片供应商(运行时图片主链,2026-09-17 用户授权接入)。
 *
 * 定位:角色、场景、漫画插画和海报视觉图的唯一运行时图片供应商；
 * image-provider.mjs 负责统一业务入口，本模块负责供应商协议与诚实失败口径。
 *
 * - createMinimaxImageProvider(options).generate({ task, prompt, referenceAssetPaths, width, height,
 *   format, transparent }) → { assetPath, modelVersion, promptHash, inputHash, width, height, format, cached }。
 * - 接口:POST {baseUrl}/v1/image_generation(官方开放平台,模型 image-01/image-01-live),
 *   response_format=base64;n=1;prompt_optimizer=false(保留我们自己的详细提示词控制权)。
 * - 原生输出恒为 JPEG:format 入参只接受 'jpg'/'jpeg'/'webp'/'png'(webp/png 按目标语义请求,
 *   实际落盘 .jpg 并在 result.format 如实返回 'jpg');显式 'svg' 抛 MINIMAX_TASK_INVALID。
 * - 尺寸:width/height 直传(官方要求 512–2048、8 的倍数);越界抛 MINIMAX_TASK_INVALID,绝不发起请求。
 * - 透明底:接口无透明能力。transparent=true 时自动在提示词尾部追加
 *   「纯色奶油白背景、无阴影、无环境元素」指令,配合前端 alphaCutout 抠图实现透明呈现。
 * - 人物锚定:referenceAssetPaths 读本地文件转 data URL 进 subject_reference
 *   (官方 character 参考;PNG/JPEG 可用，WebP 尚需转换，单文件 >10MB 或读失败明确失败)。
 * - 幂等:与 kimi-image.mjs 同口径,落 kimi_calls(provider='minimax'),
 *   同 inputHash 已成功且文件在盘 → 复用不再计费。
 * - 诚实失败:无 Key → MINIMAX_UNAVAILABLE;限流(HTTP 429 / base_resp 1002) → MINIMAX_RATE_LIMIT;
 *   输出非法 → MINIMAX_BAD_OUTPUT;Key 一律脱敏,绝不进入错误消息/日志。
 * - Key 来源:env MINIMAX_API_KEY → 配置中心 minimax.apiKey(admin_config 加密存储);
 *   本模块不接受调用方传入的 Key。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { getEffectiveValue, getSecretValue } from './config-center.mjs'
import { assertAiNotPaused, recordKimiCall, redactKimiText } from './kimi.mjs'
import { assertImageTask, kimiImageAssetPath, resolveKimiImageMediaDir } from './kimi-image.mjs'

export const MINIMAX_IMAGE_PROVIDER_ID = 'minimax'
export const MINIMAX_IMAGE_ENDPOINT_PATH = '/v1/image_generation'
export const MINIMAX_IMAGE_DEFAULT_MODEL = 'image-01-live'
export const MINIMAX_IMAGE_DEFAULT_BASE_URL = 'https://api.minimaxi.com'
export const MINIMAX_IMAGE_MAX_RASTER_BYTES = 12 * 1024 * 1024
export const MINIMAX_IMAGE_MAX_REFERENCE_BYTES = 10 * 1024 * 1024
export const MINIMAX_IMAGE_MAX_PROMPT_CHARS = 1500
export const MINIMAX_IMAGE_MIN_DIMENSION = 512
export const MINIMAX_IMAGE_MAX_DIMENSION = 2048
const MAX_DECODED_PIXELS = MINIMAX_IMAGE_MAX_DIMENSION ** 2
const DAILY_CARD_WIDTH = 1152
const DAILY_CARD_HEIGHT = 2048
const DAILY_CARD_SOURCE_MAX_DIMENSION = 4096
const DAILY_CARD_SOURCE_MAX_PIXELS = 16_000_000
const DAILY_CARD_SOURCE_ASPECT_TOLERANCE = 0.01
export const MINIMAX_IMAGE_TIMEOUT_MS = 120000

/** transparent=true 时追加的背景指令:为前端均匀背景抠图服务(纯色、无阴影、无杂物)。 */
export const MINIMAX_CUTOUT_BACKGROUND_DIRECTIVE =
  'Background: isolated single subject on a completely uniform solid cream-white background (#FDF8EE), flat even lighting, absolutely no shadow, no gradient, no scenery, no background elements.'

/** 结构化错误:code ∈ MINIMAX_TASK_INVALID / MINIMAX_UNAVAILABLE / MINIMAX_RATE_LIMIT / MINIMAX_BAD_OUTPUT / ASSET_TOO_LARGE。 */
export class MinimaxImageError extends Error {
  constructor(code, message, details = null) {
    super(message)
    this.name = 'MinimaxImageError'
    this.code = code
    /* Diagnostic metadata is deliberately kept out of the message: callers may
       persist/display messages, whereas this contains only a pre-scrubbed shape. */
    this.details = details
  }
}

/**
 * A provider can return HTTP 200/base_resp=0 without an image during a partial
 * upstream outage.  Capture only the JSON *shape* for diagnosis: never values,
 * URLs, image/base64 payloads, request data, or credentials.
 */
export function minimaxResponseShape(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'root:not-object'
  const keys = (object) => {
    const all = Object.keys(object).sort()
    return `${all.slice(0, 16).join(',') || '-'}${all.length > 16 ? ',…' : ''}`
  }
  const data = value.data
  const baseResp = value.base_resp
  const imageBase64 = data && typeof data === 'object' && !Array.isArray(data) ? data.image_base64 : undefined
  return [
    `root:{${keys(value)}}`,
    `data:${data && typeof data === 'object' && !Array.isArray(data) ? `{${keys(data)}}` : typeof data}`,
    `image_base64:${Array.isArray(imageBase64) ? `array(${imageBase64.length})` : typeof imageBase64}`,
    `base_resp:${baseResp && typeof baseResp === 'object' && !Array.isArray(baseResp) ? `{${keys(baseResp)}}` : typeof baseResp}`,
  ].join(';')
}

function assertMinimaxQuota(db, userId, env = process.env) {
  if (!db || !userId) return
  let limit = 50
  try { limit = Number(getEffectiveValue(db, 'ai.dailyMaxTasks', env)) || limit } catch { /* default */ }
  const dayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
  const count = db.prepare('SELECT COUNT(*) AS n FROM kimi_calls WHERE user_id = ? AND created_at >= ?')
    .get(userId, dayStart)?.n ?? 0
  if (count >= limit) throw new MinimaxImageError('QUOTA_EXCEEDED', '今日 AI 素材生成额度已达上限，请明天再试')
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** MiniMax 配置:env 优先 → 配置中心(密钥走 admin_config 加密存储);db 缺省时只看 env。 */
export function minimaxImageConfig(env = process.env, db = null) {
  let apiKey = String(env.MINIMAX_API_KEY ?? '').trim()
  if (!apiKey && db) {
    try { apiKey = getSecretValue(db, 'minimax.apiKey', env) ?? '' } catch { apiKey = '' }
  }
  const fromCenter = (key) => {
    if (!db) return undefined
    try { return getEffectiveValue(db, key, env) } catch { return undefined }
  }
  /* Empty .env entries are common in local/dev deployments. Treat them as
     unset, matching config-center's env precedence, instead of sending an
     empty URL/model to the upstream client. */
  const envBaseUrl = String(env.MINIMAX_BASE_URL ?? '').trim()
  const envModel = String(env.MINIMAX_IMAGE_MODEL ?? '').trim()
  return {
    apiKey: apiKey ?? '',
    baseUrl: String(envBaseUrl || fromCenter('minimax.baseUrl') || MINIMAX_IMAGE_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: String(envModel || fromCenter('minimax.imageModel') || MINIMAX_IMAGE_DEFAULT_MODEL),
  }
}

/** 提示词长度保护:官方上限 1500 字符。超限时保留头部(主体描述)与尾部(禁令/背景指令),截掉中段。 */
export function clampMinimaxPrompt(prompt) {
  const text = String(prompt)
  if (text.length <= MINIMAX_IMAGE_MAX_PROMPT_CHARS) return text
  const head = text.slice(0, 1000)
  const tail = text.slice(-480)
  return `${head}\n…\n${tail}`
}

/** 根据真实文件头识别格式与像素尺寸；上游声明和请求扩展名均不可信。 */
export function detectRasterMetadata(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) {
    throw new MinimaxImageError('MINIMAX_BAD_OUTPUT', 'MiniMax 返回的图片数据不可识别')
  }
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (bytes.subarray(0, 8).equals(pngSignature) && bytes.subarray(12, 16).toString('ascii') === 'IHDR') {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { format: 'png', mimeType: 'image/png', width, height }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue }
      const marker = bytes[offset + 1]
      if (marker === 0xd9 || marker === 0xda) break
      if (offset + 4 > bytes.length) break
      const size = bytes.readUInt16BE(offset + 2)
      if (size < 2 || offset + 2 + size > bytes.length) break
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        const height = bytes.readUInt16BE(offset + 5)
        const width = bytes.readUInt16BE(offset + 7)
        if (width > 0 && height > 0) return { format: 'jpg', mimeType: 'image/jpeg', width, height }
      }
      offset += 2 + size
    }
  }
  throw new MinimaxImageError('MINIMAX_BAD_OUTPUT', 'MiniMax 返回的图片不是有效的 JPEG 或 PNG')
}

/** File headers are only a preflight: fully decode before success or cache reuse. */
function validateRasterBitmap(bytes, { allowDailyCardSource = false } = {}) {
  if (bytes.length > MINIMAX_IMAGE_MAX_RASTER_BYTES) throw new MinimaxImageError('ASSET_TOO_LARGE', '图片超过大小上限')
  const metadata = detectRasterMetadata(bytes)
  const { width, height, format } = metadata
  const maxDimension = allowDailyCardSource ? DAILY_CARD_SOURCE_MAX_DIMENSION : MINIMAX_IMAGE_MAX_DIMENSION
  const maxPixels = allowDailyCardSource ? DAILY_CARD_SOURCE_MAX_PIXELS : MAX_DECODED_PIXELS
  if (width > maxDimension || height > maxDimension || width * height > maxPixels) {
    throw new MinimaxImageError('ASSET_TOO_LARGE', '图片像素尺寸超过解码上限')
  }
  try {
    if (format === 'png') {
      // ponytail: bound zlib before pngjs, whose interlaced sync path has no
      // inflate limit. Chunk framing is not our decoder; pngjs checks CRC/pixels.
      const data = []
      for (let offset = 8; offset < bytes.length;) {
        if (offset + 12 > bytes.length) throw new Error('truncated PNG chunk')
        const length = bytes.readUInt32BE(offset)
        const type = bytes.toString('ascii', offset + 4, offset + 8)
        if (offset + length + 12 > bytes.length) throw new Error('truncated PNG data')
        if (type === 'IHDR' && (offset !== 8 || length !== 13)) throw new Error('invalid PNG header')
        if (type === 'IDAT') data.push(bytes.subarray(offset + 8, offset + 8 + length))
        offset += length + 12
      }
      // At most 16-bit RGBA plus all seven interlace passes' scanline markers.
      inflateSync(Buffer.concat(data), { maxOutputLength: width * height * 8 + (width + height) * 8 + 1024 })
    } else if (bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
      throw new Error('truncated JPEG')
    }
    const decoded = format === 'png'
      ? PNG.sync.read(bytes, { checkCRC: true })
      : jpeg.decode(bytes, { tolerantDecoding: false, maxResolutionInMP: maxPixels / 1e6, maxMemoryUsageInMB: 128 })
    if (decoded.width !== width || decoded.height !== height || decoded.data.length !== width * height * 4) {
      throw new Error('decoded pixels do not match header')
    }
  } catch {
    throw new MinimaxImageError('MINIMAX_BAD_OUTPUT', 'MiniMax 返回的图片无法完整解码，请重新生成')
  }
  return metadata
}

/** 参考图读盘一次；请求与指纹使用同一份字节，失败由调用方明确拒绝。 */
/**
 * Reference bytes are untrusted media.  Resolve inside MEDIA_DIR first, then
 * sniff the actual file header; the filename extension is only a path label
 * and must never decide the MIME sent to MiniMax.
 */
function readMinimaxReference(mediaRoot, relativePath, { allowWebp = false } = {}) {
  try {
    const root = path.resolve(String(mediaRoot))
    const text = String(relativePath)
    if (!text || path.isAbsolute(text) || text.split(/[\\/]/).includes('..')) return null
    const fullPath = path.resolve(root, text)
    const relative = path.relative(root, fullPath)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
    const realRoot = fs.realpathSync(root)
    const realPath = fs.realpathSync(fullPath)
    const realRelative = path.relative(realRoot, realPath)
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null
    const stat = fs.statSync(fullPath)
    if (!stat.isFile() || stat.size === 0 || stat.size > MINIMAX_IMAGE_MAX_REFERENCE_BYTES) return null
    const bytes = fs.readFileSync(fullPath)
    let mime = null
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      mime = 'image/png'
    } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      mime = 'image/jpeg'
    } else if (allowWebp && bytes.length >= 12
      && bytes.toString('latin1', 0, 4) === 'RIFF'
      && bytes.toString('latin1', 8, 12) === 'WEBP') {
      /* Built-in skin anchors retain their reviewed WebP bytes. The normal
         reference path stays PNG/JPEG-only, so unsupported user WebP files
         still fail honestly in the provider tests and production. */
      mime = 'image/webp'
    }
    if (!mime) return null
    return { dataUrl: `data:${mime};base64,${bytes.toString('base64')}`, contentHash: sha256(bytes) }
  } catch {
    return null
  }
}

/** 与 kimi-image.mjs 同口径的幂等预查,provider='minimax'。 */
function findReusableMinimaxCall(db, userId, inputHash) {
  if (!db) return null
  try {
    return db.prepare(`SELECT model_version, prompt_hash FROM kimi_calls
      WHERE provider = 'minimax' AND user_id = ? AND input_hash = ? AND status = 'succeeded'
      ORDER BY created_at DESC LIMIT 1`).get(userId, inputHash) ?? null
  } catch {
    return null
  }
}

function writeAssetFile(mediaRoot, relativePath, content) {
  const text = assertSafeAssetRelativePath(mediaRoot, relativePath)
  const fullPath = path.resolve(String(mediaRoot), text)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  fs.writeFileSync(fullPath, content)
  return relativePath
}

function assertSafeAssetRelativePath(mediaRoot, relativePath) {
  const root = path.resolve(String(mediaRoot))
  const text = String(relativePath)
  /* A fresh deployment may point MEDIA_DIR at a directory that has not been
     created yet.  Create only the configured media root before resolving
     realpaths; nested output directories are still created by writeAssetFile. */
  try {
    fs.mkdirSync(root, { recursive: true })
  } catch {
    throw new MinimaxImageError('MINIMAX_TASK_INVALID', '生成素材目录不可用')
  }
  const fullPath = path.resolve(root, text)
  const relative = path.relative(root, fullPath)
  if (!text || path.isAbsolute(text) || text.split(/[\\/]/).includes('..')
    || !relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new MinimaxImageError('MINIMAX_TASK_INVALID', '生成素材路径不合法')
  }
  let ancestor = path.dirname(fullPath)
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor)
    if (parent === ancestor) throw new MinimaxImageError('MINIMAX_TASK_INVALID', '生成素材路径不合法')
    ancestor = parent
  }
  const realRoot = fs.realpathSync(root)
  const realAncestor = fs.realpathSync(ancestor)
  const realRelative = path.relative(realRoot, realAncestor)
  if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new MinimaxImageError('MINIMAX_TASK_INVALID', '生成素材路径不合法')
  }
  return text
}

/** 位图 inputHash:同一(模型/提示词/尺寸/透明/参考图/种子)视为同一输入。 */
function minimaxInputHash({ model, prompt, width, height, transparent, referenceAssetPaths, seed, referenceContentHash }) {
  return sha256(JSON.stringify({ provider: 'minimax', model, prompt, width, height, transparent, referenceAssetPaths, seed,
    ...(referenceContentHash ? { referenceContentHash } : {}),
  }))
}

function assertDimensions(width, height) {
  for (const [name, value] of [['width', width], ['height', height]]) {
    if (!Number.isInteger(value) || value < MINIMAX_IMAGE_MIN_DIMENSION || value > MINIMAX_IMAGE_MAX_DIMENSION || value % 8 !== 0) {
      throw new MinimaxImageError('MINIMAX_TASK_INVALID', `${name}=${String(value)} 不合法(MiniMax 要求 ${MINIMAX_IMAGE_MIN_DIMENSION}-${MINIMAX_IMAGE_MAX_DIMENSION} 且为 8 的倍数)`)
    }
  }
}

/** image-01-live accepts a ratio instead of width/height. Keep the caller's
 * pixel contract for validation/storage, then translate it at the provider
 * boundary. */
function imageLiveAspectRatio(width, height) {
  const ratio = width / height
  const candidates = [
    ['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4],
    ['16:9', 16 / 9], ['9:16', 9 / 16], ['3:2', 3 / 2], ['2:3', 2 / 3],
  ]
  return candidates.reduce((best, item) => Math.abs(item[1] - ratio) < Math.abs(best[1] - ratio) ? item : best)[0]
}

function isDailyCardRequest(task, width, height) {
  return task?.kind === 'daily-knowledge-card' && width === DAILY_CARD_WIDTH && height === DAILY_CARD_HEIGHT
}

function isDailyCardSource(metadata, task, width, height) {
  if (!isDailyCardRequest(task, width, height)) return false
  return Math.abs(metadata.width * 16 - metadata.height * 9) / (metadata.height * 9) <= DAILY_CARD_SOURCE_ASPECT_TOLERANCE
}

/** The provider may choose a different resolution, but cannot change the
 * requested composition. Live outputs use a 16px grid; bound its observed
 * ratio quantization to 0.5%. Other outputs allow one pixel in either axis. */
function assertReturnedAspectRatio(metadata, width, height, model, task) {
  // Daily cards retain the raw, bounded 9:16 provider source privately and
  // normalize it to the exact public 1152x2048 contract before QC/composite.
  if (isDailyCardSource(metadata, task, width, height)) return
  // Test doubles and future providers may report an opaque version string; the
  // production contracts are defined for the two supported MiniMax models.
  if (model !== 'image-01-live' && model !== 'image-01') return
  const [ratioWidth, ratioHeight] = model === 'image-01-live'
    ? imageLiveAspectRatio(width, height).split(':').map(Number)
    : [width, height]
  const roundingError = Math.abs(metadata.width * ratioHeight - metadata.height * ratioWidth)
  const liveQuantization = model === 'image-01-live'
    && metadata.width % 16 === 0 && metadata.height % 16 === 0
    && roundingError / (metadata.height * ratioWidth) <= 0.005
  if (roundingError > Math.max(ratioWidth, ratioHeight) && !liveQuantization) {
    throw new MinimaxImageError(
      'MINIMAX_BAD_OUTPUT',
      `MiniMax 返回图片宽高比不符（收到 ${metadata.width}×${metadata.height}，要求 ${ratioWidth}:${ratioHeight}），不会拉伸使用`,
    )
  }
}

async function requestMinimaxImage({ config, prompt, width, height, seed, subjectReference, fetchImpl, timeoutMs }) {
  const doFetch = fetchImpl ?? globalThis.fetch
  let response
  try {
    response = await doFetch(`${config.baseUrl}${MINIMAX_IMAGE_ENDPOINT_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
      ...(fetchImpl ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
      body: JSON.stringify({
        model: config.model,
        prompt,
        ...(config.model === 'image-01-live'
          ? { aspect_ratio: imageLiveAspectRatio(width, height) }
          : { width, height }),
        response_format: 'base64',
        n: 1,
        prompt_optimizer: false,
        seed,
        ...(subjectReference ? { subject_reference: [{ type: 'character', image_file: subjectReference }] } : {}),
      }),
    })
  } catch (cause) {
    throw new MinimaxImageError('MINIMAX_UNAVAILABLE', `MiniMax 网络请求失败: ${redactKimiText(cause?.message, config.apiKey)}`)
  }

  const rawText = await response.text().catch(() => '')
  if (!response.ok) {
    const detail = redactKimiText(rawText, config.apiKey)
    const code = response.status === 429 ? 'MINIMAX_RATE_LIMIT' : 'MINIMAX_UNAVAILABLE'
    const message = code === 'MINIMAX_RATE_LIMIT'
      ? 'MiniMax 请求被限流，请稍后重试'
      : `MiniMax 服务暂时不可用(HTTP ${response.status})`
    throw new MinimaxImageError(code, detail ? `${message}: ${detail}` : message)
  }

  let data
  try {
    data = JSON.parse(rawText)
  } catch {
    throw new MinimaxImageError('MINIMAX_BAD_OUTPUT', 'MiniMax 响应不是合法 JSON')
  }
  const baseResp = data?.base_resp
  if (baseResp && typeof baseResp.status_code === 'number' && baseResp.status_code !== 0) {
    const detail = redactKimiText(baseResp.status_msg, config.apiKey)
    const code = baseResp.status_code === 1002 || baseResp.status_code === 1039 ? 'MINIMAX_RATE_LIMIT' : 'MINIMAX_UNAVAILABLE'
    throw new MinimaxImageError(code, `MiniMax 返回错误(${baseResp.status_code}): ${detail || '未知错误'}`)
  }
  const b64 = data?.data?.image_base64?.[0]
  if (typeof b64 !== 'string' || b64.length === 0) {
    throw new MinimaxImageError(
      'MINIMAX_BAD_OUTPUT',
      `MiniMax 响应缺少图片数据（响应结构:${minimaxResponseShape(data)}）`,
      { responseShape: minimaxResponseShape(data) },
    )
  }
  const bytes = Buffer.from(b64, 'base64')
  if (bytes.length === 0) throw new MinimaxImageError('MINIMAX_BAD_OUTPUT', 'MiniMax 图片数据为空')
  if (bytes.length > MINIMAX_IMAGE_MAX_RASTER_BYTES) throw new MinimaxImageError('ASSET_TOO_LARGE', '图片超过大小上限')
  const modelVersion = typeof data?.model === 'string' ? data.model : config.model
  return { bytes, modelVersion }
}

/**
 * 建立 MiniMax 图片 provider(与 KimiImageProvider 同契约)。
 * options:db / env / fetchImpl / mediaDir / imageModel(显式覆盖) / timeoutMs。
 */
export function createMinimaxImageProvider(options = {}) {
  const {
    db = null,
    env = process.env,
    fetchImpl,
    mediaDir,
    imageModel,
    timeoutMs = MINIMAX_IMAGE_TIMEOUT_MS,
  } = options
  let lastModelVersion = null

  async function generate(input = {}) {
    let task
    try {
      task = assertImageTask(input.task)
    } catch (error) {
      /* assertImageTask 抛 KimiImageError(KIMI_TASK_INVALID);归一为本供应商错误类型 */
      throw new MinimaxImageError('MINIMAX_TASK_INVALID', error?.message ?? '生成任务元数据不完整')
    }
    if (typeof input.prompt !== 'string' || input.prompt.trim() === '') {
      throw new MinimaxImageError('MINIMAX_TASK_INVALID', '生成任务缺少 prompt')
    }
    const requestedFormat = String(input.format ?? 'jpg').toLowerCase()
    if (requestedFormat === 'svg') {
      throw new MinimaxImageError('MINIMAX_TASK_INVALID', 'MiniMax 不支持 svg 输出（svg 请求请走 Kimi 遗留管线）')
    }
    /* 原生输出恒为 JPEG:webp/png 只是目标语义,落盘 .jpg,result.format 如实返回 'jpg' */
    const format = 'jpg'
    const width = Number(input.width)
    const height = Number(input.height)
    assertDimensions(width, height)
    const transparent = Boolean(input.transparent)
    const referenceAssetPaths = Array.isArray(input.referenceAssetPaths) ? input.referenceAssetPaths.map(String) : []
    // subject_reference currently carries one character image. Reject a multi-image
    // request instead of silently selecting the first image and mislabeling the
    // remaining cast as that character. Multi-character composites need an explicit
    // layer-composition pipeline before they can be sent here.
    if (referenceAssetPaths.length > 1) {
      throw new MinimaxImageError('MINIMAX_TASK_INVALID', 'MiniMax 当前每次只支持一个角色参考素材，请按角色分层生成')
    }
    const config = minimaxImageConfig(env, db)
    const model = imageModel ? String(imageModel) : config.model
    const mediaRoot = resolveKimiImageMediaDir(mediaDir, env)
    const prompt = clampMinimaxPrompt(
      transparent ? `${input.prompt}\n${MINIMAX_CUTOUT_BACKGROUND_DIRECTIVE}` : String(input.prompt),
    )
    const promptHash = sha256(prompt)
    const seed = input.seed ?? (parseInt(sha256(`${task.idempotencyKey}:${promptHash}`).slice(0, 8), 16) >>> 0)
    // Validate before cache reuse, and freeze the exact reference bytes sent by this request.
    const reference = referenceAssetPaths.length > 0
      ? readMinimaxReference(mediaRoot, referenceAssetPaths[0], {
        allowWebp: task.kind === 'skin' && referenceAssetPaths[0].startsWith('builtins/characters/'),
      })
      : null
    if (referenceAssetPaths.length > 0 && !reference) {
      const error = new MinimaxImageError('REFERENCE_ASSET_UNAVAILABLE', '已批准的角色参考素材缺失或不可读取，请恢复素材后重试')
      if (db) recordKimiCall(db, {
        provider: MINIMAX_IMAGE_PROVIDER_ID,
        userId: task.userId, assetId: input.assetId, model, promptHash,
        inputHash: minimaxInputHash({ model, prompt, width, height, transparent, referenceAssetPaths, seed, referenceContentHash: 'unavailable' }),
        status: 'failed', errorCode: error.code, errorMessage: error.message,
      })
      throw error
    }
    const subjectReference = reference?.dataUrl ?? null
    const inputHash = minimaxInputHash({ model, prompt, width, height, transparent, referenceAssetPaths, seed, referenceContentHash: reference?.contentHash })
    const baseRelativePath = assertSafeAssetRelativePath(
      mediaRoot,
      input.assetRelativePath ?? kimiImageAssetPath(task, format, promptHash),
    )
    // Keep prior generated assets immutable if a reference changes in place.
    // A -> B -> A must return A's file, not B's pixels at the same output path.
    const baseExtension = path.extname(baseRelativePath)
    const requestedRelativePath = reference
      ? `${baseRelativePath.slice(0, baseExtension ? -baseExtension.length : undefined)}-ref-${inputHash.slice(0, 16)}${baseExtension}`
      : baseRelativePath

    // 幂等预查:同输入已成功且文件在盘 → 复用,不再调用上游、不再计费
    const reusable = findReusableMinimaxCall(db, task.userId, inputHash)
    const cachedJpgPath = path.extname(requestedRelativePath)
      ? `${requestedRelativePath.slice(0, -path.extname(requestedRelativePath).length)}.jpg`
      : `${requestedRelativePath}.jpg`
    const cachedPngPath = path.extname(requestedRelativePath)
      ? `${requestedRelativePath.slice(0, -path.extname(requestedRelativePath).length)}.png`
      : `${requestedRelativePath}.png`
    const cachedPath = [cachedJpgPath, cachedPngPath].find((candidate) => fs.existsSync(path.join(mediaRoot, candidate)))
    if (reusable && cachedPath) {
      const metadata = validateRasterBitmap(fs.readFileSync(path.join(mediaRoot, cachedPath)), {
        allowDailyCardSource: isDailyCardRequest(task, width, height),
      })
      assertReturnedAspectRatio(metadata, width, height, model, task)
      lastModelVersion = reusable.model_version ?? model
      return { assetPath: cachedPath, modelVersion: lastModelVersion, promptHash, inputHash, ...metadata, cached: true }
    }

    try {
      assertAiNotPaused(db ?? null, env)
    } catch (error) {
      throw new MinimaxImageError(error?.code ?? 'KIMI_PAUSED', error?.message ?? 'AI 消费已暂停')
    }
    assertMinimaxQuota(db, task.userId, env)
    if (!config.apiKey) {
      const error = new MinimaxImageError('MINIMAX_UNAVAILABLE', 'MiniMax 服务未配置密钥，图片生成暂不可用')
      if (db) {
        recordKimiCall(db, {
          provider: MINIMAX_IMAGE_PROVIDER_ID,
          userId: task.userId, assetId: input.assetId, model, promptHash, inputHash,
          status: 'failed', errorCode: error.code, errorMessage: error.message,
        })
      }
      throw error
    }

    try {
      const { bytes, modelVersion } = await requestMinimaxImage({
        config: { ...config, model }, prompt, width, height, seed, subjectReference, fetchImpl, timeoutMs,
      })
      // Check the provider's declared raster geometry before decoding. This
      // keeps a wrong-ratio oversized response an honest bad-output failure;
      // the daily-card exception still proceeds to bounded normalization.
      const headerMetadata = detectRasterMetadata(bytes)
      assertReturnedAspectRatio(headerMetadata, width, height, modelVersion ?? model, task)
      const metadata = validateRasterBitmap(bytes, {
        allowDailyCardSource: isDailyCardRequest(task, width, height),
      })
      // Validate against the model that actually produced the response. This
      // keeps image-01-live's ratio contract strict while allowing injected or
      // future model versions to return their own verified raster dimensions.
      assertReturnedAspectRatio(metadata, width, height, modelVersion ?? model, task)
      const ext = path.extname(requestedRelativePath)
      const relativePath = ext
        ? `${requestedRelativePath.slice(0, -ext.length)}.${metadata.format}`
        : `${requestedRelativePath}.${metadata.format}`
      writeAssetFile(mediaRoot, relativePath, bytes)
      if (db) {
        recordKimiCall(db, {
          provider: MINIMAX_IMAGE_PROVIDER_ID,
          userId: task.userId, assetId: input.assetId, model, modelVersion, promptHash, inputHash,
          status: 'succeeded',
        })
      }
      lastModelVersion = modelVersion
      return { assetPath: relativePath, modelVersion, promptHash, inputHash, ...metadata, cached: false }
    } catch (error) {
      const normalized = error instanceof MinimaxImageError
        ? error
        : new MinimaxImageError(error?.code ?? 'MINIMAX_UNAVAILABLE', redactKimiText(error?.message, config.apiKey))
      if (db) {
        recordKimiCall(db, {
          provider: MINIMAX_IMAGE_PROVIDER_ID,
          userId: task.userId, assetId: input.assetId, model, promptHash, inputHash,
          status: 'failed', errorCode: normalized.code, errorMessage: normalized.message,
        })
      }
      throw normalized
    }
  }

  return {
    id: MINIMAX_IMAGE_PROVIDER_ID,
    get modelVersion() {
      return lastModelVersion ?? (imageModel ? String(imageModel) : minimaxImageConfig(env, db).model)
    },
    generate,
  }
}
