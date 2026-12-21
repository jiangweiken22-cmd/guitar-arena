/**
 * 服务端会话认证(P1)。
 * 身份唯一来源是服务端 HttpOnly Cookie 会话;前端不再保存/校验任何明文密码。
 * - 启动:GET /me 恢复会话;401/403 → 登录页(快照作废);仅网络层失败且有本会话快照时
 *   由启动路径回退进入应用(规格 16.15 离线模式);
 * - 登录/注册:POST /auth/login、POST /auth/register,失败错误信息直接透传服务端
 *   的模糊口径(不区分「账号不存在」与「密码错误」);
 * - 登出:POST /auth/logout(尽力而为),随后清理本地会话与命名空间。
 * 测试通过 fetchImpl 注入或 test/mockAuth 的全局 mock 覆盖,不依赖真实服务端。
 */

import { apiFetch, ApiError, isOfflineError } from './client'

/** 服务端 /me 返回的学员档案(P1 契约;onboardingCompletedAt 为 null 表示待引导)。 */
export type LearnerProfile = {
  dailyGoalMinutes: number
  weeklySessions: number
  timezone: string
  onboardingCompletedAt: string | null
}

export type SessionUser = {
  id: string
  username: string
  displayName: string
  /** 多角色模型:'learner' | 'teacher' | 'admin' 可叠加(如 ken 同时是学员+管理员)。 */
  roles: string[]
  learnerProfile?: LearnerProfile | null
}

export type AuthDeps = { fetchImpl?: typeof fetch }

/* 内存态当前用户:给深层组件读角色用(与 App 的 session state 同步维护);
   测试可通过 setSessionUser 直接注入。 */
let currentUser: SessionUser | null = null
let sessionRevision = 0
export function getSessionRevision(): number { return sessionRevision }

export function getSessionUser(): SessionUser | null {
  return currentUser
}

export function setSessionUser(user: SessionUser | null): void {
  if (currentUser?.username !== user?.username) sessionRevision += 1
  currentUser = user
}

export function hasRole(user: SessionUser | null | undefined, role: 'learner' | 'teacher' | 'admin'): boolean {
  return user?.roles.includes(role) === true
}

/* ── 本会话快照(规格 16.15 离线启动回退) ──
   /me 每次成功都把展示所需字段写入 localStorage;断网整页刷新、/me 网络层失败时,
   启动路径凭快照进入应用(离线模式)。快照不含 Cookie/密码等任何凭证;
   401/403(真登出/会话失效)绝不回退,明确登出即删除快照。 */

export type MeSnapshot = {
  user: { id: string; username: string; displayName: string }
  roles: string[]
  learnerProfile: LearnerProfile | null
  cachedAt: string
}

const ME_CACHE_PREFIX = 'tingxian-me-cache:'
/** 最近一次 /me 成功的用户名指针:启动时据此找到对应账号的快照。 */
const ME_CACHE_LAST_KEY = 'tingxian-me-cache-last'

/** /me、登录/注册或学员档案 PATCH 成功后写快照:per-username 键 + last 指针。写不进(隐私模式等)时放弃回退能力。 */
export function cacheMeSnapshot(user: SessionUser, cachedAt: string = new Date().toISOString()): void {
  try {
    const storage = globalThis.localStorage
    if (!storage) return
    // 只存展示所需字段:不含任何凭证
    const snapshot: MeSnapshot = {
      user: { id: user.id, username: user.username, displayName: user.displayName },
      roles: [...user.roles],
      learnerProfile: user.learnerProfile ?? null,
      cachedAt,
    }
    storage.setItem(`${ME_CACHE_PREFIX}${user.username}`, JSON.stringify(snapshot))
    storage.setItem(ME_CACHE_LAST_KEY, user.username)
  } catch { /* 存储不可用时忽略,不影响在线使用 */ }
}

