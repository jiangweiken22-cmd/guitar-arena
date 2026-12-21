/**
 * P7 双卡片海报域逻辑(计划 §13 双卡片海报 / §18 海报视觉卡提示词模板)。
 *
 * - PosterBundle 持久化:poster_bundles 表由中央 schema server/db.mjs 在启动时迁移；
 *   ensurePosterBundleTables 仅保留为测试/极简调用方的兼容守卫。
 *   行内容:id/userId/visualAssetPath/textCardData(json)/characterSnapshot(json)/
 *   theme/modelVersion/promptHash/createdAt + status/error_message(诚实失败)。
 * - 角色绑定:默认当前主角;可选任意配角(characterId)或历史角色版本快照
 *   (snapshotId → character_snapshots 行,计划 §3 内容快照)。快照冻结
 *   characterId/characterVersion/name/role/assetUrl——换主角后历史海报保持原角色,不重渲染。
 * - 视觉卡:统一走 MiniMax 位图主链(kind='poster-visual');提示词按计划 §18
 *   「海报视觉卡」模板,构图留白写进 prompt;
 *   无 Key 或输出异常一律 status='failed' + 脱敏错误,绝不伪造成功。
 * - 文字卡:textCardData 由服务端组装(日期/昵称/曲目/分钟/连续天数/点评摘要/做得好/
 *   下次重点/当前技能/主角头像/主题色),前端负责排版;点评类字段取自最近一次
 *   视频点评(ai_review_json),没有就为 null,绝不编造。
 * - 计时只产出「分钟」,绝不伪装成准确率(计划硬性禁令)。
 * - 测试注入点:configurePosterBundleDeps({ fetchImpl, mediaDir });生产缺省全局 fetch
 *   与 env MEDIA_DIR。MiniMax Key 只由服务端配置读取,本文件不接触。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { drawRgba } from './rgba-composite.mjs'
import { getRoster, isRetiredCharacter } from './characters.mjs'
import { nowIso } from './db.mjs'
import { lookupIdempotentResult, runIdempotent, withIdempotencyLock } from './idempotency.mjs'
import { createImageProvider } from './image-provider.mjs'
import { resolveMediaDir } from './generation.mjs'
import { localDateInZone, practiceSecondsByProfileDate, resolveTimezone } from './routes-practice.mjs'
import { SKILL_BY_ID } from './skills-catalog.mjs'
import { callKimiVisionJson } from './kimi.mjs'
import { detectRasterMetadata } from './minimax-image.mjs'
import { POSTER_THEMES } from './catalog.mjs'
import { isThemeEnabled } from './content.mjs'

/* ── 表(幂等;不动 db.mjs 中央 schema) ── */

