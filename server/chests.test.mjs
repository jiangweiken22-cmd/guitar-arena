/** P4+P5:打卡发宝箱资格、每日宝箱查询/服务端随机开箱、商店购买事务(含生成占位行)、礼品兑换事务。 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { CHEST_EMOJI_ITEMS, GIFT_ITEMS, SHOP_ITEMS } from './catalog.mjs'
import { ensureDefaultCharacters } from './characters.mjs'
import { ensureCollectionSchema, grantCard as realGrantCard } from './collection.mjs'
import {
  buildChestAssetPrompt, canChestTransition, CHEST_ASSET_STATES, CHEST_V2_CARD_POOL, CHEST_V2_EGG_DUPLICATE_POINTS,
  CHEST_V2_EGG_POOL, CHEST_V2_STATES, CHEST_V2_TRANSITIONS, chestV2View, claimChestV2,
  ensureChestAssets, revealChestV2, rollChestRewardV2,
} from './chests.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { CHEST_DUPLICATE_POINTS, CHEST_POOL, rollChestReward } from './routes-rewards.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(db, base, username = 'xueyuan') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '学员' }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function grantPoints(db, userId, amount, referenceId = 'test:grant') {
  db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'admin-adjustment', amount, referenceId, nowIso())
}

function insertEntitlement(db, userId, date) {
  db.prepare("INSERT OR IGNORE INTO chest_entitlements(id, user_id, date, status, reward_json, created_at) VALUES(?, ?, ?, 'earned', NULL, ?)")
    .run(crypto.randomUUID(), userId, date, nowIso())
}

function shanghaiToday() {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

function datePlus(base, days) {
  const date = new Date(`${base}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const ALL_CHEST_ITEM_IDS = [
  ...SHOP_ITEMS.filter((item) => item.kind === 'skin').map((item) => item.id),
  ...CHEST_EMOJI_ITEMS.map((item) => item.id),
]

/** 奖励必须落在声明的奖池范围内:积分档位 10-20 / 25-40 / 66,或候选贴纸/表情;候选耗尽时折 30 积分补偿。 */
function assertRewardInPool(reward) {
  assert.equal(reward.source, '每日宝箱')
  assert.ok(reward.name, '奖励必须有名称')
  assert.ok(reward.quantity >= 1, '奖励必须有数量')
  assert.ok(reward.awardedAt, '奖励必须有时间')
  if (reward.kind === 'points') {
    assert.equal(reward.quantity, reward.amount)
    const inTier = CHEST_POOL.some((tier) => tier.kind === 'points' && reward.amount >= tier.min && reward.amount <= tier.max)
    const isCompensation = reward.amount === CHEST_DUPLICATE_POINTS && /fallback|duplicate/.test(reward.tier)
    assert.ok(inTier || isCompensation, `积分奖励 ${reward.amount}(${reward.tier})不在奖池档位内`)
  } else {
    const candidate = CHEST_POOL.filter((tier) => tier.kind === 'item').flatMap((tier) => tier.candidates).find((item) => item.id === reward.itemId)
    assert.ok(candidate, `道具 ${reward.itemId} 不在奖池候选清单内`)
    assert.equal(reward.name, candidate.name)
    assert.equal(reward.quantity, 1)
  }
}

test('打卡只发一次积分,宝箱资格只创建一次,响应带回资格状态', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    const first = await call(base, 'POST', '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30 }, 'ci-a')
    assert.equal(first.status, 201)
    assert.deepEqual((await first.json()).chest, { date, status: 'earned' }, '打卡创建宝箱资格但不开箱')

    const again = await call(base, 'POST', '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 45 }, 'ci-b')
    assert.equal(again.status, 200)
    const againBody = await again.json()
    assert.equal(againBody.alreadyCheckedIn, true)
    assert.equal(againBody.chest.status, 'earned')

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'checkin'").get(userId).n, 1, '打卡积分只发一次')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chest_entitlements WHERE user_id = ?').get(userId).n, 1, '宝箱资格只创建一次')
    const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ?').get(userId)
    assert.equal(entitlement.status, 'earned')
    assert.equal(entitlement.reward_json, null, '打卡时不生成奖励')
    assert.equal(entitlement.opened_at, null)
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'practice.checkin'").get(userId).n >= 1, '打卡写审计')
  } finally {
    server.close()
  }
})

test('GET /chests/daily:未打卡为 null;打卡后今日资格与待开资格可见;开完后 pending 清空', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const before = await (await call(base, 'GET', '/api/v1/chests/daily', cookie)).json()
    assert.equal(before.today, null)
    assert.equal(before.pending, null)

    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-1')
    const mid = await (await call(base, 'GET', '/api/v1/chests/daily', cookie)).json()
    assert.equal(mid.date, date)
    assert.equal(mid.today.status, 'earned')
    assert.equal(mid.today.reward, null)
    assert.equal(mid.pending.date, date, '待开资格就是今天的宝箱')

    await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'open-1')
    const after = await (await call(base, 'GET', '/api/v1/chests/daily', cookie)).json()
    assert.equal(after.today.status, 'opened')
    assert.ok(after.today.reward, '今日资格带回已开奖励')
    assert.ok(after.today.openedAt)
    assert.equal(after.pending, null, '没有其它未打开的宝箱')

    // 再补一个更早的未开资格:pending 应指向它(关闭弹窗后可在奖励页重新打开)
    insertEntitlement(db, db.prepare('SELECT id FROM users WHERE username = ?').get('xueyuan').id, datePlus(date, -1))
    const withOld = await (await call(base, 'GET', '/api/v1/chests/daily', cookie)).json()
    assert.equal(withOld.pending.date, datePlus(date, -1))
  } finally {
    server.close()
  }
})

