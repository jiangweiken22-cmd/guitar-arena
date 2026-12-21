import { randomId } from './randomId'
/**
 * P4 练习计时状态机(规格「练习计时和每日目标」)。
 *
 * 核心不变量:
 * 1. 计时只证明练习时长:会计口径只依赖持久化的 startedAt + 累计秒数,
 *    刷新/锁屏/切后台后用当前时间重建,绝不依赖 setInterval 精度;
 * 2. 每个 (userId, scoreKey) 至多一个未结束会话;同一用户同一时间至多一个
 *    running 会话——开始新会话时其它运行中会话先自动暂停(数据不丢),
 *    切换曲谱由 UI 在切换前调用 endPracticeSession 保存;
 * 3. 保存并结束经 syncOrEnqueue 发 POST /practice-sessions,固定幂等键
 *    timer-v2:<sessionId>:直发与断网重放共享同一 clientMutationId,
 *    同一会话重复提交不会重复计时或积分(服务端 runIdempotent);
 * 4. 跨午夜拆分由服务端按用户时区完成:客户端只负责发送一致的
 *    startedAt/endedAt/seconds/timezone 参数;
 * 5. 会话不足 1 秒不上送(服务端最小校验为 1 秒);短于每日目标的练习照常保存;
 *    已打卡后的加练与会话保存互不耦合。
 *
 * 存储:localStorage `tingxian-practice-timer:<userId>:<scoreKey>`(沿用旧键位,
 * 旧版 {startedAt, accumulatedMs, running} 记录加载时自动迁移为新状态机)。
 */

import { syncOrEnqueue, type EnqueueInput, type OutboxEntry } from './api/outbox'
import { getAllRecords } from './db'
import type { PracticeActivitySnapshot, PracticeCompletionMetadata } from './api/practice'
import { getSessionUser } from './api/auth'

/** P4 计划中的会话状态(公开契约)。 */
export type PracticeSessionState = {
  sessionId: string
  userId: string
  /** 客户端曲谱标识(scoreKey);未选曲谱时缺省。 */
  scoreId?: string
  /** 会话首次开始的 ISO 时间。 */
  startedAt: string
  /** 已落账的累计练习秒数(不含进行中当前段;当前段由 segmentStartedAtMs 重建)。 */
  elapsedSeconds: number
  running: boolean
  paused: boolean
  saved: boolean
}

/** Original active intervals are a goal read model; accounting payloads remain unchanged. */
export type PracticeActiveInterval = { startedAt: string; endedAt: string }

/** 持久化形态:公开状态 + 内部重建字段。 */
export type PersistedPracticeSession = PracticeSessionState & {
  /** 存储键里的曲谱槽位(未选曲谱为 'unselected')。 */
  scoreKey: string
  /** Original completed active segments; absent on historic records with unknown pauses. */
  goalActiveIntervals?: PracticeActiveInterval[]
  /** Only timers created by the activity-aware client may claim complete evidence. */
  activityEvidenceVersion?: 1
  /** New observations after upgrading a historic timer; excludes local legacy estimates. */
  activityObservedIntervals?: PracticeActiveInterval[]
  /** Frozen before enqueue; retries and refreshes reuse exactly this mutation. */
  pendingWrite?: EnqueueInput
  /** running 时当前段的起点(ms epoch);暂停/结束后移除。 */
  segmentStartedAtMs?: number
  /** 最近一次由 running 转为暂停的墙钟时刻(ms epoch);用于结束时锚定练习区间。 */
  lastActiveAtMs?: number
  /** Old paused records have no original last-active instant; never mint cards from receipt-time inference. */
  completionTimeSource?: 'inferred'
}

/** 旧版(P4 之前)计时器持久化记录。 */
type LegacyTimerRecord = { startedAt: number | null; accumulatedMs: number; running: boolean }

export type PracticeTimerDeps = {
  /** 时钟注入(测试用假时钟);返回 ms epoch。 */
  now?: () => number
  /** 存储注入;缺省 localStorage,不可用时退化为内存态(隐私模式)。 */
  storage?: Storage
}

