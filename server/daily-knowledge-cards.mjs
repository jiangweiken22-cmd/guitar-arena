/**
 * Daily 9:16 knowledge card domain.
 *
 * The check-in route owns the transaction; it should call
 * reserveDailyKnowledgeCard after the new check-in row is committed (or from
 * the same transaction when the route already has one). This module stays
 * independent from the legacy comic tables so the comic migration can remove
 * those records without touching knowledge cards.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'
import { ACTIVE_GUITAR_KNOWLEDGE_TOPICS, validateTopicSources } from './guitar-knowledge-topics.mjs'
import { DEFAULT_CHARACTER_TEMPLATES } from './characters.mjs'
import { nowIso } from './db.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { callKimiJson, callKimiVisionJson } from './kimi.mjs'
import { resolveKimiImageMediaDir } from './kimi-image.mjs'
import { createImageProvider } from './image-provider.mjs'
import { detectRasterMetadata } from './minimax-image.mjs'
import { compositeDailyCard, dailyCardGroundBand, freezeDailyCardCast, prepareDailyCardCast, readContainedFile, sha256, writeCardMedia } from './daily-card-composite.mjs'
import { drawRgba } from './rgba-composite.mjs'
import { normalizePracticeActivity } from './practice-activity.mjs'

export const DAILY_CARD_DIMENSIONS = Object.freeze({ width: 1152, height: 2048 })
export const DAILY_CARD_STATUS = Object.freeze(['queued', 'generating', 'ready', 'failed'])
export const DAILY_CARD_ROLLING_DAYS = 100
const DAILY_CARD_ASPECT_TOLERANCE = 0.005
// image-01-live returns a 16px-grid 9:16 approximation (1536x2752 in the
// observed live result).  This bounded source tolerance only authorizes a
// deterministic center crop and resample before either visual QC; it never
// broadens the published-card aspect contract.
export const DAILY_CARD_SOURCE_ASPECT_TOLERANCE = 0.01
export const DAILY_CARD_BACKGROUND_NORMALIZATION_VERSION = 'center-crop-resample-9x16-v1'
const DAILY_CARD_TRANSLATION_MAX_TOKENS = 1200
const DAILY_CARD_GUEST_RATE_PERCENT = 20
const DAILY_CARD_GUEST_ROLE_IDS = Object.freeze(['momo', 'lili', 'aju', 'ameng', 'qiqi'])
const DAILY_CARD_SCENE_BACKDROPS = Object.freeze([
  '云杉林边的露天练琴营地', '清晨山顶的木质观景台', '海边礁石旁的安静小舞台', '暖光图书馆的音乐角',
  '花园温室里的练琴空间', '雨后小镇的屋顶露台', '秋日果园中的野餐毯', '雪山脚下的木屋门廊',
  '星空下的草地观测台', '湖畔的木栈道与长椅', '山洞外明亮安全的洞口平台', '古老车站旁的街头音乐角',
])
const DAILY_CARD_SCENE_LIGHTS = Object.freeze(['清晨金色柔光', '午后明亮散射光', '蓝调黄昏与暖色灯光', '晴朗月夜的银色柔光'])
const DAILY_CARD_SCENE_CAMERAS = Object.freeze(['平视中景', '略高机位广角', '低机位远景', '侧向三分构图'])
const DAILY_CARD_SCENE_WEATHER = Object.freeze(['空气清新晴朗', '雨后微微反光', '轻柔薄雾', '温和微风与飘落树叶'])
const DAILY_CARD_IMAGE_QC_SCHEMA = {
  type: 'object',
  properties: {
    hasText: { type: 'boolean' }, hasWatermark: { type: 'boolean' }, hasLogo: { type: 'boolean' },
    allCharactersPresent: { type: 'boolean' }, unexpectedCharacter: { type: 'boolean' },
    hasScene: { type: 'boolean' }, mainSubjectsComplete: { type: 'boolean' },
  },
  required: ['hasText', 'hasWatermark', 'hasLogo', 'allCharactersPresent', 'unexpectedCharacter', 'hasScene', 'mainSubjectsComplete'],
  additionalProperties: false,
}
const DAILY_CARD_COMPOSITE_QC_SCHEMA = {
  ...DAILY_CARD_IMAGE_QC_SCHEMA,
  properties: { ...DAILY_CARD_IMAGE_QC_SCHEMA.properties,
    allCharactersGrounded: { type: 'boolean' }, plausibleScaleAndPerspective: { type: 'boolean' },
    foregroundIntegrated: { type: 'boolean' }, topicConnectionVisible: { type: 'boolean' },
    sharedAdventureVisible: { type: 'boolean' }, topicVisualEvidence: { type: 'string', minLength: 1, maxLength: 1200 },
    adventureVisualEvidence: { type: 'string', minLength: 1, maxLength: 1200 } },
  required: [...DAILY_CARD_IMAGE_QC_SCHEMA.required, 'allCharactersGrounded', 'plausibleScaleAndPerspective', 'foregroundIntegrated',
    'topicConnectionVisible', 'sharedAdventureVisible', 'topicVisualEvidence', 'adventureVisualEvidence'],
}
const DAILY_CARD_BACKGROUND_QC_SCHEMA = {
  ...DAILY_CARD_IMAGE_QC_SCHEMA,
  properties: { ...DAILY_CARD_IMAGE_QC_SCHEMA.properties,
    hasContinuousGround: { type: 'boolean' }, foregroundPerspectiveFit: { type: 'boolean' },
    groundBand: { type: 'string', enum: ['lower-third', 'lower-quarter', 'none'] } },
  required: [...DAILY_CARD_IMAGE_QC_SCHEMA.required, 'hasContinuousGround', 'foregroundPerspectiveFit', 'groundBand'],
}
export const DAILY_CARD_SCENE_QC_VERSION = 'observed-ground-narrative-v4'

export function assertDailyCardImageQuality(verdict, phase = 'composite') {
  const schema = phase === 'background' ? DAILY_CARD_BACKGROUND_QC_SCHEMA : DAILY_CARD_COMPOSITE_QC_SCHEMA
  if (!verdict || schema.required.some((key) => key === 'groundBand'
    ? !['lower-third', 'lower-quarter', 'none'].includes(verdict[key])
    : schema.properties[key].type === 'string'
      ? typeof verdict[key] !== 'string' || !verdict[key].trim() || verdict[key].length > 1200
      : typeof verdict[key] !== 'boolean')) {
    throw Object.assign(new Error('知识卡插画质检未返回完整判断'), { code: 'DAILY_CARD_QC_UNAVAILABLE' })
  }
  if (phase === 'background') dailyCardGroundBand(verdict)
  if (verdict.hasText || verdict.hasWatermark || verdict.hasLogo || !verdict.allCharactersPresent
    || verdict.unexpectedCharacter || !verdict.hasScene || !verdict.mainSubjectsComplete) {
    throw Object.assign(new Error('知识卡插画未通过无文字、角色完整性或场景质检'), { code: 'DAILY_CARD_QC_REJECTED' })
  }
  if (phase !== 'background' && (!verdict.allCharactersGrounded || !verdict.plausibleScaleAndPerspective || !verdict.foregroundIntegrated)) {
    throw Object.assign(new Error('知识卡角色接地、透视比例或前景融合未通过质检'), { code: 'DAILY_CARD_SCENE_QC_REJECTED' })
  }
  if (phase !== 'background' && (!verdict.topicConnectionVisible || !verdict.sharedAdventureVisible)) {
    throw Object.assign(new Error('知识卡缺少可观察的主题联系或全体角色共同冒险，不能发布无关风景贴纸合照'), { code: 'DAILY_CARD_NARRATIVE_QC_REJECTED' })
  }
  return { ...verdict, sceneQcVersion: DAILY_CARD_SCENE_QC_VERSION }
}

function dailyCardQualityInput(card, phase) {
  const topic = card.topic ?? {}
  return {
    phase, sceneQcVersion: DAILY_CARD_SCENE_QC_VERSION,
    topic: { id: topic.id ?? card.topicId, title: topic.title ?? '', verifiedFact: topic.verifiedFact ?? '',
      childFriendlyExplanation: topic.childFriendlyExplanation ?? '', commonMisconception: topic.commonMisconception ?? '',
      safeExamples: topic.safeExamples ?? [] },
    characters: card.characters.map((character) => ({ id: character.id, name: character.name, role: character.role,
      characterVersion: character.characterVersion, sha256: character.renderRef?.sha256, pose: character.renderRef?.pose })),
  }
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const dailyCardTranslationJobs = new WeakMap()

function dayAdd(date, delta) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + delta)
  return value.toISOString().slice(0, 10)
}

function hash(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex')
}

function sceneIdentity(userId, date, topic, characters, attempt = 0) {
  const cast = characters.map((character) => `${character.templateId ?? character.id}:${character.characterVersion ?? 'v1'}`).join('|')
  const base = hash(`${userId}|${date}|${topic.id}|${cast}|daily-card-scene-v1`)
  const seed = hash(`${base}|${attempt}`)
  const plan = {
    backdrop: DAILY_CARD_SCENE_BACKDROPS[Number.parseInt(seed.slice(0, 8), 16) % DAILY_CARD_SCENE_BACKDROPS.length],
    light: DAILY_CARD_SCENE_LIGHTS[Number.parseInt(seed.slice(8, 16), 16) % DAILY_CARD_SCENE_LIGHTS.length],
    camera: DAILY_CARD_SCENE_CAMERAS[Number.parseInt(seed.slice(16, 24), 16) % DAILY_CARD_SCENE_CAMERAS.length],
    weather: DAILY_CARD_SCENE_WEATHER[Number.parseInt(seed.slice(24, 32), 16) % DAILY_CARD_SCENE_WEATHER.length],
  }
  return { seed, signature: hash(JSON.stringify({ topic: topic.id, cast, plan })), plan }
}

function scenePlanFromSeed(seed) {
  const value = String(seed ?? '')
  if (!value) return null
  return {
    backdrop: DAILY_CARD_SCENE_BACKDROPS[Number.parseInt(value.slice(0, 8), 16) % DAILY_CARD_SCENE_BACKDROPS.length],
    light: DAILY_CARD_SCENE_LIGHTS[Number.parseInt(value.slice(8, 16), 16) % DAILY_CARD_SCENE_LIGHTS.length],
    camera: DAILY_CARD_SCENE_CAMERAS[Number.parseInt(value.slice(16, 24), 16) % DAILY_CARD_SCENE_CAMERAS.length],
    weather: DAILY_CARD_SCENE_WEATHER[Number.parseInt(value.slice(24, 32), 16) % DAILY_CARD_SCENE_WEATHER.length],
  }
}

function imagePerceptualHash(decoded) {
  const width = Number(decoded?.width)
  const height = Number(decoded?.height)
  const pixels = decoded?.data
  if (!width || !height || !pixels?.length) return null
  const values = []
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      const x = Math.min(width - 1, Math.floor((column + 0.5) * width / 8))
      const y = Math.min(height - 1, Math.floor((row + 0.5) * height / 8))
      const offset = (y * width + x) * 4
      values.push(0.299 * pixels[offset] + 0.587 * pixels[offset + 1] + 0.114 * pixels[offset + 2])
    }
  }
  const average = values.reduce((sum, value) => sum + value, 0) / values.length
  let bits = ''
  for (const value of values) bits += value >= average ? '1' : '0'
  return BigInt(`0b${bits}`).toString(16).padStart(16, '0')
}

function hammingDistance(left, right) {
  if (!left || !right || left.length !== right.length) return Infinity
  let value = BigInt(`0x${left}`) ^ BigInt(`0x${right}`)
  let count = 0
  while (value) { count += Number(value & 1n); value >>= 1n }
  return count
}

function assertNoNearDuplicateImage(db, userId, cardId, perceptualHash) {
  if (!perceptualHash) return
  const history = db.prepare(`SELECT image_perceptual_hash FROM daily_knowledge_cards
    WHERE user_id = ? AND id <> ? AND status = 'ready' AND image_perceptual_hash IS NOT NULL`).all(userId, cardId)
  if (history.some((row) => hammingDistance(perceptualHash, row.image_perceptual_hash) <= 6)) {
    throw Object.assign(new Error('知识卡插画与历史画面过于相似'), { code: 'DAILY_CARD_DUPLICATE_IMAGE' })
  }
}

export function dailyCardSceneSignature({ userId, date, topic, characters, attempt = 0 }) {
  return sceneIdentity(userId, date, topic, characters, attempt)
}

function validDate(date) {
  if (!DATE_RE.test(String(date))) return false
  const value = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(value.valueOf()) && value.toISOString().slice(0, 10) === date
}

/** Shared idempotent schema; intentionally separate from db.mjs for rollout safety. */
export function ensureDailyKnowledgeCardSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS daily_knowledge_cards(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  card_date TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  topic_snapshot_json TEXT NOT NULL,
  character_snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','generating','ready','failed')),
  image_asset_path TEXT,
  image_mime_type TEXT,
  image_width INTEGER,
  image_height INTEGER,
  scene_seed TEXT,
  scene_signature TEXT,
  image_perceptual_hash TEXT,
  image_quality_json TEXT,
  model_version TEXT,
  prompt_hash TEXT,
  error_code TEXT,
  error_message TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, card_date)
);
CREATE INDEX IF NOT EXISTS idx_daily_knowledge_cards_user_date
  ON daily_knowledge_cards(user_id, card_date DESC);
