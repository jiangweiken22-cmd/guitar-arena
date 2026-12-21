/**
 * P6 卡牌收藏测试:发卡幂等、重复卡转积分、宝箱优先发未拥有、favorite 幂等、
 * skill 卡不碰技能状态、无 Kimi Key 诚实失败。
 * collectionRoutes 尚未由主会话挂进 app.mjs,测试用与 app.mjs compilePath 同口径的迷你路由自行挂载,
 * 其余端点(认证/技能树)回落到 createApp。
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { runIdempotent } from './idempotency.mjs'
import {
  CARD_DUPLICATE_POINTS, ensureCollectionSchema, generateCardImage, grantCard, pickCardForGrant,
} from './collection.mjs'
import { collectionRoutes } from './routes-collection.mjs'

/* 与 app.mjs compilePath 同口径:支持 `:param` 段。 */
function compilePath(path) {
  const names = []
  const pattern = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      names.push(segment.slice(1))
      return '([^/]+)'
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { regex: new RegExp(`^${pattern}$`), names }
}

async function startServer() {
  const db = openDatabase(':memory:')
  ensureCollectionSchema(db)
  const app = createApp({ db })
  const routes = collectionRoutes.map((route) => ({ ...route, ...compilePath(route.path) }))
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    for (const route of routes) {
      if (route.method !== req.method) continue
      const match = route.regex.exec(url.pathname)
      if (!match) continue
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
      try {
        await route.handler(db, req, res, url, params)
      } catch (error) {
        /* 与 app.mjs 同一错误口径 */
        res.writeHead(error.status ?? 500, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: error.status ? error.message : '服务器开小差了，请稍后再试' }))
      }
      return
    }
    return app(req, res)
  })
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

const SPEC_PANGDA = { sourceId: 'char-pangda', type: 'character', rarity: 'rare', title: '胖哒角色卡', description: '暖心鼓励队长' }

test('grantCard 发卡:新卡入库且 imageStatus=pending(素材生成中);同键重放返回首次结果,不重复发卡、不动积分', async () => {
  const { db, server, base } = await startServer()
  try {
    const { userId } = await loginStudent(db, base)
    const first = grantCard(db, userId, SPEC_PANGDA, 'grant-1')
    assert.equal(first.granted, true)
    assert.equal(first.replayed, false)
    assert.equal(first.duplicate, false)
    assert.equal(first.pointsCompensation, 0)
    assert.equal(first.points, 0)
    assert.equal(first.card.type, 'character')
    assert.equal(first.card.rarity, 'rare')
    assert.equal(first.card.sourceVersion, 'v1', 'sourceVersion 缺省 v1')
    assert.equal(first.card.imageStatus, 'pending', '插图未生成时诚实标记素材生成中')
    assert.equal(first.card.imageAssetPath, null)
    assert.equal(first.card.isFavorite, false)
    assert.ok(first.card.obtainedAt)

    const replay = grantCard(db, userId, SPEC_PANGDA, 'grant-1')
    assert.equal(replay.replayed, true)
    assert.deepEqual(replay.card, first.card, '同键重放返回首次结果')
    assert.equal(replay.points, 0)

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_cards WHERE user_id = ?').get(userId).n, 1, '同键重放不重复发卡')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?').get(userId).n, 0, '发新卡不动积分')
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'collection.grant'").get(userId).n >= 1, '发卡写审计')
  } finally {
    server.close()
  }
})

