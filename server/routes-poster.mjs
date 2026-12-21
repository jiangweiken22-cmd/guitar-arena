/**
 * P14 海报生成端点。
 *
 * - POST /api/v1/posters/generate:同步短任务(海报是单张装饰位图,不走生成队列)。
 *   流程:输入校验 → 版权泛化 → 幂等预检 → 构造提示词(主题风格 + 评语摘要
 *   + 「不含文字/水印/logo」约束)→ MiniMax 位图 → posters 落库。
 * - 版权边界(计划硬性要求):用户输入命中受版权保护角色名时,只提取色彩、
 *   氛围、题材写进提示词;原角色名称从提示词、落库文案与响应中剔除,
 *   响应带 sanitized:true 让前端知道做了泛化。
 * - MiniMax 不可用:posters 行 status='failed' + 脱敏 error_message,HTTP 502,
 *   前端可换新幂等键重试;绝不返回假素材。
 * - 用户照片不在此端点处理(前端叠加合成是后续阶段),海报只产出装饰位图。
 * - GET /api/v1/posters:当前用户海报列表(新→旧)。
 * - 测试用 configurePosterDeps 注入 fetchImpl / mediaDir;生产缺省走全局 fetch
 *   与 env MEDIA_DIR。MiniMax Key 只由服务端配置读取,本文件不接触。
 */

import crypto from 'node:crypto'
import { ensureDefaultCharacters } from './characters.mjs'
import { nowIso } from './db.mjs'
import { isThemeEnabled } from './content.mjs'
import { readJson, requireUser, rolesOf, sendJson } from './http.mjs'
import { requireIdempotencyKey, lookupIdempotentResult, runIdempotent, withIdempotencyLock } from './idempotency.mjs'
import { createImageProvider } from './image-provider.mjs'
import { createPosterBundle, getPosterBundle, listPosterBundles } from './poster.mjs'

/* ── 测试注入点(生产不需要调用) ── */

const posterDeps = { fetchImpl: undefined, mediaDir: undefined }

export function configurePosterDeps(overrides = {}) {
  if ('fetchImpl' in overrides) posterDeps.fetchImpl = overrides.fetchImpl
  if ('mediaDir' in overrides) posterDeps.mediaDir = overrides.mediaDir
  return { ...posterDeps }
}

/* ── 主题清单(计划 P14 的 13 个方向;style 是给图片模型的色彩/氛围关键词) ── */

/* ── 主题清单已迁入 catalog.mjs(P5b 内容栏目种子化);此处再导出保持既有引用兼容 ── */

import { POSTER_THEMES } from './catalog.mjs'
export { POSTER_THEMES }

/* ── 版权边界:可扩展的受保护角色/作品名词表(命中即泛化) ── */

export const PROTECTED_IP_NAMES = [
  // 小马类
  '小马宝莉', '彩虹小马', '小马利亚', '紫悦', '云宝黛西', '云宝', '碧琪', '苹果嘉儿', '珍奇', '柔风', '穗龙',
  // 冰雪类
  '冰雪奇缘', '艾莎', '爱莎', '安娜公主', '雪宝',
  // 小黄人/汪汪队/佩奇
  '小黄人', '汪汪队', '小猪佩奇', '佩奇',
  // 其他常见儿童 IP
  '奥特曼', '迪士尼', '米老鼠', '米奇', '米妮', '唐老鸭',
  '凯蒂猫', 'Hello Kitty', 'HelloKitty',
  '皮卡丘', '精灵宝可梦', '神奇宝贝', '宝可梦',
  '哆啦A梦', '机器猫', '小叮当',
  '熊出没', '熊大', '熊二', '光头强',
  '喜羊羊', '灰太狼', '懒羊羊',
  '海绵宝宝', '派大星',
  '超级飞侠', '巴啦啦小魔仙', '叶罗丽', '迷你特工队', '睡衣小英雄',
]

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 长名优先,避免「佩奇」抢先吃掉「小猪佩奇」留下的半截。 */
const IP_PATTERN = new RegExp(
  [...PROTECTED_IP_NAMES].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'),
  'gi',
)

