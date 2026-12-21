import { randomId } from '../randomId'
/**
 * 离线补传队列(规格 P9 / P11 审计修复:离线同步与幂等)。
 *
 * 核心不变量:
 * 1. 任何变更先入队(IndexedDB `syncOutbox`)并固定唯一 clientMutationId(= idempotencyKey);
 *    首次直发与之后的每一次重放永远用同一个键——响应丢失时同键重放是安全的,
 *    服务端 runIdempotent 会返回首次存下的响应,不会重复执行(规格 14.8 / P11);
 * 2. 关键记录永不自动丢弃:401 暂停等重新登录、403 标记 permission-denied、409 标记 conflict,
 *    429/5xx 指数退避(1s→2s→4s…封顶 5 分钟)后保留;只有用户显式操作才能移除记录。
 *    例外:调用方通过 discardOnReject 声明的一次性事务(如商城购买)在服务端永久拒绝后
 *    自行清理该记录——重放同一个键也只会再次失败,不能留着以后偷偷重放;
 * 3. 每条记录绑定所属账号 userId(账号 username 命名空间);flush 只发送「记录所属账号 ==
 *    当前会话账号」的组,切账号后 A 的记录绝不会带 B 的身份发出去(不串号);
 * 4. 同账号同一时间只运行一个 flush:页面内存锁 + localStorage 跨标签页锁(带 TTL 与降级);
 * 5. flush 成功后回调 onSynced(如重新拉取服务端权威进度)。
 */

import { deleteRecord, deleteRecordAny, getAllRecords, getAllRecordsAny, getRecord, putRecord } from '../db'
import { getSessionRevision, getSessionUser } from './auth'
import { ApiError, apiFetch, isOfflineError } from './client'

export type OutboxStatus =
  | 'pending'            // 待发送(可能在退避中,见 nextRetryAt)
  | 'needs-relogin'      // 服务端 401:暂停,等重新登录后 resumeAfterRelogin
  | 'permission-denied'  // 服务端 403:保留,供 UI 显示权限错误
  | 'conflict'           // 服务端 409:保留,供 UI 提供解决入口;仅显式操作可移除

export type OutboxEntry = {
  id: string
  /** 记录所属账号(username 命名空间);旧记录可能缺失,flush 时按 id 前缀/当前身份归一。 */
  userId: string
  path: string
  method: 'POST' | 'PATCH' | 'DELETE'
  body: unknown
  /** clientMutationId:入队时生成,之后永不改变。 */
  idempotencyKey: string
  /** Mutation idempotency keys that must be delivered before this record. */
  dependsOn?: string[]
  createdAt: string
  attempts: number
  status: OutboxStatus
  /** 退避到期时间(ISO);到期前 flush 跳过本条。 */
  nextRetryAt?: string
  lastError?: string
}

export type EnqueueInput = {
  path: string
  method?: 'POST' | 'PATCH' | 'DELETE'
  body: unknown
  /**
   * 业务侧固定幂等键(如 timer:<sessionId> / checkin:<date> / purchase:<itemId>:<date>)。
   * 缺省自动生成随机键;显式给出时,同一账号下同键记录去重复用,
   * 直发与后续重放共享同一个 clientMutationId(规格 14.8)。
   */
  idempotencyKey?: string
  dependsOn?: string[]
}

/** flush 成功后回调(如重新拉取服务端权威进度),参数为本轮成功同步的记录。 */
export type SyncedCallback = (sent: OutboxEntry[]) => void | Promise<unknown>

/* 与 db.ts 相同的账号命名空间键(那里是模块私有,这里保留同名字符串)。 */
const ACTIVE_ACCOUNT_KEY = 'tingxian-active-account'

/* ── 指数退避:1s→2s→4s→…封顶 5 分钟(429/5xx 与其它 4xx 失败通用) ── */
const BACKOFF_BASE_MS = 1_000
const BACKOFF_CAP_MS = 300_000

export function backoffDelayMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_CAP_MS)
}

/* ── 并发锁:页面内存锁(同步生效)+ localStorage 跨标签页锁(TTL 30s,防崩溃残留) ── */
const LOCK_KEY = 'tingxian-outbox-flush-lock'
const LOCK_TTL_MS = 30_000
let flushRunning = false

