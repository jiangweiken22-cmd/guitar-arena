/**
 * 测试用服务端认证 mock 层(P1)。
 * 全局安装(见 setup.ts):拦截所有 fetch——
 * - 相对路径 /api/v1/* → 内置 mock 路由(me/login/register/logout/change-password),
 *   其余 /api 端点可用 mockApiFetch 按用例覆盖(如迁移上传断言幂等键);
 * - 其他请求(K3 桥接等绝对 URL)→ mockNonApiFetch 指定的处理器,
 *   默认直接 reject(等价于旧测试里 jsdom 直连失败/桥接离线的行为)。
 *
 * 「已登录为某角色」的一行 setup 仍然是 beginSession('ken'):
 * mock 的 /me 从 sessionStorage 的会话标记反解当前用户(等价于浏览器里的 Cookie),
 * 用户表 mockAuthUsers 决定每个用户名的 roles / learnerProfile,可用 setMockAuthUser 覆盖。
 */

import { API_BASE } from '../lib/api/client'
import { setSessionUser, type SessionUser } from '../lib/api/auth'

export type MockAuthUserSpec = {
  username: string
  displayName?: string
  roles?: string[]
  learnerProfile?: { dailyGoalMinutes?: number; weeklySessions?: number; timezone?: string; onboardingCompletedAt?: string | null } | null
  /** mock 登录校验用;缺省与用户名相同。 */
  password?: string
}

type MockUserRecord = SessionUser & { password: string }

type ApiOverride = (path: string, method: string, body: Record<string, unknown>, init?: RequestInit) => Response | Promise<Response> | undefined
type NonApiHandler = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

const AUTH_SESSION_KEY = 'tingxian-auth'

let users = new Map<string, MockUserRecord>()
let apiOverride: ApiOverride | null = null
let nonApiHandler: NonApiHandler | null = null

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function toSessionUser(spec: MockAuthUserSpec): MockUserRecord {
  return {
    id: `mock-${spec.username}`,
    username: spec.username,
    displayName: spec.displayName ?? spec.username,
    roles: spec.roles ?? ['learner'],
    learnerProfile: spec.learnerProfile === undefined
      ? { dailyGoalMinutes: 20, weeklySessions: 5, timezone: 'Asia/Shanghai', onboardingCompletedAt: null }
      : spec.learnerProfile === null
        ? null
        : {
            dailyGoalMinutes: spec.learnerProfile.dailyGoalMinutes ?? 20,
            weeklySessions: spec.learnerProfile.weeklySessions ?? 5,
            timezone: spec.learnerProfile.timezone ?? 'Asia/Shanghai',
            onboardingCompletedAt: spec.learnerProfile.onboardingCompletedAt ?? null,
          },
    password: spec.password ?? spec.username,
  }
}

function publicUser(record: MockUserRecord): SessionUser {
  const { password: _, ...user } = record
  return user
}