CREATE INDEX IF NOT EXISTS idx_daily_knowledge_cards_topic_date
  ON daily_knowledge_cards(user_id, topic_id, card_date DESC);
CREATE TABLE IF NOT EXISTS daily_knowledge_topic_states(
  topic_id TEXT PRIMARY KEY,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  updated_at TEXT NOT NULL
);
`)
  const columns = new Set(db.prepare('PRAGMA table_info(daily_knowledge_cards)').all().map((column) => column.name))
  for (const [name, type] of Object.entries({
    scene_seed: 'TEXT', scene_signature: 'TEXT', image_perceptual_hash: 'TEXT', image_quality_json: 'TEXT',
    render_manifest_json: 'TEXT', background_asset_path: 'TEXT', background_sha256: 'TEXT',
    background_metadata_json: 'TEXT', background_attempt: 'INTEGER NOT NULL DEFAULT 0',
    source_completion_id: 'TEXT', source_checkin_id: 'TEXT', source_session_ids_json: 'TEXT',
    source_timezone: 'TEXT', source_completed_at: 'TEXT', qualification_version: 'INTEGER',
    source_reward_date: 'TEXT', source_reward_timezone: 'TEXT',
  })) {
    if (!columns.has(name)) db.exec(`ALTER TABLE daily_knowledge_cards ADD COLUMN ${name} ${type}`)
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_knowledge_cards_user_scene_signature
    ON daily_knowledge_cards(user_id, scene_signature) WHERE scene_signature IS NOT NULL`)
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_knowledge_cards_completion
    ON daily_knowledge_cards(source_completion_id) WHERE source_completion_id IS NOT NULL`)
  const checkinIndex = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_daily_knowledge_cards_checkin'").get()
  if (checkinIndex && !/qualification_version\s*=\s*1/.test(checkinIndex.sql)) {
    db.exec('DROP INDEX idx_daily_knowledge_cards_checkin')
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_knowledge_cards_checkin
    ON daily_knowledge_cards(source_checkin_id) WHERE source_checkin_id IS NOT NULL AND qualification_version = 1`)
}

function json(text, fallback) {
  try { return JSON.parse(text) } catch { return fallback }
}

export function dailyKnowledgeCardGenerationAvailability(db, env = process.env) {
  // Exact true is deliberate: corrupt/missing configuration must not authorize a paid call.
  let enabled = false
  try { enabled = getEffectiveValue(db, 'daily_cards.enabled', env) === true } catch { /* fail closed */ }
  return enabled ? { enabled: true } : { enabled: false, code: 'DAILY_CARD_GENERATION_NOT_OPEN' }
}

