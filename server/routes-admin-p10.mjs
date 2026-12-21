/**
 * P10 管理后台补全端点(计划「P10:管理后台」):
 * - 会话管理:列出/撤销用户登录会话(撤销自己的当前会话允许,但审计标 self);
 * - 素材任务:取消(仅 queued/pending/running 可取消,'generating' 为兼容别名);
 * - 奖励和积分:积分流水/宝箱/购买/兑换只读视图 + 兑换状态机/退款/补偿积分/库存;
 * - 审计和系统:健康状态、Kimi 调用记录、备份/恢复(恢复需 confirm:'RESTORE',先自动安全快照);
 * - 练习周期:archive-cycle 打包快照并清空当期(替代「清空进度」),restore-cycle 30 天内恢复;
 * - Kimi Key 管理员配置:AES-256-GCM 加密存 admin_config,env 优先;Key 永不落日志/响应明文/审计。
 *
 * 纪律:全部 requireRole admin + 写审计;mutation 一律 requireIdempotencyKey + runIdempotent(带请求体指纹);
 * 列表默认 LIMIT 200,按 url.searchParams 过滤。
 */

import crypto from 'node:crypto'
import { createReadStream, existsSync, readdirSync, realpathSync, statSync, statfsSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { KIMI_API_KEY_CONFIG, deleteConfigValue, readConfigValue, resolveConfigSecret, writeConfigValue } from './admin-config.mjs'
import { tokenHash } from './auth.mjs'
import { backupDatabaseHandle, verifyBackup } from './backup.mjs'
import { giftById, itemById } from './catalog.mjs'
import {
  ConfigRevisionConflict, ConfigValidationError, getConfigRevision, getConfigView, getEffectiveValue, getSecretValue, publishConfigChanges,
} from './config-center.mjs'
import { nowIso } from './db.mjs'
import { resolveMediaDir } from './generation.mjs'
import { readJson, requireRecentReauth, requireRole, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { voicePackStorageReadiness } from './minimax-speech.mjs'
import { writeAudit } from './routes-admin.mjs'
import { sweepExpiredVideos } from './video-retention.mjs'

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`
}

function totalPoints(db, userId) {
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
}

/* ── 会话管理 ── */

/** 会话脱敏视图:id 只露末四位;current 标记是否为调用者自己的当前会话。 */
function sessionView(row, currentHash) {
  return {
    id: `…${row.token_hash.slice(-4)}`,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    current: row.token_hash === currentHash,
  }
}

function handleListSessions(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  const currentHash = tokenHash(session.token)
  const rows = db.prepare('SELECT token_hash, created_at, expires_at FROM auth_sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, token_hash DESC LIMIT 200')
    .all(target.id, nowIso())
  sendJson(res, 200, { sessions: rows.map((row) => sessionView(row, currentHash)) })
}

/** 撤销会话:body.sessionId 支持完整哈希或末 4 位后缀;缺省=该用户全部会话。撤销自己的当前会话允许,审计标 self。 */
async function handleRevokeSessions(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  const sessionId = body.sessionId !== undefined && body.sessionId !== null ? String(body.sessionId).trim() : ''
  const currentHash = tokenHash(session.token)

  // 会话定位放进幂等事务内:重放直接返回首次结果,不会被「已删除」干扰
  const result = runIdempotent(db, session.row.id, key, () => {
    let targets = db.prepare('SELECT token_hash FROM auth_sessions WHERE user_id = ?').all(target.id)
    if (sessionId) {
      targets = targets.filter((row) => row.token_hash === sessionId || row.token_hash.endsWith(sessionId))
      if (targets.length === 0) return { status: 404, body: { error: '会话不存在' } }
      if (targets.length > 1) return { status: 409, body: { error: '会话标识不唯一，请使用完整 ID' } }
    }
    if (targets.length === 0) return { status: 200, body: { revoked: 0, self: false } }
    const self = targets.some((row) => row.token_hash === currentHash)
    const del = db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?')
    for (const row of targets) del.run(row.token_hash)
    writeAudit(db, session.row.id, 'admin.sessions-revoke', target.id, { count: targets.length, self, sessionId: sessionId || null })
    return { status: 200, body: { revoked: targets.length, self } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 素材任务:取消 ── */

/** 可取消状态(generation.mjs 状态机的运行态叫 'running';'generating' 仅作兼容别名)。 */
const CANCELLABLE_STATUSES = ['queued', 'pending', 'running', 'generating']

async function handleCancelAssetTask(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const exists = db.prepare('SELECT 1 FROM generated_assets WHERE id = ?').get(params.id)
  if (!exists) return sendJson(res, 404, { error: '素材任务不存在' })
  // 状态判断放进幂等事务内:重放直接返回首次结果
  const result = runIdempotent(db, session.row.id, key, () => {
    const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(params.id)
    if (!CANCELLABLE_STATUSES.includes(row.status)) {
      return { status: 409, body: { error: `当前状态(${row.status})不能取消，只有排队中/生成中的任务可以取消` } }
    }
    const now = nowIso()
    db.prepare("UPDATE generated_assets SET status = 'cancelled', finished_at = COALESCE(finished_at, ?), updated_at = ? WHERE id = ?")
      .run(now, now, row.id)
    writeAudit(db, session.row.id, 'admin.asset-cancel', row.user_id, { assetId: row.id, kind: row.kind, variant: row.variant, from: row.status })
    return { status: 200, body: { task: { id: row.id, status: 'cancelled' } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 奖励和积分:只读视图 ── */

function handleRewardsLedger(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const userId = url.searchParams.get('userId')
  const rows = userId
    ? db.prepare(`SELECT l.id, l.user_id AS userId, u.username, l.type, l.amount, l.reference_id AS referenceId, l.created_at AS createdAt
        FROM point_ledger l JOIN users u ON u.id = l.user_id WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 200`).all(userId)
    : db.prepare(`SELECT l.id, l.user_id AS userId, u.username, l.type, l.amount, l.reference_id AS referenceId, l.created_at AS createdAt
        FROM point_ledger l JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 200`).all()
  sendJson(res, 200, { entries: rows })
}

function handleRewardsChests(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const userId = url.searchParams.get('userId')
  const baseSql = `SELECT c.id, c.user_id AS userId, u.username, c.date, c.status, c.reward_json AS rewardJson, c.created_at AS createdAt, c.opened_at AS openedAt
    FROM chest_entitlements c JOIN users u ON u.id = c.user_id`
  const rows = (userId
    ? db.prepare(`${baseSql} WHERE c.user_id = ? ORDER BY c.date DESC LIMIT 200`).all(userId)
    : db.prepare(`${baseSql} ORDER BY c.date DESC LIMIT 200`).all())
    .map((row) => ({ ...row, reward: row.rewardJson ? JSON.parse(row.rewardJson) : null, rewardJson: undefined }))
  sendJson(res, 200, { chests: rows })
}

/** 商城购买没有独立表,购买记录即 point_ledger 里 type='purchase' 的负数流水(reference 'purchase:<itemId>:<uuid>')。 */
function handleRewardsPurchases(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const userId = url.searchParams.get('userId')
  const baseSql = `SELECT l.id, l.user_id AS userId, u.username, l.amount, l.reference_id AS referenceId, l.created_at AS createdAt
    FROM point_ledger l JOIN users u ON u.id = l.user_id WHERE l.type = 'purchase'`
  const rows = (userId
    ? db.prepare(`${baseSql} AND l.user_id = ? ORDER BY l.created_at DESC LIMIT 200`).all(userId)
    : db.prepare(`${baseSql} ORDER BY l.created_at DESC LIMIT 200`).all())
    .map((row) => {
      const itemId = row.referenceId.split(':')[1] ?? null
      return { id: row.id, userId: row.userId, username: row.username, itemId, name: itemById(itemId)?.name ?? null, points: -row.amount, referenceId: row.referenceId, createdAt: row.createdAt }
    })
  sendJson(res, 200, { purchases: rows })
}

function handleRewardsRedemptions(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const conditions = []
  const values = []
  const userId = url.searchParams.get('userId')
  const status = url.searchParams.get('status')
  if (userId) { conditions.push('r.user_id = ?'); values.push(userId) }
  if (status) { conditions.push('r.status = ?'); values.push(status) }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = db.prepare(`
    SELECT r.id, r.user_id AS userId, u.username, r.item_id AS itemId, r.item_name AS itemName, r.points, r.status, r.created_at AS createdAt, r.updated_at AS updatedAt
    FROM redemptions r JOIN users u ON u.id = r.user_id ${where} ORDER BY r.created_at DESC LIMIT 200`).all(...values)
  /* P5b:优先兑换时冻结的名称快照,目录改名不改写历史(规格 §3.3) */
  for (const row of rows) row.name = row.itemName ?? giftById(row.itemId)?.name ?? itemById(row.itemId)?.name ?? null
  sendJson(res, 200, { redemptions: rows })
}

function handleRewardsInventory(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const userId = url.searchParams.get('userId')
  if (!userId) return sendJson(res, 400, { error: '缺少 userId 参数' })
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(userId)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })
  const rows = db.prepare('SELECT item_id AS itemId, acquired_at AS acquiredAt FROM inventory WHERE user_id = ? ORDER BY acquired_at DESC LIMIT 200').all(userId)
  for (const row of rows) row.name = itemById(row.itemId)?.name ?? giftById(row.itemId)?.name ?? null
  sendJson(res, 200, { items: rows })
}

/* ── 奖励和积分:兑换状态机 / 退款 / 补偿 ── */

const REDEMPTION_STATUSES = ['pending', 'approved', 'fulfilled', 'cancelled', 'refunded']

/** 兑换状态机(规格 P10):refunded 不允许经普通迁移达成,只能走 refund 动作。 */
const REDEMPTION_TRANSITIONS = {
  pending: ['approved', 'cancelled'],
  approved: ['fulfilled', 'cancelled'],
  fulfilled: [],
  cancelled: [],
  refunded: [],
}

/** 可退款来源状态:pending/approved 扣了积分未交付;cancelled 也未退回积分,允许经 refund 退回。 */
const REFUNDABLE_STATUSES = ['pending', 'approved', 'cancelled']

async function handleRedemptionTransition(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const to = String(body.to ?? '')
  if (!REDEMPTION_STATUSES.includes(to)) return sendJson(res, 400, { error: '目标状态应为 pending/approved/fulfilled/cancelled/refunded' })
  if (to === 'refunded') return sendJson(res, 409, { error: 'refunded 状态只能通过退款动作达成' })
  const exists = db.prepare('SELECT 1 FROM redemptions WHERE id = ?').get(params.id)
  if (!exists) return sendJson(res, 404, { error: '兑换记录不存在' })
  // 状态机判断放进幂等事务内:重放直接返回首次结果,不会被「当前状态已变化」干扰
  const result = runIdempotent(db, session.row.id, key, () => {
    const row = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(params.id)
    if (!REDEMPTION_TRANSITIONS[row.status]?.includes(to)) {
      return { status: 409, body: { error: `兑换状态不能从 ${row.status} 变为 ${to}` } }
    }
    db.prepare('UPDATE redemptions SET status = ?, updated_at = ? WHERE id = ?').run(to, nowIso(), row.id)
    writeAudit(db, session.row.id, 'admin.redemption-transition', row.user_id, { redemptionId: row.id, from: row.status, to })
    return { status: 200, body: { redemption: { id: row.id, status: to } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 退款:状态→refunded + 积分退回 point_ledger(reference 唯一防重),同一事务。 */
async function handleRedemptionRefund(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const exists = db.prepare('SELECT 1 FROM redemptions WHERE id = ?').get(params.id)
  if (!exists) return sendJson(res, 404, { error: '兑换记录不存在' })
  const result = runIdempotent(db, session.row.id, key, () => {
    const row = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(params.id)
    if (row.status === 'refunded') return { status: 409, body: { error: '这笔兑换已经退款了' } }
    if (!REFUNDABLE_STATUSES.includes(row.status)) {
      return { status: 409, body: { error: `当前状态(${row.status})不能退款` } }
    }
    const now = nowIso()
    db.prepare("UPDATE redemptions SET status = 'refunded', updated_at = ? WHERE id = ?").run(now, row.id)
    db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), row.user_id, 'redemption-refund', row.points, `redemption-refund:${row.id}`, now)
    writeAudit(db, session.row.id, 'admin.redemption-refund', row.user_id, { redemptionId: row.id, from: row.status, points: row.points })
    return { status: 200, body: { redemption: { id: row.id, status: 'refunded' }, points: totalPoints(db, row.user_id) } }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 补偿积分:point_ledger 正向流水(type='compensation'),reason 必填并随流水/审计留痕。 */
async function handleCompensate(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = String(body.userId ?? '')
  const amount = Number(body.amount)
  const reason = String(body.reason ?? '').trim()
  if (!userId) return sendJson(res, 400, { error: '缺少 userId' })
  if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) return sendJson(res, 400, { error: '补偿积分应为 1 到 100 万之间的整数' })
  if (!reason) return sendJson(res, 400, { error: '补偿原因必填' })
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(userId)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })

  const result = runIdempotent(db, session.row.id, key, () => {
    const id = crypto.randomUUID()
    const now = nowIso()
    db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(id, target.id, 'compensation', amount, `compensation:${id}`, now)
    writeAudit(db, session.row.id, 'admin.rewards-compensate', target.id, { amount, reason })
    return {
      status: 201,
      body: { entry: { id, userId: target.id, type: 'compensation', amount, referenceId: `compensation:${id}`, createdAt: now }, points: totalPoints(db, target.id) },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 审计和系统:健康 / Kimi 调用 / 备份恢复 ── */

/** P5c 受控运维开关视图(配置读取失败按未开启,绝不伪造状态)。 */
function opsFlags(db) {
  let aiPaused = false
  let maintenance = false
  try { aiPaused = getEffectiveValue(db, 'ai.paused') === true } catch { /* 未注册按关 */ }
  try { maintenance = getEffectiveValue(db, 'basic.maintenanceMode') === true } catch { /* 未注册按关 */ }
  return { aiPaused, maintenance }
}

/** 配置主密钥可用性:能解析出密钥即 true(env 或本机密钥文件);只报布尔,绝不输出密钥本身。 */
function configSecretAvailable() {
  try {
    resolveConfigSecret()
    return true
  } catch {
    return false
  }
}

const HEALTH_TABLES = [
  'users', 'auth_sessions', 'generated_assets', 'kimi_calls', 'checkins',
  'practice_sessions', 'point_ledger', 'chest_entitlements', 'redemptions', 'audit_logs',
]

function handleSystemHealth(db, req, res, url, params, ctx) {
  requireRole(db, req, ['admin'])
  const tables = {}
  for (const table of HEALTH_TABLES) tables[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get().n
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const providers24h = {
    kimi: { total: 0, succeeded: 0, failed: 0 },
    minimax: { total: 0, succeeded: 0, failed: 0 },
  }
  for (const row of db.prepare(`SELECT provider, COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
    COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
    FROM kimi_calls WHERE created_at >= ? GROUP BY provider`).all(since)) {
    if (row.provider in providers24h) providers24h[row.provider] = {
      total: row.total, succeeded: row.succeeded, failed: row.failed,
    }
  }
  const dbPath = ctx?.dbPath ?? null
  const mediaRoot = resolveMediaDir(ctx?.mediaDir)
  const mediaReadiness = voicePackStorageReadiness(mediaRoot)
  let dbBytes = null
  if (dbPath && dbPath !== ':memory:' && existsSync(dbPath)) dbBytes = statSync(dbPath).size
  sendJson(res, 200, {
    status: 'ok',
    startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    db: { path: dbPath, bytes: dbBytes },
    tables,
    kimi24h: providers24h.kimi, // 旧客户端兼容
    providers24h,
    /* P5c 受控运维(规格 §4.4):当前运维开关状态 */
    ops: opsFlags(db),
    /* P5c 只读环境块:部署事实如实呈现;应用层测不到的(如 nginx 侧 HTTPS)明确标注,不伪造 */
    env: {
      api: { host: req.headers.host ?? null, port: req.socket?.localPort ?? null },
      paths: {
        dataDir: ctx?.dataDir ?? null,
        db: dbPath,
        media: mediaRoot,
        backups: ctx?.backupDir ?? null,
      },
      storage: { media: mediaReadiness },
      https: {
        forwardedProto: req.headers['x-forwarded-proto'] ?? null,
        secureCookie: process.env.SECURE_COOKIES === '1',
        note: 'HTTPS 在 nginx 层终止，应用层只能看到反向代理头，无法直接测量证书状态',
      },
      upstream: {
        kimiBaseUrlSource: String(process.env.MOONSHOT_BASE_URL ?? '').trim() ? 'env' : 'default',
        kimiKeySource: kimiConfigView(db).source,
        /* MiniMax 状态只暴露来源/模型/地址和是否配置，绝不返回明文 Key。 */
        minimax: minimaxConfigView(db),
        minimaxSpeech: minimaxSpeechConfigView(db, mediaReadiness),
      },
      secrets: {
        configMasterKeySource: String(process.env.TINGXIAN_CONFIG_SECRET ?? '').trim() ? 'env' : 'local-file',
        configMasterKeyAvailable: configSecretAvailable(),
      },
    },
  })
}

/** 媒体目录总字节数(递归;目录不存在返回 null = 未知,绝不伪造 0)。 */
function dirBytes(root) {
  let total = 0
  const stack = [root]
  let found = false
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    found = true
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) { try { total += statSync(full).size } catch { /* 忽略竞态删除 */ } }
    }
  }
  return found ? total : null
}

/**
 * P5c 概览真实数据(规格 §3.3 概览):今日活跃学员与练习次数、待点评视频、
 * 失败/运行中/排队 AI 任务(点评任务+素材任务)、待发礼品、Kimi 用量与预算、
 * 磁盘/备份/清理告警。全部由库表与文件系统实时测得;测不到的字段为 null(页面显示「未知」)。
 */
function handleSystemOverview(db, req, res) {
  requireRole(db, req, ['admin'])
  const now = nowIso()
  const today = now.slice(0, 10)
  const todayStart = `${today}T00:00:00.000Z`
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const monthStart = `${now.slice(0, 7)}-01T00:00:00.000Z`

  const practiceToday = db.prepare('SELECT COUNT(*) AS n FROM practice_sessions WHERE started_at >= ?').get(todayStart).n
  const activeLearners = db.prepare(`SELECT COUNT(*) AS n FROM (
    SELECT user_id FROM practice_sessions WHERE started_at >= ?
    UNION SELECT user_id FROM checkins WHERE date = ?)`).get(todayStart, today).n

  const jobCounts = { queued: 0, running: 0 }
  for (const row of db.prepare(`SELECT status, COUNT(*) AS n FROM video_review_jobs WHERE status IN ('queued', 'running') GROUP BY status`).all()) {
    jobCounts[row.status] = row.n
  }
  const failedJobs24h = db.prepare(`SELECT COUNT(*) AS n FROM video_review_jobs WHERE status IN ('failed', 'outcome-unknown') AND created_at >= ?`).get(since).n

  const assetCounts = { queued: 0, running: 0, failed: 0 }
  /* Queued/running describe current work. The overview card explicitly says
     "24h", so historical failed assets must not inflate today's incident count. */
  for (const row of db.prepare(`SELECT status, COUNT(*) AS n FROM generated_assets
    WHERE status != 'failed' OR updated_at >= ? GROUP BY status`).all(since)) {
    if (['queued', 'pending'].includes(row.status)) assetCounts.queued += row.n
    else if (['running', 'generating'].includes(row.status)) assetCounts.running += row.n
    else if (row.status === 'failed') assetCounts.failed += row.n
  }

  const pendingReview = db.prepare(`SELECT COUNT(*) AS n FROM video_reviews WHERE (teacher_comment IS NULL OR teacher_comment = '') AND hidden_at IS NULL`).get().n
  const pendingGifts = db.prepare(`SELECT COUNT(*) AS n FROM redemptions WHERE status = 'pending'`).get().n

  const kimi24h = db.prepare(`SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS tokens,
    COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed FROM kimi_calls WHERE provider = 'kimi' AND created_at >= ?`).get(since)
  const monthTokens = db.prepare("SELECT COALESCE(SUM(total_tokens), 0) AS tokens FROM kimi_calls WHERE provider = 'kimi' AND created_at >= ?").get(monthStart).tokens
  let monthlyBudget = null
  try { monthlyBudget = getEffectiveValue(db, 'ai.monthlyTokenBudget') } catch { monthlyBudget = null }

  const mediaRoot = resolveMediaDir()
  const expiredPending = db.prepare(`SELECT COUNT(*) AS n FROM media_files WHERE state = 'available' AND expires_at IS NOT NULL AND expires_at < ?`).get(now).n

  const lastBackup = db.prepare('SELECT created_at AS at FROM admin_backups ORDER BY created_at DESC LIMIT 1').get()
  const backupCount = db.prepare('SELECT COUNT(*) AS n FROM admin_backups').get().n

  sendJson(res, 200, {
    today: { activeLearners, practiceSessions: practiceToday },
    videos: { pendingReview },
    aiTasks: { review: { queued: jobCounts.queued, running: jobCounts.running, failed24h: failedJobs24h }, assets: assetCounts },
    gifts: { pending: pendingGifts },
    kimi: {
      calls24h: kimi24h.calls, tokens24h: kimi24h.tokens, failed24h: kimi24h.failed,
      monthTokens, monthlyBudget,
    },
    storage: { mediaBytes: dirBytes(mediaRoot), expiredPending },
    backup: { lastAt: lastBackup?.at ?? null, count: backupCount },
    /* P5c:运维开关随概览下发,页面可提示「AI 已暂停/维护中」 */
    ops: opsFlags(db),
  })
}

/**
 * 磁盘用量(只读):数据/媒体/备份三目录递归实测字节数(目录不存在为 null=未知)
 * + statfs 磁盘总量/空闲/可用量;statfs 不可用或路径缺失时 disk 为 null,前端如实降级,不伪造。
 */
function handleSystemDisk(db, req, res, url, params, ctx) {
  requireRole(db, req, ['admin'])
  const dataDir = ctx?.dataDir ?? null
  const mediaRoot = resolveMediaDir(ctx?.mediaDir)
  const backupDir = ctx?.backupDir ?? null
  let disk = null
  const statPath = dataDir ?? mediaRoot ?? backupDir
  if (statPath) {
    try {
      const stats = statfsSync(statPath)
      disk = {
        totalBytes: stats.blocks * stats.bsize,
        freeBytes: stats.bfree * stats.bsize,
        availableBytes: stats.bavail * stats.bsize,
      }
    } catch {
      disk = null
    }
  }
  sendJson(res, 200, {
    data: { path: dataDir, bytes: dataDir ? dirBytes(dataDir) : null },
    media: { path: mediaRoot, bytes: dirBytes(mediaRoot) },
    backups: { path: backupDir, bytes: backupDir ? dirBytes(backupDir) : null },
    disk,
  })
}

/**
 * 任务趋势(只读):近 N 天(?days=7-30,默认 14)每日 AI 任务数——
 * kimi_calls + generated_assets + video_review_jobs 按创建日聚合(total/succeeded/failed;
 * 点评任务 outcome-unknown 计入 failed,与概览口径一致),无数据日期补 0,按日期升序返回。
 * 口径为「当日创建的任务及其当前状态」:历史任务状态翻转不改写当日计数。
 */
function handleSystemTaskTrends(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const daysParam = Number.parseInt(url.searchParams.get('days') ?? '', 10)
  const days = Number.isInteger(daysParam) ? Math.min(30, Math.max(7, daysParam)) : 14
  const startDay = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  const since = `${startDay}T00:00:00.000Z`
  const buckets = new Map()
  const merge = (rows) => {
    for (const row of rows) {
      const bucket = buckets.get(row.day) ?? { total: 0, succeeded: 0, failed: 0 }
      bucket.total += row.total
      bucket.succeeded += row.succeeded
      bucket.failed += row.failed
      buckets.set(row.day, bucket)
    }
  }
  merge(db.prepare(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
    COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
    FROM kimi_calls WHERE created_at >= ? GROUP BY day`).all(since))
  merge(db.prepare(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
    COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
    FROM generated_assets WHERE created_at >= ? GROUP BY day`).all(since))
  merge(db.prepare(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
    COALESCE(SUM(CASE WHEN status IN ('failed', 'outcome-unknown') THEN 1 ELSE 0 END), 0) AS failed
    FROM video_review_jobs WHERE created_at >= ? GROUP BY day`).all(since))
  const result = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
    result.push({ date: day, ...(buckets.get(day) ?? { total: 0, succeeded: 0, failed: 0 }) })
  }
  sendJson(res, 200, { days: result })
}

