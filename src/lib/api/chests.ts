/**
 * P4 宝箱状态机 v2 类型化客户端(对齐 server/chests.mjs + server/routes-rewards.mjs)。
 *
 * 状态机(服务端权威,前端只搬运不臆造):
 *   locked → ready → opening → revealed → claimed
 * - locked 是派生态(当天无打卡资格,服务端不落行);
 * - 动画可跳过:ready/opening 可直跳 revealed/claimed;
 * - 服务端奖励确认(claim)不可跳过:不 claim 永不入账;
 * - 全部 mutation 走 apiFetch(同源 Cookie + 自动 Idempotency-Key);
 *   调用方可固定同一个键做安全重试,换键重复操作由服务端状态机兜底(不重复发奖)。
 *
 * 诚实边界:
 * - 五状态素材如实渲染 missing/queued/generating/failed/ready,缺失时前端回退静态位图链,不伪造 ready;
 * - 409(无资格/状态未到)由调用方刷新视图对齐服务端,不在本地编造状态。
 */

import { apiFetch } from './client'
import type { ApiDeps } from './practice'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/* ── 状态机(计划 §9 ChestState) ── */

export const CHEST_V2_STATES = [
  'locked', 'ready', 'opening', 'revealed', 'claimed',
] as const
export type ChestV2State = (typeof CHEST_V2_STATES)[number]

/* ── 五状态素材(计划 §9 动画状态:关闭/摇晃/开缝/完全打开/奖励出现) ── */

export const CHEST_ASSET_STATES = ['closed', 'shaking', 'ajar', 'open', 'reward-reveal'] as const
export type ChestAssetState = (typeof CHEST_ASSET_STATES)[number]

/** 素材状态如实来自 generated_assets:无行即 missing(前端静态位图兜底)。 */
export type ChestAssetStatus = 'missing' | 'queued' | 'generating' | 'ready' | 'failed'

export type ChestAssetView = {
  state: ChestAssetState
  status: ChestAssetStatus
  assetPath?: string
  fallbackPath?: string
  errorCode?: string
}

/* ── 奖励结构(计划 §11:积分 + 道具 + 卡牌 + 彩蛋) ── */

export type ChestCardRarity = 'common' | 'rare' | 'special'

export type ChestCardSpec = {
  sourceId: string
  type: string
  title: string
  rarity?: ChestCardRarity
  description?: string
}

/** 彩蛋:正常掉落带 eggId/name;全部集齐时再掉则 exhausted + 折积分补偿。 */
export type ChestEggReward =
  | { eggId: string; name: string; exhausted?: never }
  | { exhausted: true; compensationPoints?: number; eggId?: never; name?: never }

export type ChestRewardBundle = {
  source: string
  version: 2
  awardedAt: string
  points: { amount: number; tier?: string } | null
  item: { itemId: string; name: string; tier?: string } | null
  egg: ChestEggReward | null
  card: { rarity: ChestCardRarity; spec?: ChestCardSpec | null } | null
  /** claim 成功后服务端写入的入账结果(revealed 阶段没有)。 */
  outcome?: ChestClaimOutcome
}

export type ChestClaimOutcome = {
  claimedAt: string
  /** 实际入账积分合计(主奖 + 各项重复补偿)。 */
  pointsCredited: number
  itemGranted: boolean
  itemDuplicatePoints: number
  eggGranted: boolean
  eggDuplicatePoints: number
  /** retired=旧漫画奖励已退役；其余积分、道具和彩蛋仍正常领取。 */
  cardStatus: 'absent' | 'granted' | 'duplicate' | 'unavailable' | 'retired'
  cardGranted: boolean
  cardDuplicate: boolean
  cardCompensationPoints: number
}

/** reveal/claim 时对当前主角的角色快照(无花名册账号为 null)。 */
export type ChestCharacterSnapshot = {
  characterId: string
  characterVersion: string
  name: string
  role: string
  assetUrl: string | null
} | null

/** GET /chests/v2/daily 视图(只读派生,绝不落写)。 */
export type ChestV2View = {
  date: string
  state: ChestV2State
  reward: ChestRewardBundle | null
  characterSnapshot: ChestCharacterSnapshot
  assets: ChestAssetView[]
  openedAt: string | null
  revealedAt: string | null
  claimedAt: string | null
  /** 旧流程已领宝箱被 v2 收编时带来源标记。 */
  adoptedFrom?: 'v1-open' | 'v1-claim'
}

/** mutation 响应 = 最新视图 + 幂等重放标记;claim 成功时附带当前总积分。 */
export type ChestV2ActionView = ChestV2View & {
  spiritDrop?: import('./spiritCards').SpiritDrop
  alreadyOpening?: boolean
  alreadyAdvanced?: boolean
  alreadyRevealed?: boolean
  alreadyClaimed?: boolean
  points?: number
}

/* ── 端点 ── */

/** GET /chests/v2/daily?date=:今日(或指定日)宝箱视图。 */
export function fetchDailyChestV2(date?: string, deps: ApiDeps = {}): Promise<ChestV2View> {
  const query = date ? `?date=${encodeURIComponent(date)}` : ''
  return apiFetch<ChestV2View>(`/chests/v2/daily${query}`, deps)
}

/** POST /chests/v2/daily/begin-open:ready → opening(摇晃动画打点);幂等。 */
export function beginOpenChestV2(
  input: { date?: string } = {},
  options: WriteOptions = {},
): Promise<ChestV2ActionView> {
  return apiFetch<ChestV2ActionView>('/chests/v2/daily/begin-open', {
    method: 'POST',
    body: input.date ? { date: input.date } : {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/** POST /chests/v2/daily/reveal:服务端定奖落库(不入账);重复/断网恢复返回同一奖励。 */
export function revealChestV2(
  input: { date?: string } = {},
  options: WriteOptions = {},
): Promise<ChestV2ActionView> {
  return apiFetch<ChestV2ActionView>('/chests/v2/daily/reveal', {
    method: 'POST',
    body: input.date ? { date: input.date } : {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/** POST /chests/v2/daily/claim:服务端奖励确认(不可跳过);积分/道具/彩蛋/卡牌同事务入账,幂等。 */
export function claimChestV2(
  input: { date?: string } = {},
  options: WriteOptions = {},
): Promise<ChestV2ActionView> {
  return apiFetch<ChestV2ActionView>('/chests/v2/daily/claim', {
    method: 'POST',
    body: input.date ? { date: input.date } : {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}