export type EndPracticeOptions = {
  /** 服务端曲谱行 id(scores.id);仅在上过云时携带,本地 scoreKey 不作服务端外键。 */
  serverScoreId?: string | null
  /** 用户时区(IANA);缺省 Asia/Shanghai。 */
  timezone?: string
  /**
   * 保存链路(连离线队列)都写不进时:true 保留会话待重试(独立「结束并保存」);
   * 为兼容调用方保留该选项；v2无论取值都保留无法写入队列的冻结事件。
   */
  keepOnFailure?: boolean
  fetchImpl?: typeof fetch
  /** 直发成功回调:拿到服务端响应(含跨午夜拆分后的 sessions 数组),供调用方回写本地缓存。 */
  onSent?: (response: unknown, ended: EndedPracticeSession) => void | Promise<unknown>
  /** 同步成功回调(如 requestProgressResync)。 */
  onSynced?: () => void
}

export type EndedPracticeSession = PracticeCompletionMetadata & {
  sessionId: string
  scoreKey: string
  seconds: number
  goalActiveIntervals: PracticeActiveInterval[]
  eventId: string
  mutationId?: string
  activity: PracticeActivitySnapshot
  /** Explicitly preserved old/ambiguous records must not be silently resubmitted. */
  errorCode?: 'LEGACY_EVENT_ID_AMBIGUOUS' | 'PRACTICE_TIMER_STORAGE_UNAVAILABLE' | 'PRACTICE_TIMER_ACCOUNT_CHANGED'
  /**
   * 服务端口径的练习区间:[startedAt, endedAt] 与 seconds 恒等(±2s 容差内)。
   * 练习区间锚定在「最后一次活动」向前推 seconds 秒:未暂停时等于真实起止;
   * 有暂停时把各段练习压缩到最近活动窗口(跨午夜拆分以该窗口为准)。
   */
  startedAt: string
  endedAt: string
  /** skipped = 不足 1 秒未上送;failed = 连离线队列都写不进(见 keepOnFailure)。 */
  syncResult: 'sent' | 'queued' | 'failed' | 'skipped'
}

const KEY_PREFIX = 'tingxian-practice-timer'
const UNSELECTED = 'unselected'

export function practiceSessionStorageKey(userId: string, scoreKey?: string): string {
  return `${KEY_PREFIX}:${userId || 'guest'}:${scoreKey || UNSELECTED}`
}

