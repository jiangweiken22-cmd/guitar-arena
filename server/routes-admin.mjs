/**
 * 14.7 管理员端点。所有操作写审计日志(规格 12/P10:操作全部进入审计日志)。
 * 停用/删除/恢复/重置密码全部幂等且事务化;管理员不能停用或删除自己。
 */

import crypto from 'node:crypto'
import { hashPassword } from './auth.mjs'
import { ConfigValidationError, getEffectiveValue } from './config-center.mjs'
import { nowIso } from './db.mjs'
import { getGenerationLimits, updateGenerationLimits } from './generation.mjs'
import { mirrorRoleOf, readJson, requireRecentReauth, requireRole, rolesOf, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'

export function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

/**
 * 审计结果口径:审计只在操作完成后落库,失败以独立动作记录——
 * 动作名以 -failed 结尾(如 comic.script-failed)或 teacher.authz-denied(越权尝试)。
 * 列表端点按同一规则推导每行 result,并支持 result=succeeded|failed 过滤。
 */
export function auditResultOf(action) {
  return action.endsWith('-failed') || action === 'teacher.authz-denied' ? 'failed' : 'succeeded'
}
const AUDIT_FAILED_SQL = "(l.action LIKE '%-failed' OR l.action = 'teacher.authz-denied')"

const USERNAME_RE = /^[a-zA-Z0-9_-]{2,32}$/
const VALID_ROLES = ['learner', 'teacher', 'admin']

function handleUsers(db, req, res) {
  requireRole(db, req, ['admin'])
  const rows = db.prepare(`
    SELECT u.id, u.username, u.display_name AS displayName, u.role, u.status, u.created_at AS createdAt,
      (SELECT COALESCE(SUM(amount), 0) FROM point_ledger WHERE user_id = u.id) AS points,
      (SELECT COALESCE(SUM(seconds), 0) FROM practice_sessions WHERE user_id = u.id) AS totalSeconds
    FROM users u ORDER BY u.created_at ASC`).all()
  for (const row of rows) row.roles = rolesOf(db, row.id)
  sendJson(res, 200, { users: rows })
}

function adminUserView(db, row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    status: row.status,
    createdAt: row.created_at,
    roles: rolesOf(db, row.id),
  }
}

/**
 * 新建账号(原型「账号管理」右上入口):管理员直接指定用户名/密码/角色/显示名。
 * 管理员创建的账号视为已审核(status=active,与注册审核流的批准结果一致);
 * 角色必须全部合法且至少一个;含 learner 时按注册口径补建学员档案(每日目标读配置中心)。
 * 幂等(Idempotency-Key + 请求体指纹);写审计 admin.user-create。
 * 六默认角色候选不在此处物化——与注册失败兜底一致,首次读取角色接口时懒种子。
 */
async function handleCreateUser(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const username = String(body.username ?? '').trim()
  const password = String(body.password ?? '')
  const displayName = String(body.displayName ?? '').trim() || username
  const roles = [...new Set(Array.isArray(body.roles) ? body.roles.map((role) => String(role)) : [])]
  if (!USERNAME_RE.test(username)) return sendJson(res, 400, { error: '用户名需为 2-32 位字母、数字、下划线或短横线' })
  if (password.length < 6) return sendJson(res, 400, { error: '密码至少 6 位' })
  if (displayName.length > 32) return sendJson(res, 400, { error: '显示名最长 32 字' })
  if (roles.length === 0 || roles.some((role) => !VALID_ROLES.includes(role))) {
    return sendJson(res, 400, { error: '角色至少一个,且只能是 learner/teacher/admin' })
  }
  if (roles.includes('admin') && !requireRecentReauth(db, session, res)) return

  /* 重名检查放进幂等块:同键重放应返回首次结果而不是被新增的行绊成 409 */
  const result = runIdempotent(db, session.row.id, key, () => {
    if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
      return { status: 409, body: { error: '用户名已被使用' } }
    }
    const now = nowIso()
    const id = crypto.randomUUID()
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, username, hashPassword(password), displayName, mirrorRoleOf(roles), 'active', now, now)
    for (const role of roles) db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
    if (roles.includes('learner')) {
      db.prepare('INSERT INTO learner_profiles(user_id, daily_goal_minutes, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, NULL, ?, ?)')
        .run(id, getEffectiveValue(db, 'basic.defaultDailyGoalMinutes'), 'Asia/Shanghai', now, now)
    }
    writeAudit(db, session.row.id, 'admin.user-create', id, { username, roles })
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
    return { status: 201, body: { user: adminUserView(db, row) } }
  }, body)
  sendJson(res, result.status, result.body)
}

