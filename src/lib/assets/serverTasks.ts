import { randomId } from '../randomId'
/**
 * 购买后素材生成闭环(规格 P6/P8):服务端 generated_assets 任务轮询。
 *
 * 购买成功时服务端已在同一事务里建好占位行(kind='equipment', variant=itemId,
 * status='queued';见 routes-rewards.mjs queueEquipmentAsset)。本模块按指数退避
 * (1s→2s→4s→8s→15s→30s,与素材队列同一节奏,窗口约 2 分钟)轮询
 * GET /world/assets/tasks:
 * - succeeded → 展示台/衣橱自动把占位换成生成图(mediaAssetUrl(assetPath));
 * - failed → 卡片显示失败原因 + 重试按钮(POST /world/assets/tasks/:id/retry);
 * - 窗口耗尽仍有未完任务 → 停止轮询(卡片保持「生成中」,下次 kick 再继续)。
 *
 * 状态经 useSyncExternalStore 暴露,StageScene/ShopPage 多处订阅共享同一份快照,
 * 不会各开轮询。Kimi 不可用时任务 failed + errorCode=KIMI_UNAVAILABLE,已有素材不受影响。
 */

import { useSyncExternalStore } from 'react'
import { apiFetch } from '../api/client'
import { getSessionUser } from '../api/auth'
import { currentSessionUsername } from '../../domain/accounts'
import { pollIntervalForAttempt } from '../../domain/assets'

/** GET /world/assets/tasks 的任务行(对齐 routes-world.mjs taskRow)。 */
export type ServerAssetTask = {
  id: string
  worldId?: string
  characterId?: string
  generationVersion?: string
  kind: string
  variant: string
  status: 'queued' | 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  assetPath?: string
  mimeType?: string
  width?: number
  height?: number
  fallbackPath?: string
  errorCode?: string
  errorMessage?: string
  retryCount?: number
  createdAt: string
  updatedAt?: string
}

/** 前端视角的任务状态:pending→queued,running→generating,其余透传。 */
export type AssetTaskStatus = 'queued' | 'generating' | 'succeeded' | 'failed' | 'cancelled'

export function equipmentTaskStatus(task: ServerAssetTask): AssetTaskStatus {
  if (task.status === 'pending') return 'queued'
  if (task.status === 'running') return 'generating'
  return task.status
}

/**
 * A skin is only readable after its derived GIF exists.  The provider first
 * stores a `:master` image and then the worker assembles a `:gif` row.  Do not
 * let a succeeded master look like a finished shop item while that second
 * step is missing; keep the card in the honest generating state instead.
 */
export function skinTaskStatus(task: ServerAssetTask | undefined, tasks: ServerAssetTask[] = []): AssetTaskStatus | undefined {
  if (!task) return undefined
  if (!task.variant.endsWith(':master') || task.status !== 'succeeded') return equipmentTaskStatus(task)
  const skinId = task.variant.slice(0, -':master'.length)
  const gif = tasks
    .filter((entry) => entry.kind === 'skin' && entry.variant === `${skinId}:gif`)
    .filter((entry) => entry.characterId === task.characterId
      && entry.generationVersion === task.generationVersion)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  if (!gif) return 'generating'
  /* A terminal DB status without an asset path is not a readable result. */
  if (gif.status === 'succeeded' && !gif.assetPath) return 'generating'
  return equipmentTaskStatus(gif)
}

/**
 * 生成图的展示地址:assetPath 是服务端 MEDIA_DIR 相对路径,按部署约定经 /media/ 取用。
 * TODO(契约缺口):server/app.mjs 与 deploy/nginx 目前都没有 /media 静态/代理路由,
 * 需要服务端补一个鉴权 + 用户隔离的 GET /media/*(或 nginx location),否则生成图无法取回。
 */
export function mediaAssetUrl(assetPath: string): string {
  return `/media/${assetPath.replace(/^\/+/, '')}`
}

/** 某道具最新一条装备生成任务(购买占位行可能有多条,取最新)。
 * 贴身装备可按角色/版本取作用域内的完整穿戴图；不传作用域保持历史调用口径。 */
export function latestEquipmentTask(
  tasks: ServerAssetTask[],
  itemId: string,
  scope?: { characterId?: string; generationVersion?: string },
): ServerAssetTask | undefined {
  return tasks
    .filter((task) => task.kind === 'equipment' && task.variant === itemId)
    .filter((task) => scope?.characterId === undefined || task.characterId === scope.characterId)
    .filter((task) => scope?.generationVersion === undefined || task.generationVersion === scope.generationVersion)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
}

