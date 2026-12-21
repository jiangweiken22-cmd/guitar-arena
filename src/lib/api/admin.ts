/**
 * P10 管理后台类型化客户端(契约对齐 server/routes-admin.mjs 13 个既有端点
 * 与 server/routes-admin-p10.mjs 21 个新端点)。
 *
 * 全部要求 admin 角色;mutation 由 apiFetch 自动补 Idempotency-Key(规格 14.8)。
 * 安全口径:会话 id 与 Kimi Key 只露末四位脱敏;Key 明文永不回显。
 */

import type { DailyKnowledgeSourceReference, DailyKnowledgeTopic } from './dailyKnowledgeCards'

import { API_BASE, ApiError, apiFetch } from './client'
import type { ApiDeps } from './practice'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

function qs(params: Record<string, string | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, value)
  }
  const text = query.toString()
  return text ? `?${text}` : ''
}

/** P4c:敏感操作被 403 reauth-required 拦截时,前端据此弹密码复验框(规格 §4.5 第 4 条)。 */
export function isAdminReauthError(error: unknown): boolean {
  return error instanceof ApiError
    && error.status === 403
    && (error.payload as { code?: unknown } | null)?.code === 'reauth-required'
}

/* ── 账号管理 ── */

export type AdminUserStatus = 'pending' | 'active' | 'disabled' | 'deleted'
export type AdminRole = 'learner' | 'teacher' | 'admin'

export type AdminUserRow = {
  id: string
  username: string
  displayName: string
  /** 向后兼容镜像角色(剩余最高优先级);多角色以 roles 为准。 */
  role: string
  status: AdminUserStatus
  createdAt: string
  points: number
  totalSeconds: number
  roles: string[]
}

export function fetchAdminUsers(deps: ApiDeps = {}): Promise<AdminUserRow[]> {
  return apiFetch<{ users: AdminUserRow[] }>('/admin/users', deps).then((result) => result.users)
}

export function approveAdminUser(userId: string, options: WriteOptions = {}): Promise<{ id: string; username: string; status: AdminUserStatus }> {
  return apiFetch<{ user: { id: string; username: string; status: AdminUserStatus } }>(`/admin/users/${encodeURIComponent(userId)}/approve`, {
    method: 'POST', body: {}, idempotencyKey: options.idempotencyKey, fetchImpl: options.fetchImpl,
  }).then((result) => result.user)
}

export function rejectAdminUser(userId: string, options: WriteOptions = {}): Promise<{ id: string; username: string; status: AdminUserStatus }> {
  return apiFetch<{ user: { id: string; username: string; status: AdminUserStatus } }>(`/admin/users/${encodeURIComponent(userId)}/reject`, {
    method: 'POST', body: {}, idempotencyKey: options.idempotencyKey, fetchImpl: options.fetchImpl,
  }).then((result) => result.user)
}

