/**
 * P11 管理后台新栏目端点(计划 §15 管理后台新增能力 / P8 老师与管理后台)。
 *
 * 栏目与端点(全部要求 admin 角色,所有变更写审计):
 *   GET  /api/v1/admin/characters/defaults                     六默认角色库(名称/性格/素材版本/提示词/启用)
 *   POST /api/v1/admin/characters/defaults/:templateId/toggle  启用/停用默认角色(幂等,同值返回 unchanged)
 *   GET  /api/v1/admin/characters/tasks                        自定义角色生成任务(用户/名称/版本/状态/模型/promptHash/失败原因,?status=&userId= 过滤)
 *   POST /api/v1/admin/characters/tasks/:id/retry              失败任务重试(failed → pending,retry_count+1)
 *   GET  /api/v1/admin/daily-knowledge-topics                  每日知识卡主题
 *   POST /api/v1/admin/daily-knowledge-topics/:id/toggle        每日主题启用/停用(幂等)
 *   GET  /api/v1/admin/daily-knowledge-cards                   每日知识卡任务(用户/日期/主题/状态筛选)
 *   POST /api/v1/admin/daily-knowledge-cards/:id/retry         失败日卡重试(固定主题与角色快照)
 *   GET  /api/v1/admin/collection/catalog                      卡牌目录(类型/稀有度/重复补偿积分/奖池权重/启用)
 *   POST /api/v1/admin/collection/catalog                      更新卡牌目录配置(expectedRevision 乐观锁,版本+1,409 冲突)
 *   GET  /api/v1/admin/chests/pool                             宝箱奖池(积分/道具/卡牌/彩蛋/概率/重复规则/每日上限)
 *   POST /api/v1/admin/chests/pool                             更新宝箱奖池配置(同上版本+审计)
 *
 * 配置持久化(ensureAdminP11Schema 幂等建表,不动 db.mjs 中央 schema):
 *   - admin_p11_character_defaults:逐条启用开关(缺省=代码默认启用);
 *   - admin_p11_configs(section, config_json, revision):卡牌目录与宝箱奖池的稀疏覆盖配置,
 *     版本/审计口径参照 config-center.mjs(expectedRevision 乐观锁,冲突 409,发布事务化)。
 *
 * 运行时联动出口(供主会话在消费点接线,本模块不反向改 characters/chests):
 *   - enabledDefaultCharacterTemplates(db):六默认模板中被后台启用的子集;
 *   - effectiveCardCatalog(db) / effectiveChestPoolConfig(db):合并代码默认与后台覆盖后的有效配置。
 *
 * 诚实口径:角色/卡牌的素材状态一律来自 generated_assets 等真实记录,
 * 生成失败如实展示 errorCode/errorMessage,绝不伪装成功(计划 §1)。
 */

import crypto from 'node:crypto'
import { DEFAULT_CHARACTER_TEMPLATES, DEFAULT_PROTAGONIST_TEMPLATE_ID } from './characters.mjs'
import {
  CHEST_V2_CARD_POOL, CHEST_V2_EGG_CHANCE, CHEST_V2_EGG_DUPLICATE_POINTS, CHEST_V2_EGG_POOL,
} from './chests.mjs'
import { CARD_DUPLICATE_POINTS, CARD_RARITIES, CARD_TYPES } from './collection.mjs'
import {
  DAILY_CARD_DIMENSIONS, DAILY_CARD_STATUS, dailyKnowledgeCardGenerationAvailability,
  ensureDailyKnowledgeCardSchema,
  generateDailyKnowledgeCard,
  listDailyKnowledgeTopics,
  setDailyKnowledgeTopicActive,
} from './daily-knowledge-cards.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireRole, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent, withIdempotencyLock } from './idempotency.mjs'
import { writeAudit } from './routes-admin.mjs'

/* ── 建表(幂等,可在任意入口防御性调用) ── */

