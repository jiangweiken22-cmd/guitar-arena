/** P0 安全(2026-09-15):幂等请求体指纹改 v2 HMAC 摘要 + 旧明文指纹受控脱敏。
 * 防回归断言:密钥/密码等请求明文绝不随幂等记录落库;脱敏只动旧字段、不误伤 v2。 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from './db.mjs'
import { runIdempotent, scrubLegacyRequestFingerprints } from './idempotency.mjs'

/* 测试用固定密钥:指纹确定且不落盘密钥文件(避免污染默认数据目录)。 */
process.env.TINGXIAN_CONFIG_SECRET = 'p0-idempotency-test-secret'

const SECRET_BODY = { apiKey: 'sk-test-secret-123', note: '勿落库' }

function storedRow(db, key) {
  return db.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id = ?').get(key)
}

test('v2 指纹:请求体明文(密钥)不落库,只存 HMAC 摘要', () => {
  const db = openDatabase(':memory:')
  const out = runIdempotent(db, 'u1', 'p0-key-1', () => ({ status: 200, body: { ok: true } }), SECRET_BODY, { method: 'POST', path: '/api/v1/x' })
  assert.equal(out.replayed, false)

  const raw = storedRow(db, 'p0-key-1').result_json
  assert.ok(!raw.includes('sk-test-secret-123'), '密钥明文不得出现在 result_json')
  assert.ok(!raw.includes('勿落库'), '请求体其它明文同样不得落库')
  assert.ok(!raw.includes('"requestFingerprint"'), '不得再写旧明文字段')
  const parsed = JSON.parse(raw)
  assert.ok(parsed.requestFingerprintV2.startsWith('v2.'), '应写 v2 HMAC 摘要')
})

test('v2 指纹:同体键序不同 → 重放首次结果;异体/异路径 → 409', () => {
  const db = openDatabase(':memory:')
  const first = runIdempotent(db, 'u1', 'p0-key-2', () => ({ status: 201, body: { n: 1 } }), { a: 1, b: { c: [2, 3] } }, { method: 'POST', path: '/p' })

  // 键序不同但内容相同:指纹一致,返回首次结果
  const replay = runIdempotent(db, 'u1', 'p0-key-2', () => ({ status: 201, body: { n: 2 } }), { b: { c: [2, 3] }, a: 1 }, { method: 'POST', path: '/p' })
  assert.equal(replay.replayed, true)
  assert.deepEqual({ status: replay.status, body: replay.body }, { status: first.status, body: first.body })

  // 同键异体:409
  assert.throws(
    () => runIdempotent(db, 'u1', 'p0-key-2', () => ({ status: 200, body: {} }), { a: 9 }, { method: 'POST', path: '/p' }),
    (error) => error.status === 409,
  )

  // 同体但路径不同:指纹不同 → 409(method/path 在覆盖范围内)
  assert.throws(
    () => runIdempotent(db, 'u1', 'p0-key-2', () => ({ status: 200, body: {} }), { a: 1, b: { c: [2, 3] } }, { method: 'POST', path: '/other' }),
    (error) => error.status === 409,
  )
})

test('旧明文指纹:受控脱敏删明文字段、不误伤 v2 行,旧 key 重放仍返回首次结果', () => {
  const db = openDatabase(':memory:')

  // 造一行 v2 新记录(不应被脱敏触碰)
  runIdempotent(db, 'u1', 'p0-key-v2', () => ({ status: 200, body: { fresh: true } }), SECRET_BODY, { method: 'POST', path: '/p' })
  const v2Before = storedRow(db, 'p0-key-v2').result_json

  // 手工塞两行旧格式明文指纹(模拟历史泄露),其中一行用户 u1、一行 u2
  const legacyPayload = JSON.stringify({ status: 200, body: { legacy: true }, requestFingerprint: '{"password":"p@ss-legacy"}' })
  const insert = db.prepare('INSERT INTO sync_mutations(client_mutation_id, user_id, result_json, created_at) VALUES(?, ?, ?, ?)')
  insert.run('p0-key-old', 'u1', legacyPayload, new Date().toISOString())
  insert.run('p0-key-old-2', 'u2', legacyPayload, new Date().toISOString())

  const { scanned, scrubbed } = scrubLegacyRequestFingerprints(db)
  assert.equal(scanned, 2, 'LIKE 粗筛只应命中旧明文行(v2 键名不匹配)')
  assert.equal(scrubbed, 2)

  for (const key of ['p0-key-old', 'p0-key-old-2']) {
    const raw = storedRow(db, key).result_json
    assert.ok(!raw.includes('p@ss-legacy'), '旧明文密码必须被清除')
    const parsed = JSON.parse(raw)
    assert.ok(!('requestFingerprint' in parsed))
    assert.equal(parsed.requestFingerprintScrubbed, true)
  }

  // v2 行原样未动
  assert.equal(storedRow(db, 'p0-key-v2').result_json, v2Before)

  // 脱敏后旧 key 重放仍返回首次结果(无 v2 指纹 → 跳过请求体比较)
  const replay = runIdempotent(db, 'u1', 'p0-key-old', () => ({ status: 200, body: { shouldNotRun: true } }), { anything: 'goes' }, { method: 'POST', path: '/p' })
  assert.equal(replay.replayed, true)
  assert.deepEqual(replay.body, { legacy: true })

  // 重复执行幂等:第二次 scrub 数量为 0
  const again = scrubLegacyRequestFingerprints(db)
  assert.equal(again.scrubbed, 0)
})