function acquireStorageLock(): string | null {
  try {
    const storage = globalThis.localStorage
    if (!storage) return 'memory-only'
    const nowMs = Date.now()
    const existing = storage.getItem(LOCK_KEY)
    if (existing) {
      try {
        const parsed = JSON.parse(existing) as { token?: string; expiresAt?: number }
        if (typeof parsed.expiresAt === 'number' && parsed.expiresAt > nowMs) return null
      } catch { /* 损坏的锁视为已过期,直接接管 */ }
    }
    const token = randomId()
    storage.setItem(LOCK_KEY, JSON.stringify({ token, expiresAt: nowMs + LOCK_TTL_MS }))
    // 重读确认:两个标签页同时写时,后写者胜出,先写者放弃本轮
    const confirm = storage.getItem(LOCK_KEY)
    return confirm && (JSON.parse(confirm) as { token?: string }).token === token ? token : null
  } catch {
    return 'memory-only' // localStorage 不可用(隐私模式等):降级为仅页面内存锁
  }
}

function releaseStorageLock(token: string): void {
  if (token === 'memory-only') return
  try {
    const raw = globalThis.localStorage?.getItem(LOCK_KEY)
    if (raw && (JSON.parse(raw) as { token?: string }).token === token) {
      globalThis.localStorage.removeItem(LOCK_KEY)
    }
  } catch { /* 释放失败无碍:锁有 TTL 兜底 */ }
}

function activeAccount(): string | null {
  try {
    return globalThis.localStorage?.getItem(ACTIVE_ACCOUNT_KEY) ?? null
  } catch {
    return null
  }
}

/** 当前会话身份:优先内存态会话,退回 localStorage 的活跃账号命名空间。 */
function currentIdentity(): string | null {
  const session = getSessionUser()?.username
  const active = activeAccount()
  return session && active !== session ? null : session ?? active
}

/** 记录归属:显式 userId 优先;旧记录按 id 的 `u:<账号>:` 前缀推断;都没有则归当前身份。 */
function ownerOf(entry: OutboxEntry, identity: string | null): string | null {
  if (entry.userId && entry.userId !== 'anonymous') return entry.userId
  const match = /^u:([^:]+):/.exec(entry.id)
  if (match) return match[1]
  return identity
}

function storedEntry(entry: OutboxEntry): OutboxEntry {
  const owner = ownerOf(entry, null)
  return entry.id.startsWith('u:') || !owner ? entry : { ...entry, id: `u:${owner}:${entry.id}` }
}

/** 入队一条待补传 mutation(幂等键在此时固定,之后直发与所有重放都用它)。 */
export async function enqueueMutation(input: EnqueueInput, now: () => Date = () => new Date()): Promise<OutboxEntry> {
  if (getSessionUser() && currentIdentity() === null) throw new Error('Session changed before queue write')
  const identity = currentIdentity() ?? 'anonymous'
  const identityRevision = getSessionRevision()
  // 业务固定键:同账号下同键记录去重——重复点击/重复提交复用既有记录,不产生队列重复
  if (input.idempotencyKey) {
    const existing = await getAllRecordsAny<OutboxEntry>('syncOutbox').catch(() => [] as OutboxEntry[])
    const found = existing.find((entry) => entry.idempotencyKey === input.idempotencyKey && ownerOf(entry, identity) === identity)
    if (found) {
      const dependsOn = [...new Set([...(found.dependsOn ?? []), ...(input.dependsOn ?? [])])]
      if (dependsOn.length !== (found.dependsOn ?? []).length) {
        const updated = { ...found, dependsOn }
        await putRecord('syncOutbox', updated)
        return updated
      }
      return found
    }
  }
  if ((currentIdentity() ?? 'anonymous') !== identity || getSessionRevision() !== identityRevision) throw new Error('Session changed before queue write')
  const entry: OutboxEntry = {
    id: `outbox-${randomId()}`,
    userId: identity,
    path: input.path,
    method: input.method ?? 'POST',
    body: input.body,
    idempotencyKey: input.idempotencyKey ?? randomId(),
    ...(input.dependsOn?.length ? { dependsOn: [...new Set(input.dependsOn)] } : {}),
    createdAt: now().toISOString(),
    attempts: 0,
    status: 'pending',
  }
  await putRecord('syncOutbox', entry)
  return entry
}