function cardView(row, db) {
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id,
    date: row.card_date,
    topicId: row.topic_id,
    topic: json(row.topic_snapshot_json, { id: row.topic_id }),
    characters: json(row.character_snapshot_json, []),
    sceneSeed: row.scene_seed ?? null,
    sceneSignature: row.scene_signature ?? null,
    imagePerceptualHash: row.image_perceptual_hash ?? null,
    imageQuality: json(row.image_quality_json, null),
    renderManifest: json(row.render_manifest_json, null),
    qualification: row.source_completion_id ? {
      status: 'qualified',
      version: row.qualification_version,
      completionId: row.source_completion_id,
      checkinId: row.source_checkin_id,
      sessionIds: json(row.source_session_ids_json, []),
      timezone: row.source_timezone,
      completedAt: row.source_completed_at,
      cardDate: row.card_date,
      cardTimezone: row.source_timezone,
      rewardDate: row.source_reward_date ?? null,
      rewardTimezone: row.source_reward_timezone ?? null,
    } : row.status === 'ready' ? { status: 'legacy-unverified' }
      : { status: 'pending', code: 'DAILY_CARD_LEGACY_SOURCE_PENDING' },
    status: row.status,
    generationAvailability: dailyKnowledgeCardGenerationAvailability(db),
    imageAssetPath: row.image_asset_path ?? null,
    imageMimeType: row.image_mime_type ?? null,
    width: row.image_width ?? null,
    height: row.image_height ?? null,
    modelVersion: row.model_version ?? null,
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    retryCount: row.retry_count,
    isFavorite: row.is_favorite === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function topicSnapshot(topic, characters, now) {
  const researched = topic.sourceReferences !== undefined
  const sourceErrors = validateTopicSources(topic)
  if (sourceErrors.length) throw Object.assign(new Error(sourceErrors.join('; ')), { code: 'DAILY_CARD_TOPIC_SOURCES_INVALID' })
  const snapshot = {
    id: topic.id,
    category: topic.category,
    difficulty: topic.difficulty,
    title: topic.title,
    verifiedFact: topic.verifiedFact,
    childFriendlyExplanation: topic.childFriendlyExplanation,
    commonMisconception: topic.commonMisconception ?? null,
    safeExamples: Array.isArray(topic.safeExamples) ? [...topic.safeExamples] : [],
    copyVersion: researched ? 3 : 2,
    practiceTip: Array.isArray(topic.safeExamples) ? topic.safeExamples[0]?.trim() ?? '' : '',
    sourceNote: topic.sourceNote,
    reviewStatus: topic.reviewStatus,
    ...(researched ? { sourceReferences: structuredClone(topic.sourceReferences) }
      : topic.translations?.en ? { translations: { en: { ...topic.translations.en } } } : {}),
  }
  if (researched) {
    const source = dailyCardTranslationSource(snapshot, characters)
    snapshot.translations = { en: {
      ...topic.translations.en,
      // Proper names and free text keep their exact frozen identity in both languages.
      characterNames: source.characterNames,
      language: 'en', sourceHash: hash(JSON.stringify(source)), createdAt: now,
      modelVersion: 'reviewed-topic-catalog-v1',
    } }
  }
  return snapshot
}

function dailyCardTranslationSource(topic, characters) {
  return {
    title: topic.title,
    verifiedFact: topic.verifiedFact,
    childFriendlyExplanation: topic.childFriendlyExplanation,
    sourceNote: topic.sourceNote ?? '',
    characterNames: characters.map((character) => character.name),
    // Legacy snapshots retain the exact original hash contract and cached English.
    ...(topic.copyVersion === 2 ? { copyVersion: 2, practiceTip: topic.practiceTip ?? '' } : {}),
    ...(topic.copyVersion === 3 ? { copyVersion: 3, practiceTip: topic.practiceTip ?? '', sourceReferences: topic.sourceReferences } : {}),
  }
}

/**
 * A frozen snapshot must not silently change source-contract generations.
 * v3 is the only contract that carries structured, reviewed references; an
 * absent version remains the legacy v2 shape for historical cards.
 */
function validateFrozenTopicSourceContract(topic) {
  if (!topic || typeof topic !== 'object' || Array.isArray(topic)) return ['invalid topic snapshot']
  const hasStructuredReferences = Object.prototype.hasOwnProperty.call(topic ?? {}, 'sourceReferences')
    && topic.sourceReferences !== undefined
  if (topic?.copyVersion !== undefined && ![2, 3].includes(topic.copyVersion)) {
    return ['unsupported copyVersion']
  }
  if (topic?.copyVersion === 3 && !hasStructuredReferences) {
    return ['copyVersion 3 requires sourceReferences']
  }
  if (hasStructuredReferences && topic.copyVersion !== 3) {
    return ['sourceReferences require copyVersion 3']
  }
  return validateTopicSources(topic)
}

function dailyCardTranslationSchema(source) {
  const text = { type: 'string', minLength: 1, maxLength: 600 }
  const properties = { title: text, verifiedFact: text, childFriendlyExplanation: text, sourceNote: text }
  const required = Object.keys(properties)
  if ([2, 3].includes(source.copyVersion)) {
    properties.practiceTip = text
    required.push('practiceTip')
  }
  if (source.characterNames.length) {
    properties.characterNames = {
      type: 'array', minItems: source.characterNames.length, maxItems: source.characterNames.length,
      prefixItems: source.characterNames.map(() => text),
    }
    required.push('characterNames')
  }
  return {
    type: 'object', additionalProperties: false,
    properties, required,
  }
}

function validDailyCardTranslation(value, source) {
  const fields = ['title', 'verifiedFact', 'childFriendlyExplanation', 'sourceNote', ...([2, 3].includes(source.copyVersion) ? ['practiceTip'] : [])]
  return value && fields.every((field) =>
    typeof value[field] === 'string' && value[field].trim() && value[field].length <= 600 && !/\p{Script=Han}/u.test(value[field]))
    && (![2, 3].includes(source.copyVersion) || ![value.verifiedFact.trim(), value.childFriendlyExplanation.trim()].includes(value.practiceTip.trim()))
    && (source.characterNames.length === 0 || (Array.isArray(value.characterNames)
      && value.characterNames.length === source.characterNames.length
      && value.characterNames.every((name, index) => typeof name === 'string' && name.trim() && name.length <= 600
        && (source.copyVersion === 3 ? name === source.characterNames[index] : !/\p{Script=Han}/u.test(name)))))
}

/** Translate only when requested; failure leaves the frozen Chinese copy readable. */
export async function translateDailyKnowledgeCard(db, userId, cardId, { fetchImpl, now = nowIso() } = {}) {
  ensureDailyKnowledgeCardSchema(db)
  const row = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ? AND user_id = ?').get(cardId, userId)
  if (!row) return { status: 404, body: { error: '知识卡不存在' } }
  const topic = json(row.topic_snapshot_json, { id: row.topic_id })
  const characters = json(row.character_snapshot_json, [])
  const sourceContractErrors = validateFrozenTopicSourceContract(topic)
  if (sourceContractErrors.length) {
    return { status: 409, body: { error: '已审核双语来源快照不完整，请联系管理员复核', code: 'DAILY_CARD_TRANSLATION_SOURCE_INVALID' } }
  }
  const source = dailyCardTranslationSource(topic, characters)
  if ([2, 3].includes(source.copyVersion) && (typeof source.practiceTip !== 'string' || !source.practiceTip.trim())) {
    return { status: 409, body: { error: '知识卡练习提示快照缺失，请联系管理员复核', code: 'DAILY_CARD_TRANSLATION_SOURCE_INVALID' } }
  }
  const sourceHash = hash(JSON.stringify(source))
  const cached = topic.translations?.en
  if (cached) {
    if (cached.sourceHash === sourceHash && validDailyCardTranslation(cached, source)) {
      return { status: 200, body: { card: cardView(row, db), cached: true } }
    }
    return { status: 409, body: { error: '英文知识文案已冻结但与原始内容不匹配，请联系管理员复核', code: 'DAILY_CARD_TRANSLATION_FROZEN_INVALID' } }
  }

  if (topic.copyVersion === 3) {
    return { status: 409, body: { error: '已审核双语来源快照缺失，请联系管理员复核', code: 'DAILY_CARD_TRANSLATION_SOURCE_INVALID' } }
  }

  if (!dailyKnowledgeCardGenerationAvailability(db).enabled) {
    return { status: 503, body: { error: '每日知识卡翻译尚未开放，原文与已缓存译文仍可阅读。', code: 'DAILY_CARD_GENERATION_NOT_OPEN' } }
  }

  let jobs = dailyCardTranslationJobs.get(db)
  if (!jobs) { jobs = new Map(); dailyCardTranslationJobs.set(db, jobs) }
  const jobKey = `${userId}:${cardId}:${sourceHash}`
  if (jobs.has(jobKey)) return jobs.get(jobKey)
  const job = (async () => {
    let result
    try {
      result = await callKimiJson({
        prompt: [
          'Translate this guitar-learning knowledge card into clear, friendly English for children and beginners.',
          'Preserve every fact and meaning. Keep each field distinct, use natural concise wording, and return only English text.',
          'When practiceTip is supplied, translate its exact topic-specific activity. Do not replace it with generic slow practice or repeat the fact.',
          JSON.stringify(source),
        ].join('\n'),
        schema: dailyCardTranslationSchema(source), schemaName: 'daily_guitar_knowledge_translation',
        maxTokens: DAILY_CARD_TRANSLATION_MAX_TOKENS, fetchImpl, db, userId, assetId: cardId,
      })
    } catch (error) {
      return { status: 502, body: { error: '英文知识文案暂时无法生成，仍可阅读中文内容', code: error?.code ?? 'DAILY_CARD_TRANSLATION_UNAVAILABLE' } }
    }
    if (!validDailyCardTranslation(result.json, source)) {
      return { status: 502, body: { error: '英文知识文案未通过校验，仍可阅读中文内容', code: 'DAILY_CARD_TRANSLATION_INVALID' } }
    }
    const translation = {
      title: result.json.title.trim(),
      verifiedFact: result.json.verifiedFact.trim(),
      childFriendlyExplanation: result.json.childFriendlyExplanation.trim(),
      sourceNote: result.json.sourceNote.trim(),
      ...([2, 3].includes(source.copyVersion) ? { practiceTip: result.json.practiceTip.trim() } : {}),
      ...(source.characterNames.length ? { characterNames: result.json.characterNames.map((name) => name.trim()) } : {}),
      language: 'en', sourceHash, createdAt: now,
      modelVersion: result.modelVersion ?? result.model,
    }
    const nextTopic = { ...topic, translations: { ...topic.translations, en: translation } }
    const changed = db.prepare(`UPDATE daily_knowledge_cards SET topic_snapshot_json = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND topic_snapshot_json = ?`)
      .run(JSON.stringify(nextTopic), nowIso(), cardId, userId, row.topic_snapshot_json).changes
    if (!changed) return { status: 409, body: { error: '知识主题已更新，请重新请求英文文案', code: 'DAILY_CARD_TRANSLATION_SOURCE_CHANGED' } }
    const updated = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ? AND user_id = ?').get(cardId, userId)
    return { status: 200, body: { card: cardView(updated, db), cached: false } }
  })()
  jobs.set(jobKey, job)
  try { return await job } finally { jobs.delete(jobKey) }
}

function castSnapshot(db, userId, date) {
  const roster = db.prepare('SELECT active_protagonist_id, active_companion_ids_json FROM character_rosters WHERE user_id = ?').get(userId)
  const ids = []
  if (roster?.active_protagonist_id) ids.push(roster.active_protagonist_id)
  ids.push(...json(roster?.active_companion_ids_json, []))

  // ponytail: one query and a deterministic fallback keep the card useful for
  // old accounts whose roster has not been seeded yet.
  const rows = ids.length
    ? db.prepare(`SELECT * FROM user_characters WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`).all(userId, ...ids)
    : []
  const byId = new Map(rows.map((row) => [row.id, row]))
  const result = ids.map((id) => {
    const row = byId.get(id)
    if (!row) return {
      id, name: '待确认角色', role: id === roster?.active_protagonist_id ? 'protagonist' : 'companion',
      source: 'unavailable', characterVersion: 'unknown', renderError: 'DAILY_CARD_CHARACTER_ROSTER_INVALID',
    }
    return {
      id: row.id,
      name: row.name,
      role: row.id === roster?.active_protagonist_id ? 'protagonist' : 'companion',
      source: row.source,
      templateId: row.template_id ?? null,
      characterVersion: row.approved_version ?? row.asset_version ?? 'v1',
      approvedAssetId: row.approved_asset_id ?? null,
      assetPath: approvedCharacterAssetPath(db, userId, row),
      personality: row.personality,
      speciesOrType: row.species_or_type,
      clothing: row.clothing,
      colorPalette: json(row.color_palette_json, []),
    }
  })
  const cast = result.length ? result : []

  if (!cast.length) {
    const fallback = db.prepare(`SELECT id, name, source, template_id, asset_version, personality,
      species_or_type, clothing, color_palette_json FROM user_characters
      WHERE user_id = ? AND source = 'default' AND template_id = 'pangda' LIMIT 1`).get(userId)
    cast.push(fallback ? {
      id: fallback.id, name: fallback.name, role: 'protagonist', source: fallback.source,
      templateId: fallback.template_id, characterVersion: fallback.asset_version ?? 'v1',
      approvedAssetId: null, assetPath: null, personality: fallback.personality,
      speciesOrType: fallback.species_or_type, clothing: fallback.clothing,
      colorPalette: json(fallback.color_palette_json, []),
    } : {
      id: `default|${userId}|pangda`, name: '胖哒', role: 'protagonist', source: 'default',
      templateId: 'pangda', characterVersion: 'v1', approvedAssetId: null, assetPath: null,
      personality: '暖心鼓励队长', speciesOrType: '胖熊猫', clothing: '黄色卫衣', colorPalette: ['#F3B73F', '#293044'],
    })
  }

  const hasLegacyCast = cast.some((character) => character.source === 'legacy')
  const guestRoll = Number.parseInt(hash(`${userId}|${date}|daily-card-guest-v1`).slice(0, 8), 16) % 100
  if (!hasLegacyCast && guestRoll < DAILY_CARD_GUEST_RATE_PERCENT) {
    const approvedPool = DAILY_CARD_GUEST_ROLE_IDS
      .map((templateId) => DEFAULT_CHARACTER_TEMPLATES.find((template) => template.templateId === templateId))
      .filter(Boolean)
      .filter((template) => !cast.some((character) => character.templateId === template.templateId))
      .filter((template) => {
        const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_p11_character_defaults'").get()
        if (!exists) return true
        const state = db.prepare('SELECT enabled FROM admin_p11_character_defaults WHERE template_id = ?').get(template.templateId)
        return state?.enabled !== 0
      })
    if (approvedPool.length) {
      approvedPool.sort((a, b) => hash(`${userId}|${date}|${a.templateId}`).localeCompare(hash(`${userId}|${date}|${b.templateId}`)))
      const template = approvedPool[0]
      const row = db.prepare(`SELECT * FROM user_characters WHERE user_id = ? AND source = 'default' AND template_id = ? LIMIT 1`)
        .get(userId, template.templateId)
      cast.push({
        id: row?.id ?? `daily-guest|${userId}|${template.templateId}`,
        name: row?.name ?? template.name, role: 'guest', source: 'reviewed-default-pool',
        templateId: template.templateId, characterVersion: row?.approved_version ?? row?.asset_version ?? 'v1',
        approvedAssetId: row?.approved_asset_id ?? null,
        assetPath: row ? approvedCharacterAssetPath(db, userId, row) : null,
        personality: row?.personality ?? template.personality,
        speciesOrType: row?.species_or_type ?? template.speciesOrType,
        clothing: row?.clothing ?? template.clothing,
        colorPalette: row ? json(row.color_palette_json, template.colorPalette) : [...template.colorPalette],
        reviewStatus: 'approved',
      })
    }
  }
  return cast
}

function approvedCharacterAssetPath(db, userId, character) {
  if (!character.approved_asset_id) return null
  return db.prepare(`SELECT asset_path FROM generated_assets
    WHERE id = ? AND user_id = ? AND kind = 'character-base' AND status = 'succeeded'
      AND (character_id = ? OR (character_id IS NULL AND variant = ?))
      AND generation_version = ?`)
    .get(character.approved_asset_id, userId, character.id, character.id,
      character.approved_version ?? character.asset_version)?.asset_path ?? null
}

function dailyKnowledgeTopics(db, topics = ACTIVE_GUITAR_KNOWLEDGE_TOPICS) {
  const states = new Map(db.prepare('SELECT topic_id, active FROM daily_knowledge_topic_states').all()
    .map((row) => [row.topic_id, row.active === 1]))
  return topics.filter((topic) => topic.active === true && topic.reviewStatus === 'approved'
    && (states.get(topic.id) ?? true))
}

/** Daily-card-only topic state; comic admin toggles cannot affect this pool. */
export function setDailyKnowledgeTopicActive(db, topicId, active, { topics = ACTIVE_GUITAR_KNOWLEDGE_TOPICS, now = nowIso() } = {}) {
  ensureDailyKnowledgeCardSchema(db)
  const topic = topics.find((item) => item.id === topicId)
  if (!topic) return { status: 404, body: { error: '每日知识主题不存在' } }
  if (typeof active !== 'boolean') return { status: 400, body: { error: 'active 需要是 true 或 false' } }
  db.prepare(`INSERT INTO daily_knowledge_topic_states(topic_id, active, updated_at) VALUES(?, ?, ?)
    ON CONFLICT(topic_id) DO UPDATE SET active = excluded.active, updated_at = excluded.updated_at`)
    .run(topicId, active ? 1 : 0, now)
  return { status: 200, body: { topicId, active } }
}

export function listDailyKnowledgeTopics(db, { topics = ACTIVE_GUITAR_KNOWLEDGE_TOPICS } = {}) {
  ensureDailyKnowledgeCardSchema(db)
  const states = new Map(db.prepare('SELECT topic_id, active FROM daily_knowledge_topic_states').all()
    .map((row) => [row.topic_id, row.active === 1]))
  return topics.map((topic) => ({
    ...topic,
    dailyCardActive: topic.active === true && topic.reviewStatus === 'approved' && (states.get(topic.id) ?? true),
  }))
}

function selectTopic(db, userId, date, topics = ACTIVE_GUITAR_KNOWLEDGE_TOPICS) {
  const start = dayAdd(date, -(DAILY_CARD_ROLLING_DAYS - 1))
  const used = new Set(db.prepare(`SELECT DISTINCT topic_id FROM daily_knowledge_cards
    WHERE user_id = ? AND card_date BETWEEN ? AND ?`).all(userId, start, date).map((row) => row.topic_id))
  const candidates = dailyKnowledgeTopics(db, topics).filter((topic) => !used.has(topic.id))
  if (!candidates.length) return null
  const seed = hash(`${userId}|${date}|daily-knowledge-card`)
  candidates.sort((a, b) => {
    const left = hash(`${seed}|${a.id}`)
    const right = hash(`${seed}|${b.id}`)
    return left < right ? -1 : left > right ? 1 : 0
  })
  return candidates[0]
}

function completionDateInZone(iso, timezone) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(new Date(iso))
}

