/**
 * P6 卡牌收藏系统域逻辑（计划 §11 卡牌收集系统 / §16 卡牌接口 / §19「宝箱与卡牌」验收）。
 *
 * ── 表结构（模块内 ensureCollectionSchema(db) 幂等建表，不动 db.mjs）──
 * collection_cards：卡牌本体，UNIQUE(user_id, source_id) —— 同一用户同一来源只拥有一张。
 *   计划 §11 模型字段（type/sourceId/sourceVersion/rarity/imageAssetPath/title/description/
 *   obtainedAt/duplicateCount/isFavorite）之外，另加 image_status/image_error_code/created_at/
 *   updated_at 记账列：Kimi 插图未就绪时诚实标记「素材生成中（pending）」，绝不伪造成功。
 *   计划 §11 产品型列表到 type 的映射：角色卡/自定义角色卡→character，角色动作卡→reaction，
 *   装扮卡→equipment，舞台道具卡→stage-prop，技能卡→skill，吉他知识卡→knowledge，
 *   具体来源由 sourceId 区分。
 * collection_grants：grantCard 幂等账本（idempotency_key 主键，同人同键重放返回首次结果，
 *   跨用户复用同一键抛 409，口径同 idempotency.mjs）。
 *
 * ── 供宝箱 v2 调用的函数契约（server/chests*.mjs 由另一 agent 负责，勿改签名）──
 * pickCardForGrant(db, userId, candidates, randomInt = crypto.randomInt) → cardSpec | null
 *   奖池抽卡：优先返回「未拥有」候选；全部已拥有时从全集抽（交给 grantCard 走重复转积分）。
 * grantCard(db, userId, cardSpec, idempotencyKey) →
 *   { granted: true, replayed, duplicate, card, pointsCompensation, points }
 *   cardSpec = { sourceId*, type*, title*, rarity?, sourceVersion?, description?, imageAssetPath?, duplicatePoints? }
 *   （* 必填；缺失/非法抛 CollectionError CARD_SPEC_INVALID；idempotencyKey 缺失抛 CARD_KEY_REQUIRED）。
 *   - 同键重放返回首次结果，不重复发卡、不重复加积分；
 *   - 重复卡：已有卡快照不改写（稀有度/标题以首次获得为准），duplicateCount+1，
 *     积分补偿写 point_ledger（type='collection-duplicate'，reference_id 带幂等键，INSERT OR IGNORE 防重）；
 *   - 可嵌套在调用方事务内（SAVEPOINT 实现，宝箱开箱 runIdempotent 场景安全）；
 *   - skill 卡只进收藏册作纪念，绝不写 skill_evidence/ratings/任何技能状态
 *     （计划 §11：不出售技能等级，不用卡牌替代真实技能证据）。
 * generateCardImage(db, cardId, options) → { status: 'ready'|'failed', card, ... } | null（卡不存在）
 *   卡牌插图走统一 MiniMax 图片入口（kind='collection-card'）；无 Key/限流诚实 failed
 *   （返回不抛出，绝不阻塞开箱与打卡）；卡面文字由前端排版叠加，插图提示词禁止任何文字。
 */

import crypto from 'node:crypto'
import { nowIso } from './db.mjs'
import { createImageProvider } from './image-provider.mjs'

export const CARD_TYPES = ['character', 'reaction', 'equipment', 'stage-prop', 'skill', 'knowledge']
export const CARD_RARITIES = ['common', 'rare', 'special', 'legendary']

/** 重复卡积分补偿默认值（计划 §15 卡牌目录「重复补偿」后台配置下发前的代码默认）。 */
export const CARD_DUPLICATE_POINTS = { common: 10, rare: 20, special: 40, legendary: 80 }

/** 卡牌插图在 generated_assets/kimi_calls 体系里的 kind 标识（计划 §16 kind 字段约定）。 */
export const COLLECTION_IMAGE_KIND = 'collection-card'

/** 结构化错误：code ∈ CARD_SPEC_INVALID / CARD_KEY_REQUIRED / CARD_KEY_CONFLICT。 */
export class CollectionError extends Error {
  constructor(code, message, status) {
    super(message)
    this.name = 'CollectionError'
    this.code = code
    if (status) this.status = status
  }
}

