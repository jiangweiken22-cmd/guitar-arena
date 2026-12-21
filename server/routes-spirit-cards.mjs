/** Spirit draws share the existing ledger, collection and idempotency transaction. */
import crypto from 'node:crypto'
import { ensureCollectionSchema, grantCard, listCollection } from './collection.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireRole, requireUser, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { getSpiritCatalog, rollSpiritCard, spiritDrawInfo, SPIRIT_DRAW_PRICE, SPIRIT_DUPLICATE_POINTS } from './spirit-catalog.mjs'
import { spiritBattleRoutes } from './spirit-battle.mjs'

const CONTEXT = Object.freeze({ method: 'POST', path: '/api/v1/spirit-cards/draw' })
const noStore = { 'cache-control': 'no-store' }
const balance = (db, userId) => db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points

export function spiritCollectionView(db, userId, catalog = getSpiritCatalog()) {
  const definitions = new Map(catalog.cards.map((card) => [card.id, card]))
  const cards = listCollection(db, userId).cards.filter((card) => card.sourceId.startsWith('spirit:')).map((card) => ({
    ...card,
    // Unknown historical versions stay honest snapshots, never silently reinterpreted.
    spirit: card.sourceVersion === catalog.version ? definitions.get(card.sourceId.slice(7)) ?? null : null,
  }))
  return { catalogVersion: catalog.version, rulesVersion: catalog.rulesVersion, points: balance(db, userId), cards, total: cards.length }
}

/** Injectable RNG is only for offline tests, never accepted from HTTP. */
export function drawSpiritCard(db, userId, key, body, { catalog = getSpiritCatalog(), randomInt = crypto.randomInt } = {}) {
  if (typeof key !== 'string' || !key.trim() || key.length > 200) throw Object.assign(new Error('缺少或无效的 Idempotency-Key'), { status: 400 })
  const replay = lookupIdempotentResult(db, userId, key, body, CONTEXT)
  if (replay) return { ...replay, replayed: true }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'catalogVersion')) {
    return { status: 400, body: { error: '请求仅接受 catalogVersion', code: 'SPIRIT_REQUEST_INVALID' } }
  }
  if (body.catalogVersion !== catalog.version) return { status: 409, body: { error: '卡库已更新，请刷新后再兑换', code: 'SPIRIT_CATALOG_CHANGED' } }
  ensureCollectionSchema(db)
  try {
    return runIdempotent(db, userId, key, () => {
      const points = balance(db, userId)
      if (points < SPIRIT_DRAW_PRICE) return { status: 409, body: { error: '积分不足，再练一会儿琴吧', code: 'SPIRIT_POINTS_INSUFFICIENT', points, price: SPIRIT_DRAW_PRICE } }
      const spirit = rollSpiritCard(catalog, randomInt)
      const mutation = 'spirit-draw:' + userId + ':' + key
      db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, 'spirit-draw', -SPIRIT_DRAW_PRICE, mutation, nowIso())
      const granted = grantCard(db, userId, {
        sourceId: 'spirit:' + spirit.id, type: 'character', sourceVersion: catalog.version,
        rarity: spirit.rarity, title: spirit.title,
        description: spirit.faction + ' · ' + spirit.abilityText + '\n' + spirit.flavorText,
        imageAssetPath: spirit.artPath, duplicatePoints: SPIRIT_DUPLICATE_POINTS[spirit.rarity],
      }, mutation)
      const out = {
        catalogVersion: catalog.version, rulesVersion: catalog.rulesVersion, price: SPIRIT_DRAW_PRICE,
        card: { ...granted.card, spirit }, duplicate: granted.duplicate,
        pointsCompensation: granted.pointsCompensation, points: granted.points,
      }
      db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, 'spirit.draw', userId, JSON.stringify({ cardId: granted.card.id, spiritId: spirit.id, catalogVersion: catalog.version, price: SPIRIT_DRAW_PRICE, duplicate: granted.duplicate, pointsCompensation: granted.pointsCompensation }), nowIso())
      return { status: 200, body: out }
    }, body, CONTEXT)
  } catch (error) {
    // A concurrent process may commit the same key after the initial lookup. Its result wins.
    const committed = lookupIdempotentResult(db, userId, key, body, CONTEXT)
    if (committed) return { ...committed, replayed: true }
    throw error
  }
}

function handleCatalog(db, req, res) {
  requireUser(db, req)
  const catalog = getSpiritCatalog()
  sendJson(res, 200, { ...catalog, catalogVersion: catalog.version, draw: spiritDrawInfo(catalog) }, noStore)
}

function handleCollection(db, req, res) {
  const session = requireRole(db, req, ['learner'])
  sendJson(res, 200, spiritCollectionView(db, session.row.id), noStore)
}

async function handleDraw(db, req, res) {
  const session = requireRole(db, req, ['learner'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = drawSpiritCard(db, session.row.id, key, body)
  sendJson(res, result.status, result.body, noStore)
}

export const spiritCardRoutes = [
  { method: 'GET', path: '/api/v1/spirit-cards/catalog', handler: handleCatalog },
  { method: 'GET', path: '/api/v1/spirit-cards', handler: handleCollection },
  { method: 'POST', path: '/api/v1/spirit-cards/draw', handler: handleDraw },
  ...spiritBattleRoutes,
]