function storageOf(deps: PracticeTimerDeps): Storage | null {
  try {
    return deps.storage ?? globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function nowMs(deps: PracticeTimerDeps): number {
  return deps.now?.() ?? Date.now()
}

function isLegacyRecord(value: unknown): value is LegacyTimerRecord {
  return typeof value === 'object' && value !== null && 'accumulatedMs' in value && !('sessionId' in value)
}

function isPersistedSession(value: unknown): value is PersistedPracticeSession {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<PersistedPracticeSession>
  return typeof record.sessionId === 'string'
    && typeof record.userId === 'string'
    && typeof record.startedAt === 'string'
    && typeof record.elapsedSeconds === 'number'
}

/** 旧版记录迁移:累计毫秒→累计秒;running 段起点沿用旧 startedAt;幂等键确定性(同一旧记录永远同键)。 */
function migrateLegacy(userId: string, scoreKey: string, legacy: LegacyTimerRecord, atMs: number): PersistedPracticeSession | null {
  const accumulatedMs = typeof legacy.accumulatedMs === 'number' && legacy.accumulatedMs > 0 ? legacy.accumulatedMs : 0
  const running = legacy.running === true && typeof legacy.startedAt === 'number'
  if (!running && accumulatedMs <= 0) return null
  const elapsedSeconds = Math.floor(accumulatedMs / 1000)
  return {
    sessionId: `legacy:${userId || 'guest'}:${scoreKey || UNSELECTED}`,
    userId,
    scoreId: scoreKey || undefined,
    scoreKey: scoreKey || UNSELECTED,
    startedAt: new Date(running ? (legacy.startedAt as number) : atMs - accumulatedMs).toISOString(),
    elapsedSeconds,
    running,
    paused: !running,
    saved: false,
    segmentStartedAtMs: running ? (legacy.startedAt as number) : undefined,
    ...(!running ? { completionTimeSource: 'inferred' as const } : {}),
  }
}

function persist(storage: Storage | null, session: PersistedPracticeSession): void {
  if (!storage) return
  try {
    storage.setItem(practiceSessionStorageKey(session.userId, session.scoreKey), JSON.stringify(session))
  } catch { /* 存储不可用:会话保留在调用方内存态,不清零 */ }
}

function remove(storage: Storage | null, userId: string, scoreKey: string): void {
  try { storage?.removeItem(practiceSessionStorageKey(userId, scoreKey)) } catch { /* 忽略 */ }
}

/** 读取会话(含旧格式迁移);无记录/已结束/损坏时返回 null。 */
export function loadPracticeSession(userId: string, scoreKey: string | undefined, deps: PracticeTimerDeps = {}): PersistedPracticeSession | null {
  const storage = storageOf(deps)
  if (!storage) return null
  const key = practiceSessionStorageKey(userId, scoreKey)
  let raw: string | null = null
  try { raw = storage.getItem(key) } catch { return null }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (isLegacyRecord(parsed)) {
      const migrated = migrateLegacy(userId, scoreKey ?? UNSELECTED, parsed, nowMs(deps))
      if (migrated) persist(storage, migrated)
      return migrated
    }
    if (isPersistedSession(parsed)) {
      if (parsed.saved && !parsed.pendingWrite) return null
      return { ...parsed, scoreKey: parsed.scoreKey || (scoreKey ?? UNSELECTED) }
    }
  } catch { /* 损坏记录视为无会话 */ }
  return null
}

/** 列出该用户全部未结束会话(跨曲谱),用于防多会话与未保存时长汇总。 */
export function listPracticeSessions(userId: string, deps: PracticeTimerDeps = {}): PersistedPracticeSession[] {
  const storage = storageOf(deps)
  if (!storage) return []
  const prefix = `${KEY_PREFIX}:${userId || 'guest'}:`
  const sessions: PersistedPracticeSession[] = []
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (!key || !key.startsWith(prefix)) continue
      const scoreKey = key.slice(prefix.length)
      const session = loadPracticeSession(userId, scoreKey, deps)
      if (session) sessions.push(session)
    }
  } catch { /* 枚举失败时返回已收集部分 */ }
  return sessions
}

/** 会话当前的完整练习秒数:已落账累计 + 进行中段(按当前时间重建,不靠定时器)。 */
export function sessionElapsedSeconds(session: PersistedPracticeSession, atMs?: number): number {
  const segment = session.running && typeof session.segmentStartedAtMs === 'number'
    ? Math.max(0, Math.floor(((atMs ?? Date.now()) - session.segmentStartedAtMs) / 1000))
    : 0
  return session.elapsedSeconds + segment
}

/** 该用户全部未结束会话的当前总秒数(多曲谱当日累计的「本地未保存」部分)。 */
export function unsavedElapsedSeconds(userId: string, atMs?: number, deps: PracticeTimerDeps = {}): number {
  return listPracticeSessions(userId, deps).reduce((sum, session) => sum + sessionElapsedSeconds(session, atMs), 0)
}

