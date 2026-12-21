/**
 * P5b 后台「内容」栏目(规格 §3.3 内容):
 * 种子化、状态机、购买/兑换/海报主题运行时阻断、引用保护(只能归档)、
 * 历史交易快照不被目录修改改写、技能可靠性限制拒绝后台修改、
 * 公共示例曲谱跨账号可读与下线收回、审计留痕。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { GIFT_ITEMS, POSTER_THEMES, SHOP_ITEMS } from './catalog.mjs'
import { nowIso, openDatabase } from './db.mjs'
import {
  createMinimaxSpeechProvider, isMp3Audio, MinimaxSpeechError, persistVoicePack,
} from './minimax-speech.mjs'
import { configureAdminContentDeps } from './routes-admin-content.mjs'
import { seedAccounts } from './seed.mjs'
import { SKILLS } from './skills-catalog.mjs'

async function startServer() {
  const mediaRoot = mkdtempSync(path.join(tmpdir(), 'tingxian-media-'))
  const prevMediaDir = process.env.MEDIA_DIR
  process.env.MEDIA_DIR = mediaRoot
  const db = openDatabase(':memory:')
  seedAccounts(db)
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const cleanup = () => {
    server.close()
    if (prevMediaDir === undefined) delete process.env.MEDIA_DIR
    else process.env.MEDIA_DIR = prevMediaDir
    rmSync(mediaRoot, { recursive: true, force: true })
  }
  return { db, server, base: `http://127.0.0.1:${server.address().port}`, mediaRoot, cleanup }
}

test('旧老师礼品兑换按原礼品回填名称，不套用新版目录', async () => {
  const { db, cleanup } = await startServer()
  try {
    const userId = db.prepare("SELECT id FROM users WHERE username = 'test'").get()?.id
    assert.ok(userId)
    const at = nowIso()
    db.prepare("INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, 'gift-snacks', 200, 'pending', ?, ?)")
      .run(crypto.randomUUID(), userId, at, at)
    db.prepare("INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, 'gift-juice', 150, 'pending', ?, ?)")
      .run(crypto.randomUUID(), userId, at, at)
    const { ensureContentSeeded } = await import('./content.mjs')
    ensureContentSeeded(db)
    assert.deepEqual(db.prepare('SELECT item_name FROM redemptions WHERE user_id = ? ORDER BY item_id').all(userId).map((row) => row.item_name), ['马克杯', '帆布袋'])
  } finally { cleanup() }
})

test('旧版同 ID 礼品种子升级为零食目录，旧订单仍叫原礼品', async () => {
  const { db, cleanup } = await startServer()
  try {
    const userId = db.prepare("SELECT id FROM users WHERE username = 'test'").get()?.id
    assert.ok(userId)
    const at = nowIso()
    db.prepare("UPDATE content_items SET title = char(21548,24358) || '帆布袋', payload_json = ?, version = 1 WHERE type = 'gift-item' AND key = 'gift-snacks'")
      .run(JSON.stringify({ points: 200 }))
    db.prepare("INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, 'gift-snacks', 200, 'pending', ?, ?)")
      .run(crypto.randomUUID(), userId, at, at)
    const { ensureContentSeeded, resolveGiftItem } = await import('./content.mjs')
    ensureContentSeeded(db)
    assert.equal(resolveGiftItem(db, 'gift-snacks').name, '音乐能量零食盒')
    assert.equal(resolveGiftItem(db, 'gift-snacks').points, 120)
    assert.equal(db.prepare('SELECT item_name FROM redemptions WHERE user_id = ?').get(userId).item_name, '帆布袋')
  } finally { cleanup() }
})

test('特别曲谱旧默认标题升级，价格状态和历史兑换快照不变且重复执行安全', async () => {
  const { db, cleanup } = await startServer()
  try {
    const userId = db.prepare("SELECT id FROM users WHERE username = 'test'").get().id
    const at = nowIso()
    db.prepare("UPDATE content_items SET title = '专属曲谱兑换券', status = 'disabled', version = 1, created_by = NULL, updated_by = NULL WHERE type = 'gift-item' AND key = 'gift-special-score'").run()
    const redemptionId = crypto.randomUUID()
    db.prepare("INSERT INTO redemptions(id, user_id, item_id, item_name, points, status, created_at, updated_at) VALUES(?, ?, 'gift-special-score', '专属曲谱兑换券', 260, 'pending', ?, ?)")
      .run(redemptionId, userId, at, at)
    const snapshot = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(redemptionId)
    const { ensureContentSeeded, resolveGiftItem } = await import('./content.mjs')

    ensureContentSeeded(db)
    const migrated = contentRow(db, 'gift-item', 'gift-special-score')
    assert.equal(resolveGiftItem(db, 'gift-special-score').name, '兑换一首老师挑选的特别曲谱')
    assert.equal(resolveGiftItem(db, 'gift-special-score').points, 260)
    assert.equal(migrated.status, 'disabled')
    assert.equal(migrated.version, 1)
    assert.deepEqual(db.prepare('SELECT * FROM redemptions WHERE id = ?').get(redemptionId), snapshot)
    ensureContentSeeded(db)
    assert.deepEqual(contentRow(db, 'gift-item', 'gift-special-score'), migrated)
  } finally { cleanup() }
})

test('特别曲谱标题迁移不覆盖后台定制名称、已编辑版本或操作者记录', async () => {
  const { db, cleanup } = await startServer()
  try {
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'ken'").get().id
    const { ensureContentSeeded } = await import('./content.mjs')
    for (const customized of [
      { title: '老师精选爵士曲谱', version: 1, updatedBy: null },
      { title: '专属曲谱兑换券', version: 2, updatedBy: null },
      { title: '专属曲谱兑换券', version: 1, updatedBy: adminId },
    ]) {
      db.prepare("UPDATE content_items SET title = ?, payload_json = ?, version = ?, updated_by = ? WHERE type = 'gift-item' AND key = 'gift-special-score'")
        .run(customized.title, JSON.stringify({ points: 520 }), customized.version, customized.updatedBy)
      const before = contentRow(db, 'gift-item', 'gift-special-score')
      ensureContentSeeded(db)
      assert.deepEqual(contentRow(db, 'gift-item', 'gift-special-score'), before)
    }
  } finally { cleanup() }
})

function call(base, method, path_, cookie, body, extraHeaders = {}) {
  return fetch(`${base}${path_}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function login(base, username, password) {
  const res = await call(base, 'POST', '/api/v1/auth/login', null, { username, password })
  assert.equal(res.status, 200, `${username} 登录失败`)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

async function reauth(base, cookie, password) {
  const res = await call(base, 'POST', '/api/v1/auth/reauth', cookie, { password })
  assert.equal(res.status, 200, '重认证失败')
}

const fakeMp3 = () => Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0])

function fakeSpeechProvider(calls, { failAt = null, delayMs = 0 } = {}) {
  return {
    id: 'minimax',
    async synthesize(input) {
      calls.push(input)
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (failAt === calls.length) throw new MinimaxSpeechError('MINIMAX_UNAVAILABLE', 'fake provider failed')
      return { bytes: fakeMp3(), durationMs: 180, modelVersion: 'speech-test' }
    },
  }
}

function contentRow(db, type, key) {
  return db.prepare('SELECT * FROM content_items WHERE type = ? AND key = ?').get(type, key)
}

/** 给 ken 充积分(直插流水),方便购买/兑换。 */
function grantPoints(db, username, amount) {
  const userId = db.prepare('SELECT id FROM users WHERE username = ?').get(username).id
  db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'bonus', amount, `seed:${crypto.randomUUID()}`, nowIso())
  return userId
}