/** 幂等建表：CREATE TABLE/INDEX IF NOT EXISTS，可随每个入口防御性调用。 */
export function ensureCollectionSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS collection_cards(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_version TEXT NOT NULL,
  rarity TEXT NOT NULL,
  image_asset_path TEXT,
  image_status TEXT NOT NULL DEFAULT 'pending',
  image_error_code TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  obtained_at TEXT NOT NULL,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_collection_cards_user ON collection_cards(user_id, type);

CREATE TABLE IF NOT EXISTS collection_grants(
  idempotency_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`)
}

/* ── 视图 ── */

export function cardView(row) {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    sourceId: row.source_id,
    sourceVersion: row.source_version,
    rarity: row.rarity,
    imageAssetPath: row.image_asset_path ?? null,
    imageStatus: row.image_status,
    ...(row.image_error_code ? { imageErrorCode: row.image_error_code } : {}),
    title: row.title,
    description: row.description,
    obtainedAt: row.obtained_at,
    duplicateCount: row.duplicate_count,
    isFavorite: row.is_favorite === 1,
  }
}

/** 本人单卡;不存在或非本人返回 null(路由层据此 404,不暴露存在性)。 */
export function getCard(db, userId, cardId) {
  ensureCollectionSchema(db)
  const row = db.prepare('SELECT * FROM collection_cards WHERE id = ? AND user_id = ?').get(cardId, userId)
  return row && CARD_TYPES.includes(row.type) ? cardView(row) : null
}

/** 收藏册总览:全量卡(obtainedAt 倒序) + 按类型分组 + 统计。空类型分组也返回空数组,前端好排版。 */
export function listCollection(db, userId) {
  ensureCollectionSchema(db)
  const cards = db.prepare('SELECT * FROM collection_cards WHERE user_id = ? ORDER BY obtained_at DESC, id')
    .all(userId).filter((row) => CARD_TYPES.includes(row.type)).map(cardView)
  const groups = Object.fromEntries(CARD_TYPES.map((type) => [type, []]))
  const byType = {}
  const byRarity = {}
  let favorites = 0
  let duplicates = 0
  for (const card of cards) {
    groups[card.type].push(card)
    byType[card.type] = (byType[card.type] ?? 0) + 1
    byRarity[card.rarity] = (byRarity[card.rarity] ?? 0) + 1
    if (card.isFavorite) favorites += 1
    duplicates += card.duplicateCount
  }
  return { cards, groups, stats: { total: cards.length, favorites, duplicates, byType, byRarity } }
}

/* ── 发卡(宝箱奖池契约) ── */

function cleanString(value, maxLength) {
  return String(value ?? '').trim().slice(0, maxLength)
}

/** cardSpec 校验与规范化;非法输入抛 CARD_SPEC_INVALID(调用方 bug,应快速失败)。 */
function validateCardSpec(cardSpec) {
  const spec = cardSpec ?? {}
  const sourceId = cleanString(spec.sourceId, 200)
  const type = String(spec.type ?? '')
  const title = cleanString(spec.title, 60)
  if (!sourceId) throw new CollectionError('CARD_SPEC_INVALID', '卡牌缺少 sourceId')
  if (!CARD_TYPES.includes(type)) throw new CollectionError('CARD_SPEC_INVALID', `卡牌类型「${type || '空'}」不在支持范围内`)
  if (!title) throw new CollectionError('CARD_SPEC_INVALID', '卡牌缺少标题')
  const rarity = spec.rarity === undefined ? 'common' : String(spec.rarity)
  if (!CARD_RARITIES.includes(rarity)) throw new CollectionError('CARD_SPEC_INVALID', `稀有度「${rarity}」不在支持范围内`)
  const sourceVersion = cleanString(spec.sourceVersion, 60) || 'v1'
  const description = cleanString(spec.description, 500)
  const imageAssetPath = cleanString(spec.imageAssetPath, 500) || null
  let duplicatePoints = spec.duplicatePoints
  if (duplicatePoints !== undefined) {
    duplicatePoints = Number(duplicatePoints)
    if (!Number.isInteger(duplicatePoints) || duplicatePoints < 0) {
      throw new CollectionError('CARD_SPEC_INVALID', '重复补偿积分应为非负整数')
    }
  }
  return { sourceId, type, title, rarity, sourceVersion, description, imageAssetPath, duplicatePoints }
}

/** SAVEPOINT 嵌套安全:独立调用时自成事务,嵌在外层 BEGIN(宝箱 runIdempotent)内时退化为保存点。 */
function withSavepoint(db, fn) {
  const name = `sp_collection_${crypto.randomUUID().replace(/-/g, '')}`
  db.exec(`SAVEPOINT ${name}`)
  try {
    const result = fn()
    db.exec(`RELEASE ${name}`)
    return result
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO ${name}`)
      db.exec(`RELEASE ${name}`)
    } catch { /* 外层已回滚 */ }
    throw error
  }
}