function handleKimiCalls(db, req, res, url) {
  requireRole(db, req, ['admin'])
  /* 旧 URL 保留；无参数仍只表示 Kimi，显式 provider 可查看 MiniMax。 */
  const conditions = ['k.provider = ?']
  const values = [url.searchParams.get('provider') || 'kimi']
  const userId = url.searchParams.get('userId')
  const status = url.searchParams.get('status')
  if (userId) { conditions.push('k.user_id = ?'); values.push(userId) }
  if (status) { conditions.push('k.status = ?'); values.push(status) }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const rows = db.prepare(`
    SELECT k.id, k.user_id AS userId, u.username, k.asset_id AS assetId, k.provider, k.model, k.model_version AS modelVersion,
      k.prompt_tokens AS promptTokens, k.completion_tokens AS completionTokens, k.total_tokens AS totalTokens,
      k.cost_estimate AS costEstimate, k.status, k.error_code AS errorCode, k.error_message AS errorMessage, k.created_at AS createdAt
    FROM kimi_calls k LEFT JOIN users u ON u.id = k.user_id
    ${where} ORDER BY k.created_at DESC LIMIT 200`).all(...values)
  sendJson(res, 200, { calls: rows })
}

/** 备份行视图:补文件名与文件实测状态(存在=available;被外部删除=missing,不伪造可用)。 */
function backupView(row) {
  return {
    id: row.id, path: row.path, bytes: row.bytes, kind: row.kind, createdAt: row.created_at, actor: row.actor ?? null,
    name: basename(row.path),
    status: existsSync(row.path) ? 'available' : 'missing',
  }
}

