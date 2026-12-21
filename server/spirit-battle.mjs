/**
 * 六大吉他阵营 × 真实技巧赋能 × 简化版炉石在线精灵卡牌对战引擎 (v8)。
 * - 阵营 ID、卡牌编号取模映射、关联技巧映射与四维属性加成公式与前端 src/domain/factions.ts 100% 同构；
 * - 严格积分与夺卡门禁：<15 分拒绝积分战(409 SPIRIT_BATTLE_POINTS_INSUFFICIENT)，0 卡拒绝夺卡战(409 SPIRIT_BATTLE_NO_STAKE_CARD)；
 * - AI 回合优先调用百炼 qwen3.7-flash-2026-07-15(ai.battleModel)，离线或超时无缝回退内置贪心战术 AI；
 * - 胜负结算采用 BEGIN IMMEDIATE 原子事务保护，真实写入 point_ledger 与 collection_cards 缴获转移。
 */

import crypto from 'node:crypto'
import { ensureCollectionSchema, grantCard } from './collection.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { callAiJson, kimiConfig } from './kimi.mjs'
import { CONFIRM_SCORES_PER_TIER, SKILLS, maxTier, selfTierForConfirmCount } from './skills-catalog.mjs'
import { SPIRIT_DUPLICATE_POINTS, getSpiritCatalog } from './spirit-catalog.mjs'
import { applyDamageToMinion, executeSpiritClause, parseSpiritSkillSpec } from './spirit-skills.mjs'

const NO_STORE = { 'cache-control': 'no-store' }

export const WAGER_POINTS = 15
export const BOARD_LIMIT = 4
export const DECK_SIZE = 8
export const STARTING_HAND = 3
export const HAND_LIMIT = 8
export const MAX_MANA = 6
export const HERO_MAX_HP = 20

export const GUITAR_FACTION_ORDER = Object.freeze([
  'fingerstyle',
  'strum_vocal',
  'classical',
  'ukulele',
  'bass',
  'electric',
])

export const TECHNIQUE_ORDER = Object.freeze([
  'single-note',
  'open-string',
  'string-change',
  'chord',
  'chord-change',
  'down-strum',
  'up-strum',
  'melody-flow',
  'rhythm-flow',
])

export const GUITAR_FACTIONS = Object.freeze({
  fingerstyle: {
    id: 'fingerstyle',
    name: '指弹',
    realmName: '指弹秘境',
    keywordId: 'combo',
    keywordLabel: '连击',
    keywordDesc: '本回合打出第 2 张及以上卡牌时，登场额外获得 +1 攻击力',
    heroPowerName: '指尖泛音',
    heroPowerCost: 2,
    heroPowerDesc: '对敌方英雄造成 1 点伤害，并使一个友方精灵本回合 +1 攻击',
    coreTechniques: ['single-note', 'string-change', 'melody-flow'],
  },
  strum_vocal: {
    id: 'strum_vocal',
    name: '弹唱',
    realmName: '弹唱星谣',
    keywordId: 'harmony',
    keywordLabel: '协奏',
    keywordDesc: '登场战吼：为己方英雄恢复 2 点生命值',
    heroPowerName: '温暖副歌',
    heroPowerCost: 2,
    heroPowerDesc: '为己方英雄恢复 2 点生命，并为随机友方精灵 +1 生命',
    coreTechniques: ['chord', 'chord-change', 'down-strum'],
  },
  classical: {
    id: 'classical',
    name: '古典',
    realmName: '古典圣殿',
    keywordId: 'ensemble',
    keywordLabel: '重奏',
    keywordDesc: '场上已有友方精灵时，登场获得 +1/+1 声部共鸣',
    heroPowerName: '尼龙圣咏',
    heroPowerCost: 2,
    heroPowerDesc: '为己方英雄叠 +2 护甲生命，若场上有精灵再为其 +1 生命',
    coreTechniques: ['open-string', 'single-note', 'melody-flow'],
  },
  ukulele: {
    id: 'ukulele',
    name: '尤克里里',
    realmName: '尤克阳光岛',
    keywordId: 'nimble',
    keywordLabel: '轻灵',
    keywordDesc: '突袭先制：登场当回合即可立即发起攻击',
    heroPowerName: '海风轻扫',
    heroPowerCost: 2,
    heroPowerDesc: '召唤一只 1/1 具有【轻灵】的海风音灵助战',
    coreTechniques: ['up-strum', 'down-strum', 'rhythm-flow'],
  },
  bass: {
    id: 'bass',
    name: '贝斯',
    realmName: '低音律动社',
    keywordId: 'groove_taunt',
    keywordLabel: '低鸣',
    keywordDesc: '嘲讽护卫：敌方随从必须优先攻击具有【低鸣】的精灵',
    heroPowerName: '根音护盾',
    heroPowerCost: 2,
    heroPowerDesc: '使一个友方精灵获得 +2 生命与【低鸣】嘲讽；若无精灵则英雄 +2 生命',
    coreTechniques: ['open-string', 'rhythm-flow', 'string-change'],
  },
  electric: {
    id: 'electric',
    name: '电吉他',
    realmName: '电音摇滚盟',
    keywordId: 'overdrive',
    keywordLabel: '失真',
    keywordDesc: '登场战吼：直接对敌方英雄弹射 2 点失真音浪伤害',
    heroPowerName: '失真推弦',
    heroPowerCost: 2,
    heroPowerDesc: '直接对敌方英雄造成 2 点穿透失真伤害',
    coreTechniques: ['chord-change', 'melody-flow', 'rhythm-flow'],
  },
})

const LEGACY_FACTION_MAP = {
  verdant: 'fingerstyle',
  森弦: 'fingerstyle',
  ember: 'strum_vocal',
  晨焰: 'strum_vocal',
  astral: 'classical',
  星歌: 'classical',
  prism: 'ukulele',
  奇想: 'ukulele',
  tide: 'bass',
  潮汐: 'bass',
}

const TIER_ATK_BONUS = { D: 0, C: 1, B: 1, A: 2, S: 2 }
const TIER_HP_BONUS = { D: 1, C: 0, B: 1, A: 1, S: 2 }

/** 内置 3 位全天候可挑战 AI 阵营守卫 */
export const MENTOR_OPPONENTS = Object.freeze([
  {
    id: 'npc:pangda-fingerstyle',
    displayName: '胖哒·指弹守卫',
    kind: 'mentor',
    activeFaction: 'fingerstyle',
    points: 320,
    musicPower: 260,
    tagline: '指尖连击如竹林清风，小心我的第 2 张连击精灵哦！',
    introLine: '竹林弦音已就位！让我听听你的连击节奏有多稳～',
    cardIds: ['spirit-001', 'spirit-007', 'spirit-013', 'spirit-019', 'spirit-025', 'spirit-031', 'spirit-037', 'spirit-043'],
    allocatedStats: { rhythm: 2, intonation: 1, steadiness: 1, expression: 1 },
  },
  {
    id: 'npc:momo-classical',
    displayName: '墨墨·古典琴师',
    kind: 'mentor',
    activeFaction: 'classical',
    points: 450,
    musicPower: 340,
    tagline: '严谨双声部共鸣，场上有伙伴时重奏精灵会更加强大！',
    introLine: '尼龙琴弦已调准，来一场优雅又精彩的室内重奏对决吧！',
    cardIds: ['spirit-003', 'spirit-009', 'spirit-015', 'spirit-021', 'spirit-027', 'spirit-033', 'spirit-039', 'spirit-045'],
    allocatedStats: { rhythm: 1, intonation: 2, steadiness: 2, expression: 1 },
  },
  {
    id: 'npc:aju-electric',
    displayName: '阿橘·摇滚队长',
    kind: 'mentor',
    activeFaction: 'electric',
    points: 580,
    musicPower: 420,
    tagline: '高能失真音浪直穿防线，速战速决点燃舞台！',
    introLine: '音箱音量开到十！接招吧，我的失真推弦可不会手下留情！',
    cardIds: ['spirit-006', 'spirit-012', 'spirit-018', 'spirit-024', 'spirit-030', 'spirit-036', 'spirit-042', 'spirit-048'],
    allocatedStats: { rhythm: 3, intonation: 1, steadiness: 1, expression: 2 },
  },
])

const AI_TURN_SCHEMA = {
  type: 'object',
  properties: {
    playCardIds: { type: 'array', items: { type: 'string' } },
    useHeroPower: { type: 'boolean' },
    attacks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          attackerId: { type: 'string' },
          targetId: { type: 'string' },
        },
        required: ['attackerId', 'targetId'],
      },
    },
    tauntLine: { type: 'string' },
  },
  required: ['playCardIds', 'useHeroPower', 'attacks', 'tauntLine'],
}

export function isGuitarFactionId(value) {
  return typeof value === 'string' && Object.hasOwn(GUITAR_FACTIONS, value)
}

export function resolveSpiritGuitarFaction(cardId, explicitFaction) {
  if (explicitFaction && isGuitarFactionId(explicitFaction)) return explicitFaction
  const num = Number(String(cardId ?? '').match(/(\d+)$/)?.[1] ?? 0)
  if (num > 0) return GUITAR_FACTION_ORDER[(num - 1) % GUITAR_FACTION_ORDER.length]
  return (explicitFaction && LEGACY_FACTION_MAP[explicitFaction]) || 'fingerstyle'
}

export function resolveSpiritLinkedTechnique(cardId) {
  const num = Number(String(cardId ?? '').match(/(\d+)$/)?.[1] ?? 1)
  const techId = TECHNIQUE_ORDER[(Math.max(1, num) - 1) % TECHNIQUE_ORDER.length]
  const skill = SKILLS.find((s) => s.id === techId) ?? SKILLS[0]
  return { id: techId, name: skill?.name ?? techId }
}

export function normalizeBattleManaCost(rawCost) {
  if (!Number.isFinite(rawCost)) return 2
  return Math.max(1, Math.min(6, Math.round(rawCost)))
}

export function computeSpiritCombatBuff(card, options = {}) {
  const factionId = resolveSpiritGuitarFaction(card.id, card.faction)
  const factionMeta = GUITAR_FACTIONS[factionId]
  const linkedTechnique = resolveSpiritLinkedTechnique(card.id)
  const baseCost = normalizeBattleManaCost(card.cost)
  const baseAttack = Math.max(1, Math.round(card.attack || 1))
  const baseHealth = Math.max(1, Math.round(card.health || 1))

  const masteredSet = options?.masteredTechniqueIds ? new Set(options.masteredTechniqueIds) : new Set()
  const tier = options?.ratedTiersByTechnique?.[linkedTechnique.id] ?? null
  const isSkillMastered = masteredSet.has(linkedTechnique.id) || Boolean(tier)

  let attackBonus = 0
  let healthBonus = 0
  let costDiscount = 0

  if (tier && Object.hasOwn(TIER_ATK_BONUS, tier)) {
    attackBonus += TIER_ATK_BONUS[tier]
    healthBonus += TIER_HP_BONUS[tier]
  } else if (isSkillMastered) {
    attackBonus += 1
    healthBonus += 1
  }

  const isFactionMatch = Boolean(options?.activeFaction && options.activeFaction === factionId)
  const stats = options?.allocatedStats ?? {}
  if (isFactionMatch) {
    const rhythmPts = Math.max(0, Number(stats.rhythm ?? 0))
    const steadinessPts = Math.max(0, Number(stats.steadiness ?? 0))
    const intonationPts = Math.max(0, Number(stats.intonation ?? 0))
    attackBonus += Math.min(3, Math.floor((rhythmPts + 1) / 2))
    healthBonus += Math.min(3, Math.floor((steadinessPts + 1) / 2))
    if (intonationPts >= 3 && baseCost >= 4) {
      costDiscount = 1
    }
  }

  const effectiveCost = Math.max(1, baseCost - costDiscount)
  const effectiveAttack = baseAttack + attackBonus
  const effectiveHealth = baseHealth + healthBonus

  return {
    factionId,
    factionMeta,
    linkedTechnique,
    baseCost,
    effectiveCost,
    baseAttack,
    effectiveAttack,
    baseHealth,
    effectiveHealth,
    attackBonus,
    healthBonus,
    costDiscount,
    isFactionMatch,
    isSkillMastered,
    skillTier: tier,
  }
}

