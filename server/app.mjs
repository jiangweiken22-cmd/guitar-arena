/**
 * 练吉他服务端 API(规格 14 章),统一前缀 /api/v1。
 * 14.1 认证在本文件;其余路由按模块挂在同一个 router 上。
 */

import crypto from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import {
  SESSION_COOKIE, createSession, hashPassword, markReauthenticated, parseCookies,
  revokeOtherSessions, revokeSession, serializeLogoutCookie, serializeSessionCookie, verifyPassword,
} from './auth.mjs'
import { defaultDbPath } from './backup.mjs'
import { getEffectiveValue, migrateGenerationLimitsToConfigCenter } from './config-center.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { currentUser, publicUser, readJson, requireUser, sendJson } from './http.mjs'
import { adminRoutes } from './routes-admin.mjs'
import { adminConfigRoutes } from './routes-admin-config.mjs'
import { adminP10Routes } from './routes-admin-p10.mjs'
import { adminVideoRoutes } from './routes-admin-videos.mjs'
import { adminContentRoutes } from './routes-admin-content.mjs'
import { adminP11Routes } from './routes-admin-p11.mjs'
import { ensureContentSeeded } from './content.mjs'
import { kimiReviewRoutes } from './routes-kimi-review.mjs'
import { handleMedia, mediaRoutes } from './routes-media.mjs'
import { practiceRoutes } from './routes-practice.mjs'
import { adventureRoutes } from './routes-adventure.mjs'
import { posterRoutes } from './routes-poster.mjs'
import { rewardsRoutes } from './routes-rewards.mjs'
import { scoresRoutes } from './routes-scores.mjs'
import { skillsRoutes } from './routes-skills.mjs'
import { knowledgeLessonRoutes } from './routes-knowledge-lessons.mjs'
import { learnerRoutes, teacherRoutes } from './routes-teacher.mjs'
import { videoRoutes } from './routes-videos.mjs'
import { worldRoutes } from './routes-world.mjs'
import { characterRoutes } from './routes-characters.mjs'
import { ensureDefaultCharacters } from './characters.mjs'
import { collectionRoutes } from './routes-collection.mjs'
import { spiritCardRoutes } from './routes-spirit-cards.mjs'
import { ensureSpiritBattleSchema } from './spirit-battle.mjs'
import { aiTutorRoutes, ensureAiTutorSchema } from './routes-ai-tutor.mjs'
import { metronomeRoutes } from './routes-metronome.mjs'
import { socialRoutes } from './routes-social.mjs'
import { privateAssetRoutes } from './routes-private-assets.mjs'
import { recoverDailyKnowledgeCardGeneration } from './daily-knowledge-cards.mjs'

const USERNAME_RE = /^[a-zA-Z0-9_-]{2,32}$/

function invalid(res, message) {
  sendJson(res, 400, { error: message })
}

/* ── 健康检查:部署/反代/监控探活用,无需登录 ── */

function handleHealth(db, req, res) {
  sendJson(res, 200, { ok: true, service: 'tingxian-api', time: nowIso() })
}

/* ── P3 能力下发:前端上传/点评上限与注册开关与配置中心保持一致(无需登录,注册页也要读) ── */

function handleCapabilities(db, req, res) {
  sendJson(res, 200, {
    registrationEnabled: getEffectiveValue(db, 'basic.registrationEnabled'),
    selfRegistrationEnabled: Boolean(getEffectiveValue(db, 'basic.registrationEnabled')),
    maxVideoUploadBytes: Number(getEffectiveValue(db, 'media.uploadMaxBytes')),
    maxAiReviewBytes: Number(getEffectiveValue(db, 'media.reviewMaxBytes')),
    defaultDailyGoalMinutes: getEffectiveValue(db, 'basic.defaultDailyGoalMinutes'),
    media: {
      uploadMaxBytes: getEffectiveValue(db, 'media.uploadMaxBytes'),
      reviewMaxBytes: getEffectiveValue(db, 'media.reviewMaxBytes'),
      retentionDays: getEffectiveValue(db, 'media.retentionDays'),
    },
  }, { 'cache-control': 'no-store' })
}

/* ── 14.1 认证 ── */

