/**
 * Kimi 图片统一层(计划 §16「Kimi 图片统一接口」/ §17 P1)。
 *
 * - 首选图片供应商:provider id 恒为 'kimi'。2026-09-17 起经用户授权新增 MiniMax 降级供应商
 *   (server/minimax-image.mjs),由 server/image-provider.mjs 链式编排:Kimi 不可用/限流时
 *   自动降级,本模块自身不感知降级逻辑。
 * - createKimiImageProvider(options).generate({ task, prompt, referenceAssetPaths, width, height,
 *   format, transparent }) → { assetPath, modelVersion, promptHash, inputHash, width, height, format, cached }。
 * - format 'png'/'webp':Kimi 图片接口(POST {baseUrl}/v1/images/generations,base64 返回);
 *   端点与模型可用 MOONSHOT_IMAGE_BASE_URL / MOONSHOT_IMAGE_MODEL 覆盖(部署可配置)。
 *   位图方案下这是默认与主路径(生成队列按 kind 下发 webp;jpg 目标由调用方归一为 webp 不透明,
 *   本模块不实现 jpeg 编码——接口 b64_json 只出 png/webp 字节流)。
 * - format 'svg':遗留兼容输出(callKimiJson → validateSceneSpec → renderSceneSpecSvg
 *   → sanitizeSvg → 大小校验),仅保留给显式要求 svg 的直接调用方(如历史海报管线);
 *   SceneSpec JSON schema 只随该路径使用,不再是任何路径的默认。
 * - 任务元数据:userId/worldId/generationVersion/kind/variant/idempotencyKey 必填;
 *   characterId 传入时 characterVersion 必填(角色快照一致性)。缺任一项抛 KIMI_TASK_INVALID,
 *   绝不发起上游请求。
 * - 幂等:同一 inputHash 已有 succeeded 记录且素材文件仍在盘 → 直接复用(cached: true),
 *   不再调用上游、不再落 kimi_calls,同一生成任务重试不重复计费;失败记录无 usage 不计费。
 * - 诚实失败:无 Key → KIMI_UNAVAILABLE(明确 unavailable,不伪造成功);限流 → KIMI_RATE_LIMIT;
 *   输出非法 → KIMI_BAD_OUTPUT;Key 经 redactKimiText 脱敏,绝不进入错误消息/日志。
 * - Key 只在服务端读取(kimi.mjs kimiConfig);本模块不接受调用方传入的 Key。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getEffectiveValue } from './config-center.mjs'
import {
  KimiError,
  assertAiNotPaused,
  callKimiJson,
  kimiConfig,
  kimiJsonInputHash,
  recordKimiCall,
  redactKimiText,
} from './kimi.mjs'

export const KIMI_IMAGE_PROVIDER_ID = 'kimi'
export const KIMI_IMAGE_FORMATS = ['png', 'webp', 'svg']
/** SVG 上限与 generation.mjs 历史 MAX_SVG_BYTES 同值(那里改为 re-export 本常量)。 */
export const KIMI_IMAGE_MAX_SVG_BYTES = 512 * 1024
export const KIMI_IMAGE_MAX_RASTER_BYTES = 8 * 1024 * 1024
export const KIMI_IMAGE_DEFAULT_MODEL = 'kimi-image-v1'
export const KIMI_IMAGE_ENDPOINT_PATH = '/v1/images/generations'

/** 计划 §3.2 SceneSpec 的 JSON Schema(svg 兼容输出随请求发给 Kimi 做结构化输出)。
 *  enum/maxLength 与 scenespec.mjs 校验口径一致:让上游结构化输出在生成期就被约束,
 *  避免模型自由发挥描述性长句导致 KIMI_BAD_OUTPUT(真实 Key 下曾 100% 校验失败)。 */