function recordBackup(db, { path: filePath, kind, actorId }) {
  const id = crypto.randomUUID()
  db.prepare('INSERT INTO admin_backups(id, path, bytes, kind, created_at, actor_user_id) VALUES(?, ?, ?, ?, ?, ?)')
    .run(id, filePath, statSync(filePath).size, kind, nowIso(), actorId ?? null)
  return id
}

function handleListBackups(db, req, res) {
  requireRole(db, req, ['admin'])
  const rows = db.prepare(`SELECT b.*, u.username AS actor FROM admin_backups b LEFT JOIN users u ON u.id = b.actor_user_id
    ORDER BY b.created_at DESC LIMIT 200`).all()
  sendJson(res, 200, { backups: rows.map(backupView) })
}

/** 手动备份:VACUUM INTO 不能进事务,先落盘,再在幂等事务里登记历史 + 审计;重放先查重避免产生孤儿文件。 */
async function handleCreateBackup(db, req, res, url, params, ctx) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const backupDir = ctx?.backupDir
  if (!backupDir) return sendJson(res, 409, { error: '服务端未配置备份目录' })
  const existing = lookupIdempotentResult(db, session.row.id, key, body)
  if (existing) return sendJson(res, existing.status, existing.body)

  const filePath = backupDatabaseHandle(db, backupDir)
  const result = runIdempotent(db, session.row.id, key, () => {
    const id = recordBackup(db, { path: filePath, kind: 'manual', actorId: session.row.id })
    writeAudit(db, session.row.id, 'admin.system-backup', null, { backupId: id, path: filePath })
    const row = db.prepare('SELECT * FROM admin_backups WHERE id = ?').get(id)
    return { status: 201, body: { backup: backupView(row) } }
  }, body)
  sendJson(res, result.status, result.body)
}

