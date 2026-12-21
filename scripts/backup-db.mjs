#!/usr/bin/env node
/**
 * 生成服务端数据库备份(P12)。
 * 用法:node scripts/backup-db.mjs [备份目录]
 * 环境变量:TINGXIAN_DB 指定库文件(默认 tingxian.db),TINGXIAN_BACKUP_DIR 指定备份目录(默认 backups/)。
 */
import { backupDatabase, defaultDbPath } from '../server/backup.mjs'

const dbPath = defaultDbPath()
const backupDir = process.argv[2] ?? process.env.TINGXIAN_BACKUP_DIR ?? 'backups'

try {
  const file = backupDatabase(dbPath, backupDir)
  console.log(`数据库备份完成:${file}`)
} catch (error) {
  console.error(`数据库备份失败:${error.message}`)
  process.exit(1)
}
