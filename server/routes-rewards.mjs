/**
 * 14.5 宝箱和奖励端点。
 * 事务化(规格 14.8 + P5「积分事务」):宝箱/购买/兑换 = 业务记录 + point_ledger + inventory/redemption
 * + audit log + sync_mutations(runIdempotent),同一事务,任一步失败整体回滚;
 * point_ledger 的 UNIQUE(user_id, type, reference_id) 让扣分/领奖天然幂等。
 *
 * P5 新版每日宝箱:
 * - 打卡只创建资格(chest_entitlements, status='earned'),不自动开箱;
 * - GET  /chests/daily      今日资格(含 status/reward) + 最近一个未打开资格(关弹窗后可在奖励页重新打开);
 * - POST /chests/daily/open 服务端 crypto 加权随机出奖并保存 reward_json,重复打开返回同一结果;
 *   积分类写 point_ledger(reference 'chest:<date>' 防重),道具类写 inventory,已拥有折 30 积分补偿。
 * 旧的 /chests/daily/claim(日期种子确定性出奖)保留兼容,不再用于新流程。
 */

import crypto from 'node:crypto'
import {
  APPEARANCE_SLOTS, appearanceItemById, appearanceSlotOf, CHEST_EMOJI_ITEMS, dailyChestRewardFor,
  giftById, itemById, normalizeAppearanceId, normalizeCatalogItemId, SHOP_ITEMS, slotForItem, STAGE_SLOT_Z_INDEX,
} from './catalog.mjs'
import { beginOpenChestV2, chestV2View, claimChestV2, revealChestV2, grantChestSpirit } from './chests.mjs'
import { resolveGiftItem, resolveShopItem } from './content.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { verifyPassword } from './auth.mjs'
import { inTransaction, requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { MINIMAX_IMAGE_DEFAULT_MODEL } from './minimax-image.mjs'
import { localDateInZone, resolveTimezone } from './routes-practice.mjs'
import { ensureCustomSkinSuite, ensureDefaultCharacters, getRoster } from './characters.mjs'
import { assetIdempotencyKey, hashString } from './world-plan.mjs'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** P5 宝箱:道具已拥有时的积分补偿。 */
export const CHEST_DUPLICATE_POINTS = 30

const CHEST_SKIN_CANDIDATES = SHOP_ITEMS.filter((item) => item.kind === 'skin')

function queuedMinimaxModel(db) {
  try { return String(getEffectiveValue(db, 'minimax.imageModel') || MINIMAX_IMAGE_DEFAULT_MODEL) } catch { return MINIMAX_IMAGE_DEFAULT_MODEL }
}

/**
 * P5 每日宝箱奖池(运行时形态):权重 + 候选清单。
 * 10-20 积分(常见) / 25-40 积分(较少) / 66 积分(稀有) / 未拥有皮肤 / 角色表情类虚拟道具。
 * P3 起配置形态(rewards.chestPool)由配置中心下发,本常量为代码默认值。
 */
export const CHEST_POOL = [
  { tier: 'points-small', kind: 'points', weight: 45, min: 10, max: 20 },
  { tier: 'points-mid', kind: 'points', weight: 25, min: 25, max: 40 },
  { tier: 'points-rare', kind: 'points', weight: 10, min: 66, max: 66 },
  { tier: 'skin', kind: 'item', weight: 12, candidates: CHEST_SKIN_CANDIDATES },
  { tier: 'emoji', kind: 'item', weight: 8, candidates: CHEST_EMOJI_ITEMS },
]

/* 配置形态 item 标识 → 运行时候选来源(新增来源需在 config-center.validateChestPool 同步登记) */
const CHEST_CANDIDATE_SOURCES = {
  skin: () => CHEST_SKIN_CANDIDATES,
  /* legacy config alias; normalized before it reaches public responses */
  sticker: () => CHEST_SKIN_CANDIDATES,
  emoji: () => CHEST_EMOJI_ITEMS,
}

/** 配置中心奖池 → 运行时形态;来源标识未知/形态损坏时回退代码默认,绝不让开箱崩掉。 */
export function resolveChestPool(configured) {
  try {
    if (!Array.isArray(configured) || configured.length === 0) return CHEST_POOL
    return configured.map((tier) => {
      if (tier.kind !== 'item') return tier
      const item = tier.item === 'sticker' ? 'skin' : tier.item
      const normalizedTier = tier.tier === 'sticker' ? 'skin' : tier.tier
      return { ...tier, tier: normalizedTier, item, candidates: CHEST_CANDIDATE_SOURCES[item]?.() ?? CHEST_SKIN_CANDIDATES }
    })
  } catch {
    return CHEST_POOL
  }
}

/** 当前生效奖池(P3:env 强制 → 后台已发布 → 代码默认)。 */
export function getChestPool(db) {
  try {
    return resolveChestPool(getEffectiveValue(db, 'rewards.chestPool'))
  } catch {
    return CHEST_POOL
  }
}

/**
 * 加权随机开宝箱(默认 crypto.randomInt,不用日期种子;测试中可注入随机源)。
 * 道具档只从「未拥有」候选里抽;候选全部已拥有则折 CHEST_DUPLICATE_POINTS 积分。
 */
export function rollChestReward(ownedItemIds, randomInt = crypto.randomInt, pool = CHEST_POOL) {
  const totalWeight = pool.reduce((sum, tier) => sum + tier.weight, 0)
  let roll = randomInt(0, totalWeight)
  let tier = pool[pool.length - 1]
  for (const candidate of pool) {
    if (roll < candidate.weight) { tier = candidate; break }
    roll -= candidate.weight
  }
  if (tier.kind === 'points') {
    const amount = tier.min + randomInt(0, tier.max - tier.min + 1)
    return { kind: 'points', tier: tier.tier, name: '星星积分', amount, quantity: amount }
  }
  const candidates = tier.candidates.filter((item) => !ownedItemIds.map(normalizeCatalogItemId).includes(item.id))
  if (candidates.length === 0) {
    return { kind: 'points', tier: `${tier.tier}-fallback`, name: '星星积分', amount: CHEST_DUPLICATE_POINTS, quantity: CHEST_DUPLICATE_POINTS }
  }
  const item = candidates[randomInt(0, candidates.length)]
  return { kind: 'item', tier: tier.tier, itemId: item.id, name: item.name, quantity: 1 }
}

function totalPoints(db, userId) {
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
}

function ownedItemIds(db, userId) {
  return db.prepare('SELECT item_id FROM inventory WHERE user_id = ?').all(userId).map((row) => normalizeCatalogItemId(row.item_id))
}

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

/**
 * 规范化 JSON(固定键序)的 sha256。
 * 贴身装备必须按「角色 + 已批准版本」隔离，换主角后不能复用旧穿戴图；
 * 独立舞台道具保留旧键，避免历史任务重复生成。
 */
function generationInputHash(userId, itemId, worldId, snapshot = null) {
  const input = { itemId, userId, worldId }
  if (snapshot?.contact === 'body') {
    input.characterId = snapshot.characterId ?? null
    input.characterVersion = snapshot.characterVersion ?? null
  }
  const canonical = JSON.stringify(input)
  return crypto.createHash('sha256').update(canonical).digest('hex')
}

/* 贴身槽位必须生成完整角色穿戴图;舞台槽位才生成独立场景元素。
   皇冠类(id 含 crown)虽在 head 槽,但按头顶装饰处理:独立透明素材按主角头宽
   比例缩放渲染(镜像 src/domain/stage.ts 的 isOnHeadOverlayItem),不做整角色合成。 */
function equipmentContactForItem(itemId) {
  if (itemId.includes('crown')) return 'standalone'
  const slot = slotForItem(itemId)
  return slot === 'head' || slot === 'hand' ? 'body' : 'standalone'
}

function protagonistEquipmentSnapshot(db, userId, item) {
  const roster = getRoster(db, userId)
  const characterId = roster?.activeProtagonistId ?? null
  const character = characterId
    ? db.prepare(`SELECT id, name, asset_version, approved_version, approved_asset_id
        FROM user_characters WHERE id = ? AND user_id = ?`).get(characterId, userId)
    : null
  const contact = equipmentContactForItem(item.id)
  return {
    name: item.name,
    description: `${item.name}，适配当前主角的绘本风格设计元素`,
    contact,
    slot: slotForItem(item.id),
    /* 仅贴身装备依赖角色身份；舞台道具必须可跨主角复用，不能把旧主角
       的版本锚进独立道具任务。 */
    characterId: contact === 'body' ? character?.id ?? undefined : undefined,
    characterVersion: contact === 'body' ? character?.approved_version ?? character?.asset_version ?? undefined : undefined,
    approvedAssetId: contact === 'body' ? character?.approved_asset_id ?? undefined : undefined,
  }
}

/** P5 商店:购买成功后创建该用户专属素材生成任务占位行(status='queued'),生成完成后由队列替换。
   2026-10-03 口径:独立场景摆件(contact!=='body')的官方透明素材即舞台素材,
   不再创建逐账号生成任务(客户端直登 ready 记录,不烧额度、不再出现「生成中」占位)。 */
function queueEquipmentAsset(db, userId, itemId) {
  const item = itemById(itemId) ?? { id: itemId, name: itemId }
  const snapshot = protagonistEquipmentSnapshot(db, userId, item)
  if (snapshot.contact !== 'body') return null
  const world = db.prepare('SELECT world_id, generation_version FROM world_profiles WHERE user_id = ?').get(userId) ?? null
  const worldId = world?.world_id ?? 'default'
  const now = nowIso()
  const hash = generationInputHash(userId, itemId, worldId, snapshot)
  const generationVersion = snapshot.contact === 'body'
    ? (snapshot.characterVersion ?? world?.generation_version ?? 'v1')
    : (world?.generation_version ?? 'v1')
  const characterId = snapshot.characterId ?? null
  /* generated_assets 的旧 UNIQUE 不含 character_id。先探测同角色已有任务；若旧行
     被另一角色占用，给新角色使用稳定的作用域 prompt hash，避免 INSERT OR IGNORE
     静默吞掉任务。该 hash 仍只表达生成输入，不把不同角色合并。 */
  const sameScope = db.prepare(`SELECT id, status, character_id AS characterId, generation_version AS generationVersion
    FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND character_id IS ?
      AND kind = 'equipment' AND variant = ? AND prompt_hash = ? AND generation_version = ?
    ORDER BY created_at DESC LIMIT 1`).get(
      userId, worldId, characterId, itemId, hash, generationVersion,
    )
  if (sameScope) return sameScope
  const occupied = db.prepare(`SELECT character_id AS characterId
    FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND kind = 'equipment' AND variant = ?
      AND prompt_hash = ? AND generation_version = ?
    ORDER BY created_at DESC LIMIT 1`).get(userId, worldId, itemId, hash, generationVersion)
  const storedHash = occupied && occupied.characterId !== characterId
    ? hashString(`${hash}|character:${characterId ?? 'none'}`)
    : hash
  const id = assetIdempotencyKey({
    userId, worldId, generationVersion, characterId, kind: 'equipment', variant: itemId, promptHash: storedHash,
  })
  const inserted = db.prepare(`INSERT OR IGNORE INTO generated_assets(
      id, user_id, world_id, character_id, equipment_id, kind, variant, status,
      equipment_snapshot_json, prompt_hash, generation_version, provider, model_version, input_hash, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, 'equipment', ?, 'queued', ?, ?, ?, 'minimax', ?, ?, ?, ?)`)
    .run(id, userId, worldId, characterId, itemId, itemId,
      JSON.stringify(snapshot), storedHash, generationVersion, queuedMinimaxModel(db), storedHash, now, now)
  if (inserted.changes === 1) {
    return { id, status: 'queued', characterId, generationVersion }
  }
  /* Concurrent caller may have won the same legacy UNIQUE key. Resolve only to the
     exact character-scoped row; never fall back to the other character's task. */
  const exact = db.prepare(`SELECT id, status, character_id AS characterId, generation_version AS generationVersion
    FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND character_id IS ?
      AND kind = 'equipment' AND variant = ? AND prompt_hash = ? AND generation_version = ?
    ORDER BY created_at DESC LIMIT 1`).get(
      userId, worldId, characterId, itemId, storedHash, generationVersion,
    )
  if (exact) return exact

  /* If the blocker was inserted between the probe and INSERT, derive the same
     character-scoped hash used for a visible legacy conflict and retry once. */
  const retryHash = storedHash === hash ? hashString(`${hash}|character:${characterId ?? 'none'}`) : storedHash
  const retryId = assetIdempotencyKey({
    userId, worldId, generationVersion, characterId, kind: 'equipment', variant: itemId, promptHash: retryHash,
  })
  const retried = db.prepare(`INSERT OR IGNORE INTO generated_assets(
      id, user_id, world_id, character_id, equipment_id, kind, variant, status,
      equipment_snapshot_json, prompt_hash, generation_version, provider, model_version, input_hash, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, 'equipment', ?, 'queued', ?, ?, ?, 'minimax', ?, ?, ?, ?)`)
    .run(retryId, userId, worldId, characterId, itemId, itemId,
      JSON.stringify(snapshot), retryHash, generationVersion, queuedMinimaxModel(db), retryHash, now, now)
  if (retried.changes === 1) return { id: retryId, status: 'queued', characterId, generationVersion }
  return db.prepare(`SELECT id, status, character_id AS characterId, generation_version AS generationVersion
    FROM generated_assets
    WHERE user_id = ? AND world_id = ? AND character_id IS ?
      AND kind = 'equipment' AND variant = ? AND prompt_hash = ? AND generation_version = ?
    ORDER BY created_at DESC LIMIT 1`).get(
      userId, worldId, characterId, itemId, retryHash, generationVersion,
    ) ?? null
}

/* ── P5 新版每日宝箱 ── */

function entitlementView(row) {
  return {
    date: row.date,
    status: row.status,
    reward: row.reward_json ? JSON.parse(row.reward_json) : null,
    createdAt: row.created_at,
    openedAt: row.opened_at ?? null,
  }
}

function handleGetDailyChest(db, req, res) {
  const session = requireUser(db, req)
  const userId = session.row.id
  const today = localDateInZone(resolveTimezone(db, userId), Date.now())
  const todayRow = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, today)
  const pendingRow = db.prepare("SELECT * FROM chest_entitlements WHERE user_id = ? AND status = 'earned' ORDER BY date DESC LIMIT 1").get(userId)
  sendJson(res, 200, {
    date: today,
    today: todayRow ? entitlementView(todayRow) : null,
    pending: pendingRow ? entitlementView(pendingRow) : null,
  })
}

