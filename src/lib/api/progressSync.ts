/**
 * P2 进度同步编排:「服务端权威 + 本地缓存」的运行时粘合层。
 *
 * - fetchServerProgressSnapshot:GET /progress + /checkins 拉权威数据;
 *   回调绑定发起时 username,响应到达时账号已切换则丢弃(不污染新账号);
 * - 同步状态机:'synced'(最近一次服务端拉取/推送成功且本账号无待补传记录)
 *   或 'pending-local'(离线、服务端不可达、或 outbox 有待同步记录);
 *   UI 据此显示「已同步」/「已保存本机，待同步」(规格 P2);
 * - requestProgressResync:写路径 syncOrEnqueue 成功或 outbox flush 成功后,
 *   通知 useProgress 重新拉取服务端权威进度,纠正本地漂移。
 */

import { getSessionUser } from './auth'
import { listOutboxEntries } from './outbox'
import { fetchPracticeProgress, listCheckins } from './practice'
import { fetchInventoryItemIds, fetchStageAppearance, fetchStagePlacements } from './stageSync'
import type { ServerProgressSnapshot } from '../../domain/progress'

export type ProgressSyncState = 'synced' | 'pending-local'

/** 服务端按学员档案时区聚合的原始练习统计；仅用于展示，不参与本地奖励计算。 */
export type ServerStats = {
  todaySeconds: number
  weekSeconds: number
  timezone: string
  today: string
  receivedAt: number
}

export const PROGRESS_SYNC_LABEL: Record<ProgressSyncState, string> = {
  synced: '已同步',
  'pending-local': '已保存本机，待同步',
}

/* 默认按「仅本机」处理:还没有任何服务端响应时,绝不显示「已同步」。 */
let state: ProgressSyncState = 'pending-local'
let serverReachable = false

const stateListeners = new Set<(next: ProgressSyncState) => void>()
const resyncListeners = new Set<() => void>()

export function getProgressSyncState(): ProgressSyncState {
  return state
}

export function subscribeProgressSyncState(listener: (next: ProgressSyncState) => void): () => void {
  stateListeners.add(listener)
  return () => { stateListeners.delete(listener) }
}

function setState(next: ProgressSyncState): void {
  if (next === state) return
  state = next
  for (const listener of stateListeners) listener(next)
}

/** 订阅「该重新拉取服务端进度了」(syncOrEnqueue/flushOutbox 成功后由写路径触发)。 */
export function onProgressResync(listener: () => void): () => void {
  resyncListeners.add(listener)
  return () => { resyncListeners.delete(listener) }
}

export function requestProgressResync(): void {
  for (const listener of resyncListeners) listener()
}

/** 依据「服务端可达 + outbox 无待补传」重算同步状态。 */
export async function refreshProgressSyncState(): Promise<ProgressSyncState> {
  const pending = await listOutboxEntries()
    .then((entries) => entries.some((entry) => entry.status === 'pending'))
    .catch(() => false)
  setState(serverReachable && !pending ? 'synced' : 'pending-local')
  return state
}

/** 服务端拉取结果:成功标记可达并重算;失败(断网/4xx/5xx)回到「待同步」。 */
export function noteServerPullResult(ok: boolean): void {
  serverReachable = ok
  void refreshProgressSyncState()
}

/** 写操作被排队(断网或失败)时调用:立即落「已保存本机，待同步」。 */
export function markProgressPendingLocal(): void {
  setState('pending-local')
}

/** 登出/测试重置:清除可达性与状态,回到「仅本机」。 */
export function resetProgressSyncState(): void {
  serverReachable = false
  setState('pending-local')
}

/**
 * 拉取服务端权威进度快照。返回 null 表示「不可用」:未登录、响应到达时账号已切换。
 * 网络/HTTP 错误原样抛出,由调用方决定降级(保持本地缓存展示)。
 * P2b:库存(/inventory)与展示台摆放(/stage)随快照一起带上;这两路接口缺失/失败时
 * 容忍为 undefined(不阻断主进度合并),merge 层对缺省字段保持本地值。
 */
export async function fetchServerProgressSnapshot(deps: { fetchImpl?: typeof fetch } = {}): Promise<ServerProgressSnapshot | null> {
  const username = getSessionUser()?.username
  if (!username) return null
  const [progress, checkins] = await Promise.all([fetchPracticeProgress(deps), listCheckins(deps)])
  const [inventoryItemIds, stagePlacements, appearanceRows] = await Promise.all([
    fetchInventoryItemIds(deps).catch(() => undefined),
    fetchStagePlacements(deps).catch(() => undefined),
    fetchStageAppearance(deps).catch(() => undefined),
  ])
  if (getSessionUser()?.username !== username) return null
  return {
    points: progress.points,
    totalSeconds: progress.totalSeconds,
    todaySeconds: progress.todaySeconds,
    weekSeconds: progress.weekSeconds,
    timezone: progress.timezone,
    today: progress.today,
    checkIns: checkins.map((row) => ({ date: row.date, source: row.source })),
    inventoryItemIds,
    stagePlacements,
    appearanceRows,
  }
}

/** 从权威快照提取独立展示统计。缺失字段时返回 null，避免把本地估算冒充云端数据。 */
export function serverStatsFromSnapshot(snapshot: ServerProgressSnapshot | null): ServerStats | null {
  if (!snapshot || !Number.isFinite(snapshot.todaySeconds) || !Number.isFinite(snapshot.weekSeconds)
    || !snapshot.timezone || !snapshot.today) return null
  return {
    todaySeconds: Math.max(0, Math.floor(snapshot.todaySeconds!)),
    weekSeconds: Math.max(0, Math.floor(snapshot.weekSeconds!)),
    timezone: snapshot.timezone,
    today: snapshot.today,
    receivedAt: Date.now(),
  }
}
