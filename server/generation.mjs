/**
 * P7 生成任务消费者(修复审计问题 #10):generated_assets 即任务队列。
 *
 * 状态机:queued(兼容旧 'pending') → running → succeeded
 *        失败 → failed(retry_count 未超上限会被重新拾取);queued/running → cancelled。
 *
 * 管线(位图方案):按 kind 从 ASSET_SPECS(world-plan.mjs,单一事实来源)取目标位图语义
 *      → 统一 MiniMax 图片入口(POST /v1/image_generation,image_base64 返回)
 *      → 校验真实格式/尺寸/大小 → 写私有媒体目录(MEDIA_DIR,按 userId/worldId 分目录)。
 *      与知识卡/海报/宝箱等直接调用方共享同一任务元数据、幂等与计费口径。
 *      SceneSpec→SVG 代码绘制管线保留在 kimi-image.mjs 作为遗留兼容输出(仅显式 format 'svg'
 *      的直接调用方使用),本队列不再使用——绝不用代码绘制的 SVG 冒充位图。
 *
 * MiniMax 不可用(MINIMAX_UNAVAILABLE):任务 failed + error_code=MINIMAX_UNAVAILABLE,
 * fallback_path 指向中性占位 SVG——语义是「占位素材」,绝不伪装成生成成功。
 *
 * processGenerationQueue 支持 fetch/media 注入；失败口径为 MINIMAX_UNAVAILABLE/
 * MINIMAX_RATE_LIMIT/MINIMAX_BAD_OUTPUT/ASSET_TOO_LARGE,不影响其它任务与既有端点。
 */

import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { buildDetailedAssetPrompt } from './asset-prompts.mjs'
import { nowIso } from './db.mjs'
import { getConfigRevision, getEffectiveValue, publishConfigChanges } from './config-center.mjs'
import { createImageProvider, IMAGE_ALL_UNAVAILABLE } from './image-provider.mjs'
import { MINIMAX_IMAGE_DEFAULT_MODEL } from './minimax-image.mjs'
import { KIMI_IMAGE_MAX_SVG_BYTES, SCENE_SPEC_JSON_SCHEMA as KIMI_SCENE_SPEC_JSON_SCHEMA } from './kimi-image.mjs'
import { ASSET_SPECS, assetIdempotencyKey, hashString } from './world-plan.mjs'

export const DEFAULT_GENERATION_LIMITS = {
  dailyMaxTasks: 50,
  monthlyTokenBudget: 2_000_000,
  perTaskMaxTokens: 4096,
  concurrency: 2,
  maxRetries: 3,
}

export const MAX_SVG_BYTES = KIMI_IMAGE_MAX_SVG_BYTES
export const PLACEHOLDER_RELATIVE_PATH = 'placeholders/neutral-character.svg'

/** 中性占位素材:只用白名单内的元素,任何世界主题下都不突兀。 */
const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024" fill="#f4f1ea"/>
  <circle cx="512" cy="420" r="160" fill="#d9d2c3"/>
  <rect x="352" y="620" width="320" height="240" rx="120" fill="#d9d2c3"/>
