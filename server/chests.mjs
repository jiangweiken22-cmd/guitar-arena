/**
 * P4 宝箱状态机 v2(计划 §9 宝箱系统 / §11 奖励规则 / §18 宝箱提示词模板)。
 *
 * 状态机(全部服务端持久化于 chest_v2_states;locked 为派生态 = 当天无资格,不落行):
 *   locked → ready(打卡发资格,chest_entitlements 既有逻辑,本模块只读)
 *   ready → opening → revealed → claimed
 *   动画可跳过:ready/opening 可直接 revealed 或 claimed;
 *   服务端奖励确认(claim)不可跳过:不 claim 永不入账。
 *
 * 幂等与诚实(计划 §9「幂等」):
 *   - 同一天一次资格(chest_entitlements UNIQUE(user_id, date) 既有,不动);
 *   - 资格只领一次:claim 成功后同步 chest_entitlements(status='opened'),旧端点(open/claim/daily)与 v2 互相识别;
 *     旧流程已领的宝箱首次进入 v2 时收编(adopted_from='v1-open'/'v1-claim'),绝不重复发奖;
 *   - 重复点击/刷新/网络重试:路由层 runIdempotent 同键重放;换键重复操作按状态机返回当前结果,不重随机、不重复加积分;
 *   - reveal 只定奖落库不入账;claim 才写 point_ledger / inventory / 卡牌,全部同一事务(路由层 runIdempotent 包裹);
 *   - 道具重复(claim 时已被拥有)折 CHEST_DUPLICATE_POINTS 积分补偿;彩蛋重复折 CHEST_V2_EGG_DUPLICATE_POINTS。
 *
 * 卡牌契约(卡牌 agent 波次已交付 server/collection.mjs,注释「供宝箱 v2 调用的函数契约,勿改签名」):
 *   pickCardForGrant(db, userId, candidates, randomInt) → cardSpec | null
 *     优先返回未拥有候选;全部已拥有时从全集抽(交给 grantCard 走重复转积分);
 *   grantCard(db, userId, cardSpec, idempotencyKey) → { granted, replayed, duplicate, card, pointsCompensation, points }
 *     cardSpec = { sourceId*, type*, title*, rarity?, ... }(* 必填,缺失抛 CARD_SPEC_INVALID);
 *   - 同步返回、SAVEPOINT 可嵌套进本模块 claim 的 runIdempotent 事务(claim 回滚则发卡也回滚);
 *   - 重复卡牌由其内部自动转积分写流水(type='collection-duplicate'),本模块不再重复补偿;
 *   - idempotencyKey 维度内重复调用返回同一结果(本模块键固定为 `chest-v2-card:<userId>:<date>`,含 userId——collection_grants 键全局唯一,跨用户同日不撞键)。
 *   卡牌模块未加载成功时 routes-rewards.mjs 的 loadCardDeck 返回 null:
 *   宝箱不抽卡(reward.card = null);若 reveal 时有卡而 claim 时模块消失,诚实记 outcome.cardStatus='unavailable',不伪造已发。
 *
 * 素材规格(计划 §9 动画状态 + §18 宝箱模板):关闭/摇晃/开缝/完全打开/奖励出现五状态,
 * kind='chest'、variant='chest-<state>'、走统一生成队列(KimiImageProvider 位图路径,
 * webp 透明,1024×1024,对齐 world-plan.mjs ASSET_SPECS.chest);
 * 无 Key/未生成完成时素材状态 honest(missing/queued/generating/failed),前端静态位图降级,绝不伪造 ready。
 * 队列按 kind 路由位图格式(generation.mjs formatSpecFor):chest → webp 透明,与本模块规格一致。
 *
 * 角色快照:reveal/claim 时对当前主角写 character_snapshots(只读调用 characters.mjs 的快照函数),
 * 供宝箱奖励反馈的角色反应台词使用;无花名册账号(异常/旧数据账号;ken 现已自动获得 legacy 花名册)快照为 null,不阻塞领奖。
 */

import crypto from 'node:crypto'
import { getRoster, writeCharacterSnapshot } from './characters.mjs'
import { nowIso } from './db.mjs'
import { enqueueGeneration } from './generation.mjs'
import { hashString } from './world-plan.mjs'
import { ensureCollectionSchema, grantCard } from './collection.mjs'
import { getSpiritCatalog, rollSpiritCard, SPIRIT_DUPLICATE_POINTS } from './spirit-catalog.mjs'