/**
 * 从备份库的独立只读连接把数据按「共同表 + 共同列」复制进主库(兼容备份比当前 schema 旧/新)。
 * 不用 ATTACH:node:sqlite 的语句句柄由 GC 回收,DETACH 时容易撞上「database is locked」;
 * 独立连接只读备份文件,主库事务只含本库 DELETE/INSERT,确定性强。
 */
function copyFromBackupConnection(db, src) {
  const sourceTables = src.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map((row) => row.name)
  const restored = []
  for (const table of sourceTables) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue
    const mainCols = new Set(db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((column) => column.name))
    const srcCols = src.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((column) => column.name)
    const common = srcCols.filter((column) => mainCols.has(column))
    if (common.length === 0) continue
    const cols = common.map(quoteIdent).join(', ')
    const rows = src.prepare(`SELECT ${cols} FROM ${quoteIdent(table)}`).all()
    db.prepare(`DELETE FROM ${quoteIdent(table)}`).run()
    const insert = db.prepare(`INSERT INTO ${quoteIdent(table)} (${cols}) VALUES(${common.map(() => '?').join(', ')})`)
    for (const row of rows) insert.run(...common.map((column) => row[column]))
    restored.push(table)
  }
  return restored
}

/**
 * 危险操作:body 必须带 confirm:'RESTORE'。
 * 流程:校验备份完整性 → 自动先做安全快照(pre-restore) → 事务内整库复制 → 登记恢复点 + 审计。
 * 采用在线复制而不是 backup.mjs 的文件替换:服务端持有活跃库句柄,直接换文件会损坏句柄。
 */