test('种子化:道具/礼品/海报主题/技能说明进注册表(published),列表可按类型过滤', async () => {
  const { base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const res = await call(base, 'GET', '/api/v1/admin/content?pageSize=100', admin)
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.total, SHOP_ITEMS.length + GIFT_ITEMS.length + POSTER_THEMES.length + SKILLS.length)
    assert.ok(data.items.every((item) => item.status === 'published'))
    const gifts = await (await call(base, 'GET', '/api/v1/admin/content?type=gift-item', admin)).json()
    assert.equal(gifts.total, GIFT_ITEMS.length)
    /* 非管理员被拒 */
    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'GET', '/api/v1/admin/content', learner)).status, 403)
  } finally { cleanup() }
})

test('状态机:停用道具后购买 409、公开目录消失;非法迁移被拒;恢复后可买', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    grantPoints(db, 'test', 1000)
    const item = contentRow(db, 'shop-item', 'skin-sun')

    /* draft 不能直接 disabled(非法迁移) */
    db.prepare(`INSERT INTO content_items(id, type, key, title, payload_json, status, version, created_at, updated_at)
      VALUES(?, 'shop-item', 'skin-temp', '临时皮肤', '{"kind":"skin","price":10}', 'draft', 1, ?, ?)`)
      .run(crypto.randomUUID(), nowIso(), nowIso())
    const draft = contentRow(db, 'shop-item', 'skin-temp')
    const badMove = await call(base, 'POST', `/api/v1/admin/content/${draft.id}/status`, admin, { status: 'disabled' })
    assert.equal(badMove.status, 409)

    /* 停用 skin-sun → 购买 409;公开目录不含 */
    const off = await call(base, 'POST', `/api/v1/admin/content/${item.id}/status`, admin, { status: 'disabled' })
    assert.equal(off.status, 200)
    const buy = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', learner, undefined, { 'idempotency-key': crypto.randomUUID() })
    assert.equal(buy.status, 409)
    assert.match((await buy.json()).error, /已下架/)
    const catalog = await (await call(base, 'GET', '/api/v1/catalog', learner)).json()
    assert.ok(!catalog.items.some((row) => row.id === 'skin-sun'))
    assert.ok(catalog.gifts.length === GIFT_ITEMS.length && catalog.posterThemes.length === 13 && catalog.skills.length === 9)

    /* 恢复发布 → 可购买,扣注册表价格 */
    await call(base, 'POST', `/api/v1/admin/content/${item.id}/status`, admin, { status: 'published' })
    const ok = await call(base, 'POST', '/api/v1/items/skin-sun/purchase', learner, undefined, { 'idempotency-key': crypto.randomUUID() })
    assert.equal(ok.status, 201)
    assert.equal((await ok.json()).item.price, 60)
  } finally { cleanup() }
})