test('重复卡转积分补偿:已有卡快照不改写,duplicateCount 递增,point_ledger 按幂等键防重', async () => {
  const { db, server, base } = await startServer()
  try {
    const { userId } = await loginStudent(db, base)
    grantCard(db, userId, SPEC_PANGDA, 'grant-1')

    /* 换键再发同 sourceId(即便 spec 试图改稀有度/标题):走重复补偿 */
    const dup = grantCard(db, userId, { ...SPEC_PANGDA, rarity: 'legendary', title: '改名试图' }, 'grant-2')
    assert.equal(dup.duplicate, true)
    assert.equal(dup.pointsCompensation, CARD_DUPLICATE_POINTS.rare, '补偿按首次获得卡的稀有度')
    assert.equal(dup.card.duplicateCount, 1)
    assert.equal(dup.card.rarity, 'rare', '重复发卡不改写已有卡快照')
    assert.equal(dup.card.title, '胖哒角色卡')
    assert.equal(dup.points, CARD_DUPLICATE_POINTS.rare)

    const ledger = db.prepare("SELECT * FROM point_ledger WHERE user_id = ? AND type = 'collection-duplicate'").all(userId)
    assert.equal(ledger.length, 1)
    assert.equal(ledger[0].amount, CARD_DUPLICATE_POINTS.rare)
    assert.equal(ledger[0].reference_id, 'collection-duplicate:grant-2')
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'collection.grant'").get(userId).n >= 2, '重复补偿也写审计')

    const replay = grantCard(db, userId, SPEC_PANGDA, 'grant-2')
    assert.equal(replay.replayed, true)
    assert.equal(replay.card.duplicateCount, 1, '重放不重复累加 duplicateCount')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'collection-duplicate'").get(userId).n, 1, '重放不重复加积分')

    const third = grantCard(db, userId, SPEC_PANGDA, 'grant-3')
    assert.equal(third.card.duplicateCount, 2)
    assert.equal(third.points, CARD_DUPLICATE_POINTS.rare * 2)

    const custom = grantCard(db, userId, { ...SPEC_PANGDA, duplicatePoints: 55 }, 'grant-4')
    assert.equal(custom.pointsCompensation, 55, 'duplicatePoints 覆盖默认补偿')
    assert.equal(custom.points, CARD_DUPLICATE_POINTS.rare * 2 + 55)
  } finally {
    server.close()
  }
})

test('宝箱优先发未拥有卡:有未拥有候选时已拥有卡永不中选;全部已拥有回落全集;空候选返回 null', async () => {
  const { db, server, base } = await startServer()
  try {
    const { userId } = await loginStudent(db, base)
    const owned = { sourceId: 'card-a', type: 'knowledge', title: '已拥有卡' }
    grantCard(db, userId, owned, 'grant-owned')
    const candidates = [
      owned,
      { sourceId: 'card-b', type: 'knowledge', title: '未拥有B' },
      { sourceId: 'card-c', type: 'skill', title: '未拥有C' },
    ]
    for (let index = 0; index < 50; index += 1) {
      const picked = pickCardForGrant(db, userId, candidates)
      assert.notEqual(picked.sourceId, 'card-a', '还有未拥有候选时,已拥有卡不中选')
      assert.ok(['card-b', 'card-c'].includes(picked.sourceId))
    }
    for (const spec of candidates) grantCard(db, userId, spec, `grant-fill-${spec.sourceId}`)
    for (let index = 0; index < 20; index += 1) {
      const picked = pickCardForGrant(db, userId, candidates)
      assert.ok(candidates.some((spec) => spec.sourceId === picked.sourceId), '全部已拥有时回落全集,交给 grantCard 折积分')
    }
    assert.equal(pickCardForGrant(db, userId, []), null)
    assert.equal(pickCardForGrant(db, userId, [{ sourceId: 'retired', type: 'comic', title: '旧漫画卡' }]), null, '旧漫画候选不能重新进入发卡池')
    assert.equal(pickCardForGrant(db, userId, [{ title: '缺 sourceId 的坏候选' }]), null, '坏候选被过滤后等同空候选')
  } finally {
    server.close()
  }
})

test('grantCard 可嵌套在调用方事务内(宝箱 runIdempotent 场景),同键重放与外层幂等共存', async () => {
  const { db, server, base } = await startServer()
  try {
    const { userId } = await loginStudent(db, base)
    const opened = runIdempotent(db, userId, 'chest-open-1', () => {
      const granted = grantCard(db, userId, SPEC_PANGDA, 'chest-open-1:card:char-pangda')
      return { status: 201, body: { reward: { kind: 'card', card: granted.card, duplicate: granted.duplicate } } }
    }, {})
    assert.equal(opened.status, 201)
    assert.equal(opened.body.reward.card.sourceId, 'char-pangda')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_cards WHERE user_id = ?').get(userId).n, 1)

    const replay = runIdempotent(db, userId, 'chest-open-1', () => { throw new Error('不应重复执行') }, {})
    assert.equal(replay.replayed, true)
    assert.deepEqual(replay.body, opened.body, '外层幂等重放,发卡不再执行')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_cards WHERE user_id = ?').get(userId).n, 1)

    /* 外层回滚时保存点同步回滚,不留半发卡状态 */
    assert.throws(() => runIdempotent(db, userId, 'chest-open-2', () => {
      grantCard(db, userId, { sourceId: 'char-momo', type: 'character', title: '墨墨角色卡' }, 'chest-open-2:card:char-momo')
      throw new Error('外层业务失败')
    }, {}), /外层业务失败/)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM collection_cards WHERE user_id = ? AND source_id = 'char-momo'").get(userId).n, 0, '外层回滚时发卡同步回滚')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM collection_grants WHERE idempotency_key = 'chest-open-2:card:char-momo'").get().n, 0)
  } finally {
    server.close()
  }
})