/** Trust only observed active segments. Historic accumulated seconds never gain invented endpoints. */
export function practiceGoalIntervals(session: PersistedPracticeSession, atMs = Date.now()): PracticeActiveInterval[] {
  const intervals = Array.isArray(session.goalActiveIntervals) ? [...session.goalActiveIntervals] : []
  if (session.goalActiveIntervals === undefined && session.completionTimeSource !== 'inferred' && !session.running
    && typeof session.lastActiveAtMs === 'number' && session.elapsedSeconds > 0
    && session.lastActiveAtMs - Date.parse(session.startedAt) === session.elapsedSeconds * 1000) {
    // A historic uninterrupted interval is replayable only when both original endpoints agree exactly.
    intervals.push({ startedAt: session.startedAt, endedAt: new Date(session.lastActiveAtMs).toISOString() })
  }
  if (session.running && typeof session.segmentStartedAtMs === 'number') {
    const seconds = Math.max(0, Math.floor((atMs - session.segmentStartedAtMs) / 1000))
    if (seconds > 0) intervals.push({ startedAt: new Date(session.segmentStartedAtMs).toISOString(),
      endedAt: new Date(session.segmentStartedAtMs + seconds * 1000).toISOString() })
  }
  return intervals
}

/** Wire evidence excludes the local-only legacy uninterrupted-interval estimate. */
function practiceActivity(session: PersistedPracticeSession, atMs: number, seconds: number): PracticeActivitySnapshot {
  const raw = observedActivityIntervals(session, atMs)
  const segments: PracticeActiveInterval[] = []
  let total = 0
  let previousEnd = -Infinity
  let valid = true
  for (const interval of raw) {
    const start = Date.parse(interval.startedAt)
    const end = Date.parse(interval.endedAt)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < previousEnd || end > atMs) { valid = false; continue }
    segments.push({ startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString() })
    total += end - start
    previousEnd = end
  }
  if (total > seconds * 1000) return { version: 1, status: 'unavailable', segments: [] }
  const status = !segments.length ? 'unavailable'
    : valid && session.activityEvidenceVersion === 1 && total === seconds * 1000 ? 'complete' : 'partial'
  return { version: 1, status, segments }
}

function observedActivityIntervals(session: PersistedPracticeSession, atMs: number): PracticeActiveInterval[] {
  return practiceGoalIntervals({ ...session, goalActiveIntervals: session.activityEvidenceVersion === 1
    ? session.goalActiveIntervals ?? [] : session.activityObservedIntervals ?? [] }, atMs)
}

export function practiceGoalSeconds(intervals: PracticeActiveInterval[], date: string, timezone: string): number {
  return intervals.reduce((total, interval) => {
    if (!interval || typeof interval.startedAt !== 'string' || typeof interval.endedAt !== 'string') return total
    const start = Date.parse(interval.startedAt)
    const end = Date.parse(interval.endedAt)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return total
    return total + splitSessionByLocalDate(timezone, start, end)
      .reduce((sum, segment) => sum + (segment.date === date ? segment.seconds : 0), 0)
  }, 0)
}

export function unsavedPracticeGoalSeconds(userId: string, date: string, timezone: string, atMs = Date.now(), deps: PracticeTimerDeps = {}): number {
  return listPracticeSessions(userId, deps).reduce((sum, session) => sum + practiceGoalSeconds(practiceGoalIntervals(session, atMs), date, timezone), 0)
}

/* ── 本地会话记录的日期归属(与服务端 routes-practice.mjs 同算法):
   结束的会话按用户时区的本地日期边界拆分,跨午夜时每段各写一条本地记录。 ── */

export function localDateInZone(tz: string, utcMs: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(utcMs))
}

function tzOffsetMs(tz: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(utcMs))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '0'
  const wall = Date.UTC(Number(get('year')), Number(get('month')) - 1, Number(get('day')), Number(get('hour')), Number(get('minute')), Number(get('second')))
  return wall - Math.floor(utcMs / 1000) * 1000
}

export function nextLocalMidnightMs(tz: string, utcMs: number): number {
  const [year, month, day] = localDateInZone(tz, utcMs).split('-').map(Number)
  const wallMidnight = Date.UTC(year, month - 1, day + 1)
  let guess = wallMidnight - tzOffsetMs(tz, utcMs)
  for (let index = 0; index < 3; index += 1) {
    const refined = wallMidnight - tzOffsetMs(tz, guess)
    if (refined === guess) break
    guess = refined
  }
  return guess
}