export function ensurePosterBundleTables(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS poster_bundles(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  character_id TEXT NOT NULL,
  character_version TEXT NOT NULL,
  character_snapshot_json TEXT NOT NULL,
  text_card_json TEXT NOT NULL,
  theme TEXT NOT NULL,
  visual_asset_path TEXT,
  visual_mime_type TEXT,
  visual_width INTEGER,
  visual_height INTEGER,
  title TEXT,
  status TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  model_version TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_poster_bundles_user ON poster_bundles(user_id);
`)
  /* 旧库可能已创建 poster_bundles,CREATE TABLE IF NOT EXISTS 不会补标题列。 */
  const columns = new Set(db.prepare('PRAGMA table_info(poster_bundles)').all().map((column) => column.name))
  if (!columns.has('title')) db.exec('ALTER TABLE poster_bundles ADD COLUMN title TEXT')
}

/* ── 测试注入点(生产不需要调用) ── */

const bundleDeps = { fetchImpl: undefined, mediaDir: undefined }

export function configurePosterBundleDeps(overrides = {}) {
  if ('fetchImpl' in overrides) bundleDeps.fetchImpl = overrides.fetchImpl
  if ('mediaDir' in overrides) bundleDeps.mediaDir = overrides.mediaDir
  return { ...bundleDeps }
}

/* ── 常量 ── */

/** 生成任务 kind(计划 §16 任务元数据;本模块唯一用途)。 */
export const POSTER_BUNDLE_KIND = 'poster-visual'
/** 视觉卡尺寸:横版海报,与既有海报装饰 SVG 同尺寸。 */
export const POSTER_BUNDLE_DIMENSIONS = { width: 1536, height: 1024 }
/** 文字卡主题色兜底:品牌主色(计划 §6 --primary)。 */
export const POSTER_BUNDLE_FALLBACK_THEME_COLOR = '#5B67D8'

const BUILTIN_CHARACTER_ASSETS = {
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
}

/*
 * 海报的角色锚定需要完整的 RGB 立绘。透明头像适合页面叠层，但在
 * image-01-live 的 subject_reference 中容易丢失服装和身体比例；一一女王
 * 使用经过审核的全帧参考。
 */
const POSTER_BUILTIN_CHARACTER_ASSETS = {
  ...BUILTIN_CHARACTER_ASSETS,
  'yiyi-queen': 'avatar-legacy-yiyi-queen-fullframe-20261005.png',
}

/** Copy a reviewed built-in character into private media for subject_reference. */
function copyBuiltinCharacterReference(character, mediaDir, assets) {
  if (!character || !['default', 'legacy'].includes(character.source)) return null
  const fileName = assets[character.template_id]
  if (!fileName) return null
  const relative = `builtins/characters/${fileName}`
  const target = path.resolve(resolveMediaDir(mediaDir), relative)
  if (fs.existsSync(target)) return `/media/${relative}`
  const source = path.resolve(process.cwd(), 'public/assets/generated', fileName)
  if (!fs.existsSync(source)) return null
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
  return `/media/${relative}`
}

export function builtinCharacterReference(character, mediaDir = bundleDeps.mediaDir) {
  return copyBuiltinCharacterReference(character, mediaDir, BUILTIN_CHARACTER_ASSETS)
}

/** Poster-only reference: reviewed full-frame yiyi anchor. */
export function posterBuiltinCharacterReference(character, mediaDir = bundleDeps.mediaDir) {
  return copyBuiltinCharacterReference(character, mediaDir, POSTER_BUILTIN_CHARACTER_ASSETS)
}

/** Select the poster-only anchor without changing the avatar used by the UI. */
export function posterReferenceAssetUrl(character, snapshot, mediaDir = bundleDeps.mediaDir) {
  if (character?.source === 'legacy' && character.template_id === 'yiyi-queen') {
    return posterBuiltinCharacterReference(character, mediaDir) ?? snapshot?.assetUrl ?? null
  }
  return snapshot?.assetUrl ?? null
}

const QUEEN_POSTER_REFERENCE = 'avatar-legacy-yiyi-queen-fullframe-20261005.png'

/** Make a scene-only prompt; the approved queen is composited after generation. */
export function buildPosterBackgroundPrompt({ worldTheme, themeStyle, practiceMood, guitarType, stageDescription, themePalette }) {
  return [
    '生成一张横版吉他练习主题海报的完整场景背景，供后期合成固定角色立绘。',
    `世界主题:${worldTheme}。`,
    themeStyle ? `主题风格:${themeStyle}。` : '',
    `练习氛围:${practiceMood}。`,
    `吉他类型:${guitarType}。`,
    `场景:${stageDescription}。`,
    `颜色:${themePalette.join(' / ')}。`,
    '画面右侧预留干净、平整、连续的角色站位区域，地面落点靠近底边；左侧保留适合后期排版的低细节留白。',
    '只生成环境背景、景物、光线与地面；禁止任何人物、动物、角色、玩偶、雕像、人物剪影、脸、肢体或角色插画。',
    '禁止文字、字母、数字、Logo、水印、相框和 UI。背景必须细节丰富、光照完整且适合角色自然站立。',
  ].filter(Boolean).join('\n')
}

/** Remove only the edge-connected cream matte from the reviewed full-frame PNG. */
function queenReferenceRgba(bytes) {
  const image = PNG.sync.read(bytes)
  const { width, height, data } = image
  const bg = [0, 1, 2].map((channel) => {
    let total = 0
    let count = 0
    for (const [cx, cy] of [[2, 2], [width - 3, 2], [2, height - 3], [width - 3, height - 3]]) {
      for (let y = cy - 1; y <= cy + 1; y += 1) for (let x = cx - 1; x <= cx + 1; x += 1) {
        total += data[(y * width + x) * 4 + channel]
        count += 1
      }
    }
    return total / count
  })
  const total = width * height
  const background = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const index = y * width + x
    if (background[index]) return
    const offset = index * 4
    if (Math.max(Math.abs(data[offset] - bg[0]), Math.abs(data[offset + 1] - bg[1]), Math.abs(data[offset + 2] - bg[2])) > 34) return
    background[index] = 1
    queue[tail++] = index
  }
  for (let x = 0; x < width; x += 1) { push(x, 0); push(x, height - 1) }
  for (let y = 0; y < height; y += 1) { push(0, y); push(width - 1, y) }
  while (head < tail) {
    const index = queue[head++]
    const x = index % width
    const y = (index / width) | 0
    push(x - 1, y); push(x + 1, y); push(x, y - 1); push(x, y + 1)
  }
  let minX = width; let minY = height; let maxX = -1; let maxY = -1
  for (let index = 0; index < total; index += 1) {
    const offset = index * 4
    if (background[index]) {
      data[offset + 3] = 0
      continue
    }
    const x = index % width
    const y = (index / width) | 0
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    const touches = (x > 0 && background[index - 1]) || (x + 1 < width && background[index + 1])
      || (y > 0 && background[index - width]) || (y + 1 < height && background[index + width])
    if (touches) {
      const distance = Math.max(Math.abs(data[offset] - bg[0]), Math.abs(data[offset + 1] - bg[1]), Math.abs(data[offset + 2] - bg[2]))
      data[offset + 3] = Math.round(255 * Math.max(0.35, Math.min(1, distance / 68)))
    }
  }
  if (maxX <= minX || maxY <= minY || (maxX - minX) < width / 5 || (maxY - minY) < height / 3) {
    throw Object.assign(new Error('一一女王参考图未能可靠去除背景'), { code: 'POSTER_COMPOSITE_FAILED' })
  }
  const cropped = new PNG({ width: maxX - minX + 1, height: maxY - minY + 1 })
  for (let y = 0; y < cropped.height; y += 1) {
    const from = ((minY + y) * width + minX) * 4
    data.copy(cropped.data, y * cropped.width * 4, from, from + cropped.width * 4)
  }
  return cropped
}

/** Deterministically place the approved queen over an image-01-live scene. */
export function compositeQueenPoster(backgroundBytes, queenReferenceBytes) {
  const metadata = detectRasterMetadata(backgroundBytes)
  const scene = metadata.format === 'png'
    ? PNG.sync.read(backgroundBytes)
    : (() => { const decoded = jpeg.decode(backgroundBytes, { useTArray: true }); return { width: decoded.width, height: decoded.height, data: Buffer.from(decoded.data) } })()
  // Image providers may return a different pixel size than requested while
  // preserving the requested aspect ratio. Composite against the actual canvas.
  const { width, height } = scene
  const queen = queenReferenceRgba(queenReferenceBytes)
  const scale = Math.min(height * 0.91 / queen.height, width * 0.58 / queen.width)
  const drawWidth = Math.max(1, Math.round(queen.width * scale))
  const drawHeight = Math.max(1, Math.round(queen.height * scale))
  const left = Math.round(width * 0.69 - drawWidth / 2)
  const top = height - drawHeight - Math.round(height * 0.015)
  drawRgba(scene, queen, { left, top, width: drawWidth, height: drawHeight, scale })
  return PNG.sync.write(scene)
}

function writePosterComposite(mediaRoot, backgroundPath, characterPath, bundleId) {
  const root = path.resolve(mediaRoot)
  const safeRelative = (value) => {
    const text = String(value)
    const full = path.resolve(root, text)
    const relative = path.relative(root, full)
    if (!text || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('海报合成路径不合法')
    return { full, relative }
  }
  const background = safeRelative(backgroundPath)
  const character = safeRelative(characterPath)
  const output = safeRelative(`${background.relative.replace(/\.[^.]+$/, '')}-queen-${bundleId}.png`)
  const bytes = compositeQueenPoster(fs.readFileSync(background.full), fs.readFileSync(character.full))
  fs.mkdirSync(path.dirname(output.full), { recursive: true })
  fs.writeFileSync(output.full, bytes)
  const metadata = detectRasterMetadata(bytes)
  return { assetPath: output.relative, ...metadata }
}

/** 错误消息保险丝:kimi-image 已脱敏,这里再抹一遍 env Key 并截断,双保险。 */
function redactError(message) {
  let out = String(message ?? '未知错误')
  for (const key of [process.env.MOONSHOT_API_KEY, process.env.MINIMAX_API_KEY]) {
    if (key) out = out.split(key).join('***')
  }
  return out.slice(0, 300)
}

function parseJsonArray(text) {
  try {
    const value = JSON.parse(text ?? '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text ?? 'null')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/* ── 角色快照(计划 §3 CharacterSnapshot;冻结版本,历史不重渲染) ── */

function findCharacter(db, userId, id) {
  return db.prepare('SELECT * FROM user_characters WHERE id = ? AND user_id = ?').get(id, userId) ?? null
}

/** 当前素材 URL:生成成功 → asset_path,否则 fallback 占位;都没有则为 null(诚实)。 */
function characterAssetUrl(db, character) {
  if (!character?.approved_asset_id) return null
  const task = db.prepare(`SELECT asset_path FROM generated_assets
    WHERE id = ? AND user_id = ? AND kind = 'character-base'
      AND status = 'succeeded' AND character_id = ? AND generation_version = ?`)
    .get(character.approved_asset_id, character.user_id, character.id, character.approved_version ?? character.asset_version)
  return task?.asset_path ? `/media/${task.asset_path}` : null
}

/** 由角色当前状态构造快照(角色行不复制,快照进海报行后不再随角色变化)。 */
export function buildCharacterSnapshot(db, character, role) {
  return {
    characterId: character.id,
    characterVersion: character.approved_version ?? character.asset_version,
    name: character.name,
    role,
    assetUrl: characterAssetUrl(db, character),
  }
}

/**
 * 解析海报出场角色:
 * - snapshotId:使用历史角色版本快照(character_snapshots 行),版本/名字/头像以快照为准;
 * - characterId:任意主角/配角/候选角色,快照取角色当前状态;
 * - 都不传:当前主角(花名册 activeProtagonistId)。
 * 返回 { character, snapshot };失败返回 { status, error }(不进幂等记录,修正后可同键重试)。
 */
export function resolvePosterCharacter(db, userId, { characterId, snapshotId } = {}) {
  if (snapshotId) {
    const snap = db.prepare('SELECT * FROM character_snapshots WHERE id = ? AND user_id = ?').get(snapshotId, userId)
    if (!snap) return { status: 404, error: '角色快照不存在' }
    const character = findCharacter(db, userId, snap.character_id)
    if (!character || isRetiredCharacter(character)) return { status: 404, error: '角色快照对应的角色已不存在' }
    /* A legacy snapshot may contain an old asset_url string. Re-prove that the
       referenced file is this user's approved character-base asset before it
       is sent as a MiniMax subject reference; otherwise use no reference. */
    let assetUrl = null
    if (snap.asset_url) {
      const assetPath = String(snap.asset_url).replace(/^\/media\//, '')
      const approved = db.prepare(`SELECT 1 FROM generated_assets
        WHERE user_id = ? AND character_id = ? AND kind = 'character-base'
          AND status = 'succeeded' AND asset_path = ?
          AND generation_version = ? LIMIT 1`)
        .get(userId, snap.character_id, assetPath, snap.character_version)
      if (approved) assetUrl = `/media/${assetPath}`
    }
    if (!assetUrl && snap.character_version === character.asset_version) assetUrl = builtinCharacterReference(character)
    if (!assetUrl) return { status: 409, error: '这个角色快照没有可验证的已确认形象，请重新选择当前角色' }
    return {
      character,
      snapshot: {
        characterId: snap.character_id,
        characterVersion: snap.character_version,
        name: snap.name,
        role: snap.role,
        assetUrl,
      },
    }
  }
  const roster = getRoster(db, userId)
  const targetId = characterId ?? roster?.activeProtagonistId ?? null
  if (!targetId) return { status: 409, error: '还没有出场角色，先到「我的角色」里选一个吧' }
  const character = findCharacter(db, userId, targetId)
  if (!character || isRetiredCharacter(character)) return { status: 404, error: '角色不存在' }
  const snapshot = buildCharacterSnapshot(db, character, character.role)
  if (!snapshot.assetUrl) snapshot.assetUrl = builtinCharacterReference(character)
  if (!snapshot.assetUrl) return { status: 409, error: '这个角色还没有已确认的形象，请先在角色管理中完成生成并确认' }
  return { character, snapshot }
}

/* ── 视觉卡提示词(计划 §18 海报视觉卡模板;入参须已做版权泛化) ── */

const POSTER_IDENTITY_LOCKS = {
  pangda: '胖哒必须是参考图的同一个黑白胖熊猫，圆脸黑眼圈、圆黑耳朵、短粗四肢；黄色连帽卫衣、棕色背包和木色吉他保持一致，不得换装或换物种。',
  'yiyi-queen': '一一女王必须是参考图的同一位角色：黑色刘海，缀蓝珠的侧麻花辫（单条），蓝色花形水晶皇冠，蓝色珠耳环，浅蓝星星蓬袖长裙（浅冰蓝色、布满细小星星纹样的轻盈公主蓬裙），浅蓝鞋子。裙子必须是轻盈的浅色公主裙/蓬裙，袖子必须明显蓬起，裙摆必须是宽大的浅蓝色长裙。严禁改成深蓝或藏蓝长袍、旗袍、汉服、斗篷、紧身礼服、短裙、无袖裙、纯色蓝裙或任何没有星星纹样和蓬袖结构的改款服装。不得改成另一位蓝裙人物。',
}

const POSTER_QC_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(['hasText', 'sameCharacter', 'wrongCharacter', 'extraCharacter', 'costumeMismatch', 'forbiddenCostume', 'hasScene', 'emptyBackground'].map((key) => [key, { type: 'boolean' }])),
  required: ['hasText', 'sameCharacter', 'wrongCharacter', 'extraCharacter', 'costumeMismatch', 'forbiddenCostume', 'hasScene', 'emptyBackground'],
  additionalProperties: false,
}

/** Reference alone is advisory; publish only a picture checked against the frozen approved identity. */
async function checkPosterIllustration({ db, userId, assetId, assetPath, referencePath }) {
  try {
    const mediaRoot = resolveMediaDir(bundleDeps.mediaDir)
    const imageUrl = (relative) => {
      const file = path.resolve(mediaRoot, relative)
      if (!file.startsWith(`${path.resolve(mediaRoot)}${path.sep}`)) throw new Error('Invalid media path')
      const bytes = fs.readFileSync(file)
      const webp = bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
      const mime = webp ? 'image/webp' : detectRasterMetadata(bytes).mimeType
      return `data:${mime};base64,${bytes.toString('base64')}`
    }
    const result = await callKimiVisionJson({
      db, userId, assetId, fetchImpl: bundleDeps.fetchImpl,
      schema: POSTER_QC_SCHEMA, schemaName: 'poster_identity_qc', maxTokens: 512, reasoningEffort: 'low',
      messages: [
        { role: 'system', content: '你是角色海报视觉质检员，只输出符合 JSON Schema 的 JSON。' },
        { role: 'user', content: [
          { type: 'text', text: '第一张为待发布海报，第二张为用户已确认且冻结版本的唯一角色参考。sameCharacter=海报中唯一角色的物种、脸型、眼睛、发型、身体比例与参考一致；wrongCharacter=换成其他人物；extraCharacter=出现参考之外的人物、动物或角色；costumeMismatch=服装主色、款式、皇冠、侧辫、耳环、背包等标志配饰与参考不符或应可见却缺失。对一一女王必须逐项核对：黑色刘海、缀蓝珠的单条侧麻花辫、蓝色花形水晶皇冠、蓝色珠耳环、浅冰蓝星星纹样、明显蓬袖、宽大长裙、浅蓝鞋子。只要出现深蓝/藏蓝长袍、旗袍、汉服、斗篷、紧身礼服、短裙、无袖裙、纯色蓝裙，或缺少星星纹样、蓬袖、宽大浅蓝裙摆，forbiddenCostume=true 且 costumeMismatch=true；不能因为都是蓝裙、同物种或类似风格就判为同一角色。hasText=任何汉字、字母、数字、气泡、标题、logo、水印，纯装饰音符不算文字。hasScene=有完整可辨识环境、地面、空间与光照；emptyBackground=空白或纯色空底。' },
          { type: 'image_url', image_url: { url: imageUrl(assetPath) } },
          { type: 'image_url', image_url: { url: imageUrl(referencePath) } },
        ] },
      ],
    })
    const verdict = result.json ?? {}
    if (POSTER_QC_SCHEMA.required.some((key) => typeof verdict[key] !== 'boolean')) throw new Error('Incomplete visual judgment')
    return verdict.sameCharacter && !verdict.wrongCharacter && !verdict.extraCharacter
      && !verdict.costumeMismatch && !verdict.forbiddenCostume && !verdict.hasText && verdict.hasScene && !verdict.emptyBackground
  } catch {
    throw Object.assign(new Error('海报画面质检暂时不可用，本次未发布，请稍后重试'), { code: 'POSTER_QC_UNAVAILABLE' })
  }
}

/**
 * 构造无文字视觉海报提示词。模板要点(计划 §18 原文结构):
 * 主角 + 世界主题 + 练习氛围 + 吉他类型 + 场景 + 颜色 + 构图留白 + 严禁文字 + 角色一致性。
 * themeStyle 为命中主题清单(POSTER_THEMES)时的色彩/氛围关键词,追加进提示词。
 */
export function buildPosterVisualPrompt({ snapshot, character, worldTheme, themeStyle, practiceMood, guitarType, stageDescription, themePalette }) {
  const appearance = [character?.species_or_type, character?.clothing,
    character?.personality ? `性格${character.personality}` : null].filter(Boolean).join('，')
    || (character ? '严格使用已确认的角色参考图' : '原创角色')
  const lines = [
    '生成一张无文字吉他练习主题视觉海报。',
    `主角:${snapshot.name}(${appearance})。`,
    `世界主题:${worldTheme}。`,
  ]
  const identity = POSTER_IDENTITY_LOCKS[character?.template_id ?? snapshot.characterId?.split('|').at(-1)]
  lines.push(identity ?? '只复制参考图中的同一角色，保持脸型、发型、物种、服装、主色、标志配饰和身体比例，不得重新设计角色。')
  if (character?.template_id === 'yiyi-queen' || snapshot.characterId?.split('|').at(-1) === 'yiyi-queen') {
    lines.push('一一女王服装硬锁：只能使用浅冰蓝色星星纹样蓬袖长裙和浅蓝鞋子；使用明亮浅蓝布料与宽大蓬裙轮廓。禁止深蓝/藏蓝长袍、旗袍、汉服、斗篷、紧身礼服、短裙、无袖裙、纯色蓝裙或任何改款礼服。')
  }
  lines.push('画面只允许这一位参考角色，不增加任何其他人物或动物；必须有完整场景背景。')
  if (themeStyle) lines.push(`主题风格:${themeStyle}。`)
  lines.push(
    `练习氛围:${practiceMood}。`,
    `吉他类型:${guitarType}。`,
    `场景:${stageDescription}。`,
    `颜色:${themePalette.join(' / ')}。`,
    '构图需要为后期叠加中文标题和点评留出干净留白。',
    '只生成视觉画面，不生成任何文字、汉字、字母、数字、Logo或水印。',
    '角色外观必须与参考角色一致。',
  )
  return lines.join('\n')
}

/* ── 文字卡数据(服务端组装,前端排版;没有的数据诚实为 null) ── */

function dayAdd(date, delta) {
  const base = new Date(`${date}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}

/** 连续天数:以 anchor 为最后一天向前逐日计数(与 routes-practice streakEndingAt 同口径)。 */
function streakEndingAtDates(dates, endDate) {
  let streak = 0
  let cursor = endDate
  while (dates.has(cursor)) {
    streak += 1
    cursor = dayAdd(cursor, -1)
  }
  return streak
}

/** 最近一次视频点评的摘要/做得好/下次重点;没有点评就全 null/空,绝不编造。 */
function neutralPosterReviewText(value) {
  if (typeof value !== 'string') return null
  const ageWords = [
    [0x5c0f, 0x5b9d, 0x8d1d], [0x5b9d, 0x8d1d], [0x5c0f, 0x670b, 0x53cb],
    [0x5c0f, 0x4e3b, 0x89d2], [0x5b69, 0x5b50],
  ].map((points) => String.fromCodePoint(...points)).join('|')
  const text = value.trim()
    .replace(new RegExp(`(^|[。！？!?；;\\n])\\s*(?:${ageWords})[，,：:！!\\s]+`, 'g'), '$1')
    .replace(new RegExp(`你(?:这个|这位)?(?:${ageWords})`, 'g'), '你')
  return text.trim() || null
}

function latestReviewSummary(db, userId) {
  const row = db.prepare(`SELECT ai_review_json FROM video_reviews
    WHERE user_id = ? AND ai_review_json IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`).get(userId)
  const review = parseJsonObject(row?.ai_review_json)
  if (!review) return { commentSummary: null, strengths: [], nextFocus: null }
  return {
    commentSummary: neutralPosterReviewText(review.summary),
    strengths: Array.isArray(review.strengths) ? review.strengths.map(neutralPosterReviewText).filter(Boolean).slice(0, 3) : [],
    nextFocus: Array.isArray(review.improvements) ? neutralPosterReviewText(review.improvements[0]) : null,
  }
}

/** 当前技能:有练习/确认证据的技能按证据数取前 3 个名称;没有则为空数组。 */
function currentSkillNames(db, userId) {
  const rows = db.prepare(`SELECT technique_id, COUNT(*) AS n FROM skill_evidence
    WHERE user_id = ? GROUP BY technique_id ORDER BY n DESC, technique_id LIMIT 3`).all(userId)
  return rows.map((row) => SKILL_BY_ID[row.technique_id]?.name).filter(Boolean)
}

/**
 * 组装文字卡数据(计划 §13 卡片二):
 * 日期/昵称/曲目/分钟/连续天数/点评摘要/做得好/下次重点/当前技能/主角头像/主题色。
 * 分钟由练习秒数换算,只是时长记录,不代表任何准确率。
 */
export function buildTextCardData(db, userId, { snapshot, themeName, themeColor }) {
  const timezone = resolveTimezone(db, userId)
  const today = localDateInZone(timezone, Date.now())
  const nickname = db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId)?.display_name ?? null
  const currentScore = db.prepare('SELECT title FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL').get(userId) ?? null
  const todaySeconds = practiceSecondsByProfileDate(db, userId, timezone).get(today) ?? 0
  const checkinDates = new Set(db.prepare('SELECT date FROM checkins WHERE user_id = ?').all(userId).map((row) => row.date))
  const anchor = checkinDates.has(today) ? today : dayAdd(today, -1)
  const streakDays = checkinDates.has(anchor) ? streakEndingAtDates(checkinDates, anchor) : 0
  const review = latestReviewSummary(db, userId)
  return {
    date: today,
    nickname,
    scoreTitle: currentScore?.title ?? null,
    minutesToday: Math.floor(todaySeconds / 60),
    streakDays,
    commentSummary: review.commentSummary,
    strengths: review.strengths,
    nextFocus: review.nextFocus,
    currentSkills: currentSkillNames(db, userId),
    protagonistAvatar: snapshot.assetUrl ?? null,
    themeColor,
    theme: themeName,
  }
}