test('改价/改名只影响新交易:历史兑换快照不被改写', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    grantPoints(db, 'test', 1000)

    /* 先按旧价 260 兑换专属曲谱券 */
    const redeem = await call(base, 'POST', '/api/v1/redemptions', learner, { giftId: 'gift-special-score' }, { 'idempotency-key': crypto.randomUUID() })
    assert.equal(redeem.status, 201)
    const redemptionId = (await redeem.json()).redemption.id

    /* 后台改名+改价 */
    const gift = contentRow(db, 'gift-item', 'gift-special-score')
    const patch = await call(base, 'PATCH', `/api/v1/admin/content/${gift.id}`, admin, { title: '高级特别曲谱券', payload: { points: 520 } })
    assert.equal(patch.status, 200)
    assert.equal((await patch.json()).item.version, 2)

    /* 历史兑换行:积分 260、名称快照仍是旧名 */
    const row = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(redemptionId)
    assert.equal(row.points, 260)
    assert.equal(row.item_name, '兑换一首老师挑选的特别曲谱')
    const ledger = db.prepare(`SELECT amount FROM point_ledger WHERE reference_id = ?`).get(`redemption:${redemptionId}`)
    assert.equal(ledger.amount, -260)
    const adminList = await (await call(base, 'GET', '/api/v1/admin/rewards/redemptions', admin)).json()
    assert.equal(adminList.redemptions.find((r) => r.id === redemptionId).name, '兑换一首老师挑选的特别曲谱')

    /* 新兑换按新价 520、新名快照 */
    const again = await call(base, 'POST', '/api/v1/redemptions', learner, { giftId: 'gift-special-score' }, { 'idempotency-key': crypto.randomUUID() })
    assert.equal(again.status, 201)
    const second = db.prepare('SELECT * FROM redemptions WHERE id = ?').get((await again.json()).redemption.id)
    assert.equal(second.points, 520)
    assert.equal(second.item_name, '高级特别曲谱券')
  } finally { cleanup() }
})

test('引用保护:有兑换记录的礼品只能归档不能删除;无引用草稿可删', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    grantPoints(db, 'test', 500)
    await call(base, 'POST', '/api/v1/redemptions', learner, { giftId: 'gift-snacks' }, { 'idempotency-key': crypto.randomUUID() })

    const gift = contentRow(db, 'gift-item', 'gift-snacks')
    const del = await call(base, 'DELETE', `/api/v1/admin/content/${gift.id}`, admin)
    assert.equal(del.status, 409)
    assert.equal((await del.json()).code, 'content-referenced')
    /* 归档允许;归档后不能再编辑、不能兑换 */
    const arch = await call(base, 'POST', `/api/v1/admin/content/${gift.id}/status`, admin, { status: 'archived' })
    assert.equal(arch.status, 200)
    assert.equal((await call(base, 'PATCH', `/api/v1/admin/content/${gift.id}`, admin, { title: 'x' })).status, 409)
    const redeem = await call(base, 'POST', '/api/v1/redemptions', learner, { giftId: 'gift-snacks' }, { 'idempotency-key': crypto.randomUUID() })
    assert.equal(redeem.status, 409)
    /* 取消归档回 disabled */
    const back = await call(base, 'POST', `/api/v1/admin/content/${gift.id}/status`, admin, { status: 'disabled' })
    assert.equal(back.status, 200)

    /* 新建无引用草稿道具可物理删除 */
    const created = await (await call(base, 'POST', '/api/v1/admin/content', admin,
      { type: 'shop-item', key: 'skin-new', title: '新皮肤', payload: { kind: 'skin', price: 88 } })).json()
    assert.equal(created.item.status, 'draft')
    const delOk = await call(base, 'DELETE', `/api/v1/admin/content/${created.item.id}`, admin)
    assert.equal(delOk.status, 200)
    assert.equal(contentRow(db, 'shop-item', 'skin-new'), undefined)
  } finally { cleanup() }
})