</svg>
`

/** 计划 §3.2 SceneSpec 的 JSON Schema:唯一定义在 kimi-image.mjs(统一层),此处 re-export 保持既有导入不破。 */
export const SCENE_SPEC_JSON_SCHEMA = KIMI_SCENE_SPEC_JSON_SCHEMA

const WIDE_KINDS = new Set(['stage', 'poster-background'])

/**
 * 队列 kind → 位图规格:对齐 world-plan.mjs ASSET_SPECS(单一事实来源)。
 * 队列专有 kind(character-base 角色基础图 / equipment 商城装备)在此补登为 webp 透明,
 * 不写回 ASSET_SPECS——该表与客户端 src/domain/assets.ts 镜像,只承载两端共用的素材种类。
 * 未登记的 kind(前端自定义提交)缺省 webp 透明:单主体素材是绝大多数情况。
 */
const QUEUE_KIND_SPECS = {
  ...ASSET_SPECS,
  'character-base': { format: 'webp', transparent: true },
  equipment: { format: 'webp', transparent: true },
}

/**
 * 取 kind 的目标生成规格。MiniMax 当前实际返回格式会由文件头检测并覆盖此目标值；
 * transparent=true 表示需要纯色抠图背景，并不虚构上游具备透明通道。
 */
export function formatSpecFor(kind) {
  const spec = QUEUE_KIND_SPECS[kind] ?? { format: 'webp', transparent: true }
  return { format: spec.format === 'jpg' ? 'webp' : spec.format, transparent: spec.transparent }
}

/** 位图尺寸:舞台/海报背景横版 1536×1024,角色/道具等单主体 1024×1024。 */
function dimensionsFor(kind) {
  return WIDE_KINDS.has(kind) ? { width: 1536, height: 1024 } : { width: 1024, height: 1024 }
}

export function resolveMediaDir(mediaDir) {
  return mediaDir ?? process.env.MEDIA_DIR ?? path.resolve(process.cwd(), 'media')
}

/** 确保占位素材存在;返回相对 MEDIA_DIR 的路径(写库用)。 */
export function ensurePlaceholder(mediaDir) {
  const full = path.join(resolveMediaDir(mediaDir), PLACEHOLDER_RELATIVE_PATH)
  if (!fs.existsSync(full)) {
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, PLACEHOLDER_SVG)
  }
  return PLACEHOLDER_RELATIVE_PATH
}

/* ── 生成额度(P3 起由配置中心承载:generation_limits 旧表只做一次性迁移来源,
   有效值 = env 强制 → app_config_values 已发布 → 注册表默认;见 config-center.mjs) ── */

const LIMIT_FIELD_KEYS = {
  dailyMaxTasks: 'ai.dailyMaxTasks',
  monthlyTokenBudget: 'ai.monthlyTokenBudget',
  perTaskMaxTokens: 'ai.perTaskMaxTokens',
  concurrency: 'ai.concurrency',
  maxRetries: 'ai.maxRetries',
}

export function getGenerationLimits(db) {
  const limits = {}
  for (const [field, key] of Object.entries(LIMIT_FIELD_KEYS)) {
    limits[field] = getEffectiveValue(db, key)
  }
  const row = db.prepare('SELECT updated_at, updated_by FROM app_config_values WHERE key = ?').get('ai.dailyMaxTasks')
  return { ...limits, updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? undefined }
}

/** 兼容入口(P10 旧端点):映射到配置中心发布,同一底层实现,不保留两套有效配置。 */
export function updateGenerationLimits(db, patch, actorId) {
  const changes = {}
  for (const [field, key] of Object.entries(LIMIT_FIELD_KEYS)) {
    if (patch[field] !== undefined) changes[key] = patch[field]
  }
  if (Object.keys(changes).length > 0) {
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes, actorId })
  }
  return getGenerationLimits(db)
}

export class QuotaError extends Error {
  constructor(message) {
    super(message)
    this.name = 'QuotaError'
    this.code = 'QUOTA_EXCEEDED'
    this.status = 429
  }
}

/** 入队前额度检查:每用户每日任务数、每用户每月 token 预算。 */
function assertQuota(db, userId, limits, now) {
  const dayStart = `${now.slice(0, 10)}T00:00:00.000Z`
  const todayCount = db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND created_at >= ?')
    .get(userId, dayStart).n
  if (todayCount >= limits.dailyMaxTasks) throw new QuotaError('今日生成任务数已达上限，明天再来吧')
  const monthStart = `${now.slice(0, 7)}-01T00:00:00.000Z`
  const monthTokens = db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS n FROM kimi_calls WHERE user_id = ? AND created_at >= ?')
    .get(userId, monthStart).n
  if (monthTokens >= limits.monthlyTokenBudget) throw new QuotaError('本月生成额度已用完，请联系老师或管理员')
}

/**
 * 幂等入队:同 UNIQUE 键(user/world/kind/variant/promptHash/version)重复入队返回已有任务。
 * 返回 { task, created }。
 */
export function enqueueGeneration(db, task, options = {}) {
  const now = options.now ?? nowIso()
  const id = assetIdempotencyKey({
    userId: task.userId, worldId: task.worldId, generationVersion: task.generationVersion,
    characterId: task.characterId, kind: task.kind, variant: task.variant, promptHash: task.promptHash,
  })
  const existing = db.prepare(`SELECT * FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND kind = ? AND variant = ?
      AND prompt_hash = ? AND generation_version = ?`).get(
        task.userId, task.worldId, task.kind, task.variant, task.promptHash, task.generationVersion,
      )
  /* 旧 schema 的 UNIQUE 键不含 character_id。若历史行占用了同一提示词键，不能
     静默把 B 角色合并到 A 角色；为角色作用域派生稳定 prompt hash 以兼容迁移前数据库。 */
  const storedPromptHash = existing && task.characterId && existing.character_id !== task.characterId
    ? hashString(`${task.promptHash}|character:${task.characterId}`)
    : task.promptHash
  const scopedId = storedPromptHash === task.promptHash ? id : assetIdempotencyKey({
    userId: task.userId, worldId: task.worldId, generationVersion: task.generationVersion,
    characterId: task.characterId, kind: task.kind, variant: task.variant, promptHash: storedPromptHash,
  })
  /* A duplicate is a no-op, so it must stay callable after the daily cap is
     reached. Quota applies only to creating a new provider task. */
  if (db.prepare('SELECT 1 FROM generated_assets WHERE id = ?').get(scopedId)) {
    return { task: db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(scopedId), created: false }
  }
  const limits = getGenerationLimits(db)
  /* GIF assembly is local Pillow work over an already-paid master; it must
     never consume another provider task quota slot. */
  if (!(task.kind === 'skin' && String(task.variant ?? '').endsWith(':gif'))) {
    assertQuota(db, task.userId, limits, now)
  }
  const result = db.prepare(`INSERT OR IGNORE INTO generated_assets(
      id, user_id, world_id, character_id, equipment_id, kind, variant, status,
      equipment_snapshot_json, prompt_hash, input_hash, generation_version, retry_count, created_at, updated_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, 0, ?, ?)`)
    .run(
      scopedId, task.userId, task.worldId, task.characterId ?? null, task.equipmentId ?? null,
      task.kind, task.variant, task.equipmentSnapshotJson ?? null,
      storedPromptHash, task.inputHash ?? null, task.generationVersion, now, now,
    )
  return { task: db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(scopedId), created: result.changes > 0 }
}

/* ── 提示词(位图导向;同时用于 promptHash,入队与消费必须用同一函数) ── */

/**
 * 位图生成提示词:描述画面本身(主题/风格/构图),不再要求模型输出 SceneSpec JSON。
 * 保留的硬要求:角色跨素材一致性;不含任何文字/水印/logo;custom_prompt 由 runTask 另行拼入。
 * SceneSpec JSON schema 输出契约只留在 kimi-image.mjs 的遗留 svg 路径,本函数不再提及。
 */
export function buildSceneSpecPrompt(profile, task) {
  const world = profile?.world ?? {}
  const protagonist = profile?.protagonist ?? {}
  const lines = [
    '为吉他陪练应用「练吉他」绘制一张位图素材。',
    `世界主题: ${world.theme ?? '星光森林'};画面风格: 温暖手绘绘本插画,柔和光线,干净边缘,高细节;主色 ${world.primaryColor ?? '#ffd166'} / ${world.secondaryColor ?? '#5d8a4f'};世界元素: ${(world.favoriteElements ?? ['星星']).join(', ')}。`,
    `主角: ${protagonist.name ?? '小米'},性格 ${protagonist.personality ?? '勇敢好奇'};外形 ${protagonist.appearance ?? '原创绘本形象'};角色主色 ${protagonist.colorPreference ?? '#ffd166'}。`,
    `素材类型: ${task.kind}(变体: ${task.variant})。`,
    '画面要求: 角色的脸型、颜色、体型在所有素材之间保持一致;构图主体清晰、适合练习产品的绘本比例。',
    '严禁出现: 任何文字、字母、数字、水印、logo、品牌与版权角色;不要多余人物或无关物体。',
  ]
  if (task.characterId) lines.push(`本素材属于角色: ${task.characterId}。`)
  if (task.equipmentSnapshotJson) lines.push(`素材补充要求(必须体现): ${task.equipmentSnapshotJson}。`)
  return lines.join('\n')
}

/* ── 队列消费 ── */

/**
 * 角色版本 best-effort 查询:character_id 存在但查不到版本时不带这两个字段,
 * 保持旧行为(队列路径不因此失败);角色锚定强校验由 kimi-image.mjs 对显式传入者执行。
 * 先查旧世界 characters 表,再回退 P2 花名册 user_characters(asset_version)——
 * characters.mjs 的 character-base 任务锚定的是后者,此前查不到版本会静默丢锚。
 */
function characterVersionOf(db, task) {
  if (!task.character_id) return undefined
  try {
    const row = db.prepare('SELECT version FROM characters WHERE id = ? AND user_id = ?').get(task.character_id, task.user_id)
    if (row) return String(row.version)
    const custom = db.prepare('SELECT asset_version, approved_version FROM user_characters WHERE id = ? AND user_id = ?').get(task.character_id, task.user_id)
    return custom ? String(task.kind === 'character-base' ? custom.asset_version : (custom.approved_version ?? custom.asset_version)) : undefined
  } catch {
    return undefined
  }
}

/**
 * 角色自定义提示词 best-effort 查询(计划 §4:用户确认后的 custom_prompt 必须被生成队列消费)。
 * 只对角色类任务(kind 以 character 开头且带 character_id)回读 user_characters.custom_prompt;
 * 非角色任务/提示词为空/表不存在时返回 undefined,保持旧行为。
 */
function characterCustomPromptOf(db, task) {
  const kind = String(task.kind ?? '')
  if (!task.character_id || !(kind.startsWith('character') || kind.startsWith('avatar-') || kind === 'skin')) return undefined
  try {
    const row = db.prepare('SELECT custom_prompt FROM user_characters WHERE id = ? AND user_id = ?').get(task.character_id, task.user_id)
    const prompt = typeof row?.custom_prompt === 'string' ? row.custom_prompt.trim() : ''
    return prompt || undefined
  } catch {
    return undefined
  }
}

/** 角色衍生图必须用任务所属角色，而不是世界档案里可能已过期的主角描述。 */
function profileForCharacterTask(db, task, profile) {
  if (!task.character_id) return profile
  try {
    const row = db.prepare(`SELECT name, personality, species_or_type, clothing, color_palette_json
      FROM user_characters WHERE id = ? AND user_id = ?`).get(task.character_id, task.user_id)
    if (!row) return profile
    let colors = []
    try { colors = JSON.parse(row.color_palette_json ?? '[]') } catch { colors = [] }
    return {
      ...(profile ?? {}),
      protagonist: {
        ...(profile?.protagonist ?? {}),
        id: task.character_id,
        name: row.name,
        personality: row.personality,
        appearance: [row.species_or_type, row.clothing].filter(Boolean).join(', '),
        colorPreference: colors[0] ?? profile?.protagonist?.colorPreference,
      },
    }
  } catch {
    return profile
  }
}

function safeSegment(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '-')
}

/** 仅接受 MEDIA_DIR 内真实存在的普通文件；拒绝绝对路径、穿越和符号链接逃逸。 */
function safeExistingMediaAsset(mediaRoot, assetPath) {
  try {
    const root = path.resolve(String(mediaRoot))
    const text = String(assetPath ?? '')
    if (!text || path.isAbsolute(text) || text.split(/[\\/]/).includes('..')) return null
    const fullPath = path.resolve(root, text)
    const relative = path.relative(root, fullPath)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
    const realRoot = fs.realpathSync(root)
    const realPath = fs.realpathSync(fullPath)
    const realRelative = path.relative(realRoot, realPath)
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null
    return fs.statSync(realPath).isFile() ? text : null
  } catch {
    return null
  }
}

/* Approved default/legacy characters ship with reviewed local artwork.  Copy
 * that artwork into the private media root before passing it to MiniMax so a
 * body-contact equipment task has a real identity reference even before a
 * generated character-base row exists. */
export const BUILTIN_CHARACTER_FILES = Object.freeze({
  pangda: 'avatar-default-pangda-20260918-transparent.png',
  momo: 'avatar-default-momo-20260918-transparent.png',
  lili: 'avatar-default-lili-20260918-transparent.png',
  aju: 'avatar-default-aju-20260918-transparent.png',
  ameng: 'avatar-default-ameng-20260918-transparent.png',
  qiqi: 'avatar-default-qiqi-20260918-transparent.png',
  'yiyi-queen': 'avatar-yiyi-queen-20260907.webp',
  'rainbow-kitty': 'avatar-rainbow-kitty-20260907.webp',
  'phantom-kitty': 'avatar-phantom-kitty-20260907.webp',
  'little-cloud': 'avatar-little-cloud-20260907.webp',
  'messy-cloud': 'avatar-messy-cloud-20260907.webp',
})

function builtinCharacterAnchorPath(db, task, mediaRoot) {
  try {
    const row = db.prepare(`SELECT source, template_id
      FROM user_characters WHERE id = ? AND user_id = ?`).get(task.character_id, task.user_id)
    if (!row || !['default', 'legacy'].includes(row.source)) return null
    const fileName = BUILTIN_CHARACTER_FILES[row.template_id]
    if (!fileName) return null
    const source = path.resolve(process.cwd(), 'public/assets/generated', fileName)
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) return null
    const relative = `builtins/characters/${fileName}`
    const target = path.resolve(mediaRoot, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (!fs.existsSync(target)) fs.copyFileSync(source, target)
    return safeExistingMediaAsset(mediaRoot, relative)
  } catch {
    return null
  }
}

/**
 * 人物锚定(MiniMax subject_reference):角色类衍生任务只读取用户已确认的 approved 素材。
 * 未确认/文件丢失时返回空数组；需要强身份锚定的调用方不得拿 idle/pending 冒充 approved。
 */
function characterAnchorPaths(db, task, mediaRoot) {
  if (!task.character_id || task.kind === 'character-base') return []
  try {
    const roster = db.prepare('SELECT approved_asset_id FROM user_characters WHERE id = ? AND user_id = ?')
      .get(task.character_id, task.user_id)
    if (roster?.approved_asset_id) {
      const version = db.prepare('SELECT approved_version FROM user_characters WHERE id = ? AND user_id = ?')
        .get(task.character_id, task.user_id)?.approved_version ?? null
      const asset = db.prepare(`SELECT asset_path FROM generated_assets
        WHERE id = ? AND user_id = ? AND kind = 'character-base'
          AND status = 'succeeded'
          AND (character_id = ? OR (character_id IS NULL AND variant = ?))
          AND (? IS NULL OR generation_version = ?)`)
        .get(roster.approved_asset_id, task.user_id, task.character_id, task.character_id, version, version)
      const assetPath = safeExistingMediaAsset(mediaRoot, asset?.asset_path)
      if (assetPath) return [assetPath]
    }
    const legacy = db.prepare('SELECT approved_asset_id FROM characters WHERE id = ? AND user_id = ?')
      .get(task.character_id, task.user_id)
    if (legacy?.approved_asset_id) {
      const asset = db.prepare(`SELECT asset_path FROM generated_assets
        WHERE id = ? AND user_id = ? AND kind = 'character-base'
          AND status = 'succeeded'
          AND (character_id = ? OR (character_id IS NULL AND variant = ?))`)
        .get(legacy.approved_asset_id, task.user_id, task.character_id, task.character_id)
      const assetPath = safeExistingMediaAsset(mediaRoot, asset?.asset_path)
      if (assetPath) return [assetPath]
    }
    const builtin = builtinCharacterAnchorPath(db, task, mediaRoot)
    if (builtin) return [builtin]
  } catch {
    /* 表不存在等极简 schema:不锚定,不阻塞生成 */
  }
  return []
}

/** 角色素材按已确认版本隔离;重生成不能覆盖历史快照引用的旧文件。 */
function assetRelativePath(task, format) {
  const characterScope = task.character_id ? `characters/${safeSegment(task.character_id)}/` : ''
  const versionScope = task.character_id ? `${safeSegment(task.generation_version)}/` : ''
  return `${safeSegment(task.user_id)}/${safeSegment(task.world_id)}/${characterScope}${versionScope}${safeSegment(task.kind)}-${safeSegment(task.variant)}.${format}`
}

/** 原子认领:状态仍是可消费状态才置 running,避免与取消/其它 worker 竞争。
 *  重新认领 failed 任务时必须递增 retry_count——否则失败任务每波都被重新拾取,
 *  retry_count 永不增长就永远占满单波上限,FIFO 队首后面的 queued 任务被饿死。 */
function claimTask(db, task, limits, now) {
  const taskId = task.task_id ?? crypto.randomUUID()
  const result = db.prepare(`UPDATE generated_assets
    SET status = 'running', task_id = ?, started_at = ?, finished_at = NULL, updated_at = ?,
        retry_count = retry_count + CASE WHEN status = 'failed' THEN 1 ELSE 0 END
    WHERE id = ? AND (status IN ('queued', 'pending') OR (status = 'failed' AND retry_count < ?))`)
    .run(taskId, now, now, task.id, limits.maxRetries)
  return result.changes === 1 ? { ...task, task_id: taskId } : null
}

function failTask(db, task, code, message, fallbackPath, now) {
  db.prepare(`UPDATE generated_assets
    SET status = 'failed', error_code = ?, error_message = ?, fallback_path = ?, finished_at = ?, updated_at = ?
    WHERE id = ? AND status = 'running'`)
    .run(code, String(message).slice(0, 500), fallbackPath ?? null, now, now, task.id)
}

/** generated_assets 唯一索引(user/world/kind/variant/promptHash/version)碰撞判定。
 *  node:sqlite 报 ERR_SQLITE_ERROR,better-sqlite3 报 SQLITE_CONSTRAINT_*——以消息里的表名为准,两种驱动都覆盖。 */
function isGeneratedAssetsUniqueError(error) {
  const message = String(error?.message ?? '')
  return message.includes('UNIQUE constraint failed: generated_assets.')
}

/* §一 皮肤帧集:5 帧全数 succeeded 后由确定性脚本组装透明 GIF。
   帧 variant = `${skinId}:${frame}`;GIF variant = `${skinId}:gif`(展示台优先取动图)。 */
export const SKIN_FRAME_IDS = ['idle', 'blink', 'sway', 'strum', 'celebrate']

function skinGifRelativePath(task, skinId) {
  const characterScope = task.character_id ? `characters/${safeSegment(task.character_id)}/` : ''
  return `${safeSegment(task.user_id)}/${safeSegment(task.world_id)}/${characterScope}${safeSegment(task.generation_version)}/skin-${safeSegment(skinId)}-gif.gif`
}

function skinGifPromptHash(task, skinId) {
  return hashString(`${skinId}|gif|${task.character_id ?? ''}|${task.generation_version}`)
}

/**
 * Requeue the cheap derived GIF assembly for a master that was already
 * generated before a worker restart.  This never calls the image provider;
 * the queue consumer only runs the deterministic local assembly step.
 */
export function enqueueSkinGifAssembly(db, master, now = nowIso()) {
  const skinId = String(master?.variant ?? '').replace(/:master$/, '')
  if (!skinId || master?.kind !== 'skin' || !master?.asset_path) return { created: false, task: null }
  return enqueueGeneration(db, {
    userId: master.user_id,
    worldId: master.world_id,
    characterId: master.character_id ?? undefined,
    kind: 'skin',
    variant: `${skinId}:gif`,
    generationVersion: master.generation_version,
    promptHash: skinGifPromptHash(master, skinId),
  }, { now })
}

function assembleSkinMasterGif(db, task, ctx) {
  const skinId = String(task.variant ?? '').replace(/:master$/, '')
  if (!skinId || !task.asset_path) return false
  const mediaRoot = resolveMediaDir(ctx.mediaDir)
  const masterPath = path.join(mediaRoot, task.asset_path)
  if (!fs.existsSync(masterPath)) return false
  const gifRelative = skinGifRelativePath(task, skinId)
  const gifAbsolute = path.join(mediaRoot, gifRelative)
  fs.mkdirSync(path.dirname(gifAbsolute), { recursive: true })
  const framesDir = fs.mkdtempSync(path.join(path.dirname(gifAbsolute), '.skin-frames-'))
  const gifTemp = path.join(framesDir, 'assembled.gif')
  try {
    const python = process.env.PYTHON ?? 'python3'
    const makeFrames = path.resolve(process.cwd(), 'scripts/make-skin-gif-frames.py')
    const assemble = path.resolve(process.cwd(), 'scripts/assemble-skin-gif.py')
    let source = masterPath
    if (path.extname(masterPath).toLowerCase() !== '.png') {
      const cutout = path.join(framesDir, 'master.png')
      const cut = spawnSync(python, [path.resolve(process.cwd(), 'scripts/cutout_uniform_bg.py'), masterPath, cutout], { timeout: 60000 })
      if (cut.status !== 0) return false
      source = cutout
    }
    const made = spawnSync(python, [makeFrames, source, framesDir], { timeout: 60000 })
    if (made.status !== 0) return false
    const frames = Array.from({ length: 5 }, (_, index) => path.join(framesDir, `phase-${index}.png`))
    const assembled = spawnSync(python, [assemble, gifTemp, ...frames], { timeout: 60000 })
    if (assembled.status !== 0 || !fs.existsSync(gifTemp)) return false
    fs.renameSync(gifTemp, gifAbsolute)
    const finishedAt = ctx.clock()
    const variant = `${skinId}:gif`
    const id = assetIdempotencyKey({ userId: task.user_id, worldId: task.world_id,
      generationVersion: task.generation_version, characterId: task.character_id,
      kind: 'skin', variant, promptHash: skinGifPromptHash(task, skinId) })
    db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, character_id, kind, variant, status,
      prompt_hash, input_hash, generation_version, provider, model_version, asset_path, mime_type,
      created_at, updated_at, finished_at)
      VALUES(?, ?, ?, ?, 'skin', ?, 'succeeded', ?, ?, ?, 'minimax', ?, ?, 'image/gif', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = 'succeeded', asset_path = excluded.asset_path,
        mime_type = 'image/gif', error_code = NULL, error_message = NULL,
        updated_at = excluded.updated_at, finished_at = excluded.finished_at`)
      .run(id, task.user_id, task.world_id, task.character_id, variant,
        skinGifPromptHash(task, skinId), hashString(`${skinId}|gif|${task.asset_path}`),
        task.generation_version, task.model_version ?? MINIMAX_IMAGE_DEFAULT_MODEL, gifRelative, finishedAt, finishedAt, finishedAt)
    return true
  } finally {
    fs.rmSync(framesDir, { recursive: true, force: true })
  }
}