/** 给 publicUser 附加学员档案;老师/纯管理员没有 learner_profiles,learnerProfile 为 null。 */
function withLearnerProfile(db, user) {
  const profile = db.prepare('SELECT daily_goal_minutes, weekly_sessions, timezone, onboarding_completed_at FROM learner_profiles WHERE user_id = ?')
    .get(user.id)
  return {
    ...user,
    learnerProfile: profile
      ? { dailyGoalMinutes: profile.daily_goal_minutes, weeklySessions: profile.weekly_sessions, timezone: profile.timezone, onboardingCompletedAt: profile.onboarding_completed_at }
      : null,
  }
}

async function handleRegister(db, req, res) {
  /* P3:注册开关由配置中心下发(env 可强制);关闭不影响已有账号登录 */
  if (!getEffectiveValue(db, 'basic.registrationEnabled')) {
    return sendJson(res, 403, { error: '当前暂未开放注册，请联系老师或管理员开通账号' })
  }
  const body = await readJson(req)
  const username = String(body.username ?? '').trim()
  const displayName = String(body.displayName ?? '').trim() || username
  const password = String(body.password ?? '')
  if (!USERNAME_RE.test(username)) return invalid(res, '用户名需为 2-32 位字母、数字、下划线或短横线')
  if (password.length < 6) return invalid(res, '密码至少 6 位')
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  if (exists) return sendJson(res, 409, { error: '用户名已被使用' })
  const now = nowIso()
  const id = crypto.randomUUID()
  const requiresApproval = getEffectiveValue(db, 'basic.registrationRequiresApproval') === true
  /* P3:默认每日目标由配置中心下发(basic.defaultDailyGoalMinutes,现行默认 30 分钟) */
  const defaultGoal = getEffectiveValue(db, 'basic.defaultDailyGoalMinutes')
  // 同一事务:用户 + 默认 learner 角色 + 学员档案(默认每日目标分钟 / Asia/Shanghai / 未完成引导)
  db.exec('BEGIN')
  try {
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, username, hashPassword(password), displayName, 'student', requiresApproval ? 'pending' : 'active', now, now)
    db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(id, 'learner')
    db.prepare('INSERT INTO learner_profiles(user_id, daily_goal_minutes, weekly_sessions, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, ?, NULL, ?, ?)')
      .run(id, defaultGoal, 5, 'Asia/Shanghai', now, now)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  /* P2:注册即物化六默认角色候选(幂等;ken 豁免内置于函数)。失败不阻塞注册。 */
  try { ensureDefaultCharacters(db, { id, username }) } catch { /* 角色种子失败不阻塞注册,首次读取时懒种子兜底 */ }
  if (requiresApproval) {
    /* 待审核账号不建立会话；管理员批准后沿用同一账号和已创建的学员档案。 */
    return sendJson(res, 202, {
      registration: { status: 'pending', username, displayName },
      message: '注册申请已提交，请等待管理员审核通过后再登录。',
    })
  }
  const token = createSession(db, id)
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
  // 与 /me 同口径带 learnerProfile:注册后无需刷新即可正确进入引导
  sendJson(res, 201, { user: withLearnerProfile(db, publicUser(db, row)) }, { 'set-cookie': serializeSessionCookie(token) })
}

/* ── P4c 登录限速(规格 §4.5 第 5 条):同一 IP+用户名连续失败 ≥5 次锁 10 分钟 ── */

const LOGIN_MAX_FAILURES = 5
const LOGIN_LOCK_MS = 10 * 60_000
/** key = `${ip}|${username}` → { failures, lockedUntil }。内存态即可:重启清零不影响安全语义。 */
const loginAttempts = new Map()

function clientIp(req) {
  const remote = req.socket?.remoteAddress
  if (!remote || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
    const real = String(req.headers['x-real-ip'] ?? '').trim()
    if (real) return real
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim()
    if (forwarded) return forwarded
  }
  return remote || 'unknown'
}

function pruneLoginAttempts(now) {
  for (const [key, entry] of loginAttempts) {
    if (entry.lockedUntil && entry.lockedUntil <= now) loginAttempts.delete(key)
  }
}

