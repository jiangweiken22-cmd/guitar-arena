/**
 * 素材生成队列(规格 4.3–4.5)。
 * - ensureInitialAssets:引导完成后按优先级提交首批任务;幂等键已存在的记录直接跳过;
 * - pollPendingAssets:查询 queued/generating 记录,成功→ready(自动替换 fallback 的数据源),
 *   失败/超时(5 分钟)→failed;缺 taskId 的记录(提交时主服务不可达)会自动补交;
 * - retryFailedAssets:用户点「重新生成/重试」时重交失败任务,retryCount+1,旧素材保留。
 * 提交/查询走主服务同源 /api/v1 素材任务端点(generationClient.ts,8788 桥接图片路径已退役)。
 * 记录存 IndexedDB `assets` store,按账号命名空间隔离(用户 A 看不到用户 B 素材)。
 */

import {
  ASSET_SPECS,
  buildAssetRecord,
  buildAssetPrompt,
  GENERATION_TIMEOUT_MS,
  assetOutputFileName,
  buildInitialGenerationPlan,
  type GeneratedAsset,
} from '../../domain/assets'
import type { PersonalWorldProfile } from '../../domain/world'
import { getAllRecords, putRecord } from '../db'
import { itemBuiltinStageBitmap } from '../../domain/assetLibrary'
import { stageItemContact } from '../../domain/stage'
import { AssetBridgeError, queryV1AssetTask, submitV1Asset, v1AssetFileUrl } from './generationClient'

export type QueueDeps = { fetchImpl?: typeof fetch; now?: () => Date }

function nowIso(deps: QueueDeps): string {
  return (deps.now?.() ?? new Date()).toISOString()
}

async function submitRecord(profile: PersonalWorldProfile, record: GeneratedAsset, deps: QueueDeps): Promise<GeneratedAsset> {
  const taskId = await submitV1Asset({
    userId: profile.userId,
    worldId: profile.worldId,
    characterId: record.characterId,
    generationVersion: profile.generationVersion,
    assetType: record.kind,
    variant: record.variant,
    // 记录创建时已冻结完整提示词(含 detail);旧记录退化到模板重建
    prompt: record.prompt ?? buildAssetPrompt(profile, record.kind, record.variant),
    outputFileName: assetOutputFileName(profile, record.kind, record.variant, record.characterId),
    aspectRatio: ASSET_SPECS[record.kind].aspectRatio,
    transparent: ASSET_SPECS[record.kind].transparent,
  }, deps.fetchImpl)
  return { ...record, taskId, updatedAt: nowIso(deps) }
}

/** 引导完成后提交首批生成任务;幂等:相同幂等键的记录不重复生成。 */
export async function ensureInitialAssets(profile: PersonalWorldProfile, deps: QueueDeps = {}): Promise<{ submitted: number; skipped: number; failed: number }> {
  const plan = buildInitialGenerationPlan(profile)
  const existing = await getAllRecords<GeneratedAsset>('assets')
  const existingIds = new Set(existing.map((asset) => asset.id))
  let submitted = 0
  let skipped = 0
  let failed = 0
  for (const item of plan) {
    const record = buildAssetRecord(profile, item, nowIso(deps))
    if (existingIds.has(record.id)) { skipped += 1; continue }
    try {
      await putRecord('assets', await submitRecord(profile, record, deps))
      submitted += 1
    } catch {
      // 主服务不可达/拒绝:记录照存(queued 无 taskId),轮询时自动补交,不阻塞进入应用
      await putRecord('assets', record).catch(() => undefined)
      failed += 1
    }
  }
  return { submitted, skipped, failed }
}

/**
 * 购买道具后为该道具幂等提交一条 shop-stage-item 生成任务(规格 P6:贴身装备生成独立舞台素材)。
 * 独立场景摆件(官方透明素材即舞台素材)直接登记 ready 记录,不调上游(2026-10-03 口径)。
 * detail 传入道具中文名/外观描述,让生成图确实是这件道具;幂等键命中直接跳过。
 */