export function grantChestSpirit(db, userId, date, randomInt = crypto.randomInt) {
  ensureCollectionSchema(db)
  const key = `chest-spirit:${userId}:${date}`
  const saved = db.prepare('SELECT result_json FROM collection_grants WHERE idempotency_key = ? AND user_id = ?').get(key, userId)
  const catalog = getSpiritCatalog()
  const prior = saved ? JSON.parse(saved.result_json) : null
  const card = (prior ? catalog.cards.find((entry) => `spirit:${entry.id}` === prior.card?.sourceId) : null) ?? rollSpiritCard(catalog, randomInt)
  const result = prior ?? grantCard(db, userId, {
    sourceId: `spirit:${card.id}`, type: 'character', sourceVersion: catalog.version,
    title: card.title, rarity: card.rarity, imageAssetPath: card.portrait ?? card.artPath,
    description: `${card.faction} · ${card.abilityText}\n${card.flavorText}`,
    duplicatePoints: SPIRIT_DUPLICATE_POINTS[card.rarity],
  }, key)
  const ownedCount = db.prepare("SELECT COUNT(*) AS n FROM collection_cards WHERE user_id = ? AND source_id LIKE 'spirit:%'").get(userId).n
  const totalPointsNow = db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
  return {
    card: { ...card, ...result.card, spirit: card },
    duplicate: Boolean(result.duplicate),
    pointsCompensation: result.pointsCompensation,
    points: totalPointsNow,
    isNew: !result.duplicate,
    duplicatePoints: result.pointsCompensation,
    ownedCount,
    totalCount: catalog.cards.length,
  }
}

/** 结构化错误:code ∈ CHEST_STATE_ILLEGAL / CHEST_NOT_FOUND / CHEST_DEPS_MISSING / CHEST_CARD_CONTRACT / CHEST_ASSET_STATE_UNKNOWN。 */
export class ChestV2Error extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ChestV2Error'
    this.code = code
  }
}

/* ── 状态机定义(计划 §9 ChestState) ── */

export const CHEST_V2_STATES = [
  'locked', 'ready', 'opening', 'revealed', 'claimed',
]

/**
 * 合法迁移表(同态重入不算迁移,由幂等返回处理):
 * - ready/opening 可直跳 revealed/claimed —— 摇晃与开盖动画可跳过,服务端确认不可跳过;
 */
export const CHEST_V2_TRANSITIONS = {
  locked: ['ready'],
  ready: ['opening', 'revealed', 'claimed'],
  opening: ['revealed', 'claimed'],
  revealed: ['claimed'],
  claimed: [],
}

export function canChestTransition(from, to) {
  return (CHEST_V2_TRANSITIONS[from] ?? []).includes(to)
}

/* ── 彩蛋奖池(奇奇制造;id 以 egg- 开头,自动获得 catalog.mjs 的 atmosphere 槽位规则) ── */

export const CHEST_V2_EGG_POOL = [
  { id: 'egg-golden', name: '金色音符彩蛋' },
  { id: 'egg-qiqi-pick', name: '奇奇的拨片彩蛋' },
  { id: 'egg-star-string', name: '星星琴弦彩蛋' },
]
/** 彩蛋独立掉率(每次定奖额外摇一次,与主奖互不影响)。 */
export const CHEST_V2_EGG_CHANCE = 10
/** 彩蛋重复/耗尽时的积分补偿。 */
export const CHEST_V2_EGG_DUPLICATE_POINTS = 15

// ponytail: retire the comic-only card pool; existing primary rewards and eggs remain sufficient.
export const CHEST_V2_CARD_POOL = Object.freeze([])

/* ── 五状态素材规格(计划 §9 动画状态 + §18 宝箱模板) ── */

export const CHEST_ASSET_STATES = ['closed', 'shaking', 'ajar', 'open', 'reward-reveal']
export const CHEST_ASSET_GENERATION_VERSION = 'v1'

const CHEST_ASSET_STATE_DESCRIPTIONS = {
  closed: '宝箱完全关闭，盖子紧闭，静静等待',
  shaking: '宝箱轻微摇晃，盖子仍闭合，周围有细小的星星和音符轻轻跳动',
  ajar: '宝箱盖子打开一条缝，缝隙里透出柔和温暖的金色光芒',
  open: '宝箱完全打开，盖子掀起，箱内星光四溢',
  'reward-reveal': '宝箱完全打开，奖励从箱中飘出：闪亮星星、吉他拨片和音符围绕宝箱轻轻旋转',
}