/**
 * 批量停用/启用(原型表格勾选列配套):一次提交多个账号,逐账号结算。
 * 与单条 PATCH status 同口径:停用即吊销会话;不能停用自己(self 记入 skipped,不 409 整批);
 * 已是目标状态的账号记 unchanged。逐账号写与单条相同的 admin.user-status:<status> 审计(payload 带 batch)。
 */
async function handleBatchUserStatus(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const status = String(body.status ?? '')
  if (!['active', 'disabled'].includes(status)) return sendJson(res, 400, { error: '批量操作只支持 active/disabled' })
  const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [])]
  if (ids.length === 0 || ids.length > 100) return sendJson(res, 400, { error: 'ids 需为 1-100 个账号 id' })
  const targets = ids.map((id) => db.prepare('SELECT id FROM users WHERE id = ?').get(id)).filter(Boolean)
  const hasAdminTarget = targets.some((target) => rolesOf(db, target.id).includes('admin'))
  const hasNonAdminTarget = targets.some((target) => !rolesOf(db, target.id).includes('admin'))
  if (status !== 'active' && hasAdminTarget && !hasNonAdminTarget
    && !requireRecentReauth(db, session, res)) return

  const result = runIdempotent(db, session.row.id, key, () => {
    const results = []
    const skipped = []
    const now = nowIso()
    for (const id of ids) {
      const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
      if (!target) { skipped.push({ id, reason: '账号不存在' }); continue }
      if (target.id === session.row.id && status !== 'active') { skipped.push({ id, username: target.username, reason: '不能停用自己' }); continue }
      /* 待审核走批准/拒绝、已删除走恢复,各有专用端点与审计动作,批量只做 active⇄disabled */
      if (target.status === 'pending') { skipped.push({ id, username: target.username, reason: '待审核账号请单独批准或拒绝' }); continue }
      if (target.status === 'deleted') { skipped.push({ id, username: target.username, reason: '已删除账号请单独恢复' }); continue }
      if (target.status === status) { results.push({ id, username: target.username, status, unchanged: true }); continue }
      if (status !== 'active' && rolesOf(db, target.id).includes('admin')) {
        const adminCount = db.prepare("SELECT COUNT(DISTINCT ur.user_id) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role = 'admin' AND u.status = 'active'").get().n
        if (adminCount <= 1) { skipped.push({ id, username: target.username, reason: '至少需要保留一名管理员' }); continue }
      }
      db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(status, now, target.id)
      if (status !== 'active') db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(target.id)
      writeAudit(db, session.row.id, `admin.user-status:${status}`, target.id, { from: target.status, batch: true })
      results.push({ id, username: target.username, status, unchanged: false })
    }
    return { status: 200, body: { results, skipped } }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 授予/撤回角色(规格 P1:后台角色修改必须写审计)。grant/revoke 本身幂等,不强制 Idempotency-Key。 */
async function handleSetUserRole(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const role = String(body.role ?? '')
  const action = String(body.action ?? '')
  if (!VALID_ROLES.includes(role)) return sendJson(res, 400, { error: '角色应为 learner/teacher/admin' })
  if (!['grant', 'revoke'].includes(action)) return sendJson(res, 400, { error: '操作应为 grant/revoke' })
  /* P4c:admin 角色的授予/撤回是敏感操作,需 5 分钟重认证窗口 */
  if (role === 'admin' && !requireRecentReauth(db, session, res)) return
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })

  db.exec('BEGIN IMMEDIATE')
  try {
    const hasRole = db.prepare('SELECT 1 FROM user_roles WHERE user_id = ? AND role = ?').get(target.id, role)
    if (action === 'revoke' && hasRole && rolesOf(db, target.id).length === 1) {
      db.exec('ROLLBACK')
      return sendJson(res, 409, { error: '每个账号至少需要保留一个角色' })
    }
    if (action === 'revoke' && role === 'admin' && hasRole) {
      const adminCount = db.prepare("SELECT COUNT(DISTINCT ur.user_id) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role = 'admin' AND u.status = 'active'").get().n
      const activeTarget = db.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(target.id)
      if (adminCount - Number(!!activeTarget) <= 0) {
        db.exec('ROLLBACK')
        return sendJson(res, 409, { error: '至少需要保留一名管理员' })
      }
    }
    if (action === 'grant') {
      db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)').run(target.id, role)
      if (role === 'learner') {
        db.prepare('INSERT OR IGNORE INTO learner_profiles(user_id, daily_goal_minutes, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, NULL, ?, ?)')
          .run(target.id, getEffectiveValue(db, 'basic.defaultDailyGoalMinutes'), 'Asia/Shanghai', nowIso(), nowIso())
      }
    } else if (hasRole) {
      db.prepare('DELETE FROM user_roles WHERE user_id = ? AND role = ?').run(target.id, role)
    }
    // 同步 users.role 向后兼容镜像(剩余最高优先级角色;无角色时保持原值)
    const remaining = rolesOf(db, target.id)
    if (remaining.length > 0) {
      db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(mirrorRoleOf(remaining), nowIso(), target.id)
    }
    writeAudit(db, session.row.id, `admin.role-${action}`, target.id, { role })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  sendJson(res, 200, { user: { id: target.id, username: target.username, roles: rolesOf(db, target.id) } })
}