async function handleRestoreBackup(db, req, res, url, params, ctx) {
  const session = requireRole(db, req, ['admin'])
  /* P4c:整库恢复是最高危操作,需 5 分钟重认证窗口 */
  if (!requireRecentReauth(db, session, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  if (body.confirm !== 'RESTORE') {
    return sendJson(res, 400, { error: '恢复是危险操作，请在请求体中带 confirm:"RESTORE" 确认' })
  }
  const backupId = String(body.backupId ?? '')
  const backup = db.prepare('SELECT * FROM admin_backups WHERE id = ?').get(backupId)
  if (!backup) return sendJson(res, 404, { error: '备份不存在' })
  if (!existsSync(backup.path)) return sendJson(res, 409, { error: '备份文件已不存在，无法恢复' })
  try {
    verifyBackup(backup.path)
  } catch (error) {
    return sendJson(res, 409, { error: `备份校验失败:${error.message}` })
  }
  const backupDir = ctx?.backupDir
  if (!backupDir) return sendJson(res, 409, { error: '服务端未配置备份目录' })
  const existing = lookupIdempotentResult(db, session.row.id, key, body)
  if (existing) return sendJson(res, existing.status, existing.body)

  // 恢复前自动安全快照(VACUUM 不能进事务,先落盘)
  const safetyPath = backupDatabaseHandle(db, backupDir)

  const result = runIdempotent(db, session.row.id, key, () => {
    const src = new DatabaseSync(backup.path, { readOnly: true })
    let restoredTables
    try {
      restoredTables = copyFromBackupConnection(db, src)
    } finally {
      src.close()
    }
    // 复制会覆盖 admin_backups:先把「被恢复的这条备份」原样补回(快照文件先于自身登记创建,天然不含自己),
    // 再登记安全快照与恢复点——三条记录随事务一起落,恢复后备份/恢复历史完整可见。
    db.prepare('INSERT OR REPLACE INTO admin_backups(id, path, bytes, kind, created_at, actor_user_id) VALUES(?, ?, ?, ?, ?, ?)')
      .run(backup.id, backup.path, backup.bytes, backup.kind, backup.created_at, backup.actor_user_id)
    const safetyBackupId = recordBackup(db, { path: safetyPath, kind: 'pre-restore', actorId: session.row.id })
    const restorePointId = recordBackup(db, { path: backup.path, kind: 'restore-point', actorId: session.row.id })
    writeAudit(db, session.row.id, 'admin.system-restore', null, {
      backupId: backup.id, path: backup.path, safetyBackupId, restorePointId, tables: restoredTables.length,
    })
    return { status: 200, body: { restored: true, backupId: backup.id, safetyBackupId, restorePointId, tables: restoredTables.length } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 练习周期:归档 / 恢复(替代「清空进度」) ── */

const ARCHIVE_TABLES = [
  { key: 'checkins', table: 'checkins', dateColumn: 'date' },
  { key: 'practiceSessions', table: 'practice_sessions', dateColumn: 'started_at' },
  { key: 'pointLedger', table: 'point_ledger', dateColumn: 'created_at' },
  { key: 'chests', table: 'chest_entitlements', dateColumn: 'date' },
]

const RESTORE_WINDOW_DAYS = 30

/**
 * 归档当前周期:把 checkins/practice_sessions/point_ledger/chest_entitlements 打包成 JSON 快照
 * 存进 practice_cycles(cycle_no 递增 + 起止日期 + 30 天恢复期限),然后清空当期;同一事务 + 审计。
 * 同用户重复归档由 Idempotency-Key 保护;当期无数据时 409。
 */
async function handleArchiveCycle(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })

  const result = runIdempotent(db, session.row.id, key, () => {
    const snapshot = {}
    const counts = {}
    const dates = []
    let total = 0
    for (const { key: tableKey, table, dateColumn } of ARCHIVE_TABLES) {
      const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)} WHERE user_id = ?`).all(target.id)
      snapshot[tableKey] = rows
      counts[tableKey] = rows.length
      total += rows.length
      for (const row of rows) if (row[dateColumn]) dates.push(row[dateColumn])
    }
    if (total === 0) return { status: 409, body: { error: '该用户当前周期没有数据，无需归档' } }

    dates.sort()
    const now = nowIso()
    const cycleNo = db.prepare('SELECT COALESCE(MAX(cycle_no), 0) AS n FROM practice_cycles WHERE user_id = ?').get(target.id).n + 1
    const id = crypto.randomUUID()
    const restoreDeadline = new Date(Date.now() + RESTORE_WINDOW_DAYS * 86_400_000).toISOString()
    db.prepare(`INSERT INTO practice_cycles(id, user_id, cycle_no, status, snapshot_json, range_start, range_end, archived_at, archived_by, restore_deadline)
      VALUES(?, ?, ?, 'archived', ?, ?, ?, ?, ?, ?)`)
      .run(id, target.id, cycleNo, JSON.stringify(snapshot), dates[0], dates[dates.length - 1], now, session.row.id, restoreDeadline)
    for (const { table } of ARCHIVE_TABLES) db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE user_id = ?`).run(target.id)
    writeAudit(db, session.row.id, 'admin.archive-cycle', target.id, {
      cycleId: id, cycleNo, counts, rangeStart: dates[0], rangeEnd: dates[dates.length - 1], restoreDeadline,
    })
    return {
      status: 201,
      body: { cycle: { id, cycleNo, counts, rangeStart: dates[0], rangeEnd: dates[dates.length - 1], archivedAt: now, restoreDeadline } },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/**
 * 恢复最近一个归档周期:超期(归档后 30 天)410;当前周期已有数据 409(先归档再恢复,防互相覆盖);
 * 恢复 = 事务内把快照按行写回 + 周期置 restored + 审计。
 */
async function handleRestoreCycle(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(params.id)
  if (!target) return sendJson(res, 404, { error: '账号不存在' })

  // 周期选择/超期/当期占用检查都放进幂等事务内:重放直接返回首次结果
  const result = runIdempotent(db, session.row.id, key, () => {
    const cycle = db.prepare("SELECT * FROM practice_cycles WHERE user_id = ? AND status = 'archived' ORDER BY cycle_no DESC LIMIT 1").get(target.id)
    if (!cycle) return { status: 404, body: { error: '没有可恢复的归档周期' } }
    if (cycle.restore_deadline <= nowIso()) {
      return { status: 410, body: { error: `归档已超过 ${RESTORE_WINDOW_DAYS} 天恢复期限，无法恢复` } }
    }
    for (const { table } of ARCHIVE_TABLES) {
      const n = db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)} WHERE user_id = ?`).get(target.id).n
      if (n > 0) return { status: 409, body: { error: '当前周期已有数据，请先归档当前周期再恢复' } }
    }
    const snapshot = JSON.parse(cycle.snapshot_json)
    const restoredCounts = {}
    for (const { key: tableKey, table } of ARCHIVE_TABLES) {
      const rows = snapshot[tableKey] ?? []
      for (const row of rows) {
        const cols = Object.keys(row)
        db.prepare(`INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES(${cols.map(() => '?').join(', ')})`)
          .run(...cols.map((column) => row[column]))
      }
      restoredCounts[tableKey] = rows.length
    }
    const now = nowIso()
    db.prepare("UPDATE practice_cycles SET status = 'restored', restored_at = ?, restored_by = ? WHERE id = ?").run(now, session.row.id, cycle.id)
    writeAudit(db, session.row.id, 'admin.restore-cycle', target.id, { cycleId: cycle.id, cycleNo: cycle.cycle_no, counts: restoredCounts })
    return { status: 200, body: { cycle: { id: cycle.id, cycleNo: cycle.cycle_no, restoredAt: now }, restored: restoredCounts } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── Kimi Key 管理员配置(加密存储;Key 永不落日志/响应明文/审计) ── */

function maskKey(key) {
  return key ? `…${String(key).slice(-4)}` : null
}

/** 有效配置视图:env(MOONSHOT_API_KEY)优先,其次 DB 加密配置。 */
function kimiConfigView(db) {
  const envKey = String(process.env.MOONSHOT_API_KEY ?? '')
  if (envKey) return { configured: true, maskedKey: maskKey(envKey), source: 'env' }
  let dbKey = null
  try {
    dbKey = readConfigValue(db, KIMI_API_KEY_CONFIG)
  } catch {
    dbKey = null // 密文损坏按未配置展示,不泄露任何内容
  }
  if (dbKey) return { configured: true, maskedKey: maskKey(dbKey), source: 'db' }
  return { configured: false, maskedKey: null, source: null }
}

/** MiniMax 只读状态:非密钥有效值可见，Key 仅报告来源/是否已配置。 */
function minimaxConfigView(db) {
  const groups = getConfigView(db).groups
  const fields = groups.flatMap((group) => group.fields)
  const field = (key) => fields.find((item) => item.key === key)
  const baseUrl = field('minimax.baseUrl')
  const model = field('minimax.imageModel')
  const apiKey = field('minimax.apiKey')
  const effectiveKey = getSecretValue(db, 'minimax.apiKey')
  return {
    baseUrl: typeof baseUrl?.value === 'string' ? baseUrl.value : null,
    baseUrlSource: baseUrl?.source ?? null,
    model: typeof model?.value === 'string' ? model.value : null,
    modelSource: model?.source ?? null,
    keySource: apiKey?.source === 'published' ? 'db' : apiKey?.source ?? null,
    configured: Boolean(effectiveKey),
  }
}

/** 可选 TTS 单独报告模型与就绪度，不改变共享 MiniMax 图片状态或公共存活探针。 */
function minimaxSpeechConfigView(db, mediaReadiness) {
  const groups = getConfigView(db).groups
  const fields = groups.flatMap((group) => group.fields)
  const field = (key) => fields.find((item) => item.key === key)
  const baseUrl = field('minimax.baseUrl')
  const model = field('minimax.speechModel')
  const apiKey = field('minimax.apiKey')
  const configured = Boolean(getSecretValue(db, 'minimax.apiKey'))
  const ready = configured && mediaReadiness.ready
  return {
    configured,
    ready,
    reason: !configured ? 'MiniMax Key 未配置或不可用' : mediaReadiness.ready ? null : mediaReadiness.reason,
    keySource: apiKey?.source === 'published' ? 'db' : apiKey?.source ?? null,
    model: typeof model?.value === 'string' ? model.value : null,
    modelSource: model?.source ?? null,
    baseUrl: typeof baseUrl?.value === 'string' ? baseUrl.value : null,
    baseUrlSource: baseUrl?.source ?? null,
  }
}

function handleGetKimiConfig(db, req, res) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, kimiConfigView(db))
}

async function handlePutKimiConfig(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  if (!requireRecentReauth(db, session, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const apiKey = String(body.apiKey ?? '').trim()
  if (!apiKey.startsWith('sk-') || apiKey.length < 20) {
    return sendJson(res, 400, { error: 'Key 格式不正确：应以 sk- 开头且长度不少于 20 位' })
  }
  const result = runIdempotent(db, session.row.id, key, () => {
    writeConfigValue(db, KIMI_API_KEY_CONFIG, apiKey, session.row.id)
    // 审计只记「设置了 Key」与长度,永不记录 Key 本身(含任何片段)
    writeAudit(db, session.row.id, 'admin.kimi-config-set', null, { keyLength: apiKey.length })
    return {
      status: 200,
      body: { configured: true, maskedKey: maskKey(apiKey), source: 'db', effectiveSource: process.env.MOONSHOT_API_KEY ? 'env' : 'db' },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 删除 DB 配置,回退到 env;返回删除后的有效配置视图。 */
async function handleDeleteKimiConfig(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  if (!requireRecentReauth(db, session, res)) return
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, session.row.id, key, () => {
    const removed = deleteConfigValue(db, KIMI_API_KEY_CONFIG)
    writeAudit(db, session.row.id, 'admin.kimi-config-delete', null, { removed })
    return { status: 200, body: { removed, ...kimiConfigView(db) } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── P5c 受控运维(规格 §4.4):AI 暂停 / 维护模式 / 清理 / 备份下载 ──
 *
 * 纪律:
 * - 两个开关走配置中心发布(版本冲突 409;env 强制时 422),天然幂等,不另包 runIdempotent
 *   (publishConfigChanges 自带事务;嵌套 BEGIN 会失败)——与 PATCH /admin/config 同口径;
 * - 清理默认 dry-run,执行必须 confirm:'CLEAN';复用 video-retention 同一套清扫逻辑,不重写;
 * - 备份下载只服务 admin_backups 登记的路径,且 realpath 后必须仍在 backupDir 内(防穿越);
 * - 不开放任意 shell / 目录浏览 / nginx 与防火墙修改 / env 与主密钥下载 / 任意上游 URL。
 */

/** 开关发布共用:校验 → 发布(单字段) → 审计;返回 { status, body }。 */
function publishOpsFlag(db, session, fieldKey, value, auditAction) {
  try {
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { [fieldKey]: value }, actorId: session.row.id })
  } catch (error) {
    if (error instanceof ConfigRevisionConflict) {
      return { status: 409, body: { error: '配置已被其他人修改，请刷新后重试', currentRevision: error.currentRevision } }
    }
    if (error instanceof ConfigValidationError) {
      return { status: 422, body: { error: Object.values(error.errors)[0] ?? '配置校验未通过', errors: error.errors } }
    }
    throw error
  }
  writeAudit(db, session.row.id, auditAction, null, { value })
  return { status: 200, body: { ...opsFlags(db) } }
}

async function handleSetAiConsumption(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  if (typeof body?.paused !== 'boolean') return sendJson(res, 400, { error: 'paused 需要 true 或 false' })
  const result = publishOpsFlag(db, session, 'ai.paused', body.paused, body.paused ? 'admin.ai-pause' : 'admin.ai-resume')
  sendJson(res, result.status, result.body)
}

async function handleSetMaintenance(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  if (typeof body?.enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled 需要 true 或 false' })
  const result = publishOpsFlag(db, session, 'basic.maintenanceMode', body.enabled, body.enabled ? 'admin.maintenance-on' : 'admin.maintenance-off')
  sendJson(res, result.status, result.body)
}

/**
 * 过期媒体清理:dryRun(缺省 true)只盘点「将删除的行数/孤儿数/将释放字节」;
 * 执行需 confirm:'CLEAN',返回实际删除数与释放字节,审计含 dryRun 标志与结果。
 */
async function handleCleanup(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const dryRun = body?.dryRun !== false
  if (dryRun) {
    const preview = sweepExpiredVideos(db, { dryRun: true })
    return sendJson(res, 200, preview)
  }
  if (body?.confirm !== 'CLEAN') {
    return sendJson(res, 400, { error: '执行清理是危险操作，请在请求体中带 confirm:"CLEAN" 确认' })
  }
  const key = requireIdempotencyKey(req)
  const existing = lookupIdempotentResult(db, session.row.id, key, body)
  if (existing) return sendJson(res, existing.status, existing.body)

  /* 清扫自带逐行落库(与定时清扫同路径),先执行;审计与幂等记录同事务登记 */
  const outcome = sweepExpiredVideos(db, {})
  const result = runIdempotent(db, session.row.id, key, () => {
    writeAudit(db, session.row.id, 'admin.cleanup', null, {
      dryRun: false,
      rowsCleared: outcome.rowsCleared,
      orphansRemoved: outcome.orphansRemoved,
      cleanErrors: outcome.cleanErrors,
      bytes: outcome.bytes,
    })
    return { status: 200, body: outcome }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 授权备份下载:仅 admin_backups 登记路径 + realpath 必须在 backupDir 内;流式 octet-stream。 */
function handleDownloadBackup(db, req, res, url, params, ctx) {
  const session = requireRole(db, req, ['admin'])
  const backup = db.prepare('SELECT * FROM admin_backups WHERE id = ?').get(params.id)
  if (!backup) return sendJson(res, 404, { error: '备份不存在' })
  const backupDir = ctx?.backupDir
  if (!backupDir) return sendJson(res, 409, { error: '服务端未配置备份目录' })
  let realRoot
  let realPath
  try {
    realRoot = realpathSync(backupDir)
    realPath = realpathSync(backup.path)
  } catch {
    return sendJson(res, 404, { error: '备份文件不存在' })
  }
  if (realPath !== realRoot && !realPath.startsWith(realRoot + sep)) {
    /* 路径穿越:按不存在处理,不泄露任何文件系统信息 */
    return sendJson(res, 404, { error: '备份文件不存在' })
  }
  const stat = statSync(realPath)
  writeAudit(db, session.row.id, 'admin.backup-download', null, { backupId: backup.id, bytes: stat.size })
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': stat.size,
    'content-disposition': `attachment; filename="${basename(realPath)}"`,
  })
  createReadStream(realPath).pipe(res)
}

export const adminP10Routes = [
  { method: 'GET', path: '/api/v1/admin/users/:id/sessions', handler: handleListSessions },
  { method: 'POST', path: '/api/v1/admin/users/:id/sessions/revoke', handler: handleRevokeSessions },
  { method: 'POST', path: '/api/v1/admin/assets/tasks/:id/cancel', handler: handleCancelAssetTask },
  { method: 'GET', path: '/api/v1/admin/rewards/ledger', handler: handleRewardsLedger },
  { method: 'GET', path: '/api/v1/admin/rewards/chests', handler: handleRewardsChests },
  { method: 'GET', path: '/api/v1/admin/rewards/purchases', handler: handleRewardsPurchases },
  { method: 'GET', path: '/api/v1/admin/rewards/redemptions', handler: handleRewardsRedemptions },
  { method: 'POST', path: '/api/v1/admin/rewards/redemptions/:id/transition', handler: handleRedemptionTransition },
  { method: 'POST', path: '/api/v1/admin/rewards/redemptions/:id/refund', handler: handleRedemptionRefund },
  { method: 'POST', path: '/api/v1/admin/rewards/compensate', handler: handleCompensate },
  { method: 'GET', path: '/api/v1/admin/rewards/inventory', handler: handleRewardsInventory },
  { method: 'GET', path: '/api/v1/admin/system/health', handler: handleSystemHealth },
  { method: 'GET', path: '/api/v1/admin/system/overview', handler: handleSystemOverview },
  { method: 'GET', path: '/api/v1/admin/system/disk', handler: handleSystemDisk },
  { method: 'GET', path: '/api/v1/admin/system/task-trends', handler: handleSystemTaskTrends },
  { method: 'GET', path: '/api/v1/admin/system/provider-calls', handler: handleKimiCalls },
  { method: 'GET', path: '/api/v1/admin/system/kimi-calls', handler: handleKimiCalls },
  { method: 'GET', path: '/api/v1/admin/system/backups', handler: handleListBackups },
  { method: 'GET', path: '/api/v1/admin/system/backups/:id/download', handler: handleDownloadBackup },
  { method: 'POST', path: '/api/v1/admin/system/backup', handler: handleCreateBackup },
  { method: 'POST', path: '/api/v1/admin/system/restore', handler: handleRestoreBackup },
  { method: 'POST', path: '/api/v1/admin/system/ai-consumption', handler: handleSetAiConsumption },
  { method: 'POST', path: '/api/v1/admin/system/maintenance', handler: handleSetMaintenance },
  { method: 'POST', path: '/api/v1/admin/system/cleanup', handler: handleCleanup },
  { method: 'POST', path: '/api/v1/admin/users/:id/archive-cycle', handler: handleArchiveCycle },
  { method: 'POST', path: '/api/v1/admin/users/:id/restore-cycle', handler: handleRestoreCycle },
  { method: 'GET', path: '/api/v1/admin/kimi-config', handler: handleGetKimiConfig },
  { method: 'PUT', path: '/api/v1/admin/kimi-config', handler: handlePutKimiConfig },
  { method: 'DELETE', path: '/api/v1/admin/kimi-config', handler: handleDeleteKimiConfig },
]