test('技能可靠性限制:前置/验证字段 422;说明文案可改并版本+1', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const skill = contentRow(db, 'skill-content', 'chord-change')
    const forbidden = await call(base, 'PATCH', `/api/v1/admin/content/${skill.id}`, admin,
      { payload: { description: 'x', prerequisites: [] } })
    assert.equal(forbidden.status, 422)
    assert.match((await forbidden.json()).error, /可靠性限制/)
    const ok = await call(base, 'PATCH', `/api/v1/admin/content/${skill.id}`, admin,
      { payload: { description: '先按稳一个和弦，再整体抬手移动。', teaching: '每天慢速换 4 组。' } })
    assert.equal(ok.status, 200)
    const item = (await ok.json()).item
    assert.equal(item.version, 2)
    assert.equal(item.payload.teaching, '每天慢速换 4 组。')
    /* 公开目录带出教学文案 */
    const learner = await login(base, 'test', 'test')
    const catalog = await (await call(base, 'GET', '/api/v1/catalog', learner)).json()
    assert.equal(catalog.skills.find((row) => row.id === 'chord-change').teaching, '每天慢速换 4 组。')
  } finally { cleanup() }
})

test('海报主题停用后新海报 409(theme-disabled)', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    const theme = contentRow(db, 'poster-theme', 'ice-fairy')
    await call(base, 'POST', `/api/v1/admin/content/${theme.id}/status`, admin, { status: 'disabled' })
    const res = await call(base, 'POST', '/api/v1/posters/generate', learner,
      { theme: 'ice-fairy', title: '练习打卡', comment: '今天练了 30 分钟' }, { 'idempotency-key': crypto.randomUUID() })
    assert.equal(res.status, 409)
    assert.equal((await res.json()).code, 'theme-disabled')
    /* 公开目录不再含该主题 */
    const catalog = await (await call(base, 'GET', '/api/v1/catalog', learner)).json()
    assert.ok(!catalog.posterThemes.some((row) => row.id === 'ice-fairy'))
    assert.equal(catalog.posterThemes.length, 12)
  } finally { cleanup() }
})

test('公共示例曲谱:发布后跨账号可读源图,归档后收回;列表进公开目录', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    /* ken 直插一份曲谱 + 真实源图文件 */
    const kenId = db.prepare('SELECT id FROM users WHERE username = ?').get('ken').id
    const scoreId = crypto.randomUUID()
    const rel = `${kenId}/score-demo.png`
    mkdirSync(path.join(mediaRoot, kenId), { recursive: true })
    writeFileSync(path.join(mediaRoot, rel), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    db.prepare(`INSERT INTO scores(id, user_id, title, score_key, source_path, draft_json, version, is_current, created_at, updated_at)
      VALUES(?, ?, '欢乐颂示范谱', 'ode-joy', ?, NULL, 1, 1, ?, ?)`)
      .run(scoreId, kenId, `/media/${rel}`, nowIso(), nowIso())

    /* 未发布前:test 读不到 */
    assert.equal((await call(base, 'GET', `/media/${rel}`, learner)).status, 404)
    /* 发布示例曲谱 */
    const created = await call(base, 'POST', '/api/v1/admin/content', admin,
      { type: 'example-score', key: scoreId, title: '欢乐颂示范谱', status: 'published' })
    assert.equal(created.status, 201)
    /* test 可读;公开目录含该示例 */
    const img = await call(base, 'GET', `/media/${rel}`, learner)
    assert.equal(img.status, 200)
    const catalog = await (await call(base, 'GET', '/api/v1/catalog', learner)).json()
    assert.equal(catalog.exampleScores.length, 1)
    assert.equal(catalog.exampleScores[0].title, '欢乐颂示范谱')
    /* key 不是已存在曲谱 → 422 */
    const bad = await call(base, 'POST', '/api/v1/admin/content', admin,
      { type: 'example-score', key: 'not-a-score', title: '不存在' })
    assert.equal(bad.status, 422)
    /* 归档 → 收回可读性 */
    const item = contentRow(db, 'example-score', scoreId)
    await call(base, 'POST', `/api/v1/admin/content/${item.id}/status`, admin, { status: 'archived' })
    assert.equal((await call(base, 'GET', `/media/${rel}`, learner)).status, 404)
  } finally { cleanup() }
})