export function ensureAdminP11Schema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS admin_p11_character_defaults(
  template_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_p11_configs(
  section TEXT PRIMARY KEY,
  config_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
  `)
}

/* ── 小工具 ── */

class RevisionConflictError extends Error {
  constructor(currentRevision) {
    super('配置已被其他人修改，请刷新后重试')
    this.name = 'RevisionConflictError'
    this.status = 409
    this.currentRevision = currentRevision
  }
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

function boolFromBody(body, field) {
  const value = body?.[field]
  if (typeof value !== 'boolean') return { error: `${field} 需要是 true 或 false` }
  return { value }
}

/* ══ 栏目一:默认角色库 ══ */

function characterDefaultStates(db) {
  ensureAdminP11Schema(db)
  return new Map(db.prepare('SELECT template_id, enabled FROM admin_p11_character_defaults').all()
    .map((row) => [row.template_id, row.enabled === 1]))
}

function defaultTemplateView(template, states) {
  return {
    templateId: template.templateId,
    name: template.name,
    personality: template.personality,
    speciesOrType: template.speciesOrType,
    clothing: template.clothing,
    colorPalette: template.colorPalette,
    favoriteElements: template.favoriteElements,
    prompt: template.prompt,
    /* 素材版本:模板种子版本恒为 v1;各用户角色行的实际版本在 user_characters.asset_version 自行演进 */
    assetVersion: 'v1',
    isProtagonistDefault: template.templateId === DEFAULT_PROTAGONIST_TEMPLATE_ID,
    enabled: states.get(template.templateId) ?? true,
  }
}

function handleCharacterDefaults(db, req, res) {
  requireRole(db, req, ['admin'])
  const states = characterDefaultStates(db)
  sendJson(res, 200, { templates: DEFAULT_CHARACTER_TEMPLATES.map((t) => defaultTemplateView(t, states)) })
}

async function handleToggleCharacterDefault(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  ensureAdminP11Schema(db)
  const template = DEFAULT_CHARACTER_TEMPLATES.find((t) => t.templateId === params.templateId)
  if (!template) return sendJson(res, 404, { error: '默认角色模板不存在' })
  const body = await readJson(req)
  const parsed = boolFromBody(body, 'enabled')
  if (parsed.error) return sendJson(res, 400, { error: parsed.error })

  const states = characterDefaultStates(db)
  const from = states.get(template.templateId) ?? true
  if (from === parsed.value) {
    return sendJson(res, 200, { template: defaultTemplateView(template, states), unchanged: true })
  }
  const now = nowIso()
  db.prepare(`INSERT INTO admin_p11_character_defaults(template_id, enabled, updated_by, updated_at) VALUES(?, ?, ?, ?)
    ON CONFLICT(template_id) DO UPDATE SET enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(template.templateId, parsed.value ? 1 : 0, session.row.id, now)
  writeAudit(db, session.row.id, 'admin.character-default-toggle', null, { templateId: template.templateId, from, to: parsed.value })
  sendJson(res, 200, { template: defaultTemplateView(template, characterDefaultStates(db)) })
}

/** 运行时联动:被后台启用的默认角色模板(主会话在 ensureDefaultCharacters 消费点接线)。 */
export function enabledDefaultCharacterTemplates(db) {
  const states = characterDefaultStates(db)
  return DEFAULT_CHARACTER_TEMPLATES.filter((t) => states.get(t.templateId) ?? true)
}

/* ══ 栏目二:自定义角色生成任务 ══ */

function characterTaskRows(db, url) {
  const conditions = ["a.kind = 'character-base'"]
  const values = []
  const status = url.searchParams.get('status')
  const userId = url.searchParams.get('userId')
  if (status) { conditions.push('a.status = ?'); values.push(status) }
  if (userId) { conditions.push('a.user_id = ?'); values.push(userId) }
  return db.prepare(`
    SELECT a.id, a.user_id AS userId, u.username, a.status,
      a.retry_count AS retryCount, a.error_code AS errorCode, a.error_message AS errorMessage,
      a.prompt_hash AS promptHash, a.generation_version AS generationVersion,
      COALESCE(a.model_version, (SELECT kc.model FROM kimi_calls kc WHERE kc.asset_id = a.id ORDER BY kc.created_at DESC LIMIT 1)) AS modelVersion,
      c.name AS characterName, c.asset_version AS characterVersion, c.source AS characterSource,
      a.started_at AS startedAt, a.finished_at AS finishedAt,
      a.created_at AS createdAt, a.updated_at AS updatedAt
    FROM generated_assets a
    JOIN users u ON u.id = a.user_id
    LEFT JOIN user_characters c ON c.id = a.character_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY a.updated_at DESC LIMIT 200`).all(...values)
}

function handleCharacterTasks(db, req, res, url) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, { tasks: characterTaskRows(db, url) })
}