type FailureOutcome = 'offline' | 'paused' | 'kept' | 'rejected'

/**
 * 永久拒绝:除 401(重新登录)、408/429(可重试)之外的 4xx。
 * 同一个幂等键重放也不会成功,调用方可以据此撤销乐观本地状态;
 * 记录本身怎么处理仍由调用方决定(默认状态机行为不变)。
 */
function isPermanentStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429
}

/**
 * 发送失败的分类与落库(P11 状态机):
 * - 断网/响应丢失(网络层异常):原样保留,等下一轮同键重放;
 * - 401:标 needs-relogin,暂停该账号组,记录不删除;
 * - 403:标 permission-denied,保留,返回 'rejected'(永久拒绝);
 * - 409:标 conflict,保留,仅显式操作可移除,返回 'rejected'(永久拒绝);
 * - 408/429/5xx:attempts+1 并按指数退避安排 nextRetryAt,返回 'kept'(可补传);
 * - 400/404/422 等其它 4xx:同样退避保留(既有状态机语义),但返回 'rejected'。
 */
async function applySendFailure(entry: OutboxEntry, error: unknown, now: Date): Promise<FailureOutcome> {
  if (isOfflineError(error)) return 'offline'
  if (!(error instanceof ApiError)) return 'offline' // 响应解析失败等未知异常视同响应丢失,安全重放
  entry = storedEntry(entry)
  const lastError = error.message
  if (error.status === 401) {
    await putRecord('syncOutbox', { ...entry, status: 'needs-relogin', lastError }).catch(() => undefined)
    return 'paused'
  }
  if (error.status === 403) {
    await putRecord('syncOutbox', { ...entry, status: 'permission-denied', lastError }).catch(() => undefined)
    return 'rejected'
  }
  const payload = error.payload as { code?: string; retryable?: boolean } | undefined
  const pendingPractice = entry.path === '/checkins' && (entry.body as { contractVersion?: number } | null)?.contractVersion === 2
    && payload?.retryable === true && ['PRACTICE_COMPLETION_PENDING', 'REWARD_DATE_NOT_OPEN'].includes(payload.code ?? '')
  if (error.status === 409 && !pendingPractice) {
    await putRecord('syncOutbox', { ...entry, status: 'conflict', lastError }).catch(() => undefined)
    return 'rejected'
  }
  // 408 / 429 / 5xx / 其它 4xx:指数退避,永不自动丢弃
  const attempts = entry.attempts + 1
  const nextRetryAt = new Date(now.getTime() + backoffDelayMs(attempts)).toISOString()
  await putRecord('syncOutbox', { ...entry, attempts, nextRetryAt, lastError }).catch(() => undefined)
  /* v2 打卡的 409(PENDING/REWARD_DATE_NOT_OPEN)是「来源还没到」的可重试冲突,
     不能按永久拒绝上报;其它 4xx 才是重放也不会成功的永久拒绝。 */
  return isPermanentStatus(error.status) && !pendingPractice ? 'rejected' : 'kept'
}

export type FlushSummary = {
  sent: number
  /** 本轮尝试过但因 403/409/429/5xx 等保留的记录数。 */
  kept: number
  /** 本轮未尝试的记录数(其它账号、暂停/冲突待处理、退避未到期、离线/401 后剩余)。 */
  deferred: number
  /** 因 401 暂停(需重新登录)的记录数。 */
  paused: number
  /** 恒为 0:关键记录不再自动丢弃(字段保留以兼容旧调用方)。 */
  dropped: number
  /** true 表示另一个 flush 正在进行,本轮未执行。 */
  locked: boolean
}

function emptySummary(locked: boolean): FlushSummary {
  return { sent: 0, kept: 0, deferred: 0, paused: 0, dropped: 0, locked }
}

export type FlushDeps = {
  fetchImpl?: typeof fetch
  now?: () => Date
  onSynced?: SyncedCallback
  /** 仅 syncOrEnqueue 直发成功时触发:拿到服务端响应(如新建记录的服务端 id),用于回写本地缓存。 */
  onSent?: (response: unknown, entry: OutboxEntry) => void | Promise<unknown>
}

