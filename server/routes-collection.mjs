/**
 * P6 卡牌收藏册端点（计划 §16 卡牌接口;权限:登录用户读自己的收藏册,标星为学员 mutation）。
 *
 * - GET  /api/v1/collection:本人收藏册 —— cards 全量(obtainedAt 倒序) + groups 按类型分组
 *   (六类空组也返回空数组) + stats(total/favorites/duplicates/byType/byRarity)。
 * - GET  /api/v1/collection/cards/:id:本人单卡详情;不存在或非本人一律 404,不暴露存在性。
 * - POST /api/v1/collection/cards/:id/favorite:标星/取消标星(body.favorite 缺省 true);
 *   Idempotency-Key + runIdempotent,已是目标状态时幂等返回 200。
 *
 * 发卡不在本路由:宝箱奖池等服务端模块直接调用 collection.mjs 的 grantCard 契约(见该文件头注释)。
 * 挂载:主会话在 app.mjs 的 ROUTES 里 `...collectionRoutes`(或 install(ROUTES) 追加)。
 */

import { getCard, listCollection, setFavorite } from './collection.mjs'
import { readJson, requireUser, rolesOf, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent, withIdempotencyLock } from './idempotency.mjs'
import {
  ensureDailyKnowledgeCardMedia, generateDailyKnowledgeCard, getDailyKnowledgeCard,
  getDailyKnowledgeCardById, listDailyKnowledgeCards, setDailyKnowledgeCardFavorite,
  translateDailyKnowledgeCard,
} from './daily-knowledge-cards.mjs'
import { sendMediaFile } from './routes-media.mjs'

function handleGetCollection(db, req, res) {
  const session = requireUser(db, req)
  sendJson(res, 200, listCollection(db, session.row.id))
}

function handleGetCard(db, req, res, url, params) {
  const session = requireUser(db, req)
  const card = getCard(db, session.row.id, params.id)
  if (!card) return sendJson(res, 404, { error: '这张卡牌还没有收集到哦' })
  sendJson(res, 200, { card })
}

/** 标星是收藏册 mutation:仅学员(teacher/admin 无收藏册,口径同 routes-characters 的 requireLearner)。 */
async function handleFavoriteCard(db, req, res, url, params) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) {
    return sendJson(res, 403, { error: '老师和管理员不需要收藏卡牌哦' })
  }
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, session.row.id, key,
    () => setFavorite(db, session.row.id, params.id, body.favorite), body)
  sendJson(res, result.status, result.body)
}

function requireLearner(db, userId, res) {
  if (!rolesOf(db, userId).includes('learner')) {
    sendJson(res, 403, { error: '知识卡收藏册仅供学员使用' })
    return false
  }
  return true
}

function handleListDailyKnowledgeCards(db, req, res, url) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  sendJson(res, 200, { cards: listDailyKnowledgeCards(db, session.row.id, { limit: url.searchParams.get('limit') }) })
}

function handleGetDailyKnowledgeCard(db, req, res, _url, params) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  const card = getDailyKnowledgeCard(db, session.row.id, params.date)
  if (!card) return sendJson(res, 404, { error: '知识卡不存在' })
  sendJson(res, 200, { card })
}

function handleGetDailyKnowledgeCardById(db, req, res, _url, params) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  const card = getDailyKnowledgeCardById(db, session.row.id, params.id)
  if (!card) return sendJson(res, 404, { error: '知识卡不存在' })
  sendJson(res, 200, { card })
}

function handleDailyKnowledgeCardMedia(db, req, res, _url, params, ctx) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  const asset = ensureDailyKnowledgeCardMedia(db, params.id, session.row.id)
  if (!asset) return sendJson(res, 404, { error: '知识卡素材不存在' })
  return sendMediaFile(res, asset.path, ctx?.mediaDir, undefined, req)
}

async function handleFavoriteDailyKnowledgeCard(db, req, res, _url, params) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, session.row.id, key,
    () => setDailyKnowledgeCardFavorite(db, session.row.id, params.id, body.favorite), body)
  sendJson(res, result.status, result.body)
}

