/**
 * P10 管理员配置存储:AES-256-GCM 加密 KV(admin_config 表),当前用于 Kimi Key。
 *
 * 加密密钥来源(优先级):
 *   1. env TINGXIAN_CONFIG_SECRET(生产推荐,sha256 派生 32 字节密钥);
 *   2. 数据目录下的本机密钥文件 .tingxian-config-secret
 *      (首次自动生成,0600 权限;目录 = TINGXIAN_DATA_DIR ?? TINGXIAN_DB 所在目录,不进 git)。
 *
 * 红线:配置明文(如 Kimi Key)永不落日志、响应明文或审计;库中只存 v1.iv.tag.密文。
 */

import crypto from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { nowIso } from './db.mjs'

export const KIMI_API_KEY_CONFIG = 'kimi_api_key'
export const MINIMAX_API_KEY_CONFIG = 'minimax_api_key'

const SECRET_FILE_NAME = '.tingxian-config-secret'

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest()
}

/** 本机密钥文件路径(测试可用 TINGXIAN_DATA_DIR 指到临时目录)。 */
export function configSecretFile(env = process.env) {
  const dir = env.TINGXIAN_DATA_DIR ?? dirname(resolve(env.TINGXIAN_DB ?? 'tingxian.db'))
  return join(dir, SECRET_FILE_NAME)
}

/** 解析加密密钥:env 优先;否则读/建本机密钥文件并收回 0600 权限。返回 32 字节 Buffer。 */
export function resolveConfigSecret(env = process.env) {
  const fromEnv = String(env.TINGXIAN_CONFIG_SECRET ?? '').trim()
  if (fromEnv) return sha256(Buffer.from(fromEnv, 'utf8'))
  const file = configSecretFile(env)
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { mode: 0o600 })
  } else if ((statSync(file).mode & 0o777) !== 0o600) {
    chmodSync(file, 0o600) // 防御:权限被放宽时收回
  }
  return sha256(readFileSync(file))
}

/** AES-256-GCM 加密:输出 v1.<iv>.<tag>.<ciphertext>(均 base64url)。 */
export function encryptConfigValue(plain, secret) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv)
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.')
}

/** 解密;格式不对或密钥不符(认证失败)抛错,调用方按需兜底。 */
export function decryptConfigValue(payload, secret) {
  const [version, iv, tag, data] = String(payload).split('.')
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('配置密文格式不正确')
  const decipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
}

/** 读取并解密配置;不存在返回 null;密文损坏/密钥不符抛错。 */
export function readConfigValue(db, name, env = process.env) {
  const row = db.prepare('SELECT value FROM admin_config WHERE key = ?').get(name)
  if (!row) return null
  return decryptConfigValue(row.value, resolveConfigSecret(env))
}

/** 加密写入/覆盖配置(只存密文)。 */
export function writeConfigValue(db, name, plain, actorId, env = process.env) {
  const payload = encryptConfigValue(plain, resolveConfigSecret(env))
  db.prepare(`INSERT INTO admin_config(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .run(name, payload, nowIso(), actorId ?? null)
}

export function deleteConfigValue(db, name) {
  return db.prepare('DELETE FROM admin_config WHERE key = ?').run(name).changes > 0
}
