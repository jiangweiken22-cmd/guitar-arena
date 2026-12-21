/**
 * 练吉他服务端数据库备份/恢复(规格 P12「生成数据库备份;恢复数据库备份」)。
 * 备份使用 SQLite `VACUUM INTO`:在线安全、自动合并 WAL、输出单一独立文件。
 * 恢复前先做 `PRAGMA integrity_check`,校验通过才替换正式库文件。
 * 恢复要求服务端已停止(避免 WAL 竞争),CLI 脚本会做基本防护。
 */

import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const STAMP = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

/** 把 dbPath 的数据库在线备份到 backupDir,返回备份文件绝对路径。 */
export function backupDatabase(dbPath, backupDir) {
  if (!existsSync(dbPath)) throw new Error(`数据库文件不存在:${dbPath}`)
  const db = new DatabaseSync(dbPath)
  try {
    return backupDatabaseHandle(db, backupDir)
  } finally {
    db.close()
  }
}

/** 校验备份文件完整性,返回 true/抛出错误。 */
export function verifyBackup(backupFile) {
  if (!existsSync(backupFile)) throw new Error(`备份文件不存在:${backupFile}`)
  const db = new DatabaseSync(backupFile, { readOnly: true })
  try {
    const rows = db.prepare('PRAGMA integrity_check').all()
    const result = rows?.[0]?.integrity_check
    if (result !== 'ok') throw new Error(`备份完整性校验失败:${result ?? '无结果'}`)
    // 关键表必须存在,防止恢复出一个空库
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name)
    for (const table of ['users', 'auth_sessions']) {
      if (!tables.includes(table)) throw new Error(`备份缺少关键表:${table}`)
    }
  } finally {
    db.close()
  }
  return true
}

/**
 * 用 backupFile 恢复 dbPath。调用前必须停止服务端进程。
 * 先校验备份,再删除残留的 -wal/-shm,最后整体替换库文件。
 */
export function restoreDatabase(backupFile, dbPath) {
  const source = resolve(backupFile)
  const target = resolve(dbPath)
  if (source === target) throw new Error('备份文件不能覆盖其自身')
  verifyBackup(source)
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${target}${suffix}`
    if (existsSync(sidecar)) rmSync(sidecar)
  }
  copyFileSync(source, target)
  // 恢复后再校验一次落盘结果,确保可打开且数据可读
  verifyBackup(target)
  return target
}

export function defaultDbPath() {
  return process.env.TINGXIAN_DB ?? 'tingxian.db'
}

export function backupFileName(file) {
  return basename(file)
}

/**
 * P10 管理后台在线备份:复用当前库连接执行 VACUUM INTO
 * (backupDatabase 走新连接、只适用于文件库;本函数同时支持 ':memory:' 测试库)。
 * 文件名带随机后缀,避免同一秒内两次备份互相覆盖。
 */
export function backupDatabaseHandle(db, backupDir) {
  mkdirSync(backupDir, { recursive: true, mode: 0o700 })
  chmodSync(backupDir, 0o700)
  const target = resolve(join(backupDir, `tingxian-${STAMP()}-${randomBytes(6).toString('hex')}.db`))
  // SQLite accepts an empty target. Reserve it privately and exclusively before
  // writing: even a filename collision must never replace an existing backup.
  closeSync(openSync(target, 'wx', 0o600))
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
    return target
  } catch (error) {
    rmSync(target)
    throw error
  }
}