/** 计划 §18 宝箱模板(逐状态一张,无文字;中文标签由前端叠加,不交给生图模型)。 */
export function buildChestAssetPrompt(state) {
  const description = CHEST_ASSET_STATE_DESCRIPTIONS[state]
  if (!description) throw new ChestV2Error('CHEST_ASSET_STATE_UNKNOWN', `未知的宝箱素材状态 ${String(state)}`)
  return [
    '生成原创吉他冒险宝箱素材。',
    '一个圆润可爱的音乐宝箱，木质和浅色彩绘装饰，',
    '表面有吉他拨片、音符和星星形状装饰。',
    `本张为五个状态中的「${state}」:${description}。`,
    '不生成文字、数字、Logo、水印。',
    '明亮浅色、柔和发光、儿童友好、绘本游戏奖励风。',
    '原创角色、原创世界，不得复制任何动画片、游戏、品牌或影视角色。',
  ].join('\n')
}

/**
 * 五状态素材任务规格(对齐 kimi-image.mjs 的任务元数据契约):
 * userId/worldId/generationVersion/kind/variant/idempotencyKey + prompt + 1024×1024 webp 透明位图
 * (format/transparent 与 world-plan.mjs ASSET_SPECS.chest 一致;生成队列消费时按 kind 再推导一次,两处口径相同)。
 * kind 恒为 'chest';无 Key 时队列诚实失败,素材视图保持非 ready,前端静态位图降级。
 */
export function chestAssetTaskSpecs(db, userId) {
  const world = db.prepare('SELECT world_id FROM world_profiles WHERE user_id = ?').get(userId)
  const worldId = world?.world_id ?? 'default'
  return CHEST_ASSET_STATES.map((state) => ({
    task: {
      userId,
      worldId,
      generationVersion: CHEST_ASSET_GENERATION_VERSION,
      kind: 'chest',
      variant: `chest-${state}`,
      idempotencyKey: `chest-asset:${userId}:${state}:${CHEST_ASSET_GENERATION_VERSION}`,
    },
    prompt: buildChestAssetPrompt(state),
    width: 1024,
    height: 1024,
    format: 'webp',
    transparent: true,
  }))
}

/**
 * 幂等入队五状态素材(generated_assets UNIQUE 兜底;重复调用不重复建行)。
 * 额度等失败按状态跳过并计数,绝不阻塞宝箱主流程;素材视图会诚实反映缺失。
 */
export function ensureChestAssets(db, userId) {
  const result = { created: 0, existing: 0, failed: 0 }
  for (const spec of chestAssetTaskSpecs(db, userId)) {
    try {
      const { created } = enqueueGeneration(db, {
        userId,
        worldId: spec.task.worldId,
        kind: spec.task.kind,
        variant: spec.task.variant,
        generationVersion: spec.task.generationVersion,
        promptHash: hashString(spec.prompt),
      })
      if (created) result.created += 1
      else result.existing += 1
    } catch {
      result.failed += 1
    }
  }
  return result
}

/* ── 表(本模块自有,幂等创建;不动 db.mjs 中央 schema) ── */