/**
 * 重放队列:只发送「所属账号 == 当前会话身份」的组(切账号不串号);
 * 同账号同一时间只跑一轮(内存锁 + 跨标签页 localStorage 锁);
 * 成功后回调 onSynced;断网/401 立即停下该组,剩下的等下一轮。
 */
export async function flushOutbox(deps: FlushDeps = {}): Promise<FlushSummary> {
  if (flushRunning) return emptySummary(true)
  flushRunning = true
  const lockToken = acquireStorageLock()
  if (lockToken === null) {
    flushRunning = false
    return emptySummary(true)
  }
  try {
    const now = deps.now ?? (() => new Date())
    const identity = currentIdentity()
    const identityRevision = getSessionRevision()
    const summary = emptySummary(false)
    const stored = await getAllRecordsAny<OutboxEntry>('syncOutbox').catch(() => [] as OutboxEntry[])

    // 第一轮筛选:归属不符 / 暂停/权限/冲突待处理 / 退避未到期 → deferred
    const eligible: OutboxEntry[] = []
    for (const raw of stored) {
      const entry: OutboxEntry = { ...raw, status: raw.status ?? 'pending' }
      const owner = ownerOf(entry, identity)
      if (identity === null || owner !== identity) { summary.deferred += 1; continue }
      if (entry.status !== 'pending') { summary.deferred += 1; continue }
      if (entry.nextRetryAt && Date.parse(entry.nextRetryAt) > now().getTime()) { summary.deferred += 1; continue }
      eligible.push(entry)
    }
    eligible.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    // Stable topological order: move only explicitly-required mutations ahead
    // of their dependents. Legacy check-ins also depend on queued practice
    // sessions; unrelated outbox writes retain FIFO order.
    const remaining = [...eligible]
    const eligibleKeys = new Set(eligible.map((entry) => entry.idempotencyKey))
    const ordered: OutboxEntry[] = []
    while (remaining.length) {
      const index = remaining.findIndex((entry) => {
        const dependencies = [...(entry.dependsOn ?? [])]
        if (entry.path === '/checkins') {
          dependencies.push(...eligible
            .filter((candidate) => candidate.path === '/practice-sessions')
            .map((candidate) => candidate.idempotencyKey))
        }
        return !dependencies.some((key) => eligibleKeys.has(key))
      })
      if (index < 0) { ordered.push(...remaining); break }
      const [entry] = remaining.splice(index, 1)
      eligibleKeys.delete(entry.idempotencyKey)
      ordered.push(entry)
    }

    const sentEntries: OutboxEntry[] = []
    const sentKeys = new Set<string>()
    let halted = false // 断网或 401:本组剩余不再尝试
    for (let index = 0; index < ordered.length; index += 1) {
      const entry = ordered[index]
      if (currentIdentity() !== identity || getSessionRevision() !== identityRevision) halted = true
      if (halted) { summary.deferred += 1; continue }
      const unresolvedDependencies = (entry.dependsOn ?? []).some((dependency) => {
        if (sentKeys.has(dependency)) return false
        return stored.some((item) => item.idempotencyKey === dependency)
      })
      const unresolvedPracticeSession = entry.path === '/checkins' && stored.some((item) =>
        ownerOf(item, identity) === identity && item.path === '/practice-sessions' && !sentKeys.has(item.idempotencyKey))
      if (unresolvedDependencies || unresolvedPracticeSession) { summary.deferred += 1; continue }
      try {
        const response = await apiFetch(entry.path, {
          method: entry.method,
          body: entry.body,
          idempotencyKey: entry.idempotencyKey,
          fetchImpl: deps.fetchImpl,
          expectedUsername: identity ?? undefined,
        })
        await deleteRecordAny('syncOutbox', entry.id).catch(() => undefined)
        if (currentIdentity() === identity && getSessionRevision() === identityRevision && deps.onSent) { try { await deps.onSent(response, entry) } catch { /* response persistence is retried by authoritative pull */ } }
        summary.sent += 1
        sentEntries.push(entry)
        sentKeys.add(entry.idempotencyKey)
      } catch (error) {
        const outcome = await applySendFailure(entry, error, now())
        if (outcome === 'offline') { halted = true; summary.deferred += 1 }
        else if (outcome === 'paused') {
          halted = true
          summary.paused += 1
          // 401 意味着该账号会话失效:整个 userId 组一起暂停,等重新登录后恢复
          for (const rest of ordered.slice(index + 1)) {
            await putRecord('syncOutbox', { ...rest, status: 'needs-relogin' as const, lastError: '登录状态已失效' })
              .catch(() => undefined)
            summary.paused += 1
          }
        }
        else { summary.kept += 1 }
      }
    }

    if (sentEntries.length > 0 && currentIdentity() === identity && getSessionRevision() === identityRevision && deps.onSynced) {
      try { await deps.onSynced(sentEntries) } catch { /* 回调异常不影响同步结果 */ }
    }
    return summary
  } finally {
    releaseStorageLock(lockToken)
    flushRunning = false
  }
}