export function setAdminUserRole(userId: string, role: AdminRole, action: 'grant' | 'revoke', options: WriteOptions = {}): Promise<{ id: string; username: string; roles: string[] }> {
  return apiFetch<{ user: { id: string; username: string; roles: string[] } }>(`/admin/users/${encodeURIComponent(userId)}/roles`, {
    method: 'POST',
    body: { role, action },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.user)
}

export function setAdminUserStatus(userId: string, status: AdminUserStatus, options: WriteOptions = {}): Promise<{ id: string; username: string; status: AdminUserStatus }> {
  return apiFetch<{ user: { id: string; username: string; status: AdminUserStatus } }>(`/admin/users/${encodeURIComponent(userId)}/status`, {
    method: 'PATCH',
    body: { status },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.user)
}

export function resetAdminUserPassword(userId: string, newPassword: string, options: WriteOptions = {}): Promise<void> {
  return apiFetch<{ ok: true }>(`/admin/users/${encodeURIComponent(userId)}/reset-password`, {
    method: 'POST',
    body: { newPassword },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then(() => undefined)
}

export function restoreAdminUser(userId: string, options: WriteOptions = {}): Promise<{ id: string; username: string; status: AdminUserStatus }> {
  return apiFetch<{ user: { id: string; username: string; status: AdminUserStatus } }>(`/admin/users/${encodeURIComponent(userId)}/restore`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.user)
}

/* ── 新建账号与批量操作(原型勾选列/「新建账号」配套;契约见 server/routes-admin.mjs) ── */

export type AdminCreatedUser = {
  id: string
  username: string
  displayName: string
  status: AdminUserStatus
  createdAt: string
  roles: string[]
}

/** 管理员直接建号:角色至少一个且合法;重名 409;创建即 active(管理员视作已审核)。 */
export function createAdminUser(input: { username: string; password: string; displayName?: string; roles: AdminRole[] }, options: WriteOptions = {}): Promise<AdminCreatedUser> {
  return apiFetch<{ user: AdminCreatedUser }>('/admin/users', {
    method: 'POST',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.user)
}

export type AdminBatchUserStatusResult = {
  results: Array<{ id: string; username: string; status: AdminUserStatus; unchanged: boolean }>
  skipped: Array<{ id: string; username?: string; reason: string }>
}

/** 批量停用/启用:服务端逐账号结算(停用即吊销会话);自己/不存在进 skipped,不整批失败。 */
export function batchSetAdminUserStatus(ids: string[], status: 'active' | 'disabled', options: WriteOptions = {}): Promise<AdminBatchUserStatusResult> {
  return apiFetch<AdminBatchUserStatusResult>('/admin/users/batch-status', {
    method: 'POST',
    body: { ids, status },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── 练习周期:归档 / 恢复(替代旧「清空进度」) ── */

export type AdminCycleCounts = { checkins?: number; practiceSessions?: number; pointLedger?: number; chests?: number }

export type AdminArchiveResult = {
  id: string
  cycleNo: number
  counts: AdminCycleCounts
  rangeStart: string
  rangeEnd: string
  archivedAt: string
  /** 30 天恢复期限;超期后 restore-cycle 返回 410。 */
  restoreDeadline: string
}

export function archiveAdminUserCycle(userId: string, options: WriteOptions = {}): Promise<AdminArchiveResult> {
  return apiFetch<{ cycle: AdminArchiveResult }>(`/admin/users/${encodeURIComponent(userId)}/archive-cycle`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.cycle)
}

export function restoreAdminUserCycle(userId: string, options: WriteOptions = {}): Promise<{ id: string; cycleNo: number; restoredAt: string }> {
  return apiFetch<{ cycle: { id: string; cycleNo: number; restoredAt: string } }>(`/admin/users/${encodeURIComponent(userId)}/restore-cycle`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.cycle)
}

/* ── 师生关系(含已撤回历史) ── */

export type AdminTeacherStudentRelation = {
  teacherId: string
  studentId: string
  teacherUsername: string | null
  studentUsername: string | null
  status: string
  assignedAt: string
  revokedAt: string | null
}

export function fetchAdminTeacherStudents(teacherId?: string, deps: ApiDeps = {}): Promise<AdminTeacherStudentRelation[]> {
  return apiFetch<{ relations: AdminTeacherStudentRelation[] }>(`/admin/teacher-students${qs({ teacherId })}`, deps).then((result) => result.relations)
}

export function assignAdminTeacherStudent(teacherId: string, studentId: string, options: WriteOptions = {}): Promise<{ relation: AdminTeacherStudentRelation; alreadyActive: boolean; reactivated: boolean }> {
  return apiFetch<{ relation: AdminTeacherStudentRelation; alreadyActive: boolean; reactivated: boolean }>('/admin/teacher-students', {
    method: 'POST',
    body: { teacherId, studentId },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function revokeAdminTeacherStudent(teacherId: string, studentId: string, options: WriteOptions = {}): Promise<AdminTeacherStudentRelation> {
  return apiFetch<{ relation: AdminTeacherStudentRelation }>(`/admin/teacher-students/${encodeURIComponent(teacherId)}/${encodeURIComponent(studentId)}/revoke`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.relation)
}

/* ── 登录会话(脱敏:id 只露末四位) ── */

export type AdminSessionView = {
  /** 脱敏会话标识:「…末四位」。 */
  id: string
  createdAt: string
  expiresAt: string
  /** 是否调用者自己的当前会话(撤销它会使自己登出)。 */
  current: boolean
}

export function fetchAdminUserSessions(userId: string, deps: ApiDeps = {}): Promise<AdminSessionView[]> {
  return apiFetch<{ sessions: AdminSessionView[] }>(`/admin/users/${encodeURIComponent(userId)}/sessions`, deps).then((result) => result.sessions)
}

/** 撤销会话:sessionId 传脱敏后缀(末四位)即可;缺省撤销该用户全部会话。 */
export function revokeAdminUserSessions(userId: string, sessionId?: string, options: WriteOptions = {}): Promise<{ revoked: number; self: boolean }> {
  return apiFetch<{ revoked: number; self: boolean }>(`/admin/users/${encodeURIComponent(userId)}/sessions/revoke`, {
    method: 'POST',
    body: sessionId ? { sessionId } : {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── 素材任务 ── */

export type AdminAssetTask = {
  id: string
  userId: string
  username: string
  kind: string
  variant: string
  status: string
  retryCount: number
  errorCode: string | null
  errorMessage: string | null
  provider: string | null
  model: string | null
  promptTokens: number | null
  completionTokens: number | null
  tokens: number | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  createdAt: string
  updatedAt: string
}

export function fetchAdminAssetTasks(filter: { userId?: string; status?: string; kind?: string } = {}, deps: ApiDeps = {}): Promise<AdminAssetTask[]> {
  return apiFetch<{ tasks: AdminAssetTask[] }>(`/admin/assets/tasks${qs(filter)}`, deps).then((result) => result.tasks)
}

export function retryAdminAssetTask(id: string, options: WriteOptions = {}): Promise<{ id: string; status: string; retryCount: number }> {
  return apiFetch<{ task: { id: string; status: string; retryCount: number } }>(`/admin/assets/tasks/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.task)
}

export function cancelAdminAssetTask(id: string, options: WriteOptions = {}): Promise<{ id: string; status: string }> {
  return apiFetch<{ task: { id: string; status: string } }>(`/admin/assets/tasks/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.task)
}

/* ── 生成额度 ── */

export type GenerationLimits = {
  dailyMaxTasks: number
  monthlyTokenBudget: number
  perTaskMaxTokens: number
  concurrency: number
  maxRetries: number
}

export function fetchGenerationLimits(deps: ApiDeps = {}): Promise<GenerationLimits> {
  return apiFetch<{ limits: GenerationLimits }>('/admin/generation-limits', deps).then((result) => result.limits)
}

export function putGenerationLimits(patch: Partial<GenerationLimits>, options: WriteOptions = {}): Promise<GenerationLimits> {
  return apiFetch<{ limits: GenerationLimits }>('/admin/generation-limits', {
    method: 'PUT',
    body: patch,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.limits)
}

/* ── 奖励和积分 ── */

export type AdminLedgerEntry = {
  id: string
  userId: string
  username: string
  type: string
  amount: number
  referenceId: string | null
  createdAt: string
}

export function fetchAdminRewardsLedger(userId?: string, deps: ApiDeps = {}): Promise<AdminLedgerEntry[]> {
  return apiFetch<{ entries: AdminLedgerEntry[] }>(`/admin/rewards/ledger${qs({ userId })}`, deps).then((result) => result.entries)
}

export type AdminChestRow = {
  id: string
  userId: string
  username: string
  date: string
  status: string
  reward: { name?: string; kind?: string; amount?: number; quantity?: number } | null
  createdAt: string
  openedAt: string | null
}

export function fetchAdminRewardsChests(userId?: string, deps: ApiDeps = {}): Promise<AdminChestRow[]> {
  return apiFetch<{ chests: AdminChestRow[] }>(`/admin/rewards/chests${qs({ userId })}`, deps).then((result) => result.chests)
}

export type AdminPurchaseRow = {
  id: string
  userId: string
  username: string
  itemId: string | null
  name: string | null
  points: number
  referenceId: string | null
  createdAt: string
}

export function fetchAdminRewardsPurchases(userId?: string, deps: ApiDeps = {}): Promise<AdminPurchaseRow[]> {
  return apiFetch<{ purchases: AdminPurchaseRow[] }>(`/admin/rewards/purchases${qs({ userId })}`, deps).then((result) => result.purchases)
}

export type RedemptionStatus = 'pending' | 'approved' | 'fulfilled' | 'cancelled' | 'refunded'

export type AdminRedemptionRow = {
  id: string
  userId: string
  username: string
  itemId: string
  name: string | null
  points: number
  status: RedemptionStatus
  createdAt: string
  updatedAt: string
}

export function fetchAdminRedemptions(filter: { userId?: string; status?: string } = {}, deps: ApiDeps = {}): Promise<AdminRedemptionRow[]> {
  return apiFetch<{ redemptions: AdminRedemptionRow[] }>(`/admin/rewards/redemptions${qs(filter)}`, deps).then((result) => result.redemptions)
}

/** 兑换状态机:refunded 不允许经普通迁移达成(只能走 refundRedemption)。 */
export function transitionAdminRedemption(id: string, to: RedemptionStatus, options: WriteOptions = {}): Promise<{ id: string; status: RedemptionStatus }> {
  return apiFetch<{ redemption: { id: string; status: RedemptionStatus } }>(`/admin/rewards/redemptions/${encodeURIComponent(id)}/transition`, {
    method: 'POST',
    body: { to },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.redemption)
}

/** 退款:状态→refunded + 积分退回流水,同一事务;返回退款后的总积分。 */
export function refundAdminRedemption(id: string, options: WriteOptions = {}): Promise<{ status: RedemptionStatus; points: number }> {
  return apiFetch<{ redemption: { id: string; status: RedemptionStatus }; points: number }>(`/admin/rewards/redemptions/${encodeURIComponent(id)}/refund`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => ({ status: result.redemption.status, points: result.points }))
}

export function compensateAdminPoints(input: { userId: string; amount: number; reason: string }, options: WriteOptions = {}): Promise<{ entry: AdminLedgerEntry; points: number }> {
  return apiFetch<{ entry: AdminLedgerEntry; points: number }>('/admin/rewards/compensate', {
    method: 'POST',
    body: { userId: input.userId, amount: input.amount, reason: input.reason },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type AdminInventoryItem = { itemId: string; name: string | null; acquiredAt: string }

export function fetchAdminRewardsInventory(userId: string, deps: ApiDeps = {}): Promise<AdminInventoryItem[]> {
  return apiFetch<{ items: AdminInventoryItem[] }>(`/admin/rewards/inventory${qs({ userId })}`, deps).then((result) => result.items)
}

/* ── 审计和系统 ── */

export type AdminAuditLogRow = {
  id: string
  action: string
  targetUserId: string | null
  payloadJson: string
  createdAt: string
  actorUsername: string
  /* 四维筛选新增字段(滚动发布期间旧服务端可能缺省,前端按动作名兜底推导) */
  actorDisplayName?: string | null
  result?: 'succeeded' | 'failed'
}

/** 审计操作者候选(筛选行下拉;显示名优先)。 */
export type AdminAuditActor = { id: string; username: string; displayName: string | null }

export type AdminAuditLogPage = {
  logs: AdminAuditLogRow[]
  total: number
  page: number
  pageSize: number
  actors?: AdminAuditActor[]
}

/**
 * P5c-3:服务端分页(page/pageSize,最大 100)+ 动作过滤(q 匹配 action 子串)。
 * 四维筛选(原型 管理审计):from/to(ISO 日期)/actorId/action(精确)/result(succeeded|failed)。
 */
export function fetchAdminAuditLogs(filter: {
  page?: number
  pageSize?: number
  q?: string
  from?: string
  to?: string
  actorId?: string
  action?: string
  result?: 'succeeded' | 'failed' | ''
} = {}, deps: ApiDeps = {}): Promise<AdminAuditLogPage> {
  return apiFetch<AdminAuditLogPage>(`/admin/audit-logs${qs({
    page: filter.page !== undefined ? String(filter.page) : undefined,
    pageSize: filter.pageSize !== undefined ? String(filter.pageSize) : undefined,
    q: filter.q,
    from: filter.from,
    to: filter.to,
    actorId: filter.actorId,
    action: filter.action,
    result: filter.result,
  })}`, deps)
}

export type AdminSystemHealth = {
  status: string
  startedAt: string
  uptimeSeconds: number
  db: { path: string | null; bytes: number | null }
  tables: Record<string, number>
  kimi24h: { total: number; succeeded?: number; failed: number }
  providers24h: Record<'kimi' | 'minimax', { total: number; succeeded?: number; failed: number }>
  /** P5c 受控运维开关(规格 §4.4)。 */
  ops: AdminOpsFlags
  /** P5c 只读环境块:部署事实;应用层不可测的字段以 note 如实标注。 */
  env: AdminSystemEnv
}

/** P5c 受控运维开关视图。 */
export type AdminOpsFlags = { aiPaused: boolean; maintenance: boolean }

/** P5c 只读环境块。 */
export type AdminSystemEnv = {
  api: { host: string | null; port: number | null }
  paths: { dataDir: string | null; db: string | null; media: string | null; backups: string | null }
  storage?: { media: { ready: boolean; reason: string | null } }
  https: { forwardedProto: string | null; secureCookie: boolean; note: string }
  upstream: {
    kimiBaseUrlSource: 'env' | 'default'
    kimiKeySource: 'env' | 'db' | null
    minimax: {
      configured: boolean
      keySource: 'env' | 'db' | 'none' | null
      model: string | null
      modelSource: 'env' | 'published' | 'default' | null
      baseUrl: string | null
      baseUrlSource: 'env' | 'published' | 'default' | null
    }
    minimaxSpeech?: {
      configured: boolean
      ready: boolean
      reason: string | null
      keySource: 'env' | 'db' | 'none' | null
      model: string | null
      modelSource: 'env' | 'published' | 'default' | null
      baseUrl: string | null
      baseUrlSource: 'env' | 'published' | 'default' | null
    }
  }
  secrets: { configMasterKeySource: 'env' | 'local-file'; configMasterKeyAvailable: boolean }
}

export function fetchAdminSystemHealth(deps: ApiDeps = {}): Promise<AdminSystemHealth> {
  return apiFetch<AdminSystemHealth>('/admin/system/health', deps)
}

export type AdminKimiCallRow = {
  id: string
  userId: string | null
  username: string | null
  assetId: string | null
  provider: string
  model: string | null
  modelVersion: string | null
  promptTokens: number | null
  completionTokens: number | null
  totalTokens: number | null
  costEstimate: number | null
  status: string
  errorCode: string | null
  errorMessage: string | null
  createdAt: string
}

export function fetchAdminKimiCalls(filter: { userId?: string; status?: string; provider?: string } = {}, deps: ApiDeps = {}): Promise<AdminKimiCallRow[]> {
  return apiFetch<{ calls: AdminKimiCallRow[] }>(`/admin/system/provider-calls${qs(filter)}`, deps).then((result) => result.calls)
}

export type AdminBackupRow = {
  id: string
  path: string
  bytes: number
  /** manual 手动备份 / pre-restore 恢复前安全快照 / restore-point 恢复点。 */
  kind: string
  createdAt: string
  actor: string | null
  /** 备份文件名(path 的 basename)。 */
  name: string
  /** 文件实测状态:available=文件在;missing=文件已被外部删除(如实报告,不伪造可用)。 */
  status: 'available' | 'missing'
}

export function fetchAdminBackups(deps: ApiDeps = {}): Promise<AdminBackupRow[]> {
  return apiFetch<{ backups: AdminBackupRow[] }>('/admin/system/backups', deps).then((result) => result.backups)
}

export function createAdminBackup(options: WriteOptions = {}): Promise<AdminBackupRow> {
  return apiFetch<{ backup: AdminBackupRow }>('/admin/system/backup', {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.backup)
}

/** 危险操作:confirm 必须传 'RESTORE';服务端恢复前会自动创建 pre-restore 安全快照。 */
export function restoreAdminBackup(backupId: string, confirm: 'RESTORE', options: WriteOptions = {}): Promise<{ restored: boolean; backupId: string; safetyBackupId: string; restorePointId: string; tables: number }> {
  return apiFetch<{ restored: boolean; backupId: string; safetyBackupId: string; restorePointId: string; tables: number }>('/admin/system/restore', {
    method: 'POST',
    body: { backupId, confirm },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── Kimi Key 配置(加密存储;明文只在提交时经手一次,永不回显) ── */

export type AdminKimiConfig = {
  configured: boolean
  /** 脱敏 Key(「…末四位」);未配置为 null。 */
  maskedKey: string | null
  /** env=服务器环境变量(只读);db=管理员后台配置(可更新/删除);null=未配置。 */
  source: 'env' | 'db' | null
}

export function fetchAdminKimiConfig(deps: ApiDeps = {}): Promise<AdminKimiConfig> {
  return apiFetch<AdminKimiConfig>('/admin/kimi-config', deps)
}

export function putAdminKimiConfig(apiKey: string, options: WriteOptions = {}): Promise<AdminKimiConfig & { effectiveSource: 'env' | 'db' }> {
  return apiFetch<AdminKimiConfig & { effectiveSource: 'env' | 'db' }>('/admin/kimi-config', {
    method: 'PUT',
    body: { apiKey },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function deleteAdminKimiConfig(options: WriteOptions = {}): Promise<AdminKimiConfig & { removed: boolean }> {
  return apiFetch<AdminKimiConfig & { removed: boolean }>('/admin/kimi-config', {
    method: 'DELETE',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── P3 配置中心(契约对齐 server/routes-admin-config.mjs) ── */

export type AdminConfigFieldType = 'bool' | 'int' | 'string' | 'json' | 'secret'

export type AdminConfigField = {
  labelEn?: string
  descriptionEn?: string
  key: string
  label: string
  type: AdminConfigFieldType
  description?: string
  unit?: string
  envForced: boolean
  envName: string | null
  editable: boolean
  /* 非密钥字段 */
  value?: unknown
  source?: 'env' | 'published' | 'default'
  updatedAt?: string | null
  updatedBy?: string | null
  /* 密钥字段(脱敏视图,绝无明文) */
  configured?: boolean
  masked?: string | null
}

export type AdminConfigGroup = { id: string; label: string; labelEn?: string; fields: AdminConfigField[] }
export type AdminConfigView = { revision: number; groups: AdminConfigGroup[] }

export function fetchAdminConfig(deps: ApiDeps = {}): Promise<AdminConfigView> {
  return apiFetch<AdminConfigView>('/admin/config', deps)
}

export function validateAdminConfig(changes: Record<string, unknown>, deps: ApiDeps = {}): Promise<{ ok: boolean; errors: Record<string, string> }> {
  return apiFetch<{ ok: boolean; errors: Record<string, string> }>('/admin/config/validate', {
    method: 'POST',
    body: { changes },
    fetchImpl: deps.fetchImpl,
  })
}

/** 版本冲突(409):携带服务端当前版本号,页面据此提示刷新。 */
export class AdminConfigConflictError extends Error {
  currentRevision: number | null
  constructor(message: string, currentRevision: number | null) {
    super(message)
    this.name = 'AdminConfigConflictError'
    this.currentRevision = currentRevision
  }
}

/** 校验失败(422):按字段携带错误文案,表单保留。 */
export class AdminConfigFieldsError extends Error {
  errors: Record<string, string>
  constructor(errors: Record<string, string>) {
    super('配置校验未通过')
    this.name = 'AdminConfigFieldsError'
    this.errors = errors
  }
}

function mapConfigWriteError(cause: unknown): never {
  if (cause instanceof ApiError) {
    const payload = cause.payload as { currentRevision?: unknown; errors?: unknown } | undefined
    if (cause.status === 409) {
      throw new AdminConfigConflictError(cause.message, typeof payload?.currentRevision === 'number' ? payload.currentRevision : null)
    }
    if (cause.status === 422 && payload?.errors && typeof payload.errors === 'object') {
      throw new AdminConfigFieldsError(payload.errors as Record<string, string>)
    }
  }
  throw cause
}

export async function publishAdminConfig(expectedRevision: number, changes: Record<string, unknown>, options: WriteOptions = {}): Promise<{ revision: number; applied: string[]; config: AdminConfigView }> {
  try {
    return await apiFetch<{ revision: number; applied: string[]; config: AdminConfigView }>('/admin/config', {
      method: 'PATCH',
      body: { expectedRevision, changes },
      idempotencyKey: options.idempotencyKey,
      fetchImpl: options.fetchImpl,
    })
  } catch (cause) {
    mapConfigWriteError(cause)
  }
}

export type AdminConfigHistoryRow = {
  revision: number
  key: string
  value: unknown
  changedBy: string | null
  changedAt: string
}

export function fetchAdminConfigHistory(deps: ApiDeps = {}): Promise<{ revision: number; history: AdminConfigHistoryRow[] }> {
  return apiFetch<{ revision: number; history: AdminConfigHistoryRow[] }>('/admin/config/history', deps)
}

export async function rollbackAdminConfig(targetRevision: number, expectedRevision: number, options: WriteOptions = {}): Promise<{ revision: number; applied: string[]; config: AdminConfigView }> {
  try {
    return await apiFetch<{ revision: number; applied: string[]; config: AdminConfigView }>('/admin/config/rollback', {
      method: 'POST',
      body: { targetRevision, expectedRevision },
      idempotencyKey: options.idempotencyKey,
      fetchImpl: options.fetchImpl,
    })
  } catch (cause) {
    mapConfigWriteError(cause)
  }
}

export type AdminProviderTestResult = { ok: true; model: string; latencyMs: number } | { ok: false; code: string; error: string }

export async function testAdminConfigProvider(options: WriteOptions = {}): Promise<AdminProviderTestResult> {
  try {
    return await apiFetch<{ ok: true; model: string; latencyMs: number }>('/admin/config/test-provider', {
      method: 'POST',
      body: {},
      idempotencyKey: options.idempotencyKey,
      fetchImpl: options.fetchImpl,
    })
  } catch (cause) {
    if (cause instanceof ApiError) {
      const payload = cause.payload as { code?: string; error?: string } | undefined
      return { ok: false, code: payload?.code ?? 'KIMI_UNAVAILABLE', error: payload?.error ?? cause.message }
    }
    throw cause
  }
}

/* ── P5 视频与点评(规格 §3.3 + §5.2) ── */

export type AdminVideoRow = {
  kind: 'archive' | 'legacy'
  ref: string
  id: string
  userId: string
  username: string
  displayName: string
  title: string
  scoreId: string | null
  scoreTitle: string | null
  createdAt: string
  mediaState: string
  aiStatus: string
  teacherStatus: string
  reviewCount: number
  latestSummary: string | null
  linkedDuplicateCount: number
}

export type AdminVideoListResult = { videos: AdminVideoRow[]; total: number; page: number; pageSize: number }

export function fetchAdminVideos(params: {
  q?: string; userId?: string; mediaState?: string; aiStatus?: string; teacherStatus?: string
  from?: string; to?: string; page?: number; pageSize?: number
} = {}, deps: ApiDeps = {}): Promise<AdminVideoListResult> {
  return apiFetch<AdminVideoListResult>(`/admin/videos${qs({
    q: params.q, userId: params.userId, mediaState: params.mediaState,
    aiStatus: params.aiStatus, teacherStatus: params.teacherStatus,
    from: params.from, to: params.to,
    page: params.page ? String(params.page) : undefined,
    pageSize: params.pageSize ? String(params.pageSize) : undefined,
  })}`, deps)
}

export type AdminVideoReviewRow = {
  id: string
  reviewVersion: number | null
  status: string
  aiComment: string | null
  aiReview: { summary: string; strengths?: string[]; improvements?: string[] } | null
  teacherComment: string | null
  teacherId: string | null
  hiddenAt: string | null
  hiddenBy: string | null
  learnerReadAt: string | null
  createdAt: string
}

export type AdminVideoJobRow = {
  id: string
  videoId: string
  status: string
  reviewVersion: number
  errorCode: string | null
  errorMessage: string | null
  resultReviewId: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

export type AdminVideoLink = {
  id: string
  primaryRef: string
  duplicateRef: string
  note: string | null
  createdBy: string | null
  createdAt: string
  revokedAt: string | null
  revokedBy?: string | null
}

export type AdminVideoDetail = {
  video: AdminVideoRow
  media: {
    id: string; path: string; bytes: number; sha256: string | null; mimeType: string
    state: string; uploadedAt: string; expiresAt: string | null
    cleanedAt: string | null; cleanReason: string | null; cleanError: string | null
  } | null
  reviews: AdminVideoReviewRow[]
  jobs: AdminVideoJobRow[]
  links: AdminVideoLink[]
}

export function fetchAdminVideoDetail(id: string, deps: ApiDeps = {}): Promise<AdminVideoDetail> {
  return apiFetch<AdminVideoDetail>(`/admin/videos/${encodeURIComponent(id)}`, deps)
}

export type AdminDuplicateCandidate = { reasons: string[]; a: AdminVideoRow; b: AdminVideoRow }

export function fetchAdminVideoDuplicates(deps: ApiDeps = {}): Promise<{ candidates: AdminDuplicateCandidate[]; links: AdminVideoLink[] }> {
  return apiFetch<{ candidates: AdminDuplicateCandidate[]; links: AdminVideoLink[] }>('/admin/videos/duplicates', deps)
}

export function createAdminVideoLink(primaryRef: string, duplicateRef: string, note: string | null, options: WriteOptions = {}): Promise<{ link: AdminVideoLink; deduped?: boolean }> {
  return apiFetch<{ link: AdminVideoLink; deduped?: boolean }>('/admin/video-links', {
    method: 'POST',
    body: { primaryRef, duplicateRef, note },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function revokeAdminVideoLink(linkId: string, options: WriteOptions = {}): Promise<{ link: AdminVideoLink }> {
  return apiFetch<{ link: AdminVideoLink }>(`/admin/video-links/${encodeURIComponent(linkId)}/revoke`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type AdminVideoLinkBatchResult = {
  links: AdminVideoLink[]
  /** 已存在有效关联(任一方向)而被去重的 duplicateRef。 */
  deduped: string[]
  skipped: Array<{ ref: string; reason: string }>
}

/** 批量关联:把多条记录折叠进同一主卡;逐对与单条关联同口径(已有关联去重,不整批失败)。 */
export function createAdminVideoLinksBatch(primaryRef: string, duplicateRefs: string[], note: string | null, options: WriteOptions = {}): Promise<AdminVideoLinkBatchResult> {
  return apiFetch<AdminVideoLinkBatchResult>('/admin/video-links/batch', {
    method: 'POST',
    body: { primaryRef, duplicateRefs, note },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── 上传记录(原型视频页右上入口;media_files 只读列表) ── */

export type AdminMediaRow = {
  id: string
  userId: string
  username: string
  kind: string
  path: string
  bytes: number
  sha256: string | null
  mimeType: string
  state: string
  uploadedAt: string
  expiresAt: string | null
  cleanedAt: string | null
  cleanReason: string | null
  /** 关联视频档案(按 media_id 反查);未关联为 null。 */
  video: { id: string; title: string } | null
}

export type AdminMediaListResult = { items: AdminMediaRow[]; total: number; page: number; pageSize: number }

export function fetchAdminMedia(params: { q?: string; userId?: string; kind?: string; state?: string; page?: number; pageSize?: number } = {}, deps: ApiDeps = {}): Promise<AdminMediaListResult> {
  return apiFetch<AdminMediaListResult>(`/admin/media${qs({
    q: params.q, userId: params.userId, kind: params.kind, state: params.state,
    page: params.page ? String(params.page) : undefined,
    pageSize: params.pageSize ? String(params.pageSize) : undefined,
  })}`, deps)
}

export function reReviewAdminVideo(id: string, options: WriteOptions = {}): Promise<{ job: AdminVideoJobRow; deduped?: boolean }> {
  return apiFetch<{ job: AdminVideoJobRow; deduped?: boolean }>(`/admin/videos/${encodeURIComponent(id)}/re-review`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function setAdminReviewVisibility(reviewId: string, hidden: boolean, options: WriteOptions = {}): Promise<{ review: { id: string; hiddenAt: string | null; hiddenBy: string | null } }> {
  return apiFetch<{ review: { id: string; hiddenAt: string | null; hiddenBy: string | null } }>(`/admin/reviews/${encodeURIComponent(reviewId)}/visibility`, {
    method: 'POST',
    body: { hidden },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── P5b 内容栏目(规格 §3.3 内容):草稿/发布/停用/归档;被引用条目只能归档 ── */

export type AdminContentStatus = 'draft' | 'published' | 'disabled' | 'archived'

export type AdminContentItem = {
  id: string
  type: string
  key: string
  title: string
  payload: Record<string, unknown>
  status: AdminContentStatus
  version: number
  createdBy: string | null
  updatedBy: string | null
  createdAt: string
  updatedAt: string
}

export type AdminContentListResult = {
  items: AdminContentItem[]
  total: number
  page: number
  pageSize: number
  types: Array<{ value: string; label: string }>
  statuses: AdminContentStatus[]
}

export function fetchAdminContent(params: { type?: string; status?: string; q?: string; page?: number; pageSize?: number } = {}): Promise<AdminContentListResult> {
  const query = new URLSearchParams()
  if (params.type) query.set('type', params.type)
  if (params.status) query.set('status', params.status)
  if (params.q) query.set('q', params.q)
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('pageSize', String(params.pageSize))
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  return apiFetch<AdminContentListResult>(`/admin/content${suffix}`)
}

export type AdminContentReference = { kind: string; count: number }

export function fetchAdminContentDetail(id: string): Promise<{ item: AdminContentItem; references: AdminContentReference[] }> {
  return apiFetch<{ item: AdminContentItem; references: AdminContentReference[] }>(`/admin/content/${encodeURIComponent(id)}`)
}

export function createAdminContent(input: { type: string; key: string; title: string; payload: Record<string, unknown>; status?: string }, options: WriteOptions = {}): Promise<{ item: AdminContentItem }> {
  return apiFetch<{ item: AdminContentItem }>('/admin/content', {
    method: 'POST',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function updateAdminContent(id: string, input: { title?: string; payload?: Record<string, unknown> }, options: WriteOptions = {}): Promise<{ item: AdminContentItem }> {
  return apiFetch<{ item: AdminContentItem }>(`/admin/content/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function setAdminContentStatus(id: string, status: AdminContentStatus, options: WriteOptions = {}): Promise<{ item: AdminContentItem; unchanged?: boolean }> {
  return apiFetch<{ item: AdminContentItem; unchanged?: boolean }>(`/admin/content/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    body: { status },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function deleteAdminContent(id: string, options: WriteOptions = {}): Promise<{ deleted: boolean }> {
  return apiFetch<{ deleted: boolean }>(`/admin/content/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type AdminBatchContentStatusResult = {
  results: Array<{ id: string; key: string; title: string; status: AdminContentStatus; unchanged: boolean }>
  skipped: Array<{ id: string; key?: string; title?: string; reason: string }>
}

/** 批量停用/归档(原型内容表勾选列配套):逐条走与单条一致的状态机,不合法迁移进 skipped。 */
export function batchSetAdminContentStatus(ids: string[], status: 'disabled' | 'archived', options: WriteOptions = {}): Promise<AdminBatchContentStatusResult> {
  return apiFetch<AdminBatchContentStatusResult>('/admin/content/batch-status', {
    method: 'POST',
    body: { ids, status },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── P5c 概览真实数据(规格 §3.3 概览) ── */

export type AdminSystemOverview = {
  today: { activeLearners: number; practiceSessions: number }
  videos: { pendingReview: number }
  aiTasks: {
    review: { queued: number; running: number; failed24h: number }
    assets: { queued: number; running: number; failed: number }
  }
  gifts: { pending: number }
  kimi: { calls24h: number; tokens24h: number; failed24h: number; monthTokens: number; monthlyBudget: number | null }
  storage: { mediaBytes: number | null; expiredPending: number }
  backup: { lastAt: string | null; count: number }
  /** P5c:运维开关随概览下发。 */
  ops: AdminOpsFlags
}

export function fetchAdminSystemOverview(): Promise<AdminSystemOverview> {
  return apiFetch<AdminSystemOverview>('/admin/system/overview')
}

/** 磁盘用量(只读):三目录字节数 + statfs 总量/可用;disk 为 null = 平台不可测,页面如实降级。 */
export type AdminSystemDisk = {
  data: { path: string | null; bytes: number | null }
  media: { path: string | null; bytes: number | null }
  backups: { path: string | null; bytes: number | null }
  disk: { totalBytes: number; freeBytes: number; availableBytes: number } | null
}

export function fetchAdminSystemDisk(deps: ApiDeps = {}): Promise<AdminSystemDisk> {
  return apiFetch<AdminSystemDisk>('/admin/system/disk', deps)
}

/** 任务趋势(只读):每日 AI 任务数(Kimi 调用 + 素材任务 + 点评任务按创建日聚合),无数据日期补 0。 */
export type AdminTaskTrendDay = { date: string; total: number; succeeded: number; failed: number }

export function fetchAdminTaskTrends(days = 14, deps: ApiDeps = {}): Promise<AdminTaskTrendDay[]> {
  return apiFetch<{ days: AdminTaskTrendDay[] }>(`/admin/system/task-trends${qs({ days: String(days) })}`, deps)
    .then((result) => result.days)
}

/* ── P5c 受控运维(规格 §4.4) ── */

/** 暂停/恢复 AI 消费:走配置中心发布,立即生效;任务保持排队不消耗用量。 */
export function setAdminAiConsumption(paused: boolean): Promise<AdminOpsFlags> {
  return apiFetch<AdminOpsFlags>('/admin/system/ai-consumption', { method: 'POST', body: { paused } })
}

/** 开启/关闭维护模式:非管理员业务请求将收到 503;管理员不受影响。 */
export function setAdminMaintenance(enabled: boolean): Promise<AdminOpsFlags> {
  return apiFetch<AdminOpsFlags>('/admin/system/maintenance', { method: 'POST', body: { enabled } })
}

export type AdminCleanupResult = {
  rowsCleared: number
  orphansRemoved: number
  cleanErrors: number
  bytes: number
  dryRun: boolean
}

/** 清理预览(dry-run):只盘点「将删除的行数/孤儿文件数/将释放字节」,不删任何东西。 */
export function previewAdminCleanup(): Promise<AdminCleanupResult> {
  return apiFetch<AdminCleanupResult>('/admin/system/cleanup', { method: 'POST', body: { dryRun: true } })
}

/** 执行清理:服务端要求 confirm:'CLEAN';返回实际删除数与释放字节。 */
export function runAdminCleanup(options: WriteOptions = {}): Promise<AdminCleanupResult> {
  return apiFetch<AdminCleanupResult>('/admin/system/cleanup', {
    method: 'POST',
    body: { dryRun: false, confirm: 'CLEAN' },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/** 授权备份下载:仅服务端登记的备份文件;浏览器触发另存为。 */
export async function downloadAdminBackup(backupId: string, fallbackName = 'tingxian-backup.db'): Promise<void> {
  const response = await fetch(`${API_BASE}/admin/system/backups/${encodeURIComponent(backupId)}/download`, { credentials: 'same-origin' })
  if (!response.ok) {
    let message = '下载备份失败'
    try { message = ((await response.json()) as { error?: string }).error ?? message } catch { /* 非 JSON 错误体 */ }
    throw new ApiError(response.status, message)
  }
  const disposition = response.headers.get('content-disposition') ?? ''
  const match = /filename="?([^";]+)"?/.exec(disposition)
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = match?.[1] ?? fallbackName
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  } finally {
    URL.revokeObjectURL(url)
  }
}

/* ── P11 管理后台新栏目(契约对齐 server/routes-admin-p11.mjs;计划 §15 管理后台新增能力) ──
 * 全部要求 admin 角色;mutation 由 apiFetch 自动补 Idempotency-Key。
 * 卡牌目录与宝箱奖池用 expectedRevision 乐观锁,409 revision-conflict 时页面提示刷新,不静默覆盖。
 */

/** 卡牌目录/宝箱奖池版本冲突(409):携带服务端当前版本号,页面据此提示刷新。 */
export class AdminRevisionConflictError extends Error {
  currentRevision: number | null
  constructor(message: string, currentRevision: number | null) {
    super(message)
    this.name = 'AdminRevisionConflictError'
    this.currentRevision = currentRevision
  }
}

function mapP11WriteError(cause: unknown): never {
  if (cause instanceof ApiError && cause.status === 409) {
    const payload = cause.payload as { currentRevision?: unknown } | undefined
    throw new AdminRevisionConflictError(cause.message, typeof payload?.currentRevision === 'number' ? payload.currentRevision : null)
  }
  throw cause
}

/* ── 栏目:默认角色库 ── */

export type AdminCharacterDefaultTemplate = {
  templateId: string
  name: string
  personality: string
  speciesOrType: string
  clothing: string
  colorPalette: string
  favoriteElements: string[]
  /** Kimi 生图提示词(仅后台预览,不下发学员端)。 */
  prompt: string
  /** 模板种子素材版本(恒 v1;各用户角色行版本自行演进)。 */
  assetVersion: string
  isProtagonistDefault: boolean
  enabled: boolean
}

export function fetchAdminCharacterDefaults(deps: ApiDeps = {}): Promise<AdminCharacterDefaultTemplate[]> {
  return apiFetch<{ templates: AdminCharacterDefaultTemplate[] }>('/admin/characters/defaults', deps).then((result) => result.templates)
}

export function toggleAdminCharacterDefault(templateId: string, enabled: boolean, options: WriteOptions = {}): Promise<{ template: AdminCharacterDefaultTemplate; unchanged?: boolean }> {
  return apiFetch<{ template: AdminCharacterDefaultTemplate; unchanged?: boolean }>(`/admin/characters/defaults/${encodeURIComponent(templateId)}/toggle`, {
    method: 'POST',
    body: { enabled },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── 栏目:自定义角色生成任务 ── */

export type AdminCharacterTask = {
  id: string
  userId: string
  username: string
  status: string
  retryCount: number
  errorCode: string | null
  errorMessage: string | null
  promptHash: string | null
  generationVersion: string | null
  modelVersion: string | null
  characterName: string | null
  characterVersion: string | null
  characterSource: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  updatedAt: string
}

export function fetchAdminCharacterTasks(filter: { status?: string; userId?: string } = {}, deps: ApiDeps = {}): Promise<AdminCharacterTask[]> {
  return apiFetch<{ tasks: AdminCharacterTask[] }>(`/admin/characters/tasks${qs({ status: filter.status, userId: filter.userId })}`, deps).then((result) => result.tasks)
}

/** 失败任务重试(failed → pending);非 failed 服务端返回 409,页面如实展示。 */
export function retryAdminCharacterTask(id: string, options: WriteOptions = {}): Promise<{ id: string; status: string; retryCount: number }> {
  return apiFetch<{ task: { id: string; status: string; retryCount: number } }>(`/admin/characters/tasks/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.task)
}

/* ── 栏目:每日知识主题 ── */

export type AdminDailyKnowledgeTopic = {
  id: string
  title: string
  category: string
  difficulty: string
  verifiedFact: string
  sourceNote: string
  sourceReferences?: DailyKnowledgeSourceReference[]
  translations?: DailyKnowledgeTopic['translations']
  reviewStatus: string
  /** 代码默认启用状态;active 为后台覆盖后的有效状态。 */
  baseActive: boolean
  active: boolean
}

export function fetchAdminDailyKnowledgeTopics(deps: ApiDeps = {}): Promise<{ topics: AdminDailyKnowledgeTopic[] }> {
  return apiFetch<{ topics: AdminDailyKnowledgeTopic[] }>('/admin/daily-knowledge-topics', deps)
}

export function toggleAdminDailyKnowledgeTopic(id: string, active: boolean, options: WriteOptions = {}): Promise<{ topic: AdminDailyKnowledgeTopic; unchanged?: boolean }> {
  return apiFetch<{ topic: AdminDailyKnowledgeTopic; unchanged?: boolean }>(`/admin/daily-knowledge-topics/${encodeURIComponent(id)}/toggle`, {
    method: 'POST',
    body: { active },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── 栏目:每日知识卡任务(管理员只读列表 + 失败重试) ── */

export type AdminDailyKnowledgeCardStatus = 'queued' | 'generating' | 'ready' | 'failed'

export type AdminDailyKnowledgeCardTask = {
  id: string
  userId: string
  username: string
  date: string
  topicId: string
  topic: Partial<DailyKnowledgeTopic> & { difficulty?: string }
  characters: Array<{ id?: string; name?: string; role?: string }>
  status: AdminDailyKnowledgeCardStatus
  generationAvailability?: { enabled: boolean; code?: string }
  qualification?: { status: 'qualified' | 'pending' | 'legacy-unverified'; code?: string; version?: 1 | 2;
    cardDate?: string; cardTimezone?: string; rewardDate?: string | null; rewardTimezone?: string | null }
  retryCount: number
  errorCode: string | null
  errorMessage: string | null
  imageReady: boolean
  imageMimeType: string | null
  width: number | null
  height: number | null
  isFavorite: boolean
  modelVersion: string | null
  promptHash: string | null
  createdAt: string
  updatedAt: string
}

export function fetchAdminDailyKnowledgeCardTasks(
  filter: { userId?: string; status?: AdminDailyKnowledgeCardStatus; date?: string; topicId?: string } = {},
  deps: ApiDeps = {},
): Promise<{ tasks: AdminDailyKnowledgeCardTask[]; statuses: AdminDailyKnowledgeCardStatus[] }> {
  return apiFetch<{ tasks: AdminDailyKnowledgeCardTask[]; statuses: AdminDailyKnowledgeCardStatus[] }>(`/admin/daily-knowledge-cards${qs({
    userId: filter.userId, status: filter.status, date: filter.date, topicId: filter.topicId,
  })}`, deps)
}

export function retryAdminDailyKnowledgeCard(
  id: string,
  options: WriteOptions = {},
): Promise<{ task: AdminDailyKnowledgeCardTask; card: unknown; errorCode?: string }> {
  return apiFetch<{ task: AdminDailyKnowledgeCardTask; card: unknown; errorCode?: string }>(`/admin/daily-knowledge-cards/${encodeURIComponent(id)}/retry`, {
    method: 'POST', body: {}, idempotencyKey: options.idempotencyKey, fetchImpl: options.fetchImpl,
  })
}

/* ── 栏目:卡牌目录(expectedRevision 乐观锁) ── */

export type AdminCatalogCard = {
  sourceId: string
  type: string
  title: string
  rarity: string
  description?: string
  enabled: boolean
  /** 奖池权重(1-10000,默认 1 等权)。 */
  weight: number
  /** 重复卡积分补偿(可被单卡覆盖;缺省走稀有度默认)。 */
  duplicatePoints: number
}

export type AdminCardCatalog = {
  revision: number
  updatedBy: string | null
  updatedAt: string | null
  types: string[]
  rarities: string[]
  rarityDuplicatePoints: Record<string, number>
  cards: AdminCatalogCard[]
}

export function fetchAdminCollectionCatalog(deps: ApiDeps = {}): Promise<AdminCardCatalog> {
  return apiFetch<{ catalog: AdminCardCatalog }>('/admin/collection/catalog', deps).then((result) => result.catalog)
}

export type AdminCatalogChanges = {
  rarityDuplicatePoints?: Record<string, number>
  cards?: Array<{ sourceId: string; enabled?: boolean; weight?: number; duplicatePoints?: number }>
}

/** 更新卡牌目录(稀疏覆盖;版本+1)。409 → AdminRevisionConflictError;400 校验错误原样抛出。 */
export async function updateAdminCollectionCatalog(expectedRevision: number, changes: AdminCatalogChanges, options: WriteOptions = {}): Promise<AdminCardCatalog> {
  try {
    const result = await apiFetch<{ catalog: AdminCardCatalog; revision: number }>('/admin/collection/catalog', {
      method: 'POST',
      body: { expectedRevision, ...changes },
      idempotencyKey: options.idempotencyKey,
      fetchImpl: options.fetchImpl,
    })
    return result.catalog
  } catch (cause) {
    mapP11WriteError(cause)
  }
}

/* ── 栏目:宝箱奖池(expectedRevision 乐观锁;每日上限为数据库硬约束不可配置) ── */

export type AdminChestPointsTier = { tier: string; kind: 'points'; weight: number; min: number; max: number; probability: number }
export type AdminChestItemTier = { tier: string; kind: 'item'; weight: number; item?: string; probability: number }

export type AdminChestPoolView = {
  revision: number
  updatedBy: string | null
  updatedAt: string | null
  /** 积分/道具档取配置中心 rewards.chestPool 有效值(在「配置」栏目编辑),此处只读展示。 */
  pointsTiers: AdminChestPointsTier[]
  itemTiers: AdminChestItemTier[]
  cards: {
    rarityWeights: { common: number; rare: number; special: number }
    rarityProbabilities: Record<string, number>
    pool: AdminCatalogCard[]
  }
  eggs: {
    /** 彩蛋独立掉率(0-100 整数,每次定奖额外摇一次)。 */
    chance: number
    probability: number
    duplicatePoints: number
    pool: Array<{ id: string; name: string }>
  }
  duplicateRules: {
    itemDuplicatePoints: number
    eggDuplicatePoints: number
    cardDuplicatePointsByRarity: Record<string, number>
  }
  /** 每日上限:资格表 UNIQUE(user_id, date) 固定一天一个,硬性规则不可配置。 */
  dailyLimit: { chestsPerUserPerDay: number; configurable: false; source: string }
}

export function fetchAdminChestPool(deps: ApiDeps = {}): Promise<AdminChestPoolView> {
  return apiFetch<{ pool: AdminChestPoolView }>('/admin/chests/pool', deps).then((result) => result.pool)
}

export type AdminChestPoolChanges = {
  eggChance?: number
  eggDuplicatePoints?: number
  itemDuplicatePoints?: number
  cardRarityWeights?: { common: number; rare: number; special: number }
}

/** 更新宝箱奖池(稀疏覆盖;版本+1)。409 → AdminRevisionConflictError;400 校验错误原样抛出。 */
export async function updateAdminChestPool(expectedRevision: number, config: AdminChestPoolChanges, options: WriteOptions = {}): Promise<AdminChestPoolView> {
  try {
    const result = await apiFetch<{ pool: AdminChestPoolView; revision: number }>('/admin/chests/pool', {
      method: 'POST',
      body: { expectedRevision, config },
      idempotencyKey: options.idempotencyKey,
      fetchImpl: options.fetchImpl,
    })
    return result.pool
  } catch (cause) {
    mapP11WriteError(cause)
  }
}