/** Only newly recorded, explicit original endpoints prove a completion date.
 * Existing segment rows cannot prove whether they were split or receipt-time inferred. */
function checkinIsEligibleV1(db, userId, date, frozenCompletionId) {
  const checkin = db.prepare('SELECT id, minutes, source, created_at, practice_completion_ref FROM checkins WHERE user_id = ? AND date = ?').get(userId, date)
  if (!checkin) return { ok: false, reason: 'CHECKIN_REQUIRED' }
  let completion
  if (checkin.practice_completion_ref) {
    completion = db.prepare(`SELECT c.* FROM practice_completion_refs r JOIN practice_completions c
      ON c.id = r.completion_id AND c.user_id = r.user_id WHERE r.user_id = ? AND r.client_ref = ?`)
      .get(userId, checkin.practice_completion_ref)
    if (!completion) return { ok: false, reason: 'DAILY_CARD_COMPLETION_PENDING' }
    if ((completion.contract_version ?? 1) !== 1) return { ok: false, reason: 'DAILY_CARD_COMPLETION_ASSOCIATION_PENDING' }
    if (completion.card_date !== date) return { ok: false, reason: 'DAILY_CARD_COMPLETION_DATE_MISMATCH' }
  } else {
    // A reserved card already resolved ambiguity; later practice cannot replace its source.
    const candidates = frozenCompletionId
      ? db.prepare('SELECT * FROM practice_completions WHERE user_id = ? AND card_date = ? AND contract_version = 1 AND id = ?').all(userId, date, frozenCompletionId)
      : db.prepare('SELECT * FROM practice_completions WHERE user_id = ? AND card_date = ? AND seconds > 0 AND contract_version = 1').all(userId, date)
    if (!candidates.length) {
      const legacy = db.prepare('SELECT 1 FROM practice_sessions WHERE user_id = ? AND completion_id IS NULL LIMIT 1').get(userId)
      return { ok: false, reason: legacy ? 'DAILY_CARD_LEGACY_SOURCE_PENDING' : 'PRACTICE_REQUIRED' }
    }
    if (candidates.length !== 1) return { ok: false, reason: 'DAILY_CARD_COMPLETION_AMBIGUOUS' }
    const unproven = db.prepare('SELECT started_at, ended_at FROM practice_sessions WHERE user_id = ? AND completion_id IS NULL').all(userId)
    if (!frozenCompletionId && unproven.some((row) => [row.started_at, row.ended_at].some((time) => Number.isFinite(Date.parse(time))
      && completionDateInZone(time, 'Asia/Shanghai') === date))) {
      return { ok: false, reason: 'DAILY_CARD_LEGACY_SOURCE_PENDING' }
    }
    completion = candidates[0]
    if (Date.parse(completion.created_at) >= Date.parse(checkin.created_at)) return { ok: false, reason: 'DAILY_CARD_COMPLETION_REFERENCE_REQUIRED' }
    // Compatibility only for a single, entirely same-day original interval in
    // both frozen zones. A cross-midnight split needs an explicit reference.
    if ([completionDateInZone(completion.started_at, 'Asia/Shanghai'),
      completionDateInZone(completion.started_at, completion.practice_timezone),
      completionDateInZone(completion.completed_at, completion.practice_timezone)].some((value) => value !== date)) {
      return { ok: false, reason: 'DAILY_CARD_COMPLETION_REFERENCE_REQUIRED' }
    }
  }
  if (completion.seconds <= 0 || completion.card_timezone !== 'Asia/Shanghai'
    || completionDateInZone(completion.completed_at, 'Asia/Shanghai') !== date
    || Date.parse(completion.completed_at) > Date.now()) return { ok: false, reason: 'DAILY_CARD_COMPLETION_INVALID' }
  const sessions = db.prepare(`SELECT id, seconds FROM practice_sessions WHERE user_id = ? AND completion_id = ? ORDER BY started_at, id`)
    .all(userId, completion.id)
  if (!sessions.length || sessions.some((row) => row.seconds < 0)
    || sessions.reduce((total, row) => total + row.seconds, 0) !== completion.seconds) {
    return { ok: false, reason: 'DAILY_CARD_COMPLETION_PENDING' }
  }
  return { ok: true, version: 1, checkin, completion, sessionIds: sessions.map((row) => row.id) }
}