async function handleGenerateDailyKnowledgeCard(db, req, res, _url, params, ctx) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const context = { method: 'POST', path: `/api/v1/daily-cards/cards/${params.id}/generate` }
  const result = await withIdempotencyLock(db, session.row.id, key, async () => {
    const replay = lookupIdempotentResult(db, session.row.id, key, body, context)
    if (replay) return replay
    const card = getDailyKnowledgeCardById(db, session.row.id, params.id)
    if (!card) return { status: 404, body: { error: '知识卡不存在' } }
    const generated = await generateDailyKnowledgeCard(db, params.id, {
      userId: session.row.id, mediaDir: ctx?.mediaDir, provider: ctx?.dailyKnowledgeCardProvider,
      qualityCheck: ctx?.dailyKnowledgeCardQualityCheck,
    })
    if (!generated) return { status: 404, body: { error: '知识卡不存在' } }
    if (generated.status === 503) return { status: 503, body: generated }
    const outcome = { status: generated.status === 409 ? 409 : 200, body: generated }
    return runIdempotent(db, session.row.id, key, () => outcome, body, context)
  })
  sendJson(res, result.status, result.body)
}

async function handleTranslateDailyKnowledgeCard(db, req, res, _url, params) {
  const session = requireUser(db, req)
  if (!requireLearner(db, session.row.id, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const context = { method: 'POST', path: `/api/v1/daily-cards/cards/${params.id}/translate` }
  const result = await withIdempotencyLock(db, session.row.id, key, async () => {
    const replay = lookupIdempotentResult(db, session.row.id, key, body, context)
    if (replay) return replay
    const translated = await translateDailyKnowledgeCard(db, session.row.id, params.id)
    if (translated.status === 503) return translated
    return runIdempotent(db, session.row.id, key, () => translated, body, context)
  })
  sendJson(res, result.status, result.body)
}

export const collectionRoutes = [
  { method: 'GET', path: '/api/v1/collection', handler: handleGetCollection },
  { method: 'GET', path: '/api/v1/collection/cards/:id', handler: handleGetCard },
  { method: 'POST', path: '/api/v1/collection/cards/:id/favorite', handler: handleFavoriteCard },
  // Canonical daily-card API. Keep the descriptive path below during the
  // migration window so older clients can finish an offline replay.
  { method: 'GET', path: '/api/v1/daily-cards', handler: handleListDailyKnowledgeCards },
  { method: 'GET', path: '/api/v1/daily-cards/:date', handler: handleGetDailyKnowledgeCard },
  { method: 'GET', path: '/api/v1/daily-cards/cards/:id', handler: handleGetDailyKnowledgeCardById },
  { method: 'POST', path: '/api/v1/daily-cards/cards/:id/favorite', handler: handleFavoriteDailyKnowledgeCard },
  { method: 'POST', path: '/api/v1/daily-cards/cards/:id/generate', handler: handleGenerateDailyKnowledgeCard },
  { method: 'POST', path: '/api/v1/daily-cards/cards/:id/translate', handler: handleTranslateDailyKnowledgeCard },
  { method: 'GET', path: '/api/v1/daily-cards/cards/:id/image', handler: handleDailyKnowledgeCardMedia },
  { method: 'GET', path: '/api/v1/daily-knowledge-cards', handler: handleListDailyKnowledgeCards },
  { method: 'GET', path: '/api/v1/daily-knowledge-cards/:date', handler: handleGetDailyKnowledgeCard },
  { method: 'GET', path: '/api/v1/daily-knowledge-cards/cards/:id', handler: handleGetDailyKnowledgeCardById },
  { method: 'POST', path: '/api/v1/daily-knowledge-cards/cards/:id/favorite', handler: handleFavoriteDailyKnowledgeCard },
  { method: 'POST', path: '/api/v1/daily-knowledge-cards/cards/:id/generate', handler: handleGenerateDailyKnowledgeCard },
  { method: 'POST', path: '/api/v1/daily-knowledge-cards/cards/:id/translate', handler: handleTranslateDailyKnowledgeCard },
  { method: 'GET', path: '/api/v1/daily-knowledge-cards/cards/:id/image', handler: handleDailyKnowledgeCardMedia },
]

/** 挂载入口(主会话统一在 app.mjs 调用):install(ROUTES 数组) 追加并返回;或直接展开 collectionRoutes。 */
export function install(routes) {
  if (Array.isArray(routes)) {
    routes.push(...collectionRoutes)
    return routes
  }
  return collectionRoutes
}