/** 与服务端种子一致的默认用户:ken(learner+admin,已引导)、laoshi(teacher)、test(learner,未引导)、admin(admin)。 */
function seedDefaultUsers(): Map<string, MockUserRecord> {
  return new Map([
    toSessionUser({
      username: 'ken',
      displayName: 'Ken（演示）',
      roles: ['learner', 'admin'],
      learnerProfile: { dailyGoalMinutes: 30, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' },
      password: '123456',
    }),
    toSessionUser({ username: 'laoshi', displayName: '老师', roles: ['teacher'], learnerProfile: null, password: 'laoshi' }),
    toSessionUser({ username: 'test', displayName: '测试学员', roles: ['learner'], password: 'test' }),
    toSessionUser({ username: 'admin', displayName: '系统管理员', roles: ['admin'], learnerProfile: null, password: 'admin' }),
  ].map((record) => [record.username, record]))
}

/** 每个用例前重置:用户表回种子、覆盖处理器清空、内存态会话清空(setup.ts 已全局挂到 beforeEach)。 */
export function resetMockAuth(): void {
  users = seedDefaultUsers()
  apiOverride = null
  nonApiHandler = null
  setSessionUser(null)
}

/** 覆盖/新增一个 mock 用户(roles、learnerProfile、密码都可定制)。 */
export function setMockAuthUser(spec: MockAuthUserSpec): SessionUser {
  const record = toSessionUser(spec)
  users.set(spec.username, record)
  return publicUser(record)
}

/** 按用例覆盖 /api/v1/* 响应;返回 undefined 表示交回内置路由。 */
export function mockApiFetch(handler: ApiOverride): void {
  apiOverride = handler
}

/** 指定非 /api 请求(K3 桥接等)的行为;默认 reject 模拟离线。 */
export function mockNonApiFetch(handler: NonApiHandler): void {
  nonApiHandler = handler
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

async function apiRouter(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = requestUrl(input)
  const path = raw.replace(/^https?:\/\/[^/]+/, '')
  const method = (init?.method ?? 'GET').toUpperCase()
  let body: Record<string, unknown> = {}
  if (typeof init?.body === 'string' && init.body) {
    try { body = JSON.parse(init.body) as Record<string, unknown> } catch { body = {} }
  }
  if (apiOverride) {
    const overridden = await apiOverride(path, method, body, init)
    if (overridden) return overridden
  }
  if (path === `${API_BASE}/me` && method === 'GET') {
    // mock 世界里 sessionStorage 的会话标记等价于浏览器 Cookie
    const username = globalThis.sessionStorage?.getItem(AUTH_SESSION_KEY) ?? null
    const record = username ? users.get(username) : undefined
    return record ? json({ user: publicUser(record) }) : json({ error: '未登录' }, 401)
  }
  if (path === `${API_BASE}/auth/login` && method === 'POST') {
    const record = users.get(String(body.username ?? ''))
    if (!record || record.password !== String(body.password ?? '')) {
      // 与服务端一致的模糊口径:不区分账号不存在与密码错误
      return json({ error: '用户名或密码不对，再试一次吧。' }, 401)
    }
    return json({ user: publicUser(record) })
  }
  if (path === `${API_BASE}/auth/register` && method === 'POST') {
    const username = String(body.username ?? '').trim()
    if (!username || !String(body.password ?? '')) return json({ error: '用户名和密码不能为空' }, 400)
    if (users.has(username)) return json({ error: '这个用户名已经被用掉啦，换一个试试。' }, 409)
    const record = toSessionUser({
      username,
      displayName: String(body.displayName ?? '').trim() || username,
      roles: ['learner'],
      learnerProfile: null,
      password: String(body.password),
    })
    users.set(username, record)
    return json({ user: publicUser(record) }, 201)
  }
  if (path === `${API_BASE}/me/learner-profile` && method === 'PATCH') {
    const username = globalThis.sessionStorage?.getItem(AUTH_SESSION_KEY) ?? null
    const record = username ? users.get(username) : undefined
    if (!record) return json({ error: '未登录' }, 401)
    if (!record.learnerProfile) return json({ error: '该账号没有学员档案' }, 409)
    const goal = body.dailyGoalMinutes === undefined ? record.learnerProfile.dailyGoalMinutes : Number(body.dailyGoalMinutes)
    const weeklySessions = body.weeklySessions === undefined ? record.learnerProfile.weeklySessions : Number(body.weeklySessions)
    if (![10, 20, 30].includes(goal)) return json({ error: '每日目标应为 10/20/30 分钟' }, 400)
    if (![3, 4, 5, 6, 7].includes(weeklySessions)) return json({ error: '每周目标应为 3-7 次' }, 400)
    record.learnerProfile = {
      ...record.learnerProfile,
      dailyGoalMinutes: goal,
      weeklySessions,
      timezone: body.timezone === undefined ? record.learnerProfile.timezone : String(body.timezone),
      onboardingCompletedAt: record.learnerProfile.onboardingCompletedAt
        ?? (body.completeOnboarding === true ? new Date().toISOString() : null),
    }
    return json({ learnerProfile: record.learnerProfile })
  }
  if (path === `${API_BASE}/auth/logout` && method === 'POST') return json({ ok: true })
  /* P4c 重认证:校验当前会话账号密码,通过即获得 5 分钟敏感操作窗口(mock 不记窗口) */
  if (path === `${API_BASE}/auth/reauth` && method === 'POST') {
    const username = globalThis.sessionStorage?.getItem(AUTH_SESSION_KEY) ?? null
    const record = username ? users.get(username) : undefined
    if (!record) return json({ error: '未登录' }, 401)
    if (String(body.password ?? '') !== record.password) return json({ error: '密码不正确' }, 401)
    return json({ ok: true, reauthenticatedAt: new Date().toISOString() })
  }
  // K3 云端视频点评代理:内置 mock 默认「服务端未配置 Key」(等价全新部署),
  // 前端应回落浏览器直连;要测服务端代理路径的用例用 mockApiFetch 自行覆盖。
  if (path === `${API_BASE}/kimi/status` && method === 'GET') return json({ configured: false })
  if (path === `${API_BASE}/kimi/video-review` && method === 'POST') {
    return json({ error: '云端点评暂未配置，请稍后再试', code: 'kimi-unconfigured' }, 503)
  }
  if (path === `${API_BASE}/auth/change-password` && method === 'POST') {
    const username = globalThis.sessionStorage?.getItem(AUTH_SESSION_KEY) ?? null
    const record = username ? users.get(username) : undefined
    if (!record) return json({ error: '未登录' }, 401)
    if (String(body.oldPassword ?? '') !== record.password) return json({ error: '原密码不正确' }, 400)
    if (String(body.newPassword ?? '').length < 6) return json({ error: '新密码至少 6 位' }, 400)
    record.password = String(body.newPassword)
    return json({ ok: true })
  }
  return json({ error: 'not found' }, 404)
}

/** 全局 fetch 路由:/api 走 mock 服务端,其余走非 API 处理器(默认离线)。 */
export async function mockAuthFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = requestUrl(input)
  const isAppApi = raw.startsWith(`${API_BASE}/`) || raw.startsWith(`${API_BASE}?`) || raw === API_BASE
  if (isAppApi) return apiRouter(input, init)
  if (nonApiHandler) return nonApiHandler(input, init)
  throw new TypeError('fetch failed（mock: 非 /api 请求默认离线，可用 mockNonApiFetch 指定行为）')
}