test('脱敏按用户隔离:不同用户同键的行各自脱敏,互不串改(复合主键键空间)', () => {
  const db = openDatabase(':memory:')
  // 复合主键 (user_id, client_mutation_id) 下,不同用户可持有同一 key
  const insert = db.prepare('INSERT INTO sync_mutations(client_mutation_id, user_id, result_json, created_at) VALUES(?, ?, ?, ?)')
  const now = new Date().toISOString()
  insert.run('shared-legacy', 'u1', JSON.stringify({ status: 200, body: { owner: 'u1' }, requestFingerprint: 'plain-u1' }), now)
  insert.run('shared-legacy', 'u2', JSON.stringify({ status: 200, body: { owner: 'u2' }, requestFingerprint: 'plain-u2' }), now)

  const { scanned, scrubbed } = scrubLegacyRequestFingerprints(db)
  assert.equal(scanned, 2)
  assert.equal(scrubbed, 2)

  const rows = db.prepare('SELECT user_id, result_json FROM sync_mutations WHERE client_mutation_id = ? ORDER BY user_id').all('shared-legacy')
  assert.equal(rows.length, 2, '两行都还在,没有被误合并')
  for (const row of rows) {
    const parsed = JSON.parse(row.result_json)
    assert.equal(parsed.body.owner, row.user_id, '各行内容仍属原用户,UPDATE 不得跨用户串改')
    assert.ok(!('requestFingerprint' in parsed))
    assert.equal(parsed.requestFingerprintScrubbed, true)
  }
})

test('sync_mutations 键空间迁移:旧全局主键表重建为 (user_id, key) 复合主键,数据保留', () => {
  // 用临时文件库模拟「旧结构」:绕开 openDatabase,手工建旧表(全局主键)并塞数据
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-keyscope-'))
  const file = path.join(dir, 'old.db')
  try {
    const raw = new DatabaseSync(file)
    raw.exec(`CREATE TABLE sync_mutations(
      client_mutation_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`)
    raw.prepare('INSERT INTO sync_mutations(client_mutation_id, user_id, result_json, created_at) VALUES(?, ?, ?, ?)')
      .run('checkin:2026-09-16', 'ken', JSON.stringify({ status: 200, body: { ok: 1 } }), new Date().toISOString())
    raw.close()

    // openDatabase 触发迁移:旧表重建为复合主键
    const db = openDatabase(file)
    const info = db.prepare('PRAGMA table_info(sync_mutations)').all()
    assert.ok((info.find((c) => c.name === 'user_id')?.pk ?? 0) > 0, 'user_id 必须在主键里')
    assert.ok((info.find((c) => c.name === 'client_mutation_id')?.pk ?? 0) > 0, 'client_mutation_id 仍在主键里')

    // 旧数据保留且可重放
    const kept = db.prepare('SELECT result_json FROM sync_mutations WHERE user_id = ? AND client_mutation_id = ?').get('ken', 'checkin:2026-09-16')
    assert.ok(kept, '旧行必须保留')
    assert.deepEqual(JSON.parse(kept.result_json).body, { ok: 1 })

    // 迁移后另一用户可用同一 key 自行写入(旧结构下会撞全局主键)
    const out = runIdempotent(db, 'yiyi', 'checkin:2026-09-16', () => ({ status: 200, body: { ok: 2 } }))
    assert.equal(out.replayed, false)
    assert.deepEqual(out.body, { ok: 2 })
    // ken 的重放仍返回自己的首次结果
    const replay = runIdempotent(db, 'ken', 'checkin:2026-09-16', () => ({ status: 200, body: { ok: 3 } }))
    assert.equal(replay.replayed, true)
    assert.deepEqual(replay.body, { ok: 1 })
    db.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('旧库并发启动:迁移串行等待,不会 database locked 或 duplicate column', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-concurrent-migrate-'))
  const file = path.join(dir, 'old.db')
  try {
    const raw = new DatabaseSync(file)
    raw.exec(`
      CREATE TABLE users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE generated_assets(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, world_id TEXT NOT NULL,
        kind TEXT NOT NULL, variant TEXT NOT NULL, status TEXT NOT NULL, asset_path TEXT, fallback_path TEXT,
        prompt_hash TEXT NOT NULL, generation_version TEXT NOT NULL, retry_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE scores(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, score_key TEXT NOT NULL,
        source_path TEXT NOT NULL, draft_json TEXT, version INTEGER NOT NULL, is_current INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE sync_mutations(client_mutation_id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
        result_json TEXT NOT NULL, created_at TEXT NOT NULL);
    `)
    raw.close()

    const moduleUrl = new URL('./db.mjs', import.meta.url).href
    const worker = `import { openDatabase } from ${JSON.stringify(moduleUrl)}; const db = openDatabase(process.argv[1]); db.close()`
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', worker, file], { stdio: ['ignore', 'ignore', 'pipe'] })
      let error = ''
      child.stderr.on('data', (chunk) => { error += chunk })
      child.on('close', (code) => resolve({ code, error }))
    })))
    assert.deepEqual(outcomes.map(({ code }) => code), Array(8).fill(0), outcomes.map(({ error }) => error).join('\n'))

    const db = openDatabase(file)
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, '迁移后必须启用外键约束')
    const generatedColumns = new Set(db.prepare('PRAGMA table_info(generated_assets)').all().map((column) => column.name))
    assert.ok(generatedColumns.has('character_id'))
    assert.ok(generatedColumns.has('mime_type'))
    const scoreColumns = new Set(db.prepare('PRAGMA table_info(scores)').all().map((column) => column.name))
    assert.ok(scoreColumns.has('page_count'))
    db.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