/** 队列记录在 IndexedDB 里的完整 id(账号命名空间前缀)。 */
function storedOutboxId(entry: OutboxEntry, identity: string | null): string {
  return entry.id.startsWith('u:') || !identity ? entry.id : `u:${identity}:${entry.id}`
}

export type SyncAttemptResult = {
  /** sent=直发成功;queued=已入队(离线/401/408/429/5xx 等可补传);rejected=服务端永久拒绝。 */
  result: 'sent' | 'queued' | 'rejected'
  /** 本次直发对应的队列记录(成功时已删除,其余情况保留)。 */
  entry: OutboxEntry
  /** 永久拒绝时的原始错误(供 UI 展示服务端给出的可读原因)。 */
  error?: unknown
}

export type SyncAttemptDeps = FlushDeps & {
  /**
   * 永久拒绝(403/409/400 等)时删除对应队列记录:
   * 这类变更已判定失败,重放同一个幂等键也不会成功,不应在以后偷偷补传。
   */
  discardOnReject?: boolean
}

/**
 * 双写入口(P11:先创建 outbox 记录并固定 clientMutationId,再直发同一个键)。
 * 与 syncOrEnqueue 的区别:把「服务端永久拒绝」从「已排队」里拆出来,
 * 调用方(如商城购买)可据此撤销乐观本地状态并清理队列记录。
 */
export async function syncOrEnqueueWithOutcome(input: EnqueueInput, deps: SyncAttemptDeps = {}): Promise<SyncAttemptResult> {
  const identity = currentIdentity()
  const identityRevision = getSessionRevision()
  const entry = await enqueueMutation(input, deps.now)
  if (currentIdentity() !== identity || getSessionRevision() !== identityRevision) return { result: 'queued', entry }
  if ((entry.dependsOn ?? []).length) {
    // A dependency still in the durable queue must be sent first. `flushOutbox`
    // enforces the same barrier if an online event races this write.
    const queued = await getAllRecordsAny<OutboxEntry>('syncOutbox').catch(() => [] as OutboxEntry[])
    if (currentIdentity() !== identity || getSessionRevision() !== identityRevision) return { result: 'queued', entry }
    const dependencyPending = (entry.dependsOn ?? []).some((dependency) =>
      queued.some((item) => ownerOf(item, identity) === identity && item.idempotencyKey === dependency && item.idempotencyKey !== entry.idempotencyKey))
    if (dependencyPending) {
      await flushOutbox(deps)
      if (currentIdentity() !== identity || getSessionRevision() !== identityRevision) return { result: 'queued', entry }
      const afterFlush = await getAllRecordsAny<OutboxEntry>('syncOutbox').catch(() => [] as OutboxEntry[])
      if (currentIdentity() !== identity || getSessionRevision() !== identityRevision) return { result: 'queued', entry }
      if (afterFlush.some((item) => ownerOf(item, identity) === identity && item.idempotencyKey === entry.idempotencyKey)) return { result: 'queued', entry }
      return { result: 'sent', entry }
    }
  }
  if (currentIdentity() !== identity || getSessionRevision() !== identityRevision) return { result: 'queued', entry }
  try {
    const response = await apiFetch(entry.path, {
      method: entry.method,
      body: entry.body,
      idempotencyKey: entry.idempotencyKey,
      fetchImpl: deps.fetchImpl,
      expectedUsername: identity ?? undefined,
    })
    await deleteRecordAny('syncOutbox', storedOutboxId(entry, identity)).catch(() => undefined)
    if (currentIdentity() === identity && getSessionRevision() === identityRevision && deps.onSent) {
      try { await deps.onSent(response, entry) } catch { /* 回写失败不影响同步结果 */ }
    }
    if (currentIdentity() === identity && getSessionRevision() === identityRevision && deps.onSynced) {
      try { await deps.onSynced([entry]) } catch { /* 同上 */ }
    }
    return { result: 'sent', entry }
  } catch (error) {
    const outcome = await applySendFailure(entry, error, (deps.now ?? (() => new Date()))())
    if (outcome === 'rejected') {
      if (deps.discardOnReject) await deleteRecordAny('syncOutbox', storedOutboxId(entry, identity)).catch(() => undefined)
      return { result: 'rejected', entry, error }
    }
    return { result: 'queued', entry }
  }
}