async function handleOpenDailyChest(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  const date = body.date !== undefined ? String(body.date) : localDateInZone(resolveTimezone(db, userId), Date.now())
  if (!DATE_RE.test(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' })

  const result = runIdempotent(db, userId, key, () => {
    const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
    if (!entitlement) return { status: 409, body: { error: '这一天还没有宝箱，先完成打卡吧' } }
    const legacyLedger = db.prepare("SELECT 1 FROM point_ledger WHERE user_id = ? AND type = 'chest' AND reference_id = ?").get(userId, `chest:${date}`)
    if (legacyLedger && entitlement.status !== 'opened') return { status: 200, body: { alreadyOpened: true, date, points: totalPoints(db, userId) } }
    if (entitlement.status === 'opened') {
      // 重复打开(换了幂等键也一样):返回已保存的同一奖励,不重新随机
      const reward = JSON.parse(entitlement.reward_json)
      return { status: 200, body: { alreadyOpened: true, date, reward, ...(reward?.spiritDrop ? { spiritDrop: reward.spiritDrop } : {}), openedAt: entitlement.opened_at, points: totalPoints(db, userId) } }
    }
    if (entitlement.status !== 'earned') return { status: 409, body: { error: '宝箱状态不对，暂时不能打开' } }

    const openedAt = nowIso()
    /* P3:奖池读取配置中心有效值(任务/开箱开始时读一次,运行中不切换) */
    const rolled = rollChestReward(ownedItemIds(db, userId), crypto.randomInt, getChestPool(db))
    let reward = rolled
    if (rolled.kind === 'item') {
      const acquired = db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, rolled.itemId, openedAt)
      if (acquired.changes === 0) {
        // 已拥有(竞态/兜底):转换为积分补偿
        reward = { kind: 'points', tier: `${rolled.tier}-duplicate`, name: '星星积分', amount: CHEST_DUPLICATE_POINTS, quantity: CHEST_DUPLICATE_POINTS }
      }
    }
    // 流水(reference 'chest:<date>' 唯一防重):积分档记金额,道具档记 0 作开启凭据(与旧 claim 口径一致)
    db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'chest', reward.kind === 'points' ? reward.amount : 0, `chest:${date}`, openedAt)
    const spiritDrop = grantChestSpirit(db, userId, date)
    const stored = { ...reward, source: '每日宝箱', awardedAt: openedAt, spiritDrop }
    db.prepare("UPDATE chest_entitlements SET status = 'opened', reward_json = ?, opened_at = ? WHERE id = ?")
      .run(JSON.stringify(stored), openedAt, entitlement.id)
    writeAudit(db, userId, 'chest.open', userId, { date, reward: stored })
    return { status: 201, body: { date, reward: stored, spiritDrop, openedAt, points: totalPoints(db, userId) } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 旧版每日宝箱(保留兼容;新流程用 GET /chests/daily + POST /chests/daily/open) ── */

async function handleClaimDailyChest(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const date = String(body.date ?? '')
  if (!DATE_RE.test(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' })
  const userId = session.row.id

  const checkedIn = db.prepare('SELECT id FROM checkins WHERE user_id = ? AND date = ?').get(userId, date)
  if (!checkedIn) return sendJson(res, 409, { error: '这一天还没有打卡，不能开宝箱' })

  const result = runIdempotent(db, userId, key, () => {
    const referenceId = `chest:${date}`
    const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
    if (entitlement?.status === 'opened') {
      const stored = entitlement.reward_json ? JSON.parse(entitlement.reward_json) : null
      return { status: 200, body: { alreadyClaimed: true, reward: stored, ...(stored?.spiritDrop ? { spiritDrop: stored.spiritDrop } : {}), points: totalPoints(db, userId) } }
    }
    const claimed = db.prepare('SELECT id FROM point_ledger WHERE user_id = ? AND type = ? AND reference_id = ?').get(userId, 'chest', referenceId)
    if (claimed) return { status: 200, body: { alreadyClaimed: true, points: totalPoints(db, userId) } }

    const reward = dailyChestRewardFor(ownedItemIds(db, userId), date)
    const spiritDrop = grantChestSpirit(db, userId, date)
    if (reward.kind === 'item') {
      db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, reward.itemId, nowIso())
    }
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'chest', reward.kind === 'points' ? reward.amount : 0, referenceId, nowIso())
    db.prepare("UPDATE chest_entitlements SET status = 'opened', reward_json = ?, opened_at = ? WHERE user_id = ? AND date = ?")
      .run(JSON.stringify({ ...reward, spiritDrop }), nowIso(), userId, date)
    return { status: 201, body: { reward, spiritDrop, points: totalPoints(db, userId) } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 商店与库存 ── */

function handleInventory(db, req, res) {
  const session = requireUser(db, req)
  const rows = db.prepare('SELECT item_id AS itemId, acquired_at AS acquiredAt FROM inventory WHERE user_id = ? ORDER BY acquired_at DESC').all(session.row.id)
    .map((row) => ({ ...row, itemId: normalizeCatalogItemId(row.itemId) }))
    .filter((row, index, all) => all.findIndex((other) => other.itemId === row.itemId) === index)
  sendJson(res, 200, { items: rows })
}

/** 合成星桥晨曦相框：材料、积分和产物必须在同一事务内变化。 */
function handleCraftDawnFrame(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  const itemId = 'frame-dawn'
  const inputs = ['border-pine', 'border-firefly']
  const cost = 40
  const result = runIdempotent(db, userId, key, () => {
    const owned = ownedItemIds(db, userId)
    if (owned.includes(itemId)) return { status: 200, body: { alreadyCrafted: true, itemId, points: totalPoints(db, userId) } }
    const missing = inputs.filter((id) => !owned.includes(id))
    if (missing.length) return { status: 409, body: { error: '合成材料不足', missing } }
    const points = totalPoints(db, userId)
    if (points < cost) return { status: 409, body: { error: '积分不足', points } }

    const rows = db.prepare('SELECT item_id AS itemId FROM inventory WHERE user_id = ?').all(userId)
    for (const input of inputs) {
      for (const row of rows.filter((entry) => normalizeCatalogItemId(entry.itemId) === input)) {
        db.prepare('DELETE FROM inventory WHERE user_id = ? AND item_id = ?').run(userId, row.itemId)
        db.prepare('DELETE FROM stage_placements WHERE user_id = ? AND item_id = ?').run(userId, row.itemId)
        db.prepare('DELETE FROM stage_appearance WHERE user_id = ? AND slot = ? AND item_id = ?')
          .run(userId, 'border', row.itemId)
      }
      db.prepare('DELETE FROM stage_appearance WHERE user_id = ? AND slot = ? AND item_id = ?')
        .run(userId, 'border', input)
      db.prepare('DELETE FROM stage_placements WHERE user_id = ? AND item_id = ?').run(userId, input)
    }
    const now = nowIso()
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'craft', -cost, `craft:${itemId}`, now)
    db.prepare('INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, itemId, now)
    writeAudit(db, userId, 'item.craft', userId, { itemId, consumed: inputs, pointsCost: cost })
    return { status: 201, body: { itemId, points: points - cost, consumed: inputs } }
  }, {}, { method: 'POST', path: '/api/v1/items/frame-dawn/craft' })
  sendJson(res, result.status, result.body)
}

async function handlePurchase(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  /* P5b:目录以内容注册表为准(名称/价格可被后台调整);未发布道具不可购买 */
  const item = resolveShopItem(db, normalizeCatalogItemId(params.id))
  if (!item) return sendJson(res, 404, { error: '没有这件道具' })
  if (item.status !== 'published') return sendJson(res, 409, { error: '这件道具已下架，看看别的吧' })
  const userId = session.row.id

  const result = runIdempotent(db, userId, key, () => {
    // 不可叠加道具不重复卖:已拥有直接返回,不再扣分
    if (ownedItemIds(db, userId).includes(item.id)) {
      return { status: 200, body: { alreadyOwned: true, item: { id: item.id, name: item.name }, points: totalPoints(db, userId) } }
    }
    // 余额 = point_ledger 实时求和,不维护独立余额
    const points = totalPoints(db, userId)
    if (points < item.price) {
      return { status: 409, body: { error: `积分不足，还差 ${item.price - points} 积分`, points } }
    }
    // 同一事务:扣分流水 + inventory 入库 + 专属生成任务占位行 + 审计
    const now = nowIso()
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'purchase', -item.price, `purchase:${item.id}:${crypto.randomUUID()}`, now)
    db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, item.id, now)
    const asset = queueEquipmentAsset(db, userId, item.id)
    writeAudit(db, userId, 'shop.purchase', userId, { itemId: item.id, price: item.price, assetId: asset?.id ?? null })
    return {
      status: 201,
      body: {
        item: { id: item.id, name: item.name, price: item.price },
        points: totalPoints(db, userId),
        asset: asset ? { id: asset.id, status: asset.status, kind: 'equipment', variant: item.id } : null,
      },
    }
  })
  sendJson(res, result.status, result.body)
}

/** P5 礼品兑换(找老师兑换的实物):redemptions(pending) + 扣分流水,同一事务。 */
async function handleRedeem(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const gift = resolveGiftItem(db, String(body.giftId ?? ''))
  if (!gift) return sendJson(res, 404, { error: '没有这件礼品' })
  if (gift.status !== 'published') return sendJson(res, 409, { error: '这件礼品已下架，看看别的吧' })
  const userId = session.row.id

  const result = runIdempotent(db, userId, key, () => {
    const points = totalPoints(db, userId)
    if (points < gift.points) {
      return { status: 409, body: { error: `积分不足，还差 ${gift.points - points} 积分`, points } }
    }
    const now = nowIso()
    const id = crypto.randomUUID()
    db.prepare('INSERT INTO redemptions(id, user_id, item_id, item_name, points, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, gift.id, gift.name, gift.points, 'pending', now, now)
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'redemption', -gift.points, `redemption:${id}`, now)
    writeAudit(db, userId, 'shop.redeem', userId, { redemptionId: id, giftId: gift.id, points: gift.points })
    return {
      status: 201,
      body: { redemption: { id, giftId: gift.id, name: gift.name, points: gift.points, status: 'pending', at: now, createdAt: now }, points: totalPoints(db, userId) },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

function handleMyRedemptions(db, req, res) {
  const userId = requireUser(db, req).row.id
  const redemptions = db.prepare(`SELECT id, item_id AS giftId, item_name AS giftName, points, status,
      created_at AS at, updated_at AS updatedAt FROM redemptions WHERE user_id = ? ORDER BY created_at DESC, id DESC`).all(userId)
  sendJson(res, 200, { redemptions }, { 'cache-control': 'no-store' })
}

const FAMILY_GIFTS = [
  { id: 'family-choose-song', name: '家庭点歌券', description: '选择下一首全家一起听的曲子', points: 80 },
  { id: 'family-weekend-treat', name: '周末小奖励券', description: '周末兑换一次家庭小点心或喜欢的水果', points: 120 },
  { id: 'family-music-time', name: '家庭音乐时光券', description: '兑换一次与家人合奏、唱歌或音乐游戏的时间', points: 180 },
]

function familyGift(db, userId, id) {
  return FAMILY_GIFTS.find((gift) => gift.id === id)
    ?? db.prepare('SELECT id, name, description, points FROM family_gifts WHERE id = ? AND user_id = ? AND archived_at IS NULL').get(id, userId)
}

function handleFamilyGifts(db, req, res) {
  const userId = requireUser(db, req).row.id
  const customs = db.prepare('SELECT id, name, description, points FROM family_gifts WHERE user_id = ? AND archived_at IS NULL ORDER BY created_at, id').all(userId)
  const redemptions = db.prepare('SELECT id, gift_id AS giftId, gift_name AS giftName, points, status, created_at AS at, fulfilled_at AS fulfilledAt FROM family_redemptions WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(userId)
  sendJson(res, 200, { gifts: [...FAMILY_GIFTS, ...customs.map((gift) => ({ ...gift, custom: true }))], redemptions, points: totalPoints(db, userId) }, { 'cache-control': 'no-store' })
}

function familyGiftFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const name = String(body.name ?? '').trim()
  const description = String(body.description ?? '').trim()
  const points = Number(body.points)
  if (!name || [...name].length > 40 || !description || [...description].length > 120 || !Number.isInteger(points) || points < 1 || points > 9999) {
    return null
  }
  return { name, description, points }
}

async function handleCreateFamilyGift(db, req, res) {
  const userId = requireUser(db, req).row.id
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const fields = familyGiftFields(body)
  if (!fields) return sendJson(res, 400, { error: '礼品名称需为 1-40 字、说明需为 1-120 字，积分需为 1-9999 的整数' })
  const { name, description, points } = fields
  const result = runIdempotent(db, userId, key, () => {
    const gift = { id: crypto.randomUUID(), name, description, points, custom: true }
    db.prepare('INSERT INTO family_gifts(id, user_id, name, description, points, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(gift.id, userId, name, description, points, nowIso())
    return { status: 201, body: { gift } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleUpdateFamilyGift(db, req, res, url, params) {
  const userId = requireUser(db, req).row.id
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const fields = familyGiftFields(body)
  if (!fields) return sendJson(res, 400, { error: '礼品名称需为 1-40 字、说明需为 1-120 字，积分需为 1-9999 的整数' })
  const result = runIdempotent(db, userId, key, () => {
    const updated = db.prepare('UPDATE family_gifts SET name = ?, description = ?, points = ? WHERE id = ? AND user_id = ? AND archived_at IS NULL')
      .run(fields.name, fields.description, fields.points, params.id, userId)
    if (!updated.changes) return { status: 404, body: { error: '没有这张自定义家庭奖券' } }
    writeAudit(db, userId, 'family.gift.update', userId, { giftId: params.id })
    return { status: 200, body: { gift: { id: params.id, ...fields, custom: true } } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleArchiveFamilyGift(db, req, res, url, params) {
  const userId = requireUser(db, req).row.id
  const key = requireIdempotencyKey(req)
  const result = runIdempotent(db, userId, key, () => {
    const updated = db.prepare('UPDATE family_gifts SET archived_at = ? WHERE id = ? AND user_id = ? AND archived_at IS NULL')
      .run(nowIso(), params.id, userId)
    if (!updated.changes) return { status: 404, body: { error: '没有这张自定义家庭奖券' } }
    writeAudit(db, userId, 'family.gift.archive', userId, { giftId: params.id })
    return { status: 200, body: { archived: true } }
  }, {})
  sendJson(res, result.status, result.body)
}

async function handleRedeemFamilyGift(db, req, res, url, params) {
  const userId = requireUser(db, req).row.id
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, userId, key, () => {
    const gift = familyGift(db, userId, params.id)
    if (!gift) return { status: 404, body: { error: '没有这张家庭奖券' } }
    const points = totalPoints(db, userId)
    if (points < gift.points) return { status: 409, body: { error: `积分不足，还差 ${gift.points - points} 积分`, points } }
    const at = nowIso()
    const redemption = { id: crypto.randomUUID(), giftId: gift.id, giftName: gift.name, points: gift.points, status: 'pending', at, fulfilledAt: null }
    db.prepare('INSERT INTO family_redemptions(id, user_id, gift_id, gift_name, points, status, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(redemption.id, userId, gift.id, gift.name, gift.points, redemption.status, at)
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, 'family-redemption', -gift.points, `family-redemption:${redemption.id}`, at)
    writeAudit(db, userId, 'family.redeem', userId, { redemptionId: redemption.id, giftId: gift.id, points: gift.points })
    return { status: 201, body: { redemption, points: totalPoints(db, userId) } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleFulfillFamilyGift(db, req, res, url, params) {
  const session = requireUser(db, req)
  const userId = session.row.id
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, userId, key, () => {
    const row = db.prepare('SELECT * FROM family_redemptions WHERE id = ?').get(params.id)
    if (!row) return { status: 404, body: { error: '找不到这条家庭兑换记录' } }
    const roles = db.prepare('SELECT role FROM user_roles WHERE user_id = ?').all(userId).map((entry) => entry.role)
    const staff = roles.includes('admin') || (roles.includes('teacher') && Boolean(db.prepare("SELECT 1 FROM teacher_students WHERE teacher_id = ? AND student_id = ? AND status = 'active' AND revoked_at IS NULL").get(userId, row.user_id)))
    if (row.user_id !== userId && !staff) return { status: 404, body: { error: '找不到这条家庭兑换记录' } }
    if (row.status === 'fulfilled') return { status: 200, body: { redemption: { id: row.id, status: 'fulfilled', fulfilledAt: row.fulfilled_at } } }
    if (row.status !== 'pending') return { status: 409, body: { error: '兑换已撤销，不能再确认兑现' } }
    const pin = !staff && db.prepare('SELECT parent_pin_hash FROM learner_adventure_state WHERE user_id = ?').get(row.user_id)?.parent_pin_hash
    if (pin) {
      if (!body.pin) return { status: 403, body: { error: '需要输入 4 位家长确认码', code: 'PARENT_PIN_REQUIRED' } }
      if (!/^\d{4}$/.test(String(body.pin)) || !verifyPassword(String(body.pin), pin)) return { status: 403, body: { error: '家长确认码不正确', code: 'PARENT_PIN_INVALID' } }
    }
    const at = nowIso()
    db.prepare("UPDATE family_redemptions SET status = 'fulfilled', fulfilled_at = ? WHERE id = ? AND user_id = ?").run(at, row.id, row.user_id)
    writeAudit(db, userId, 'family.fulfill', userId, { redemptionId: row.id })
    return { status: 200, body: { redemption: { id: row.id, status: 'fulfilled', fulfilledAt: at } } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleCancelFamilyRedemption(db, req, res, url, params) {
  const session = requireUser(db, req)
  const target = db.prepare('SELECT * FROM family_redemptions WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '找不到这条家庭兑换记录' })
  const roles = db.prepare('SELECT role FROM user_roles WHERE user_id = ?').all(session.row.id).map((row) => row.role)
  const allowed = target.user_id === session.row.id || roles.includes('admin') || (roles.includes('teacher') && Boolean(db.prepare("SELECT 1 FROM teacher_students WHERE teacher_id = ? AND student_id = ? AND status = 'active' AND revoked_at IS NULL").get(session.row.id, target.user_id)))
  if (!allowed) return sendJson(res, 403, { error: '没有权限撤销这条兑换' })
  if (target.status !== 'pending') return sendJson(res, 409, { error: '只有待确认兑换可以撤销' })
  const at = nowIso()
  const result = inTransaction(db, () => {
    const updated = db.prepare("UPDATE family_redemptions SET status = 'cancelled' WHERE id = ? AND status = 'pending'").run(target.id)
    if (!updated.changes) return { status: 409, body: { error: '兑换状态已改变' } }
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), target.user_id, 'family-redemption-cancel', target.points, `family-redemption-cancel:${target.id}`, at)
    return { status: 200, body: { ok: true, redemptionId: target.id, refundedPoints: target.points, pointsBalance: totalPoints(db, target.user_id) } }
  })
  sendJson(res, result.status, result.body)
}

async function handleEquip(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  /* 统一外观模型(2026-10-03 §一):旧版外观类道具改走 stage_appearance(皮肤/边框槽),
     探险装备等非角色装饰仍走 stage_placements */
  const appearanceSlot = appearanceSlotOf(params.id)
  if (appearanceSlot) {
    return handleEquipAppearanceItem(db, req, res, appearanceSlot, params.id, session, key)
  }
  const slot = slotForItem(params.id)
  if (!slot) return sendJson(res, 400, { error: '这件道具不能装备到展示台' })
  if (!ownedItemIds(db, userId).includes(params.id)) return sendJson(res, 409, { error: '还没有拥有这件道具' })
  const body = await readJson(req)

  const result = runIdempotent(db, userId, key, () => {
    /* 装备动作也要确保当前主角有对应版本的生成任务。购买时已入队的
       旧主角任务不会被复用；贴身装备切换主角后会生成新的完整穿戴图。 */
    const generated = queueEquipmentAsset(db, userId, params.id)
    // 规格 13 章 stage_placements 主键为 (user_id, slot):同槽位新装备替换旧装备
    db.prepare(`INSERT INTO stage_placements(user_id, item_id, generated_asset_id, slot, z_index, scale, offset_x, offset_y)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, slot) DO UPDATE SET item_id = excluded.item_id, generated_asset_id = excluded.generated_asset_id`)
      .run(userId, params.id, String(generated?.id ?? body.generatedAssetId ?? ''), slot, STAGE_SLOT_Z_INDEX[slot], 1, 0, 0)
    return { status: 200, body: { placement: { slot, itemId: params.id, zIndex: STAGE_SLOT_Z_INDEX[slot] } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 统一角色外观(皮肤/边框/徽章)端点 ── */

const STATIC_SKIN_IDS = new Set(SHOP_ITEMS.filter((item) => item.kind === 'skin').map((item) => item.id))

/** 外观道具装备(每槽最多一件;皮肤带角色与版本,切换角色禁止沿用旧皮肤)。 */
async function handleEquipAppearanceItem(db, req, res, slot, legacyItemId, session, key) {
  const userId = session.row.id
  const itemId = normalizeAppearanceId(legacyItemId)
  const item = appearanceItemById(itemId)
  if (!item || item.slot !== slot) return sendJson(res, 404, { error: '没有这件装扮' })
  if (!ownedItemIds(db, userId).some((owned) => normalizeAppearanceId(owned) === itemId)) {
    return sendJson(res, 409, { error: '还没有拥有这件装扮' })
  }
  const body = await readJson(req)
  /* 皮肤只能绑定服务端花名册中的当前主角，不能相信客户端传入的角色 ID。 */
  if (slot === 'skin') ensureDefaultCharacters(db, session.row)
  const activeId = slot === 'skin' ? getRoster(db, userId)?.activeProtagonistId : null
  const character = activeId
    ? db.prepare(`SELECT id, source, template_id AS templateId, asset_version AS assetVersion,
        approved_asset_id AS approvedAssetId, approved_version AS approvedVersion
        FROM user_characters WHERE id = ? AND user_id = ?`).get(activeId, userId)
    : null
  if (slot === 'skin' && !character) return sendJson(res, 409, { error: '请先选择主角，再装备皮肤' })
  const characterId = character?.id ?? null
  const characterVersion = character?.approvedVersion ?? character?.assetVersion ?? null
  if (slot === 'skin' && ((body?.characterId && body.characterId !== characterId)
    || (body?.characterVersion && body.characterVersion !== characterVersion))) {
    return sendJson(res, 409, { error: '主角已切换，请刷新后再试' })
  }
  const assetId = null
  const result = runIdempotent(db, userId, key, () => {
    migrateLegacyAppearanceRows(db, userId)
    db.prepare(`INSERT INTO stage_appearance(user_id, slot, item_id, character_id, character_version, asset_id, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, slot) DO UPDATE SET item_id = excluded.item_id,
        character_id = excluded.character_id, character_version = excluded.character_version,
        asset_id = excluded.asset_id, updated_at = excluded.updated_at`)
      .run(userId, slot, itemId, characterId, characterVersion, assetId, nowIso())
    /* Published protagonists have fixed GIF suites; every other approved
       protagonist uses its own identity reference for a complete reserved suite. */
    const hasStaticSuite = slot === 'skin' && STATIC_SKIN_IDS.has(itemId)
      && (character?.templateId === 'pangda'
        || (session.row.username === 'ken' && character?.templateId === 'yiyi-queen'))
    const skinSuite = slot === 'skin' && !hasStaticSuite
      ? ensureCustomSkinSuite(db, userId, { ...character, approved_asset_id: character?.approvedAssetId, approved_version: characterVersion }, nowIso())
      : { queued: [], present: 0, total: 0 }
    writeAudit(db, userId, 'appearance.equip', userId, {
      slot, itemId, characterId, characterVersion, skinsQueued: skinSuite.queued.length,
      skinSuite: { present: skinSuite.present, total: skinSuite.total, blockedCode: skinSuite.blockedCode },
    })
    return {
      status: 200,
      body: {
        placement: { slot, itemId, characterId, characterVersion },
        framesQueued: skinSuite.queued.length,
        skinSuite: slot === 'skin' && !hasStaticSuite
          ? { queued: skinSuite.queued.length, present: skinSuite.present, total: skinSuite.total, blockedCode: skinSuite.blockedCode }
          : undefined,
      },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleUnequipAppearance(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const slot = params.slot
  if (!APPEARANCE_SLOTS.includes(slot)) return sendJson(res, 404, { error: '没有这个位置' })
  const userId = session.row.id
  const result = runIdempotent(db, userId, key, () => {
    db.prepare('DELETE FROM stage_appearance WHERE user_id = ? AND slot = ?').run(userId, slot)
    writeAudit(db, userId, 'appearance.unequip', userId, { slot })
    return { status: 200, body: { ok: true } }
  }, {})
  sendJson(res, result.status, result.body)
}

/**
 * 旧外观行迁移(§一.3):stage_placements 里仍按旧版外观落位的行,
   首次读取时转换为 stage_appearance 皮肤/边框凭证并从 placements 移除(不再贴墙/贴头)。
 */
function migrateLegacyAppearanceRows(db, userId) {
  const rows = db.prepare('SELECT item_id AS itemId, slot FROM stage_placements WHERE user_id = ?').all(userId)
  for (const row of rows) {
    const slot = appearanceSlotOf(row.itemId)
    if (!slot) continue
    const itemId = normalizeAppearanceId(row.itemId)
    const activeId = slot === 'skin' ? getRoster(db, userId)?.activeProtagonistId : null
    const character = activeId
      ? db.prepare(`SELECT id, asset_version AS assetVersion, approved_version AS approvedVersion
          FROM user_characters WHERE id = ? AND user_id = ?`).get(activeId, userId)
      : null
    db.prepare(`INSERT OR IGNORE INTO stage_appearance(user_id, slot, item_id, character_id, character_version, asset_id, updated_at)
      VALUES(?, ?, ?, ?, ?, NULL, ?)`)
      .run(userId, slot, itemId, character?.id ?? null,
        character?.approvedVersion ?? character?.assetVersion ?? null, nowIso())
    db.prepare('DELETE FROM stage_placements WHERE user_id = ? AND slot = ? AND item_id = ?').run(userId, row.slot, row.itemId)
  }
}

function readAppearanceRows(db, userId) {
  /* 旧线上版本写入的皮肤可能没有角色绑定；绑定当前主角后前端才能
     安全地渲染完整皮肤，且不会把皮肤借给切换后的角色。 */
  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId)
  if (user) ensureDefaultCharacters(db, user)
  const activeId = getRoster(db, userId)?.activeProtagonistId ?? null
  const character = activeId
    ? db.prepare(`SELECT id, asset_version AS assetVersion, approved_version AS approvedVersion
        FROM user_characters WHERE id = ? AND user_id = ?`).get(activeId, userId)
    : null
  const characterVersion = character?.approvedVersion ?? character?.assetVersion ?? null
  if (character?.id && characterVersion) {
    db.prepare(`UPDATE stage_appearance
      SET character_id = ?, character_version = ?, updated_at = ?
      WHERE user_id = ? AND slot = 'skin'
        AND (character_id IS NULL OR character_id = '' OR character_version IS NULL OR character_version = '')`)
      .run(character.id, characterVersion, nowIso(), userId)
  }
  migrateLegacyAppearanceRows(db, userId)
  return db.prepare(`SELECT slot, item_id AS itemId, character_id AS characterId,
    character_version AS characterVersion, asset_id AS assetId, updated_at AS updatedAt
    FROM stage_appearance WHERE user_id = ?`).all(userId)
}

function handleGetAppearance(db, req, res) {
  const session = requireUser(db, req)
  sendJson(res, 200, { appearance: readAppearanceRows(db, session.row.id) })
}

async function handleUnequip(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const appearanceSlot = appearanceSlotOf(params.id)
  if (appearanceSlot) {
    const userId0 = session.row.id
    const result0 = runIdempotent(db, userId0, key, () => {
      db.prepare('DELETE FROM stage_appearance WHERE user_id = ? AND slot = ? AND item_id = ?')
        .run(userId0, appearanceSlot, normalizeAppearanceId(params.id))
      writeAudit(db, userId0, 'appearance.unequip', userId0, { slot: appearanceSlot, itemId: params.id })
      return { status: 200, body: { ok: true } }
    }, {})
    return sendJson(res, result0.status, result0.body)
  }
  const slot = slotForItem(params.id)
  if (!slot) return sendJson(res, 400, { error: '这件道具不在展示台上' })
  const userId = session.row.id

  const result = runIdempotent(db, userId, key, () => {
    db.prepare('DELETE FROM stage_placements WHERE user_id = ? AND slot = ? AND item_id = ?').run(userId, slot, params.id)
    return { status: 200, body: { ok: true } }
  })
  sendJson(res, result.status, result.body)
}

function handleStage(db, req, res) {
  const session = requireUser(db, req)
  /* 先迁移旧外观行(旧版外观 → 皮肤/边框),再读 placements,响应不带旧行 */
  migrateLegacyAppearanceRows(db, session.row.id)
  const rows = db.prepare('SELECT slot, item_id AS itemId, generated_asset_id AS generatedAssetId, z_index AS zIndex, scale, offset_x AS offsetX, offset_y AS offsetY FROM stage_placements WHERE user_id = ?').all(session.row.id)
  sendJson(res, 200, { placements: rows, appearance: readAppearanceRows(db, session.row.id) })
}

/**
 * PATCH /stage/placements/:id:QQ 秀式自由摆放的几何更新(拖拽/缩放,2026-10-03)。
 * 只更新 scale/offset,不改装备关系;范围钳制与前端 STAGE_GEOMETRY_LIMITS 同口径。
 */
async function handlePatchPlacementGeometry(db, req, res, url, params) {
  const session = requireUser(db, req)
  const body = await readJson(req)
  const scale = Number(body?.scale)
  const offsetX = Number(body?.offsetX)
  const offsetY = Number(body?.offsetY)
  if (![scale, offsetX, offsetY].every((value) => Number.isFinite(value))) {
    return sendJson(res, 400, { error: '摆放参数不完整' })
  }
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
  const geometry = {
    scale: clamp(scale, 0.4, 2.5),
    offsetX: Math.round(clamp(offsetX, -400, 400)),
    offsetY: Math.round(clamp(offsetY, -260, 260)),
  }
  const result = db.prepare('UPDATE stage_placements SET scale = ?, offset_x = ?, offset_y = ? WHERE user_id = ? AND item_id = ?')
    .run(geometry.scale, geometry.offsetX, geometry.offsetY, session.row.id, params.id)
  if (result.changes === 0) return sendJson(res, 404, { error: '这件道具还没有摆上展示台' })
  sendJson(res, 200, { placement: { itemId: params.id, ...geometry } })
}

/* ── P4 宝箱状态机 v2(计划 §9/§11):追加端点,既有端点与旧流程口径不动;状态机/奖励/素材规格见 chests.mjs ── */

/**
 * 卡牌契约(卡牌 agent 波次已交付 server/collection.mjs):
 * pickCardForGrant(db, userId, candidates, randomInt) → cardSpec | null(优先未拥有,全拥有从全集抽,交给 grantCard 折积分);
 * grantCard(db, userId, cardSpec, idempotencyKey) → { granted, replayed, duplicate, card, pointsCompensation, points },
 * 同步返回、SAVEPOINT 可嵌套进 runIdempotent 事务、重复卡自动转积分(type='collection-duplicate',其内部写流水)。
 * 模块未加载成功时返回 null —— 宝箱 v2 不抽卡(reward.card = null),honest 不伪造。
 */
async function loadCardDeck() {
  try {
    const mod = await import('./collection.mjs')
    const grantCard = typeof mod.grantCard === 'function' ? mod.grantCard : null
    const pickCardForGrant = typeof mod.pickCardForGrant === 'function' ? mod.pickCardForGrant : null
    return grantCard ? { grantCard, pickCardForGrant } : null
  } catch {
    return null
  }
}

/** v2 日期解析:body.date > 用户时区今日;非法 400。 */
function chestV2Date(db, userId, body, res) {
  const date = body?.date !== undefined ? String(body.date) : localDateInZone(resolveTimezone(db, userId), Date.now())
  if (!DATE_RE.test(date)) {
    sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' })
    return null
  }
  return date
}

/** GET /chests/v2/daily?date=:今日(或指定日)v2 状态 + 奖励 + 角色快照 + 五状态素材 honest 视图(只读)。 */
function handleGetDailyChestV2(db, req, res, url) {
  const session = requireUser(db, req)
  const userId = session.row.id
  const queryDate = url.searchParams.get('date')
  const date = queryDate ?? localDateInZone(resolveTimezone(db, userId), Date.now())
  if (!DATE_RE.test(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' })
  sendJson(res, 200, chestV2View(db, userId, date))
}

/** POST /chests/v2/daily/begin-open:ready → opening(摇晃动画打点);幂等,重复进入返回当前状态。 */
async function handleBeginOpenChestV2(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  const date = chestV2Date(db, userId, body, res)
  if (!date) return
  const result = runIdempotent(db, userId, key, () => beginOpenChestV2(db, userId, date), body)
  sendJson(res, result.status, result.body)
}

/** POST /chests/v2/daily/reveal:服务端定奖落库(不入账);换键重复/断网恢复返回同一奖励。 */
async function handleRevealChestV2(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  const date = chestV2Date(db, userId, body, res)
  if (!date) return
  const cardDeck = await loadCardDeck()
  const result = runIdempotent(db, userId, key, () => revealChestV2(db, userId, date, {
    rollChestReward, chestPool: getChestPool(db), duplicatePoints: CHEST_DUPLICATE_POINTS,
    grantCard: cardDeck?.grantCard ?? null, pickCardForGrant: cardDeck?.pickCardForGrant ?? null,
  }), body)
  sendJson(res, result.status, result.body)
}

/** POST /chests/v2/daily/claim:服务端奖励确认(动画可跳过,确认不可跳过);积分/道具/彩蛋/卡牌同事务入账,幂等。 */
async function handleClaimChestV2(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  const date = chestV2Date(db, userId, body, res)
  if (!date) return
  const cardDeck = await loadCardDeck()
  const result = runIdempotent(db, userId, key, () => claimChestV2(db, userId, date, {
    rollChestReward, chestPool: getChestPool(db), duplicatePoints: CHEST_DUPLICATE_POINTS,
    grantCard: cardDeck?.grantCard ?? null, pickCardForGrant: cardDeck?.pickCardForGrant ?? null,
  }), body)
  sendJson(res, result.status, result.body)
}

export const rewardsRoutes = [
  { method: 'GET', path: '/api/v1/chests/daily', handler: handleGetDailyChest },
  { method: 'POST', path: '/api/v1/chests/daily/open', handler: handleOpenDailyChest },
  { method: 'POST', path: '/api/v1/chests/daily/claim', handler: handleClaimDailyChest },
  { method: 'POST', path: '/api/v1/chests/claim', handler: handleClaimDailyChest },
  { method: 'POST', path: '/api/v2/chests/claim', handler: handleClaimChestV2 },
  { method: 'GET', path: '/api/v1/inventory', handler: handleInventory },
  { method: 'POST', path: '/api/v1/items/frame-dawn/craft', handler: handleCraftDawnFrame },
  { method: 'POST', path: '/api/v1/items/:id/purchase', handler: handlePurchase },
  { method: 'POST', path: '/api/v1/items/:id/equip', handler: handleEquip },
  { method: 'POST', path: '/api/v1/items/:id/unequip', handler: handleUnequip },
  { method: 'POST', path: '/api/v1/redemptions', handler: handleRedeem },
  { method: 'GET', path: '/api/v1/redemptions', handler: handleMyRedemptions },
  { method: 'GET', path: '/api/v1/family-gifts', handler: handleFamilyGifts },
  { method: 'POST', path: '/api/v1/family-gifts', handler: handleCreateFamilyGift },
  { method: 'PATCH', path: '/api/v1/family-gifts/:id', handler: handleUpdateFamilyGift },
  { method: 'DELETE', path: '/api/v1/family-gifts/:id', handler: handleArchiveFamilyGift },
  { method: 'POST', path: '/api/v1/family-gifts/:id/redeem', handler: handleRedeemFamilyGift },
  { method: 'POST', path: '/api/v1/family-redemptions/:id/fulfill', handler: handleFulfillFamilyGift },
  { method: 'POST', path: '/api/v1/rewards/redemptions/:id/cancel', handler: handleCancelFamilyRedemption },
  { method: 'GET', path: '/api/v1/stage', handler: handleStage },
  { method: 'GET', path: '/api/v1/appearance', handler: handleGetAppearance },
  { method: 'POST', path: '/api/v1/appearance/:slot/unequip', handler: handleUnequipAppearance },
  { method: 'PATCH', path: '/api/v1/stage/placements/:id', handler: handlePatchPlacementGeometry },
  /* P4 宝箱状态机 v2(计划 §9):locked→ready→opening→revealed→claimed */
  { method: 'GET', path: '/api/v1/chests/v2/daily', handler: handleGetDailyChestV2 },
  { method: 'POST', path: '/api/v1/chests/v2/daily/begin-open', handler: handleBeginOpenChestV2 },
  { method: 'POST', path: '/api/v1/chests/v2/daily/reveal', handler: handleRevealChestV2 },
  { method: 'POST', path: '/api/v1/chests/v2/daily/claim', handler: handleClaimChestV2 },
]