/**
 * 剔除受版权保护的角色/作品名:只保留色彩、氛围、题材描述。
 * 返回 { text, hit };hit=true 表示发生了泛化。
 */
export function scrubProtectedNames(value) {
  const source = String(value ?? '').trim()
  if (!source) return { text: '', hit: false }
  const text = source.replace(IP_PATTERN, '').replace(/\s{2,}/g, ' ').trim()
  return { text, hit: text !== source }
}

/* ── 提示词 ── */

export const POSTER_DIMENSIONS = { width: 1536, height: 1024 }

function findTheme(theme) {
  return POSTER_THEMES.find((item) => item.id === theme || item.name === theme) ?? null
}

/**
 * 构造无文字海报装饰位图提示词。入参必须是 scrubProtectedNames 之后的文本。
 * sanitized=true 时追加一条强约束:已泛化的输入只借色彩与氛围。
 */
export function buildPosterPrompt({ theme, title, comment, specialRequest, sanitized }) {
  const known = findTheme(theme)
  const themeLine = known
    ? `主题方向「${known.name}」。风格氛围: ${known.style}。`
    : `自由主题「${theme}」(仅借鉴其色彩与氛围,全部使用原创角色与元素)。风格: 明亮童趣、色彩柔和的原创绘本插画。`
  const lines = [
    '为吉他陪练应用「练吉他」生成一张练习成就海报的无文字位图背景(前端会叠加练习者照片、标题和评语,你只负责背景与装饰)。',
    themeLine,
    `海报标题(仅用于把握氛围,严禁把文字画进图里): ${title}。`,
    `练习评语摘要(仅用于把握氛围): ${comment}。`,
  ]
  if (specialRequest) lines.push(`练习者的特别要求(仅提取色彩、氛围与题材): ${specialRequest}。`)
  if (sanitized) {
    lines.push('注意: 用户输入中提及了受版权保护的角色,已做泛化处理——只借鉴色彩与氛围,严禁出现原角色的名称、外观描述或标志。')
  }
  lines.push(
    '硬性要求:',
    `- 横版构图，目标尺寸 ${POSTER_DIMENSIONS.width} × ${POSTER_DIMENSIONS.height};`,
    '- 不含任何文字、水印、logo、商标;',
    '- 所有角色与元素均为原创,不复制任何受版权保护角色的名称、外观或标志;',
    '- 构图中央偏下留白,便于前端叠加照片与文字。',
  )
  return lines.join('\n')
}

/* ── 输入校验与泛化 ── */

const INPUT_LIMITS = { theme: 60, title: 60, comment: 500, specialRequest: 300 }

function validatePosterInput(body) {
  if (!body || typeof body !== 'object') return '请求体必须是 JSON 对象'
  for (const field of ['theme', 'title', 'comment']) {
    if (typeof body[field] !== 'string' || !body[field].trim()) return `缺少 ${field}`
    if (body[field].length > INPUT_LIMITS[field]) return `${field} 过长(上限 ${INPUT_LIMITS[field]} 字符)`
  }
  if (body.specialRequest !== undefined && body.specialRequest !== null) {
    if (typeof body.specialRequest !== 'string') return 'specialRequest 必须是字符串'
    if (body.specialRequest.length > INPUT_LIMITS.specialRequest) return `specialRequest 过长(上限 ${INPUT_LIMITS.specialRequest} 字符)`
  }
  return null
}

/** 对全部用户文本字段做版权泛化;返回清洗后的值与是否命中。 */
function scrubPosterInput(body) {
  const theme = scrubProtectedNames(body.theme)
  const title = scrubProtectedNames(body.title)
  const comment = scrubProtectedNames(body.comment)
  const special = body.specialRequest ? scrubProtectedNames(body.specialRequest) : { text: '', hit: false }
  return {
    values: {
      theme: theme.text || 'free',
      title: title.text || '无题',
      comment: comment.text,
      specialRequest: special.text || null,
    },
    sanitized: theme.hit || title.hit || comment.hit || special.hit,
  }
}