async function handleLogin(db, req, res) {
  const body = await readJson(req)
  const username = String(body.username ?? '').trim()
  const password = String(body.password ?? '')
  const now = Date.now()
  pruneLoginAttempts(now)
  const attemptKey = `${clientIp(req)}|${username.toLowerCase()}`
  const entry = loginAttempts.get(attemptKey)
  if (entry?.lockedUntil && entry.lockedUntil > now) {
    return sendJson(res, 429, { error: '尝试太频繁，请 10 分钟后再试', code: 'login-rate-limited' })
  }
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
  // 先验证密码，再统一处理不存在/停用账号，避免通过接口探测账号状态。
  if (!row || !verifyPassword(password, row.password_hash)) {
    const failures = (entry?.failures ?? 0) + 1
    loginAttempts.set(attemptKey, {
      failures,
      lockedUntil: failures >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_MS : null,
    })
    if (failures >= LOGIN_MAX_FAILURES) {
      return sendJson(res, 429, { error: '尝试太频繁，请 10 分钟后再试', code: 'login-rate-limited' })
    }
    return sendJson(res, 401, { error: '账号或密码不正确' })
  }
  // 只有密码验证成功后才透露待审核状态，避免通过登录接口探测已注册账号。
  if (row.status === 'pending') {
    return sendJson(res, 403, { error: '账号正在等待管理员审核，请审核通过后再登录。', code: 'registration-pending' })
  }
  // 正确密码但账号已停用/删除时仍返回统一失败口径。
  if (row.status !== 'active') {
    const failures = (entry?.failures ?? 0) + 1
    loginAttempts.set(attemptKey, {
      failures,
      lockedUntil: failures >= LOGIN_MAX_FAILURES ? now + LOGIN_LOCK_MS : null,
    })
    if (failures >= LOGIN_MAX_FAILURES) {
      return sendJson(res, 429, { error: '尝试太频繁，请 10 分钟后再试', code: 'login-rate-limited' })
    }
    return sendJson(res, 401, { error: '账号或密码不正确' })
  }
  loginAttempts.delete(attemptKey)
  const token = createSession(db, row.id)
  // 与 /me 同口径带 learnerProfile:已引导学员重新登录后不再误回落引导页
  sendJson(res, 200, { user: withLearnerProfile(db, publicUser(db, row)) }, { 'set-cookie': serializeSessionCookie(token) })
}

/* P4c 敏感操作 5 分钟重认证(规格 §4.5 第 4 条):复验密码成功后会话获得 5 分钟敏感操作窗口。 */
async function handleReauth(db, req, res) {
  const session = requireUser(db, req)
  const body = await readJson(req)
  const password = String(body.password ?? '')
  if (!verifyPassword(password, session.row.password_hash)) {
    return sendJson(res, 401, { error: '密码不正确' })
  }
  markReauthenticated(db, session.token)
  sendJson(res, 200, { ok: true, reauthenticatedAt: nowIso() })
}

async function handleLogout(db, req, res) {
  if (req.headers['x-tingxian-expected-user']) requireUser(db, req)
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
  revokeSession(db, token)
  sendJson(res, 200, { ok: true }, { 'set-cookie': serializeLogoutCookie() })
}

async function handleMe(db, req, res) {
  const session = requireUser(db, req)
  sendJson(res, 200, { user: withLearnerProfile(db, publicUser(db, session.row)) })
}

const DAILY_GOAL_OPTIONS = [10, 20, 30]

function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** 学员档案自更新(P1/P4):每日目标统一 10/20/30 分钟;引导完成写回服务端,刷新后不再重复引导。 */
async function handlePatchLearnerProfile(db, req, res) {
  const session = requireUser(db, req)
  const existing = db.prepare('SELECT * FROM learner_profiles WHERE user_id = ?').get(session.row.id)
  if (!existing) return sendJson(res, 409, { error: '该账号没有学员档案' })
  const body = await readJson(req)
  const next = {
    daily_goal_minutes: existing.daily_goal_minutes,
    weekly_sessions: existing.weekly_sessions,
    timezone: existing.timezone,
    onboarding_completed_at: existing.onboarding_completed_at,
  }
  if (body.dailyGoalMinutes !== undefined) {
    const minutes = Number(body.dailyGoalMinutes)
    if (!DAILY_GOAL_OPTIONS.includes(minutes)) return invalid(res, '每日目标应为 10/20/30 分钟')
    next.daily_goal_minutes = minutes
  }
  if (body.weeklySessions !== undefined) {
    const sessions = Number(body.weeklySessions)
    if (![3, 4, 5, 6, 7].includes(sessions)) return invalid(res, '每周目标应为 3-7 次')
    next.weekly_sessions = sessions
  }
  if (body.timezone !== undefined) {
    const timezone = String(body.timezone).trim()
    if (!isValidTimezone(timezone)) return invalid(res, '时区不是合法的 IANA 名称')
    next.timezone = timezone
  }
  if (body.completeOnboarding === true && !next.onboarding_completed_at) {
    next.onboarding_completed_at = nowIso()
  }
  db.prepare('UPDATE learner_profiles SET daily_goal_minutes = ?, weekly_sessions = ?, timezone = ?, onboarding_completed_at = ?, updated_at = ? WHERE user_id = ?')
    .run(next.daily_goal_minutes, next.weekly_sessions, next.timezone, next.onboarding_completed_at, nowIso(), session.row.id)
  sendJson(res, 200, {
    learnerProfile: {
      dailyGoalMinutes: next.daily_goal_minutes,
      weeklySessions: next.weekly_sessions,
      timezone: next.timezone,
      onboardingCompletedAt: next.onboarding_completed_at,
    },
  })
}

