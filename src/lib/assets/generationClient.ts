/**
 * 主服务(8789 同源 /api/v1)素材生成客户端:替代已退役的 8788 本机桥接图片路径。
 *
 * 背景(练吉他最终计划 §1/§17 P1):全链路生图统一为服务端 MiniMax image-01-live Provider
 * (server/image-provider.mjs) + generated_assets 任务队列;8788 桥接的图片代理端点
 * 已退役(server/local-bridge.mjs 一律诚实 501),前端不得再向其提交素材任务。
 * - 提交:POST /world/assets/tasks(server/routes-world.mjs,复用 enqueueGeneration 契约);
 * - 查询:GET /world/assets/:id(属主隔离,服务端任务行状态);
 * - 文件:生成产物经 /media/<assetPath> 取用(与 serverTasks.ts mediaAssetUrl 同口径)。
 * 主服务不可达/未登录时抛 AssetBridgeError,调用方(queue.ts)记录照存、轮询补交,
 * 诚实降级,绝不静默失败;前端任何位置都不接触 Kimi Key。fetch 可注入,便于测试。
 */

import { ApiError, apiFetch } from '../api/client'
import type { GeneratedAssetKind } from '../../domain/assets'

export const ASSET_TASK_SUBMIT_PATH = '/world/assets/tasks'
export const assetTaskQueryPath = (taskId: string) => `/world/assets/${encodeURIComponent(taskId)}`

export type V1AssetSubmitRequest = {
  userId: string
  worldId: string
  characterId?: string
  /** 世界档案生成版本(v1/v2…);服务端以 world_profiles 为准,本字段是档案未同步时的回退。 */
  generationVersion?: string
  assetType: GeneratedAssetKind
  variant: string
  prompt: string
  outputFileName: string
  aspectRatio: string
  transparent: boolean
}

export type V1TaskStatus = 'queued' | 'generating' | 'succeeded' | 'failed'
export type V1TaskState = { status: V1TaskStatus; path?: string }

export class AssetBridgeError extends Error {
  constructor(readonly code: 'bridge-unavailable' | 'invalid-task' | 'submit-rejected' | 'invalid-response') {
    super(code)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function taskIdFrom(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.task_id === 'string' && value.task_id) return value.task_id
  if (typeof value.taskId === 'string' && value.taskId) return value.taskId
  if (typeof value.id === 'string' && value.id) return value.id
  return isRecord(value.task) ? taskIdFrom(value.task) : undefined
}

function pathFrom(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.assetPath === 'string' && value.assetPath) return value.assetPath
  if (typeof value.asset_path === 'string' && value.asset_path) return value.asset_path
  if (typeof value.path === 'string' && value.path) return value.path
  return isRecord(value.asset) ? pathFrom(value.asset) : undefined
}

/** 服务端任务行状态 → 前端队列状态(generated_assets: queued/pending/running/succeeded/failed/cancelled)。 */
function normalizeStatus(value: unknown): V1TaskStatus {
  const source = isRecord(value) && isRecord(value.asset) ? value.asset : value
  const raw = isRecord(source) ? source.status : undefined
  if (raw === 'succeeded' || raw === 'success' || raw === 'done') return 'succeeded'
  if (raw === 'failed' || raw === 'error' || raw === 'cancelled') return 'failed'
  if (raw === 'processing' || raw === 'running' || raw === 'generating') return 'generating'
  return 'queued'
}

/** 提交素材生成任务;返回服务端任务 id。主服务不可达/拒绝时抛 AssetBridgeError。 */
export async function submitV1Asset(request: V1AssetSubmitRequest, fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const body = await apiFetch(ASSET_TASK_SUBMIT_PATH, {
      method: 'POST',
      body: {
        kind: request.assetType,
        variant: request.variant,
        prompt: request.prompt,
        worldId: request.worldId,
        ...(request.characterId ? { characterId: request.characterId } : {}),
        ...(request.generationVersion ? { generationVersion: request.generationVersion } : {}),
      },
      fetchImpl,
    })
    const taskId = taskIdFrom(body)
    if (!taskId) throw new AssetBridgeError('invalid-response')
    return taskId
  } catch (error) {
    if (error instanceof AssetBridgeError) throw error
    if (error instanceof ApiError) {
      // 断网/5xx:主服务暂时不可达(可补交);401/403/4xx:提交被拒绝(诚实失败,记录照存)
      throw new AssetBridgeError(error.status === 0 || error.status >= 500 ? 'bridge-unavailable' : 'submit-rejected')
    }
    throw new AssetBridgeError('bridge-unavailable')
  }
}

/** 查询任务状态;succeeded 时带素材相对路径(assetPath)。 */
export async function queryV1AssetTask(taskId: string, fetchImpl: typeof fetch = fetch): Promise<V1TaskState> {
  try {
    const body = await apiFetch(assetTaskQueryPath(taskId), { fetchImpl })
    return { status: normalizeStatus(body), path: pathFrom(body) }
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 400 || error.status === 404) throw new AssetBridgeError('invalid-task')
      throw new AssetBridgeError('bridge-unavailable')
    }
    throw new AssetBridgeError('bridge-unavailable')
  }
}

/** 生成完成后的素材地址:assetPath 是服务端 MEDIA_DIR 相对路径,经 /media/ 取用。 */
export function v1AssetFileUrl(path: string): string {
  return `/media/${path.replace(/^\/+/, '')}`
}