async function handlePatchUserStatus(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const status = String(body.status ?? '')
  if (!['active', 'disabled', 'deleted'].includes(status)) return sendJson(res, 400, { error: '状态应为 active/disabled/deleted' })
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  if (target.id === session.row.id && status !== 'active') return sendJson(res, 409, { error: '不能停用或删除自己的账号' })
  const removingAdmin = status !== 'active' && rolesOf(db, target.id).includes('admin')
  if (removingAdmin && !requireRecentReauth(db, session, res)) return

  const result = runIdempotent(db, session.row.id, key, () => {
    if (removingAdmin) {
      const adminCount = db.prepare("SELECT COUNT(DISTINCT ur.user_id) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role = 'admin' AND u.status = 'active'").get().n
      if (adminCount - Number(target.status === 'active') <= 0) return { status: 409, body: { error: '至少需要保留一名管理员' } }
    }
    db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), target.id)
    if (status !== 'active') db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(target.id)
    writeAudit(db, session.row.id, `admin.user-status:${status}`, target.id, { from: target.status })
    return { status: 200, body: { user: { id: target.id, username: target.username, status } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 注册审核:pending → active,创建注册时已经准备好的学员档案与默认角色保持不变。 */
async function handleApproveUser(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  if (target.status === 'active') return sendJson(res, 200, { user: { id: target.id, username: target.username, status: 'active' }, alreadyApproved: true })
  if (target.status !== 'pending') return sendJson(res, 409, { error: '只有待审核账号可以批准' })
  const result = runIdempotent(db, session.row.id, key, () => {
    const now = nowIso()
    db.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ? AND status = 'pending'").run(now, target.id)
    writeAudit(db, session.row.id, 'admin.registration-approve', target.id, { from: 'pending' })
    return { status: 200, body: { user: { id: target.id, username: target.username, status: 'active' }, alreadyApproved: false } }
  })
  sendJson(res, result.status, result.body)
}

/** 注册审核拒绝:pending → disabled,保留账号资料以便管理员后续恢复或删除。 */
async function handleRejectUser(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  if (rolesOf(db, target.id).includes('admin') && !requireRecentReauth(db, session, res)) return
  if (target.status === 'disabled') return sendJson(res, 200, { user: { id: target.id, username: target.username, status: 'disabled' }, alreadyRejected: true })
  if (target.status !== 'pending') return sendJson(res, 409, { error: '只有待审核账号可以拒绝' })
  const result = runIdempotent(db, session.row.id, key, () => {
    const now = nowIso()
    db.prepare("UPDATE users SET status = 'disabled', updated_at = ? WHERE id = ? AND status = 'pending'").run(now, target.id)
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(target.id)
    writeAudit(db, session.row.id, 'admin.registration-reject', target.id, { from: 'pending', to: 'disabled' })
    return { status: 200, body: { user: { id: target.id, username: target.username, status: 'disabled' }, alreadyRejected: false } }
  })
  sendJson(res, result.status, result.body)
}

async function handleResetPassword(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  /* P4c:重置他人密码是敏感操作,需 5 分钟重认证窗口 */
  if (!requireRecentReauth(db, session, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const newPassword = String(body.newPassword ?? '')
  if (newPassword.length < 6) return sendJson(res, 400, { error: '新密码至少 6 位' })
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(newPassword), nowIso(), target.id)
    db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(target.id)
    writeAudit(db, session.row.id, 'admin.reset-password', target.id, {})
    return { status: 200, body: { ok: true } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleRestoreUser(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  if (target.status !== 'deleted') return sendJson(res, 409, { error: '只有已删除的账号需要恢复' })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?").run(nowIso(), target.id)
    writeAudit(db, session.row.id, 'admin.user-restore', target.id, {})
    return { status: 200, body: { user: { id: target.id, username: target.username, status: 'active' } } }
  })
  sendJson(res, result.status, result.body)
}

/**
 * 素材任务列表(P10):支持 ?userId=&status=&kind= 过滤,默认 LIMIT 200;
 * 字段补齐 model(provider/model_version,缺省取最近一次 Kimi 调用的 model)、
 * token 用量(kimi_calls 按 asset_id 汇总)与耗时(startedAt/finishedAt/durationMs)。
 */
function handleAssetTasks(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const conditions = []
  const values = []
  const userId = url.searchParams.get('userId')
  const status = url.searchParams.get('status')
  const kind = url.searchParams.get('kind')
  if (userId) { conditions.push('a.user_id = ?'); values.push(userId) }
  if (status) { conditions.push('a.status = ?'); values.push(status) }
  if (kind) { conditions.push('a.kind = ?'); values.push(kind) }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = db.prepare(`
    SELECT a.id, a.user_id AS userId, u.username, a.kind, a.variant, a.status,
      a.retry_count AS retryCount, a.error_code AS errorCode, a.error_message AS errorMessage,
      a.provider,
      COALESCE(a.model_version, (SELECT kc.model FROM kimi_calls kc WHERE kc.asset_id = a.id ORDER BY kc.created_at DESC LIMIT 1)) AS model,
      (SELECT SUM(kc.prompt_tokens) FROM kimi_calls kc WHERE kc.asset_id = a.id) AS promptTokens,
      (SELECT SUM(kc.completion_tokens) FROM kimi_calls kc WHERE kc.asset_id = a.id) AS completionTokens,
      (SELECT SUM(kc.total_tokens) FROM kimi_calls kc WHERE kc.asset_id = a.id) AS tokens,
      a.started_at AS startedAt, a.finished_at AS finishedAt,
      a.created_at AS createdAt, a.updated_at AS updatedAt
    FROM generated_assets a JOIN users u ON u.id = a.user_id
    ${where}
    ORDER BY a.updated_at DESC LIMIT 200`).all(...values)
  for (const row of rows) {
    row.durationMs = row.startedAt && row.finishedAt ? Date.parse(row.finishedAt) - Date.parse(row.startedAt) : null
  }
  sendJson(res, 200, { tasks: rows })
}

async function handleRetryAssetTask(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '素材任务不存在' })
  if (row.status !== 'failed') return sendJson(res, 409, { error: '只有失败的素材任务需要重试' })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare("UPDATE generated_assets SET status = 'pending', retry_count = retry_count + 1, error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ?")
      .run(nowIso(), row.id)
    writeAudit(db, session.row.id, 'admin.asset-retry', row.user_id, { assetId: row.id, kind: row.kind, variant: row.variant })
    return { status: 200, body: { task: { id: row.id, status: 'pending', retryCount: row.retry_count + 1 } } }
  })
  sendJson(res, result.status, result.body)
}