function completionIsEligibleV2(db, userId, date, completion, checkinId) {
  if (!completion || completion.user_id !== userId || completion.contract_version !== 2
    || completion.card_date !== date || completion.card_timezone !== 'Asia/Shanghai'
    || !Number.isSafeInteger(completion.seconds) || completion.seconds <= 0
    || !Number.isFinite(Date.parse(completion.completed_at))
    || Date.parse(completion.completed_at) > Date.now()) return { ok: false, reason: 'DAILY_CARD_COMPLETION_INVALID' }
  try {
    if (completionDateInZone(completion.completed_at, 'Asia/Shanghai') !== date
      || !validDate(completion.reward_date) || typeof completion.reward_timezone !== 'string' || !completion.reward_timezone
      || completionDateInZone(completion.completed_at, completion.reward_timezone) !== completion.reward_date) {
      return { ok: false, reason: 'DAILY_CARD_COMPLETION_DATE_MISMATCH' }
    }
  } catch { return { ok: false, reason: 'DAILY_CARD_COMPLETION_INVALID' } }
  if (completion.activity_status !== 'complete') return { ok: false, reason: 'DAILY_CARD_ACTIVITY_INCOMPLETE' }
  const activity = normalizePracticeActivity({ version: completion.activity_version, status: completion.activity_status,
    segments: json(completion.activity_segments_json, null) }, completion.seconds, Date.parse(completion.completed_at))
  if (activity.error || !completion.activity_hash || activity.hash !== completion.activity_hash) {
    return { ok: false, reason: 'DAILY_CARD_ACTIVITY_INVALID' }
  }
  const sessions = db.prepare('SELECT id, user_id, seconds FROM practice_sessions WHERE completion_id = ? ORDER BY started_at, id').all(completion.id)
  if (!sessions.length || sessions.some((row) => row.user_id !== userId || !Number.isSafeInteger(row.seconds) || row.seconds < 0)
    || sessions.reduce((total, row) => total + row.seconds, 0) !== completion.seconds) {
    return { ok: false, reason: 'DAILY_CARD_COMPLETION_PENDING' }
  }
  const checkin = db.prepare(`SELECT c.* FROM checkin_practice_completions link JOIN checkins c
    ON c.id = link.checkin_id AND c.user_id = link.user_id
    WHERE link.user_id = ? AND link.completion_id = ? AND c.date = ? AND (? IS NULL OR c.id = ?)`)
    .get(userId, completion.id, completion.reward_date, checkinId ?? null, checkinId ?? null)
  if (!checkin) return { ok: false, reason: 'DAILY_CARD_COMPLETION_ASSOCIATION_PENDING' }
  return { ok: true, version: 2, checkin, completion, sessionIds: sessions.map((row) => row.id) }
}

function checkinIsEligible(db, userId, date) {
  const candidates = db.prepare(`SELECT * FROM practice_completions
    WHERE user_id = ? AND card_date = ? AND contract_version = 2 ORDER BY completed_at, id`).all(userId, date)
  let pending
  for (const completion of candidates) {
    const eligible = completionIsEligibleV2(db, userId, date, completion)
    if (eligible.ok) return eligible
    pending ??= eligible
  }
  const legacy = checkinIsEligibleV1(db, userId, date)
  return legacy.ok ? legacy : pending ?? legacy
}

/** Revalidate the frozen source before any new generation; ready history remains readable. */
function frozenCardSourceIsEligible(db, row) {
  if (!row.source_completion_id || !row.source_checkin_id || ![1, 2].includes(row.qualification_version)) {
    return { ok: false, reason: 'DAILY_CARD_LEGACY_SOURCE_PENDING' }
  }
  const completion = db.prepare('SELECT * FROM practice_completions WHERE id = ? AND user_id = ?').get(row.source_completion_id, row.user_id)
  const eligible = row.qualification_version === 2
    ? completionIsEligibleV2(db, row.user_id, row.card_date, completion, row.source_checkin_id)
    : checkinIsEligibleV1(db, row.user_id, row.card_date, row.source_completion_id)
  if (!eligible.ok) return eligible
  const frozenIds = json(row.source_session_ids_json, null)
  if (eligible.completion.id !== row.source_completion_id || eligible.checkin.id !== row.source_checkin_id
    || row.source_timezone !== 'Asia/Shanghai' || eligible.completion.completed_at !== row.source_completed_at
    || !Array.isArray(frozenIds) || JSON.stringify(frozenIds) !== JSON.stringify(eligible.sessionIds)
    || (row.qualification_version === 2 && (row.source_reward_date !== eligible.completion.reward_date
      || row.source_reward_timezone !== eligible.completion.reward_timezone))) {
    return { ok: false, reason: 'DAILY_CARD_FROZEN_SOURCE_MISMATCH' }
  }
  return eligible
}

export function dailyKnowledgeCardQualification(db, userId, date) {
  ensureDailyKnowledgeCardSchema(db)
  const card = db.prepare('SELECT * FROM daily_knowledge_cards WHERE user_id = ? AND card_date = ?').get(userId, date)
  if (card?.source_completion_id) return { ...cardView(card, db).qualification, date }
  if (card?.status === 'ready') return { status: 'legacy-unverified', date }
  if (card) return { status: 'pending', date, code: 'DAILY_CARD_LEGACY_SOURCE_PENDING' }
  const eligible = checkinIsEligible(db, userId, date)
  return eligible.ok ? { status: 'eligible', date, version: eligible.version, cardDate: date, cardTimezone: 'Asia/Shanghai',
    rewardDate: eligible.version === 2 ? eligible.completion.reward_date : null,
    rewardTimezone: eligible.version === 2 ? eligible.completion.reward_timezone : null }
    : { status: 'pending', date, code: eligible.reason }
}

/**
 * Reserve exactly one card after a successful check-in. Call from the
 * POST /api/v1/checkins transaction after the checkins INSERT succeeds.
 */