async function handleChangePassword(db, req, res) {
  const session = requireUser(db, req)
  const body = await readJson(req)
  const oldPassword = String(body.oldPassword ?? '')
  const newPassword = String(body.newPassword ?? '')
  if (newPassword.length < 6) return invalid(res, '新密码至少 6 位')
  if (!verifyPassword(oldPassword, session.row.password_hash)) return invalid(res, '原密码不正确')
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .run(hashPassword(newPassword), nowIso(), session.row.id)
  revokeOtherSessions(db, session.row.id, session.token)
  sendJson(res, 200, { ok: true })
}

/* ── 路由:支持 `:param` 段(如 /api/v1/scores/:id) ── */

function compilePath(path) {
  const names = []
  const pattern = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      names.push(segment.slice(1))
      return '([^/]+)'
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { regex: new RegExp(`^${pattern}$`), names }
}

const ROUTES = [
  { method: 'GET', path: '/api/health', handler: handleHealth },
  { method: 'GET', path: '/api/v1/capabilities', handler: handleCapabilities },
  { method: 'POST', path: '/api/v1/auth/register', handler: handleRegister },
  { method: 'POST', path: '/api/v1/auth/login', handler: handleLogin },
  { method: 'POST', path: '/api/v1/auth/logout', handler: handleLogout },
  { method: 'GET', path: '/api/v1/me', handler: handleMe },
  { method: 'PATCH', path: '/api/v1/me/learner-profile', handler: handlePatchLearnerProfile },
  { method: 'POST', path: '/api/v1/auth/change-password', handler: handleChangePassword },
  { method: 'POST', path: '/api/v1/auth/reauth', handler: handleReauth },
  ...practiceRoutes,
  ...adventureRoutes,
  ...posterRoutes,
  ...scoresRoutes,
  ...mediaRoutes,
  ...kimiReviewRoutes,
  ...rewardsRoutes,
  ...worldRoutes,
  ...characterRoutes,
  ...collectionRoutes,
  ...spiritCardRoutes,
  ...aiTutorRoutes,
  ...metronomeRoutes,
  ...socialRoutes,
  ...privateAssetRoutes,
  ...teacherRoutes,
  ...learnerRoutes,
  ...videoRoutes,
  ...skillsRoutes,
  ...knowledgeLessonRoutes,
  ...adminRoutes,
  ...adminConfigRoutes,
  ...adminP10Routes,
  ...adminVideoRoutes,
  ...adminContentRoutes,
  ...adminP11Routes,
].map((route) => ({ ...route, ...compilePath(route.path) }))

/**
 * ctx 随请求传给路由(第 6 个参数,既有处理器忽略):P10 系统端点需要的部署上下文。
 * dbPath:调用方显式给定;给了 db 句柄但没给路径时按 TINGXIAN_DB ?? ':memory:' 推断(测试)。
 * backupDir 缺省在数据目录下的 backups/；生产可用 BACKUP_DIR 与每日备份统一。
 */
