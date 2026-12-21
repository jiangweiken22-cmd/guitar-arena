/**
 * 服务端认证(规格 14.1):
 * - 密码 crypto.scrypt 加盐哈希,格式 scrypt$N$salt$hash,校验用 timingSafeEqual;
 * - 会话为 32 字节随机 token,库中只存 sha256(token),Cookie 携带明文 token;
 * - Cookie HttpOnly + SameSite=Lax,生产(SECURE_COOKIES=1)加 Secure,必须跑在 HTTPS 后。
 */

import crypto from 'node:crypto'
import { nowIso } from './db.mjs'

const SCRYPT_N = 16384
const KEY_LEN = 64
const SESSION_DAYS = 30
export const SESSION_COOKIE = 'tingxian_sid'

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, salt, KEY_LEN, { N: SCRYPT_N }).toString('hex')
  return `scrypt$${SCRYPT_N}$${salt}$${hash}`
}

export function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$')
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false
  const [, n, salt, expected] = parts
  const actual = crypto.scryptSync(password, salt, KEY_LEN, { N: Number(n) || SCRYPT_N })
  const expectedBuf = Buffer.from(expected, 'hex')
  return expectedBuf.length === actual.length && crypto.timingSafeEqual(actual, expectedBuf)
}

/** 会话 token 的库内哈希(P10 管理后台会话管理也需要按哈希定位行)。 */
export function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

/** 创建会话,返回明文 token(仅此一次下发,库中只存哈希)。 */
export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url')
  const now = nowIso()
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString()
  db.prepare('INSERT INTO auth_sessions(token_hash, user_id, expires_at, created_at) VALUES(?, ?, ?, ?)')
    .run(tokenHash(token), userId, expires, now)
  return token
}

/** 按 Cookie token 找会话;过期即删并返回 null。 */
export function findSessionUser(db, token) {
  if (!token) return null
  const row = db.prepare('SELECT user_id, expires_at FROM auth_sessions WHERE token_hash = ?').get(tokenHash(token))
  if (!row) return null
  if (row.expires_at <= new Date(Date.now()).toISOString()) {
    db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash(token))
    return null
  }
  return row.user_id
}

export function revokeSession(db, token) {
  if (token) db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash(token))
}

/** P4c:记录当前会话刚完成密码复验(敏感操作 5 分钟重认证,规格 §4.5 第 4 条)。 */
export function markReauthenticated(db, token) {
  db.prepare('UPDATE auth_sessions SET reauthenticated_at = ? WHERE token_hash = ?').run(nowIso(), tokenHash(token))
}

/** 修改密码后吊销该用户其它会话。 */
export function revokeOtherSessions(db, userId, keepToken) {
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?').run(userId, tokenHash(keepToken ?? ''))
}

export function serializeSessionCookie(token, { secure = process.env.SECURE_COOKIES === '1' } = {}) {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86_400}`]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function serializeLogoutCookie({ secure = process.env.SECURE_COOKIES === '1' } = {}) {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function parseCookies(header) {
  const out = {}
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index > 0) out[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  }
  return out
}