test('未打卡直接开箱 409;当天无资格也 409', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const early = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'open-early')
    assert.equal(early.status, 409)
    const noDate = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, { date: '2026-01-01' }, 'open-nodate')
    assert.equal(noDate.status, 409)
    const badDate = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, { date: '09-13' }, 'open-bad')
    assert.equal(badDate.status, 400)
  } finally {
    server.close()
  }
})

test('开箱:服务端生成并保存;同一键重放与换键重复打开都返回同一奖励;流水/审计/状态齐备', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-1')

    const first = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'open-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assertRewardInPool(firstBody.reward)
    assert.ok(firstBody.openedAt)

    const replay = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'open-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '同一幂等键重放结果完全一致')

    const again = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'open-2')
    assert.equal(again.status, 200)
    const againBody = await again.json()
    assert.equal(againBody.alreadyOpened, true)
    assert.deepEqual(againBody.reward, firstBody.reward, '换键重复打开返回已保存的同一奖励,不重新随机')

    const row = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
    assert.equal(row.status, 'opened')
    assert.ok(row.opened_at)
    assert.deepEqual(JSON.parse(row.reward_json), firstBody.reward, '奖励结果落库保存')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).n, 1, '宝箱流水只有一条')
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'chest.open'").get(userId).n >= 1, '开箱写审计')
  } finally {
    server.close()
  }
})

test('奖池:60 次开箱奖励全部落在声明范围内', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    for (let index = 0; index < 60; index += 1) insertEntitlement(db, userId, datePlus('2026-01-01', index))
    for (let index = 0; index < 60; index += 1) {
      const res = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, { date: datePlus('2026-01-01', index) }, `pool-${index}`)
      assert.equal(res.status, 201)
      assertRewardInPool((await res.json()).reward)
    }
  } finally {
    server.close()
  }
})

test('rollChestReward 单测:注入随机源定档;道具已拥有折 30 积分补偿', () => {
  // 权重前缀:points-small [0,45) / points-mid [45,70) / points-rare [70,80) / sticker [80,92) / emoji [92,100)
  const at = (roll) => {
    let first = true
    return (min) => {
      if (first) { first = false; return roll }
      return min
    }
  }
  assert.deepEqual(rollChestReward([], at(0)), { kind: 'points', tier: 'points-small', name: '星星积分', amount: 10, quantity: 10 })
  assert.equal(rollChestReward([], at(44)).amount, 10)
  assert.equal(rollChestReward([], at(45)).tier, 'points-mid')
  assert.equal(rollChestReward([], at(70)).amount, 66)

  const sticker = rollChestReward([], at(80))
  assert.equal(sticker.kind, 'item')
  assert.equal(sticker.itemId, 'skin-sun', '候选第一个')
  assert.equal(sticker.quantity, 1)

  const emoji = rollChestReward([], at(92))
  assert.equal(emoji.kind, 'item')
  assert.ok(CHEST_EMOJI_ITEMS.some((item) => item.id === emoji.itemId))

  // 全部已拥有:道具档折 30 积分
  const dupSticker = rollChestReward(ALL_CHEST_ITEM_IDS, at(80))
  assert.deepEqual(dupSticker, { kind: 'points', tier: 'skin-fallback', name: '星星积分', amount: CHEST_DUPLICATE_POINTS, quantity: CHEST_DUPLICATE_POINTS })
  const dupEmoji = rollChestReward(ALL_CHEST_ITEM_IDS, at(92))
  assert.equal(dupEmoji.tier, 'emoji-fallback')
  assert.equal(dupEmoji.amount, CHEST_DUPLICATE_POINTS)
})

test('道具全部已拥有时开箱只出积分,不发重复道具', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    for (const itemId of ALL_CHEST_ITEM_IDS) {
      db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, itemId, nowIso())
    }
    for (let index = 0; index < 20; index += 1) {
      const date = datePlus('2026-03-01', index)
      insertEntitlement(db, userId, date)
      const res = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, { date }, `dup-${index}`)
      assert.equal(res.status, 201)
      const reward = (await res.json()).reward
      assert.equal(reward.kind, 'points', '道具全拥有时只能出积分(含 30 补偿)')
      assertRewardInPool(reward)
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory WHERE user_id = ?').get(userId).n, ALL_CHEST_ITEM_IDS.length, '没有多发道具')
  } finally {
    server.close()
  }
})

test('购买:扣分/库存/生成占位行同事务;余额不足 409 无残留;复购与重放不重复扣', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const poor = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-0')
    assert.equal(poor.status, 409)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 0, '失败不留生成占位行')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory WHERE user_id = ?').get(userId).n, 0)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'purchase'").get(userId).n, 0)

    grantPoints(db, userId, 100)
    const bought = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-1')
    assert.equal(bought.status, 201)
    const boughtBody = await bought.json()
    assert.equal(boughtBody.points, 40)
    /* 2026-10-03 口径:贴纸是独立道具,官方透明素材即舞台素材,不再创建逐账号生成任务 */
    assert.equal(boughtBody.asset, null)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 0, '独立道具不落生成占位行')

    const ledger = db.prepare("SELECT * FROM point_ledger WHERE user_id = ? AND type = 'purchase'").get(userId)
    assert.equal(ledger.amount, -60)
    assert.ok(ledger.reference_id.startsWith('purchase:skin-sun:'), '扣分流水的 reference 带道具与唯一标识')
    assert.deepEqual(db.prepare('SELECT item_id FROM inventory WHERE user_id = ?').all(userId).map((row) => row.item_id), ['skin-sun'])
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'shop.purchase'").get(userId).n >= 1, '购买写审计')

    const replay = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-1')
    assert.deepEqual(await replay.json(), boughtBody)
    const again = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-2')
    assert.equal((await again.json()).alreadyOwned, true, '不可叠加道具不重复卖')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'purchase'").get(userId).n, 1, '复购/重放不重复扣分')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 0, '复购/重放也不落生成行')
  } finally {
    server.close()
  }
})