/* ── 视图 ── */

export function posterBundleView(row) {
  return {
    id: row.id,
    userId: row.user_id,
    theme: row.theme,
    ...(typeof row.title === 'string' ? { title: row.title } : {}),
    status: row.status,
    visualAssetPath: row.visual_asset_path ?? undefined,
    ...(row.visual_mime_type ? { visualMimeType: row.visual_mime_type } : {}),
    ...(Number.isInteger(row.visual_width) ? { visualWidth: row.visual_width } : {}),
    ...(Number.isInteger(row.visual_height) ? { visualHeight: row.visual_height } : {}),
    textCardData: parseJsonObject(row.text_card_json) ?? {},
    characterSnapshot: parseJsonObject(row.character_snapshot_json) ?? {},
    promptHash: row.prompt_hash,
    modelVersion: row.model_version ?? undefined,
    errorMessage: row.error_message ?? undefined,
    createdAt: row.created_at,
  }
}

/* ── 创建双卡片海报(幂等;MiniMax 不可用诚实 failed) ── */

/**
 * POST /posters/bundle 的域流程。input 必须由路由层完成版权泛化:
 * { characterId?, snapshotId?, themeName, themeStyle?, worldTheme, practiceMood, guitarType,
 *   stageDescription, palette, sanitized }。
 * 成功 201 { bundle, sanitized };生成失败 502 { error, code, bundle, sanitized }(诚实失败)。
 */