/** 与 routes-rewards.mjs totalPoints 同口径:余额 = point_ledger 实时求和。 */
function totalPoints(db, userId) {
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
}

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

/**
 * 宝箱奖池抽卡(计划 §11「宝箱优先发放未拥有卡牌」):
 * 候选里还有未拥有卡时,已拥有卡永不中选;全部已拥有时从全集抽(由 grantCard 折积分补偿)。
 * candidates 为 cardSpec 数组(至少带 sourceId);空候选返回 null(奖池无卡牌档时跳过)。
 */
export function pickCardForGrant(db, userId, candidates, randomInt = crypto.randomInt) {
  ensureCollectionSchema(db)
  const list = (Array.isArray(candidates) ? candidates : [])
    .filter((spec) => cleanString(spec?.sourceId, 200) && CARD_TYPES.includes(spec.type))
  if (list.length === 0) return null
  const owned = new Set(
    db.prepare('SELECT source_id FROM collection_cards WHERE user_id = ?').all(userId).map((row) => row.source_id))
  const unowned = list.filter((spec) => !owned.has(String(spec.sourceId)))
  const pool = unowned.length > 0 ? unowned : list
  return pool[randomInt(0, pool.length)]
}

/**
 * 发卡(宝箱奖池/纪念发放的统一入口)。契约见文件头注释。
 * 新卡:无 imageAssetPath 时 image_status='pending'(素材生成中,由 generateCardImage 补齐)。
 * 重复卡:快照不改写,duplicateCount+1,补偿写 point_ledger(reference 带幂等键天然防重)。
 * 发卡写审计 collection.grant(含 duplicate/pointsCompensation)。
 */
