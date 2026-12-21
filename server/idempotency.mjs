/**
 * 幂等 mutation(规格 14.8 / P11;2026-09-15 P0 安全修复):
 * - 所有改状态的请求必须带 `Idempotency-Key: client-mutation-id`;
 * - 同一 key 重复请求返回第一次完全相同的结果,不重复执行;
 * - 键空间按用户隔离(复合主键 user_id + client_mutation_id):
 *   不同用户复用同一 key 各自幂等,互不冲突(2026-09-18 迁移);
 * - 同一 key 不同请求体返回 409(调用方传入 requestBody 时启用,P11 审计修复);
 * - 执行包裹在事务里:结果与 sync_mutations 记录同生共死。
 *
 * P0 安全:请求体指纹从「明文 stableStringify」改为 HMAC-SHA256 摘要(v2),
 * 覆盖用户、方法、规范化路径与请求体,密钥复用 admin_config 的配置主密钥——
 * 设置 Kimi Key、重置密码等请求的明文自此不再随幂等记录落库。
 * 旧明文指纹(requestFingerprint)由 scrubLegacyRequestFingerprints 受控脱敏,
 * 脱敏后旧 key 重放仍返回首次结果(跳过请求体比较,与无指纹记录同口径)。
 */

import crypto from 'node:crypto'
import { resolveConfigSecret } from './admin-config.mjs'
import { nowIso } from './db.mjs'

/** 键序稳定的序列化:同一请求体无论键顺序如何都得到同一指纹。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
  return `{${entries.join(',')}}`
}

/* 配置主密钥按 env 三元组缓存:测试会为每个用例换 TINGXIAN_DATA_DIR,不能全局单例。 */
const secretCache = new Map()

/*
 * Async side effects (for example a paid image request) happen outside the
 * SQLite transaction used by runIdempotent.  Serialize the same key in this
 * process so concurrent HTTP requests cannot both reach the provider before
 * the first result is recorded.  The database remains the source of truth on
 * replay and across processes; this small lock only closes the in-flight gap.
 */
const asyncMutationLocks = new WeakMap()

export function withIdempotencyLock(db, userId, key, operation) {
  if (!db || typeof operation !== 'function') return operation()
  let locks = asyncMutationLocks.get(db)
  if (!locks) {
    locks = new Map()
    asyncMutationLocks.set(db, locks)
  }
  const lockKey = `${String(userId)}\u0000${String(key)}`
  const previous = locks.get(lockKey) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(operation)
  locks.set(lockKey, current)
  current.finally(() => {
    if (locks.get(lockKey) === current) locks.delete(lockKey)
  }).catch(() => undefined)
  return current
}

function fingerprintSecret(env) {
  const cacheKey = `${env.TINGXIAN_CONFIG_SECRET ?? ''}|${env.TINGXIAN_DATA_DIR ?? ''}|${env.TINGXIAN_DB ?? ''}`
  let secret = secretCache.get(cacheKey)
  if (!secret) {
    secret = resolveConfigSecret(env)
    if (secretCache.size > 32) secretCache.clear() // 防御:测试场景 env 组合爆炸
    secretCache.set(cacheKey, secret)
  }
  return secret
}

/**
 * v2 指纹:HMAC-SHA256(配置主密钥, stableStringify({用户,方法,规范化路径,请求体}))。
 * 输出只含摘要,请求明文(密钥/密码/个人内容)不落库。
 */
export function requestFingerprintV2({ userId, method = '', path = '', body = null }, env = process.env) {
  const payload = stableStringify({ u: userId, m: method, p: path, b: body ?? null })
  return `v2.${crypto.createHmac('sha256', fingerprintSecret(env)).update(payload, 'utf8').digest('base64url')}`
}

/** 在事务中执行 fn;任何异常都会回滚。 */
export function inTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 同键异体比较:只有 v2 指纹可比;旧明文指纹视为已脱敏/不可比,跳过(保持重放语义)。 */
function assertSameBody(stored, fingerprint) {
  if (fingerprint !== null && stored.requestFingerprintV2 != null && stored.requestFingerprintV2 !== fingerprint) {
    const error = new Error('Idempotency-Key 对应不同的请求体')
    error.status = 409
    throw error
  }
}

