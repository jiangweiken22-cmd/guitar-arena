#!/usr/bin/env node
/**
 * 从备份恢复服务端数据库(P12)。
 * 用法:node scripts/restore-db.mjs <备份文件>
 * 恢复前请先停止服务端(npm run api),脚本会校验备份完整性后整体替换库文件。
 */
import { restoreDatabase, defaultDbPath } from '../server/backup.mjs'

const backupFile = process.argv[2]
if (!backupFile) {
  console.error('用法:node scripts/restore-db.mjs <备份文件>')
  process.exit(1)
}

const dbPath = defaultDbPath()
try {
  const restored = restoreDatabase(backupFile, dbPath)
  console.log(`数据库已恢复:${restored}(来源 ${backupFile})`)
} catch (error) {
  console.error(`数据库恢复失败:${error.message}`)
  process.exit(1)
}