test('全部内容变更写审计(admin.content-*)', async () => {
  const { db, base, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const item = contentRow(db, 'shop-item', 'skin-moon')
    await call(base, 'PATCH', `/api/v1/admin/content/${item.id}`, admin, { payload: { kind: 'skin', price: 99 } })
    await call(base, 'POST', `/api/v1/admin/content/${item.id}/status`, admin, { status: 'disabled' })
    const actions = db.prepare(`SELECT action FROM audit_logs WHERE action LIKE 'admin.content-%' ORDER BY created_at`).all().map((row) => row.action)
    assert.deepEqual(actions, ['admin.content-update', 'admin.content-status'])
  } finally { cleanup() }
})

test('角色数拍音色包:后台审核发布,学员端只读取已发布的四个单字音频', async () => {
  const { base, mediaRoot, cleanup } = await startServer()
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    const samples = {
      one: { url: '/media/voice-packs/pangda/one.mp3', durationMs: 180 },
      two: { url: '/media/voice-packs/pangda/two.mp3', durationMs: 190 },
      three: { url: '/media/voice-packs/pangda/three.mp3', durationMs: 210 },
      four: { url: '/media/voice-packs/pangda/four.mp3', durationMs: 200 },
    }

    const invalid = await call(base, 'POST', '/api/v1/admin/content', admin, {
      type: 'metronome-voice-pack', key: 'bad-pack', title: '不安全音色包',
      payload: { characterId: 'pangda', samples: { ...samples, one: { url: 'https://evil.example/one.mp3', durationMs: 180 } } },
    })
    assert.equal(invalid.status, 422)

    const created = await call(base, 'POST', '/api/v1/admin/content', admin, {
      type: 'metronome-voice-pack', key: 'pangda-clear-v1', title: '胖哒清晰数拍',
      payload: { characterId: 'pangda', voiceId: 'official-warm', samples },
    })
    assert.equal(created.status, 201)
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/metronome/voice-packs', learner)).json()).voicePacks, [])

    const item = (await created.json()).item
    assert.equal((await call(base, 'POST', `/api/v1/admin/content/${item.id}/status`, admin, { status: 'published' })).status, 200)
    const list = await (await call(base, 'GET', '/api/v1/metronome/voice-packs', learner)).json()
    assert.equal(list.voicePacks.length, 1)
    assert.deepEqual(list.voicePacks[0], {
      id: 'pangda-clear-v1', name: '胖哒清晰数拍', characterId: 'pangda', voiceId: 'official-warm', version: 2,
      samples: [
        { beat: 1, text: '一', ...samples.one },
        { beat: 2, text: '二', ...samples.two },
        { beat: 3, text: '三', ...samples.three },
        { beat: 4, text: '四', ...samples.four },
      ],
    })
    mkdirSync(path.join(mediaRoot, 'voice-packs/pangda'), { recursive: true })
    writeFileSync(path.join(mediaRoot, 'voice-packs/pangda/one.mp3'), Buffer.from([0x49, 0x44, 0x33, 0x03]))
    const audio = await call(base, 'GET', '/media/voice-packs/pangda/one.mp3', learner)
    assert.equal(audio.status, 200)
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg')
  } finally { cleanup() }
})