export function grantCard(db, userId, cardSpec, idempotencyKey) {
  ensureCollectionSchema(db)
  const key = String(idempotencyKey ?? '').trim()
  if (!key) throw new CollectionError('CARD_KEY_REQUIRED', '发卡必须带幂等键')
  const existingGrant = db.prepare('SELECT user_id, result_json FROM collection_grants WHERE idempotency_key = ?').get(key)
  if (existingGrant) {
    if (existingGrant.user_id !== userId) {
      throw new CollectionError('CARD_KEY_CONFLICT', 'Idempotency-Key 与其它请求冲突', 409)
    }
    const cached = JSON.parse(existingGrant.result_json)
    if (cardSpec?.type === 'comic' || cached.card?.type === 'comic') {
      throw new CollectionError('CARD_SPEC_INVALID', '漫画卡已退役，不能重新发放或重放')
    }
    return { granted: true, replayed: true, ...cached }
  }
  const spec = validateCardSpec(cardSpec)
  return withSavepoint(db, () => {
    const now = nowIso()
    const existing = db.prepare('SELECT * FROM collection_cards WHERE user_id = ? AND source_id = ?')
      .get(userId, spec.sourceId)
    if (existing?.type === 'comic') {
      throw new CollectionError('CARD_SPEC_INVALID', '漫画卡已退役，不能重新发放或补偿')
    }
    let result
    if (!existing) {
      const id = crypto.randomUUID()
      db.prepare(`INSERT INTO collection_cards(
          id, user_id, type, source_id, source_version, rarity, image_asset_path, image_status,
          title, description, obtained_at, duplicate_count, is_favorite, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`)
        .run(id, userId, spec.type, spec.sourceId, spec.sourceVersion, spec.rarity,
          spec.imageAssetPath, spec.imageAssetPath ? 'ready' : 'pending',
          spec.title, spec.description, now, now, now)
      const card = cardView(db.prepare('SELECT * FROM collection_cards WHERE id = ?').get(id))
      writeAudit(db, userId, 'collection.grant', userId, {
        cardId: id, sourceId: spec.sourceId, type: spec.type, rarity: spec.rarity, duplicate: false,
      })
      result = { duplicate: false, pointsCompensation: 0, card }
    } else {
      /* 重复卡(计划 §11「重复卡牌转成积分」):补偿按已有卡的稀有度(首次获得快照),spec.duplicatePoints 可覆盖 */
      const compensation = spec.duplicatePoints ?? CARD_DUPLICATE_POINTS[existing.rarity] ?? CARD_DUPLICATE_POINTS.common
      db.prepare('UPDATE collection_cards SET duplicate_count = duplicate_count + 1, updated_at = ? WHERE id = ?')
        .run(now, existing.id)
      if (compensation > 0) {
        db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
          .run(crypto.randomUUID(), userId, 'collection-duplicate', compensation, `collection-duplicate:${key}`, now)
      }
      const card = cardView(db.prepare('SELECT * FROM collection_cards WHERE id = ?').get(existing.id))
      writeAudit(db, userId, 'collection.grant', userId, {
        cardId: existing.id, sourceId: spec.sourceId, type: existing.type, rarity: existing.rarity,
        duplicate: true, pointsCompensation: compensation,
      })
      result = { duplicate: true, pointsCompensation: compensation, card }
    }
    result.points = totalPoints(db, userId)
    db.prepare('INSERT INTO collection_grants(idempotency_key, user_id, result_json, created_at) VALUES(?, ?, ?, ?)')
      .run(key, userId, JSON.stringify(result), now)
    return { granted: true, replayed: false, ...result }
  })
}

/* ── 标星 ── */

/** 标星/取消标星(favorite 缺省 true);已是目标状态时幂等返回 200。 */
export function setFavorite(db, userId, cardId, favorite) {
  ensureCollectionSchema(db)
  const row = db.prepare('SELECT * FROM collection_cards WHERE id = ? AND user_id = ?').get(cardId, userId)
  if (!row || !CARD_TYPES.includes(row.type)) return { status: 404, body: { error: '这张卡牌还没有收集到哦' } }
  const next = favorite !== false
  if (row.is_favorite === (next ? 1 : 0)) {
    return { status: 200, body: { card: cardView(row) } }
  }
  db.prepare('UPDATE collection_cards SET is_favorite = ?, updated_at = ? WHERE id = ?')
    .run(next ? 1 : 0, nowIso(), cardId)
  return { status: 200, body: { card: cardView(db.prepare('SELECT * FROM collection_cards WHERE id = ?').get(cardId)) } }
}

/* ── 卡牌插图(统一 MiniMax 图片入口,kind='collection-card') ── */

/** 稀有度视觉方向(只描述画面氛围;稀有度标签等文字由前端排版叠加)。 */
const RARITY_VISUAL = {
  common: '画面简洁明亮，单个主体居中',
  rare: '画面带柔和星光点缀',
  special: '画面带彩虹光晕与泡泡',
  legendary: '画面带金色光芒与飘落的星星',
}

/** 计划 §18 全局负面提示词要点:卡牌插图素材本身绝不带任何文字。 */
const CARD_PROMPT_BANS = '原创角色、原创世界、原创吉他学习产品视觉，不得复制任何动画片、游戏、品牌或影视角色。不要出现汉字、文字、字母、数字、Logo、水印、品牌标志，不要生成 UI 截图和对话气泡文字。不要畸形手指，不要多把吉他，不要漂浮道具。浅色背景，明亮彩色，儿童友好，精致绘本风，柔和灯光。'