test('礼品兑换:redemptions(pending)+扣分同事务;余额不足 409 无残留;未知礼品 404;重放一致', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const unknown = await call(base, 'POST', '/api/v1/redemptions', cookie, { giftId: 'not-a-gift' }, 'rd-0')
    assert.equal(unknown.status, 404)

    const poor = await call(base, 'POST', '/api/v1/redemptions', cookie, { giftId: 'gift-special-score' }, 'rd-1')
    assert.equal(poor.status, 409)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM redemptions WHERE user_id = ?').get(userId).n, 0, '失败回滚无残留')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'redemption'").get(userId).n, 0)

    grantPoints(db, userId, 500)
    const gift = GIFT_ITEMS.find((item) => item.id === 'gift-special-score')
    const done = await call(base, 'POST', '/api/v1/redemptions', cookie, { giftId: gift.id }, 'rd-2')
    assert.equal(done.status, 201)
    const doneBody = await done.json()
    assert.equal(doneBody.redemption.status, 'pending')
    assert.equal(doneBody.redemption.points, gift.points)
    assert.equal(doneBody.points, 500 - gift.points)

    const row = db.prepare('SELECT * FROM redemptions WHERE user_id = ?').get(userId)
    assert.equal(row.id, doneBody.redemption.id)
    assert.equal(row.item_id, gift.id)
    assert.equal(row.status, 'pending')
    const ledger = db.prepare("SELECT * FROM point_ledger WHERE user_id = ? AND type = 'redemption'").get(userId)
    assert.equal(ledger.amount, -gift.points)
    assert.equal(ledger.reference_id, `redemption:${row.id}`)
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'shop.redeem'").get(userId).n >= 1, '兑换写审计')

    const replay = await call(base, 'POST', '/api/v1/redemptions', cookie, { giftId: gift.id }, 'rd-2')
    assert.deepEqual(await replay.json(), doneBody, '重放返回同一兑换单')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM redemptions WHERE user_id = ?').get(userId).n, 1)

    const small = GIFT_ITEMS.find((item) => item.id === 'gift-snacks')
    const second = await call(base, 'POST', '/api/v1/redemptions', cookie, { giftId: small.id }, 'rd-3')
    assert.equal(second.status, 201)
    assert.equal((await second.json()).points, 500 - gift.points - small.points, '余额按流水实时计算')
  } finally {
    server.close()
  }
})

/* ══════════════════════════════════════════════════════════════════
 * P4 宝箱状态机 v2(计划 §9/§11/§18):locked|ready|opening|revealed|claimed
 * ══════════════════════════════════════════════════════════════════ */

/** 域级测试用户:带六默认角色(主角胖哒);username='ken' 时种 legacy 花名册(主角一一女王+四伙伴+六默认候选)。 */
function seedDomainUser(db, username = 'ling') {
  const userId = crypto.randomUUID()
  const now = nowIso()
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, username, 'test-hash', '铃', 'student', 'active', now, now)
  db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(userId, 'learner')
  ensureDefaultCharacters(db, { id: userId, username })
  return userId
}

/** 剧本随机源:按序返回 values,用完后重复最后一个(忽略 min/max 参数)。 */
function seqRandom(values) {
  let index = 0
  return () => {
    const value = values[Math.min(index, values.length - 1)]
    index += 1
    return value
  }
}

/** 定档奖池:纯积分(10)与纯贴纸(sticker-sun),配合剧本随机源逐位定档。 */
const POINTS_ONLY_POOL = [{ tier: 'points-fixed', kind: 'points', weight: 100, min: 10, max: 10 }]
const STICKER_ONLY_POOL = [{ tier: 'skin', kind: 'item', weight: 100, candidates: [{ id: 'skin-sun', name: '星光皮肤' }] }]

test('v2 状态机:5 状态全迁移矩阵与定义一致,关键合法/非法边抽查', () => {
  for (const from of CHEST_V2_STATES) {
    for (const to of CHEST_V2_STATES) {
      assert.equal(canChestTransition(from, to), (CHEST_V2_TRANSITIONS[from] ?? []).includes(to), `${from} → ${to}`)
    }
  }
  assert.ok(canChestTransition('locked', 'ready'))
  assert.ok(canChestTransition('ready', 'opening'))
  assert.ok(canChestTransition('ready', 'revealed'), '可跳过摇晃动画')
  assert.ok(canChestTransition('ready', 'claimed'), '动画可跳过但领奖确认不可跳过')
  assert.ok(canChestTransition('opening', 'claimed'))
  assert.ok(canChestTransition('revealed', 'claimed'))
  assert.deepEqual(CHEST_V2_STATES, ['locked', 'ready', 'opening', 'revealed', 'claimed'])
  assert.deepEqual(CHEST_V2_TRANSITIONS.claimed, [], 'claimed 为当日终态')
  assert.equal(canChestTransition('claimed', 'comic-generating'), false)
  assert.equal(canChestTransition('comic-failed', 'comic-generating'), false)
  assert.ok(!canChestTransition('claimed', 'revealed'), '已领不可退回')
  assert.ok(!canChestTransition('claimed', 'opening'))
  assert.ok(!canChestTransition('revealed', 'opening'), '不可逆')
  assert.ok(!canChestTransition('opening', 'ready'))
  assert.ok(!canChestTransition('locked', 'claimed'))
})

