#!/usr/bin/env node
/**
 * P0 受控脱敏迁移 CLI(2026-09-15):清除 sync_mutations 中的旧明文请求体指纹。
 *
 * 用法:
 *   node server/scrub-fingerprints.mjs           # dry-run:只报告数量,不修改、不备份
 *   node server/scrub-fingerprints.mjs --apply   # 备份后实际执行脱敏
 *
 * 只输出数量,绝不打印指纹内容(指纹可能含密钥/密码明文)。
 * --apply 前会在数据库旁创建 .pre-scrub 备份副本(含 -wal/-shm,若存在)。
 * 注意:改表只影响当前库;旧备份/WAL/旧导出中可能仍含敏感明文,需另行限制访问与轮换密钥。
 */

import { copyFileSync, existsSync } from 'node:fs'
import { defaultDbPath } from './backup.mjs'
import { openDatabase } from './db.mjs'
import { scrubLegacyRequestFingerprints } from './idempotency.mjs'

const apply = process.argv.includes('--apply')
const dbPath = process.env.TINGXIAN_DB ?? defaultDbPath()

if (!apply) {
  // dry-run:纯统计,不动数据。LIKE 精确匹配旧明文键,不误报 v2 摘要。
  const db = openDatabase(dbPath)
  const row = db.prepare(
    "SELECT COUNT(*) AS n FROM sync_mutations WHERE result_json LIKE '%\"requestFingerprint\":%'",
  ).get()
  db.close()
  console.log(`[scrub][dry-run] 数据库: ${dbPath}`)
  console.log(`[scrub][dry-run] 含旧明文指纹的幂等记录: ${row.n} 条(未做任何修改)`)
  console.log('[scrub][dry-run] 确认后执行: node server/scrub-fingerprints.mjs --apply')
  process.exit(0)
}

// --apply:先备份(含 WAL/SHM,若存在),再执行脱敏。
const backups = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].filter((p) => existsSync(p))
for (const src of backups) {
  const dest = `${src}.pre-scrub`
  copyFileSync(src, dest)
  console.log(`[scrub] 备份: ${src} → ${dest}`)
}

const db = openDatabase(dbPath)
const { scanned, scrubbed } = scrubLegacyRequestFingerprints(db)
db.close()
console.log(`[scrub] 扫描 ${scanned} 条含指纹字段的幂等记录,脱敏 ${scrubbed} 条(仅报告数量)`)
console.log('[scrub] 提醒:.pre-scrub 备份中仍含旧明文,请限制访问;泄露过的密钥请轮换。')