/** 启动查找:last 指针 → per-username 快照;损坏/缺字段一律视为无快照(回登录页)。 */
export function readLatestMeSnapshot(): SessionUser | null {
  try {
    const storage = globalThis.localStorage
    if (!storage) return null
    const username = storage.getItem(ME_CACHE_LAST_KEY)
    if (!username) return null
    const raw = storage.getItem(`${ME_CACHE_PREFIX}${username}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<MeSnapshot>
    const user = parsed?.user
    if (!user || typeof user.username !== 'string' || !Array.isArray(parsed.roles)) return null
    return {
      id: typeof user.id === 'string' ? user.id : `snapshot-${user.username}`,
      username: user.username,
      displayName: typeof user.displayName === 'string' ? user.displayName : user.username,
      roles: parsed.roles.filter((role): role is string => typeof role === 'string'),
      learnerProfile: parsed.learnerProfile ?? null,
    }
  } catch {
    return null
  }
}

/** 删除快照:明确登出与 /me 确认 401/403 时调用;缺省按 last 指针定位账号。 */
export function clearMeSnapshot(username?: string): void {
  try {
    const storage = globalThis.localStorage
    if (!storage) return
    const target = username ?? storage.getItem(ME_CACHE_LAST_KEY) ?? undefined
    if (target) storage.removeItem(`${ME_CACHE_PREFIX}${target}`)
    if (!username || storage.getItem(ME_CACHE_LAST_KEY) === username) storage.removeItem(ME_CACHE_LAST_KEY)
  } catch { /* 存储不可用时忽略 */ }
}

export type FetchMeResult =
  | { outcome: 'ok'; user: SessionUser }
  | { outcome: 'unauthenticated' | 'offline' | 'superseded'; user: null }

/**
 * 启动恢复会话(细口径):
 * - ok:200,会话有效,并刷新本会话快照;
 * - unauthenticated:401/403(未登录/会话失效),快照一并作废——必须回登录页,绝不回退;
 * - offline:网络层失败(断网/服务不可达),由调用方决定是否用快照回退进入应用。
 */
export async function fetchMeDetailed(deps: AuthDeps = {}): Promise<FetchMeResult> {
  const revision = sessionRevision
  const expectedUsername = currentUser?.username
  try {
    const result = await apiFetch<{ user: SessionUser }>('/me', { ...deps, expectedUsername })
    if (sessionRevision !== revision) return { outcome: 'superseded', user: null }
    setSessionUser(result.user)
    cacheMeSnapshot(result.user)
    return { outcome: 'ok', user: result.user }
  } catch (error) {
    if (sessionRevision !== revision) return { outcome: 'superseded', user: null }
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      clearMeSnapshot(currentUser?.username)
      return { outcome: 'unauthenticated', user: null }
    }
    if (isOfflineError(error)) return { outcome: 'offline', user: null }
    throw error
  }
}

/** 启动恢复会话(旧口径):200 → 用户;401/403/网络错误 → null,均落到登录页。 */
export async function fetchMe(deps: AuthDeps = {}): Promise<SessionUser | null> {
  const result = await fetchMeDetailed(deps)
  return result.user
}

/** 登录:失败抛 ApiError,message 为服务端返回的模糊错误文案。 */
export async function login(username: string, password: string, deps: AuthDeps = {}): Promise<SessionUser> {
  const result = await apiFetch<{ user: SessionUser }>('/auth/login', {
    method: 'POST',
    body: { username, password },
    fetchImpl: deps.fetchImpl,
  })
  setSessionUser(result.user)
  cacheMeSnapshot(result.user) // 登录/注册成功也刷新快照:紧接的断网刷新可回退
  return result.user
}

export type RegistrationPending = {
  kind: 'pending'
  username: string
  displayName: string
  message: string
}

export type RegistrationResult = SessionUser | RegistrationPending

export function isRegistrationPending(result: RegistrationResult): result is RegistrationPending {
  return 'kind' in result && result.kind === 'pending'
}

/** 注册:普通模式直接建立会话；开启审核时返回待审核结果且不缓存/建立会话。 */
export async function register(username: string, password: string, displayName: string, deps: AuthDeps = {}): Promise<RegistrationResult> {
  const result = await apiFetch<{ user?: SessionUser; registration?: { status?: string; username?: string; displayName?: string }; message?: string }>('/auth/register', {
    method: 'POST',
    body: { username, password, displayName },
    fetchImpl: deps.fetchImpl,
  })
  if (result.registration?.status === 'pending') {
    return {
      kind: 'pending',
      username: result.registration.username ?? username,
      displayName: result.registration.displayName ?? displayName,
      message: result.message ?? '注册申请已提交，请等待管理员审核通过后再登录。',
    }
  }
  if (!result.user) throw new Error('注册响应缺少账号信息')
  setSessionUser(result.user)
  cacheMeSnapshot(result.user) // 登录/注册成功也刷新快照:紧接的断网刷新可回退
  return result.user
}

/** 登出:尽力通知服务端使 Cookie 失效;即便失败,本地会话与命名空间照常清理。 */
export async function logout(deps: AuthDeps = {}): Promise<void> {
  const revision = sessionRevision
  const username = currentUser?.username
  try {
    await apiFetch('/auth/logout', { method: 'POST', fetchImpl: deps.fetchImpl, expectedUsername: username })
  } catch {
    // 网络/服务异常不阻塞本地登出
  } finally {
    // 明确登出:本会话快照一并删除——登出后断网刷新也必须回登录页(规格 16.15)
    if (revision === sessionRevision) {
      clearMeSnapshot(username)
      setSessionUser(null)
    }
  }
}

/** 修改密码:POST /auth/change-password;失败抛 ApiError 透传服务端文案(如「原密码不正确」)。 */
export async function changePassword(oldPassword: string, newPassword: string, deps: AuthDeps = {}): Promise<void> {
  await apiFetch('/auth/change-password', {
    method: 'POST',
    body: { oldPassword, newPassword },
    fetchImpl: deps.fetchImpl,
  })
}

/** P4c 敏感操作重认证:POST /auth/reauth;密码错误抛 401 ApiError(「密码不正确」)。 */
export async function reauth(password: string, deps: AuthDeps = {}): Promise<void> {
  await apiFetch('/auth/reauth', {
    method: 'POST',
    body: { password },
    fetchImpl: deps.fetchImpl,
  })
}

/** 引导完成/每日目标/时区写回服务端学员档案(P1:刷新后不再重复进入引导)。 */
export async function patchLearnerProfile(
  patch: { dailyGoalMinutes?: number; weeklySessions?: number; timezone?: string; completeOnboarding?: boolean },
  deps: AuthDeps = {},
): Promise<LearnerProfile> {
  const revision = sessionRevision
  const expectedUsername = currentUser?.username
  const result = await apiFetch<{ learnerProfile: LearnerProfile }>('/me/learner-profile', {
    method: 'PATCH',
    body: patch,
    fetchImpl: deps.fetchImpl,
    expectedUsername,
  })
  if (sessionRevision !== revision) throw new Error('Session changed before profile update')
  if (currentUser) {
    currentUser = { ...currentUser, learnerProfile: result.learnerProfile }
    cacheMeSnapshot(currentUser)
  }
  return result.learnerProfile
}

/* ── 注册页密码强度(纯前端实时提示,不参与提交校验) ── */

export type PasswordStrength = 'weak' | 'medium' | 'strong'

export const PASSWORD_STRENGTH_LABEL: Record<PasswordStrength, string> = {
  weak: '弱',
  medium: '中',
  strong: '强',
}

/** 强度口径:长度 ≥10 且含 3 类字符为强;长度 ≥6 且含 2 类字符为中;其余为弱。 */
export function passwordStrength(password: string): PasswordStrength {
  if (!password) return 'weak'
  let classes = 0
  if (/[a-z]/.test(password)) classes += 1
  if (/[A-Z]/.test(password)) classes += 1
  if (/\d/.test(password)) classes += 1
  if (/[^A-Za-z0-9]/.test(password)) classes += 1
  if (password.length >= 10 && classes >= 3) return 'strong'
  if (password.length >= 6 && classes >= 2) return 'medium'
  return 'weak'
}
