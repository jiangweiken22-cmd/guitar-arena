/**
 * 学员端练习数据类型化客户端(P2:前后端数据源统一)。
 * 覆盖契约(全部走 apiFetch,Cookie 会话自动携带):
 * - GET  /progress            服务端权威进度(points/streak/totalSeconds/weekSeconds/checkinDates)
 * - GET/POST /checkins        打卡(服务端事务:checkins + point_ledger + 宝箱资格)
 * - GET/POST /practice-sessions 练习会话(跨午夜拆分已服务端化)
 * - GET  /point-ledger        积分流水(只读)
 * - GET/POST/PATCH/DELETE /scores + POST /scores/:id/select  曲谱库(软删除,当前谱只是 isCurrent 指针)
 * - GET  /chests/daily + POST /chests/daily/open  每日宝箱资格与开箱
 *
 * 写操作接受显式 idempotencyKey:与 outbox 队列复用同一键时,
 * 直发与之后的重放共享同一个 clientMutationId,响应丢失也可安全重放(规格 14.8)。
 */

import { apiFetch } from './client'

export type ApiDeps = { fetchImpl?: typeof fetch; expectedUsername?: string }
export type PracticeActivityStatus = 'complete' | 'partial' | 'unavailable'
export type PracticeActivitySnapshot = {
  version: 1
  status: PracticeActivityStatus
  segments: Array<{ startedAt: string; endedAt: string }>
}
export type ServerPracticeActivitySnapshot = Omit<PracticeActivitySnapshot, 'version'> & { version: 1 | null; hash?: string | null }
/** Frozen server identity/dates; missing on older responses. */
export type PracticeCompletionMetadata = {
  eventId?: string
  canonicalCompletionId?: string
  contractVersion?: 1 | 2
  refs?: string[]
  sessionIds?: string[]
  rewardDate?: string | null
  rewardTimezone?: string | null
  cardDate?: string | null
  cardTimezone?: string | null
  activityStatus?: PracticeActivityStatus
  activity?: PracticeActivitySnapshot
}
export type DailyKnowledgeCardQualification = {
  status: 'pending' | 'eligible' | 'qualified' | 'legacy-unverified'
  date?: string
  code?: string
}

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/* ── 进度 / 打卡 / 练习会话 ── */

/** GET /progress 响应:服务端权威聚合(积分来自 point_ledger 求和)。 */
export type ServerProgress = {
  points: number
  streak: number
  totalSeconds: number
  weekSeconds: number
  /** 今日/本周练习时长按学员档案时区聚合；旧服务端可能省略。 */
  todaySeconds?: number
  timezone?: string
  today?: string
  checkinDates: string[]
}

/** GET /practice-sessions 行（服务端已经按行记录的时区拆分）。 */
export type ServerPracticeSessionList = {
  sessions: ServerPracticeSession[]
  timezone: string
}

/** GET /checkins 行(created_at 为服务端 ISO 时间)。 */
export type ServerCheckin = {
  date: string
  source: string
  minutes: number
  created_at?: string
  completionId?: string | null
  dailyKnowledgeCardQualification?: DailyKnowledgeCardQualification
}

/** POST /practice-sessions 响应里的单条会话(跨午夜拆分后每段一条,带本地日期)。 */
export type ServerPracticeSession = {
  id: string
  scoreId: string | null
  startedAt: string
  endedAt: string
  seconds: number
  source: string
  date: string
}

/** GET /point-ledger 行。 */
export type PointLedgerEntry = {
  type: string
  amount: number
  referenceId: string
  createdAt: string
}

export function fetchPracticeProgress(deps: ApiDeps = {}): Promise<ServerProgress> {
  return apiFetch<ServerProgress>('/progress', deps)
}

export function listPracticeSessions(deps: ApiDeps = {}): Promise<ServerPracticeSessionList> {
  return apiFetch<ServerPracticeSessionList>('/practice-sessions', deps)
}