/** 把 [startedMs, endedMs) 按 tz 时区的本地日期边界切段;秒数分摊与服务端一致(总和恒等)。 */
export function splitSessionByLocalDate(tz: string, startedMs: number, endedMs: number): Array<{ startedAt: string; endedAt: string; seconds: number; date: string }> {
  const segments: Array<{ startedAt: string; endedAt: string; seconds: number; date: string }> = []
  let cursor = startedMs
  let accounted = 0
  while (cursor < endedMs) {
    const boundary = Math.min(nextLocalMidnightMs(tz, cursor), endedMs)
    if (boundary <= cursor) break
    const seconds = Math.round((boundary - startedMs) / 1000) - accounted
    accounted += seconds
    segments.push({
      startedAt: new Date(cursor).toISOString(),
      endedAt: new Date(boundary).toISOString(),
      seconds,
      date: localDateInZone(tz, cursor),
    })
    cursor = boundary
  }
  return segments
}

/**
 * 开始/继续计时(幂等):
 * - 本曲已有未结束会话:running 原样返回,paused 视为继续(同一 sessionId,防重复计时);
 * - 本用户其它曲谱有 running 会话:先自动暂停(防同时多会话,数据不丢),返回值里带出;
 * - 否则新建会话(sessionId 随机; startedAt 取当前时间)。
 */
export function startPracticeSession(
  userId: string,
  scoreKey: string | undefined,
  deps: PracticeTimerDeps = {},
): { session: PersistedPracticeSession; pausedOthers: PersistedPracticeSession[] } {
  const storage = storageOf(deps)
  const at = nowMs(deps)
  const existing = loadPracticeSession(userId, scoreKey, deps)
  const pausedOthers: PersistedPracticeSession[] = []
  for (const other of listPracticeSessions(userId, deps)) {
    if (!other.running || other.scoreKey === (scoreKey || UNSELECTED)) continue
    const paused = pauseSessionRecord(other, at)
    persist(storage, paused)
    pausedOthers.push(paused)
  }
  if (existing) {
    if (existing.pendingWrite) return { session: existing, pausedOthers }
    if (existing.running) return { session: existing, pausedOthers }
    const resumed: PersistedPracticeSession = { ...existing, goalActiveIntervals: practiceGoalIntervals(existing, at),
      activityObservedIntervals: observedActivityIntervals(existing, at), running: true, paused: false, segmentStartedAtMs: at }
    persist(storage, resumed)
    return { session: resumed, pausedOthers }
  }
  const session: PersistedPracticeSession = {
    sessionId: randomId(),
    userId,
    scoreId: scoreKey || undefined,
    scoreKey: scoreKey || UNSELECTED,
    startedAt: new Date(at).toISOString(),
    elapsedSeconds: 0,
    goalActiveIntervals: [],
    activityEvidenceVersion: 1,
    running: true,
    paused: false,
    saved: false,
    segmentStartedAtMs: at,
  }
  persist(storage, session)
  return { session, pausedOthers }
}

function pauseSessionRecord(session: PersistedPracticeSession, atMs: number): PersistedPracticeSession {
  if (!session.running) return session
  return {
    ...session,
    elapsedSeconds: sessionElapsedSeconds(session, atMs),
    goalActiveIntervals: practiceGoalIntervals(session, atMs),
    activityObservedIntervals: observedActivityIntervals(session, atMs),
    running: false,
    paused: true,
    segmentStartedAtMs: undefined,
    lastActiveAtMs: atMs,
  }
}

/** 暂停:进行中段时间落账,刷新/锁屏后按暂停态恢复。非运行中调用为空操作。 */
export function pausePracticeSession(userId: string, scoreKey: string | undefined, deps: PracticeTimerDeps = {}): PersistedPracticeSession | null {
  const session = loadPracticeSession(userId, scoreKey, deps)
  if (!session) return null
  const paused = pauseSessionRecord(session, nowMs(deps))
  if (paused !== session) persist(storageOf(deps), paused)
  return paused
}

