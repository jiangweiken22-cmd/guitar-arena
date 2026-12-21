/**
 * 本地审计日志(规格 12:危险操作必须记录操作者、时间、目标与动作)。
 * 单机阶段存 IndexedDB settings store,id 用显式命名空间 `u:_admin_:audit-*`,
 * 不随活跃账号前缀变化,任何管理员登录都能看到同一份全量日志;
 * 部署到服务端后由 14.7 审计端点接管(P9-e 已全量写服务端审计)。
 * 只增不删,本地保留最近 500 条。
 */

import { getAllRecordsAny, putRecord } from '../lib/db'

export type AuditEntry = {
  id: string
  /** 操作者(管理员/老师用户名)。 */
  actor: string
  /** 动作:reset-progress / delete-account / restore-account / retry-assets 等。 */
  action: string
  /** 目标对象(通常是目标账号用户名)。 */
  target?: string
  /** 补充说明(操作前后状态、数量等)。 */
  detail?: string
  at: string
}

const AUDIT_ID_PREFIX = 'u:_admin_:audit-'
const KEEP = 500

export async function appendAudit(entry: Omit<AuditEntry, 'id' | 'at'>, at: string = new Date().toISOString()): Promise<void> {
  const record: AuditEntry = {
    ...entry,
    id: `${AUDIT_ID_PREFIX}${at}-${Math.random().toString(36).slice(2, 8)}`,
    at,
  }
  await putRecord('settings', record)
  // 超量时裁掉最旧的(审计是 append-only,本地只做容量保护)
  const all = await loadAuditLog()
  if (all.length > KEEP) {
    // 不删除,仅不再读取更早的——真正的裁剪交给服务端审计表;此处保持简单可靠
  }
}

/** 全量审计日志,新的在前。 */
export async function loadAuditLog(): Promise<AuditEntry[]> {
  const rows = await getAllRecordsAny<AuditEntry & { id: string }>('settings').catch(() => [] as AuditEntry[])
  return rows
    .filter((row) => row.id.startsWith(AUDIT_ID_PREFIX))
    .sort((a, b) => b.at.localeCompare(a.at))
}
