/** 公共 HTTP 助手:JSON 收发、当前登录用户解析。app.mjs 与各路由模块共用,避免循环依赖。 */

import { SESSION_COOKIE, findSessionUser, parseCookies, tokenHash } from './auth.mjs'

const JSON_LIMIT = 1_000_000

export function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(payload)
}

/** 读取并解析 JSON 请求体;limit 可按端点放宽(如媒体上传的 base64 体)。 */
export function readJson(req, limit = JSON_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(Object.assign(new Error('请求体不是合法 JSON'), { status: 400 })) }
    })
    req.on('error', reject)
  })
}

const ROLE_PRIORITY = ['admin', 'teacher', 'learner']

/** 用户角色列表(user_roles 是唯一事实源),按 admin>teacher>learner 优先级排序。 */
export function rolesOf(db, userId) {
  return db.prepare('SELECT role FROM user_roles WHERE user_id = ?').all(userId)
    .map((row) => row.role)
    .sort((a, b) => ROLE_PRIORITY.indexOf(a) - ROLE_PRIORITY.indexOf(b))
}

/** users.role 向后兼容镜像取值:最高优先级角色(admin>teacher>learner)的旧名(learner→student)。 */
export function mirrorRoleOf(roles) {
  if (roles.includes('admin')) return 'admin'
  if (roles.includes('teacher')) return 'teacher'
  return 'student'
}

export function publicUser(db, row) {
  return { id: row.id, username: row.username, displayName: row.display_name, roles: rolesOf(db, row.id) }
}

/** 从 Cookie 解析当前登录用户;未登录返回 null。 */
export function currentUser(db, req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
  const userId = findSessionUser(db, token)
  if (!userId) return null
  const row = db.prepare('SELECT * FROM users WHERE id = ? AND status = ?').get(userId, 'active')
  return row ? { row, token } : null
}

/** 必须登录;未登录抛 401 由 app 统一返回。 */
export function requireUser(db, req) {
  const session = currentUser(db, req)
  if (!session) {
    const error = new Error('未登录')
    error.status = 401
    throw error
  }
  const expectedUser = req.headers['x-tingxian-expected-user']
  if (expectedUser && expectedUser !== session.row.username) {
    const error = new Error('登录账号已变化，请切回原账号后重试。')
    error.status = 401
    throw error
  }
  return session
}

/** 必须拥有指定角色之一(如 teacher/admin),查 user_roles;否则 403。 */
export function requireRole(db, req, roles) {
  const session = requireUser(db, req)
  const userRoles = rolesOf(db, session.row.id)
  if (!roles.some((role) => userRoles.includes(role))) {
    const error = new Error('没有权限执行这个操作')
    error.status = 403
    throw error
  }
  return session
}

/* P4c:敏感操作 5 分钟重认证窗口(规格 §4.5 第 4 条)。 */
export const REAUTH_WINDOW_MS = 5 * 60_000

/**
 * 当前会话是否在重认证窗口内:查 auth_sessions.reauthenticated_at。
 * 会话行不可见(被吊销等)时一律视为未复验。
 */
export function hasRecentReauth(db, token, windowMs = REAUTH_WINDOW_MS) {
  if (!token) return false
  const row = db.prepare('SELECT reauthenticated_at FROM auth_sessions WHERE token_hash = ?').get(tokenHash(token))
  if (!row?.reauthenticated_at) return false
  const at = Date.parse(row.reauthenticated_at)
  return Number.isFinite(at) && at >= Date.now() - windowMs
}

/** 敏感管理操作统一守卫:不在重认证窗口内一律 403 reauth-required(前端据此弹密码复验框)。 */
export function requireRecentReauth(db, session, res, headers = {}) {
  if (hasRecentReauth(db, session.token)) return true
  sendJson(res, 403, { error: '这个操作需要重新验证密码', code: 'reauth-required' }, headers)
  return false
}