export const SCENE_SPEC_JSON_SCHEMA = {
  type: 'object',
  required: ['style', 'palette', 'character', 'pose', 'props', 'background', 'promptVersion'],
  properties: {
    style: { type: 'string', maxLength: 40 },
    palette: { type: 'array', items: { type: 'string', pattern: '^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$' } },
    character: {
      type: 'object',
      required: ['name', 'species', 'bodyShape', 'face', 'hair', 'clothing', 'guitar'],
      properties: {
        name: { type: 'string', maxLength: 40 },
        species: { type: 'string', maxLength: 30 },
        bodyShape: { type: 'string', enum: ['humanoid', 'animal', 'cloud', 'round'] },
        face: { type: 'string', maxLength: 80 },
        hair: { type: 'string', maxLength: 60 },
        clothing: { type: 'string', maxLength: 60 },
        guitar: { type: 'string', maxLength: 80 },
      },
    },
    pose: { type: 'string', enum: ['idle', 'playing', 'happy', 'surprised', 'celebrate', 'sad'] },
    props: { type: 'array', items: { type: 'string', maxLength: 40 } },
    background: { type: 'string', maxLength: 60 },
    promptVersion: { type: 'string', maxLength: 40 },
  },
}

/** 结构化错误:code ∈ KIMI_TASK_INVALID / KIMI_UNAVAILABLE / KIMI_RATE_LIMIT / KIMI_BAD_OUTPUT / SVG_UNSAFE / ASSET_TOO_LARGE / PIPELINE_UNAVAILABLE / KIMI_PAUSED。 */
export class KimiImageError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'KimiImageError'
    this.code = code
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function safeSegment(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '-')
}

/** 与 generation.mjs resolveMediaDir 同口径;单独实现避免 generation ↔ kimi-image 循环依赖。 */
export function resolveKimiImageMediaDir(mediaDir, env = process.env) {
  return mediaDir ?? env.MEDIA_DIR ?? path.resolve(process.cwd(), 'media')
}

/* ── 任务元数据(计划 §16:所有生成任务必须携带的字段) ── */

const REQUIRED_TASK_FIELDS = ['userId', 'worldId', 'generationVersion', 'kind', 'variant', 'idempotencyKey']

/**
 * 校验生成任务元数据完整性;缺字段抛 KIMI_TASK_INVALID。
 * characterId 存在时 characterVersion 必填——角色素材必须锚定角色版本,历史内容才不被新角色覆盖。
 */
export function assertImageTask(task) {
  const t = task ?? {}
  for (const field of REQUIRED_TASK_FIELDS) {
    if (typeof t[field] !== 'string' || t[field].trim() === '') {
      throw new KimiImageError('KIMI_TASK_INVALID', `生成任务缺少 ${field}，无法提交`)
    }
  }
  if (t.characterId != null && (typeof t.characterVersion !== 'string' || t.characterVersion.trim() === '')) {
    throw new KimiImageError('KIMI_TASK_INVALID', '角色素材任务必须带 characterVersion（角色快照一致性）')
  }
  return t
}

/**
 * 默认素材相对路径:userId/worldId 分目录(账号隔离),带 promptHash 短码——
 * 提示词或角色版本变化时产出新文件,历史素材不被覆盖。队列等调用方可传 assetRelativePath 覆盖。
 */
export function kimiImageAssetPath(task, format, promptHash) {
  return `${safeSegment(task.userId)}/${safeSegment(task.worldId)}/${safeSegment(task.kind)}-${safeSegment(task.variant)}-${String(promptHash).slice(0, 12)}.${format}`
}

/* ── 幂等预查:同一输入已成功且文件在盘 → 复用,不再计费 ── */

function findReusableCall(db, userId, inputHash) {
  if (!db) return null
  try {
    return db.prepare(`SELECT model_version, prompt_hash FROM kimi_calls
      WHERE provider = 'kimi' AND user_id = ? AND input_hash = ? AND status = 'succeeded'
      ORDER BY created_at DESC LIMIT 1`).get(userId, inputHash) ?? null
  } catch {
    /* 极小化 schema(无 kimi_calls 表)的调用方不享受幂等预查,但不阻塞生成 */
    return null
  }
}