/** 继续:从暂停态恢复计时;已开始/无会话时为空操作(防重复计时)。 */
export function resumePracticeSession(userId: string, scoreKey: string | undefined, deps: PracticeTimerDeps = {}): PersistedPracticeSession | null {
  const session = loadPracticeSession(userId, scoreKey, deps)
  if (!session) return null
  return startPracticeSession(userId, scoreKey, deps).session
}

/** 放弃本次计时(用户显式「重新计时」):不上送、不计时长。 */
export function discardPracticeSession(userId: string, scoreKey: string | undefined, deps: PracticeTimerDeps = {}): void {
  remove(storageOf(deps), userId, scoreKey ?? UNSELECTED)
}

/**
 * 保存并结束会话:
 * - 计算总秒数 → 标记 saved 持久化(刷窗/重复点击不会重复发送) →
 *   syncOrEnqueue POST /practice-sessions(新事件固定幂等键 timer-v2:<sessionId>,断网排队) →
 *   清除活动会话记录;
 * - 不足 1 秒:直接清除,不上送(syncResult 'skipped');
 * - 连队列都写不进(syncResult 'failed'):恢复暂停态，保留冻结请求可重试。
 */
export async function endPracticeSession(
  userId: string,
  scoreKey: string | undefined,
  deps: PracticeTimerDeps = {},
  options: EndPracticeOptions = {},
): Promise<EndedPracticeSession | null> {
  const storage = storageOf(deps)
  let session = loadPracticeSession(userId, scoreKey, deps)
  if (!session) return null
  const at = nowMs(deps)
  let seconds = sessionElapsedSeconds(session, at)
  const endedMs = session.running || typeof session.lastActiveAtMs !== 'number' ? at : session.lastActiveAtMs
  const inferredCompletion = session.completionTimeSource === 'inferred'
    || (!session.running && typeof session.lastActiveAtMs !== 'number')
  const startedMs = endedMs - seconds * 1000
  const ended: EndedPracticeSession = {
    sessionId: session.sessionId,
    eventId: session.sessionId,
    scoreKey: session.scoreKey,
    seconds,
    goalActiveIntervals: practiceGoalIntervals(session, at),
    activity: practiceActivity(session, endedMs, seconds),
    startedAt: new Date(startedMs).toISOString(),
    endedAt: new Date(endedMs).toISOString(),
    syncResult: 'skipped',
  }
  if (seconds < 1 && !session.pendingWrite) {
    remove(storage, userId, session.scoreKey)
    return ended
  }
  let write = session.pendingWrite
  try {
    const sameOwner = () => (getSessionUser()?.username ?? globalThis.localStorage?.getItem('tingxian-active-account') ?? 'guest') === userId
    if (!sameOwner()) { ended.errorCode = 'PRACTICE_TIMER_ACCOUNT_CHANGED'; throw new Error('timer-account-changed') }
    if (!write) {
      // Read the durable queue before changing legacy IDs. Never upgrade an existing mutation's body/key.
      const entries = await getAllRecords<OutboxEntry>('syncOutbox')
      if (!sameOwner()) { ended.errorCode = 'PRACTICE_TIMER_ACCOUNT_CHANGED'; throw new Error('timer-account-changed') }
      const refreshed = loadPracticeSession(userId, scoreKey, deps)
      if (!refreshed || refreshed.sessionId !== session.sessionId) return null
      if (refreshed?.pendingWrite) { session = refreshed; write = refreshed.pendingWrite }
      const queued = entries.find((entry) =>
        entry.path === '/practice-sessions' && (!entry.userId || entry.userId === userId)
        && [`timer:${session!.sessionId}`, `timer-v2:${session!.sessionId}`].includes(entry.idempotencyKey))
      if (write) { /* Another save already froze this event while the queue was read. */ }
      else if (queued) {
        write = { path: queued.path, method: queued.method, body: queued.body, idempotencyKey: queued.idempotencyKey }
        if (queued.dependsOn) write.dependsOn = queued.dependsOn
        const body = queued.body as { seconds?: number; endedAt?: string }
        if ((session.sessionId.startsWith('legacy:') && inferredCompletion)
          || body.seconds !== seconds || (!inferredCompletion && body.endedAt !== ended.endedAt)) {
          ended.errorCode = 'LEGACY_EVENT_ID_AMBIGUOUS'
          ended.syncResult = 'failed'
          return ended
        }
      } else {
        if (session.sessionId.startsWith('legacy:')) {
          session = { ...session, sessionId: randomId() }
          ended.sessionId = session.sessionId
          ended.eventId = session.sessionId
        }
        write = {
          path: '/practice-sessions',
          body: {
            ...(!inferredCompletion ? { contractVersion: 2, activity: ended.activity } : {}),
            completionId: session.sessionId,
            completionTimeSource: inferredCompletion ? 'inferred' : 'original',
            seconds,
            startedAt: ended.startedAt,
            endedAt: ended.endedAt,
            source: 'timer',
            ...(options.serverScoreId ? { scoreId: options.serverScoreId } : {}),
            timezone: options.timezone ?? 'Asia/Shanghai',
          },
          idempotencyKey: `${inferredCompletion ? 'timer' : 'timer-v2'}:${session.sessionId}`,
        }
      }
    }
    const body = write.body as { contractVersion?: 1 | 2; completionId?: string; seconds: number; startedAt: string; endedAt: string; activity?: PracticeActivitySnapshot }
    seconds = body.seconds
    Object.assign(ended, { seconds, startedAt: body.startedAt, endedAt: body.endedAt,
      contractVersion: body.contractVersion ?? 1, eventId: body.completionId ?? session.sessionId,
      mutationId: write.idempotencyKey,
      activity: body.activity ?? { version: 1, status: 'unavailable', segments: [] },
      activityStatus: body.activity?.status ?? 'unavailable' })
    // ponytail: freeze the exact request in the existing timer record before the outbox transaction.
    // If persistence fails, do not send or clear an event that cannot be recovered with its original identity.
    if (!storage) { ended.errorCode = 'PRACTICE_TIMER_STORAGE_UNAVAILABLE'; throw new Error('timer-storage-unavailable') }
    const frozen: PersistedPracticeSession = { ...session, pendingWrite: write,
      activityObservedIntervals: ended.activity.segments,
      goalActiveIntervals: ended.goalActiveIntervals, elapsedSeconds: seconds, running: false, paused: false,
      saved: true, segmentStartedAtMs: undefined, lastActiveAtMs: Date.parse(ended.endedAt) }
    storage.setItem(practiceSessionStorageKey(userId, session.scoreKey), JSON.stringify(frozen))
    session = frozen
    const result = await syncOrEnqueue(write, {
      fetchImpl: options.fetchImpl,
      onSent: (response) => {
        if (response && typeof response === 'object') {
          const metadata = response as PracticeCompletionMetadata
          for (const key of ['canonicalCompletionId', 'eventId', 'contractVersion', 'refs', 'sessionIds', 'rewardDate', 'rewardTimezone', 'cardDate', 'cardTimezone', 'activityStatus'] as const) {
            if (metadata[key] !== undefined) Object.assign(ended, { [key]: metadata[key] })
          }
        }
        return options.onSent?.(response, ended)
      },
      onSynced: options.onSynced,
    })
    ended.syncResult = result
    remove(storage, userId, session.scoreKey)
    return ended
  } catch {
    ended.syncResult = 'failed'
    // A failed queue read/write must never clear unsaved practice or mint a different retry identity.
    persist(storage, { ...session, pendingWrite: write, goalActiveIntervals: ended.goalActiveIntervals,
        elapsedSeconds: seconds, running: false, paused: true, saved: false, segmentStartedAtMs: undefined,
        lastActiveAtMs: Date.parse(ended.endedAt),
        ...(inferredCompletion ? { completionTimeSource: 'inferred' as const } : {}) })
    return ended
  }
}