export function createApp(options = {}) {
  const db = options.db ?? openDatabase()
  /* P3:旧 generation_limits 自定义值一次性迁入配置中心(幂等,未改动过则跳过) */
  migrateGenerationLimitsToConfigCenter(db)
  /* P5b:代码目录一次性种子化进内容注册表(幂等;含 redemptions 快照名回填) */
  ensureContentSeeded(db)
  ensureAiTutorSchema(db)
  ensureSpiritBattleSchema(db)
  const dbPath = options.dbPath ?? (options.db ? (process.env.TINGXIAN_DB ?? ':memory:') : defaultDbPath())
  const dataDir = options.dataDir ?? (dbPath === ':memory:' ? process.cwd() : dirname(resolve(dbPath)))
  const ctx = {
    dbPath,
    dataDir,
    backupDir: options.backupDir ?? process.env.BACKUP_DIR ?? join(dataDir, 'backups'),
    privateAssetDir: options.privateAssetDir,
    /* Keep an injected media root explicit for tests/staging; when omitted,
       routes-media resolves MEDIA_DIR at request time like generation does. */
    mediaDir: options.mediaDir,
    dailyKnowledgeCardProvider: options.dailyKnowledgeCardProvider,
    dailyKnowledgeCardQualityCheck: options.dailyKnowledgeCardQualityCheck,
    aiFetchImpl: options.aiFetchImpl,
    battleRng: options.battleRng,
  }
  // Resume cards left queued by a process restart; stale generating rows are
  // reclaimed by the same ten-minute provider lease.
  void recoverDailyKnowledgeCardGeneration(db, {
    mediaDir: ctx.mediaDir,
    provider: ctx.dailyKnowledgeCardProvider,
    qualityCheck: ctx.dailyKnowledgeCardQualityCheck,
  }).catch(() => undefined)
  /* P4c CSRF 防护(规格 §4.5 第 5 条):Cookie 会话下的非 GET 请求,Origin 必须同源;
     Origin 缺失(curl/服务端测试等非浏览器客户端)放行——它们本来就携带不了浏览器 Cookie。 */
  const allowedOrigins = new Set(
    String(process.env.TINGXIAN_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean))
  return async function app(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '') && url.pathname.startsWith('/api/')) {
      const origin = req.headers.origin
      if (origin) {
        let originHost = null
        try { originHost = new URL(origin).host } catch { /* 非法 Origin 视为跨站 */ }
        if (originHost !== req.headers.host && !allowedOrigins.has(origin)) {
          return sendJson(res, 403, { error: '跨站请求被拒绝', code: 'bad-origin' })
        }
      }
    }
    /* P4c(规格 §4.5 第 6 条):管理 API 统一 no-store,防止敏感数据被中间缓存 */
    if (url.pathname.startsWith('/api/v1/admin/')) {
      const originalWriteHead = res.writeHead.bind(res)
      res.writeHead = (status, headers = {}) => originalWriteHead(status, { 'cache-control': 'no-store', ...headers })
    }
    /* P5c 维护模式(规格 §4.4 受控运维):开启后非管理员的业务请求一律 503;
       健康检查/能力下发/登录/登出/whoami 保持可用(登录页与管理恢复依赖它们),管理员全通。 */
    let maintenanceMode = false
    try { maintenanceMode = getEffectiveValue(db, 'basic.maintenanceMode') === true } catch { maintenanceMode = false }
    if (maintenanceMode && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/'))) {
      const MAINTENANCE_OPEN_PATHS = new Set([
        '/api/health', '/api/v1/capabilities',
        '/api/v1/auth/login', '/api/v1/auth/logout', '/api/v1/me',
      ])
      if (!MAINTENANCE_OPEN_PATHS.has(url.pathname)) {
        const session = currentUser(db, req)
        const isAdmin = session
          ? Boolean(db.prepare("SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'admin'").get(session.row.id))
          : false
        if (!isAdmin) {
          return sendJson(res, 503, { error: '系统维护中，请稍后再试', code: 'maintenance' })
        }
      }
    }
    let matched = null
    let params = {}
    for (const route of ROUTES) {
      if (route.method !== req.method && !(req.method === 'HEAD' && route.method === 'GET')) continue
      const match = route.regex.exec(url.pathname)
      if (match) {
        matched = route
        params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
        break
      }
    }
    if (!matched) {
      // 私有媒体:GET /media/* 走鉴权+用户隔离的专用路由(不通 :param 匹配)
      if (['GET', 'HEAD'].includes(req.method) && url.pathname.startsWith('/media/')) {
        try {
          handleMedia(db, req, res, url, ctx.mediaDir)
        } catch (error) {
          sendJson(res, error.status ?? 500, { error: error.status ? error.message : '服务器开小差了，请稍后再试' })
        }
        return
      }
      return sendJson(res, 404, { error: '接口不存在' })
    }
    try {
      await matched.handler(db, req, res, url, params, ctx)
    } catch (error) {
      sendJson(res, error.status ?? 500, { error: error.status ? error.message : '服务器开小差了，请稍后再试' })
    }
  }
}