test('cardSpec 校验:缺 sourceId/title、非法 type/rarity 抛 CARD_SPEC_INVALID;缺幂等键抛 CARD_KEY_REQUIRED;跨用户键冲突 409', async () => {
  const { db, server, base } = await startServer()
  try {
    const { userId } = await loginStudent(db, base)
    const { userId: otherId } = await loginStudent(db, base, 'tongxue')
    assert.throws(() => grantCard(db, userId, { type: 'character', title: 'x' }, 'k-1'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, { sourceId: 'x', type: 'nope', title: 'x' }, 'k-2'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, { sourceId: 'x', type: 'character', title: 'x', rarity: 'mythic' }, 'k-3'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, { sourceId: 'x', type: 'character' }, 'k-4'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, { sourceId: 'x', type: 'character', title: 'x', duplicatePoints: -1 }, 'k-5'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, SPEC_PANGDA, ''), (error) => error.code === 'CARD_KEY_REQUIRED')

    grantCard(db, userId, SPEC_PANGDA, 'shared-key')
    assert.throws(() => grantCard(db, otherId, SPEC_PANGDA, 'shared-key'),
      (error) => error.code === 'CARD_KEY_CONFLICT' && error.status === 409)
  } finally {
    server.close()
  }
})

test('漫画发卡退役:新旧键均拒绝,历史数据不出现在六类收藏,积分与账本不变', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const { userId: otherId } = await loginStudent(db, base, 'tongxue')
    const spec = { sourceId: 'legacy-comic', type: 'comic', title: '旧漫画卡' }
    const initial = grantCard(db, userId, { ...spec, type: 'skill' }, 'legacy-key')
    db.prepare("UPDATE collection_cards SET type = 'comic' WHERE id = ?").run(initial.card.id)
    const cached = { duplicate: false, pointsCompensation: 0, card: { ...initial.card, type: 'comic' }, points: 0 }
    db.prepare('UPDATE collection_grants SET result_json = ? WHERE idempotency_key = ?').run(JSON.stringify(cached), 'legacy-key')
    db.prepare("INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES('legacy-compensation', ?, 'collection-duplicate', 20, 'collection-duplicate:old', '2026-01-01')").run(userId)
    assert.throws(() => grantCard(db, userId, spec, 'legacy-key'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, { ...spec, type: 'skill' }, 'legacy-key'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, spec, 'new-comic-key'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, userId, { ...spec, type: 'skill' }, 'retyped-comic-key'), (error) => error.code === 'CARD_SPEC_INVALID')
    assert.throws(() => grantCard(db, otherId, spec, 'legacy-key'), (error) => error.code === 'CARD_KEY_CONFLICT' && error.status === 409)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_cards WHERE user_id = ?').get(userId).n, 1)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM collection_grants WHERE user_id = ?').get(userId).n, 1)
    assert.equal(db.prepare('SELECT SUM(amount) AS points FROM point_ledger WHERE user_id = ?').get(userId).points, 20)
    const overview = await (await call(base, 'GET', '/api/v1/collection', cookie)).json()
    assert.equal(Object.hasOwn(overview.groups, 'comic'), false)
    assert.deepEqual(overview.cards, [])
    assert.equal(overview.stats.total, 0)
    assert.equal((await call(base, 'GET', `/api/v1/collection/cards/${initial.card.id}`, cookie)).status, 404, '旧卡不再公开读取')
    assert.equal((await call(base, 'POST', `/api/v1/collection/cards/${initial.card.id}/favorite`, cookie, {}, 'retired-favorite')).status, 404)
    assert.equal(await generateCardImage(db, initial.card.id, { provider: { generate: () => { throw new Error('旧卡不得调用供应商') } } }), null)
    assert.equal(db.prepare('SELECT image_status FROM collection_cards WHERE id = ?').get(initial.card.id).image_status, 'pending')
  } finally { server.close() }
})