test('v2 GET daily:未打卡 locked;打卡后 ready;素材五状态 honest(missing,绝不伪造 ready);非法日期 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const lockedBody = await (await call(base, 'GET', '/api/v1/chests/v2/daily', cookie)).json()
    assert.equal(lockedBody.state, 'locked')
    assert.equal(lockedBody.reward, null)
    assert.equal(lockedBody.characterSnapshot, null)
    assert.deepEqual(lockedBody.assets.map((asset) => asset.state), ['closed', 'shaking', 'ajar', 'open', 'reward-reveal'])
    assert.ok(lockedBody.assets.every((asset) => asset.status === 'missing'), '无素材任务时 honest missing,前端 CSS 降级')

    const bad = await call(base, 'GET', '/api/v1/chests/v2/daily?date=09-13', cookie)
    assert.equal(bad.status, 400)

    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-v2-1')
    const ready = await (await call(base, 'GET', '/api/v1/chests/v2/daily', cookie)).json()
    assert.equal(ready.state, 'ready')
    assert.equal(ready.date, date)
    assert.equal(Object.hasOwn(ready, 'comic'), false)
    const otherDay = await (await call(base, 'GET', `/api/v1/chests/v2/daily?date=${datePlus(date, -3)}`, cookie)).json()
    assert.equal(otherDay.state, 'locked', '往日无资格仍为 locked')
  } finally {
    server.close()
  }
})

test('v2 begin-open:未打卡 409;缺幂等键 400;ready→opening 落库并入队五状态素材;同键重放一致;换键重复返回当前状态', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    const early = await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'bo-early')
    assert.equal(early.status, 409)

    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-v2-2')
    const noKey = await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {})
    assert.equal(noKey.status, 400, '缺 Idempotency-Key 一律 400')

    const first = await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'bo-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.state, 'opening')
    assert.ok(firstBody.openedAt)
    assert.ok(firstBody.assets.every((asset) => asset.status === 'queued'), '素材已入队,生成中 honest queued')

    const row = db.prepare('SELECT * FROM chest_v2_states WHERE user_id = ? AND date = ?').get(userId, date)
    assert.equal(row.state, 'opening')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'chest'").get(userId).n, 5, '五状态素材任务各一行')
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'chest.begin-open'").get(userId).n >= 1, '写审计')

    const replay = await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'bo-1')
    assert.deepEqual(await replay.json(), firstBody, '同键重放结果完全一致')
    const again = await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'bo-2')
    assert.equal(again.status, 200)
    assert.equal((await again.json()).alreadyOpening, true)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'chest'").get(userId).n, 5, '重复 begin 不重复入队')
  } finally {
    server.close()
  }
})

test('v2 reveal:定奖落库不入账;换键重复返回同一奖励不重随机;断网恢复后 GET 状态一致;主角快照写入', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-v2-3')
    await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'bo-rv')

    const first = await call(base, 'POST', '/api/v1/chests/v2/daily/reveal', cookie, {}, 'rv-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.state, 'revealed')
    assert.ok(firstBody.revealedAt)
    const reward = firstBody.reward
    assert.equal(reward.source, '每日宝箱')
    assert.equal(reward.version, 2)
    assert.ok(reward.points || reward.item, '主奖为积分或道具')
    if (reward.points) {
      const inTier = CHEST_POOL.some((tier) => tier.kind === 'points' && reward.points.amount >= tier.min && reward.points.amount <= tier.max)
      const isCompensation = reward.points.amount === CHEST_DUPLICATE_POINTS
      assert.ok(inTier || isCompensation, `积分主奖 ${reward.points.amount} 落在既有奖池档位或 30 补偿`)
    } else {
      const candidate = [...SHOP_ITEMS.filter((item) => item.kind === 'skin'), ...CHEST_EMOJI_ITEMS]
      assert.ok(candidate.some((item) => item.id === reward.item.itemId), '道具主奖在既有候选清单内')
    }
    assert.equal(reward.card, null, '漫画卡池已退役,新宝箱不再抽卡')
    if (reward.egg?.eggId) assert.ok(CHEST_V2_EGG_POOL.some((egg) => egg.id === reward.egg.eggId), '彩蛋必在彩蛋池内')
    assert.ok(firstBody.characterSnapshot, '主角快照已写入(角色反应台词用)')
    assert.equal(firstBody.characterSnapshot.name, '胖哒', '新学员默认主角胖哒')

    // reveal 只定奖,绝不入账
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).n, 0, 'reveal 不加积分')
    const row = db.prepare('SELECT * FROM chest_v2_states WHERE user_id = ? AND date = ?').get(userId, date)
    assert.equal(row.state, 'revealed')
    assert.ok(row.reward_json)

    // 换键重复:返回已保存的同一奖励,不重新随机
    const again = await call(base, 'POST', '/api/v1/chests/v2/daily/reveal', cookie, {}, 'rv-2')
    assert.equal(again.status, 200)
    const againBody = await again.json()
    assert.equal(againBody.alreadyRevealed, true)
    assert.deepEqual(againBody.reward, reward)

    // 断网恢复:重新 GET,状态与奖励逐字段一致
    const restored = await (await call(base, 'GET', '/api/v1/chests/v2/daily', cookie)).json()
    assert.equal(restored.state, 'revealed')
    assert.deepEqual(restored.reward, reward)
    assert.equal(restored.characterSnapshot.name, '胖哒')
  } finally {
    server.close()
  }
})