function handleAuditLogs(db, req, res, url) {
  requireRole(db, req, ['admin'])
  /* P5c-3:服务端分页 + 动作过滤(规格 §4.4 审计可查);
     无参数时等价于旧行为的前 50 条,total 如实返回总数。
     四维筛选(原型 管理审计):from/to(ISO 日期,纯日期按 UTC 整天计)/actorId(精确)/
     action(精确,区别于 q 的子串匹配)/result(succeeded|failed,口径见 auditResultOf)。 */
  const q = String(url.searchParams.get('q') ?? '').trim()
  const page = Math.max(1, Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get('pageSize') ?? '50', 10) || 50))
  const action = String(url.searchParams.get('action') ?? '').trim()
  const actorId = String(url.searchParams.get('actorId') ?? '').trim()
  const result = String(url.searchParams.get('result') ?? '').trim()
  if (result && result !== 'succeeded' && result !== 'failed') {
    return sendJson(res, 400, { error: 'result 只支持 succeeded 或 failed' })
  }
  /* 纯日期(YYYY-MM-DD)按 UTC 整天对齐:from 取当日 00:00,to 取当日 23:59:59.999(闭区间)。 */
  const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
  const fromRaw = String(url.searchParams.get('from') ?? '').trim()
  const toRaw = String(url.searchParams.get('to') ?? '').trim()
  let from = null
  let to = null
  if (fromRaw) {
    const parsed = Date.parse(fromRaw)
    if (Number.isNaN(parsed)) return sendJson(res, 400, { error: 'from 需为合法 ISO 日期(如 2026-09-01)' })
    from = new Date(parsed).toISOString()
  }
  if (toRaw) {
    const parsed = Date.parse(toRaw)
    if (Number.isNaN(parsed)) return sendJson(res, 400, { error: 'to 需为合法 ISO 日期(如 2026-09-30)' })
    to = DATE_ONLY_RE.test(toRaw) ? new Date(parsed + 86_399_999).toISOString() : new Date(parsed).toISOString()
  }
  const conditions = []
  const values = []
  if (q) { conditions.push('l.action LIKE ?'); values.push(`%${q}%`) }
  if (action) { conditions.push('l.action = ?'); values.push(action) }
  if (actorId) { conditions.push('l.actor_user_id = ?'); values.push(actorId) }
  if (from) { conditions.push('l.created_at >= ?'); values.push(from) }
  if (to) { conditions.push('l.created_at <= ?'); values.push(to) }
  if (result === 'failed') conditions.push(AUDIT_FAILED_SQL)
  if (result === 'succeeded') conditions.push(`NOT ${AUDIT_FAILED_SQL}`)
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_logs l ${where}`).get(...values).n
  /* P0c:created_at 精度到毫秒,同毫秒多行顺序不稳定(曾现偶发测试失败)——加 id 决胜 */
  const rows = db.prepare(`
    SELECT l.id, l.action, l.target_user_id AS targetUserId, l.payload_json AS payloadJson, l.created_at AS createdAt,
      actor.username AS actorUsername, actor.display_name AS actorDisplayName
    FROM audit_logs l JOIN users actor ON actor.id = l.actor_user_id
    ${where}
    ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`).all(...values, pageSize, (page - 1) * pageSize)
  for (const row of rows) row.result = auditResultOf(row.action)
  /* 操作者候选(不受当前筛选影响,供筛选行下拉;显示名优先) */
  const actors = db.prepare(`
    SELECT actor.id, actor.username, actor.display_name AS displayName
    FROM audit_logs l JOIN users actor ON actor.id = l.actor_user_id
    GROUP BY actor.id ORDER BY actor.username ASC`).all()
  sendJson(res, 200, { logs: rows, total, page, pageSize, actors })
}

/* ── P9 师生关系管理:分配/撤回/历史,全部写审计;分配与撤回天然幂等,不强制 Idempotency-Key ── */

function findUserWithRole(db, id, role) {
  if (!id) return null
  return db.prepare('SELECT u.* FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = ? WHERE u.id = ?').get(role, id) ?? null
}

function relationView(db, row) {
  const teacher = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(row.teacher_id)
  const student = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(row.student_id)
  return {
    teacherId: row.teacher_id,
    studentId: row.student_id,
    teacherUsername: teacher?.username ?? null,
    studentUsername: student?.username ?? null,
    status: row.status,
    assignedAt: row.assigned_at,
    revokedAt: row.revoked_at ?? null,
  }
}

/** 分配师生(幂等):已 active 返回现状;曾撤回的重激活(assigned_at 更新、revoked_at=NULL)。双方角色必须匹配。 */
async function handleAssignTeacherStudent(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const teacherId = String(body.teacherId ?? '')
  const studentId = String(body.studentId ?? '')
  const teacher = findUserWithRole(db, teacherId, 'teacher')
  const student = findUserWithRole(db, studentId, 'learner')
  if (!teacher) return sendJson(res, 400, { error: 'teacherId 对应的账号不存在或没有 teacher 角色' })
  if (!student) return sendJson(res, 400, { error: 'studentId 对应的账号不存在或没有 learner 角色' })
  if (teacher.id === student.id) return sendJson(res, 400, { error: '老师和学员不能是同一个账号' })

  let outcome
  db.exec('BEGIN')
  try {
    const existing = db.prepare('SELECT * FROM teacher_students WHERE teacher_id = ? AND student_id = ?').get(teacher.id, student.id)
    if (existing && existing.status === 'active' && !existing.revoked_at) {
      outcome = { relation: existing, alreadyActive: true }
    } else if (existing) {
      db.prepare("UPDATE teacher_students SET status = 'active', assigned_at = ?, revoked_at = NULL WHERE teacher_id = ? AND student_id = ?")
        .run(nowIso(), teacher.id, student.id)
      outcome = { relation: db.prepare('SELECT * FROM teacher_students WHERE teacher_id = ? AND student_id = ?').get(teacher.id, student.id), reactivated: true }
    } else {
      db.prepare("INSERT INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
        .run(teacher.id, student.id, nowIso())
      outcome = { relation: db.prepare('SELECT * FROM teacher_students WHERE teacher_id = ? AND student_id = ?').get(teacher.id, student.id) }
    }
    writeAudit(db, session.row.id, 'admin.teacher-student-assign', student.id, {
      teacherId: teacher.id,
      alreadyActive: !!outcome.alreadyActive,
      reactivated: !!outcome.reactivated,
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  sendJson(res, outcome.alreadyActive ? 200 : 201, {
    relation: relationView(db, outcome.relation),
    alreadyActive: !!outcome.alreadyActive,
    reactivated: !!outcome.reactivated,
  })
}

/** 撤回师生(幂等):写 revoked_at + status='revoked';已撤回返回现状;撤回后老师端授权立即失效。 */
async function handleRevokeTeacherStudent(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const existing = db.prepare('SELECT * FROM teacher_students WHERE teacher_id = ? AND student_id = ?').get(params.teacherId, params.studentId)
  if (!existing) return sendJson(res, 404, { error: '师生关系不存在' })
  if (existing.status === 'revoked' || existing.revoked_at) {
    return sendJson(res, 200, { relation: relationView(db, existing), alreadyRevoked: true })
  }

  const now = nowIso()
  db.exec('BEGIN')
  try {
    db.prepare("UPDATE teacher_students SET status = 'revoked', revoked_at = ? WHERE teacher_id = ? AND student_id = ?")
      .run(now, params.teacherId, params.studentId)
    writeAudit(db, session.row.id, 'admin.teacher-student-revoke', params.studentId, { teacherId: params.teacherId })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  const relation = db.prepare('SELECT * FROM teacher_students WHERE teacher_id = ? AND student_id = ?').get(params.teacherId, params.studentId)
  sendJson(res, 200, { relation: relationView(db, relation), alreadyRevoked: false })
}

/** 关系列表(含已撤回历史);可选 ?teacherId= 过滤。 */
function handleTeacherStudentList(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const teacherId = url.searchParams.get('teacherId')
  const rows = teacherId
    ? db.prepare('SELECT * FROM teacher_students WHERE teacher_id = ? ORDER BY assigned_at DESC').all(teacherId)
    : db.prepare('SELECT * FROM teacher_students ORDER BY assigned_at DESC LIMIT 500').all()
  sendJson(res, 200, { relations: rows.map((row) => relationView(db, row)) })
}

/* ── P7 生成额度:管理员查看/调整,全部写审计 ── */

const LIMIT_FIELDS = ['dailyMaxTasks', 'monthlyTokenBudget', 'perTaskMaxTokens', 'concurrency', 'maxRetries']

function handleGetGenerationLimits(db, req, res) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, { limits: getGenerationLimits(db) })
}

async function handlePutGenerationLimits(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const patch = {}
  for (const field of LIMIT_FIELDS) {
    if (body[field] === undefined) continue
    const value = Number(body[field])
    if (!Number.isInteger(value) || value < 1 || value > 1_000_000_000) {
      return sendJson(res, 400, { error: `${field} 应为 1 到 10 亿之间的整数` })
    }
    patch[field] = value
  }
  if (Object.keys(patch).length === 0) return sendJson(res, 400, { error: '没有需要更新的额度字段' })
  /* P3:底层走配置中心发布;范围校验失败按 400 返回首个错误文案(不再写库) */
  let limits
  try {
    limits = updateGenerationLimits(db, patch, session.row.id)
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      return sendJson(res, 400, { error: Object.values(error.errors)[0] ?? '额度校验未通过' })
    }
    throw error
  }
  writeAudit(db, session.row.id, 'admin.generation-limits', null, patch)
  sendJson(res, 200, { limits })
}

export const adminRoutes = [
  { method: 'GET', path: '/api/v1/admin/users', handler: handleUsers },
  { method: 'POST', path: '/api/v1/admin/users', handler: handleCreateUser },
  /* 字面路由先于 :id,避免 batch-status 被当账号 id */
  { method: 'POST', path: '/api/v1/admin/users/batch-status', handler: handleBatchUserStatus },
  { method: 'POST', path: '/api/v1/admin/users/:id/approve', handler: handleApproveUser },
  { method: 'POST', path: '/api/v1/admin/users/:id/reject', handler: handleRejectUser },
  { method: 'POST', path: '/api/v1/admin/users/:id/roles', handler: handleSetUserRole },
  { method: 'PATCH', path: '/api/v1/admin/users/:id/status', handler: handlePatchUserStatus },
  { method: 'POST', path: '/api/v1/admin/users/:id/reset-password', handler: handleResetPassword },
  { method: 'POST', path: '/api/v1/admin/users/:id/restore', handler: handleRestoreUser },
  { method: 'POST', path: '/api/v1/admin/teacher-students', handler: handleAssignTeacherStudent },
  { method: 'GET', path: '/api/v1/admin/teacher-students', handler: handleTeacherStudentList },
  { method: 'POST', path: '/api/v1/admin/teacher-students/:teacherId/:studentId/revoke', handler: handleRevokeTeacherStudent },
  { method: 'GET', path: '/api/v1/admin/assets/tasks', handler: handleAssetTasks },
  { method: 'POST', path: '/api/v1/admin/assets/tasks/:id/retry', handler: handleRetryAssetTask },
  { method: 'GET', path: '/api/v1/admin/audit-logs', handler: handleAuditLogs },
  { method: 'GET', path: '/api/v1/admin/generation-limits', handler: handleGetGenerationLimits },
  { method: 'PUT', path: '/api/v1/admin/generation-limits', handler: handlePutGenerationLimits },
]