/**
 * 双写入口(P11:先创建 outbox 记录并固定 clientMutationId,再直发同一个键)。
 * 返回 'sent'(已同步)或 'queued'(已入队,按状态机等待补传/处理)。
 * 兼容契约:服务端永久拒绝也返回 'queued'(记录按状态机保留,不自动丢弃);
 * 需要区分永久拒绝的调用方改用 syncOrEnqueueWithOutcome。
 */
export async function syncOrEnqueue(input: EnqueueInput, deps: FlushDeps = {}): Promise<'sent' | 'queued'> {
  const { result } = await syncOrEnqueueWithOutcome(input, deps)
  return result === 'sent' ? 'sent' : 'queued'
}

/** 当前账号命名空间内的全部记录(按创建时间排序),供 UI 展示同步状态/冲突入口。 */
export async function listOutboxEntries(): Promise<OutboxEntry[]> {
  const entries = await getAllRecords<OutboxEntry>('syncOutbox').catch(() => [] as OutboxEntry[])
  return entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** 重新登录成功后调用:把 needs-relogin 记录恢复为 pending,下一轮 flush 继续补传。 */
export async function resumeAfterRelogin(): Promise<number> {
  const identity = currentIdentity()
  const revision = getSessionRevision()
  const entries = await getAllRecords<OutboxEntry>('syncOutbox').catch(() => [] as OutboxEntry[])
  let resumed = 0
  for (const entry of entries) {
    if (currentIdentity() !== identity || getSessionRevision() !== revision) break
    if (entry.status === 'needs-relogin') {
      await putRecord('syncOutbox', storedEntry({ ...entry, status: 'pending' })).catch(() => undefined)
      resumed += 1
    }
  }
  return resumed
}

/** 用户显式重试一条记录(冲突/权限错误的解决入口之一):重置状态与退避。 */
export async function retryOutboxEntry(id: string): Promise<boolean> {
  const identity = currentIdentity()
  const revision = getSessionRevision()
  const entry = await getRecord<OutboxEntry>('syncOutbox', id).catch(() => undefined)
  if (!entry || currentIdentity() !== identity || getSessionRevision() !== revision) return false
  await putRecord('syncOutbox', storedEntry({ ...entry, status: 'pending', attempts: 0, nextRetryAt: undefined, lastError: undefined }))
  return true
}

/** 用户显式移除一条记录(如放弃冲突的本地变更)——这是唯一会删除未同步记录的入口。 */
export async function removeOutboxEntry(id: string): Promise<void> {
  await deleteRecord('syncOutbox', id).catch(() => undefined)
}

let autoFlushStarted = false
/* The app bootstraps the listener before the server session is known. Keep the
   latest callback so adopting a session can still trigger the authoritative
   progress pull after a queued mutation is replayed. */
let autoFlushOptions: { onSynced?: SyncedCallback } = {}

/** 启动自动补传:online 事件 + 每 30 秒一轮。浏览器环境调用一次即可。 */
export function startOutboxAutoFlush(options: { onSynced?: SyncedCallback } = {}): void {
  if (typeof globalThis.addEventListener !== 'function') return
  if (options.onSynced) autoFlushOptions = { onSynced: options.onSynced }
  if (autoFlushStarted) {
    /* A late session adoption must not wait for the next 30s interval. */
    void flushOutbox(autoFlushOptions)
    return
  }
  autoFlushStarted = true
  globalThis.addEventListener('online', () => { void flushOutbox(autoFlushOptions) })
  globalThis.setInterval?.(() => { void flushOutbox(autoFlushOptions) }, 30_000)
}