test('v2 claim:全流程领奖入账;同键重放一致;换键 alreadyClaimed 不重复加分;旧端点同步识别已领', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-v2-4')
    await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'cl-bo')
    await call(base, 'POST', '/api/v1/chests/v2/daily/reveal', cookie, {}, 'cl-rv')

    const first = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, {}, 'cl-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.state, 'claimed')
    assert.ok(firstBody.claimedAt)
    const reward = firstBody.reward
    assert.ok(reward.outcome, 'claim 后奖励带 outcome(入账结果)')
    assert.equal(firstBody.points, 20 + reward.outcome.pointsCredited, '打卡 20 + 宝箱入账,只加一次')

    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest' AND reference_id = ?").get(userId, `chest:${date}`).n,
      1, '主奖流水只有一条',
    )
    const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
    assert.equal(entitlement.status, 'opened', 'v2 领奖后旧资格行同步 opened')
    assert.ok(JSON.parse(entitlement.reward_json).v2, '旧资格行写入 v2 兼容奖励')

    const replay = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, {}, 'cl-1')
    assert.deepEqual(await replay.json(), firstBody, '同键重放结果完全一致')

    const again = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, {}, 'cl-2')
    assert.equal(again.status, 200)
    const againBody = await again.json()
    assert.equal(againBody.alreadyClaimed, true)
    assert.equal(againBody.points, firstBody.points, '换键重复 claim 积分不变')
    assert.equal(
      db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).s,
      reward.outcome.pointsCredited, '宝箱总入账不变',
    )

    // 旧端点互认:v2 已领后旧 open 不再发奖,旧 daily 视图已开
    const oldOpen = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'old-open-after-v2')
    assert.equal(oldOpen.status, 200)
    assert.equal((await oldOpen.json()).alreadyOpened, true)
    const oldDaily = await (await call(base, 'GET', '/api/v1/chests/daily', cookie)).json()
    assert.equal(oldDaily.today.status, 'opened')
    assert.equal(oldDaily.pending, null)

    const view = await (await call(base, 'GET', '/api/v1/chests/v2/daily', cookie)).json()
    assert.equal(view.state, 'claimed')
    assert.deepEqual(view.reward, reward, '断网恢复后奖励与 outcome 一致')
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'chest.claim'").get(userId).n >= 1, '领奖写审计')
  } finally {
    server.close()
  }
})

test('v2 跳过动画仍完成领奖:打卡后直接 claim;此后 begin/reveal 诚实返回已领;非法日期 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-v2-5')

    const claim = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, {}, 'skip-1')
    assert.equal(claim.status, 201)
    const body = await claim.json()
    assert.equal(body.state, 'claimed', 'ready 直接 claim 合法(动画可跳过,确认不可跳过)')
    assert.ok(body.reward.outcome)
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest' AND reference_id = ?").get(userId, `chest:${date}`).n,
      1, '跳过动画也只入账一次',
    )

    const begin = await call(base, 'POST', '/api/v1/chests/v2/daily/begin-open', cookie, {}, 'skip-bo')
    assert.equal(begin.status, 200)
    assert.equal((await begin.json()).state, 'claimed', '已领后 begin 诚实返回当前状态')
    const reveal = await call(base, 'POST', '/api/v1/chests/v2/daily/reveal', cookie, {}, 'skip-rv')
    assert.equal(reveal.status, 200)
    assert.equal((await reveal.json()).alreadyClaimed, true)

    const badDate = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, { date: '13-01' }, 'skip-bad')
    assert.equal(badDate.status, 400)
  } finally {
    server.close()
  }
})

test('v2 与旧流程互认:旧 open 已领的宝箱,v2 claim/begin 收编(adopted v1-open),绝不重复发奖', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 30 }, 'ci-v2-6')
    const oldOpen = await call(base, 'POST', '/api/v1/chests/daily/open', cookie, {}, 'old-open-first')
    assert.equal(oldOpen.status, 201)

    const claim = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, {}, 'v2-after-old')
    assert.equal(claim.status, 200)
    const body = await claim.json()
    assert.equal(body.alreadyClaimed, true)
    assert.equal(body.state, 'claimed')
    assert.equal(body.adoptedFrom, 'v1-open')
    assert.ok(body.reward.adoptedFromV1, '收编奖励带 v1 标记')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).n, 1, '旧流程流水仍只有一条,不重复发奖')

    const row = db.prepare('SELECT * FROM chest_v2_states WHERE user_id = ? AND date = ?').get(userId, date)
    assert.equal(row.state, 'claimed')
    assert.equal(row.adopted_from, 'v1-open')
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'chest.adopt-legacy'").get(userId).n >= 1, '收编写审计')

    const view = await (await call(base, 'GET', '/api/v1/chests/v2/daily', cookie)).json()
    assert.equal(view.state, 'claimed')
  } finally {
    server.close()
  }
})

test('v2 roll 单测:注入随机源定档;卡牌未接入不抽卡;彩蛋区间正确;缺主奖依赖抛 CHEST_DEPS_MISSING', () => {
  const rollPrimary = () => ({ kind: 'points', tier: 'points-small', name: '星星积分', amount: 15, quantity: 15 })
  const hit = rollChestRewardV2({ rollPrimary, randomInt: seqRandom([5, 1, 80]), cardAvailable: true })
  assert.deepEqual(hit.primary, { kind: 'points', tier: 'points-small', name: '星星积分', amount: 15, quantity: 15 })
  assert.equal(hit.egg.eggId, CHEST_V2_EGG_POOL[1].id, '彩蛋 roll 5 < 10 命中,挑选第 2 枚')
  assert.equal(hit.card.rarity, 'rare', 'rarity roll 80 ∈ [70,95) → rare')

  const miss = rollChestRewardV2({ rollPrimary, randomInt: seqRandom([50]), cardAvailable: true })
  assert.equal(miss.egg, null, '彩蛋 roll 50 ≥ 10 未命中')
  assert.equal(miss.card.rarity, 'common')

  const noCard = rollChestRewardV2({ rollPrimary, randomInt: seqRandom([50]), cardAvailable: false })
  assert.equal(noCard.card, null, '卡牌模块未接入不抽卡')

  const special = rollChestRewardV2({ rollPrimary, randomInt: seqRandom([50, 99]), cardAvailable: true })
  assert.equal(special.card.rarity, 'special')

  assert.throws(() => rollChestRewardV2({}), (error) => error.code === 'CHEST_DEPS_MISSING')
})