export type ServerPracticeCompletion = Omit<PracticeCompletionMetadata, 'activity'> & {
  id?: string
  endedAt?: string
  canonicalCompletionId: string
  contractVersion: 1 | 2
  refs: string[]
  sessionIds: string[]
  startedAt: string
  completedAt: string
  seconds: number
  activity: ServerPracticeActivitySnapshot
  source?: string
  timezone?: string
  createdAt?: string
}
export type PracticeCompletionWindow = { from: string; to: string; cursor?: string; limit?: number }
export type ServerPracticeCompletionList = {
  completions: ServerPracticeCompletion[]
  nextCursor: string | null
  window: { from: string; to: string }
  hasMore: boolean
}

/** One page only: callers must finish every page before marking a window covered. */
export function listPracticeCompletions(window: PracticeCompletionWindow, deps: ApiDeps = {}): Promise<ServerPracticeCompletionList> {
  const query = new URLSearchParams({ from: window.from, to: window.to })
  if (window.cursor !== undefined) query.set('cursor', window.cursor)
  if (window.limit !== undefined) query.set('limit', String(window.limit))
  return apiFetch<ServerPracticeCompletionList>(`/practice-completions?${query}`, deps)
}

export function listCheckins(deps: ApiDeps = {}): Promise<ServerCheckin[]> {
  return apiFetch<{ checkins: ServerCheckin[] }>('/checkins', deps).then((result) => result.checkins)
}

export type CreateCheckinInput =
  | { contractVersion?: 1; date: string; source?: string; minutes?: number; completionId?: string }
  | { contractVersion: 2; completionId: string; source?: string; minutes?: number; date?: never }

export type CreateCheckinResult = PracticeCompletionMetadata & {
  alreadyCheckedIn?: boolean
  checkin?: { date: string; source: string; minutes: number }
  streak?: number
  awarded?: Array<{ type: string; amount: number; referenceId: string }>
  points: number
  chest: { date: string; status: string } | null
  dailyKnowledgeCard?: import('./dailyKnowledgeCards').DailyKnowledgeCardView
  dailyKnowledgeCardQualification?: DailyKnowledgeCardQualification
  linked?: boolean
  alreadyLinked?: boolean
  associated?: boolean
  associationCreated?: boolean
}