/** 历史五帧任务兼容:帧集齐即组装 GIF(确定性,重复组装安全)。 */
export function maybeAssembleSkinGif(db, task, ctx) {
  if (task.kind !== 'skin') return false
  const [skinId, frame] = String(task.variant ?? '').split(':')
  /* A derived :gif row is retried by the same queue after an assembly
     failure.  Frame rows call this function when each new frame succeeds. */
  if (!skinId || (!SKIN_FRAME_IDS.includes(frame) && frame !== 'gif')) return false
  const frames = db.prepare(`SELECT variant, asset_path, status, model_version FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND character_id IS ? AND kind = 'skin' AND generation_version = ?
      AND variant IN (${SKIN_FRAME_IDS.map((entry) => `'${skinId}:${entry}'`).join(',')})`)
    .all(task.user_id, task.world_id, task.character_id ?? null, task.generation_version)
  if (frames.length < SKIN_FRAME_IDS.length || frames.some((row) => row.status !== 'succeeded' || !row.asset_path)) return false
  const mediaRoot = resolveMediaDir(ctx.mediaDir)
  const framePaths = SKIN_FRAME_IDS.map((entry) => {
    const row = frames.find((candidate) => candidate.variant === `${skinId}:${entry}`)
    return path.join(mediaRoot, row.asset_path)
  })
  if (!framePaths.every((file) => fs.existsSync(file))) return false
  const sourceModel = frames.find((row) => row.model_version)?.model_version ?? MINIMAX_IMAGE_DEFAULT_MODEL
  const gifRelative = skinGifRelativePath(task, skinId)
  const gifAbsolute = path.join(mediaRoot, gifRelative)
  fs.mkdirSync(path.dirname(gifAbsolute), { recursive: true })
  const script = path.resolve(process.cwd(), 'scripts/assemble-skin-gif.py')
  const assembled = spawnSync(process.env.PYTHON ?? 'python3', [script, gifAbsolute, ...framePaths], { timeout: 60000 })
  if (assembled.status !== 0 || !fs.existsSync(gifAbsolute)) {
    /* Keep a visible, retryable derived task.  The five source frames stay
       succeeded; only GIF assembly failed, so the worker can retry the cheap
       deterministic step without charging the image provider again. */
    const failedAt = ctx.clock()
    const gifVariant = `${skinId}:gif`
    const gifId = assetIdempotencyKey({
      userId: task.user_id, worldId: task.world_id, generationVersion: task.generation_version,
      characterId: task.character_id ?? undefined, kind: 'skin', variant: gifVariant,
      promptHash: skinGifPromptHash(task, skinId),
    })
    db.prepare(`INSERT INTO generated_assets(
        id, user_id, world_id, character_id, equipment_id, kind, variant, status,
        prompt_hash, input_hash, generation_version, provider, model_version,
        error_code, error_message, created_at, updated_at, finished_at)
      VALUES(?, ?, ?, ?, NULL, 'skin', ?, 'failed', ?, ?, ?, 'minimax', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = 'failed', error_code = excluded.error_code,
        error_message = excluded.error_message, updated_at = excluded.updated_at,
        finished_at = excluded.finished_at`)
      .run(gifId, task.user_id, task.world_id, task.character_id ?? null, gifVariant,
        skinGifPromptHash(task, skinId), hashString(`${skinId}|gif|${framePaths.join('|')}`),
        task.generation_version, sourceModel, 'SKIN_GIF_ASSEMBLY_FAILED',
        String(assembled.stderr || '透明 GIF 组装失败').slice(0, 500), failedAt, failedAt, failedAt)
    return false
  }
  const finishedAt = ctx.clock()
  const gifVariant = `${skinId}:gif`
  const gifId = assetIdempotencyKey({
    userId: task.user_id, worldId: task.world_id, generationVersion: task.generation_version,
    characterId: task.character_id ?? undefined, kind: 'skin', variant: gifVariant,
    promptHash: skinGifPromptHash(task, skinId),
  })
  db.prepare(`INSERT INTO generated_assets(
      id, user_id, world_id, character_id, equipment_id, kind, variant, status,
      prompt_hash, input_hash, generation_version, provider, model_version, asset_path, mime_type,
      created_at, updated_at, finished_at)
    VALUES(?, ?, ?, ?, NULL, 'skin', ?, 'succeeded', ?, ?, ?, 'minimax', ?, ?, 'image/gif', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET asset_path = excluded.asset_path, status = 'succeeded',
      mime_type = 'image/gif', updated_at = excluded.updated_at, finished_at = excluded.finished_at`)
    .run(gifId, task.user_id, task.world_id, task.character_id ?? null, gifVariant,
      skinGifPromptHash(task, skinId), hashString(`${skinId}|gif|${framePaths.join('|')}`),
      task.generation_version, sourceModel, gifRelative, finishedAt, finishedAt, finishedAt)
  return true
}