test('favorite 幂等:同键重放完全一致;换键重复标星保持目标态;未登录 401 / 他人卡牌 404 / 缺键 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const { cookie: otherCookie } = await loginStudent(db, base, 'tongxue')
    const { card } = grantCard(db, userId, SPEC_PANGDA, 'grant-fav')

    const noKey = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, cookie, {})
    assert.equal(noKey.status, 400, '缺 Idempotency-Key 400')

    const fav = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, cookie, {}, 'fav-1')
    assert.equal(fav.status, 200)
    const favBody = await fav.json()
    assert.equal(favBody.card.isFavorite, true)

    const replay = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, cookie, {}, 'fav-1')
    assert.equal(replay.status, 200)
    assert.deepEqual(await replay.json(), favBody, '同键重放完全一致')

    const again = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, cookie, {}, 'fav-2')
    assert.equal(again.status, 200)
    assert.equal((await again.json()).card.isFavorite, true, '换键重复标星保持 true,不报错')

    const off = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, cookie, { favorite: false }, 'fav-3')
    assert.equal((await off.json()).card.isFavorite, false)
    const offAgain = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, cookie, { favorite: false }, 'fav-4')
    assert.equal((await offAgain.json()).card.isFavorite, false, '重复取消标星幂等')

    const anon = await fetch(`${base}/api/v1/collection/cards/${card.id}/favorite`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'fav-anon' }, body: '{}',
    })
    assert.equal(anon.status, 401, '未登录 401')
    const other = await call(base, 'POST', `/api/v1/collection/cards/${card.id}/favorite`, otherCookie, {}, 'fav-other')
    assert.equal(other.status, 404, '他人卡牌 404,不暴露存在性')
    const missing = await call(base, 'POST', '/api/v1/collection/cards/not-a-card/favorite', cookie, {}, 'fav-missing')
    assert.equal(missing.status, 404)
  } finally {
    server.close()
  }
})

test('GET /collection 按类型分组+统计;GET 单卡详情;越权与未登录口径', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const { cookie: otherCookie } = await loginStudent(db, base, 'tongxue')
    grantCard(db, userId, SPEC_PANGDA, 'c-1')
    grantCard(db, userId, { sourceId: 'char-momo', type: 'character', rarity: 'rare', title: '墨墨角色卡' }, 'c-2')
    grantCard(db, userId, { sourceId: 'know-tuning', type: 'knowledge', rarity: 'common', title: '调音知识卡', imageAssetPath: 'assets/know-tuning.webp' }, 'c-3')
    grantCard(db, userId, SPEC_PANGDA, 'c-4') // 重复 → 积分补偿 + duplicateCount

    const res = await call(base, 'GET', '/api/v1/collection', cookie)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.stats.total, 3)
    assert.equal(body.stats.byType.character, 2)
    assert.equal(body.stats.byType.knowledge, 1)
    assert.equal(body.stats.byRarity.rare, 2)
    assert.equal(body.stats.byRarity.common, 1)
    assert.equal(body.stats.duplicates, 1)
    assert.equal(body.stats.favorites, 0)
    assert.equal(body.cards.length, 3)
    assert.equal(body.groups.character.length, 2)
    assert.equal(body.groups.knowledge.length, 1)
    assert.equal(body.groups.comic, undefined, '新收藏分组不再提供漫画分类')
    assert.deepEqual(Object.keys(body.groups), ['character', 'reaction', 'equipment', 'stage-prop', 'skill', 'knowledge'])

    const knowCard = body.groups.knowledge[0]
    assert.equal(knowCard.imageStatus, 'ready', '发卡时直接挂已有素材的卡为 ready')
    assert.equal(knowCard.imageAssetPath, 'assets/know-tuning.webp')

    const detail = await call(base, 'GET', `/api/v1/collection/cards/${knowCard.id}`, cookie)
    assert.equal(detail.status, 200)
    assert.equal((await detail.json()).card.id, knowCard.id)

    await call(base, 'POST', `/api/v1/collection/cards/${knowCard.id}/favorite`, cookie, {}, 'fav-x')
    const after = await (await call(base, 'GET', '/api/v1/collection', cookie)).json()
    assert.equal(after.stats.favorites, 1)

    const otherDetail = await call(base, 'GET', `/api/v1/collection/cards/${knowCard.id}`, otherCookie)
    assert.equal(otherDetail.status, 404, '他人单卡 404')
    const otherList = await (await call(base, 'GET', '/api/v1/collection', otherCookie)).json()
    assert.equal(otherList.stats.total, 0, '他人收藏册为空,账号隔离')

    const anon = await fetch(`${base}/api/v1/collection`)
    assert.equal(anon.status, 401)
  } finally {
    server.close()
  }
})