/** 卡牌插图提示词:卡面标题/说明文字由前端叠加,图片本身禁止任何文字。 */
export function buildCardImagePrompt(card, extraRequest = '') {
  return [
    '为吉他陪练应用「练吉他」的收藏卡牌生成一张插图（卡面标题与说明文字由前端叠加，图片本身不要出现任何文字）。',
    `卡牌主题:${card.title}。`,
    card.description ? `画面内容:${card.description}。` : null,
    `卡牌类型:${card.type};${RARITY_VISUAL[card.rarity] ?? RARITY_VISUAL.common}。`,
    extraRequest ? `额外要求:${extraRequest}。` : null,
    CARD_PROMPT_BANS,
  ].filter(Boolean).join('\n')
}

/**
 * 生成/补齐卡牌插图。options:
 * - userId:传入则校验归属(不匹配同不存在,返回 null);
 * - provider:注入测试;缺省 createImageProvider({ db, env, fetchImpl, mediaDir });
 * - prompt:覆盖默认提示词;width/height/format/transparent:缺省 1024×1024 webp 透明;
 * - env/fetchImpl/mediaDir:透传默认 provider。
 * 已 ready 的卡幂等返回(cached: true),不再调用供应商;
 * MiniMax 失败(无 Key/限流/输出非法)落 image_status='failed' + error_code,返回不抛出——
 * 诚实「素材生成中/稍后重试」,绝不伪造成功、不阻塞开箱与打卡(计划 §1)。
 */
export async function generateCardImage(db, cardId, options = {}) {
  ensureCollectionSchema(db)
  const row = db.prepare('SELECT * FROM collection_cards WHERE id = ?').get(cardId)
  if (!row || !CARD_TYPES.includes(row.type)) return null
  if (options.userId !== undefined && row.user_id !== options.userId) return null
  const card = cardView(row)
  if (card.imageStatus === 'ready' && card.imageAssetPath) {
    return { status: 'ready', card, assetPath: card.imageAssetPath, cached: true }
  }
  db.prepare("UPDATE collection_cards SET image_status = 'generating', image_error_code = NULL, updated_at = ? WHERE id = ?")
    .run(nowIso(), cardId)
  const provider = options.provider ?? createImageProvider({
    db, env: options.env, fetchImpl: options.fetchImpl, mediaDir: options.mediaDir,
  })
  const world = db.prepare('SELECT world_id FROM world_profiles WHERE user_id = ?').get(row.user_id)
  try {
    const result = await provider.generate({
      task: {
        userId: row.user_id,
        worldId: world?.world_id ?? 'collection',
        generationVersion: row.source_version,
        kind: COLLECTION_IMAGE_KIND,
        variant: row.source_id,
        idempotencyKey: `collection-card-image:${row.id}`,
      },
      prompt: options.prompt ?? buildCardImagePrompt(card),
      width: options.width ?? 1024,
      height: options.height ?? 1024,
      format: options.format ?? 'webp',
      transparent: options.transparent ?? true,
    })
    db.prepare(`UPDATE collection_cards
      SET image_asset_path = ?, image_status = 'ready', image_error_code = NULL, updated_at = ? WHERE id = ?`)
      .run(result.assetPath, nowIso(), cardId)
    const updated = cardView(db.prepare('SELECT * FROM collection_cards WHERE id = ?').get(cardId))
    return { status: 'ready', card: updated, assetPath: result.assetPath, modelVersion: result.modelVersion, cached: result.cached === true }
  } catch (error) {
    const code = error?.code ?? 'GENERATION_FAILED'
    db.prepare("UPDATE collection_cards SET image_status = 'failed', image_error_code = ?, updated_at = ? WHERE id = ?")
      .run(String(code).slice(0, 60), nowIso(), cardId)
    const updated = cardView(db.prepare('SELECT * FROM collection_cards WHERE id = ?').get(cardId))
    return { status: 'failed', card: updated, errorCode: code, errorMessage: error?.message ?? '卡牌插图生成失败' }
  }
}