/* ── 幂等预检(异步图片调用前的只读重放) ──
   P0:本地副本已删,统一用 idempotency.mjs 的共享实现(v2 HMAC 指纹,不存请求原文)。 */

/* ── 生成 ── */

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 错误消息保险丝:kimi.mjs 已脱敏,这里再抹一遍 env Key 并截断,双保险。 */
function redactError(message) {
  let out = String(message ?? '未知错误')
  for (const key of [process.env.MOONSHOT_API_KEY, process.env.MINIMAX_API_KEY]) {
    if (key) out = out.split(key).join('***')
  }
  return out.slice(0, 300)
}

function posterRow(row) {
  return {
    id: row.id,
    theme: row.theme,
    title: row.title,
    comment: row.comment,
    specialRequest: row.special_request ?? undefined,
    status: row.status,
    assetPath: row.asset_path ?? undefined,
    ...(row.mime_type ? { mimeType: row.mime_type } : {}),
    ...(Number.isInteger(row.width) ? { width: row.width } : {}),
    ...(Number.isInteger(row.height) ? { height: row.height } : {}),
    promptHash: row.prompt_hash,
    modelVersion: row.model_version ?? undefined,
    errorMessage: row.error_message ?? undefined,
    createdAt: row.created_at,
  }
}

/** 旧写入口统一到 MiniMax 位图管线；历史 SVG 记录仍由 GET /media 读取。 */
async function generatePosterImage({ db, prompt, posterId, userId, key }) {
  const provider = createImageProvider({ db, fetchImpl: posterDeps.fetchImpl, mediaDir: posterDeps.mediaDir })
  return provider.generate({
    task: {
      userId, worldId: 'legacy-poster', generationVersion: 'v2', kind: 'poster-background',
      variant: posterId, idempotencyKey: key,
    },
    prompt,
    width: POSTER_DIMENSIONS.width,
    height: POSTER_DIMENSIONS.height,
    format: 'jpg',
    transparent: false,
    assetId: posterId,
    assetRelativePath: `posters/${String(userId).replace(/[^A-Za-z0-9._-]/g, '-')}/${posterId}.jpg`,
  })
}