export async function ensureShopItemAsset(profile: PersonalWorldProfile, itemId: string, detail?: string, deps: QueueDeps = {}): Promise<'submitted' | 'skipped' | 'failed'> {
  const record = buildAssetRecord(profile, { kind: 'shop-stage-item', variant: itemId, detail }, nowIso(deps))
  const existing = await getAllRecords<GeneratedAsset>('assets')
  if (existing.some((asset) => asset.id === record.id)) return 'skipped'
  /* 官方透明素材即舞台素材的独立场景摆件:
     直接登记 ready 记录指向官方素材,不烧逐账号生成额度;贴身装备仍走生成管线 */
  if (stageItemContact(itemId) === 'standalone' && itemBuiltinStageBitmap(itemId)) {
    await putRecord('assets', { ...record, status: 'ready' as const, assetUrl: itemBuiltinStageBitmap(itemId) })
    return 'submitted'
  }
  try {
    await putRecord('assets', await submitRecord(profile, record, deps))
    return 'submitted'
  } catch {
    // 主服务不可达:记录照存(queued 无 taskId),轮询自动补交,不影响购买流程
    await putRecord('assets', record).catch(() => undefined)
    return 'failed'
  }
}

export type PollSummary = { ready: number; failed: number; pending: number }

/** 轮询一轮所有未完成任务,更新记录;返回本轮汇总。 */
export async function pollPendingAssets(profile: PersonalWorldProfile, deps: QueueDeps = {}): Promise<PollSummary> {
  const records = await getAllRecords<GeneratedAsset>('assets')
  const pending = records.filter((asset) => asset.status === 'queued' || asset.status === 'generating')
  const summary: PollSummary = { ready: 0, failed: 0, pending: 0 }
  const now = deps.now?.() ?? new Date()
  for (const asset of pending) {
    let next = asset
    if (now.getTime() - Date.parse(asset.createdAt) > GENERATION_TIMEOUT_MS) {
      next = { ...asset, status: 'failed', errorCode: 'timeout', errorMessage: '生成时间较长，可稍后重试', updatedAt: now.toISOString() }
    } else if (!asset.taskId) {
      // 提交时主服务不可达:补交任务
      try {
        next = await submitRecord(profile, asset, deps)
      } catch {
        summary.pending += 1
        continue
      }
    } else {
      try {
        const state = await queryV1AssetTask(asset.taskId, deps.fetchImpl)
        if (state.status === 'succeeded' && state.path) {
          next = { ...asset, status: 'ready', assetUrl: v1AssetFileUrl(state.path), updatedAt: now.toISOString() }
        } else if (state.status === 'failed') {
          next = { ...asset, status: 'failed', errorCode: 'upstream', errorMessage: '这次没生成成功，可以重试', updatedAt: now.toISOString() }
        } else {
          next = { ...asset, status: state.status === 'generating' ? 'generating' : asset.status, updatedAt: now.toISOString() }
        }
      } catch (error) {
        if (error instanceof AssetBridgeError && error.code === 'invalid-task') {
          next = { ...asset, status: 'failed', errorCode: 'invalid-task', errorMessage: '任务状态查询失败，可以重试', updatedAt: now.toISOString() }
        } else {
          // 主服务暂时不可达:保持原状态,下一轮再试
          summary.pending += 1
          continue
        }
      }
    }
    if (next.status === 'ready') summary.ready += 1
    else if (next.status === 'failed') summary.failed += 1
    else summary.pending += 1
    await putRecord('assets', next)
  }
  return summary
}

/** 重交所有失败任务(规格 4.3:旧素材保留,新素材成功后替换;retryCount+1,计时窗口重置)。 */
export async function retryFailedAssets(profile: PersonalWorldProfile, deps: QueueDeps = {}): Promise<{ retried: number; failed: number }> {
  const records = await getAllRecords<GeneratedAsset>('assets')
  const failedRecords = records.filter((asset) => asset.status === 'failed')
  let retried = 0
  let failed = 0
  for (const asset of failedRecords) {
    const restarted: GeneratedAsset = {
      ...asset,
      status: 'queued',
      taskId: undefined,
      retryCount: asset.retryCount + 1,
      errorCode: undefined,
      errorMessage: undefined,
      createdAt: nowIso(deps),
      updatedAt: nowIso(deps),
    }
    try {
      await putRecord('assets', await submitRecord(profile, restarted, deps))
      retried += 1
    } catch {
      await putRecord('assets', restarted).catch(() => undefined)
      failed += 1
    }
  }
  return { retried, failed }
}

/** 当前账号的全部素材记录(按账号命名空间隔离)。 */
export async function loadMyAssets(): Promise<GeneratedAsset[]> {
  return getAllRecords<GeneratedAsset>('assets').catch(() => [])
}