test('MiniMax 数拍生成:权限、重认证、四段落盘、草稿审核门与幂等重放', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  const calls = []
  configureAdminContentDeps({ mediaDir: mediaRoot, speechProvider: fakeSpeechProvider(calls) })
  const body = { key: 'pangda-generated-v1', title: '胖哒生成数拍', characterId: 'pangda', voiceId: 'voice-pangda' }
  const endpoint = '/api/v1/admin/content/voice-packs/generate'
  try {
    const admin = await login(base, 'ken', '123456')
    const learner = await login(base, 'test', 'test')
    assert.equal((await call(base, 'POST', endpoint, null, body, { 'idempotency-key': 'voice-auth-1' })).status, 401)
    assert.equal((await call(base, 'POST', endpoint, learner, body, { 'idempotency-key': 'voice-auth-2' })).status, 403)
    const needsReauth = await call(base, 'POST', endpoint, admin, body, { 'idempotency-key': 'voice-auth-3' })
    assert.equal(needsReauth.status, 403)
    assert.equal((await needsReauth.json()).code, 'reauth-required')
    await reauth(base, admin, '123456')
    assert.equal((await call(base, 'POST', endpoint, admin, body)).status, 400, '付费生成必须带幂等键')
    assert.equal(calls.length, 0, '所有入口守卫都必须在 provider 前完成')

    const first = await call(base, 'POST', endpoint, admin, body, { 'idempotency-key': 'voice-generate-1' })
    assert.equal(first.status, 201)
    const created = await first.json()
    assert.equal(created.item.status, 'draft')
    assert.deepEqual(calls.map((call_) => call_.text), ['一', '二', '三', '四'])
    assert.ok(calls.every((call_) => call_.voiceId === body.voiceId))
    const packDir = path.join(mediaRoot, 'voice-packs', body.key, 'v1')
    assert.deepEqual(readdirSync(packDir).sort(), ['four.mp3', 'one.mp3', 'three.mp3', 'two.mp3'])
    for (const name of readdirSync(packDir)) assert.ok(isMp3Audio(readFileSync(path.join(packDir, name))))
    assert.deepEqual((await (await call(base, 'GET', '/api/v1/metronome/voice-packs', learner)).json()).voicePacks, [])
    assert.equal((await call(base, 'GET', created.item.payload.samples.one.url, learner)).status, 404)

    const replay = await call(base, 'POST', endpoint, admin, body, { 'idempotency-key': 'voice-generate-1' })
    assert.equal(replay.status, 201)
    assert.equal((await replay.json()).item.id, created.item.id)
    assert.equal(calls.length, 4, '重放不再次触发付费调用')
    const mismatch = await call(base, 'POST', endpoint, admin, { ...body, title: '不同请求体' }, { 'idempotency-key': 'voice-generate-1' })
    assert.equal(mismatch.status, 409)
    assert.equal(calls.length, 4)

    assert.equal((await call(base, 'POST', `/api/v1/admin/content/${created.item.id}/status`, admin, { status: 'published' })).status, 200)
    const list = await (await call(base, 'GET', '/api/v1/metronome/voice-packs', learner)).json()
    assert.equal(list.voicePacks[0].id, body.key)
    const media = await call(base, 'GET', created.item.payload.samples.one.url, learner)
    assert.equal(media.status, 200)
    assert.equal(media.headers.get('content-type'), 'audio/mpeg')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.voice-pack-generate'").get().n, 1)
  } finally {
    configureAdminContentDeps({ mediaDir: undefined, speechProvider: undefined, fetchImpl: undefined })
    cleanup()
  }
})

test('MiniMax 数拍生成:同 pack 串行、同幂等键异体不重复付费、失败无部分目录', async () => {
  const { db, base, mediaRoot, cleanup } = await startServer()
  const calls = []
  configureAdminContentDeps({ mediaDir: mediaRoot, speechProvider: fakeSpeechProvider(calls, { delayMs: 5 }) })
  const endpoint = '/api/v1/admin/content/voice-packs/generate'
  const body = { key: 'concurrent-pack', title: '并发音色包', characterId: 'pangda', voiceId: 'voice-pangda' }
  try {
    const admin = await login(base, 'ken', '123456')
    await reauth(base, admin, '123456')
    const [first, samePack] = await Promise.all([
      call(base, 'POST', endpoint, admin, body, { 'idempotency-key': 'voice-concurrent-a' }),
      call(base, 'POST', endpoint, admin, body, { 'idempotency-key': 'voice-concurrent-b' }),
    ])
    assert.deepEqual([first.status, samePack.status].sort(), [201, 409])
    assert.equal(calls.length, 4, '不同幂等键生成同 pack 也只能付费一次')

    const sameKeyBodyA = { ...body, key: 'request-race-a', title: '请求体 A' }
    const sameKeyBodyB = { ...body, key: 'request-race-b', title: '请求体 B' }
    const before = calls.length
    const [sameKeyA, sameKeyB] = await Promise.all([
      call(base, 'POST', endpoint, admin, sameKeyBodyA, { 'idempotency-key': 'voice-same-request-key' }),
      call(base, 'POST', endpoint, admin, sameKeyBodyB, { 'idempotency-key': 'voice-same-request-key' }),
    ])
    assert.deepEqual([sameKeyA.status, sameKeyB.status].sort(), [201, 409])
    assert.equal(calls.length, before + 4, '同幂等键异体竞态只能生成其中一份')

    const failedCalls = []
    configureAdminContentDeps({ speechProvider: fakeSpeechProvider(failedCalls, { failAt: 3 }) })
    const failedBody = { ...body, key: 'failed-pack', title: '失败音色包' }
    const failed = await call(base, 'POST', endpoint, admin, failedBody, { 'idempotency-key': 'voice-failed' })
    assert.equal(failed.status, 502)
    assert.equal(failedCalls.length, 3)
    assert.equal(existsSync(path.join(mediaRoot, 'voice-packs', failedBody.key)), false)
    assert.equal(contentRow(db, 'metronome-voice-pack', failedBody.key), undefined)
    assert.ok(!readdirSync(path.join(mediaRoot, 'voice-packs')).some((name) => name.startsWith('.voice-pack-stage-')))
  } finally {
    configureAdminContentDeps({ mediaDir: undefined, speechProvider: undefined, fetchImpl: undefined })
    cleanup()
  }
})

