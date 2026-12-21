/**
 * P6 卡牌收藏册类型化客户端（计划 §11 卡牌收集系统 / §16 卡牌接口；
 * 对齐 server/routes-collection.mjs + server/collection.mjs 的 cardView 契约）。
 *
 * 覆盖端点（全部走 apiFetch,Cookie 会话自动携带）:
 * - GET  /collection                       本人收藏册:cards 全量(obtainedAt 倒序)
 *                                          + groups 六类分组(空组也返回空数组) + stats
 * - GET  /collection/cards/:id             单卡详情(不存在/非本人一律 404)
 * - POST /collection/cards/:id/favorite    标星/取消标星(body.favorite 缺省 true;
 *                                          幂等:Idempotency-Key 由 apiFetch 自动补,
 *                                          已是目标状态时服务端幂等返回 200)
 *
 * 诚实边界(计划 §1/§11):
 * - imageStatus 非 ready 时没有插图,前端只显示「素材生成中」,绝不伪造已生成图;
 * - skill 卡只是纪念收藏,不代表任何真实技能证据,UI 不得把它说成「已掌握」。
 */

import { apiFetch } from './client'
import type { ApiDeps } from './practice'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/* ── 枚举(与 server/collection.mjs 的 CARD_TYPES / CARD_RARITIES 一一对应) ── */

export type CollectionCardType =
  | 'character'
  | 'reaction'
  | 'equipment'
  | 'stage-prop'
  | 'skill'
  | 'knowledge'

export type CollectionCardRarity = 'common' | 'rare' | 'special' | 'legendary'

/** Kimi 插图状态:pending/generating 显示「素材生成中」;failed 诚实提示稍后重试;ready 才可出图。 */
export type CollectionCardImageStatus = 'pending' | 'generating' | 'ready' | 'failed'

/** 服务端 cardView 行(计划 §11 CollectionCard + imageStatus/imageErrorCode 诚实列)。 */
export type CollectionCard = {
  id: string
  userId: string
  type: CollectionCardType
  sourceId: string
  sourceVersion: string
  rarity: CollectionCardRarity
  imageAssetPath: string | null
  imageStatus: CollectionCardImageStatus
  imageErrorCode?: string
  title: string
  description: string
  /** 获得时间(服务端 ISO)。 */
  obtainedAt: string
  /** 重复获得次数(已折积分补偿的部分,>0 时前端显示 ×N 角标)。 */
  duplicateCount: number
  isFavorite: boolean
}

export type CollectionStats = {
  /** 已收集卡牌总数(不含重复)。 */
  total: number
  /** 标星数量。 */
  favorites: number
  /** 重复获得总次数。 */
  duplicates: number
  byType: Partial<Record<CollectionCardType, number>>
  byRarity: Partial<Record<CollectionCardRarity, number>>
}

/** GET /collection 响应:groups 六类齐全(空组为空数组),前端不需要再补键。 */
export type CollectionOverview = {
  cards: CollectionCard[]
  groups: Record<CollectionCardType, CollectionCard[]>
  stats: CollectionStats
}

/** GET /collection:本人收藏册总览(分组 + 统计)。 */
export function fetchCollection(deps: ApiDeps = {}): Promise<CollectionOverview> {
  return apiFetch<CollectionOverview>('/collection', deps)
}

/** GET /collection/cards/:id:单卡详情(404 时 ApiError.message 为服务端儿童友好文案)。 */
export async function fetchCollectionCard(cardId: string, deps: ApiDeps = {}): Promise<CollectionCard> {
  const result = await apiFetch<{ card: CollectionCard }>(`/collection/cards/${encodeURIComponent(cardId)}`, deps)
  return result.card
}

/**
 * POST /collection/cards/:id/favorite:标星/取消标星(幂等)。
 * body 显式带目标状态 { favorite },重复点击/重试不产生歧义;
 * idempotencyKey 缺省由 apiFetch 自动生成,调用方需要安全重试时可固定同一个键。
 */
export async function setCollectionCardFavorite(
  cardId: string,
  favorite: boolean,
  options: WriteOptions = {},
): Promise<CollectionCard> {
  const result = await apiFetch<{ card: CollectionCard }>(`/collection/cards/${encodeURIComponent(cardId)}/favorite`, {
    method: 'POST',
    body: { favorite },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
  return result.card
}