/* ── SceneSpec→SVG 兼容管线(惰性加载,可注入) ── */

async function loadImagePipeline(deps = {}) {
  const scenespec = deps.validateSceneSpec ? deps : await import('./scenespec.mjs')
  const sanitize = deps.sanitizeSvg ? deps : await import('./svg-sanitize.mjs')
  const { validateSceneSpec, renderSceneSpecSvg } = scenespec
  const { sanitizeSvg } = sanitize
  if (typeof validateSceneSpec !== 'function' || typeof renderSceneSpecSvg !== 'function' || typeof sanitizeSvg !== 'function') {
    throw new KimiImageError('PIPELINE_UNAVAILABLE', 'SceneSpec/SVG 管线模块尚未就绪')
  }
  return { validateSceneSpec, renderSceneSpecSvg, sanitizeSvg }
}

/* ── 位图路径(png/webp):Kimi 图片接口,base64 返回 ── */

function imageModelOf(env, db, override) {
  if (override) return String(override)
  if (env.MOONSHOT_IMAGE_MODEL) return String(env.MOONSHOT_IMAGE_MODEL)
  if (db) {
    try {
      const value = getEffectiveValue(db, 'kimi.imageModel', env)
      if (value) return String(value)
    } catch { /* 配置缺失回落默认模型 */ }
  }
  return KIMI_IMAGE_DEFAULT_MODEL
}

function imageBaseUrlOf(config, env) {
  return String(env.MOONSHOT_IMAGE_BASE_URL ?? config.baseUrl).replace(/\/+$/, '')
}

/** 位图 inputHash:同一(模型/提示词/尺寸/格式/透明/参考图)视为同一输入。 */
function rasterInputHash({ model, prompt, width, height, format, transparent, referenceAssetPaths }) {
  return sha256(JSON.stringify({ model, prompt: String(prompt), width, height, format, transparent, referenceAssetPaths }))
}