test('skill 卡只作纪念:不写 skill_evidence/ratings,不发技能积分,技能树状态不变', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const before = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()

    const result = grantCard(db, userId, {
      sourceId: 'skill-open-chords', type: 'skill', rarity: 'special',
      title: '开放和弦纪念卡', description: '纪念第一次按响开放和弦',
    }, 'grant-skill')
    assert.equal(result.duplicate, false)
    assert.equal(result.card.type, 'skill')

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM skill_evidence WHERE user_id = ?').get(userId).n, 0, '卡牌不伪造技能证据')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ratings WHERE student_id = ?').get(userId).n, 0, '卡牌不写老师评级')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type LIKE 'skill%'").get(userId).n, 0, '卡牌不发技能升级积分')

    const after = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    assert.deepEqual(after, before, '技能树状态不受 skill 卡影响')

    const list = await (await call(base, 'GET', '/api/v1/collection', cookie)).json()
    assert.equal(list.groups.skill.length, 1, 'skill 卡出现在收藏册技能分组作纪念')
  } finally {
    server.close()
  }
})

test('卡牌插图:无 MiniMax Key 诚实 failed(不落素材不伪造);注入 provider 成功则 ready;已 ready 再调用走幂等缓存', async () => {
  const { db, server, base } = await startServer()
  const savedKey = process.env.MINIMAX_API_KEY
  delete process.env.MINIMAX_API_KEY
  try {
    const { userId } = await loginStudent(db, base)
    const { card } = grantCard(db, userId, SPEC_PANGDA, 'grant-img')

    const failed = await generateCardImage(db, card.id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.errorCode, 'MINIMAX_UNAVAILABLE')
    assert.equal(failed.card.imageStatus, 'failed')
    assert.equal(failed.card.imageErrorCode, 'MINIMAX_UNAVAILABLE')
    assert.equal(failed.card.imageAssetPath, null, '失败不落素材路径,不伪造成功')
    assert.match(failed.errorMessage, /MiniMax|密钥/)
    assert.ok(
      db.prepare("SELECT COUNT(*) AS n FROM kimi_calls WHERE user_id = ? AND status = 'failed' AND error_code = 'MINIMAX_UNAVAILABLE'").get(userId).n >= 1,
      '失败落 kimi_calls 审计,不伪装成功')

    let calls = 0
    let captured = null
    const fakeProvider = {
      id: 'kimi',
      modelVersion: 'kimi-image-v1',
      generate: async (input) => {
        calls += 1
        captured = input
        return {
          assetPath: `${userId}/world/collection-card-char-pangda-abcd1234.webp`,
          modelVersion: 'kimi-image-v1', promptHash: 'ph', inputHash: 'ih',
          width: 1024, height: 1024, format: 'webp', cached: false,
        }
      },
    }
    const ready = await generateCardImage(db, card.id, { provider: fakeProvider })
    assert.equal(ready.status, 'ready')
    assert.equal(ready.modelVersion, 'kimi-image-v1')
    assert.equal(ready.card.imageStatus, 'ready')
    assert.equal(ready.card.imageAssetPath, `${userId}/world/collection-card-char-pangda-abcd1234.webp`)
    assert.equal(calls, 1)
    assert.equal(captured.task.kind, 'collection-card', '生成任务 kind 为 collection-card')
    assert.equal(captured.task.variant, 'char-pangda')
    assert.equal(captured.task.userId, userId)
    assert.equal(captured.task.generationVersion, 'v1')
    assert.equal(captured.task.idempotencyKey, `collection-card-image:${card.id}`)
    assert.match(captured.prompt, /不要出现汉字、文字、字母、数字/, '插图提示词禁止文字,卡面文字由前端排版叠加')
    assert.match(captured.prompt, /卡牌主题:胖哒角色卡/)

    const again = await generateCardImage(db, card.id, { provider: fakeProvider })
    assert.equal(again.status, 'ready')
    assert.equal(again.cached, true, '已 ready 的卡幂等返回,不再调 Kimi')
    assert.equal(calls, 1)

    assert.equal(await generateCardImage(db, 'not-a-card'), null, '卡不存在返回 null')
    assert.equal(await generateCardImage(db, card.id, { userId: 'someone-else' }), null, '非本人卡返回 null')
  } finally {
    if (savedKey === undefined) delete process.env.MINIMAX_API_KEY
    else process.env.MINIMAX_API_KEY = savedKey
    server.close()
  }
})