export function ensureSpiritBattleSchema(db) {
  ensureCollectionSchema(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS learner_faction_profiles(
      user_id TEXT PRIMARY KEY,
      faction TEXT NOT NULL DEFAULT 'fingerstyle',
      allocated_stats_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS spirit_decks(
      user_id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '主力出战卡组',
      faction TEXT NOT NULL DEFAULT 'fingerstyle',
      card_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS spirit_battles(
      id TEXT PRIMARY KEY,
      challenger_id TEXT NOT NULL,
      opponent_id TEXT NOT NULL,
      opponent_name TEXT NOT NULL,
      opponent_kind TEXT NOT NULL,
      stake_mode TEXT NOT NULL,
      wager_points INTEGER NOT NULL,
      status TEXT NOT NULL,
      winner_side TEXT,
      points_delta INTEGER NOT NULL DEFAULT 0,
      captured_card_json TEXT,
      state_json TEXT NOT NULL,
      model_used TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_spirit_battles_challenger ON spirit_battles(challenger_id, created_at DESC);
  `)
}

function safeParseJson(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function sanitizeAllocatedStats(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const clamp = (v) => {
    const n = Number(v ?? 0)
    return Number.isFinite(n) ? Math.max(0, Math.min(50, Math.floor(n))) : 0
  }
  const expr = Math.max(clamp(src.expression), clamp(src.courage))
  return {
    rhythm: clamp(src.rhythm),
    intonation: clamp(src.intonation),
    steadiness: clamp(src.steadiness),
    expression: expr,
    courage: expr,
  }
}

export function computeHeroPowerBonus(allocatedStats = {}) {
  const stats = sanitizeAllocatedStats(allocatedStats)
  return Math.min(3, Math.floor(stats.expression / 3))
}

function userPoints(db, userId) {
  return Number(db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId)?.points ?? 0)
}

function userMusicPower(db, userId) {
  const seconds = Number(db.prepare('SELECT COALESCE(SUM(seconds), 0) AS s FROM practice_sessions WHERE user_id = ?').get(userId)?.s ?? 0)
  const tierWeight = { D: 20, C: 40, B: 60, A: 80, S: 100 }
  const ratings = db.prepare('SELECT technique_id, tier FROM ratings WHERE student_id = ? ORDER BY rated_at DESC').all(userId)
  const latest = new Map()
  for (const row of ratings) {
    if (!latest.has(row.technique_id)) latest.set(row.technique_id, row.tier)
  }
  return Math.round(seconds / 60) + [...latest.values()].reduce((sum, tier) => sum + (tierWeight[tier] ?? 0), 0)
}

function computeSkillEmpowerment(db, userId) {
  const masteredTechniqueIds = []
  const ratedTiersByTechnique = {}
  for (const skill of SKILLS) {
    const ratingRow = db.prepare(
      'SELECT tier FROM ratings WHERE student_id = ? AND technique_id = ? ORDER BY rated_at DESC LIMIT 1',
    ).get(userId, skill.id)
    const confirmedCount = Number(
      db.prepare(`
        SELECT COUNT(DISTINCT score_id) AS n FROM skill_evidence
        WHERE user_id = ? AND technique_id = ? AND evidence_type = 'kimi-video' AND stage = 'confirmed' AND score_id IS NOT NULL
      `).get(userId, skill.id)?.n ?? 0,
    )
    const selfTier = confirmedCount >= CONFIRM_SCORES_PER_TIER ? selfTierForConfirmCount(confirmedCount) : null
    const tier = maxTier(ratingRow?.tier ?? null, selfTier)
    if (tier) {
      masteredTechniqueIds.push(skill.id)
      ratedTiersByTechnique[skill.id] = tier
    }
  }
  return { masteredTechniqueIds, ratedTiersByTechnique }
}

export function getFactionProfileView(db, userId) {
  ensureSpiritBattleSchema(db)
  const row = db.prepare('SELECT * FROM learner_faction_profiles WHERE user_id = ?').get(userId)
  const faction = row && isGuitarFactionId(row.faction) ? row.faction : 'fingerstyle'
  const allocatedStats = sanitizeAllocatedStats(row ? safeParseJson(row.allocated_stats_json, {}) : {})
  const { masteredTechniqueIds, ratedTiersByTechnique } = computeSkillEmpowerment(db, userId)
  const meta = GUITAR_FACTIONS[faction]

  const factionBonusSummary = {
    factionId: faction,
    factionName: meta.name,
    realmName: meta.realmName,
    keywordId: meta.keywordId,
    keywordLabel: meta.keywordLabel,
    keywordDesc: meta.keywordDesc,
    heroPowerName: meta.heroPowerName,
    heroPowerCost: meta.heroPowerCost,
    heroPowerDesc: meta.heroPowerDesc,
    attackBonusFromStats: Math.min(3, Math.floor((allocatedStats.rhythm + 1) / 2)),
    healthBonusFromStats: Math.min(3, Math.floor((allocatedStats.steadiness + 1) / 2)),
    highCostDiscount: allocatedStats.intonation >= 3 ? 1 : 0,
    heroPowerBonus: computeHeroPowerBonus(allocatedStats),
    masteredCoreTechniques: meta.coreTechniques.filter((t) => masteredTechniqueIds.includes(t)),
  }

  return {
    userId,
    faction,
    factionMeta: meta,
    allocatedStats,
    masteredTechniqueIds,
    ratedTiersByTechnique,
    factionBonusSummary,
    updatedAt: row?.updated_at ?? null,
  }
}

function listOwnedSpiritRows(db, userId) {
  ensureCollectionSchema(db)
  return db.prepare(
    "SELECT * FROM collection_cards WHERE user_id = ? AND source_id LIKE 'spirit:%' ORDER BY is_favorite DESC, obtained_at DESC, id ASC",
  ).all(userId)
}

function normalizeSpiritId(rawId) {
  const s = String(rawId ?? '').trim()
  return s.startsWith('spirit:') ? s.slice(7) : s
}

function buildEmpoweredCardSpec(def, empowerOptions, isLoaner = false) {
  const buff = computeSpiritCombatBuff(def, empowerOptions)
  const title = def.title ?? def.name
  const name = def.name ?? title
  return {
    id: def.id,
    cardId: def.id,
    name,
    title,
    artPath: def.artPath,
    rarity: def.rarity,
    faction: buff.factionId,
    factionId: buff.factionId,
    factionName: buff.factionMeta.name,
    keywordId: buff.factionMeta.keywordId,
    keywordLabel: buff.factionMeta.keywordLabel,
    keywordDesc: buff.factionMeta.keywordDesc,
    linkedTechnique: buff.linkedTechnique,
    baseCost: buff.baseCost,
    cost: buff.effectiveCost,
    baseAttack: buff.baseAttack,
    attack: buff.effectiveAttack,
    baseHealth: buff.baseHealth,
    health: buff.effectiveHealth,
    maxHealth: buff.effectiveHealth,
    attackBonus: buff.attackBonus,
    healthBonus: buff.healthBonus,
    costDiscount: buff.costDiscount,
    isFactionMatch: buff.isFactionMatch,
    isSkillMastered: buff.isSkillMastered,
    skillTier: buff.skillTier,
    isLoaner: Boolean(isLoaner),
    abilityName: def.abilityName ?? buff.factionMeta.keywordLabel,
    abilityText: def.abilityText,
    flavorText: def.flavorText,
  }
}

function toDeckPreviewCard(c) {
  const faction = c.faction ?? c.factionId
  return {
    id: c.id,
    cardId: c.cardId ?? c.id,
    name: c.name ?? c.title,
    title: c.title ?? c.name,
    artPath: c.artPath,
    rarity: c.rarity,
    faction,
    factionId: c.factionId ?? faction,
    factionName: c.factionName,
    keywordLabel: c.keywordLabel,
    cost: c.cost,
    attack: c.attack,
    health: c.health,
    abilityName: c.abilityName ?? c.keywordLabel,
    abilityText: c.abilityText ?? c.keywordDesc ?? '',
    flavorText: c.flavorText ?? '',
    isLoaner: Boolean(c.isLoaner),
  }
}

function buildCapturedCardPayload(spiritDef, fallback = {}, extras = {}) {
  const id = normalizeSpiritId(spiritDef?.id ?? fallback.cardId ?? fallback.id ?? fallback.sourceId ?? 'spirit-001')
  const faction = resolveSpiritGuitarFaction(id, spiritDef?.faction ?? fallback.factionId ?? fallback.faction)
  const factionMeta = GUITAR_FACTIONS[faction] ?? GUITAR_FACTIONS.fingerstyle
  const title = spiritDef?.title ?? spiritDef?.name ?? fallback.title ?? fallback.name ?? '琴灵伙伴'
  const name = spiritDef?.name ?? title
  const rawCost = Number(spiritDef?.cost)
  const rawAttack = Number(spiritDef?.attack)
  const rawHealth = Number(spiritDef?.health)
  return {
    ...extras,
    id,
    cardId: id,
    sourceId: `spirit:${id}`,
    name,
    title,
    faction,
    factionId: faction,
    factionName: factionMeta.name,
    rarity: spiritDef?.rarity ?? fallback.rarity ?? 'common',
    cost: Number.isFinite(rawCost) ? rawCost : normalizeBattleManaCost(Number(fallback.cost ?? 2)),
    attack: Number.isFinite(rawAttack) ? rawAttack : Math.max(1, Math.round(Number(fallback.attack ?? 2))),
    health: Number.isFinite(rawHealth) ? rawHealth : Math.max(1, Math.round(Number(fallback.health ?? 2))),
    abilityName: spiritDef?.abilityName ?? fallback.abilityName ?? factionMeta.keywordLabel,
    abilityText: spiritDef?.abilityText ?? fallback.abilityText ?? factionMeta.keywordDesc,
    flavorText: spiritDef?.flavorText ?? fallback.flavorText ?? '',
    artPath: spiritDef?.artPath ?? fallback.artPath ?? '',
  }
}

function hydrateCapturedCard(raw, catalog = null) {
  if (!raw || typeof raw !== 'object') return null
  const id = normalizeSpiritId(raw.cardId ?? raw.id ?? raw.sourceId ?? '')
  const cat = catalog ?? getSpiritCatalog()
  const def = id ? cat.cards.find((c) => c.id === id) ?? null : null
  return buildCapturedCardPayload(def, raw, raw)
}

/**
 * 构建用户当前卡组视图与满编 8 张出战牌库(不足时先用其余自有卡补齐，仍不足则用见习助战精灵补齐并标记 isLoaner=true)。
 */
export function getSpiritDeckView(db, userId, catalog = getSpiritCatalog()) {
  ensureSpiritBattleSchema(db)
  const profile = getFactionProfileView(db, userId)
  const defMap = new Map(catalog.cards.map((c) => [c.id, c]))
  const ownedRows = listOwnedSpiritRows(db, userId)
  const ownedIds = ownedRows.map((r) => r.source_id.slice(7)).filter((id) => defMap.has(id))
  const ownedSet = new Set(ownedIds)

  const deckRow = db.prepare('SELECT * FROM spirit_decks WHERE user_id = ?').get(userId)
  const savedIds = deckRow
    ? safeParseJson(deckRow.card_ids_json, []).map(normalizeSpiritId).filter((id) => ownedSet.has(id))
    : []

  const activeCardIds = []
  const seen = new Set()
  for (const id of savedIds) {
    if (!seen.has(id) && activeCardIds.length < DECK_SIZE) {
      seen.add(id)
      activeCardIds.push(id)
    }
  }
  if (activeCardIds.length === 0) {
    // 默认优先选同阵营自有卡，再选其余自有卡
    const sortedOwned = [...ownedIds].sort((a, b) => {
      const aMatch = resolveSpiritGuitarFaction(a) === profile.faction ? 0 : 1
      const bMatch = resolveSpiritGuitarFaction(b) === profile.faction ? 0 : 1
      return aMatch - bMatch
    })
    for (const id of sortedOwned) {
      if (!seen.has(id) && activeCardIds.length < DECK_SIZE) {
        seen.add(id)
        activeCardIds.push(id)
      }
    }
  }

  const deckFaction = deckRow && isGuitarFactionId(deckRow.faction) ? deckRow.faction : profile.faction
  const empowerOpts = {
    activeFaction: profile.faction,
    allocatedStats: profile.allocatedStats,
    masteredTechniqueIds: profile.masteredTechniqueIds,
    ratedTiersByTechnique: profile.ratedTiersByTechnique,
  }

  const selectedCards = activeCardIds.map((id) => buildEmpoweredCardSpec(defMap.get(id), empowerOpts, false))

  // 组装实际出战 8 张牌库
  const battleCards = [...selectedCards]
  const battleSeen = new Set(activeCardIds)

  if (battleCards.length < DECK_SIZE) {
    for (const id of ownedIds) {
      if (battleCards.length >= DECK_SIZE) break
      if (battleSeen.has(id)) continue
      battleSeen.add(id)
      battleCards.push(buildEmpoweredCardSpec(defMap.get(id), empowerOpts, false))
    }
  }

  if (battleCards.length < DECK_SIZE) {
    const loanerCandidates = [
      ...catalog.cards.filter((c) => c.rarity === 'common' && resolveSpiritGuitarFaction(c.id) === profile.faction),
      ...catalog.cards.filter((c) => c.rarity === 'common'),
    ]
    for (const def of loanerCandidates) {
      if (battleCards.length >= DECK_SIZE) break
      if (battleSeen.has(def.id)) continue
      battleSeen.add(def.id)
      battleCards.push(buildEmpoweredCardSpec(def, empowerOpts, true))
    }
  }

  return {
    name: deckRow?.name || '主力出战卡组',
    faction: deckFaction,
    activeFaction: profile.faction,
    cardIds: activeCardIds,
    cards: selectedCards,
    effectiveBattleCards: battleCards,
    ownedSpiritCount: ownedIds.length,
    loanerCount: battleCards.filter((c) => c.isLoaner).length,
    maxSize: DECK_SIZE,
    updatedAt: deckRow?.updated_at ?? null,
  }
}

/** 供 routes-social.mjs 与对战大厅共享的学员阵营与代表卡摘要 */
export function getPeerSpiritSummary(db, userId, catalog = getSpiritCatalog()) {
  ensureSpiritBattleSchema(db)
  const deck = getSpiritDeckView(db, userId, catalog)
  const deckPreview = deck.effectiveBattleCards.slice(0, DECK_SIZE).map(toDeckPreviewCard)
  return {
    activeFaction: deck.activeFaction,
    ownedSpiritCount: deck.ownedSpiritCount,
    deckCardIds: deck.cardIds,
    deckPreview,
  }
}

function sameTeacherPeers(db, userId, targetId = null) {
  return db.prepare(`
    SELECT DISTINCT u.id, u.display_name AS displayName, u.status
    FROM users u
    JOIN user_roles learner_role ON learner_role.user_id = u.id AND learner_role.role = 'learner'
    JOIN learner_profiles lp ON lp.user_id = u.id
    JOIN teacher_students target_rel ON target_rel.student_id = u.id
      AND target_rel.status = 'active' AND target_rel.revoked_at IS NULL
    JOIN teacher_students my_rel ON my_rel.teacher_id = target_rel.teacher_id
      AND my_rel.student_id = ? AND my_rel.status = 'active' AND my_rel.revoked_at IS NULL
    WHERE u.id <> ? AND u.status = 'active'${targetId ? ' AND u.id = ?' : ''}
    ORDER BY u.display_name COLLATE NOCASE, u.id
  `).all(...(targetId ? [userId, userId, targetId] : [userId, userId]))
}

function buildMentorView(mentor, catalog = getSpiritCatalog()) {
  const defMap = new Map(catalog.cards.map((c) => [c.id, c]))
  const empowerOpts = {
    activeFaction: mentor.activeFaction,
    allocatedStats: mentor.allocatedStats,
    masteredTechniqueIds: GUITAR_FACTIONS[mentor.activeFaction].coreTechniques,
    ratedTiersByTechnique: {},
  }
  const battleCards = mentor.cardIds
    .map((id) => defMap.get(id))
    .filter(Boolean)
    .map((def) => buildEmpoweredCardSpec(def, empowerOpts, false))
  return {
    id: mentor.id,
    displayName: mentor.displayName,
    kind: 'mentor',
    points: mentor.points,
    musicPower: mentor.musicPower,
    activeFaction: mentor.activeFaction,
    factionName: GUITAR_FACTIONS[mentor.activeFaction].name,
    tagline: mentor.tagline,
    introLine: mentor.introLine,
    ownedSpiritCount: battleCards.length,
    deckPreview: battleCards.slice(0, DECK_SIZE).map((c) => toDeckPreviewCard({ ...c, isLoaner: false })),
    _battleCards: battleCards,
  }
}

function shuffleCards(items, rng = null) {
  const arr = items.map((item) => ({ ...item }))
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = typeof rng === 'function' ? rng(0, i + 1) : crypto.randomInt(0, i + 1)
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

function instantiateBattleDeck(cards, prefix, rng = null) {
  const shuffled = shuffleCards(cards, rng)
  return shuffled.map((card, index) => ({
    ...card,
    instanceId: `${prefix}-${index + 1}`,
    canAttack: false,
    taunt: card.factionId === 'bass' || /(?:^|[。；\s])守护/.test(card.abilityText ?? ''),
    shield: 0,
    frozenTurns: 0,
    silenced: false,
    tempAttack: 0,
  }))
}

function publicBattleView(row) {
  const state = safeParseJson(row.state_json, {})
  const capturedCard = hydrateCapturedCard(safeParseJson(row.captured_card_json, null))
  const rawSettlement = state.settlement ?? (row.status === 'finished'
    ? {
        winnerSide: row.winner_side,
        stakeMode: row.stake_mode,
        pointsDelta: row.points_delta,
        capturedCard,
      }
    : null)
  const settlement = rawSettlement
    ? { ...rawSettlement, capturedCard: hydrateCapturedCard(rawSettlement.capturedCard ?? capturedCard) }
    : null

  return {
    id: row.id,
    challengerId: row.challenger_id,
    opponentId: row.opponent_id,
    opponentName: row.opponent_name,
    opponentKind: row.opponent_kind,
    stakeMode: row.stake_mode,
    wagerPoints: row.wager_points,
    status: row.status,
    winnerSide: row.winner_side ?? null,
    pointsDelta: row.points_delta ?? 0,
    capturedCard,
    modelUsed: row.model_used ?? null,
    settlement,
    state: {
      turn: state.turn ?? 1,
      activeSide: state.activeSide ?? 'player',
      boardLimit: BOARD_LIMIT,
      cardsPlayedThisTurn: state.cardsPlayedThisTurn ?? 0,
      playerHero: state.playerHero,
      aiHero: state.aiHero,
      playerHand: state.playerHand ?? [],
      playerDeckCount: Array.isArray(state.playerDeck) ? state.playerDeck.length : 0,
      playerBoard: state.playerBoard ?? [],
      aiHandCount: Array.isArray(state.aiHand) ? state.aiHand.length : 0,
      aiDeckCount: Array.isArray(state.aiDeck) ? state.aiDeck.length : 0,
      aiBoard: state.aiBoard ?? [],
      battleLog: (state.battleLog ?? []).slice(-24),
      lastAiTurnLog: state.lastAiTurnLog ?? [],
      aiTaunt: state.aiTaunt ?? null,
      settlement,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/* ── 炉石轻量化规则执行器(玩家与 AI 共用核心词条与英雄技能逻辑) ── */

function pushLog(state, message) {
  state.battleLog = [...(state.battleLog ?? []), message].slice(-40)
}

function drawOneCard(deck, hand, hero, ownerLabel, state, aiLog = null) {
  if (deck.length === 0) {
    hero.fatigue = (hero.fatigue ?? 0) + 1
    hero.hp -= 1
    const msg = `${ownerLabel}牌库已抽空，受到 1 点疲劳伤害！`
    pushLog(state, msg)
    if (aiLog) aiLog.push(msg)
    return
  }
  const nextCard = deck.shift()
  if (hand.length >= HAND_LIMIT) {
    const msg = `${ownerLabel}手牌已满，【${nextCard.title}】化作星尘消散。`
    pushLog(state, msg)
    if (aiLog) aiLog.push(msg)
    return
  }
  hand.push(nextCard)
}

function makeSideDrawFn(state, side, aiLog = null) {
  const isPlayer = side === 'player'
  const deck = isPlayer ? state.playerDeck : state.aiDeck
  const hand = isPlayer ? state.playerHand : state.aiHand
  const hero = isPlayer ? state.playerHero : state.aiHero
  const label = isPlayer ? '你' : state.aiHero.name
  return () => drawOneCard(deck, hand, hero, label, state, aiLog)
}

function sweepDefeatedMinions(state, aiLog = null, depth = 0) {
  const fallenPlayer = state.playerBoard.filter((m) => m.health <= 0)
  const fallenAi = state.aiBoard.filter((m) => m.health <= 0)
  state.playerBoard = state.playerBoard.filter((m) => m.health > 0)
  state.aiBoard = state.aiBoard.filter((m) => m.health > 0)

  if (depth >= 2 || (fallenPlayer.length === 0 && fallenAi.length === 0)) return

  for (const dead of fallenPlayer) {
    if (dead.silenced) continue
    const spec = parseSpiritSkillSpec(dead.abilityText, dead.abilityName)
    for (const clause of spec.clauses.death ?? []) {
      const notes = executeSpiritClause(clause, {
        state,
        side: 'player',
        sourceMinion: dead,
        drawCardFn: makeSideDrawFn(state, 'player', aiLog),
        boardLimit: BOARD_LIMIT,
        handLimit: HAND_LIMIT,
      })
      if (notes.length > 0) {
        const msg = `💀【${dead.title}】离场余音：${notes.join('，')}！`
        pushLog(state, msg)
        if (aiLog) aiLog.push(msg)
      }
    }
  }

  for (const dead of fallenAi) {
    if (dead.silenced) continue
    const spec = parseSpiritSkillSpec(dead.abilityText, dead.abilityName)
    for (const clause of spec.clauses.death ?? []) {
      const notes = executeSpiritClause(clause, {
        state,
        side: 'ai',
        sourceMinion: dead,
        drawCardFn: makeSideDrawFn(state, 'ai', aiLog),
        boardLimit: BOARD_LIMIT,
        handLimit: HAND_LIMIT,
      })
      if (notes.length > 0) {
        const msg = `💀【${dead.title}】离场余音：${notes.join('，')}！`
        pushLog(state, msg)
        if (aiLog) aiLog.push(msg)
      }
    }
  }

  if (state.playerBoard.some((m) => m.health <= 0) || state.aiBoard.some((m) => m.health <= 0)) {
    sweepDefeatedMinions(state, aiLog, depth + 1)
  }
}

function runPhaseSkillHooks(state, side, phaseKey, aiLog = null) {
  const board = side === 'player' ? state.playerBoard : state.aiBoard
  for (const minion of [...board]) {
    if (minion.health <= 0 || minion.silenced || !minion.abilityText) continue
    const spec = parseSpiritSkillSpec(minion.abilityText, minion.abilityName)
    const clauses = spec.clauses[phaseKey] ?? []
    for (const clause of clauses) {
      const notes = executeSpiritClause(clause, {
        state,
        side,
        sourceMinion: minion,
        drawCardFn: makeSideDrawFn(state, side, aiLog),
        boardLimit: BOARD_LIMIT,
        handLimit: HAND_LIMIT,
      })
      if (notes.length > 0) {
        const msg = `✨【${minion.title}】触发${spec.abilityName ? `「${spec.abilityName}」` : '技能'}：${notes.join('，')}！`
        pushLog(state, msg)
        if (aiLog) aiLog.push(msg)
      }
    }
  }
  sweepDefeatedMinions(state, aiLog)
}

function summonMinionFromHand(state, side, handIdx, aiLog = null) {
  const isPlayer = side === 'player'
  const hero = isPlayer ? state.playerHero : state.aiHero
  const enemyHero = isPlayer ? state.aiHero : state.playerHero
  const hand = isPlayer ? state.playerHand : state.aiHand
  const board = isPlayer ? state.playerBoard : state.aiBoard
  const actorLabel = isPlayer ? '你' : state.aiHero.name
  const cardsPlayedCount = isPlayer ? (state.cardsPlayedThisTurn ?? 0) : (state.aiCardsPlayedThisTurn ?? 0)

  const card = hand[handIdx]
  hero.mana -= card.cost
  hand.splice(handIdx, 1)

  const hadOtherAllies = board.length > 0
  const minion = {
    ...card,
    attack: card.attack,
    health: card.health,
    maxHealth: card.maxHealth ?? card.health,
    tempAttack: 0,
    shield: card.shield ?? 0,
    frozenTurns: 0,
    silenced: false,
    canAttack: false,
    taunt: false,
    summonedTurn: state.turn,
  }

  const effects = []
  switch (minion.factionId) {
    case 'fingerstyle':
      if (cardsPlayedCount > 0) {
        minion.attack += 1
        effects.push('触发【连击】+1攻击')
      }
      break
    case 'strum_vocal': {
      const before = hero.hp
      hero.hp = Math.min(hero.maxHp, hero.hp + 2)
      effects.push(`触发【协奏】英雄恢复 ${hero.hp - before} HP`)
      break
    }
    case 'classical':
      if (hadOtherAllies) {
        minion.attack += 1
        minion.health += 1
        minion.maxHealth += 1
        effects.push('触发【重奏】获得 +1/+1')
      }
      break
    case 'ukulele':
      minion.canAttack = true
      effects.push('触发【轻灵】当回合可立即出击')
      break
    case 'bass':
      minion.taunt = true
      effects.push('开启【低鸣】嘲讽护卫')
      break
    case 'electric':
      enemyHero.hp -= 2
      effects.push('触发【失真】对敌方英雄造成 2 点直伤')
      break
    default:
      break
  }

  board.push(minion)
  if (isPlayer) state.cardsPlayedThisTurn = cardsPlayedCount + 1
  else state.aiCardsPlayedThisTurn = cardsPlayedCount + 1

  // Execute distinct per-card skill (`abilityText`) when present on catalog cards
  const skillSpec = parseSpiritSkillSpec(minion.abilityText, minion.abilityName)
  if (skillSpec.hasCustomSkill && !minion.silenced) {
    if (skillSpec.hasTaunt && !minion.taunt) {
      minion.taunt = true
      effects.push('开启【守护】')
    }
    const drawFn = makeSideDrawFn(state, side, aiLog)
    for (const clause of skillSpec.clauses.summon ?? []) {
      const notes = executeSpiritClause(clause, {
        state,
        side,
        sourceMinion: minion,
        drawCardFn: drawFn,
        boardLimit: BOARD_LIMIT,
        handLimit: HAND_LIMIT,
      })
      effects.push(...notes)
    }
    if ((cardsPlayedCount > 0 || hadOtherAllies) && (skillSpec.clauses.ensemble?.length ?? 0) > 0) {
      for (const clause of skillSpec.clauses.ensemble) {
        const notes = executeSpiritClause(clause, {
          state,
          side,
          sourceMinion: minion,
          drawCardFn: drawFn,
          boardLimit: BOARD_LIMIT,
          handLimit: HAND_LIMIT,
        })
        if (notes.length > 0) effects.push(`合奏(${notes.join('·')})`)
      }
    }
  }

  const logLine = `${actorLabel}召唤了【${minion.title}】(${minion.attack}/${minion.health})${effects.length ? `，${effects.join('，')}` : ''}！`
  pushLog(state, logLine)
  if (aiLog) aiLog.push(logLine)
  sweepDefeatedMinions(state, aiLog)
}

function triggerHeroPower(state, side, aiLog = null) {
  const isPlayer = side === 'player'
  const hero = isPlayer ? state.playerHero : state.aiHero
  const enemyHero = isPlayer ? state.aiHero : state.playerHero
  const board = isPlayer ? state.playerBoard : state.aiBoard
  const actorLabel = isPlayer ? '你' : state.aiHero.name

  const hasExprField = hero.expression !== undefined || hero.courage !== undefined
  const expr = Math.max(0, Number(hero.expression ?? 0), Number(hero.courage ?? 0))
  const heroBonus = hasExprField
    ? Math.min(3, Math.floor(expr / 3))
    : Math.max(0, Math.min(3, Math.floor(Number(hero.heroPowerBonus ?? 0))))
  const bonusNote = heroBonus > 0 ? `（舞台勇气/表现力共鸣 +${heroBonus}）` : ''

  hero.mana -= 2
  hero.heroPowerUsed = true

  let detail = ''
  switch (hero.faction) {
    case 'fingerstyle': {
      const dmg = 1 + heroBonus
      const atkGain = 1 + heroBonus
      enemyHero.hp -= dmg
      const ally = board.find((m) => m.canAttack) ?? board[0]
      if (ally) {
        ally.attack += atkGain
        ally.tempAttack = (ally.tempAttack ?? 0) + atkGain
        detail = `对敌方英雄造成 ${dmg} 点伤害，并使【${ally.title}】本回合 +${atkGain} 攻击${bonusNote}`
      } else {
        detail = `对敌方英雄造成 ${dmg} 点泛音伤害${bonusNote}`
      }
      break
    }
    case 'strum_vocal': {
      const healAmt = 2 + heroBonus
      const allyHpGain = 1 + heroBonus
      hero.hp = Math.min(hero.maxHp, hero.hp + healAmt)
      const ally = [...board].sort((a, b) => a.health - b.health)[0]
      if (ally) {
        ally.health += allyHpGain
        ally.maxHealth += allyHpGain
        detail = `英雄恢复 ${healAmt} 生命至 ${hero.hp}，并为【${ally.title}】+${allyHpGain} 生命${bonusNote}`
      } else {
        detail = `英雄温暖恢复 ${healAmt} 生命至 ${hero.hp}${bonusNote}`
      }
      break
    }
    case 'classical': {
      const armorAmt = 2 + heroBonus
      const allyHpGain = 1 + heroBonus
      const maxCap = 26 + heroBonus * 2
      hero.maxHp = Math.min(maxCap, Math.max(hero.maxHp, hero.hp + armorAmt))
      hero.hp = Math.min(hero.maxHp, hero.hp + armorAmt)
      const ally = board[0]
      if (ally) {
        ally.health += allyHpGain
        ally.maxHealth += allyHpGain
        detail = `英雄叠甲 +${armorAmt} 恢复至 ${hero.hp} HP，并为【${ally.title}】+${allyHpGain} 生命${bonusNote}`
      } else {
        detail = `英雄凝练尼龙圣咏护甲 +${armorAmt} 至 ${hero.hp} HP${bonusNote}`
      }
      break
    }
    case 'ukulele': {
      if (board.length < BOARD_LIMIT) {
        const tokenAtk = 1 + heroBonus
        const tokenHp = 1 + heroBonus
        const token = {
          instanceId: `${side}-breeze-${state.turn}-${crypto.randomUUID().slice(0, 4)}`,
          id: 'token-island-breeze',
          cardId: 'token-island-breeze',
          name: '海风音灵',
          title: '海风音灵',
          artPath: '/assets/spirit-portrait-201-4d58679a5411.webp',
          rarity: 'common',
          faction: 'ukulele',
          factionId: 'ukulele',
          factionName: '尤克里里',
          keywordId: 'nimble',
          keywordLabel: '轻灵',
          abilityName: '轻灵',
          abilityText: '突袭先制：登场当回合即可立即发起攻击',
          cost: 1,
          attack: tokenAtk,
          health: tokenHp,
          maxHealth: tokenHp,
          tempAttack: 0,
          canAttack: true,
          taunt: false,
          isLoaner: true,
          isToken: true,
        }
        board.push(token)
        detail = `召唤了一只 ${tokenAtk}/${tokenHp} 具有【轻灵】的海风音灵助战${bonusNote}`
      } else {
        const dmg = 1 + heroBonus
        enemyHero.hp -= dmg
        detail = `战场已满，海风轻扫对敌方英雄造成 ${dmg} 点伤害${bonusNote}`
      }
      break
    }
    case 'bass': {
      const hpGain = 2 + heroBonus
      const ally = board.find((m) => !m.taunt) ?? board[0]
      if (ally) {
        ally.health += hpGain
        ally.maxHealth += hpGain
        ally.taunt = true
        detail = `使【${ally.title}】获得 +${hpGain} 生命与【低鸣】嘲讽护卫${bonusNote}`
      } else {
        hero.hp = Math.min(hero.maxHp, hero.hp + hpGain)
        detail = `场上无精灵，根音护盾为英雄恢复 ${hpGain} 点至 ${hero.hp} HP${bonusNote}`
      }
      break
    }
    case 'electric':
    default: {
      const dmg = 2 + heroBonus
      enemyHero.hp -= dmg
      detail = `释放失真推弦，对敌方英雄直接造成 ${dmg} 点穿透伤害${bonusNote}`
      break
    }
  }

  const msg = `${actorLabel}发动英雄技能【${hero.heroPowerName}】：${detail}！`
  pushLog(state, msg)
  if (aiLog) aiLog.push(msg)
}

function executeAttack(state, side, attackerInstanceId, requestedTargetId, aiLog = null) {
  const isPlayer = side === 'player'
  const myBoard = isPlayer ? state.playerBoard : state.aiBoard
  const enemyBoard = isPlayer ? state.aiBoard : state.playerBoard
  const enemyHero = isPlayer ? state.aiHero : state.playerHero
  const actorLabel = isPlayer ? '你' : state.aiHero.name

  const attacker = myBoard.find((m) => m.instanceId === attackerInstanceId)
  if (!attacker) {
    const err = new Error('未找到发起攻击的己方精灵')
    err.status = 400
    throw err
  }
  if ((attacker.frozenTurns ?? 0) > 0) {
    const err = new Error('该精灵处于【休止】状态，本回合不能攻击！')
    err.status = 400
    throw err
  }
  if (!attacker.canAttack || attacker.attack <= 0) {
    const err = new Error('该精灵本回合还不能攻击')
    err.status = 400
    throw err
  }

  const taunts = enemyBoard.filter((m) => m.taunt && m.health > 0)
  const wantHero = requestedTargetId === 'hero' || requestedTargetId === 'enemy_hero' || requestedTargetId === 'player_hero'

  if (wantHero) {
    if (taunts.length > 0) {
      const err = new Error('需先击败对方的【低鸣】嘲讽护卫！')
      err.status = 400
      err.code = 'TAUNT_BLOCKED'
      throw err
    }
    enemyHero.hp -= attacker.attack
    attacker.canAttack = false
    attacker.attackedThisTurn = true
    const postNotes = []
    if (!attacker.silenced && attacker.abilityText) {
      const spec = parseSpiritSkillSpec(attacker.abilityText, attacker.abilityName)
      for (const clause of spec.clauses.attack ?? []) {
        postNotes.push(
          ...executeSpiritClause(clause, {
            state,
            side,
            sourceMinion: attacker,
            drawCardFn: makeSideDrawFn(state, side, aiLog),
            boardLimit: BOARD_LIMIT,
            handLimit: HAND_LIMIT,
          }),
        )
      }
    }
    const msg = `${actorLabel}的【${attacker.title}】直接攻击英雄，造成 ${attacker.attack} 点伤害${postNotes.length ? `（${postNotes.join('，')}）` : ''}！`
    pushLog(state, msg)
    if (aiLog) aiLog.push(msg)
    sweepDefeatedMinions(state, aiLog)
    return
  }

  const target = enemyBoard.find((m) => m.instanceId === requestedTargetId)
  if (!target) {
    const err = new Error('攻击目标精灵不存在')
    err.status = 400
    throw err
  }
  if (taunts.length > 0 && !target.taunt) {
    const err = new Error('需先击败对方的【低鸣】嘲讽护卫！')
    err.status = 400
    err.code = 'TAUNT_BLOCKED'
    throw err
  }

  const hitTarget = applyDamageToMinion(target, attacker.attack, attacker)
  const hitAttacker = applyDamageToMinion(attacker, target.attack, target)
  attacker.canAttack = false
  attacker.attackedThisTurn = true

  const extraNotes = []
  if (hitTarget.shieldBroken) extraNotes.push(`击碎【${target.title}】护盾${hitTarget.counterNote ? `(${hitTarget.counterNote})` : ''}`)
  if (hitAttacker.shieldBroken) extraNotes.push(`【${attacker.title}】护盾抵挡伤害${hitAttacker.counterNote ? `(${hitAttacker.counterNote})` : ''}`)

  if (attacker.health > 0 && !attacker.silenced && attacker.abilityText) {
    const spec = parseSpiritSkillSpec(attacker.abilityText, attacker.abilityName)
    for (const clause of spec.clauses.attack ?? []) {
      extraNotes.push(
        ...executeSpiritClause(clause, {
          state,
          side,
          sourceMinion: attacker,
          targetMinion: target,
          drawCardFn: makeSideDrawFn(state, side, aiLog),
          boardLimit: BOARD_LIMIT,
          handLimit: HAND_LIMIT,
        }),
      )
    }
  }

  const targetDown = target.health <= 0
  const attackerDown = attacker.health <= 0
  const msg = `${actorLabel}的【${attacker.title}】与【${target.title}】交锋${extraNotes.length ? `（${extraNotes.join('，')}）` : ''}${targetDown ? `，击败了【${target.title}】` : ''}${attackerDown ? `，【${attacker.title}】退场休息` : ''}！`
  pushLog(state, msg)
  if (aiLog) aiLog.push(msg)
  sweepDefeatedMinions(state, aiLog)
}

function clearTempAttack(board) {
  for (const minion of board) {
    if (minion.tempAttack) {
      minion.attack = Math.max(0, minion.attack - minion.tempAttack)
      minion.tempAttack = 0
    }
    minion.attackedThisTurn = false
    minion.damagedThisTurn = false
    minion.healedThisTurn = false
  }
}

function wakeBoardForTurn(state, side, aiLog = null) {
  const board = side === 'player' ? state.playerBoard : state.aiBoard
  for (const m of board) {
    if (m.tempAttack) {
      m.attack = Math.max(0, m.attack - m.tempAttack)
      m.tempAttack = 0
    }
    if ((m.frozenTurns ?? 0) > 0) {
      m.frozenTurns = Math.max(0, m.frozenTurns - 1)
      m.canAttack = false
    } else {
      m.canAttack = true
    }
  }
  runPhaseSkillHooks(state, side, 'turnStart', aiLog)
}

/* ── 内置贪心战术 AI(离线无 Key 或超时无缝回退) ── */

function computeGreedyAiPlan(state) {
  let simMana = state.aiHero.mana
  let simSlots = BOARD_LIMIT - state.aiBoard.length
  const playCardIds = []

  // 若是指弹阵营且有 2 张可连打，优先低费起手触发连击；否则优先高费强卡铺场
  const candidates = [...state.aiHand].sort((a, b) => {
    if (state.aiHero.faction === 'fingerstyle') return a.cost - b.cost || b.attack - a.attack
    return b.cost - a.cost || (b.attack + b.health) - (a.attack + a.health)
  })

  for (const card of candidates) {
    if (simSlots <= 0) break
    if (card.cost <= simMana) {
      playCardIds.push(card.instanceId)
      simMana -= card.cost
      simSlots -= 1
    }
  }

  const useHeroPower = !state.aiHero.heroPowerUsed && simMana >= 2

  const taunts = [
    '这组和弦推进很稳吧！看你怎么拆解我的节奏～',
    '琴弦共鸣全开！每一拍都落在点子上！',
    '好对手！轮到你出招啦，让我听听你的回击！',
    '注意我的护卫与连击声部，小心别漏拍哦！',
  ]
  const tauntLine = taunts[state.turn % taunts.length]

  return {
    playCardIds,
    useHeroPower,
    attacks: [], // 交由安全战术补全器按实时盘面精准过墙/斩杀/交换
    tauntLine,
  }
}

async function runAiOpponentTurn(db, userId, state, ctx) {
  const aiLog = []
  state.activeSide = 'ai'
  state.aiCardsPlayedThisTurn = 0
  state.aiHero.maxMana = Math.min(MAX_MANA, state.turn)
  state.aiHero.mana = state.aiHero.maxMana
  state.aiHero.heroPowerUsed = false

  wakeBoardForTurn(state, 'ai', aiLog)

  drawOneCard(state.aiDeck, state.aiHand, state.aiHero, state.aiHero.name, state, aiLog)
  if (state.aiHero.hp <= 0) {
    state.lastAiTurnLog = aiLog
    return { modelUsed: 'fatigue' }
  }

  const config = kimiConfig(process.env, db)
  let plan = null
  let modelUsed = 'tactical-greedy-fallback'

  try {
    const boardSnapshot = {
      turn: state.turn,
      aiHero: { hp: state.aiHero.hp, mana: state.aiHero.mana, faction: state.aiHero.faction, heroPowerCost: 2 },
      playerHero: { hp: state.playerHero.hp, faction: state.playerHero.faction },
      aiHand: state.aiHand.map((c) => ({
        id: c.instanceId,
        title: c.title,
        cost: c.cost,
        attack: c.attack,
        health: c.health,
        faction: c.factionId,
        keyword: c.keywordLabel,
      })),
      aiBoard: state.aiBoard.map((m) => ({
        id: m.instanceId,
        title: m.title,
        attack: m.attack,
        health: m.health,
        canAttack: m.canAttack,
        taunt: m.taunt,
      })),
      playerBoard: state.playerBoard.map((m) => ({
        id: m.instanceId,
        title: m.title,
        attack: m.attack,
        health: m.health,
        taunt: m.taunt,
      })),
    }

    const aiRes = await callAiJson({
      model: config.battleModel,
      messages: [
        {
          role: 'system',
          content: [
            '你是少儿吉他精灵卡牌对战的 AI 对手琴师。根据当前盘面做出最优合法回合决策。',
            '规则：出牌总费用不能超过 aiHero.mana，战场最多 4 个随从；若 playerBoard 存在 taunt=true 的随从，攻击必须优先指定该随从 id，否则 targetId 可填 "hero" 或敌方随从 id。',
            'tauntLine 请写一句 12-35 字阳光友善、带吉他音乐元素的趣味对战台词。',
            '只输出 JSON：{ playCardIds: string[], useHeroPower: boolean, attacks: [{ attackerId, targetId }], tauntLine: string }。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify(boardSnapshot),
        },
      ],
      schema: AI_TURN_SCHEMA,
      schemaName: 'spirit_battle_ai_turn',
      maxTokens: 450,
      timeoutMs: 20000,
      fetchImpl: ctx?.aiFetchImpl,
      db,
      userId,
      unavailableMessage: '卡牌对战 AI 未配置密钥',
    })
    plan = aiRes.json
    modelUsed = aiRes.modelVersion || aiRes.model || config.battleModel
  } catch {
    plan = computeGreedyAiPlan(state)
  }

  // 1. 安全执行 AI 出牌
  const requestedPlays = Array.isArray(plan?.playCardIds) ? plan.playCardIds : []
  for (const rawId of requestedPlays) {
    if (state.playerHero.hp <= 0 || state.aiHero.hp <= 0) break
    if (state.aiBoard.length >= BOARD_LIMIT) break
    const idx = state.aiHand.findIndex((c) => c.instanceId === rawId || c.id === rawId || c.cardId === rawId)
    if (idx < 0) continue
    if (state.aiHand[idx].cost > state.aiHero.mana) continue
    summonMinionFromHand(state, 'ai', idx, aiLog)
  }

  // 若模型返回的 ID 未命中任何手牌且仍有充足费用与空位，补打可出随从避免空过
  if (state.playerHero.hp > 0 && state.aiHero.hp > 0 && state.aiBoard.length < BOARD_LIMIT) {
    for (;;) {
      if (state.aiBoard.length >= BOARD_LIMIT) break
      const affordableIdx = state.aiHand.findIndex((c) => c.cost <= state.aiHero.mana)
      if (affordableIdx < 0) break
      // 若模型显式规划了留费开英雄技能且只够开技能则跳出
      if (plan?.useHeroPower && !state.aiHero.heroPowerUsed && state.aiHero.mana - state.aiHand[affordableIdx].cost < 2 && requestedPlays.length > 0) {
        break
      }
      summonMinionFromHand(state, 'ai', affordableIdx, aiLog)
      if (state.playerHero.hp <= 0 || state.aiHero.hp <= 0) break
    }
  }

  // 2. 安全执行 AI 英雄技能
  if (state.playerHero.hp > 0 && state.aiHero.hp > 0 && !state.aiHero.heroPowerUsed && state.aiHero.mana >= 2) {
    if (plan?.useHeroPower !== false) {
      triggerHeroPower(state, 'ai', aiLog)
    }
  }

  // 3. 安全执行 AI 规划的随从攻击(自动修正嘲讽目标)
  const plannedAttacks = Array.isArray(plan?.attacks) ? plan.attacks : []
  for (const atk of plannedAttacks) {
    if (state.playerHero.hp <= 0 || state.aiHero.hp <= 0) break
    const attacker = state.aiBoard.find((m) => (m.instanceId === atk?.attackerId || m.id === atk?.attackerId) && m.canAttack)
    if (!attacker) continue
    const playerTaunts = state.playerBoard.filter((m) => m.taunt && m.health > 0)
    let targetId = String(atk?.targetId ?? 'hero')
    if (playerTaunts.length > 0) {
      const validTaunt = playerTaunts.find((t) => t.instanceId === targetId)
      targetId = validTaunt ? validTaunt.instanceId : playerTaunts[0].instanceId
    } else if (targetId !== 'hero' && !state.playerBoard.some((m) => m.instanceId === targetId)) {
      targetId = 'hero'
    }
    try {
      executeAttack(state, 'ai', attacker.instanceId, targetId, aiLog)
    } catch {
      // 忽略单步非法目标
    }
  }

  // 4. 为剩余可攻击随从补全战术攻击(过墙 / 斩杀 / 免费白吃 / 打脸)
  for (const attacker of [...state.aiBoard]) {
    if (state.playerHero.hp <= 0 || state.aiHero.hp <= 0) break
    const liveAttacker = state.aiBoard.find((m) => m.instanceId === attacker.instanceId && m.canAttack && m.attack > 0)
    if (!liveAttacker) continue
    const playerTaunts = state.playerBoard.filter((m) => m.taunt && m.health > 0)
    if (playerTaunts.length > 0) {
      const target = playerTaunts.find((t) => t.health <= liveAttacker.attack) ?? playerTaunts[0]
      try { executeAttack(state, 'ai', liveAttacker.instanceId, target.instanceId, aiLog) } catch {}
      continue
    }
    const totalReadyAtk = state.aiBoard.filter((m) => m.canAttack).reduce((s, m) => s + m.attack, 0)
    if (totalReadyAtk >= state.playerHero.hp) {
      try { executeAttack(state, 'ai', liveAttacker.instanceId, 'hero', aiLog) } catch {}
      continue
    }
    const favorableTrade = state.playerBoard.find((m) => m.health <= liveAttacker.attack && m.attack < liveAttacker.health && m.attack >= 2)
    try {
      executeAttack(state, 'ai', liveAttacker.instanceId, favorableTrade ? favorableTrade.instanceId : 'hero', aiLog)
    } catch {}
  }

  runPhaseSkillHooks(state, 'ai', 'turnEnd', aiLog)
  clearTempAttack(state.aiBoard)

  const rawTaunt = typeof plan?.tauntLine === 'string' ? plan.tauntLine.trim().slice(0, 80) : ''
  state.aiTaunt = rawTaunt || '这组节奏律动很带感吧！轮到你的回合啦！'
  if (aiLog.length === 0) {
    aiLog.push(`${state.aiHero.name} 本回合蓄力观望（${state.aiHero.maxMana} 费），准备下一波节奏！`)
  }
  state.lastAiTurnLog = aiLog

  // 5. 若双方均存活，推进到玩家下一回合
  if (state.playerHero.hp > 0 && state.aiHero.hp > 0) {
    state.turn += 1
    state.activeSide = 'player'
    state.cardsPlayedThisTurn = 0
    state.playerHero.maxMana = Math.min(MAX_MANA, state.turn)
    state.playerHero.mana = state.playerHero.maxMana
    state.playerHero.heroPowerUsed = false
    wakeBoardForTurn(state, 'player')
    drawOneCard(state.playerDeck, state.playerHand, state.playerHero, '你', state)
    pushLog(state, `第 ${state.turn} 回合开始！法力水晶充能至 ${state.playerHero.mana}/${state.playerHero.maxMana}。`)
  }

  return { modelUsed }
}

/* ── 胜负原子结算(严格防重、积分加减与真实卡牌缴获转移) ── */

function removeCardCopyFromUser(db, userId, collectionRow, now) {
  const spiritId = collectionRow.source_id.slice(7)
  if (collectionRow.duplicate_count > 0) {
    db.prepare('UPDATE collection_cards SET duplicate_count = duplicate_count - 1, updated_at = ? WHERE id = ?')
      .run(now, collectionRow.id)
    return { removedCompletely: false, spiritId }
  }
  db.prepare('DELETE FROM collection_cards WHERE id = ?').run(collectionRow.id)
  const deckRow = db.prepare('SELECT card_ids_json FROM spirit_decks WHERE user_id = ?').get(userId)
  if (deckRow) {
    const filtered = safeParseJson(deckRow.card_ids_json, []).filter((id) => normalizeSpiritId(id) !== spiritId)
    db.prepare('UPDATE spirit_decks SET card_ids_json = ?, updated_at = ? WHERE user_id = ?')
      .run(JSON.stringify(filtered), now, userId)
  }
  return { removedCompletely: true, spiritId }
}

function buildGrantSpecFromSpirit(spirit, catalog) {
  return {
    sourceId: `spirit:${spirit.id}`,
    type: 'character',
    sourceVersion: catalog.version,
    rarity: spirit.rarity,
    title: spirit.title,
    description: `${spirit.faction} · ${spirit.abilityText}\n${spirit.flavorText}`,
    imageAssetPath: spirit.artPath,
    duplicatePoints: SPIRIT_DUPLICATE_POINTS[spirit.rarity] ?? 10,
  }
}

function finalizeBattleInTx(db, battleRow, state, winnerSide, modelUsed = null) {
  const catalog = getSpiritCatalog()
  const defMap = new Map(catalog.cards.map((c) => [c.id, c]))
  const now = nowIso()
  const challengerId = battleRow.challenger_id
  const opponentId = battleRow.opponent_id
  const isFriendOpponent = battleRow.opponent_kind === 'friend'

  db.exec('BEGIN IMMEDIATE')
  try {
    const fresh = db.prepare('SELECT * FROM spirit_battles WHERE id = ?').get(battleRow.id)
    if (!fresh || fresh.status !== 'ongoing') {
      db.exec('COMMIT')
      return fresh
    }

    let pointsDelta = 0
    let capturedCard = null

    if (winnerSide === 'player') {
      if (fresh.stake_mode === 'points') {
        const opponentPoints = isFriendOpponent ? Math.max(0, userPoints(db, opponentId)) : WAGER_POINTS
        const wagerPaid = isFriendOpponent ? Math.min(WAGER_POINTS, opponentPoints) : WAGER_POINTS
        if (wagerPaid > 0) {
          db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
            .run(crypto.randomUUID(), challengerId, 'spirit-battle-win', wagerPaid, `spirit-battle-win:${fresh.id}`, now)
          pointsDelta = wagerPaid

          if (isFriendOpponent) {
            db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
              .run(crypto.randomUUID(), opponentId, 'spirit-battle-defeat', -wagerPaid, `spirit-battle-defeat:${fresh.id}`, now)
          }
        }
      } else if (fresh.stake_mode === 'capture') {
        // capture 模式玩家胜利：从对手卡组挑 1 张精灵卡缴获给挑战者
        let targetSpirit = null
        if (isFriendOpponent) {
          const oppOwned = listOwnedSpiritRows(db, opponentId)
          const aiRosterIds = new Set((state.aiInitialCardIds ?? []).map(normalizeSpiritId))
          const chosenRow = oppOwned.find((r) => aiRosterIds.has(r.source_id.slice(7))) ?? oppOwned[0] ?? null
          if (chosenRow) {
            const sid = chosenRow.source_id.slice(7)
            targetSpirit = defMap.get(sid) ?? null
            removeCardCopyFromUser(db, opponentId, chosenRow, now)
          }
        }
        if (!targetSpirit) {
          const candidateId = (state.aiInitialCardIds ?? [])[0] ?? 'spirit-001'
          targetSpirit = defMap.get(normalizeSpiritId(candidateId)) ?? catalog.cards[0]
        }

        const granted = grantCard(
          db,
          challengerId,
          buildGrantSpecFromSpirit(targetSpirit, catalog),
          `spirit-battle-win-capture:${fresh.id}`,
        )
        capturedCard = buildCapturedCardPayload(targetSpirit, {}, {
          direction: 'won',
          duplicate: granted.duplicate,
          pointsCompensation: granted.pointsCompensation,
        })
      }
    } else {
      // AI 获胜(玩家战败或认输)
      if (fresh.stake_mode === 'points') {
        // 积分赛严格承诺不丢卡：仅按实际可用余额扣除，绝不落入夺卡分支
        const currentChallengerPoints = Math.max(0, userPoints(db, challengerId))
        const actualLoss = Math.min(WAGER_POINTS, currentChallengerPoints)
        if (actualLoss > 0) {
          db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
            .run(crypto.randomUUID(), challengerId, 'spirit-battle-loss', -actualLoss, `spirit-battle-loss:${fresh.id}`, now)
          pointsDelta = -actualLoss

          if (isFriendOpponent) {
            db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
              .run(crypto.randomUUID(), opponentId, 'spirit-battle-defense-win', actualLoss, `spirit-battle-defense-win:${fresh.id}`, now)
          }
        }
      } else if (fresh.stake_mode === 'capture') {
        // 仅 capture 模式才真实缴获挑战者 1 张自有精灵卡牌！
        const myOwned = listOwnedSpiritRows(db, challengerId)
        const battleRosterSet = new Set((state.playerOwnedBattleCardIds ?? []).map(normalizeSpiritId))
        const lostRow = myOwned.find((r) => battleRosterSet.has(r.source_id.slice(7))) ?? myOwned[0] ?? null
        if (lostRow) {
          const spiritId = lostRow.source_id.slice(7)
          const spiritDef = defMap.get(spiritId)
          const removal = removeCardCopyFromUser(db, challengerId, lostRow, now)

          let transferredToOpponent = false
          if (isFriendOpponent && spiritDef) {
            grantCard(
              db,
              opponentId,
              buildGrantSpecFromSpirit(spiritDef, catalog),
              `spirit-battle-capture:${fresh.id}`,
            )
            transferredToOpponent = true
          }

          capturedCard = buildCapturedCardPayload(
            spiritDef,
            {
              id: spiritId,
              cardId: spiritId,
              title: lostRow.title,
              rarity: lostRow.rarity,
              artPath: lostRow.image_asset_path,
            },
            {
              direction: 'lost',
              removedFromCollection: removal.removedCompletely,
              transferredToOpponent,
              opponentName: fresh.opponent_name,
            },
          )
        }
      }
    }

    const updatedPoints = userPoints(db, challengerId)
    const settlement = {
      winnerSide,
      stakeMode: fresh.stake_mode,
      pointsDelta,
      currentPoints: updatedPoints,
      capturedCard,
      summaryText: winnerSide === 'player'
        ? (capturedCard
          ? `恭喜获胜！成功缴获精灵卡【${capturedCard.title}】！`
          : pointsDelta > 0
            ? `恭喜获胜！赢得 +${pointsDelta} 练琴积分！`
            : '恭喜获胜！对手当前积分不足，未产生积分划转。')
        : (capturedCard
          ? `惜败对手，你的精灵卡【${capturedCard.title}】被${capturedCard.transferredToOpponent ? fresh.opponent_name : '守卫'}缴获了，快去练琴赢回来吧！`
          : pointsDelta < 0
            ? `本局惜败，扣除 ${Math.abs(pointsDelta)} 积分，调整卡组再来挑战吧！`
            : '本局惜败，当前无可扣积分，调整卡组再来挑战吧！'),
    }

    state.settlement = settlement
    pushLog(state, settlement.summaryText)

    db.prepare(`
      UPDATE spirit_battles
      SET status = 'finished',
          winner_side = ?,
          points_delta = ?,
          captured_card_json = ?,
          state_json = ?,
          model_used = COALESCE(?, model_used),
          updated_at = ?
      WHERE id = ?
    `).run(
      winnerSide,
      pointsDelta,
      capturedCard ? JSON.stringify(capturedCard) : null,
      JSON.stringify(state),
      modelUsed,
      now,
      fresh.id,
    )

    db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(
        crypto.randomUUID(),
        challengerId,
        'spirit-battle.finish',
        isFriendOpponent ? opponentId : null,
        JSON.stringify({ battleId: fresh.id, winnerSide, stakeMode: fresh.stake_mode, pointsDelta, capturedCard }),
        now,
      )

    db.exec('COMMIT')
    return db.prepare('SELECT * FROM spirit_battles WHERE id = ?').get(fresh.id)
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/* ── HTTP 处理器 ── */

function handleGetProfile(db, req, res) {
  const session = requireUser(db, req)
  return sendJson(res, 200, getFactionProfileView(db, session.row.id), NO_STORE)
}

async function handlePutProfile(db, req, res) {
  ensureSpiritBattleSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const body = await readJson(req)

  const faction = String(body?.faction ?? '').trim()
  if (!isGuitarFactionId(faction)) {
    return sendJson(res, 400, { error: '无效的吉他阵营 ID' }, NO_STORE)
  }

  const existing = db.prepare('SELECT * FROM learner_faction_profiles WHERE user_id = ?').get(userId)
  const allocatedStats = body?.allocatedStats !== undefined
    ? sanitizeAllocatedStats(body.allocatedStats)
    : sanitizeAllocatedStats(existing ? safeParseJson(existing.allocated_stats_json, {}) : {})

  const now = nowIso()
  db.prepare(`
    INSERT INTO learner_faction_profiles(user_id, faction, allocated_stats_json, updated_at)
    VALUES(?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      faction = excluded.faction,
      allocated_stats_json = excluded.allocated_stats_json,
      updated_at = excluded.updated_at
  `).run(userId, faction, JSON.stringify(allocatedStats), now)

  return sendJson(res, 200, getFactionProfileView(db, userId), NO_STORE)
}

function handleGetDeck(db, req, res) {
  const session = requireUser(db, req)
  return sendJson(res, 200, { deck: getSpiritDeckView(db, session.row.id) }, NO_STORE)
}

async function handlePutDeck(db, req, res) {
  ensureSpiritBattleSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const body = await readJson(req)

  if (!Array.isArray(body?.cardIds) || body.cardIds.length < 1 || body.cardIds.length > DECK_SIZE) {
    return sendJson(res, 400, { error: `出战卡组需包含 1-${DECK_SIZE} 张已拥有的精灵卡牌` }, NO_STORE)
  }

  const catalog = getSpiritCatalog()
  const catalogIds = new Set(catalog.cards.map((c) => c.id))
  const ownedSet = new Set(listOwnedSpiritRows(db, userId).map((r) => r.source_id.slice(7)))

  const normalizedIds = []
  const seen = new Set()
  for (const rawId of body.cardIds) {
    const id = normalizeSpiritId(rawId)
    if (!catalogIds.has(id)) {
      return sendJson(res, 400, { error: `卡牌 ${id || '(空)'} 不在 200 张精灵目录内`, code: 'SPIRIT_DECK_INVALID_CARD' }, NO_STORE)
    }
    if (!ownedSet.has(id)) {
      return sendJson(res, 400, { error: `你尚未拥有精灵卡牌 ${id}，不能编入卡组`, code: 'SPIRIT_DECK_UNOWNED_CARD' }, NO_STORE)
    }
    if (seen.has(id)) {
      return sendJson(res, 400, { error: `同名精灵卡 ${id} 在单套卡组中只能编入 1 张`, code: 'SPIRIT_DECK_DUPLICATE_CARD' }, NO_STORE)
    }
    seen.add(id)
    normalizedIds.push(id)
  }

  const profile = getFactionProfileView(db, userId)
  const faction = body?.faction !== undefined
    ? (isGuitarFactionId(body.faction) ? body.faction : null)
    : profile.faction
  if (!faction) {
    return sendJson(res, 400, { error: '无效的卡组阵营' }, NO_STORE)
  }

  const name = String(body?.name ?? '').trim().slice(0, 30) || '主力出战卡组'
  const now = nowIso()

  db.prepare(`
    INSERT INTO spirit_decks(user_id, name, faction, card_ids_json, updated_at)
    VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      name = excluded.name,
      faction = excluded.faction,
      card_ids_json = excluded.card_ids_json,
      updated_at = excluded.updated_at
  `).run(userId, name, faction, JSON.stringify(normalizedIds), now)

  return sendJson(res, 200, { deck: getSpiritDeckView(db, userId, catalog) }, NO_STORE)
}

function handleBattleLobby(db, req, res) {
  ensureSpiritBattleSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const catalog = getSpiritCatalog()

  const points = userPoints(db, userId)
  const deck = getSpiritDeckView(db, userId, catalog)
  const profile = getFactionProfileView(db, userId)

  const peers = sameTeacherPeers(db, userId)
  const friends = peers.map((peer) => {
    const summary = getPeerSpiritSummary(db, peer.id, catalog)
    return {
      id: peer.id,
      displayName: peer.displayName,
      kind: 'friend',
      points: userPoints(db, peer.id),
      musicPower: userMusicPower(db, peer.id),
      activeFaction: summary.activeFaction,
      factionName: GUITAR_FACTIONS[summary.activeFaction]?.name ?? '指弹',
      ownedSpiritCount: summary.ownedSpiritCount,
      deckPreview: summary.deckPreview,
    }
  })

  const mentors = MENTOR_OPPONENTS.map((m) => {
    const view = buildMentorView(m, catalog)
    const { _battleCards, ...publicMentor } = view
    return publicMentor
  })

  const recentBattles = db.prepare(`
    SELECT id, opponent_id AS opponentId, opponent_name AS opponentName, opponent_kind AS opponentKind,
           stake_mode AS stakeMode, wager_points AS wagerPoints, status, winner_side AS winnerSide,
           points_delta AS pointsDelta, captured_card_json AS capturedCardJson, created_at AS createdAt, updated_at AS updatedAt
    FROM spirit_battles
    WHERE challenger_id = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT 15
  `).all(userId).map((r) => ({
    id: r.id,
    opponentId: r.opponentId,
    opponentName: r.opponentName,
    opponentKind: r.opponentKind,
    stakeMode: r.stakeMode,
    wagerPoints: r.wagerPoints,
    status: r.status,
    winnerSide: r.winnerSide ?? null,
    pointsDelta: r.pointsDelta ?? 0,
    capturedCard: hydrateCapturedCard(safeParseJson(r.capturedCardJson, null), catalog),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }))

  return sendJson(res, 200, {
    myStatus: {
      points,
      wagerPoints: WAGER_POINTS,
      ownedSpiritCount: deck.ownedSpiritCount,
      canPointsBattle: points >= WAGER_POINTS,
      canCaptureBattle: deck.ownedSpiritCount > 0,
      activeFaction: profile.faction,
      factionName: profile.factionMeta.name,
      allocatedStats: profile.allocatedStats,
      deckCardIds: deck.cardIds,
      deckPreview: deck.effectiveBattleCards.slice(0, DECK_SIZE).map(toDeckPreviewCard),
    },
    friends,
    mentors,
    recentBattles,
  }, NO_STORE)
}

async function handleStartBattle(db, req, res, _url, _params, ctx) {
  ensureSpiritBattleSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const body = await readJson(req)

  const opponentId = String(body?.opponentId ?? '').trim()
  if (!opponentId) {
    return sendJson(res, 400, { error: '请选择挑战对手' }, NO_STORE)
  }

  const stakeMode = body?.stakeMode === undefined ? 'points' : String(body.stakeMode).trim()
  if (!['points', 'capture'].includes(stakeMode)) {
    return sendJson(res, 400, { error: 'stakeMode 必须为 points 或 capture' }, NO_STORE)
  }

  const points = userPoints(db, userId)
  const ownedRows = listOwnedSpiritRows(db, userId)
  const ownedSpiritCount = ownedRows.length

  // 核心门禁 1：积分不足 15 分时禁止启动积分战，引导练琴或切夺卡挑战
  if (stakeMode === 'points' && points < WAGER_POINTS) {
    return sendJson(res, 409, {
      code: 'SPIRIT_BATTLE_POINTS_INSUFFICIENT',
      error: '当前积分不足 15 分，无法启动积分对战！请先练琴赚积分，或开启【夺卡挑战】（败方将被缴获 1 张卡牌）。',
      points,
      wagerPoints: WAGER_POINTS,
      canCaptureBattle: ownedSpiritCount > 0,
    }, NO_STORE)
  }

  // 核心门禁 2：夺卡挑战要求挑战者至少拥有 1 张真实精灵卡
  if (stakeMode === 'capture' && ownedSpiritCount === 0) {
    return sendJson(res, 409, {
      code: 'SPIRIT_BATTLE_NO_STAKE_CARD',
      error: '你还没有可押注的精灵卡牌，请先通过练习宝箱或抽卡获得精灵卡牌！',
      points,
      wagerPoints: WAGER_POINTS,
      canCaptureBattle: false,
    }, NO_STORE)
  }

  const catalog = getSpiritCatalog()
  let opponentKind
  let opponentName
  let opponentFaction
  let opponentAllocatedStats
  let aiSourceCards
  let introLine

  if (opponentId.startsWith('npc:')) {
    const mentor = MENTOR_OPPONENTS.find((m) => m.id === opponentId)
    if (!mentor) {
      return sendJson(res, 404, { error: '阵营守卫不存在' }, NO_STORE)
    }
    const mentorView = buildMentorView(mentor, catalog)
    opponentKind = 'mentor'
    opponentName = mentorView.displayName
    opponentFaction = mentorView.activeFaction
    opponentAllocatedStats = sanitizeAllocatedStats(mentor.allocatedStats)
    aiSourceCards = mentorView._battleCards
    introLine = mentorView.introLine
  } else {
    const peer = sameTeacherPeers(db, userId, opponentId)[0] ?? null
    if (!peer) {
      return sendJson(res, 404, { error: '只能向同班练习小队的同学或阵营守卫发起挑战' }, NO_STORE)
    }
    const peerProfile = getFactionProfileView(db, peer.id)
    const peerDeck = getSpiritDeckView(db, peer.id, catalog)
    opponentKind = 'friend'
    opponentName = peer.displayName
    opponentFaction = peerDeck.activeFaction
    opponentAllocatedStats = peerProfile.allocatedStats
    aiSourceCards = peerDeck.effectiveBattleCards
    introLine = `我是${peer.displayName}的精灵卡组守护灵，来切磋一下琴技吧！`
  }

  const playerProfile = getFactionProfileView(db, userId)
  const playerDeckView = getSpiritDeckView(db, userId, catalog)
  const playerFactionMeta = GUITAR_FACTIONS[playerProfile.faction]
  const aiFactionMeta = GUITAR_FACTIONS[opponentFaction] ?? GUITAR_FACTIONS.fingerstyle

  const allPlayerInstances = instantiateBattleDeck(playerDeckView.effectiveBattleCards, 'p-card', ctx?.battleRng)
  const allAiInstances = instantiateBattleDeck(aiSourceCards, 'ai-card', ctx?.battleRng)

  const playerHand = allPlayerInstances.slice(0, STARTING_HAND)
  const playerDeck = allPlayerInstances.slice(STARTING_HAND)
  const aiHand = allAiInstances.slice(0, STARTING_HAND)
  const aiDeck = allAiInstances.slice(STARTING_HAND)

  const state = {
    turn: 1,
    activeSide: 'player',
    cardsPlayedThisTurn: 0,
    aiCardsPlayedThisTurn: 0,
    playerOwnedBattleCardIds: playerDeckView.effectiveBattleCards.filter((c) => !c.isLoaner).map((c) => c.id),
    aiInitialCardIds: aiSourceCards.filter((c) => !c.isLoaner).map((c) => c.id),
    playerHero: {
      id: userId,
      name: session.row.display_name,
      faction: playerProfile.faction,
      factionName: playerFactionMeta.name,
      hp: HERO_MAX_HP,
      maxHp: HERO_MAX_HP,
      mana: 1,
      maxMana: 1,
      heroPowerUsed: false,
      heroPowerCost: 2,
      heroPowerName: playerFactionMeta.heroPowerName,
      heroPowerDesc: playerFactionMeta.heroPowerDesc,
      expression: playerProfile.allocatedStats.expression,
      courage: playerProfile.allocatedStats.courage,
      heroPowerBonus: computeHeroPowerBonus(playerProfile.allocatedStats),
      fatigue: 0,
    },
    aiHero: {
      id: opponentId,
      name: opponentName,
      kind: opponentKind,
      faction: opponentFaction,
      factionName: aiFactionMeta.name,
      hp: HERO_MAX_HP,
      maxHp: HERO_MAX_HP,
      mana: 0,
      maxMana: 0,
      heroPowerUsed: false,
      heroPowerCost: 2,
      heroPowerName: aiFactionMeta.heroPowerName,
      heroPowerDesc: aiFactionMeta.heroPowerDesc,
      expression: opponentAllocatedStats.expression,
      courage: opponentAllocatedStats.courage,
      heroPowerBonus: computeHeroPowerBonus(opponentAllocatedStats),
      fatigue: 0,
    },
    playerHand,
    playerDeck,
    playerBoard: [],
    aiHand,
    aiDeck,
    aiBoard: [],
    battleLog: [
      `对战开启（${stakeMode === 'capture' ? '夺卡挑战模式' : `积分切磋 ${WAGER_POINTS} 分`}）！第 1 回合开始，你的法力水晶为 1/1。`,
    ],
    lastAiTurnLog: [],
    aiTaunt: introLine,
    settlement: null,
  }

  const battleId = crypto.randomUUID()
  const now = nowIso()
  db.prepare(`
    INSERT INTO spirit_battles(
      id, challenger_id, opponent_id, opponent_name, opponent_kind, stake_mode, wager_points,
      status, winner_side, points_delta, captured_card_json, state_json, model_used, created_at, updated_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, 'ongoing', NULL, 0, NULL, ?, NULL, ?, ?)
  `).run(
    battleId,
    userId,
    opponentId,
    opponentName,
    opponentKind,
    stakeMode,
    WAGER_POINTS,
    JSON.stringify(state),
    now,
    now,
  )

  const saved = db.prepare('SELECT * FROM spirit_battles WHERE id = ?').get(battleId)
  return sendJson(res, 201, { battle: publicBattleView(saved) }, NO_STORE)
}

function handleGetBattle(db, req, res, _url, params) {
  ensureSpiritBattleSchema(db)
  const session = requireUser(db, req)
  const row = db.prepare('SELECT * FROM spirit_battles WHERE id = ? AND challenger_id = ?').get(params.id, session.row.id)
  if (!row) {
    return sendJson(res, 404, { error: '对战不存在' }, NO_STORE)
  }
  return sendJson(res, 200, { battle: publicBattleView(row) }, NO_STORE)
}

async function handleBattleAction(db, req, res, _url, params, ctx) {
  ensureSpiritBattleSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const row = db.prepare('SELECT * FROM spirit_battles WHERE id = ? AND challenger_id = ?').get(params.id, userId)
  if (!row) {
    return sendJson(res, 404, { error: '对战不存在' }, NO_STORE)
  }
  if (row.status !== 'ongoing') {
    const view = publicBattleView(row)
    return sendJson(res, 409, { error: '本场对战已结束', battle: view, settlement: view.settlement }, NO_STORE)
  }

  const body = await readJson(req)
  const actionType = String(body?.type ?? '').trim()
  const state = safeParseJson(row.state_json, null)
  if (!state) {
    return sendJson(res, 500, { error: '战局状态损坏' }, NO_STORE)
  }

  let modelUsed = row.model_used ?? null

  if (actionType === 'surrender') {
    state.playerHero.hp = 0
    pushLog(state, '你选择了投降认输。')
    const finishedRow = finalizeBattleInTx(db, row, state, 'ai', modelUsed)
    const view = publicBattleView(finishedRow)
    return sendJson(res, 200, { battle: view, settlement: view.settlement }, NO_STORE)
  }

  if (actionType === 'play_card') {
    let handIndex = Number.isInteger(body?.handIndex) ? body.handIndex : -1
    if (handIndex < 0 && body?.instanceId) {
      handIndex = state.playerHand.findIndex((c) => c.instanceId === String(body.instanceId))
    }
    if (handIndex < 0 || handIndex >= state.playerHand.length) {
      return sendJson(res, 400, { error: '无效的手牌索引' }, NO_STORE)
    }
    if (state.playerBoard.length >= BOARD_LIMIT) {
      return sendJson(res, 400, { error: `战场最多容纳 ${BOARD_LIMIT} 只精灵！` }, NO_STORE)
    }
    const card = state.playerHand[handIndex]
    if (state.playerHero.mana < card.cost) {
      return sendJson(res, 400, { error: '法力水晶不足，无法召唤该精灵！' }, NO_STORE)
    }
    summonMinionFromHand(state, 'player', handIndex)
  } else if (actionType === 'attack') {
    const attackerId = String(body?.attackerInstanceId ?? body?.attackerId ?? '').trim()
    const targetId = String(body?.targetId ?? '').trim()
    if (!attackerId || !targetId) {
      return sendJson(res, 400, { error: '请指定攻击精灵与目标' }, NO_STORE)
    }
    try {
      executeAttack(state, 'player', attackerId, targetId)
    } catch (err) {
      return sendJson(res, err.status ?? 400, { error: err.message, ...(err.code ? { code: err.code } : {}) }, NO_STORE)
    }
  } else if (actionType === 'hero_power') {
    if (state.playerHero.heroPowerUsed) {
      return sendJson(res, 400, { error: '本回合已使用过英雄技能！' }, NO_STORE)
    }
    if (state.playerHero.mana < 2) {
      return sendJson(res, 400, { error: '法力水晶不足 2 点，无法释放英雄技能！' }, NO_STORE)
    }
    triggerHeroPower(state, 'player')
  } else if (actionType === 'end_turn') {
    runPhaseSkillHooks(state, 'player', 'turnEnd')
    clearTempAttack(state.playerBoard)
    if (state.aiHero.hp > 0 && state.playerHero.hp > 0) {
      const aiRes = await runAiOpponentTurn(db, userId, state, ctx)
      modelUsed = aiRes.modelUsed || modelUsed
    }
  } else {
    return sendJson(res, 400, { error: '不支持的对战指令类型' }, NO_STORE)
  }

  // 检查是否分出胜负
  if (state.aiHero.hp <= 0 || state.playerHero.hp <= 0) {
    const winnerSide = state.aiHero.hp <= 0 ? 'player' : 'ai'
    const finishedRow = finalizeBattleInTx(db, row, state, winnerSide, modelUsed)
    const view = publicBattleView(finishedRow)
    return sendJson(res, 200, { battle: view, settlement: view.settlement }, NO_STORE)
  }

  const now = nowIso()
  db.prepare('UPDATE spirit_battles SET state_json = ?, model_used = COALESCE(?, model_used), updated_at = ? WHERE id = ? AND status = ?')
    .run(JSON.stringify(state), modelUsed, now, row.id, 'ongoing')
  const updatedRow = db.prepare('SELECT * FROM spirit_battles WHERE id = ?').get(row.id)
  const view = publicBattleView(updatedRow)
  return sendJson(res, 200, { battle: view, settlement: view.settlement }, NO_STORE)
}

export const spiritBattleRoutes = [
  { method: 'GET', path: '/api/v1/spirit-cards/profile', handler: handleGetProfile },
  { method: 'PUT', path: '/api/v1/spirit-cards/profile', handler: handlePutProfile },
  { method: 'GET', path: '/api/v1/spirit-cards/deck', handler: handleGetDeck },
  { method: 'PUT', path: '/api/v1/spirit-cards/deck', handler: handlePutDeck },
  { method: 'GET', path: '/api/v1/spirit-battles/lobby', handler: handleBattleLobby },
  { method: 'POST', path: '/api/v1/spirit-battles/start', handler: handleStartBattle },
  { method: 'GET', path: '/api/v1/spirit-battles/:id', handler: handleGetBattle },
  { method: 'POST', path: '/api/v1/spirit-battles/:id/action', handler: handleBattleAction },
]