test('MiniMax 数拍生成:符号链接媒体根在预检阶段拒绝且 provider 零调用', async () => {
  const { base, mediaRoot, cleanup } = await startServer()
  const outside = mkdtempSync(path.join(tmpdir(), 'tingxian-voice-outside-'))
  const rootLink = path.join(path.dirname(mediaRoot), `tingxian-voice-link-${crypto.randomUUID()}`)
  const calls = []
  symlinkSync(outside, rootLink)
  configureAdminContentDeps({ mediaDir: rootLink, speechProvider: fakeSpeechProvider(calls) })
  try {
    const admin = await login(base, 'ken', '123456')
    await reauth(base, admin, '123456')
    const res = await call(base, 'POST', '/api/v1/admin/content/voice-packs/generate', admin,
      { key: 'linked-pack', title: '链接音色包', characterId: 'pangda', voiceId: 'voice-pangda' },
      { 'idempotency-key': 'voice-linked' })
    assert.equal(res.status, 503)
    assert.equal((await res.json()).code, 'VOICE_PACK_STORAGE_UNAVAILABLE')
    assert.equal(calls.length, 0)
    assert.deepEqual(readdirSync(outside), [])
  } finally {
    configureAdminContentDeps({ mediaDir: undefined, speechProvider: undefined, fetchImpl: undefined })
    rmSync(rootLink, { force: true })
    rmSync(outside, { recursive: true, force: true })
    cleanup()
  }
})

test('MiniMax 数拍生成:目标 pack 符号链接拒绝且既不调用 provider 也不删除外部内容', async () => {
  const { base, mediaRoot, cleanup } = await startServer()
  const outside = mkdtempSync(path.join(tmpdir(), 'tingxian-voice-pack-outside-'))
  writeFileSync(path.join(outside, 'keep.txt'), 'keep')
  mkdirSync(path.join(mediaRoot, 'voice-packs'), { recursive: true })
  symlinkSync(outside, path.join(mediaRoot, 'voice-packs', 'linked-pack'))
  symlinkSync(path.join(outside, 'missing'), path.join(mediaRoot, 'voice-packs', 'dangling-pack'))
  const calls = []
  configureAdminContentDeps({ mediaDir: mediaRoot, speechProvider: fakeSpeechProvider(calls) })
  try {
    const admin = await login(base, 'ken', '123456')
    await reauth(base, admin, '123456')
    const res = await call(base, 'POST', '/api/v1/admin/content/voice-packs/generate', admin,
      { key: 'linked-pack', title: '链接音色包', characterId: 'pangda', voiceId: 'voice-pangda' },
      { 'idempotency-key': 'voice-linked-pack' })
    assert.equal(res.status, 503)
    assert.equal((await res.json()).code, 'VOICE_PACK_STORAGE_UNAVAILABLE')
    assert.equal(calls.length, 0)
    assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep')
    const dangling = await call(base, 'POST', '/api/v1/admin/content/voice-packs/generate', admin,
      { key: 'dangling-pack', title: '悬空链接音色包', characterId: 'pangda', voiceId: 'voice-pangda' },
      { 'idempotency-key': 'voice-dangling-pack' })
    assert.equal(dangling.status, 503)
    assert.equal((await dangling.json()).code, 'VOICE_PACK_STORAGE_UNAVAILABLE')
    assert.equal(calls.length, 0, '悬空符号链接也必须在任何付费调用前拒绝')
  } finally {
    configureAdminContentDeps({ mediaDir: undefined, speechProvider: undefined, fetchImpl: undefined })
    rmSync(outside, { recursive: true, force: true })
    cleanup()
  }
})