/** Latest custom-protagonist skin task; prefer the derived GIF row. */
export function latestSkinTask(
  tasks: ServerAssetTask[],
  skinId: string,
  scope?: { characterId?: string; generationVersion?: string },
): ServerAssetTask | undefined {
  return tasks
    .filter((task) => task.kind === 'skin' && (task.variant === `${skinId}:gif` || task.variant === `${skinId}:master`))
    .filter((task) => scope?.characterId === undefined || task.characterId === scope.characterId)
    .filter((task) => scope?.generationVersion === undefined || task.generationVersion === scope.generationVersion)
    .sort((a, b) => Number(b.variant.endsWith(':gif')) - Number(a.variant.endsWith(':gif')) || b.createdAt.localeCompare(a.createdAt))[0]
}

/* ── 快照 store(账号无关缓存:拉取与轮询都绑定发起时会话,切账号后由 kick 重建) ── */

let snapshot: ServerAssetTask[] = []
let snapshotUser: string | null = null
let refreshSequence = 0
const EMPTY_TASKS: ServerAssetTask[] = []
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot(): ServerAssetTask[] {
  const identities = [getSessionUser()?.username, currentSessionUsername()].filter(
    (username): username is string => Boolean(username),
  )
  return identities.length > 0 && identities.every((username) => snapshotUser === username)
    ? snapshot
    : EMPTY_TASKS
}

/** React 订阅入口:返回当前账号最近一次拉到的任务列表。 */
export function useServerAssetTasks(): ServerAssetTask[] {
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** 拉一轮任务并广播;未登录/离线时抛出,由调用方决定降级。 */
export async function refreshAssetTasks(deps: { fetchImpl?: typeof fetch } = {}): Promise<ServerAssetTask[]> {
  const user = getSessionUser()
  if (!user) return EMPTY_TASKS
  const sequence = ++refreshSequence
  const username = user.username
  const result = await apiFetch<{ tasks: ServerAssetTask[] }>('/world/assets/tasks', deps)
  /* A previous account/request can finish after a newer one.  Do not let that
     response repaint a different account's artwork or roll back fresh task
     state; this is also important when a component unmounts during polling. */
  if (getSessionUser()?.username === username && sequence === refreshSequence) {
    snapshot = result.tasks
    snapshotUser = username
    emit()
  }
  return sequence === refreshSequence && snapshotUser === username ? result.tasks : getSnapshot()
}

/* ── 轮询循环:指数退避,窗口约 2 分钟;全部终态即停 ── */

const POLL_WINDOW_MS = 120_000

let polling = false
let pollTimer: ReturnType<typeof setTimeout> | undefined
let pollAttempt = 0
let pollStartedAt = 0

function hasPendingTasks(tasks: ServerAssetTask[]): boolean {
  return tasks.some((task) => task.status === 'queued' || task.status === 'pending' || task.status === 'running')
}

/**
 * 启动(或重启计时窗口的)轮询:购买成功、装备重试、登录后补拉、resync 后调用。
 * 已在轮询中时不重置定时器,新任务行会在下一拍被看到。
 */
export function kickAssetTaskPolling(deps: { fetchImpl?: typeof fetch } = {}): void {
  if (!getSessionUser()) return
  if (polling) return
  polling = true
  pollAttempt = 0
  pollStartedAt = Date.now()
  const tick = async () => {
    let tasks: ServerAssetTask[]
    try {
      tasks = await refreshAssetTasks(deps)
    } catch {
      polling = false // 离线/接口缺失:停下,等下次 kick(上线/购买/resync)
      return
    }
    if (!hasPendingTasks(tasks) || Date.now() - pollStartedAt > POLL_WINDOW_MS) {
      polling = false
      return
    }
    pollAttempt += 1
    pollTimer = setTimeout(() => void tick(), pollIntervalForAttempt(pollAttempt))
  }
  void tick()
}

export function stopAssetTaskPolling(): void {
  polling = false
  if (pollTimer !== undefined) clearTimeout(pollTimer)
  pollTimer = undefined
}

/** 重试一条失败任务(409 由调用方兜底);成功后立即重启轮询。 */
export async function retryServerAssetTask(taskId: string, deps: { fetchImpl?: typeof fetch } = {}): Promise<void> {
  await apiFetch(`/world/assets/tasks/${taskId}/retry`, {
    method: 'POST',
    idempotencyKey: `retry-asset:${taskId}:${randomId()}`,
    fetchImpl: deps.fetchImpl,
  })
  kickAssetTaskPolling(deps)
}

/** 测试用:清空快照并停止轮询(不影响生产语义)。 */
export function resetServerAssetTasksForTest(): void {
  stopAssetTaskPolling()
  refreshSequence += 1
  snapshot = []
  snapshotUser = null
  emit()
}