export function ensureChestV2Tables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chest_v2_states(
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      state TEXT NOT NULL,
      reward_json TEXT,
      character_snapshot_json TEXT,
      adopted_from TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      opened_at TEXT,
      revealed_at TEXT,
      claimed_at TEXT,
      UNIQUE(user_id, date)
    );
    CREATE INDEX IF NOT EXISTS idx_chest_v2_states_user ON chest_v2_states(user_id);
  `)
}

/* ── 内部助手 ── */

function rowId(userId, date) {
  return `${userId}|${date}`
}

function getRow(db, userId, date) {
  return db.prepare('SELECT * FROM chest_v2_states WHERE user_id = ? AND date = ?').get(userId, date) ?? null
}

function createRow(db, userId, date, state, now) {
  db.prepare(`INSERT OR IGNORE INTO chest_v2_states(id, user_id, date, state, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, ?)`).run(rowId(userId, date), userId, date, state, now, now)
  return getRow(db, userId, date)
}

function totalPoints(db, userId) {
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
}

function ownedItemIds(db, userId) {
  return db.prepare('SELECT item_id FROM inventory WHERE user_id = ?').all(userId).map((row) => row.item_id)
}

function insertLedger(db, userId, amount, referenceId, now) {
  db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'chest', amount, referenceId, now)
}

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

/** 当前主角快照(计划 §3 内容快照):只读调用 characters.mjs 快照函数;无花名册/无主角 → null,不阻塞领奖。 */
function snapshotProtagonist(db, userId) {
  try {
    const roster = getRoster(db, userId)
    const protagonistId = roster?.activeProtagonistId
    if (!protagonistId) return null
    const character = db.prepare('SELECT * FROM user_characters WHERE id = ? AND user_id = ?').get(protagonistId, userId)
    if (!character) return null
    writeCharacterSnapshot(db, userId, character, 'protagonist')
    const snap = db.prepare('SELECT * FROM character_snapshots WHERE user_id = ? AND character_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(userId, protagonistId)
    return snap
      ? { characterId: snap.character_id, characterVersion: snap.character_version, name: snap.name, role: snap.role, assetUrl: snap.asset_url }
      : null
  } catch {
    return null
  }
}

/* ── 奖励结构(计划 §11:积分 + 道具 + 卡牌 + 彩蛋) ── */

/**
 * 纯函数:摇一次宝箱 v2 奖励(注入随机源可定档,测试同源)。
 * options:
 * - rollPrimary:主奖随机(必填,生产环境传 routes-rewards.mjs 的 rollChestReward;道具档只从未拥有抽,全拥有自动折积分);
 * - pool:主奖奖池(配置中心有效值);
 * - cardAvailable:卡牌模块已接入才抽卡(honest,未接入不伪造);
 * - ownedItemIds/ownedEggIds:用于彩蛋去重;
 * - randomInt:默认 crypto.randomInt。
 * 返回 { primary, egg, card }(bundle 三段,由 bundleFromParts 成形)。
 */
export function rollChestRewardV2(options = {}) {
  const {
    ownedItemIds: ownedItems = [],
    ownedEggIds: ownedEggs = [],
    randomInt = crypto.randomInt,
    pool,
    rollPrimary,
    cardAvailable = false,
  } = options
  if (typeof rollPrimary !== 'function') throw new ChestV2Error('CHEST_DEPS_MISSING', '宝箱 v2 缺少主奖随机依赖 rollChestReward')
  const primary = rollPrimary(ownedItems, randomInt, pool)

  let egg = null
  if (randomInt(0, 100) < CHEST_V2_EGG_CHANCE) {
    const unowned = CHEST_V2_EGG_POOL.filter((candidate) => !ownedEggs.includes(candidate.id))
    if (unowned.length > 0) {
      const picked = unowned[randomInt(0, unowned.length)]
      egg = { eggId: picked.id, name: picked.name }
    } else {
      egg = { exhausted: true, compensationPoints: CHEST_V2_EGG_DUPLICATE_POINTS }
    }
  }

  let card = null
  if (cardAvailable) {
    const roll = randomInt(0, 100)
    const rarity = roll < 70 ? 'common' : roll < 95 ? 'rare' : 'special'
    card = { rarity }
  }
  return { primary, egg, card }
}

function bundleFromParts({ primary, egg, card, awardedAt }) {
  return {
    source: '每日宝箱',
    version: 2,
    awardedAt,
    points: primary.kind === 'points' ? { amount: primary.amount, tier: primary.tier } : null,
    item: primary.kind === 'item' ? { itemId: primary.itemId, name: primary.name, tier: primary.tier } : null,
    egg,
    card,
  }
}

function rollBundle(db, userId, date, deps, awardedAt) {
  const owned = ownedItemIds(db, userId)
  const randomInt = deps.randomInt ?? crypto.randomInt
  const { primary, egg, card } = rollChestRewardV2({
    ownedItemIds: owned,
    ownedEggIds: owned.filter((id) => id.startsWith('egg-')),
    randomInt,
    pool: deps.chestPool,
    rollPrimary: deps.rollChestReward,
    cardAvailable: CHEST_V2_CARD_POOL.length > 0 && typeof deps.grantCard === 'function',
  })
  /* 卡牌契约(见文件头):稀有度定档后由 pickCardForGrant 在该档候选里挑卡
     (优先未拥有;全拥有时从全集抽,交给 grantCard 折积分);未提供挑选器时取该档首个候选兜底。 */
  let cardWithSpec = null
  if (card) {
    const candidates = CHEST_V2_CARD_POOL.filter((entry) => entry.rarity === card.rarity)
    const poolForPick = candidates.length > 0 ? candidates : CHEST_V2_CARD_POOL
    const spec = typeof deps.pickCardForGrant === 'function'
      ? deps.pickCardForGrant(db, userId, poolForPick, randomInt)
      : poolForPick[0] ?? null
    if (spec) cardWithSpec = { rarity: card.rarity, spec }
  }
  return bundleFromParts({ primary, egg, card: cardWithSpec, awardedAt })
}

/* ── 旧流程收编(资格只领一次:旧 open / 旧日期种子 claim 已领的宝箱,v2 不再发) ── */

function compatBundleFromV1(reward) {
  return {
    ...(reward?.spiritDrop ? { spiritDrop: reward.spiritDrop } : {}),
    source: reward?.source ?? '每日宝箱',
    version: 1,
    awardedAt: reward?.awardedAt ?? null,
    points: reward?.kind === 'points' ? { amount: reward.amount ?? 0, tier: reward.tier ?? 'legacy' } : null,
    item: reward?.kind === 'item' ? { itemId: reward.itemId, name: reward.name, tier: reward.tier ?? 'legacy' } : null,
    egg: null,
    card: null,
    adoptedFromV1: true,
  }
}

function materializeAdopted(db, userId, date, bundle, adoptedFrom, claimedAt, now) {
  db.prepare(`INSERT OR IGNORE INTO chest_v2_states(
      id, user_id, date, state, reward_json, adopted_from, created_at, updated_at, opened_at, claimed_at
    ) VALUES(?, ?, ?, 'claimed', ?, ?, ?, ?, ?, ?)`)
    .run(rowId(userId, date), userId, date, bundle ? JSON.stringify(bundle) : null, adoptedFrom, now, now, claimedAt, claimedAt)
  writeAudit(db, userId, 'chest.adopt-legacy', userId, { date, adoptedFrom })
  return getRow(db, userId, date)
}

function adoptLegacyIfNeeded(db, userId, date, entitlement) {
  const now = nowIso()
  // 旧版 open(服务端随机)已开:资格行已 opened,直接收编
  if (entitlement.status === 'opened') {
    const reward = entitlement.reward_json ? JSON.parse(entitlement.reward_json) : null
    return materializeAdopted(db, userId, date, reward ? compatBundleFromV1(reward) : null, 'v1-open', entitlement.opened_at ?? now, now)
  }
  // 旧版日期种子 claim(保留兼容,不再用于新流程):资格未 opened 但 'chest:<date>' 流水已存在 → 同样收编
  const legacy = db.prepare("SELECT amount, created_at FROM point_ledger WHERE user_id = ? AND type = 'chest' AND reference_id = ?")
    .get(userId, `chest:${date}`)
  if (legacy) {
    const compat = { kind: 'points', tier: 'legacy', name: '星星积分', amount: legacy.amount, quantity: legacy.amount, source: '每日宝箱', awardedAt: legacy.created_at }
    db.prepare("UPDATE chest_entitlements SET status = 'opened', reward_json = ?, opened_at = COALESCE(opened_at, ?) WHERE id = ?")
      .run(JSON.stringify(compat), now, entitlement.id)
    return materializeAdopted(db, userId, date, compatBundleFromV1(compat), 'v1-claim', legacy.created_at ?? now, now)
  }
  return null
}

/* ── 视图(派生 locked/ready;GET 只读,绝不落写) ── */

function assetStatusView(row) {
  if (!row) return { status: 'missing' }
  const map = { queued: 'queued', pending: 'queued', running: 'generating', succeeded: 'ready', failed: 'failed', cancelled: 'failed' }
  return {
    status: map[row.status] ?? row.status,
    ...(row.asset_path ? { assetPath: `/media/${row.asset_path}` } : {}),
    ...(row.fallback_path ? { fallbackPath: `/media/${row.fallback_path}` } : {}),
    ...(row.error_code ? { errorCode: row.error_code } : {}),
  }
}

/** 五状态素材视图:状态如实来自 generated_assets,无行即 missing(前端 CSS 降级),绝不伪造 ready。 */
export function chestAssetsView(db, userId) {
  const rows = db.prepare("SELECT variant, status, asset_path, fallback_path, error_code FROM generated_assets WHERE user_id = ? AND kind = 'chest'").all(userId)
  const byState = new Map(
    rows.filter((row) => row.variant.startsWith('chest-')).map((row) => [row.variant.slice('chest-'.length), row]),
  )
  return CHEST_ASSET_STATES.map((state) => ({ state, ...assetStatusView(byState.get(state) ?? null) }))
}

export function chestV2View(db, userId, date) {
  ensureChestV2Tables(db)
  const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date) ?? null
  const row = getRow(db, userId, date)
  let state
  let reward = null
  let adoptedFrom = row?.adopted_from ?? undefined
  if (row) {
    state = row.state
    reward = row.reward_json ? JSON.parse(row.reward_json) : null
  } else if (!entitlement) {
    state = 'locked'
  } else if (entitlement.status === 'opened') {
    // 旧 open 已领但尚未收编:GET 只读派生为 claimed,不写库
    state = 'claimed'
    adoptedFrom = adoptedFrom ?? 'v1-open'
    reward = entitlement.reward_json ? compatBundleFromV1(JSON.parse(entitlement.reward_json)) : null
  } else {
    state = 'ready'
  }
  return {
    date,
    state,
    reward,
    ...(reward?.spiritDrop ? { spiritDrop: reward.spiritDrop } : {}),
    characterSnapshot: row?.character_snapshot_json ? JSON.parse(row.character_snapshot_json) : null,
    assets: chestAssetsView(db, userId),
    openedAt: row?.opened_at ?? entitlement?.opened_at ?? null,
    revealedAt: row?.revealed_at ?? null,
    claimedAt: row?.claimed_at ?? null,
    ...(adoptedFrom ? { adoptedFrom } : {}),
  }
}

/* ── 迁移动作(均在路由层 runIdempotent 事务内调用) ── */

function loadMutableChest(db, userId, date) {
  ensureChestV2Tables(db)
  const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date) ?? null
  return { entitlement, row: entitlement ? getRow(db, userId, date) : null }
}

/** ready → opening:用户点开宝箱,摇晃动画开始;素材任务在此幂等入队。重复进入返回当前状态。 */
export function beginOpenChestV2(db, userId, date) {
  const { entitlement, row: existing } = loadMutableChest(db, userId, date)
  if (!entitlement) return { status: 409, body: { error: '这一天还没有宝箱，先完成打卡吧', state: 'locked' } }
  const row = existing ?? adoptLegacyIfNeeded(db, userId, date, entitlement)
  if (row) {
    if (row.adopted_from) return { status: 200, body: { ...chestV2View(db, userId, date), alreadyClaimed: true } }
    if (row.state === 'opening') return { status: 200, body: { ...chestV2View(db, userId, date), alreadyOpening: true } }
    // revealed/claimed:客户端状态滞后,诚实返回当前
    return { status: 200, body: { ...chestV2View(db, userId, date), alreadyAdvanced: true } }
  }
  const now = nowIso()
  createRow(db, userId, date, 'opening', now)
  db.prepare('UPDATE chest_v2_states SET opened_at = ?, updated_at = ? WHERE id = ?').run(now, now, rowId(userId, date))
  const assets = ensureChestAssets(db, userId)
  writeAudit(db, userId, 'chest.begin-open', userId, { date, assets })
  return { status: 201, body: chestV2View(db, userId, date) }
}

/**
 * ready|opening → revealed:服务端定奖并落库(不入账!)。
 * 换键重复/断网恢复返回已保存的同一奖励,不重新随机;claimed 之后调用诚实返回当前结果。
 * deps: { rollChestReward, chestPool, grantCard?, randomInt? }(注入由路由完成,便于测试定档)。
 */
export function revealChestV2(db, userId, date, deps = {}) {
  const { entitlement, row: existing } = loadMutableChest(db, userId, date)
  if (!entitlement) return { status: 409, body: { error: '这一天还没有宝箱，先完成打卡吧', state: 'locked' } }
  const row = existing ?? adoptLegacyIfNeeded(db, userId, date, entitlement)
  if (row) {
    if (row.adopted_from) return { status: 200, body: { ...chestV2View(db, userId, date), alreadyClaimed: true } }
    if (row.state === 'revealed') return { status: 200, body: { ...chestV2View(db, userId, date), alreadyRevealed: true } }
    if (row.state !== 'opening') return { status: 200, body: { ...chestV2View(db, userId, date), alreadyClaimed: true } }
  }
  const fromState = row?.state ?? 'ready'
  if (!canChestTransition(fromState, 'revealed')) {
    return { status: 409, body: { error: '宝箱还没准备好，稍后再试试吧', state: fromState } }
  }
  const now = nowIso()
  const bundle = rollBundle(db, userId, date, deps, now)
  const snapshot = snapshotProtagonist(db, userId)
  const target = row ?? createRow(db, userId, date, 'ready', now)
  db.prepare(`UPDATE chest_v2_states
    SET state = 'revealed', reward_json = ?, character_snapshot_json = ?,
        opened_at = COALESCE(opened_at, ?), revealed_at = ?, updated_at = ?
    WHERE id = ?`)
    .run(JSON.stringify(bundle), JSON.stringify(snapshot), now, now, now, target.id)
  ensureChestAssets(db, userId)
  writeAudit(db, userId, 'chest.reveal', userId, {
    date,
    reward: { points: bundle.points?.amount ?? null, item: bundle.item?.itemId ?? null, egg: bundle.egg?.eggId ?? null, card: bundle.card?.rarity ?? null },
  })
  return { status: 201, body: chestV2View(db, userId, date) }
}

/** 主奖入账:reference 'chest:<date>' 与旧 open 同口径;道具/彩蛋重复折积分补偿。 */
function executeClaim(db, userId, date, bundle, deps, now) {
  let credited = 0
  const primaryAmount = bundle.points?.amount ?? 0
  insertLedger(db, userId, primaryAmount, `chest:${date}`, now)
  credited += primaryAmount

  let itemGranted = false
  let itemDuplicatePoints = 0
  if (bundle.item?.itemId) {
    const acquired = db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, bundle.item.itemId, now)
    if (acquired.changes > 0) {
      itemGranted = true
    } else {
      // 计划 §9:道具重复时转化为积分补偿(reveal 与 claim 之间被买走/开出也覆盖)
      itemDuplicatePoints = deps.duplicatePoints ?? 30
      insertLedger(db, userId, itemDuplicatePoints, `chest-v2-item-dup:${date}`, now)
      credited += itemDuplicatePoints
    }
  }

  let eggGranted = false
  let eggDuplicatePoints = 0
  if (bundle.egg?.eggId) {
    const acquired = db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, bundle.egg.eggId, now)
    if (acquired.changes > 0) {
      eggGranted = true
    } else {
      eggDuplicatePoints = CHEST_V2_EGG_DUPLICATE_POINTS
      insertLedger(db, userId, eggDuplicatePoints, `chest-v2-egg-dup:${date}`, now)
      credited += eggDuplicatePoints
    }
  } else if (bundle.egg?.exhausted) {
    eggDuplicatePoints = bundle.egg.compensationPoints ?? CHEST_V2_EGG_DUPLICATE_POINTS
    insertLedger(db, userId, eggDuplicatePoints, `chest-v2-egg-dup:${date}`, now)
    credited += eggDuplicatePoints
  }

  /* 卡牌契约见文件头:grantCard 同步、SAVEPOINT 可嵌套、重复自动转积分(其内部写流水),本模块不再重复补偿 */
  let cardStatus = 'absent'
  let cardGranted = false
  let cardDuplicate = false
  let cardCompensationPoints = 0
  if (bundle.card?.spec) {
    if (bundle.card.spec.type === 'comic') {
      // A pre-retirement reveal may still be claimed; do not grant its retired card.
      cardStatus = 'retired'
    } else if (typeof deps.grantCard === 'function') {
      /* 幂等键必须含 userId:collection_grants.idempotency_key 是全局主键,跨用户同键
         会抛 CARD_KEY_CONFLICT(409)——不含 userId 时同日第二个 claim 的用户整体 409 */
      const granted = deps.grantCard(db, userId, bundle.card.spec, `chest-v2-card:${userId}:${date}`)
      if (granted && typeof granted.then === 'function') {
        throw new ChestV2Error('CHEST_CARD_CONTRACT', 'grantCard 必须同步返回（与宝箱 claim 同一事务）')
      }
      cardDuplicate = granted?.duplicate === true || granted?.granted === false
      cardGranted = !cardDuplicate
      cardCompensationPoints = Number(granted?.pointsCompensation ?? granted?.compensationPoints ?? 0) || 0
      credited += cardCompensationPoints
      cardStatus = cardDuplicate ? 'duplicate' : 'granted'
    } else {
      // 发卡模块在 reveal 与 claim 之间消失(极端窗口):诚实记 unavailable,不伪造已发
      cardStatus = 'unavailable'
    }
  }

  return {
    claimedAt: now,
    pointsCredited: credited,
    itemGranted,
    itemDuplicatePoints,
    eggGranted,
    eggDuplicatePoints,
    cardStatus,
    cardGranted,
    cardDuplicate,
    cardCompensationPoints,
  }
}

/** v2 bundle → 旧资格行兼容奖励(旧端点 open/daily 已开视图的口径)。 */
function compatRewardFromBundle(bundle, outcome, fallbackAt) {
  const awardedAt = bundle.awardedAt ?? fallbackAt
  if (bundle.item?.itemId) {
    return { kind: 'item', tier: bundle.item.tier ?? 'v2', itemId: bundle.item.itemId, name: bundle.item.name, quantity: 1, source: '每日宝箱', awardedAt, v2: true }
  }
  const amount = bundle.points?.amount ?? outcome.pointsCredited ?? 0
  return { kind: 'points', tier: bundle.points?.tier ?? 'v2', name: '星星积分', amount, quantity: amount, source: '每日宝箱', awardedAt, v2: true }
}

/**
 * ready|opening|revealed → claimed:服务端奖励确认(不可跳过),积分/道具/彩蛋/卡牌同一事务入账。
 * 动画可跳过:未 reveal 时在此定奖;重复 claim(换键)返回 alreadyClaimed,不重复加积分。
 * 成功后同步 chest_entitlements(status='opened'),旧端点同样识别已领。
 */
export function claimChestV2(db, userId, date, deps = {}) {
  const { entitlement, row: existing } = loadMutableChest(db, userId, date)
  if (!entitlement) return { status: 409, body: { error: '这一天还没有宝箱，先完成打卡吧', state: 'locked' } }
  const legacyClaimed = db.prepare("SELECT 1 FROM point_ledger WHERE user_id = ? AND type = 'chest' AND reference_id = ?").get(userId, `chest:${date}`)
  if (existing && existing.state !== 'claimed' && (entitlement.status === 'opened' || legacyClaimed)) {
    db.prepare('DELETE FROM chest_v2_states WHERE id = ?').run(existing.id)
    adoptLegacyIfNeeded(db, userId, date, entitlement)
    return { status: 200, body: { ...chestV2View(db, userId, date), alreadyClaimed: true, points: totalPoints(db, userId) } }
  }
  const row = existing ?? adoptLegacyIfNeeded(db, userId, date, entitlement)
  if (row) {
    if (row.adopted_from || row.state === 'claimed') {
      const view = chestV2View(db, userId, date)
      return { status: 200, body: { ...view, ...(view.reward?.spiritDrop ? { spiritDrop: view.reward.spiritDrop } : {}), alreadyClaimed: true, points: totalPoints(db, userId) } }
    }
  }
  const fromState = row?.state ?? 'ready'
  if (!canChestTransition(fromState, 'claimed')) {
    return { status: 409, body: { error: '宝箱还没准备好，稍后再试试吧', state: fromState } }
  }
  const now = nowIso()
  // 已 revealed 用落库的同一奖励,绝不重随机;未 revealed(跳过动画)此刻定奖
  const bundle = row?.reward_json ? JSON.parse(row.reward_json) : rollBundle(db, userId, date, deps, now)
  const snapshot = row?.character_snapshot_json ? JSON.parse(row.character_snapshot_json) : snapshotProtagonist(db, userId)
  const outcome = executeClaim(db, userId, date, bundle, deps, now)
  const spiritDrop = grantChestSpirit(db, userId, date, deps.randomInt)
  const storedReward = { ...bundle, outcome, spiritDrop }
  const target = row ?? createRow(db, userId, date, 'ready', now)
  db.prepare(`UPDATE chest_v2_states
    SET state = 'claimed', reward_json = ?, character_snapshot_json = ?,
        opened_at = COALESCE(opened_at, ?), revealed_at = COALESCE(revealed_at, ?), claimed_at = ?, updated_at = ?
    WHERE id = ?`)
    .run(JSON.stringify(storedReward), JSON.stringify(snapshot), now, now, now, now, target.id)
  // 同步旧资格行:旧 open/daily/claim 端点口径一致,资格只领一次
  db.prepare("UPDATE chest_entitlements SET status = 'opened', reward_json = ?, opened_at = COALESCE(opened_at, ?) WHERE id = ?")
    .run(JSON.stringify({ ...compatRewardFromBundle(bundle, outcome, now), spiritDrop }), now, entitlement.id)
  ensureChestAssets(db, userId)
  writeAudit(db, userId, 'chest.claim', userId, {
    date,
    outcome: { pointsCredited: outcome.pointsCredited, itemGranted: outcome.itemGranted, eggGranted: outcome.eggGranted, cardStatus: outcome.cardStatus },
  })
  return { status: 201, body: { ...chestV2View(db, userId, date), points: totalPoints(db, userId) } }
}