async function handleGeneratePoster(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id

  // 400 不进幂等记录:修正参数后可用同键重试
  const problem = validatePosterInput(body)
  if (problem) return sendJson(res, 400, { error: problem })

  /* P5b:命中已停用/未发布的海报主题时拒绝新海报(自由主题不受影响) */
  const knownTheme = findTheme(String(body.theme ?? ''))
  if (knownTheme && !isThemeEnabled(db, knownTheme.id)) {
    return sendJson(res, 409, { error: '这个海报主题已下架，换一个主题吧', code: 'theme-disabled' })
  }

  const record = await withIdempotencyLock(db, userId, key, async () => {
    const replay = lookupIdempotentResult(db, userId, key, body)
    if (replay) return replay

    const scrubbed = scrubPosterInput(body)
    const prompt = buildPosterPrompt({ ...scrubbed.values, sanitized: scrubbed.sanitized })
    const promptHash = sha256(prompt)
    const posterId = crypto.randomUUID()

    let outcome
    try {
      const generated = await generatePosterImage({ db, prompt, posterId, userId, key })
      outcome = {
        status: 'generated', code: null, assetPath: generated.assetPath,
        mimeType: generated.mimeType ?? null, width: generated.width ?? null, height: generated.height ?? null,
        modelVersion: generated.modelVersion, errorMessage: null,
      }
    } catch (error) {
      // MiniMax 不可用 / 输出无效:落 failed 行 + 脱敏错误,绝不返回假素材
      const code = error.code ?? 'POSTER_GENERATION_FAILED'
      outcome = { status: 'failed', code, assetPath: null, mimeType: null, width: null, height: null, modelVersion: null, errorMessage: `${code}: ${redactError(error.message)}` }
    }

    return runIdempotent(db, userId, key, () => {
      db.prepare(`INSERT INTO posters(
          id, user_id, theme, title, comment, special_request,
          status, asset_path, mime_type, width, height, prompt_hash, model_version, error_message, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          posterId, userId, scrubbed.values.theme, scrubbed.values.title, scrubbed.values.comment, scrubbed.values.specialRequest,
          outcome.status, outcome.assetPath, outcome.mimeType, outcome.width, outcome.height,
          promptHash, outcome.modelVersion, outcome.errorMessage, nowIso(),
        )
      db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, 'poster.generate', userId, JSON.stringify({ posterId, status: outcome.status }), nowIso())
      const poster = posterRow(db.prepare('SELECT * FROM posters WHERE id = ?').get(posterId))
      if (outcome.status === 'generated') {
        return { status: 201, body: { poster, sanitized: scrubbed.sanitized } }
      }
      return {
        status: 502,
        body: { error: '海报生成失败，请稍后重试', code: outcome.code, poster, sanitized: scrubbed.sanitized },
      }
    }, body)
  })
  sendJson(res, record.status, record.body)
}

function handleListPosters(db, req, res) {
  const session = requireUser(db, req)
  const rows = db.prepare('SELECT * FROM posters WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200')
    .all(session.row.id)
  sendJson(res, 200, { posters: rows.map(posterRow) })
}

/* ── P7 双卡片海报(计划 §13):视觉卡 MiniMax 生成 + 文字卡数据服务端组装 ── */

const BUNDLE_INPUT_LIMITS = { title: 60, theme: 60, practiceMood: 60, guitarType: 40, stageDescription: 120 }
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

/** bundle 入参校验:全部字段可选(缺省用当前主角/世界主题/默认氛围);类型错误 400。 */
function validateBundleInput(body) {
  if (!body || typeof body !== 'object') return '请求体必须是 JSON 对象'
  for (const field of ['title', 'theme', 'practiceMood', 'guitarType', 'stageDescription']) {
    if (body[field] === undefined || body[field] === null) continue
    if (typeof body[field] !== 'string') return `${field} 必须是字符串`
    if (body[field].length > BUNDLE_INPUT_LIMITS[field]) return `${field} 过长(上限 ${BUNDLE_INPUT_LIMITS[field]} 字符)`
  }
  for (const field of ['characterId', 'snapshotId', 'sourceBundleId']) {
    if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') return `${field} 必须是字符串`
  }
  if (body.palette !== undefined && body.palette !== null) {
    if (!Array.isArray(body.palette) || body.palette.length < 1 || body.palette.length > 6) return 'palette 需要 1-6 个颜色'
    if (body.palette.some((color) => typeof color !== 'string' || !HEX_COLOR_RE.test(color))) return 'palette 里是十六进制颜色(如 #5B67D8)'
  }
  return null
}

/** 自由文本统一做版权泛化;返回清洗后的值与是否命中(空输入原样为空)。 */
function scrubBundleFields(body) {
  const fields = {}
  let sanitized = false
  for (const field of ['title', 'theme', 'practiceMood', 'guitarType', 'stageDescription']) {
    /* title is optional but an explicitly empty title remains an empty string,
       so users can intentionally omit the visual-card title. */
    if (field === 'title' && !Object.prototype.hasOwnProperty.call(body, field)) {
      fields[field] = null
      continue
    }
    const raw = typeof body[field] === 'string' ? body[field].trim() : ''
    if (!raw) {
      fields[field] = field === 'title' ? '' : null
      continue
    }
    const scrubbed = scrubProtectedNames(raw)
    fields[field] = scrubbed.text || null
    sanitized = sanitized || scrubbed.hit
  }
  return { fields, sanitized }
}

/** 当前世界主题(世界档案 world.theme),做版权泛化后给视觉卡提示词;没有世界时用默认主题名。 */
function bundleWorldTheme(db, userId) {
  const row = db.prepare('SELECT profile_json FROM world_profiles WHERE user_id = ?').get(userId)
  let theme = null
  try { theme = JSON.parse(row?.profile_json ?? 'null')?.world?.theme ?? null } catch { theme = null }
  if (typeof theme !== 'string' || !theme.trim()) return { worldTheme: '吉他冒险世界', hit: false }
  const scrubbed = scrubProtectedNames(theme.trim())
  return { worldTheme: scrubbed.text || '吉他冒险世界', hit: scrubbed.hit }
}

/**
 * POST /api/v1/posters/bundle(幂等):
 * body 全可选——characterId(任意配角/候选)/snapshotId(历史角色版本快照,优先于 characterId)/
 * theme/practiceMood/guitarType/stageDescription/palette(自定义色)。
 * 生成成功 201;MiniMax 不可用 502 + bundle.status='failed'(诚实失败,前端显示「素材生成中/稍后重试」)。
 */
async function handleCreatePosterBundle(db, req, res) {
  const session = requireUser(db, req)
  /* 学员首次访问懒种子六默认角色(ken 在 characters.mjs 内豁免,绝不动其数据) */
  if (rolesOf(db, session.row.id).includes('learner')) {
    ensureDefaultCharacters(db, session.row)
  }
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)

  // 400 不进幂等记录:修正参数后可用同键重试
  const problem = validateBundleInput(body)
  if (problem) return sendJson(res, 400, { error: problem })

  /* P5b 同口径:命中已下架主题拒绝(自由主题不受影响) */
  const sourceBundle = body.sourceBundleId ? getPosterBundle(db, session.row.id, body.sourceBundleId) : null
  const themeInput = sourceBundle?.theme ?? (typeof body.theme === 'string' ? body.theme.trim() : '')
  const knownTheme = themeInput ? findTheme(themeInput) : null
  if (!body.sourceBundleId && knownTheme && !isThemeEnabled(db, knownTheme.id)) {
    return sendJson(res, 409, { error: '这个海报主题已下架，换一个主题吧', code: 'theme-disabled' })
  }

  const { fields, sanitized: fieldsSanitized } = scrubBundleFields(body)
  const world = bundleWorldTheme(db, session.row.id)
  const themeName = knownTheme?.name ?? fields.theme ?? null

  const result = await createPosterBundle(db, session.row.id, key, {
    ...(body.sourceBundleId ? { idempotencyBody: body } : {}),
    sourceBundleId: body.sourceBundleId ?? null,
    characterId: body.characterId ?? null,
    snapshotId: body.snapshotId ?? null,
    title: fields.title,
    themeName,
    themeStyle: knownTheme?.style ?? null,
    worldTheme: world.worldTheme,
    practiceMood: fields.practiceMood ?? undefined,
    guitarType: fields.guitarType ?? undefined,
    stageDescription: fields.stageDescription ?? undefined,
    palette: body.palette ?? null,
    sanitized: fieldsSanitized || world.hit,
  })
  sendJson(res, result.status, result.body)
}

/** GET /api/v1/posters/bundles:本人双卡片海报历史列表(新→旧)。 */
function handleListPosterBundles(db, req, res) {
  const session = requireUser(db, req)
  sendJson(res, 200, { bundles: listPosterBundles(db, session.row.id) })
}

/** GET /api/v1/posters/bundles/:id:本人详情;他人/不存在一律 404。 */
function handleGetPosterBundle(db, req, res, url, params) {
  const session = requireUser(db, req)
  const bundle = getPosterBundle(db, session.row.id, params.id)
  if (!bundle) return sendJson(res, 404, { error: '海报不存在' })
  sendJson(res, 200, { bundle })
}

export const posterRoutes = [
  { method: 'GET', path: '/api/v1/posters', handler: handleListPosters },
  { method: 'POST', path: '/api/v1/posters/generate', handler: handleGeneratePoster },
  { method: 'POST', path: '/api/v1/posters/bundle', handler: handleCreatePosterBundle },
  { method: 'GET', path: '/api/v1/posters/bundles', handler: handleListPosterBundles },
  { method: 'GET', path: '/api/v1/posters/bundles/:id', handler: handleGetPosterBundle },
]