async function handleRetryCharacterTask(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const row = db.prepare("SELECT * FROM generated_assets WHERE id = ? AND kind = 'character-base'").get(params.id)
  if (!row) return sendJson(res, 404, { error: '角色生成任务不存在' })

  /* 状态守卫放进 runIdempotent:同键重放(状态已变 pending)也返回首次结果,不误报 409 */
  const result = runIdempotent(db, session.row.id, key, () => {
    if (row.status !== 'failed') return { status: 409, body: { error: '只有失败的角色生成任务需要重试' } }
    db.prepare("UPDATE generated_assets SET status = 'pending', retry_count = retry_count + 1, error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ?")
      .run(nowIso(), row.id)
    writeAudit(db, session.row.id, 'admin.character-task-retry', row.user_id, { taskId: row.id, characterId: row.character_id ?? null })
    return { status: 200, body: { task: { id: row.id, status: 'pending', retryCount: row.retry_count + 1 } } }
  }, {})
  sendJson(res, result.status, result.body)
}

/* ══ 每日知识主题 ══ */

function handleDailyKnowledgeTopics(db, req, res) {
  requireRole(db, req, ['admin'])
  const topics = listDailyKnowledgeTopics(db).map((topic) => ({
    id: topic.id,
    title: topic.title,
    category: topic.category,
    difficulty: topic.difficulty,
    verifiedFact: topic.verifiedFact,
    sourceNote: topic.sourceNote,
    sourceReferences: topic.sourceReferences,
    translations: topic.translations,
    reviewStatus: topic.reviewStatus,
    baseActive: topic.active,
    active: topic.dailyCardActive,
  }))
  sendJson(res, 200, { topics })
}

async function handleToggleDailyKnowledgeTopic(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const parsed = boolFromBody(body, 'active')
  if (parsed.error) return sendJson(res, 400, { error: parsed.error })
  const before = listDailyKnowledgeTopics(db).find((topic) => topic.id === params.id)
  const result = setDailyKnowledgeTopicActive(db, params.id, parsed.value)
  if (result.status !== 200) return sendJson(res, result.status, result.body)
  const unchanged = before?.dailyCardActive === parsed.value
  if (!unchanged) writeAudit(db, session.row.id, 'admin.daily-knowledge-topic-toggle', null, {
    topicId: params.id, from: before?.dailyCardActive ?? null, to: parsed.value,
  })
  const topic = listDailyKnowledgeTopics(db).find((item) => item.id === params.id)
  sendJson(res, 200, {
    topic: {
      id: topic.id, title: topic.title, category: topic.category, difficulty: topic.difficulty,
      verifiedFact: topic.verifiedFact, sourceNote: topic.sourceNote, sourceReferences: topic.sourceReferences,
      translations: topic.translations, reviewStatus: topic.reviewStatus,
      baseActive: topic.active, active: topic.dailyCardActive,
    },
    ...(unchanged ? { unchanged: true } : {}),
  })
}

/* ══ 每日知识卡任务 ══ */

function parseSnapshot(text, fallback) {
  try {
    const value = JSON.parse(text ?? '')
    return value && typeof value === 'object' ? value : fallback
  } catch { return fallback }
}

