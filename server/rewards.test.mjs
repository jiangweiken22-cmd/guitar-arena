/** 规格 14.5 + 14.8:每日宝箱、道具购买、装备/展示台,全部事务化且幂等。 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { dailyChestRewardFor } from './catalog.mjs'
import { nowIso, openDatabase } from './db.mjs'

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

function shanghaiToday() {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

test('每日宝箱:未打卡 409;打卡后确定性出奖;重放与同日复领都不重复发奖', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const date = shanghaiToday()
    const early = await call(base, 'POST', '/api/v1/chests/daily/claim', cookie, { date }, 'chest-early')
    assert.equal(early.status, 409)

    await call(base, 'POST', '/api/v1/checkins', cookie, { date, source: 'timer', minutes: 30 }, 'checkin-1')
    const first = await call(base, 'POST', '/api/v1/chests/daily/claim', cookie, { date }, 'chest-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.deepEqual(firstBody.reward, dailyChestRewardFor([], date), '服务端出奖与确定性算法一致')

    const replay = await call(base, 'POST', '/api/v1/chests/daily/claim', cookie, { date }, 'chest-1')
    assert.deepEqual(await replay.json(), firstBody)

    const again = await call(base, 'POST', '/api/v1/chests/daily/claim', cookie, { date }, 'chest-2')
    const againBody = await again.json()
    assert.equal(againBody.alreadyClaimed, true)
    assert.equal(againBody.points, firstBody.points, '同日复领积分不变')

    const ledgerRows = db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'chest'").get(userId).n
    assert.equal(ledgerRows, 1, '宝箱流水只有一条')
  } finally {
    server.close()
  }
})

test('道具购买:积分不足 409;成功扣分入库;重放/换 key 复购都不重复扣', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const poor = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-0')
    assert.equal(poor.status, 409)

    grantPoints(db, userId, 100)
    const bought = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-1')
    assert.equal(bought.status, 201)
    const boughtBody = await bought.json()
    assert.equal(boughtBody.points, 40)

    const replay = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-1')
    assert.deepEqual(await replay.json(), boughtBody)

    const again = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-2')
    const againBody = await again.json()
    assert.equal(againBody.alreadyOwned, true)
    assert.equal(againBody.points, 40, '复购不再扣分')

    const inventory = await (await call(base, 'GET', '/api/v1/inventory', cookie)).json()
    assert.deepEqual(inventory.items.map((row) => row.itemId), ['skin-sun'])
    const purchaseRows = db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'purchase'").get(userId).n
    assert.equal(purchaseRows, 1)
    const assetRows = db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'equipment' AND variant = 'skin-sun'").get(userId).n
    assert.equal(assetRows, 0, '独立道具(贴纸)官方素材即舞台素材,不再创建逐账号生成任务')
  } finally {
    server.close()
  }
})

test('装备与展示台:未拥有 409;外观互斥替换;取下后消失;海报边框不可上台', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const notOwned = await call(base, 'POST', '/api/v1/items/skin-sun/equip', cookie, {}, 'eq-0')
    assert.equal(notOwned.status, 409)

    grantPoints(db, userId, 500)
    await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {}, 'buy-a')
    await call(base, 'POST', '/api/v1/items/skin-moon/purchase', cookie, {}, 'buy-b')

    /* 2026-10-03 §一:贴纸归皮肤槽(stage_appearance),互斥替换;不再占 wall placements */
    const equipped = await call(base, 'POST', '/api/v1/items/skin-sun/equip', cookie, {}, 'eq-1')
    assert.equal(equipped.status, 200)
    assert.equal((await equipped.json()).placement.slot, 'skin')

    await call(base, 'POST', '/api/v1/items/skin-moon/equip', cookie, {}, 'eq-2')
    const appearance = await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()
    assert.equal(appearance.appearance.length, 1)
    assert.equal(appearance.appearance[0].itemId, 'skin-moon')

    await call(base, 'POST', '/api/v1/items/skin-moon/unequip', cookie, {}, 'un-1')
    const after = await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()
    assert.equal(after.appearance.length, 0)

    const poster = await call(base, 'POST', '/api/v1/items/poster-star/equip', cookie, {}, 'eq-3')
    assert.equal(poster.status, 400, '海报边框不上展示台')
  } finally {
    server.close()
  }
})

