import { randomId } from '../randomId'
/**
 * P2b 库存与展示台的服务端化客户端(契约:server/routes-rewards.mjs)。
 *
 * - GET /inventory:服务端权威库存(购买/每日宝箱/教师评级奖章都写服务端 inventory 表);
 * - GET /stage:服务端展示台摆放(stage_placements 主键 (user_id, slot) → 一槽一件,
 *   新装备同事务替换旧装备);
 * - 装备/卸下走 POST /items/:id/equip | unequip,经 outbox 双写(离线乐观 + 排队补传);
 *   成功后 requestProgressResync 重拉权威进度与摆放,纠正本地漂移。
 *
 * 幂等键约定:equip:<itemId>:<动作id> / unequip:<itemId>:<动作id>。
 * 同一次装备动作的直发与所有重放共用一个键(响应丢失可安全重放);不同动作必须换新键——
 * 服务端 runIdempotent 会把同键请求当作首次请求的重放而不执行(见 server/idempotency.mjs),
 * 所以「装备→卸下→再装备」不能复用 equip:<itemId> 裸键。
 */

import { apiFetch } from './client'
import { syncOrEnqueue, type FlushDeps } from './outbox'
import { requestProgressResync } from './progressSync'
import type { StageSlot } from '../../domain/stage'

/** GET /inventory 行。 */
export type ServerInventoryItem = { itemId: string; acquiredAt?: string }

/** GET /stage 摆放行(字段与 routes-rewards.mjs handleStage 一致)。 */
export type ServerStagePlacement = {
  slot: StageSlot
  itemId: string
  generatedAssetId: string
  zIndex: number
  scale: number
  offsetX: number
  offsetY: number
}

type Deps = { fetchImpl?: typeof fetch }

/** 服务端权威库存的道具 id 清单。 */
export async function fetchInventoryItemIds(deps: Deps = {}): Promise<string[]> {
  const result = await apiFetch<{ items: ServerInventoryItem[] }>('/inventory', deps)
  return result.items.map((row) => row.itemId)
}

/** 服务端权威展示台摆放(空数组 = 未装备任何道具)。 */
export async function fetchStagePlacements(deps: Deps = {}): Promise<ServerStagePlacement[]> {
  const result = await apiFetch<{ placements: ServerStagePlacement[] }>('/stage', deps)
  return result.placements
}

function resyncAfterSync(deps: FlushDeps): FlushDeps {
  return {
    ...deps,
    onSynced: async (sent) => {
      requestProgressResync()
      await deps.onSynced?.(sent)
    },
  }
}

/** 装备一件展示台道具(固定幂等键前缀 equip:<itemId>;离线排队,恢复后补传)。 */
export function equipItemOnServer(itemId: string, generatedAssetId: string, deps: FlushDeps = {}, character?: { characterId?: string; characterVersion?: string }): Promise<'sent' | 'queued'> {
  return syncOrEnqueue({
    path: `/items/${itemId}/equip`,
    body: { generatedAssetId, ...character },
    idempotencyKey: `equip:${itemId}:${randomId()}`,
  }, resyncAfterSync(deps))
}

/** 卸下一件展示台道具(固定幂等键前缀 unequip:<itemId>;离线排队)。 */
export function unequipItemOnServer(itemId: string, deps: FlushDeps = {}): Promise<'sent' | 'queued'> {
  return syncOrEnqueue({
    path: `/items/${itemId}/unequip`,
    body: {},
    idempotencyKey: `unequip:${itemId}:${randomId()}`,
  }, resyncAfterSync(deps))
}

/** 自由摆放几何更新(PATCH /stage/placements/:itemId;离线排队,恢复后补传)。 */
export function updateStagePlacementGeometry(
  itemId: string,
  geometry: { scale: number; offsetX: number; offsetY: number },
  deps: FlushDeps = {},
): Promise<'sent' | 'queued'> {
  return syncOrEnqueue({
    path: `/stage/placements/${itemId}`,
    method: 'PATCH',
    body: geometry,
    idempotencyKey: `stage-geometry:${itemId}:${randomId()}`,
  }, resyncAfterSync(deps))
}

/** GET /appearance 行(统一角色外观:皮肤/边框/徽章)。 */
export type ServerAppearanceRow = {
  slot: string
  itemId: string
  characterId?: string | null
  characterVersion?: string | null
  assetId?: string | null
}

/** 服务端权威角色外观(空数组 = 未装备任何外观)。 */
export async function fetchStageAppearance(deps: Deps = {}): Promise<ServerAppearanceRow[]> {
  const result = await apiFetch<{ appearance: ServerAppearanceRow[] }>('/appearance', deps)
  return result.appearance
}