test('v2 道具重复转积分:reveal 与 claim 之间道具被拥有,claim 折 30 积分补偿且不再发道具', () => {
  const db = openDatabase(':memory:')
  const userId = seedDomainUser(db)
  const date = '2026-05-01'
  insertEntitlement(db, userId, date)
  // 剧本:主奖定档贴纸(0 → sticker 档,0 → 第一个候选),彩蛋 roll 50 未命中
  const deps = { rollChestReward, chestPool: STICKER_ONLY_POOL, duplicatePoints: CHEST_DUPLICATE_POINTS, randomInt: seqRandom([0, 0, 50]) }
  const revealed = revealChestV2(db, userId, date, deps)
  assert.equal(revealed.status, 201)
  assert.equal(revealed.body.reward.item.itemId, 'skin-sun')

  // 竞态:claim 之前该道具已被拥有(别处买到)
  db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'skin-sun', nowIso())
  const claimed = claimChestV2(db, userId, date, deps)
  assert.equal(claimed.status, 201)
  const outcome = claimed.body.reward.outcome
  assert.equal(outcome.itemGranted, false)
  assert.equal(outcome.itemDuplicatePoints, CHEST_DUPLICATE_POINTS)
  assert.equal(outcome.pointsCredited, CHEST_DUPLICATE_POINTS)
  assert.equal(db.prepare('SELECT amount FROM point_ledger WHERE user_id = ? AND reference_id = ?').get(userId, `chest-v2-item-dup:${date}`).amount, CHEST_DUPLICATE_POINTS)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory WHERE user_id = ?').get(userId).n, 1, '不重复发道具')
})

test('v2 漫画奖池退役:新 reveal/claim 只发既有主奖和彩蛋,不调用选卡或发卡', () => {
  const db = openDatabase(':memory:')
  const userId = seedDomainUser(db)
  const date = '2026-05-02'
  insertEntitlement(db, userId, date)
  const deps = {
    rollChestReward, chestPool: POINTS_ONLY_POOL, randomInt: seqRandom([0, 0, 0, 0]),
    pickCardForGrant: () => { throw new Error('退役奖池不应选卡') },
    grantCard: () => { throw new Error('退役奖池不应发卡') },
  }
  assert.deepEqual(CHEST_V2_CARD_POOL, [])
  const revealed = revealChestV2(db, userId, date, deps)
  assert.equal(revealed.status, 201)
  assert.equal(revealed.body.reward.card, null)
  assert.equal(revealed.body.reward.points.amount, 10)
  assert.equal(revealed.body.reward.egg.eggId, CHEST_V2_EGG_POOL[0].id)
  const claimed = claimChestV2(db, userId, date, deps)
  assert.equal(claimed.status, 201)
  assert.equal(claimed.body.reward.outcome.cardStatus, 'absent')
  assert.equal(claimed.body.reward.outcome.pointsCredited, 10)
  assert.equal(claimed.body.reward.outcome.eggGranted, true)
  assert.equal(claimed.body.points, 10)
  const again = claimChestV2(db, userId, date, deps)
  assert.equal(again.body.alreadyClaimed, true)
  assert.equal(again.body.points, 10)
})

test('v2 已揭晓漫画卡不再发放:HTTP claim 保留主奖和彩蛋,同键与换键重试不重复入账', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = '2026-05-03'
    ensureCollectionSchema(db)
    insertEntitlement(db, userId, date)
    revealChestV2(db, userId, date, { rollChestReward, chestPool: POINTS_ONLY_POOL, randomInt: seqRandom([0, 0, 0, 0]) })
    const row = db.prepare('SELECT * FROM chest_v2_states WHERE user_id = ? AND date = ?').get(userId, date)
    const legacy = JSON.parse(row.reward_json)
    legacy.card = { rarity: 'common', spec: { sourceId: 'chest-card-pick-star', type: 'comic', title: '旧漫画卡' } }
    db.prepare('UPDATE chest_v2_states SET reward_json = ? WHERE id = ?').run(JSON.stringify(legacy), row.id)
    const response = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, { date }, 'legacy-comic-claim')
    assert.equal(response.status, 201)
    const claimed = await response.json()
    assert.deepEqual(claimed.reward.card, legacy.card, '旧数据留待显式迁移')
    assert.equal(claimed.reward.outcome.cardStatus, 'retired')
    assert.equal(claimed.reward.outcome.cardGranted, false)
    assert.equal(claimed.reward.outcome.cardCompensationPoints, 0)
    assert.equal(claimed.reward.outcome.eggGranted, true)
    assert.equal(claimed.points, 10)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM collection_cards WHERE type = 'comic'").get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_grants WHERE user_id = ?').get(userId).n, 1)
    const replay = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, { date }, 'legacy-comic-claim')
    assert.deepEqual(await replay.json(), claimed)
    const again = await call(base, 'POST', '/api/v1/chests/v2/daily/claim', cookie, { date }, 'legacy-comic-claim-again')
    const repeated = await again.json()
    assert.equal(repeated.alreadyClaimed, true)
    assert.equal(repeated.points, 10)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).n, 1)
    assert.equal(db.prepare('SELECT status FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date).status, 'opened')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_mutations WHERE user_id = ? AND client_mutation_id = ?').get(userId, 'legacy-comic-claim').n, 1)
  } finally { server.close() }
})