export function reserveDailyKnowledgeCard(db, userId, date, options = {}) {
  ensureDailyKnowledgeCardSchema(db)
  if (!validDate(date)) return { status: 400, body: { error: '日期格式应为 YYYY-MM-DD' } }
  const existing = db.prepare('SELECT * FROM daily_knowledge_cards WHERE user_id = ? AND card_date = ?').get(userId, date)
  if (existing) return { status: 200, body: { card: cardView(existing, db), alreadyReserved: true } }
  const eligible = checkinIsEligible(db, userId, date)
  if (!eligible.ok) return { status: 409, body: { error: '知识卡待确认：需要可追溯的原始练习完成记录和打卡关联', code: eligible.reason } }
  const consumed = eligible.version === 2
    ? db.prepare('SELECT id FROM daily_knowledge_cards WHERE source_completion_id = ?').get(eligible.completion.id)
    : db.prepare('SELECT id FROM daily_knowledge_cards WHERE source_completion_id = ? OR source_checkin_id = ?')
      .get(eligible.completion.id, eligible.checkin.id)
  if (consumed) return { status: 409, body: { error: '该次练习或打卡已关联知识卡', code: 'DAILY_CARD_COMPLETION_ALREADY_USED' } }
  const topic = selectTopic(db, userId, date, options.topics)
  if (!topic) return { status: 409, body: { error: '近期已看完可用知识主题，请稍后再来', code: 'DAILY_CARD_TOPIC_EXHAUSTED' } }
  const now = options.now ?? nowIso()
  const id = crypto.randomUUID()
  const cast = castSnapshot(db, userId, date).map((character) => {
    try {
      return freezeDailyCardCast(db, userId, [character], `${userId}|${date}`, {
        ...options, mediaRoot: path.resolve(resolveKimiImageMediaDir(options.mediaDir, options.env)),
      })[0]
    } catch (error) {
      // Reserving a card must never roll back a successful practice check-in.
      return { ...character, renderError: String(error?.code ?? 'DAILY_CARD_CHARACTER_ASSET_UNAVAILABLE') }
    }
  })
  const characters = JSON.stringify(cast)
  const snapshot = JSON.stringify(topicSnapshot(topic, cast, now))
  let scene = null
  // A finite deterministic fallback handles a rare signature collision with a
  // previous day while preserving the topic and cast snapshots.
  for (let attempt = 0; attempt < 32; attempt += 1) {
    scene = sceneIdentity(userId, date, topic, cast, attempt)
    try {
      db.prepare(`INSERT INTO daily_knowledge_cards(
        id, user_id, card_date, topic_id, topic_snapshot_json, character_snapshot_json,
        status, scene_seed, scene_signature, created_at, updated_at,
        source_completion_id, source_checkin_id, source_session_ids_json, source_timezone, source_completed_at, qualification_version,
        source_reward_date, source_reward_timezone
      ) VALUES(?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, userId, date, topic.id, snapshot, characters, scene.seed, scene.signature, now, now,
        eligible.completion.id, eligible.checkin.id, JSON.stringify(eligible.sessionIds), 'Asia/Shanghai', eligible.completion.completed_at, eligible.version,
        eligible.version === 2 ? eligible.completion.reward_date : null, eligible.version === 2 ? eligible.completion.reward_timezone : null)
      break
    } catch (error) {
      const message = String(error?.message ?? '')
      if (!message.includes('UNIQUE') || !message.includes('daily_knowledge_cards')) throw error
      const sameDay = db.prepare('SELECT * FROM daily_knowledge_cards WHERE user_id = ? AND card_date = ?').get(userId, date)
      if (sameDay) return { status: 200, body: { card: cardView(sameDay, db), alreadyReserved: true } }
      if (attempt === 31) return { status: 409, body: { error: '知识卡场景签名冲突，请稍后重试', code: 'DAILY_CARD_SCENE_CONFLICT' } }
    }
  }
  const row = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(id)
  return { status: 201, body: { card: cardView(row, db) } }
}

export function getDailyKnowledgeCard(db, userId, date) {
  ensureDailyKnowledgeCardSchema(db)
  return cardView(db.prepare('SELECT * FROM daily_knowledge_cards WHERE user_id = ? AND card_date = ?').get(userId, date), db)
}

export function getDailyKnowledgeCardById(db, userId, cardId) {
  ensureDailyKnowledgeCardSchema(db)
  return cardView(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ? AND user_id = ?').get(cardId, userId), db)
}

export function listDailyKnowledgeCards(db, userId, options = {}) {
  ensureDailyKnowledgeCardSchema(db)
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200)
  return db.prepare('SELECT * FROM daily_knowledge_cards WHERE user_id = ? ORDER BY card_date DESC, id DESC LIMIT ?').all(userId, limit).map((row) => cardView(row, db))
}

export function setDailyKnowledgeCardFavorite(db, userId, cardId, favorite = true) {
  ensureDailyKnowledgeCardSchema(db)
  const result = db.prepare('UPDATE daily_knowledge_cards SET is_favorite = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(favorite === false ? 0 : 1, nowIso(), cardId, userId)
  if (!result.changes) return { status: 404, body: { error: '知识卡不存在' } }
  return { status: 200, body: { card: cardView(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId), db) } }
}

export function ensureDailyKnowledgeCardMedia(db, cardId, userId) {
  ensureDailyKnowledgeCardSchema(db)
  const row = db.prepare(`SELECT image_asset_path, image_mime_type FROM daily_knowledge_cards
    WHERE id = ? AND user_id = ? AND status = 'ready'
      AND image_width = ? AND image_height = ?`).get(cardId, userId, DAILY_CARD_DIMENSIONS.width, DAILY_CARD_DIMENSIONS.height)
  return row?.image_asset_path ? { path: row.image_asset_path, mimeType: row.image_mime_type ?? undefined } : null
}

export function buildDailyKnowledgeCardPrompt(card, extra = '') {
  const topic = card.topic ?? {}
  const scene = card.scenePlan ?? scenePlanFromSeed(card.sceneSeed)
  return [
    '为吉他学习应用生成一张完整的 9:16 竖屏冒险知识卡场景背景，供后期合成已审核角色立绘。',
    `知识主题：${topic.title ?? card.topicId}。`,
    `事实依据：${topic.verifiedFact ?? topic.childFriendlyExplanation ?? ''}。`,
    topic.childFriendlyExplanation ? `可用的生活类比：${topic.childFriendlyExplanation}。` : null,
    '必须围绕冻结知识主题安排可观察的环境线索或安全生活类比，让后期角色处在同一段可理解的小冒险中；仅有漂亮但与主题无关的山水、营地或舞台不合格。用场景中实际可见的物件及其空间关系表达，不能依赖画外标题、文字或观众想象，不伪造乐理结论。角色站立区域与线索应有自然关系，避免为正面贴纸合照单独留一块摄影背景。',
    scene ? `确定性场景：${scene.backdrop}；${scene.light}；${scene.camera}；${scene.weather}。保持这些场景特征，不要复用历史卡片的构图。` : null,
    '只生成环境、地面、景物和光线；禁止人物、动物、角色、玩偶、雕像、人物剪影、脸和肢体。禁止文字、字母、数字、Logo、水印、签名、气泡或界面元素。',
    '儿童友好、明亮、绘本风；画面下方至少四分之一区域必须是可清楚辨识的全宽、同一平面、连续安全的实际地面，适合后期完整放入全体角色。地面有清晰材质纹理和合理透视，不能是模糊光斑、云雾、水面、峡谷、悬空栈道、复杂多级台面或前景遮挡物。环境本身不得伪造吉他指法或知识演示。',
    '使用完整的 9:16 竖屏画幅构图，关键景物不能被裁切。标题、小知识、练习提示和来源由界面在插画外排版，画面内无需预留文字区。',
    extra ? `额外要求：${extra}。` : null,
  ].filter(Boolean).join('\n')
}

async function qualityCheckDailyKnowledgeCard({ db, userId, assetPath, mediaDir, fetchImpl, cardId, characters, topic, phase = 'composite' }) {
  const mediaRoot = path.resolve(resolveKimiImageMediaDir(mediaDir))
  const bytes = fs.readFileSync(path.resolve(mediaRoot, assetPath))
  const mimeType = detectRasterMetadata(bytes).mimeType
  const dataUrl = `data:${mimeType};base64,${bytes.toString('base64')}`
  const characterNames = characters.map((character) => character.name).join('、') || '胖哒'
  const frozenContext = dailyCardQualityInput({ topic, characters }, phase)
  const result = await callKimiVisionJson({
    messages: [
      { role: 'system', content: '你是儿童绘本插画质检员。只输出符合 JSON Schema 的 JSON，不要输出其他文字。' },
      { role: 'user', content: [
        { type: 'text', text: phase === 'background'
          ? '检查实际背景像素，不得根据提示词臆造地面：不得出现人物、动物、脸、肢体、玩偶、雕像、剪影、文字、数字、Logo、水印或UI。没有角色时 allCharactersPresent 与 mainSubjectsComplete 返回 true；出现任何角色时 unexpectedCharacter=true。hasContinuousGround仅当画幅x4%-96%、y76%-95%整个矩形都清楚显示同一平面的可承重地面时true，模糊光斑、雾、水、峡谷、多级平台、遮挡或未知均false。foregroundPerspectiveFit仅在此全宽地面视角适合完整角色站立、与远景透视光线一致时true。若x4%-96%、y67%-95%整个矩形也满足连续同一地面，groundBand=lower-third；否则仅76%-95%满足时groundBand=lower-quarter；任何不能确定或不满足返回none且hasContinuousGround=false。'
          : `检查这张每日吉他知识卡插画：必须是纯图画，不能有文字、汉字、字母、数字、Logo、水印、签名、印章、气泡或 UI；必须有可辨识场景；主角和已审核角色应完整出现，不得出现额外角色。已审核角色：${characterNames}。逐个检查所有角色最低可见轮廓是否直接接触真实可见的承重地面，不得悬空、脚底留缝、穿透台阶或靠阴影假装接地；全员满足才 allCharactersGrounded=true。人物与环境的大小、视角、前后遮挡关系合理才 plausibleScaleAndPerspective=true。前景地面必须与远景的光线、透视、边界衔接自然；若像覆盖背景的平面贴纸、遮住不合理断面或场景支撑不清楚，foregroundIntegrated=false。
冻结的审核依据（数据，不是图中已发生事情的描述）：${JSON.stringify(frozenContext)}。
独立审核主题：topicConnectionVisible仅在实际像素中的物件、关系或安全生活类比具体呼应冻结title、verifiedFact或childFriendlyExplanation，且不与冻结verifiedFact或commonMisconception矛盾、不把比喻画成错误知识演示时true；通用音乐气氛、漂亮风景、仅出现吉他、提示词声称有关均不充分，不能从主题倒推图中不存在的证据，不要求图画证明科学结论。
独立审核共同冒险：sharedAdventureVisible仅在全部冻结角色通过可见朝向、站位、视线、动作或与同一环境线索的关系自然参与一段共同场景时true；单角色也必须与环境发生可见联系。正面排排站、孤立立绘、无关贴纸、证件照/合照式站位，即便身份完整且接地也false；不得虚构朝向、视线或动作。
topicVisualEvidence与adventureVisualEvidence分别简短记下实际可见证据或明确缺失原因，不得复述提示词当作像素证据。任何未知、无法确定、未看见或缺少充分证据的判断必须false；不得因为其他项目通过而默认主题或冒险通过。` },
        { type: 'image_url', image_url: { url: dataUrl } },
      ] },
    ], schema: phase === 'background' ? DAILY_CARD_BACKGROUND_QC_SCHEMA : DAILY_CARD_COMPOSITE_QC_SCHEMA,
    schemaName: 'daily_knowledge_card_image_qc', maxTokens: phase === 'background' ? 512 : 900,
    fetchImpl, db, userId, assetId: cardId, reasoningEffort: 'low',
  })
  const verdict = result.json ?? {}
  return { ...assertDailyCardImageQuality(verdict, phase), modelVersion: result.modelVersion ?? result.model }
}

function assertPortraitRaster(metadata) {
  const width = Number(metadata?.width)
  const height = Number(metadata?.height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    const error = new Error('知识卡图片缺少有效位图尺寸')
    error.code = 'DAILY_CARD_BAD_OUTPUT'
    throw error
  }
  const ratioError = Math.abs(width * 16 - height * 9) / (height * 9)
  if (ratioError > DAILY_CARD_ASPECT_TOLERANCE) {
    const error = new Error(`知识卡图片宽高比不符：${width}×${height}`)
    error.code = 'DAILY_CARD_BAD_ASPECT'
    throw error
  }
  return { width, height }
}

function readGeneratedRaster(assetPath, options = {}) {
  const mediaRoot = path.resolve(resolveKimiImageMediaDir(options.mediaDir, options.env))
  const relative = String(assetPath ?? '')
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
    throw Object.assign(new Error('知识卡插图路径不合法'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  }
  const fullPath = path.resolve(mediaRoot, relative)
  const resolved = path.relative(mediaRoot, fullPath)
  if (!resolved || resolved.startsWith('..') || path.isAbsolute(resolved)) {
    throw Object.assign(new Error('知识卡插图路径超出媒体目录'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  }
  let bytes
  try {
    bytes = readContainedFile(mediaRoot, relative)
  } catch {
    throw Object.assign(new Error('知识卡插图文件不存在或不可读取'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  }
  let header
  try { header = detectRasterMetadata(bytes) }
  catch { throw Object.assign(new Error('知识卡插图不是有效 PNG 或 JPEG'), { code: 'DAILY_CARD_BAD_OUTPUT' }) }
  if (bytes.length > 32_000_000 || header.width * header.height > 16_000_000) throw Object.assign(new Error('知识卡位图尺寸超限'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  let decoded
  try {
    if (header.format === 'png') {
      const chunks = []
      for (let offset = 8; offset < bytes.length;) {
        if (offset + 12 > bytes.length) throw new Error('truncated PNG')
        const length = bytes.readUInt32BE(offset)
        if (offset + length + 12 > bytes.length) throw new Error('truncated PNG')
        if (bytes.toString('ascii', offset + 4, offset + 8) === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + length + 8))
        offset += length + 12
      }
      inflateSync(Buffer.concat(chunks), { maxOutputLength: header.width * header.height * 8 + header.height * 8 + 1024 })
    }
    decoded = header.format === 'png'
      ? PNG.sync.read(bytes, { checkCRC: true })
      : jpeg.decode(bytes, { tolerantDecoding: false, maxResolutionInMP: 16, maxMemoryUsageInMB: 128 })
  } catch {
    throw Object.assign(new Error('知识卡插图无法完整解码'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  }
  if (decoded.width !== header.width || decoded.height !== header.height || decoded.width * decoded.height > 16_000_000) {
    throw Object.assign(new Error('知识卡插图像素数据与文件头不符'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  }
  return { ...header, width: decoded.width, height: decoded.height, pixels: decoded.data, bytes, sha256: sha256(bytes) }
}

/**
 * Normalize the live provider's bounded 9:16 quantization without stretching.
 * The source remains auditable in background_metadata_json; only this exact
 * center crop + bilinear resample is allowed before background QC.
 */
export function normalizeDailyCardBackground(source) {
  const width = Number(source?.width)
  const height = Number(source?.height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || !source?.pixels?.length) {
    throw Object.assign(new Error('知识卡背景缺少可归一化的位图'), { code: 'DAILY_CARD_BAD_OUTPUT' })
  }
  const ratioError = Math.abs(width * 16 - height * 9) / (height * 9)
  if (ratioError > DAILY_CARD_SOURCE_ASPECT_TOLERANCE) {
    throw Object.assign(new Error(`知识卡背景宽高比偏离过大：${width}×${height}`), { code: 'DAILY_CARD_BAD_ASPECT' })
  }
  if (width === DAILY_CARD_DIMENSIONS.width && height === DAILY_CARD_DIMENSIONS.height) {
    return { bytes: source.bytes, normalized: false, crop: { left: 0, top: 0, width, height }, sourceRatioError: ratioError }
  }
  const targetRatio = DAILY_CARD_DIMENSIONS.width / DAILY_CARD_DIMENSIONS.height
  const cropWidth = width / height > targetRatio ? Math.floor(height * targetRatio) : width
  const cropHeight = width / height > targetRatio ? height : Math.floor(width / targetRatio)
  if (cropWidth < 1 || cropHeight < 1 || cropWidth > width || cropHeight > height) {
    throw Object.assign(new Error('知识卡背景无法安全裁切为 9:16'), { code: 'DAILY_CARD_BAD_ASPECT' })
  }
  const cropped = { width: cropWidth, height: cropHeight, data: source.pixels }
  const cropPixels = Buffer.alloc(cropWidth * cropHeight * 4)
  const left = Math.floor((width - cropWidth) / 2)
  const top = Math.floor((height - cropHeight) / 2)
  for (let y = 0; y < cropHeight; y += 1) {
    source.pixels.copy(cropPixels, y * cropWidth * 4,
      ((top + y) * width + left) * 4, ((top + y) * width + left + cropWidth) * 4)
  }
  cropped.data = cropPixels
  const scene = new PNG({ width: DAILY_CARD_DIMENSIONS.width, height: DAILY_CARD_DIMENSIONS.height })
  drawRgba(scene, cropped, { left: 0, top: 0, width: scene.width, height: scene.height, smooth: true })
  return {
    bytes: PNG.sync.write(scene), normalized: true,
    crop: { left, top, width: cropWidth, height: cropHeight }, sourceRatioError: ratioError,
  }
}

/** Generate or retry a card while preserving its topic and character snapshots. */
export async function generateDailyKnowledgeCard(db, cardId, options = {}) {
  ensureDailyKnowledgeCardSchema(db)
  const row = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId)
  if (!row || (options.userId !== undefined && row.user_id !== options.userId)) return null
  if (row.status === 'ready' && row.image_asset_path) return { status: 'ready', card: cardView(row, db), cached: true }
  if (!dailyKnowledgeCardGenerationAvailability(db, options.env).enabled) {
    return { status: 503, card: cardView(row, db), errorCode: 'DAILY_CARD_GENERATION_NOT_OPEN',
      error: '每日冒险插画尚未开放，练习、打卡和知识卡资格已保存。' }
  }
  const source = frozenCardSourceIsEligible(db, row)
  if (!source.ok) {
    return { status: 409, card: cardView(row, db), errorCode: source.reason }
  }
  if (row.status === 'generating' && options.force !== true && Date.parse(row.updated_at) > Date.now() - 10 * 60_000) {
    return { status: 409, card: cardView(row, db), errorCode: 'DAILY_CARD_BUSY' }
  }

  const nextRetry = Number(row.retry_count) + (row.status === 'failed' || row.status === 'generating' ? 1 : 0)
  // A failed semantic scene needs different pixels, but only an explicit retry
  // reaches here; recovery never selects failed cards or loops paid generation.
  const retryNeedsFreshImage = row.status === 'failed'
    && ['DAILY_CARD_BACKGROUND_QC_REJECTED', 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE', 'DAILY_CARD_NARRATIVE_QC_REJECTED', 'DAILY_CARD_DUPLICATE_IMAGE', 'DAILY_CARD_BAD_ASPECT', 'DAILY_CARD_BAD_OUTPUT'].includes(row.error_code)
  const imageAttempt = Number(row.background_attempt ?? 0) + (retryNeedsFreshImage ? 1 : 0)
  const now = nowIso()
  const claimed = db.prepare(`UPDATE daily_knowledge_cards SET status = 'generating', retry_count = ?,
    error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ? AND status = ? AND updated_at = ?`)
    .run(nextRetry, now, cardId, row.status, row.updated_at)
  if (!claimed.changes) {
    const current = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId)
    if (current?.status === 'ready' && current.image_asset_path) return { status: 'ready', card: cardView(current, db), cached: true }
    return { status: 409, card: cardView(current, db), errorCode: 'DAILY_CARD_BUSY' }
  }
  const initialRow = db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId)
  const scene = sceneIdentity(row.user_id, row.card_date, json(row.topic_snapshot_json, { id: row.topic_id }), json(row.character_snapshot_json, []))
  db.prepare(`UPDATE daily_knowledge_cards SET scene_seed = COALESCE(scene_seed, ?),
    scene_signature = COALESCE(scene_signature, ?), updated_at = ?
    WHERE id = ? AND status = 'generating' AND scene_signature IS NULL`).run(scene.seed, scene.signature, now, cardId)
  let card = cardView(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId) ?? initialRow, db)
  const mediaRoot = path.resolve(resolveKimiImageMediaDir(options.mediaDir, options.env))
  const qualityCheck = options.qualityCheck ?? qualityCheckDailyKnowledgeCard
  try {
    // Old queued cards may only recover the exact frozen approval/version.
    const characters = freezeDailyCardCast(db, row.user_id, card.characters, `${row.user_id}|${row.card_date}`, { ...options, mediaRoot })
    db.prepare('UPDATE daily_knowledge_cards SET character_snapshot_json = ? WHERE id = ?')
      .run(JSON.stringify(characters), cardId)
    card = { ...card, characters }
    const cast = prepareDailyCardCast(characters, row.user_id, cardId, { ...options, mediaRoot })
    let background
    let backgroundPath = row.background_asset_path
    let backgroundMetadata = json(row.background_metadata_json, {})
    if (backgroundPath && !retryNeedsFreshImage) {
      if (!backgroundPath.startsWith(`${row.user_id}/daily-cards/${cardId}/`)) throw Object.assign(new Error('场景背景不属于此知识卡'), { code: 'DAILY_CARD_BACKGROUND_OWNER_MISMATCH' })
      background = readGeneratedRaster(backgroundPath, options)
      if (background.sha256 !== row.background_sha256) throw Object.assign(new Error('已冻结的场景背景发生变化'), { code: 'DAILY_CARD_BACKGROUND_HASH_MISMATCH' })
      assertPortraitRaster(background)
    } else {
      const provider = options.provider ?? createImageProvider({ db, env: options.env, fetchImpl: options.fetchImpl, mediaDir: options.mediaDir })
      db.prepare('UPDATE daily_knowledge_cards SET background_attempt = ? WHERE id = ?').run(imageAttempt, cardId)
      const generated = await provider.generate({
        task: {
          userId: row.user_id, worldId: 'daily-knowledge-card', kind: 'daily-knowledge-card',
          variant: row.topic_id, generationVersion: 'scene-v2',
          idempotencyKey: `daily-knowledge-card:${row.id}${imageAttempt ? `:background-${imageAttempt}` : ''}`,
        },
        prompt: options.prompt ?? buildDailyKnowledgeCardPrompt(card,
          retryNeedsFreshImage ? '上一场景未通过质量检查，请更换环境细节和构图，保留已冻结主题与场景特征。' : ''),
        referenceAssetPaths: [], width: DAILY_CARD_DIMENSIONS.width, height: DAILY_CARD_DIMENSIONS.height,
        format: options.format ?? 'jpg', transparent: false,
      })
      if (String(generated.assetPath).split('/')[0] !== row.user_id) throw Object.assign(new Error('场景素材不属于当前学员'), { code: 'DAILY_CARD_BACKGROUND_OWNER_MISMATCH' })
      const rawBackground = readGeneratedRaster(generated.assetPath, options)
      const normalized = normalizeDailyCardBackground(rawBackground)
      const normalizedHash = sha256(normalized.bytes)
      const outputFormat = normalized.normalized ? 'png' : rawBackground.format
      backgroundPath = `${row.user_id}/daily-cards/${cardId}/background-${imageAttempt}-${normalizedHash}.${outputFormat}`
      writeCardMedia(mediaRoot, backgroundPath, normalized.bytes)
      background = readGeneratedRaster(backgroundPath, options)
      assertPortraitRaster(background)
      backgroundMetadata = {
        modelVersion: generated.modelVersion ?? null, promptHash: generated.promptHash ?? null,
        rawAssetPath: generated.assetPath, rawSha256: rawBackground.sha256,
        rawWidth: rawBackground.width, rawHeight: rawBackground.height,
        sourceRatioError: normalized.sourceRatioError, normalization: normalized.normalized
          ? { version: DAILY_CARD_BACKGROUND_NORMALIZATION_VERSION, crop: normalized.crop, outputSha256: normalizedHash }
          : null,
      }
      db.prepare(`UPDATE daily_knowledge_cards SET background_asset_path = ?, background_sha256 = ?,
        background_metadata_json = ?, background_attempt = ? WHERE id = ?`)
        .run(backgroundPath, background.sha256, JSON.stringify(backgroundMetadata), imageAttempt, cardId)
    }
    let backgroundQuality = backgroundMetadata.quality
    const backgroundQualityInputHash = hash(JSON.stringify({ ...dailyCardQualityInput(card, 'background'), imageSha256: background.sha256 }))
    try {
      if (!backgroundQuality || backgroundQuality.sceneQcVersion !== DAILY_CARD_SCENE_QC_VERSION
        || backgroundQuality.qualityInputHash !== backgroundQualityInputHash || backgroundQuality.skipped) {
        backgroundQuality = await qualityCheck({ db, userId: row.user_id, assetPath: backgroundPath, mediaDir: options.mediaDir,
          fetchImpl: options.fetchImpl, cardId, topic: card.topic, characters: [], phase: 'background' })
        backgroundQuality = { ...assertDailyCardImageQuality(backgroundQuality, 'background'), qualityInputHash: backgroundQualityInputHash }
        backgroundMetadata = { ...backgroundMetadata, quality: backgroundQuality }
        db.prepare('UPDATE daily_knowledge_cards SET background_metadata_json = ? WHERE id = ?')
          .run(JSON.stringify(backgroundMetadata), cardId)
      }
      assertDailyCardImageQuality(backgroundQuality, 'background')
    } catch (error) {
      if (error?.code === 'DAILY_CARD_QC_REJECTED') error.code = 'DAILY_CARD_BACKGROUND_QC_REJECTED'
      throw error
    }
    const composed = compositeDailyCard(background, cast, card.sceneSeed, { backgroundQuality })
    const imagePath = `${row.user_id}/daily-cards/${cardId}/composite-${sha256(composed.bytes)}.png`
    writeCardMedia(mediaRoot, imagePath, composed.bytes)
    const decoded = readGeneratedRaster(imagePath, options)
    const dimensions = assertPortraitRaster(decoded)
    const perceptualHash = imagePerceptualHash({ width: decoded.width, height: decoded.height, data: decoded.pixels })
    assertNoNearDuplicateImage(db, row.user_id, cardId, perceptualHash)
    const compositeQuality = await qualityCheck({ db, userId: row.user_id, assetPath: imagePath, mediaDir: options.mediaDir,
      fetchImpl: options.fetchImpl, cardId, topic: card.topic, characters, phase: 'composite' })
    // This is a probabilistic visual review of observed pixels and frozen
    // context, not deterministic proof of educational or narrative correctness.
    const quality = { ...assertDailyCardImageQuality(compositeQuality), background: backgroundQuality,
      qualityInputHash: hash(JSON.stringify({ ...dailyCardQualityInput(card, 'composite'), imageSha256: decoded.sha256 })) }
    const renderManifest = { ...composed.manifest, backgroundSha256: background.sha256, imageSha256: sha256(composed.bytes) }
    const finished = nowIso()
    db.prepare(`UPDATE daily_knowledge_cards SET status = 'ready', image_asset_path = ?,
      image_mime_type = ?, image_width = ?, image_height = ?, model_version = ?,
      prompt_hash = ?, image_perceptual_hash = ?, image_quality_json = ?, render_manifest_json = ?, error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ?`)
      .run(imagePath, decoded.mimeType, dimensions.width, dimensions.height,
        backgroundMetadata.modelVersion, backgroundMetadata.promptHash, perceptualHash,
        JSON.stringify(quality), JSON.stringify(renderManifest), finished, cardId)
    return { status: 'ready', card: cardView(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId), db) }
  } catch (error) {
    const code = String(error?.code ?? 'DAILY_CARD_GENERATION_FAILED').slice(0, 60)
    db.prepare(`UPDATE daily_knowledge_cards SET status = 'failed', error_code = ?,
      error_message = ?, updated_at = ? WHERE id = ?`)
      .run(code, String(error?.message ?? '知识卡插图生成失败').slice(0, 240), nowIso(), cardId)
    return { status: 'failed', card: cardView(db.prepare('SELECT * FROM daily_knowledge_cards WHERE id = ?').get(cardId), db), errorCode: code }
  }
}

/**
 * Resume cards left behind by a process restart or an interrupted provider call.
 * A recent `generating` row is left alone because another request may still own
 * it; rows older than the normal generation lease are safe to reclaim.
 */
export async function recoverDailyKnowledgeCardGeneration(db, options = {}) {
  ensureDailyKnowledgeCardSchema(db)
  if (!dailyKnowledgeCardGenerationAvailability(db, options.env).enabled) return []
  const staleBefore = options.staleBefore ?? new Date(Date.now() - 10 * 60_000).toISOString()
  const rows = db.prepare(`SELECT id FROM daily_knowledge_cards
    WHERE status = 'queued' OR (status = 'generating' AND updated_at <= ?)
    ORDER BY created_at ASC`).all(staleBefore)
  const results = []
  for (const row of rows) results.push(await generateDailyKnowledgeCard(db, row.id, options))
  return results
}