test('自由摆放几何:PATCH 更新 scale/offset 并钳制范围;未上台 404;缺参数 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'geometry-user')
    grantPoints(db, userId, 500)
    /* 几何更新面向非外观 placements 道具(探险装备);外观道具(皮肤/边框)走 stage_appearance */
    await call(base, 'POST', '/api/v1/items/gear-tent/purchase', cookie, {}, 'geo-buy')
    await call(base, 'POST', '/api/v1/items/gear-tent/equip', cookie, {}, 'geo-eq')

    const patched = await call(base, 'PATCH', '/api/v1/stage/placements/gear-tent', cookie, { scale: 1.6, offsetX: 120, offsetY: -40 })
    assert.equal(patched.status, 200)
    const stage = await (await call(base, 'GET', '/api/v1/stage', cookie)).json()
    assert.equal(stage.placements[0].scale, 1.6)
    assert.equal(stage.placements[0].offsetX, 120)
    assert.equal(stage.placements[0].offsetY, -40)

    // 越界钳制
    await call(base, 'PATCH', '/api/v1/stage/placements/gear-tent', cookie, { scale: 99, offsetX: -9999, offsetY: 9999 })
    const clamped = await (await call(base, 'GET', '/api/v1/stage', cookie)).json()
    assert.equal(clamped.placements[0].scale, 2.5)
    assert.equal(clamped.placements[0].offsetX, -400)
    assert.equal(clamped.placements[0].offsetY, 260)

    // 未上台 404;参数缺失 400
    assert.equal((await call(base, 'PATCH', '/api/v1/stage/placements/gear-compass', cookie, { scale: 1, offsetX: 0, offsetY: 0 })).status, 404)
    assert.equal((await call(base, 'PATCH', '/api/v1/stage/placements/gear-tent', cookie, { scale: 1 })).status, 400)
  } finally {
    server.close()
  }
})

test('星桥晨曦边框合成：材料与 40 积分原子消耗，边框槽互斥且不生成角色穿戴图', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'dawn-craft')
    assert.equal((await call(base, 'POST', '/api/v1/items/frame-dawn/equip', cookie, {}, 'dawn-unowned')).status, 409)
    assert.equal((await call(base, 'POST', '/api/v1/items/frame-dawn/craft', cookie, {}, 'dawn-no-materials')).status, 409)
    const now = nowIso()
    db.prepare('INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'frame-pine', now)
    db.prepare('INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'border-firefly', now)
    grantPoints(db, userId, 39)
    assert.equal((await call(base, 'POST', '/api/v1/items/frame-dawn/craft', cookie, {}, 'dawn-no-points')).status, 409)
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/inventory', cookie)).json()).items.map((row) => row.itemId).sort(), ['border-firefly', 'border-pine'])
    grantPoints(db, userId, 1, 'test:grant-extra')

    await call(base, 'POST', '/api/v1/items/border-pine/equip', cookie, {}, 'dawn-wear-input')
    const crafted = await call(base, 'POST', '/api/v1/items/frame-dawn/craft', cookie, {}, 'dawn-craft')
    assert.equal(crafted.status, 201)
    assert.deepEqual(await crafted.json(), { itemId: 'frame-dawn', points: 0, consumed: ['border-pine', 'border-firefly'] })
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/inventory', cookie)).json()).items.map((row) => row.itemId), ['frame-dawn'])
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()).appearance, [], '已消耗的边框必须从展示台卸下')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'craft'").get(userId).n, 1)
    const replay = await call(base, 'POST', '/api/v1/items/frame-dawn/craft', cookie, {}, 'dawn-craft')
    assert.deepEqual(await replay.json(), { itemId: 'frame-dawn', points: 0, consumed: ['border-pine', 'border-firefly'] })
    const again = await call(base, 'POST', '/api/v1/items/frame-dawn/craft', cookie, {}, 'dawn-craft-again')
    assert.deepEqual(await again.json(), { alreadyCrafted: true, itemId: 'frame-dawn', points: 0 })

    const equipped = await call(base, 'POST', '/api/v1/items/frame-dawn/equip', cookie, {}, 'dawn-equip')
    assert.equal(equipped.status, 200)
    assert.deepEqual((await equipped.json()).placement, { slot: 'border', itemId: 'frame-dawn', characterId: null, characterVersion: null })
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/stage', cookie)).json()).placements, [])
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND variant = 'frame-dawn'").get(userId).n, 0)
    db.prepare('INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'border-wave', now)
    await call(base, 'POST', '/api/v1/items/border-wave/equip', cookie, {}, 'dawn-replace')
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()).appearance.map((row) => row.itemId), ['border-wave'])
  } finally {
    server.close()
  }
})

test('旧库 head 槽的合成相框迁移为唯一边框外观，不再作为头像圈显示', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'dawn-legacy')
    db.prepare('INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(userId, 'frame-dawn', nowIso())
    db.prepare(`INSERT INTO stage_placements(user_id, item_id, generated_asset_id, slot, z_index, scale, offset_x, offset_y)
      VALUES(?, 'frame-dawn', '', 'head', 70, 1, 0, 0)`).run(userId)
    const stage = await (await call(base, 'GET', '/api/v1/stage', cookie)).json()
    assert.deepEqual(stage.placements, [])
    assert.deepEqual(stage.appearance.map((row) => [row.slot, row.itemId]), [['border', 'frame-dawn']])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM stage_placements WHERE user_id = ?').get(userId).n, 0)
  } finally { server.close() }
})

test('奖励端点权限:未登录 401;缺 Idempotency-Key 400;未知道具 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const anon = await call(base, 'GET', '/api/v1/inventory', '')
    assert.equal(anon.status, 401)
    const { cookie } = await loginStudent(db, base)
    const noKey = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', cookie, {})
    assert.equal(noKey.status, 400)
    const unknown = await call(base, 'POST', '/api/v1/items/not-a-thing/purchase', cookie, {}, 'k1')
    assert.equal(unknown.status, 404)
  } finally {
    server.close()
  }
})
