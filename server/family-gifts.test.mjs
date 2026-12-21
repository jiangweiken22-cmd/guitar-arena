import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { nowIso, openDatabase } from './db.mjs'

async function setup() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  async function call(method, path, cookie = '', body = undefined, key = crypto.randomUUID()) {
    return fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json', 'idempotency-key': key }, body: body === undefined ? undefined : JSON.stringify(body) })
  }
  async function register(username) {
    const response = await call('POST', '/api/v1/auth/register', '', { username, password: 'secret66', displayName: username })
    assert.equal(response.status, 201)
    return { cookie: (response.headers.get('set-cookie') ?? '').split(';')[0], id: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
  }
  return { db, server, call, register }
}

test('家庭奖券跨设备读取、积分事务、幂等与账号隔离', async () => {
  const { db, server, call, register } = await setup()
  try {
    const a = await register('family-a')
    const b = await register('family-b')
    const defaults = await (await call('GET', '/api/v1/family-gifts', a.cookie)).json()
    assert.deepEqual(defaults.gifts.map((gift) => gift.name), ['家庭点歌券', '周末小奖励券', '家庭音乐时光券'])
    assert.ok(defaults.gifts.every((gift) => !/孩子|亲子|年龄/.test(gift.description)))
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), a.id, 'bonus', 200, 'family-seed', nowIso())
    const created = await call('POST', '/api/v1/family-gifts', a.cookie, { name: '电影夜', description: '一起看一部电影', points: 150 }, 'family-create')
    assert.equal(created.status, 201)
    const gift = (await created.json()).gift
    assert.equal((await call('POST', '/api/v1/family-gifts', a.cookie, { name: '电影夜', description: '一起看一部电影', points: 150 }, 'family-create')).status, 201)
    assert.equal((await call('GET', '/api/v1/family-gifts', b.cookie).then((response) => response.json())).gifts.some((item) => item.id === gift.id), false)
    assert.equal((await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, b.cookie, {}, 'bad-owner')).status, 404)
    const redeem = await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, a.cookie, {}, 'family-redeem')
    assert.equal(redeem.status, 201)
    const first = await redeem.json()
    assert.equal(first.points, 50)
    assert.deepEqual(await (await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, a.cookie, {}, 'family-redeem')).json(), first)
    assert.equal((await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, a.cookie, {}, 'family-too-poor')).status, 409)
    const reload = await (await call('GET', '/api/v1/family-gifts', a.cookie)).json()
    assert.equal(reload.gifts.filter((item) => item.id === gift.id).length, 1)
    assert.equal(reload.redemptions.length, 1)
    assert.equal(reload.redemptions[0].giftName, '电影夜')
    assert.equal(reload.points, 50)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'family-redemption'").get(a.id).n, 1)
    assert.equal((await call('POST', `/api/v1/family-redemptions/${first.redemption.id}/fulfill`, b.cookie, {}, 'wrong-account')).status, 404)
    assert.equal((await call('POST', `/api/v1/family-redemptions/${first.redemption.id}/fulfill`, a.cookie, {}, 'fulfill')).status, 200)
    assert.equal((await call('GET', '/api/v1/family-gifts', a.cookie).then((response) => response.json())).redemptions[0].status, 'fulfilled')
  } finally { server.close(); db.close() }
})

test('自定义家庭奖券可编辑与下架，历史兑换快照保留且内置券不可改', async () => {
  const { db, server, call, register } = await setup()
  try {
    const owner = await register('family-editor')
    const other = await register('family-other')
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), owner.id, 'bonus', 500, 'family-editor-seed', nowIso())
    const created = await call('POST', '/api/v1/family-gifts', owner.cookie, { name: '旧电影券', description: '一起看电影', points: 100 })
    const { gift } = await created.json()
    const first = await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, owner.cookie, {})
    assert.equal(first.status, 201)
    assert.equal((await first.json()).redemption.giftName, '旧电影券')
    const updated = await call('PATCH', `/api/v1/family-gifts/${gift.id}`, owner.cookie, { name: '新电影券', description: '选一部电影', points: 150 }, 'edit-once')
    assert.equal(updated.status, 200)
    assert.equal((await updated.json()).gift.name, '新电影券')
    assert.equal((await call('PATCH', `/api/v1/family-gifts/${gift.id}`, owner.cookie, { name: '新电影券', description: '选一部电影', points: 150 }, 'edit-once')).status, 200)
    assert.equal((await call('PATCH', `/api/v1/family-gifts/${gift.id}`, other.cookie, { name: '盗改', description: '盗改', points: 1 })).status, 404)
    assert.equal((await call('PATCH', '/api/v1/family-gifts/family-choose-song', owner.cookie, { name: '改内置', description: '改内置', points: 1 })).status, 404)
    const second = await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, owner.cookie, {})
    assert.equal(second.status, 201)
    assert.equal((await second.json()).redemption.giftName, '新电影券')
    assert.equal((await call('DELETE', `/api/v1/family-gifts/${gift.id}`, other.cookie)).status, 404)
    assert.equal((await call('DELETE', '/api/v1/family-gifts/family-choose-song', owner.cookie)).status, 404)
    assert.equal((await call('DELETE', `/api/v1/family-gifts/${gift.id}`, owner.cookie, undefined, 'archive-once')).status, 200)
    assert.equal((await call('DELETE', `/api/v1/family-gifts/${gift.id}`, owner.cookie, undefined, 'archive-once')).status, 200)
    assert.equal((await call('POST', `/api/v1/family-gifts/${gift.id}/redeem`, owner.cookie, {})).status, 404)
    assert.equal((await call('PATCH', `/api/v1/family-gifts/${gift.id}`, owner.cookie, { name: '重新上架', description: '不允许', points: 1 })).status, 404)
    const list = await (await call('GET', '/api/v1/family-gifts', owner.cookie)).json()
    assert.equal(list.gifts.some((item) => item.id === gift.id), false)
    assert.deepEqual(list.redemptions.map((item) => [item.giftName, item.points]), [['新电影券', 150], ['旧电影券', 100]])
    assert.equal(list.points, 250)
  } finally { server.close(); db.close() }
})

test('家庭奖券创建和编辑拒绝 JSON null', async () => {
  const { db, server, call, register } = await setup()
  try {
    const owner = await register('family-null')
    assert.equal((await call('POST', '/api/v1/family-gifts', owner.cookie, null)).status, 400)
    const created = await call('POST', '/api/v1/family-gifts', owner.cookie, { name: '电影券', description: '周末看电影', points: 100 })
    const { gift } = await created.json()
    assert.equal((await call('PATCH', `/api/v1/family-gifts/${gift.id}`, owner.cookie, null)).status, 400)
  } finally { server.close(); db.close() }
})