async function createPosterBundleUnlocked(db, userId, key, input) {
  ensurePosterBundleTables(db)

  const requestInput = input.idempotencyBody ?? input
  const replay = lookupIdempotentResult(db, userId, key, requestInput)
  if (replay) return replay

  // A retry creates a new bundle. Never rewrite the original or replace its
  // frozen practice data with today's statistics / newly selected protagonist.
  let source = null
  let resolved
  if (input.sourceBundleId) {
    source = getPosterBundle(db, userId, input.sourceBundleId)
    if (!source) return { status: 404, body: { error: '海报不存在' } }
    const snapshot = source.characterSnapshot
    const character = findCharacter(db, userId, snapshot.characterId)
    if (!character) return { status: 409, body: { error: '原角色已不存在，历史文字卡仍可下载；请返回新海报选择角色' } }
    const assetPath = typeof snapshot.assetUrl === 'string' && snapshot.assetUrl.startsWith('/media/')
      ? snapshot.assetUrl.slice('/media/'.length) : null
    const approved = assetPath && db.prepare(`SELECT 1 FROM generated_assets
      WHERE user_id = ? AND character_id = ? AND kind = 'character-base'
        AND status = 'succeeded' AND asset_path = ? AND generation_version = ? LIMIT 1`)
      .get(userId, snapshot.characterId, assetPath, snapshot.characterVersion)
    const builtin = snapshot.characterVersion === character.asset_version && builtinCharacterReference(character)
    if (!approved && (!builtin || builtin !== snapshot.assetUrl)) {
      return { status: 409, body: { error: '原角色版本的参考图不可用，历史文字卡仍可下载；请返回新海报选择角色' } }
    }
    // The old reference is authoritative when mutable character text has moved
    // to another version. Do not prompt the old picture into the new costume.
    resolved = { snapshot, character: snapshot.characterVersion === character.asset_version ? character
      : { ...character, species_or_type: null, clothing: null, personality: null } }
    const knownTheme = POSTER_THEMES.find((item) => item.name === source.theme || item.id === source.theme)
    if (knownTheme && !isThemeEnabled(db, knownTheme.id)) {
      return { status: 409, body: { error: '这个海报主题已下架，换一个主题吧', code: 'theme-disabled' } }
    }
    input = { ...input, title: source.title ?? null, themeName: source.theme, worldTheme: source.theme,
      themeStyle: knownTheme?.style ?? null, palette: [source.textCardData.themeColor ?? POSTER_BUNDLE_FALLBACK_THEME_COLOR] }
  } else {
    resolved = resolvePosterCharacter(db, userId, input)
  }
  if (resolved.error) return { status: resolved.status, body: { error: resolved.error } }
  const { character, snapshot } = resolved

  const palette = (Array.isArray(input.palette) && input.palette.length > 0
    ? input.palette
    : parseJsonArray(character.color_palette_json))
  const themePalette = palette.length > 0 ? palette : [POSTER_BUNDLE_FALLBACK_THEME_COLOR]
  const themeColor = themePalette[0]
  const themeName = input.themeName ?? input.worldTheme ?? '吉他冒险'

  const prompt = buildPosterVisualPrompt({
    snapshot,
    character,
    worldTheme: input.worldTheme ?? '吉他冒险世界',
    themeStyle: input.themeStyle ?? null,
    practiceMood: input.practiceMood ?? '专注又轻松的日常练习',
    guitarType: input.guitarType ?? '木吉他',
    stageDescription: input.stageDescription ?? '温馨的练习小舞台，柔和灯光与音符装饰',
    themePalette,
  })
  const isQueen = character?.source === 'legacy' && character.template_id === 'yiyi-queen'
    && (!source || snapshot.assetUrl === builtinCharacterReference(character))
  const generationPrompt = isQueen ? buildPosterBackgroundPrompt({
    worldTheme: input.worldTheme ?? '吉他冒险世界',
    themeStyle: input.themeStyle ?? null,
    practiceMood: input.practiceMood ?? '专注又轻松的日常练习',
    guitarType: input.guitarType ?? '木吉他',
    stageDescription: input.stageDescription ?? '温馨的练习小舞台，柔和灯光与音符装饰',
    themePalette,
  }) : prompt
  const promptHash = crypto.createHash('sha256').update(generationPrompt, 'utf8').digest('hex')
  const textCardData = source?.textCardData ?? buildTextCardData(db, userId, { snapshot, themeName, themeColor })
  const bundleId = crypto.randomUUID()

  /* 视觉卡:统一 MiniMax 位图主链(kind='poster-visual');失败诚实落 failed 行。 */
  const world = db.prepare('SELECT world_id, generation_version FROM world_profiles WHERE user_id = ?').get(userId) ?? null
  const provider = createImageProvider({ db, fetchImpl: bundleDeps.fetchImpl, mediaDir: bundleDeps.mediaDir })
  let outcome
  try {
    const posterReferenceUrl = isQueen ? posterReferenceAssetUrl(character, snapshot) : snapshot.assetUrl
    if (!posterReferenceUrl?.startsWith('/media/')) throw Object.assign(new Error('海报角色参考文件不可用'), { code: 'REFERENCE_ASSET_UNAVAILABLE' })
    const referencePath = posterReferenceUrl.slice('/media/'.length)
    const generationReferencePaths = isQueen ? [] : [snapshot.assetUrl.slice('/media/'.length)]
    const generationInput = {
      task: {
        userId,
        worldId: world?.world_id ?? 'poster-bundle',
        characterId: snapshot.characterId,
        characterVersion: snapshot.characterVersion,
        generationVersion: world?.generation_version ?? snapshot.characterVersion,
        kind: POSTER_BUNDLE_KIND,
        variant: bundleId,
        idempotencyKey: key,
      },
      prompt: generationPrompt,
      referenceAssetPaths: generationReferencePaths,
      width: POSTER_BUNDLE_DIMENSIONS.width,
      height: POSTER_BUNDLE_DIMENSIONS.height,
      format: 'jpg',
      transparent: false,
      assetId: bundleId,
    }
    let generated
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const candidate = await provider.generate(attempt === 0 ? generationInput : {
        ...generationInput,
        task: { ...generationInput.task, variant: `${bundleId}-qc-retry`, idempotencyKey: `${key}:poster-qc-retry` },
        prompt: isQueen
          ? `${generationPrompt}\n上张背景质检未通过。重新生成丰富完整的环境背景；画面仍然不得出现人物、动物、角色、雕像或剪影。`
          : `${generationPrompt}\n上张未通过角色/服装/文字/背景质检。换一个镜头构图，严格复制唯一参考角色的脸型、发型、服装和标志配饰；不添加其他角色、文字或空白背景。`,
      })
      const finalCandidate = isQueen
        ? { ...candidate, ...writePosterComposite(resolveMediaDir(bundleDeps.mediaDir), candidate.assetPath, referencePath, bundleId) }
        : candidate
      // QC failure throws before another paid image; only a valid rejection permits one redraw.
      if (await checkPosterIllustration({ db, userId, assetId: bundleId, assetPath: finalCandidate.assetPath, referencePath })) {
        generated = finalCandidate
        break
      }
    }
    if (!generated) throw Object.assign(new Error('海报未通过角色一致性、无文字或场景质检，请重试'), { code: 'POSTER_QC_REJECTED' })
    outcome = {
      status: 'generated', code: null, assetPath: generated.assetPath,
      mimeType: generated.mimeType ?? null, width: generated.width ?? null, height: generated.height ?? null,
      modelVersion: generated.modelVersion, errorMessage: null,
    }
  } catch (error) {
    const code = error.code ?? 'POSTER_GENERATION_FAILED'
    outcome = { status: 'failed', code, assetPath: null, mimeType: null, width: null, height: null, modelVersion: null, errorMessage: `${code}: ${redactError(error.message)}` }
  }

  const record = runIdempotent(db, userId, key, () => {
    db.prepare(`INSERT INTO poster_bundles(
        id, user_id, character_id, character_version, character_snapshot_json, text_card_json,
        theme, visual_asset_path, visual_mime_type, visual_width, visual_height, title,
        status, prompt_hash, model_version, error_message, created_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        bundleId, userId, snapshot.characterId, snapshot.characterVersion,
        JSON.stringify(snapshot), JSON.stringify(textCardData),
        themeName, outcome.assetPath, outcome.mimeType, outcome.width, outcome.height,
        input.title ?? null,
        outcome.status, promptHash, outcome.modelVersion, outcome.errorMessage, nowIso(),
      )
    db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'poster.bundle', userId, JSON.stringify({
        bundleId,
        status: outcome.status,
        ...(source ? { sourceBundleId: source.id } : {}),
        characterId: snapshot.characterId,
        characterVersion: snapshot.characterVersion,
      }), nowIso())
    const bundle = posterBundleView(db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(bundleId))
    if (outcome.status === 'generated') {
      return { status: 201, body: { bundle, sanitized: input.sanitized } }
    }
    return {
      status: 502,
      body: { error: '海报视觉素材生成失败，请稍后重试', code: outcome.code, bundle, sanitized: input.sanitized },
    }
  }, requestInput)
  return { status: record.status, body: record.body }
}

/**
 * The MiniMax call is asynchronous while the idempotency row is written only
 * after it returns.  Serialize a same-user/same-key request in this process;
 * the second caller re-checks the row inside the lock and receives the first
 * result without another paid provider call.
 */
export async function createPosterBundle(db, userId, key, input) {
  return withIdempotencyLock(db, userId, key, () => createPosterBundleUnlocked(db, userId, key, input))
}

/* ── 历史列表与详情 ── */

export function listPosterBundles(db, userId) {
  ensurePosterBundleTables(db)
  const rows = db.prepare('SELECT * FROM poster_bundles WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200')
    .all(userId)
  return rows.map(posterBundleView)
}

/** 详情:只能看本人的;别人/不存在一律 404(不暴露存在性)。 */
export function getPosterBundle(db, userId, id) {
  ensurePosterBundleTables(db)
  const row = db.prepare('SELECT * FROM poster_bundles WHERE id = ? AND user_id = ?').get(id, userId) ?? null
  return row ? posterBundleView(row) : null
}