async function requestKimiRasterImage({ config, imageModel, prompt, width, height, transparent, referenceAssetPaths, fetchImpl, env }) {
  const doFetch = fetchImpl ?? globalThis.fetch
  let response
  try {
    response = await doFetch(`${imageBaseUrlOf(config, env)}${KIMI_IMAGE_ENDPOINT_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
      /* 注入 fetch 的测试不带超时信号;真实调用超时走 kimi.timeoutMs(默认 120s) */
      ...(fetchImpl ? {} : { signal: AbortSignal.timeout(config.timeoutMs) }),
      body: JSON.stringify({
        model: imageModel,
        prompt: String(prompt),
        size: `${width}x${height}`,
        response_format: 'b64_json',
        ...(transparent ? { background: 'transparent' } : {}),
        ...(referenceAssetPaths.length > 0 ? { reference_asset_paths: referenceAssetPaths } : {}),
      }),
    })
  } catch (cause) {
    throw new KimiImageError('KIMI_UNAVAILABLE', `Kimi 网络请求失败: ${redactKimiText(cause?.message, config.apiKey)}`)
  }

  if (!response.ok) {
    const detail = redactKimiText(await response.text().catch(() => ''), config.apiKey)
    const code = response.status === 429 ? 'KIMI_RATE_LIMIT' : 'KIMI_UNAVAILABLE'
    const message = code === 'KIMI_RATE_LIMIT'
      ? 'Kimi 请求被限流，请稍后重试'
      : `Kimi 服务暂时不可用(HTTP ${response.status})`
    throw new KimiImageError(code, detail ? `${message}: ${detail}` : message)
  }

  let data
  try {
    data = await response.json()
  } catch {
    throw new KimiImageError('KIMI_BAD_OUTPUT', 'Kimi 响应不是合法 JSON')
  }
  const b64 = data?.data?.[0]?.b64_json
  if (typeof b64 !== 'string' || b64.length === 0) {
    throw new KimiImageError('KIMI_BAD_OUTPUT', 'Kimi 响应缺少图片数据')
  }
  const bytes = Buffer.from(b64, 'base64')
  if (bytes.length === 0) throw new KimiImageError('KIMI_BAD_OUTPUT', 'Kimi 图片数据为空')
  if (bytes.length > KIMI_IMAGE_MAX_RASTER_BYTES) throw new KimiImageError('ASSET_TOO_LARGE', '图片超过大小上限')
  const modelVersion = typeof data?.model === 'string' ? data.model : imageModel
  const usage = data?.usage
    ? {
        promptTokens: data.usage.prompt_tokens ?? 0,
        completionTokens: data.usage.completion_tokens ?? 0,
        totalTokens: data.usage.total_tokens ?? 0,
      }
    : null
  return { bytes, modelVersion, usage }
}

function writeAssetFile(mediaRoot, relativePath, content) {
  const fullPath = path.join(mediaRoot, relativePath)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  fs.writeFileSync(fullPath, content)
  return relativePath
}

/** 统一错误出口:KimiError 归一化为 KimiImageError(code 保持),调用方只面对一种错误类型。 */
function asImageError(error) {
  if (error instanceof KimiImageError) return error
  if (error instanceof KimiError) return new KimiImageError(error.code, error.message)
  return new KimiImageError(error?.code ?? 'GENERATION_FAILED', error?.message ?? 'Kimi 图片生成失败')
}

/**
 * 建立 Kimi 图片 provider(计划 §16 KimiImageProvider)。
 * options:
 * - db:传入即落库 kimi_calls 并启用幂等预查;
 * - env:缺省 process.env(测试可注入);
 * - fetchImpl:注入测试;
 * - mediaDir:素材根目录(缺省 MEDIA_DIR / cwd media);
 * - pipeline:SceneSpec→SVG 管线注入(测试/并行模块未就绪时抛 PIPELINE_UNAVAILABLE);
 * - maxTokens:svg 路径单任务 token 上限(额度中心下发,缺省 4096);
 * - imageModel:位图模型显式覆盖(缺省 env MOONSHOT_IMAGE_MODEL → 配置中心 kimi.imageModel → kimi-image-v1)。
 */
export function createKimiImageProvider(options = {}) {
  const {
    db = null,
    env = process.env,
    fetchImpl,
    mediaDir,
    pipeline = {},
    maxTokens = 4096,
    imageModel,
  } = options
  let lastModelVersion = null

  async function generate(input = {}) {
    const task = assertImageTask(input.task)
    const prompt = input.prompt
    if (typeof prompt !== 'string' || prompt.trim() === '') {
      throw new KimiImageError('KIMI_TASK_INVALID', '生成任务缺少 prompt')
    }
    const width = Number(input.width)
    const height = Number(input.height)
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new KimiImageError('KIMI_TASK_INVALID', '生成任务缺少合法尺寸 width/height')
    }
    /* 位图是默认:未显式指定 format 时走 webp 位图路径;
       SceneSpec JSON schema 仅在显式 format 'svg'(遗留兼容)时随请求下发。 */
    const format = input.format ?? 'webp'
    if (!KIMI_IMAGE_FORMATS.includes(format)) {
      throw new KimiImageError('KIMI_TASK_INVALID', `不支持的图片格式 ${String(input.format)}（支持 png/webp/svg）`)
    }
    const transparent = Boolean(input.transparent)
    const referenceAssetPaths = Array.isArray(input.referenceAssetPaths) ? input.referenceAssetPaths.map(String) : []
    const config = kimiConfig(env, db)
    const promptHash = sha256(String(prompt))
    const mediaRoot = resolveKimiImageMediaDir(mediaDir, env)
    const relativePath = input.assetRelativePath ?? kimiImageAssetPath(task, format, promptHash)

    if (format === 'svg') {
      const schema = input.sceneSpecSchema ?? SCENE_SPEC_JSON_SCHEMA
      const inputHash = kimiJsonInputHash({ model: config.model, prompt, schema, maxTokens })
      // 幂等预查:同输入已成功且文件在盘 → 复用,不再调用上游、不再计费
      const reusable = findReusableCall(db, task.userId, inputHash)
      if (reusable && fs.existsSync(path.join(mediaRoot, relativePath))) {
        lastModelVersion = reusable.model_version ?? config.model
        return { assetPath: relativePath, modelVersion: lastModelVersion, promptHash, inputHash, width, height, format, cached: true }
      }
      try {
        const pipelineFns = await loadImagePipeline(pipeline)
        const result = await callKimiJson({
          prompt, schema, maxTokens, fetchImpl, db, userId: task.userId, assetId: input.assetId,
        })
        const validation = pipelineFns.validateSceneSpec(result.json)
        if (!validation.ok) {
          throw new KimiImageError('KIMI_BAD_OUTPUT', `SceneSpec 校验失败: ${validation.errors.join('; ')}`)
        }
        const svg = pipelineFns.renderSceneSpecSvg(validation.spec, { width, height })
        const clean = pipelineFns.sanitizeSvg(svg)
        if (!clean.ok) throw new KimiImageError('SVG_UNSAFE', `SVG 安全校验失败: ${clean.error}`)
        if (Buffer.byteLength(clean.svg, 'utf8') > KIMI_IMAGE_MAX_SVG_BYTES) {
          throw new KimiImageError('ASSET_TOO_LARGE', 'SVG 超过大小上限')
        }
        writeAssetFile(mediaRoot, relativePath, clean.svg)
        lastModelVersion = result.modelVersion
        return { assetPath: relativePath, modelVersion: result.modelVersion, promptHash, inputHash, width, height, format, cached: false }
      } catch (error) {
        throw asImageError(error)
      }
    }

    /* ── 位图路径(png/webp) ── */
    const model = imageModelOf(env, db, imageModel)
    const inputHash = rasterInputHash({ model, prompt, width, height, format, transparent, referenceAssetPaths })
    const reusable = findReusableCall(db, task.userId, inputHash)
    if (reusable && fs.existsSync(path.join(mediaRoot, relativePath))) {
      lastModelVersion = reusable.model_version ?? model
      return { assetPath: relativePath, modelVersion: lastModelVersion, promptHash, inputHash, width, height, format, cached: true }
    }
    assertAiNotPaused(db ?? null, env)
    if (!config.apiKey) {
      const error = new KimiImageError('KIMI_UNAVAILABLE', 'Kimi 服务未配置密钥，图片生成能力暂停')
      if (db) {
        recordKimiCall(db, {
          userId: task.userId, assetId: input.assetId, model, promptHash, inputHash,
          status: 'failed', errorCode: error.code, errorMessage: error.message,
        })
      }
      throw error
    }
    try {
      const { bytes, modelVersion, usage } = await requestKimiRasterImage({
        config, imageModel: model, prompt, width, height, transparent, referenceAssetPaths, fetchImpl, env,
      })
      writeAssetFile(mediaRoot, relativePath, bytes)
      if (db) {
        recordKimiCall(db, {
          userId: task.userId, assetId: input.assetId, model, modelVersion, promptHash, inputHash,
          usage: usage ?? undefined, status: 'succeeded',
        })
      }
      lastModelVersion = modelVersion
      return { assetPath: relativePath, modelVersion, promptHash, inputHash, width, height, format, cached: false }
    } catch (error) {
      const normalized = asImageError(error)
      if (db) {
        recordKimiCall(db, {
          userId: task.userId, assetId: input.assetId, model, promptHash, inputHash,
          status: 'failed', errorCode: normalized.code, errorMessage: normalized.message,
        })
      }
      throw normalized
    }
  }

  return {
    id: KIMI_IMAGE_PROVIDER_ID,
    /** 最近一次生成落地的模型版本;尚未生成时返回当前配置模型。 */
    get modelVersion() {
      return lastModelVersion ?? imageModelOf(env, db, imageModel)
    },
    generate,
  }
}