test('MiniMax speech provider:同步 T2A 请求契约、响应校验与 Key 脱敏', async () => {
  const requests = []
  const env = {
    MINIMAX_API_KEY: 'speech-secret-value',
    MINIMAX_BASE_URL: 'https://speech.example.test/',
    MINIMAX_SPEECH_MODEL: 'speech-2.8-hd',
  }
  const okFetch = async (url, init) => {
    requests.push({ url, init })
    return new Response(JSON.stringify({
      data: { audio: fakeMp3().toString('hex'), status: 2 },
      extra_info: { audio_format: 'mp3', audio_size: fakeMp3().length, audio_length: 180 },
      base_resp: { status_code: 0, status_msg: 'success' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const provider = createMinimaxSpeechProvider({ env, fetchImpl: okFetch, timeoutMs: 250 })
  const result = await provider.synthesize({ text: '一', voiceId: 'voice-pangda', minDurationMs: 40, maxDurationMs: 600 })
  assert.ok(isMp3Audio(result.bytes))
  assert.equal(result.durationMs, 180)
  assert.equal(requests[0].url, 'https://speech.example.test/v1/t2a_v2')
  assert.equal(requests[0].init.headers.authorization, 'Bearer speech-secret-value')
  assert.ok(requests[0].init.signal instanceof AbortSignal)
  const payload = JSON.parse(requests[0].init.body)
  assert.equal(payload.model, 'speech-2.8-hd')
  assert.equal(payload.text, '一')
  assert.equal(payload.voice_setting.voice_id, 'voice-pangda')
  assert.deepEqual(payload.audio_setting, { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 })
  assert.equal(payload.output_format, 'hex')

  const assertCode = async (fetchImpl, code, input = {}) => {
    const candidate = createMinimaxSpeechProvider({ env, fetchImpl, timeoutMs: 50 })
    await assert.rejects(() => candidate.synthesize({ text: '一', voiceId: 'voice-pangda', ...input }), (error) => {
      assert.equal(error.code, code)
      assert.ok(!error.message.includes(env.MINIMAX_API_KEY))
      return true
    })
  }
  await assertCode(async () => new Response('{}', { status: 429 }), 'MINIMAX_RATE_LIMIT')
  await assertCode(async () => new Response(JSON.stringify({ data: null, base_resp: { status_code: 0 } }), { status: 200 }), 'MINIMAX_BAD_OUTPUT')
  await assertCode(async () => new Response(JSON.stringify({ data: { audio: 'xyz', status: 2 }, base_resp: { status_code: 0 } }), { status: 200 }), 'MINIMAX_BAD_OUTPUT')
  await assertCode(async () => new Response(JSON.stringify({ data: { audio: Buffer.from('not mp3').toString('hex'), status: 2 }, extra_info: { audio_length: 180 }, base_resp: { status_code: 0 } }), { status: 200 }), 'MINIMAX_BAD_OUTPUT')
  await assertCode(async () => new Response(JSON.stringify({ data: { audio: fakeMp3().toString('hex'), status: 2 }, extra_info: { audio_length: 601 }, base_resp: { status_code: 0 } }), { status: 200 }), 'MINIMAX_BAD_OUTPUT', { maxDurationMs: 600 })
  await assertCode(async () => new Response(JSON.stringify({ data: { audio: fakeMp3().toString('hex'), status: 2 }, extra_info: { audio_length: 180 } }), { status: 200 }), 'MINIMAX_BAD_OUTPUT')
  await assertCode(async () => { throw new Error(`failed with ${env.MINIMAX_API_KEY}`) }, 'MINIMAX_UNAVAILABLE')
  await assertCode(async () => new Promise((_resolve, reject) => setTimeout(() => reject(new DOMException('timed out', 'AbortError')), 5)), 'MINIMAX_UNAVAILABLE')
  const missingKey = createMinimaxSpeechProvider({ env: {}, fetchImpl: async () => { throw new Error('must not call') } })
  await assert.rejects(() => missingKey.synthesize({ text: '一', voiceId: 'voice-pangda' }), (error) => error.code === 'MINIMAX_UNAVAILABLE')

  const target = mkdtempSync(path.join(tmpdir(), 'tingxian-voice-persist-'))
  try {
    assert.throws(() => persistVoicePack(target, 'incomplete-pack', { one: result }), (error) => error.code === 'MINIMAX_BAD_OUTPUT')
    assert.equal(existsSync(path.join(target, 'voice-packs', 'incomplete-pack')), false)
  } finally { rmSync(target, { recursive: true, force: true }) }
})