function dailyKnowledgeCardAdminView(row, db) {
  const topic = parseSnapshot(row.topic_snapshot_json, { id: row.topic_id })
  const characters = parseSnapshot(row.character_snapshot_json, [])
  return {
    id: row.id,
    userId: row.user_id,
    username: row.username,
    date: row.card_date,
    topicId: row.topic_id,
    topic,
    /* Keep private media paths and prompt details out of the admin list payload. */
    characters: Array.isArray(characters) ? characters.map((character) => ({
      id: character.id ?? null,
      name: character.name ?? null,
      role: character.role ?? null,
      templateId: character.templateId ?? null,
      characterVersion: character.characterVersion ?? null,
    })) : [],
    status: row.status,
    generationAvailability: dailyKnowledgeCardGenerationAvailability(db),
    retryCount: Number(row.retry_count ?? 0),
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    qualification: row.source_completion_id ? { status: 'qualified', version: row.qualification_version,
      cardDate: row.card_date, cardTimezone: row.source_timezone,
      rewardDate: row.source_reward_date ?? null, rewardTimezone: row.source_reward_timezone ?? null }
      : row.status === 'ready' ? { status: 'legacy-unverified' }
        : { status: 'pending', code: 'DAILY_CARD_LEGACY_SOURCE_PENDING' },
    imageReady: Boolean(row.image_asset_path && row.status === 'ready'
      && row.image_width === DAILY_CARD_DIMENSIONS.width && row.image_height === DAILY_CARD_DIMENSIONS.height),
    imageMimeType: row.image_mime_type ?? null,
    width: row.image_width ?? null,
    height: row.image_height ?? null,
    isFavorite: row.is_favorite === 1,
    modelVersion: row.model_version ?? null,
    promptHash: row.prompt_hash ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function dailyKnowledgeCardTaskRows(db, url) {
  ensureDailyKnowledgeCardSchema(db)
  const conditions = []
  const values = []
  const userId = url.searchParams.get('userId')
  const status = url.searchParams.get('status')
  const date = url.searchParams.get('date')
  const topicId = url.searchParams.get('topicId')
  if (userId) { conditions.push('c.user_id = ?'); values.push(userId) }
  if (status) { conditions.push('c.status = ?'); values.push(status) }
  if (date) { conditions.push('c.card_date = ?'); values.push(date) }
  if (topicId) { conditions.push('c.topic_id = ?'); values.push(topicId) }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  return db.prepare(`SELECT c.*, u.username
    FROM daily_knowledge_cards c JOIN users u ON u.id = c.user_id
    ${where} ORDER BY c.card_date DESC, c.updated_at DESC LIMIT 200`).all(...values)
    .map((row) => dailyKnowledgeCardAdminView(row, db))
}

function handleDailyKnowledgeCardTasks(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const status = url.searchParams.get('status')
  if (status && !DAILY_CARD_STATUS.includes(status)) return sendJson(res, 400, { error: '每日知识卡状态无效' })
  sendJson(res, 200, { tasks: dailyKnowledgeCardTaskRows(db, url), statuses: DAILY_CARD_STATUS })
}

async function handleRetryDailyKnowledgeCard(db, req, res, url, params, ctx) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const context = { method: 'POST', path: `/api/v1/admin/daily-knowledge-cards/${params.id}/retry` }
  const result = await withIdempotencyLock(db, session.row.id, key, async () => {
    const replay = lookupIdempotentResult(db, session.row.id, key, body, context)
    if (replay) return replay
    ensureDailyKnowledgeCardSchema(db)
    const row = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(params.id)
    if (!row) return { status: 404, body: { error: '每日知识卡任务不存在' } }
    if (row.status !== 'failed') return { status: 409, body: { error: '只有失败的每日知识卡任务可以重试' } }
    const generated = await generateDailyKnowledgeCard(db, row.id, {
      mediaDir: ctx?.mediaDir,
      provider: ctx?.dailyKnowledgeCardProvider,
      // Keep admin retries on the same injected/staging QC path as learner
      // generation.  Falling back to the live Kimi reviewer here would make
      // the route non-deterministic in staging and could spend a paid call
      // even when the app-level provider is a controlled test double.
      qualityCheck: ctx?.dailyKnowledgeCardQualityCheck,
    })
    const taskRow = db.prepare('SELECT c.*, u.username FROM daily_knowledge_cards c JOIN users u ON u.id = c.user_id WHERE c.id = ?').get(row.id)
    const httpStatus = generated.status === 503 ? 503 : generated.status === 'failed' ? 502 : generated.status === 409 ? 409 : 200
    const payload = {
      task: dailyKnowledgeCardAdminView(taskRow, db),
      card: generated.card ? { id: generated.card.id, status: generated.card.status, retryCount: generated.card.retryCount } : null,
      ...(generated.errorCode ? { errorCode: generated.errorCode } : {}),
    }
    const outcome = { status: httpStatus, body: payload }
    if (httpStatus === 503) return outcome
    return runIdempotent(db, session.row.id, key, () => {
      writeAudit(db, session.row.id, 'admin.daily-knowledge-card-retry', row.user_id, {
        cardId: row.id, topicId: row.topic_id, status: generated.status,
        retryCount: taskRow.retry_count,
      })
      return outcome
    }, body, context)
  })
  sendJson(res, result.status, result.body)
}

/* ══ 配置区:版本化稀疏覆盖(卡牌目录 / 宝箱奖池) ══ */

const SECTION_CATALOG = 'collection-catalog'
const SECTION_CHEST_POOL = 'chest-pool'

function readSection(db, section) {
  ensureAdminP11Schema(db)
  const row = db.prepare('SELECT * FROM admin_p11_configs WHERE section = ?').get(section)
  if (!row) return { config: {}, revision: 0, updatedBy: null, updatedAt: null }
  return { config: parseJsonObject(row.config_json), revision: row.revision, updatedBy: row.updated_by ?? null, updatedAt: row.updated_at }
}

/** 版本+审计的配置写入(口径参照 config-center.publishConfigChanges):乐观锁 409,事务化。 */
function writeSection(db, section, config, { expectedRevision, actorId, auditAction, auditPayload }) {
  const now = nowIso()
  db.exec('BEGIN')
  try {
    ensureAdminP11Schema(db)
    const current = readSection(db, section)
    if (expectedRevision !== current.revision) throw new RevisionConflictError(current.revision)
    const next = current.revision + 1
    db.prepare(`INSERT INTO admin_p11_configs(section, config_json, revision, updated_by, updated_at) VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(section) DO UPDATE SET config_json = excluded.config_json, revision = excluded.revision,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(section, JSON.stringify(config), next, actorId ?? null, now)
    writeAudit(db, actorId, auditAction, null, { section, revision: next, ...auditPayload })
    db.exec('COMMIT')
    return { revision: next }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/* ── 栏目五:卡牌目录 ── */

const cardPoolBySourceId = new Map(CHEST_V2_CARD_POOL.map((spec) => [spec.sourceId, spec]))

/** 有效卡牌目录:代码默认(CHEST_V2_CARD_POOL + CARD_DUPLICATE_POINTS)合并后台稀疏覆盖。 */
export function effectiveCardCatalog(db) {
  const { config, revision, updatedBy, updatedAt } = readSection(db, SECTION_CATALOG)
  const rarityDuplicatePoints = { ...CARD_DUPLICATE_POINTS, ...(config.rarityDuplicatePoints ?? {}) }
  const overrides = config.cards ?? {}
  const cards = CHEST_V2_CARD_POOL.map((spec) => {
    const override = overrides[spec.sourceId] ?? {}
    return {
      ...spec,
      enabled: override.enabled ?? true,
      /* 奖池权重:代码内同稀有度档均匀抽取,默认权重 1(等权) */
      weight: override.weight ?? 1,
      duplicatePoints: override.duplicatePoints ?? rarityDuplicatePoints[spec.rarity] ?? CARD_DUPLICATE_POINTS.common,
    }
  })
  return { revision, updatedBy, updatedAt, types: CARD_TYPES, rarities: CARD_RARITIES, rarityDuplicatePoints, cards }
}

function handleCollectionCatalog(db, req, res) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, { catalog: effectiveCardCatalog(db) })
}

function nonNegativeInt(value) {
  return Number.isInteger(value) && value >= 0
}

/** 卡牌目录变更校验:返回 { config } 或 { error };config 为稀疏覆盖(只存被显式设置过的项)。 */
function validateCatalogChanges(body) {
  const config = {}
  if (body.rarityDuplicatePoints !== undefined) {
    const input = body.rarityDuplicatePoints
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'rarityDuplicatePoints 需要是对象' }
    const rarityPoints = {}
    for (const [rarity, points] of Object.entries(input)) {
      if (!CARD_RARITIES.includes(rarity)) return { error: `稀有度「${rarity}」不在支持范围内` }
      if (!nonNegativeInt(points)) return { error: `稀有度 ${rarity} 的重复补偿应为非负整数` }
      rarityPoints[rarity] = points
    }
    config.rarityDuplicatePoints = rarityPoints
  }
  if (body.cards !== undefined) {
    if (!Array.isArray(body.cards) || body.cards.length === 0) return { error: 'cards 需要是非空数组' }
    const cards = {}
    for (const entry of body.cards) {
      const sourceId = String(entry?.sourceId ?? '')
      if (!cardPoolBySourceId.has(sourceId)) return { error: `卡牌「${sourceId || '空'}」不在宝箱卡牌池中` }
      const override = {}
      if (entry.enabled !== undefined) {
        if (typeof entry.enabled !== 'boolean') return { error: `卡牌 ${sourceId} 的 enabled 需要是 true 或 false` }
        override.enabled = entry.enabled
      }
      if (entry.weight !== undefined) {
        if (!Number.isInteger(entry.weight) || entry.weight < 1 || entry.weight > 10000) {
          return { error: `卡牌 ${sourceId} 的奖池权重需为 1-10000 的整数` }
        }
        override.weight = entry.weight
      }
      if (entry.duplicatePoints !== undefined) {
        if (!nonNegativeInt(entry.duplicatePoints)) return { error: `卡牌 ${sourceId} 的重复补偿应为非负整数` }
        override.duplicatePoints = entry.duplicatePoints
      }
      cards[sourceId] = override
    }
    config.cards = cards
  }
  if (Object.keys(config).length === 0) return { error: '没有需要更新的卡牌目录配置' }
  return { config }
}

async function handleUpdateCollectionCatalog(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  if (!Number.isInteger(body.expectedRevision)) return sendJson(res, 400, { error: 'expectedRevision 需要是整数(先 GET 拿当前版本)' })
  const parsed = validateCatalogChanges(body)
  if (parsed.error) return sendJson(res, 400, { error: parsed.error })
  try {
    const { revision } = writeSection(db, SECTION_CATALOG, parsed.config, {
      expectedRevision: body.expectedRevision,
      actorId: session.row.id,
      auditAction: 'admin.collection-catalog-update',
      auditPayload: { changes: parsed.config },
    })
    sendJson(res, 200, { catalog: effectiveCardCatalog(db), revision })
  } catch (error) {
    if (error instanceof RevisionConflictError) {
      return sendJson(res, 409, { error: error.message, code: 'revision-conflict', currentRevision: error.currentRevision })
    }
    throw error
  }
}

/* ── 栏目六:宝箱奖池 ── */

/** 宝箱 v2 代码默认配置(与 chests.mjs rollChestRewardV2/executeClaim 常量一致;改动只影响新定奖)。 */
export const DEFAULT_CHEST_POOL_CONFIG = {
  eggChance: CHEST_V2_EGG_CHANCE,
  eggDuplicatePoints: CHEST_V2_EGG_DUPLICATE_POINTS,
  itemDuplicatePoints: 30,
  /* 稀有度定档:roll<70 common、roll<95 rare、其余 special(即 70/25/5) */
  cardRarityWeights: { common: 70, rare: 25, special: 5 },
}

/** 有效宝箱奖池配置:代码默认合并后台稀疏覆盖。 */
export function effectiveChestPoolConfig(db) {
  const { config, revision, updatedBy, updatedAt } = readSection(db, SECTION_CHEST_POOL)
  return {
    revision,
    updatedBy,
    updatedAt,
    ...DEFAULT_CHEST_POOL_CONFIG,
    ...config,
    cardRarityWeights: { ...DEFAULT_CHEST_POOL_CONFIG.cardRarityWeights, ...(config.cardRarityWeights ?? {}) },
  }
}

function chestPoolAdminView(db) {
  const config = effectiveChestPoolConfig(db)
  /* 积分/道具档取配置中心有效值(运行时 routes-rewards 消费的同一来源) */
  const pool = getEffectiveValue(db, 'rewards.chestPool')
  const totalWeight = pool.reduce((sum, tier) => sum + tier.weight, 0)
  const withProbability = (tier) => ({ ...tier, probability: totalWeight > 0 ? tier.weight / totalWeight : 0 })
  const rarityTotal = config.cardRarityWeights.common + config.cardRarityWeights.rare + config.cardRarityWeights.special
  return {
    revision: config.revision,
    updatedBy: config.updatedBy,
    updatedAt: config.updatedAt,
    pointsTiers: pool.filter((tier) => tier.kind === 'points').map(withProbability),
    itemTiers: pool.filter((tier) => tier.kind === 'item').map(withProbability),
    cards: {
      rarityWeights: config.cardRarityWeights,
      rarityProbabilities: Object.fromEntries(Object.entries(config.cardRarityWeights)
        .map(([rarity, weight]) => [rarity, rarityTotal > 0 ? weight / rarityTotal : 0])),
      pool: effectiveCardCatalog(db).cards,
    },
    eggs: {
      chance: config.eggChance,
      probability: config.eggChance / 100,
      duplicatePoints: config.eggDuplicatePoints,
      pool: CHEST_V2_EGG_POOL,
    },
    duplicateRules: {
      itemDuplicatePoints: config.itemDuplicatePoints,
      eggDuplicatePoints: config.eggDuplicatePoints,
      cardDuplicatePointsByRarity: effectiveCardCatalog(db).rarityDuplicatePoints,
    },
    /* 每日上限:资格表 UNIQUE(user_id, date) 固定一天一个,属硬性规则不可配置 */
    dailyLimit: { chestsPerUserPerDay: 1, configurable: false, source: 'chest_entitlements UNIQUE(user_id, date)' },
  }
}

function handleChestPool(db, req, res) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, { pool: chestPoolAdminView(db) })
}

function validateChestPoolChanges(body) {
  const input = body.config
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'config 需要是对象' }
  const config = {}
  if (input.eggChance !== undefined) {
    if (!Number.isInteger(input.eggChance) || input.eggChance < 0 || input.eggChance > 100) {
      return { error: '彩蛋掉率 eggChance 需为 0-100 的整数' }
    }
    config.eggChance = input.eggChance
  }
  for (const field of ['eggDuplicatePoints', 'itemDuplicatePoints']) {
    if (input[field] !== undefined) {
      if (!nonNegativeInt(input[field])) return { error: `${field} 应为非负整数` }
      config[field] = input[field]
    }
  }
  if (input.cardRarityWeights !== undefined) {
    const weights = input.cardRarityWeights
    if (!weights || typeof weights !== 'object' || Array.isArray(weights)) return { error: 'cardRarityWeights 需要是对象' }
    const normalized = {}
    for (const rarity of ['common', 'rare', 'special']) {
      const weight = weights[rarity]
      if (!Number.isInteger(weight) || weight < 0 || weight > 100) return { error: `卡牌稀有度 ${rarity} 的权重需为 0-100 的整数` }
      normalized[rarity] = weight
    }
    if (normalized.common + normalized.rare + normalized.special !== 100) {
      return { error: '卡牌稀有度权重 common+rare+special 必须合计 100' }
    }
    config.cardRarityWeights = normalized
  }
  if (Object.keys(config).length === 0) return { error: '没有需要更新的宝箱奖池配置' }
  return { config }
}

async function handleUpdateChestPool(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  if (!Number.isInteger(body.expectedRevision)) return sendJson(res, 400, { error: 'expectedRevision 需要是整数(先 GET 拿当前版本)' })
  const parsed = validateChestPoolChanges(body)
  if (parsed.error) return sendJson(res, 400, { error: parsed.error })
  try {
    const { revision } = writeSection(db, SECTION_CHEST_POOL, parsed.config, {
      expectedRevision: body.expectedRevision,
      actorId: session.row.id,
      auditAction: 'admin.chest-pool-update',
      auditPayload: { changes: parsed.config },
    })
    sendJson(res, 200, { pool: chestPoolAdminView(db), revision })
  } catch (error) {
    if (error instanceof RevisionConflictError) {
      return sendJson(res, 409, { error: error.message, code: 'revision-conflict', currentRevision: error.currentRevision })
    }
    throw error
  }
}

/* ── 路由表(挂载由主会话在 app.mjs 的 ROUTES 追加 ...adminP11Routes) ── */

export const adminP11Routes = [
  { method: 'GET', path: '/api/v1/admin/characters/defaults', handler: handleCharacterDefaults },
  { method: 'POST', path: '/api/v1/admin/characters/defaults/:templateId/toggle', handler: handleToggleCharacterDefault },
  { method: 'GET', path: '/api/v1/admin/characters/tasks', handler: handleCharacterTasks },
  { method: 'POST', path: '/api/v1/admin/characters/tasks/:id/retry', handler: handleRetryCharacterTask },
  { method: 'GET', path: '/api/v1/admin/daily-knowledge-topics', handler: handleDailyKnowledgeTopics },
  { method: 'POST', path: '/api/v1/admin/daily-knowledge-topics/:id/toggle', handler: handleToggleDailyKnowledgeTopic },
  { method: 'GET', path: '/api/v1/admin/daily-knowledge-cards', handler: handleDailyKnowledgeCardTasks },
  { method: 'POST', path: '/api/v1/admin/daily-knowledge-cards/:id/retry', handler: handleRetryDailyKnowledgeCard },
  { method: 'GET', path: '/api/v1/admin/collection/catalog', handler: handleCollectionCatalog },
  { method: 'POST', path: '/api/v1/admin/collection/catalog', handler: handleUpdateCollectionCatalog },
  { method: 'GET', path: '/api/v1/admin/chests/pool', handler: handleChestPool },
  { method: 'POST', path: '/api/v1/admin/chests/pool', handler: handleUpdateChestPool },
]