test('v2 非漫画旧奖励继续发卡:两用户同日幂等键隔离,重复卡补偿只入账一次', () => {
  const db = openDatabase(':memory:')
  const userA = seedDomainUser(db)
  const userB = seedDomainUser(db, 'bei')
  const beforeB = db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userB).points
  const date = '2026-05-06'
  const spec = { sourceId: 'existing-character', type: 'character', title: '已有角色卡', rarity: 'rare' }
  realGrantCard(db, userA, spec, 'already-owned')
  const deps = { rollChestReward, chestPool: POINTS_ONLY_POOL, randomInt: seqRandom([0, 0, 50]), grantCard: realGrantCard }
  for (const userId of [userA, userB]) {
    insertEntitlement(db, userId, date)
    revealChestV2(db, userId, date, { ...deps, randomInt: seqRandom([0, 0, 50]) })
    const row = db.prepare('SELECT * FROM chest_v2_states WHERE user_id = ? AND date = ?').get(userId, date)
    const bundle = JSON.parse(row.reward_json)
    bundle.card = { rarity: 'rare', spec }
    db.prepare('UPDATE chest_v2_states SET reward_json = ? WHERE id = ?').run(JSON.stringify(bundle), row.id)
  }
  const claimA = claimChestV2(db, userA, date, deps)
  assert.equal(claimA.status, 201)
  assert.equal(claimA.body.reward.outcome.cardStatus, 'duplicate')
  assert.equal(claimA.body.reward.outcome.pointsCredited, 30)
  assert.equal(claimA.body.points, 30)
  const claimB = claimChestV2(db, userB, date, deps)
  assert.equal(claimB.status, 201)
  assert.equal(claimB.body.reward.outcome.cardStatus, 'granted')
  assert.equal(claimB.body.points, beforeB + 10)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_grants WHERE idempotency_key IN (?, ?)').get(`chest-v2-card:${userA}:${date}`, `chest-v2-card:${userB}:${date}`).n, 2)
  assert.equal(claimChestV2(db, userA, date, deps).body.points, 30)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'collection-duplicate'").get(userA).n, 1)
})

test('v2 彩蛋:抽中入库存;重复彩蛋折 15 积分补偿;彩蛋全拥有时 exhausted 直接折积分', () => {
  const db = openDatabase(':memory:')
  const userId = seedDomainUser(db)
  const deps = (values) => ({ rollChestReward, chestPool: POINTS_ONLY_POOL, duplicatePoints: CHEST_DUPLICATE_POINTS, randomInt: seqRandom(values) })

  // 剧本:主奖 0 → 积分 10;金额 0;彩蛋 roll 0 < 10 命中;挑选 0 → egg-golden
  const date1 = '2026-06-01'
  insertEntitlement(db, userId, date1)
  const c1 = claimChestV2(db, userId, date1, deps([0, 0, 0, 0]))
  assert.equal(c1.status, 201)
  assert.equal(c1.body.reward.egg.eggId, 'egg-golden')
  assert.equal(c1.body.reward.outcome.eggGranted, true)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inventory WHERE user_id = ? AND item_id = 'egg-golden'").get(userId).n, 1, '彩蛋入库存')

  // 已有 egg-golden:抽中未拥有的 egg-qiqi-pick(未拥有过滤后挑选 0),claim 前被别处获得 → 重复折 15 积分补偿
  const date2 = '2026-06-02'
  insertEntitlement(db, userId, date2)
  const r2 = revealChestV2(db, userId, date2, deps([0, 0, 0, 0]))
  assert.equal(r2.body.reward.egg.eggId, 'egg-qiqi-pick')
  db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'egg-qiqi-pick', nowIso())
  const c2 = claimChestV2(db, userId, date2, deps([0, 0, 0, 0]))
  assert.equal(c2.body.reward.outcome.eggGranted, false)
  assert.equal(c2.body.reward.outcome.eggDuplicatePoints, CHEST_V2_EGG_DUPLICATE_POINTS)
  assert.equal(db.prepare('SELECT amount FROM point_ledger WHERE user_id = ? AND reference_id = ?').get(userId, `chest-v2-egg-dup:${date2}`).amount, CHEST_V2_EGG_DUPLICATE_POINTS)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inventory WHERE user_id = ? AND item_id = 'egg-qiqi-pick'").get(userId).n, 1, '重复彩蛋不重复入库存')

  // 彩蛋全拥有:roll 命中 → exhausted 直接折积分
  db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'egg-star-string', nowIso())
  const date3 = '2026-06-03'
  insertEntitlement(db, userId, date3)
  const c3 = claimChestV2(db, userId, date3, deps([0, 0, 0]))
  assert.deepEqual(c3.body.reward.egg, { exhausted: true, compensationPoints: CHEST_V2_EGG_DUPLICATE_POINTS })
  assert.equal(c3.body.reward.outcome.eggDuplicatePoints, CHEST_V2_EGG_DUPLICATE_POINTS)
})

test('v2 claimed 是终态且不暴露旧漫画字段:重复 reveal/claim 不重新随机或加积分', () => {
  const db = openDatabase(':memory:')
  try {
    const userId = seedDomainUser(db)
    const date = '2026-07-01'
    insertEntitlement(db, userId, date)
    const deps = { rollChestReward, chestPool: POINTS_ONLY_POOL, randomInt: seqRandom([0, 0, 50]) }
    const first = claimChestV2(db, userId, date, deps)
    assert.equal(first.body.state, 'claimed')
    assert.equal(Object.hasOwn(first.body, 'comic'), false)
    const ledgerCount = db.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?').get(userId).n
    const noReroll = { ...deps, randomInt: () => { throw new Error('已领取不得重新随机') } }
    assert.equal(revealChestV2(db, userId, date, noReroll).body.state, 'claimed')
    const replay = claimChestV2(db, userId, date, noReroll)
    assert.equal(replay.body.alreadyClaimed, true)
    assert.equal(replay.body.points, first.body.points)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?').get(userId).n, ledgerCount)
  } finally { db.close() }
})