/**
 * 幂等执行:fn 必须返回 { status, body }(JSON 可序列化)。
 * 命中历史 key 时直接返回首次存下的 { status, body },并标记 replayed。
 * 键空间为每用户独立(sync_mutations 复合主键 user_id + client_mutation_id,
 * 2026-09-18 迁移;客户端固定键如 checkin:<date> 不含用户标识,跨用户同键各自幂等,互不冲突)。
 * 可选 requestBody:传入后启用「同键不同体 → 409」校验(v2 HMAC 指纹,不存原文);
 * context 可带 { method, path } 纳入指纹覆盖范围。旧记录无 v2 指纹时跳过比较。
 */
export function runIdempotent(db, userId, key, fn, requestBody, context) {
  const fingerprint = requestBody === undefined
    ? null
    : requestFingerprintV2({ userId, method: context?.method ?? '', path: context?.path ?? '', body: requestBody })
  const existing = db.prepare('SELECT result_json FROM sync_mutations WHERE user_id = ? AND client_mutation_id = ?').get(userId, key)
  if (existing) {
    const stored = JSON.parse(existing.result_json)
    assertSameBody(stored, fingerprint)
    return { status: stored.status, body: stored.body, replayed: true }
  }
  const result = inTransaction(db, () => {
    const out = fn()
    const record = { status: out.status, body: out.body }
    if (fingerprint !== null) record.requestFingerprintV2 = fingerprint
    db.prepare('INSERT INTO sync_mutations(client_mutation_id, user_id, result_json, created_at) VALUES(?, ?, ?, ?)')
      .run(key, userId, JSON.stringify(record), nowIso())
    return out
  })
  return { ...result, replayed: false }
}

/**
 * 只读幂等预检:命中历史 key 直接返回首次存下的 { status, body },未命中返回 null;
 * 同键异体抛 409(键空间每用户独立,口径与 runIdempotent 一致)。
 * 供「mutation 前要调外部服务」的端点在产生副作用前先查重,避免重复调 Kimi。
 */
export function lookupIdempotentResult(db, userId, key, requestBody, context) {
  const existing = db.prepare('SELECT result_json FROM sync_mutations WHERE user_id = ? AND client_mutation_id = ?').get(userId, key)
  if (!existing) return null
  const stored = JSON.parse(existing.result_json)
  const fingerprint = requestBody === undefined
    ? null
    : requestFingerprintV2({ userId, method: context?.method ?? '', path: context?.path ?? '', body: requestBody })
  assertSameBody(stored, fingerprint)
  return { status: stored.status, body: stored.body }
}

/**
 * P0 受控脱敏迁移:清除 sync_mutations 里的旧明文请求体指纹(requestFingerprint)。
 * 只记录数量、不记录内容;脱敏后旧 key 重放仍返回首次结果(无 v2 指纹 → 跳过比较)。
 * 返回 { scanned, scrubbed }。必须显式调用(CLI/后台维护),不随启动静默执行。
 */
export function scrubLegacyRequestFingerprints(db) {
  // 键空间为 (user_id, client_mutation_id) 复合主键:SELECT/UPDATE 都必须带 user_id,
  // 否则不同用户复用同一 key 的行会被同一次 UPDATE 串改。
  const rows = db.prepare("SELECT client_mutation_id, user_id, result_json FROM sync_mutations WHERE result_json LIKE '%\"requestFingerprint\":%'").all()
  const update = db.prepare('UPDATE sync_mutations SET result_json = ? WHERE user_id = ? AND client_mutation_id = ?')
  let scrubbed = 0
  inTransaction(db, () => {
    for (const row of rows) {
      let parsed
      try { parsed = JSON.parse(row.result_json) } catch { continue }
      if (!('requestFingerprint' in parsed)) continue
      delete parsed.requestFingerprint
      parsed.requestFingerprintScrubbed = true
      update.run(JSON.stringify(parsed), row.user_id, row.client_mutation_id)
      scrubbed += 1
    }
  })
  return { scanned: rows.length, scrubbed }
}

/** 取请求头里的 Idempotency-Key;缺失时抛 400。 */
export function requireIdempotencyKey(req) {
  const key = String(req.headers['idempotency-key'] ?? '').trim()
  if (!key) {
    const error = new Error('缺少 Idempotency-Key 请求头')
    error.status = 400
    throw error
  }
  if (key.length > 200) {
    const error = new Error('Idempotency-Key 过长')
    error.status = 400
    throw error
  }
  return key
}