export function createCheckin(input: CreateCheckinInput, options: WriteOptions = {}): Promise<CreateCheckinResult> {
  return apiFetch<CreateCheckinResult>('/checkins', {
    method: 'POST',
    body: { ...(input.contractVersion === 2 ? { contractVersion: 2 } : { date: input.date }), source: input.source ?? 'timer', minutes: input.minutes ?? 0,
      ...(input.completionId ? { completionId: input.completionId } : {}) },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type CreatePracticeSessionInput = {
  contractVersion?: 2
  activity?: PracticeActivitySnapshot
  completionId?: string
  completionTimeSource?: 'original' | 'inferred'
  seconds: number
  startedAt?: string
  endedAt?: string
  source?: string
  scoreId?: string | null
  timezone?: string
}

export type CreatePracticeSessionResult = PracticeCompletionMetadata & { sessions: ServerPracticeSession[]; timezone: string }

export function createPracticeSession(
  input: CreatePracticeSessionInput,
  options: WriteOptions = {},
): Promise<CreatePracticeSessionResult> {
  return apiFetch('/practice-sessions', {
    method: 'POST',
    body: {
      ...(input.contractVersion === 2 ? { contractVersion: 2, activity: input.activity } : {}),
      ...(input.completionId ? { completionId: input.completionId } : {}),
      ...(input.completionTimeSource ? { completionTimeSource: input.completionTimeSource } : {}),
      seconds: input.seconds,
      ...(input.startedAt ? { startedAt: input.startedAt } : {}),
      ...(input.endedAt ? { endedAt: input.endedAt } : {}),
      source: input.source ?? 'timer',
      ...(input.scoreId ? { scoreId: input.scoreId } : {}),
      ...(input.timezone ? { timezone: input.timezone } : {}),
    },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function fetchPointLedger(deps: ApiDeps = {}): Promise<PointLedgerEntry[]> {
  return apiFetch<{ entries: PointLedgerEntry[] }>('/point-ledger', deps).then((result) => result.entries)
}

/* ── 曲谱库 ── */

/** 服务端曲谱行;列表返回由 draft_json 派生的 techniqueCandidates,完整 draft 仅详情/PATCH 返回。 */
export type ServerScore = {
  id: string
  title: string
  scoreKey: string
  sourcePath: string
  /** P3:原图来源类型;旧谱可能缺省/为 null。 */
  sourceKind?: 'image' | 'pdf' | null
  /** P3:PDF 页数;照片/旧谱为 null。 */
  pageCount?: number | null
  version: number
  isCurrent: boolean
  createdAt: string
  updatedAt: string
  /** 当前谱面明确涉及的稳定技巧 ID;列表也会返回,避免服务端独有谱丢失识别摘要。 */
  techniqueCandidates?: string[]
  draft?: unknown
}

export function listScores(deps: ApiDeps = {}): Promise<ServerScore[]> {
  return apiFetch<{ scores: ServerScore[] }>('/scores', deps).then((result) => result.scores)
}

export function getScore(id: string, deps: ApiDeps = {}): Promise<ServerScore> {
  return apiFetch<{ score: ServerScore }>(`/scores/${id}`, deps).then((result) => result.score)
}

export type CreateScoreInput = {
  title: string
  scoreKey: string
  sourcePath?: string
  /** P3:原图来源类型(照片/PDF),没有原图时传 null。 */
  sourceKind?: 'image' | 'pdf' | null
  /** P3:PDF 页数;照片或未知传 null。 */
  pageCount?: number | null
  draft?: unknown
  makeCurrent?: boolean
}

export function createScore(input: CreateScoreInput, options: WriteOptions = {}): Promise<ServerScore> {
  return apiFetch<{ score: ServerScore }>('/scores', {
    method: 'POST',
    body: {
      title: input.title,
      scoreKey: input.scoreKey,
      sourcePath: input.sourcePath ?? '',
      ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
      ...(input.pageCount !== undefined ? { pageCount: input.pageCount } : {}),
      draft: input.draft ?? null,
      ...(input.makeCurrent !== undefined ? { makeCurrent: input.makeCurrent } : {}),
    },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.score)
}

/** 切换当前曲谱:只移动 isCurrent 指针,不改动任何谱面内容。 */
export function selectScore(id: string, options: WriteOptions = {}): Promise<ServerScore> {
  return apiFetch<{ score: ServerScore }>(`/scores/${id}/select`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.score)
}

export function patchScore(
  id: string,
  patch: { title?: string; draft?: unknown },
  options: WriteOptions = {},
): Promise<ServerScore> {
  return apiFetch<{ score: ServerScore }>(`/scores/${id}`, {
    method: 'PATCH',
    body: patch,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.score)
}

/** 软删除;删除当前曲谱服务端返回 409(前端保护保留,双保险)。 */
export function deleteScore(id: string, options: WriteOptions = {}): Promise<void> {
  return apiFetch(`/scores/${id}`, {
    method: 'DELETE',
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then(() => undefined)
}

/* ── 每日宝箱 ── */

export type ChestEntitlement = {
  date: string
  status: 'earned' | 'opened' | string
  reward: ChestReward | null
  createdAt: string
  openedAt: string | null
}

export type ChestReward = {
  kind: 'points' | 'item'
  tier?: string
  name: string
  amount?: number
  quantity?: number
  itemId?: string
  source?: string
  awardedAt?: string
}

export type DailyChestState = {
  date: string
  today: ChestEntitlement | null
  pending: ChestEntitlement | null
}

export function fetchDailyChest(deps: ApiDeps = {}): Promise<DailyChestState> {
  return apiFetch<DailyChestState>('/chests/daily', deps)
}

export type OpenChestResult = {
  spiritDrop?: import('./spiritCards').SpiritDrop
  alreadyOpened?: boolean
  date: string
  reward: ChestReward
  openedAt: string
  points?: number
}

export function openDailyChest(date?: string, options: WriteOptions = {}): Promise<OpenChestResult> {
  return apiFetch<OpenChestResult>('/chests/daily/open', {
    method: 'POST',
    body: date === undefined ? {} : { date },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}