test('v2 素材规格:五状态提示词含宝箱模板要素与无文字约束;ensureChestAssets 幂等;视图 honest 反映队列状态', () => {
  for (const state of CHEST_ASSET_STATES) {
    const prompt = buildChestAssetPrompt(state)
    assert.ok(prompt.includes('宝箱'), `${state} 提示词含宝箱`)
    assert.ok(prompt.includes('不生成文字'), `${state} 提示词含无文字约束(中文排版由前端叠加)`)
    assert.ok(prompt.includes('绘本'), `${state} 提示词含儿童绘本风`)
  }
  assert.ok(buildChestAssetPrompt('closed').includes('关闭'))
  assert.ok(buildChestAssetPrompt('shaking').includes('摇晃'))
  assert.ok(buildChestAssetPrompt('ajar').includes('一条缝'))
  assert.ok(buildChestAssetPrompt('open').includes('完全打开'))
  assert.ok(buildChestAssetPrompt('reward-reveal').includes('奖励'))
  assert.throws(() => buildChestAssetPrompt('boom'), (error) => error.code === 'CHEST_ASSET_STATE_UNKNOWN')

  const db = openDatabase(':memory:')
  const userId = seedDomainUser(db)
  const first = ensureChestAssets(db, userId)
  assert.equal(first.created, 5)
  const again = ensureChestAssets(db, userId)
  assert.equal(again.created, 0, '重复入队不重复建行')
  assert.equal(again.existing, 5)
  const rows = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'chest'").all(userId)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.variant).sort(), CHEST_ASSET_STATES.map((state) => `chest-${state}`).sort())
  assert.ok(rows.every((row) => row.status === 'queued'), '无 Key 环境素材保持 queued,不伪造生成成功')
  assert.ok(rows.every((row) => row.world_id === 'default'), '无世界档案时用 default 桶')

  let view = chestV2View(db, userId, '2026-08-01')
  assert.ok(view.assets.every((asset) => asset.status === 'queued' && !asset.assetPath), '生成中 honest queued,无素材路径')

  // 队列成功 → ready + 媒体路径;失败 → failed + 占位/错误码(honest,前端静态位图降级)
  db.prepare("UPDATE generated_assets SET status = 'succeeded', asset_path = 'u/w/chest-closed.webp' WHERE user_id = ? AND variant = 'chest-closed'").run(userId)
  db.prepare("UPDATE generated_assets SET status = 'failed', error_code = 'KIMI_UNAVAILABLE', fallback_path = 'placeholders/neutral-character.svg' WHERE user_id = ? AND variant = 'chest-shaking'").run(userId)
  view = chestV2View(db, userId, '2026-08-01')
  const byState = Object.fromEntries(view.assets.map((asset) => [asset.state, asset]))
  assert.equal(byState.closed.status, 'ready')
  assert.equal(byState.closed.assetPath, '/media/u/w/chest-closed.webp')
  assert.equal(byState.shaking.status, 'failed')
  assert.equal(byState.shaking.errorCode, 'KIMI_UNAVAILABLE')
  assert.equal(byState.shaking.fallbackPath, '/media/placeholders/neutral-character.svg')
  assert.equal(byState.ajar.status, 'queued')
})

test('v2 角色快照:无花名册账号(跳过种子)快照为 null,不阻塞领奖', () => {
  const db = openDatabase(':memory:')
  // 手工种一个不走 ensureDefaultCharacters 的账号(无花名册);ken 现已自动获得
  // legacy 花名册(主角一一女王),「无花名册」只可能出现在异常/旧数据账号上,
  // 此时快照必须为 null 且绝不阻塞领奖。本测试库为独立 :memory:,不动真实数据。
  const userId = crypto.randomUUID()
  const now = nowIso()
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, 'noroster', 'test-hash', '无名', 'student', 'active', now, now)
  db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(userId, 'learner')
  const date = '2026-09-01'
  insertEntitlement(db, userId, date)
  const claimed = claimChestV2(db, userId, date, { rollChestReward, chestPool: POINTS_ONLY_POOL, randomInt: seqRandom([0, 0, 50]) })
  assert.equal(claimed.status, 201)
  assert.equal(claimed.body.characterSnapshot, null, '无花名册不伪造快照')
  assert.equal(claimed.body.state, 'claimed')
})

test('v2 收编旧日期种子 claim:资格未 opened 但 chest 流水已存在 → adopted v1-claim,不重复发奖', () => {
  const db = openDatabase(':memory:')
  const userId = seedDomainUser(db)
  const date = '2026-10-01'
  insertEntitlement(db, userId, date)
  // 模拟旧 /chests/daily/claim(日期种子,保留兼容)已写流水
  db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'chest', 18, `chest:${date}`, nowIso())

  const claimed = claimChestV2(db, userId, date, { rollChestReward, chestPool: POINTS_ONLY_POOL, randomInt: seqRandom([0, 0, 50]) })
  assert.equal(claimed.status, 200)
  assert.equal(claimed.body.alreadyClaimed, true)
  assert.equal(claimed.body.adoptedFrom, 'v1-claim')
  assert.equal(claimed.body.reward.points.amount, 18, '收编奖励来自旧流水金额')
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).n, 1, '不重复发奖')
  const entitlement = db.prepare('SELECT * FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
  assert.equal(entitlement.status, 'opened', '收编后旧端点同样识别已领')
})