async function runTask(db, task, ctx) {
  try {
    /* 角色基础图可生成待审批的新版本；其他角色衍生图必须锁定当前 approved 版本。
       过期任务直接失败，不能拿新版基础图生成旧版动作，也不调用付费供应商。 */
    if (task.character_id && task.kind !== 'character-base') {
      const character = db.prepare('SELECT approved_version FROM user_characters WHERE id = ? AND user_id = ?')
        .get(task.character_id, task.user_id)
      if (character?.approved_version && task.generation_version !== character.approved_version) {
        const error = new Error('角色已更新，该动作任务的版本已过期')
        error.code = 'CHARACTER_VERSION_STALE'
        throw error
      }
    }
    /* Derived GIF retries never call MiniMax.  They only rerun the local,
       deterministic Pillow assembly once the five approved frames exist. */
    if (task.kind === 'skin' && String(task.variant ?? '').endsWith(':gif')) {
      const master = db.prepare(`SELECT * FROM generated_assets WHERE user_id = ? AND world_id = ?
        AND character_id = ? AND generation_version = ? AND kind = 'skin' AND variant = ?
        AND status = 'succeeded' ORDER BY created_at DESC LIMIT 1`)
        .get(task.user_id, task.world_id, task.character_id,
          task.generation_version, `${String(task.variant).slice(0, -4)}:master`)
      if (!(master ? assembleSkinMasterGif(db, master, ctx) : maybeAssembleSkinGif(db, task, ctx))) {
        const error = new Error('皮肤动图组装失败，稍后会自动重试')
        error.code = 'SKIN_GIF_ASSEMBLY_FAILED'
        throw error
      }
      return { id: task.id, status: 'succeeded' }
    }
    /* 位图统一层:实际生成委托 MiniMax 主链(格式/透明按 kind,见 formatSpecFor),
       重试/幂等/版本记录/诚实失败口径与直接调用方(知识卡/海报/宝箱)一致。 */
    const provider = createImageProvider({
      db,
      fetchImpl: ctx.fetchImpl,
      mediaDir: ctx.mediaDir,
      pipeline: ctx.deps,
      maxTokens: ctx.limits.perTaskMaxTokens,
    })
    const worldRow = db.prepare('SELECT profile_json FROM world_profiles WHERE user_id = ?').get(task.user_id)
    const worldProfile = worldRow ? JSON.parse(worldRow.profile_json) : null
    const profile = profileForCharacterTask(db, task, worldProfile)
    /* 队列行是 snake_case:显式映射 camelCase 契约字段,角色归属/补充要求真正进入提示词
       (此前直接传行对象,buildSceneSpecPrompt 读 camelCase 恒为 undefined,两行实际从未生效) */
    const promptTask = { ...task, characterId: task.character_id, equipmentSnapshotJson: task.equipment_snapshot_json }
    /* 分 kind 详细英文提示词(asset-prompts.mjs,单一事实来源):MiniMax 是低阶生图模型,
       主体身份/姿态/构图/禁令必须写全;custom_prompt(用户已确认)作为外观最高优先级拼入。 */
    const customPrompt = characterCustomPromptOf(db, task)
    const spec = formatSpecFor(task.kind)
    const prompt = buildDetailedAssetPrompt({ profile, task: promptTask, customPrompt, transparent: spec.transparent })
    const characterVersion = characterVersionOf(db, task)
    const dims = dimensionsFor(task.kind)
    const anchorPaths = characterAnchorPaths(db, task, resolveMediaDir(ctx.mediaDir))
    const equipmentSnapshot = task.equipment_snapshot_json
      ? (() => { try { return JSON.parse(task.equipment_snapshot_json) } catch { return null } })()
      : null
    if ((task.kind === 'skin' || (task.kind === 'equipment' && equipmentSnapshot?.contact === 'body')) && anchorPaths.length === 0) {
      const error = new Error('贴身装备缺少已批准角色参考图，无法保证身份一致')
      error.code = 'CHARACTER_REFERENCE_UNAVAILABLE'
      throw error
    }
    const result = await provider.generate({
      task: {
        userId: task.user_id,
        worldId: task.world_id,
        characterId: characterVersion ? task.character_id : undefined,
        characterVersion,
        generationVersion: task.generation_version,
        kind: task.kind,
        variant: task.variant,
        idempotencyKey: task.id,
      },
      prompt,
      referenceAssetPaths: anchorPaths,
      width: dims.width,
      height: dims.height,
      format: spec.format,
      transparent: spec.transparent,
      assetId: task.id,
      /* 队列路径契约:userId/worldId/kind-variant.<format>,扩展名随位图格式(MiniMax 降级时链自动换 .jpg) */
      assetRelativePath: assetRelativePath(task, spec.format),
    })
    // 只在仍 running 时落成功:运行中被取消的任务保持 cancelled。
    // prompt_hash 同步为真实提示词哈希——购买等外部入队行可能先写了占位哈希(P5/P7 接缝)。
    // provider/format 如实落库:扩展名由真实返回格式决定。
    const finishedAt = ctx.clock()
    const realPromptHash = hashString(prompt)
    let succeeded
    try {
      succeeded = db.prepare(`UPDATE generated_assets
        SET status = 'succeeded', asset_path = ?, width = ?, height = ?, format = ?,
            mime_type = ?, provider = ?, model_version = ?, prompt_hash = ?, input_hash = ?,
            error_code = NULL, error_message = NULL, finished_at = ?, updated_at = ?
        WHERE id = ? AND status = 'running'`)
        .run(result.assetPath, result.width, result.height, result.format ?? spec.format, result.mimeType ?? null,
          result.provider ?? 'minimax', result.modelVersion, realPromptHash, result.inputHash ?? task.input_hash ?? realPromptHash, finishedAt, finishedAt, task.id)
    } catch (error) {
      if (!isGeneratedAssetsUniqueError(error)) throw error
      /* 购买占位行成功后已把 prompt_hash 改写为真实哈希;之后重复入队的孪生行(仍是占位
         哈希)再次成功时,同样的改写会撞 generated_assets 唯一索引(P5/P7 接缝)。撞键不是
         生成失败:复用同角色作用域已有素材行的成品,本行保留占位哈希落成功,SQLite 原文
         不进 error_message(用户卡片只看友好文案,原始错误仍可从服务端日志排查)。 */
      const twin = db.prepare(`SELECT id, status, asset_path FROM generated_assets
        WHERE user_id = ? AND world_id = ? AND character_id IS ? AND kind = ? AND variant = ?
          AND prompt_hash = ? AND generation_version = ? AND id != ?
        ORDER BY created_at DESC LIMIT 1`)
        .get(task.user_id, task.world_id, task.character_id ?? null, task.kind, task.variant, realPromptHash, task.generation_version, task.id)
      const adoptedPath = twin?.status === 'succeeded' && twin.asset_path ? twin.asset_path : result.assetPath
      succeeded = db.prepare(`UPDATE generated_assets
        SET status = 'succeeded', asset_path = ?, width = ?, height = ?, format = ?,
            mime_type = ?, provider = ?, model_version = ?, input_hash = ?,
            error_code = NULL, error_message = NULL, finished_at = ?, updated_at = ?
        WHERE id = ? AND status = 'running'`)
        .run(adoptedPath, result.width, result.height, result.format ?? spec.format, result.mimeType ?? null,
          result.provider ?? 'minimax', result.modelVersion, result.inputHash ?? task.input_hash ?? realPromptHash, finishedAt, finishedAt, task.id)
    }
    /* §一 皮肤:帧集齐即组装透明 GIF(展示台优先取动图) */
    if (succeeded.changes === 1 && task.kind === 'skin') {
      if (String(task.variant).endsWith(':master')) {
        const completed = assembleSkinMasterGif(db, { ...task, asset_path: result.assetPath, model_version: result.modelVersion }, ctx)
        if (!completed) {
          const failedAt = ctx.clock()
          const skinId = String(task.variant).slice(0, -7)
          const variant = `${skinId}:gif`
          const id = assetIdempotencyKey({ userId: task.user_id, worldId: task.world_id,
            generationVersion: task.generation_version, characterId: task.character_id,
            kind: 'skin', variant, promptHash: skinGifPromptHash(task, skinId) })
          db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, character_id, kind, variant,
            status, prompt_hash, input_hash, generation_version, provider, error_code,
            error_message, created_at, updated_at, finished_at)
            VALUES(?, ?, ?, ?, 'skin', ?, 'failed', ?, ?, ?, 'minimax',
              'SKIN_GIF_ASSEMBLY_FAILED', '皮肤动图组装失败，可重试', ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET status = 'failed', error_code = excluded.error_code,
              error_message = excluded.error_message, updated_at = excluded.updated_at,
              finished_at = excluded.finished_at`)
            .run(id, task.user_id, task.world_id, task.character_id, variant,
              skinGifPromptHash(task, skinId), hashString(`${skinId}|gif|${result.assetPath}`),
              task.generation_version, failedAt, failedAt, failedAt)
        }
      } else maybeAssembleSkinGif(db, task, ctx)
    }
    /* 角色素材审批状态机(计划A §6):生成成功不直接生效,写入角色行 pending_* 待用户确认;
       仅当成功落库(changes=1)且该任务仍是角色当前素材任务(idle_asset_id 指向它)时写入,
       避免被取消的任务或被更新的 regenerate 反超后旧结果回写。 */
    if (task.kind === 'character-base' && succeeded.changes === 1) {
      db.prepare(`UPDATE user_characters
        SET pending_asset_id = ?, pending_version = ?, updated_at = ?
        WHERE idle_asset_id = ? AND user_id = ?`)
        .run(task.id, task.generation_version, finishedAt, task.id, task.user_id)
    }
    return { id: task.id, status: 'succeeded' }
  } catch (error) {
    const code = error.code ?? 'GENERATION_FAILED'
    // 图片服务不可用 → 占位素材(failed + fallback_path),绝不伪装成生成成功。
    const fallbackPath = (code === 'KIMI_UNAVAILABLE' || code === 'MINIMAX_UNAVAILABLE' || code === IMAGE_ALL_UNAVAILABLE)
      ? ensurePlaceholder(ctx.mediaDir)
      : task.fallback_path
    failTask(db, task, code, error.message, fallbackPath, ctx.clock())
    return { id: task.id, status: 'failed', errorCode: code }
  }
}

/**
 * 处理生成队列:取 queued/pending + 未超重试上限的 failed,尊重每用户并发上限。
 * 返回 { processed, results }。测试可注入 fetchImpl / now(固定值或时钟函数) / mediaDir / deps。
 */
export async function processGenerationQueue(db, options = {}) {
  const { limit = 5, fetchImpl, now, mediaDir, deps = {} } = options
  // Read the clock at each transition, not once per batch: supplier I/O and
  // preceding tasks must be reflected in started_at/finished_at. Fixed now
  // remains supported for existing deterministic callers/tests.
  const clock = typeof now === 'function' ? now : now === undefined ? nowIso : () => now
  /* P5c 受控运维:暂停 AI 消费时整队不拾取,任务保持 queued/pending(恢复后自然执行) */
  try { if (getEffectiveValue(db, 'ai.paused') === true) return { processed: 0, results: [], paused: true } } catch { /* 配置缺失不阻塞 */ }
  const limits = getGenerationLimits(db)
  const candidates = db.prepare(`SELECT * FROM generated_assets
    WHERE status IN ('queued', 'pending') OR (status = 'failed' AND retry_count < ?)
    ORDER BY created_at ASC LIMIT ?`)
    .all(limits.maxRetries, Math.max(limit * 4, 20))
  const results = []
  for (const candidate of candidates) {
    if (results.length >= limit) break
    const running = db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND status = 'running'")
      .get(candidate.user_id).n
    if (running >= limits.concurrency) continue
    const claimed = claimTask(db, candidate, limits, clock())
    if (!claimed) continue
    results.push(await runTask(db, claimed, { fetchImpl, clock, mediaDir, deps, limits }))
  }
  return { processed: results.length, results }
}
